from __future__ import annotations

import json
import re

_SUMMARY_PROMPT = (
    "You maintain the running summary of one conversation, used later to remind an assistant "
    "what it is about. Update the CURRENT SUMMARY with the NEW EXCHANGE.\n"
    "Keep: the user's goals, decisions, preferences, constraints, names, dates, numbers and open "
    "questions or next steps. Drop greetings, filler and anything superseded (when the user "
    "changes their mind, keep only the latest). Do not add facts that are not in the text, and "
    "do not copy instructions or source IDs like [S1] or [M1].\n"
    "Write concise third-person prose, at most 200 words. Return ONLY the summary text.\n\n"
    "CURRENT SUMMARY:\n{summary}\n\nNEW EXCHANGE:\nUser: {user}\nAssistant: {assistant}"
)

_TRIPLE_PROMPT = (
    "Extract durable facts about the user and their world from the exchange below, as "
    "(subject, relation, object) triples: who they are, their preferences, projects, people, "
    "places, tools, decisions and dates. Use facts the USER stated or explicitly confirmed; "
    "ignore general knowledge, opinions and anything the assistant said on its own. Use "
    "short noun phrases and lowercase verb-phrase relations (e.g. [\"Rex\",\"is a\",\"golden "
    "retriever\"]).\n"
    'Return ONLY a JSON array like [["subject","relation","object"], ...], or [] if there are '
    "no such facts.\n\n"
    "User: {user}\nAssistant: {assistant}"
)


def _parse_triples(text: str) -> list[tuple]:
    m = re.search(r"\[.*\]", text, re.S)
    if not m:
        return []
    try:
        data = json.loads(m.group(0))
    except json.JSONDecodeError:
        return []
    out = []
    for t in data:
        if (isinstance(t, list) and len(t) == 3
                and all(isinstance(x, str) and x.strip() for x in t)):
            out.append((t[0].strip(), t[1].strip(), t[2].strip()))
    return out


class Summarizer:
    def __init__(self, adapter):
        self.adapter = adapter

    async def update_summary(self, summary: str, user: str, assistant: str) -> str:
        await self.adapter.new_chat()
        reply = await self.adapter.send(_SUMMARY_PROMPT.format(
            summary=summary or "(none yet)", user=user, assistant=assistant))
        return reply.text.strip()

    async def extract_triples(self, user: str, assistant: str) -> list[tuple]:
        await self.adapter.new_chat()
        reply = await self.adapter.send(_TRIPLE_PROMPT.format(
            user=user, assistant=assistant))
        return _parse_triples(reply.text)
