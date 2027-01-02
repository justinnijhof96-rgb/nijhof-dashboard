-- Maand afsluiten: contracten (betalen in termijnen) meenemen bij de verkoop waar ze bij horen.
-- Past fin_maand_data aan: elke verkoop krijgt 'ct' = [{nr, pdf, getekend}] uit public.contracten.
do $mig$
declare
  v_def text;
begin
  select pg_get_functiondef('public.fin_maand_data(text, date)'::regprocedure) into v_def;
  if position('''ct'', ct.j' in v_def) = 0 then
    v_def := replace(v_def,
      $a$'gf', gf.j,$a$,
      $b$'gf', gf.j,
             'ct', ct.j,$b$);
    v_def := replace(v_def,
      $a$    left join lateral (
      select nullif(sum(t.bedrag), 0) as bedrag from public.termijnen t$a$,
      $b$    left join lateral (
      select jsonb_agg(jsonb_build_object('nr', c.contractnummer, 'pdf', nullif(coalesce(nullif(c.pdf_url, ''), c.pdf_url_blanco), ''),
                                          'getekend', coalesce(c.ondertekend, false)) order by c.aangemaakt_op) as j
      from public.contracten c
      where v.id is not null and c.org_id = p_org and c.verkoop_id = v.id) ct on true
    left join lateral (
      select nullif(sum(t.bedrag), 0) as bedrag from public.termijnen t$b$);
    if position('''ct'', ct.j' in v_def) = 0 or position('public.contracten c' in v_def) = 0 then
      raise exception 'fin_maand_data heeft een andere vorm dan verwacht; niets aangepast.';
    end if;
    execute v_def;
  end if;
end
$mig$;
