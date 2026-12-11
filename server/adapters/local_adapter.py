"""Local LLM adapter -- talks to any OpenAI-compatible local server (Ollama,
LM Studio, vLLM's OpenAI-compatible endpoint, ...). No API key required by
default since local servers are typically unauthenticated.
"""
from __future__ import annotations

from budget import local_max_tokens, local_num_ctx
from reasoning import local_effort

import model_hub
from tool_support import local_tool_calls

from .openai_adapter import OpenAIAdapter
from .base import AdapterCapabilities

DEFAULT_BASE_URL = "http://localhost:11434/v1"
DEFAULT_MODEL = "llama3.2"


class LocalAdapter(OpenAIAdapter):
    name = "local"

    @property
    def capabilities(self) -> AdapterCapabilities:  # type: ignore[override]
        """Tool calls only where the runtime says the loaded model supports them (Ollama's
        /api/show), or where the user opted in with LOCAL_TOOL_CALLS=1."""
        on = local_tool_calls(str(self._client.base_url), self.model)
        return AdapterCapabilities(tool_calls=on, streamed_arguments=on)

    def __init__(self, base_url: str | None = None, model: str | None = None,
                 api_key: str | None = None, debug: bool = False):
        super().__init__(api_key or "not-needed", model or DEFAULT_MODEL,
                         base_url=base_url or DEFAULT_BASE_URL, debug=debug)

    def _reasoning_kwargs(self) -> dict:
        # Non-thinking local models may reject this; OpenAIAdapter._create retries without it.
        effort = local_effort(self.reasoning)
        return {'reasoning_effort': effort} if effort else {}

    def _generation_kwargs(self) -> dict:
        # Bounded output and mild repetition control keep small models from looping. Ollama gets
        # its context size from OLLAMA_CONTEXT_LENGTH (set when Atlas starts it); the options
        # below also apply for Ollama servers that honor them. Other servers ignore extras.
        # Per-model settings from the model customiser override the defaults.
        custom = model_hub.settings_for(self.model)
        kwargs = {'max_tokens': custom.get('max_tokens', local_max_tokens()),
                  'temperature': custom.get('temperature', 0.4)}
        if 'top_p' in custom:
            kwargs['top_p'] = custom['top_p']
        if ':11434' in str(self._client.base_url):
            options = {'num_ctx': custom.get('num_ctx', local_num_ctx()),
                       'repeat_penalty': custom.get('repeat_penalty', 1.15)}
            if 'top_k' in custom:
                options['top_k'] = custom['top_k']
            kwargs['extra_body'] = {'options': options}
        return kwargs

    def chat_system(self) -> str | None:
        base = super().chat_system()
        extra = model_hub.settings_for(self.model).get('system_prompt')
        return '\n\n'.join(p for p in (base, extra) if p) or None
