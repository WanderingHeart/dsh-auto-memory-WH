import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { EventEmitter } from 'node:events'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session'
import { MemoryStore } from '../src/store.ts'
import { registerConsolidation } from '../src/consolidate.ts'
import {
  SETTINGS_FILE,
  readSettingsSummarizeModelSync,
  writeSettingsSummarizeModel,
} from '../src/summarize-model.ts'

interface FakeLlmSpec {
  providers: Array<{ id: string; name: string; models: Array<{ id: string; name: string }> }>
  streamText?: string
  onStream?: (request: { provider: string; model: string }) => void
}

function makeFakeContext(llmSpec: FakeLlmSpec) {
  const emitter = new EventEmitter()
  const streamCalls: Array<{ provider: string; model: string }> = []
  const disposers: Array<() => Promise<void> | void> = []

  const llm = {
    listProviders: () => llmSpec.providers.map(({ id, name }) => ({ id, name })),
    listModels: async (provider: string) => {
      const found = llmSpec.providers.find(p => p.id === provider)
      if (!found) throw new Error(`unknown provider ${provider}`)
      return found.models.map(m => ({ provider, id: m.id, name: m.name }))
    },
    async *stream(request: { provider: string; model: string }) {
      streamCalls.push({ provider: request.provider, model: request.model })
      llmSpec.onStream?.(request)
      const text = llmSpec.streamText ?? JSON.stringify([
        {
          name: 'preferred-coding-style',
          title: '偏好极简代码风格',
          description: '用户长期偏好简洁可维护的 TypeScript 代码风格。',
          type: 'user',
          body: '用户明确偏好简洁可维护的 TypeScript 代码，并在跨项目中保持一致。',
          scope: 'user',
          importance: 8,
          evidence: '我平时写 TypeScript 非常喜欢保持函数简洁，不要过度封装。',
        },
      ])
      yield { type: 'block-start', index: 0, blockType: 'text' }
      yield { type: 'text-delta', index: 0, text }
      yield { type: 'block-end', index: 0, block: { type: 'text', text } }
      yield { type: 'finish', reason: { kind: 'stop' } }
    },
  }

  const ctx = {
    on: (event: string, listener: (...args: unknown[]) => void) => {
      emitter.on(event, listener)
      return () => { emitter.off(event, listener) }
    },
    get: (name: string) => (name === 'llm' ? llm : undefined),
    effect: (fn: () => Generator<() => Promise<void> | void>) => {
      const gen = fn()
      const first = gen.next()
      if (typeof first.value === 'function') disposers.push(first.value)
    },
    logger: {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
    },
  } as unknown as Context

  const emit = (event: string, ...args: unknown[]) => emitter.emit(event, ...args)
  const dispose = async () => {
    for (const d of disposers) await d()
  }
  return { ctx, emit, streamCalls, dispose, llm }
}

function feedConversation(emit: (event: string, ...args: unknown[]) => void, sessionId: string, cwd: string, route?: { provider: string; model: string }) {
  const session = {
    id: sessionId,
    header: { cwd, delegationDepth: 0 },
    requestHeader: () => (route ? { config: route } : undefined),
  }
  if (route) {
    emit('agent/created', { agent: { session, options: { provider: route.provider, model: route.model } } })
  }
  emit('session/event', session, {
    type: 'user/message',
    time: Date.now() - 2000,
    data: {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '我平时写 TypeScript 非常喜欢保持函数简洁，不要过度封装。' + ' 补充一些背景说明。'.repeat(25) }],
    },
  })
  emit('session/event', session, {
    type: 'assistant/message',
    time: Date.now() - 1000,
    data: {
      message: {
        content: [{ type: 'text', text: '明白，我会保持实现简洁直接，不引入无意义的抽象层。' }],
      },
    },
  })
  emit('session/event', session, {
    type: 'user/message',
    time: Date.now(),
    data: {
      source: { kind: 'user' },
      content: [{ type: 'text', text: '另外所有代码注释和文档都统一用简体中文来写，方便我回头查阅。' + ' 这条规范长期有效。'.repeat(25) }],
    },
  })
  return session
}

