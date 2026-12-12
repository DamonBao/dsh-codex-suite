import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { Context } from '@deepseek-ai/cordis'
import { SlotRegistry } from '@deepseek-ai/dsh-client-ui-renderer/client'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { ChatNodeViewProps, ChatPresentationPolicy } from '@deepseek-ai/dsh-client-ui-chat/client'
import type { StoredEntry } from '@deepseek-ai/dsh-client-ui-slots'
import { createElement, memo, useRef, useSyncExternalStore, type FunctionComponent } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { applyNativeChat } from './support/ui-chat-client.ts'
import { apply, inject } from '../src/client/index.ts'
import { CONVERSATION_BOOT_GLOBAL, DEFAULT_CONVERSATION_CONFIG } from '../src/config.ts'
import { enhanceNativeAssistant } from '../src/client/NativeAssistantEnhancement.tsx'
import { developerTools } from '../src/client/developer-tools.ts'
import type { ConversationSettings } from '../src/settings.ts'

type AssistantProps = ChatNodeViewProps<'assistant-step'> & {
  renderSlot?: (name: string, owner: Record<string, unknown>) => unknown
}
const NATIVE_INJECT = ['slots', 'locale', 'uiConversation', 'uiSession', 'configForms', 'connection']
const contexts: Context[] = []
afterEach(async () => {
  cleanup()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

async function bench(pluginFirst = false) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SlotRegistry).await()
  const locale = new LocaleRuntime(ctx)
  ctx.provide('locale', locale)
  const settings = createSnapshotStore({ value: { transcriptView: 'standard' } })
  const developerToolsStore = createSnapshotStore(false)
  ctx.provide('configForms', {
    get: () => ({ ...settings, set: () => Promise.resolve() }),
    developerTools: { enabled: developerToolsStore },
  } as never)
  const definition = vi.fn(() => () => {})
  ctx.provide('uiConversation', {
    events: { register: definition, registerFallback: definition },
    views: { register: definition }, groups: { register: definition },
  } as never)
  ctx.provide('uiSession', { provide: () => () => {} } as never)
  // DSH 0.2.2 Chat reads the live connection lifecycle and the plugin's own
  // settings card reaches its Host RPC through the same Connection handle.
  const connectionState = createSnapshotStore<unknown>(undefined)
  ctx.provide('connection', {
    state: connectionState,
    isLoopback: true,
    rpc: {
      call: async () => ({
        ok: true,
        value: {
          version: '0.2.2-rc.5',
          installation: 'development',
          writable: true,
          thinkAutoExpand: true,
          mode: 'typewriter',
          preset: 'balanced',
          revealCharsPerSec: 80,
          canUpgrade: false,
        },
      }),
    },
  } as never)
  ctx.slots.register({
    name: 'root', children: {
      'conversation.view': { kind: 'list', scope: 'session' },
      'settings.general.item': { kind: 'list', scope: 'root' },
    },
  } as never, () => null)
  const overlay = pluginFirst ? ctx.plugin({ inject: [...inject], apply }) : undefined
  if (overlay !== undefined) await overlay.await()
  const native = ctx.plugin({ inject: NATIVE_INJECT, apply: applyNativeChat })
  await native.await()
  const plugin = overlay ?? ctx.plugin({ inject: [...inject], apply })
  await plugin.await()
  return { ctx, locale, settings, developerToolsStore, native, plugin, definition }
}

function entry(ctx: Context): StoredEntry {
  const value = ctx.slots.entries('conversation.chat.node').find(item => item.options.key === 'assistant-step')
  if (value === undefined) throw new Error('assistant renderer is missing')
  return value
}

/** The enhancement swaps the entry component with a plain function wrapper; native renders as memo objects. */
function isEnhanced(component: unknown): boolean {
  return typeof component === 'function' && !('$$typeof' in (component as object))
}

/** DSH's work-details mode table, mirrored for the bench's hand-built props. */
const POLICIES = {
  compact: { mode: 'compact', foldCompletedTurns: true, stepGrouping: 'collapsed', liveProcessDetail: false, settledReasoningPreview: false, programCallsOpen: false },
  standard: { mode: 'standard', foldCompletedTurns: true, stepGrouping: 'collapsed', liveProcessDetail: true, settledReasoningPreview: true, programCallsOpen: false },
  detailed: { mode: 'detailed', foldCompletedTurns: true, stepGrouping: 'history', liveProcessDetail: true, settledReasoningPreview: true, programCallsOpen: false },
  verbose: { mode: 'verbose', foldCompletedTurns: false, stepGrouping: 'none', liveProcessDetail: false, settledReasoningPreview: true, programCallsOpen: true },
} as const

