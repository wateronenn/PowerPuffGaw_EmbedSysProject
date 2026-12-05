> Current E1/E2/E4/E5/E8 setup and demo: [engineering-depth.md](../docs/engineering-depth.md).
> Gateway now requires verified HTTPS by default; G27-to-GND is a latched local
> stop. UP is 300 ms. Use the linked setup in preference to older HTTP examples below.

# Current angle policy: NO SOFTWARE ANGLE LIMITS

Auto and Manual no longer block Tilt based on estimated angle. The old 70–130
bounds and TILT_LIMIT_HOLD branches have been removed from firmware. The tilt
estimate is display-only and is not clamped; it can exceed 180 or become negative.
The backend accepts finite unbounded estimates, and tilt_limits_enabled=false
marks the updated firmware in live and stored telemetry. Legacy min/max fields
are accepted only for compatibility; new firmware does not send or use them.

Operator authentication, 100 ms manual pulse expiry, automatic burst/rest timing,
link/lease checks, Emergency stop and the 30-second unbalanced tracking watchdog
are still active. LDR pins and servo pins are unchanged. Upload Gateway again,
restart backend and refresh the dashboard to use this revision. The earlier
notes about estimated angle bounds below describe superseded revisions.

# Solar Tracker boards

## VS Code / PlatformIO

Open the repository root (containing `platformio.ini`) in VS Code with the PlatformIO IDE extension installed. Under PlatformIO **Project Tasks**, expand **LightNode** or **LightGateway**, then select **Build**, **Upload**, or **Monitor**. The default environment is LightNode; always select the environment matching the connected board before uploading. Serial monitors use 115200 baud.

PlatformIO installs the Gateway dependencies and uses the local SolarLink library automatically. The small `main.cpp` files include the existing Arduino sketches so both IDEs use the same firmware.

Before uploading the Gateway, copy `LightGateway/TrackerSecrets.example.h` to `LightGateway/TrackerSecrets.h`, configure Wi-Fi and your computer's LAN backend URL, and match the tracker ID and device key to `system/backend/.env`.

In a PlatformIO terminal, from the repository root:

```powershell
pio run -e LightNode
pio run -e LightGateway
pio run -e LightNode -t upload
pio run -e LightGateway -t upload
pio device monitor -b 115200
```

Connect one board at a time for automatic port detection. With both connected, add `--upload-port COM5` (using the correct port) to an upload command, or `-p COM5` to the monitor command.

## Arduino IDE

Open each sketch separately in Arduino IDE and select **ESP32 Dev Module**. Install the Espressif ESP32 board package, **ESP32Servo**, and **ArduinoJson 7**. Copy the [SolarLink library](libraries/SolarLink) into the `libraries` directory of your Arduino sketchbook.

1. Flash [LightNode.ino](LightNode/LightNode.ino) to the board that reads the four LDRs. Its pins are GPIO 32, 35, 34, and 33 for top left, top right, bottom left, and bottom right. Connect Node TX17 to Gateway RX16, Node RX16 to Gateway TX17, and share ground.
2. Copy [TrackerSecrets.example.h](LightGateway/TrackerSecrets.example.h) to `LightGateway/TrackerSecrets.h` and enter your Wi-Fi settings. Set the backend address to your computer’s LAN IP and port 8000, and match `TRACKER_ID` and `DEVICE_API_KEY` in `system/backend/.env`. Use HTTP only on a trusted local network. For HTTPS, provide the server’s trusted root certificate in `kTrackerRootCa`.
3. Apply [schema.sql](../system/schema.sql) to the Supabase project. For these LDR-only boards, set `ALLOW_LDR_ONLY_TRACKING=true` and `GEMENI_API_KEY` in the backend environment. The default model is `gemini-3.5-flash-lite`. Set `GEMINI_MODEL` to override it. This mode has no rain or humidity protection when both sensors are absent. Start FastAPI from `system/backend` with `python -m uvicorn main:app --host 0.0.0.0 --port 8000`.
4. Flash [LightGateway.ino](LightGateway/LightGateway.ino) to the board that drives the pan and tilt servos. The existing pin assignments are GPIO 23 and GPIO 22. Check the 115200-baud serial monitor for cloud and motor status.

