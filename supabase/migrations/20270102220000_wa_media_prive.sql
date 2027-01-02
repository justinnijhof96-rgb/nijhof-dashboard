-- Foto's die klanten appen zijn niet langer met een losse link te openen: alleen leden van de eigen organisatie.
-- De map begint met het gesprek-id; schrijven doet alleen de functie wa-agent (service role).
update storage.buckets set public = false where id = 'wa-media';

drop policy if exists wa_media_select_org on storage.objects;
create policy wa_media_select_org on storage.objects for select to authenticated
using (
  bucket_id = 'wa-media'
  and (storage.foldername(name))[1] in (
    select g.id::text from public.wa_gesprekken g where g.org_id in (select public.my_org_ids())
  )
);
