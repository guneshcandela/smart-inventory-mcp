"""
SmartInventoryMCP - FastMCP server for the Smart Inventory Management System.

Network-accessible MCP server (0.0.0.0:8000) that exposes READ-ONLY inventory tools:

    get_stock, search_inventory, get_device_details, get_low_stock_alerts, get_inventory_summary

Every tool calls ONLY the Inventory Backend's read-only REST routes (GET /api/mcp/*),
authenticated with the shared MCP_API_TOKEN (x-mcp-token header).

Endpoints
---------
  POST/GET  /mcp              MCP Streamable HTTP transport  (Claude Web / Mobile / Desktop / Code)
  GET       /sse              MCP legacy SSE transport       (+ POST /messages/?session_id=...)
  POST      /api/mcp-query    HTTPS bridge for Employee PCs: plain-English prompt -> MCP tools -> answer
  GET       /api/tools        List the read-only MCP tools (browser friendly)
  POST      /api/tools/call   Invoke one read-only MCP tool over plain HTTPS JSON
  GET       /health           Unauthenticated health check
  GET       /                 Unauthenticated service info

Auth
----
  * Claude / MCP clients:  Authorization: Bearer <MCP_API_TOKEN>
                           (or ?token=<MCP_API_TOKEN> when ALLOW_QUERY_TOKEN=true)
  * Employee browsers:     Authorization: Bearer <employee JWT from the Inventory Backend>
                           (verified by calling the backend's GET /api/auth/me)
CORS is enabled for browser clients (CORS_ORIGINS).
"""

from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import sys
import time
from typing import Annotated, Any
from urllib.parse import parse_qs, quote

import httpx
import uvicorn
from dotenv import load_dotenv
from fastmcp import FastMCP
from fastmcp.exceptions import ToolError
from pydantic import Field
from starlette.middleware import Middleware
from starlette.middleware.cors import CORSMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse

# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------

