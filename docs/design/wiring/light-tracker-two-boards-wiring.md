# Current two-board circuit

![Wiring diagram](light-tracker-two-boards-wiring.png)

This drawing covers the currently installed hardware: two ESP-32F development boards, four AO LDR modules, and two SG90 continuous-rotation servos. Pin labels, rather than illustrative connector positions, determine the connections.

| Component | Signal | Connection |
|---|---|---|
| LDR top left | AO | Node GPIO32 |
| LDR top right | AO | Node GPIO35 |
| LDR bottom left | AO | Node GPIO34 |
| LDR bottom right | AO | Node GPIO33 |
| All LDR modules | VCC | Node 3V3 (modules must support 3.3 V) |
| All LDR modules | GND | Node GND |
| All LDR modules | DO | Leave unconnected |
| Node | TX17 | Gateway RX16 |
| Gateway | TX17 | Node RX16 |
| Pan servo | SIG | Gateway GPIO23 |
| Tilt servo | SIG | Gateway GPIO22 |
| Both servos | V+ | External regulated 5 V supply positive |
| Both servos | GND | External supply negative |
| Both boards | GND | Common ground with external supply negative |

Power the two ESP32 boards through USB. Do not join their 5 V or 3V3 outputs. The XD-17 jack is a pass-through connector, not a regulator: feed it a regulated 5 V adapter suitable for both servos. Its duplicate positive terminals share the positive net; duplicate negative terminals share ground. Match actual terminal markings and servo wiring; connector order in the illustration is not a physical pinout.

The solar panel, INA219, rain, humidity, and other proposed sensors are intentionally absent from this drawing because they are not installed in the current bench setup. Wi-Fi connects the Gateway to the backend/dashboard; no extra data wire connects Node directly to the notebook.
