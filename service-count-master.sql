-- Service Count: the master item list (Antonio, Send feedback 14 Dec 2026, inbox d53bb0a2).
-- One item = one row in service_count_items = ONE count per session, whatever number of sections show it
-- (the count sheet is keyed on the item id and is not touched here). Additive:
--   service_count_items.unit / photo_at   how the item is counted, and when its photo last changed
--   service_count_places                  which sections show the item, and where in each (was: one section by name)
--   service_count_photos                  a small photo per item, kept apart so the 20-second refresh stays light
-- items.section / sort_order are kept in step with the item's first section, for a screen still on the old build.
-- Everything is written only by service_count_edit (kitchen code or master code), through service_count_edit_apply.
alter table public.service_count_items add column if not exists unit text not null default 'both';
alter table public.service_count_items add column if not exists photo_at timestamptz;
alter table public.service_count_items drop constraint if exists service_count_items_unit_ck;
alter table public.service_count_items add constraint service_count_items_unit_ck check (unit in ('both','kg','portions','pcs'));

create table if not exists public.service_count_places (
  item_id uuid not null references public.service_count_items(id) on delete cascade,
  section_id uuid not null references public.service_count_sections(id) on delete cascade,
  sort_order integer not null default 0,
  primary key (item_id, section_id)
);
create index if not exists service_count_places_section_idx on public.service_count_places (section_id, sort_order);
alter table public.service_count_places enable row level security;
drop policy if exists scp_read on public.service_count_places;
create policy scp_read on public.service_count_places for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.service_count_places from anon, authenticated;
grant select on public.service_count_places to anon, authenticated;

create table if not exists public.service_count_photos (
  item_id uuid primary key references public.service_count_items(id) on delete cascade,
  data text not null check (data like 'data:image/jpeg;base64,%' and length(data) <= 80000),
  updated_at timestamptz not null default now()
);
alter table public.service_count_photos enable row level security;
drop policy if exists scph_read on public.service_count_photos;
create policy scph_read on public.service_count_photos for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.service_count_photos from anon, authenticated;
grant select on public.service_count_photos to anon, authenticated;

insert into public.service_count_places (item_id, section_id, sort_order)
select i.id, s.id, i.sort_order from public.service_count_items i join public.service_count_sections s on s.name = i.section
on conflict do nothing;

create or replace function public.service_count_edit_apply(p_op text, p_a jsonb) returns void
language plpgsql security definer set search_path to 'public' as $f$
declare nm text := btrim(regexp_replace(coalesce(p_a->>'name',''), '\s+', ' ', 'g'));
        v_id uuid := nullif(p_a->>'id','')::uuid; sec text := p_a->>'section'; v_sec uuid; was text; hit uuid; n int; ph text;
