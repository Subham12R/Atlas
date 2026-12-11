import * as React from 'react'
import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import * as DialogPrimitive from '@radix-ui/react-dialog'
import { HugeiconsIcon } from '@hugeicons/react'
import { Csv01Icon, File01Icon, Pdf01Icon, SourceCodeIcon } from '@hugeicons/core-free-icons'
import { ApiError, friendlyErrorMessage, getConnections, getVoiceSettings, transcribeAudio, type ConnectionsStatus, type DraftKind, type Toolkit } from '@/lib/api'
import { bytesToBase64, toWav16k } from '@/lib/wav'

import { connectToolkit, toolkitMeta } from '@/lib/connections'
import ConnectTools, { ToolkitTile } from '@/components/ConnectTools'
import { AudioLines, BookOpen, Check, ChevronRight, Code2, FileText, Globe, GraduationCap, ImagePlus, ListChecks, MoreHorizontal, Upload, Wrench } from 'lucide-react'
import { INTENT_OPTIONS, requestForIntent, type ChatIntent } from '@/lib/chat-intent'
import { attachmentLimitError } from '@/lib/attachment-limits.mjs'
import { MAX_PDF_BYTES, PdfTextError, extractPdfText, isPdf } from '@/lib/pdf-text'
import type { ExecutionMode } from '@/lib/modes'
/** A voice problem worth showing as written (permission, missing download). */
class VoiceError extends Error {}

// --- Utility Function & Radix Primitives ---
type ClassValue = string | number | boolean | null | undefined
function cn(...inputs: ClassValue[]): string {
  return inputs.filter(Boolean).join(' ')
}

const TooltipProvider = TooltipPrimitive.Provider
const Tooltip = TooltipPrimitive.Root
const TooltipTrigger = TooltipPrimitive.Trigger
const TooltipContent = React.forwardRef<
  React.ElementRef<typeof TooltipPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content> & { showArrow?: boolean }
>(({ className, sideOffset = 4, showArrow = false, ...props }, ref) => (
  <TooltipPrimitive.Portal>
    <TooltipPrimitive.Content
      ref={ref}
      sideOffset={sideOffset}
      className={cn(
        'relative z-50 max-w-[280px] rounded-md bg-popover text-popover-foreground px-1.5 py-1 text-xs animate-in fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 border border-border shadow-md',
        className
      )}
      {...props}
    >
      {props.children}
      {showArrow && <TooltipPrimitive.Arrow className="-my-px fill-popover" />}
    </TooltipPrimitive.Content>
  </TooltipPrimitive.Portal>
))
TooltipContent.displayName = TooltipPrimitive.Content.displayName

const Popover = PopoverPrimitive.Root
const PopoverTrigger = PopoverPrimitive.Trigger
const PopoverContent = React.forwardRef<
  React.ElementRef<typeof PopoverPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof PopoverPrimitive.Content>
>(({ className, align = 'center', sideOffset = 4, ...props }, ref) => (
  <PopoverPrimitive.Portal>
    <PopoverPrimitive.Content
      ref={ref}
      align={align}
      sideOffset={sideOffset}
      className={cn(
        'z-50 w-64 rounded-xl bg-[#FFFFFF] dark:bg-card border border-[#E4E4E7] dark:border-[#27272A] p-2 text-[#27272A] dark:text-foreground shadow-md outline-none animate-in data-[state=open]:fade-in-0 data-[state=closed]:fade-out-0 data-[state=open]:zoom-in-95 data-[state=closed]:zoom-out-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
        className
      )}
      {...props}
    />
  </PopoverPrimitive.Portal>
))
PopoverContent.displayName = PopoverPrimitive.Content.displayName

const Dialog = DialogPrimitive.Root
const DialogPortal = DialogPrimitive.Portal
const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    className={cn(
      'fixed inset-0 z-50 bg-black/60 backdrop-blur-sm data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0',
      className
    )}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content>
>(({ className, children, ...props }, ref) => (
  <DialogPortal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={ref}
      className={cn(
        'fixed left-[50%] top-[50%] z-50 grid w-full max-w-[90vw] md:max-w-[800px] translate-x-[-50%] translate-y-[-50%] gap-4 border-none bg-transparent p-0 shadow-none duration-300 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95',
        className
      )}
      {...props}
    >
      <div className="relative bg-card dark:bg-[#303030] rounded-[28px] overflow-hidden shadow-2xl p-1">
        {children}
        <DialogPrimitive.Close className="absolute right-3 top-3 z-10 rounded-full bg-background/50 dark:bg-[#303030] p-1 hover:bg-accent dark:hover:bg-[#515151] transition-all cursor-pointer">
          <XIcon className="h-5 w-5 text-muted-foreground dark:text-gray-200 hover:text-foreground dark:hover:text-white" />
          <span className="sr-only">Close</span>
        </DialogPrimitive.Close>
      </div>
    </DialogPrimitive.Content>
  </DialogPortal>
))
DialogContent.displayName = DialogPrimitive.Content.displayName

// --- SVG Icon Components ---
const PlusIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    {...props}
  >
    <path
      d="M12 5V19"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <path
      d="M5 12H19"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
  </svg>
)
const SendIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
    {...props}
  >
    <path d="M12 5.25L12 18.75" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
    <path
      d="M18.75 12L12 5.25L5.25 12"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
    />
  </svg>
)

const XIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <line x1="18" y1="6" x2="6" y2="18" />
    <line x1="6" y1="6" x2="18" y2="18" />
  </svg>
)
const MicIcon = (props: React.SVGProps<SVGSVGElement>) => (
  <svg
    width="24"
    height="24"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.5"
    strokeLinecap="round"
    strokeLinejoin="round"
    {...props}
  >
    <path d="M12 1a3 3 0 0 0-3 3v8a3 3 0 0 0 6 0V4a3 3 0 0 0-3-3z" />
    <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
    <line x1="12" y1="19" x2="12" y2="23" />
  </svg>
)

export interface FileAttachment {
  kind: 'file'
  id: string
  name: string
  content: string
  size: number
}

export interface ImageAttachment {
  kind: 'image'
  id: string
  name: string
  dataUrl: string
}

export type Attachment = FileAttachment | ImageAttachment

// Extensions read as plain text and inlined into the prompt -- covers common
// docs/notes/config/source files.
const TEXT_FILE_EXTENSIONS = [
  '.md',
  '.txt',
  '.csv',
  '.json',
  '.log',
  '.yaml',
  '.yml',
  '.py',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.html',
  '.css',
  '.sql',
  '.java',
  '.c',
  '.cpp',
  '.go',
  '.rs',
  '.sh'
]

const CODE_FILE_EXTENSIONS = [
  '.py',
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.html',
  '.css',
  '.sql',
  '.java',
  '.c',
  '.cpp',
  '.go',
  '.rs',
  '.sh',
  '.json',
  '.yaml',
  '.yml'
]

function isTextFile(file: File): boolean {
  const lower = file.name.toLowerCase()
  return TEXT_FILE_EXTENSIONS.some((ext) => lower.endsWith(ext)) || file.type.startsWith('text/')
}

/** Small icon per file type for the attachment block -- images get a real
 * thumbnail instead (see the render of `kind === 'image'` attachments).
 * Exported so ChatArea can render the same icon for a sent message's blocks. */
export function fileIcon(name: string) {
  const lower = name.toLowerCase()
  if (lower.endsWith('.csv')) return Csv01Icon
  if (lower.endsWith('.pdf')) return Pdf01Icon
  if (CODE_FILE_EXTENSIONS.some((ext) => lower.endsWith(ext))) return SourceCodeIcon
  return File01Icon
}

interface PromptBoxProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  onSubmitPrompt?: (
    text: string,
    selectedTool: string | null,
    attachments: Attachment[],
    mode: ExecutionMode,
    draftKind: DraftKind,
    connectedApps?: string[]
  ) => void
  /** A response is currently being generated -- typing stays enabled, but the
   * send button becomes a Stop button instead of being disabled outright. */
  isBusy?: boolean
  onStop?: () => void
  modelPicker?: React.ReactNode
  /** Shown beside the model picker, e.g. the context-window ring. */
  contextMeter?: React.ReactNode
  canSend?: boolean
  toolCallsAvailable?: boolean
  imageGenerationAvailable?: boolean
  intent?: ChatIntent
  onIntentChange?: (intent: ChatIntent) => void
  draftKind?: DraftKind
  onDraftKindChange?: (kind: DraftKind) => void
  /** Text to insert at the start of the box; a new `id` inserts again. */
  prefill?: { text: string; id: number }
  /** Opens Connections settings when clicking an unconnected plugin. */
  onOpenConnections?: () => void
}

// Qwen-style "+" menu: the common modes up front, the rest under "More".
const PRIMARY_INTENTS: { id: ChatIntent; label: string; hint?: string; icon: React.ReactNode }[] = [
  { id: 'plan', label: 'Agent mode', hint: 'Plans the work, then gets it done', icon: <ListChecks /> },
  { id: 'createMarkdown', label: 'Create Markdown', hint: 'Attach a .md file', icon: <FileText /> },
  { id: 'createPdf', label: 'Create PDF', hint: 'Attach a printable file', icon: <FileText /> },
  { id: 'generateImage', label: 'Create image', icon: <ImagePlus /> },
  { id: 'searchWeb', label: 'Web search', icon: <Globe /> },
  { id: 'deepResearch', label: 'Deep research', icon: <GraduationCap /> }
]
const MORE_INTENTS: { id: ChatIntent; label: string; hint?: string; icon: React.ReactNode }[] = [
  { id: 'coding', label: 'Coding', icon: <Code2 /> },
  { id: 'documentation', label: 'Documentation', icon: <BookOpen /> },
  { id: 'draftDocument', label: 'Draft document', hint: 'Brief, comparison, memo, README', icon: <FileText /> }
]

