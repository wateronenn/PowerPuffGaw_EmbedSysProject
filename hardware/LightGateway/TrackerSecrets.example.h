#pragma once

constexpr char kWifiSsid[] = "your Wi-Fi name";
constexpr char kWifiPassword[] = "your Wi-Fi password";
constexpr char kTrackerApi[] = "http://10.201.212.2:8000";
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
