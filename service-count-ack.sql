-- Service Count: the chefs' sign-off, mid-service and end of night (Antonio, Send feedback 12 Dec 2026, inbox 1342c9f6).
-- Run on Robertos-Kitchen 14 Dec 2026 (migration service_count_ack). Additive: service_count_sheet is unchanged.
-- doc = the count as it was when signed. Written only by service_count_sign, which checks the employee number
-- (or a master code) on the server; signing again replaces that person's earlier signature for that count.
create table if not exists public.service_count_ack (
  biz_date date not null,
  slot text not null check (slot in ('mid','night')),
  staff_id uuid not null,
  name text not null,
  designation text,
  signed_at timestamptz not null default now(),
  doc jsonb not null,
  primary key (biz_date, slot, staff_id)
);
alter table public.service_count_ack enable row level security;
drop policy if exists sca_read on public.service_count_ack;
create policy sca_read on public.service_count_ack for select to anon, authenticated using (true);
revoke insert, update, delete, truncate on public.service_count_ack from anon, authenticated;
grant select on public.service_count_ack to anon, authenticated;

create or replace function public.service_count_sign(p_date date, p_slot text, p_code text, p_staff uuid default null)
returns jsonb language plpgsql security definer set search_path to 'public' as $function$
declare m master_codes; s staff; d jsonb; t timestamptz := now();
begin
  if p_slot is null or p_slot not in ('mid','night') then raise exception 'service_count_sign: bad slot'; end if;
  if p_date is distinct from ((now() at time zone 'Asia/Dubai') - interval '6 hours')::date then
    return jsonb_build_object('ok', false, 'why', 'day');
  end if;
  m := public.master_row(p_code);
  if m.sid is not null then
    s.id := m.sid; s.name := m.name;
    select designation into s.designation from staff where id = m.sid;
  else
    select * into s from staff where active and btrim(coalesce(emp_id,'')) <> '' and btrim(emp_id) = btrim(coalesce(p_code,'')) limit 1;
    if s.id is null then return jsonb_build_object('ok', false, 'why', 'code'); end if;
    if p_staff is not null and s.id <> p_staff then return jsonb_build_object('ok', false, 'why', 'other'); end if;
  end if;
  select doc into d from service_count_sheet where biz_date = p_date and slot = p_slot for share;
  if d is null or not exists (select 1 from jsonb_each(d) e where btrim(coalesce(e.value->>'kg','')) <> '' or btrim(coalesce(e.value->>'portions','')) <> '') then
    return jsonb_build_object('ok', false, 'why', 'empty');
  end if;
  insert into service_count_ack(biz_date, slot, staff_id, name, designation, signed_at, doc)
  values (p_date, p_slot, s.id, s.name, s.designation, t, d)
  on conflict (biz_date, slot, staff_id) do update set name = excluded.name, designation = excluded.designation, signed_at = excluded.signed_at, doc = excluded.doc;
  return jsonb_build_object('ok', true, 'staff_id', s.id, 'name', s.name, 'signed_at', t);
end $function$;
revoke all on function public.service_count_sign(date, text, text, uuid) from public;
grant execute on function public.service_count_sign(date, text, text, uuid) to anon, authenticated;
