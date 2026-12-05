#pragma once

constexpr char kWifiSsid[] = "your Wi-Fi name";
constexpr char kWifiPassword[] = "your Wi-Fi password";
constexpr char kTrackerApi[] = "https://192.168.137.1:8443";
constexpr char kTrackerId[] = "tracker-01";
constexpr char kDeviceKey[] = "copy DEVICE_API_KEY from system/backend/.env";

// Supply the trusted root certificate in PEM format when kTrackerApi uses HTTPS.
constexpr char kTrackerRootCa[] = "";

// Optional static station IP: use only addresses valid for your actual network.
// Without all four definitions, Gateway uses DHCP.
// #define TRACKER_WIFI_STATIC_IP "172.20.10.3"
// #define TRACKER_WIFI_GATEWAY "192.168.137.1"
// #define TRACKER_WIFI_SUBNET "255.255.255.0"
// #define TRACKER_WIFI_DNS "192.168.137.1"

// setup-local-tls.py embeds the PUBLIC trusted CA into your ignored settings.
// For an intentionally insecure bench test only: #define TRACKER_ALLOW_INSECURE_HTTP 1
