# E1 / E2 / E4 / E5 / E8 — implementation and short demo

These are implemented features, not a guarantee of marks: demonstrate and explain
them on the actual boards. Fixed wiring is preserved: Node LDR TL32/TR35/BL34/BR33,
INA219 SDA21/SCL22; Gateway Pan23/Tilt22, DHT19, BH1750 DAT21/SCL18, Water34,
UART RX16/TX17 crossed with common ground. UP remains 300 ms, DOWN 50 ms, pan
100 ms, neutral rest at least 400 ms. Continuous servos have no measured angle.

## Apply the changes

1. Restart the existing backend on loopback port 8000. From `system/backend`:
   `.venv/Scripts/python.exe -m uvicorn main:app --host 127.0.0.1 --port 8000`
   This keeps plaintext HTTP on the computer; boards use the HTTPS proxy.
   No SQL migration is required.
2. HTTPS is configured locally for `https://192.168.137.1:8443` on the PC hotspot.
   `TrackerSecrets.h` embeds the public local CA; Wi-Fi/device keys are preserved.
   Certificates/private keys are ignored under `.local-tls/`. The HTTPS proxy
   forwards to loopback port 8000; backend-to-Supabase already uses HTTPS.
   When needed, start it with `powershell -File tools/start-secure-gateway.ps1`.
   Avoid launching a second proxy if port 8443 is already serving HTTPS.
3. Upload **both LightNode and LightGateway** with ESP32 Dev Module selected.
   Use the normal/default partition with filesystem space. Do not choose
   “Erase All Flash” when testing persistence. The default 4 MB layout supports
   the compiled Gateway and its journal; a blank filesystem is initialized.
   Existing nonempty filesystem data is never automatically reformatted.
4. Refresh the Dashboard. `Recovered offline readings` displays the latest
   ten successfully recovered records separately from live sensor status.

No new sensor or button is required for this demo. One jumper wire substitutes
for the stop button; it must connect Gateway **G27 only to GND**, never to 5V.
The neutral PWM stop is a software stop; it does not cut servo supply power.

## E1 — RTOS multitasking

- `motor-control`: priority 3, core 1; sole owner of servo commands/state and UART.
- `weather-sensors`: priority 2, core 0; periodically reads the weather sensors.
- Cloud, live, manual-network and offline capture: priority 1, core 0.
- Queues transfer sensor snapshots, cloud decisions and manual state. An ISR
  uses a direct task notification. Tasks block/delay so they do not monopolize
  the CPU. Network delays do not run inside the motor task.

**Demo:** show the `E1 TASKS` boot line, then make the backend slow/unavailable.
The local G27 stop still works. Explain priorities and show the queue operations.
Do not claim measured interrupt latency without recording a physical test.

## E2 — interrupt input with deferred processing

G27 is INPUT_PULLUP with a FALLING interrupt. The ISR only notifies the motor
control task (and requests an ISR-safe context switch). The task neutralizes
both outputs and latches `LOCAL_STOP`. The latch makes bounce harmless: taking
away the wire, serial `g`, AI replies and Manual taps cannot resume motion.
No PWM, HTTP, Serial output or waiting is performed inside the ISR.

**Demo:** while moving, touch a G27 jumper to Gateway GND. Expect `LOCAL_STOP G27`
and neutral PAN_US/TILT_US. Remove the jumper: it stays stopped. Remove it and
press EN to reboot/re-arm. A wire held at GND during startup also latches stop.

## E4 — reliable communication + store and forward

- Existing Node LDR frames have a boot ID, sequence, frame checksum, ACK,
  20 ms retry interval and up to three attempts. Gateway ACKs duplicates but
  does not process an old/duplicate sample as new.
- During a connection/upload outage, an independent task captures the current
  fresh sensor snapshot approximately every five seconds into LittleFS.
- The bounded journal holds 128 records (about ten minutes at five seconds).
  Each JSON record is flushed and renamed from a temporary file. Temporary
  incomplete files are cleaned at boot; committed records survive EN/reset.
- Full queues preserve old entries and reject new ones with an explicit
  `OUTBOX_FULL_OR_WRITE_FAIL` count. This is bounded buffering, not unlimited
  history. A snapshot in RAM during power loss may still be lost before commit.
- A failed normal upload also saves its exact pre-request snapshot/event ID;
  an already-committed live insert with a lost ACK is acknowledged safely.
- Replay retains each event UUID until HTTP 201 **and** matching stored-event
  acknowledgement. Failed requests keep the same event ID for retry.
- Backend inserts using the existing UUID primary key with duplicate-ignore,
  and verifies an existing matching event before acknowledging a retry.
- Recovered data uses the existing `solar_readings` table with storage namespace
  `<TRACKER_ID>:archive`; the payload retains its original device ID. This is
  not an additional physical sensor node. No schema migration is needed.
- Archive responses never grant motor permission or invoke AI. Archives do not
  mark the live tracker online or alter the existing daily energy summaries.
  Dashboard exposes them separately; they are not merged into the live graphs.
- If the real-time clock was not synchronized, wall time is explicitly unknown;
  gateway boot ID + capture uptime are retained instead of inventing a date.

**Demo:** stop the backend or disconnect Wi-Fi for 30 seconds while Node keeps
running. Expect `OUTBOX_SAVED queued=...`. Press Gateway EN while still offline;
`OUTBOX_READY` should recover the saved count. Restore connection/backend;
expect `OUTBOX_ACK queued=...` decreasing and recovered rows on Dashboard.
For ACK/retry, briefly disconnect the UART return wire: Node ACK stops advancing
and LOST grows; restore it and ACK advances again. Keep motors unloaded for
wiring tests. Offline cloud buffering is intentionally lower-rate than 75 ms LDR.