function props(ctx: Context, text: string, options: {
  status?: 'running' | 'settled' | 'interrupted'; reasoning?: string; groupPart?: string;
  reset?: ReturnType<typeof createSnapshotStore<number>>; sessionId?: string;
  reducedMotion?: ReturnType<typeof createSnapshotStore<boolean>>;
} = {}): AssistantProps {
  const native = entry(ctx)
  // DSH 0.3 node entries inject plain props; the work-details hooks come from
  // the slot-level inject face, whose factories take (standard, hookContext).
  const injected = native.inject?.('session-1' as never) as {
    resolveFilePath?: (path: string) => string
    fileMentions?: (...args: never[]) => unknown
  } | undefined
  // The Chat view derives the live policy from its Host-backed settings; this
  // bench reads the same configForms store and maps the mode the same way.
  const configForms = ctx.get('configForms') as unknown as {
    get(): {
      getSnapshot(): { value?: { transcriptView?: string } }
      subscribe(listener: () => void): () => void
    }
  }
  const settingsStore = configForms.get()
  // useSyncExternalStore requires a stable snapshot per state, so cache one
  // policy object per mode instead of rebuilding it on every read.
  const policies = new Map<string, ChatPresentationPolicy>()
  const livePresentation = {
    getSnapshot: (): ChatPresentationPolicy => {
      const mode = settingsStore.getSnapshot().value?.transcriptView ?? 'standard'
      let policy = policies.get(mode)
      if (policy === undefined) {
        policy = { ...POLICIES[mode as keyof typeof POLICIES], collapseTiming: 'completion', foldedReplies: 'all' } as ChatPresentationPolicy
        policies.set(mode, policy)
      }
      return policy
    },
    subscribe: settingsStore.subscribe,
  }
  const usePresentationSource = (select: (value: ChatPresentationPolicy) => unknown) =>
    select(useSyncExternalStore(livePresentation.subscribe, livePresentation.getSnapshot))
  const reset = options.reset ?? createSnapshotStore(0)
  const useGroupAction = (_hidden: boolean, _reveal: () => void) => useRef<HTMLDivElement>(null)
  const hookContext = {
    turnData: undefined,
    disclosureReset: reset,
    useGroupAction,
    usePresentation: usePresentationSource,
  }
  const spec = ctx.slots.spec('conversation.chat.node')
  const hooks = (spec!.inject as {
    hooks: Record<string, (standard: unknown, context: unknown) => unknown>
  }).hooks
  const reducedMotion = options.reducedMotion ?? createSnapshotStore(false)
  const useDisclosure = hooks.disclosure!({}, hookContext)
  const useTurnData = hooks.turnData!({}, hookContext)
  const usePresentation = hooks.presentation!({}, hookContext)
  const useGroupActionBound = hooks.groupAction!({}, hookContext)
  return {
    node: {
      key: 'assistant-1', id: 'assistant-1', target: 'chat', visibility: 'visible', kind: 'assistant-step', anchorSeq: 3,
      location: { kind: 'session' },
      data: { status: options.status ?? 'running', step: 1, turn: 1, time: 0,
        blocks: [
          ...options.reasoning === undefined ? [] : [{ kind: 'reasoning', text: options.reasoning }],
          { kind: 'text', text },
        ],
      },
    },
    sessionId: options.sessionId ?? 'session-1',
    ...(options.groupPart === undefined ? {} : { groupPart: options.groupPart }),
    useDisclosure,
    useTurnData,
    usePresentation,
    useGroupAction: useGroupActionBound,
    renderSlot: (name: string, owner: Record<string, unknown>) => (
      name === 'conversation.chat.message.images'
        ? createElement('span', { 'data-test-images': '' })
        : createElement('span', { 'data-test-reasoning-body': '' }, String(owner.text ?? ''))
    ),
    fileMentions: injected?.fileMentions ?? (() => undefined),
    resolveFilePath: injected?.resolveFilePath ?? ((path: string) => path),
    useContextMenu: () => ({ getTriggerProps: () => ({}) }),
    useMediaQuery: (_query: string) => useSyncExternalStore(reducedMotion.subscribe, reducedMotion.getSnapshot),
    openFile: vi.fn(),
    openSkill: vi.fn(), inspectCall: undefined, forkAt: vi.fn(),
    loadImage: Object.assign(async () => '', { peek: () => undefined }),
    t: ctx.locale.bind('chat'),
  } as never
}

