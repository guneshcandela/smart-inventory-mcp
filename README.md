# Smart Inventory Management System (Claude + MCP)

Ask about stock in plain language; Claude and employee PCs read live data through a secure, **read-only** FastMCP server.
Stock is collected and restocked at a **Raspberry Pi 7" touchscreen kiosk** in the inventory room.

```
                        MCP over HTTPS                     HTTPS
 Claude (Web/Mobile/  ───────────────►  Cloudflare Tunnel  ───────►  FastMCP Server  ── REST (read-only, GET /api/mcp/*) ──┐
 Desktop/Code)                          or Tailscale Funnel           :8000 /mcp /sse                                       │
                                                                       ▲                                                    ▼
 Employee PCs (browser)  ── HTTPS  POST /api/mcp-query (plain English) ┘                                      Inventory Backend :5000
 /employee                ── HTTPS  login (JWT) + optional KPI dashboard ───────────────────────────────────►  Express · REST · ws
                                                                                                              Excel ingestion
 Raspberry Pi kiosk      ── REST + WebSocket (stock -1/-5/+1/+5, exact qty, status, Excel sync) ───────────►         │
 /kiosk                                                                                                               ▼
                                                                                                       MongoDB (inventory_db)
                                                                                                       Users · Devices · StockLogs
```

Example: *"How many ESP32 boards are in stock?"* → `get_stock` → MCP server → backend → MongoDB → answer.

---

## 1. Folder structure

```
smart-inventory-mcp/
├── backend/
│   ├── config/db.js                      # Mongoose connection (with retries)
│   ├── middleware/authMiddleware.js      # JWT auth (admin/user) + x-mcp-token guard for read-only MCP routes
│   ├── models/User.js                    # name, email, password (bcrypt), role: admin | user
│   ├── models/Device.js                  # deviceKey, unitId, hostname, deviceName, category, location, status, quantity, extraFields
│   ├── models/StockLog.js                # audit trail: previous/new qty + status, who, role, when
│   ├── controllers/authController.js     # login, register, me, auto-seed demo accounts
│   ├── controllers/importController.js   # admin Excel/CSV parser + MongoDB bulkWrite upsert
│   ├── controllers/kioskController.js    # lookup, touch stock updates + WS broadcast, KPI summary
│   ├── controllers/mcpApiController.js   # read-only /api/mcp/* endpoints used by FastMCP
│   ├── routes/{auth,import,kiosk,mcpApi}Routes.js
│   ├── utils/wsBroadcaster.js            # WebSocket server (/ws) + broadcast helper
│   ├── utils/generateSampleExcel.js      # writes sample_inventory.xlsx (15 items)
│   ├── sample_inventory.xlsx             # pre-generated sample (re-create any time)
│   ├── .env.example
│   ├── package.json
│   └── server.js                         # Express HTTP(S) + WebSocket server (+ serves frontend/dist)
├── mcp-server/
│   ├── requirements.txt
│   ├── .env.example
│   └── server.py                         # FastMCP: /mcp (Streamable HTTP), /sse, /api/mcp-query, Bearer auth, CORS
└── frontend/
    ├── src/api/axiosClient.js            # Inventory Backend client
    ├── src/api/mcpClient.js              # Employee PC -> FastMCP direct HTTPS client
    ├── src/context/AuthContext.jsx
    ├── src/components/ProtectedRoute.jsx
    ├── src/components/ExcelUploadModal.jsx
    ├── src/pages/LoginPage.jsx           # login + 1-click demo + choose Employee PC UI / Pi Kiosk UI
    ├── src/pages/EmployeeQueryUI.jsx     # INTERFACE 1: prompt-only UI -> FastMCP (+ optional KPI dashboard)
    ├── src/pages/KioskDashboard.jsx      # INTERFACE 2: 7" touch kiosk, live WS feed, admin Excel sync
    ├── src/App.jsx · src/main.jsx · src/index.css
    ├── .env.example
    ├── index.html · package.json · postcss.config.js · tailwind.config.js · vite.config.js
```

## 2. Prerequisites

| Component | Version |
|---|---|
| Node.js | 18.18+ (20 or 22 LTS recommended) |
| Python | **3.11+** (required by FastMCP 4) |
| MongoDB | 6/7 (Docker or local service). Raspberry Pi 4: use `mongo:4.4.18`; Pi 5 runs MongoDB 7 |
| Optional | `cloudflared` or Tailscale (HTTPS exposure), an Anthropic API key (Claude-powered answers on employee PCs) |

