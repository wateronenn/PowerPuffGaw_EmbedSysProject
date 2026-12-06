# ESP-32F two-board wiring with DHT22 and BH1750

Keep the existing LDR, UART, servo and external 5 V connections from the upper diagram.

| Gateway sensor | Sensor pin | ESP-32F pin |
|---|---|---|
| DHT22 | DATA | GPIO19 |
| DHT22 | VCC / GND | 3V3 / GND |
| BH1750 | SDA | GPIO21 |
| BH1750 | SCL | GPIO18 |
| BH1750 | VCC / GND | 3V3 / GND |
| BH1750 | ADDR | GND (0x23), if exposed |

GPIO22 remains Tilt and GPIO23 remains Pan. Configure I2C with `Wire.begin(21, 18)`; the default SCL GPIO22 conflicts with the servo. CLK/SD0/SD1 labels on the ESP32 belong to the flash interface, not the BH1750 connection.

A bare DHT22 requires a DATA pull-up to 3V3 (4.7k-10k ohm); NC is left open. Check module labels rather than relying on connector order. All positions in this drawing are illustrative.

This is a wiring plan. The current Gateway firmware still needs sensor reading code for DHT22 and BH1750; it has not been changed by this drawing task.

Sources: [Espressif pin definitions](https://www.espressif.com/sites/default/files/documentation/esp32-wroom-32_datasheet_en.pdf), [ROHM BH1750 datasheet](https://www.mouser.com/datasheet/2/348/bh1750fvi-e-186247.pdf).
