$ErrorActionPreference = "Stop"
$baseUrl = if ($args.Count -gt 0) { $args[0] } else { "http://localhost:8081" }
$paths = @("/api/status", "/api/items", "/", "/missing")

Write-Host "Sending requests to $baseUrl"
foreach ($i in 1..20) {
    $path = $paths[$i % $paths.Count]
    try {
        Invoke-WebRequest -Uri "$baseUrl$path" -UseBasicParsing | Out-Null
    } catch {
        Write-Warning $_.Exception.Message
    }
    Start-Sleep -Milliseconds 250
}
