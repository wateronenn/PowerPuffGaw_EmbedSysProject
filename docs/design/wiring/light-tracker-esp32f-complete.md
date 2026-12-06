# Complete two-board ESP-32F wiring

![Circuit](light-tracker-esp32f-complete.png)

There are exactly two boards. Header and connector positions in the drawing are illustrative, not a physical development-board pinout: connect by the printed pin names. ESP-32F is a module marking; development-board layouts vary.

| Board | Component signal | GPIO / supply |
|---|---|---|
| Node | LDR TL AO | 32 |
| Node | LDR TR AO | 35 |
| Node | LDR BL AO | 34 |
| Node | LDR BR AO | 33 |
| Node | All four LDR VCC / GND | Node 3V3 / GND |
| Node | INA219 SDA / SCL | 21 / 22 |
| Node | INA219 VCC / GND | Node 3V3 / GND |
| Gateway | BH1750FVI DAT (SDA) / SCL | 21 / 18 |
| Gateway | BH1750FVI VCC / GND / ADDR | Gateway 3V3 / GND / GND |
| Gateway | DHT22 DATA | 19 |
| Gateway | DHT22 VCC / GND | Gateway 3V3 / GND |
| Gateway | Water sensor S / + / - | 34 / Gateway 3V3 / GND |
| Gateway | Pan servo SIG | 23 |
| Gateway | Tilt servo SIG | 22 |
| Both servos | V+ / GND | External regulated 5V / supply negative |
| UART | Node TX17 -> Gateway RX16 | crossed UART |
| UART | Gateway TX17 -> Node RX16 | crossed UART |
| All | GND | common ground |

BH1750 DAT is its I2C data connection (SDA). The reported AOOR label is interpreted as ADDR: ground selects address 0x23. It is not an analog output. CLK/SD0/SD1 on ESP32 are flash signals and are left unused.

Configure Node INA219 with `Wire.begin(21,22)` and Gateway BH1750 with `Wire.begin(21,18)`. The two I2C buses are on separate boards. Gateway GPIO22 is already the Tilt servo and must not also be used as I2C clock.

Panel current path: **panel + -> INA219 VIN+ -> INA219 VIN- -> load +**. Panel negative, load negative and INA219 GND share common ground. Use a load suitable for the panel's rated voltage/power. The panel is measured, not directly used to power the ESP32 or servos in this drawing. With no load, there is no useful output-current/power comparison.

The XD-17 is a connector, not a voltage regulator. Use an actual regulated 5V supply sized for both servos (e.g. 2A or greater; verify against the servo ratings). Both boards use USB power. Do not connect their positive supply outputs together; only their grounds are shared. LDR and water outputs must remain within ESP32's 3.3V input range.

Bare four-pin DHT22 requires a 4.7k-10k ohm pull-up from DATA to 3V3; its NC pin stays open. A sensor module may already contain this resistor. Follow the actual module pin labels. LDR DO is unused.

**This task updates the drawing only.** Current tracker firmware still needs code to read INA219, BH1750FVI, DHT22 and the water sensor on these newly assigned pins.

References: [ROHM BH1750FVI datasheet](https://www.mouser.com/datasheet/2/348/bh1750fvi-e-186247.pdf), [Espressif GPIO reference](https://docs.espressif.com/projects/esp-idf/en/stable/esp32/api-reference/peripherals/gpio.html).
