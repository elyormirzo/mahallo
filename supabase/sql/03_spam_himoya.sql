-- Mahallo: spam himoyasi
-- 01 va 02 dan keyin bir marta ishga tushiriladi. Qayta ishga tushirish xavfsiz.

-- So'rov yuborgan qurilmaning anonim belgisi (IP manzilning xeshi; IP o'zi saqlanmaydi)
create or replace function public.mahallo_client()
returns text language plpgsql stable set search_path = '' as $$
declare
  h  json;
  ip text;
begin
  begin
    h := nullif(current_setting('request.headers', true), '')::json;
  exception when others then
    h := null;
  end;
  ip := coalesce(
    h->>'cf-connecting-ip',
    h->>'x-real-ip',
    trim(split_part(h->>'x-forwarded-for', ',', 1)),
    'noma''lum');
  return left(encode(sha256(convert_to('mahallo:' || ip, 'UTF8')), 'hex'), 32);
end $$;
revoke execute on function public.mahallo_client() from public, anon, authenticated;

alter table public.shops        add column if not exists client_hash text;
alter table public.shops        add column if not exists hidden boolean not null default false;
alter table public.shop_reports add column if not exists client_hash text;
create index if not exists shops_client_idx   on public.shops (client_hash, created_at) where source = 'user';
create index if not exists reports_client_idx on public.shop_reports (client_hash, created_at);

-- Yashirilgan do'konlar hech kimga ko'rinmaydi
drop policy if exists "shops_read_all" on public.shops;
create policy "shops_read_all" on public.shops for select to anon, authenticated using (not hidden);

-- Yaqin do'konlar: yashirilganlar chiqmaydi; holat oxirgi 3 soatdagi ovozlar ko'pchiligi bilan
drop function if exists public.nearby_shops(double precision, double precision, integer, text[], integer);
create function public.nearby_shops(
  p_lat double precision,
  p_lng double precision,
  p_radius_m integer default 1500,
  p_categories text[] default null,
  p_limit integer default 300
)
returns table (
  id bigint, name text, category text, osm_shop text, address text, phone text,
  opening_hours text, lat double precision, lng double precision, distance_m double precision,
  reported_open boolean, reported_at timestamptz, source text
)
language sql stable security definer set search_path = '' as $$
  select s.id, s.name, s.category, s.osm_shop, s.address, s.phone, s.opening_hours,
         extensions.st_y(s.location::extensions.geometry),
         extensions.st_x(s.location::extensions.geometry),
         extensions.st_distance(s.location, extensions.st_makepoint(p_lng, p_lat)::extensions.geography) as distance_m,
         case when r.yes > r.no then true
              when r.no > r.yes then false
              else r.last_open end,
         r.last_at,
         s.source
  from public.shops s
  left join lateral (
    -- har bir qurilmaning faqat oxirgi ovozi hisobga olinadi
    select count(*) filter (where v.is_open)     as yes,
           count(*) filter (where not v.is_open) as no,
           (array_agg(v.is_open order by v.created_at desc))[1] as last_open,
           max(v.created_at) as last_at
    from (
      select distinct on (coalesce(sr.client_hash, sr.id::text)) sr.is_open, sr.created_at
      from public.shop_reports sr
      where sr.shop_id = s.id and sr.created_at > now() - interval '3 hours'
      order by coalesce(sr.client_hash, sr.id::text), sr.created_at desc
    ) v
  ) r on true
  where not s.hidden
    and extensions.st_dwithin(s.location, extensions.st_makepoint(p_lng, p_lat)::extensions.geography, least(greatest(p_radius_m, 100), 5000))
    and (p_categories is null or s.category = any (p_categories))
  order by distance_m
  limit least(greatest(p_limit, 1), 500)
$$;

-- "Hozir ochiq / yopiq" belgisi - cheklovlar bilan
create or replace function public.report_status(p_shop_id bigint, p_is_open boolean)
returns void language plpgsql security definer set search_path = '' as $$
declare
  c text := public.mahallo_client();
begin
  if not exists (select 1 from public.shops where id = p_shop_id and not hidden) then
    raise exception 'Do''kon topilmadi';
  end if;
  if exists (select 1 from public.shop_reports
             where shop_id = p_shop_id and client_hash = c and created_at > now() - interval '30 minutes') then
    raise exception 'Bu do''konni yaqinda belgilagansiz. 30 daqiqadan keyin qayta urinib ko''ring.';
  end if;
  if (select count(*) from public.shop_reports
      where client_hash = c and created_at > now() - interval '1 hour') >= 30 then
    raise exception 'Juda ko''p belgi qo''ydingiz. Birozdan keyin qayta urinib ko''ring.';
  end if;
  insert into public.shop_reports (shop_id, is_open, client_hash) values (p_shop_id, p_is_open, c);
end $$;

-- Yangi do'kon qo'shish - cheklovlar bilan
create or replace function public.add_shop(
  p_name text, p_category text, p_lat double precision, p_lng double precision,
  p_opening_hours text default null
)
returns bigint language plpgsql security definer set search_path = '' as $$
declare
  c      text := public.mahallo_client();
  pt     extensions.geography;
  new_id bigint;