load_dotenv(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env"))


def _env_bool(name: str, default: bool) -> bool:
    value = os.getenv(name)
    if value is None or value.strip() == "":
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _backend_port_from_env_file() -> str:
    """PORT from ../backend/.env, so the backend port is configured in one place."""
    try:
        with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend", ".env"), encoding="utf8") as fh:
            for line in fh:
                m = re.match(r'\s*PORT\s*=\s*"?(\d+)', line)
                if m:
                    return m.group(1)
    except OSError:
        pass
    return "5000"


BACKEND_URL = (os.getenv("BACKEND_URL") or f"http://127.0.0.1:{_backend_port_from_env_file()}").rstrip("/")
MCP_API_TOKEN = os.getenv("MCP_API_TOKEN", "").strip()
MCP_HOST = os.getenv("MCP_HOST", "0.0.0.0")
MCP_PORT = int(os.getenv("MCP_PORT", "8000"))
ANTHROPIC_API_KEY = os.getenv("ANTHROPIC_API_KEY", "").strip()
ANTHROPIC_MODEL = os.getenv("ANTHROPIC_MODEL", "").strip() or "claude-opus-5-5"
# low | medium | high | xhigh | max (blank = model default). Higher = more careful reasoning, slower, costlier.
ANTHROPIC_EFFORT = os.getenv("ANTHROPIC_EFFORT", "medium").strip().lower()
CORS_ORIGINS = [o.strip() for o in os.getenv("CORS_ORIGINS", "*").split(",") if o.strip()] or ["*"]
ALLOW_QUERY_TOKEN = _env_bool("ALLOW_QUERY_TOKEN", True)
BACKEND_VERIFY_TLS = _env_bool("BACKEND_VERIFY_TLS", True)
MCP_STATELESS_HTTP = _env_bool("MCP_STATELESS_HTTP", False)
SSL_KEYFILE = os.getenv("SSL_KEYFILE", "").strip() or None
SSL_CERTFILE = os.getenv("SSL_CERTFILE", "").strip() or None
LOG_LEVEL = os.getenv("LOG_LEVEL", "info").lower()

MAX_PROMPT_CHARS = 1000
MAX_TOOL_ROUNDS = 8
JWT_CACHE_SECONDS = 60

logging.basicConfig(
    level=getattr(logging, LOG_LEVEL.upper(), logging.INFO),
    format="%(asctime)s %(levelname)-7s [mcp] %(message)s",
)
log = logging.getLogger("smart-inventory-mcp")

ACTION_LABELS = {
    "take_out": "taken out",
    "restock": "restocked",
    "set_quantity": "quantity set",
    "status_change": "status changed",
    "import_create": "created by Excel import",
    "import_update": "updated by Excel import",
}

STATUS_LABELS = {
    "available": "available",
    "in_use": "in use",
    "deployed": "deployed",
    "reserved": "reserved",
    "maintenance": "in maintenance",
    "faulty": "faulty",
    "retired": "retired",
}

# ---------------------------------------------------------------------------
# Inventory Backend client (read-only)
# ---------------------------------------------------------------------------

_client: httpx.AsyncClient | None = None


def backend() -> httpx.AsyncClient:
    """Shared HTTP client for the Inventory Backend's read-only /api/mcp/* routes."""
    global _client
    if _client is None or _client.is_closed:
        _client = httpx.AsyncClient(
            base_url=BACKEND_URL,
            timeout=httpx.Timeout(10.0, connect=5.0),
            verify=BACKEND_VERIFY_TLS,
            headers={"Accept": "application/json", "User-Agent": "SmartInventoryMCP/1.0"},
        )
    return _client


async def backend_get(path: str, params: dict[str, Any] | None = None, allow_404: bool = False) -> dict[str, Any]:
    """GET a read-only MCP route on the backend. Only GET is ever used - by design."""
    if not path.startswith("/api/mcp/"):
        raise ToolError("Refusing to call a non read-only backend route")
    clean = {k: v for k, v in (params or {}).items() if v is not None and v != ""}
    try:
        response = await backend().get(path, params=clean, headers={"x-mcp-token": MCP_API_TOKEN})
    except httpx.HTTPError as exc:
        raise ToolError(f"Inventory Backend is unreachable at {BACKEND_URL} ({exc.__class__.__name__})") from exc

    try:
        payload = response.json()
    except ValueError:
        payload = {"message": response.text[:300]}

    if response.status_code == 404 and allow_404:
        return {"found": False, **payload}
    if response.status_code == 401:
        raise ToolError("Inventory Backend rejected the MCP token - check MCP_API_TOKEN on both services")
    if response.status_code >= 400:
        raise ToolError(f"Inventory Backend error {response.status_code}: {payload.get('message', 'unknown error')}")
    return payload


# ---------------------------------------------------------------------------
# FastMCP server + READ-ONLY tools
# ---------------------------------------------------------------------------

mcp = FastMCP(
    name="SmartInventoryMCP",
    instructions=(
        "Read-only access to the company's live hardware inventory (MongoDB via the Inventory Backend). "
        "Call get_item_catalog when the user's wording (shorthand, part numbers, typos) does not obviously match an "
        "item name; matching is case- and punctuation-insensitive. "
        "Use get_stock for 'how many X do we have' questions, search_inventory to list/filter devices "
        "(by text, category, status, location), get_device_details for one deviceKey / unitId / hostname, "
        "get_low_stock_alerts for reorder questions and get_inventory_summary for an overview. "
        "For the stock-planning sheet (supplier, cost, lead time, upcoming-order requirement, approved purchases) use "
        "get_procurement_status (shortages, cost to cover, what approved purchases cover), get_stock_value (value by "
        "category/supplier, idle stock), get_upcoming_orders (customer orders and whether stock covers them - also "
        "flags where the stock table under-counts order demand), get_stock_trends (usage between stock counts, projected "
        "run-out vs lead time, out-of-stock, items not recounted) and get_data_quality_issues. Prefer these analysis "
        "tools and compute from their numbers rather than listing raw rows. "
        "'In stock' means quantity with status 'available'. These tools cannot change stock: "
        "stock changes are made at the Raspberry Pi kiosk in the inventory room."
    ),
)

READ_ONLY = {"readOnlyHint": True, "destructiveHint": False, "idempotentHint": True, "openWorldHint": False}
READ_ONLY_TOOLS = {
    "get_stock",
    "search_inventory",
    "get_device_details",
    "get_low_stock_alerts",
    "get_inventory_summary",
    "get_procurement_status",
    "get_stock_value",
    "get_upcoming_orders",
    "get_data_quality_issues",
    "get_stock_trends",
    "get_item_catalog",
}
STATUS_HELP = "available, in_use, deployed, reserved, maintenance, faulty or retired"


@mcp.tool(
    name="get_stock",
    title="Get stock level",
    annotations=READ_ONLY,
    description=(
        "Get live stock quantities for a device. Matches an exact deviceKey (e.g. DEV-ESP32), unitId (UNIT-001) "
        "or hostname (esp32-lab-01) first, otherwise searches device names/categories (e.g. 'ESP32', 'router'). "
        "Returns totalQuantity, availableQuantity (in stock), a per-status breakdown and the matching devices."
    ),
)
async def get_stock(
    query: Annotated[str, Field(description="Device name, model, category, deviceKey, unitId or hostname. Example: 'ESP32'")],
    status: Annotated[str | None, Field(description=f"Optional status filter: {STATUS_HELP}")] = None,
) -> dict[str, Any]:
    query = (query or "").strip()
    if not query:
        raise ToolError("query is required - e.g. 'ESP32', 'DEV-ESP32', 'UNIT-001' or 'esp32-lab-01'")
    return await backend_get("/api/mcp/stock", {"query": query, "status": status})


@mcp.tool(
    name="search_inventory",
    title="Search inventory",
    annotations=READ_ONLY,
    description=(
        "Search and filter inventory records. All filters are optional and combined with AND. "
        "Use it to list devices, e.g. 'deployed routers' -> search='router', status='deployed'."
    ),
)
async def search_inventory(
    search: Annotated[str | None, Field(description="Free text matched against name, deviceKey, unitId, hostname, category and location")] = None,
    category: Annotated[str | None, Field(description="Category, e.g. Router, Switch, Sensor, Microcontroller")] = None,
    status: Annotated[str | None, Field(description=f"Status filter: {STATUS_HELP}")] = None,
    location: Annotated[str | None, Field(description="Location text, e.g. 'Shelf A1' or 'Rack R2'")] = None,
    low_stock_only: Annotated[bool, Field(description="Only return records at or below their low-stock threshold")] = False,
    limit: Annotated[int, Field(description="Maximum records to return (1-200)", ge=1, le=200)] = 25,
) -> dict[str, Any]:
    return await backend_get(
        "/api/mcp/devices",
        {
            "search": search,
            "category": category,
            "status": status,
            "location": location,
            "lowStock": "true" if low_stock_only else None,
            "limit": max(1, min(int(limit or 25), 200)),
        },
    )


@mcp.tool(
    name="get_device_details",
    title="Get device details",
    annotations=READ_ONLY,
    description=(
        "Full details for one device by deviceKey, unitId, hostname or database id: location, status, quantity, "
        "low-stock threshold, extra spreadsheet fields (vendor, model, ...) and the 10 most recent stock movements."
    ),
)
async def get_device_details(
    identifier: Annotated[str, Field(description="deviceKey (DEV-ESP32), unitId (UNIT-001) or hostname (esp32-lab-01)")],
) -> dict[str, Any]:
    identifier = (identifier or "").strip()
    if not identifier:
        raise ToolError("identifier is required")
    return await backend_get(f"/api/mcp/devices/{quote(identifier, safe='')}", allow_404=True)


@mcp.tool(
    name="get_low_stock_alerts",
    title="Reorder list (low stock)",
    annotations=READ_ONLY,
    description=(
        "What needs ordering: in-stock items whose quantity is at or below their reorder level (the sheet's "
        "'Reorder Level', else the default), out-of-stock first. Each item has a reorder block with the suggested "
        "order quantity, supplier, unit and total cost (USD/INR), lead time and arrival date if ordered today; the "
        "response totals the suggested order cost. Pass threshold only to list items at or below a custom count."
    ),
)
async def get_low_stock_alerts(
    threshold: Annotated[int | None, Field(description="Optional custom threshold; omit to use each device's own threshold", ge=0)] = None,
) -> dict[str, Any]:
    return await backend_get("/api/mcp/low-stock", {"threshold": threshold})


@mcp.tool(
    name="get_inventory_summary",
    title="Inventory summary",
    annotations=READ_ONLY,
    description=(
        "Inventory KPIs: total units, device records, available and deployed units, low/out-of-stock counts, "
        "per-category and per-status breakdowns, and the most recent stock movements."
    ),
)
async def get_inventory_summary() -> dict[str, Any]:
    return await backend_get("/api/mcp/summary")


@mcp.tool(
    name="get_procurement_status",
    title="Procurement status",
    annotations=READ_ONLY,
    description=(
        "Analysis of the stock-planning sheet: items whose upcoming-order requirement exceeds stock in hand "
        "(shortage, cost to cover in USD/INR, supplier, lead time, arrival date if ordered today), whether approved "
        "purchase quantities cover each shortage, approved spend and how much of it goes beyond current need, "
        "fully committed items and rows whose stock count was not recorded. Optional search/category narrows it."
    ),
)
async def get_procurement_status(
    search: Annotated[str | None, Field(description="Optional item text, e.g. 'BE200' or 'attenuator'")] = None,
    category: Annotated[str | None, Field(description="Optional category, e.g. Radios, Attenuators, Antennas")] = None,
) -> dict[str, Any]:
    return await backend_get("/api/mcp/insights/procurement", {"search": search, "category": category})


@mcp.tool(
    name="get_stock_value",
    title="Stock value",
    annotations=READ_ONLY,
    description=(
        "Value of stock in hand (USD and INR) grouped by category or supplier, how much of it is committed to "
        "upcoming orders, approved spend per group, the 10 most valuable items and the most valuable idle stock "
        "(items with no upcoming requirement). Supplier spelling variants are merged."
    ),
)
async def get_stock_value(
    group_by: Annotated[str, Field(description="'category' or 'supplier'")] = "category",
    category: Annotated[str | None, Field(description="Optional category filter")] = None,
) -> dict[str, Any]:
    group = "supplier" if str(group_by).lower().startswith(("supp", "vend")) else "category"
    return await backend_get("/api/mcp/insights/stock-value", {"groupBy": group, "category": category})


@mcp.tool(
    name="get_upcoming_orders",
    title="Upcoming orders",
    annotations=READ_ONLY,
    description=(
        "Probable upcoming customer orders (customer, requirement, purpose, owner) and the demand roll-up per item, "
        "reconciled against the stock table: stock in hand, shortage against the orders' total demand, and whether "
        "the stock table's 'Estimated requirement' under- or over-counts what the orders add up to."
    ),
)
async def get_upcoming_orders(
    customer: Annotated[str | None, Field(description="Optional customer or owner name, e.g. 'Ericsson' or 'Rudra'")] = None,
) -> dict[str, Any]:
    return await backend_get("/api/mcp/insights/orders", {"customer": customer})


@mcp.tool(
    name="get_data_quality_issues",
    title="Data quality issues",
    annotations=READ_ONLY,
    description=(
        "Problems found in the imported stock-planning sheet: unreadable or blank stock counts, formula errors, "
        "duplicate serial numbers, cost totals that don't add up, supplier spelling variants, and order-demand "
        "lines that disagree with the stock table."
    ),
)
async def get_data_quality_issues() -> dict[str, Any]:
    return await backend_get("/api/mcp/insights/data-issues")


@mcp.tool(
    name="get_stock_trends",
    title="Stock trends",
    annotations=READ_ONLY,
    description=(
        "Stock movement across the dated stock counts (e.g. 11 May, 23 Jun, 18 Aug, 8 Sep): net usage per item and per "
        "month, projected run-out date versus supplier lead time (reorderNow), fastest-falling items, biggest value "
        "drop, recent restocks, items out of stock (and since when) and items not recounted in the latest count."
    ),
)
async def get_stock_trends(
    search: Annotated[str | None, Field(description="Optional item text, e.g. 'BE200' or 'RF cable'")] = None,
    category: Annotated[str | None, Field(description="Optional category, e.g. Radios, Pigtails, RF Cables")] = None,
) -> dict[str, Any]:
    return await backend_get("/api/mcp/insights/trends", {"search": search, "category": category})


@mcp.tool(
    name="get_item_catalog",
    title="Item catalog",
    annotations=READ_ONLY,
    description=(
        "Every item name in the inventory, grouped by category, with its unitId and other names it is known by "
        "(e.g. 'BE200 Radios' is also 'BE200NGWG.NV'). No quantities. Call it first when the user's wording "
        "(shorthand, part numbers, typos) does not obviously match an item, then pass the exact name to other tools."
    ),
)
async def get_item_catalog() -> dict[str, Any]:
    return await backend_get("/api/mcp/catalog")


async def invoke_tool(name: str, arguments: dict[str, Any] | None = None) -> dict[str, Any]:
    """Runs a registered MCP tool through FastMCP (same code path as an MCP tools/call)."""
    if name not in READ_ONLY_TOOLS:
        return {"error": f"Unknown tool '{name}'"}
    args = {k: v for k, v in (arguments or {}).items() if v is not None and v != ""}
    try:
        result = await mcp.call_tool(name, args)
    except ToolError as exc:
        return {"error": str(exc)}
    except Exception as exc:  # validation errors, unexpected failures
        log.warning("Tool %s failed: %s", name, exc)
        return {"error": f"{exc.__class__.__name__}: {exc}"}

    data: Any = result.structured_content
    if isinstance(data, dict) and set(data.keys()) == {"result"}:
        data = data["result"]
    if data is None:
        for block in result.content or []:
            text = getattr(block, "text", None)
            if text:
                try:
                    data = json.loads(text)
                except ValueError:
                    data = {"text": text}
                break
    return data if isinstance(data, dict) else {"result": data}


async def tool_definitions() -> list[dict[str, Any]]:
    """MCP tool definitions converted to Anthropic tool-use format."""
    tools = await mcp.list_tools()
    return [
        {"name": t.name, "description": t.description or t.name, "input_schema": t.parameters}
        for t in tools
        if t.name in READ_ONLY_TOOLS
    ]


# ---------------------------------------------------------------------------
# Answer formatting helpers
# ---------------------------------------------------------------------------


def _plural(n: int, word: str) -> str:
    return f"{n} {word}" if n == 1 else f"{n} {word}s"


def _device_line(d: dict[str, Any]) -> str:
    ident = d.get("unitId") or d.get("deviceKey") or ""
    host = f", {d['hostname']}" if d.get("hostname") else ""
    loc = f" · {d['location']}" if d.get("location") else ""
    status = STATUS_LABELS.get(d.get("status", ""), d.get("status", ""))
    low = " · LOW STOCK" if d.get("isLowStock") and d.get("quantity", 0) > 0 else ""
    out = " · OUT OF STOCK" if d.get("quantity", 0) <= 0 and d.get("status") in ("available", "reserved") else ""
    return f"• {d.get('deviceName', 'Unknown')} ({ident}{host}) — {d.get('quantity', 0)} · {status}{loc}{low}{out}"


def _lines(devices: list[dict[str, Any]], limit: int = 8) -> str:
    rows = [_device_line(d) for d in devices[:limit]]
    if len(devices) > limit:
        rows.append(f"…and {len(devices) - limit} more (see the cards below).")
    return "\n".join(rows)


def _status_breakdown(by_status: dict[str, int]) -> str:
    parts = [f"{qty} {STATUS_LABELS.get(st, st)}" for st, qty in sorted(by_status.items(), key=lambda kv: -kv[1]) if qty]
    return ", ".join(parts)


def format_stock(out: dict[str, Any], query: str) -> str:
    if out.get("error"):
        return f"Sorry, I couldn't check stock: {out['error']}"
    devices = out.get("devices", [])
    if not devices:
        return (
            f"I couldn't find any devices matching “{query}”. Try a deviceKey (e.g. DEV-ESP32), "
            "a unitId (UNIT-001), a hostname (esp32-lab-01) or a broader name."
        )
    total = out.get("totalQuantity", 0)
    available = out.get("availableQuantity", 0)
    records = _plural(len(devices), "device record")
    prefix = "Closest partial matches. " if out.get("matchType") == "partial" else ""
    status_filter = out.get("statusFilter")
    if status_filter:
        head = f"{prefix}There are **{total}** “{query}” units with status **{STATUS_LABELS.get(status_filter, status_filter)}** across {records}."
    else:
        head = f"{prefix}**{available}** units of “{query}” are available in stock"
        if total != available:
            head += f" ({total} tracked in total: {_status_breakdown(out.get('byStatus', {}))})"
        head += f", across {records}."
    return _with_planning(f"{head}\n{_lines(devices)}", devices)


def format_search(out: dict[str, Any], search: str | None, status: str | None) -> str:
    if out.get("error"):
        return f"Sorry, the search failed: {out['error']}"
    devices = out.get("devices", [])
    desc = ""
    if search:
        desc += f" matching “{search}”"
    if status:
        desc += f" with status {STATUS_LABELS.get(status, status)}"
    if not devices:
        return f"No devices found{desc}."
    total = out.get("total", len(devices))
    head = f"Found **{total}** device record{'s' if total != 1 else ''}{desc} — **{out.get('totalQuantity', 0)}** units in total"
    if total > len(devices):
        head += f" (showing the first {len(devices)})"
    return f"{head}:\n{_lines(devices)}"


def format_details(out: dict[str, Any], identifier: str) -> str:
    if out.get("error"):
        return f"Sorry, I couldn't look that up: {out['error']}"
    if out.get("found") is False or not out.get("device"):
        return f"I couldn't find a device with deviceKey, unitId or hostname “{identifier}”."
    devices = out.get("devices", [])
    if len(devices) > 1:
        return f"{len(devices)} records match “{identifier}”:\n{_lines(devices)}"
    d = out["device"]
    status = STATUS_LABELS.get(d.get("status", ""), d.get("status", ""))
    text = (
        f"**{d['deviceName']}** ({d.get('unitId')}, deviceKey {d.get('deviceKey')}"
        + (f", host {d['hostname']}" if d.get("hostname") else "")
        + f") is **{status}**"
        + (f" at {d['location']}" if d.get("location") else "")
        + f" with **{d.get('quantity', 0)}** unit(s) on record (low-stock threshold {d.get('lowStockThreshold', '-')})."
    )
    extras = d.get("extraFields") or {}
    extra_bits = [f"{k}: {v}" for k, v in list(extras.items())[:5] if v not in ("", None)]
    if extra_bits:
        text += "\n" + " · ".join(extra_bits)
    activity = out.get("recentActivity") or []
    if activity:
        last = activity[0]
        when = str(last.get("timestamp", ""))[:16].replace("T", " ")
        label = ACTION_LABELS.get(last.get("action", ""), str(last.get("action", "")).replace("_", " "))
        qty = (
            f"{last.get('previousQty')} → {last.get('newQty')}"
            if last.get("previousQty") is not None
            else f"qty {last.get('newQty')}"
        )
        text += f"\nLast movement: {label} ({qty}) by {last.get('updatedByName')} on {when} UTC."
    return _with_planning(text, [d])


def format_low_stock(out: dict[str, Any]) -> str:
    if out.get("error"):
        return f"Sorry, I couldn't fetch the reorder list: {out['error']}"
    devices = out.get("devices", [])
    custom = isinstance(out.get("threshold"), (int, float))
    if not devices:
        return "Nothing needs ordering — every item is above its reorder level."
    rows = []
    for d in devices[:10]:
        r = d.get("reorder") or {}
        if d.get("quantity", 0) <= 0:
            state = "**OUT OF STOCK**"
        else:
            state = f"{d.get('quantity')} left (reorder at {r.get('reorderLevel', d.get('lowStockThreshold'))})"
        line = f"• {d.get('deviceName')} — {state}"
        if r.get("suggestedOrderQty"):
            line += f" → order **{r['suggestedOrderQty']}**"
            if r.get("orderCostUsd") is not None:
                line += f" ({_usd(r['orderCostUsd'])}" + (f" / {_inr(r['orderCostInr'])}" if r.get("orderCostInr") is not None else "") + ")"
        if r.get("supplier"):
            line += f" · {r['supplier']}"
        if r.get("leadTime"):
            line += f" · {r['leadTime']}" + (f", arrives ~{r['arrivalIfOrderedToday']}" if r.get("arrivalIfOrderedToday") else "")
        rows.append(line)
    if len(devices) > 10:
        rows.append(f"…and {len(devices) - 10} more.")
    n = len(devices)
    if custom:
        head = f"**{n}** item{'s' if n != 1 else ''} with {int(out['threshold'])} or fewer units"
    else:
        head = f"**{n}** item{'s' if n != 1 else ''} need ordering ({out.get('outOfStockCount', 0)} out of stock)"
    if out.get("estimatedOrderCostUsd"):
        head += f" — suggested order ≈ **{_usd(out['estimatedOrderCostUsd'])}** ({_inr(out.get('estimatedOrderCostInr'))})"
    head += ":"
    if not custom and not out.get("itemsWithOwnReorderLevel"):
        rows.append(
            f"Reorder levels: every item uses the default of {out.get('defaultReorderLevel', 5)}. Add a “Reorder Level” column "
            "to the sheet to set one per item."
        )
    return head + "\n" + "\n".join(rows)


def format_summary(out: dict[str, Any]) -> str:
    if out.get("error"):
        return f"Sorry, I couldn't build the summary: {out['error']}"
    t = out.get("totals", {})
    cats = ", ".join(f"{c['category']} {c['units']}" for c in out.get("byCategory", [])[:6])
    return (
        f"Inventory overview: **{t.get('totalUnits', 0)}** units across **{t.get('deviceRecords', 0)}** device records "
        f"in {t.get('categoryCount', 0)} categories. **{t.get('availableUnits', 0)}** units are available in stock and "
        f"{t.get('deployedUnits', 0)} are deployed. {t.get('lowStockCount', 0)} record(s) are low on stock and "
        f"{t.get('outOfStockCount', 0)} are out of stock. {t.get('movementsLast24h', 0)} stock movement(s) in the last 24 h."
        + (f"\nUnits by category: {cats}." if cats else "")
    )


def _usd(value: Any) -> str:
    return f"${float(value or 0):,.2f}"


def _inr(value: Any) -> str:
    """Indian digit grouping: 1210919 -> ₹12,10,919"""
    n = round(float(value or 0))
    sign, s = ("-" if n < 0 else ""), str(abs(n))
    if len(s) > 3:
        head, tail = s[:-3], s[-3:]
        head = ",".join([head[max(0, i - 2):i] for i in range(len(head), 0, -2)][::-1])
        s = f"{head},{tail}"
    return f"{sign}₹{s}"


def _planning_line(d: dict[str, Any]) -> str | None:
    p = d.get("planning")
    if not p:
        return None
    bits = [f"  {d.get('deviceName')}:"]
    if p.get("supplier"):
        bits.append(f"supplier {p['supplier']}")
    if p.get("unitCostUsd") is not None:
        bits.append(f"{_usd(p['unitCostUsd'])} each")
    if p.get("leadTime"):
        bits.append(f"lead time {p['leadTime']}")
    req = p.get("upcomingRequirement") or 0
    if req:
        bits.append(f"needed for upcoming orders {req} → {p.get('remainingAfterOrders')} left")
    if p.get("shortage"):
        bits.append(f"SHORT {p['shortage']} ({_usd(p.get('costToCoverShortageUsd'))})")
    if p.get("approvedQty"):
        bits.append(f"{p['approvedQty']} approved to buy")
    if p.get("stockRecorded") is False:
        bits.append("⚠ stock count not recorded in the sheet")
    return " · ".join(bits).replace(": · ", ": ")


def _with_planning(text: str, devices: list[dict[str, Any]]) -> str:
    extra = [line for line in (_planning_line(d) for d in devices[:3]) if line]
    return text + ("\nPlanning:\n" + "\n".join(extra) if extra else "")


def _no_planning(out: dict[str, Any]) -> str | None:
    if out.get("error"):
        return f"Sorry, the analysis failed: {out['error']}"
    if out.get("empty"):
        return out.get("message") or "No stock-planning data has been imported yet."
    return None


def format_procurement(out: dict[str, Any], subject: str | None) -> str:
    if (msg := _no_planning(out)) is not None:
        return msg
    t = out.get("totals", {})
    shortages = out.get("shortages", [])
    gaps = out.get("orderDemandGaps", [])
    scope = f" matching “{subject}”" if subject else ""
    if out.get("matched") == 0:
        return f"No items{scope} in the stock-planning sheet."
    if t.get("itemsWithRequirementData") == 0:
        return (
            "I can't work out shortages: the imported sheet has no “Estimated requirement for upcoming orders” column, "
            "so there is nothing to compare stock against. Add that column (or upload the full planning sheet) and "
            "re-import; meanwhile ask “what is out of stock” or “show low stock items”."
        )
    if not shortages and gaps:
        head = f"The stock table shows nothing{scope} short — **but customer orders need more than it plans for:**"
    elif not shortages:
        head = f"Nothing{scope} is short: stock in hand covers every upcoming-order requirement in the stock table."
    else:
        head = (
            f"**{t.get('itemsShort')}** item(s){scope} are short for upcoming orders — **{t.get('unitsShort'):g} units**, "
            f"**{_usd(t.get('costToCoverShortagesUsd'))}** ({_inr(t.get('costToCoverShortagesInr'))}) to cover."
        )
        still = t.get("itemsStillShortAfterApprovedPurchases", 0)
        head += " Approved purchases cover all of them." if not still else f" After approved purchases, **{still}** still fall short."
    rows = []
    for i in shortages[:8]:
        line = f"• {i['name']} — need {i['upcomingRequirement']}, have {i['stockInHand']}"
        if not i.get("stockRecorded", True):
            line += " (⚠ stock not recorded in the sheet)"
        line += f" → short **{i['shortage']}** ({_usd(i.get('costToCoverShortageUsd'))})"
        if i.get("approvedQty"):
            line += f"; {i['approvedQty']} approved" + (f", still short {i['stillShortAfterApproved']}" if i.get("stillShortAfterApproved") else " ✓ covered")
        if i.get("supplier"):
            line += f" · {i['supplier']}"
        if i.get("leadTime"):
            line += f" · {i['leadTime']}" + (f" (arrives ~{i['arrivalIfOrderedToday']} if ordered today)" if i.get("arrivalIfOrderedToday") else "")
        rows.append(line)
    for g in gaps[:5]:
        cost = f" ({_usd(g['costToCoverOrderShortageUsd'])} / {_inr(g.get('costToCoverOrderShortageInr'))})" if g.get("costToCoverOrderShortageUsd") else ""
        rows.append(
            f"• ⚠ {g['item']}: orders add up to **{g['orderDemand']}** ({g['breakdown']}) but the stock table plans for only "
            f"{g['stockTableRequirement']}; with {g['stockInHand']} in stock you are short **{g['shortageAgainstOrderDemand']}**{cost}."
        )
    if t.get("approvedPurchaseLines") and not subject:
        rows.append(
            f"Approved purchases: **{t['approvedPurchaseLines']}** lines, **{_usd(t.get('approvedSpendUsd'))}** "
            f"({_inr(t.get('approvedSpendInr'))}); {_usd(t.get('approvedSpendBeyondCurrentNeedUsd'))} of that is beyond current order needs (buffer stock)."
        )
    return head + ("\n" + "\n".join(rows) if rows else "")


def format_stock_value(out: dict[str, Any]) -> str:
    if (msg := _no_planning(out)) is not None:
        return msg
    if out.get("matched") == 0:
        return "No stock-planning items match that category."
    t = out.get("totals", {})
    key = out.get("groupBy", "category")
    head = (
        f"Stock in hand is worth **{_usd(t.get('stockValueUsd'))}** ({_inr(t.get('stockValueInr'))}) across {t.get('items')} items / "
        f"{t.get('units'):g} units."
    )
    if t.get("itemsWithRequirementData", 1):
        head += (
            f" **{_usd(t.get('committedToUpcomingOrdersUsd'))}** of it is committed to upcoming orders; "
            f"**{t.get('idleItems')}** items worth **{_usd(t.get('idleStockValueUsd'))}** have no upcoming requirement."
        )
    rows = [
        f"• {g[key]} — {_usd(g['stockValueUsd'])} ({g['items']} items, {g['units']:g} units)"
        + (f", {g['itemsShort']} short" if g.get("itemsShort") else "")
        + (f", {_usd(g['approvedSpendUsd'])} approved to buy" if g.get("approvedSpendUsd") else "")
        for g in out.get("groups", [])[:8]
    ]
    idle = out.get("idleStock", [])[:3] if t.get("itemsWithRequirementData", 1) else []
    if idle:
        rows.append("Most valuable idle stock: " + "; ".join(f"{i['name']} ({i['stockInHand']} × {_usd(i['unitCostUsd'])} = {_usd(i['stockValueUsd'])})" for i in idle))
    return head + "\n" + "\n".join(rows)


def format_orders(out: dict[str, Any], customer: str | None) -> str:
    if (msg := _no_planning(out)) is not None:
        return msg
    orders = out.get("orders", [])
    demand = out.get("demand", [])
    scope = f" for “{customer}”" if customer else ""
    if not orders:
        return f"No upcoming orders{scope}."
    rows = [
        f"• {o.get('customer') or '(no customer)'}: {o.get('requirement')}"
        + (f" — {o['purpose']}" if o.get("purpose") else "")
        + (f" · owner {o['owner']}" if o.get("owner") else "")
        for o in orders[:8]
    ]
    flagged = [d for d in demand if (d.get("shortageAgainstOrderDemand") or 0) > 0 or d.get("verdict") != "consistent"]
    if flagged and not customer:
        rows.append("Stock vs order demand:")
        for d in flagged[:8]:
            line = f"• {d['item']}: orders need **{d['orderDemand']}**"
            if d.get("matchedStockRows"):
                line += f", stock {d['stockInHand']}"
                if d.get("shortageAgainstOrderDemand"):
                    line += f" → short **{d['shortageAgainstOrderDemand']}**"
            line += f" ({d['verdict']})" if d.get("verdict") != "consistent" else ""
            rows.append(line)
    return f"**{len(orders)}** upcoming order(s){scope}:\n" + "\n".join(rows)


def format_data_issues(out: dict[str, Any]) -> str:
    if (msg := _no_planning(out)) is not None:
        return msg
    c = out.get("counts", {})
    total = sum(c.values()) if c else 0
    if not total:
        return "No data-quality problems found in the stock-planning sheet."
    rows = []
    for r in out.get("rowIssues", [])[:6]:
        rows.append(f"• Row {r.get('sourceRow')} {r['name']}: " + "; ".join(r["issues"]))
    for d in out.get("demandMismatches", [])[:5]:
        rows.append(f"• Demand “{d['item']}” ({d['orderDemand']}): {d['verdict']}")
    for s in out.get("supplierSpellingVariants", [])[:4]:
        rows.append("• Supplier spelled differently: " + " / ".join(s["spellings"]))
    return f"**{total}** data-quality finding(s) in the stock sheet:\n" + "\n".join(rows)


def format_trends(out: dict[str, Any], subject: str | None) -> str:
    if (msg := _no_planning(out)) is not None:
        return msg
    if out.get("matched") == 0:
        return f"No items matching “{subject}”."
    t = out.get("totals", {})
    dates = ", ".join(out.get("countDates", []))
    scope = f" for “{subject}”" if subject else ""
    head = (
        f"Stock counts{scope} on {dates}: **{t.get('itemsDecreasing', 0)}** items went down, {t.get('itemsIncreasing', 0)} went up, "
        f"{t.get('itemsUnchanged', 0)} unchanged — net **{t.get('unitsUsedNet', 0):g} units** used "
        f"(**{_usd(t.get('valueUsedNetUsd'))}**). **{t.get('reorderNow', 0)}** item(s) will run out within their lead time; "
        f"{t.get('outOfStock', 0)} are at zero; {t.get('notRecountedInLast30Days', 0)} were not recounted in the latest count."
    )
    rows: list[str] = []
    reorder = out.get("reorderNow", [])
    if reorder:
        import datetime

        today = datetime.date.today().isoformat()
        past = [r for r in reorder if r["projectedRunOut"] < today]
        rows.append("Reorder now (runs out before a new order could arrive):")
        for r in reorder[:8]:
            when = (
                f"probably **already out** (projected {r['projectedRunOut']}; not counted since {r['stockAsOf']} — recount it)"
                if r["projectedRunOut"] < today
                else f"runs out ~**{r['projectedRunOut']}**"
            )
            rows.append(
                f"• {r['name']} — {r['stockInHand']} left on {r['stockAsOf']}, using ~{-r['perMonth']:g}/month → {when}"
                + (f"; lead time {r['leadTime']}" if r.get("leadTime") else "")
            )
        if past:
            rows.append(f"⚠ {len(past)} of these were projected to run out before today ({today}) — the latest count is from {out.get('latestCountDate')}.")
    reorder_ids = {r["unitId"] for r in reorder}
    falling = [f for f in out.get("fastestFalling", []) if f["unitId"] not in reorder_ids][:5]
    if falling:
        rows.append("Fastest falling:")
        rows.extend(f"• {f['name']} — {f['counts']} ({f['perMonth']:g}/month)" for f in falling)
    zero = out.get("outOfStock", [])
    if zero:
        rows.append(
            f"Out of stock ({len(zero)}): "
            + "; ".join(f"{z['name']} (since {z['zeroSince']})" for z in zero[:8])
            + ("…" if len(zero) > 8 else "")
        )
    stale = (out.get("notRecounted") or {}).get("byLastCountDate") or {}
    if stale:
        rows.append("Not recounted recently: " + ", ".join(f"{n} items last counted {d}" for d, n in sorted(stale.items())))
    return head + ("\n" + "\n".join(rows) if rows else "")


HELP_TEXT = (
    "I answer read-only questions about the live inventory. Try:\n"
    "• What is running out? / How fast are we using pigtails?\n"
    "• How many BE200 radios are in stock?\n"
    "• What are we short of for upcoming orders?\n"
    "• What is our stock worth by supplier?\n"
    "• Show upcoming orders for Ericsson\n"
    "• Any data quality issues in the sheet?\n"
    "• Show low stock items\n"
    "• Give me an inventory summary\n"
    "Stock changes are made at the Raspberry Pi kiosk in the inventory room."
)


def collect_devices(outputs: list[dict[str, Any]], limit: int = 50) -> list[dict[str, Any]]:
    seen: set[str] = set()
    devices: list[dict[str, Any]] = []
    for out in outputs:
        candidates = list(out.get("devices") or [])
        if out.get("device") and not candidates:
            candidates = [out["device"]]
        if not candidates and out.get("lowStock"):
            candidates = list(out["lowStock"])
        for d in candidates:
            key = str(d.get("id") or d.get("unitId"))
            if key not in seen:
                seen.add(key)
                devices.append(d)
    return devices[:limit]


def strip_devices(out: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in out.items() if k not in ("devices", "device", "lowStock")}


# ---------------------------------------------------------------------------
# Engine 1: deterministic NLP keyword/regex tool-router (zero external API keys)
# ---------------------------------------------------------------------------

STATUS_PATTERNS: list[tuple[str, str]] = [
    (r"\bin[\s-]?use\b|\bchecked[\s-]?out\b|\bborrowed\b", "in_use"),
    (r"\bdeployed\b|\binstalled\b|\bin the field\b", "deployed"),
    (r"\breserved\b|\bon hold\b", "reserved"),
    (r"\b(?:under |in )?(?:maintenance|repair)\b|\brma\b", "maintenance"),
    (r"\bfaulty\b|\bbroken\b|\bdefective\b|\bdamaged\b|\bdead\b", "faulty"),
    (r"\bretired\b|\bdecommissioned\b|\bscrapped\b", "retired"),
    (r"\bavailable\b|\bspare\b", "available"),
]

RX_HELP = re.compile(r"^\s*(hi|hello|hey|help|what can you do|how do i use|commands?)\b", re.I)
RX_LOW = re.compile(
    r"\blow[\s-]?stock\b|\brunning (?:low|out)\b|\bout[\s-]of[\s-]stock\b|\bre-?order\b|\bshortages?\b|"
    r"\balmost (?:gone|out|empty)\b|\bneeds? restock|\brestock(?:ing)? (?:needed|list)\b|\balerts?\b|\bshort on\b",
    re.I,
)
RX_SUMMARY = re.compile(
    r"\bsummary\b|\boverview\b|\bdashboard\b|\bkpis?\b|\bstats?\b|\bstatistics\b|\bbreakdown\b|\boverall\b|"
    r"\b(?:whole|entire|full) inventory\b|\binventory (?:status|health|report)\b|\btotal (?:units|devices|items|inventory|stock)\b",
    re.I,
)
RX_DETAILS = re.compile(
    r"\bdetails?\b|\binfo(?:rmation)?\b|\babout\b|\bwhere\b|\blocat(?:ed|ion)\b|\bstatus of\b|\blook ?up\b|\bhistory\b|\bactivity\b",
    re.I,
)
RX_COUNT = re.compile(
    r"\bhow many\b|\bhow much\b|\bcount\b|\bnumber of\b|\bstock (?:of|for|level)\b|\bquantity\b|\bqty\b|\bin stock\b|"
    r"\bleft\b|\bremaining\b|\bdo we (?:still )?have\b|\bhave we got\b",
    re.I,
)
RX_QUALITY = re.compile(
    r"\bdata[\s-]?quality\b|\bissues?\b|\berrors?\b|\bmistakes?\b|\bmismatch(?:es)?\b|\binconsisten\w*\b|\bclean[\s-]?up\b|"
    r"\bwrong\b|\bproblems?\b|\btypos?\b|\bduplicates?\b",
    re.I,
)
RX_ORDERS = re.compile(
    r"\bupcoming orders?\b|\bprobable orders?\b|\bcustomer orders?\b|\borders?\b(?! (?:by|from|of)\b)|\bcustomers?\b|\bpipeline\b|"
    r"\bdemand\b|\btestbeds?\b|\bprojects?\b",
    re.I,
)
RX_PROCURE = re.compile(
    r"\bshort(?:age|fall)?s?\b|\bprocure(?:ment)?\b|\bpurchas(?:e|es|ed|ing)\b|\bapprov(?:ed|al|als)\b|\bbuy\b|"
    r"\b(?:need|have) to order\b|\bwhat (?:should|do) we order\b|\bto order\b|\bnot enough\b|\bcover(?:ed|age)?\b|\blead[\s-]?times?\b",
    re.I,
)
RX_VALUE = re.compile(
    r"\bvalue\b|\bworth\b|\bvaluation\b|\bcosts?\b|\bspend(?:ing)?\b|\bspent\b|\bmoney\b|\busd\b|\binr\b|\brupees?\b|\bdollars?\b|"
    r"\bsuppliers?\b|\bvendors?\b|\bidle\b|\bdead stock\b|\bunused\b|\bexpensive\b",
    re.I,
)
RX_TRENDS = re.compile(
    r"\btrends?\b|\busage\b|\bconsum\w*\b|\bburn\b|\bhow fast\b|\bper month\b|\bmonthly\b|\brun(?:ning)? out\b|"
    r"\bwhen will\b|\bover time\b|\bhistory\b|\bsince (?:may|june?|july?|aug(?:ust)?|sep(?:tember)?)\b|\bchanged?\b|"
    r"\bused up\b|\bhow much (?:did|have) we use|\brecount\w*\b|\bnot counted\b|\bstale\b|\bfalling\b|\bdropp\w*\b",
    re.I,
)
RX_ORDER_BY_CUSTOMER = re.compile(r"\b(?:for|from|of|by)\s+([A-Z][\w&.-]+)", re.I)
RX_LIST = re.compile(r"\blist\b|\bshow\b|\bfind\b|\bsearch\b|\bwhich\b|\bwhat\b|\bdisplay\b|\bgive me\b|\ball\b", re.I)
RX_IDENT = re.compile(r"\b(?:DEV|UNIT|AUTO)-[A-Z0-9][A-Z0-9-]*\b", re.I)
RX_HOSTLIKE = re.compile(r"\b[a-z][a-z0-9]*(?:-[a-z0-9]+)+\b", re.I)
RX_THRESHOLD = re.compile(r"(below|under|less than|fewer than|at most|<=|<)\s*(\d{1,6})\b", re.I)
RX_TOKEN = re.compile(r"[A-Za-z0-9][A-Za-z0-9._\-/+]*")

STOPWORDS = set(
    """
    a an the of in on at for to from with and or by is are was were be been being am do does did done have has had having
    how many much what whats which where wheres who when why there theres any some all every everything anything
    we i you our us me my your it its they them their those these this that please pls can could would should will shall
    tell show list find search display give get got see check lookup look up need want know
    current currently right now today still left remaining total count number quantity qty
    stock stocked stocks inventory available availability units unit items item pieces piece pcs nos
    boards board devices device things thing stuff gear hardware equipment kind kinds type types
    status details detail info information located location about more than less below under above over
    summary overview dashboard kpi kpis stats statistics breakdown overall report health whole entire full
    categories category s hi hello hey help thanks thank commands command use
    value worth valuation cost costs price prices spend spending spent money usd inr rupee rupees dollar dollars
    supplier suppliers vendor vendors idle dead unused expensive group grouped per each
    short shortage shortages shortfall shortfalls procure procurement purchase purchases purchased purchasing
    approved approval approvals buy order orders ordered ordering upcoming probable customer customers pipeline demand
    testbed testbeds project projects cover covered coverage enough not lead time times arrive arrival today
    data quality issue issues error errors mistake mistakes mismatch mismatches inconsistent inconsistency
    clean cleanup wrong problem problems typo typos duplicate duplicates sheet excel spreadsheet our
    trend trends usage use using used consume consumed consumption burn fast per month monthly run running out
    when going history over since changed change changes recount recounted counted stale falling dropping dropped
    """.split()
)


def _detect_status(text: str) -> tuple[str | None, str]:
    for pattern, status in STATUS_PATTERNS:
        match = re.search(pattern, text, re.I)
        if match:
            return status, f"{text[:match.start()]} {text[match.end():]}"
    return None, text


def _find_identifier(text: str) -> str | None:
    match = RX_IDENT.search(text)
    if match:
        return match.group(0)
    for m in RX_HOSTLIKE.finditer(text):
        token = m.group(0)
        if token.count("-") >= 2 and re.search(r"\d", token):
            return token
    return None


def _subject(text: str) -> str:
    words: list[str] = []
    for token in RX_TOKEN.findall(text):
        token = token.strip("._-/+")
        if not token or token.lower() in STOPWORDS:
            continue
        if len(token) == 1 and not token.isdigit():
            continue
        words.append(token)
    return " ".join(words[:6])


async def answer_with_rules(prompt: str) -> dict[str, Any]:
    text = prompt.strip()
    calls: list[dict[str, Any]] = []
    outputs: list[dict[str, Any]] = []

    async def call(name: str, args: dict[str, Any]) -> dict[str, Any]:
        clean = {k: v for k, v in args.items() if v not in (None, "", False)}
        out = await invoke_tool(name, clean)
        calls.append({"tool": name, "args": clean})
        outputs.append(out)
        return out

    status, text_without_status = _detect_status(text)
    identifier = _find_identifier(text)
    subject = _subject(text_without_status)

    if RX_HELP.search(text) and not (RX_COUNT.search(text) or RX_LOW.search(text) or RX_LIST.search(text) or subject):
        answer = HELP_TEXT
    elif RX_QUALITY.search(text) and not identifier:
        out = await call("get_data_quality_issues", {})
        answer = format_data_issues(out)
    elif RX_TRENDS.search(text) and not identifier:
        out = await call("get_stock_trends", {"search": subject or None})
        answer = format_trends(out, subject or None)
    elif RX_PROCURE.search(text) and not identifier:
        out = await call("get_procurement_status", {"search": subject or None})
        if (out.get("totals") or {}).get("itemsWithRequirementData") == 0 or out.get("empty"):
            # No requirement figures in the sheet: "what do we need to order" means the reorder list.
            out = await call("get_low_stock_alerts", {})
            answer = format_low_stock(out)
        else:
            answer = format_procurement(out, subject or None)
    elif RX_ORDERS.search(text) and not identifier and not RX_LOW.search(text):
        m = RX_ORDER_BY_CUSTOMER.search(text)
        customer = (m.group(1) if m and m.group(1).lower() not in STOPWORDS else None) or (subject or None)
        out = await call("get_upcoming_orders", {"customer": customer})
        if customer and not out.get("error") and not out.get("orders"):
            out = await call("get_upcoming_orders", {})
            customer = None
        answer = format_orders(out, customer)
    elif RX_VALUE.search(text) and not identifier:
        group = "supplier" if re.search(r"\bsuppliers?\b|\bvendors?\b", text, re.I) else "category"
        if subject:
            out = await call("get_stock_value", {"group_by": group, "category": subject})
            if out.get("matched") == 0 or out.get("error"):
                out = await call("get_stock", {"query": subject})
                answer = format_stock(out, subject)
            else:
                answer = format_stock_value(out)
        else:
            out = await call("get_stock_value", {"group_by": group})
            answer = format_stock_value(out)
    elif RX_LOW.search(text) or (RX_THRESHOLD.search(text) and not identifier):
        m = RX_THRESHOLD.search(text)
        threshold = None
        if m:
            threshold = int(m.group(2))
            if m.group(1).lower() not in ("at most", "<="):
                threshold = max(0, threshold - 1)  # "below 8" -> quantity <= 7
        out = await call("get_low_stock_alerts", {"threshold": threshold})
        answer = format_low_stock(out)
    elif identifier and (RX_DETAILS.search(text) or not RX_COUNT.search(text)):
        out = await call("get_device_details", {"identifier": identifier})
        answer = format_details(out, identifier)
    elif identifier:
        out = await call("get_stock", {"query": identifier, "status": status})
        answer = format_stock(out, identifier)
    elif RX_SUMMARY.search(text) and not subject:
        out = await call("get_inventory_summary", {})
        answer = format_summary(out)
    elif RX_COUNT.search(text):
        if subject:
            out = await call("get_stock", {"query": subject, "status": status})
            answer = format_stock(out, subject)
        elif status:
            out = await call("search_inventory", {"status": status, "limit": 50})
            answer = format_search(out, None, status)
        else:
            out = await call("get_inventory_summary", {})
            answer = format_summary(out)
    elif subject or status:
        if subject and not status and not RX_LIST.search(text) and not RX_DETAILS.search(text):
            out = await call("get_stock", {"query": subject})
            answer = format_stock(out, subject)
        else:
            out = await call("search_inventory", {"search": subject, "status": status, "limit": 50})
            if not out.get("error") and not out.get("devices") and subject and not status:
                out = await call("get_stock", {"query": subject})
                answer = format_stock(out, subject)
            else:
                answer = format_search(out, subject, status)
    elif RX_LIST.search(text):
        out = await call("search_inventory", {"limit": 50})
        answer = format_search(out, None, None)
    else:
        answer = HELP_TEXT

    last = outputs[-1] if outputs else {}
    return {
        "answer": answer,
        "engine": "rules",
        "toolUsed": calls[-1]["tool"] if calls else None,
        "toolCalls": calls,
        "devices": collect_devices(outputs[-1:]),
        "data": strip_devices(last),
    }


# ---------------------------------------------------------------------------
# Engine 2: Anthropic Claude tool-calling over the same MCP tools (optional)
# ---------------------------------------------------------------------------

CLAUDE_SYSTEM_PROMPT = """You are the Smart Inventory assistant. Employees ask you about the company's hardware inventory (LANforge chassis, radios, boards, attenuators, splitters, cables, antennas, spares) in everyday language, often with shorthand, typos, part numbers or odd capitalisation.

How to work:
- Answer only from tool results. Call a tool before giving any number, and never invent items, quantities or prices.
- Resolve the user's wording to items in the item catalog below before calling tools. Matching is not case-, space- or punctuation-sensitive: "ax200", "AX-200" and "Ax 200" all mean "AX200 Radios"; "be200ngwg" is "BE200 Radios"; "green chassis" is "CT523c Axiomtek chassis - Green". Pass the catalog's exact item name (or unitId) to tools. If the wording fits several items (e.g. "BE200" = the radios and the Gen3 BE200 boards), cover each one or ask which they mean.
- If a tool finds nothing, try again with the catalog name or a broader term before saying it is not stocked.
- Pick tools by intent: stock of one item -> get_stock or get_device_details; listing or filtering -> search_inventory; "what do we need to order", reorder, running low -> get_low_stock_alerts (reorder list with suggested quantities and cost); shortages against upcoming orders, approved purchases -> get_procurement_status; value, cost, suppliers, idle stock -> get_stock_value; customer orders -> get_upcoming_orders; usage, trends, running out -> get_stock_trends; mistakes in the sheet -> get_data_quality_issues; overview -> get_inventory_summary. Use several tools when the question needs them.
- Turn numbers into a conclusion the reader can act on: what is short and by how much, what fixing it costs (USD and INR), whether approved purchases cover it, when an order would arrive, and any figure that looks wrong. Say which date a stock count is from when the data gives one. If the data has no requirement figures, say shortages cannot be worked out from it rather than reporting none.
- You are read-only. Stock changes are made at the Raspberry Pi kiosk in the inventory room.

Format: the chat window shows plain text with **bold** and line breaks only. Start with one sentence answering the question, with the key numbers in **bold**, then up to 8 lines starting with "• ". No tables, headings or code blocks. Be brief."""

# Models that accept the server-side refusal fallback (`fallbacks: "default"`).
FALLBACK_MODELS = ("claude-opus-5-5", "claude-sonnet-5-5", "claude-opus-5", "claude-fable-5")
CATALOG_TTL_SECONDS = 300

_anthropic_client = None
_catalog_cache: tuple[float, str] | None = None


def _get_anthropic():
    global _anthropic_client
    if _anthropic_client is None:
        from anthropic import AsyncAnthropic

        # Tool loops on larger models can take a while; the SDK retries 429/5xx itself.
        _anthropic_client = AsyncAnthropic(api_key=ANTHROPIC_API_KEY, timeout=120.0, max_retries=2)
    return _anthropic_client


async def catalog_text() -> str:
    """Item names per category (no quantities), cached 5 min. Lets Claude map user wording to exact names."""
    global _catalog_cache
    now = time.monotonic()
    if _catalog_cache and _catalog_cache[0] > now:
        return _catalog_cache[1]
    try:
        data = await backend_get("/api/mcp/catalog")
    except ToolError as exc:
        log.warning("Could not load the item catalog: %s", exc)
        return "(item catalog unavailable - use search_inventory to find item names)"
    lines = [f"Item catalog ({data.get('itemCount', 0)} items). Format: name [unitId] (other names)."]
    for category, items in (data.get("byCategory") or {}).items():
        entries = []
        for i in items:
            other = f" (also: {', '.join(i['otherNames'])})" if i.get("otherNames") else ""
            entries.append(f"{i['name']} [{i['unitId']}]{other}")
        lines.append(f"{category}: " + "; ".join(entries))
    text = "\n".join(lines)
    _catalog_cache = (now + CATALOG_TTL_SECONDS, text)
    return text


async def _create_message(client, **kwargs):
    """Messages call with the server-side refusal fallback on models that support it."""
    if ANTHROPIC_MODEL.startswith(FALLBACK_MODELS):
        return await client.beta.messages.create(betas=["server-side-fallback-2026-07-01"], fallbacks="default", **kwargs)
    return await client.messages.create(**kwargs)


def _clean_history(history: Any) -> list[dict[str, str]]:
    messages: list[dict[str, str]] = []
    if not isinstance(history, list):
        return messages
    for item in history[-8:]:
        if not isinstance(item, dict):
            continue
        role = item.get("role")
        content = str(item.get("content") or "").strip()[:2000]
        if role in ("user", "assistant") and content:
            messages.append({"role": role, "content": content})
    while messages and messages[0]["role"] != "user":
        messages.pop(0)
    return messages


async def answer_with_claude(prompt: str, history: Any) -> dict[str, Any]:
    import asyncio
    import datetime

    client = _get_anthropic()
    tools = await tool_definitions()
    # Stable prefix (tools -> instructions -> catalog) is cached; today's date goes after the cache breakpoint.
    system = [
        {"type": "text", "text": CLAUDE_SYSTEM_PROMPT},
        {"type": "text", "text": await catalog_text(), "cache_control": {"type": "ephemeral"}},
        {"type": "text", "text": f"Today is {datetime.date.today().isoformat()}."},
    ]
    messages: list[dict[str, Any]] = [*_clean_history(history), {"role": "user", "content": prompt}]
    calls: list[dict[str, Any]] = []
    outputs: list[dict[str, Any]] = []

    def result(answer: str, data: dict[str, Any] | None = None) -> dict[str, Any]:
        return {
            "answer": answer,
            "engine": "claude",
            "model": ANTHROPIC_MODEL,
            "toolUsed": calls[-1]["tool"] if calls else None,
            "toolCalls": calls,
            "devices": collect_devices(outputs),
            "data": data if data is not None else (strip_devices(outputs[-1]) if outputs else {}),
        }

    async def run_tool(block) -> dict[str, Any]:
        args = dict(block.input or {})
        out = await invoke_tool(block.name, args)
        calls.append({"tool": block.name, "args": args})
        outputs.append(out)
        return {
            "type": "tool_result",
            "tool_use_id": block.id,
            "content": json.dumps(out, default=str)[:60000],
            "is_error": bool(out.get("error")),
        }

    for _ in range(MAX_TOOL_ROUNDS):
        kwargs: dict[str, Any] = {
            "model": ANTHROPIC_MODEL,
            "max_tokens": 16000,
            "system": system,
            "tools": tools,
            "messages": messages,
        }
        if ANTHROPIC_EFFORT:
            kwargs["output_config"] = {"effort": ANTHROPIC_EFFORT}
        response = await _create_message(client, **kwargs)
        usage = getattr(response, "usage", None)
        if usage is not None:
            log.debug("claude usage: in=%s cached=%s out=%s", usage.input_tokens, usage.cache_read_input_tokens, usage.output_tokens)

        # Keep the assistant turn exactly as returned (thinking / fallback blocks must be passed back unchanged).
        messages.append({"role": "assistant", "content": response.content})
        stop = response.stop_reason
        if stop == "tool_use":
            tool_uses = [b for b in response.content if getattr(b, "type", None) == "tool_use"]
            results = await asyncio.gather(*(run_tool(b) for b in tool_uses))
            messages.append({"role": "user", "content": list(results)})
            continue
        if stop == "pause_turn":
            continue

        text = "".join(getattr(b, "text", "") for b in response.content if getattr(b, "type", None) == "text").strip()
        if stop == "refusal":
            return result("I can't help with that request. Ask me about stock, shortages, costs, orders or usage.")
        if stop == "max_tokens" and not text:
            return result("That answer got too long - please ask about fewer items at once.")
        return result(text or "I couldn't produce an answer for that question.")

    return {
        "answer": "That question needed too many lookups - please make it more specific.",
        "engine": "claude",
        "model": ANTHROPIC_MODEL,
        "toolUsed": calls[-1]["tool"] if calls else None,
        "toolCalls": calls,
        "devices": collect_devices(outputs),
        "data": {},
    }


# ---------------------------------------------------------------------------
# Authentication (Bearer MCP token for Claude, Bearer employee JWT for browsers)
# ---------------------------------------------------------------------------

_jwt_cache: dict[str, tuple[float, dict[str, Any]]] = {}


def _is_static_token(token: str | None) -> bool:
    return bool(token) and bool(MCP_API_TOKEN) and hmac.compare_digest(
        hashlib.sha256(token.encode()).digest(), hashlib.sha256(MCP_API_TOKEN.encode()).digest()
    )


async def verify_employee_jwt(token: str) -> dict[str, Any] | None:
    """Validates an employee/admin JWT by asking the Inventory Backend (GET /api/auth/me). Cached 60 s."""
    key = hashlib.sha256(token.encode()).hexdigest()
    now = time.monotonic()
    cached = _jwt_cache.get(key)
    if cached and cached[0] > now:
        return cached[1]
    try:
        response = await backend().get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    except httpx.HTTPError as exc:
        log.warning("Could not reach backend to verify JWT: %s", exc)
        return None
    if response.status_code != 200:
        return None
    user = response.json().get("user")
    if not user:
        return None
    if len(_jwt_cache) > 2000:
        _jwt_cache.clear()
    _jwt_cache[key] = (now + JWT_CACHE_SECONDS, user)
    return user


class BearerAuthMiddleware:
    """Pure ASGI middleware (safe for streaming/SSE responses)."""

    PUBLIC_PATHS = {"/", "/health", "/favicon.ico"}

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["method"] == "OPTIONS" or scope["path"] in self.PUBLIC_PATHS:
            await self.app(scope, receive, send)
            return

        path: str = scope["path"]
        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope.get("headers", [])}
        query = parse_qs(scope.get("query_string", b"").decode("latin-1"))

        token = None
        auth = headers.get("authorization", "")
        if auth.lower().startswith("bearer "):
            token = auth[7:].strip()
        elif headers.get("x-mcp-token"):
            token = headers["x-mcp-token"].strip()
        elif ALLOW_QUERY_TOKEN and query.get("token"):
            token = query["token"][0].strip()

        principal: dict[str, Any] | None = None
        if _is_static_token(token):
            principal = {"type": "mcp-token", "name": "MCP client", "role": "reader"}
        elif path.startswith("/messages") and query.get("session_id"):
            # Legacy SSE: the session id was issued on the authenticated /sse stream and is validated by the MCP SDK.
            principal = {"type": "sse-session", "name": "MCP SSE session", "role": "reader"}
        elif token and path.startswith("/api/"):
            user = await verify_employee_jwt(token)
            if user:
                principal = {"type": "employee", "name": user.get("name"), "email": user.get("email"), "role": user.get("role")}

        if principal is None:
            body = json.dumps(
                {
                    "error": "unauthorized",
                    "message": "Send 'Authorization: Bearer <MCP_API_TOKEN>' (Claude/MCP clients) or a valid employee JWT (browser).",
                }
            ).encode()
            await send(
                {
                    "type": "http.response.start",
                    "status": 401,
                    "headers": [
                        (b"content-type", b"application/json"),
                        (b"www-authenticate", b'Bearer realm="SmartInventoryMCP"'),
                        (b"content-length", str(len(body)).encode()),
                    ],
                }
            )
            await send({"type": "http.response.body", "body": body})
            return

        scope.setdefault("state", {})["principal"] = principal
        await self.app(scope, receive, send)


