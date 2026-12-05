# Run in an Administrator PowerShell. Scope: this hotspot interface + ESP32 only.
$ErrorActionPreference = "Stop"
$ruleName = "PowerPuffGaw-ESP32-HTTPS8443"
try {
  if (!(Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name $ruleName -DisplayName "PowerPuffGaw ESP32 HTTPS 8443" -Direction Inbound -Action Allow -Protocol TCP -LocalAddress 192.168.137.1 -LocalPort 8443 -RemoteAddress 192.168.137.10 -Profile Any | Out-Null
  }
  if (!(Get-NetFirewallRule -Name "PowerPuffGaw-ESP32-NTP9123" -ErrorAction SilentlyContinue)) {
    New-NetFirewallRule -Name "PowerPuffGaw-ESP32-NTP9123" -DisplayName "PowerPuffGaw ESP32 local clock UDP 9123" -Direction Inbound -Action Allow -Protocol UDP -LocalAddress 192.168.137.1 -LocalPort 9123 -RemoteAddress 192.168.137.10 -Profile Any | Out-Null
  }
  "HTTPS + local NTP firewall ready" | Set-Content (Join-Path (Split-Path -Parent $PSScriptRoot) ".local-tls/firewall-result.txt")
} catch {
  $_.Exception.Message | Set-Content (Join-Path (Split-Path -Parent $PSScriptRoot) ".local-tls/firewall-result.txt")
  throw
}
