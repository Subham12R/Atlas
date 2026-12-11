// AI Elements "Tool" pattern (https://ui.shadcn.com/docs/ai-elements/base/tool), built on Trace:
// one line per tool call or step, "Running…" while it works, expandable to show what it returned.
import {
  BookOpenIcon, CalendarIcon, CalculatorIcon, FileSearchIcon, GlobeIcon, ListChecksIcon, MailIcon, PlugIcon, WrenchIcon
} from 'lucide-react'
import {
  Trace, TraceCollapsible, TraceCollapsibleContent, TraceCollapsibleTrigger, TraceDescription, TraceIcon, TraceLine, TraceTitle
} from '@/components/ui/trace'

export interface ToolStep {
  label: string
  tool?: string
  status: 'running' | 'done' | 'failed'
  detail?: string
}

function iconFor(step: ToolStep): React.JSX.Element {
  const key = `${step.tool ?? ''} ${step.label}`.toLowerCase()
  if (/search|web|fetch|browse/.test(key)) return <GlobeIcon />
  if (/doc|file|pdf|read/.test(key)) return <FileSearchIcon />
  if (/memory|recall|brain/.test(key)) return <BookOpenIcon />
  if (/calc|math|analy/.test(key)) return <CalculatorIcon />
  if (/date|time|calendar/.test(key)) return <CalendarIcon />
  if (/mail|gmail|outlook/.test(key)) return <MailIcon />
  if (/plan|step/.test(key)) return <ListChecksIcon />
  if (/composio|slack|notion|github|linear|drive/.test(key)) return <PlugIcon />
  return <WrenchIcon />
}

const actions: Record<string, [string, string]> = {
  app_tools: ['Finding app tools', 'Looked up app tools'],
  app_read: ['Reading app data', 'Read app data'],
  web_search: ['Searching the web', 'Searched the web'],
  fetch_page: ['Reading a page', 'Read a page'],
  read_attached_file: ['Reading a file', 'Read a file'],
  search_attached_files: ['Searching files', 'Searched files'],
  memory_search: ['Searching memory', 'Searched memory'],
  calculator: ['Calculating', 'Calculated a result'],
  citation_check: ['Checking citations', 'Checked citations']
}

function action(step: ToolStep, streaming: boolean): string {
  const labels = actions[step.tool ?? '']
  if (!labels) return step.label
  if (step.status === 'failed' || (step.status === 'running' && !streaming))
    return (step.tool ?? step.label).replaceAll('_', ' ')
  return labels[step.status === 'running' ? 0 : 1]
}

export function ToolTrace({ steps, streaming }: { steps?: ToolStep[]; streaming: boolean }): React.JSX.Element | null {
  if (!steps?.length) return null
  const active = streaming && steps.findLast(step => step.status === 'running')
  const descriptions = [...new Set(steps.map(step => action(step, streaming)))]
  const summary = active ? action(active, true) + '…'
    : descriptions.slice(0, 3).join(' · ') + (descriptions.length > 3 ? ' · …' : '')
  const issues = steps.filter(step => step.status === 'failed' || (!streaming && step.status === 'running')).length
  return (
    <div role="group" aria-label="Run steps" className="mb-3 text-xs text-muted-foreground">
      <TraceCollapsible>
        <TraceCollapsibleTrigger className="py-1">
          <WrenchIcon size={14} aria-hidden="true" />
          <span className="min-w-0 truncate">{summary}</span>
          {!!issues && <span className="shrink-0 text-amber-600 dark:text-amber-400">{issues} {issues === 1 ? 'issue' : 'issues'}</span>}
        </TraceCollapsibleTrigger>
        <TraceCollapsibleContent className="ml-1 mt-1 pl-4">
          <Trace className="gap-2">
            {steps.map((step, index) => {
              const running = step.status === 'running' && streaming
              const failed = step.status === 'failed' || (step.status === 'running' && !streaming)
              const appTarget = !failed && (step.tool === 'app_read' || step.tool === 'app_tools') ? step.detail : undefined
              const line = (
                <TraceLine status={running ? 'running' : failed ? 'error' : undefined}>
                  <TraceIcon>{iconFor(step)}</TraceIcon>
                  <TraceTitle>{action(step, streaming)}{appTarget && ' · ' + appTarget}</TraceTitle>
                  {failed && <TraceDescription>{step.status === 'failed' ? 'failed' : 'stopped'}</TraceDescription>}
                </TraceLine>
              )
              return step.detail && !appTarget ? (
                <TraceCollapsible key={index} defaultOpen={failed}>
                  <TraceCollapsibleTrigger>{line}</TraceCollapsibleTrigger>
                  <TraceCollapsibleContent className="text-xs">{step.detail}</TraceCollapsibleContent>
                </TraceCollapsible>
              ) : <div key={index}>{line}</div>
            })}
          </Trace>
        </TraceCollapsibleContent>
      </TraceCollapsible>
    </div>
  )
}
