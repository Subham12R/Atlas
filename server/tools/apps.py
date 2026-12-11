"""The user's connected apps (Gmail, Calendar, Notion...) via Composio MCP: reads, and writes
that run only after the user approves each call."""
from __future__ import annotations

import json

from pydantic import BaseModel, Field

import connections

from .contracts import ToolContext, ToolResult

MAX_RESULT_CHARS = 24_000


class AppToolsInput(BaseModel):
    app: str | None = Field(default=None, max_length=40,
                            description='Only list tools of this app, e.g. "gmail" or "notion"')


class AppReadInput(BaseModel):
    tool: str = Field(min_length=3, max_length=120, description='A tool name from app_tools')
    arguments: dict = Field(default_factory=dict, description="Arguments matching that tool's input schema")


class AppWriteInput(BaseModel):
    tool: str = Field(min_length=3, max_length=120, description='A tool name from app_tools with writes: true')
    arguments: dict = Field(default_factory=dict, description="Arguments matching that tool's input schema")
    summary: str = Field(min_length=3, max_length=300,
                         description='One plain sentence for the user saying exactly what this will do, '
                                     'e.g. "Send an email to dana@example.com titled Q3 plan"')


async def app_tools(context: ToolContext, params: AppToolsInput) -> ToolResult:
    writes = context is not None and 'app_write' in context.allowed_tools
    try:
        tools = await connections.read_tools(include_writes=writes)
    except connections.ConnectionError_ as e:
        return ToolResult(summary=str(e)[:300], data={'tools': []})
    if params.app:
        prefix = params.app.replace('_', '').replace(' ', '').upper()
        tools = [t for t in tools if t['name'].replace('_', '').upper().startswith(prefix)]
    listed = [{'name': t['name'], 'description': t['description'][:240],
               'parameters': sorted((t['input_schema'].get('properties') or {}).keys())[:12],
               'required': (t['input_schema'].get('required') or [])[:8],
               **({'writes': True} if not t.get('read_only', True) else {})} for t in tools[:80]]
    kind = 'app tools (writes need app_write and the user\'s approval)' if writes else 'read-only app tools'
    missing = connections.unavailable_apps()
    note = f"; not loaded: {', '.join(missing)}" if missing else ''
    return ToolResult(summary=f'{len(listed)} {kind} available{note}'[:300],
                      data={'tools': listed, **({'unavailable_apps': missing} if missing else {})})


async def app_read(context: ToolContext, params: AppReadInput) -> ToolResult:
    try:
        result = await connections.run_read_tool(params.tool, params.arguments)
    except connections.ConnectionError_ as e:
        return ToolResult(summary=str(e)[:300], data={})
    text = json.dumps(result, default=str, ensure_ascii=False)
    truncated = len(text) > MAX_RESULT_CHARS
    return ToolResult(summary=f'{params.tool} returned data' + (' (truncated)' if truncated else ''),
                      data={'result': text[:MAX_RESULT_CHARS], 'truncated': truncated})


async def app_write(context: ToolContext, params: AppWriteInput) -> ToolResult:
    """Runs only after the user approved this exact call (the registry checks approved_calls)."""
    try:
        result = await connections.run_tool(params.tool, params.arguments, allow_write=True)
    except connections.ConnectionError_ as e:
        return ToolResult(summary=str(e)[:300], data={})
    text = json.dumps(result, default=str, ensure_ascii=False)
    return ToolResult(summary=f'{params.tool} done', data={'result': text[:MAX_RESULT_CHARS]})
