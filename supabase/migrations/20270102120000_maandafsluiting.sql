-- Maand afsluiten: gegevens van één maand voor het boekhouddossier, vaststellen, heropenen en versturen.
-- Hoort bij financieel.html (#afsluiten), maandafsluiting.js en de edge function verstuur-dossier.

create table if not exists public.maandafsluitingen (
  id uuid primary key default gen_random_uuid(),
  org_id text not null,
  maand date not null check (maand = date_trunc('month', maand)::date),
  status text not null default 'vastgesteld' check (status in ('open', 'vastgesteld', 'verstuurd')),
  snapshot jsonb,
  vastgesteld_op timestamptz,
  vastgesteld_door uuid,
  zip_pad text,
  zip_bytes bigint,
  zip_gemaakt_op timestamptz,
  verstuurd_op timestamptz,
  verstuurd_naar text,
  verstuurd_door uuid,
  heropend_op timestamptz,
  aangemaakt_op timestamptz not null default now(),
  unique (org_id, maand)
);
alter table public.maandafsluitingen enable row level security;
drop policy if exists maandafsluitingen_select_org on public.maandafsluitingen;
create policy maandafsluitingen_select_org on public.maandafsluitingen
  for select using (org_id in (select public.my_org_ids()));

-- Afgeschermde map voor de dossiers (ZIP per maand), per organisatie een eigen submap.
insert into storage.buckets (id, name, public, file_size_limit)
values ('boekhouding', 'boekhouding', false, 209715200)
on conflict (id) do nothing;

drop policy if exists boekhouding_select_org on storage.objects;
create policy boekhouding_select_org on storage.objects for select
  using (bucket_id = 'boekhouding' and (storage.foldername(name))[1] in (select public.my_org_ids()));
drop policy if exists boekhouding_insert_org on storage.objects;
create policy boekhouding_insert_org on storage.objects for insert
  with check (bucket_id = 'boekhouding' and (storage.foldername(name))[1] in (select public.my_org_ids()));
drop policy if exists boekhouding_update_org on storage.objects;
create policy boekhouding_update_org on storage.objects for update
  using (bucket_id = 'boekhouding' and (storage.foldername(name))[1] in (select public.my_org_ids()))
  with check (bucket_id = 'boekhouding' and (storage.foldername(name))[1] in (select public.my_org_ids()));

-- Webshopfacturen (Growth OS) mogen door de eigen organisatie gelezen worden, zodat ze in het dossier kunnen.
drop policy if exists growth_facturen_select_org on storage.objects;
create policy growth_facturen_select_org on storage.objects for select
  using (bucket_id = 'growth-facturen' and (storage.foldername(name))[1] in (select public.my_org_ids()));

-- Mag de aanroeper bij deze organisatie? (lid, de service-sleutel, of rechtstreeks in de database)
create or replace function public.fin_toegang(p_org text)
returns boolean language sql stable security definer set search_path to 'public' as $$
  select p_org in (select public.my_org_ids())
      or coalesce(auth.role(), '') = 'service_role'
      or session_user in ('postgres', 'supabase_admin');
$$;

-- Alle gegevens van één maand. Intern: zonder toegangscontrole, alleen via fin_maand en fin_maand_vaststellen.
create or replace function public.fin_maand_data(p_org text, p_maand date)
returns jsonb language sql stable security definer set search_path to 'public', 'growth' as $$
with g as (select p_maand as van, (p_maand + interval '1 month')::date as tot)
select jsonb_build_object(
  'maand', p_maand,
  'kosten', coalesce((
    select jsonb_agg(to_jsonb(x) order by x.d, x.winkel nulls last, x.id)
    from (
      select 'bon'::text as soort, b.id::text as id, b.datum as d, nullif(b.leverancier, '') as winkel,
             nullif(b.omschrijving, '') as oms, null::text as nr, nullif(b.categorie, '') as cat,
             b.bedrag, coalesce(b.btw_21, 0) as btw21, coalesce(b.btw_9, 0) as btw9,
             nullif(b.betaalmethode, '') as betaald, b.pdf_pad as pdf, b.foto_pad as foto
      from public.bonnen b, g
      where b.org_id = p_org and b.datum >= g.van and b.datum < g.tot
      union all
      select 'factuur', f.id::text, y.d, coalesce(nullif(f.leverancier, ''), nullif(f.afzender_naam, ''), f.afzender),
             nullif(f.omschrijving, ''), nullif(f.factuurnummer, ''), nullif(f.categorie, ''),
             f.bedrag, coalesce(f.btw_21, 0), coalesce(f.btw_9, 0), null, f.pdf_pad, null
      from public.inkoopfacturen f
      cross join lateral (select coalesce(f.datum, (f.ontvangen_op at time zone 'Europe/Amsterdam')::date,
                                          (f.aangemaakt_op at time zone 'Europe/Amsterdam')::date) as d) y, g
      where f.org_id = p_org and f.soort = 'factuur' and y.d >= g.van and y.d < g.tot
    ) x), '[]'::jsonb),
  'inkopen', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', i.id, 'd', i.datum, 'naam', i.naam, 'art', nullif(i.artikelnummer, ''), 'bon', nullif(i.inkoopbon_nr, ''),
             'prijs', coalesce(i.prijs, 0), 'cat', nullif(i.categorie, ''), 'stof', nullif(i.stof, ''),
             'locatie', nullif(i.locatie, ''), 'notitie', nullif(i.notitie, ''), 'betaald', nullif(i.betaalmethode, ''),
             'b1', nullif(i.bewijs1_url, ''), 'b2', nullif(i.bewijs2_url, ''), 'status', i.status,
             'deel', case when i.partij_parent_id is not null then true end)
           order by i.datum, i.inkoopbon_nr nulls last, i.id)
    from public.items i, g
    where i.org_id = p_org and i.datum >= g.van and i.datum < g.tot), '[]'::jsonb),
  'verkopen', coalesce((
    select jsonb_agg(jsonb_build_object(
             'id', f.verkoop_id, 'd', f.datum, 'lijn', f.lijn, 'methode', f.btw_methode, 'product', f.product,
             'cat', f.categorie, 'kanaal', f.verkoopkanaal, 'soort', f.soort, 'bron', f.bron,
             'prijs', f.productprijs, 'diensten', f.diensten, 'omzet', f.omzet, 'inkoop', f.inkoop,
             'btw', f.btw, 'winst', f.winst,
             'factuur', coalesce(nullif(v.factuur, ''), fa.factuurnummer), 'klant', nullif(fa.klant_naam, ''),
             'fpdf', nullif(fa.pdf_url, ''),
             'gf', gf.j,
             'open', op.bedrag,
             'item', case when i.id is not null then jsonb_build_object(
                       'id', i.id, 'd', i.datum, 'bon', nullif(i.inkoopbon_nr, ''), 'art', nullif(i.artikelnummer, ''),
                       'b1', nullif(i.bewijs1_url, ''), 'b2', nullif(i.bewijs2_url, ''), 'betaald', nullif(i.betaalmethode, '')) end)
           order by f.datum, f.verkoop_id)
    from public.fin_verkopen f
    cross join g
    left join public.verkopen v on f.bron = 'verkoop-app' and v.id = f.verkoop_id
    left join public.items i on i.id = f.item_id
    left join lateral (
      select x.factuurnummer, x.klant_naam, x.pdf_url from public.facturen x
      where v.id is not null and x.org_id = p_org and (x.verkoop_id = v.id or (x.factuurnummer = v.factuur and v.factuur <> ''))
      order by (x.verkoop_id = v.id) desc, x.aangemaakt_op desc limit 1) fa on true
    left join lateral (
      select jsonb_agg(jsonb_build_object('nr', x.factuurnummer, 'pdf', x.pdf_pad, 'soort', x.soort) order by x.aangemaakt_op) as j
      from growth.facturen x
      where f.bron = 'webshop' and x.org_id = p_org and not coalesce(x.is_test, false)
        and x.shopify_order_id::text = split_part(split_part(f.verkoop_id, ':', 2), '#', 1)) gf on true
    left join lateral (
      select nullif(sum(t.bedrag), 0) as bedrag from public.termijnen t
      where v.id is not null and t.verkoop_id = v.id and not coalesce(t.betaald, false)) op on true
    where f.org_id = p_org and f.datum >= g.van and f.datum < g.tot), '[]'::jsonb),
  'extra', coalesce((
    select jsonb_agg(jsonb_build_object('d', e.datum, 'soort', e.soort, 'bedrag', e.bedrag, 'notitie', nullif(e.notitie, ''),
                                        'factuur', nullif(e.factuurnr, '')) order by e.datum, e.id)
    from public.extra_inkomsten e, g
    where e.org_id = p_org and e.datum >= g.van and e.datum < g.tot), '[]'::jsonb),
  'bank', jsonb_build_object(
    'regels', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', b.id, 'd', b.boekdatum, 'bedrag', b.bedrag, 'naam', nullif(b.naam, ''), 'oms', nullif(b.omschrijving, ''),
               'status', b.status, 'rubriek', b.rubriek, 'toel', nullif(b.toelichting, ''),
               'stukken', (select string_agg(k.soort || ' ' || k.ref, ', ' order by k.id)
                           from public.bank_koppelingen k where k.regel_id = b.id and not coalesce(k.voorstel, false)))
             order by b.boekdatum, b.afschrift, b.volg)
      from public.bank_regels b, g
      where b.org_id = p_org and b.boekdatum >= g.van and b.boekdatum < g.tot), '[]'::jsonb),
    'afschriften', coalesce((
      select jsonb_agg(jsonb_build_object('rek', s.rekening, 'nr', s.nr, 'van', s.begin_datum, 'tot', s.eind_datum,
                                          'begin', (s.begin_cent / 100.0)::numeric(14,2), 'eind', (s.eind_cent / 100.0)::numeric(14,2))
             order by s.rek_kort, s.eind_datum, s.nr)
      from public.bank_afschriften s, g
      where s.org_id = p_org and s.eind_datum >= g.van and s.begin_datum < g.tot), '[]'::jsonb))
);
$$;
revoke all on function public.fin_maand_data(text, date) from public, anon, authenticated;

