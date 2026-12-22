-- Mahallo: maxfiylik tuzatishi + "bir bosishli savollar" (ish vaqti, telefon, do'kon hali bormi)
-- 01-03 dan keyin bir marta ishga tushiriladi. Qayta ishga tushirish xavfsiz.

-- ---------- 1. Maxfiylik: client_hash ustunini ochiq API'dan yashirish ----------
revoke select on public.shops from anon, authenticated;
grant select (id, osm_type, osm_id, name, category, osm_shop, address, phone, website,
              opening_hours, location, source, created_at, updated_at, hidden)
  on public.shops to anon, authenticated;

-- ---------- 2. Do'kon ma'lumotini tasdiqlash / to'ldirish ----------
alter table public.shops add column if not exists last_confirmed_at timestamptz;
alter table public.shops add column if not exists closed_votes int not null default 0;

create table if not exists public.shop_edits (
  id          bigint generated always as identity primary key,
  shop_id     bigint not null references public.shops(id) on delete cascade,
  field       text not null check (field in ('opening_hours', 'phone', 'exists')),
  value       text,
  client_hash text,
  applied     boolean not null default false,
  created_at  timestamptz not null default now()
);
create index if not exists shop_edits_shop_idx   on public.shop_edits (shop_id, field, created_at desc);
create index if not exists shop_edits_client_idx on public.shop_edits (client_hash, created_at);
alter table public.shop_edits enable row level security;  -- to'g'ridan-to'g'ri kirish yo'q

-- Bir bosishli javob. Natija: 'saqlandi' | 'qabul_qilindi' (yana tasdiq kutilmoqda) | 'yashirildi'
create or replace function public.suggest_edit(p_shop_id bigint, p_field text, p_value text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  c       text := public.mahallo_client();
  s       public.shops%rowtype;
  v       text := nullif(trim(coalesce(p_value, '')), '');
  agree   int;
begin
  select * into s from public.shops where id = p_shop_id and not hidden;
  if not found then raise exception 'Do''kon topilmadi'; end if;

  if p_field not in ('opening_hours', 'phone', 'exists') then
    raise exception 'Noma''lum maydon';
  end if;

  -- Cheklovlar
  if exists (select 1 from public.shop_edits
             where shop_id = p_shop_id and field = p_field and client_hash = c
               and created_at > now() - interval '1 day') then
    raise exception 'Bu savolga bugun javob bergansiz, rahmat!';
  end if;
  if (select count(*) from public.shop_edits
      where client_hash = c and created_at > now() - interval '1 hour') >= 60 then
    raise exception 'Juda ko''p javob berdingiz. Birozdan keyin davom eting.';
  end if;

  -- Qiymatni tekshirish
  if p_field = 'opening_hours' then
    if v is null or length(v) > 100 or v !~ '^[A-Za-z0-9 :,;/+-]+$' then
      raise exception 'Ish vaqti noto''g''ri ko''rinishda';
    end if;
  elsif p_field = 'phone' then
    v := regexp_replace(coalesce(v, ''), '[^0-9+]', '', 'g');
    if v ~ '^[0-9]{9}$' then v := '+998' || v; end if;
    if v !~ '^\+?[0-9]{7,15}$' then
      raise exception 'Telefon raqami noto''g''ri';
    end if;
  elsif p_field = 'exists' then
    if v not in ('yes', 'no') then raise exception 'Javob noto''g''ri'; end if;
  end if;

  insert into public.shop_edits (shop_id, field, value, client_hash) values (p_shop_id, p_field, v, c);

  -- "Hali shu yerda" - darhol tasdiq
  if p_field = 'exists' and v = 'yes' then
    update public.shops set last_confirmed_at = now(), closed_votes = 0 where id = p_shop_id;
    return 'saqlandi';
  end if;

  -- "Yopilib ketgan" - 30 kun ichida 3 xil qurilma desa, xaritadan yashiriladi
  if p_field = 'exists' and v = 'no' then
    select count(distinct client_hash) into agree from public.shop_edits
     where shop_id = p_shop_id and field = 'exists' and value = 'no'
       and created_at > greatest(now() - interval '30 days', coalesce(s.last_confirmed_at, '-infinity'));
    update public.shops set closed_votes = agree where id = p_shop_id;
    if agree >= 3 then
      update public.shops set hidden = true, updated_at = now() where id = p_shop_id;
      return 'yashirildi';
    end if;
    return 'qabul_qilindi';
  end if;

  -- Ish vaqti / telefon: bo'sh bo'lsa darhol to'ldiriladi,
  -- mavjud qiymatni o'zgartirish uchun 2 xil qurilma bir xil javob berishi kerak
  if (p_field = 'opening_hours' and s.opening_hours is null)
     or (p_field = 'phone' and s.phone is null) then
    agree := 99;
  else
    select count(distinct client_hash) into agree from public.shop_edits
     where shop_id = p_shop_id and field = p_field and value = v
       and created_at > now() - interval '30 days';
  end if;

  if agree >= 2 then
    if p_field = 'opening_hours' then
      update public.shops set opening_hours = v, last_confirmed_at = now(), updated_at = now() where id = p_shop_id;
    else
      update public.shops set phone = v, last_confirmed_at = now(), updated_at = now() where id = p_shop_id;
    end if;
    update public.shop_edits set applied = true
     where shop_id = p_shop_id and field = p_field and value = v and not applied;
    return 'saqlandi';
  end if;
  return 'qabul_qilindi';
end $$;

revoke execute on function public.suggest_edit(bigint, text, text) from public;
grant execute on function public.suggest_edit(bigint, text, text) to anon, authenticated;

-- ---------- 3. nearby_shops: oxirgi tasdiq sanasi va "yopilgan" ovozlari ----------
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
  reported_open boolean, reported_at timestamptz, source text,
  last_confirmed_at timestamptz, closed_votes int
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
         s.source,
         greatest(s.last_confirmed_at, r.last_at),
         s.closed_votes
  from public.shops s
  left join lateral (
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
revoke execute on function public.nearby_shops(double precision, double precision, integer, text[], integer) from public;
grant execute on function public.nearby_shops(double precision, double precision, integer, text[], integer) to anon, authenticated;

-- ---------- 4. Moderatsiya: oxirgi tahrirlar ----------
create or replace view public.admin_recent_edits
with (security_invoker = true) as
select e.id, e.shop_id, s.name, e.field, e.value, e.applied, e.created_at, e.client_hash
from public.shop_edits e join public.shops s on s.id = e.shop_id
order by e.created_at desc;
revoke all on public.admin_recent_edits from anon, authenticated;

select 'Tayyor: maxfiylik tuzatildi, tahrir funksiyasi qo''shildi' as natija;
