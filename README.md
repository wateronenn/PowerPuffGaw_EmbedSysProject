# Smart Solar cell (AI Solar Tracker)

Group PowerPuffGaw (group 5), Embedded System (CEDT) Final Project 2026.

A small solar panel that turns toward the light. A sensor node reads four LDRs and the panel power, a gateway drives the pan/tilt servos and reads the environment, and a cloud backend decides WORK or REST with Gemini and rules. Results show on a Next.js dashboard and in Discord.

## Documents

- [Final report](docs/report/final-report.pdf)
- [Proposal](docs/proposal/Proposal.pdf)
- [Dashboard design and wiring diagrams](docs/design/README.md)
- [Test plan and results](docs/testing/TEST_PLAN.md)
- [Engineering depth (E1, E2, E4, E5, E8)](docs/engineering/engineering-depth.md)
- Demo video: _add the link here_

## How it works

```
Sensor node (ESP32)  --UART, CRC-16, ACK-->  Gateway (ESP32)  --HTTPS-->  FastAPI backend  -->  Supabase
LDR x4, INA219                               BH1750, DHT11, water sensor,       |
                                             pan/tilt servos                    +--> Gemini (WORK / REST)
                                                                                +--> Discord reports
                                                                                +--> Next.js dashboard
```

- The node sends LDR readings to the gateway. The gateway holds the servos still when the light is balanced (`SPREAD_HOLD`), too dark (`DARK_HOLD`), the UART link is lost (`LINK_HOLD`) or the network is down (`NETWORK_HOLD`).
- The gateway uploads about every 5 s and keeps unsent data in flash (store and forward).
- The AI only decides whether to work; it does not choose the motor direction.

## Repository layout

| Folder | Content |
|---|---|
| `hardware/LightNode`, `hardware/LightGateway` | ESP32 firmware (Arduino sketches wrapped by `main.cpp` for PlatformIO) |
| `hardware/libraries/SolarLink` | UART frame library shared by both boards |
| `system/backend` | FastAPI backend (decision rules, Supabase, Gemini, Discord) |
| `system/dashboard` | Next.js dashboard |
| `system/schema.sql` | Supabase tables |
| `tools` | Local TLS setup, TLS proxy, NTP server, `check-secrets.py` |
| `test` | Metric scripts (`api`, `serial`, `sql`) and unit tests (`unit`) |
| `docs` | Report, proposal, design, test plan and results |

## Setup

Needs Python 3.10+, Node.js 20+, and PlatformIO (or Arduino IDE) for the boards.

### 1. Supabase

Run [`system/schema.sql`](system/schema.sql) once in the Supabase SQL Editor.

### 2. Backend

```bash
cd system/backend
python3 -m venv .venv && source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env        # then fill in the keys
python -m uvicorn main:app --host 0.0.0.0 --port 8000
```

### 3. Dashboard

```bash
cd system/dashboard
npm install
NEXT_PUBLIC_API_URL=http://localhost:8000 npm run dev     # http://localhost:3000
```

### 4. Boards

```bash
cp hardware/LightGateway/TrackerSecrets.example.h hardware/LightGateway/TrackerSecrets.h
# edit TrackerSecrets.h: Wi-Fi, backend URL, kTrackerId and kDeviceKey (same as .env)
pio run -e LightNode    -t upload
pio run -e LightGateway -t upload
pio device monitor -b 115200
```

Connect one board at a time. Wiring: node TX17 to gateway RX16, node RX16 to gateway TX17, shared ground; LDRs on GPIO 32, 35, 34, 33; pan servo GPIO 23, tilt servo GPIO 22; DHT11 data on G19; water sensor on G34. The gateway uses HTTPS by default; set it up with `tools/setup-local-tls.py` (see [engineering-depth.md](docs/engineering/engineering-depth.md)). More detail is in [hardware/README.md](hardware/README.md) and the wiring diagrams in [docs/design](docs/design).

`TrackerSecrets.h`, `system/backend/.env` and `.local-tls/` are in `.gitignore`. Before every commit run `python tools/check-secrets.py`.

## Tests

```bash
DAY_START_HOUR=6 NIGHT_START_HOUR=18 python3 -m unittest discover -s test/unit/backend -p 'test_*.py'
for f in test/unit/firmware/*.cjs test/unit/dashboard/*.mjs test/unit/tools/*.mjs; do node "$f"; done
```

Metric scripts and results: [test/README.md](test/README.md) and [docs/testing/TEST_PLAN.md](docs/testing/TEST_PLAN.md).

## Team

| Name | Student ID | Role |
|---|---|---|
| Abhabhichaya Brahmahitadara | 6833290021 | Project Manager, System Architect and Integration |
| Thitisan Lin | 6833120021 | Embedded Developer (Gateway, Cloud, Sensor Node) |
| Naphat Haengphit | 6833073221 | Test Lead, UI/UX and Dashboard Developer |

## AI tools used

Claude (Anthropic) helped debug gateway firmware, write test scripts and analyse results, and draft the report. ChatGPT (OpenAI) helped draft and debug code and plan the circuit on a simulated board. The team verified everything on the real hardware.
