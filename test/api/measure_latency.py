"""Metric: latency of the cloud path, repeated N times (mean / min / max / p95).

Measures two numbers for every sample:
  upload_ms     gateway-style POST /solarMoving until the backend answers with its
                decision (includes Supabase write and the AI call)
  visible_ms    from sending the upload until GET /solarMoving/latest returns that
                event (when the dashboard can show it; the dashboard polls every 5 s,
                so the screen adds 0-5 s on top - see test/e2e for the on-screen time)

    DEVICE_KEY=... python3 measure_latency.py --n 30 --out ../../docs/testing/results/latency.csv
"""
import argparse
import csv
import statistics
import time
from pathlib import Path

from common import API_URL, DAY_WEATHER, DEVICE_KEY, client, post, reading


def summary(name, values):
    values = sorted(values)
    p95 = values[min(len(values) - 1, round(0.95 * (len(values) - 1)))]
    print(f"{name:<11} n={len(values)}  mean={statistics.mean(values):.0f}  min={values[0]:.0f}  "
          f"max={values[-1]:.0f}  p95={p95:.0f}  stdev={statistics.pstdev(values):.0f}  (ms)")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--n", type=int, default=30)
    ap.add_argument("--gap", type=float, default=1.0, help="seconds between samples")
    ap.add_argument("--simulated-time", default="12:00", help="empty string = real clock")
    ap.add_argument("--out", default="latency.csv")
    args = ap.parse_args()
    if not DEVICE_KEY:
        raise SystemExit("Set DEVICE_KEY")

    rows = []
    with client() as http:
        for i in range(args.n):
            body = reading(tl=800 + i, sequence=i + 1, **DAY_WEATHER)
            t0 = time.perf_counter()
            r = post(http, body, simulated_time=args.simulated_time or None)
            t1 = time.perf_counter()
            if r.status_code != 201:
                print(f"sample {i + 1}: HTTP {r.status_code} {r.text[:120]}")
                continue
            while True:
                latest = http.get(f"{API_URL}/solarMoving/latest").json()
                if (latest.get("reading") or {}).get("event_id") == body["event_id"]:
                    break
                if time.perf_counter() - t0 > 30:
                    raise SystemExit("Upload never became visible in /latest")
                time.sleep(0.02)
            t2 = time.perf_counter()
            decision = (r.json().get("tracking") or {})
            rows.append({
                "sample": i + 1,
                "upload_ms": round((t1 - t0) * 1000, 1),
                "visible_ms": round((t2 - t0) * 1000, 1),
                "mode": r.json().get("mode"),
                "decision_source": decision.get("source"),
            })
            time.sleep(args.gap)

    Path(args.out).parent.mkdir(parents=True, exist_ok=True)
    with open(args.out, "w", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=rows[0].keys())
        writer.writeheader()
        writer.writerows(rows)
    summary("upload", [r["upload_ms"] for r in rows])
    summary("visible", [r["visible_ms"] for r in rows])
    print(f"saved {len(rows)} samples to {args.out}")


if __name__ == "__main__":
    main()
