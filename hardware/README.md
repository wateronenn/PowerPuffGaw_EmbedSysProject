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
3. Apply [schema.sql](../system/schema.sql) to the Supabase project. For these LDR-only boards, set `ALLOW_LDR_ONLY_TRACKING=true` and `GEMINI_API_KEY` in the backend environment. The default model is `gemini-3.5-flash-lite`. Set `GEMINI_MODEL` to override it. This mode has no rain or humidity protection when both sensors are absent. Start FastAPI from `system/backend` with `python -m uvicorn main:app --host 0.0.0.0 --port 8000`.
4. Flash [LightGateway.ino](LightGateway/LightGateway.ino) to the board that drives the pan and tilt servos. The existing pin assignments are GPIO 23 and GPIO 22. Check the 115200-baud serial monitor for cloud and motor status.

The Gateway sends a fresh LDR sample to the backend roughly every five seconds and uses the response for that specific upload. A fresh AI `TRACK` decision permits at most one 100 ms burst, subject to local light, deadband, and estimated tilt limits. `HOLD`, invalid data, link loss, and backend failures keep both outputs neutral. The dashboard reads the same backend and shows the AI decision. The AI does not choose motor direction.

Set `EMERGENCY_STOP_KEY` in the backend to enable the dashboard stop button. The Gateway checks the emergency latch before allowing a burst. To restore operation after inspecting the mechanism, clear that tracker’s latch in Supabase, restart the backend, and reset the Gateway. Calibrate PWM neutral and estimated tilt on the bench before connecting the mechanism. Use a physical power cutoff where stopping depends on removing actuator power.
