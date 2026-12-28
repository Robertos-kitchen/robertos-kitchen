-- Kitchen Docs (28 Dec 2026) - Antonio, Send feedback 199970f3: one place for the documents the
-- kitchen needs, to open and print, plus ready-made sheets such as the Dish Development Sheet.
-- Everything goes through the kdoc_* functions, signed with the employee ID (learn_who, so master
-- codes work). A file can only be uploaded to a path handed out by kdoc_ticket.
create table if not exists public.kdoc_docs (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('ready','doc')),
  title text not null check (char_length(btrim(title)) between 2 and 90),
  path text not null unique,
  mime text not null,
  bytes bigint not null,
  added_by uuid,
  added_name text not null,
  added_at timestamptz not null default now(),
  removed_at timestamptz,
  removed_name text
);
create table if not exists public.kdoc_tickets (
  path text primary key,
  by_id uuid not null,
  created_at timestamptz not null default now()
);
alter table public.kdoc_docs enable row level security;
alter table public.kdoc_tickets enable row level security;
revoke all on public.kdoc_docs, public.kdoc_tickets from anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('kitchen-docs', 'kitchen-docs', true, 20971520, array[
  'application/pdf','image/jpeg','image/png',
  'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'])
on conflict (id) do nothing;

create or replace function public.kdoc_ticket_ok(p_path text) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select exists (select 1 from kdoc_tickets where path = p_path and created_at > now() - interval '1 hour')
$$;
create policy kitchen_docs_add on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'kitchen-docs' and public.kdoc_ticket_ok(name));

create or replace function public.kdoc_can_all(s staff) returns boolean
language sql stable security definer set search_path to 'public' as $$
  select coalesce(train_is_editor(s.id), false) or coalesce(train_is_exec(s.designation), false)
$$;

create or replace function public.kdoc_list(p_emp text) returns jsonb
language plpgsql stable security definer set search_path to 'public' as $$
declare s staff; v_all boolean;
begin
  s := learn_who(p_emp); v_all := kdoc_can_all(s);
  return jsonb_build_object('name', s.name, 'docs', coalesce((
    select jsonb_agg(jsonb_build_object('id', d.id, 'kind', d.kind, 'title', d.title, 'path', d.path,
        'mime', d.mime, 'bytes', d.bytes, 'by', d.added_name, 'at', d.added_at,
        'mine', v_all or d.added_by is not distinct from s.id,
        'removed', d.removed_at, 'removed_by', d.removed_name) order by lower(d.title))
      from kdoc_docs d
     where d.removed_at is null or v_all or d.added_by is not distinct from s.id), '[]'::jsonb));
end $$;

create or replace function public.kdoc_ticket(p_emp text, p_ext text) returns text
language plpgsql security definer set search_path to 'public' as $$
declare s staff; v text;
begin
  s := learn_who(p_emp);
  if lower(coalesce(p_ext,'')) not in ('pdf','jpg','png','doc','docx','xls','xlsx') then
    raise exception 'bad_type' using errcode = 'P0001'; end if;
  if (select count(*) from kdoc_tickets where by_id = s.id and created_at > now() - interval '1 hour') >= 40 then
    raise exception 'too_many' using errcode = 'P0001'; end if;
  v := gen_random_uuid()::text || '.' || lower(p_ext);
  insert into kdoc_tickets(path, by_id) values (v, s.id);
  return v;
end $$;

create or replace function public.kdoc_add(p_emp text, p_path text, p_title text, p_kind text) returns uuid
language plpgsql security definer set search_path to 'public' as $$
declare s staff; m jsonb; v uuid;
begin
  s := learn_who(p_emp);
  if char_length(btrim(coalesce(p_title,''))) not between 2 and 90 then raise exception 'no_title' using errcode = 'P0001'; end if;
  if coalesce(p_kind,'') not in ('ready','doc') then raise exception 'bad_kind' using errcode = 'P0001'; end if;
  if not exists (select 1 from kdoc_tickets where path = p_path and by_id = s.id) then
    raise exception 'no_file' using errcode = 'P0001'; end if;
  select o.metadata into m from storage.objects o where o.bucket_id = 'kitchen-docs' and o.name = p_path;
  if m is null then raise exception 'no_file' using errcode = 'P0001'; end if;
  insert into kdoc_docs(kind, title, path, mime, bytes, added_by, added_name)
  values (p_kind, btrim(p_title), p_path, m->>'mimetype', (m->>'size')::bigint, s.id, s.name) returning id into v;
  delete from kdoc_tickets where path = p_path;
  return v;
end $$;

create or replace function public.kdoc_mine(p_emp text, p_id uuid) returns staff
language plpgsql stable security definer set search_path to 'public' as $$
declare s staff; d kdoc_docs;
begin
  s := learn_who(p_emp);
  select * into d from kdoc_docs where id = p_id;
  if d.id is null then raise exception 'no_doc' using errcode = 'P0001'; end if;
  if not (kdoc_can_all(s) or d.added_by is not distinct from s.id) then raise exception 'not_allowed' using errcode = 'P0001'; end if;
  return s;
end $$;

create or replace function public.kdoc_edit(p_emp text, p_id uuid, p_title text, p_kind text) returns boolean
language plpgsql security definer set search_path to 'public' as $$
declare s staff;
begin
  s := kdoc_mine(p_emp, p_id);
  if char_length(btrim(coalesce(p_title,''))) not between 2 and 90 then raise exception 'no_title' using errcode = 'P0001'; end if;
  if coalesce(p_kind,'') not in ('ready','doc') then raise exception 'bad_kind' using errcode = 'P0001'; end if;
  update kdoc_docs set title = btrim(p_title), kind = p_kind where id = p_id;
  return true;
end $$;

create or replace function public.kdoc_remove(p_emp text, p_id uuid, p_back boolean) returns boolean
language plpgsql security definer set search_path to 'public' as $$
declare s staff;
begin
  s := kdoc_mine(p_emp, p_id);
  update kdoc_docs set removed_at = case when p_back then null else now() end,
                       removed_name = case when p_back then null else s.name end where id = p_id;
  return true;
end $$;

revoke all on function public.kdoc_mine(text, uuid), public.kdoc_can_all(staff) from public, anon, authenticated;
grant execute on function public.kdoc_ticket_ok(text), public.kdoc_list(text), public.kdoc_ticket(text, text),
  public.kdoc_add(text, text, text, text), public.kdoc_edit(text, uuid, text, text),
  public.kdoc_remove(text, uuid, boolean) to anon, authenticated;
