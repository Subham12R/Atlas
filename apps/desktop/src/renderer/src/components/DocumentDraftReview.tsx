import { useEffect, useRef, useState } from 'react'
import { Check, FileText, Sparkles } from 'lucide-react'
import type { DraftArtifact } from '@/lib/api'
import { cn } from '@/lib/utils'
import { RuneIcon } from '@/components/ui/rune-icon'

const labels: Record<DraftArtifact['kind'], string> = {
  research_brief: 'Research brief',
  comparison: 'Comparison',
  decision_memo: 'Decision memo',
  readme: 'README'
}

type Destination = { token: string; path: string; exists: boolean }

export function DocumentDraftReview({
  draft,
  content,
  onOpenAsPdf
}: {
  draft: DraftArtifact
  content: string
  onOpenAsPdf?: (filename: string, content: string) => void
}): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const [open, setOpen] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [destination, setDestination] = useState<Destination | null>(null)
  const [savedPath, setSavedPath] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open && !element.open) element.showModal()
    if (!open && element.open) element.close()
  }, [open])

  const chooseDestination = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const selected = await window.api.chooseDocumentDestination(draft.id, draft.filename)
      if (!selected.canceled) {
        setDestination({ token: selected.token, path: selected.path, exists: selected.exists })
      }
    } catch {
      setError('Could not select that destination. Choose another Markdown file path.')
    } finally {
      setBusy(false)
    }
  }

  const save = async (): Promise<void> => {
    if (!destination) return
    setBusy(true)
    setError(null)
    try {
      const result = await window.api.saveDocument({
        draftId: draft.id,
        filename: draft.filename,
        content,
        destinationToken: destination.token,
        overwrite: destination.exists
      })
      if (result.status === 'exists') {
        setDestination({ ...destination, exists: true })
        setError('A file now exists at this path. Review the destination and confirm replacement.')
      } else {
        setSavedPath(result.path)
      }
    } catch {
      setError('Could not save this draft. Choose another destination and try again.')
    } finally {
      setBusy(false)
    }
  }

  const wordCount = content.trim() ? content.trim().split(/\s+/).length : 0

  return (
    <section className="mt-3">
      <div className="rounded-2xl border border-black/[0.08] bg-white p-3.5 shadow-[0_4px_20px_rgba(0,0,0,0.03)] dark:border-white/[0.09] dark:bg-card">
        <div className="flex items-start gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-black/[0.04] dark:bg-white/[0.06]">
            <RuneIcon name="glassFileSparkle" size={19} />
          </span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[13.5px] font-semibold text-[#18181B] dark:text-foreground">
                {labels[draft.kind]} draft
              </p>
              <span
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10.5px] font-medium',
                  savedPath
                    ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                    : dismissed
                      ? 'bg-black/[0.05] text-[#71717A] dark:bg-white/[0.07] dark:text-muted-foreground'
                      : 'bg-sky-500/10 text-sky-700 dark:text-sky-300'
                )}
              >
                {savedPath ? (
                  <>
                    <Check size={10} /> Saved
                  </>
                ) : dismissed ? (
                  'Dismissed'
                ) : (
                  'Ready for review'
                )}
              </span>
            </div>
            <p className="mt-0.5 truncate font-mono text-[11px] text-[#71717A] dark:text-muted-foreground">
              {draft.filename} · ~{wordCount} words
            </p>
            {savedPath && (
              <p className="mt-1 truncate text-[11px] text-emerald-700 dark:text-emerald-300">
                Saved to {savedPath}
              </p>
            )}
          </div>
        </div>

        {!dismissed && (
          <div className="mt-3 flex flex-wrap items-center justify-end gap-2 pt-3">
            {!savedPath && (
              <button
                type="button"
                onClick={() => setDismissed(true)}
                className="rounded-lg px-2.5 py-1.5 text-xs font-medium text-[#71717A] hover:bg-black/[0.04] dark:text-muted-foreground dark:hover:bg-white/[0.06]"
              >
                Dismiss
              </button>
            )}
            {onOpenAsPdf && (
              <button
                type="button"
                onClick={() => onOpenAsPdf(draft.filename, content)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-black/[0.08] px-3 py-1.5 text-xs font-medium text-[#27272A] hover:bg-black/[0.04] dark:border-white/[0.1] dark:text-foreground dark:hover:bg-white/[0.06]"
              >
                <FileText size={12} />
                Create PDF
              </button>
            )}
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#18181B] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#27272A] dark:bg-foreground dark:text-card dark:hover:bg-white/90"
            >
              <Sparkles size={12} />
              Review and save {labels[draft.kind]}
            </button>
          </div>
        )}
      </div>

      <dialog
        ref={dialog}
        aria-labelledby={`draft-title-${draft.id}`}
        onClose={() => setOpen(false)}
        className="fixed inset-0 m-auto max-h-[90vh] w-[min(48rem,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-black/[0.08] bg-white p-0 text-[#18181B] shadow-2xl backdrop:bg-black/60 dark:border-white/[0.1] dark:bg-card dark:text-foreground"
      >
        <div className="flex max-h-[90vh] flex-col gap-4 p-5">
          <header className="flex items-start justify-between gap-4 pb-3">
            <div>
              <h2 id={`draft-title-${draft.id}`} className="text-base font-semibold">Review document draft</h2>
              <p className="mt-0.5 font-mono text-xs text-[#71717A] dark:text-muted-foreground">{draft.filename} · {labels[draft.kind]}</p>
            </div>
            <form method="dialog">
              <button value="close" className="rounded-lg px-2.5 py-1 text-xs font-medium text-[#71717A] hover:bg-black/[0.05] dark:text-muted-foreground dark:hover:bg-white/[0.08]">Close</button>
            </form>
          </header>
          <pre className="max-h-[55vh] overflow-auto whitespace-pre-wrap rounded-xl border border-black/[0.06] bg-[#FAFAFA] p-4 text-xs leading-relaxed dark:border-white/[0.07] dark:bg-background">{content}</pre>
          <div className="space-y-2 text-xs">
            {destination ? (
              <p className="break-all text-[#71717A] dark:text-muted-foreground">Destination: {destination.path}</p>
            ) : <p className="text-[#71717A] dark:text-muted-foreground">No file is written until you choose a destination and confirm.</p>}
            {destination?.exists && !savedPath && (
              <p className="font-medium text-amber-700 dark:text-amber-300">This file already exists. The next action will replace it.</p>
            )}
            {savedPath && <p role="status" className="break-all text-emerald-700 dark:text-emerald-300">Saved to {savedPath}</p>}
            {error && <p role="alert" className="text-red-600 dark:text-red-400">{error}</p>}
          </div>
          <footer className="flex flex-wrap justify-end gap-2 pt-3">
            <button type="button" disabled={busy || !!savedPath} onClick={() => void chooseDestination()}
              className="rounded-lg border border-black/[0.08] px-3 py-2 text-xs font-medium hover:bg-black/[0.04] disabled:opacity-50 dark:border-white/[0.1] dark:hover:bg-white/[0.06]">
              Choose destination
            </button>
            {destination && !savedPath && (
              <button type="button" disabled={busy} onClick={() => void save()}
                className="rounded-lg bg-[#18181B] px-3 py-2 text-xs font-medium text-white disabled:opacity-50 dark:bg-foreground dark:text-card">
                {busy ? 'Saving…' : destination.exists ? 'Confirm replace' : 'Confirm save'}
              </button>
            )}
          </footer>
        </div>
      </dialog>
    </section>
  )
}
