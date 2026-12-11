"""Explicit mode policy; web evidence never becomes a user instruction."""
from __future__ import annotations

import asyncio
import json
import re
import time
import uuid
from typing import Callable

import connections
from prompts import evidence_system_prompt
from budget import char_budget, fit_history, fit_items, local_max_tokens, local_num_ctx
from adapters.base import AdapterTurn, ImageInput, TurnMessage
from tools.contracts import AgentTurnRequest, ToolContext, ToolRunBudget, reasoning_events
from tools.registry import ToolDenied, default_registry
from websearch import SearchUnavailable
from brain.scoring import grounding
from .query_rewrite import needs_rewrite, rewrite_query
from .research import (CITATION, DISAMBIGUATION, agent_timeout_seconds, document_sources,
                       memory_sources, missing_citation, needs_citation_review,
                       research_run, validate_citations)


DRAFT_FORMATS = {
    'research_brief': 'Use a research brief structure with question, findings, evidence, limitations, and conclusion.',
    'comparison': 'Use a comparison structure with criteria, a Markdown table, trade-offs, and a recommendation.',
    'decision_memo': 'Use a decision memo structure with decision, context, options, trade-offs, and next steps.',
    'readme': 'Use a practical README structure with overview, prerequisites, setup, usage, and limitations.'
}


def _draft_filename(prompt: str) -> str:
    slug = re.sub(r'[^a-z0-9]+', '-', prompt.casefold()).strip('-')[:60].strip('-')
    return f'{slug or "atlas-draft"}.md'


# Bare "keep going" replies carry no subject; mirrors isContinuation in the renderer, which
# first swaps in the previous search question when there was one.
_CONTINUATION = re.compile(
    r'^\s*(?:continue|go on|keep going|carry on|proceed|resume|retry|try again|again|do it|do that|do|'
    r'go ahead|search(?: it| that| again)?|yes|yes please|ok|okay)\s*[.!]*\s*$', re.I)

_PRONOUN = re.compile(r'\b(his|her|their|its|that (?:portfolio|person|paper|article|source|site))\b', re.I)
# A subject named in the prompt itself (case-sensitive): a capitalized word after the first,
# a handle like subham12r, or a quoted phrase.
_NAMED_SUBJECT = re.compile(r'\s[A-Z][a-z]|\b[A-Za-z]+\d+\w*|"[^"]+"')
_WHO_IS = re.compile(r'\bwho (?:is|was|are) \w', re.I)


def _needs_subject(prompt: str) -> bool:
    """A pronoun with nothing in the prompt it could refer to: ask rather than guess."""
    return bool(_PRONOUN.search(prompt)) and not (_NAMED_SUBJECT.search(prompt) or _WHO_IS.search(prompt))


MODE_TOOLS = {
    'chat': frozenset(), 'search_web': frozenset({'web_search'}),
    'research': frozenset({'web_search', 'fetch_page'}),
    'plan': frozenset(), 'write': frozenset(), 'draft': frozenset(),
    'tools': frozenset({'web_search', 'fetch_page', 'memory_search',
                        'search_attached_files', 'read_attached_file',
                        'calculator', 'compare_sources', 'current_datetime', 'date_math',
                        'app_tools', 'app_read', 'app_write'})
}



def answer_grounding(answer: str, sources: dict) -> dict:
    """Claim-level check of an answer against the text of the sources it cites."""
    texts = {sid: str(src.get('text') or src.get('snippet') or src.get('excerpt') or '')
             for sid, src in sources.items() if isinstance(src, dict)}
    result = grounding(answer, texts)
    result['claims'] = result['claims'][:24]
    for claim in result['claims']:
        claim['ids'] = claim['ids'][:8]
    return result

# A model that passes bad arguments (a wrong file id, malformed JSON) or whose tool hits an
# error can correct itself or answer without it. The run still stops on its own limits (time,
# budget, cancel) and on a call to a tool it was not offered: with private files in scope that
# is what a prompt injection would try, so it fails closed.
_RECOVERABLE_DENIALS = ('tool output exceeds limit',)


