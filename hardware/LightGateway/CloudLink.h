#pragma once

#include <Arduino.h>
#include <ArduinoJson.h>
#include <HTTPClient.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <esp_random.h>
#include <time.h>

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

namespace cloud {

constexpr uint32_t kUploadMs = 5000, kPollMs = 1000, kMaxSampleAgeMs = 800;
constexpr uint32_t kApprovalMs = 850;

enum class Action : uint8_t { Hold, Track, EmergencyStop };

struct Sample {
  uint32_t boot, sequence, capturedAt;
  int tl, tr, bl, br;
  int panDirection;
};

struct Decision {
  Action action;
  uint32_t at;
  Sample sample;
};

static QueueHandle_t samples = nullptr;
static QueueHandle_t decisions = nullptr;

inline void publish(Action action, const Sample& sample = {}) {
  const Decision decision{action, millis(), sample};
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

inline int requestWith(WiFiClient& connection, const String& url, String* body, JsonDocument& reply) {
  HTTPClient http;
  http.setConnectTimeout(1500);
  http.setTimeout(body ? 8500 : 1500);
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

inline int request(const String& url, String* body, JsonDocument& reply) {
  if (url.startsWith("https://")) {
    if (!kTrackerRootCa[0] || time(nullptr) < 1700000000) return -1;
    WiFiClientSecure connection;
    connection.setCACert(kTrackerRootCa);
    connection.setHandshakeTimeout(4);
    return requestWith(connection, url, body, reply);
  }
  WiFiClient connection;
  return requestWith(connection, url, body, reply);
}

enum class Control : uint8_t { Unknown, Running, Stopped };

inline Control readControl(const String& base) {
  JsonDocument reply;
  const int status = request(base + "/solarMoving/control", nullptr, reply);
  if (status != 200 || !reply["stopped"].is<bool>()) {
    Serial.printf("CLOUD_HOLD: cannot verify control state (%d)\n", status);
    return Control::Unknown;
  }
  return reply["stopped"].as<bool>() ? Control::Stopped : Control::Running;
}

inline Action upload(const String& base, const Sample& sample) {
  char eventId[37];
  makeEventId(eventId);
  JsonDocument payload;
  payload["event_id"] = eventId;
  payload["device_id"] = kTrackerId;
  payload["sequence"] = sample.sequence;
  payload["ldr_raw"]["top_left"] = sample.tl;
  payload["ldr_raw"]["top_right"] = sample.tr;
  payload["ldr_raw"]["bottom_left"] = sample.bl;
  payload["ldr_raw"]["bottom_right"] = sample.br;
  payload["pan_command"] = sample.panDirection > 0 ? "RIGHT" : sample.panDirection < 0 ? "LEFT" : "STOPPED";
  String body;
  serializeJson(payload, body);

  JsonDocument reply;
  const int status = request(base + "/solarMoving", &body, reply);
  if (status == 423) return Action::EmergencyStop;
  if (status != 201 || reply["stored"] != true || reply["event_id"] != eventId) {
    Serial.printf("CLOUD_HOLD: upload failed (%d)\n", status);
    return Action::Hold;
  }
  const bool track = reply["mode"] == "WORK" && reply["tracking"]["action"] == "TRACK"
                     && reply["tracking"]["source"] == "llm";
  Serial.printf("AI %s: %s\n", track ? "TRACK" : "HOLD",
                reply["tracking"]["reason"] | (reply["reason"] | "No valid decision."));
  return track ? Action::Track : Action::Hold;
}

inline void worker(void*) {
  String base(kTrackerApi);
  while (base.endsWith("/")) base.remove(base.length() - 1);
  WiFi.mode(WIFI_STA);
  WiFi.setAutoReconnect(true);
  WiFi.begin(kWifiSsid, kWifiPassword);
  if (base.startsWith("https://")) configTime(0, 0, "pool.ntp.org");

  Control control = Control::Unknown;
  uint32_t lastPoll = millis() - kPollMs, lastUpload = millis() - kUploadMs;
  while (true) {
    const uint32_t now = millis();
    if (WiFi.status() != WL_CONNECTED) {
      control = Control::Unknown;
      publish(Action::Hold);
    } else {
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
        Action action = upload(base, sample);
        if (action == Action::EmergencyStop) break;
        if (action == Action::Track) {
          // Verify the current stop latch after AI inference and before issuing a permit.
          control = readControl(base);
          lastPoll = millis();
          if (control == Control::Stopped) break;
          if (control != Control::Running) action = Action::Hold;
        }
        publish(action, sample);
      }
    }
    vTaskDelay(pdMS_TO_TICKS(100));
  }
  publish(Action::EmergencyStop);
  vTaskDelete(nullptr);
}

inline void begin() {
  const String api(kTrackerApi);
  if (!kWifiSsid[0] || !kDeviceKey[0] || (!api.startsWith("http://") && !api.startsWith("https://"))
      || (api.startsWith("https://") && !kTrackerRootCa[0])) {
    Serial.println("CLOUD_HOLD: configure TrackerSecrets.h before enabling movement.");
    return;
  }
  samples = xQueueCreate(1, sizeof(Sample));
  decisions = xQueueCreate(1, sizeof(Decision));
  if (!samples || !decisions || xTaskCreate(worker, "tracker-cloud", 8192, nullptr, 1, nullptr) != pdPASS) {
    Serial.println("CLOUD_HOLD: failed to start network task.");
  }
}

inline void offer(const Sample& sample) {
  if (samples) xQueueOverwrite(samples, &sample);
}

inline bool next(Decision& decision) {
  return decisions && xQueueReceive(decisions, &decision, 0) == pdPASS;
}

}  // namespace cloud
