#pragma once
#include <Arduino.h>
#include <LittleFS.h>
#include <esp_partition.h>
#include <freertos/semphr.h>

// E4: bounded, persistent journal. This is archive data, NEVER motor permission.
namespace outbox {
constexpr size_t kMaxRecords = 128, kMaxBytes = 3072;
static SemaphoreHandle_t mutex = nullptr;
static bool ready = false;
static uint32_t count = 0, nextId = 1, rejected = 0;
struct Item { String path, body; };
inline bool begin() {
  mutex = xSemaphoreCreateMutex();
  if (!mutex) return false;
  ready = LittleFS.begin(false);
  if (!ready) {
    // Initialize a genuinely erased partition only; never auto-format data on
    // a mount error (a damaged journal needs investigation, not silent erasure).
    const esp_partition_t* partition = esp_partition_find_first(ESP_PARTITION_TYPE_DATA, ESP_PARTITION_SUBTYPE_DATA_SPIFFS, "spiffs");
    uint8_t block[256]; bool erased = partition != nullptr;
    for (size_t offset = 0; erased && offset < partition->size; offset += sizeof(block)) {
      const size_t bytes = min(sizeof(block), size_t(partition->size - offset));
      erased = esp_partition_read(partition, offset, block, bytes) == ESP_OK;
      for (size_t i = 0; erased && i < bytes; ++i) erased = block[i] == 0xff;
    }
    if (erased && LittleFS.format()) ready = LittleFS.begin(false);
  }
  if (!ready) { Serial.println("OUTBOX_FS_FAIL: select a flash partition with filesystem; existing data was not formatted."); return false; }
  LittleFS.mkdir("/outbox");
  File directory = LittleFS.open("/outbox");
  for (File file = directory.openNextFile(); file; file = directory.openNextFile()) {
    String path = file.path();
    if (path.endsWith(".json")) {
      ++count; uint32_t id = strtoul(path.substring(path.lastIndexOf('/') + 1).c_str(), nullptr, 16);
      if (id >= nextId) nextId = id + 1;
    } else if (path.endsWith(".tmp")) { file.close(); LittleFS.remove(path); }
  }
  Serial.printf("OUTBOX_READY queued=%lu capacity=%u; survives reset\n", (unsigned long)count, unsigned(kMaxRecords));
  return true;
}
inline bool append(const String& body) {
  if (!ready || !body.length() || body.length() > kMaxBytes) return false;
  if (xSemaphoreTake(mutex, pdMS_TO_TICKS(30)) != pdTRUE) return false;
  bool ok = false;
  if (count < kMaxRecords) {
    char path[40]; snprintf(path, sizeof(path), "/outbox/%08lx.json", (unsigned long)nextId);
    const String temporary = String(path) + ".tmp";
    File file = LittleFS.open(temporary, "w");
    ok = file && file.print(body) == body.length();
    if (file) { file.flush(); file.close(); }
    if (ok) ok = LittleFS.rename(temporary, path);
    if (ok) { ++nextId; ++count; }
    else LittleFS.remove(temporary);
  }
  if (!ok) ++rejected;
  const uint32_t queued = count, lost = rejected;
  xSemaphoreGive(mutex);
  Serial.printf("OUTBOX_%s queued=%lu rejected=%lu\n", ok ? "SAVED" : "FULL_OR_WRITE_FAIL", (unsigned long)queued, (unsigned long)lost);
  return ok;
}
inline bool peek(Item& item) {
  if (!ready || xSemaphoreTake(mutex, pdMS_TO_TICKS(30)) != pdTRUE) return false;
  String oldest; File directory = LittleFS.open("/outbox");
  for (File file = directory.openNextFile(); file; file = directory.openNextFile()) {
    const String path = file.path();
    if (path.endsWith(".json") && (!oldest.length() || path.compareTo(oldest) < 0)) oldest = path;
  }
  bool ok = false;
  if (oldest.length()) {
    File file = LittleFS.open(oldest, "r");
    if (file && file.size() > 0 && file.size() <= kMaxBytes) {
      const size_t bytes = file.size();
      char* buffer = static_cast<char*>(malloc(bytes + 1));
      if (buffer) {
        const size_t received = file.readBytes(buffer, bytes);
        buffer[received] = '\0';
        if (received == bytes) { item.path = oldest; item.body = buffer; ok = item.body.length() > 0; }
        free(buffer);
      }
    }
  }
  xSemaphoreGive(mutex); return ok;
}
inline bool acknowledge(const Item& item) {
  if (!ready || xSemaphoreTake(mutex, pdMS_TO_TICKS(30)) != pdTRUE) return false;
  const bool removed = LittleFS.remove(item.path);
  if (removed && count) --count;
  const uint32_t queued = count;
  xSemaphoreGive(mutex);
  if (removed) Serial.printf("OUTBOX_ACK queued=%lu\n", (unsigned long)queued);
  return removed;
}
} // namespace outbox
