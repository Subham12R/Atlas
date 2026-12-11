"""OpenRouter adapter -- OpenRouter exposes an OpenAI-compatible API, so this
just points the OpenAI SDK client at OpenRouter's base URL instead of
reimplementing a client.
"""
from __future__ import annotations

from reasoning import openrouter_reasoning

from tool_support import openrouter_tool_calls

from .openai_adapter import OpenAIAdapter
from .base import AdapterCapabilities

BASE_URL = "https://openrouter.ai/api/v1"
DEFAULT_MODEL = "openai/gpt-4o"


class OpenRouterAdapter(OpenAIAdapter):
    name = "openrouter"
    @property
    def capabilities(self) -> AdapterCapabilities:  # type: ignore[override]
        """Tool support varies per routed model: OpenRouter's model list says which."""
        on = openrouter_tool_calls(self.model)
        return AdapterCapabilities(tool_calls=on, streamed_arguments=on)

    def __init__(self, api_key: str, model: str | None = None, debug: bool = False):
        super().__init__(api_key, model or DEFAULT_MODEL, base_url=BASE_URL, debug=debug)

    def _reasoning_kwargs(self) -> dict:
        # OpenRouter normalizes one `reasoning` object across the models it routes to.
        reasoning = openrouter_reasoning(self.reasoning)
        return {'extra_body': {'reasoning': reasoning}} if reasoning else {}
