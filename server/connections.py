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
import re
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
_sessions: dict[str, dict] = {}  # toolkit -> {"url", "headers", "at"}
_tools_cache: dict | None = None  # {"tools", "unavailable", "at"}
# Composio's preload "all" is capped at 1000 tools; bigger toolkits (GitHub) fall back to the
# toolkit's "important" tools.
_PRELOAD_FALLBACK_LIMIT = 100
_fallback_preload: dict[str, list[str]] = {}  # toolkit -> its important tools, once "all" failed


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
    global _tools_cache
    _sessions.clear()
    _fallback_preload.clear()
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

async def _important_tools(toolkit: str) -> list[str]:
    """Composio's curated "important" tools for a toolkit (its most-used actions)."""
    key = _require_key()
    async with _client(key) as client:
        response = await client.get("/api/v3/tools", params={
            "toolkit_slug": toolkit, "important": "true", "limit": _PRELOAD_FALLBACK_LIMIT})
    if response.status_code != 200:
        raise _fail(response, f"list {toolkit} tools")
    return [str(item["slug"]) for item in response.json().get("items", []) if item.get("slug")]


async def _mcp_session(toolkit: str, preload: list[str] | str | None = None) -> dict:
    """A cached tool-router session for one connected toolkit: {url, headers}. One session per
    app, so one app's failure (or size) never takes the others down."""
    now = time.monotonic()
    cached = _sessions.get(toolkit)
    if cached and now - cached["at"] < _SESSION_TTL:
        return cached
    if preload is None:
        preload = _fallback_preload.get(toolkit, "all")
    key = _require_key()
    async with _client(key) as client:
        response = await client.post("/api/v3.1/tool_router/session", json={
            "user_id": user_id(),
            "toolkits": {"enable": [toolkit]},
            "manage_connections": {"enable": False},
            "workbench": {"enable": False},
            "preload": {"tools": preload},
            "search": {"enable": False},
            "execute": {"enable_multi_execute": False},
        })
    if response.status_code not in (200, 201):
        raise _fail(response, "open the app tools session")
    mcp = response.json().get("mcp") or {}
    if not str(mcp.get("url", "")).startswith("https://"):
        raise ConnectionError_("Composio returned no MCP endpoint.")
    session = {"url": mcp["url"], "headers": {"x-api-key": key, **(mcp.get("headers") or {})},
               "at": now}
    _sessions[toolkit] = session
    return session


def _root_cause(error: BaseException) -> BaseException:
    while getattr(error, "exceptions", None):
        error = error.exceptions[0]
    return error


async def _with_mcp(work, toolkit: str, preload: list[str] | None = None):
    """Run `work(session)` against a live MCP client session for one toolkit. Transport and
    protocol failures surface as ConnectionError_ with the underlying reason."""
    from mcp import ClientSession
    from mcp.client.streamable_http import streamable_http_client
    from mcp.shared._httpx_utils import create_mcp_http_client

    endpoint = await _mcp_session(toolkit, preload)
    try:
        async with create_mcp_http_client(headers=endpoint["headers"]) as http:
            async with streamable_http_client(endpoint["url"], http_client=http) as (read, write):
                async with ClientSession(read, write) as session:
                    await session.initialize()
                    return await work(session)
    except ConnectionError_:
        raise
    except Exception as error:  # noqa: BLE001 - MCP raises ExceptionGroups of transport errors
        _sessions.pop(toolkit, None)
        cause = _root_cause(error)
        if isinstance(cause, ConnectionError_):
            raise cause from error
        raise ConnectionError_(f"{toolkit.title()} tools are unavailable right now "
                               f"({str(cause)[:160] or type(cause).__name__}).") from error


def _read_only(tool) -> bool:
    hints = getattr(tool, "annotations", None)
    return bool(hints and getattr(hints, "read_only_hint", None) is True)


async def _list_tools(session) -> list:
    from mcp import types as mcp_types
    tools, cursor = [], None
    while True:
        page = await session.list_tools(params=mcp_types.PaginatedRequestParams(cursor=cursor)
                                        if cursor else None)
        tools.extend(page.tools)
        cursor = getattr(page, "next_cursor", None)
        if not cursor:
            return tools


