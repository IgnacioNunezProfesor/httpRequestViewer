$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

Write-Host "Starting NOC server..."
$noc = Start-Process -FilePath "python" -ArgumentList "$PSScriptRoot/noc_server.py" -PassThru
Start-Sleep -Seconds 1
Write-Host "Starting HTTP request server..."
$http = Start-Process -FilePath "python" -ArgumentList "$PSScriptRoot/http_server.py" -PassThru

Write-Host "NOC: ws://localhost:8765/traffic"
Write-Host "HTTP: http://localhost:8081"
Write-Host "Press Enter to stop."
Read-Host | Out-Null
Stop-Process -Id $noc.Id -ErrorAction SilentlyContinue
Stop-Process -Id $http.Id -ErrorAction SilentlyContinue
