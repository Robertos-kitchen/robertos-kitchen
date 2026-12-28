-- Food cost, one saved line a day (28 Dec 2026, Francesco: "Build it").
-- The figures are food-cost.html's own (dishes sold x recipe cost); the 09:00 task saves them
-- through food_cost_save(). Everybody may read, nobody may write the table directly.
-- <INGEST_SHA256> is the sha-256 of the task's secret; the real value is only in the database.
create table if not exists public.food_cost_days (
  day          date primary key,
  food_net     numeric not null,
  lunch_net    numeric,              -- null: lunch and dinner not split that day
  dinner_net   numeric,
  cost         numeric not null,
  lunch_cost   numeric,
  dinner_cost  numeric,
  uncosted_net numeric not null default 0,  -- food sales with no recipe cost behind them
  bread_missing boolean not null default false,  -- bread rung, but no recipe linked to it
  missing      jsonb not null default '[]'::jsonb,
  saved_at     timestamptz not null default now()
);
alter table public.food_cost_days enable row level security;
create policy food_cost_days_read on public.food_cost_days for select using (true);
revoke all on public.food_cost_days from anon, authenticated;
grant select on public.food_cost_days to anon, authenticated;

-- A new day is added; the last 7 days are worked out again (a chef may link a dish late);
-- an older day keeps the figure it was saved with.
create or replace function public.food_cost_save(p_secret text, p_days jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions as $function$
declare d jsonb; t date := (now() at time zone 'Asia/Dubai')::date; dd date;
        added int := 0; again int := 0; kept int := 0; refused jsonb := '[]'::jsonb; was boolean;
begin
  if encode(extensions.digest(coalesce(p_secret,''), 'sha256'), 'hex') <> '<INGEST_SHA256>' then
    raise exception 'not allowed';
  end if;
  for d in select * from jsonb_array_elements(p_days) loop
    dd := (d->>'day')::date;
    if dd is null or dd >= t or dd < t - 60 or coalesce((d->>'food_net')::numeric, 0) <= 0
       or (d->>'cost')::numeric is null or (d->>'cost')::numeric < 0 then
      refused := refused || jsonb_build_array(d->>'day'); continue;
    end if;
    was := exists (select 1 from food_cost_days where day = dd);
    if was and dd < t - 7 then kept := kept + 1; continue; end if;
    insert into food_cost_days (day, food_net, lunch_net, dinner_net, cost, lunch_cost, dinner_cost, uncosted_net, bread_missing, missing, saved_at)
    values (dd, (d->>'food_net')::numeric, (d->>'lunch_net')::numeric, (d->>'dinner_net')::numeric, (d->>'cost')::numeric,
            (d->>'lunch_cost')::numeric, (d->>'dinner_cost')::numeric, coalesce((d->>'uncosted_net')::numeric, 0),
            coalesce((d->>'bread_missing')::boolean, false), coalesce(d->'missing', '[]'::jsonb), now())
    on conflict (day) do update set food_net = excluded.food_net, lunch_net = excluded.lunch_net, dinner_net = excluded.dinner_net,
      cost = excluded.cost, lunch_cost = excluded.lunch_cost, dinner_cost = excluded.dinner_cost, uncosted_net = excluded.uncosted_net,
      bread_missing = excluded.bread_missing, missing = excluded.missing, saved_at = now();
    if was then again := again + 1; else added := added + 1; end if;
  end loop;
  return jsonb_build_object('added', added, 'worked_out_again', again, 'kept', kept, 'refused', refused);
end $function$;
revoke all on function public.food_cost_save(text, jsonb) from public;
grant execute on function public.food_cost_save(text, jsonb) to anon, authenticated;
