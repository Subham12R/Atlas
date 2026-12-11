"""Auto turn policy on top of routing.choose_model: model, tool, and reasoning level.

Deterministic and explainable like routing.py -- text signals only, no classifier
calls. Cloud eligibility is decided by the caller's candidates and policy.
"""
import re

from policy import ExecutionMode, ExecutionPolicy, ModelCandidate
from reasoning import auto_level
from routing import choose_model

# Signals that an answer depends on information newer than the model's training data.
_WEB = re.compile(
    r'https?://|\b(latest|today|tonight|yesterday|this (?:week|month|year)|right now|currently|'
    r'news|headlines|price of|stock price|weather|search (?:the )?(?:web|online|internet)|'
    r'look (?:it |this |that )?up|google|browse|'
    r'who (?:is|was|are|were) \w|tell me about \w|(?:info|information|details|background) (?:on|about) \w|'
    r'(?:ceo|founder|president|owner|headquarters) of|release date|exchange rate|score of|'
    r'(?:latest|newest|recent) (?:version|release|update))\b|https?://', re.I)

# Signals that a turn needs connected-app access, deep research, or local tools.
_APPS = re.compile(
    r'\b(my (?:gmail|email|emails|mail|inbox|calendar|meetings?|schedule|agenda|events?|(?:google )?drive|docs|'
    r'sheets|files|slack|channels?|dms?|notion|pages|github|repos?|prs|pull requests|issues|tickets|linear|outlook|'
    r'jira|asana|tasks|todos?)|'
    r'(?:in|on|from|to) (?:gmail|google calendar|google drive|slack|notion|github|linear|outlook|jira|asana)\b|'
    r'(?:check|read|search|summari[sz]e|find|list|show) (?:my |the |recent |latest |unread )*'
    r'(?:gmail|e-?mails?|inbox|calendar|meetings?|slack|notion|outlook|issues|prs|pull requests|tickets|events?)|'
    r'(?:unread|new) (?:e-?mails?|messages)|'
    r'(?:send|draft|write|reply to|forward) (?:an? |the |this |that )?(?:email|e-mail|mail|message|dm|reply)|'
    r'(?:create|add|schedule|book|move|cancel|reschedule) (?:an? |the |this |that )?(?:calendar )?(?:event|meeting|invite|call)|'
    r'(?:create|add|update|open|close|comment on) (?:an? |the |this |that )?(?:notion page|github issue|linear issue|issue|ticket|pr|task))\b',
    re.I,
)
_DEEP_RESEARCH = re.compile(
    r'\b(deep research|research and compare|comprehensive report|verify from official sources)\b',
    re.I,
)
_LOCAL_TOOLS = re.compile(
    r'(?:\b(?:calculate|compute)\b|\d+(?:\.\d+)?\s*[+\-*/^]\s*\d+|'
    r'\b(?:what (?:day|date|time) is|days (?:between|until|since))\b)',
    re.I,
)

# Explicit agent tools imply the text mode used to pick a model for them.
_AGENT_MODE_INTENT = {'search_web': ExecutionMode.RESEARCH, 'research': ExecutionMode.RESEARCH,
                      'tools': ExecutionMode.RESEARCH, 'write': ExecutionMode.CODING,
                      'plan': ExecutionMode.DOCUMENTATION, 'draft': ExecutionMode.DOCUMENTATION}


def needs_web(prompt: str) -> bool:
    return bool(_WEB.search(prompt))


def needs_apps(prompt: str) -> bool:
    return bool(_APPS.search(prompt))


def needs_deep_research(prompt: str) -> bool:
    return bool(_DEEP_RESEARCH.search(prompt))


def needs_local_tools(prompt: str) -> bool:
    return bool(_LOCAL_TOOLS.search(prompt))