Generate two secrets (use them in the `.env` files below):

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"   # JWT_SECRET
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"   # MCP_API_TOKEN (same value in backend + mcp-server)
```

---

## 3. Install & run (step by step)

> Commands are shown for **Windows PowerShell** and **Linux / macOS / Raspberry Pi (bash)** where they differ.

### 3.1 Start MongoDB

```bash
# Docker (any OS)
docker run -d --name inventory-mongo -p 27017:27017 -v inventory_mongo:/data/db --restart unless-stopped mongo:7
# Raspberry Pi 4 (ARMv8.0):  use mongo:4.4.18 instead of mongo:7
```
Or install MongoDB Community Server as a service (Windows: it starts automatically; Linux: `sudo systemctl start mongod`).

### 3.2 Inventory Backend (REST + WebSocket)

```powershell
# Windows PowerShell
cd smart-inventory-mcp\backend
npm install
Copy-Item .env.example .env        # then edit JWT_SECRET and MCP_API_TOKEN
npm run generate:sample            # writes backend\sample_inventory.xlsx
npm run seed:sample                # optional: upsert the 15 sample devices into MongoDB now
npm start                          # http://localhost:5000/api  +  ws://localhost:5000/ws
```
```bash
# Linux / macOS / Raspberry Pi
cd smart-inventory-mcp/backend
npm install
cp .env.example .env               # then edit JWT_SECRET and MCP_API_TOKEN
npm run generate:sample
npm run seed:sample                # optional
npm start
```
On first boot the backend creates the demo accounts and (if the collection is empty and `SEED_SAMPLE_ON_EMPTY=true`) loads the 15 sample devices:

| Role | Email | Password |
|---|---|---|
| admin | admin@company.com | Admin@123 |
| user (employee) | employee@company.com | User@123 |

Use `npm run dev` for auto-reload during development.

### 3.3 FastMCP server

```powershell
# Windows PowerShell
cd smart-inventory-mcp\mcp-server
py -3.11 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt
Copy-Item .env.example .env        # set MCP_API_TOKEN (same as backend) and optionally ANTHROPIC_API_KEY
python server.py                   # http://0.0.0.0:8000  (/mcp, /sse, /api/mcp-query, /health)
```
```bash
# Linux / macOS / Raspberry Pi
cd smart-inventory-mcp/mcp-server
python3 -m venv .venv
source .venv/bin/activate
pip install -r requirements.txt
cp .env.example .env
python server.py
```
Without `ANTHROPIC_API_KEY` the employee bridge uses the built-in deterministic keyword/regex tool-router (no external API needed). With a key, it uses Claude tool-calling over the same MCP tools and falls back to the router automatically if the API is unavailable.

### 3.4 Frontend

**Development** (hot reload on http://localhost:5173, proxies `/api` + `/ws` to the backend):
```bash
cd smart-inventory-mcp/frontend
npm install
npm run dev
```

**Production** (one origin for UI + API + WebSocket — the backend serves the build):
```bash
cd smart-inventory-mcp/frontend
npm install
npm run build          # creates frontend/dist; restart the backend -> UI at http://<server>:5000
```

Open:
- Employee PCs → `http://<server>:5000/employee` (or `:5173` in dev)
- Pi kiosk → `http://<server>:5000/login?ui=kiosk`

The Employee UI talks **directly** to the MCP server. Its URL is resolved as: value saved via the green *FastMCP Server* pill → `VITE_MCP_URL` (build time, `frontend/.env`) → same host on port 8000.

### 3.5 Quick self-test

```bash
curl http://localhost:5000/api/health
curl http://localhost:8000/health
curl -H "x-mcp-token: <MCP_API_TOKEN>" "http://localhost:5000/api/mcp/stock?query=ESP32"
```

---

## 4. Expose over HTTPS (Claude + Employee PCs)

Claude's connectors and browsers on other networks need HTTPS. Expose **two** local services:
`localhost:8000` (FastMCP) and `localhost:5000` (backend + built UI + WebSocket).

### Option A — Cloudflare Tunnel (`cloudflared`)

Quick test (random `*.trycloudflare.com` URLs, no account needed):
```bash
cloudflared tunnel --url http://localhost:8000     # -> https://<random>.trycloudflare.com  (MCP)
cloudflared tunnel --url http://localhost:5000     # -> https://<random>.trycloudflare.com  (UI + API + WS)
```