-- Wat het scherm Maand afsluiten nodig heeft: de stand van nu, de vastgestelde versie en de lijst van maanden.
create or replace function public.fin_maand(p_maand date, p_org text default public.my_primary_org())
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare
  v_maand date := date_trunc('month', p_maand)::date;
begin
  if p_org is null or not public.fin_toegang(p_org) then return null; end if;
  return jsonb_build_object(
    'versie', 1,
    'gemaakt_op', now(),
    'maand', v_maand,
    'vandaag', (now() at time zone 'Europe/Amsterdam')::date,
    'org', (select jsonb_build_object('id', o.id, 'naam', o.naam, 'boekhouder', nullif(o.boekhoud_email, '')) from public.organisaties o where o.id = p_org),
    'eerste', (select date_trunc('month', min(f.datum))::date from public.fin_verkopen f where f.org_id = p_org),
    'live', public.fin_maand_data(p_org, v_maand),
    'afsluiting', (select jsonb_build_object('status', a.status, 'snapshot', a.snapshot, 'vastgesteld_op', a.vastgesteld_op,
                                             'zip_pad', a.zip_pad, 'zip_bytes', a.zip_bytes, 'zip_gemaakt_op', a.zip_gemaakt_op,
                                             'verstuurd_op', a.verstuurd_op, 'verstuurd_naar', a.verstuurd_naar, 'heropend_op', a.heropend_op)
                   from public.maandafsluitingen a where a.org_id = p_org and a.maand = v_maand),
    'maanden', coalesce((select jsonb_agg(jsonb_build_object('maand', a.maand, 'status', a.status, 'verstuurd_op', a.verstuurd_op) order by a.maand)
                         from public.maandafsluitingen a where a.org_id = p_org), '[]'::jsonb));