def route_turn(prompt: str, mode: ExecutionMode, agent_mode: str,
               candidates: list[ModelCandidate], policy: ExecutionPolicy,
               preference: tuple[str, str] | None, ceiling: str, search_key: bool,
               follows_search: bool = False, apps_configured: bool = False,
               has_attachments: bool = False) -> dict:
    requested = _AGENT_MODE_INTENT.get(agent_mode, ExecutionMode(mode))
    pool = [c for c in candidates if 'tools' in c.capabilities] if agent_mode == 'tools' else candidates
    # A user-picked model gets the exact reasoning level; Auto treats it as a ceiling.
    explicit_model = preference is not None
    if preference and not preference[1]:  # A provider without a model means its default.
        pool = [c for c in pool if c.provider == preference[0]]
        preference = None
    decision = choose_model(prompt, requested, pool, policy, preference)
    chosen = next((c for c in pool if (c.provider, c.model) == (decision.provider, decision.model)), None)

    is_auto_chat = agent_mode == 'chat' and ExecutionMode(mode) is ExecutionMode.AUTO
    web = is_auto_chat and (needs_web(prompt) or follows_search)
    tool, tool_permission, state, reason = None, None, decision.state, decision.reason

    if is_auto_chat and chosen and needs_apps(prompt) and apps_configured and 'tools' not in chosen.capabilities:
        # Connected apps need native tool calls: prefer a model that has them.
        tooled = [c for c in pool if 'tools' in c.capabilities]
        retry = choose_model(prompt, requested, tooled, policy, preference) if tooled else None
        if retry and retry.provider:
            decision = retry
            chosen = next(c for c in tooled if (c.provider, c.model) == (retry.provider, retry.model))
            state, reason = retry.state, retry.reason + '; switched to a model that can use apps'

    if is_auto_chat and chosen:
        has_tools_cap = 'tools' in chosen.capabilities
        if needs_apps(prompt):
            if apps_configured and has_tools_cap:
                tool = 'safeTools'
                # Reading is allowed once the app is connected; changes are confirmed per call.
                tool_permission = {
                    'scope': 'apps',
                    'label': 'Use connected apps',
                    'reason': 'Reads your connected apps; any change waits for your OK.',
                    'level': 'auto',
                }
                reason += '; needs connected apps'
            elif apps_configured:
                reason += '; needs connected apps but no available model can use tools'
            elif not apps_configured:
                reason += '; mentions connected apps but Composio is not configured'
        elif needs_deep_research(prompt) and search_key:
            tool = 'deepResearch'
            tool_permission = {
                'scope': 'deep_research',
                'label': 'Run deep web research',
                'reason': 'Plans multiple searches, reads public pages, and verifies citations.',
                'level': 'ask',
            }
            reason += '; needs multi-source research'
        elif web:
            if not search_key:
                state, reason = 'degraded', reason + '; needs current web info but no search key is set'
            else:
                # Always the search pipeline: it works with any text model, rewrites follow-ups from
                # the chat, and keeps memory out of public queries. 'safeTools' runs with chat memory
                # attached lose their web tools by design, so Auto could never actually search there.
                tool = 'searchWeb'
                tool_permission = {
                    'scope': 'web_search',
                    'label': 'Search the web',
                    'reason': 'Needs current public web information.',
                    'level': 'auto',
                }
                reason += '; needs current web info'
        elif (needs_local_tools(prompt) or has_attachments) and has_tools_cap:
            tool = 'safeTools'
            tool_permission = {
                'scope': 'local_tools',
                'label': 'Use local read-only tools',
                'reason': 'Uses local calculator, date, or attached-file tools on this Mac.',
                'level': 'auto',
            }
            reason += '; uses local read-only tools'

    level = ceiling if explicit_model else auto_level(
        decision.mode, ceiling, decision.state == 'degraded', web)
    return {'state': state, 'mode': decision.mode, 'provider': decision.provider,
            'model': decision.model, 'reason': reason, 'tool': tool,
            'tool_permission': tool_permission,
            'reasoning': level if decision.provider else None}
