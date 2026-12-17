# HUB_POSTS_ICODE — Start Front-End (8080) & Live Back-End API (8081)
$Root = $PSScriptRoot

Write-Host "Iniciando HUB_POSTS_ICODE Front-End (http://localhost:8080) e Back-End API (http://localhost:8081/v1)..."
$FrontScript = '"' + (Join-Path $Root "server.ps1") + '"'
$BackScript = '"' + (Join-Path $Root "backend\server.ps1") + '"'
Start-Process powershell -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-File", $FrontScript
Start-Process powershell -ArgumentList "-NoExit", "-ExecutionPolicy", "Bypass", "-File", $BackScript
