# Smart Inventory Management System (Claude + MCP)

Ask about stock in plain language; **Claude** answers from live data through a secure, **read-only** FastMCP server -
in Claude itself (as a connector) or in the **Engineer portal** website. Stock is collected and restocked at a
**Raspberry Pi 7" touchscreen kiosk** in the inventory room. One web app, two portals: `/engineer` and `/kiosk`.

The kiosk replaces the paper take-out log: every take-out records **who** took it and **what for** (customer order,
internal order, R&D, repair, demo...), returns optionally say which order they came back from, and new stock is logged
as a delivery. Counts, the take-out register and summaries are readable in Claude (any Claude web / desktop / mobile with
the connector), in the Engineer portal's *Ask Claude*, and on the Engineer dashboard. The kiosk shows no costs.

```
                        MCP over HTTPS                     HTTPS
 Claude (Web/Mobile/  ───────────────►  Cloudflare Tunnel  ───────►  FastMCP Server  ── REST (read-only, GET /api/mcp/*) ──┐
 Desktop/Code)                          or Tailscale Funnel           :8000 /mcp /sse                                       │
                                                                       ▲                                                    ▼
 Engineer portal (PCs)   ── HTTPS  POST /api/mcp-query (asks Claude) ──┘                                      Inventory Backend :5000
 /engineer               ── HTTPS  login (JWT) + read-only dashboard /api/dashboard/* ──────────────────────►  Express · REST · ws
                                                                                                              Excel ingestion
 Raspberry Pi kiosk      ── REST + WebSocket (take out: who + order/reason · return · exact qty · Excel) ──►         │
 /kiosk                                                                                                               ▼
                                                                                                       MongoDB (inventory_db)
                                                                                                       Users · Devices · StockLogs
```

