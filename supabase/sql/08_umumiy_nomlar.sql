-- Mahallo: nom o'rniga tur yozilgan OSM do'konlarini nomsiz deb belgilash
-- ("Магазин", "Dorixona", "Шиномонтаж"...). Asl yozuv osm_name ustunida saqlanadi.
-- Shundan keyin "Do'kon nomini bilasizmi?" savoliga birinchi javob darhol saqlanadi.

alter table public.shops add column if not exists osm_name text;

update public.shops
   set osm_name = name, name = null, updated_at = now()
 where source = 'osm' and name is not null
   and lower(trim(regexp_replace(translate(name, 'ʻ’‘', ''''''''''), '["«»`]', '', 'g'))) ~ '^(магазин|магазин продуктов|продуктовый магазин|продуктовый|продукты|минимаркет|мини[ -]?маркет|mini[ -]?market|market|маркет|супермаркет|supermarket|универсам|гастроном|киоск|kiosk|shop|дукон|дала дукон|do''?kon|озик[ -]?овкат|oziq[ -]?ovqat( do''?koni)?|аптека|dorixona|pharmacy|apteka|автосервис|вулканизация|шиномонтаж|замена масла|автозапчасти|автомастерская|сто|парикмахерская|хозмаг|хозтовары|химчистка|базарчик|вино[ -]водка|non|хлеб|лепешки|лепёшки|иссик нон|самса|стройматериалы|зоомагазин|мебель|салон красоты|ателье( мод)?|канцтовары|цветы|овощи( и)?( фрукты)?|фрукты|мясо|мясной|сигареты|сиги|табак)$';

select count(*) as nomsiz_qilindi from public.shops where osm_name is not null and name is null;
