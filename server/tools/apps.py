"""Read-only access to the user's connected apps (Gmail, Calendar, Notion...) via Composio MCP."""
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


async def app_tools(context: ToolContext, params: AppToolsInput) -> ToolResult:
    try:
        tools = await connections.read_tools()
    except connections.ConnectionError_ as e:
        return ToolResult(summary=str(e)[:300], data={'tools': []})
    if params.app:
        prefix = params.app.replace('_', '').replace(' ', '').upper()
        tools = [t for t in tools if t['name'].replace('_', '').upper().startswith(prefix)]
    listed = [{'name': t['name'], 'description': t['description'][:240],
               'parameters': sorted((t['input_schema'].get('properties') or {}).keys())[:12],
               'required': (t['input_schema'].get('required') or [])[:8]} for t in tools[:60]]
    return ToolResult(summary=f'{len(listed)} read-only app tools available', data={'tools': listed})


async def app_read(context: ToolContext, params: AppReadInput) -> ToolResult:
    try:
        result = await connections.run_read_tool(params.tool, params.arguments)
    except connections.ConnectionError_ as e:
        return ToolResult(summary=str(e)[:300], data={})
    text = json.dumps(result, default=str, ensure_ascii=False)
    truncated = len(text) > MAX_RESULT_CHARS
    return ToolResult(summary=f'{params.tool} returned data' + (' (truncated)' if truncated else ''),
                      data={'result': text[:MAX_RESULT_CHARS], 'truncated': truncated})
