-- Service Count: the main sections are data, not code (Antonio, Send feedback 12 Dec 2026, inbox 98095815).
-- Run on Robertos-Kitchen 14 Dec 2026 (migration service_count_sections). Additive: service_count_items and
-- service_count_sheet are unchanged; items still carry their section by name.
create table if not exists public.service_count_sections (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> '' and length(name) <= 40),
  sort_order integer not null default 0,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create unique index if not exists service_count_sections_name_key on public.service_count_sections (lower(name));
alter table public.service_count_sections enable row level security;
drop policy if exists scsec_all on public.service_count_sections;
create policy scsec_all on public.service_count_sections for all to anon, authenticated using (true) with check (true);
insert into public.service_count_sections (name, sort_order) values ('Meat',1),('Fish',2),('Business Lunch',3),('Brunch',4) on conflict do nothing;

create or replace function public.service_count_section_rename(p_id uuid, p_name text) returns void
language plpgsql set search_path to 'public' as $f$
declare old_name text; new_name text := btrim(regexp_replace(coalesce(p_name,''), '\s+', ' ', 'g'));
begin
  select name into old_name from service_count_sections where id = p_id for update;
  if old_name is null then raise exception 'section not found'; end if;
  update service_count_sections set name = new_name where id = p_id;
  update service_count_items set section = new_name where section = old_name;
end $f$;

create or replace function public.service_count_section_order(p_ids uuid[]) returns void
language sql set search_path to 'public' as $f$
  update service_count_sections s set sort_order = t.o from unnest(p_ids) with ordinality t(id, o) where s.id = t.id;
$f$;
