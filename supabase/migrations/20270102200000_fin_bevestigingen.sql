-- Controle (financieel dashboard): "klopt zo"-bevestigingen bij vragen in de takenlijst,
-- zodat een bevestiging op de telefoon ook op de computer is afgehandeld.
create table if not exists public.fin_bevestigingen (
  org_id text not null default public.my_primary_org(),
  sleutel text not null check (char_length(sleutel) between 3 and 200),
  bevestigd_op timestamptz not null default now(),
  user_id uuid default auth.uid(),
  primary key (org_id, sleutel)
);
alter table public.fin_bevestigingen enable row level security;
revoke all on public.fin_bevestigingen from anon, public;
grant select, insert, delete on public.fin_bevestigingen to authenticated;
grant all on public.fin_bevestigingen to service_role;
drop policy if exists fin_bevestigingen_select_org on public.fin_bevestigingen;
create policy fin_bevestigingen_select_org on public.fin_bevestigingen for select to authenticated
  using (org_id in (select public.my_org_ids()));
drop policy if exists fin_bevestigingen_insert_org on public.fin_bevestigingen;
create policy fin_bevestigingen_insert_org on public.fin_bevestigingen for insert to authenticated
  with check (org_id in (select public.my_org_ids()));
drop policy if exists fin_bevestigingen_delete_org on public.fin_bevestigingen;
create policy fin_bevestigingen_delete_org on public.fin_bevestigingen for delete to authenticated
  using (org_id in (select public.my_org_ids()));