describe('summarize model selection, persistence, and safe no-fallback', () => {
  let root: string
  let projectCwd: string
  let store: MemoryStore

  beforeEach(async () => {
    root = await fs.mkdtemp(join(tmpdir(), 'wh-sum-model-'))
    projectCwd = join(root, 'workspace-demo')
    await fs.mkdir(projectCwd, { recursive: true })
    store = new MemoryStore(root)
    // 通过写入一条初始记忆保证 .wh-format.json 已初始化
    await store.write({ name: 'seed-note', description: 'seed', body: 'seed body', type: 'reference' }, 'user')
  })

  afterEach(async () => {
    await fs.rm(root, { recursive: true, force: true })
  })

  const sessionRoute = { provider: 'expensive', model: 'opus-max' }
  const pinned = { provider: 'budget', model: 'mini' }
  function setup(config = false) {
    const fake = makeFakeContext({
      providers: [sessionRoute, pinned].map(({ provider, model }) =>
        ({ id: provider, name: provider, models: [{ id: model, name: model }] })),
    })
    const handle = registerConsolidation(fake.ctx, store, {
      autoSummarize: true, autoSummarizeMaxMemories: 5, autoSummarizeMaxTokens: 2048,
      autoSummarizeMinTurns: 2, autoSummarizeMinChars: 100, autoSummarizeDedupe: true,
      autoSummarizeIdleMinutes: 1, enableUserScope: true, minImportance: 4, persistenceRoot: root,
      ...(config ? { autoSummarizeProvider: pinned.provider, autoSummarizeModel: pinned.model } : {}),
    })
    return { fake, handle }
  }

  it.each([
    ['broken JSON', '{', false],
    ['broken JSON with plugin default', '{', true],
    ['missing model', '{"summarizeModel":{"provider":"budget"}}', false],
    ['null override', '{"summarizeModel":null}', false],
    ['invalid root', '[]', false],
    ['oversized file', ' '.repeat(65536) + '{}', false],
    ['directory', undefined, false],
  ] as const)('blocks manual fallback on %s, keeping the pending transcript', async (_, raw, config) => {
    const { fake, handle } = setup(config)
    try {
      const file = join(root, SETTINGS_FILE)
      if (raw === undefined) await fs.mkdir(file)
      else await fs.writeFile(file, raw)
      feedConversation(fake.emit, 'pending', projectCwd, sessionRoute)
      const result = await handle.summarize('pending' as SessionId)
      expect(fake.streamCalls).toEqual([])
      expect(result).toMatchObject({ ok: false, reason: 'configured-model-unavailable' })
      expect(handle.stats()).toMatchObject({ lastOutcome: 'model-unavailable', lastReason: 'settings-invalid' })
      expect(handle.recent(1)[0]?.lines).toBe(3)
      expect(await handle.summarizeModelState()).toMatchObject({
        effectiveSource: 'settings', effectiveModel: null, effectiveModelAvailable: false,
        unavailableReason: 'settings-invalid', warning: expect.stringContaining('暂停'),
      })
      if (raw === undefined) await fs.rmdir(file)
      await fs.writeFile(file, JSON.stringify({ summarizeModel: pinned }))
      expect((await handle.summarize('pending' as SessionId)).ok).toBe(true)
      expect(fake.streamCalls).toEqual([pinned])
    } finally { await fake.dispose() }
  })

  it.each(['idle', 'dispose'])('rechecks damaged settings on %s', async trigger => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const { fake, handle } = setup()
    try {
      await writeSettingsSummarizeModel(root, pinned)
      const session = feedConversation(fake.emit, trigger, projectCwd, sessionRoute)
      await fs.writeFile(join(root, SETTINGS_FILE), '{')
      if (trigger === 'idle') await vi.advanceTimersByTimeAsync(60001)
      else fake.emit('agent/disposed', { agent: { session, options: sessionRoute } })
      await handle.flush()
      expect(fake.streamCalls).toEqual([])
      expect(handle.stats()).toMatchObject({ lastTrigger: trigger, lastOutcome: 'model-unavailable' })
    } finally { vi.useRealTimers(); await fake.dispose() }
  })

  it('still follows the session on missing settings or intentional reset', async () => {
    const { fake, handle } = setup()
    try {
      for (const id of ['missing', 'reset']) {
        if (id === 'reset') {
          await handle.setSummarizeModel(pinned)
          await handle.setSummarizeModel(null)
        }
        feedConversation(fake.emit, id, projectCwd, sessionRoute)
        await handle.summarize(id as SessionId)
      }
      expect(fake.streamCalls).toEqual([sessionRoute, sessionRoute])
    } finally { await fake.dispose() }
  })

  it.each(['providers', 'models', 'exception', 'empty', 'stream-error'])('handles catalog and stream errors without rerouting: %s', async mode => {
    const { fake, handle } = setup(true)
    try {
      if (mode === 'providers') vi.spyOn(fake.llm, 'listProviders').mockReturnValue({} as never)
      if (mode === 'models') vi.spyOn(fake.llm, 'listModels').mockResolvedValue({} as never)
      if (mode === 'exception') vi.spyOn(fake.llm, 'listModels').mockRejectedValue(new Error('catalog offline'))
      if (mode === 'empty') vi.spyOn(fake.llm, 'listModels').mockResolvedValue([])
      if (mode === 'stream-error') vi.spyOn(fake.llm, 'stream').mockImplementation(() => {
        throw new Error('stream offline')
      })
      feedConversation(fake.emit, 'catalog', projectCwd, sessionRoute)
      const state = await handle.summarizeModelState()
      const result = await handle.summarize('catalog' as SessionId)
      if (mode === 'empty') {
        expect(fake.streamCalls).toEqual([pinned])
      } else if (mode === 'stream-error') {
        expect(result.ok).toBe(false)
        expect(fake.llm.stream).toHaveBeenCalledExactlyOnceWith(expect.objectContaining(pinned))
      } else {
        expect(state.unavailableReason).toBe('provider-error')
        expect(result).toMatchObject({ ok: false, reason: 'configured-model-unavailable' })
        expect(fake.streamCalls).toEqual([])
      }
    } finally { await fake.dispose() }
  })

  it('preserves unreadable settings instead of overwriting unrelated keys', async () => {
    const path = join(root, SETTINGS_FILE)
    await fs.writeFile(path, '{"other":1,')
    await expect(writeSettingsSummarizeModel(root, pinned)).rejects.toThrow(/READ_ONLY/)
    expect(await fs.readFile(path, 'utf8')).toBe('{"other":1,')
  })

  it('persists summarizeModel in settings.json while preserving existing keys and clearing cleanly', async () => {
    const settingsPath = join(root, SETTINGS_FILE)
    await fs.writeFile(settingsPath, JSON.stringify({ existingFlag: true, customLabel: 'keep-me' }, null, 2) + '\n', 'utf8')

    await writeSettingsSummarizeModel(root, { provider: 'deepseek', model: 'deepseek-chat' })
    const saved = JSON.parse(await fs.readFile(settingsPath, 'utf8')) as Record<string, unknown>
    expect(saved.existingFlag).toBe(true)
    expect(saved.customLabel).toBe('keep-me')
    expect(saved.summarizeModel).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    expect(readSettingsSummarizeModelSync(root).selection).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })

    await writeSettingsSummarizeModel(root, null)
    const cleared = JSON.parse(await fs.readFile(settingsPath, 'utf8')) as Record<string, unknown>
    expect(cleared.existingFlag).toBe(true)
    expect(cleared.customLabel).toBe('keep-me')
    expect('summarizeModel' in cleared).toBe(false)
    expect(readSettingsSummarizeModelSync(root).selection).toBeNull()
  })

  it('refuses to write settings.json into an unmarked non-empty legacy directory', async () => {
    const legacy = await fs.mkdtemp(join(tmpdir(), 'wh-legacy-settings-'))
    try {
      await fs.writeFile(join(legacy, 'old-file.md'), 'legacy content', 'utf8')
      await expect(writeSettingsSummarizeModel(legacy, { provider: 'deepseek', model: 'deepseek-chat' }))
        .rejects.toThrow(/READ_ONLY/)
    } finally {
      await fs.rm(legacy, { recursive: true, force: true })
    }
  })

  it('prefers settings.json override > Config override > active session route for both manual and dispose consolidation', async () => {
    const fake = makeFakeContext({
      providers: [
        { id: 'expensive', name: 'Expensive AI', models: [{ id: 'opus-max', name: 'Opus Max' }] },
        { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }, { id: 'deepseek-mini', name: 'DeepSeek Mini' }] },
      ],
    })
    const handle = registerConsolidation(fake.ctx, store, {
      autoSummarize: true,
      autoSummarizeMaxMemories: 5,
      autoSummarizeMaxTokens: 2048,
      autoSummarizeMinTurns: 2,
      autoSummarizeMinChars: 100,
      autoSummarizeDedupe: true,
      autoSummarizeIdleMinutes: 0,
      autoSummarizeProvider: 'deepseek',
      autoSummarizeModel: 'deepseek-chat',
      enableUserScope: true,
      minImportance: 4,
      persistenceRoot: root,
    })

    try {
      // 1) 未在面板覆盖时，生效的是 Config 指定的 deepseek/deepseek-chat，而非会话的高价 expensive/opus-max
      const stateFromConfig = await handle.summarizeModelState()
      expect(stateFromConfig.effectiveSource).toBe('config')
      expect(stateFromConfig.effectiveModel).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
      expect(stateFromConfig.effectiveModelAvailable).toBe(true)
      expect(stateFromConfig.availableModels).toHaveLength(3)

      feedConversation(fake.emit, 'sess-config', projectCwd, { provider: 'expensive', model: 'opus-max' })
      const configOutcome = await handle.summarize('sess-config' as SessionId)
      expect(configOutcome.ok).toBe(true)
      expect(fake.streamCalls).toEqual([{ provider: 'deepseek', model: 'deepseek-chat' }])

      // 2) 在面板选择 deepseek/deepseek-mini 后，覆盖 Config 并在自动 dispose 固化中也生效
      const stateFromSettings = await handle.setSummarizeModel({ provider: 'deepseek', model: 'deepseek-mini' })
      expect(stateFromSettings.effectiveSource).toBe('settings')
      expect(stateFromSettings.effectiveModel).toEqual({ provider: 'deepseek', model: 'deepseek-mini' })
      expect(handle.stats().modelStrategy).toEqual({ source: 'settings', provider: 'deepseek', model: 'deepseek-mini' })

      const session2 = feedConversation(fake.emit, 'sess-settings', projectCwd, { provider: 'expensive', model: 'opus-max' })
      fake.emit('agent/disposed', { agent: { session: session2, options: { provider: 'expensive', model: 'opus-max' } } })
      await handle.flush()
      expect(fake.streamCalls[1]).toEqual({ provider: 'deepseek', model: 'deepseek-mini' })
    } finally {
      await fake.dispose()
    }
  })

  it('strictly refuses to fall back to the expensive session model when the selected summarize model is removed', async () => {
    // 预先在 settings.json 中锁定了一个之后会被移除的低价模型
    await writeSettingsSummarizeModel(root, { provider: 'cheap-provider', model: 'budget-mini' })

    const fake = makeFakeContext({
      providers: [
        { id: 'expensive', name: 'Expensive AI', models: [{ id: 'opus-max', name: 'Opus Max' }] },
      ],
    })
    const handle = registerConsolidation(fake.ctx, store, {
      autoSummarize: true,
      autoSummarizeMaxMemories: 5,
      autoSummarizeMaxTokens: 2048,
      autoSummarizeMinTurns: 2,
      autoSummarizeMinChars: 100,
      autoSummarizeDedupe: true,
      autoSummarizeIdleMinutes: 0,
      enableUserScope: true,
      minImportance: 4,
      persistenceRoot: root,
    })

    try {
      const state = await handle.summarizeModelState()
      expect(state.effectiveSource).toBe('settings')
      expect(state.effectiveModelAvailable).toBe(false)
      expect(state.unavailableReason).toBe('provider-missing')

      feedConversation(fake.emit, 'sess-safe', projectCwd, { provider: 'expensive', model: 'opus-max' })
      const outcome = await handle.summarize('sess-safe' as SessionId)
      expect(outcome).toEqual({
        ok: false,
        reason: 'configured-model-unavailable',
        model: 'cheap-provider/budget-mini',
      })
      // 关键红线：绝不调用 llm.stream，绝不偷偷切到 expensive/opus-max
      expect(fake.streamCalls).toHaveLength(0)

      // 诊断与失败记录保留，方便用户更换模型后重试
      expect(handle.stats().lastOutcome).toBe('model-unavailable')
      const recent = handle.recent(5)
      expect(recent).toHaveLength(1)
      expect(recent[0]?.lastFailure?.outcome).toBe('model-unavailable')
    } finally {
      await fake.dispose()
    }
  })

  it('refuses fallback when Config-specified model id is no longer present under its provider', async () => {
    const fake = makeFakeContext({
      providers: [
        { id: 'deepseek', name: 'DeepSeek', models: [{ id: 'deepseek-reasoner', name: 'Reasoner' }] },
        { id: 'expensive', name: 'Expensive AI', models: [{ id: 'opus-max', name: 'Opus Max' }] },
      ],
    })
    const handle = registerConsolidation(fake.ctx, store, {
      autoSummarize: true,
      autoSummarizeMaxMemories: 5,
      autoSummarizeMaxTokens: 2048,
      autoSummarizeMinTurns: 2,
      autoSummarizeMinChars: 100,
      autoSummarizeDedupe: true,
      autoSummarizeIdleMinutes: 0,
      autoSummarizeProvider: 'deepseek',
      autoSummarizeModel: 'deepseek-retired-v1',
      enableUserScope: true,
      minImportance: 4,
      persistenceRoot: root,
    })

    try {
      const state = await handle.summarizeModelState()
      expect(state.effectiveSource).toBe('config')
      expect(state.effectiveModelAvailable).toBe(false)
      expect(state.unavailableReason).toBe('model-missing')

      feedConversation(fake.emit, 'sess-cfg-missing', projectCwd, { provider: 'expensive', model: 'opus-max' })
      const outcome = await handle.summarize('sess-cfg-missing' as SessionId)
      expect(outcome).toEqual({
        ok: false,
        reason: 'configured-model-unavailable',
        model: 'deepseek/deepseek-retired-v1',
      })
      expect(fake.streamCalls).toHaveLength(0)
    } finally {
      await fake.dispose()
    }
  })
})
