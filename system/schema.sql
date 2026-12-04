-- Run once in Supabase SQL Editor. These new tables preserve old project tables.
create table if not exists public.solar_readings (
    id uuid primary key,
    device_id text not null,
    received_at timestamptz not null default now(),
    payload jsonb not null
);
create index if not exists solar_readings_device_time
    on public.solar_readings (device_id, received_at desc, id desc);

create table if not exists public.solar_reports (
    device_id text primary key,
    last_sent_at timestamptz not null,
    discord_message_id text not null
);

alter table public.solar_readings enable row level security;
alter table public.solar_reports enable row level security;
revoke all on public.solar_readings, public.solar_reports from anon, authenticated;
grant select, insert on public.solar_readings to service_role;
grant select, insert, update on public.solar_reports to service_role;

create table if not exists public.solar_emergency_stops (
    device_id text primary key,
    stopped_at timestamptz not null default now()
);
alter table public.solar_emergency_stops enable row level security;
revoke all on public.solar_emergency_stops from anon, authenticated;
grant select, insert on public.solar_emergency_stops to service_role;

create or replace function public.solar_dashboard_series(p_device_id text, p_day date)
returns jsonb
language sql
stable
set search_path = ''
as $$
    with bounds as (
        select (p_day - 6)::timestamp at time zone 'Asia/Bangkok' as first_day,
               p_day::timestamp at time zone 'Asia/Bangkok' as today,
               (p_day + 1)::timestamp at time zone 'Asia/Bangkok' as next_day
    ), samples as (
        select r.received_at as at,
               (r.payload->>'panel_voltage_v')::double precision *
                   (r.payload->>'panel_current_ma')::double precision / 1000 as power_w,
               (r.payload->>'temperature_c')::double precision as temperature_c,
               (r.payload->>'humidity_pct')::double precision as humidity_pct,
               (r.payload->>'ambient_light_lux')::double precision as light_lux,
               (r.payload->>'rain_detected')::boolean as wet
        from public.solar_readings r cross join bounds b
        where r.device_id = p_device_id
          and r.received_at >= b.first_day - interval '2 minutes'
          and r.received_at < least(b.next_day, now())
    ), chart as (
        select date_trunc('minute', at) -
                   (extract(minute from at)::integer % 5) * interval '1 minute' as at,
               avg(power_w) as power_w, avg(temperature_c) as temperature_c,
               avg(humidity_pct) as humidity_pct, avg(light_lux) as light_lux,
               bool_or(wet) as wet
        from samples cross join bounds
        where at >= today
        group by 1
    ), segments as (
        select at, power_w, lag(at) over chronological as previous_at,
               lag(power_w) over chronological as previous_w
        from samples
        window chronological as (order by at)
    ), days as (
        select p_day - d.offset_days as day
        from generate_series(0, 6) as d(offset_days)
    ), energy as (
        select day, sum(
            extract(epoch from least(at, day_end) - greatest(previous_at, day_start))
            * (
                previous_w + (power_w - previous_w)
                * extract(epoch from (
                    greatest(previous_at, day_start) - previous_at
                    + (least(at, day_end) - greatest(previous_at, day_start)) / 2
                )) / extract(epoch from at - previous_at)
            ) / 3600
        ) as wh
        from days
        cross join lateral (
            select day::timestamp at time zone 'Asia/Bangkok' as day_start,
                   (day + 1)::timestamp at time zone 'Asia/Bangkok' as day_end
        ) calendar
        left join segments on power_w is not null and previous_w is not null
            and at - previous_at > interval '0 seconds'
            and at - previous_at <= interval '2 minutes'
            and at > day_start and previous_at < day_end
        group by day
    )
    select jsonb_build_object(
        'samples', coalesce((select jsonb_agg(to_jsonb(c) order by c.at) from chart c), '[]'::jsonb),
        'energy', (select jsonb_agg(to_jsonb(e) order by e.day) from energy e),
        'peak', (select jsonb_build_object('at', s.at, 'power_w', s.power_w)
                 from samples s cross join bounds where s.at >= today and s.power_w is not null
                 order by s.power_w desc, s.at limit 1)
    );
$$;
revoke all on function public.solar_dashboard_series(text, date) from public, anon, authenticated;
grant execute on function public.solar_dashboard_series(text, date) to service_role;

notify pgrst, 'reload schema';