end;
$$;

-- Een maand vaststellen: de cijfers van dit moment worden vastgelegd en veranderen daarna niet meer mee.
create or replace function public.fin_maand_vaststellen(p_maand date, p_org text default public.my_primary_org())
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_maand date := date_trunc('month', p_maand)::date;
  v_status text;
begin
  if p_org is null or not public.fin_toegang(p_org) then raise exception 'Je hebt geen toegang tot deze administratie.'; end if;
  if (v_maand + interval '1 month')::date > (now() at time zone 'Europe/Amsterdam')::date then
    raise exception 'Deze maand is nog niet afgelopen. Vaststellen kan vanaf de eerste dag van de volgende maand.';
  end if;
  select a.status into v_status from public.maandafsluitingen a where a.org_id = p_org and a.maand = v_maand;
  if v_status in ('vastgesteld', 'verstuurd') then
    raise exception 'Deze maand is al vastgesteld. Heropen de maand om opnieuw vast te stellen.';
  end if;
  insert into public.maandafsluitingen (org_id, maand, status, snapshot, vastgesteld_op, vastgesteld_door)
  values (p_org, v_maand, 'vastgesteld', public.fin_maand_data(p_org, v_maand), now(), auth.uid())
  on conflict (org_id, maand) do update
    set status = 'vastgesteld', snapshot = excluded.snapshot, vastgesteld_op = now(), vastgesteld_door = auth.uid(),
        zip_pad = null, zip_bytes = null, zip_gemaakt_op = null;
  return public.fin_maand(v_maand, p_org);
