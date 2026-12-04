#pragma once

constexpr char kWifiSsid[] = "your Wi-Fi name";
constexpr char kWifiPassword[] = "your Wi-Fi password";
constexpr char kTrackerApi[] = "http://192.168.1.100:8000";
constexpr char kTrackerId[] = "tracker-01";
constexpr char kDeviceKey[] = "copy DEVICE_API_KEY from system/backend/.env";

// Supply the trusted root certificate in PEM format when kTrackerApi uses HTTPS.
constexpr char kTrackerRootCa[] = "";
