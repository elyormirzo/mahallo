-- Mahallo: OpenStreetMap bilan haftalik avtomatik sinxronlash
-- 01-09 dan keyin bir marta ishga tushiriladi. Qayta ishga tushirish xavfsiz.
-- Qoidalar:
--  * OSM'dagi yangi do'konlar qo'shiladi (umumiy nomlar - "Магазин" va h.k. - tozalanadi)
--  * O'zgargan ma'lumot yangilanadi, LEKIN foydalanuvchi/do'kondor o'zgartirgan nom, ish vaqti, telefon himoyalangan
--  * OSM'dan yo'qolgan do'kon o'chirilmaydi, faqat osm_missing = true deb belgilanadi
--  * OSM javobi chala bo'lsa (odatdagidan 30% kam), "yo'qolgan" belgisi qo'yilmaydi
-- Ma'lumot: © OpenStreetMap hissadorlari, ODbL.

alter table public.shops add column if not exists osm_seen_at timestamptz;
alter table public.shops add column if not exists osm_missing boolean not null default false;

create table if not exists public.osm_sync_log (
  id          bigint generated always as identity primary key,
  started_at  timestamptz not null default now(),
  finished_at timestamptz,
  seen        int,
  inserted    int,
  updated     int,
  missing     int,
  error       text
);
alter table public.osm_sync_log enable row level security;
revoke all on public.osm_sync_log from anon, authenticated;

