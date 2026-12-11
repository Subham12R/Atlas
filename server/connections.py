"""
App connections through Composio: link a user's Gmail, Calendar, Slack, Notion... once, then
let agent runs read from them over Composio's MCP endpoint.

- The Composio API key lives in the credentials store (COMPOSIO_API_KEY), like provider keys.
- Each install gets one stable Composio user id, so connections survive restarts.
- Connecting returns Composio's hosted connect link; the app opens it in the browser and polls
  the connected account until it is ACTIVE.
- Agent runs reach connected apps through a Composio tool-router session's MCP server. Only
  tools that the server marks read-only are exposed: Atlas has no approval step for actions
  that send, post or delete, so it never runs them.
"""
from __future__ import annotations

import asyncio
import json
import time
import uuid

import httpx

import credentials_store

API = "https://backend.composio.dev"
KEY = "COMPOSIO_API_KEY"
USER_KEY = "COMPOSIO_USER_ID"

# Shown in the "Connect your tools" strip, in this order. Any other toolkit slug also works.
FEATURED = [
    {"slug": "gmail", "name": "Gmail"},
    {"slug": "googlecalendar", "name": "Google Calendar"},
    {"slug": "googledrive", "name": "Google Drive"},
    {"slug": "slack", "name": "Slack"},
    {"slug": "notion", "name": "Notion"},
    {"slug": "github", "name": "GitHub"},
    {"slug": "linear", "name": "Linear"},
    {"slug": "outlook", "name": "Outlook"},
]

_SESSION_TTL = 20 * 60
_session: dict | None = None  # {"key": (toolkits...), "url", "headers", "at"}
_tools_cache: dict | None = None  # {"key", "tools", "at"}


class ConnectionError_(RuntimeError):
    """A readable reason a Composio call failed."""


def api_key() -> str | None:
    return credentials_store.get_value(KEY)


def user_id() -> str:
    existing = credentials_store.get_value(USER_KEY)
    if existing:
        return existing
    created = f"atlas-{uuid.uuid4().hex[:16]}"
    credentials_store.set_many({USER_KEY: created})
    return created


def _client(key: str) -> httpx.AsyncClient:
    return httpx.AsyncClient(base_url=API, timeout=20,
                             headers={"x-api-key": key, "Content-Type": "application/json"})


def _require_key() -> str:
    key = api_key()
    if not key:
        raise ConnectionError_("Add a Composio API key first.")
    return key


def _clean_key(raw: str) -> str:
    return raw.strip().strip('"\'').strip()


def validate_key_format(raw: str) -> str:
    key = _clean_key(raw)
    if key.startswith("ck_"):
        raise ConnectionError_(
            "Composio rejected the API key: this is a Connect / Consumer key (ck_...). "
            "Atlas requires a Platform Project API key (starts with ak_) from platform.composio.dev → Project Settings → API Keys."
        )
    if key.startswith("uak_"):
        raise ConnectionError_(
            "Composio rejected the API key: this is a User API key (uak_...). "
            "Use a Project API key (starts with ak_) from platform.composio.dev → Project Settings → API Keys."
        )
    if key.startswith(("org_", "oak_")):
        raise ConnectionError_(
            "Composio rejected the API key: this is an Organization API key. "
            "Use a Project API key (starts with ak_) from platform.composio.dev → Project Settings → API Keys."
        )
    return key


def _fail(response: httpx.Response, action: str) -> ConnectionError_:
    message = None
    try:
        payload = response.json()
        if isinstance(payload, dict):
            err = payload.get("error")
            if isinstance(err, dict):
                message = err.get("message")
    except (ValueError, AttributeError):
        message = None
    if response.status_code == 401:
        if message:
            return ConnectionError_(
                f"Composio rejected the API key ({message}). "
                "Use a Project API key (starts with ak_) from Settings → Project Settings."[:300]
            )
        return ConnectionError_(
            "Composio rejected the API key. Make sure you are using a Project API key "
            "(starts with ak_) from Settings → Project Settings."
        )
    if response.status_code == 403:
        return ConnectionError_(
            f"Composio rejected the API key: permission denied "
            f"({message or 'missing connected_accounts access'}). "
            "Check the Project API key's permissions in Composio."[:300]
        )
    return ConnectionError_(f"Could not {action}: {message or response.reason_phrase}"[:300])


def clear_cache() -> None:
    global _session, _tools_cache
    _session = None
    _tools_cache = None


async def active_accounts() -> list[dict]:
    """This install's ACTIVE connected accounts: [{id, toolkit}]."""
    key = _require_key()
    async with _client(key) as client:
        response = await client.get("/api/v3.1/connected_accounts", params={
            "user_ids": [user_id()], "statuses": ["ACTIVE"], "limit": 100})
    if response.status_code != 200:
        raise _fail(response, "list connections")
    out = []
    for item in response.json().get("items", []):
        toolkit = (item.get("toolkit") or {}).get("slug")
        if item.get("id") and toolkit:
            out.append({"id": item["id"], "toolkit": toolkit})
    return out


async def status() -> dict:
    if not api_key():
        return {"configured": False, "toolkits": [{**t, "connected": False} for t in FEATURED]}
    accounts = await active_accounts()
    connected = {a["toolkit"] for a in accounts}
    featured = [{**t, "connected": t["slug"] in connected} for t in FEATURED]
    extra = [{"slug": s, "name": s.title(), "connected": True}
             for s in sorted(connected - {t["slug"] for t in FEATURED})]
    return {"configured": True, "toolkits": featured + extra}