def _recoverable(error: Exception) -> bool:
    if isinstance(error, SearchUnavailable):
        return False
    if isinstance(error, ToolDenied):
        return str(error) in _RECOVERABLE_DENIALS
    return True


def _model_facing(error: Exception) -> str:
    """Argument mistakes are explained so the model can fix them; other tool failures stay
    generic, so a tool's internal error text never reaches the model or the user."""
    if isinstance(error, (ValueError, json.JSONDecodeError)) and not isinstance(error, ToolDenied):
        text = str(error).splitlines()[0][:300] if str(error) else 'invalid arguments'
        return f'{text}. Fix the arguments or continue without this tool.'
    return 'the tool is unavailable right now. Continue without it.'


# Write calls waiting for the user: (run_id, call_id) -> future resolved by the approval endpoint.
_approvals: dict[tuple[str, str], asyncio.Future] = {}
APPROVAL_WAIT_SECONDS = 300


def resolve_approval(run_id: str, call_id: str, approved: bool) -> bool:
    """Called by the API when the user answers; False if nothing is waiting."""
    future = _approvals.get((run_id, call_id))
    if future is None or future.done():
        return False
    future.set_result(approved)
    return True


async def _await_approval(call, args: dict, context: ToolContext, emit) -> bool:
    """Pause the run until the user allows or declines this write; time spent waiting does
    not count against the run's deadline."""
    tool = str(args.get('tool') or call.name)
    if not context.confirm_changes:
        # The user chose not to be asked: record the change in the run, then go ahead.
        emit({'type': 'approval.resolved', 'run_id': context.run_id, 'call_id': call.id, 'approved': True,
              'tool': tool[:120], 'summary': str(args.get('summary') or f'Run {tool}')[:300], 'automatic': True})
        return True
    future = asyncio.get_running_loop().create_future()
    key = (context.run_id, call.id)
    _approvals[key] = future
    emit({'type': 'approval.required', 'run_id': context.run_id, 'call_id': call.id,
          'tool': tool[:120], 'app': tool.split('_')[0].lower()[:60],
          'summary': str(args.get('summary') or f'Run {tool}')[:300],
          'arguments': json.dumps(args.get('arguments', {}), ensure_ascii=False, default=str)[:2000]})
    started = time.monotonic()
    stopped = asyncio.ensure_future(context.cancelled.wait())
    try:
        done, _ = await asyncio.wait({future, stopped}, timeout=APPROVAL_WAIT_SECONDS,
                                     return_when=asyncio.FIRST_COMPLETED)
        approved = future in done and future.result() is True
    finally:
        stopped.cancel()
        _approvals.pop(key, None)
        context.deadline += time.monotonic() - started
    emit({'type': 'approval.resolved', 'run_id': context.run_id, 'call_id': call.id, 'approved': approved})
    return approved


def _attachment_index(context: ToolContext) -> str:
    if not context.attachments:
        return ''
    lines = '\n'.join(f'- attachment_id "{entry.id}": {entry.name} ({len(entry.content)} characters)'
                      for entry in context.attachments.values())
    return ('\nThe user attached these files for this turn. Read them with read_attached_file or '
            'search_attached_files, passing the attachment_id exactly as listed:\n' + lines)


