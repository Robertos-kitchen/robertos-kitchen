-- Service Count: the list and its sections change only with the kitchen code (Antonio, Send feedback
-- 14 Dec 2026, inbox 29b02bc4). Additive: no table, policy or older function is changed.
--   service_count_edit_check(code)        → the name the code belongs to, or error 28000 'Wrong code'
--   service_count_edit(code, op, args)    → checks the code (svc_check: kitchen code or a master code), then
--   service_count_edit_apply(op, args)    → does the one change. NOT callable from the app, only through the one above.
create or replace function public.service_count_edit_apply(p_op text, p_a jsonb) returns void
language plpgsql security definer set search_path to 'public' as $f$
declare nm text := btrim(regexp_replace(coalesce(p_a->>'name',''), '\s+', ' ', 'g'));
        v_id uuid := nullif(p_a->>'id','')::uuid; sec text := p_a->>'section'; was text; hit uuid; n int;
begin
  -- one change to the list at a time, so two tablets can never interleave an order
  perform pg_advisory_xact_lock(hashtext('service_count_edit'));
  if p_op = 'item_add' then
    if nm = '' or length(nm) > 60 then raise exception 'bad name'; end if;
    if not exists (select 1 from service_count_sections where name = sec and active) then raise exception 'section not found'; end if;
    if exists (select 1 from service_count_items where section = sec and active and lower(name) = lower(nm)) then return; end if;
    select coalesce(max(sort_order),0) + 1 into n from service_count_items where section = sec and active;
    -- a line taken off by mistake and typed again comes back as itself, with the numbers it had
    select id into hit from service_count_items where section = sec and not active and lower(name) = lower(nm) order by created_at desc limit 1;
    if hit is not null then update service_count_items set active = true, name = nm, sort_order = n where id = hit;
    else insert into service_count_items (section, name, sort_order) values (sec, nm, n); end if;
  elsif p_op = 'item_off' then
    update service_count_items set active = false where id = v_id;
    if not found then raise exception 'line not found'; end if;
  elsif p_op = 'item_order' then
    -- args.sections = [{name, ids:[…]}]: every line named lands in that section, in that order
    if exists (select 1 from jsonb_array_elements(p_a->'sections') s
               where not exists (select 1 from service_count_sections x where x.name = s->>'name' and x.active)) then raise exception 'section not found'; end if;
    update service_count_items i set section = t.sec, sort_order = t.o
      from (select s->>'name' sec, e.id::uuid id, e.o from jsonb_array_elements(p_a->'sections') s,
                   jsonb_array_elements_text(s->'ids') with ordinality e(id, o)) t
     where i.id = t.id and i.active;
    -- a line another tablet added in the meantime is kept, after the ones just placed
    update service_count_items i set sort_order = r.o from (
      select i2.id, jsonb_array_length(s->'ids') + row_number() over (partition by i2.section order by i2.sort_order, i2.created_at) o
        from jsonb_array_elements(p_a->'sections') s join service_count_items i2 on i2.section = s->>'name' and i2.active
       where not exists (select 1 from jsonb_array_elements(p_a->'sections') s3 where s3->'ids' ? i2.id::text)) r
     where i.id = r.id;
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
end $f$;
revoke all on function public.service_count_edit_apply(text, jsonb) from public, anon, authenticated;

create or replace function public.service_count_edit_check(p_code text) returns text
language sql stable security definer set search_path to 'public' as $f$ select public.svc_check(p_code); $f$;

create or replace function public.service_count_edit(p_code text, p_op text, p_a jsonb default '{}'::jsonb) returns text
language plpgsql security definer set search_path to 'public' as $f$
declare w text := public.svc_check(p_code);
begin
  perform public.service_count_edit_apply(p_op, coalesce(p_a, '{}'::jsonb));
  return w;
end $f$;
revoke all on function public.service_count_edit(text, text, jsonb), public.service_count_edit_check(text) from public;
grant execute on function public.service_count_edit(text, text, jsonb), public.service_count_edit_check(text) to anon, authenticated;
