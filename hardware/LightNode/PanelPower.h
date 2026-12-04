#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <math.h>

// INA219 on the Node only. Standard R100 breakout has a 0.1 ohm shunt.
namespace panelPower {
constexpr uint8_t kSda = 21, kScl = 22, kAddress = 0x40;
constexpr float kShuntOhms = 0.1f; // Change only if the breakout shunt is not R100.
constexpr uint32_t kReadMs = 1000;
struct Reading { bool valid = false; uint32_t at = 0; int32_t millivolts = 0, microamps = 0; };
static QueueHandle_t readings = nullptr;
static TwoWire bus(0);
inline bool writeRegister(uint8_t reg, uint16_t value) {
  bus.beginTransmission(kAddress); bus.write(reg); bus.write(value >> 8); bus.write(value & 255);
  return bus.endTransmission() == 0;
}
inline bool readRegister(uint8_t reg, uint16_t& value) {
  bus.beginTransmission(kAddress); bus.write(reg);
  if (bus.endTransmission(false) != 0 || bus.requestFrom(kAddress, uint8_t(2)) != 2) return false;
  value = (uint16_t(bus.read()) << 8) | bus.read(); return true;
}
inline Reading measure() {
  Reading value; uint16_t rawBus = 0, rawShunt = 0;
  if (!readRegister(0x02, rawBus) || !readRegister(0x01, rawShunt) || (rawBus & 1)) return value;
  const float shuntMv = int16_t(rawShunt) * 0.01f; // 10 microvolt / bit.
  const float panelMv = (rawBus >> 3) * 4.0f + shuntMv; // VIN- bus + shunt = VIN+ panel.
  if (panelMv < 0 || panelMv > 26000 || kShuntOhms <= 0) return value;
  value.valid = true; value.at = millis();
  value.millivolts = lroundf(panelMv);
  value.microamps = lroundf(shuntMv * 1000.0f / kShuntOhms);
  return value;
}
inline void worker(void*) {
  bus.begin(kSda, kScl, 100000); bus.setTimeOut(15);
  bool configured = false;
  while (true) {
    if (!configured) configured = writeRegister(0x00, 0x399F); // Continuous bus/shunt, 12 bit.
    Reading value;
    if (configured) { vTaskDelay(pdMS_TO_TICKS(5)); value = measure(); }
    if (!value.valid) { configured = false; value.at = millis(); }
    xQueueOverwrite(readings, &value);
    if (value.valid) Serial.printf("INA219 panel=%.3f V current=%.3f mA | I2C SDA21 SCL22 addr=0x40\n",
                                  value.millivolts / 1000.0, value.microamps / 1000.0);
    else Serial.println("INA219 unavailable: check SDA21/SCL22, 3V3/GND, address 0x40 and measurement range.");
    vTaskDelay(pdMS_TO_TICKS(kReadMs));
  }
}
inline void begin() {
  readings = xQueueCreate(1, sizeof(Reading));
  if (!readings || xTaskCreatePinnedToCore(worker, "ina219", 3072, nullptr, 1, nullptr, 0) != pdPASS)
    Serial.println("INA219 unavailable: sensor task could not start.");
}
inline bool next(Reading& value) { return readings && xQueueReceive(readings, &value, 0) == pdPASS; }
} // namespace panelPower
