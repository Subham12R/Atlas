import React from 'react'
import { HugeiconsIcon } from '@hugeicons/react'
import { Cancel01Icon } from '@hugeicons/core-free-icons'

interface HelpProps {
  onClose: () => void
}

const TOPICS = [
  {
    title: 'Switching models',
    body: 'Use the model dropdown in the top-left of a chat to pick Gemini, ChatGPT, Perplexity, or Claude. You can switch mid-conversation -- the new model gets a short recap of the last couple of exchanges to pick up where things left off.'
  },
  {
    title: 'Connecting accounts',
    body: 'Open your profile menu -> Connect accounts to sync session cookies from an already-logged-in Chromium-based browser (Brave, Chrome, Edge, Vivaldi) or Firefox-based browser (Firefox, Zen, LibreWolf, Waterfox). No separate login needed if you’re already signed in there.'
  },
  {
    title: 'Attachments',
    body: 'Attach text-based files (.md, .txt, .csv, .json, and common source files) alongside your prompt -- their content gets included for the model to read. Image attachments are preview-only for now; no provider here supports real image understanding yet.'
  },
  {
    title: 'Exporting a chat',
    body: 'The share icon in a chat’s header exports the full conversation as a PDF.'
  },
  {
    title: 'Library',
    body: 'Browse and search every chat you’ve had, pin, rename, or delete them, from one place.'
  }
]

export default function Help({ onClose }: HelpProps): React.JSX.Element {
  return (
    <main className="flex-1 h-full flex flex-col bg-[#FFFFFF] dark:bg-background overflow-hidden">
      <div className="shrink-0 px-8 pb-4 pt-6 md:px-12">
        <div className="mx-auto flex w-full max-w-3xl items-center justify-between">
          <h1 className="text-lg font-semibold tracking-tight text-[#27272A] dark:text-foreground">
            Help
          </h1>
          <button
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-[#F4F4F5] dark:hover:bg-muted text-[#71717A] dark:text-muted-foreground hover:text-[#27272A] dark:hover:text-foreground transition-colors cursor-pointer"
            title="Back to chat"
          >
            <HugeiconsIcon icon={Cancel01Icon} size={18} />
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto no-scrollbar px-8 pb-10 pt-6 md:px-12">
        <div className="mx-auto w-full max-w-3xl space-y-6">
          {TOPICS.map((topic) => (
            <div key={topic.title} className="space-y-1">
              <h2 className="text-sm font-semibold text-[#27272A] dark:text-foreground">
                {topic.title}
              </h2>
              <p className="text-xs text-[#71717A] dark:text-muted-foreground leading-relaxed">
                {topic.body}
              </p>
            </div>
          ))}

          <div className="pt-4">
            <p className="text-[10px] text-[#A1A1AA] dark:text-[#71717A]">
              Electron v{window.electron.process.versions.electron} · Chromium v
              {window.electron.process.versions.chrome} · Node v
              {window.electron.process.versions.node}
            </p>
          </div>
        </div>
      </div>
    </main>
  )
}
