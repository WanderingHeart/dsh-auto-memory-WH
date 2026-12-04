/**
 * v1.1.1-rc.3 会话总结截断、重试机制、分段、滑动缓冲与持久化诊断验收测试。
 *
 * 完整覆盖交接文档（2026-12-04_003）中的 P0/P1 验收项：
 * 1. max-tokens / parse-error / llm-error：0 写入、保留手动重试入口、同内容同配置自动不重复调用；
 * 2. [] / 全部重复 / 低质量 / 低重要度：推进游标并准确区分零写入原因；
 * 3. 逐项写入中途失败：保留已写入计数与失败诊断，修复后重试幂等去重不产生双份记忆；
 * 4. 调整预算并重启恢复：持久化 `.wh-consolidation-runs.json` 不含原文/原始 sessionId，重启后恢复诊断与游标；
 * 5. 长会话按消息边界分段（中途截断 0 写入、全段成功去重合并）与 40 行滑动缓冲追加新消息；
 * 6. 写入后列表、关系图与人物弧光均可见新记忆，只读概览缓存不制造额外节点。
 */

import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { GenerateOptions } from '@deepseek-ai/dsh-llm'
import { registerConsolidation, type ConsolidationOptions } from '../src/consolidate.ts'
import { CONSOLIDATION_STATE_FILE } from '../src/consolidation-stats.ts'
import { MemoryStore } from '../src/store.ts'
import { buildGraph } from '../src/relatedness.ts'
import { buildArcView, scanArc } from '../src/arc.ts'
import { prepareArcNarrative, writeArcNarrativeCache } from '../src/arc-narrative.ts'

type Handler = (...args: unknown[]) => unknown

const diagnosticWarn = () => vi.fn((message: string) => {
  if (message.includes('consolidation stopped on write error')) console.error(message)
})

interface ScriptedStep {
  finish: 'stop' | 'max-tokens' | 'error' | 'aborted'
  text?: string
}

const bus = () => {
  const handlers = new Map<string, Handler[]>()
  return {
    on(name: string, handler: Handler) {
      handlers.set(name, [...(handlers.get(name) ?? []), handler])
    },
    emit(name: string, ...args: unknown[]) {
      for (const handler of handlers.get(name) ?? []) handler(...args)
    },
  }
}

const makeScriptedLlm = (steps: ScriptedStep[]) => {
  const calls: GenerateOptions[] = []
  let index = 0
  return {
    calls,
    push(step: ScriptedStep) { steps.push(step) },
    llm: {
      async *stream(request: GenerateOptions) {
        calls.push(request)
        const step = steps[Math.min(index, steps.length - 1)] ?? { finish: 'stop', text: '[]' }
        index += 1
        if (step.text !== undefined && step.text.length > 0) {
          yield { type: 'block-start' as const, index: 0, blockType: 'text' as const }
          yield { type: 'text-delta' as const, index: 0, text: step.text }
        }
        if (step.finish === 'error') {
          yield { type: 'finish' as const, reason: { kind: 'error' as const, failure: { code: 'synthetic', message: 'synthetic llm failure' } } }
          return
        }
        if (step.finish === 'aborted') {
          yield { type: 'finish' as const, reason: { kind: 'aborted' as const, failure: { code: 'aborted', message: 'aborted' } } }
          return
        }
        yield { type: 'finish' as const, reason: { kind: step.finish === 'max-tokens' ? ('max-tokens' as const) : ('stop' as const) } }
      },
    },
  }
}

const baseOptions = (root: string, overrides: Partial<ConsolidationOptions> = {}): ConsolidationOptions => ({
  autoSummarize: true,
  autoSummarizeMaxMemories: 5,
  autoSummarizeMaxTokens: 2048,
  autoSummarizeMinTurns: 1,
  autoSummarizeMinChars: 0,
  autoSummarizeDedupe: true,
  autoSummarizeIdleMinutes: 60,
  enableUserScope: true,
  minImportance: 4,
  persistenceRoot: root,
  ...overrides,
})

const userEvent = (text: string, time = Date.now()) => ({
  type: 'user/message',
  time,
  data: { source: { kind: 'user' }, content: [{ type: 'text', text }] },
})

const assistantEvent = (text: string, time = Date.now()) => ({
  type: 'assistant/message',
  time,
  data: { message: { content: [{ type: 'text', text }] } },
})

