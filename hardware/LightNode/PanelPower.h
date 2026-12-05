#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <math.h>

// INA219 on the Node only. Standard R100 breakout has a 0.1 ohm shunt.
namespace panelPower {
constexpr uint8_t kSda = 21, kScl = 22, kAddress = 0x40;
constexpr float kShuntOhms = 0.1f; // Change only if the breakout shunt is not R100.
// Preliminary zero-current correction from the VIN+/VIN- shorted test on 2026-12-05.
// Mean measured offset about -2.33 mA -> add +2.33 mA. Recheck after hardware changes.
constexpr float kCurrentCorrectionMa = 2.33f;
constexpr uint32_t kReadMs = 1000;
struct Reading { bool valid = false; uint32_t at = 0; int32_t millivolts = 0, microamps = 0, rawMicroamps = 0; };
static QueueHandle_t readings = nullptr;
static TwoWire bus(0);
static volatile bool diagnosticRequested = true;
inline void requestDiagnostic() { diagnosticRequested = true; }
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
  value.rawMicroamps = lroundf(shuntMv * 1000.0f / kShuntOhms);
  value.microamps = value.rawMicroamps + lroundf(kCurrentCorrectionMa * 1000.0f);
  // Keep the signed result: do not turn noise/reverse current into a fake positive value.
  return value;
}
// Read-only diagnostics; never change the configured sensor address automatically.
inline const char* wireErrorName(uint8_t error) {
  switch (error) {
    case 0: return "ACK";
    case 1: return "DATA_TOO_LONG";
    case 2: return "NO_ADDRESS_ACK";
    case 3: return "NO_DATA_ACK";
    case 4: return "BUS_ERROR";
    case 5: return "TIMEOUT";
    default: return "OTHER_I2C_ERROR";
  }
}
inline uint8_t probeAddress(uint8_t address) {
  bus.beginTransmission(address);
  return bus.endTransmission();
}
inline void diagnose() {
  static bool ran = false;
  static uint32_t lastAt = 0;
  const uint32_t now = millis();
  if (ran && now - lastAt < 5000) return;
  ran = true; lastAt = now;
  const uint8_t result = probeAddress(kAddress);
  Serial.printf("INA219_DIAG Node SDA=G21 level=%d SCL=G22 level=%d | address=0x%02X I2C_CODE=%u %s\n",
                digitalRead(kSda), digitalRead(kScl), kAddress, result, wireErrorName(result));
  if (result == 0) {
    uint16_t config = 0, rawBus = 0, rawShunt = 0;
    const bool configOk = readRegister(0x00, config);
    const bool busOk = readRegister(0x02, rawBus);
    const bool shuntOk = readRegister(0x01, rawShunt);
    Serial.printf("INA219_REG config_ok=%d config=0x%04X bus_ok=%d bus=0x%04X shunt_ok=%d shunt=0x%04X math_overflow=%d\n",
                  configOk, config, busOk, rawBus, shuntOk, rawShunt, busOk && (rawBus & 1));
    Serial.println("INA219_HINT: address responds; check register read results, panel VIN wiring and measurement range.");
  } else {
    unsigned found = 0;
    Serial.println("INA219_SCAN: checking possible INA219 addresses 0x40..0x4F on Node G21/G22.");
    for (uint8_t address = 0x40; address <= 0x4F; ++address) {
      if (probeAddress(address) == 0) {
        ++found; Serial.printf("INA219_SCAN_FOUND address=0x%02X (firmware expects 0x%02X)\n", address, kAddress);
      }
    }
    if (!found) Serial.println("INA219_SCAN_NONE: no address responds; check module VCC->Node3V3, GND->NodeGND, SDA->G21, SCL->G22. VIN+/VIN- are not sensor power pins.");
  }
}

inline void worker(void*) {
  bus.begin(kSda, kScl, 100000); bus.setTimeOut(15);
  bool configured = false;
  while (true) {
    if (!configured) {
      configured = writeRegister(0x00, 0x399F); // 32 V range, +/-320 mV PGA, 12-bit continuous bus/shunt.
      uint16_t config = 0;
      configured = configured && readRegister(0x00, config) && config == 0x399F;
      if (configured) Serial.println("E8 DRIVER: own I2C register driver; config 0x399F verified; bus 4mV/bit, signed shunt 10uV/bit, R100=0.1ohm.");
    }
    if (diagnosticRequested) { diagnosticRequested = false; diagnose(); }
    Reading value;
    if (configured) { vTaskDelay(pdMS_TO_TICKS(5)); value = measure(); }
    if (!value.valid) { configured = false; value.at = millis(); }
    xQueueOverwrite(readings, &value);
    if (value.valid) Serial.printf("INA219 panel=%.3f V current=%.3f mA | RAW_CURRENT=%.3f mA CORRECTION=%+.3f mA | I2C SDA21 SCL22 addr=0x40\n",
                                  value.millivolts / 1000.0, value.microamps / 1000.0,
                                  value.rawMicroamps / 1000.0, kCurrentCorrectionMa);
    else {
      Serial.println("INA219 unavailable: check SDA21/SCL22, 3V3/GND, address 0x40 and measurement range.");
      diagnose();
    }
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