The Gateway sends a fresh LDR sample to the backend roughly every five seconds and uses the response for that specific upload. AI TRACK means WORK permission: Gateway follows light with repeated 100 ms bursts and 400 ms neutral pauses, stops when balanced, and resumes automatically if light becomes unbalanced again while WORK is still valid. `HOLD`, invalid data, link loss, and backend failures keep both outputs neutral. The dashboard reads the same backend and shows the AI decision. The AI does not choose motor direction.

Set `EMERGENCY_STOP_KEY` in the backend to enable the dashboard stop button. The Gateway checks the emergency latch before allowing a burst. To restore operation after inspecting the mechanism, clear that tracker’s latch in Supabase, restart the backend, and reset the Gateway. Calibrate PWM neutral and estimated tilt on the bench before connecting the mechanism. Use a physical power cutoff where stopping depends on removing actuator power.

## Manual AI check

The dashboard's **Check AI now** button sends `POST /solarMoving/ai-check`.
It resets the 15-minute Gemini interval and queues a check for the next fresh
Gateway upload (normally within five seconds). It does not reuse old sensor
snapshots or bypass light/weather rules or an emergency stop. Requests are
rejected while offline, without a Gemini key, or while inference is running.
After the next eligible inference, the regular 15-minute interval starts again.
No board firmware update is required for this button.

## Live LDR dashboard

LightNode samples every 75 ms (Serial logging is separately limited to 300 ms).
The fixed pin order is TL=32, TR=35, BL=34, BR=33. Gateway servo pins stay
Pan=23 and Tilt=22; UART stays RX16/TX17 on both boards.

Gateway has an independent latest-only LDR task that sends each available fresh
sample to authenticated POST /solarMoving/live. The backend relays those raw
values through an SSE stream to the dashboard without changing or averaging
any value. Each subscriber keeps only one pending frame, so a slow connection
shows the latest reading rather than replaying an old backlog. The target
cadence is 75 ms; Wi-Fi/HTTP latency can cause slower delivery or skipped frames.
The dashboard shows the received sequence and marks live data paused after
2 seconds without a frame. No interpolation or generated sensor values are used.

Normal database/history uploads remain every 5 seconds, and Gemini remains
on its existing 15-minute/manual-check schedule. Live requests never call AI,
write cloud history, or grant motor movement. Re-upload LightGateway after
this change; LightNode does not need a change. Restart the backend and reload
the dashboard. Single-process backend is required for this in-memory live relay.

The live channel uses a persistent HTTP/1.1 keep-alive connection, drains each
response before reuse, and reconnects after a failure. Connect/read timeouts
are 1500 ms so a brief hotspot delay is not treated as a 600 ms failure.
`LDR_LIVE_FAIL` distinguishes transport errors (with HTTPClient's error name,
backend/IP/RSSI) from invalid JSON or rejected HTTP responses. A failure keeps
only the newest queued sample; it never fabricates intermediate readings.

## AI WORK/REST and local MOVING/HOLD

The AI wire format stays TRACK/HOLD, but TRACK means WORK permission and HOLD
means REST. AI evaluates operating conditions, not panel alignment. Balanced
light must not by itself cause AI REST. Lower LDR RAW means brighter light.
In LDR-only mode the backend requires REST when ALL four RAW values exceed
WORK_MAX_LDR (default 1800); any channel at or below it can allow WORK. Normal
night/rain/humidity checks still take precedence when readings are available.

While WORK is valid, Gateway automatically runs repeated 100 ms motor bursts
with at least 400 ms neutral pauses. It stops at max(raw)-min(raw) <= 250 while
retaining WORK permission. New imbalance resumes movement automatically, with
no new AI check needed. Local axis deadband and estimated tilt limits still apply.
When no usable direction is available it holds, but reevaluates new readings.

Cached WORK replies about every five seconds renew permission freshness without
resetting the movement timeout. Permission expires after 15 seconds without a
valid reply. AI REST, manual/emergency stop, network/link loss, and darkness
stop the motors. Node boot changes wait for a refreshed backend reply.

An unbalanced movement attempt is capped by kTrackingMaxMs (30000 ms). A timeout
holds until a genuinely new AI check or achieved balance clears the timeout;
a repeated cached WORK reply cannot bypass it. Achieving balance resets the
attempt timer, so normal later movement starts a new attempt automatically.