describe('consolidation truncation, retry, chunking and persistence (1.1.1-rc.3)', () => {
  let root: string | undefined
  const handles: Array<{ flush: () => Promise<void> }> = []

  afterEach(async () => {
    vi.useRealTimers()
    await Promise.allSettled(handles.map(h => h.flush()))
    handles.length = 0
    if (root !== undefined) await rm(root, { recursive: true, force: true })
    root = undefined
  })

  it('retains pending transcript on max-tokens truncation with 0 writes and suppresses repeated auto calls', async () => {
    vi.useFakeTimers()
    root = await mkdtemp(join(tmpdir(), 'dsh-wh-retry-trunc-'))
    const events = bus()
    const llm = makeScriptedLlm([
      { finish: 'max-tokens', text: '[{"name":"half-baked","description":"cut off' },
      { finish: 'stop', text: JSON.stringify([{ name: 'pref-editor', title: '编辑器偏好', description: '用户偏好 Neovim 快捷键', type: 'user', scope: 'user', body: '用户长期使用 Neovim 快捷键布局。', importance: 8, evidence: '我平时一直用 Neovim 快捷键布局' }]) },
    ])
    const ctx = {
      on: (name: string, handler: Handler) => { events.on(name, handler) },
      get: (name: string) => (name === 'llm' ? llm.llm : undefined),
      logger: { info: vi.fn(), warn: diagnosticWarn() },
      effect: vi.fn(),
    } as unknown as Context
    const store = new MemoryStore(root)
    const session = { id: 'sess-trunc-secret-id', header: { cwd: root, delegationDepth: 0 } }
    const agent = { session, options: { provider: 'provider-a', model: 'model-a', subagentDepth: 0 } }
    const handle = registerConsolidation(ctx, store, baseOptions(root, { autoSummarizeMaxTokens: 2048 }))

    events.emit('agent/created', { agent })
    events.emit('session/event', session, userEvent('我平时一直用 Neovim 快捷键布局，帮我记住这一点。'))
    events.emit('session/event', session, assistantEvent('好的，记下了。'))

    // 1. 手动触发遭遇 max-tokens 截断
    const first = await handle.summarize('sess-trunc-secret-id' as never)
    expect(first).toEqual({ ok: false, reason: 'truncated' })
    expect(llm.calls).toHaveLength(1)
    expect(await store.listAll(root)).toHaveLength(0)

    // 2. 手动菜单仍保留该会话并标明截断诊断
    const pending = handle.recent(3)
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({
      id: 'sess-trunc-secret-id',
      lines: 2,
      lastFailure: { outcome: 'truncated', maxTokens: 2048, written: 0 },
    })

    // 3. 同一内容 + 同一上限下，闲置自动触发与会话结束均被抑制，不再重复调用模型
    await vi.advanceTimersByTimeAsync(3_600_005)
    await handle.flush()
    expect(llm.calls).toHaveLength(1)

    events.emit('agent/disposed', { agent })
    await handle.flush()
    expect(llm.calls).toHaveLength(1)

    // 4. 追加新消息后指纹改变，重新恢复会话允许再次总结并成功写入
    events.emit('agent/created', { agent })
    events.emit('session/event', session, userEvent('补充：我在 Windows 和 Linux 上都保持相同键位。'))
    const second = await handle.summarize('sess-trunc-secret-id' as never)
    expect(second).toEqual({ ok: true, written: 1 })
    expect(llm.calls).toHaveLength(2)
    expect(await store.list('user')).toHaveLength(1)
    expect(handle.recent(3)).toHaveLength(0)
    await handle.flush()
  })

  it('handles parse-error and llm-error without consuming, and classifies [] / duplicate / low-quality / low-importance', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-wh-retry-cases-'))
    const events = bus()
    const llm = makeScriptedLlm([
      { finish: 'stop', text: 'not valid json at all' },
      { finish: 'error' },
      { finish: 'stop', text: '[]' },
      { finish: 'stop', text: JSON.stringify([{ name: 'notes', description: '通用备忘', type: 'reference', scope: 'user', body: '这是一个通用备忘条目。', importance: 7 }]) },
      { finish: 'stop', text: JSON.stringify([{ name: 'minor-link', description: '随手看过的网页', type: 'reference', scope: 'user', body: '随手看过一个一次性页面。', importance: 2 }]) },
      { finish: 'stop', text: JSON.stringify([{ name: 'rust-toolchain', title: 'Rust 工具链', description: '项目使用 Rust 1.85', type: 'project', scope: 'project', body: '本项目固定使用 Rust 1.85 工具链。', importance: 7, userSummary: null }]) },
      { finish: 'stop', text: JSON.stringify([{ name: 'compiler-runtime-info', description: '编译器版本', type: 'project', scope: 'project', body: '本项目固定使用 Rust 1.85 工具链。', importance: 7, userSummary: null }]) },
    ])
    const ctx = {
      on: (name: string, handler: Handler) => { events.on(name, handler) },
      get: (name: string) => (name === 'llm' ? llm.llm : undefined),
      logger: { info: vi.fn(), warn: diagnosticWarn() },
      effect: vi.fn(),
    } as unknown as Context
    const store = new MemoryStore(root)
    const session = { id: 's-cases', header: { cwd: root, delegationDepth: 0 } }
    const agent = { session, options: { provider: 'p', model: 'm', subagentDepth: 0 } }
    const handle = registerConsolidation(ctx, store, baseOptions(root, { autoSummarizeIdleMinutes: 0 }))
    handles.push(handle)

    events.emit('agent/created', { agent })
    events.emit('session/event', session, userEvent('第一轮有效对话内容。'))

    // parse-error: 不消费，仍可见
    expect(await handle.summarize('s-cases' as never)).toEqual({ ok: false, reason: 'parse-error' })
    expect(handle.recent(3)[0]?.lastFailure?.outcome).toBe('parse-error')

    // llm-error: 不消费，仍可见
    expect(await handle.summarize('s-cases' as never)).toEqual({ ok: false, reason: 'llm-error' })
    expect(handle.recent(3)[0]?.lastFailure?.outcome).toBe('llm-error')

    // []: 消费，并明确分类为 empty
    expect(await handle.summarize('s-cases' as never)).toEqual({ ok: true, written: 0, reason: 'empty', skipDetail: { empty: true } })
    expect(handle.recent(3)).toHaveLength(0)
    expect(handle.stats()).toMatchObject({ lastOutcome: 'nothing-written', lastReason: 'empty' })

    // 低质量通用名: 消费，明确分类为 low-quality
    events.emit('session/event', session, userEvent('第二轮：记录一个通用名称测试。'))
    expect(await handle.summarize('s-cases' as never)).toMatchObject({ ok: true, written: 0, reason: 'low-quality' })

    // 低重要度: 消费，明确分类为 low-importance
    events.emit('session/event', session, userEvent('第三轮：记录一个低重要度测试。'))
    expect(await handle.summarize('s-cases' as never)).toMatchObject({ ok: true, written: 0, reason: 'low-importance' })

    // 正常写入 1 条，再输出重复候选 → 明确分类为 all-duplicate
    events.emit('session/event', session, userEvent('第四轮：项目固定使用 Rust 1.85。'))
    expect(await handle.summarize('s-cases' as never)).toEqual({ ok: true, written: 1 })
    events.emit('session/event', session, userEvent('第五轮：再次确认 Rust 1.85。'))
    expect(await handle.summarize('s-cases' as never)).toMatchObject({ ok: true, written: 0, reason: 'all-duplicate' })
    expect(await store.list('project', root)).toHaveLength(1)
    await handle.flush()
  })

  it('recovers cleanly from a mid-batch write failure without creating duplicate memories on retry', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-wh-retry-partial-'))
    const events = bus()
    const batch = JSON.stringify([
      { name: 'db-engine-postgres', title: '数据库选型', description: '后端固定使用 PostgreSQL 16', type: 'project', scope: 'project', body: '后端服务统一使用 PostgreSQL 16。', importance: 7, userSummary: null, evidence: '后端服务统一使用 PostgreSQL 16' },
      { name: 'cache-engine-redis', title: '缓存选型', description: '会话缓存使用 Redis 7', type: 'project', scope: 'project', body: '在线会话缓存使用 Redis 7。', importance: 7, userSummary: null, evidence: '在线会话缓存使用 Redis 7' },
    ])
    const llm = makeScriptedLlm([
      { finish: 'stop', text: batch },
      { finish: 'stop', text: batch },
    ])
    const ctx = {
      on: (name: string, handler: Handler) => { events.on(name, handler) },
      get: (name: string) => (name === 'llm' ? llm.llm : undefined),
      logger: { info: vi.fn(), warn: diagnosticWarn() },
      effect: vi.fn(),
    } as unknown as Context
    const store = new MemoryStore(root)
    const originalWrite = store.write.bind(store)
    let writeAttempt = 0
    vi.spyOn(store, 'write').mockImplementation(async (...args) => {
      writeAttempt += 1
      if (writeAttempt === 2) throw new Error('EIO: synthetic disk full on second item')
      return originalWrite(...args)
    })

    const session = { id: 's-partial', header: { cwd: root, delegationDepth: 0 } }
    const agent = { session, options: { provider: 'p', model: 'm', subagentDepth: 0 } }
    const handle = registerConsolidation(ctx, store, baseOptions(root, { autoSummarizeIdleMinutes: 0 }))
    handles.push(handle)

    events.emit('agent/created', { agent })
    events.emit('session/event', session, userEvent('后端服务统一使用 PostgreSQL 16，在线会话缓存使用 Redis 7。'))

    // 首次总结：第 1 条成功落盘，第 2 条写盘报错 → 返回 partial-write-failed，保留待重试
    const first = await handle.summarize('s-partial' as never)
    expect(first).toEqual({ ok: false, reason: 'partial-write-failed', written: 1 })
    expect((await store.list('project', root)).map(r => r.name)).toEqual(['db-engine-postgres'])
    expect(handle.recent(3)[0]?.lastFailure).toMatchObject({ outcome: 'partial-write-failed', written: 1 })

    // 恢复写盘后手动重试：第 1 条幂等跳过，第 2 条正常写入，无双份记忆
    vi.mocked(store.write).mockImplementation(originalWrite)
    const retry = await handle.summarize('s-partial' as never)
    expect(retry).toEqual({ ok: true, written: 1 })
    expect((await store.list('project', root)).map(r => r.name).sort()).toEqual(['cache-engine-redis', 'db-engine-postgres'])
    expect(handle.recent(3)).toHaveLength(0)
    expect(await handle.summarize('s-partial' as never)).toEqual({ ok: false, reason: 'nothing-new' })
    await handle.flush()
  })

  it('persists diagnostics without raw transcript across restart and writes once after raising maxTokens', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-wh-retry-restart-'))
    const secretLine = '敏感合成原文：测试账号地址 420100 不得出现在持久化诊断文件里'
    const liveSession = {
      id: 'raw-session-id-must-not-leak',
      header: { cwd: root, delegationDepth: 0 },
      requestHeader: () => ({ config: { provider: 'provider-x', model: 'model-x' } }),
      snapshotEvents: () => [
        userEvent(secretLine, 1_795_000_000_000),
        assistantEvent('收到，我会严格保密。', 1_795_000_001_000),
      ],
    }
    const sessions = { list: () => [liveSession], get: (id: string) => (id === liveSession.id ? liveSession : undefined) }
    const store = new MemoryStore(root)

    // 进程 1：maxTokens=2048 触发截断
    const llm1 = makeScriptedLlm([{ finish: 'max-tokens', text: '[{"name":"incomplete' }])
    const ctx1 = {
      on: vi.fn(),
      get: (name: string) => (name === 'llm' ? llm1.llm : name === 'sessions' ? sessions : undefined),
      logger: { info: vi.fn(), warn: diagnosticWarn() },
      effect: vi.fn(),
    } as unknown as Context
    const handle1 = registerConsolidation(ctx1, store, baseOptions(root, { autoSummarizeMaxTokens: 2048 }))
    expect(await handle1.summarize(liveSession.id as never)).toEqual({ ok: false, reason: 'truncated' })
    await handle1.flush()

    // 核查持久化诊断文件：存在、不含原文、不含原始 sessionId
    const rawState = await readFile(join(root, CONSOLIDATION_STATE_FILE), 'utf8')
    expect(rawState).toContain('"outcome": "truncated"')
    expect(rawState).toContain('"maxTokens": 2048')
    expect(rawState).not.toContain(secretLine)
    expect(rawState).not.toContain(liveSession.id)

    // 进程 2（模拟调整预算到 4096 并重启）：仍保留截断诊断与重试入口
    const llm2 = makeScriptedLlm([{
      finish: 'stop',
      text: JSON.stringify([{
        name: 'privacy-handling-rule',
        title: '隐私处理约定',
        description: '合成对话验证重启后调大预算重试',
        type: 'user',
        scope: 'user',
        body: '合成测试：调大输出预算并重启后应只写入一次。',
        importance: 7,
        evidence: '敏感合成原文：测试账号地址 420100',
      }]),
    }])
    const ctx2 = {
      on: vi.fn(),
      get: (name: string) => (name === 'llm' ? llm2.llm : name === 'sessions' ? sessions : undefined),
      logger: { info: vi.fn(), warn: diagnosticWarn() },
      effect: vi.fn(),
    } as unknown as Context
    const handle2 = registerConsolidation(ctx2, store, baseOptions(root, { autoSummarizeMaxTokens: 4096 }))
    expect(handle2.stats()).toMatchObject({ lastOutcome: 'truncated', lastMaxTokens: 2048, runs: 1 })
    expect(handle2.recent(3)[0]).toMatchObject({
      id: liveSession.id,
      lines: 2,
      lastFailure: { outcome: 'truncated', maxTokens: 2048, written: 0 },
    })

    // 明确重试一次：合法候选只写 1 次
    expect(await handle2.summarize(liveSession.id as never)).toEqual({ ok: true, written: 1 })
    await handle2.flush()
    expect(await store.list('user')).toHaveLength(1)
    expect(handle2.recent(3)).toHaveLength(0)

    // 进程 3（再次重启恢复同一会话）：已处理游标已持久化，不会重复写入
    const llm3 = makeScriptedLlm([{ finish: 'stop', text: '[]' }])
    const ctx3 = {
      on: vi.fn(),
      get: (name: string) => (name === 'llm' ? llm3.llm : name === 'sessions' ? sessions : undefined),
      logger: { info: vi.fn(), warn: diagnosticWarn() },
      effect: vi.fn(),
    } as unknown as Context
    const handle3 = registerConsolidation(ctx3, store, baseOptions(root, { autoSummarizeMaxTokens: 4096 }))
    expect(handle3.recent(3)).toHaveLength(0)
    expect(await handle3.summarize(liveSession.id as never)).toEqual({ ok: false, reason: 'nothing-new' })
    expect(llm3.calls).toHaveLength(0)
    await handle3.flush()
  })

  it('chunks long sessions safely, tracks sliding buffer offsets past 40 lines, and reflects writes in graph & arc without narrative nodes', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-wh-retry-chunk-'))
    const events = bus()
    const llm = makeScriptedLlm([
      // 30 行长会话切分 3 段：故意让第 2 段截断，验证立即中止且 0 写入
      { finish: 'stop', text: JSON.stringify([{ name: 'keymap-layout-pref', title: '快捷键偏好', description: '长会话第一段事实', type: 'user', scope: 'user', body: '长会话第一段提取的稳定偏好。', importance: 7 }]) },
      { finish: 'max-tokens', text: '[{"name":"chunk-two-cut' },
      // 重试后 3 段全部成功（含跨段重复候选去重）
      { finish: 'stop', text: JSON.stringify([{ name: 'keymap-layout-pref', title: '长会话偏好：快捷键方案', description: '用户在长会话中确认了统一的快捷键方案', type: 'user', scope: 'user', body: '用户在多个开发工具中统一使用相同快捷键方案。', importance: 8 }]) },
      { finish: 'stop', text: JSON.stringify([{ name: 'keymap-layout-pref', title: '长会话偏好：快捷键方案', description: '用户在长会话中确认了统一的快捷键方案', type: 'user', scope: 'user', body: '用户在多个开发工具中统一使用相同快捷键方案。', importance: 7 }]) },
      { finish: 'stop', text: JSON.stringify([{ name: 'dotfiles-sync-script', title: '长会话项目：快捷键同步脚本', description: '用户维护了一套同步快捷键方案的配置脚本', type: 'user', scope: 'user', body: '用户使用独立配置脚本同步统一的快捷键方案到多台设备。', importance: 8 }]) },
      // 滑动超过 40 行后追加的 13 行新消息
      { finish: 'stop', text: JSON.stringify([{ name: 'sliding-window-fact', title: '滑动窗口新事实', description: '超过 40 行后追加的新偏好', type: 'user', scope: 'user', body: '超过 40 行后追加的新事实仍被准确捕获。', importance: 7 }]) },
    ])
    const ctx = {
      on: (name: string, handler: Handler) => { events.on(name, handler) },
      get: (name: string) => (name === 'llm' ? llm.llm : undefined),
      logger: { info: vi.fn(), warn: diagnosticWarn() },
      effect: vi.fn(),
    } as unknown as Context
    const store = new MemoryStore(root)
    const session = { id: 's-long', header: { cwd: root, delegationDepth: 0 } }
    const agent = { session, options: { provider: 'p', model: 'm', subagentDepth: 0 } }
    const handle = registerConsolidation(ctx, store, baseOptions(root, { autoSummarizeIdleMinutes: 0 }))
    handles.push(handle)

    events.emit('agent/created', { agent })
    for (let i = 0; i < 15; i += 1) {
      events.emit('session/event', session, userEvent(`第 ${i + 1} 轮用户消息：讨论统一快捷键方案与配置同步。`))
      events.emit('session/event', session, assistantEvent(`第 ${i + 1} 轮助手回复：已记录讨论要点。`))
    }
    expect(handle.recent(3)[0]?.lines).toBe(30)

    // 首次总结：第 2 段截断 → 立即中止（只发了 2 次请求，不是 3 次），且 0 文件写入
    expect(await handle.summarize('s-long' as never)).toEqual({ ok: false, reason: 'truncated' })
    expect(llm.calls).toHaveLength(2)
    expect(await store.list('user')).toHaveLength(0)

    // 重试：3 段全部完成，跨段重复去重后精确写入 2 条
    const retry = await handle.summarize('s-long' as never)
    expect(retry, JSON.stringify(vi.mocked(ctx.logger.warn).mock.calls)).toEqual({ ok: true, written: 2 })
    expect(llm.calls).toHaveLength(5)
    expect((await store.list('user')).map(r => r.name).sort()).toEqual(['dotfiles-sync-script', 'keymap-layout-pref'])

    // 验证列表、关系图与人物弧光均可见新记忆；写入只读概览缓存不制造额外节点
    const records = await store.list('user')
    const graph = buildGraph(records.map(r => ({ name: r.name, title: r.title, description: r.description, body: r.body, topic: r.topic, type: r.type, scope: 'user' as const, sourceId: 'user', updatedMs: r.updatedMs })), { threshold: 20 })
    expect(graph.nodes.map(n => n.name).sort()).toEqual(['dotfiles-sync-script', 'keymap-layout-pref'])
    const scanBefore = await scanArc(root)
    const arcInput = prepareArcNarrative(scanBefore.records)
    await writeArcNarrativeCache(root, {
      fingerprint: arcInput.fingerprint,
      generatedMs: Date.now(),
      sections: [{ kind: 'preferences', title: '快捷键偏好', text: '统一使用一套快捷键方案。', sourceKeys: Object.values(arcInput.sourceKeyByAlias).slice(0, 1) }],
    })
    const scanAfter = await scanArc(root)
    const arcView = buildArcView(scanAfter.records, scanAfter.topics, { sources: scanAfter.sources, skipped: scanAfter.skipped, truncated: scanAfter.truncated })
    expect(arcView.overview.activeTotal).toBe(2)
    expect((await store.list('user')).length).toBe(2)

    // 继续追加 13 行（总行数 43 > MAX_TURNS=40，最旧 3 行被挤出缓冲），验证未处理切片仍精确为 13 行
    for (let i = 0; i < 6; i += 1) {
      events.emit('session/event', session, userEvent(`滑窗新增用户消息 ${i + 1}`))
      events.emit('session/event', session, assistantEvent(`滑窗新增助手回复 ${i + 1}`))
    }
    events.emit('session/event', session, userEvent('滑窗最后一条新增偏好'))
    expect(handle.recent(3)[0]?.lines).toBe(13)
    expect(await handle.summarize('s-long' as never)).toEqual({ ok: true, written: 1 })
    expect((await store.list('user')).map(r => r.name)).toContain('sliding-window-fact')
    await handle.flush()
  })
})