async def run_tool_loop(adapter, question: str, context: ToolContext,
                        emit: Callable[[dict], None]) -> str:
    capabilities = adapter.capabilities
    if (not capabilities.tool_calls or
            (capabilities.supported_models and adapter.model not in capabilities.supported_models)):
        raise ValueError('selected model does not support native tool calls')
    registry = default_registry()
    budget = ToolRunBudget()
    tools = [{'name': name, 'description': registry.lookup(name).description,
              'parameters': registry.lookup(name).input_model.model_json_schema()}
             for name in sorted(context.allowed_tools)]
    messages = [TurnMessage(role='system', content=(
        evidence_system_prompt() + ' Use only the offered read-only tools, and only when they help '
        'answer the question; stop calling tools once you have enough evidence.' + (
            " For the user's email, calendar, files or other connected apps, call app_tools to find "
            'a tool, then app_read with arguments that match its parameters.' + (
                ' To send, create, update or delete something, call app_write with a tool marked '
                'writes: true and a one-sentence summary; the user approves each call before it runs, '
                'and may decline. Only make changes the user asked for.'
                if 'app_write' in context.allowed_tools else
                ' You can read from apps but not send, post or change anything; say so if asked to.')
            if 'app_read' in context.allowed_tools else '') + _attachment_index(context))),
        TurnMessage(role='user', content=question)]
    seen = set()
    used_app_tool = False
    fetched_source_ids: set[str] = set()
    concurrent = asyncio.Semaphore(3)
    async def provider_turn(offered: list[dict]):
        stream_turn = getattr(adapter, 'stream_turn', None)
        if stream_turn is None:
            return await adapter.run_turn(messages, offered)
        text_parts, calls = [], []
        stop_reason = 'stop'
        async for event in stream_turn(messages, offered):
            if event.kind == 'text.delta':
                text_parts.append(event.text)
            elif event.kind == 'reasoning.delta' and event.text:
                for item in reasoning_events(context.run_id, event.text):
                    emit(item)
            elif event.kind == 'tool.call' and event.call is not None:
                calls.append(event.call)
            elif event.kind == 'turn.final':
                stop_reason = event.stop_reason or stop_reason
        return AdapterTurn(text=''.join(text_parts), calls=tuple(calls), stop_reason=stop_reason)

    async def next_turn(offered: list[dict]):
        turn = await asyncio.wait_for(provider_turn(offered),
                                      timeout=max(0.01, context.deadline - time.monotonic()))
        for item in reasoning_events(context.run_id, turn.reasoning):
            emit(item)
        budget.rounds += 1
        return turn

    def finish(text: str) -> str:
        evidence_ids = set(context.sources)
        # Incidental recall is available to cite, but a mailbox or calendar read
        # only needs citations for sources explicitly retrieved in this loop.
        required = fetched_source_ids if used_app_tool else evidence_ids
        if not needs_citation_review(text, required, evidence_ids):
            return text
        answer, invalid = validate_citations(text, evidence_ids)
        if invalid or missing_citation(answer, required):
            context.degraded_reason = 'invalid or missing citations'
            emit({'type': 'tool.failed', 'run_id': context.run_id,
                  'tool': 'citation_check', 'reason': context.degraded_reason})
        return answer

    for _ in range(budget.max_rounds):
        context.check()
        turn = await next_turn(tools)
        if not turn.calls:
            return finish(turn.text)
        if len(turn.calls) > budget.max_calls - budget.calls:
            break  # Out of tool calls: answer from what has been gathered (below).
        for call in turn.calls:
            if not call.id or call.id in seen:
                raise ValueError('repeated or missing model call ID')
            seen.add(call.id)
        used_app_tool |= any(call.name in {'app_read', 'app_tools'} for call in turn.calls)
        messages.append(TurnMessage(role='assistant', content=turn.text, calls=turn.calls))

        async def execute(call):
            async with concurrent:
                try:
                    args = json.loads(call.arguments)
                    if not isinstance(args, dict):
                        raise ValueError('tool arguments must be an object')
                    started = {'type': 'tool.started', 'run_id': context.run_id,
                               'tool': call.name, 'call_id': call.id}
                    target = args.get('tool' if call.name == 'app_read' else 'app')
                    if (call.name in {'app_tools', 'app_read'} and isinstance(target, str)
                            and re.fullmatch(r'[A-Za-z0-9_ -]{1,120}', target)):
                        started['query'] = target.replace('_', ' ').lower()
                    emit(started)
                    if call.name in context.allowed_tools and registry.lookup(call.name).effect == 'write':
                        if not await _await_approval(call, args, context, emit):
                            emit({'type': 'tool.failed', 'run_id': context.run_id, 'tool': call.name,
                                  'call_id': call.id, 'reason': 'declined by you'})
                            return TurnMessage(role='tool', tool_call_id=call.id, content=json.dumps(
                                {'error': 'The user declined this action. Do not retry it; tell the user '
                                          'what you would have done.'}))
                        context.approved_calls = context.approved_calls | {call.id}
                    result = await registry.run(call.name, args, context, budget, call.id)
                except Exception as error:
                    emit({'type': 'tool.failed', 'run_id': context.run_id,
                          'tool': call.name, 'call_id': call.id,
                          'reason': 'invalid or unavailable tool call'})
                    if not _recoverable(error):
                        raise
                    # Hand the error back so the model can fix the call or answer without it.
                    return TurnMessage(role='tool', tool_call_id=call.id, content=json.dumps(
                        {'error': f'{call.name} failed: {_model_facing(error)}'}))
                emit({'type': 'tool.completed', 'run_id': context.run_id,
                      'tool': call.name, 'call_id': call.id})
                fetched_source_ids.update(result.source_ids)
                matches = result.data.get('matches', [])
                for index, source_id in enumerate(result.source_ids):
                    source = context.sources.get(source_id)
                    if source and source.get('url'):
                        emit({'type': 'source.found', 'run_id': context.run_id,
                              'source': {key: value for key, value in source.items()
                                         if key != 'text'}})
                    elif index < len(matches):
                        match = matches[index]
                        context.sources[source_id] = match
                        emit({'type': 'attachment.found', 'run_id': context.run_id,
                              'attachment': {
                            'source_id': source_id, 'filename': match['filename'],
                            'section': match['section']}})
                payload = {'summary': result.summary, 'data': result.data,
                           'untrusted': result.untrusted}
                if call.name == 'memory_search':
                    payload['scope'] = 'private current-thread memory'
                elif call.name in {'search_attached_files', 'read_attached_file'}:
                    payload['scope'] = 'user-selected current-turn file'
                return TurnMessage(role='tool', tool_call_id=call.id,
                                   content=json.dumps(payload, ensure_ascii=False))

        # Read-only calls may proceed concurrently; registry still enforces each budget.
        tasks = [asyncio.create_task(execute(call)) for call in turn.calls]
        try:
            for result in await asyncio.gather(*tasks):
                messages.append(result)
        except Exception:
            for task in tasks:
                task.cancel()
            await asyncio.gather(*tasks, return_exceptions=True)
            raise
    # The tool budget ran out before the model stopped asking. Answer from the evidence
    # gathered so far instead of failing the whole run.
    context.check()
    emit({'type': 'tool.progress', 'run_id': context.run_id, 'phase': 'Tool limit reached; writing the answer'})
    messages.append(TurnMessage(role='user', content=(
        'You have used all available tool calls. Answer now from the tool results above, '
        'citing them, and say plainly what you could not check.')))
    turn = await next_turn([])
    if not turn.text.strip():
        raise ValueError('model tool-round budget exhausted')
    if not context.degraded_reason:
        context.degraded_reason = 'tool limit reached'
    return finish(turn.text)