Permanent hostnames (domain on Cloudflare):
```bash
cloudflared tunnel login
cloudflared tunnel create smart-inventory
cloudflared tunnel route dns smart-inventory inventory.example.com
cloudflared tunnel route dns smart-inventory inventory-mcp.example.com
```
`~/.cloudflared/config.yml` (Windows: `C:\Users\<you>\.cloudflared\config.yml`):
```yaml
tunnel: smart-inventory
credentials-file: /home/pi/.cloudflared/<TUNNEL-ID>.json      # Windows: C:\Users\<you>\.cloudflared\<TUNNEL-ID>.json
ingress:
  - hostname: inventory.example.com
    service: http://localhost:5000
  - hostname: inventory-mcp.example.com
    service: http://localhost:8000
  - service: http_status:404
```
```bash
cloudflared tunnel run smart-inventory          # or: sudo cloudflared service install  (run as a service)
```

### Option B — Tailscale Funnel

```bash
tailscale funnel --bg 5000                    # https://<machine>.<tailnet>.ts.net         -> UI + API + WS
tailscale funnel --bg --https=8443 8000       # https://<machine>.<tailnet>.ts.net:8443    -> FastMCP
tailscale funnel status
```
(Funnel only allows ports 443, 8443 and 10000. Enable HTTPS + Funnel for the tailnet in the admin console first.)

### Point the Employee UI at the HTTPS MCP URL

Either set it at build time and rebuild:
```bash
# frontend/.env
VITE_MCP_URL=https://inventory-mcp.example.com          # or https://<machine>.<tailnet>.ts.net:8443
npm run build
```
or click the **FastMCP Server** pill in the Employee UI → paste the URL → *Save & test* (stored per browser).

Lock CORS down in `mcp-server/.env`: `CORS_ORIGINS=https://inventory.example.com`.

---

## 5. Connect Claude (Mobile / Web / Desktop / Code)

MCP endpoint: `https://inventory-mcp.example.com/mcp` (Streamable HTTP). Legacy SSE: `/sse`.

**Claude Web, Desktop and Mobile (custom connector)** — Settings → Connectors → *Add custom connector* (Team/Enterprise: an Owner adds it under Organization settings → Connectors):
- URL: `https://inventory-mcp.example.com/mcp`
- If the dialog shows **Request headers**: header `Authorization`, value `Bearer <MCP_API_TOKEN>`.
- If it does not: use `https://inventory-mcp.example.com/mcp?token=<MCP_API_TOKEN>` (needs `ALLOW_QUERY_TOKEN=true`; header auth is preferred because URLs can end up in logs).

Connectors added on the web are available in the mobile and desktop apps. Then ask: *"How many ESP32 boards are in stock?"*

**Claude Code**
```bash
claude mcp add --transport http smart-inventory https://inventory-mcp.example.com/mcp --header "Authorization: Bearer <MCP_API_TOKEN>"
```

**Claude Desktop via local bridge (alternative)** — `claude_desktop_config.json`:
```json
{
  "mcpServers": {
    "smart-inventory": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://inventory-mcp.example.com/mcp", "--header", "Authorization:${AUTH_HEADER}"],
      "env": { "AUTH_HEADER": "Bearer <MCP_API_TOKEN>" }
    }
  }
}
```

MCP tools (all annotated `readOnlyHint: true`):

| Tool | Purpose | Backend route |
|---|---|---|
| `get_stock(query, status?)` | quantities for a name / deviceKey / unitId / hostname | `GET /api/mcp/stock` |
| `search_inventory(search?, category?, status?, location?, low_stock_only?, limit?)` | list / filter | `GET /api/mcp/devices` |
| `get_device_details(identifier)` | one device + last 10 movements | `GET /api/mcp/devices/:identifier` |
| `get_low_stock_alerts(threshold?)` | at/below threshold | `GET /api/mcp/low-stock` |
| `get_inventory_summary()` | KPIs + breakdowns | `GET /api/mcp/summary` |

---

## 6. Raspberry Pi 7" kiosk

The Pi only needs a browser pointed at the backend (MongoDB, backend and MCP server can run on a PC/server or on a Pi 5).

```bash
sudo apt install -y chromium-browser unclutter        # package may be named "chromium" on newer Pi OS
chromium-browser --kiosk --noerrdialogs --disable-infobars --overscroll-history-navigation=0 \
  --check-for-update-interval=31536000 "http://<server-ip>:5000/login?ui=kiosk"
```
Autostart (Raspberry Pi OS Bookworm / labwc): add the command to `~/.config/labwc/autostart` (older LXDE images: `~/.config/lxsession/LXDE-pi/autostart` with a leading `@`).

