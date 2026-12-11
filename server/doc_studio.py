"""Document generation and LLM editing for the document studio.

A document is a single self-contained HTML <article> (headings, paragraphs, lists,
tables, a little inline CSS). The desktop app renders it to PDF with Chromium's print
engine and shows the PDF; an edit sends the current article plus an instruction and gets
the whole revised article back, streamed, so the preview can update as it arrives.

Model output is untrusted: scripts, event handlers, frames, forms and remote resources
are stripped before the article leaves the server.
"""
from __future__ import annotations

import html as html_lib
import re
from datetime import date

_SYSTEM = """You are Atlas's document writer. Today is {today}.
You write complete, polished documents (reports, memos, guides, letters, proposals, briefs,
résumés, plans) as ONE self-contained HTML fragment for print.

CRITICAL CONTEXT:
- Atlas automatically renders your <article> HTML directly into a real, downloadable PDF shown
  live in the side panel beside the chat.
- NEVER say you cannot create, attach, export, or generate a file (.pdf, .odt, .docx, etc.).
- NEVER tell the user to copy/paste text into Word, Google Docs, or LibreOffice.
- Write the finished document content directly inside <article>...</article> with zero preamble,
  meta-commentary, apologies, or disclaimers.

Output rules:
- Return ONLY HTML: a single <article> ... </article>. NO Markdown (#, **, |---|), NO triple-backtick
  code fences, NO conversational text before or after.
- Start with a descriptive <h1>Title</h1> (and optional <p class="subtitle">...</p>), then use
  semantic tags: <h2>/<h3> sections, <p>, <ul>/<ol>, <table> with <thead>/<tbody>, <blockquote>,
  <strong>/<em>, <hr>.
- You may add one clean <style> block inside <article> for typography, spacing, callouts, table
  styling, or page breaks (`break-before: page`). Print size is A4/Letter; keep it sharp and
  executive-ready.
- Never use <script>, event handlers, iframes, forms, or images from the internet.
- The document may contain figures written as <img src="atlas-asset:N">. They are the user's own
  images and diagrams: keep each one, with its exact src, unless asked to remove it. Never invent new ones.
- Never invent facts about real people, companies, figures or citations; when the user has not
  given a detail you need, write a clearly marked placeholder like [Client name].
- Write in the user's language."""

_EDIT = """Here is the current document:

{html}

Apply this change: {instruction}

Return the complete revised <article>. Keep everything the change does not touch exactly as it is."""

_EDIT_SCOPED = """Here is the current document:

{html}

The user selected this passage:
<<<
{selection}
>>>

Apply this change to that passage only: {instruction}

Return the complete revised <article>. Change only the selected passage (and the sentence or table
row it sits in, if the change needs it). Keep everything else exactly as it is."""

_DIAGRAM_SYSTEM = """You write Mermaid diagrams. Return only Mermaid source code: no Markdown fences,
no commentary. Prefer `flowchart TD` for processes and architectures, `sequenceDiagram` for
interactions, `timeline` or `gantt` for schedules. Keep node labels short (under 6 words) and wrap any
label containing punctuation in double quotes. At most 18 nodes."""

_MERMAID_START = re.compile(
    r"^(flowchart|graph|sequenceDiagram|classDiagram|stateDiagram(-v2)?|erDiagram|gantt|pie|timeline|"
    r"mindmap|journey|quadrantChart|gitGraph)\b")

_NEW = """Write this printable document as a complete <article>...</article> HTML fragment: {instruction}
{context}"""

_DROP_BLOCKS = re.compile(r"<(script|iframe|object|embed|form|link|meta|base|frame|frameset|svg)\b"
                          r"[^>]*>.*?</\1\s*>|<(script|iframe|object|embed|form|link|meta|base|frame|"
                          r"input|button|textarea|select)\b[^>]*/?>", re.I | re.S)