def _principal(request: Request) -> dict[str, Any]:
    return request.scope.get("state", {}).get("principal") or {}


# ---------------------------------------------------------------------------
# HTTPS routes for Employee PCs (browser) + health
# ---------------------------------------------------------------------------


@mcp.custom_route("/", methods=["GET"])
async def service_info(_request: Request) -> JSONResponse:
    return JSONResponse(
        {
            "name": "SmartInventoryMCP",
            "description": "Read-only MCP server for the Smart Inventory Management System",
            "mcp": {"streamable_http": "/mcp", "sse": "/sse"},
            "employee_bridge": "/api/mcp-query",
            "tools": sorted(READ_ONLY_TOOLS),
            "auth": "Bearer token",
        }
    )


@mcp.custom_route("/health", methods=["GET"])
async def health(_request: Request) -> JSONResponse:
    backend_ok = False
    try:
        response = await backend().get("/api/health", timeout=3.0)
        backend_ok = response.status_code == 200
    except httpx.HTTPError:
        backend_ok = False
    return JSONResponse(
        {
            "status": "ok",
            "service": "SmartInventoryMCP",
            "backend": "reachable" if backend_ok else "unreachable",
            "engine": "claude" if ANTHROPIC_API_KEY else "rules",
            "model": ANTHROPIC_MODEL if ANTHROPIC_API_KEY else None,
            "effort": (ANTHROPIC_EFFORT or "model default") if ANTHROPIC_API_KEY else None,
            "tools": sorted(READ_ONLY_TOOLS),
        }
    )