Kiosk features: oversized `-1 / -5` (Collect / Take out) and `+1 / +5` (Restock / Return) buttons, exact-quantity keypad, status changes, deviceKey / unitId / hostname lookup with an on-screen keyboard, category rail + low-stock filter, `LIVE WS` badge, real-time room-activity ticker, 6-second UNDO, idle reset after 90 s, and an admin-only **Sync Excel (.xlsx)** importer. Layout is tuned for 800×480 and 1024×600.

---

## 7. Excel import format

First sheet (or a sheet named *Inventory/Devices/Stock*), header row on row 1. Header names are matched loosely (e.g. `Qty`, `SKU`, `Serial Number`, `Room` also work):

| Column | Required | Notes |
|---|---|---|
| Device Key | yes* | e.g. `DEV-ESP32` (*derived from Device Name if missing) |
| Unit ID | recommended | unique upsert key, e.g. `UNIT-001` |
| Hostname | no | e.g. `esp32-lab-01` |
| Device Name | yes* | |
| Category, Location | no | |
| Status | no | available, in_use, deployed, reserved, maintenance, faulty, retired (common synonyms accepted) |
| Quantity | no | whole number ≥ 0 |
| Low Stock Threshold | no | default `LOW_STOCK_DEFAULT_THRESHOLD` (5) |
| anything else | no | stored in `extraFields` (Vendor, Model, Purchase Date…) |

Re-importing is safe: rows are upserted by Unit ID, blank cells never overwrite existing values, every quantity/status change is written to `StockLogs`, and connected kiosks refresh over WebSocket.

Generic sheets can also be imported from the command line: `npm run import:excel -- "<file>" [--dry-run] [--sheet "Name"]`.

### 7b. Inventory workbook (Sheet1 stock counts + monthly planning sheet) and analysis

Upload the whole `.xlsx` with **Sync Excel** (admin, kiosk page) or from the command line:

```bash
cd backend
npm run import:stock -- "../Existing Inventory.xlsx" --dry-run     # shows which sheets are used + every data issue
npm run import:stock -- "../Existing Inventory.xlsx"               # write to MongoDB (safe to repeat)
#   --stock-sheet "Sheet1"   --planning-sheet "Oct 2026"           # override the automatic sheet choice
```

Sheets are recognised by their header row, not their name:

| Role | Header | Used for |
|---|---|---|
| Stock sheet (e.g. `Sheet1`) | Name + 2 or more count-date columns (`11-May.2026`, `8-Sep-26`) | stock of record (latest count) + count history |
| Planning sheet (e.g. `Sep 2026`) | Name + Stock in Hand (+ cost, requirement, approvals, *Probable upcoming orders*) | cost USD/INR, requirement, approvals, orders |

With several planning sheets the one whose **name is the latest date** wins (`Sep 2026` over `30-5-26`); undated ones (`Sheet2`) are skipped. Other sheets are listed as skipped. Items are linked across the two sheets by name; `backend/config/sheetItemMap.json` links names that differ (e.g. `BE200 Radios` = `BE200NGWG.NV`). The stock sheet's count wins unless it is older than the planning sheet; every disagreement, unreadable cell ("9+9", "7 white 8 black", "BE200" in a count column) and duplicate is reported as a data issue. Order roll-up items map to stock rows via `backend/config/demandItemMap.json`.

Analysis routes (read-only, `x-mcp-token`) → MCP tools: `/api/mcp/insights/procurement` → `get_procurement_status`, `/insights/stock-value` → `get_stock_value`, `/insights/orders` → `get_upcoming_orders`, `/insights/trends` → `get_stock_trends`, `/insights/data-issues` → `get_data_quality_issues`.

**Minimal sheet + reorder alerts.** A sheet with just `Category | Name | Supplier | Lead time | Cost per each Item (USD) | Cost per each Item (INR) | Quantity` is enough (`Stock in Hand`, `Qty` or `Current Stock` also work for the count). Add two optional columns to control reordering:

| Column | Meaning | If missing |
|---|---|---|
| `Reorder Level` (or `Min Qty`, `Reorder Point`) | order when the count is at or below this | `LOW_STOCK_DEFAULT_THRESHOLD` in `backend/.env` (5) |
| `Order Qty` (or `Reorder Qty`) | how many to order each time | enough to get back to 2 × reorder level |