async def run_selected(body: AgentTurnRequest, session_adapter, provider: str,
                       model: str | None, emit: Callable[[dict], None],
                       cancelled: asyncio.Event) -> None:
    run_id = uuid.uuid4().hex
    brain = session_adapter if hasattr(session_adapter, 'prepare_agent_turn') else None
    writer = brain.adapter if brain is not None else session_adapter
    if cancelled.is_set():
        raise asyncio.CancelledError()
    # ponytail: ambiguous follow-ups need an explicit subject. Public queries may use visible chat
    # turns (body.recent) but never private memory or attachments.
    short_confirmation = bool(_CONTINUATION.match(body.prompt))
    ask = None
    if body.mode in {'search_web', 'research'} and (short_confirmation or _needs_subject(body.prompt)):
        ask = ('What subject should I search for? Please include a name or topic.' if short_confirmation else
               'Whose information should I search for? Please include the person or organization name.')
    query = body.prompt
    if ask is None and body.mode == 'search_web' and needs_rewrite(body.prompt, body.recent):
        rewrite = await rewrite_query(body.prompt, body.recent, provider, model)
        if rewrite.confident:
            query = rewrite.query
        else:
            ask = rewrite.question
    if ask is not None:
        emit({'type': 'run.started', 'run_id': run_id, 'mode': body.mode})
        if brain is not None:
            _, recall = await brain.prepare_agent_turn(body.prompt)
            await brain.finish_agent_turn(body.prompt, ask, recall, {'source_ids': []})
        emit({'type': 'assistant.delta', 'run_id': run_id, 'text': ask})
        emit({'type': 'run.completed', 'run_id': run_id, 'status': 'partial',
              'reason': 'query needs a subject', 'sources': [], 'attachments': []})
        return
    if body.mode == 'research':
        result = await research_run(body, writer, provider, model, emit, cancelled, brain)
        emit({'type': 'assistant.delta', 'run_id': result.run_id, 'text': result.answer})
        emit({'type': 'run.completed', 'run_id': result.run_id,
              'status': result.status,
              'sources': [source.model_dump(exclude_none=True) for source in result.sources],
              'attachments': result.attachment_sources,
              'queries': result.queries, 'reason': result.reason})
        return
    emit({'type': 'run.started', 'run_id': run_id, 'mode': body.mode})
    enabled = MODE_TOOLS[body.mode]
    if brain is None:
        enabled = enabled - {'memory_search'}
    if not body.attachments:
        enabled = enabled - {'search_attached_files', 'read_attached_file'}
    if not connections.api_key() or body.apps == 'off':
        enabled = enabled - {'app_tools', 'app_read', 'app_write'}
    elif body.apps != 'write':
        enabled = enabled - {'app_write'}
    if body.mode == 'tools' and (brain is not None or body.attachments):
        # ponytail: local-only grant when private context is in scope; split public/private
        # tool runs explicitly if cross-source workflows become necessary.
        enabled = enabled - {'web_search', 'fetch_page'}
        emit({'type': 'tool.progress', 'run_id': run_id,
              'phase': 'Private context in scope: web tools unavailable; use Search or Research for web results'})
    context = ToolContext(run_id=run_id, allowed_tools=enabled,
                          thread_id=getattr(brain, 'thread_id', None),
                          attachments={entry.id: entry for entry in body.attachments},
                          deadline=time.monotonic() + agent_timeout_seconds(provider), cancelled=cancelled,
                          confirm_changes=body.confirm_changes)
    sources = []
    if body.mode == 'tools':
        if body.images:
            raise ValueError('safe tool calls do not support image attachments')
        memory = ''
        recall = None
        if brain is not None:
            memory, recall = await brain.prepare_agent_turn(body.prompt)
        for entry in document_sources(recall) + memory_sources(recall):
            # Recalled document passages and memories are citable evidence, like attached files.
            context.sources[entry['source_id']] = entry
            emit({'type': 'attachment.found', 'run_id': run_id, 'attachment': entry})
        prior = '\n'.join(f'{turn.role}: {turn.content}' for turn in body.recent)
        answer = await run_tool_loop(writer, f'{prior}\n{memory}\n{body.prompt}', context, emit)
        if brain is not None:
            await brain.finish_agent_turn(body.prompt, answer, recall,
                                          {'source_ids': list(context.sources)})
        emit({'type': 'assistant.delta', 'run_id': run_id, 'text': answer})
        emit({'type': 'run.completed', 'run_id': run_id,
            'grounding': answer_grounding(answer, context.sources),
            'status': 'partial' if context.degraded_reason else 'completed',
            'reason': context.degraded_reason, 'sources': [
            {k: v for k, v in source.items() if k != 'text' and source.get('url')}
            for source in context.sources.values() if source.get('url')],
            'attachments': [{'source_id': sid, 'filename': source['filename'],
                             'section': source['section']}
                            for sid, source in context.sources.items() if sid[0] in 'AD']})
        return
    if body.mode == 'search_web':
        emit({'type': 'tool.started', 'run_id': run_id, 'tool': 'web_search',
              'query': query})
        result = await default_registry().run('web_search',
                                              {'query': query, 'max_results': 5},
                                              context, ToolRunBudget(max_calls=1))
        sources = result.data['results']
        for source in sources:
            context.sources[source['source_id']] = source
            emit({'type': 'source.found', 'run_id': run_id, 'source': source})
        if not sources:
            answer = 'No web results found. Try a different query.'
            if brain is not None:
                _, recall = await brain.prepare_agent_turn(body.prompt)
                await brain.finish_agent_turn(body.prompt, answer, recall, {'source_ids': []})
            emit({'type': 'assistant.delta', 'run_id': run_id, 'text': answer})
            emit({'type': 'run.completed', 'run_id': run_id, 'status': 'partial',
                  'reason': 'no results', 'sources': [], 'attachments': [],
                  'queries': [query]})
            return
        emit({'type': 'tool.completed', 'run_id': run_id, 'tool': 'web_search'})
    if cancelled.is_set():
        raise asyncio.CancelledError()
    recall = None
    memory = ''
    if brain is not None:
        memory, recall = await brain.prepare_agent_turn(query)
    documents = document_sources(recall)
    for entry in documents + memory_sources(recall):
        context.sources[entry['source_id']] = entry
        emit({'type': 'attachment.found', 'run_id': run_id, 'attachment': entry})
    messages = [TurnMessage(role='system', content=(
        evidence_system_prompt() + ' ' + DISAMBIGUATION + ' '
        + body.instructions + '\n' + memory))]
    if provider == 'local' and body.mode == 'search_web' and getattr(writer, 'reasoning', None) in (
            'medium', 'high', 'max'):
        # Writing an answer from five snippets needs no deep deliberation; small local thinking
        # models burn the whole output budget re-checking instructions.
        writer.reasoning = 'low'
    recent = body.recent
    evidence_lines = [f"[{s['source_id']}] {s['title']} ({s['url']}): {s['snippet']}" for s in sources]
    file_limit = 30000
    if provider == 'local':
        # Small local windows: files the user attached first (they asked about them), then
        # evidence, then as much recent chat as still fits. Without a share of their own the
        # files arrive past the window's end and the model answers as if none were attached.
        room = char_budget(local_num_ctx(), local_max_tokens()) - len(messages[0].content) - len(body.prompt)
        file_room = int(room * 0.55) if body.attachments else 0
        if body.attachments:
            file_limit = max(400, file_room // len(body.attachments) - 120)
        rest = room - file_room
        evidence_lines = fit_items([line[:1200] for line in evidence_lines], int(rest * 0.6))
        recent = fit_history(recent, max(0, rest - sum(len(line) + 1 for line in evidence_lines)))
    messages.extend(TurnMessage(role=turn.role, content=turn.content) for turn in recent)
    if body.mode == 'search_web':
        messages.append(TurnMessage(role='evidence', content='\n'.join(evidence_lines)))
    attachment_sources = list(documents)
    if body.attachments:
        local_files = []
        for index, entry in enumerate(body.attachments):
            source_id = f'A{index + 1}'
            record = {'source_id': source_id, 'attachment_id': entry.id,
                      'filename': entry.name, 'section': 'selected file',
                      'excerpt': entry.content[:file_limit]}
            context.sources[source_id] = record
            attachment_sources.append({k: v for k, v in record.items() if k != 'excerpt'})
            cut = (f"\n[Only the first {file_limit} of {len(entry.content)} characters fit; "
                   'say so if the answer may depend on the rest.]' if len(entry.content) > file_limit else '')
            local_files.append(f"[{source_id} User-provided file: {entry.name}]\n"
                               f"{record['excerpt']}{cut}\n[End file]")
            emit({'type': 'attachment.found', 'run_id': run_id,
                  'attachment': {k: v for k, v in record.items() if k != 'excerpt'}})
        messages.append(TurnMessage(role='evidence', content='\n'.join(local_files)))
    if body.mode == 'plan':
        messages[0] = TurnMessage(role='system', content=messages[0].content +
                                  '\nReturn a concise visible plan with goal, steps, assumptions, and risks. Do not reveal private reasoning.')
    elif body.mode == 'write':
        messages[0] = TurnMessage(role='system', content=messages[0].content +
                                  '\nWrite clean code/prose as requested. Never execute code.')
    elif body.mode == 'draft':
        messages[0] = TurnMessage(role='system', content=messages[0].content +
                                  '\n' + DRAFT_FORMATS[body.draft_kind] +
                                  ' Return only the complete Markdown draft. Do not save files.')
    images = [ImageInput(data=image.data, mime=image.mime) for image in body.images or []]
    user_text = body.prompt if query == body.prompt else f'{body.prompt}\n(Resolved question: {query})'
    messages.append(TurnMessage(role='user', content=user_text, images=images))
    reply = await asyncio.wait_for(writer.run_turn(messages, []),
                                   timeout=agent_timeout_seconds(provider))
    if cancelled.is_set():
        raise asyncio.CancelledError()
    for item in reasoning_events(run_id, reply.reasoning):
        emit(item)
    evidence_ids = set(context.sources)
    answer, invalid = (validate_citations(reply.text, evidence_ids)
                       if needs_citation_review(reply.text, evidence_ids, evidence_ids) else (reply.text, []))
    if invalid or missing_citation(answer, evidence_ids):
        # One bounded repair, as Research does, before reporting missing citations.
        emit({'type': 'tool.progress', 'run_id': run_id, 'phase': 'Checking citations'})
        repaired = await asyncio.wait_for(writer.run_turn([*messages, TurnMessage(
            role='assistant', content=reply.text), TurnMessage(role='user', content=(
                'Add a source ID in square brackets, e.g. [S1], after each factual claim that the '
                'sources support; remove IDs that are not in the sources. Keep the wording. Do not '
                'invent IDs. Return only the corrected answer.'))], []),
            timeout=agent_timeout_seconds(provider))
        if cancelled.is_set():
            raise asyncio.CancelledError()
        answer, invalid = validate_citations(repaired.text, evidence_ids)
    if invalid or missing_citation(answer, evidence_ids):
        context.degraded_reason = 'invalid or missing citations'
        emit({'type': 'tool.failed', 'run_id': run_id, 'tool': 'citation_check',
              'reason': context.degraded_reason})
    if brain is not None:
        await brain.finish_agent_turn(body.prompt, answer, recall,
                                      {'source_ids': list(context.sources)},
                                      web_sourced=any(sid.startswith('S') for sid in context.sources))
    emit({'type': 'assistant.delta', 'run_id': run_id, 'text': answer})
    emit({'type': 'run.completed', 'run_id': run_id,
          'status': 'partial' if context.degraded_reason else 'completed',
          'reason': context.degraded_reason,
          'grounding': answer_grounding(answer, context.sources),
          'sources': sources, 'attachments': attachment_sources,
          'queries': [body.prompt] if body.mode == 'search_web' else [],
          'draft': ({'id': uuid.uuid4().hex, 'filename': _draft_filename(body.prompt),
                     'kind': body.draft_kind} if body.mode == 'draft' else None)})