-- Nom aslida tur nomimi ("Магазин", "Dorixona", "Шиномонтаж" ...)
create or replace function public.mahallo_is_generic(n text)
returns boolean language sql immutable set search_path = '' as $$
  select n is not null
     and lower(trim(regexp_replace(translate(n, 'ʻ’‘', ''''''''''), '["«»`]', '', 'g'))) ~ '^(магазин|магазин продуктов|продуктовый магазин|продуктовый|продукты|минимаркет|мини[ -]?маркет|mini[ -]?market|market|маркет|супермаркет|supermarket|универсам|гастроном|киоск|kiosk|shop|дукон|дала дукон|do''?kon|озик[ -]?овкат|oziq[ -]?ovqat( do''?koni)?|аптека|dorixona|pharmacy|apteka|автосервис|вулканизация|шиномонтаж|замена масла|автозапчасти|автомастерская|сто|парикмахерская|хозмаг|хозтовары|химчистка|базарчик|вино[ -]водка|non|хлеб|лепешки|лепёшки|иссик нон|самса|стройматериалы|зоомагазин|мебель|салон красоты|ателье( мод)?|канцтовары|цветы|овощи( и)?( фрукты)?|фрукты|мясо|мясной|сигареты|сиги|табак)$'
$$;

-- Overpass'dan ma'lumot olish (band bo'lsa keyingi serverga o'tadi)
create or replace function public.overpass_fetch(q text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  resp extensions.http_response;
  url  text;
  errs text := '';
begin
  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '240');
  foreach url in array array[
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ] loop
    begin
      resp := extensions.http_post(url, 'data=' || extensions.urlencode(q), 'application/x-www-form-urlencoded');
      if resp.status = 200 and left(ltrim(resp.content), 1) = '{' then
        return resp.content::jsonb;
      end if;
      errs := errs || url || ' -> ' || resp.status || '; ';
    exception when others then
      errs := errs || url || ' -> ' || sqlerrm || '; ';
    end;
  end loop;
  raise exception 'OSM serverlari javob bermadi: %', errs;
end $$;
revoke execute on function public.overpass_fetch(text) from public, anon, authenticated;

-- Maydonni foydalanuvchi o'zgartirganmi (bunday maydonga OSM tegmaydi)
create or replace function public.mahallo_field_locked(p_shop bigint, p_field text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.shop_edits e where e.shop_id = p_shop and e.field = p_field and e.applied)
$$;

create or replace function public.sync_osm_tashkent()
returns text language plpgsql security definer set search_path = '' as $$
declare
  t0     timestamptz := now();
  log_id bigint;
  data   jsonb;
  n_seen int; n_upd int; n_ins int; n_miss int := 0; n_osm int;
begin
  insert into public.osm_sync_log (started_at) values (t0) returning id into log_id;
  begin
    data := public.overpass_fetch('[out:json][timeout:180];('
      || 'nwr["shop"](41.16,69.09,41.43,69.47);'
      || 'nwr["amenity"~"^(pharmacy|marketplace)$"](41.16,69.09,41.43,69.47);'
      || ');out center tags;');

    drop table if exists osm_new;
    create temp table osm_new on commit drop as
    select e->>'type' as t, (e->>'id')::bigint as oid, e->'tags' as tg,
           coalesce(e->'tags'->>'name:uz', e->'tags'->>'name', e->'tags'->>'name:ru', e->'tags'->>'name:en') as nm,
           extensions.st_makepoint(
             coalesce(e->>'lon', e->'center'->>'lon')::float8,
             coalesce(e->>'lat', e->'center'->>'lat')::float8)::extensions.geography as loc
    from jsonb_array_elements(data->'elements') e
    where coalesce(e->>'lon', e->'center'->>'lon') is not null
      and coalesce(e->'tags'->>'shop', '') not in ('vacant', 'no', 'disused');
    get diagnostics n_seen = row_count;

    -- Mavjud do'konlarni yangilash (himoyalangan maydonlarga tegmasdan)
    update public.shops s set
      category    = public.mahallo_category(o.tg),
      osm_shop    = coalesce(o.tg->>'shop', o.tg->>'amenity'),
      address     = coalesce(nullif(concat_ws(', ', o.tg->>'addr:street', o.tg->>'addr:housenumber'), ''), s.address),
      website     = coalesce(o.tg->>'website', o.tg->>'contact:website', s.website),
      location    = o.loc,
      name        = case when s.owner_verified or public.mahallo_field_locked(s.id, 'name') then s.name
                         when public.mahallo_is_generic(o.nm) then null else o.nm end,
      osm_name    = case when s.owner_verified or public.mahallo_field_locked(s.id, 'name') then s.osm_name
                         when public.mahallo_is_generic(o.nm) then o.nm else null end,
      opening_hours = case when s.owner_verified or public.mahallo_field_locked(s.id, 'opening_hours') then s.opening_hours
                           else coalesce(o.tg->>'opening_hours', s.opening_hours) end,
      phone       = case when s.owner_verified or public.mahallo_field_locked(s.id, 'phone') then s.phone
                         else coalesce(o.tg->>'phone', o.tg->>'contact:phone', s.phone) end,
      osm_seen_at = t0,
      osm_missing = false
    from osm_new o
    where s.osm_type = o.t and s.osm_id = o.oid;
    get diagnostics n_upd = row_count;

    -- Yangi do'konlar
    insert into public.shops (osm_type, osm_id, name, osm_name, category, osm_shop, address, phone, website,
                              opening_hours, location, source, osm_seen_at)
    select o.t, o.oid,
           case when public.mahallo_is_generic(o.nm) then null else o.nm end,
           case when public.mahallo_is_generic(o.nm) then o.nm end,
           public.mahallo_category(o.tg),
           coalesce(o.tg->>'shop', o.tg->>'amenity'),
           nullif(concat_ws(', ', o.tg->>'addr:street', o.tg->>'addr:housenumber'), ''),
           coalesce(o.tg->>'phone', o.tg->>'contact:phone'),
           coalesce(o.tg->>'website', o.tg->>'contact:website'),
           o.tg->>'opening_hours', o.loc, 'osm', t0
    from osm_new o
    where not exists (select 1 from public.shops s where s.osm_type = o.t and s.osm_id = o.oid);
    get diagnostics n_ins = row_count;

    -- OSM'dan yo'qolganlar (faqat javob to'liq bo'lsa)
    select count(*) into n_osm from public.shops where source = 'osm' and not hidden;
    if n_seen >= n_osm * 0.7 then
      update public.shops set osm_missing = true
       where source = 'osm' and not hidden and not osm_missing and (osm_seen_at is null or osm_seen_at < t0);
      get diagnostics n_miss = row_count;
    end if;

    update public.osm_sync_log
       set finished_at = now(), seen = n_seen, inserted = n_ins, updated = n_upd, missing = n_miss
     where id = log_id;
    return format('OSM: %s ta ko''rildi, %s ta yangi, %s ta yangilandi, %s ta yo''qolgan', n_seen, n_ins, n_upd, n_miss);
  exception when others then
    update public.osm_sync_log set finished_at = now(), error = sqlerrm where id = log_id;
    return 'Xato: ' || sqlerrm;
  end;
end $$;
revoke execute on function public.sync_osm_tashkent() from public, anon, authenticated;

-- Har dushanba 03:07 (Toshkent) = yakshanba 22:07 UTC
create extension if not exists pg_cron;
select cron.schedule('mahallo-osm-sync', '7 22 * * 0', 'select public.sync_osm_tashkent()');

-- Birinchi sinxronlash hozir (1-3 daqiqa)
select public.sync_osm_tashkent() as natija;
