-- Mahallo: 1-bosqich (MVP) ma'lumotlar bazasi
-- Supabase SQL Editor'da bir marta ishga tushiriladi. Qayta ishga tushirish xavfsiz.

create extension if not exists postgis with schema extensions;

-- Do'konlar
create table if not exists public.shops (
  id            bigint generated always as identity primary key,
  osm_type      text,
  osm_id        bigint,
  name          text,
  category      text not null default 'boshqa',
  osm_shop      text,
  address       text,
  phone         text,
  website       text,
  opening_hours text,
  location      extensions.geography(point, 4326) not null,
  source        text not null default 'osm' check (source in ('osm', 'user')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (osm_type, osm_id)
);
create index if not exists shops_location_idx on public.shops using gist (location);
create index if not exists shops_category_idx on public.shops (category);

-- Foydalanuvchilarning "hozir ochiq / yopiq" belgilari
create table if not exists public.shop_reports (
  id         bigint generated always as identity primary key,
  shop_id    bigint not null references public.shops(id) on delete cascade,
  is_open    boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists shop_reports_shop_idx on public.shop_reports (shop_id, created_at desc);

-- Xavfsizlik: do'konlarni hamma o'qiy oladi; yozish faqat quyidagi funksiyalar orqali
alter table public.shops enable row level security;
alter table public.shop_reports enable row level security;
drop policy if exists "shops_read_all" on public.shops;
create policy "shops_read_all" on public.shops for select to anon, authenticated using (true);
grant select on public.shops to anon, authenticated;

-- OSM teglaridan Mahallo turini aniqlash
create or replace function public.mahallo_category(tags jsonb)
returns text language sql immutable set search_path = '' as $$
  select case
    when tags->>'amenity' = 'pharmacy' or tags->>'shop' in ('chemist', 'pharmacy', 'medical_supply') then 'dorixona'
    when tags->>'amenity' = 'marketplace' then 'bozor'
    when tags->>'shop' in ('supermarket', 'convenience', 'grocery', 'general', 'department_store', 'wholesale', 'food', 'kiosk', 'beverages', 'alcohol', 'tea', 'coffee', 'spices', 'frozen_food') then 'oziq-ovqat'
    when tags->>'shop' in ('bakery', 'pastry', 'confectionery') then 'non-shirinlik'
    when tags->>'shop' in ('butcher', 'seafood', 'dairy', 'cheese', 'deli') then 'gosht-sut'
    when tags->>'shop' in ('greengrocer', 'farm', 'nuts') then 'meva-sabzavot'
    when tags->>'shop' in ('clothes', 'shoes', 'fabric', 'boutique', 'bag', 'fashion_accessories', 'baby_goods', 'jewelry', 'watches') then 'kiyim'
    when tags->>'shop' in ('mobile_phone', 'electronics', 'computer', 'appliance', 'telecommunication', 'hifi') then 'elektronika'
    when tags->>'shop' in ('hardware', 'doityourself', 'building_materials', 'paint', 'trade', 'houseware', 'furniture', 'bathroom_furnishing', 'electrical', 'lighting', 'tiles', 'flooring') then 'uy-qurilish'
    when tags->>'shop' in ('beauty', 'cosmetics', 'perfumery', 'hairdresser', 'chemist_cosmetics') then 'gozallik'
    when tags->>'shop' in ('car', 'car_parts', 'car_repair', 'tyres') then 'avto'
    else 'boshqa'
  end
$$;

-- Yaqin atrofdagi do'konlar (xarita shuni chaqiradi)
create or replace function public.nearby_shops(
  p_lat double precision,
  p_lng double precision,
  p_radius_m integer default 1500,
  p_categories text[] default null,
  p_limit integer default 300
)
returns table (
  id bigint, name text, category text, osm_shop text, address text, phone text,
  opening_hours text, lat double precision, lng double precision, distance_m double precision,
  reported_open boolean, reported_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.category, s.osm_shop, s.address, s.phone, s.opening_hours,
         extensions.st_y(s.location::extensions.geometry),
         extensions.st_x(s.location::extensions.geometry),
         extensions.st_distance(s.location, extensions.st_makepoint(p_lng, p_lat)::extensions.geography) as distance_m,
         r.is_open, r.created_at
  from public.shops s
  left join lateral (
    select sr.is_open, sr.created_at from public.shop_reports sr
    where sr.shop_id = s.id and sr.created_at > now() - interval '3 hours'
    order by sr.created_at desc limit 1
  ) r on true
  where extensions.st_dwithin(s.location, extensions.st_makepoint(p_lng, p_lat)::extensions.geography, least(greatest(p_radius_m, 100), 5000))
    and (p_categories is null or s.category = any (p_categories))
  order by distance_m
  limit least(greatest(p_limit, 1), 500)
$$;

-- "Hozir ochiq / yopiq" belgisi
create or replace function public.report_status(p_shop_id bigint, p_is_open boolean)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.shops where id = p_shop_id) then
    raise exception 'Do''kon topilmadi';
  end if;
  insert into public.shop_reports (shop_id, is_open) values (p_shop_id, p_is_open);
end $$;

-- Yangi do'kon qo'shish
create or replace function public.add_shop(
  p_name text, p_category text, p_lat double precision, p_lng double precision,
  p_opening_hours text default null
)
returns bigint language plpgsql security definer set search_path = '' as $$
declare new_id bigint;
begin
  if p_name is null or length(trim(p_name)) < 2 or length(p_name) > 120 then
    raise exception 'Do''kon nomi 2-120 belgi bo''lishi kerak';
  end if;
  if p_category not in ('oziq-ovqat','non-shirinlik','gosht-sut','meva-sabzavot','dorixona','bozor',
                        'kiyim','elektronika','uy-qurilish','gozallik','avto','boshqa') then
    raise exception 'Noma''lum tur';
  end if;
  if p_lat not between 41.15 and 41.45 or p_lng not between 69.05 and 69.50 then
    raise exception 'Hozircha faqat Toshkent';
  end if;
  insert into public.shops (name, category, location, opening_hours, source)
  values (trim(p_name), p_category,
          extensions.st_makepoint(p_lng, p_lat)::extensions.geography,
          nullif(left(trim(p_opening_hours), 200), ''), 'user')
  returning id into new_id;
  return new_id;
end $$;

revoke execute on function public.nearby_shops(double precision, double precision, integer, text[], integer) from public;
revoke execute on function public.report_status(bigint, boolean) from public;
revoke execute on function public.add_shop(text, text, double precision, double precision, text) from public;
grant execute on function public.nearby_shops(double precision, double precision, integer, text[], integer) to anon, authenticated;
grant execute on function public.report_status(bigint, boolean) to anon, authenticated;
grant execute on function public.add_shop(text, text, double precision, double precision, text) to anon, authenticated;

select 'Tayyor: jadvallar yaratildi' as natija;
