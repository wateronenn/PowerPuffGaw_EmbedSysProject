#include <Arduino.h>
#include <ESP32Servo.h>
#include <SolarLink.h>
#include "CloudLink.h"

// Board: ESP32 Dev Module (ESP-32F / original ESP32).
constexpr uint8_t kRx = 16, kTx = 17;
constexpr uint8_t kStopPin = 27; // INPUT_PULLUP: momentarily connect only to GND.
TaskHandle_t controlTaskHandle = nullptr;
void IRAM_ATTR stopInputIsr() {
  BaseType_t wake = pdFALSE;
  if (controlTaskHandle) vTaskNotifyGiveFromISR(controlTaskHandle, &wake);
  if (wake) portYIELD_FROM_ISR();
}
void motorControlTask(void*);
constexpr uint8_t kPanPin = 23, kTiltPin = 22;
// Continuous rotation: microseconds control direction/speed, never position.
constexpr int kPanStopUs = 1500, kTiltStopUs = 1500;
constexpr int kPanDriveUs = 200, kTiltDriveUs = 200;
constexpr uint32_t kBurstMs = 100, kRestMs = 400;
constexpr uint32_t kTiltUpBurstMs = 300, kTiltDownBurstMs = 50;
constexpr uint32_t kTrackingMaxMs = 30000; // End a session if balance is never reached.
// Display-only time estimate. It never limits or determines motor movement.
constexpr float kTiltInitialDeg = 90.0f;
constexpr float kTiltEstimatedDegPerSec = 180.0f; // initial assumption, NOT measured
constexpr int kTolerance = 80;
constexpr int kHoldSpreadRaw = 250;  // More sensitive: HOLD when max(raw)-min(raw) <= 250.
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
bool trackingStarted = false, trackingTimedOut = false;
uint32_t trackingStartedAt = 0;
char lastDecisionId[37] = {};
bool manualEnabled = false;
cloud::ControlState manualState{};
uint32_t manualStartedAt = 0;
char lastManualCommandId[37] = {};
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
    if (trackerSensors::receivePower(message)) continue;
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
    cloud::Sample outgoing{uint32_t(sample.boot), uint32_t(sample.sequence), lastReceived,
                  sample.tl, sample.tr, sample.bl, sample.br, panDirection,
                  (strcmp(operatingMode, "MOVING") == 0 || strcmp(operatingMode, "MANUAL_MOVING") == 0), driving, operatingMode,
                  strcmp(verticalCommand, "UP") == 0 ? 1 : strcmp(verticalCommand, "DOWN") == 0 ? -1 : 0,
                  estimatedTiltDeg, kHoldSpreadRaw, kTolerance};
    outgoing.environment = trackerSensors::snapshot();
    outgoing.power = trackerSensors::powerSnapshot();
    cloud::offer(outgoing);
  }
}

void updateTiltEstimate(uint32_t now) {
  const uint32_t elapsed = now - lastTiltEstimate;
  lastTiltEstimate = now;
  const int direction = strcmp(verticalCommand, "UP") == 0 ? 1
                      : strcmp(verticalCommand, "DOWN") == 0 ? -1 : 0;
  estimatedTiltDeg += direction * (float)elapsed * kTiltEstimatedDegPerSec / 1000.0f;
}

void printAction() {
  Serial.printf("ACTION H=%s V=%s | dH=%d dV=%d | STATUS=%s | PAN_US=%d TILT_US=%d\n",
                horizontalCommand, verticalCommand, diffH, diffV, operatingMode, pan, tilt);
  Serial.printf("TILT_EST_DEG=%.1f (display-only time estimate; NO_ANGLE_LIMIT)\n", estimatedTiltDeg);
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
  if (manualEnabled && decision.action != cloud::Action::EmergencyStop) {
    approved = false;
    return; // AI replies cannot interrupt an operator's short manual command.
  }
  if (decision.action == cloud::Action::Track) {
    if (!decision.id[0]) return;
    const bool newDecision = strcmp(decision.id, lastDecisionId) != 0;
    if (newDecision) {
      strlcpy(lastDecisionId, decision.id, sizeof(lastDecisionId));
      trackingTimedOut = false;
    }
    // TRACK means WORK permission, not a consumable movement command.
    // Repeated backend replies renew freshness without resetting the run timer.
    approval = decision;
    approved = automatic;
    return;
  }
  approved = trackingStarted = trackingTimedOut = false;
  emergencyLatched = decision.action == cloud::Action::EmergencyStop;
  operatingMode = emergencyLatched ? "EMERGENCY_STOP" : "AI_REST";
  stopServos();
  if (emergencyLatched) Serial.println("EMERGENCY_STOP: outputs neutral; a reset is required after clearing the backend latch.");
}

