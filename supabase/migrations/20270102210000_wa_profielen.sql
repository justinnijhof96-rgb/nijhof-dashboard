-- Klantprofielen uit WhatsApp: gegevens die een klant appt, komen vanzelf in public.klanten.
-- Bestaande gegevens worden nooit overschreven; een afwijkend gegeven komt als regel in de notitie.
create table if not exists public.wa_profiel_stand (
  gesprek_id   uuid primary key references public.wa_gesprekken(id) on delete cascade,
  org_id       text not null,
  gelezen_tot  timestamptz,
  klant_id     text,
  gevonden     jsonb not null default '{}'::jsonb,
  uitkomst     text,
  pogingen     integer not null default 0,
  fout         text,
  bijgewerkt_op timestamptz not null default now()
);
alter table public.wa_profiel_stand enable row level security;
revoke all on public.wa_profiel_stand from anon, public, authenticated;
grant select on public.wa_profiel_stand to authenticated;
drop policy if exists wa_profiel_stand_select on public.wa_profiel_stand;
create policy wa_profiel_stand_select on public.wa_profiel_stand for select to authenticated
  using (org_id in (select public.my_org_ids()));

-- Gesprekken met klantberichten die nog niet gelezen zijn (1 minuut rust, zodat losse berichtjes samen gelezen worden).
create or replace function public.wa_profielen_te_lezen(p_limit integer default 10)
returns table (gesprek_id uuid, tot timestamptz)
language sql security definer set search_path = '' as $$
  select g.id, m.tot
  from public.wa_gesprekken g
  join lateral (select max(b.aangemaakt_op) tot from public.wa_berichten b where b.gesprek_id = g.id and b.richting = 'in') m on m.tot is not null
  left join public.wa_profiel_stand s on s.gesprek_id = g.id
  left join public.wa_instellingen i on i.org_id = g.org_id
  where g.kanaal = 'whatsapp' and g.telefoon not like '%#%'
    and m.tot < now() - interval '1 minute'
    and m.tot > coalesce(s.gelezen_tot, '-infinity'::timestamptz)
    and coalesce(s.pogingen, 0) < 5
    and not exists (select 1 from unnest(coalesce(i.eigenaar_nummers, '{}')) e where growth.norm_phone(e) = growth.norm_phone(g.telefoon))
  order by m.tot
  limit greatest(1, least(coalesce(p_limit, 10), 20));
$$;

create or replace function public.wa_profiel_fout(p_gesprek uuid, p_fout text) returns void
language sql security definer set search_path = '' as $$
  insert into public.wa_profiel_stand (gesprek_id, org_id, pogingen, fout)
  select g.id, g.org_id, 1, left(p_fout, 300) from public.wa_gesprekken g where g.id = p_gesprek
  on conflict (gesprek_id) do update set pogingen = public.wa_profiel_stand.pogingen + 1, fout = excluded.fout, bijgewerkt_op = now();
$$;

