#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_random.h>
#include <time.h>
#include "GatewaySensors.h"
#include "Outbox.h"
#include "ClockSync.h"

#if __has_include("TrackerSecrets.h")
#include "TrackerSecrets.h"
#else
constexpr char kWifiSsid[] = "";
constexpr char kWifiPassword[] = "";
constexpr char kTrackerApi[] = "";
constexpr char kTrackerId[] = "tracker-01";
constexpr char kDeviceKey[] = "";
constexpr char kTrackerRootCa[] = "";
#endif

// Plain HTTP is a deliberate bench-only opt-in, never an E5 configuration.
#ifndef TRACKER_ALLOW_INSECURE_HTTP
#define TRACKER_ALLOW_INSECURE_HTTP 0
#endif

// Diagnostic: 1 = do not start the 75 ms live-LDR TLS task (frees heap). Set 0 to restore.
#ifndef TRACKER_DISABLE_LIVE
#define TRACKER_DISABLE_LIVE 1
#endif

namespace cloud {

constexpr uint32_t kUploadMs = 5000, kPollMs = 1000, kMaxSampleAgeMs = 800;
constexpr uint32_t kWorkStateMaxAgeMs = 15000; // Backend renews WORK about every 5 s.
constexpr uint32_t kLiveSampleMs = 75; // Match LightNode kSampleMs (not kLogMs).

enum class Action : uint8_t { Hold, Track, EmergencyStop };

enum class ManualDirection : uint8_t { Stop, Up, Down, Left, Right };
struct ControlState {
  bool stopped = false, manual = false, leaseValid = false, commandValid = false;
  ManualDirection direction = ManualDirection::Stop;
  uint32_t at = 0;
  char commandId[37] = {};
};
constexpr uint32_t kManualControlFreshMs = 1500;
constexpr uint32_t kManualPulseMs = 100;


struct Sample {
  uint32_t boot, sequence, capturedAt;
  int tl, tr, bl, br;
  int panDirection;
  bool moving;
  bool motorDriving;
  const char* motionReason; // Points only to static firmware string literals.
  int tiltDirection;
  float tiltEstimate;
  int balanceThreshold, directionDeadband;
  trackerSensors::Environment environment;
  trackerSensors::Power power;

};

struct Decision {
  Action action;
  uint32_t at;
  Sample sample;
  char id[37];
};

static QueueHandle_t samples = nullptr;
static QueueHandle_t decisions = nullptr;
static QueueHandle_t liveSamples = nullptr;
static QueueHandle_t controlUpdates = nullptr;
// Latest good /control reply from the always-connected manual-control task.
static volatile bool controlSeenStopped = false;
static volatile uint32_t controlSeenAt = 0;

inline void publish(Action action, const Sample& sample = {}, const char* id = "") {
  Decision decision{action, millis(), sample, {}};
  strlcpy(decision.id, id, sizeof(decision.id));
  xQueueOverwrite(decisions, &decision);
}

inline void makeEventId(char (&id)[37]) {
  uint8_t b[16];
  esp_fill_random(b, sizeof(b));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  snprintf(id, sizeof(id),
           "%02x%02x%02x%02x-%02x%02x-%02x%02x-%02x%02x-%02x%02x%02x%02x%02x%02x",
           b[0], b[1], b[2], b[3], b[4], b[5], b[6], b[7],
           b[8], b[9], b[10], b[11], b[12], b[13], b[14], b[15]);
}

inline int requestWith(WiFiClient& connection, const String& url, String* body, JsonDocument& reply, uint16_t timeoutMs = 0) {
  HTTPClient http;
  http.setConnectTimeout(timeoutMs ? timeoutMs : 1500);
  http.setTimeout(timeoutMs ? timeoutMs : (body ? 8500 : 1500));
  // HTTP/1.0 keeps the response stream free of chunk framing.
  http.useHTTP10(true);
  if (!http.begin(connection, url)) return -1;
  http.addHeader("X-Device-Key", kDeviceKey);
  if (body) http.addHeader("Content-Type", "application/json");

  int status = body ? http.POST(*body) : http.GET();
  if (status == 200 || status == 201) {
    if (deserializeJson(reply, http.getStream(), DeserializationOption::NestingLimit(8))) status = -1;
  }
  http.end();
  return status;
}

inline int request(const String& url, String* body, JsonDocument& reply, uint16_t timeoutMs = 0) {
  if (url.startsWith("https://")) {
    if (!kTrackerRootCa[0] || time(nullptr) < 1700000000) return -1;
    WiFiClientSecure connection;
    connection.setCACert(kTrackerRootCa);
    connection.setHandshakeTimeout(4);
    return requestWith(connection, url, body, reply, timeoutMs);
  }
  WiFiClient connection;
  return requestWith(connection, url, body, reply, timeoutMs);
}

enum class Control : uint8_t { Unknown, Running, Stopped };

inline Control readControl(const String& base) {
  static uint8_t failures = 0;
  const uint32_t seen = controlSeenAt;
  if (seen && millis() - seen < 1000) {  // reuse the keep-alive worker's fresh answer: no new TLS handshake
    failures = 0;
    return controlSeenStopped ? Control::Stopped : Control::Running;
  }
  JsonDocument reply;
  const int status = request(base + "/solarMoving/control", nullptr, reply);
  if (status != 200 || !reply["stopped"].is<bool>()) {
    Serial.printf("CLOUD_HOLD: cannot verify control state (%d)\n", status);
    if (++failures >= 30) {
      Serial.println("HEAP_RECOVERY: control unreachable 30 times; restarting (outbox stays in flash)");
      delay(200);
      ESP.restart();
    }
    return Control::Unknown;
  }
  failures = 0;
  return reply["stopped"].as<bool>() ? Control::Stopped : Control::Running;
}

inline Decision makeDecision(Action action, const Sample& sample, const char* id = "") {
  Decision decision{action, millis(), sample, {}};
  strlcpy(decision.id, id, sizeof(decision.id));
  return decision;
}


// Sensor values belong to this Sample snapshot. Age them again at send time so
// delayed cloud work can never present a stale measurement as a fresh zero.
inline void addSensors(JsonDocument& payload, const Sample& sample) {
  const uint32_t now = millis();
  const auto& env = sample.environment;
  const auto& panel = sample.power;
  const bool dhtFresh = env.dhtAt && now - env.dhtAt < trackerSensors::kEnvironmentMaxAgeMs;
  const bool lightFresh = env.lightAt && now - env.lightAt < trackerSensors::kEnvironmentMaxAgeMs;
  const bool waterFresh = env.waterAt && now - env.waterAt < trackerSensors::kEnvironmentMaxAgeMs;
  const bool powerFresh = panel.valid && panel.boot == sample.boot && now - panel.at < trackerSensors::kPowerMaxAgeMs;
  payload["temperature_c"] = nullptr; payload["humidity_pct"] = nullptr;
  payload["ambient_light_lux"] = nullptr; payload["rain_detected"] = nullptr;
  payload["water_raw"] = nullptr; payload["panel_voltage_v"] = nullptr; payload["panel_current_ma"] = nullptr;
  if (dhtFresh && isfinite(env.temperature) && isfinite(env.humidity)) {
    payload["temperature_c"] = env.temperature; payload["humidity_pct"] = env.humidity;
  }
  if (lightFresh && isfinite(env.lux)) payload["ambient_light_lux"] = env.lux;
  if (waterFresh && env.waterRaw >= 0) { payload["water_raw"] = env.waterRaw; payload["rain_detected"] = env.wet; }
  if (powerFresh) { payload["panel_voltage_v"] = panel.voltage; payload["panel_current_ma"] = panel.current; }
  payload["water_wet_threshold_raw"] = trackerSensors::kWaterWetRaw;
  payload["water_dry_threshold_raw"] = trackerSensors::kWaterDryRaw;
  payload["sensor_status"]["dht22"] = !dhtFresh ? "stale" : isfinite(env.temperature) && isfinite(env.humidity) ? "ok" : "unavailable";
  payload["sensor_status"]["bh1750"] = !lightFresh ? "stale" : isfinite(env.lux) ? "ok" : "unavailable";
  payload["sensor_status"]["water"] = waterFresh ? "analog_input" : "stale"; // ADC cannot prove a module is connected.
  payload["sensor_status"]["ina219"] = panel.boot != sample.boot || now - panel.at >= trackerSensors::kPowerMaxAgeMs
                                         ? "stale" : panel.valid ? "ok" : "unavailable";
  if (env.dhtAt) payload["sensor_age_ms"]["dht22"] = now - env.dhtAt;
  if (env.lightAt) payload["sensor_age_ms"]["bh1750"] = now - env.lightAt;
  if (env.waterAt) payload["sensor_age_ms"]["water"] = now - env.waterAt;
  if (panel.boot == sample.boot) payload["sensor_age_ms"]["ina219"] = now - panel.at;
}

inline String telemetryBody(const Sample& sample) {
  char eventId[37];
  makeEventId(eventId);
  JsonDocument payload;
  payload["event_id"] = eventId;
  payload["session_tracking"] = true;
  payload["device_id"] = kTrackerId;
  payload["sequence"] = sample.sequence;
  payload["ldr_raw"]["top_left"] = sample.tl;
  payload["ldr_raw"]["top_right"] = sample.tr;
  payload["ldr_raw"]["bottom_left"] = sample.bl;
  payload["ldr_raw"]["bottom_right"] = sample.br;
  payload["pan_command"] = sample.panDirection > 0 ? "RIGHT" : sample.panDirection < 0 ? "LEFT" : "STOPPED";
  payload["motion_status"] = sample.moving ? "MOVING" : "HOLD";
  payload["motion_reason"] = sample.motionReason ? sample.motionReason : "WAIT_NODE";
  payload["motor_driving"] = sample.motorDriving;
  payload["tilt_command"] = sample.tiltDirection > 0 ? "UP" : sample.tiltDirection < 0 ? "DOWN" : "STOPPED";
  payload["tilt_est_deg"] = sample.tiltEstimate;
  payload["tilt_limits_enabled"] = false;
  payload["balance_threshold"] = sample.balanceThreshold;
  payload["direction_deadband"] = sample.directionDeadband;
  addSensors(payload, sample);
  String body;
  serializeJson(payload, body);

  return body;
}

static volatile bool archiveNeeded = true;
static uint32_t gatewayBootId = esp_random();

inline String archiveRecord(const String& body, const Sample& sample) {
  JsonDocument record, reading;
  if (deserializeJson(reading, body)) return String();
  record["reading"] = reading;
  record["captured_uptime_ms"] = sample.capturedAt;
  record["gateway_boot_id"] = String(gatewayBootId, HEX);
  const time_t epoch = time(nullptr);
  if (epoch > 1700000000) {
    char timestamp[25]; struct tm utc; gmtime_r(&epoch, &utc);
    strftime(timestamp, sizeof(timestamp), "%Y-%m-%dT%H:%M:%SZ", &utc);
    record["captured_at"] = timestamp;
  } else record["captured_at"] = nullptr;
  String encoded; serializeJson(record, encoded); return encoded;
}

inline Decision upload(const String& base, const Sample& sample) {
  String body = telemetryBody(sample);
  const String archived = archiveRecord(body, sample); // Freeze before HTTP can block.
  JsonDocument sent; deserializeJson(sent, body);
  const String eventId = sent["event_id"].as<String>();
  JsonDocument reply;
  const int status = request(base + "/solarMoving", &body, reply);
  archiveNeeded = status != 201 || reply["stored"] != true || reply["event_id"].as<String>() != eventId;
  if (status == 423) return makeDecision(Action::EmergencyStop, sample);
  if (status != 201 || reply["stored"] != true || reply["event_id"].as<String>() != eventId) {
    outbox::append(archived); // Keep this exact failed event, not only the next snapshot.
    Serial.printf("CLOUD_HOLD: upload failed (%d)\n", status);
    
    return makeDecision(Action::Hold, sample);
  }
  const bool track = reply["mode"] == "WORK" && reply["tracking"]["action"] == "TRACK"
                     && reply["tracking"]["source"] == "llm";
  Serial.printf("AI %s: %s\n", track ? "TRACK" : "HOLD",
                reply["tracking"]["reason"] | (reply["reason"] | "No valid decision."));
  const char* id = reply["tracking"]["decision_id"] | "";
  return makeDecision(track && id[0] ? Action::Track : Action::Hold, sample, id);
}

// Capture snapshots even while Wi-Fi/HTTP is blocked; flash never runs in the
// motor task. A queue entry is committed before it becomes eligible for replay.
inline void archiveWorker(void*) {
  uint32_t lastBoot = 0, lastSequence = 0;
  for (;;) {
    Sample sample;
    if (archiveNeeded && xQueuePeek(samples, &sample, 0) == pdPASS
        && millis() - sample.capturedAt < kMaxSampleAgeMs
        && (sample.boot != lastBoot || sample.sequence != lastSequence)) {
      const String encoded = archiveRecord(telemetryBody(sample), sample);
      if (outbox::append(encoded)) { lastBoot = sample.boot; lastSequence = sample.sequence; }
    }
    vTaskDelay(pdMS_TO_TICKS(kUploadMs));
  }
}
inline void replayArchive(const String& base) {
  outbox::Item item;
  if (!outbox::peek(item)) return;
  JsonDocument record, reply;
  if (deserializeJson(record, item.body)) { Serial.println("OUTBOX_CORRUPT: record retained; inspect filesystem."); return; }
  const String eventId = record["reading"]["event_id"].as<String>();
  const int status = request(base + "/solarMoving/backfill", &item.body, reply, 1500);
  if (status == 201 && reply["stored"] == true && reply["event_id"].as<String>() == eventId)
    outbox::acknowledge(item);
  else Serial.printf("OUTBOX_RETRY HTTP=%d; retained same event_id\n", status);
  // No archive response is ever published as a motor decision.
}

// Independent task: slow AI requests must not pause the live LDR channel.
inline void liveWorker(void*) {
  String base(kTrackerApi);
  while (base.endsWith("/")) base.remove(base.length() - 1);
  const bool tls = base.startsWith("https://");
  WiFiClient plainConnection;
  WiFiClientSecure secureConnection;
  if (tls) {
    secureConnection.setCACert(kTrackerRootCa);
    secureConnection.setHandshakeTimeout(4);
  }
  HTTPClient http;
  bool initialized = false;
  uint32_t lastLog = 0;
  bool announced = false;
  String body;
  body.reserve(384);
  JsonDocument payload, reply;
  while (true) {
    if (WiFi.status() != WL_CONNECTED) {
      if (initialized) {
        http.setReuse(false);
        http.end();
        initialized = false;
      }
      announced = false;
      vTaskDelay(pdMS_TO_TICKS(100));
      continue;
    }
    Sample sample;
    if (xQueueReceive(liveSamples, &sample, pdMS_TO_TICKS(100)) != pdPASS) continue;
    const uint32_t age = millis() - sample.capturedAt;
    if (age >= kMaxSampleAgeMs) continue;
    if (!initialized) {
      if (tls && (!kTrackerRootCa[0] || time(nullptr) < 1700000000)) {
        if (millis() - lastLog >= 5000) {
          lastLog = millis();
          Serial.println(!kTrackerRootCa[0] ? "LDR_LIVE_FAIL: trusted root CA missing" : "LDR_LIVE_FAIL: clock not synced; waiting for notebook clock on UDP9123");
        }
        continue;
      }
      WiFiClient& transport = tls ? static_cast<WiFiClient&>(secureConnection) : plainConnection;
      initialized = http.begin(transport, base + "/solarMoving/live");
      if (!initialized) {
        if (millis() - lastLog >= 5000) {
          lastLog = millis();
          Serial.println("LDR_LIVE_FAIL: invalid backend URL; HTTP request was not started");
        }
        continue;
      }
      http.useHTTP10(false);
      http.setReuse(true);  // Keep one TCP connection instead of opening one per sample.
      http.setConnectTimeout(1500);
      http.setTimeout(1500);
      http.addHeader("X-Device-Key", kDeviceKey);
      http.addHeader("Content-Type", "application/json");
    }
    payload.clear();
    payload["device_id"] = kTrackerId;
    payload["boot_id"] = sample.boot;
    payload["sequence"] = sample.sequence;
    payload["sample_age_ms"] = age;
    payload["sample_interval_ms"] = kLiveSampleMs;
    payload["motion_status"] = sample.moving ? "MOVING" : "HOLD";
    payload["motion_reason"] = sample.motionReason ? sample.motionReason : "WAIT_NODE";
    payload["motor_driving"] = sample.motorDriving;
    payload["pan_command"] = sample.panDirection > 0 ? "RIGHT" : sample.panDirection < 0 ? "LEFT" : "STOPPED";
    payload["tilt_command"] = sample.tiltDirection > 0 ? "UP" : sample.tiltDirection < 0 ? "DOWN" : "STOPPED";
    payload["tilt_est_deg"] = sample.tiltEstimate;
    payload["tilt_limits_enabled"] = false;
    payload["balance_threshold"] = sample.balanceThreshold;
    payload["direction_deadband"] = sample.directionDeadband;
    payload["ldr_raw"]["top_left"] = sample.tl;
    payload["ldr_raw"]["top_right"] = sample.tr;
    payload["ldr_raw"]["bottom_left"] = sample.bl;
    payload["ldr_raw"]["bottom_right"] = sample.br;
    addSensors(payload, sample);
    body = "";
    serializeJson(payload, body);
    const int status = http.POST(body);
    if (status == 423) {
      publish(Action::EmergencyStop);
      break;
    }
    // getString drains the complete HTTP/1.1 body, including chunk framing,
    // before the next request reuses this connection.
    const String responseBody = status > 0 ? http.getString() : String();
    reply.clear();
    const bool validReply = status == 200
        && !deserializeJson(reply, responseBody)
        && reply["accepted"].is<bool>();
    if (validReply) {
      if (!announced) {
        Serial.printf("LDR_LIVE: keep-alive connected; target %lu ms; AI interval unchanged\n", (unsigned long)kLiveSampleMs);
        announced = true;
      }
    } else {
      if (millis() - lastLog >= 5000) {
        lastLog = millis();
        if (status < 0) {
          Serial.printf("LDR_LIVE_FAIL: HTTP %d (%s) backend=%s ip=%s RSSI=%d\n", status,
                        HTTPClient::errorToString(status).c_str(), base.c_str(),
                        WiFi.localIP().toString().c_str(), WiFi.RSSI());
                        Serial.printf("LDR_LIVE_FAIL: HTTP %d body=%s\n",
              status, responseBody.c_str());
        } else {
          /*Serial.printf("LDR_LIVE_FAIL: HTTP %d (%s)\n", status,
                        status == 200 ? "invalid JSON acknowledgement" : "backend rejected live data");*/
                        Serial.printf("LDR_LIVE_FAIL: HTTP %d body=%s\n",
              status, responseBody.c_str());
        }
      }
      announced = false;
      http.setReuse(false);
      http.end();
      initialized = false;
      vTaskDelay(pdMS_TO_TICKS(200));
    }
  }
  http.setReuse(false);
  http.end();
  vTaskDelete(nullptr);
}

// Operator commands arrive independently of slow AI requests. The backend
// authenticates operator writes; this worker authenticates with the device key.
inline void controlWorker(void*) {
  String base(kTrackerApi);
  while (base.endsWith("/")) base.remove(base.length() - 1);
  const bool tls = base.startsWith("https://");
  WiFiClient plain;
  WiFiClientSecure secure;
  if (tls) { secure.setCACert(kTrackerRootCa); secure.setHandshakeTimeout(4); }
  HTTPClient http;
  bool initialized = false;
  uint32_t lastError = 0;
  while (true) {
    if (WiFi.status() != WL_CONNECTED || (tls && time(nullptr) < 1700000000)) {
      if (initialized) { http.setReuse(false); http.end(); initialized = false; }
      vTaskDelay(pdMS_TO_TICKS(200));
      continue;
    }
    if (!initialized) {
      WiFiClient& connection = tls ? static_cast<WiFiClient&>(secure) : plain;
      initialized = http.begin(connection, base + "/solarMoving/control?manual_protocol=true");
      if (!initialized) { vTaskDelay(pdMS_TO_TICKS(200)); continue; }
      http.useHTTP10(false);
      http.setReuse(true);
      http.setConnectTimeout(800);
      http.setTimeout(800);
      http.addHeader("X-Device-Key", kDeviceKey);
    }
    const uint32_t sentAt = millis();
    const int status = http.GET();
    const String body = status > 0 ? http.getString() : String();
    JsonDocument reply;
    const bool valid = status == 200 && !deserializeJson(reply, body)
                       && reply["stopped"].is<bool>() && reply["manual"]["enabled"].is<bool>();
    if (valid) {
      ControlState state;
      state.at = millis();
      state.stopped = reply["stopped"].as<bool>();
      state.manual = reply["manual"]["enabled"].as<bool>();
      state.leaseValid = reply["manual"]["lease_valid"] | false;
      const auto command = reply["manual"]["command"];
      const char* id = command["id"] | "";
      state.commandValid = state.manual && state.leaseValid && id[0]
          && (command["valid_for_ms"] | 0U) > millis() - sentAt;
      if (state.commandValid) {
        strlcpy(state.commandId, id, sizeof(state.commandId));
        const char* direction = command["direction"] | "STOP";
        if (strcmp(direction, "UP") == 0) state.direction = ManualDirection::Up;
        else if (strcmp(direction, "DOWN") == 0) state.direction = ManualDirection::Down;
        else if (strcmp(direction, "LEFT") == 0) state.direction = ManualDirection::Left;
        else if (strcmp(direction, "RIGHT") == 0) state.direction = ManualDirection::Right;
      }
      controlSeenStopped = state.stopped;
      controlSeenAt = millis();
      xQueueOverwrite(controlUpdates, &state);
    } else {
      if (millis() - lastError >= 5000) {
        lastError = millis();
        Serial.printf("MANUAL_LINK_FAIL: HTTP %d\n", status);
      }
      http.setReuse(false);
      http.end();
      initialized = false;
    }
    vTaskDelay(pdMS_TO_TICKS(200));
  }
}

constexpr uint32_t kWifiRetryMs = 30000;
inline bool wifiRetryDue(uint32_t now, uint32_t startedAt, bool connected) {
  return !connected && uint32_t(now - startedAt) >= kWifiRetryMs;
}
inline const char* wifiWaitReason(int status) {
  switch (status) {
    case WL_IDLE_STATUS: return "association/IP not ready; this alone does not prove a password error";
    case WL_NO_SSID_AVAIL: return "hotspot not found";
    case WL_CONNECT_FAILED: return "connection/authentication failed; check disconnect reason";
    case WL_CONNECTION_LOST: return "Wi-Fi link lost";
    default: return "disconnected or reconnecting";
  }
}
inline void startWifiAttempt() {
#if defined(TRACKER_WIFI_STATIC_IP) && defined(TRACKER_WIFI_GATEWAY) && defined(TRACKER_WIFI_SUBNET) && defined(TRACKER_WIFI_DNS)
  IPAddress ip, gateway, subnet, dns;
  if (!ip.fromString(TRACKER_WIFI_STATIC_IP) || !gateway.fromString(TRACKER_WIFI_GATEWAY)
      || !subnet.fromString(TRACKER_WIFI_SUBNET) || !dns.fromString(TRACKER_WIFI_DNS)
      || !WiFi.config(ip, gateway, subnet, dns)) {
    Serial.println("WIFI_IP_CONFIG_FAILED: check static network settings; retrying later.");
    return;
  }
  Serial.printf("WIFI_STATIC_IP ip=%s gateway=%s mask=%s\n",
                ip.toString().c_str(), gateway.toString().c_str(), subnet.toString().c_str());
#else
  const IPAddress automaticIp(0, 0, 0, 0);
  if (!WiFi.config(automaticIp, automaticIp, automaticIp)) {
    Serial.println("WIFI_DHCP_INIT_FAILED: could not restart DHCP; will retry.");
    return;
  }
  Serial.println("WIFI_IP_MODE: automatic DHCP.");
#endif
  Serial.printf("WIFI_CONNECTING ssid=%s\n", kWifiSsid); // Never log passwords.
  WiFi.begin(kWifiSsid, kWifiPassword);
}

inline void configureClock(const String& base) { trackerClock::configure(base); }

inline void worker(void*) {
  String base(kTrackerApi);
  while (base.endsWith("/")) base.remove(base.length() - 1);
  WiFi.onEvent([](WiFiEvent_t event, WiFiEventInfo_t info) {
    if (event == ARDUINO_EVENT_WIFI_STA_CONNECTED)
      Serial.println("WIFI_LINK_UP: associated with hotspot; waiting for IP readiness.");
    else if (event == ARDUINO_EVENT_WIFI_STA_GOT_IP)
      Serial.println("WIFI_GOT_IP: network address is ready.");
    else if (event == ARDUINO_EVENT_WIFI_STA_LOST_IP)
      Serial.println("WIFI_LOST_IP: waiting to obtain an IP address again.");
    else if (event == ARDUINO_EVENT_WIFI_STA_DISCONNECTED)
      Serial.printf("WIFI_DISCONNECTED reason=%u (ESP32 Wi-Fi reason code)\n",
                    unsigned(info.wifi_sta_disconnected.reason));
  });
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  startWifiAttempt();
  configureClock(base);

  Control control = Control::Unknown;
  bool wasConnected = false, clockAnnounced = false;
  uint32_t lastClockAttempt = millis(), lastClockLog = 0;
  uint32_t lastWifiLog = millis(), wifiAttemptStarted = millis();
  uint32_t lastPoll = millis() - kPollMs, lastUpload = millis() - kUploadMs;
  while (true) {
    const uint32_t now = millis();
    if (WiFi.status() != WL_CONNECTED) {
      wasConnected = false;
      archiveNeeded = true;
      if (now - lastWifiLog >= 5000) {
        lastWifiLog = now;
        Serial.printf("WIFI_WAIT status=%d; %s; retry after %lu s without IP\n",
                      int(WiFi.status()), wifiWaitReason(int(WiFi.status())),
                      (unsigned long)(kWifiRetryMs / 1000));
      }
      control = Control::Unknown;
      publish(Action::Hold);
      if (wifiRetryDue(now, wifiAttemptStarted, false)) {
        Serial.println("WIFI_RETRY: no usable connection for 30 s; reconnecting with configured IP mode.");
        WiFi.disconnect(false, false); // Neither turn the radio off nor erase credentials.
        vTaskDelay(pdMS_TO_TICKS(200));
        startWifiAttempt();
        wifiAttemptStarted = millis();
      }
    } else {
      wifiAttemptStarted = now;
      if (!wasConnected) {
        wasConnected = true;
        configureClock(base); lastClockAttempt = millis();
        Serial.printf("WIFI_CONNECTED ip=%s rssi=%d backend=%s\n",
                      WiFi.localIP().toString().c_str(), WiFi.RSSI(), base.c_str());
        Serial.printf("WIFI_NETWORK gateway=%s mask=%s\n",
                      WiFi.gatewayIP().toString().c_str(), WiFi.subnetMask().toString().c_str());
      }
      trackerClock::poll();
      if (base.startsWith("https://") && time(nullptr) < 1700000000) {
        archiveNeeded = true;
        publish(Action::Hold);
        if (now - lastClockLog >= 5000) {
          lastClockLog = now;
          Serial.println("TIME_WAIT: HTTPS needs clock sync. Start notebook HTTPS/NTP service and allow Gateway UDP9123.");
        }
        if (now - lastClockAttempt >= 15000) { configureClock(base); lastClockAttempt = now; }
        vTaskDelay(pdMS_TO_TICKS(100));
        continue;
      }
      if (!clockAnnounced && time(nullptr) >= 1700000000) {
        clockAnnounced = true;
        Serial.printf("TIME_SYNCED unix=%lld; TLS certificate verification enabled\n", (long long)time(nullptr));
      }
      if (now - lastPoll >= kPollMs) {
        control = readControl(base);
        lastPoll = millis();
        if (control == Control::Stopped) break;
        if (control == Control::Unknown) publish(Action::Hold);
      }
      Sample sample;
      if (control == Control::Running && now - lastUpload >= kUploadMs
          && xQueuePeek(samples, &sample, 0) == pdPASS
          && millis() - sample.capturedAt < kMaxSampleAgeMs) {
        lastUpload = millis();
        const Decision decision = upload(base, sample);
        Action action = decision.action;
        if (action == Action::EmergencyStop) break;
        if (action == Action::Track) {
          // Verify the current stop latch after AI inference and before issuing a permit.
          control = readControl(base);
          lastPoll = millis();
          if (control == Control::Stopped) break;
          if (control != Control::Running) action = Action::Hold;
        }
        publish(action, sample, decision.id);
      }
    }
    static uint32_t lastHeapLog = 0;
    if (now - lastHeapLog >= 5000) {
      lastHeapLog = now;
      Serial.printf("HEAP free=%u maxblock=%u min=%u\n",
                    (unsigned)ESP.getFreeHeap(), (unsigned)ESP.getMaxAllocHeap(), (unsigned)ESP.getMinFreeHeap());
    }
    static uint32_t lastReplay = 0;
    if (WiFi.status() == WL_CONNECTED && control == Control::Running && now - lastReplay >= 1000) {
      lastReplay = now;
      replayArchive(base);
    }
    vTaskDelay(pdMS_TO_TICKS(100));
  }
  publish(Action::EmergencyStop);
  vTaskDelete(nullptr);
}

inline void begin() {
  const String api(kTrackerApi);
  if (!api.startsWith("https://") && !TRACKER_ALLOW_INSECURE_HTTP) {
    Serial.println("SECURITY_HOLD: HTTPS required; configure URL + trusted CA. Bench HTTP requires explicit TRACKER_ALLOW_INSECURE_HTTP=1.");
    return;
  }
  Serial.println(api.startsWith("https://") ? "E5 TLS: certificate + hostname verification enabled; device-key authentication." : "INSECURE_HTTP: development only, E5 is not satisfied.");
  if (!kWifiSsid[0] || !kDeviceKey[0] || (!api.startsWith("http://") && !api.startsWith("https://"))
      || (api.startsWith("https://") && !kTrackerRootCa[0])) {
    Serial.println("CLOUD_HOLD: configure TrackerSecrets.h before enabling movement.");
    return;
  }
  samples = xQueueCreate(1, sizeof(Sample));
  decisions = xQueueCreate(1, sizeof(Decision));
  liveSamples = xQueueCreate(1, sizeof(Sample));
  controlUpdates = xQueueCreate(1, sizeof(ControlState));
  if (!samples || !decisions || !liveSamples || !controlUpdates) {
    Serial.println("CLOUD_HOLD: failed to allocate network queues.");
    return;
  }
  outbox::begin();
  if (xTaskCreatePinnedToCore(archiveWorker, "offline-capture", 6144, nullptr, 1, nullptr, 0) != pdPASS)
    Serial.println("OUTBOX_TASK_FAIL: offline capture unavailable.");
  if (xTaskCreatePinnedToCore(worker, "tracker-cloud", 8192, nullptr, 1, nullptr, 0) != pdPASS) {
    Serial.println("CLOUD_HOLD: failed to start network task.");
    return;
  }
#if !TRACKER_DISABLE_LIVE
  if (xTaskCreatePinnedToCore(liveWorker, "ldr-live", 6144, nullptr, 1, nullptr, 0) != pdPASS) {
    Serial.println("LDR_LIVE_FAIL: failed to start live task.");
  }
#endif
  if (xTaskCreatePinnedToCore(controlWorker, "manual-control", 6144, nullptr, 1, nullptr, 0) != pdPASS) {
    Serial.println("MANUAL_LINK_FAIL: failed to start control task.");
  }
}

inline void offer(const Sample& sample) {
  if (samples) xQueueOverwrite(samples, &sample);
  if (liveSamples) xQueueOverwrite(liveSamples, &sample);
}

inline bool nextControl(ControlState& state) {
  return controlUpdates && xQueueReceive(controlUpdates, &state, 0) == pdPASS;
}

inline bool next(Decision& decision) {
  return decisions && xQueueReceive(decisions, &decision, 0) == pdPASS;
}

}  // namespace cloud
