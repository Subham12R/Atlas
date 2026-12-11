import React, { Fragment, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { RuneIcon, type RuneIconName } from '@/components/ui/rune-icon'
import { spring } from '@/lib/motion'
import ModelsPage from './models/ModelsPage'
import ProvidersPage, { CustomEndpointSettings, FreeSearchControl, LocalRuntimeControl } from './settings/ProvidersPage'
import { GradientAvatar } from '@/components/ui/gradient-avatar'
import { SettingsRow, SettingsSection } from './settings/SettingsLayout'
import ConnectionsSettings from './ConnectionsSettings'
import { HugeiconsIcon } from '@hugeicons/react'
import { LockIcon } from '@hugeicons/core-free-icons'
import { SunIcon, MoonIcon, MonitorIcon } from 'lucide-react'
import { useTheme } from 'next-themes'
import { cn } from '@/lib/utils'
import { RichButton } from '@/components/rich-button'
import type { UpdateResult } from '../../../shared/update'
import { ApiError, resetAccount } from '@/lib/api'

export { CustomEndpointSettings, FreeSearchControl, LocalRuntimeControl }

export type SettingsPage =
  | 'account' | 'appearance' | 'personalization' | 'privacy'
  | 'models' | 'providers' | 'connections' | 'updates'

const SETTINGS_SECTIONS: {
  id: SettingsPage
  label: string
  blurb: string
  keywords: string
  group: number
  icon: RuneIconName
}[] = [
  { id: 'account', label: 'Account', blurb: 'Your name, photo and account data.', keywords: 'profile name avatar photo delete', group: 0, icon: 'glassPerson' },
  { id: 'appearance', label: 'Appearance', blurb: 'Light, dark or follow the system.', keywords: 'theme dark light', group: 1, icon: 'glassSunrise' },
  { id: 'personalization', label: 'Personalization', blurb: 'What Atlas knows about you and how it answers.', keywords: 'memory instructions style tone', group: 1, icon: 'glassSparkle' },
  { id: 'privacy', label: 'Privacy & security', blurb: 'Lock Atlas with a password.', keywords: 'password lock security', group: 1, icon: 'glassShield' },
  { id: 'models', label: 'Models', blurb: 'Download, launch, stop and tune local models.', keywords: 'ollama mlx hugging face download gguf local llm customise context temperature', group: 2, icon: 'glassServer' },
  { id: 'providers', label: 'Providers', blurb: 'API keys for cloud models, search and voice.', keywords: 'openai anthropic gemini openrouter api key endpoint search tavily voice groq local server', group: 2, icon: 'glassCloud' },
  { id: 'connections', label: 'Connections', blurb: 'Let Atlas read your apps through Composio.', keywords: 'composio gmail slack notion github calendar drive apps mcp', group: 2, icon: 'glassLink' },
  { id: 'updates', label: 'About', blurb: 'Atlas version and updates.', keywords: 'version update about', group: 3, icon: 'glassInfo' }
]

interface ProfileProps {
  onClose: () => void
  initialSection?: SettingsPage
}

/** Checks GitHub Releases for a newer Atlas. The app is not code-signed, so updating means
 * downloading the new build from the release and installing it over the old one. */
export function UpdateControl(): React.JSX.Element {
  const [result, setResult] = useState<UpdateResult | null>(null)
  const [busy, setBusy] = useState(true)

  const run = (): Promise<void> =>
    window.api
      .checkForUpdate()
      .then(setResult)
      .catch(() => setResult({ status: 'error', current: '', message: 'Could not check for updates.' }))
      .finally(() => setBusy(false))
  const check = (): void => {
    setBusy(true)
    void run()
  }
  useEffect(() => {
    void run()
  }, [])

  const available = result?.status === 'available' ? result : null
  return (
    <div className="space-y-2 w-full">
      <div className="flex items-center gap-2 w-full rounded-lg bg-[#F4F4F5] dark:bg-muted px-3 py-2">
        <div className="min-w-0 flex-1">
          <p className="text-xs font-medium text-[#27272A] dark:text-foreground">
            Updates
            {result?.current && (
              <span className="ml-2 text-[11px] font-normal text-[#71717A] dark:text-muted-foreground">
                Atlas {result.current}
              </span>
            )}
          </p>
          <p aria-live="polite" className="text-[11px] text-[#71717A] dark:text-muted-foreground">
            {busy ? 'Checking GitHub releases…'
              : available ? `Atlas ${available.latest} is available.`
              : result?.status === 'current' ? 'You are on the latest version.'
              : result?.status === 'error' ? result.message : ''}
          </p>
        </div>
        {available ? (
          <RichButton
            onClick={() => void window.api.openUpdate(available.hasDownload ? 'download' : 'release')}
            className="h-9 shrink-0 px-3 text-xs font-semibold"
          >
            {available.hasDownload ? 'Download' : 'View release'}
          </RichButton>
        ) : (
          <RichButton onClick={check} disabled={busy} aria-busy={busy}
            className="h-9 shrink-0 px-3 text-xs font-semibold">
            {busy ? 'Checking…' : 'Check for updates'}
          </RichButton>
        )}
      </div>
      {available && (
        <details className="text-[11px] text-[#71717A] dark:text-muted-foreground">
          <summary className="cursor-pointer">What&apos;s new in {available.name}</summary>
          <pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-sans">{available.notes || 'No release notes.'}</pre>
          <button type="button" className="mt-1 underline"
            onClick={() => void window.api.openUpdate('release')}>
            Open release page
          </button>
        </details>
      )}
    </div>
  )
}

export default function Profile({ onClose, initialSection = 'account' }: ProfileProps): React.JSX.Element {
  const [section, setSection] = useState<SettingsPage>(initialSection)
  const [navQuery, setNavQuery] = useState('')
  const [seenInitial, setSeenInitial] = useState(initialSection)
  if (seenInitial !== initialSection) {
    setSeenInitial(initialSection)
    setSection(initialSection)
  }
  const fileInputRef = useRef<HTMLInputElement>(null)
  const { theme, setTheme } = useTheme()
  const [mounted, setMounted] = useState(false)

  // next-themes only resolves the real theme after its own mount effect runs
  // (matches its documented usage) -- deferring our render by one tick avoids
  // briefly showing neither Light/Dark selected as active.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => setMounted(true), [])

  const [name, setName] = useState('')
  const [avatarDataUrl, setAvatarDataUrl] = useState<string | null>(null)
  const [nameSaved, setNameSaved] = useState(false)

  const [memoryPrompt, setMemoryPrompt] = useState('')
  const [responseStyle, setResponseStyle] = useState('default')
  const [personalizationSaved, setPersonalizationSaved] = useState(false)

  const [hasPassword, setHasPassword] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [passwordSaved, setPasswordSaved] = useState(false)
  const [savingPassword, setSavingPassword] = useState(false)

  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deletingAccount, setDeletingAccount] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  useEffect(() => {
    window.api.getProfile().then((profile) => {
      setName(profile.name)
      setAvatarDataUrl(profile.avatarDataUrl)
      setMemoryPrompt(profile.memoryPrompt || '')
      setResponseStyle(profile.responseStyle || 'default')
    })
    window.api.hasAppPassword().then(setHasPassword)
  }, [])

  const persistProfile = (
    updates: Partial<{
      name: string
      avatarDataUrl: string | null
      memoryPrompt: string
      responseStyle: string
    }>
  ): void => {
    const next = {
      name,
      avatarDataUrl,
      memoryPrompt,
      responseStyle,
      ...updates
    }
    window.api.setProfile(next).catch(() => {})
    window.dispatchEvent(new Event('profile:updated'))
  }

  const handleAvatarClick = (): void => {
    fileInputRef.current?.click()
  }

  const handleAvatarChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0]
    if (file && file.type.startsWith('image/')) {
      const reader = new FileReader()
      reader.onloadend = () => {
        const dataUrl = reader.result as string
        setAvatarDataUrl(dataUrl)
        persistProfile({ avatarDataUrl: dataUrl })
      }
      reader.readAsDataURL(file)
    }
    e.target.value = ''
  }

  const handleNameBlur = (): void => {
    persistProfile({ name })
    setNameSaved(true)
    setTimeout(() => setNameSaved(false), 1500)
  }

  const handleMemoryPromptBlur = (): void => {
    persistProfile({ memoryPrompt })
    setPersonalizationSaved(true)
    setTimeout(() => setPersonalizationSaved(false), 1500)
  }

  const handleResponseStyleChange = (style: string): void => {
    setResponseStyle(style)
    persistProfile({ responseStyle: style })
    setPersonalizationSaved(true)
    setTimeout(() => setPersonalizationSaved(false), 1500)
  }

  const handleSetPassword = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault()
    setPasswordError(null)
    setPasswordSaved(false)

    if (newPassword.length < 4) {
      setPasswordError('Password must be at least 4 characters.')
      return
    }
    if (newPassword !== confirmPassword) {
      setPasswordError('Passwords do not match.')
      return
    }

    setSavingPassword(true)
    try {
      if (hasPassword) {
        const ok = await window.api.verifyAppPassword(currentPassword)
        if (!ok) {
          setPasswordError('Current password is incorrect.')
          return
        }
      }
      await window.api.setAppPassword(newPassword)
      setHasPassword(true)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
      setPasswordSaved(true)
      setTimeout(() => setPasswordSaved(false), 2000)
    } catch (err) {
      setPasswordError(err instanceof Error ? err.message : 'Could not save password.')
    } finally {
      setSavingPassword(false)
    }
  }

  const handleRemovePassword = async (): Promise<void> => {
    setPasswordError(null)
    if (!currentPassword) {
      setPasswordError('Enter your current password to remove it.')
      return
    }
    setSavingPassword(true)
    try {
      const ok = await window.api.verifyAppPassword(currentPassword)
      if (!ok) {
        setPasswordError('Current password is incorrect.')
        return
      }
      await window.api.setAppPassword(null)
      setHasPassword(false)
      setCurrentPassword('')
      setNewPassword('')
      setConfirmPassword('')
    } finally {
      setSavingPassword(false)
    }
  }

  const handleDeleteAccount = async (): Promise<void> => {
    setDeleteError(null)
    setDeletingAccount(true)
    try {
      await resetAccount()
      await window.api.deleteAccount()
      onClose()
      window.dispatchEvent(new Event('profile:updated'))
    } catch (err) {
      setDeleteError(
        err instanceof ApiError
          ? err.message
          : 'Could not delete account. Is the Atlas server running?'
      )
      setDeletingAccount(false)
    }
  }

  const sections = SETTINGS_SECTIONS.filter((item) =>
    !navQuery.trim() || `${item.label} ${item.keywords}`.toLowerCase().includes(navQuery.trim().toLowerCase()))
  const current = SETTINGS_SECTIONS.find((item) => item.id === section) ?? SETTINGS_SECTIONS[0]

  return (
    <main className="flex h-full flex-1 overflow-hidden bg-[#FFFFFF] dark:bg-background">
      <nav aria-label="Settings" className="flex w-64 shrink-0 flex-col bg-chrome px-3 pb-4">
        <div className="flex h-14 shrink-0 items-center gap-1">
          <button type="button" onClick={onClose} aria-label="Back to chat" title="Back to chat"
            className="flex h-8 w-8 items-center justify-center rounded-lg text-[#52525B] hover:bg-[#F4F4F5] dark:text-muted-foreground dark:hover:bg-muted">
            <RuneIcon name="back" size={15} />
          </button>
          <p className="text-[15px] font-semibold tracking-tight text-[#18181B] dark:text-foreground">Settings</p>
        </div>
        <div className="mb-3 flex h-8 items-center gap-2 rounded-lg bg-[#F4F4F5] px-2.5 dark:bg-muted">
          <RuneIcon name="glassSearch" size={13} />
          <input value={navQuery} onChange={(e) => setNavQuery(e.target.value)} placeholder="Search" aria-label="Search settings"
            className="min-w-0 flex-1 bg-transparent text-[13px] outline-none placeholder:text-[#A1A1AA]" />
        </div>
        <div className="space-y-0.5">
          {sections.map((item, index) => (
            <Fragment key={item.id}>
              {index > 0 && sections[index - 1].group !== item.group && <div className="h-2" />}
              <button type="button" onClick={() => setSection(item.id)} aria-current={section === item.id ? 'page' : undefined}
                className={cn('relative isolate flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-[13px] transition-colors',
                  section === item.id ? 'font-medium text-[#18181B] dark:text-foreground'
                    : 'text-[#52525B] hover:bg-black/[0.04] hover:text-[#18181B] dark:text-muted-foreground dark:hover:bg-white/[0.06] dark:hover:text-foreground')}>
                {section === item.id && <motion.span layoutId="settings-active" transition={spring.snappy} className="absolute inset-0 -z-10 rounded-lg bg-black/[0.055] dark:bg-white/[0.08]" />}
                <RuneIcon name={item.icon} size={16} />
                {item.label}
              </button>
            </Fragment>
          ))}
          {sections.length === 0 && <p className="px-2.5 py-1 text-xs text-[#A1A1AA]">No matches</p>}
        </div>
      </nav>

      <div className="flex min-w-0 flex-1 flex-col">
        <div className="shrink-0 px-8 pb-4 pt-6 md:px-12">
          <div className="mx-auto flex w-full max-w-3xl items-center justify-between gap-4">
            <div>
              <h1 className="text-xl font-semibold tracking-tight text-[#18181B] dark:text-foreground">{current.label}</h1>
              <p className="mt-0.5 text-xs text-[#71717A] dark:text-muted-foreground">{current.blurb}</p>
            </div>
            <button onClick={onClose} aria-label="Close settings"
              className="cursor-pointer rounded-lg p-1.5 text-[#71717A] transition-colors hover:bg-[#F4F4F5] hover:text-[#27272A] dark:text-muted-foreground dark:hover:bg-muted dark:hover:text-foreground">
              <RuneIcon name="close" size={18} />
            </button>
          </div>
        </div>
        <div className="no-scrollbar flex-1 overflow-y-auto px-8 pb-12 pt-5 md:px-12">
          <AnimatePresence mode="wait" initial={false}>
            <motion.div key={section} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -4 }}
              transition={spring.snappy} className="mx-auto w-full max-w-3xl space-y-8">
              {section === 'account' && (
                <>
<div className="flex items-center gap-4 pb-2">
            <input type="file" ref={fileInputRef} onChange={handleAvatarChange} accept="image/*" className="hidden" />
            <button onClick={handleAvatarClick} title="Change photo" aria-label="Change photo"
              className="group relative flex h-14 w-14 shrink-0 cursor-pointer items-center justify-center overflow-hidden rounded-full border border-black/[0.08] bg-[#E4E4E7] dark:border-white/[0.1] dark:bg-muted">
              <GradientAvatar name={name || 'Atlas'} src={avatarDataUrl} size={56} />
              <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white opacity-0 transition-opacity group-hover:opacity-100">
                <RuneIcon name="pencil" size={15} />
              </span>
            </button>
            <div className="min-w-0 flex-1">
              <p className="truncate text-base font-semibold text-[#18181B] dark:text-foreground">{name || 'Your name'}</p>
              <p className="text-xs text-[#A1A1AA]">Local profile · stored on this Mac</p>
            </div>
          </div>

          <SettingsSection title="Profile">
            <SettingsRow title="Display name" description={nameSaved ? 'Saved' : 'How Atlas greets you and signs documents.'}>
              <input value={name} onChange={(e) => setName(e.target.value)} onBlur={handleNameBlur} placeholder="Your name"
                aria-label="Display name"
                className="h-9 w-56 rounded-lg bg-[#F4F4F5] px-3 text-sm text-[#27272A] outline-none placeholder:text-[#A1A1AA] dark:bg-muted dark:text-foreground" />
            </SettingsRow>
            <SettingsRow title="Photo" description="Shown in the sidebar.">
              <button type="button" onClick={handleAvatarClick}
                className="h-8 rounded-lg border border-black/[0.08] px-3 text-xs font-medium text-[#27272A] hover:bg-[#F4F4F5] dark:border-white/[0.1] dark:text-foreground dark:hover:bg-muted">
                {avatarDataUrl ? 'Change photo' : 'Add photo'}
              </button>
            </SettingsRow>
          </SettingsSection>

          <SettingsSection title="Account management">
            <SettingsRow title="Delete account"
              description={deleteError || 'Permanently deletes your account, provider keys and all stored conversation memory. This cannot be undone.'}>
              {confirmingDelete ? (
                <div className="flex items-center gap-2">
                  <button type="button" onClick={() => setConfirmingDelete(false)} disabled={deletingAccount}
                    className="h-8 rounded-lg border border-black/[0.08] px-3 text-xs font-medium text-[#52525B] dark:border-white/[0.1] dark:text-muted-foreground">
                    Cancel
                  </button>
                  <RichButton onClick={handleDeleteAccount} disabled={deletingAccount} color="red" className="h-8 px-3 text-xs font-semibold">
                    {deletingAccount ? 'Deleting…' : 'Yes, delete everything'}
                  </RichButton>
                </div>
              ) : (
                <RichButton onClick={() => setConfirmingDelete(true)} color="red" className="h-8 px-3 text-xs font-semibold">
                  Delete account
                </RichButton>
              )}
            </SettingsRow>
          </SettingsSection>
                </>
              )}
              {section === 'privacy' && (
                <>
{/* Password / app lock */}
          <div className="space-y-3">
            <div className="flex items-center gap-2">
              <HugeiconsIcon
                icon={LockIcon}
                size={15}
                className="text-[#71717A] dark:text-muted-foreground"
              />
              <h2 className="text-sm font-semibold text-[#27272A] dark:text-foreground">App lock</h2>
            </div>
            <p className="text-xs text-[#71717A] dark:text-muted-foreground leading-relaxed">
              {hasPassword
                ? 'A password is required to open this app. Your chats and API keys are stored on this Mac, so this is worth keeping on.'
                : 'Optional. Set a password to require it whenever Atlas opens. Your chats and API keys are stored on this Mac.'}
            </p>

            <form onSubmit={handleSetPassword} className="space-y-2 max-w-xs">
              {hasPassword && (
                <input
                  type="password"
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                  placeholder="Current password"
                  className="w-full h-9 rounded-lg px-3 bg-[#F4F4F5] dark:bg-muted text-sm text-[#27272A] dark:text-foreground outline-none placeholder:text-[#A1A1AA]"
                />
              )}
              <input
                type="password"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="New password"
                className="w-full h-9 rounded-lg px-3 bg-[#F4F4F5] dark:bg-muted text-sm text-[#27272A] dark:text-foreground outline-none placeholder:text-[#A1A1AA]"
              />
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Confirm new password"
                className="w-full h-9 rounded-lg px-3 bg-[#F4F4F5] dark:bg-muted text-sm text-[#27272A] dark:text-foreground outline-none placeholder:text-[#A1A1AA]"
              />

              {passwordError && (
                <p className="text-xs text-[#E0533C] dark:text-[#F87171]">{passwordError}</p>
              )}
              {passwordSaved && (
                <p className="text-xs text-[#71717A] dark:text-muted-foreground">Password saved.</p>
              )}

              <div className="flex items-center gap-2 pt-1">
                <RichButton
                  type="submit"
                  disabled={savingPassword}
                  className="h-9 px-4 text-xs font-semibold"
                >
                  {hasPassword ? 'Change password' : 'Set password'}
                </RichButton>
                {hasPassword && (
                  <RichButton
                    type="button"
                    onClick={handleRemovePassword}
                    disabled={savingPassword}
                    color="red"
                    className="h-9 px-4 text-xs font-semibold"
                  >
                    Remove password
                  </RichButton>
                )}
              </div>
            </form>
          </div>

                          </>
              )}
              {section === 'appearance' && (
                <>
{/* Appearance */}
          <div className="flex items-center justify-between py-2">
            <span className="text-sm font-semibold text-[#27272A] dark:text-foreground">
              Appearance
            </span>
            {mounted && (
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: 'light', label: 'Light', Icon: SunIcon },
                    { id: 'dark', label: 'Dark', Icon: MoonIcon },
                    { id: 'system', label: 'System', Icon: MonitorIcon }
                  ] as const
                ).map(({ id, label, Icon }) => (
                  <RichButton
                    key={id}
                    type="button"
                    size="sm"
                    color={theme === id ? 'default' : 'soft'}
                    aria-pressed={theme === id}
                    onClick={() => setTheme(id)}
                    title={label}
                    className="h-8 px-3 text-xs"
                  >
                    <Icon size={15} />
                    <span>{label}</span>
                  </RichButton>
                ))}
              </div>
            )}
          </div>

                          </>
              )}
              {section === 'personalization' && (
                <>
{/* Personalization */}
          <div className="space-y-6">
            {/* Custom Memory Prompt */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-4">
                <label className="block text-xs font-semibold text-[#71717A] dark:text-muted-foreground">
                  Persistent Memory & Custom Instructions
                </label>
                {personalizationSaved && (
                  <span className="text-[11px] text-emerald-600 dark:text-emerald-400 font-medium">
                    Saved settings
                  </span>
                )}
              </div>
              <p className="text-[11px] text-[#71717A] dark:text-muted-foreground leading-relaxed">
                This prompt is cooked into the start of each conversation. Tell the AI who you are,
                what projects you are working on, or how it should remember you.
              </p>
              <textarea
                value={memoryPrompt}
                onChange={(e) => setMemoryPrompt(e.target.value)}
                onBlur={handleMemoryPromptBlur}
                placeholder="e.g. I am a frontend developer working on a React desktop app. Keep explanations concise, prioritize modern code patterns, and explain key design decisions."
                rows={4}
                className="w-full rounded-xl p-3 bg-[#F4F4F5] dark:bg-muted text-sm text-[#27272A] dark:text-foreground outline-none placeholder:text-[#A1A1AA] placeholder:font-normal border border-transparent focus:border-[#27272A] dark:focus:border-[#FAFAFA] resize-none"
              />
            </div>

            {/* Response Style Options */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-[#71717A] dark:text-muted-foreground">
                Response Style
              </label>
              <p className="text-[11px] text-[#71717A] dark:text-muted-foreground leading-relaxed">
                Select the tone and detail level of responses.
              </p>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-2">
                {[
                  { id: 'default', label: 'Default', desc: 'Standard balanced mode' },
                  { id: 'technical', label: 'Technical', desc: 'Precise, deep, code-heavy' },
                  { id: 'casual', label: 'Casual', desc: 'Friendly, simple, concise' },
                  { id: 'teacher', label: 'Teacher', desc: 'Conceptual, educational' },
                  { id: 'creative', label: 'Creative', desc: 'Expressive, exploratory' }
                ].map((style) => (
                  <RichButton
                    key={style.id}
                    type="button"
                    color={responseStyle === style.id ? 'default' : 'soft'}
                    aria-pressed={responseStyle === style.id}
                    onClick={() => handleResponseStyleChange(style.id)}
                    className="h-auto justify-start whitespace-normal rounded-xl p-3 text-left"
                  >
                    <span className="flex flex-col items-start gap-1">
                      <span className="text-xs font-semibold">{style.label}</span>
                      <span
                        className={cn(
                          'text-[10px] font-normal leading-tight',
                          responseStyle === style.id
                            ? 'text-white/70 dark:text-zinc-900/65'
                            : 'text-[#71717A] dark:text-muted-foreground'
                        )}
                      >
                        {style.desc}
                      </span>
                    </span>
                  </RichButton>
                ))}
              </div>
            </div>
          </div>

                          </>
              )}
              {section === 'models' && <ModelsPage />}
              {section === 'providers' && <ProvidersPage />}
              {section === 'connections' && <ConnectionsSettings />}
              {section === 'updates' && <UpdateControl />}
            </motion.div>
          </AnimatePresence>
        </div>
      </div>
    </main>
  )
}