function renderAssistant(ctx: Context, owner: AssistantProps) {
  const Renderer = entry(ctx).component as FunctionComponent<AssistantProps>
  return { Renderer, ...render(<Renderer {...owner} />) }
}

describe('native Chat integration', () => {
  it('mirrors the shared developer-tools switch for native card arbitration', async () => {
    const { developerToolsStore } = await bench()
    expect(developerTools.getSnapshot()).toBe(false)
    await act(async () => { developerToolsStore.set(true) })
    expect(developerTools.getSnapshot()).toBe(true)
  })

  it.each([false, true])('keeps all native components and child seats intact (plugin first: %s)', async (first) => {
    const { ctx, plugin } = await bench(first)
    const assistant = entry(ctx)
    const enhancedComponent = assistant.component
    const otherEntries = ctx.slots.entries('conversation.chat.node').filter(item => item !== assistant)
    const otherComponents = otherEntries.map(item => item.component)
    const view = ctx.slots.entries('conversation.view')[0]
    const NativeView = view?.component
    expect(otherEntries.filter(item => item.options.key === 'turn-process')).toHaveLength(1)
    expect(ctx.slots.entries('conversation.chat.turnTail')).toHaveLength(1)
    expect(ctx.slots.spec('conversation.chat.commandview')).toBeDefined()
    expect(ctx.slots.spec('conversation.chat.assistant-actions')).toBeDefined()
    // The enhancement swaps the component in place: children, inject, and
    // locale seats stay on the native registration.
    expect(isEnhanced(enhancedComponent)).toBe(true)
    expect(assistant.children).toBeDefined()
    expect(assistant.inject).toBeDefined()
    const nativeFace = assistant.inject!('session-1' as never) as Record<string, unknown>
    const nativeFaceAgain = assistant.inject!('session-1' as never) as Record<string, unknown>
    // DSH 0.3 node entries inject plain per-session props; the enhancement only
    // swaps the component, so both calls resolve the same face shape.
    expect(Object.keys(nativeFaceAgain).sort()).toEqual(Object.keys(nativeFace).sort())
    expect(typeof nativeFace.resolveFilePath).toBe('function')
    await plugin.dispose()
    expect(ctx.slots.entries('conversation.view')[0]?.component).toBe(NativeView)
    expect(entry(ctx)).toBe(assistant)
    expect(isEnhanced(entry(ctx).component)).toBe(false)
    expect(entry(ctx).component).not.toBe(enhancedComponent)
    expect(ctx.slots.entries('conversation.chat.node').filter(item => item !== assistant).map(item => item.component)).toEqual(otherComponents)
    expect(ctx.slots.entries('conversation.chat.turnTail')).toHaveLength(0)
  })

  it('injects the live DSH locale into the deliverables card', async () => {
    const { ctx } = await bench()
    const tail = ctx.slots.entries('conversation.chat.turnTail')[0]
    expect(tail).toBeDefined()
    const face = tail!.inject!('session-1' as never) as { getLocale: () => string }
    expect(typeof face.getLocale).toBe('function')
    const active = (ctx.get('locale') as unknown as { getLocale(): { active: string } }).getLocale().active
    expect(face.getLocale()).toBe(active)
  })

  it('retains native work-details previews and independent disclosure resets', async () => {
    const { ctx, settings } = await bench()
    const reset = createSnapshotStore(0)
    const view = renderAssistant(ctx, props(ctx, 'Answer', { status: 'settled', reasoning: 'Reasoning preview\n\nDetails', reset }))
    const row = view.container.querySelector('[data-variant="think"]')!
    expect(row.getAttribute('data-preview')).toBe('true')
    expect(row.getAttribute('data-expanded')).toBeNull()
    await act(async () => { settings.set({ value: { transcriptView: 'compact' } }) })
    expect(row.getAttribute('data-preview')).toBeNull()
    fireEvent.click(view.getByText(ctx.locale.bind('chat')('message.think')))
    expect(row.getAttribute('data-expanded')).toBe('true')
    await act(async () => { reset.set(1) })
    expect(row.getAttribute('data-expanded')).toBeNull()
  })

  it('opens streaming thinking once and keeps a manual collapse closed', async () => {
    const { ctx } = await bench()
    const owner = props(ctx, 'Answer', { reasoning: 'Thinking' })
    const view = renderAssistant(ctx, owner)
    const row = view.container.querySelector('[data-variant="think"]')!
    expect(row.getAttribute('data-expanded')).toBe('true')
    fireEvent.click(view.getByText(ctx.locale.bind('chat')('message.think')))
    expect(row.getAttribute('data-expanded')).toBeNull()
    view.rerender(<view.Renderer {...owner} node={{ ...owner.node, data: { ...owner.node.data, blocks: [{ kind: 'reasoning', text: 'Thinking more' }] } }} />)
    expect(row.getAttribute('data-expanded')).toBeNull()
  })

  it('delegates images, Markdown, unknown blocks and interrupted markers to published DSH', async () => {
    const { ctx } = await bench()
    const owner = props(ctx, '![image](/tmp/native-demo.png)', { status: 'interrupted' })
    const renderSlot = vi.fn((name: string, owner: Record<string, unknown>) => (
      name === 'conversation.chat.message.images'
        ? <span>Native image gallery</span>
        : <span>{String(owner.text ?? '')}</span>
    ))
    const attachment = { kind: 'image' }
    const view = renderAssistant(ctx, { ...owner, renderSlot,
      node: { ...owner.node, data: { ...owner.node.data, blocks: [
        ...owner.node.data.blocks,
        { kind: 'image', attachment } as never,
        { kind: 'other', block: { type: 'custom', value: 42 } } as never,
      ] } },
    })
    expect(view.getByAltText('image').getAttribute('src')).toContain('/api/file?path=')
    expect(renderSlot).toHaveBeenCalledWith('conversation.chat.message.images', expect.objectContaining({
      images: [{ attachment }],
      align: 'start',
    }))
    expect(view.getByText('Native image gallery')).toBeTruthy()
    fireEvent.click(view.getByText(ctx.locale.bind('chat')('message.unknownBlock'), { exact: false }))
    expect(view.container.textContent).toContain('42')
    expect(view.container.textContent).toMatch(/Stopped|已停止/)
  })

  it('reveals live text without losing final output or replaying history on session switch', async () => {
    vi.stubGlobal(CONVERSATION_BOOT_GLOBAL, { ...DEFAULT_CONVERSATION_CONFIG, mode: 'typewriter', revealCharsPerSec: 20 })
    const { ctx } = await bench()
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] })
    const owner = props(ctx, '')
    const view = renderAssistant(ctx, owner)
    const appended = { ...owner, node: { ...owner.node, data: { ...owner.node.data, blocks: [{ kind: 'text' as const, text: 'A👩‍💻'.repeat(20) }] } } }
    view.rerender(<view.Renderer {...appended} />)
    await act(() => vi.advanceTimersByTimeAsync(120))
    const partial = view.container.textContent!
    expect(partial.length).toBeGreaterThan(0)
    expect(partial.length).toBeLessThan(120)
    view.rerender(<view.Renderer {...appended} node={{ ...appended.node, data: { ...appended.node.data, status: 'settled' } }} />)
    // Settling no longer drops the queue: the already-typed prefix stays on
    // screen while the remainder drains at the faster settle rate.
    expect(view.container.textContent).not.toBe('A👩‍💻'.repeat(20))
    await act(() => vi.advanceTimersByTimeAsync(1000))
    expect(view.container.textContent).toBe('A👩‍💻'.repeat(20))
    view.rerender(<view.Renderer {...props(ctx, 'Historical answer', { status: 'settled', sessionId: 'session-2' })} />)
    expect(view.container.textContent).toBe('Historical answer')
  })

  it('renders reasoning and response group parts exactly once', async () => {
    const { ctx } = await bench()
    const Renderer = entry(ctx).component as FunctionComponent<AssistantProps>
    const owner = props(ctx, 'Final answer', { status: 'settled', reasoning: 'Native reasoning' })
    const view = render(<><Renderer {...owner} groupPart="reasoning" /><Renderer {...owner} groupPart="response" /></>)
    expect(view.getAllByText('Final answer')).toHaveLength(1)
    expect(view.getAllByText('Native reasoning')).toHaveLength(1)
  })

  it('applies live preferences through the native disclosure without remounting it', async () => {
    const { ctx, plugin } = await bench()
    await plugin.dispose()
    const preference = createSnapshotStore({
      thinkAutoExpand: false,
      mode: DEFAULT_CONVERSATION_CONFIG.mode,
      preset: DEFAULT_CONVERSATION_CONFIG.preset,
      revealCharsPerSec: DEFAULT_CONVERSATION_CONFIG.revealCharsPerSec,
    })
    const Native = entry(ctx).component as FunctionComponent<AssistantProps>
    const Renderer = enhanceNativeAssistant(Native as never, preference)
    const owner = props(ctx, 'Response', { reasoning: 'Live thinking' })
    const view = render(<Renderer {...owner} />)
    const row = view.container.querySelector('[data-variant="think"]')!
    expect(row.getAttribute('data-expanded')).toBeNull()
    await act(async () => { preference.set({ ...preference.getSnapshot(), thinkAutoExpand: true }) })
    expect(row.getAttribute('data-expanded')).toBe('true')
    await act(async () => { preference.set({ ...preference.getSnapshot(), thinkAutoExpand: false }) })
    expect(row.getAttribute('data-expanded')).toBeNull()
    expect(view.container.querySelector('[data-variant="think"]')).toBe(row)
  })

  it('applies a live reveal-mode change without remounting the assistant row', async () => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance', 'Date'] })
    const { ctx } = await bench()
    const preference = createSnapshotStore<ConversationSettings>({
      thinkAutoExpand: true,
      mode: 'typewriter',
      preset: 'balanced',
      revealCharsPerSec: 20,
    })
    const Seen = (props: AssistantProps) => createElement(
      'div',
      null,
      props.node.data.blocks.map(block => block.kind === 'text' ? block.text : '').join(''),
    )
    const Renderer = enhanceNativeAssistant(Seen as never, preference)
    const owner = props(ctx, '')
    const view = render(<Renderer {...owner} />)
    const appended = {
      ...owner,
      node: {
        ...owner.node,
        data: { ...owner.node.data, blocks: [{ kind: 'text' as const, text: 'x'.repeat(80) }] },
      },
    }
    view.rerender(<Renderer {...appended} />)
    await act(() => vi.advanceTimersByTimeAsync(120))
    expect(view.container.textContent!.length).toBeLessThan(80)
    await act(async () => {
      preference.set({ ...preference.getSnapshot(), mode: 'teleprompter' })
    })
    expect(view.container.textContent).toBe('x'.repeat(80))
  })

  it('bypasses the reveal queue when reduced motion is enabled during a stream', async () => {
    vi.stubGlobal(CONVERSATION_BOOT_GLOBAL, { ...DEFAULT_CONVERSATION_CONFIG, mode: 'typewriter' })
    const reducedMotion = createSnapshotStore(false)
    const { ctx } = await bench()
    const owner = props(ctx, '', { reducedMotion })
    const view = renderAssistant(ctx, owner)
    const updated = { ...owner, node: { ...owner.node, data: { ...owner.node.data, blocks: [{ kind: 'text' as const, text: 'Visible immediately' }] } } }
    view.rerender(<view.Renderer {...updated} />)
    expect(view.container.textContent).toBe('')
    await act(async () => { reducedMotion.set(true) })
    expect(view.container.textContent).toBe('Visible immediately')
    view.unmount()
  })

  it('wraps a replacement assistant in place and keeps its child slots', async () => {
    const { ctx } = await bench()
    const Custom = () => null
    const unregister = ctx.slots.register({
      name: 'conversation.chat.node', key: 'assistant-step', priority: -10,
      children: { 'custom.assistant.actions': { kind: 'single', scope: 'session' } },
    } as never, Custom)
    const winner = entry(ctx)
    expect(winner.component).not.toBe(Custom)
    expect(isEnhanced(winner.component)).toBe(true)
    expect(winner.children).toBeDefined()
    expect(ctx.slots.spec('custom.assistant.actions' as never)).toBeDefined()
    unregister()
    const restored = entry(ctx)
    expect(isEnhanced(restored.component)).toBe(true)
    expect(restored.children).toBeDefined()
  })

  it('does not alter a tool registered after activation or its nested child slot', async () => {
    const { ctx } = await bench()
    const Tool = memo(() => <div data-tool="custom">Native custom tool</div>)
    ctx.slots.register({ name: 'conversation.chat.node', key: 'custom-tool', children: {
      'custom.tool.details': { kind: 'single', scope: 'session' },
    } } as never, Tool)
    expect(ctx.slots.entries('conversation.chat.node').find(item => item.options.key === 'custom-tool')?.component).toBe(Tool)
    const view = render(createElement(Tool))
    expect(view.getByText('Native custom tool').parentElement).toBe(view.container)
  })

  it('restores the native renderer when the original unloads, and rewraps on reload', async () => {
    const { ctx, native } = await bench()
    await native.dispose()
    expect(ctx.slots.entries('conversation.chat.node')).toHaveLength(0)
    const reload = ctx.plugin({ inject: NATIVE_INJECT, apply: applyNativeChat })
    await reload.await()
    expect(isEnhanced(entry(ctx).component)).toBe(true)
    expect(entry(ctx).locale).toBe('chat')
  })
})