async def connect_link(toolkit: str) -> dict:
    """Start connecting a toolkit; returns Composio's connect link to open in the browser."""
    key = _require_key()
    async with _client(key) as client:
        session = await client.post("/api/v3.1/tool_router/session", json={"user_id": user_id()})
        if session.status_code not in (200, 201):
            raise _fail(session, "start a connection")
        link = await client.post(f"/api/v3.1/tool_router/session/{session.json()['session_id']}/link",
                                 json={"toolkit": toolkit})
    if link.status_code not in (200, 201):
        raise _fail(link, f"connect {toolkit}")
    body = link.json()
    if not str(body.get("redirect_url", "")).startswith("https://"):
        raise ConnectionError_("Composio returned no connect link.")
    return {"redirect_url": body["redirect_url"], "connected_account_id": body.get("connected_account_id")}


async def account_status(account_id: str) -> str:
    key = _require_key()
    async with _client(key) as client:
        response = await client.get(f"/api/v3.1/connected_accounts/{account_id}")
    if response.status_code != 200:
        raise _fail(response, "check the connection")
    state = str(response.json().get("status", "UNKNOWN"))
    if state == "ACTIVE":
        clear_cache()
    return state


async def disconnect(toolkit: str) -> int:
    """Delete this install's connected accounts for a toolkit. Returns how many were removed."""
    key = _require_key()
    accounts = [a for a in await active_accounts() if a["toolkit"] == toolkit]
    async with _client(key) as client:
        for account in accounts:
            response = await client.delete(f"/api/v3.1/connected_accounts/{account['id']}")
            if response.status_code not in (200, 204):
                raise _fail(response, f"disconnect {toolkit}")
    clear_cache()
    return len(accounts)


# ---- Agent tools over Composio's MCP server ----

async def _mcp_session(toolkits: tuple[str, ...]) -> dict:
    """A cached tool-router session for the connected toolkits: {url, headers}."""
    global _session
    now = time.monotonic()
    if _session and _session["key"] == toolkits and now - _session["at"] < _SESSION_TTL:
        return _session
    key = _require_key()
    async with _client(key) as client:
        response = await client.post("/api/v3.1/tool_router/session", json={
            "user_id": user_id(),
            "toolkits": {"enable": list(toolkits)},
            "manage_connections": {"enable": False},
            "workbench": {"enable": False},
            "preload": {"tools": "all"},
            "search": {"enable": False},
            "execute": {"enable_multi_execute": False},
        })
    if response.status_code not in (200, 201):
        raise _fail(response, "open the app tools session")
    mcp = response.json().get("mcp") or {}
    if not str(mcp.get("url", "")).startswith("https://"):
        raise ConnectionError_("Composio returned no MCP endpoint.")
    _session = {"key": toolkits, "url": mcp["url"],
                "headers": {"x-api-key": key, **(mcp.get("headers") or {})}, "at": now}
    return _session


async def _with_mcp(work):
    """Run `work(session)` against a live MCP client session for the connected toolkits."""
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client
    from mcp.shared._httpx_utils import create_mcp_http_client

    toolkits = tuple(sorted({a["toolkit"] for a in await active_accounts()}))
    if not toolkits:
        raise ConnectionError_("No apps are connected.")
    endpoint = await _mcp_session(toolkits)
    async with create_mcp_http_client(headers=endpoint["headers"]) as http:
        async with streamable_http_client(endpoint["url"], http_client=http) as (read, write):
            async with ClientSession(read, write) as session:
                await session.initialize()
                return await work(session)


def _read_only(tool) -> bool:
    hints = getattr(tool, "annotations", None)
    return bool(hints and getattr(hints, "read_only_hint", None) is True)


async def read_tools(refresh: bool = False) -> list[dict]:
    """Read-only tools of the connected apps: [{name, description, input_schema}]."""
    global _tools_cache
    now = time.monotonic()
    if not refresh and _tools_cache and now - _tools_cache["at"] < _SESSION_TTL:
        return _tools_cache["tools"]

    async def collect(session):
        tools, cursor = [], None
        while True:
            from mcp import types as mcp_types
            page = await session.list_tools(params=mcp_types.PaginatedRequestParams(cursor=cursor)
                                            if cursor else None)
            tools.extend(page.tools)
            cursor = getattr(page, "next_cursor", None)
            if not cursor:
                return tools

    tools = await _with_mcp(collect)
    out = [{"name": t.name, "description": (t.description or "")[:400],
            "input_schema": getattr(t, "input_schema", None) or {}}
           for t in tools if _read_only(t)]
    _tools_cache = {"tools": out, "at": now}
    return out


async def run_read_tool(name: str, arguments: dict) -> dict:
    """Call one read-only tool; refuses any tool not marked read-only by the server."""
    allowed = {t["name"] for t in await read_tools()}
    if name not in allowed:
        raise ConnectionError_(f"{name} is not an available read-only app tool.")

    async def call(session):
        return await asyncio.wait_for(session.call_tool(name, arguments=arguments), timeout=45)

    result = await _with_mcp(call)
    if result.is_error:
        text = " ".join(getattr(block, "text", "") for block in result.content)[:300]
        raise ConnectionError_(text or f"{name} failed.")
    if result.structured_content is not None:
        return {"result": result.structured_content}
    text = "\n".join(getattr(block, "text", "") for block in result.content if getattr(block, "text", None))
    try:
        return {"result": json.loads(text)}
    except ValueError:
        return {"result": text}
