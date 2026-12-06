-- Metric: uptime over a continuous run, from the uploads stored in Supabase.
-- The gateway uploads about every 5 s. A gap longer than 15 s (3 x upload interval)
-- counts as downtime. Run in Supabase -> SQL Editor; set the device and run window.
with params as (
    select 'tracker-01'::text                          as device,
           timestamptz '2026-12-05 08:30:00+07'         as run_start,
           timestamptz '2026-12-05 16:30:00+07'         as run_end,
           interval '15 seconds'                        as max_gap
), rows as (
    select r.received_at,
           lag(r.received_at) over (order by r.received_at) as previous_at
    from public.solar_readings r, params p
    where r.device_id = p.device and r.received_at between p.run_start and p.run_end
), gaps as (
    select received_at - previous_at as gap, previous_at
    from rows, params p
    where previous_at is not null and received_at - previous_at > p.max_gap
)
select
    (select count(*) from rows)                                             as uploads,
    round(extract(epoch from p.run_end - p.run_start) / 3600, 2)            as run_hours,
    (select count(*) from gaps)                                             as outages,
    round(coalesce((select extract(epoch from sum(gap)) from gaps), 0) / 60, 1) as downtime_minutes,
    round(100 * (1 - coalesce((select extract(epoch from sum(gap)) from gaps), 0)
                     / extract(epoch from p.run_end - p.run_start)), 2)     as uptime_pct,
    (select max(gap) from gaps)                                             as longest_outage
from params p;

-- List each outage (for the report / to match with the failure tests you did on purpose):
-- select previous_at as outage_started, gap as duration from gaps order by previous_at;