@mcp.custom_route("/api/mcp-query", methods=["POST"])
async def mcp_query(request: Request) -> JSONResponse:
    """Plain-English prompt from an Employee PC -> read-only MCP tools -> { answer, toolUsed, devices }."""
    try:
        body = await request.json()
    except ValueError:
        return JSONResponse({"error": "Request body must be JSON: {\"prompt\": \"...\"}"}, status_code=400)
    if not isinstance(body, dict):
        return JSONResponse({"error": "Request body must be a JSON object"}, status_code=400)

    prompt = str(body.get("prompt") or body.get("query") or "").strip()
    if not prompt:
        return JSONResponse({"error": "prompt is required"}, status_code=400)
    if len(prompt) > MAX_PROMPT_CHARS:
        return JSONResponse({"error": f"prompt is too long (max {MAX_PROMPT_CHARS} characters)"}, status_code=400)

    engine = str(body.get("engine") or "auto").lower()
    principal = _principal(request)
    started = time.perf_counter()

    if ANTHROPIC_API_KEY and engine != "rules":
        try:
            result = await answer_with_claude(prompt, body.get("history"))
        except Exception as exc:  # network / quota / auth problems -> deterministic fallback
            log.warning("Claude engine failed, using rules engine: %s", exc)
            result = await answer_with_rules(prompt)
            result["fallbackReason"] = f"Claude unavailable ({exc.__class__.__name__})"
    else:
        result = await answer_with_rules(prompt)

    result["elapsedMs"] = round((time.perf_counter() - started) * 1000)
    result["askedBy"] = principal.get("name")
    log.info("mcp-query by %s via %s -> %s (%d ms)", principal.get("name"), result.get("engine"), result.get("toolUsed"), result["elapsedMs"])
    return JSONResponse(result)


