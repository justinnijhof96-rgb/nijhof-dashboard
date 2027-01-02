-- Inkoopbon uitbreiden: naam van de verkoper (optioneel) en de bon zelf bewaren bij het meubel.
-- Het adres van de verkoper staat al in items.locatie ("Adres waar ingekocht").
alter table public.items add column if not exists verkoper_naam text;
alter table public.items add column if not exists inkoopbon_pdf text;
comment on column public.items.verkoper_naam is 'Naam van de verkoper bij inkoop. Optioneel.';
comment on column public.items.inkoopbon_pdf is 'Pad van de inkoopbon-PDF in de map inkoop-bewijzen.';

-- Kwartaaldossier: verkoper en bewaarde bon meegeven bij inkopen en bij het verkochte meubel.
do $mig$
declare
  v_def text;
begin
  select pg_get_functiondef('public.fin_maand_data(text, date)'::regprocedure) into v_def;
  if position('''bonpdf''' in v_def) = 0 then
    v_def := replace(v_def,
      $a$'b1', nullif(i.bewijs1_url, ''), 'b2', nullif(i.bewijs2_url, ''), 'status', i.status,$a$,
      $b$'b1', nullif(i.bewijs1_url, ''), 'b2', nullif(i.bewijs2_url, ''), 'status', i.status,
             'verkoper', nullif(i.verkoper_naam, ''), 'bonpdf', nullif(i.inkoopbon_pdf, ''),$b$);
    v_def := replace(v_def,
      $a$'b1', nullif(i.bewijs1_url, ''), 'b2', nullif(i.bewijs2_url, ''), 'betaald', nullif(i.betaalmethode, '')) end)$a$,
      $b$'b1', nullif(i.bewijs1_url, ''), 'b2', nullif(i.bewijs2_url, ''), 'betaald', nullif(i.betaalmethode, ''),
                       'verkoper', nullif(i.verkoper_naam, ''), 'adres', nullif(i.locatie, ''), 'bonpdf', nullif(i.inkoopbon_pdf, '')) end)$b$);
    if (length(v_def) - length(replace(v_def, '''bonpdf''', ''))) / length('''bonpdf''') <> 2 then
      raise exception 'fin_maand_data heeft een andere vorm dan verwacht; niets aangepast.';
    end if;
    execute v_def;
  end if;
end
$mig$;
