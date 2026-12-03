# Starts the Smart Inventory services, each in its own PowerShell window:
#   backend (PORT in backend/.env)  ·  MCP server (MCP_PORT in mcp-server/.env)  ·  web UI (Vite, 5173)
# A service whose port is already listening is reported and not started twice.
#
#   Right-click > Run with PowerShell, or:  powershell -ExecutionPolicy Bypass -File .\start-all.ps1

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path

function Get-EnvValue([string]$file, [string]$key, [string]$default) {
    if (Test-Path $file) {
        $line = Get-Content $file | Where-Object { $_ -match "^\s*$key\s*=" } | Select-Object -First 1
        if ($line) {
            $value = ($line -split '=', 2)[1].Trim().Trim('"')
            if ($value) { return $value }
        }
    }
    return $default
}

function Get-PortOwner([int]$port) {
    $conn = Get-NetTCPConnection -State Listen -LocalPort $port -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $conn) { return $null }
    $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$($conn.OwningProcess)" -ErrorAction SilentlyContinue
    return "pid $($conn.OwningProcess) $($proc.CommandLine)"
}

function Start-InventoryService([string]$name, [int]$port, [string]$dir, [string]$command) {
    $owner = Get-PortOwner $port
    if ($owner) {
        Write-Host ("{0,-12} port {1}: already running ({2})" -f $name, $port, $owner) -ForegroundColor Yellow
        return
    }
    Start-Process powershell -WorkingDirectory $dir -ArgumentList @('-NoExit', '-Command', "`$host.UI.RawUI.WindowTitle = '$name ($port)'; $command")
    Write-Host ("{0,-12} port {1}: starting in a new window" -f $name, $port) -ForegroundColor Green
}

$backendPort = [int](Get-EnvValue "$root\backend\.env" 'PORT' '5000')
$mcpPort = [int](Get-EnvValue "$root\mcp-server\.env" 'MCP_PORT' '8000')
$python = "$root\mcp-server\.venv\Scripts\python.exe"
if (-not (Test-Path $python)) {
    Write-Host "Creating the MCP server's Python environment (first run only)..." -ForegroundColor Cyan
    python -m venv "$root\mcp-server\.venv"
    & $python -m pip install -q -r "$root\mcp-server\requirements.txt"
}

Start-InventoryService 'Backend' $backendPort "$root\backend" 'npm start'
Start-Sleep -Seconds 3   # let the backend come up before the MCP server checks it
Start-InventoryService 'MCP server' $mcpPort "$root\mcp-server" "& '$python' server.py"
Start-InventoryService 'Web UI' 5173 "$root\frontend" 'npm run dev'

Write-Host ''
Write-Host "Web UI     : http://localhost:5173  (engineers: /engineer   kiosk: /kiosk)"
Write-Host "Backend    : http://localhost:$backendPort/api/health"
Write-Host "MCP server : http://localhost:$mcpPort/health   (Claude: http://localhost:$mcpPort/mcp)"