Live and stored telemetry distinguish motion_status MOVING/HOLD from AI
permission. Dashboard shows AI WORK/REST separately in its tracker note. Motor
neutral during a short settling pause does not mean AI REST. Rest currently
stops servo motion; this does not implement MCU deep/light sleep.

After these changes, restart backend/reload dashboard and re-upload Gateway;
Node, its pin map and its 75 ms sample period are unchanged. Legacy one-shot
firmware retains its previous behavior until Gateway is re-uploaded.

## Sensitivity and estimated tilt ceiling

Gateway kTiltMaxDeg is now 130 degrees (previously 120); kTiltMinDeg stays 70.
This is a time-based estimate, not a positional-servo command or measured angle.
The 180 deg/s assumption still needs calibration, and the mechanism must be at
the 90-degree reference before reset. Increasing this estimate does not add torque.

kHoldSpreadRaw is now 250 (previously 500), and kTolerance is 80 (previously 160).
These lower ADC thresholds make small light differences trigger movement more
readily; pulse speed/duration/rest stay unchanged. Both live and stored records
report the actual configured thresholds and tilt estimate/min/max so dashboard
can show whether a stop is due to estimated tilt limit or WORK/REST permission.

## Dashboard Manual tab

The main dashboard has a Manual link to /manual. Enter the operator key configured
as EMERGENCY_STOP_KEY in backend/.env and choose Enable Manual. Both mode changes
and every direction/Stop command require X-Operator-Key; the backend validates
it with constant-time comparison. No operator key is embedded in frontend source
or saved in browser storage. The browser keeps only an ownership UUID in
sessionStorage to distinguish tabs, not as a replacement for authentication.

Up/Down control Tilt GPIO22; Left/Right control Pan GPIO23. Each press requests
one 100 ms pulse. Stop requests neutral. The Gateway uses an independent,
device-authenticated HTTP/1.1 control polling task, so AI latency does not block
Manual. Duplicate command IDs are ignored, commands expire after 1.5 seconds,
and the Gateway subtracts round-trip delay from command validity. Operator
commands bypass AI and LDR alignment checks, but retain manual/emergency stop,
Wi-Fi/heartbeat checks, 100 ms pulse expiry and estimated tilt limits.

While Manual is enabled, backend uploads keep recording but do not call AI.
The page renews its ownership lease every five seconds; it expires after fifteen
seconds without renewal. Expiry or leaving the page stops manual movement and
keeps Manual paused: it never silently returns to Auto. Return to Auto explicitly
releases the mode. The page prevents a pending heartbeat from re-enabling Manual
after returning to Auto. Request sequence numbers prevent an older direction
request from replacing a newer Stop.

Upload the current LightGateway sketch for Manual support. The control endpoint
reports capability only after the new firmware polls with manual_protocol=true;
otherwise the page refuses to enable controls and asks for the firmware update.
Node, LDR pins, and servo pins stay unchanged. Restart backend after configuring
the operator key; it is shared with the existing Emergency stop button.

Manual mode is preserved across backend restarts in an ignored local
.manual-mode.json file. A restored Manual mode has no active lease or command,
so motors stay paused until the operator reconnects or chooses Return to Auto.
This prevents a backend update from silently switching an active Manual session
back to automatic tracking. This file contains only tracker ID and mode, no key.


## Added physical sensors (ESP-32F, December 2026)

The existing control functions, servo pulse widths/durations, Auto/Manual state machine,
LDR pins and 75 ms R/A protocol are unchanged. Upload **both** sketches for the new
sensor path. The Node sends a separate CRC-protected `P` frame once per INA219
measurement; these latest-only power frames do not alter LDR acknowledgements/retries.

| Board | Device | Connections |
|---|---|---|
| Node | INA219 | SDA21, SCL22, VCC3V3, GND; default address 0x40 |
| Gateway | BH1750FVI | DAT21, SCL18, VCC3V3, GND, ADDR to GND (0x23) |
| Gateway | DHT22 | DATA19, VCC3V3, GND |
| Gateway | Water sensor | S34, +3V3, -GND |

Keep Node LDR TL/TR/BL/BR at 32/35/34/33, Gateway Pan23/Tilt22, and crossed
UART TX17/RX16 with common ground. These are two separate I2C buses; Gateway
GPIO22 remains servo-only. Use the complete circuit in `docs/design/`.

