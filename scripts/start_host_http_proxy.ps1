$ErrorActionPreference = "Stop"
$proxy = Join-Path $PSScriptRoot "host_http_proxy.py"

Write-Host "Starting host HTTP proxy on 0.0.0.0:8081 (Docker upstream 127.0.0.1:8082)..."
python $proxy
