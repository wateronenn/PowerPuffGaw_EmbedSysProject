#pragma once
#include <Arduino.h>
#include <WiFi.h>
#include <WiFiUdp.h>
#include <esp_random.h>
#include <sys/time.h>
#include <time.h>

// Local SNTP packets use a project-only port: Windows Time can retain UDP123.
// Owned by the low-priority cloud task. No waits in the motor/ISR path.
namespace trackerClock {
constexpr uint16_t kPort = 9123;
static char host[128] = {};
static WiFiUDP socket;
static IPAddress address;
static bool opened = false, resolved = false, waiting = false, attempted = false;
static uint32_t sentAt = 0;
static uint8_t nonce[8];
inline void configure(const String& base) {
  String name = base.substring(base.indexOf("://") + 3);
  int end = name.indexOf('/'); if (end >= 0) name.remove(end);
  end = name.indexOf(':'); if (end >= 0) name.remove(end);
  name.toCharArray(host, sizeof(host));
  socket.stop(); opened = resolved = waiting = attempted = false;
  configTime(0, 0, "pool.ntp.org", "time.google.com");
  Serial.printf("TIME_SYNC_START notebook=%s UDP%u; public NTP fallback enabled\n", host, kPort);
}
inline bool decode(const uint8_t* packet, size_t size, struct timeval& value) {
  if (size != 48 || (packet[0] & 7) != 4 || (((packet[0] >> 3) & 7) != 3 && ((packet[0] >> 3) & 7) != 4) || (packet[0] >> 6) == 3
      || packet[1] == 0 || packet[1] > 15 || memcmp(packet + 24, nonce, 8)) return false;
  const uint32_t seconds = (uint32_t(packet[40]) << 24) | (uint32_t(packet[41]) << 16)
                         | (uint32_t(packet[42]) << 8) | packet[43];
  if (seconds < 2208988800UL || seconds - 2208988800UL < 1700000000UL) return false;
  const uint32_t fraction = (uint32_t(packet[44]) << 24) | (uint32_t(packet[45]) << 16)
                          | (uint32_t(packet[46]) << 8) | packet[47];
  value.tv_sec = seconds - 2208988800UL;
  value.tv_usec = (uint64_t(fraction) * 1000000ULL) >> 32;
  return true;
}
inline void poll() {
  if (time(nullptr) >= 1700000000) { if (opened) socket.stop(); opened = false; return; }
  if (WiFi.status() != WL_CONNECTED) return;
  if (!resolved) resolved = address.fromString(host) || WiFi.hostByName(host, address) == 1;
  if (!resolved) return;
  if (!opened) { opened = socket.begin(0) == 1; if (!opened) return; }
  const uint32_t now = millis();
  const int length = socket.parsePacket();
  if (length > 0) {
    uint8_t packet[48];
    const bool source = waiting && socket.remoteIP() == address && socket.remotePort() == kPort;
    const int received = socket.read(packet, sizeof(packet));
    while (socket.available()) socket.read(); // Discard any oversized remainder.
    struct timeval value;
    if (source && length == 48 && received == 48 && now - sentAt < 5000 && decode(packet, 48, value)) {
      if (settimeofday(&value, nullptr) == 0) {
        waiting = false; socket.stop(); opened = false;
        Serial.printf("TIME_LOCAL_OK server=%s unix=%lld; TLS verification remains enabled\n", host, (long long)value.tv_sec);
        return;
      }
    }
  }
  if (attempted && now - sentAt < 5000) return;
  uint8_t request[48] = {}; request[0] = 0x23;
  esp_fill_random(nonce, sizeof(nonce)); memcpy(request + 40, nonce, sizeof(nonce));
  sentAt = now; attempted = true; waiting = false;
  if (socket.beginPacket(address, kPort)) {
    socket.write(request, sizeof(request)); waiting = socket.endPacket() == 1;
  }
}
} // namespace trackerClock