void receiveControlState() {
  cloud::ControlState state;
  if (!cloud::nextControl(state)) return;
  manualState = state;
  if (state.stopped) {
    emergencyLatched = true;
    approved = trackingStarted = false;
    operatingMode = "EMERGENCY_STOP";
    stopServos();
    return;
  }
  if (emergencyLatched) return;
  if (manualEnabled != state.manual) {
    manualEnabled = state.manual;
    approved = trackingStarted = false;
    lastManualCommandId[0] = '\0';
    operatingMode = manualEnabled ? "MANUAL_HOLD" : "AI_REST";
    stopServos();
  }
  if (!manualEnabled) return;
  if (!state.leaseValid || !automatic || pwmFailed) {
    operatingMode = "MANUAL_HOLD";
    stopServos();
    return;
  }
  if (!state.commandValid || !state.commandId[0]
      || strcmp(state.commandId, lastManualCommandId) == 0) return;
  strlcpy(lastManualCommandId, state.commandId, sizeof(lastManualCommandId));
  stopServos();
  int h = 0, v = 0;
  if (state.direction == cloud::ManualDirection::Left) h = -1;
  else if (state.direction == cloud::ManualDirection::Right) h = 1;
  else if (state.direction == cloud::ManualDirection::Up) v = 1;
  else if (state.direction == cloud::ManualDirection::Down) v = -1;
  if (!h && !v) { operatingMode = "MANUAL_HOLD"; return; }
  horizontalCommand = h > 0 ? "RIGHT" : h < 0 ? "LEFT" : "HOLD";
  verticalCommand = v > 0 ? "UP" : v < 0 ? "DOWN" : "HOLD";
  pan = constrain(kPanStopUs + h * kPanDirection * kPanDriveUs, 1000, 2000);
  tilt = constrain(kTiltStopUs + v * kTiltDirection * kTiltDriveUs, 1000, 2000);
  panServo.writeMicroseconds(pan);
  tiltServo.writeMicroseconds(tilt);
  driving = true;
  manualStartedAt = millis();
  operatingMode = "MANUAL_MOVING";
  printAction();
}

