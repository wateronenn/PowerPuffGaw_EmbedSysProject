#!/usr/bin/env python3
"""M3 uptime, computed locally from the uploads stored in Supabase.
Reads SUPABASE_URL / SUPABASE_SECRET_KEY from system/backend/.env (never printed).

  python3 test/sql/uptime_local.py --device SolarCell_01 --start "2026-12-06 02:50" --end "2026-12-06 04:15"
Times are Thailand time (+07:00). A gap longer than --max-gap seconds counts as downtime.
Optional: --planned "03:26-03:31" ... (HH:MM-HH:MM, same day as --start) to separate deliberate outages.
"""
import argparse, os, sys
from datetime import datetime, timedelta, timezone
from pathlib import Path

import httpx

TH = timezone(timedelta(hours=7))


def load_env(path):
    env = {}
    for line in Path(path).read_text().splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip().strip('"').strip("'")
    return env


def fetch(url, key, device, start, end):
    headers = {"apikey": key}
    if key.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {key}"
    out, offset = [], 0
    with httpx.Client(timeout=30, trust_env=False) as http:
        while True:
            r = http.get(url + "/rest/v1/solar_readings", headers=headers, params={
                "select": "received_at", "device_id": f"eq.{device}",
                "and": f"(received_at.gte.{start.isoformat()},received_at.lte.{end.isoformat()})",
                "order": "received_at.asc", "limit": "1000", "offset": str(offset)})
            r.raise_for_status()
            page = r.json()
            out += [datetime.fromisoformat(x["received_at"].replace("Z", "+00:00")) for x in page]
            if len(page) < 1000:
                return out
            offset += 1000


def parse(s):
    return datetime.strptime(s, "%Y-%m-%d %H:%M").replace(tzinfo=TH)


def analyse(times, start, end, max_gap, planned):
    gaps = [(a, b, (b - a).total_seconds()) for a, b in zip(times, times[1:]) if (b - a).total_seconds() > max_gap]
    def is_planned(a, b):
        return any(a <= pe and b >= ps for ps, pe in planned)
    total = (end - start).total_seconds()
    down = sum(g[2] for g in gaps)
    unplanned = [g for g in gaps if not is_planned(g[0], g[1])]
    down_u = sum(g[2] for g in unplanned)
    print(f"uploads={len(times)}  run_hours={total / 3600:.2f}  outages={len(gaps)}")
    print(f"ALL outages:      downtime={down / 60:.1f} min  uptime={100 * (1 - down / total):.2f}%  longest={max([g[2] for g in gaps], default=0):.0f} s")
    if planned:
        print(f"UNPLANNED only:   outages={len(unplanned)}  downtime={down_u / 60:.1f} min  uptime={100 * (1 - down_u / total):.2f}%")
    print("outage list (Thai time):")
    for a, b, s in gaps:
        tag = "planned" if is_planned(a, b) else "UNPLANNED"
        print(f"  {a.astimezone(TH):%H:%M:%S} -> {b.astimezone(TH):%H:%M:%S}  {s:6.0f} s  {tag}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--device", default="SolarCell_01")
    ap.add_argument("--start", required=True)
    ap.add_argument("--end", required=True)
    ap.add_argument("--max-gap", type=float, default=15)
    ap.add_argument("--planned", nargs="*", default=[])
    ap.add_argument("--env", default="system/backend/.env")
    a = ap.parse_args()
    start, end = parse(a.start), parse(a.end)
    planned = []
    for p in a.planned:
        s, e = p.split("-")
        day = a.start.split(" ")[0]
        planned.append((parse(f"{day} {s}"), parse(f"{day} {e}")))
    env = load_env(a.env)
    if "SUPABASE_URL" not in env or "SUPABASE_SECRET_KEY" not in env:
        sys.exit("ไม่พบ SUPABASE_URL / SUPABASE_SECRET_KEY ใน " + a.env)
    times = fetch(env["SUPABASE_URL"].rstrip("/"), env["SUPABASE_SECRET_KEY"], a.device, start, end)
    if len(times) < 2:
        sys.exit("ข้อมูลไม่พอในช่วงเวลานี้ ตรวจชื่ออุปกรณ์และช่วงเวลา")
    analyse(times, start, end, a.max_gap, planned)


if __name__ == "__main__":
    main()