begin
  -- one change to the list at a time, so two tablets can never interleave an order
  perform pg_advisory_xact_lock(hashtext('service_count_edit'));
  if p_op = 'item_add' then
    -- a name typed into a section. An item already on the master list is shown there too: same item, same count
    if nm = '' or length(nm) > 60 then raise exception 'bad name'; end if;
    select id into v_sec from service_count_sections where name = sec and active;
    if v_sec is null then raise exception 'section not found'; end if;
    select id into hit from service_count_items where lower(name) = lower(nm)
      order by active desc, (section = sec) desc, created_at desc limit 1;
    if hit is null then
      insert into service_count_items (section, name, sort_order) values (sec, nm, 0) returning id into hit;
    elsif not (select active from service_count_items where id = hit) then
      -- a line taken off by mistake and typed again comes back as itself, with the numbers it had, in this section
      delete from service_count_places where item_id = hit;
      update service_count_items set active = true, name = nm where id = hit;
    end if;
    select coalesce(max(p.sort_order),0) + 1 into n from service_count_places p where p.section_id = v_sec;
    insert into service_count_places (item_id, section_id, sort_order) values (hit, v_sec, n) on conflict do nothing;
  elsif p_op = 'item_save' then
    -- the master list's own form: name, unit, sections and photo in one go. id null = a new item
    if nm = '' or length(nm) > 60 then raise exception 'bad name'; end if;
    if coalesce(p_a->>'unit','') not in ('both','kg','portions','pcs') then raise exception 'bad unit'; end if;
    if exists (select 1 from service_count_items where active and lower(name) = lower(nm) and id is distinct from v_id)
       and not exists (select 1 from service_count_items where id = v_id and lower(name) = lower(nm)) then
      raise exception 'name taken' using errcode = '23505'; end if;
    if v_id is null then
      select id into v_id from service_count_items where not active and lower(name) = lower(nm) order by created_at desc limit 1;
      if v_id is null then insert into service_count_items (section, name, sort_order) values ('', nm, 0) returning id into v_id; end if;
    end if;
    update service_count_items set name = nm, unit = p_a->>'unit', active = true where id = v_id;
    if not found then raise exception 'line not found'; end if;
    -- only sections in use are on the form, so a removed section keeps its place for "Put back"
    delete from service_count_places p using service_count_sections s
      where p.item_id = v_id and s.id = p.section_id and s.active and not (coalesce(p_a->'sections','[]'::jsonb) ? s.id::text);
    insert into service_count_places (item_id, section_id, sort_order)
      select v_id, s.id, (select coalesce(max(x.sort_order),0) + 1 from service_count_places x where x.section_id = s.id)
        from service_count_sections s where s.active and coalesce(p_a->'sections','[]'::jsonb) ? s.id::text
      on conflict do nothing;
    if p_a ? 'photo' then     -- absent = leave the photo alone, '' = take it off
      ph := coalesce(p_a->>'photo','');
      if ph = '' then delete from service_count_photos where item_id = v_id;
      else insert into service_count_photos (item_id, data) values (v_id, ph)
           on conflict (item_id) do update set data = excluded.data, updated_at = now(); end if;
      update service_count_items set photo_at = case when ph = '' then null else now() end where id = v_id;
    end if;
  elsif p_op = 'item_photo' then
    ph := coalesce(p_a->>'photo','');
    if not exists (select 1 from service_count_items where id = v_id) then raise exception 'line not found'; end if;
    if ph = '' then delete from service_count_photos where item_id = v_id;
    else insert into service_count_photos (item_id, data) values (v_id, ph)
         on conflict (item_id) do update set data = excluded.data, updated_at = now(); end if;
    update service_count_items set photo_at = case when ph = '' then null else now() end where id = v_id;
  elsif p_op = 'item_out' then
    -- out of ONE section; the item stays on the master list and in its other sections
    delete from service_count_places p using service_count_sections s where s.id = p.section_id and p.item_id = v_id and s.name = sec;
    if not found then raise exception 'line not found'; end if;
  elsif p_op = 'item_off' then
    update service_count_items set active = false where id = v_id;
    if not found then raise exception 'line not found'; end if;
  elsif p_op = 'item_order' then
    -- args.sections = [{name, ids:[…]}]: those sections show exactly those lines, in that order. A line shown in two
    -- sections is in both lists; a line that left one named section for another is in the second list only
    if exists (select 1 from jsonb_array_elements(p_a->'sections') s
               where not exists (select 1 from service_count_sections x where x.name = s->>'name' and x.active)) then raise exception 'section not found'; end if;
    delete from service_count_places p using service_count_sections s, jsonb_array_elements(p_a->'sections') a
      where s.id = p.section_id and a->>'name' = s.name and not (a->'ids' ? p.item_id::text)
        and (v_id is null or p.item_id = v_id)   -- the screen says which line was dragged; the old build does not
        and exists (select 1 from jsonb_array_elements(p_a->'sections') b where b->'ids' ? p.item_id::text);
    insert into service_count_places (item_id, section_id, sort_order)
      select i.id, s.id, min(e.o) from jsonb_array_elements(p_a->'sections') a join service_count_sections s on s.name = a->>'name',
             jsonb_array_elements_text(a->'ids') with ordinality e(id, o) join service_count_items i on i.id = e.id::uuid and i.active
       group by i.id, s.id
      on conflict (item_id, section_id) do update set sort_order = excluded.sort_order;
    -- a line another tablet added in the meantime is kept, after the ones just placed
    update service_count_places p set sort_order = r.o from (
      select p2.item_id, p2.section_id, jsonb_array_length(a->'ids') + row_number() over (partition by p2.section_id order by p2.sort_order) o
        from jsonb_array_elements(p_a->'sections') a join service_count_sections s on s.name = a->>'name'
        join service_count_places p2 on p2.section_id = s.id
       where not (a->'ids' ? p2.item_id::text)) r
     where p.item_id = r.item_id and p.section_id = r.section_id;
  elsif p_op = 'sec_add' then
    if nm = '' then raise exception 'bad name'; end if;
    insert into service_count_sections (name, sort_order) select nm, coalesce(max(sort_order),0) + 1 from service_count_sections;
  elsif p_op = 'sec_back' then
    update service_count_sections set active = true, sort_order = (select coalesce(max(sort_order),0) + 1 from service_count_sections) where id = v_id;
    if not found then raise exception 'section not found'; end if;
  elsif p_op = 'sec_off' then
    if (select count(*) from service_count_sections where active and id <> v_id) < 1 then raise exception 'last section'; end if;
    update service_count_sections set active = false where id = v_id;
    if not found then raise exception 'section not found'; end if;
  elsif p_op = 'sec_rename' then
    if nm = '' then raise exception 'bad name'; end if;
    select name into was from service_count_sections where id = v_id for update;
    if was is null then raise exception 'section not found'; end if;
    update service_count_sections set name = nm where id = v_id;
    update service_count_items set section = nm where section = was;
  elsif p_op = 'sec_order' then
    update service_count_sections s set sort_order = t.o
      from jsonb_array_elements_text(p_a->'ids') with ordinality t(id, o) where s.id = t.id::uuid;
  else raise exception 'unknown change'; end if;

  -- the old single-section columns follow the item's first section in use
  update service_count_items i set section = f.name, sort_order = f.o
    from (select distinct on (p.item_id) p.item_id, s.name, p.sort_order o
            from service_count_places p join service_count_sections s on s.id = p.section_id
           order by p.item_id, s.active desc, s.sort_order) f
   where f.item_id = i.id and (i.section, i.sort_order) is distinct from (f.name, f.o);
end $f$;
revoke all on function public.service_count_edit_apply(text, jsonb) from public, anon, authenticated;
