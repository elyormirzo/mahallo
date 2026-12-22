-- Mahallo: o'zimizning manzil qidiruvi (mahalla, kvartal, metro, bozor, ko'chalar)
-- OpenStreetMap'dan Toshkent joy nomlarini bir marta yuklaydi. Qayta ishga tushirish xavfsiz.
-- Ma'lumot: © OpenStreetMap hissadorlari, ODbL.

create extension if not exists pg_trgm with schema extensions;

create table if not exists public.places (
  id        bigint generated always as identity primary key,
  osm_type  text not null,
  osm_id    bigint not null,
  kind      text not null,
  name      text not null,
  search    text not null,            -- barcha nom variantlari, normallashtirilgan
  lat       double precision not null,
  lng       double precision not null,
  rank      int not null default 5,   -- kichik = muhimroq
  unique (osm_type, osm_id)
);
create index if not exists places_search_trgm on public.places using gin (search extensions.gin_trgm_ops);
alter table public.places enable row level security;
revoke all on public.places from anon, authenticated;

-- Matnni solishtirish uchun normallashtirish:
-- kichik harf, apostroflar bir xil, "kvartal/mavze/metro/ko'chasi" kabi so'zlar olib tashlanadi
create or replace function public.mahallo_norm(t text)
returns text language sql immutable set search_path = '' as $$
  select trim(regexp_replace(
    regexp_replace(
      regexp_replace(
        regexp_replace(translate(lower(coalesce(t, '')), 'ʻʼ‘’`´', ''''''''''''''),'[-–—_.,()"№#/|]', ' ', 'g'),
        '(^| )(kv|kvartal|kvartali|mavze|mavzesi|massiv|massivi|daha|dahasi|metro|metrosi|bekati|stansiyasi|ko''chasi|kochasi|ko''cha|tor|mahalla|mahallasi|mfy|tumani|shahri|toshkent|ташкент|квартал|кв|массив|метро|станция|улица|ул|махалля|район)(?= |$)',
        ' ', 'g'),
      '([[:alpha:]])([0-9])', '\1 \2', 'g'),
    '\s+', ' ', 'g'))
$$;

-- OSM'dan joy nomlarini yuklash
create or replace function public.import_places_tashkent()
returns integer language plpgsql security definer set search_path = '' as $$
declare
  bb   text := '(41.16,69.09,41.43,69.47)';
  q    text;
  resp extensions.http_response;
  url  text;
  ok   boolean := false;
  errs text := '';
  n    integer;
begin
  q := '[out:json][timeout:180];('
    || 'nwr["place"~"^(suburb|quarter|neighbourhood|city_block|locality|hamlet|village|square)$"]["name"]' || bb || ';'
    || 'nwr["station"="subway"]["name"]' || bb || ';'
    || 'nwr["railway"="station"]["name"]' || bb || ';'
    || 'nwr["amenity"~"^(marketplace|university|hospital|bus_station)$"]["name"]' || bb || ';'
    || 'nwr["shop"="mall"]["name"]' || bb || ';'
    || 'nwr["leisure"="park"]["name"]' || bb || ';'
    || 'nwr["tourism"~"^(attraction|museum)$"]["name"]' || bb || ';'
    || 'way["highway"~"^(primary|secondary|tertiary|residential|unclassified|living_street|pedestrian)$"]["name"]' || bb || ';'
    || ');out center tags;';

  perform extensions.http_set_curlopt('CURLOPT_TIMEOUT', '240');
  foreach url in array array[
    'https://overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
    'https://overpass.private.coffee/api/interpreter',
    'https://maps.mail.ru/osm/tools/overpass/api/interpreter'
  ] loop
    begin
      resp := extensions.http_post(url, 'data=' || extensions.urlencode(q), 'application/x-www-form-urlencoded');
      if resp.status = 200 and left(ltrim(resp.content), 1) = '{' then ok := true; exit; end if;
      errs := errs || url || ' -> ' || resp.status || '; ';
    exception when others then
      errs := errs || url || ' -> ' || sqlerrm || '; ';
    end;
  end loop;
  if not ok then
    raise exception 'OSM serverlari javob bermadi. Bir necha daqiqadan keyin qayta urinib ko''ring. (%)', errs;
  end if;

  with el as (
    select e->>'type' as t, (e->>'id')::bigint as id, e->'tags' as tg,
           coalesce(e->>'lat', e->'center'->>'lat')::float8 as lat,
           coalesce(e->>'lon', e->'center'->>'lon')::float8 as lng
    from jsonb_array_elements(resp.content::jsonb->'elements') e
    where coalesce(e->>'lat', e->'center'->>'lat') is not null
  ), k as (
    select *,
      case
        when tg->>'place' in ('suburb', 'quarter', 'neighbourhood', 'city_block', 'locality', 'hamlet', 'village', 'square') then 'mahalla'
        when tg->>'station' = 'subway' or tg->>'railway' = 'station' then 'metro'
        when tg ? 'highway' then 'kocha'
        else 'joy'
      end as kind
    from el
  )
  insert into public.places (osm_type, osm_id, kind, name, search, lat, lng, rank)
  select t, id, kind,
         coalesce(tg->>'name:uz', tg->>'name', tg->>'name:ru'),
         concat_ws(' | ', public.mahallo_norm(tg->>'name'), public.mahallo_norm(tg->>'name:uz'), public.mahallo_norm(tg->>'name:ru'),
                   public.mahallo_norm(tg->>'name:en'), public.mahallo_norm(tg->>'alt_name'), public.mahallo_norm(tg->>'old_name')),
         lat, lng,
         case kind when 'mahalla' then 1 when 'metro' then 2 when 'joy' then 3 else 4 end
  from k
  on conflict (osm_type, osm_id) do update set
    kind = excluded.kind, name = excluded.name, search = excluded.search,
    lat = excluded.lat, lng = excluded.lng, rank = excluded.rank;
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.import_places_tashkent() from public, anon, authenticated;

-- Manzil qidirish: "Chilonzor 3 kvartal", "Yunusobod-4", "Olmazor metro", "Чиланзар 3"
create or replace function public.search_places(p_q text, p_limit int default 6)
returns table (name text, kind text, lat double precision, lng double precision, score real)
language sql stable security definer set search_path = '' as $$
  with q as (select public.mahallo_norm(p_q) as v),
  hits as (
    select distinct on (lower(p.name), p.kind)
           p.name, p.kind, p.lat, p.lng,
           (extensions.strict_word_similarity(q.v, p.search) * 2
            + extensions.similarity(q.v, p.search)
            - p.rank * 0.03)::real as score
    from public.places p, q
    where length(q.v) >= 2
      and (p.search operator(extensions.%>>) q.v or p.search operator(extensions.%) q.v or p.search like '%' || q.v || '%')
    order by lower(p.name), p.kind, 5 desc
  )
  select * from hits
  order by score desc, length(name)
  limit least(greatest(p_limit, 1), 10)
$$;
revoke execute on function public.search_places(text, int) from public;
grant execute on function public.search_places(text, int) to anon, authenticated;

-- Yuklashni ishga tushirish (xato bo'lsa ham yuqoridagilar saqlanib qoladi)
do $$
begin
  perform public.import_places_tashkent();
exception when others then
  raise notice 'Yuklashda xato: %', sqlerrm;
end $$;

select kind as tur, count(*) as soni from public.places group by kind order by soni desc;
