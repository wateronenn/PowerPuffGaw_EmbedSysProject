# Tests

Procedure and results: [docs/testing/TEST_PLAN.md](../docs/testing/TEST_PLAN.md)

| File | Metric | Run |
|---|---|---|
| `api/measure_latency.py` | M1 latency, 30 samples | `python3 test/api/measure_latency.py --n 30 --out docs/testing/results/latency.csv` |
| `serial/packet_delivery.py` | M2 packet delivery node -> gateway | `python3 test/serial/packet_delivery.py --port <node port> --minutes 30` |
| `sql/uptime.sql` | M3 uptime | open in Supabase SQL Editor, set the time window, run |

M1 needs `pip install httpx` and a test backend (`TRACKER_ID=tracker-test`, `ALLOW_SIMULATED_TIME=true`) on port 8001:

```bash
export API_URL=http://127.0.0.1:8001 DEVICE_KEY=<test backend DEVICE_API_KEY> TRACKER_ID=tracker-test
```

M2 needs `pip install pyserial`. Close the Arduino Serial Monitor first.

Everything else is done by hand with the real boards; see the test plan.

## Unit tests (`unit/`)

| Folder | Covers | Run from the project root |
|---|---|---|
| `unit/backend/` | decision rules, LDR and sensor telemetry, chart data, backfill, manual mode | `python3 -m unittest discover -s test/unit/backend -p 'test_*.py'` (needs `pip install -r system/backend/requirements.txt`) |
| `unit/firmware/` | Gateway firmware logic (tilt estimate, manual control, tracking sessions, Wi-Fi recovery) | `node test/unit/firmware/<file>.cjs` |
| `unit/dashboard/` | dashboard chart helpers | `node test/unit/dashboard/test_chart_data.mjs` |
| `unit/tools/` | NTP server, clock sync, TLS proxy | `node test/unit/tools/<file>.mjs` |

The backend tests read `system/backend/.env`. If `DAY_START_HOUR` or `NIGHT_START_HOUR` are set there for night testing, run them with `DAY_START_HOUR=6 NIGHT_START_HOUR=18`.
