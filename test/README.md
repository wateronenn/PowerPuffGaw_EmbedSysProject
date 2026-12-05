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