## E5 — encrypted and authenticated transport

- Gateway defaults to HTTPS only. The insecure HTTP bench opt-in is explicit
  and does **not** satisfy E5. TLS validates the trusted CA and hostname/IP;
  no `setInsecure()` fallback exists. NTP supplies certificate-validation time.
- A local RSA CA signs a server certificate with the hotspot IP in its SAN.
  Gateway trusts this specific CA; no certificate import is needed on ESP32.
  Private CA/server keys stay in `.local-tls/`, never in the firmware or Git.
- Device key authentication is checked before accepting live/normal/archive
  uploads and before device control replies. Wrong keys receive HTTP 401.
- The proxy only forwards to loopback FastAPI and streams without logging
  keys or request bodies. Dashboard can continue using localhost HTTP on the PC.
- Windows inbound HTTPS rule is scoped to local `192.168.137.1:8443` and remote
  Gateway `192.168.137.10`. If that address changes, update the scoped rule.
- The server certificate lasts 90 days; the CA lasts 365 days. If the PC IP or
  certificate changes, regenerate with `python tools/setup-local-tls.py <PC-IP>`,
  restart the proxy and re-upload Gateway. Existing Wi-Fi/device keys are retained.
- `python tools/check-secrets.py` checks current credential values/recognized
  API key patterns in text Git history and verifies ignored private files.
  This is a targeted audit, not proof against every possible historical secret.

**Demo:** show `E5 TLS` and a successful Gateway upload. The automated TLS test
verifies trusted connection, wrong-key 401, untrusted-CA rejection and hostname
mismatch rejection. To demonstrate on ESP32, temporarily use a wrong CA or key,
show refusal, restore correct settings and upload again. Do not print real keys.

## E8 — own INA219 register driver

`PanelPower.h` uses Wire transactions directly, not an INA219 driver library.
It writes register 0x00 = 0x399F and reads it back to verify configuration.
Register 0x02 gives bus voltage (4 mV/bit after shifting by three); register 0x01
is signed shunt voltage (10 microvolts/bit). With R100 = 0.1 ohm:

- raw current in mA = shunt mV / 0.1 ohm;
- panel VIN+ voltage = VIN- bus voltage + signed shunt voltage;
- the existing +2.33 mA preliminary zero correction is applied exactly once;
- negative residual/reverse current stays signed; I2C errors are unavailable,
  not valid zeroes. This correction is not a calibrated accuracy guarantee.

**Demo:** Node Serial Monitor at 115200: send `i` for address/register diagnostics.
Expect verified configuration 0x399F plus changing bus/shunt readings as light
changes. Compare no-load and a known resistor load, and use a meter when available.
Do not short the solar panel as a calibration substitute.

Primary references:
- Espressif FreeRTOS: https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/system/freertos_idf.html
- TI INA219 register definitions: https://www.ti.com/lit/ds/symlink/ina219.pdf

## Automated checks

From the project root:

```powershell
system/backend/.venv/Scripts/python.exe -m unittest discover -s test/unit/backend -p 'test_*.py'
node test/unit/firmware/test_depth_firmware.cjs
node test/unit/firmware/test_manual_gateway.cjs
node test/unit/firmware/test_tracking_sessions.cjs
node test/unit/firmware/test_sensor_firmware.cjs
node test/unit/firmware/test_wifi_recovery.cjs
node test/unit/dashboard/test_chart_data.mjs
node test/unit/tools/test_tls_proxy.mjs
python tools/check-secrets.py
```

TLS tests use the generated local certificates and temporary mock backend/proxy
ports 18800/18843. They do not call Gemini, send reports, or mutate cloud data.
Firmware compilation is a separate Arduino CLI check; physical motor stopping,
flash persistence across real power loss, and ESP32 TLS require the board demo.

## Hotspot clock fix

The notebook HTTPS proxy also serves local SNTP packets on project-only UDP 9123.
Windows Time keeps its existing UDP 123 service. Gateway requests the notebook
clock first; standard public NTP on UDP 123 remains a fallback. This avoids
relying on public NTP through the phone/hotspot. The Windows inbound rule allows
only Gateway 192.168.137.10. The project clock responds only to the Gateway and
local test addresses. PC date/time must be correct.

Gateway validates the response source IP/port, echoed per-request random nonce,
server mode/stratum, request age, packet length and plausible epoch before setting
time. SNTP is an ordinary network time source; it does not replace or disable
TLS certificate/hostname/device-key checks. The custom clock polling is nonblocking
in the network task and never runs in the motor task. It retries every 5 seconds;
public SNTP is reinitialized every 15 seconds while the clock is unavailable.
Logs distinguish TIME_SYNC_START, TIME_WAIT, TIME_LOCAL_OK and TIME_SYNCED.

After this update: restart the HTTPS/clock proxy, apply the updated firewall helper
as Administrator and upload LightGateway again (LightNode is unchanged).
Expect TIME_LOCAL_OK/TIME_SYNCED followed by normal live uploads. TIME_WAIT means
the notebook clock service or firewall still needs attention.

Packet reference: https://www.rfc-editor.org/rfc/rfc5905.html#section-7.3
Test: `node test/unit/tools/test_ntp_server.mjs`.