end;
$$;

-- Heropenen: de vastgelegde cijfers vervallen, de maand volgt weer de actuele gegevens.
create or replace function public.fin_maand_heropen(p_maand date, p_org text default public.my_primary_org())
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_maand date := date_trunc('month', p_maand)::date;
begin
  if p_org is null or not public.fin_toegang(p_org) then raise exception 'Je hebt geen toegang tot deze administratie.'; end if;
  update public.maandafsluitingen a
     set status = 'open', snapshot = null, heropend_op = now(), zip_pad = null, zip_bytes = null, zip_gemaakt_op = null
   where a.org_id = p_org and a.maand = v_maand;
  return public.fin_maand(v_maand, p_org);
end;
$$;

-- Het gebouwde dossier (ZIP in de map boekhouding) bij de maand vastleggen.
create or replace function public.fin_maand_dossier(p_maand date, p_pad text, p_bytes bigint, p_org text default public.my_primary_org())
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_maand date := date_trunc('month', p_maand)::date;
begin
  if p_org is null or not public.fin_toegang(p_org) then raise exception 'Je hebt geen toegang tot deze administratie.'; end if;
  if p_pad is null or position(p_org || '/' in p_pad) <> 1 then raise exception 'Het dossier staat niet in de map van deze administratie.'; end if;
  update public.maandafsluitingen a
     set zip_pad = p_pad, zip_bytes = p_bytes, zip_gemaakt_op = now()
   where a.org_id = p_org and a.maand = v_maand and a.status in ('vastgesteld', 'verstuurd');
  if not found then raise exception 'Stel de maand eerst vast voordat je het dossier bewaart.'; end if;
  return public.fin_maand(v_maand, p_org);
end;
$$;

-- Na het versturen van de mail aan de boekhouder.
create or replace function public.fin_maand_verstuurd(p_maand date, p_naar text, p_org text default public.my_primary_org())
returns jsonb language plpgsql security definer set search_path to 'public' as $$
declare
  v_maand date := date_trunc('month', p_maand)::date;
begin
  if p_org is null or not public.fin_toegang(p_org) then raise exception 'Je hebt geen toegang tot deze administratie.'; end if;
  update public.maandafsluitingen a
     set status = 'verstuurd', verstuurd_op = now(), verstuurd_naar = p_naar, verstuurd_door = auth.uid()
   where a.org_id = p_org and a.maand = v_maand and a.status in ('vastgesteld', 'verstuurd') and a.zip_pad is not null;
  if not found then raise exception 'Er is nog geen dossier voor deze maand om te versturen.'; end if;
  return public.fin_maand(v_maand, p_org);
end;
$$;

-- Het e-mailadres van de boekhouder bewaren.
create or replace function public.fin_zet_boekhouder(p_email text, p_org text default public.my_primary_org())
returns text language plpgsql security definer set search_path to 'public' as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if p_org is null or not public.fin_toegang(p_org) then raise exception 'Je hebt geen toegang tot deze administratie.'; end if;
  if v_email <> '' and v_email !~ '^[^@\s,;]+@[^@\s,;]+\.[a-z]{2,}$' then
    raise exception 'Dit is geen geldig e-mailadres. Controleer het adres van de boekhouder.';
  end if;
  update public.organisaties set boekhoud_email = nullif(v_email, '') where id = p_org;
  return nullif(v_email, '');
end;
$$;

revoke all on function public.fin_toegang(text) from public, anon;
revoke all on function public.fin_maand(date, text) from public, anon;
revoke all on function public.fin_maand_vaststellen(date, text) from public, anon;
revoke all on function public.fin_maand_heropen(date, text) from public, anon;
revoke all on function public.fin_maand_dossier(date, text, bigint, text) from public, anon;
revoke all on function public.fin_maand_verstuurd(date, text, text) from public, anon;
revoke all on function public.fin_zet_boekhouder(text, text) from public, anon;
grant execute on function public.fin_toegang(text) to authenticated, service_role;
grant execute on function public.fin_maand(date, text) to authenticated, service_role;
grant execute on function public.fin_maand_vaststellen(date, text) to authenticated, service_role;
grant execute on function public.fin_maand_heropen(date, text) to authenticated, service_role;
grant execute on function public.fin_maand_dossier(date, text, bigint, text) to authenticated, service_role;
grant execute on function public.fin_maand_verstuurd(date, text, text) to authenticated, service_role;
grant execute on function public.fin_zet_boekhouder(text, text) to authenticated, service_role;