When a kiosk take-out takes an item down to its reorder level, every open kiosk shows a red "Reorder needed" toast (WebSocket `reorder_alert`). The kiosk's **Need to order** filter, the Employee page's *Need to order* tile and the question "what do we need to order?" (MCP tool `get_low_stock_alerts`) list the items with suggested quantity, supplier, cost (USD/INR) and arrival date.

### 7c. Ports and starting everything

Each port is set in ONE place; the other services read it from there:

| Service | Port setting | Read by |
|---|---|---|
| Backend | `backend/.env` → `PORT` | MCP server (unless `BACKEND_URL` is set), Vite dev proxy |
| MCP server | `mcp-server/.env` → `MCP_PORT` | Employee web UI (via `vite.config.js`; restart Vite after a change) |

`.\start-all.ps1` (repo root) starts backend, MCP server and web UI in separate windows and skips any that is already running. If the MCP server reports *port already in use*, another copy is running: close that window, or pick a free `MCP_PORT`. In the Employee UI the *FastMCP Server* pill can store a custom URL in the browser; use *Reset* there if it points at an old port.

---

## 8. API reference (backend)

| Method & path | Auth | Description |
|---|---|---|
| `POST /api/auth/login` | – | `{email,password}` → `{token,user}` |
| `POST /api/auth/register` | optional JWT | self-register (`user`), or admin creates any role |
| `GET /api/auth/me` | JWT | current user |
| `POST /api/import/excel` | admin JWT | multipart field `file` (.xlsx/.xls/.csv) |
| `GET /api/import/sample` | admin JWT | download sample_inventory.xlsx |
| `GET /api/kiosk/devices?search&category&status&lowStock&page&limit` | JWT | device list |
| `GET /api/kiosk/lookup?q=` | JWT | exact deviceKey/unitId/hostname, then fuzzy |
| `GET /api/kiosk/devices/:id` | JWT | device + recent movements |
| `PATCH /api/kiosk/devices/:id/stock` | JWT | `{delta}` or `{quantity}`, optional `{status, note}` |
| `POST /api/kiosk/stock/by-identifier` | JWT | same, by `{identifier}` |
| `GET /api/kiosk/categories` · `/activity` · `/summary` | JWT | rail counts, audit feed, KPIs |
| `GET /api/mcp/*` | `x-mcp-token` | read-only routes for FastMCP (GET only) |
| `GET /api/health` | – | health |

WebSocket `ws(s)://<backend>/ws?token=<JWT>` events: `hello`, `presence`, `stock_update {device, log, message}`, `inventory_import {fileName, inserted, updated, ...}`; send `{"type":"ping"}` → `pong`.

MCP server HTTP endpoints: `POST /api/mcp-query {prompt, history?}` → `{answer, toolUsed, toolCalls, devices, engine}`, `GET /api/tools`, `POST /api/tools/call {name, arguments}`, `GET /health`.

---

## 9. Security notes

- The MCP layer is read-only twice over: tools only issue `GET /api/mcp/*`, and the backend's `mcpTokenGuard` rejects any non-GET method.
- Claude/MCP clients authenticate with `Authorization: Bearer <MCP_API_TOKEN>`; employee browsers use their own login JWT (verified by the MCP server against `GET /api/auth/me`), so no shared secret is shipped to browsers.
- Change the demo passwords (`SEED_*` in `backend/.env`) before going live, set `ALLOW_SELF_REGISTER=false` if accounts should be admin-created only, and restrict `CORS_ORIGINS` on both services.
- `xlsx@0.18.5` (the last npm release) has published advisories for crafted files; uploads are admin-only. To use SheetJS's patched build: `npm i https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` in `backend/`.

## 10. Troubleshooting

| Symptom | Fix |
|---|---|
| Employee UI pill is red | MCP server not reachable from that PC: check URL (pill → *Save & test*), firewall port 8000, or use the HTTPS tunnel URL |
| `401` from `/api/mcp/*` | `MCP_API_TOKEN` differs between `backend/.env` and `mcp-server/.env` |
| Kiosk shows `RECONNECTING` | backend down or proxy blocks WebSockets; cloudflared/Tailscale pass WebSockets by default |
| `Could not connect to MongoDB` | start MongoDB / check `MONGO_URI` |
| Python install fails | FastMCP 4 needs Python 3.11+ (`py -3.11` on Windows) |
| Mixed-content errors | when the UI is on HTTPS, the MCP URL must be HTTPS too |
