-- Mahallo: "Do'kon nomini bilasizmi?" savoli (nomsiz do'konlar uchun)
-- 04 dan keyin ishga tushiriladi. Qayta ishga tushirish xavfsiz.

alter table public.shop_edits drop constraint if exists shop_edits_field_check;
alter table public.shop_edits add constraint shop_edits_field_check
  check (field in ('opening_hours', 'phone', 'exists', 'name'));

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

  if p_field not in ('opening_hours', 'phone', 'exists', 'name') then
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
  elsif p_field = 'name' then
    v := regexp_replace(coalesce(v, ''), '\s+', ' ', 'g');
    if length(v) < 2 or length(v) > 80 then raise exception 'Nom 2-80 belgi bo''lishi kerak'; end if;
    if v ~* '(https?://|www\.|t\.me/|@[a-z0-9_]{4,})' then raise exception 'Nomga havola yozib bo''lmaydi'; end if;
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
     or (p_field = 'phone' and s.phone is null)
     or (p_field = 'name' and s.name is null) then
    agree := 99;
  else
    select count(distinct client_hash) into agree from public.shop_edits
     where shop_id = p_shop_id and field = p_field and value = v
       and created_at > now() - interval '30 days';
  end if;

  if agree >= 2 then
    if p_field = 'opening_hours' then
      update public.shops set opening_hours = v, last_confirmed_at = now(), updated_at = now() where id = p_shop_id;
    elsif p_field = 'name' then
      update public.shops set name = v, last_confirmed_at = now(), updated_at = now() where id = p_shop_id;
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

select 'Tayyor: nom savoli qo''shildi' as natija;