async def _toolkit_tools(toolkit: str) -> list[dict]:
    try:
        tools = await _with_mcp(_list_tools, toolkit)
    except ConnectionError_:
        # Over Composio's preload cap (or a flaky listing): load the toolkit's important tools.
        important = await _important_tools(toolkit)
        if not important:
            raise
        _sessions.pop(toolkit, None)
        try:
            tools = await _with_mcp(_list_tools, toolkit, important)
        except ConnectionError_ as error:
            # Composio's catalog can list slugs its sessions reject: drop the ones it names.
            match = re.search(r"Invalid preload tool slugs: ([A-Z0-9_, ]+)", str(error))
            if not match:
                raise
            rejected = {slug.strip() for slug in match.group(1).split(",")}
            important = [slug for slug in important if slug not in rejected]
            if not important:
                raise
            _sessions.pop(toolkit, None)
            tools = await _with_mcp(_list_tools, toolkit, important)
        _fallback_preload[toolkit] = important
    return [{"name": t.name, "description": (t.description or "")[:400], "toolkit": toolkit,
             "input_schema": getattr(t, "input_schema", None) or {}, "read_only": _read_only(t)}
            for t in tools]


async def read_tools(refresh: bool = False, include_writes: bool = False) -> list[dict]:
    """Tools of the connected apps: [{name, description, toolkit, input_schema, read_only}].
    Only read-only ones unless include_writes. An app whose tools cannot be loaded is left out
    and named in unavailable_apps()."""
    global _tools_cache
    now = time.monotonic()
    if refresh or not _tools_cache or now - _tools_cache["at"] >= _SESSION_TTL:
        toolkits = sorted({a["toolkit"] for a in await active_accounts()})
        if not toolkits:
            raise ConnectionError_("No apps are connected.")
        results = await asyncio.gather(*(_toolkit_tools(t) for t in toolkits), return_exceptions=True)
        out: list[dict] = []
        unavailable: dict[str, str] = {}
        for toolkit, result in zip(toolkits, results):
            if isinstance(result, BaseException):
                unavailable[toolkit] = str(result)[:300] if isinstance(result, ConnectionError_) \
                    else f"{toolkit.title()} tools could not be loaded."
            else:
                out.extend(result)
        if not out and unavailable:
            raise ConnectionError_(" ".join(unavailable.values())[:300])
        # A listing with a failed app expires after 30 s, so that app is retried soon.
        expires_in = _SESSION_TTL if not unavailable else 30
        _tools_cache = {"tools": out, "unavailable": unavailable, "at": now - _SESSION_TTL + expires_in}
    cached = _tools_cache["tools"]
    return cached if include_writes else [t for t in cached if t.get("read_only")]


def unavailable_apps() -> dict[str, str]:
    """Apps whose tools failed to load in the last listing: {toolkit: reason}."""
    return dict((_tools_cache or {}).get("unavailable") or {})


async def run_read_tool(name: str, arguments: dict) -> dict:
    """Call one read-only tool; refuses any tool not marked read-only by the server."""
    return await run_tool(name, arguments, allow_write=False)


async def run_tool(name: str, arguments: dict, allow_write: bool) -> dict:
    """Call one app tool. Tools the server does not mark read-only need allow_write, which the
    agent sets only after the user approved this exact call."""
    tools = {t["name"]: t for t in await read_tools(include_writes=True)}
    tool = tools.get(name)
    if tool is None:
        raise ConnectionError_(f"{name} is not an available app tool.")
    if not tool["read_only"] and not allow_write:
        raise ConnectionError_(f"{name} is not a read-only app tool: changing data needs your approval.")

    async def call(session):
        return await asyncio.wait_for(session.call_tool(name, arguments=arguments), timeout=45)

    toolkit = tool.get("toolkit") or name.split("_")[0].lower()
    result = await _with_mcp(call, toolkit)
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