Example: *"What does an AX200 radio cost?"* → Claude calls `get_stock` → MCP server → backend → MongoDB → answer with
info boxes **Unit cost $10.06 (₹956)** · **In stock 13** · **Stock value $130.78** · **Supplier Mouser (2 weeks)** and an item card.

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
│   ├── models/ChatConversation.js        # Ask Claude chat per user (title, messageCount, lastMessageAt)
│   ├── models/ChatMessage.js             # one question / answer of a chat (answer stored as JSON)
│   ├── controllers/authController.js     # login, register, me, auto-seed demo accounts
│   ├── controllers/importController.js   # admin Excel/CSV parser + MongoDB bulkWrite upsert
│   ├── controllers/kioskController.js    # lookup, touch stock updates + WS broadcast, KPI summary
│   ├── controllers/mcpApiController.js   # read-only /api/mcp/* endpoints used by FastMCP
│   ├── routes/{auth,import,kiosk,mcpApi,dashboard}Routes.js   # dashboardRoutes = read-only Engineer dashboard API
│   ├── utils/wsBroadcaster.js            # WebSocket server (/ws) + broadcast helper
│   ├── utils/movements.js                # take-out register: who / reason / order checks + reports
│   ├── config/kioskReasons.json          # kiosk take-out reasons + staff names (edit freely, no restart)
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
    ├── src/api/mcpClient.js              # Engineer portal -> FastMCP direct HTTPS client
    ├── src/context/AuthContext.jsx
    ├── src/components/ProtectedRoute.jsx
    ├── src/components/ExcelUploadModal.jsx
    ├── src/pages/LandingPage.jsx         # public home: pick a portal, "use it inside Claude"
    ├── src/pages/LoginPage.jsx           # login + 1-click demo + choose Engineer portal / Inventory kiosk
    ├── src/pages/EngineerPortal.jsx      # PORTAL 1 shell: tabs, Claude status pill, MCP URL setting
    ├── src/pages/engineer/AskClaude.jsx          # Ask Claude: prompt bar -> MCP server -> rich answers, saved per user
    ├── src/pages/engineer/ChatHistory.jsx        # Ask Claude sidebar: my saved chats (open / new / delete)
    ├── src/pages/engineer/EngineerDashboard.jsx  # read-only KPIs, value by category, reorder list, shortages, movements
    ├── src/pages/engineer/ConnectClaude.jsx      # connector set-up for Claude web/desktop/mobile/Code
    ├── src/components/answer/            # AnswerView (summary, points, table), StatBoxes (info boxes), ItemCard
    ├── src/lib/format.js                 # USD / INR / dates / status styles
    ├── src/pages/KioskDashboard.jsx      # PORTAL 2: 7" touch kiosk, live WS feed, reorder toasts, admin Excel sync
    ├── src/components/kiosk/CheckoutSheet.jsx  # kiosk take-out / return steps: who -> what for -> order -> confirm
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
| Optional | `cloudflared` or Tailscale (HTTPS exposure), an Anthropic API key (Claude-written answers in the Engineer portal) |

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
**Claude writes the answers.** Set `ANTHROPIC_API_KEY` (and keep `ANTHROPIC_MODEL=claude-sonnet-5-5`). For every question
Claude calls the same read-only MCP tools that the Claude connector uses, then returns a structured answer (the shape is enforced
by the API's JSON output format):

| Field | Shown in the Engineer portal as |
|---|---|
| `answer` | one or two sentences with the key numbers in bold |
| `highlights` | **info boxes** - e.g. asking for a cost gives *Unit cost $10.06 / ₹956*, *In stock 13*, *Stock value $130.78*, *Supplier* |
| `points`, `table` | supporting lines and a comparison table (e.g. green vs grey chassis) |
| `devices` | item cards: quantity, unit cost, stock value, supplier + lead time, reorder suggestion, order need, count history |
| `focus` | which card fields to highlight for this question (cost, value, reorder, ...) |
| `followUps`, `caveats` | clickable next questions, data gaps (no price in the sheet, old count) |

Long tool results are trimmed to the fields an answer needs before they go to Claude (faster, cheaper, never cut mid-JSON).
If the key is missing or Claude can't be reached, the portal answers in **Basic mode** (the old keyword router) with a clear
amber "not Claude" label, and the status pill shows why (`GET /health` checks the key and model; `/health?recheck=1` re-tests now).
`python try_questions.py` asks a set of test questions and prints the answers with their info boxes.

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
- Home (pick a portal) → `http://<server>:5000/` (or `:5173` in dev)
- Engineer portal (PCs) → `http://<server>:5000/engineer` - **Ask Claude**, **Dashboard**, **Connect Claude** (old `/employee` links redirect here)
- Pi kiosk → `http://<server>:5000/login?ui=kiosk`

The Engineer portal talks **directly** to the MCP server. Its URL is resolved as: value saved via the green *FastMCP Server* pill → `VITE_MCP_URL` (build time, `frontend/.env`) → same host on port 8000.

### 3.5 Quick self-test

```bash
curl http://localhost:5000/api/health
curl http://localhost:8000/health
curl -H "x-mcp-token: <MCP_API_TOKEN>" "http://localhost:5000/api/mcp/stock?query=ESP32"
```

---

## 4. Expose over HTTPS (Claude + Engineer portal)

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

### Point the Engineer portal at the HTTPS MCP URL

Either set it at build time and rebuild:
```bash
# frontend/.env
VITE_MCP_URL=https://inventory-mcp.example.com          # or https://<machine>.<tailnet>.ts.net:8443
npm run build
```
or click the status pill (top right of the Engineer portal) → paste the URL → *Save & test* (stored per browser).
Set `MCP_PUBLIC_URL` in `mcp-server/.env` to the HTTPS address so the portal's **Connect Claude** page shows the right connector URL.

Lock CORS down in `mcp-server/.env`: `CORS_ORIGINS=https://inventory.example.com`.

---

## 5. Connect Claude (Mobile / Web / Desktop / Code)

MCP endpoint: `https://inventory-mcp.example.com/mcp` (Streamable HTTP). Legacy SSE: `/sse`.

**Claude Web, Desktop and Mobile (custom connector)** — Settings → Connectors → *Add custom connector* (Team/Enterprise: an Owner adds it under Organization settings → Connectors):
- URL: `https://inventory-mcp.example.com/mcp`
- If the dialog shows **Request headers**: header `Authorization`, value `Bearer <MCP_API_TOKEN>`.
- If it does not: use `https://inventory-mcp.example.com/mcp?token=<MCP_API_TOKEN>` (needs `ALLOW_QUERY_TOKEN=true`; header auth is preferred because URLs can end up in logs).

Connectors added on the web are available in the mobile and desktop apps (and in Cowork). Then ask:
*"How many AX200 radios do we have?"*, *"What was taken out for the Ericsson order?"*, *"Who took items out this week?"*,
*"What do we need to order?"*. The connector needs the HTTPS URL from section 4 - Claude's servers cannot reach
`localhost`. Set `MCP_PUBLIC_URL` in `mcp-server/.env` so the portal's *Connect Claude* page shows the right address.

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
| `get_low_stock_alerts(threshold?)` | what to reorder (suggested qty, supplier, arrival) | `GET /api/mcp/low-stock` |
| `get_inventory_summary()` | KPIs + breakdowns + `takeOutsLast7Days` | `GET /api/mcp/summary` |
| `get_stock_movements(order?, search?, person?, reason?, days=30, action=all)` | **take-out register**: who took what, when, for which order / reason; returns; new stock | `GET /api/mcp/movements` |
| `get_procurement_status(search?, category?)` | shortages vs upcoming orders, approved purchases | `GET /api/mcp/insights/procurement` |
| `get_stock_value(group_by?, category?)` | stock value by category / supplier | `GET /api/mcp/insights/stock-value` |
| `get_upcoming_orders(customer?)` | customer / internal orders and their items | `GET /api/mcp/insights/orders` |
| `get_stock_trends(search?, category?)` | usage per month, projected run-out | `GET /api/mcp/insights/trends` |
| `get_data_quality_issues()` | problems found in the workbook | `GET /api/mcp/insights/data-issues` |
| `get_item_catalog()` | compact list of every item (names, ids, aliases) | `GET /api/mcp/catalog` |

Results sent to a Claude connector are compacted (long item lists are slimmed) so big answers such as the reorder list fit
in Claude's context; the Engineer portal still gets the full data for its boxes and cards.

---

## 6. Raspberry Pi 7" kiosk

The Pi only needs a browser pointed at the backend (MongoDB, backend and MCP server can run on a PC/server or on a Pi 5).

```bash
sudo apt install -y chromium-browser unclutter        # package may be named "chromium" on newer Pi OS
chromium-browser --kiosk --noerrdialogs --disable-infobars --overscroll-history-navigation=0 \
  --check-for-update-interval=31536000 "http://<server-ip>:5000/login?ui=kiosk"
```
Autostart (Raspberry Pi OS Bookworm / labwc): add the command to `~/.config/labwc/autostart` (older LXDE images: `~/.config/lxsession/LXDE-pi/autostart` with a leading `@`).

Kiosk features: oversized `-1 / -5` (Collect / Take out) and `+1 / +5` (Restock / Return) buttons with a who / what-for checkout (below), exact-quantity keypad, status changes, deviceKey / unitId / hostname lookup with an on-screen keyboard, category rail + low-stock filter, `LIVE WS` badge, real-time room-activity ticker, 6-second UNDO, idle reset after 90 s, and an admin-only **Sync Excel (.xlsx)** importer. Layout is tuned for 800×480 and 1024×600. The kiosk shows counts and status only - no costs or suppliers (those are on the Engineer portal).

### 6b. Take-out register (replaces the paper log)

1. Tap **-1 / -5** on an item → **Who is taking this?** (tap a name or type it on the on-screen keyboard; typed names are remembered).
2. **What is it for?** → *Customer order*, *Internal order*, *R&D / testing*, *Repair / RMA*, *Demo / event*, *Other*.
3. Customer / internal order → pick the order (recent orders and the planning sheet's upcoming orders are offered) or type it (customer, PO or project). *Other* asks for a short note.
4. **Confirm take out.** The next item for the same person / order goes straight to *Confirm* (the name chip next to TAKE OUT ends that session; it also clears after 90 s idle).

Take-outs cannot be saved without a reason (the backend rejects them). Returns (**+1 / +5**) ask who and, optionally,
which order they came back from (*Skip - just return it*); **New stock arrived** logs a purchase delivery separately so it
is not counted as a return. *Set exact quantity* is logged as a stock count. UNDO is logged as a correction.

Edit `backend/config/kioskReasons.json` to change the reasons or pre-load staff names (`"people": ["Ravi Kumar", ...]`).
Each reason can set `needsOrder` (ask for the order), `needsNote` (ask for a description) and `use`
(`"out"`, `"in"` or `"both"`). The file is re-read automatically.

Where to see it: Engineer dashboard → *Taken out (7 days)* box and *Take-out register · last 30 days* (per order and the
latest entries); Claude → tool `get_stock_movements` (e.g. *"What did Priya collect this month?"*, *"How many BE200 went
to internal orders?"*); API → `GET /api/dashboard/movements`.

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

When a kiosk take-out takes an item down to its reorder level, every open kiosk shows a red "Reorder needed" toast (WebSocket `reorder_alert`). The kiosk's **Need to order** filter, the Engineer dashboard's *Need to order* box and the question "what do we need to order?" (MCP tool `get_low_stock_alerts`) list the items with suggested quantity, supplier, cost (USD/INR) and arrival date.

### 7c. Ports and starting everything

Each port is set in ONE place; the other services read it from there:

| Service | Port setting | Read by |
|---|---|---|
| Backend | `backend/.env` → `PORT` | MCP server (unless `BACKEND_URL` is set), Vite dev proxy |
| MCP server | `mcp-server/.env` → `MCP_PORT` | Engineer portal (via `vite.config.js`; restart Vite after a change) |

`.\start-all.ps1` (repo root) starts backend, MCP server and web UI in separate windows and skips any that is already running. If the MCP server reports *port already in use*, another copy is running: close that window, or pick a free `MCP_PORT`. In the Engineer portal the status pill can store a custom MCP URL in the browser; use *Reset* there if it points at an old port.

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
| `PATCH /api/kiosk/devices/:id/stock` | JWT | `{delta}` or `{quantity}`, optional `{status, note}`; take-outs (`delta < 0`) also need `{reason}` (+ `orderRef` / `note` when the reason asks), optional `{personName}` |
| `POST /api/kiosk/stock/by-identifier` | JWT | same, by `{identifier}` |
| `GET /api/kiosk/categories` · `/activity` · `/summary` | JWT | rail counts, audit feed, KPIs |
| `GET /api/kiosk/reasons` | JWT | kiosk pick lists: reasons, people, order suggestions |
| `GET /api/kiosk/movements?days&action&order&person&reason&search&limit` | JWT | take-out register report (totals, byOrder, byItem, byPerson, movements) |
| `GET /api/chats?limit=` · `POST /api/chats` | JWT | my Ask Claude chats (newest first) · start a chat `{messages}` |
| `GET /api/chats/:id` · `POST /api/chats/:id/messages` · `DELETE /api/chats/:id` | JWT | open · append `{messages}` · delete one of **my** chats (another user's id → 404) |
| `GET /api/mcp/*` | `x-mcp-token` | read-only routes for FastMCP (GET only) |
| `GET /api/health` | – | health |

Ask Claude chats are deleted **90 days after their last message** (chat + all its messages). Set `CHAT_RETENTION_DAYS` in
`backend/.env` to change it (`0` = keep forever). The clean-up runs at start-up and every 6 hours, and expired chats are hidden
from the API straight away, even before the clean-up removes them.

WebSocket `ws(s)://<backend>/ws?token=<JWT>` events: `hello`, `presence`, `stock_update {device, log, message}`, `inventory_import {fileName, inserted, updated, ...}`; send `{"type":"ping"}` → `pong`.

Engineer dashboard API (JWT, read-only): `GET /api/dashboard/summary` · `/stock-value?groupBy=category|supplier` · `/reorder` · `/procurement` · `/activity` · `/movements`.
`GET /api/mcp/devices?unitIds=A,B` returns exact items (with reorder suggestion) for the answer cards.

MCP server HTTP endpoints: `POST /api/mcp-query {prompt, history?}` → `{answer, highlights, points, table, devices, focus, followUps, caveats, engine, engineLabel, toolCalls}`, `GET /api/tools`, `POST /api/tools/call {name, arguments}`, `GET /health` (`claude.ok` / `claude.error`, `publicUrl`).

---

## 9. Security notes

- The MCP layer is read-only twice over: tools only issue `GET /api/mcp/*`, and the backend's `mcpTokenGuard` rejects any non-GET method.
- Claude/MCP clients authenticate with `Authorization: Bearer <MCP_API_TOKEN>`; engineer browsers use their own login JWT (verified by the MCP server against `GET /api/auth/me`), so no shared secret is shipped to browsers.
- Change the demo passwords (`SEED_*` in `backend/.env`) before going live, set `ALLOW_SELF_REGISTER=false` if accounts should be admin-created only, and restrict `CORS_ORIGINS` on both services.
- `xlsx@0.18.5` (the last npm release) has published advisories for crafted files; uploads are admin-only. To use SheetJS's patched build: `npm i https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` in `backend/`.

## 10. Troubleshooting

| Symptom | Fix |
|---|---|
| Engineer portal pill is red | MCP server not reachable from that PC: check URL (pill → *Save & test*), firewall port 8000, or use the HTTPS tunnel URL |
| Pill says **Basic mode** | Claude is not answering: the pill shows the reason (key missing/rejected, model not available, no internet from the MCP server). Fix `mcp-server/.env`, restart, then *Re-check* |
| `401` from `/api/mcp/*` | `MCP_API_TOKEN` differs between `backend/.env` and `mcp-server/.env` |
| Kiosk shows `RECONNECTING` | backend down or proxy blocks WebSockets; cloudflared/Tailscale pass WebSockets by default |
| `Could not connect to MongoDB` | start MongoDB / check `MONGO_URI` |
| Python install fails | FastMCP 4 needs Python 3.11+ (`py -3.11` on Windows) |
| Mixed-content errors | when the UI is on HTTPS, the MCP URL must be HTTPS too |
