#include <Arduino.h>
#include <ESP32Servo.h>
#include <SolarLink.h>
#include "CloudLink.h"

// Board: ESP32 Dev Module (ESP-32F / original ESP32).
constexpr uint8_t kRx = 16, kTx = 17;
constexpr uint8_t kPanPin = 23, kTiltPin = 22;
// Continuous rotation: microseconds control direction/speed, never position.
constexpr int kPanStopUs = 1500, kTiltStopUs = 1500;
constexpr int kPanDriveUs = 200, kTiltDriveUs = 200;
constexpr uint32_t kBurstMs = 100, kRestMs = 400;
// Estimated tilt limits only. Place the mechanism at its 90-degree reference
// before EVERY reset. Calibrate speed at the configured drive pulse and load.
constexpr float kTiltInitialDeg = 90.0f;
constexpr float kTiltMinDeg = 70.0f, kTiltMaxDeg = 120.0f; // former 110 + 10
constexpr float kTiltEstimatedDegPerSec = 180.0f; // initial assumption, NOT measured
constexpr int kTolerance = 160;
constexpr int kHoldSpreadRaw = 500;  // HOLD both axes when max(raw)-min(raw) <= 500.
constexpr int kDarkRawThreshold = 3945;  // DARK_HOLD when mean RAW > 3945.
constexpr uint32_t kLinkTimeoutMs = 800, kLogMs = 300;
// Flip only the axis that physically moves AWAY from the brighter side.
constexpr int kPanDirection = 1, kTiltDirection = 1;

struct LightSample {
  unsigned long boot = 0, sequence = 0;
  int tl = 0, tr = 0, bl = 0, br = 0;
};

HardwareSerial node(1);
SolarLinkReader reader;
Servo panServo, tiltServo;
LightSample sample;
bool haveSample = false, newSample = false, automatic = true;
bool servosReady = false, pwmFailed = false;
uint32_t lastReceived = 0, lastMove = 0, lastLog = 0;
bool driving = false;
bool emergencyLatched = false, approved = false;
cloud::Decision approval{};
float estimatedTiltDeg = kTiltInitialDeg;
uint32_t lastTiltEstimate = 0;
int pan = kPanStopUs, tilt = kTiltStopUs;
int leftRaw = 0, rightRaw = 0, topRaw = 0, bottomRaw = 0;
int diffH = 0, diffV = 0, averageRaw = 0, spreadRaw = 0;
const char* horizontalCommand = "HOLD";
const char* verticalCommand = "HOLD";
const char* operatingMode = "WAIT_NODE";

bool fresh(uint32_t now) {
  return haveSample && now - lastReceived < kLinkTimeoutMs;
}

void receiveLight() {
  while (char* message = reader.next(node)) {
    LightSample incoming;
    int end = 0;
    const int fields = sscanf(message, "R,%lu,%lu,%d,%d,%d,%d%n",
                              &incoming.boot, &incoming.sequence,
                              &incoming.tl, &incoming.tr, &incoming.bl, &incoming.br, &end);
    if (fields != 6 || message[end]) continue;
    if (incoming.tl < 0 || incoming.tl > 4095 || incoming.tr < 0 || incoming.tr > 4095
        || incoming.bl < 0 || incoming.bl > 4095 || incoming.br < 0 || incoming.br > 4095) continue;
    char ack[40];
    snprintf(ack, sizeof(ack), "A,%lu,%lu", incoming.boot, incoming.sequence);
    sendFrame(node, ack);
    if (haveSample && incoming.boot == sample.boot
        && int32_t(incoming.sequence - sample.sequence) <= 0) continue;
    sample = incoming;
    haveSample = newSample = true;
    lastReceived = millis();
    leftRaw = (sample.tl + sample.bl) / 2;
    rightRaw = (sample.tr + sample.br) / 2;
    topRaw = (sample.tl + sample.tr) / 2;
    bottomRaw = (sample.bl + sample.br) / 2;
    // Smaller raw means brighter: positive dH -> RIGHT, positive dV -> UP.
    diffH = leftRaw - rightRaw;
    diffV = bottomRaw - topRaw;
    averageRaw = (sample.tl + sample.tr + sample.bl + sample.br) / 4;
    spreadRaw = max(max(sample.tl, sample.tr), max(sample.bl, sample.br))
                - min(min(sample.tl, sample.tr), min(sample.bl, sample.br));
    const int panDirection = strcmp(horizontalCommand, "RIGHT") == 0 ? 1
                           : strcmp(horizontalCommand, "LEFT") == 0 ? -1 : 0;
    cloud::offer({uint32_t(sample.boot), uint32_t(sample.sequence), lastReceived,
                  sample.tl, sample.tr, sample.bl, sample.br, panDirection});
  }
}

