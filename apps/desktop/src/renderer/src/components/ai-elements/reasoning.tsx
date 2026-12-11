// AI Elements "Reasoning" pattern (https://ui.shadcn.com/docs/ai-elements/base/reasoning), built on
// Trace: a "Thinking" line that shimmers while the model thinks and opens to show the trace.
import { useEffect, useRef, useState } from 'react'
import { BrainIcon } from 'lucide-react'
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceIcon, TraceLine, TraceTitle
} from '@/components/ui/trace'

export function ReasoningTrace({ text, running, defaultOpen }: {
  text?: string
  /** True while the model is still thinking (no answer text yet). */
  running: boolean
  defaultOpen?: boolean
}): React.JSX.Element | null {
  const [open, setOpen] = useState<boolean | undefined>(defaultOpen)
  const started = useRef<number | null>(null)
  const [seconds, setSeconds] = useState<number | null>(null)

  // Time the thinking on the client: from the first render while running to when it stops.
  useEffect(() => {
    if (running && started.current === null) started.current = Date.now()
    if (!running && started.current !== null && seconds === null) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- a one-time measurement when thinking ends
      setSeconds(Math.max(1, Math.round((Date.now() - started.current) / 1000)))
    }
  }, [running, seconds])

  if (!text) return null
  const line = (
    <TraceLine status={running ? 'running' : undefined}>
      <TraceIcon><BrainIcon /></TraceIcon>
      <TraceTitle>{running ? 'Thinking' : `Thought for ${seconds ? `${seconds}s` : 'a moment'}`}</TraceTitle>
    </TraceLine>
  )
  return (
    <Trace className="mb-3">
      <TraceCollapsible open={open ?? running} onOpenChange={setOpen}>
        <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="max-h-72 overflow-y-auto whitespace-pre-wrap text-[13px]">
          {text}
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </Trace>
  )
}