begin
  if p_name is null or length(trim(p_name)) < 2 or length(p_name) > 120 then
    raise exception 'Do''kon nomi 2-120 belgi bo''lishi kerak';
  end if;
  if trim(p_name) ~* '(https?://|www\.|t\.me/|@[a-z0-9_]{4,})' then
    raise exception 'Nomga havola yoki @username yozib bo''lmaydi';
  end if;
  if p_category not in ('oziq-ovqat','non-shirinlik','gosht-sut','meva-sabzavot','dorixona','bozor',
                        'kiyim','elektronika','uy-qurilish','gozallik','avto','boshqa') then
    raise exception 'Noma''lum tur';
  end if;
  if p_lat not between 41.15 and 41.45 or p_lng not between 69.05 and 69.50 then
    raise exception 'Hozircha faqat Toshkent';
  end if;

  if (select count(*) from public.shops
      where source = 'user' and client_hash = c and created_at > now() - interval '1 hour') >= 5 then
    raise exception 'Bir soatda 5 tadan ko''p do''kon qo''shib bo''lmaydi. Keyinroq urinib ko''ring.';
  end if;
  if (select count(*) from public.shops
      where source = 'user' and client_hash = c and created_at > now() - interval '1 day') >= 20 then
    raise exception 'Bugun 20 ta do''kon qo''shdingiz, rahmat! Ertaga davom ettiring.';
  end if;
  if (select count(*) from public.shops
      where source = 'user' and created_at > now() - interval '10 minutes') >= 100 then
    raise exception 'Hozir juda ko''p so''rov bor. Birozdan keyin urinib ko''ring.';
  end if;

  pt := extensions.st_makepoint(p_lng, p_lat)::extensions.geography;
  if exists (select 1 from public.shops
             where not hidden and lower(name) = lower(trim(p_name))
               and extensions.st_dwithin(location, pt, 50)) then
    raise exception 'Bu do''kon xaritada allaqachon bor';
  end if;

  insert into public.shops (name, category, location, opening_hours, source, client_hash)
  values (trim(p_name), p_category, pt, nullif(left(trim(p_opening_hours), 200), ''), 'user', c)
  returning id into new_id;
  return new_id;
end $$;

revoke execute on function public.nearby_shops(double precision, double precision, integer, text[], integer) from public;
grant execute on function public.nearby_shops(double precision, double precision, integer, text[], integer) to anon, authenticated;
revoke execute on function public.report_status(bigint, boolean) from public;
grant execute on function public.report_status(bigint, boolean) to anon, authenticated;
revoke execute on function public.add_shop(text, text, double precision, double precision, text) from public;
grant execute on function public.add_shop(text, text, double precision, double precision, text) to anon, authenticated;

-- ---------- Moderatsiya (faqat admin, SQL Editor orqali) ----------

-- Oxirgi qo'shilgan do'konlar ro'yxati
create or replace view public.admin_new_shops
with (security_invoker = true) as
select s.id, s.name, s.category, s.opening_hours, s.created_at, s.hidden,
       s.client_hash,
       (select count(*) from public.shops x where x.client_hash = s.client_hash and x.source = 'user') as shu_qurilmadan,
       'https://www.openstreetmap.org/?mlat=' || extensions.st_y(s.location::extensions.geometry)
         || '&mlon=' || extensions.st_x(s.location::extensions.geometry) || '#map=19/'
         || extensions.st_y(s.location::extensions.geometry) || '/' || extensions.st_x(s.location::extensions.geometry) as xarita
from public.shops s
where s.source = 'user'
order by s.created_at desc;
revoke all on public.admin_new_shops from anon, authenticated;

-- Bitta do'konni yashirish / qaytarish
create or replace function public.admin_hide_shop(p_id bigint, p_hide boolean default true)
returns text language sql security definer set search_path = '' as $$
  update public.shops set hidden = p_hide, updated_at = now() where id = p_id
  returning case when p_hide then 'Yashirildi: ' else 'Qaytarildi: ' end || coalesce(name, id::text);
$$;
revoke execute on function public.admin_hide_shop(bigint, boolean) from public, anon, authenticated;

-- Bir qurilma qo'shgan hamma do'konni yashirish va uning belgilarini o'chirish
create or replace function public.admin_block_client(p_client_hash text)
returns text language plpgsql security definer set search_path = '' as $$
declare a int; b int;
begin
  update public.shops set hidden = true, updated_at = now() where client_hash = p_client_hash and source = 'user';
  get diagnostics a = row_count;
  delete from public.shop_reports where client_hash = p_client_hash;
  get diagnostics b = row_count;
  return a || ' ta do''kon yashirildi, ' || b || ' ta belgi o''chirildi';
end $$;
revoke execute on function public.admin_block_client(text) from public, anon, authenticated;

select 'Tayyor: spam himoyasi o''rnatildi' as natija;
