"""Read-only deterministic tools. No evaluation of model-supplied code or URLs."""
from __future__ import annotations

import ast
import re
from decimal import Decimal, DecimalException, localcontext
from pydantic import BaseModel, Field, model_validator

from .contracts import ToolContext, ToolResult


class CalculatorInput(BaseModel):
    expression: str = Field(min_length=1, max_length=80)


class CompareSourcesInput(BaseModel):
    source_ids: list[str] = Field(min_length=2, max_length=3)
    question: str = Field(min_length=1, max_length=300)

    @model_validator(mode='after')
    def valid_ids(self):
        if len(set(self.source_ids)) != len(self.source_ids) or any(
            not re.fullmatch(r'S[1-9][0-9]*', sid) for sid in self.source_ids
        ):
            raise ValueError('source IDs must be unique public sources')
        return self


async def calculator(context: ToolContext, params: CalculatorInput) -> ToolResult:
    try:
        tree = ast.parse(params.expression, mode='eval')
        if sum(1 for _ in ast.walk(tree)) > 32:
            raise ValueError('expression too complex')

        def compute(node, depth=0):
            if depth > 8:
                raise ValueError('expression too deep')
            if isinstance(node, ast.Expression):
                return compute(node.body, depth + 1)
            if isinstance(node, ast.Constant) and type(node.value) in (int, float):
                value = Decimal(str(node.value))
            elif isinstance(node, ast.UnaryOp) and type(node.op) in (ast.UAdd, ast.USub):
                value = compute(node.operand, depth + 1)
                if isinstance(node.op, ast.USub):
                    value = -value
            elif isinstance(node, ast.BinOp) and type(node.op) in (ast.Add, ast.Sub, ast.Mult, ast.Div):
                left, right = compute(node.left, depth + 1), compute(node.right, depth + 1)
                if isinstance(node.op, ast.Add):
                    value = left + right
                elif isinstance(node.op, ast.Sub):
                    value = left - right
                elif isinstance(node.op, ast.Mult):
                    value = left * right
                else:
                    value = left / right
            else:
                raise ValueError('only basic arithmetic is allowed')
            if not value.is_finite() or (value and abs(value.adjusted()) > 30):
                raise ValueError('result out of range')
            return value

        with localcontext() as decimal_context:
            decimal_context.prec = 28
            value = compute(tree)
        result = format(value.normalize(), 'f')
        if len(result) > 80:
            raise ValueError('result too long')
        return ToolResult(summary=result, data={'result': result})
    except (SyntaxError, DecimalException) as exc:
        raise ValueError('invalid arithmetic expression') from exc


async def compare_sources(context: ToolContext, params: CompareSourcesInput) -> ToolResult:
    if any(sid not in context.sources for sid in params.source_ids):
        raise ValueError('source not issued in this run')
    excerpts = [{'source_id': sid,
                 'excerpt': (context.sources[sid].get('text') or
                             context.sources[sid].get('snippet') or '')[:500]}
                for sid in params.source_ids]
    return ToolResult(summary=f'{len(excerpts)} source excerpts to review',
                      data={'question': params.question, 'sources': excerpts},
                      source_ids=params.source_ids, untrusted=True)


class NowInput(BaseModel):
    timezone: str | None = Field(default=None, max_length=64,
                                 description='IANA zone such as Europe/Lisbon; default is local time')


async def current_datetime(context: ToolContext, params: NowInput) -> ToolResult:
    """Today's date and time: small local models have no reliable sense of the date."""
    from datetime import datetime
    from zoneinfo import ZoneInfo, ZoneInfoNotFoundError
    try:
        now = datetime.now(ZoneInfo(params.timezone)) if params.timezone else datetime.now().astimezone()
    except (ZoneInfoNotFoundError, ValueError):
        raise ValueError('unknown timezone')
    return ToolResult(summary=now.strftime('%A %d %B %Y, %H:%M %Z').strip(),
                      data={'iso': now.isoformat(timespec='seconds'), 'weekday': now.strftime('%A'),
                            'timezone': str(now.tzinfo)})


class DateMathInput(BaseModel):
    start: str = Field(min_length=10, max_length=10, description='YYYY-MM-DD')
    end: str | None = Field(default=None, min_length=10, max_length=10,
                            description='YYYY-MM-DD; give this to count days between dates')
    add_days: int | None = Field(default=None, ge=-36500, le=36500)

    @model_validator(mode='after')
    def one_operation(self):
        if (self.end is None) == (self.add_days is None):
            raise ValueError('give either end or add_days')
        return self


async def date_math(context: ToolContext, params: DateMathInput) -> ToolResult:
    from datetime import date, timedelta
    try:
        start = date.fromisoformat(params.start)
        if params.end is not None:
            days = (date.fromisoformat(params.end) - start).days
            return ToolResult(summary=f'{days} days from {start} to {params.end}', data={'days': days})
    except ValueError:
        raise ValueError('dates must be YYYY-MM-DD')
    result = start + timedelta(days=params.add_days)
    return ToolResult(summary=f'{start} {params.add_days:+d} days = {result} ({result.strftime("%A")})',
                      data={'date': result.isoformat(), 'weekday': result.strftime('%A')})