Arduino IDE dependency: install **DHT sensor library for ESPx by beegee_tokyo**
(DHTesp, 1.19.0). It is already installed on this notebook; PlatformIO lists it
in `platformio.ini`. INA219 and BH1750 use the ESP32 Wire library directly.

`LightNode/PanelPower.h` reads INA219 bus/shunt registers every 1 s. The
`kShuntOhms=0.1` default assumes an R100 breakout shunt; check the marking.
Voltage includes the shunt drop (panel VIN+), current is signed mA, and power is
volts multiplied by mA / 1000. The load resistor is required for useful current.
Negative current is retained as a wiring/noise diagnostic, not forced to zero.

`LightGateway/GatewaySensors.h` reads DHT22 every 2.2 s and BH1750/water about
every 200 ms, in a separate sensor task. Water thresholds default to wet >=1500,
dry <=1200 ADC (hysteresis); **calibrate from actual dry/wet Serial readings**.
A bare DHT22 needs its DATA pull-up. ADC alone cannot detect a disconnected
water module; the dashboard correctly labels it "connection unverified".

Fresh values go to both the existing saved-telemetry path (5 s) and live SSE.
Expired, failed or not-yet-read values are JSON null / dashboard dashes; zero lux
and dry=false remain valid readings. Power expires after 5 s, environment after
6 s. Node boot IDs prevent old power values from mixing with a restarted Node.
Sensor status and age are included in the payload and Gemini input. The
existing weather rules and 15-minute AI schedule still apply; Check AI now
still requests a new check, and Manual still does not call AI.

Restart the backend for the added API fields, refresh the dashboard, then
upload both boards. Hardware operation and dry/wet calibration must be checked
on the real assembly; compilation and mock tests do not prove wiring is correct.


## Hotspot IP recovery

Current topology uses the notebook's Windows Mobile Hotspot, SSID Linnn(Pc).
The notebook receives internet upstream from Linnn, but ESP32 connects to the
PC hotspot on a different subnet. Current local configuration:

- Backend: http://192.168.137.1:8000 (PC hotspot interface)
- ESP32 station: 192.168.137.10
- Router and DNS: 192.168.137.1
- Mask: 255.255.255.0
- Existing firewall rule: only ESP32 .10 -> PC .1 TCP8000 in that subnet

Do not use the upstream iPhone 172.20.10.x addresses for an ESP32 joined to
Linnn(Pc). Four optional TRACKER_WIFI_* definitions in TrackerSecrets.h select
static station addressing. Remove all four to return to automatic DHCP.
Gateway retries after 30 seconds without IP and logs association/IP separately.
An IP-ready log does not itself prove a successful TCP connection or upload.


## Installed DHT model correction

The user's actual sensor is the blue 3-pin DHT11 module. GatewaySensors.h now
uses DHTesp::DHT11 on GPIO19, still at the existing 2200 ms read interval.
Serial startup prints DHT_CONFIG and each sensor log includes DHT_STATUS.
Dashboard uses the generic DHT label. The legacy API status key dht22 is retained
for compatibility; it does not select the sensor protocol. Wire by the module's
S/+/- labels: signal G19, power 3V3, ground GND. Header order varies by module.
The earlier DHT22 circuit illustration reflects the proposed sensor, not this
confirmed installed DHT11 module. Motor, LDR and networking behavior is unchanged.


## INA219 preliminary current correction (2026-12-05)

PanelPower.h adds kCurrentCorrectionMa = +2.33 mA to each valid raw current
measurement, based on the user's zero-current test with VIN+ and VIN- shorted
together at 3V3. Raw readings were about -2.2 to -2.5 mA. Serial logs include
RAW_CURRENT and CORRECTION; current= is the corrected value sent in the existing
P frame to Gateway, Dashboard and AI. The correction is applied once, on Node.
Invalid/stale readings remain unavailable; negative corrected readings are
retained. Voltage, shunt resistance, sampling, LDR, networking and motor control
are unchanged. This is an offset correction, not verification of gain/accuracy.
Recheck zero and a known load; do not infer output power accuracy from this test
alone. Remove the zero-test jumpers before reconnecting the solar panel.
