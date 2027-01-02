-- Een factuur die in twee keer wordt afgeschreven (Marktplaats: 59,94 = 9,99 + 49,95) koppelt nu vanzelf.
-- Een stuk mag normaal aan een bankregel hangen; alleen zo'n deelbetaling (deel = true) valt daarbuiten.
alter table public.bank_koppelingen add column if not exists deel boolean not null default false;

drop index if exists public.bank_koppelingen_een_regel_per_stuk;
create unique index bank_koppelingen_een_regel_per_stuk on public.bank_koppelingen (org_id, soort, ref)
  where (not voorstel and not deel);

create or replace function public.boek_match_delen(p_org text) returns integer
language plpgsql set search_path to 'public' as $f$
declare
  v_f record;
  v_a uuid; v_b uuid; v_ba numeric; v_bb numeric;
  v_n integer := 0;
begin
  for v_f in
    select f.id::text as ref, f.bedrag::numeric as bedrag, coalesce(f.datum, f.ontvangen_op::date) as dag, f.leverancier
    from public.inkoopfacturen f
    where f.org_id = p_org and f.soort = 'factuur' and f.bedrag > 0
      and not exists (select 1 from public.bank_koppelingen k where k.org_id = p_org and k.soort = 'factuur' and k.ref = f.id::text and not k.voorstel)
    order by 3, 1
  loop
    v_a := null;
    with vrij as (
      select b.id, b.bedrag, b.boekdatum, b.iban
      from public.bank_regels b
      where b.org_id = p_org and b.status = 'open' and coalesce(b.wijze, 'auto') = 'auto' and b.bedrag < 0
        and b.soort = 'incasso' and coalesce(b.iban, '') <> ''
        and b.boekdatum between v_f.dag - 14 and v_f.dag + 14
        and exists (select 1 from unnest(public.boek_woorden(v_f.leverancier)) w where b.zoek like '%' || w || '%')
    )
    select x.id, y.id, -x.bedrag, -y.bedrag into v_a, v_b, v_ba, v_bb
    from vrij x join vrij y on y.iban = x.iban and x.id < y.id and abs(x.boekdatum - y.boekdatum) <= 7
    where -(x.bedrag + y.bedrag) = v_f.bedrag
    order by abs(x.boekdatum - v_f.dag) + abs(y.boekdatum - v_f.dag), x.boekdatum, x.id, y.id
    limit 1;
    if v_a is not null then
      insert into public.bank_koppelingen (org_id, regel_id, soort, ref, bedrag, deel)
      values (p_org, v_a, 'factuur', v_f.ref, v_ba, true), (p_org, v_b, 'factuur', v_f.ref, v_bb, true);
      update public.bank_regels b set status = 'gekoppeld', rubriek = 'factuur', toelichting = 'Deel van een factuur die in twee keer is afgeschreven',
             regel = 'stuk_delen', bijgewerkt_op = now() where b.id in (v_a, v_b);
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end
$f$;
revoke all on function public.boek_match_delen(text) from public, anon, authenticated;
grant execute on function public.boek_match_delen(text) to service_role;

-- Aanroepen vanuit boek_match, na de gewone facturen en voor de onthouden keuzes
do $d$
declare v_def text; v_oud text := '  -- 4. Onthouden keuzes';
begin
  select pg_get_functiondef('public.boek_match(text)'::regprocedure) into v_def;
  if position('boek_match_delen' in v_def) = 0 then
    if (length(v_def) - length(replace(v_def, v_oud, ''))) / length(v_oud) <> 1 then
      raise exception 'boek_match ziet er anders uit dan verwacht';
    end if;
    execute replace(v_def, v_oud, E'  -- 3b. Een factuur die in twee keer is afgeschreven\n  perform public.boek_match_delen(p_org);\n\n' || v_oud);
  end if;
end
$d$;