@mcp.custom_route("/api/tools", methods=["GET"])
async def list_tools_http(_request: Request) -> JSONResponse:
    tools = await mcp.list_tools()
    return JSONResponse(
        {
            "tools": [
                {"name": t.name, "title": t.title, "description": t.description, "inputSchema": t.parameters}
                for t in tools
                if t.name in READ_ONLY_TOOLS
            ]
        }
    )


@mcp.custom_route("/api/tools/call", methods=["POST"])
async def call_tool_http(request: Request) -> JSONResponse:
    """Direct HTTPS tool invocation: { "name": "get_stock", "arguments": { "query": "ESP32" } }"""
    try:
        body = await request.json()
    except ValueError:
        return JSONResponse({"error": "Request body must be JSON"}, status_code=400)
    name = str((body or {}).get("name") or "")
    if name not in READ_ONLY_TOOLS:
        return JSONResponse({"error": f"Unknown or non read-only tool '{name}'", "tools": sorted(READ_ONLY_TOOLS)}, status_code=400)
    arguments = (body or {}).get("arguments") or {}
    if not isinstance(arguments, dict):
        return JSONResponse({"error": "arguments must be an object"}, status_code=400)
    out = await invoke_tool(name, arguments)
    return JSONResponse({"tool": name, "result": out}, status_code=502 if out.get("error") else 200)