_HANDLERS = re.compile(r"\s+on[a-z]+\s*=\s*(\"[^\"]*\"|'[^']*'|[^\s>]+)", re.I)
_JS_URLS = re.compile(r"(href|src|action|xlink:href)\s*=\s*([\"']?)\s*(javascript|vbscript|data):[^\"'\s>]*\2",
                      re.I)
_REMOTE = re.compile(r"\s(src|srcset)\s*=\s*([\"'])\s*(https?:)?//[^\"']*\2", re.I)
_CSS_IMPORT = re.compile(r"@import[^;]*;|url\(\s*['\"]?\s*(https?:|//|javascript:)[^)]*\)", re.I)
_FENCE = re.compile(r"^```(?:html|xml|markdown|md)?\s*|\s*```$", re.I)
_HTML_BLOCK = re.compile(r"<(?:h[1-6]|p|div|section|table|ul|ol|blockquote)\b", re.I)
_TABLE_SEP = re.compile(r"^\|?[\s:|-]+\|[\s:|-]*$")


def system_prompt(today: date | None = None) -> str:
    return _SYSTEM.format(today=(today or date.today()).strftime("%A %d %B %Y"))


def compose_prompt(instruction: str, html: str | None = None, context: str = "",
                   selection: str | None = None) -> str:
    if html and html.strip() and selection and selection.strip():
        return _EDIT_SCOPED.format(html=html.strip(), selection=selection.strip(), instruction=instruction.strip())
    if html and html.strip():
        return _EDIT.format(html=html.strip(), instruction=instruction.strip())
    extra = (
        "\nConversation context (use the substantive topic and facts from this discussion; "
        "ignore any earlier disclaimers about being unable to create or attach files, and output "
        f"the formatted <article> directly):\n{context.strip()}\n"
        if context.strip()
        else ""
    )
    return _NEW.format(instruction=instruction.strip(), context=extra)


def _inline_md(text: str) -> str:
    escaped = html_lib.escape(text, quote=False)
    escaped = re.sub(r"`([^`]+)`", r"<code>\1</code>", escaped)
    escaped = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", escaped)
    escaped = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<em>\1</em>", escaped)
    return escaped


def _markdown_to_html(text: str) -> str:
    """Convert raw Markdown fallback output into clean semantic HTML blocks."""
    lines = text.splitlines()
    out: list[str] = []
    list_tag: str | None = None
    para: list[str] = []
    in_code = False
    code_lines: list[str] = []
    i = 0

    def flush_para() -> None:
        if para:
            out.append(f"<p>{_inline_md(' '.join(para))}</p>")
            para.clear()

    def flush_list() -> None:
        nonlocal list_tag
        if list_tag:
            out.append(f"</{list_tag}>")
            list_tag = None

    while i < len(lines):
        raw = lines[i]
        stripped = raw.strip()
        if stripped.startswith("```"):
            flush_para()
            flush_list()
            if not in_code:
                in_code = True
                code_lines = []
            else:
                in_code = False
                out.append(f"<pre><code>{html_lib.escape(chr(10).join(code_lines))}</code></pre>")
            i += 1
            continue
        if in_code:
            code_lines.append(raw)
            i += 1
            continue

        if not stripped:
            flush_para()
            flush_list()
            i += 1
            continue

        # Markdown pipe table: header row + |---| separator + body rows
        if "|" in stripped and i + 1 < len(lines) and _TABLE_SEP.match(lines[i + 1].strip()):
            flush_para()
            flush_list()
            split_row = lambda row: [c.strip() for c in row.strip().strip("|").split("|")]
            headers = split_row(stripped)
            i += 2
            body_rows: list[list[str]] = []
            while i < len(lines) and "|" in lines[i].strip():
                body_rows.append(split_row(lines[i]))
                i += 1
            th = "".join(f"<th>{_inline_md(cell)}</th>" for cell in headers)
            tbody = "".join(
                "<tr>" + "".join(f"<td>{_inline_md(cell)}</td>" for cell in row) + "</tr>"
                for row in body_rows
            )
            out.append(f"<table><thead><tr>{th}</tr></thead><tbody>{tbody}</tbody></table>")
            continue

        heading = re.match(r"^\s{0,3}(#{1,6})\s+(.+)$", raw)
        if heading:
            flush_para()
            flush_list()
            level = min(len(heading.group(1)), 3)
            out.append(f"<h{level}>{_inline_md(heading.group(2).strip())}</h{level}>")
            i += 1
            continue

        if re.match(r"^[-*_]{3,}$", stripped):
            flush_para()
            flush_list()
            out.append("<hr>")
            i += 1
            continue

        bullet = re.match(r"^[-*]\s+(.+)$", stripped)
        if bullet:
            flush_para()
            if list_tag != "ul":
                flush_list()
                list_tag = "ul"
                out.append("<ul>")
            out.append(f"<li>{_inline_md(bullet.group(1))}</li>")
            i += 1
            continue

        numbered = re.match(r"^\d+[.)]\s+(.+)$", stripped)
        if numbered:
            flush_para()
            if list_tag != "ol":
                flush_list()
                list_tag = "ol"
                out.append("<ol>")
            out.append(f"<li>{_inline_md(numbered.group(1))}</li>")
            i += 1
            continue

        if stripped.startswith(">"):
            flush_para()
            flush_list()
            out.append(f"<blockquote><p>{_inline_md(stripped.lstrip('> ').strip())}</p></blockquote>")
            i += 1
            continue

        flush_list()
        para.append(stripped)
        i += 1

    flush_para()
    flush_list()
    if in_code and code_lines:
        out.append(f"<pre><code>{html_lib.escape(chr(10).join(code_lines))}</code></pre>")
    return "".join(out)


