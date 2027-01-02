-- Facturen en contracten waren zonder login leesbaar (PDF's en de tabel contracten).
-- Niets gebruikt die open toegang: dashboard en verkoopapp werken ingelogd (regels per organisatie),
-- de tekenpagina loopt via de serverfunctie teken-contract met de dienstsleutel.
-- Terugzetten, mocht het nodig zijn:
--   create policy facturen_pdf_read_all on storage.objects for select to public using (bucket_id = 'facturen-pdf');
--   create policy contracten_pdf_read_all on storage.objects for select to public using (bucket_id = 'contracten-pdf');
--   create policy contracten_select_via_token on public.contracten for select to anon using (ondertekend_token is not null);
drop policy if exists facturen_pdf_read_all on storage.objects;
drop policy if exists contracten_pdf_read_all on storage.objects;
drop policy if exists contracten_select_via_token on public.contracten;