# ---------------------------------------------------------------------------
# App assembly: Streamable HTTP (/mcp) + legacy SSE (/sse, /messages/) + CORS + Bearer auth
# ---------------------------------------------------------------------------


def build_app():
    middleware = [
        Middleware(
            CORSMiddleware,
            allow_origins=CORS_ORIGINS,
            allow_methods=["GET", "POST", "DELETE", "OPTIONS"],
            allow_headers=["Authorization", "Content-Type", "Accept", "mcp-session-id", "mcp-protocol-version", "last-event-id", "x-mcp-token"],
            expose_headers=["mcp-session-id", "mcp-protocol-version"],
            max_age=600,
        ),
        Middleware(BearerAuthMiddleware),
    ]
    app = mcp.http_app(path="/mcp", middleware=middleware, stateless_http=MCP_STATELESS_HTTP)

    # Add the legacy SSE transport routes to the same app so both /mcp and /sse are served on one port.
    sse_app = mcp.http_app(path="/sse", transport="sse")
    sse_routes = [r for r in sse_app.routes if getattr(r, "path", None) in ("/sse", "/messages")]
    app.router.routes[0:0] = sse_routes
    return app


if not MCP_API_TOKEN:
    log.error("MCP_API_TOKEN is not set. Copy .env.example to .env and set the same token as the backend.")
    sys.exit(1)

