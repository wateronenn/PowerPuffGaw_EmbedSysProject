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
