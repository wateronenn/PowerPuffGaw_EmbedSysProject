# Run after starting the existing backend on port 8000.
$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$nodePath = if ($nodeCommand) { $nodeCommand.Source } else { Join-Path $env:USERPROFILE ".cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node.exe" }
$proxyPath = Join-Path $PSScriptRoot "tls-proxy.mjs"
$certFolder = Join-Path $projectRoot ".local-tls"
if (!(Test-Path (Join-Path $certFolder "server.crt"))) { throw "Run tools/setup-local-tls.py first." }
$process = Start-Process -FilePath $nodePath -ArgumentList @('"' + $proxyPath + '"') -WorkingDirectory $projectRoot -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $certFolder "proxy.log") -RedirectStandardError (Join-Path $certFolder "proxy-error.log")
$process.Id | Set-Content (Join-Path $certFolder "proxy.pid")
Write-Host "HTTPS proxy starting on port 8443. PID: $($process.Id). Backend stays on port 8000."
