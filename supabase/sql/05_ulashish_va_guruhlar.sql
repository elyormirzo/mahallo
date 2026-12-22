-- Mahallo: do'konni ulashish (bitta do'konni olish) va mahalla guruhlari uchun haftalik hisobot
-- 01-04 dan keyin bir marta ishga tushiriladi. Qayta ishga tushirish xavfsiz.

-- Bitta do'konni ID bo'yicha olish (ulashilgan havola uchun)
create or replace function public.get_shop(p_id bigint)
returns table (
  id bigint, name text, category text, osm_shop text, address text, phone text,
  opening_hours text, lat double precision, lng double precision, distance_m double precision,
  reported_open boolean, reported_at timestamptz, source text,
  last_confirmed_at timestamptz, closed_votes int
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

-- Hudud statistikasi (mahalla guruhlariga haftalik hisobot uchun; faqat umumiy sonlar)
create or replace function public.area_stats(p_lat double precision, p_lng double precision, p_radius_m integer default 1500)
returns table (total int, new_7d int, edits_7d int, reports_7d int, unknown_hours int, confirmed_30d int)
language sql stable security definer set search_path = '' as $$
  with area as (
    select s.* from public.shops s
    where not s.hidden
      and extensions.st_dwithin(s.location, extensions.st_makepoint(p_lng, p_lat)::extensions.geography,
                                least(greatest(p_radius_m, 300), 3000))
  )
  select
    (select count(*) from area)::int,
    (select count(*) from area where source = 'user' and created_at > now() - interval '7 days')::int,
    (select count(*) from public.shop_edits e join area a on a.id = e.shop_id
      where e.created_at > now() - interval '7 days')::int,
    (select count(*) from public.shop_reports r join area a on a.id = r.shop_id
      where r.created_at > now() - interval '7 days')::int,
    (select count(*) from area where opening_hours is null)::int,
    (select count(*) from area where last_confirmed_at > now() - interval '30 days')::int
$$;
revoke execute on function public.area_stats(double precision, double precision, integer) from public;
grant execute on function public.area_stats(double precision, double precision, integer) to anon, authenticated;

-- Bot qo'shilgan mahalla guruhlari (faqat bot - service role orqali - yozadi va o'qiydi)
create table if not exists public.bot_groups (
  chat_id        bigint primary key,
  title          text,
  lat            double precision,
  lng            double precision,
  radius_m       integer not null default 1500,
  active         boolean not null default true,
  last_digest_at timestamptz,
  created_at     timestamptz not null default now()
);
alter table public.bot_groups enable row level security;
revoke all on public.bot_groups from anon, authenticated;

select 'Tayyor: ulashish va guruhlar uchun baza tayyor' as natija;
