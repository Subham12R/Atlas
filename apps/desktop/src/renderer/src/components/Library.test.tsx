import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import Library from './Library'
import type { Chat } from './ChatArea'

function makeChat(overrides: Partial<Chat> = {}): Chat {
  return {
    id: 'chat-1700000000000',
    title: 'Design System Audit',
    isPinned: false,
    timestamp: '2h ago',
    messages: [
      { id: 'u1', sender: 'user', content: 'Review the component spacing', timestamp: '10:00' },
      {
        id: 'a1',
        sender: 'assistant',
        content: '## Spacing Summary\nUse translucent hairlines across sidebar and settings dividers.',
        timestamp: '10:01'
      }
    ],
    provider: 'anthropic',
    sessionId: null,
    threadId: null,
    ...overrides
  }
}

beforeEach(() => {
  localStorage.clear()
})

afterEach(() => {
  localStorage.clear()
  vi.unstubAllGlobals()
})

it('renders starter tiles and triggers template creation callbacks', () => {
  const onCreateFromTemplate = vi.fn()
  render(
    <Library
      chats={[]}
      onSelectChat={vi.fn()}
      onClose={vi.fn()}
      onTogglePin={vi.fn()}
      onDeleteChat={vi.fn()}
      onRenameChat={vi.fn()}
      onCreateFromTemplate={onCreateFromTemplate}
    />
  )

  fireEvent.click(screen.getByRole('button', { name: 'PDF Doc' }))
  expect(onCreateFromTemplate).toHaveBeenCalledWith({ intent: 'createPdf', draftKind: undefined })

  fireEvent.click(screen.getByRole('button', { name: 'Comparison' }))
  expect(onCreateFromTemplate).toHaveBeenCalledWith({
    intent: 'draftDocument',
    draftKind: 'comparison'
  })
})

it('renders preview cards for chats and Studio PDFs and opens Studio when clicking a PDF card', () => {
  localStorage.setItem(
    'atlas.studio.documents',
    JSON.stringify([
      {
        id: 'doc-1',
        title: 'Q4 Launch Plan',
        html: '<article><h1>Q4 Launch Plan</h1><h2>Milestones</h2><p>Ship desktop release in December.</p></article>',
        updatedAt: Date.now() - 120_000,
        versions: [{ html: '<article>v1</article>', note: 'Initial', at: Date.now() - 120_000 }]
      }
    ])
  )

  const onSelectChat = vi.fn()
  const onOpenStudioDocument = vi.fn()
  const chats: Chat[] = [
    makeChat(),
    makeChat({
      id: 'chat-1700000001000',
      title: 'Empty Greeting',
      messages: [{ id: 'u2', sender: 'user', content: 'hi', timestamp: '10:05' }]
    })
  ]

  render(
    <Library
      chats={chats}
      onSelectChat={onSelectChat}
      onClose={vi.fn()}
      onTogglePin={vi.fn()}
      onDeleteChat={vi.fn()}
      onRenameChat={vi.fn()}
      onOpenStudioDocument={onOpenStudioDocument}
    />
  )

  expect(screen.getByTestId('library-card-grid')).toBeTruthy()
  expect(screen.getAllByText('Design System Audit').length).toBeGreaterThan(0)
  expect(
    screen.getByText('Use translucent hairlines across sidebar and settings dividers.')
  ).toBeTruthy()
  expect(screen.getAllByText('Q4 Launch Plan').length).toBeGreaterThan(0)
  expect(screen.getByText('Ship desktop release in December.')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Open Q4 Launch Plan' }))
  expect(onOpenStudioDocument).toHaveBeenCalledWith('doc-1', undefined)

  fireEvent.click(screen.getByRole('button', { name: 'Open Design System Audit' }))
  expect(onSelectChat).toHaveBeenCalledWith('chat-1700000000000')
})

it('filters by tabs, search query, and switches between grid and list views', () => {
  vi.stubGlobal('api', {
    getBackendConnection: async () => ({ url: 'http://127.0.0.1:8000', token: 'fixture-token' })
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify([])))
  )

  const chats: Chat[] = [
    makeChat({
      id: 'chat-pinned',
      title: 'Pinned Architecture Plan',
      isPinned: true,
      messages: [
        {
          id: 'p1',
          sender: 'assistant',
          content: '1. Audit schema\n2. Roll out migration',
          tool: 'plan',
          planStatus: 'approved',
          timestamp: '10:00'
        }
      ]
    }),
    makeChat({
      id: 'chat-normal',
      title: 'Regular Discussion',
      isPinned: false
    })
  ]

  render(
    <Library
      chats={chats}
      onSelectChat={vi.fn()}
      onClose={vi.fn()}
      onTogglePin={vi.fn()}
      onDeleteChat={vi.fn()}
      onRenameChat={vi.fn()}
    />
  )

  // Artifacts tab shows only the Plan chat, hiding the regular chat
  fireEvent.click(screen.getByRole('button', { name: /Artifacts/i }))
  expect(screen.queryByRole('button', { name: 'Open Regular Discussion' })).toBeNull()
  expect(screen.getByRole('button', { name: 'Open Pinned Architecture Plan' })).toBeTruthy()

  // Switch back to All, toggle search, filter
  fireEvent.click(screen.getByRole('button', { name: /^All/i }))
  fireEvent.click(screen.getByRole('button', { name: 'Toggle library search' }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Search library' }), {
    target: { value: 'Regular' }
  })
  expect(screen.getByRole('button', { name: 'Open Regular Discussion' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Open Pinned Architecture Plan' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
  fireEvent.click(screen.getByRole('button', { name: 'Switch to list view' }))
  expect(screen.getByTestId('library-list-view')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: /Indexed Files/i }))
  expect(screen.getByRole('heading', { name: 'Selected documents' })).toBeTruthy()
})

it('supports pin, inline rename, and delete from card controls', () => {
  const onTogglePin = vi.fn()
  const onRenameChat = vi.fn()
  const onDeleteChat = vi.fn()
  const chat = makeChat({ id: 'chat-edit', title: 'Old Name' })

  render(
    <Library
      chats={[chat]}
      onSelectChat={vi.fn()}
      onClose={vi.fn()}
      onTogglePin={onTogglePin}
      onDeleteChat={onDeleteChat}
      onRenameChat={onRenameChat}
    />
  )

  fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
  expect(onTogglePin).toHaveBeenCalledWith('chat-edit')

  fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
  const input = screen.getByRole('textbox', { name: 'Rename title' })
  fireEvent.change(input, { target: { value: 'Renamed Artifact' } })
  fireEvent.keyDown(input, { key: 'Enter' })
  expect(onRenameChat).toHaveBeenCalledWith('chat-edit', 'Renamed Artifact')

  fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
  expect(onDeleteChat).toHaveBeenCalledWith('chat-edit')
})