void updateTiltEstimate(uint32_t now) {
  const uint32_t elapsed = now - lastTiltEstimate;
  lastTiltEstimate = now;
  const int direction = strcmp(verticalCommand, "UP") == 0 ? 1
                      : strcmp(verticalCommand, "DOWN") == 0 ? -1 : 0;
  estimatedTiltDeg = constrain(estimatedTiltDeg + direction * elapsed
                               * kTiltEstimatedDegPerSec / 1000.0f,
                               kTiltMinDeg, kTiltMaxDeg);
}

void printAction() {
  Serial.printf("ACTION H=%s V=%s | dH=%d dV=%d | STATUS=%s | PAN_US=%d TILT_US=%d\n",
                horizontalCommand, verticalCommand, diffH, diffV, operatingMode, pan, tilt);
  Serial.printf("TILT_EST_DEG=%.1f MIN_EST=%.1f MAX_EST=%.1f (time estimate, not measured)\n",
                estimatedTiltDeg, kTiltMinDeg, kTiltMaxDeg);
}

void stopServos() {
  updateTiltEstimate(millis());
  const bool changed = driving;
  pan = kPanStopUs;
  tilt = kTiltStopUs;
  if (servosReady) {
    panServo.writeMicroseconds(pan);
    tiltServo.writeMicroseconds(tilt);
  }
  driving = false;
  horizontalCommand = verticalCommand = "HOLD";
  if (changed) {
    lastMove = millis();
    // Require a sample received AFTER stopping before another burst.
    newSample = false;
    printAction();
  }
}

bool startServos() {
  panServo.setPeriodHertz(50);
  tiltServo.setPeriodHertz(50);
  panServo.attach(kPanPin, 1000, 2000);
  tiltServo.attach(kTiltPin, 1000, 2000);
  servosReady = panServo.attached() && tiltServo.attached();
  // Neutralize even a partially attached output before detaching on failure.
  if (panServo.attached()) panServo.writeMicroseconds(kPanStopUs);
  if (tiltServo.attached()) tiltServo.writeMicroseconds(kTiltStopUs);
  if (!servosReady) {
    panServo.detach();
    tiltServo.detach();
    pwmFailed = true;
    Serial.println("PWM_FAIL: servo outputs could not be attached; reset to retry.");
    return false;
  }
  Serial.printf("PWM_OK: PAN=G%d TILT=G%d; neutral PAN_US=%d TILT_US=%d\n",
                kPanPin, kTiltPin, pan, tilt);
  return true;
}

void readCommands() {
  while (Serial.available()) {
    const int key = Serial.read();
    if (key == 's' || key == 'c') {
      automatic = false;
      approved = false;
      operatingMode = "MANUAL_HOLD";
      stopServos();
      printAction();
    }
    if (key == 'g') { automatic = true; newSample = approved = false; }
  }
}

void receiveCloudDecision() {
  cloud::Decision decision;
  if (!cloud::next(decision) || emergencyLatched) return;
  approved = decision.action == cloud::Action::Track && automatic;
  if (approved) {
    approval = decision;
    return;
  }
  emergencyLatched = decision.action == cloud::Action::EmergencyStop;
  operatingMode = emergencyLatched ? "EMERGENCY_STOP" : "AI_HOLD";
  stopServos();
  if (emergencyLatched) Serial.println("EMERGENCY_STOP: outputs neutral; a reset is required after clearing the backend latch.");
}

int direction(int difference) {
  return difference > kTolerance ? 1 : difference < -kTolerance ? -1 : 0;
}

