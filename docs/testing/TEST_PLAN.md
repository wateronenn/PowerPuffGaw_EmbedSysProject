# Test Plan and Results

Smart Solar cell (AI Solar Tracker), group PowerPuffGaw. This file lists what was tested, how, and what was observed. Metric results are in [`results/`](results/); the scripts are in [`../../test/`](../../test/README.md).

## 1. Test setup

| Item | Setup |
|---|---|
| Date | 6 December 2026, indoors at night |
| Light source | Flashlight (BH1750 read 7-360 lx), not sunlight |
| Boards | 1 sensor node (4 LDR + INA219) and 1 gateway (BH1750, DHT11, water sensor, pan/tilt SG90) |
| Node to gateway | Short UART cable on the bench |
| Gateway to cloud | Wi-Fi from an iPhone hotspot |
| Backend | FastAPI on a Mac, Supabase as database, Gemini for the WORK/REST decision |
| Test backend for M1 | Second backend on port 8001 with `TRACKER_ID=tracker-test` and `ALLOW_SIMULATED_TIME=true` |

Rows marked "manual" were done by hand on the real boards and observed on the gateway serial monitor (115200 baud) and the dashboard. The evidence screenshots are in the final report.

## 2. Normal operation

| ID | Procedure | Expected | Result |
|---|---|---|---|
| N1 | Shine the flashlight at one side at a time, hold 10 s each (manual) | Serial shows `AI TRACK`, servo turns toward the light in all 4 directions | Pass. At low tilt angles the tilt axis needed a hand to help lift the panel (SG90 torque) |
| N2 | Let data flow node to gateway to cloud to dashboard (manual) | Values appear on the dashboard and update about every 5 s | Pass |
| N3 | Wait for AI decisions and reports (manual) | Decision table with reasons; Discord receives a status report | Pass. Table shows WORK (Gemini) and REST (rule: not enough light); Discord report every 15 min |

## 3. Edge cases

| ID | Procedure | Expected | Result |
|---|---|---|---|
| E1 | Equal light on all sides (manual) | `SPREAD_HOLD`, servo still, no oscillation | Pass. Max LDR difference 242 ADC (threshold 250); dashboard shows "Holding (Light balanced)" |
| E2 | Cover the box fully for 30 s (manual) | `DARK_HOLD`, no error | Pass. All four LDRs read 4095 ADC; dashboard shows "Holding (Not enough light)" |
| E3 | Spray water on the water sensor, then dry it (manual) | Dashboard shows Wet and mode becomes REST/HOLD; recovers when dry | Pass. Wet read 1918 ADC (threshold 1500), dry 0 ADC, mode returned to AI: WORK |

## 4. Failure cases

| ID | Procedure | Expected | Result |
|---|---|---|---|
| F1 | Turn the hotspot off for 2 min, then on (manual) | `NETWORK_HOLD`, resumes uploading without a reset | Pass. Servos stopped (PAN_US=1500, TILT_US=1500), unsent data stored (`OUTBOX_SAVED queued=1`), uploads resumed by themselves |
| F2 | Unplug the top-left LDR for 30 s (manual) | No crash, other sensors normal, recovers when plugged back | Pass, with a limit: the floating pin read 1834-1871 ADC, which looks like a valid value, so the system cannot detect a disconnected LDR |
| F3 | Cut gateway power for 10 s (manual) | Reboots, reconnects Wi-Fi, servos stay still at boot | Pass. SEQ continued 2996 to 3048, stored data sent after Wi-Fi returned |
| F4 | Unplug the UART cable for 60 s (manual) | `LINK_HOLD` within about 1 s, resumes when plugged back | Pass. Servos stopped; LDR_RAW resumed by itself (SEQ 291900 to 291904) |

## 5. Quantitative metrics

| Metric | Method | Script | Result |
|---|---|---|---|
| M1 Latency (upload) | 30 timed API uploads from the Mac to the local backend | `test/api/measure_latency.py` | Mean 854 ms, min 723, max 1521, p95 1195, SD 154 |
| M1 Latency (visible) | Same script, time until the value can be read back (`visible_ms`) | same | Mean 1169 ms, p95 1518 |
| M2 Packet delivery | Count SEQ against ACK over 10 windows of 60 s | `test/serial/packet_delivery.py` | 100% (7,957 frames sent, 0 lost) |
| M3 Uptime | A gap of more than 15 s in uploads counts as downtime | `test/sql/uptime.sql`, `test/sql/uptime_local.py` | 94.87% excluding planned outages (88.28% including them), 881 uploads in 1.42 h, 8 unplanned outages of 17-98 s (4.4 min), cause unknown |

Raw data: `results/latency.csv`, `results/packet_delivery.csv`, `results/packet_delivery_trial.csv`, `results/node_serial_raw.log`.

How to rerun:

```bash
# M1 (needs: pip install httpx, and a test backend on port 8001)
export API_URL=http://127.0.0.1:8001 DEVICE_KEY=<test backend DEVICE_API_KEY> TRACKER_ID=tracker-test
python3 test/api/measure_latency.py --n 30 --out docs/testing/results/latency.csv

# M2 (needs: pip install pyserial; close the Arduino Serial Monitor first)
python3 test/serial/packet_delivery.py --port <node port> --minutes 10

# M3: open test/sql/uptime.sql in the Supabase SQL Editor, set the time window, run
```

## 6. Automated unit tests

Code-level tests, written by the team, in `test/unit/` (details in [`test/README.md`](../../test/README.md)): backend decision rules and telemetry, gateway firmware logic, dashboard chart data, NTP/TLS tools. They do not touch the real boards or the cloud.

```bash
pip install -r system/backend/requirements.txt
DAY_START_HOUR=6 NIGHT_START_HOUR=18 python3 -m unittest discover -s test/unit/backend -p 'test_*.py'
for f in test/unit/firmware/*.cjs test/unit/dashboard/*.mjs test/unit/tools/*.mjs; do node "$f"; done
python3 tools/check-secrets.py
```

Last run: 44 Python tests and 9 Node test files, all passing.

## 7. Known limits of these tests

- Prototype scale: one real sensor node, panel 84 x 54 mm, power in the milliwatt range or lower indoors.
- Measured over 1.42 hours, not 24 hours.
- M1 is measured from the Mac to the local backend. It includes the Supabase write and the AI call but not the ESP32 Wi-Fi path.
- M2 of 100% holds only for a short UART cable on the bench.
- The cause of the unplanned outages is not known.
- The tilt axis cannot lift the panel at low angles without help.