void controlManual(uint32_t now) {
  updateTiltEstimate(now);
  const char* hold = nullptr;
  if (emergencyLatched) hold = "EMERGENCY_STOP";
  else if (pwmFailed) hold = "PWM_FAIL";
  else if (!automatic || !manualState.leaseValid) hold = "MANUAL_HOLD";
  else if (WiFi.status() != WL_CONNECTED
           || now - manualState.at >= cloud::kManualControlFreshMs) hold = "NETWORK_HOLD";
  else if (driving && now - manualStartedAt >=
           (strcmp(verticalCommand, "UP") == 0 ? kTiltUpBurstMs
            : strcmp(verticalCommand, "DOWN") == 0 ? kTiltDownBurstMs
            : cloud::kManualPulseMs)) hold = "MANUAL_HOLD";
  if (hold) { operatingMode = hold; stopServos(); }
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
  if (hold) {
    operatingMode = hold;
    approved = trackingStarted = false;
    stopServos();
    return;
  }
  if (!approved || now - approval.at >= cloud::kWorkStateMaxAgeMs
      || sample.boot != approval.sample.boot) {
    approved = trackingStarted = false;
    operatingMode = "AI_REST";
    stopServos();
    return;
  }
  if (spreadRaw <= kHoldSpreadRaw) {
    // Balance stops motors, but WORK remains valid. New imbalance resumes
    // tracking automatically without another AI call or decision ID.
    operatingMode = "BALANCED_HOLD";
    trackingStarted = trackingTimedOut = false;
    stopServos();
    return;
  }
  if (trackingTimedOut || (trackingStarted && now - trackingStartedAt >= kTrackingMaxMs)) {
    trackingStarted = false;
    trackingTimedOut = true;
    operatingMode = "TRACK_TIMEOUT_HOLD";
    stopServos();
    return;
  }

  operatingMode = "MOVING";
  if (driving) {
    const bool hChanged = pan != kPanStopUs && strcmp((diffH > kTolerance ? "RIGHT" : diffH < -kTolerance ? "LEFT" : "HOLD"), horizontalCommand) != 0;
    const bool vChanged = tilt != kTiltStopUs && strcmp((diffV > kTolerance ? "UP" : diffV < -kTolerance ? "DOWN" : "HOLD"), verticalCommand) != 0;
    if (hChanged || vChanged) { stopServos(); return; }
    // Stop each axis independently so changing tilt timing leaves pan unchanged.
    const uint32_t elapsed = now - lastMove;
    const uint32_t tiltBurstMs = strcmp(verticalCommand, "UP") == 0 ? kTiltUpBurstMs : kTiltDownBurstMs;
    if (pan != kPanStopUs && elapsed >= kBurstMs) {
      pan = kPanStopUs;
      horizontalCommand = "HOLD";
      panServo.writeMicroseconds(pan);
    }
    if (tilt != kTiltStopUs && elapsed >= tiltBurstMs) {
      tilt = kTiltStopUs;
      verticalCommand = "HOLD";
      tiltServo.writeMicroseconds(tilt);
    }
    if (pan == kPanStopUs && tilt == kTiltStopUs) stopServos();
    return;
  }
  if (!newSample || now - lastMove < kRestMs) return;
  newSample = false;
  const int h = direction(diffH);
  const int v = direction(diffV);
  if (!h && !v) {
    trackingStarted = false;
    operatingMode = "NO_DIRECTION_HOLD";
    stopServos();
    return;
  }
  if (!trackingStarted) {
    trackingStarted = true;
    trackingStartedAt = now;
  }
  horizontalCommand = h > 0 ? "RIGHT" : h < 0 ? "LEFT" : "HOLD";
  verticalCommand = v > 0 ? "UP" : v < 0 ? "DOWN" : "HOLD";
  pan = constrain(kPanStopUs + h * kPanDirection * kPanDriveUs, 1000, 2000);
  tilt = constrain(kTiltStopUs + v * kTiltDirection * kTiltDriveUs, 1000, 2000);
  panServo.writeMicroseconds(pan);
  tiltServo.writeMicroseconds(tilt);
  driving = true;
  lastMove = now;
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
  Serial.println("CONTINUOUS servo: pan 100 ms, tilt UP 300 ms / DOWN 50 ms drive, at least 400 ms neutral rest. s/c=stop, g=allow fresh AI decisions. AI TRACK=WORK, HOLD=REST. WORK tracks/resumes automatically; 30 s movement timeout.");
  Serial.println("PAN_US/TILT_US are pulse commands, NOT measured angles. No measured position or automatic homing.");
  Serial.println("NO_ANGLE_LIMIT: Auto and Manual use no software angle bounds. Tilt estimate is display-only. Pulse timeout, link checks and emergency stop remain active.");
  Serial.println("RAW everywhere: lower=brighter, higher=darker; BALANCED_HOLD when max-min <= 250.");
  pinMode(kStopPin, INPUT_PULLUP);
  trackerSensors::begin();
  cloud::begin();
  // E1: physical control outranks sensors (2) and network/storage (1).
  if (xTaskCreatePinnedToCore(motorControlTask, "motor-control", 6144, nullptr,
                              3, &controlTaskHandle, 1) != pdPASS) {
    Serial.println("CONTROL_TASK_FAIL: motors stay neutral; reset required.");
    return;
  }
  attachInterrupt(digitalPinToInterrupt(kStopPin), stopInputIsr, FALLING);
  // A stop wire already connected at boot must inhibit motion as well.
  if (digitalRead(kStopPin) == LOW) xTaskNotifyGive(controlTaskHandle);
  Serial.println("E1 TASKS: motor-control P3/core1; weather P2/core0; cloud/live/manual/outbox P1/core0.");
  Serial.println("E2 STOP: touch Gateway G27 to GND; latched until EN/reset with wire removed.");
}

void motorControlTask(void*) {
  // E2: ISR only notifies; all PWM, logging and latching happen in this task.
  for (;;) {
    if (ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(2))) {
      emergencyLatched = true;
      automatic = approved = trackingStarted = false;
      operatingMode = "LOCAL_STOP";
      stopServos();
      Serial.println("LOCAL_STOP G27: neutral PWM latched; remove wire and press EN to reset.");
    }
    receiveLight();
    readCommands();
    receiveControlState();
    receiveCloudDecision();
    const uint32_t now = millis();
    if (!emergencyLatched) {
      if (manualEnabled) controlManual(now);
      else control(now);
    } else stopServos();
    if (now - lastLog >= kLogMs) { lastLog = now; report(now); }
  }
}

void loop() {
  // Arduino loop is idle. Motor state/PWM have one owner: motorControlTask.
  delay(1000);
}
