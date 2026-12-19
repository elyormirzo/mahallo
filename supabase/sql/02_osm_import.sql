-- Mahallo: Toshkent do'konlarini OpenStreetMap'dan yuklash
-- 01_schema.sql dan keyin ishga tushiriladi. Funksiyani saqlaydi; importning o'zi alohida chaqiriladi.
-- Ma'lumot: © OpenStreetMap hissadorlari, ODbL litsenziyasi.

create extension if not exists http with schema extensions;

create or replace function public.import_osm_tashkent()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  q      text;
  resp   extensions.http_response;
  url    text;
  ok     boolean := false;
  errs   text := '';
  n      integer;
begin
  -- Toshkent shahri chegarasi atrofidagi to'rtburchak (janub, g'arb, shimol, sharq)
  q := '[out:json][timeout:180];('
    || 'nwr["shop"](41.16,69.09,41.43,69.47);'
    || 'nwr["amenity"~"^(pharmacy|marketplace)$"](41.16,69.09,41.43,69.47);'
    || ');out center tags;';

  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '240');

  -- Bir server band bo'lsa, keyingisini sinaymiz
  foreach url in array array[
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ] loop
    begin
      resp := extensions.http_post(url, 'data=' || extensions.urlencode(q), 'application/x-www-form-urlencoded');
      if resp.status = 200 and left(ltrim(resp.content), 1) = '{' then
        ok := true;
        exit;
      end if;
      errs := errs || url || ' -> ' || resp.status || '; ';
    exception when others then
      errs := errs || url || ' -> ' || sqlerrm || '; ';
    end;
  end loop;

  if not ok then
    raise exception 'OSM serverlari javob bermadi. Bir necha daqiqadan keyin qayta urinib ko''ring. (%)', errs;
  end if;

  insert into public.shops (osm_type, osm_id, name, category, osm_shop, address, phone, website, opening_hours, location, source)
  select e->>'type',
         (e->>'id')::bigint,
         coalesce(e->'tags'->>'name:uz', e->'tags'->>'name', e->'tags'->>'name:ru', e->'tags'->>'name:en'),
         public.mahallo_category(e->'tags'),
         coalesce(e->'tags'->>'shop', e->'tags'->>'amenity'),
         nullif(concat_ws(', ', e->'tags'->>'addr:street', e->'tags'->>'addr:housenumber'), ''),
         coalesce(e->'tags'->>'phone', e->'tags'->>'contact:phone'),
         coalesce(e->'tags'->>'website', e->'tags'->>'contact:website'),
         e->'tags'->>'opening_hours',
         extensions.st_makepoint(
           coalesce(e->>'lon', e->'center'->>'lon')::float8,
           coalesce(e->>'lat', e->'center'->>'lat')::float8)::extensions.geography,
         'osm'
  from jsonb_array_elements(resp.content::jsonb->'elements') e
  where coalesce(e->>'lon', e->'center'->>'lon') is not null
    and coalesce(e->'tags'->>'shop', '') not in ('vacant', 'no', 'disused')
  on conflict (osm_type, osm_id) do update set
    name = excluded.name, category = excluded.category, osm_shop = excluded.osm_shop,
    address = excluded.address, phone = excluded.phone, website = excluded.website,
    opening_hours = excluded.opening_hours, location = excluded.location, updated_at = now();

  get diagnostics n = row_count;
  return n;
end $$;

-- Bu funksiyani faqat admin chaqira oladi
revoke execute on function public.import_osm_tashkent() from public, anon, authenticated;

select 'Tayyor: import funksiyasi saqlandi' as natija;

-- Keyin ALOHIDA so'rov sifatida ishga tushiring:
-- select public.import_osm_tashkent() as yuklangan_dokonlar;
-- select category as tur, count(*) as soni from public.shops group by category order by soni desc;
