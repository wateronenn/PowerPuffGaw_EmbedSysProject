#pragma once
#include <Arduino.h>

// One ASCII payload per line followed by # and four CRC-16/CCITT hex digits.
inline uint16_t linkCrc(const char* text) {
  uint16_t crc = 0xFFFF;
  while (*text) {
    crc ^= uint16_t(uint8_t(*text++)) << 8;
    for (int i = 0; i < 8; ++i) {
      crc = (crc & 0x8000) ? uint16_t((crc << 1) ^ 0x1021) : uint16_t(crc << 1);
    }
  }
  return crc;
}

inline void sendFrame(HardwareSerial& port, const char* payload) {
  port.printf("%s#%04X\n", payload, unsigned(linkCrc(payload)));
}

class SolarLinkReader {
 public:
  // The returned pointer remains valid until the next call.
  char* next(HardwareSerial& port) {
    while (port.available()) {
      const char c = char(port.read());
      if (c == '\n') {
        const bool complete = !overflow;
        data[used] = '\0';
        used = 0;
        overflow = false;
        if (!complete) continue;
        char* tag = strrchr(data, '#');
        if (!tag || strlen(tag + 1) != 4 || strspn(tag + 1, "0123456789abcdefABCDEF") != 4) continue;
        const uint16_t received = strtoul(tag + 1, nullptr, 16);
        *tag = '\0';
        if (linkCrc(data) == received) return data;
      } else if (c != '\r') {
        if (used == sizeof(data)-1 || c < ' ' || c > '~') overflow = true;
        if (!overflow) data[used++] = c;
      }
    }
    return nullptr;
  }

 private:
  char data[192] = {};
  size_t used = 0;
  bool overflow = false;
};
