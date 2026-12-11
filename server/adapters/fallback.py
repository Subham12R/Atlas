"""Model fallback: when the selected model is unavailable, answer with the next one in line.

`FallbackAdapter` wraps the user's chosen adapter plus an ordered list of alternates. A turn
goes to the chosen model first; only an error that another model could plausibly avoid
(rate limit, overload, timeout, a retired model, an empty reply) moves it to the next
candidate. Bad requests are never retried elsewhere: the prompt itself is the problem.

A streamed turn only falls back before any answer text has been sent, so a reply is never
spliced from two models. Every switch is reported (Reply.meta["fallback"] or a
{"fallback": ...} stream event) so the UI can say which model actually answered.
"""
from __future__ import annotations

import asyncio
import logging
import re
import time
from dataclasses import dataclass, field

from .base import AdapterCapabilities, BaseAdapter, ImageInput, Reply, TurnMessage

log = logging.getLogger(__name__)

# How long a candidate that was busy or rate-limited is skipped before it is tried again.
COOLDOWN_SECONDS = 30.0
_BUSY_TEXT = re.compile(r'UNAVAILABLE|RESOURCE_EXHAUSTED|overloaded|rate.?limit|high demand|'
                        r'capacity|try again later', re.I)
_EMPTY_TEXT = re.compile(r'returned no (?:text|usable response)', re.I)


def fallback_reason(error: BaseException) -> str | None:
    """Why another model might succeed where this one failed, or None if it would not."""
    if isinstance(error, asyncio.CancelledError):
        return None
    code = getattr(error, 'status_code', None)
    if not isinstance(code, int):
        code = getattr(error, 'code', None)  # google-genai APIError
    if isinstance(code, int) and not isinstance(code, bool):
        if code in (408, 409, 425, 429) or code >= 500:
            return 'unavailable'
        if code == 404:
            return 'model_not_found'
        if code in (401, 403):
            return 'auth'
        return None
    if isinstance(error, (TimeoutError, asyncio.TimeoutError, ConnectionError)):
        return 'unavailable'
    name = type(error).__name__
    if re.search(r'Timeout|Connection|Unavailable|Overloaded|RateLimit', name):
        return 'unavailable'
    text = str(error)
    if _BUSY_TEXT.search(text):
        return 'unavailable'
    if isinstance(error, ValueError) and _EMPTY_TEXT.search(text):
        return 'empty_reply'
    return None


@dataclass
class _Candidate:
    adapter: BaseAdapter
    provider: str
    model: str
    initialized: bool = False
    # Number of FallbackAdapter turns this adapter's own history already holds.
    synced: int = 0
    skip_until: float = 0.0
    disabled: bool = False
    errors: list[str] = field(default_factory=list)

    @property
    def label(self) -> str:
        return f'{self.provider}:{self.model}'


