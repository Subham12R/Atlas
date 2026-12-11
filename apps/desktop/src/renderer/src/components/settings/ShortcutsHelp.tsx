import type React from 'react'
import { SettingsRow, SettingsSection } from './SettingsLayout'
import { SHORTCUTS, type Shortcut } from '@/lib/shortcuts'

function Keys({ keys }: { keys: string[] }): React.JSX.Element {
  return (
    <span className="flex items-center gap-1">
      {keys.map((key) => (
        <kbd key={key}
          className="min-w-[1.6rem] rounded-md border border-black/[0.08] bg-white px-1.5 py-0.5 text-center font-sans text-[11.5px] font-medium text-[#3F3F46] shadow-[0_1px_0_rgba(0,0,0,0.06)] dark:border-white/[0.1] dark:bg-white/[0.06] dark:text-foreground">
          {key}
        </kbd>
      ))}
    </span>
  )
}

export function ShortcutsPage(): React.JSX.Element {
  const groups: Shortcut['group'][] = ['General', 'Chat', 'Composer']
  return (
    <div className="space-y-8">
      {groups.map((group) => (
        <SettingsSection key={group} title={group}>
          <div className="divide-y divide-black/[0.06] dark:divide-white/[0.06]">
            {SHORTCUTS.filter((s) => s.group === group).map((s) => (
              <SettingsRow key={s.action} title={s.action}><Keys keys={s.keys} /></SettingsRow>
            ))}
          </div>
        </SettingsSection>
      ))}
    </div>
  )
}

const HELP: { title: string; body: string }[] = [
  { title: 'Choosing a model', body: 'Auto picks a model for each message. It uses your local model for everyday chat and a cloud model for web search, research, files and long questions when a cloud key is set. Pick a model in the model menu to always use that one.' },
  { title: 'Local models', body: 'Download and launch models under Settings > Models. If your local server (LM Studio or Ollama) is not running, Atlas offers to start it and load the model instead of failing.' },
  { title: 'Search and research', body: 'Search reads a few web pages and cites them as [S1], [S2]. Research plans several searches and writes a cited brief. Click a citation to see the passage it came from.' },
  { title: 'Files and documents', body: 'Attach text files, PDFs or images to a message. Ask for a PDF and Atlas writes it and opens it in the side panel, where you can edit it.' },
  { title: 'Connected apps', body: 'Connect Gmail, Calendar, Notion and others under Settings > Connections. Apps are off until you choose Read or Read & write under the message box. With Read & write, Atlas asks before every change, such as sending an email, and shows exactly what it will send.' },
  { title: 'Memory', body: 'Atlas remembers useful facts from your chats and recalls them as [M1]. Review or clear what it knows under Personalization.' },
  { title: 'Voice', body: 'Click the microphone to dictate. On a Mac Atlas uses the built-in speech recognition. Whisper runs fully on your computer; download it under Settings > Providers > Voice.' },
  { title: 'Context and tokens', body: 'The ring next to the model menu shows how full the model\'s context window is: system prompt, tools, memory, files and chat. For local models the window is the Context length set in Customise model.' }
]

export function HelpPage(): React.JSX.Element {
  return (
    <div className="space-y-8">
      <SettingsSection title="How Atlas works" description="Quick answers to the most common questions.">
        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.06]">
          {HELP.map((item) => (
            <details key={item.title} className="group py-3 first:pt-1">
              <summary className="flex cursor-pointer list-none items-center justify-between text-[13px] font-medium text-[#27272A] dark:text-foreground">
                {item.title}
                <span className="text-muted-foreground transition-transform group-open:rotate-45">+</span>
              </summary>
              <p className="mt-1.5 text-xs leading-relaxed text-[#71717A] dark:text-muted-foreground">{item.body}</p>
            </details>
          ))}
        </div>
      </SettingsSection>
      <SettingsSection title="Troubleshooting">
        <div className="divide-y divide-black/[0.06] dark:divide-white/[0.06]">
          <SettingsRow title="“Couldn't reach LM Studio / Ollama”" description="The local model server is not running. Use the Load button in the chat, or open LM Studio / run `ollama serve`, then try again." />
          <SettingsRow title="A reply cites nothing" description="Plain chat answers from the model's own knowledge. Turn on Search for current or checkable facts." />
          <SettingsRow title="The request was rejected" description="A message or attachment was too large. Shorten it or attach fewer files." />
        </div>
      </SettingsSection>
    </div>
  )
}