function MenuRow({ icon, label, hint, onClick, active, disabled, title, trailing, inset }: {
  icon: React.ReactNode
  label: string
  hint?: string
  onClick: () => void
  active?: boolean
  disabled?: boolean
  title?: string
  trailing?: React.ReactNode
  inset?: boolean
}): React.JSX.Element {
  return (
    <button type="button" onClick={onClick} disabled={disabled} title={title} aria-pressed={active}
      className={cn('flex h-10 w-full cursor-pointer items-center gap-3 rounded-xl px-3 text-left text-[13.5px] text-[#18181B] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-45 dark:text-foreground dark:hover:bg-muted [&>svg]:h-4 [&>svg]:w-4 [&>svg]:shrink-0 [&>svg]:text-[#52525B] dark:[&>svg]:text-[#A1A1AA]',
        inset && 'pl-6', active && 'bg-[#F4F4F5] dark:bg-muted')}>
      {icon}
      <span className="truncate">{label}</span>
      {hint && <span className="truncate text-xs text-[#A1A1AA]">{hint}</span>}
      <span className="ml-auto flex items-center">{active ? <Check className="h-4 w-4" /> : trailing}</span>
    </button>
  )
}

/** Live microphone level as a scrolling bar waveform: newest sample on the right, faded at both ends. */
function VoiceBars({ analyser }: { analyser: AnalyserNode | null }): React.JSX.Element {
  const canvasRef = React.useRef<HTMLCanvasElement>(null)
  React.useEffect(() => {
    const canvas = canvasRef.current
    const ctx = canvas?.getContext('2d')
    if (!canvas || !ctx) return
    const BAR = 2, GAP = 3
    let levels: number[] = []
    let frame = 0
    let last = 0
    const samples = analyser ? new Uint8Array(analyser.fftSize) : null
    const draw = (time: number): void => {
      frame = requestAnimationFrame(draw)
      const dpr = window.devicePixelRatio || 1
      const width = canvas.clientWidth
      const height = canvas.clientHeight
      if (canvas.width !== Math.round(width * dpr)) { canvas.width = Math.round(width * dpr); canvas.height = Math.round(height * dpr) }
      const count = Math.max(1, Math.floor(width / (BAR + GAP)))
      if (time - last > 45) {
        last = time
        let level = 0.08
        if (analyser && samples) {
          analyser.getByteTimeDomainData(samples)
          let sum = 0
          for (const v of samples) sum += ((v - 128) / 128) ** 2
          level = Math.min(1, Math.max(0.08, Math.sqrt(sum / samples.length) * 4.5))
        }
        levels = [...levels, level].slice(-count)
      }
      while (levels.length < count) levels.unshift(0.06)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, width, height)
      const color = getComputedStyle(canvas).color
      levels.forEach((lv, i) => {
        const edge = Math.min(i, count - 1 - i) / Math.max(1, count * 0.12)
        ctx.globalAlpha = Math.min(1, 0.15 + edge)
        ctx.fillStyle = color
        const h = Math.max(2, lv * height)
        ctx.fillRect(i * (BAR + GAP), (height - h) / 2, BAR, h)
      })
    }
    frame = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(frame)
  }, [analyser])
  return <canvas ref={canvasRef} aria-hidden="true" className="h-7 min-w-0 flex-1 text-[#18181B] dark:text-foreground" />
}

