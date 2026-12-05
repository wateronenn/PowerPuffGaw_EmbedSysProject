#pragma once
#include <Arduino.h>
#include <Wire.h>
#include <DHTesp.h>
#include <math.h>

namespace trackerSensors {
constexpr uint8_t kSda = 21, kScl = 18, kDhtPin = 19, kWaterPin = 34;
constexpr uint8_t kBhAddress = 0x23; // BH1750 ADDR tied to GND. DAT is SDA.
constexpr uint32_t kEnvironmentMaxAgeMs = 6000, kPowerMaxAgeMs = 5000;
constexpr int kWaterWetRaw = 1500, kWaterDryRaw = 1200; // Calibrate using your dry/wet readings.
struct Environment {
  float temperature = NAN, humidity = NAN, lux = NAN;
  int waterRaw = -1; bool wet = false;
  uint32_t dhtAt = 0, lightAt = 0, waterAt = 0;
};
struct Power {
  uint32_t boot = 0, sequence = 0, at = 0;
  bool valid = false; float voltage = NAN, current = NAN;
};
static QueueHandle_t updates = nullptr;
static Power latestPower;
static bool havePower = false;
static TwoWire bus(0);
inline bool bhCommand(uint8_t command) {
  bus.beginTransmission(kBhAddress); bus.write(command); return bus.endTransmission() == 0;
}
inline void worker(void*) {
  bus.begin(kSda, kScl, 100000); bus.setTimeOut(15);
  // Blue 3-pin sensor module used here is DHT11, DATA remains GPIO19.
  DHTesp dht; dht.setup(kDhtPin, DHTesp::DHT11);
  Serial.println("DHT_CONFIG: DHT11 on GPIO19; 2200 ms between readings.");
  analogReadResolution(12); analogSetPinAttenuation(kWaterPin, ADC_11db);
  Environment value;
  bool lightReady = false; uint32_t lastDht = millis(), lastLog = 0;
  while (true) {
    const uint32_t now = millis();
    if (now - lastDht >= 2200) {
      lastDht = now;
      const TempAndHumidity reading = dht.getTempAndHumidity();
      const bool valid = dht.getStatus() == DHTesp::ERROR_NONE && isfinite(reading.temperature)
                         && isfinite(reading.humidity) && reading.humidity >= 0 && reading.humidity <= 100;
      value.temperature = valid ? reading.temperature : NAN;
      value.humidity = valid ? reading.humidity : NAN; value.dhtAt = millis();
    }
    if (!lightReady) {
      value.lux = NAN;
      lightReady = bhCommand(0x01) && bhCommand(0x10); // Power on, continuous high resolution.
      if (!lightReady) value.lightAt = millis();
    } else {
      if (bus.requestFrom(kBhAddress, uint8_t(2)) == 2) {
        const uint16_t raw = (uint16_t(bus.read()) << 8) | bus.read();
        value.lux = raw / 1.2f; value.lightAt = millis();
      } else { value.lux = NAN; value.lightAt = millis(); lightReady = false; }
    }
    analogRead(kWaterPin); int sum = 0;
    for (int i = 0; i < 5; ++i) sum += analogRead(kWaterPin);
    value.waterRaw = sum / 5; value.waterAt = millis();
    if (value.waterRaw >= kWaterWetRaw) value.wet = true;
    else if (value.waterRaw <= kWaterDryRaw) value.wet = false;
    xQueueOverwrite(updates, &value);
    if (now - lastLog >= 2200) {
      lastLog = now;
      Serial.printf("SENSORS DHT11_G19 T=%.1f C RH=%.1f %% DHT_STATUS=%s | BH1750 DAT21 SCL18=%.1f lx | WATER34=%d %s (wet>=%d dry<=%d)\n",
                    value.temperature, value.humidity, dht.getStatusString(), value.lux, value.waterRaw,
                    value.wet ? "WET" : "DRY", kWaterWetRaw, kWaterDryRaw);
    }
    vTaskDelay(pdMS_TO_TICKS(200)); // BH1750 needs >=180 ms after starting measurement.
  }
}
inline void begin() {
  updates = xQueueCreate(1, sizeof(Environment));
  if (!updates || xTaskCreatePinnedToCore(worker, "weather-sensors", 4096, nullptr, 1, nullptr, 0) != pdPASS)
    Serial.println("SENSORS unavailable: sensor task could not start.");
}
inline Environment snapshot() {
  Environment value;
  if (updates) xQueuePeek(updates, &value, 0);
  return value;
}
// Additional CRC-protected P frames coexist with the unchanged R/A LDR protocol.
inline bool receivePower(const char* message) {
  if (strncmp(message, "P,", 2) != 0) return false;
  unsigned long boot = 0, seq = 0, age = 0; int valid = 0, end = 0;
  long millivolts = 0, microamps = 0;
  if (sscanf(message, "P,%lu,%lu,%lu,%d,%ld,%ld%n", &boot, &seq, &age, &valid,
             &millivolts, &microamps, &end) != 6 || message[end] || age >= kPowerMaxAgeMs
      || (valid != 0 && valid != 1) || millivolts < 0 || millivolts > 26000
      || microamps < -3276800 || microamps > 3276700) return true;
  if (havePower && boot == latestPower.boot && int32_t(seq - latestPower.sequence) <= 0) return true;
  latestPower = {uint32_t(boot), uint32_t(seq), millis() - uint32_t(age), bool(valid),
                 valid ? millivolts / 1000.0f : NAN, valid ? microamps / 1000.0f : NAN};
  havePower = true;
  return true;
}
inline Power powerSnapshot() { return latestPower; }
} // namespace trackerSensors