create or replace function public.wa_profiel_opslaan(p_gesprek uuid, p_tot timestamptz, p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  g public.wa_gesprekken%rowtype; k public.klanten%rowtype; v_ander text;
  v_naam text := nullif(btrim(p->>'naam'), ''); v_email text := lower(nullif(btrim(p->>'email'), ''));
  v_adres text := nullif(btrim(p->>'adres'), ''); v_pc text := nullif(btrim(p->>'postcode'), ''); v_plaats text := nullif(btrim(p->>'plaats'), '');
  v_wa text; v_tel text; v_user uuid; v_id text; v_uit text := 'ongewijzigd'; v_nota text := ''; v_regel text; v_oud public.klanten%rowtype;
  v_dag text := to_char(now() at time zone 'Europe/Amsterdam', 'DD-MM-YYYY');
begin
  select * into g from public.wa_gesprekken where id = p_gesprek for update;
  if not found then return jsonb_build_object('uitkomst', 'ongewijzigd'); end if;
  perform pg_advisory_xact_lock(hashtext('wa_profiel:' || g.org_id));
  v_wa := growth.norm_phone(g.telefoon); v_tel := coalesce(growth.norm_phone(p->>'telefoon'), v_wa);

  -- 1. bestaande klant: koppeling van het gesprek, dan telefoonnummer, dan e-mailadres
  if g.klant_id is not null then select * into k from public.klanten where id = g.klant_id and org_id = g.org_id; end if;
  if k.id is null then
    select * into k from public.klanten where org_id = g.org_id and growth.norm_phone(telefoon) in (v_wa, v_tel)
    order by (growth.norm_phone(telefoon) = v_wa) desc, aangemaakt_op limit 1;
  end if;
  if k.id is null and v_email is not null then
    select * into k from public.klanten where org_id = g.org_id and lower(btrim(email)) = v_email order by aangemaakt_op limit 1;
  end if;

  if k.id is null then
    -- 2. nieuwe klant: pas als iemand echt gegevens heeft gegeven, niet bij alleen een vraag over een meubel
    if v_email is not null or v_adres is not null or v_pc is not null or v_naam is not null then
      select c.user_id into v_user from public.klanten c where c.org_id = g.org_id group by c.user_id order by count(*) desc limit 1;
      if v_user is null then select m.user_id into v_user from public.org_members m where m.org_id = g.org_id limit 1; end if;
      v_id := 'id-' || (extract(epoch from clock_timestamp()) * 1000)::bigint || '-' || substr(md5(random()::text), 1, 5);
      insert into public.klanten (id, user_id, org_id, naam, email, telefoon, adres, postcode, plaats, land, notitie)
      values (v_id, v_user, g.org_id, coalesce(v_naam, nullif(btrim(g.naam), ''), nullif(btrim(g.profiel_naam), ''), 'WhatsApp +' || v_wa),
              v_email, '+' || v_tel, v_adres, v_pc, v_plaats, 'NL', 'Aangemaakt uit WhatsApp op ' || v_dag);
      v_uit := 'nieuw';
    end if;
  else
    -- 3. bestaande klant: alleen lege velden vullen; een ander gegeven wordt een notitie
    v_id := k.id; v_oud := k;
    if v_email is not null then
      select c.id into v_ander from public.klanten c where c.org_id = g.org_id and c.id <> k.id and lower(btrim(c.email)) = v_email limit 1;
      if coalesce(btrim(k.email), '') = '' and v_ander is null then k.email := v_email;
      elsif lower(btrim(coalesce(k.email, ''))) <> v_email then v_nota := v_nota || ' e-mail ' || v_email || ';'; end if;
    end if;
    if coalesce(btrim(k.telefoon), '') = '' then k.telefoon := '+' || v_tel;
    elsif growth.norm_phone(k.telefoon) not in (v_wa, v_tel) then v_nota := v_nota || ' telefoon +' || v_tel || ';'; end if;
    -- adres, postcode en plaats horen bij elkaar: alleen aanvullen als het adres leeg is of hetzelfde is
    if coalesce(btrim(k.adres), '') = '' and (coalesce(btrim(k.postcode), '') = '' or v_pc is null or upper(replace(k.postcode, ' ', '')) = v_pc) then
      k.adres := coalesce(v_adres, k.adres);
      if coalesce(btrim(k.postcode), '') = '' then k.postcode := coalesce(v_pc, k.postcode); end if;
      if coalesce(btrim(k.plaats), '') = '' then k.plaats := coalesce(v_plaats, k.plaats); end if;
    elsif (v_adres is not null and regexp_replace(lower(v_adres), '[^a-z0-9]', '', 'g') <> regexp_replace(lower(coalesce(k.adres, '')), '[^a-z0-9]', '', 'g'))
       or (v_pc is not null and coalesce(btrim(k.postcode), '') <> '' and v_pc <> upper(replace(k.postcode, ' ', ''))) then
      v_nota := v_nota || ' adres ' || concat_ws(', ', v_adres, concat_ws(' ', v_pc, v_plaats)) || ';';
    else
      if coalesce(btrim(k.postcode), '') = '' then k.postcode := coalesce(v_pc, k.postcode); end if;
      if coalesce(btrim(k.plaats), '') = '' then k.plaats := coalesce(v_plaats, k.plaats); end if;
    end if;
    if v_naam is not null and (k.naam like 'WhatsApp +%' or (k.notitie like 'Aangemaakt uit WhatsApp%' and k.naam in (g.naam, g.profiel_naam))) then k.naam := v_naam; end if;
    if v_nota <> '' then
      v_nota := 'in WhatsApp genoemd:' || rtrim(v_nota, ';');
      if position(v_nota in coalesce(k.notitie, '')) = 0 then
        v_regel := v_dag || ' ' || v_nota;
        k.notitie := concat_ws(E'\n', nullif(k.notitie, ''), v_regel);
      end if;
    end if;
    if k is distinct from v_oud then
      update public.klanten set naam = k.naam, email = k.email, telefoon = k.telefoon, adres = k.adres, postcode = k.postcode, plaats = k.plaats,
             notitie = k.notitie, bewerkt_op = now() where id = k.id;
      v_uit := 'aangevuld';
    end if;
  end if;

  if v_id is not null and g.klant_id is distinct from v_id then update public.wa_gesprekken set klant_id = v_id where id = g.id; end if;
  if v_naam is not null and coalesce(btrim(g.naam), '') = '' then update public.wa_gesprekken set naam = v_naam where id = g.id; end if;

  insert into public.wa_profiel_stand (gesprek_id, org_id, gelezen_tot, klant_id, gevonden, uitkomst)
  values (g.id, g.org_id, p_tot, v_id, p, v_uit)
  on conflict (gesprek_id) do update set gelezen_tot = greatest(public.wa_profiel_stand.gelezen_tot, excluded.gelezen_tot), klant_id = excluded.klant_id,
    gevonden = public.wa_profiel_stand.gevonden || jsonb_strip_nulls(excluded.gevonden), uitkomst = excluded.uitkomst, pogingen = 0, fout = null, bijgewerkt_op = now();
  return jsonb_build_object('uitkomst', v_uit, 'klant_id', v_id, 'afwijkend', nullif(v_nota, ''));
end $$;

revoke all on function public.wa_profielen_te_lezen(integer), public.wa_profiel_fout(uuid, text), public.wa_profiel_opslaan(uuid, timestamptz, jsonb) from public, anon, authenticated;
grant execute on function public.wa_profielen_te_lezen(integer), public.wa_profiel_fout(uuid, text), public.wa_profiel_opslaan(uuid, timestamptz, jsonb) to service_role;

-- De oude testgesprekken van oktober tellen als gelezen.
insert into public.wa_profiel_stand (gesprek_id, org_id, gelezen_tot, uitkomst)
select g.id, g.org_id, now(), 'overgeslagen' from public.wa_gesprekken g on conflict do nothing;

-- Elke 5 minuten, en alleen als er iets te lezen is.
select cron.schedule('wa_profielen', '*/5 * * * *',
  $c$select growth.call_fn('wa-profiel', '{"actie":"lees"}'::jsonb) where exists (select 1 from public.wa_profielen_te_lezen(1))$c$);