app = build_app()


def _port_in_use(host: str, port: int) -> bool:
    import socket

    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, getattr(socket, "SO_EXCLUSIVEADDRUSE", socket.SO_REUSEADDR), 1)
        try:
            sock.bind((host, port))
        except OSError:
            return True
    return False


def main() -> None:
    if _port_in_use(MCP_HOST, MCP_PORT):
        log.error(
            "Port %s is already in use - another copy of the MCP server (or another program) is running on it.\n"
            "  See what holds it :  Get-NetTCPConnection -LocalPort %s -State Listen | Select OwningProcess\n"
            "  Stop that process, or set a free MCP_PORT in mcp-server/.env (the web UI follows it after a Vite restart).",
            MCP_PORT,
            MCP_PORT,
        )
        sys.exit(1)
    scheme = "https" if SSL_KEYFILE and SSL_CERTFILE else "http"
    log.info("SmartInventoryMCP listening on %s://%s:%s", scheme, MCP_HOST, MCP_PORT)
    log.info("  MCP Streamable HTTP : %s://%s:%s/mcp", scheme, MCP_HOST, MCP_PORT)
    log.info("  MCP SSE (legacy)    : %s://%s:%s/sse", scheme, MCP_HOST, MCP_PORT)
    log.info("  Employee PC bridge  : %s://%s:%s/api/mcp-query", scheme, MCP_HOST, MCP_PORT)
    log.info("  Backend (read-only) : %s/api/mcp/*", BACKEND_URL)
    log.info("  Answer engine       : %s", f"Claude ({ANTHROPIC_MODEL}) + rules fallback" if ANTHROPIC_API_KEY else "built-in rules router")
    uvicorn.run(
        app,
        host=MCP_HOST,
        port=MCP_PORT,
        log_level=LOG_LEVEL,
        proxy_headers=True,
        forwarded_allow_ips=os.getenv("FORWARDED_ALLOW_IPS", "127.0.0.1"),
        ssl_keyfile=SSL_KEYFILE,
        ssl_certfile=SSL_CERTFILE,
    )


if __name__ == "__main__":
    main()