void control(uint32_t now) {
  updateTiltEstimate(now);
  const char* hold = nullptr;
  if (pwmFailed) hold = "PWM_FAIL";
  else if (emergencyLatched) hold = "EMERGENCY_STOP";
  else if (!automatic) hold = "MANUAL_HOLD";
  else if (!fresh(now)) hold = "LINK_HOLD";
  else if (WiFi.status() != WL_CONNECTED) hold = "NETWORK_HOLD";
  else if (averageRaw > kDarkRawThreshold) hold = "DARK_HOLD";
  else if (spreadRaw <= kHoldSpreadRaw) hold = "SPREAD_HOLD";
  if (hold) { operatingMode = hold; approved = false; stopServos(); return; }

  if (driving) {
    // Also stop early if new light readings no longer request this direction.
    const bool hChanged = strcmp((diffH > kTolerance ? "RIGHT" : diffH < -kTolerance ? "LEFT" : "HOLD"), horizontalCommand) != 0;
    const bool vChanged = tilt != kTiltStopUs && strcmp((diffV > kTolerance ? "UP" : diffV < -kTolerance ? "DOWN" : "HOLD"), verticalCommand) != 0;
    if (tilt != kTiltStopUs
        && ((strcmp(verticalCommand, "UP") == 0 && estimatedTiltDeg >= kTiltMaxDeg)
            || (strcmp(verticalCommand, "DOWN") == 0 && estimatedTiltDeg <= kTiltMinDeg))) {
      tilt = kTiltStopUs;
      tiltServo.writeMicroseconds(tilt);
      verticalCommand = "HOLD";
      printAction();
    }
    if (now - lastMove >= kBurstMs || hChanged || vChanged) {
      operatingMode = "REST_HOLD";
      stopServos();
    }
    return;
  }
  operatingMode = "AI_HOLD";
  if (!approved) return;
  if (now - approval.at >= cloud::kApprovalMs || sample.boot != approval.sample.boot) {
    approved = false;
    return;
  }
  operatingMode = "REST_HOLD";
  if (!newSample || now - lastMove < kRestMs) return;
  newSample = approved = false;  // One motor burst per backend TRACK decision.
  const int h = direction(diffH);
  const int requestedV = direction(diffV);
  const auto& sent = approval.sample;
  const int sentH = direction((sent.tl + sent.bl) / 2 - (sent.tr + sent.br) / 2);
  const int sentV = direction((sent.bl + sent.br) / 2 - (sent.tl + sent.tr) / 2);
  const int sentAverage = (sent.tl + sent.tr + sent.bl + sent.br) / 4;
  if (h != sentH || requestedV != sentV || abs(averageRaw - sentAverage) > kHoldSpreadRaw) return;
  const int v = (requestedV > 0 && estimatedTiltDeg >= kTiltMaxDeg)
                || (requestedV < 0 && estimatedTiltDeg <= kTiltMinDeg) ? 0 : requestedV;
  if (!h && !v) { operatingMode = requestedV ? "TILT_LIMIT_HOLD" : "BALANCED_HOLD"; return; }
  horizontalCommand = h > 0 ? "RIGHT" : h < 0 ? "LEFT" : "HOLD";
  verticalCommand = v > 0 ? "UP" : v < 0 ? "DOWN" : "HOLD";
  pan = constrain(kPanStopUs + h * kPanDirection * kPanDriveUs, 1000, 2000);
  tilt = constrain(kTiltStopUs + v * kTiltDirection * kTiltDriveUs, 1000, 2000);
  panServo.writeMicroseconds(pan);
  tiltServo.writeMicroseconds(tilt);
  driving = true;
  lastMove = now;
  operatingMode = "TRACK";
  printAction();
}

void report(uint32_t now) {
  if (!fresh(now)) {
    Serial.printf("STATUS=%s | fresh LDR data unavailable | H=HOLD V=HOLD | PAN_US=%d TILT_US=%d\n",
                  operatingMode, pan, tilt);
    return;
  }
  Serial.printf("LDR_RAW TL=%d TR=%d BL=%d BR=%d | L=%d R=%d T=%d B=%d | AVG_RAW=%d SPREAD_RAW=%d HOLD_SPREAD=%d DARK_RAW=%d | dH=%d dV=%d | STATUS=%s | H=%s V=%s | PAN_US=%d TILT_US=%d | SEQ=%lu\n",
                sample.tl, sample.tr, sample.bl, sample.br, leftRaw, rightRaw, topRaw,
                bottomRaw, averageRaw, spreadRaw, kHoldSpreadRaw, kDarkRawThreshold,
                diffH, diffV, operatingMode, horizontalCommand, verticalCommand, pan, tilt, sample.sequence);
}

void setup() {
  Serial.begin(115200);
  startServos();  // Always send neutral at startup, even before Node is connected.
  node.begin(115200, SERIAL_8N1, kRx, kTx);
  lastMove = millis();
  lastTiltEstimate = lastMove;
  Serial.printf("LIGHT GATEWAY: PAN G%d, TILT G%d; UART RX16 TX17\n", kPanPin, kTiltPin);
  Serial.println("CONTINUOUS servo: 100 ms drive, at least 400 ms neutral rest. s/c=stop, g=allow fresh AI decisions.");
  Serial.println("PAN_US/TILT_US are pulse commands, NOT measured angles. No measured position or automatic homing.");
  Serial.println("TILT ONLY: estimated limits 70..120 degrees; manually set tilt to 90 BEFORE reset. Speed assumption 180 deg/s requires calibration; not a mechanical safety limit.");
  Serial.println("RAW everywhere: lower=brighter, higher=darker; SPREAD_HOLD when max-min <= 500.");
  cloud::begin();
}

void loop() {
  receiveLight();
  readCommands();
  receiveCloudDecision();
  const uint32_t now = millis();
  control(now);
  if (now - lastLog >= kLogMs) {
    lastLog = now;
    report(now);
  }
  delay(1);
}
