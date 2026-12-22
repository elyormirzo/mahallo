-- Mahallo: do'kondor paneli (do'konni "meniki" deb tasdiqlash, holat, ish vaqti, telefon, e'lon)
-- 01-08 dan keyin bir marta ishga tushiriladi. Qayta ishga tushirish xavfsiz.

-- Do'kondor ma'lumotlari do'kon jadvalida
alter table public.shops add column if not exists owner_verified   boolean not null default false;
alter table public.shops add column if not exists owner_status     boolean;
alter table public.shops add column if not exists owner_status_at  timestamptz;
alter table public.shops add column if not exists owner_note       text;
alter table public.shops add column if not exists owner_note_until timestamptz;

-- Do'kon egalari (faqat bot - service role orqali - ishlaydi)
create table if not exists public.shop_owners (
  id          bigint generated always as identity primary key,
  shop_id     bigint not null references public.shops(id) on delete cascade,
  tg_user_id  bigint not null,
  tg_name     text,
  phone       text,
  status      text not null default 'started' check (status in ('started', 'pending', 'approved', 'rejected')),
  created_at  timestamptz not null default now(),
  decided_at  timestamptz,
  unique (shop_id, tg_user_id)
);
create index if not exists shop_owners_user_idx on public.shop_owners (tg_user_id, status);
alter table public.shop_owners enable row level security;
revoke all on public.shop_owners from anon, authenticated;

-- nearby_shops / get_shop: do'kondor belgisi, holati (12 soat amal qiladi) va e'loni
drop function if exists public.get_shop(bigint);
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
  last_confirmed_at timestamptz, closed_votes int,
  owner_verified boolean, owner_status boolean, owner_status_at timestamptz, owner_note text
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
         greatest(s.last_confirmed_at, r.last_at, case when s.owner_verified then s.owner_status_at end),
         s.closed_votes,
         s.owner_verified,
         case when s.owner_verified and s.owner_status_at > now() - interval '12 hours' then s.owner_status end,
         case when s.owner_verified and s.owner_status_at > now() - interval '12 hours' then s.owner_status_at end,
         case when s.owner_verified and s.owner_note_until > now() then s.owner_note end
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

create function public.get_shop(p_id bigint)
returns table (
  id bigint, name text, category text, osm_shop text, address text, phone text,
  opening_hours text, lat double precision, lng double precision, distance_m double precision,
  reported_open boolean, reported_at timestamptz, source text,
  last_confirmed_at timestamptz, closed_votes int,
  owner_verified boolean, owner_status boolean, owner_status_at timestamptz, owner_note text
)
language sql stable security definer set search_path = '' as $$
  select n.*
  from public.shops s
  cross join lateral public.nearby_shops(
    extensions.st_y(s.location::extensions.geometry),
    extensions.st_x(s.location::extensions.geometry), 100, null, 500) n
  where s.id = p_id and n.id = p_id and not s.hidden
$$;
revoke execute on function public.get_shop(bigint) from public;
grant execute on function public.get_shop(bigint) to anon, authenticated;

-- ---------- Admin: so'rovlarni ko'rish va qaror qilish (SQL Editor orqali ham bo'ladi) ----------
create or replace view public.admin_claims
with (security_invoker = true) as
select o.id, o.status, o.created_at, s.id as shop_id, coalesce(s.name, s.osm_name) as dokon,
       s.phone as dokon_telefoni, o.phone as egasi_telefoni, o.tg_name, o.tg_user_id
from public.shop_owners o join public.shops s on s.id = o.shop_id
order by (o.status = 'pending') desc, o.created_at desc;
revoke all on public.admin_claims from anon, authenticated;

create or replace function public.admin_decide_claim(p_id bigint, p_approve boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare o public.shop_owners%rowtype;
begin
  update public.shop_owners
     set status = case when p_approve then 'approved' else 'rejected' end, decided_at = now()
   where id = p_id
  returning * into o;
  if not found then return 'So''rov topilmadi'; end if;
  if p_approve then
    update public.shops set owner_verified = true, updated_at = now() where id = o.shop_id;
  end if;
  return case when p_approve then 'Tasdiqlandi' else 'Rad etildi' end;
end $$;
revoke execute on function public.admin_decide_claim(bigint, boolean) from public, anon, authenticated;

select 'Tayyor: do''kondor paneli uchun baza tayyor' as natija;