// --- The Final, Self-Contained PromptBox Component ---
export const PromptBox = React.forwardRef<HTMLTextAreaElement, PromptBoxProps>(
  ({ className, onSubmitPrompt, isBusy, onStop, modelPicker, contextMeter, canSend = true, toolCallsAvailable = false,
    imageGenerationAvailable = true, intent: intentProp, onIntentChange, draftKind: draftKindProp, onDraftKindChange, prefill, onOpenConnections, ...props }, ref) => {
    const internalTextareaRef = React.useRef<HTMLTextAreaElement>(null)
    const fileInputRef = React.useRef<HTMLInputElement>(null)
    const pendingTextFiles = React.useRef<File[]>([])
    const [readingPdfs, setReadingPdfs] = React.useState<string[]>([])
    const [value, setValue] = React.useState('')
    const [attachments, setAttachments] = React.useState<Attachment[]>([])
    const [internalIntent, setInternalIntent] = React.useState<ChatIntent>('auto')
    const [internalDraftKind, setInternalDraftKind] = React.useState<DraftKind>('research_brief')
    const intent = intentProp ?? internalIntent
    const draftKind = draftKindProp ?? internalDraftKind
    const { tool: selectedTool, mode } = requestForIntent(intent)
    const setIntent = (next: ChatIntent): void => {
      if (intentProp === undefined) setInternalIntent(next)
      onIntentChange?.(next)
    }
    const setDraftKind = (next: DraftKind): void => {
      if (draftKindProp === undefined) setInternalDraftKind(next)
      onDraftKindChange?.(next)
    }
    const [isPopoverOpen, setIsPopoverOpen] = React.useState(false)
    const [showMore, setShowMore] = React.useState(false)
    const [connections, setConnections] = React.useState<ConnectionsStatus | null>(null)
    const [activePlugins, setActivePlugins] = React.useState<Toolkit[]>([])

    React.useEffect(() => {
      if (typeof window === 'undefined' || typeof window.api?.getBackendConnection !== 'function') return
      let live = true
      const load = (): void => {
        getConnections()
          .then((s) => { if (live && Array.isArray(s?.toolkits)) setConnections(s) })
          .catch(() => {})
      }
      load()
      window.addEventListener('connections:updated', load)
      return () => {
        live = false
        window.removeEventListener('connections:updated', load)
      }
    }, [])

    const sortedPlugins = React.useMemo(() => {
      const list = connections?.toolkits ?? []
      return [...list].sort((a, b) => Number(b.connected) - Number(a.connected))
    }, [connections])

    const handlePluginClick = async (tk: Toolkit): Promise<void> => {
      if (tk.connected) {
        const exists = activePlugins.some((p) => p.slug === tk.slug)
        setActivePlugins((prev) => exists ? prev.filter((p) => p.slug !== tk.slug) : [...prev, tk])
        if (!exists && toolCallsAvailable && intent === 'auto') setIntent('safeTools')
        setIsPopoverOpen(false)
        return
      }
      setIsPopoverOpen(false)
      if (!connections?.configured) {
        onOpenConnections?.()
        return
      }
      const ok = await connectToolkit(tk)
      if (ok) {
        window.dispatchEvent(new Event('connections:updated'))
        setActivePlugins((prev) => (prev.some((p) => p.slug === tk.slug) ? prev : [...prev, { ...tk, connected: true }]))
        if (toolCallsAvailable && intent === 'auto') setIntent('safeTools')
      }
    }
    const discardRecording = React.useRef(false)
    const voiceSendRef = React.useRef(false)
    const [analyser, setAnalyser] = React.useState<AnalyserNode | null>(null)
    const audioCtxRef = React.useRef<AudioContext | null>(null)
    const [expandedImage, setExpandedImage] = React.useState<string | null>(null)
    const [isRecording, setIsRecording] = React.useState(false)
    const [isTranscribing, setIsTranscribing] = React.useState(false)
    const [voiceError, setVoiceError] = React.useState<string | null>(null)
    const [fileError, setFileError] = React.useState<string | null>(null)
    const mediaRecorderRef = React.useRef<MediaRecorder | null>(null)
    const audioChunksRef = React.useRef<Blob[]>([])
    const baseValueRef = React.useRef('')

    React.useImperativeHandle(ref, () => internalTextareaRef.current!, [])

    // Insert (never replace) so a quoted selection keeps what the user typed.
    const [appliedPrefill, setAppliedPrefill] = React.useState(prefill?.id)
    if (prefill && prefill.id !== appliedPrefill) {
      setAppliedPrefill(prefill.id)
      setValue((current) => prefill.text + current)
    }
    const focusedPrefill = React.useRef(prefill?.id)
    React.useEffect(() => {
      const textarea = internalTextareaRef.current
      if (!prefill || !textarea || focusedPrefill.current === prefill.id) return
      focusedPrefill.current = prefill.id
      textarea.focus()
      textarea.setSelectionRange(prefill.text.length, prefill.text.length)
    }, [prefill])

    React.useEffect(() => {
      return () => {
        mediaRecorderRef.current?.stream.getTracks().forEach((t) => t.stop())
      }
    }, [])

    /** Turn the recording into text with the engine chosen in Settings > Providers > Voice:
     * macOS speech recognition (in the app), Whisper on this computer, or Groq Whisper. */
    const recognize = async (blob: Blob): Promise<string> => {
      const settings = await getVoiceSettings().catch(() => null)
      const engine = settings?.engine ?? 'groq'
      if (engine === 'apple' || engine === 'whisper') {
        const wav = await toWav16k(blob)
        if (engine === 'apple') {
          const result = await window.api.dictate(wav, navigator.language)
          if ('error' in result) throw new VoiceError(result.error)
          return result.text
        }
        if (!settings?.whisper.installed) {
          throw new VoiceError('Whisper isn\'t downloaded yet. Download it in Settings > Providers > Voice.')
        }
        return (await transcribeAudio(bytesToBase64(wav), 'audio/wav', 'whisper')).text
      }
      const base64 = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader()
        reader.onloadend = () => resolve((reader.result as string).split(',')[1] || '')
        reader.onerror = reject
        reader.readAsDataURL(blob)
      })
      return (await transcribeAudio(base64, blob.type.split(';')[0] || 'audio/webm', 'groq')).text
    }

    const handleTranscription = async (blob: Blob): Promise<void> => {
      setIsTranscribing(true)
      try {
        const text = await recognize(blob)
        if (text && voiceSendRef.current && canSend && onSubmitPrompt) {
          // Voice mode: what was said is sent straight away.
          onSubmitPrompt(text.trim(), selectedTool, attachments, mode, draftKind, activePlugins.map(p => p.name))
          setAttachments([])
        } else if (text) {
          const base = baseValueRef.current
          const spacer = base && !base.endsWith(' ') ? ' ' : ''
          setValue(base + spacer + text)
        }
      } catch (err) {
        setVoiceError(
          err instanceof VoiceError ? err.message
          : err instanceof ApiError && err.status === 400 && /groq/i.test(err.message)
            ? 'Add a Groq key in Settings > Providers > Voice, or switch voice to macOS or Whisper there.'
            : friendlyErrorMessage(err, 'Voice typing failed. Please try again.')
        )
      } finally {
        setIsTranscribing(false)
      }
    }

    const handleMicClick = async (voiceMode = false): Promise<void> => {
      voiceSendRef.current = voiceMode
      if (isRecording) {
        mediaRecorderRef.current?.stop()
        return
      }

      setVoiceError(null)
      let stream: MediaStream
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        setVoiceError('Microphone access was denied.')
        return
      }

      baseValueRef.current = value
      audioChunksRef.current = []
      discardRecording.current = false

      try {
        const audioCtx = new AudioContext()
        const node = audioCtx.createAnalyser()
        node.fftSize = 1024
        audioCtx.createMediaStreamSource(stream).connect(node)
        audioCtxRef.current = audioCtx
        setAnalyser(node)
      } catch {
        setAnalyser(null)
      }

      const recorder = new MediaRecorder(stream)
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) audioChunksRef.current.push(e.data)
      }
      recorder.onstop = () => {
        stream.getTracks().forEach((t) => t.stop())
        void audioCtxRef.current?.close()
        audioCtxRef.current = null
        setAnalyser(null)
        setIsRecording(false)
        if (discardRecording.current) return
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' })
        if (blob.size > 0) handleTranscription(blob)
      }

      mediaRecorderRef.current = recorder
      setIsRecording(true)
      recorder.start()
    }

    const stopRecording = (discard: boolean): void => {
      discardRecording.current = discard
      mediaRecorderRef.current?.stop()
    }

    React.useLayoutEffect(() => {
      const textarea = internalTextareaRef.current
      if (textarea) {
        textarea.style.height = 'auto'
        const maxHeight = 200
        const scrollHeight = textarea.scrollHeight
        textarea.style.height = `${Math.min(scrollHeight, maxHeight)}px`
        textarea.style.overflowY = scrollHeight > maxHeight ? 'auto' : 'hidden'
      }
    }, [value])

    const handleInputChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setValue(e.target.value)
      if (props.onChange) props.onChange(e)
    }

    const handlePlusClick = () => {
      fileInputRef.current?.click()
    }

    const handleFileChange = (event: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(event.target.files || [])
      const pdfs = files.filter(isPdf)
      const selected = files.filter((file) => !file.type.startsWith('image/') && !isPdf(file) && isTextFile(file))
      // e.g. Word or Excel: say so instead of silently dropping the file.
      const unsupported = files.filter(
        (file) => !file.type.startsWith('image/') && !isPdf(file) && !isTextFile(file)
      )
      // A PDF counts toward the file limit; its size limit applies to the extracted text.
      const error =
        attachmentLimitError([...selected, ...pdfs.map((pdf) => new File([], pdf.name))], [
          ...attachments.filter((att): att is FileAttachment => att.kind === 'file'),
          ...pendingTextFiles.current
        ]) ??
        (pdfs.some((pdf) => pdf.size > MAX_PDF_BYTES) ? 'Each PDF must be at most 25 MiB.' : null)
      setFileError(
        error ??
          (unsupported.length
            ? `Can't attach ${unsupported.map((file) => file.name).join(', ')}. Atlas reads PDF, text, code and image files; Office files aren't supported yet.`
            : null)
      )
      event.target.value = ''
      if (error) return
      for (const pdf of pdfs) {
        // Zero-size placeholder: holds the file slot and blocks sending until the text is in.
        const placeholder = new File([], pdf.name)
        pendingTextFiles.current.push(placeholder)
        setReadingPdfs((prev) => [...prev, pdf.name])
        void pdf
          .arrayBuffer()
          .then(extractPdfText)
          .then(({ text }) => {
            const size = new Blob([text]).size
            if (size > 5 * 1024 * 1024) {
              setFileError(`${pdf.name} has more than 5 MiB of text; attach a shorter PDF.`)
              return
            }
            setAttachments((prev) => [
              ...prev,
              { kind: 'file', id: crypto.randomUUID(), name: pdf.name, content: text, size }
            ])
          })
          .catch((err) => {
            setFileError(
              `${pdf.name}: ${err instanceof PdfTextError ? err.message : 'could not read this PDF.'}`
            )
          })
          .finally(() => {
            pendingTextFiles.current = pendingTextFiles.current.filter((pending) => pending !== placeholder)
            setReadingPdfs((prev) => prev.filter((_, index) => index !== prev.indexOf(pdf.name)))
          })
      }
      for (const file of files) {
        const id = crypto.randomUUID()
        if (file.type.startsWith('image/')) {
          const reader = new FileReader()
          reader.onloadend = () => {
            setAttachments((prev) => [
              ...prev,
              { kind: 'image', id, name: file.name, dataUrl: reader.result as string }
            ])
          }
          reader.readAsDataURL(file)
        } else if (isTextFile(file)) {
          pendingTextFiles.current.push(file)
          const reader = new FileReader()
          reader.onloadend = () => {
            pendingTextFiles.current = pendingTextFiles.current.filter((pending) => pending !== file)
            if (typeof reader.result !== 'string') {
              setFileError(`Could not read ${file.name}.`)
              return
            }
            const content = reader.result
            setAttachments((prev) => [
              ...prev,
              { kind: 'file', id, name: file.name, content, size: file.size }
            ])
          }
          reader.readAsText(file)
        }
      }
    }

    const handleRemoveAttachment = (id: string) => {
      setAttachments((prev) => prev.filter((a) => a.id !== id))
    }

    const handleSend = () => {
      if (pendingTextFiles.current.length > 0) {
        setFileError('Wait for selected files to finish loading.')
        return
      }
      if (!canSend || (!value.trim() && attachments.length === 0)) return
      if (intent === 'safeTools' && !toolCallsAvailable) {
        setFileError('This model cannot use safe tools. Choose a supported model or another intent.')
        return
      }
      if (intent === 'generateImage' && !imageGenerationAvailable) {
        setFileError('Image generation requires OpenAI or Gemini. Choose one of those providers or another intent.')
        return
      }
      if (onSubmitPrompt) {
        if (activePlugins.length) onSubmitPrompt(value.trim(), selectedTool, attachments, mode, draftKind, activePlugins.map(p => p.name))
        else onSubmitPrompt(value.trim(), selectedTool, attachments, mode, draftKind)
      }
      setValue('')
      setAttachments([])
      setActivePlugins([])
      setFileError(null)
      if (intent === 'generateImage' || intent === 'createPdf' || intent === 'createMarkdown') setIntent('auto')
      if (internalTextareaRef.current) {
        internalTextareaRef.current.style.height = 'auto'
      }
    }

    const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        handleSend()
      }
      if (props.onKeyDown) props.onKeyDown(e)
    }

    const hasValue = value.trim().length > 0 || attachments.length > 0
    const generatingImage = intent === 'generateImage'
    const creatingPdf = intent === 'createPdf'

    return (
      <div
        className={cn(
          'flex w-full min-w-0 flex-col rounded-[21px] bg-card p-[3px] text-left shadow-[0_2px_12px_rgba(0,0,0,0.06)] ring-1 ring-border/55 transition-shadow focus-within:ring-ring/45 dark:bg-muted/65',
          className
        )}
      >
        <div className="min-w-0 rounded-[18px] bg-background px-3 py-3 shadow-sm dark:bg-card">
        <input
          type="file"
          multiple
          ref={fileInputRef}
          onChange={handleFileChange}
          className="hidden"
          accept={`image/*,.pdf,application/pdf,${TEXT_FILE_EXTENSIONS.join(',')}`}
        />

        {fileError && <p role="alert" className="px-2 text-xs text-red-600">{fileError}</p>}
        {readingPdfs.length > 0 && (
          <p role="status" className="px-2 text-xs text-muted-foreground">
            Reading {readingPdfs.join(', ')}…
          </p>
        )}
        {attachments.length > 0 && (
          <div className="flex flex-wrap items-end gap-1.5 px-1 pt-1 mb-1">
            {attachments.map((att) =>
              att.kind === 'image' ? (
                <div key={att.id} className="relative w-fit rounded-[1rem]">
                  <button
                    type="button"
                    className="transition-transform cursor-pointer"
                    onClick={() => setExpandedImage(att.dataUrl)}
                  >
                    <img
                      src={att.dataUrl}
                      alt={att.name}
                      className="h-14 w-14 rounded-[1rem] object-cover"
                    />
                  </button>
                  <button
                    onClick={() => handleRemoveAttachment(att.id)}
                    className="absolute right-1 top-1 z-10 flex h-4 w-4 items-center justify-center rounded-full bg-white/50 dark:bg-[#303030] text-black dark:text-white transition-colors hover:bg-accent dark:hover:bg-[#515151] cursor-pointer"
                    aria-label={`Remove ${att.name}`}
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </div>
              ) : (
                <div
                  key={att.id}
                  className="flex items-center gap-1.5 rounded-lg bg-accent dark:bg-[#3a3a3a] pl-2 pr-1.5 py-1 text-xs text-foreground dark:text-white"
                >
                  <HugeiconsIcon icon={fileIcon(att.name)} size={14} />
                  <span className="max-w-[160px] truncate">{att.name}</span>
                  <button
                    onClick={() => handleRemoveAttachment(att.id)}
                    className="flex h-4 w-4 items-center justify-center rounded-full hover:bg-black/10 dark:hover:bg-white/10 cursor-pointer"
                    aria-label={`Remove ${att.name}`}
                  >
                    <XIcon className="h-3 w-3" />
                  </button>
                </div>
              )
            )}
          </div>
        )}

        <Dialog open={!!expandedImage} onOpenChange={(open) => !open && setExpandedImage(null)}>
          <DialogContent>
            {expandedImage && (
              <img
                src={expandedImage}
                alt="Full size preview"
                className="w-full max-h-[95vh] object-contain rounded-[24px]"
              />
            )}
          </DialogContent>
        </Dialog>

        {selectedTool === 'draftDocument' && (
          <label className="flex items-center gap-2 px-2 pb-2 text-xs text-muted-foreground">
            Template
            <select value={draftKind} onChange={(event) => setDraftKind(event.target.value as DraftKind)}
              className="rounded-md border border-border bg-background px-2 py-1 text-foreground">
              <option value="research_brief">Research brief</option>
              <option value="comparison">Comparison</option>
              <option value="decision_memo">Decision memo</option>
              <option value="readme">README</option>
            </select>
          </label>
        )}
        {isRecording ? (
          <div className="flex flex-col gap-1 px-1">
            <p className="px-2.5 pt-1.5 text-[15px] text-[#A1A1AA]" aria-live="polite">I&apos;m listening</p>
            <div className="flex h-10 items-center gap-3">
            <button type="button" onClick={() => stopRecording(true)} aria-label="Cancel voice typing"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-[#52525B] hover:bg-[#F4F4F5] dark:text-muted-foreground dark:hover:bg-muted">
              <XIcon className="h-4 w-4" />
            </button>
            <VoiceBars analyser={analyser} />
            <button type="button" onClick={() => stopRecording(false)} aria-label="Finish voice typing"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#18181B] text-white hover:bg-[#27272A] dark:bg-white dark:text-black">
              <Check className="h-4 w-4" />
            </button>
            </div>
          </div>
        ) : (
        <div className="flex flex-col">
          <textarea
            ref={internalTextareaRef}
            rows={1}
            value={value}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            placeholder={
              generatingImage
                ? 'Describe the image to generate...'
                : creatingPdf
                  ? 'Describe the PDF to create…'
                  : intent === 'createMarkdown' ? 'Describe the Markdown file to create…' : 'Message Atlas...'
            }
            className="custom-scrollbar w-full min-h-[54px] resize-none overflow-y-hidden border-0 bg-transparent px-2 pt-1 pb-2 text-[15px] leading-6 text-[#18181B] placeholder:text-[#A1A1AA] focus:ring-0 focus-visible:outline-none dark:text-foreground dark:placeholder:text-[#71717A]"
            {...props}
          />

          <div className="flex flex-wrap items-center gap-2 pt-1">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              <Popover open={isPopoverOpen} onOpenChange={(open) => { setIsPopoverOpen(open); if (!open) setShowMore(false) }}>
                <PopoverTrigger asChild>
                  <button type="button" aria-label="Add files and tools"
                    className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-border/60 text-[#27272A] transition-colors hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-ring data-[state=open]:bg-[#F4F4F5] dark:text-foreground dark:hover:bg-muted dark:data-[state=open]:bg-[#27272A]">
                    <PlusIcon className="h-5 w-5" />
                  </button>
                </PopoverTrigger>
                <PopoverContent side="bottom" align="start" sideOffset={10} aria-label="Files and tools"
                  className="!animate-none w-[min(30rem,calc(100vw-2rem))] rounded-2xl border border-black/[0.08] bg-white p-1.5 shadow-[0_12px_40px_rgba(0,0,0,0.08)] dark:border-white/[0.09] dark:bg-card">
                  <p className="px-3 pb-1 pt-1.5 text-[11px] font-medium text-[#A1A1AA]">Add</p>
                  <MenuRow icon={<Upload />} label="Upload attachment" hint="file, image, PDF"
                    onClick={() => { setIsPopoverOpen(false); handlePlusClick() }} />
                  {PRIMARY_INTENTS.map((item) => (
                    <MenuRow key={item.id} icon={item.icon} label={item.label} hint={item.hint} active={intent === item.id}
                      disabled={item.id === 'generateImage' && !imageGenerationAvailable}
                      title={item.id === 'generateImage' && !imageGenerationAvailable ? 'Image generation requires OpenAI or Gemini' : undefined}
                      onClick={() => { setIntent(intent === item.id ? 'auto' : item.id); setIsPopoverOpen(false); setFileError(null) }} />
                  ))}
                  <MenuRow icon={<MoreHorizontal />} label="More" trailing={<ChevronRight className={cn('h-4 w-4 text-[#A1A1AA] transition-transform', showMore && 'rotate-90')} />}
                    onClick={() => setShowMore((open) => !open)} />
                  {showMore && MORE_INTENTS.map((item) => (
                    <MenuRow key={item.id} icon={item.icon} label={item.label} hint={item.hint} active={intent === item.id} inset
                      onClick={() => { setIntent(intent === item.id ? 'auto' : item.id); setIsPopoverOpen(false); setFileError(null) }} />
                  ))}
                  {sortedPlugins.length > 0 && (
                    <>

                      <div className="flex items-center justify-between px-3 pb-1 pt-1">
                        <span className="text-[11px] font-medium text-[#A1A1AA]">Plugins</span>
                        {onOpenConnections && (
                          <button
                            type="button"
                            onClick={() => { setIsPopoverOpen(false); onOpenConnections() }}
                            className="text-[11px] text-[#71717A] hover:text-[#18181B] dark:text-muted-foreground dark:hover:text-foreground"
                          >
                            {connections?.configured ? 'Manage' : 'Set up Composio'}
                          </button>
                        )}
                      </div>
                      <div className="max-h-52 overflow-y-auto" role="group" aria-label="Plugins">
                        {sortedPlugins.map((tk) => {
                          const picked = activePlugins.some((p) => p.slug === tk.slug)
                          return (
                            <MenuRow
                              key={tk.slug}
                              icon={<ToolkitTile toolkit={tk} size={20} />}
                              label={tk.name}
                              hint={toolkitMeta(tk.slug).description}
                              active={picked}
                              trailing={
                                !picked && (
                                  <span className="text-[10.5px] font-medium text-[#A1A1AA]">
                                    {tk.connected ? 'Ready' : 'Connect'}
                                  </span>
                                )
                              }
                              onClick={() => void handlePluginClick(tk)}
                            />
                          )
                        })}
                      </div>
                    </>
                  )}

                  <label title={toolCallsAvailable ? undefined : 'Selected model cannot choose tools; use Web search or Research'}
                    className={cn('flex h-10 items-center gap-3 rounded-xl px-3 text-[13.5px] text-[#18181B] dark:text-foreground',
                      toolCallsAvailable ? 'cursor-pointer hover:bg-[#F4F4F5] dark:hover:bg-muted' : 'opacity-50')}>
                    <Wrench className="h-4 w-4 text-[#52525B] dark:text-muted-foreground" />
                    <span className="flex-1">Tools</span>
                    <input type="checkbox" role="switch" aria-label="Safe tools" disabled={!toolCallsAvailable}
                      checked={intent === 'safeTools'} onChange={(e) => setIntent(e.target.checked ? 'safeTools' : 'auto')}
                      className="peer sr-only" />
                    <span aria-hidden="true" className="relative h-5 w-9 rounded-full bg-[#E4E4E7] transition-colors after:absolute after:left-0.5 after:top-0.5 after:h-4 after:w-4 after:rounded-full after:bg-white after:shadow after:transition-transform peer-checked:bg-[#18181B] peer-checked:after:translate-x-4 dark:bg-accent dark:peer-checked:bg-white dark:peer-checked:after:bg-[#18181B]" />
                  </label>
                </PopoverContent>
              </Popover>

              {modelPicker}
              {intent !== 'auto' && (
                <button type="button" onClick={() => setIntent('auto')} aria-label={`Intent: ${INTENT_OPTIONS.find((option) => option.id === intent)?.label}`}
                  title="Back to Auto"
                  className="group flex h-7 shrink-0 items-center gap-1 rounded-full bg-[#2294FF]/10 pl-2.5 pr-2 text-xs font-medium text-[#1D72D8] hover:bg-[#2294FF]/15 dark:text-[#7CC0FF]">
                  {INTENT_OPTIONS.find((option) => option.id === intent)?.label}
                  <XIcon className="h-3 w-3 opacity-60 group-hover:opacity-100" />
                </button>
              )}
              {activePlugins.map((tk) => (
                <button key={tk.slug} type="button"
                  onClick={() => setActivePlugins((prev) => prev.filter((p) => p.slug !== tk.slug))}
                  aria-label={`Remove plugin ${tk.name}`}
                  title={`Using ${tk.name} (click to remove)`}
                  className="group flex h-7 shrink-0 items-center gap-1.5 rounded-full bg-black/[0.05] pl-1.5 pr-2 text-xs font-medium text-[#27272A] hover:bg-black/[0.08] dark:bg-white/[0.08] dark:text-foreground">
                  <ToolkitTile toolkit={tk} size={18} />
                  {tk.name}
                  <XIcon className="h-3 w-3 opacity-60 group-hover:opacity-100" />
                </button>
              ))}
            </div>

            <TooltipProvider delayDuration={150}>
              <div className="ml-auto flex shrink-0 items-center gap-1.5">
                {contextMeter}
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button type="button" onClick={() => void handleMicClick()} disabled={isTranscribing} aria-label="Voice typing"
                      className={cn('flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[#F4F4F5] text-[#27272A] transition-colors hover:bg-[#E4E4E7] disabled:cursor-wait disabled:opacity-50 dark:bg-muted dark:text-foreground dark:hover:bg-accent')}>
                      <MicIcon className="h-4 w-4" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent side="top" showArrow={true}>{isTranscribing ? 'Transcribing…' : 'Voice typing'}</TooltipContent>
                </Tooltip>
                {isBusy && onStop && (
                  <button type="button" onClick={onStop} aria-label="Stop response"
                    className="flex h-8 w-8 items-center justify-center rounded-full text-[#27272A] hover:bg-[#F4F4F5] focus-visible:outline-2 focus-visible:outline-ring dark:text-foreground dark:hover:bg-muted">
                    <span className="h-2.5 w-2.5 rounded-[2px] bg-current" />
                  </button>
                )}
                {hasValue || isBusy ? (
                  <button type="button" onClick={handleSend} disabled={!hasValue || !canSend}
                    aria-label={isBusy ? 'Queue message' : 'Send message'} title={isBusy ? 'Queue message' : 'Send'}
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[#18181B] text-white transition-colors hover:bg-[#27272A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30 dark:bg-white dark:text-black dark:hover:bg-white/85">
                    <SendIcon className="h-4 w-4" />
                  </button>
                ) : (
                  <button type="button" onClick={() => void handleMicClick(true)} disabled={!canSend || isTranscribing}
                    aria-label="Voice mode" title="Voice mode: speak, and it sends"
                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[#18181B] text-white transition-colors hover:bg-[#27272A] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-30 dark:bg-white dark:text-black dark:hover:bg-white/85">
                    <AudioLines className="h-4 w-4" />
                  </button>
                )}
              </div>
            </TooltipProvider>
          </div>
        </div>
        )}

        {voiceError && <p className="px-3 pb-1 text-xs text-red-500 dark:text-red-400">{voiceError}</p>}
        </div>
        {onOpenConnections && <ConnectTools status={connections} onOpenSettings={onOpenConnections} />}
      </div>
    )
  }
)
PromptBox.displayName = 'PromptBox'