class FallbackAdapter(BaseAdapter):
    """Duck-types the wrapped primary adapter (name, model, capabilities, client...)."""

    def __init__(self, primary: BaseAdapter, fallbacks: list[BaseAdapter],
                 cooldown: float = COOLDOWN_SECONDS):
        self._candidates = [_Candidate(a, a.name, getattr(a, 'model', '') or '')
                            for a in [primary, *fallbacks]]
        self._turns: list[tuple[str, str]] = []
        self._reasoning: str | None = None
        self._system_prompt = getattr(primary, 'system_prompt', None)
        self._cooldown = cooldown
        # The model that answered the last turn (shown in replies and logs).
        self.last_used: str = self._candidates[0].label

    # ---- identity: callers see the model the user picked
    @property
    def primary(self) -> BaseAdapter:
        return self._candidates[0].adapter

    @property
    def name(self) -> str:  # type: ignore[override]
        return self.primary.name

    @property
    def model(self) -> str:
        return getattr(self.primary, 'model', '')

    @property
    def capabilities(self) -> AdapterCapabilities:  # type: ignore[override]
        return self.primary.capabilities

    @property
    def fallback_labels(self) -> list[str]:
        return [c.label for c in self._candidates[1:]]

    @property
    def reasoning(self) -> str | None:  # type: ignore[override]
        return self._reasoning

    @reasoning.setter
    def reasoning(self, level: str | None) -> None:
        self._reasoning = level
        for candidate in self._candidates:
            candidate.adapter.reasoning = level

    @property
    def system_prompt(self):
        return self._system_prompt

    @system_prompt.setter
    def system_prompt(self, value) -> None:
        self._system_prompt = value
        for candidate in self._candidates:
            candidate.adapter.system_prompt = value

    def __getattr__(self, attr):
        # Only reached for attributes this class lacks (e.g. `_client` for loopback checks).
        if attr.startswith('__') or attr == '_candidates':
            raise AttributeError(attr)
        return getattr(self._candidates[0].adapter, attr)

    # ---- lifecycle
    async def init(self) -> None:
        # The primary must come up (its errors are the user's to see); alternates start lazily.
        await self._candidates[0].adapter.init()
        self._candidates[0].initialized = True

    async def close(self) -> None:
        for candidate in self._candidates:
            if candidate.initialized or candidate is self._candidates[0]:
                try:
                    await candidate.adapter.close()
                except Exception:  # noqa: BLE001 -- closing must not hide the others
                    log.debug('closing %s failed', candidate.label, exc_info=True)

    async def new_chat(self) -> None:
        self._turns = []
        for candidate in self._candidates:
            await candidate.adapter.new_chat()
            candidate.synced = 0

    def set_history(self, turns: list[tuple[str, str]]) -> None:
        self._turns = list(turns)
        for candidate in self._candidates:
            candidate.adapter.set_history(self._turns)
            candidate.synced = len(self._turns)

    # ---- candidate selection
    def _available(self, tools: bool = False) -> list[_Candidate]:
        now = time.monotonic()
        out = [c for c in self._candidates if not c.disabled and c.skip_until <= now]
        if tools:
            out = [c for c in out if c.adapter.capabilities.tool_calls and (
                not c.adapter.capabilities.supported_models or
                c.model in c.adapter.capabilities.supported_models)]
        # Everything cooling down: still try the user's model rather than refuse the turn.
        return out or [self._candidates[0]]

    async def _ready(self, candidate: _Candidate, stateful: bool) -> None:
        if not candidate.initialized:
            await candidate.adapter.init()
            candidate.initialized = True
        if stateful and candidate.synced != len(self._turns):
            candidate.adapter.set_history(self._turns)
            candidate.synced = len(self._turns)

    def _failed(self, candidate: _Candidate, error: BaseException, reason: str) -> None:
        candidate.errors.append(reason)
        if reason in ('model_not_found', 'auth'):
            candidate.disabled = True  # will not start working later in this session
            if reason == 'auth':
                # Same key, same refusal: other models of this provider would fail too.
                for other in self._candidates:
                    if other.provider == candidate.provider:
                        other.disabled = True
        else:
            candidate.skip_until = time.monotonic() + self._cooldown
        log.warning('model %s failed (%s): %s', candidate.label, reason, str(error)[:200])

    def _record(self, candidate: _Candidate, user: str, assistant: str) -> None:
        self._turns = [*self._turns, ('user', user), ('assistant', assistant)]
        # The answering adapter appended the turn to its own history as it ran.
        candidate.synced = len(self._turns)
        self.last_used = candidate.label

    def _note(self, first: _Candidate, used: _Candidate, reasons: list[str]) -> dict | None:
        if used is first:
            return None
        return {'from': first.label, 'to': used.label, 'reason': reasons[-1] if reasons else 'unavailable'}

    # ---- chat
    async def send(self, prompt: str, images: list[ImageInput] | None = None) -> Reply:
        candidates = self._available()
        reasons: list[str] = []
        last_error: BaseException | None = None
        for candidate in candidates:
            if candidate.disabled and last_error is not None:
                continue  # ruled out by an earlier failure this turn (e.g. the provider's key)
            try:
                await self._ready(candidate, stateful=True)
                reply = await candidate.adapter.send(prompt, images)
            except Exception as error:
                reason = fallback_reason(error)
                if reason is None:
                    raise
                self._failed(candidate, error, reason)
                reasons.append(reason)
                last_error = error
                continue
            self._record(candidate, prompt, reply.text)
            note = self._note(candidates[0], candidate, reasons)
            if note:
                reply.meta = {**reply.meta, 'fallback': note}
            return reply
        raise last_error  # every candidate failed: report the last model's error

    async def send_stream(self, prompt: str, images: list[ImageInput] | None = None):
        candidates = self._available()
        reasons: list[str] = []
        last_error: BaseException | None = None
        for candidate in candidates:
            if candidate.disabled and last_error is not None:
                continue
            text: list[str] = []
            note = self._note(candidates[0], candidate, reasons)
            try:
                await self._ready(candidate, stateful=True)
                async for piece in candidate.adapter.send_stream(prompt, images):
                    if isinstance(piece, str):
                        if note and not text:
                            yield {'fallback': note}
                        text.append(piece)
                    yield piece
            except Exception as error:
                reason = fallback_reason(error)
                # Once answer text is out, switching models would splice two replies together.
                if reason is None or text:
                    raise
                self._failed(candidate, error, reason)
                reasons.append(reason)
                last_error = error
                continue
            self._record(candidate, prompt, ''.join(text))
            return
        raise last_error

    # ---- agent turns (stateless: the caller supplies every message)
    async def run_turn(self, messages: list[TurnMessage], tools: list[dict]):
        last_error: BaseException | None = None
        for candidate in self._available(tools=bool(tools)):
            if candidate.disabled and last_error is not None:
                continue
            try:
                await self._ready(candidate, stateful=False)
                turn = await candidate.adapter.run_turn(messages, tools)
            except Exception as error:
                reason = fallback_reason(error)
                if reason is None:
                    raise
                self._failed(candidate, error, reason)
                last_error = error
                continue
            self.last_used = candidate.label
            return turn
        raise last_error

    async def stream_turn(self, messages: list[TurnMessage], tools: list[dict]):
        last_error: BaseException | None = None
        for candidate in self._available(tools=bool(tools)):
            if candidate.disabled and last_error is not None:
                continue
            started = False
            try:
                await self._ready(candidate, stateful=False)
                async for event in candidate.adapter.stream_turn(messages, tools):
                    started = True
                    yield event
            except Exception as error:
                reason = fallback_reason(error)
                if reason is None or started:
                    raise
                self._failed(candidate, error, reason)
                last_error = error
                continue
            self.last_used = candidate.label
            return
        raise last_error