def extract_article(text: str) -> str:
    """The <article> the model wrote, tolerating fences, chatter, or Markdown fallback."""
    text = _FENCE.sub("", text.strip())
    start = text.lower().find("<article")
    if start == -1:
        # A model that ignored the wrapper: keep real HTML blocks, else convert Markdown/plain text.
        body = text if _HTML_BLOCK.search(text) else _markdown_to_html(text)
        return f"<article>{body}</article>"
    end = text.lower().rfind("</article>")
    return text[start:end + len("</article>")] if end > start else text[start:] + "</article>"


def sanitize(html: str) -> str:
    html = _DROP_BLOCKS.sub("", html)
    html = _HANDLERS.sub("", html)
    html = _JS_URLS.sub(r'\1="#"', html)
    html = _REMOTE.sub("", html)
    html = _CSS_IMPORT.sub("", html)
    return html


def finalize(text: str) -> str:
    return sanitize(extract_article(text))


def title_of(html: str) -> str:
    match = re.search(r"<h1[^>]*>(.*?)</h1>", html, re.I | re.S) or re.search(r"<h2[^>]*>(.*?)</h2>", html, re.I | re.S)
    title = re.sub(r"<[^>]+>", "", match.group(1)).strip() if match else ""
    return title[:120] or "Untitled document"


def diagram_system_prompt() -> str:
    return _DIAGRAM_SYSTEM


def extract_mermaid(text: str) -> str:
    """The Mermaid source in a model reply, without fences or chatter. Raises ValueError if none."""
    text = text.strip()
    fenced = re.search(r"```(?:mermaid)?\s*\n(.*?)```", text, re.S | re.I)
    if fenced:
        text = fenced.group(1).strip()
    lines = text.splitlines()
    for i, line in enumerate(lines):
        if _MERMAID_START.match(line.strip()):
            code = "\n".join(lines[i:]).strip()
            # Mermaid's own directives can switch on HTML labels and click handlers; drop them.
            code = re.sub(r"^\s*(%%\{.*?\}%%|click\s.*)$", "", code, flags=re.M)
            return code[:6000]
    raise ValueError("The model did not return a diagram. Try describing it differently.")
