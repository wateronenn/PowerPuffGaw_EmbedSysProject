#include <Arduino.h>
#include <esp_random.h>
#include <SolarLink.h>
#include "PanelPower.h"

// Board: ESP32 Dev Module (ESP-32F / original ESP32).
constexpr uint8_t kLdrPins[] = {32, 35, 34, 33};  // TL, TR, BL, BR
// Raw ADC everywhere: lower = brighter, higher = darker.
constexpr uint8_t kAverageSamples = 5;
constexpr uint8_t kRx = 16, kTx = 17;
constexpr uint32_t kSampleMs = 75, kRetryMs = 20, kLogMs = 300;
constexpr uint8_t kMaxAttempts = 3;

HardwareSerial gateway(1);
SolarLinkReader reader;
uint32_t bootId, sequence = 0, lastSample = 0, lastSend = 0, lastLog = 0;
int raw[4] = {};
bool pending = false;
uint8_t attempts = 0;
char payload[100] = {};
uint32_t acknowledged = 0, timedOut = 0;

int readAverage(uint8_t pin) {
  analogRead(pin);  // Allow the ADC channel to settle.
  int sum = 0;
  for (int i = 0; i < kAverageSamples; ++i) sum += analogRead(pin);
  return sum / kAverageSamples;
}

void takeSample() {
  for (int i = 0; i < 4; ++i) {
    raw[i] = readAverage(kLdrPins[i]);
  }
  if (pending) ++timedOut;
  ++sequence;
  snprintf(payload, sizeof(payload), "R,%lu,%lu,%d,%d,%d,%d",
           (unsigned long)bootId, (unsigned long)sequence,
           raw[0], raw[1], raw[2], raw[3]);
  pending = true;
  attempts = 0;
}

void readAcknowledgements() {
  while (char* message = reader.next(gateway)) {
    unsigned long boot = 0, seq = 0;
    int end = 0;
    if (sscanf(message, "A,%lu,%lu%n", &boot, &seq, &end) == 2
        && !message[end] && pending && boot == bootId && seq == sequence) {
      pending = false;
      ++acknowledged;
    }
  }
}

void setup() {
  Serial.begin(115200);
  gateway.begin(115200, SERIAL_8N1, kRx, kTx);
  analogReadResolution(12);
  for (auto pin : kLdrPins) analogSetPinAttenuation(pin, ADC_11db);
  bootId = esp_random();
  panelPower::begin();
  Serial.println("LIGHT NODE: TL=G32 TR=G35 BL=G34 BR=G33; UART TX17 RX16");
  Serial.println("RAW: lower=brighter, higher=darker. Mean of 5 readings; new data every 75 ms.");
}

void loop() {
  if (Serial.available() && Serial.read() == 'i') panelPower::requestDiagnostic();
  readAcknowledgements();
  const uint32_t now = millis();
  if (now - lastSample >= kSampleMs) {
    lastSample = now;
    takeSample();
  }
  if (pending && (!attempts || now - lastSend >= kRetryMs)) {
    if (attempts < kMaxAttempts) {
      sendFrame(gateway, payload);
      ++attempts;
      lastSend = now;
    } else {
      pending = false;
      ++timedOut;
    }
  }
  if (now - lastLog >= kLogMs) {
    lastLog = now;
    Serial.printf("RAW TL=%d TR=%d BL=%d BR=%d | SEQ=%lu | ACK=%lu LOST=%lu\n",
                  raw[0], raw[1], raw[2], raw[3], (unsigned long)sequence,
                  (unsigned long)acknowledged, (unsigned long)timedOut);
  }
  panelPower::Reading panel;
  if (panelPower::next(panel)) {
    static uint32_t powerSequence = 0;
    char powerPayload[100];
    snprintf(powerPayload, sizeof(powerPayload), "P,%lu,%lu,%lu,%d,%ld,%ld",
             (unsigned long)bootId, (unsigned long)++powerSequence,
             (unsigned long)(millis() - panel.at), int(panel.valid),
             (long)panel.millivolts, (long)panel.microamps);
    sendFrame(gateway, powerPayload);
  }
  delay(1);
}
