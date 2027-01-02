-- Afsluiten gaat per kwartaal in plaats van per maand.
-- De kolom 'maand' en de sleutel 'maand' blijven bestaan en bevatten nu de eerste dag van het kwartaal.
do $mig$
declare
  r record;
  v_def text;
begin
  if exists (select 1 from public.maandafsluitingen a where a.maand <> date_trunc('quarter', a.maand)::date) then
    raise exception 'Er staan afsluitingen per maand die niet op een kwartaalgrens vallen; eerst nakijken.';
  end if;
  for r in select c.conname from pg_constraint c
            where c.conrelid = 'public.maandafsluitingen'::regclass and c.contype = 'c'
              and pg_get_constraintdef(c.oid) like '%date_trunc(''month''%' loop
    execute format('alter table public.maandafsluitingen drop constraint %I', r.conname);
  end loop;
  if not exists (select 1 from pg_constraint c where c.conrelid = 'public.maandafsluitingen'::regclass and c.conname = 'maandafsluitingen_kwartaal_check') then
    alter table public.maandafsluitingen add constraint maandafsluitingen_kwartaal_check check (maand = date_trunc('quarter', maand)::date);
  end if;
  for r in select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public'
              and p.proname in ('fin_maand_data', 'fin_maand', 'fin_maand_vaststellen', 'fin_maand_heropen', 'fin_maand_dossier', 'fin_maand_verstuurd') loop
    v_def := pg_get_functiondef(r.oid);
    v_def := replace(v_def, $a$(p_maand + interval '1 month')$a$, $b$(p_maand + interval '3 months')$b$);
    v_def := replace(v_def, $a$(v_maand + interval '1 month')$a$, $b$(v_maand + interval '3 months')$b$);
    v_def := replace(v_def, $a$date_trunc('month', p_maand)$a$, $b$date_trunc('quarter', p_maand)$b$);
    v_def := replace(v_def, $a$date_trunc('month', min(f.datum))$a$, $b$date_trunc('quarter', min(f.datum))$b$);
    v_def := replace(v_def, 'Deze maand is nog niet afgelopen. Vaststellen kan vanaf de eerste dag van de volgende maand.',
                            'Dit kwartaal is nog niet afgelopen. Vaststellen kan vanaf de eerste dag van het volgende kwartaal.');
    v_def := replace(v_def, 'Deze maand is al vastgesteld. Heropen de maand om opnieuw vast te stellen.',
                            'Dit kwartaal is al vastgesteld. Heropen het kwartaal om opnieuw vast te stellen.');
    v_def := replace(v_def, 'Stel de maand eerst vast', 'Stel het kwartaal eerst vast');
    v_def := replace(v_def, 'voor deze maand om te versturen', 'voor dit kwartaal om te versturen');
    execute v_def;
  end loop;
end
$mig$;
