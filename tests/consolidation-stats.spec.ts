import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  CONSOLIDATION_STATE_FILE,
  ConsolidationStats,
  consolidationSessionKey,
} from '../src/consolidation-stats.ts'
import { FORMAT_FILE } from '../src/storage-safety.ts'

const run = (overrides: Partial<Parameters<ConsolidationStats['record']>[0]> = {}) => ({
  at: 1_000,
  outcome: 'written' as const,
  created: 1,
  updated: 0,
  superseded: 0,
  skipped: 0,
  ...overrides,
})

describe('consolidation stats (v0.12.2)', () => {
  it('reports the disabled state without runs', () => {
    const stats = new ConsolidationStats()
    expect(stats.snapshot(false)).toEqual({ enabled: false, idleMinutes: 0, runs: 0, lastCreated: 0, lastUpdated: 0, lastSkipped: 0, totals: { written: 0, skipped: 0 } })
  })

  it('carries the idle trigger interval for the panel wording', () => {
    const stats = new ConsolidationStats()
    expect(stats.snapshot(true, 60).idleMinutes).toBe(60)
    expect(stats.snapshot(true, 0).idleMinutes).toBe(0)
    stats.record(run())
    expect(stats.snapshot(true, 120)).toMatchObject({ enabled: true, idleMinutes: 120, runs: 1 })
  })

  it('summarises the last run and keeps totals', () => {
    const stats = new ConsolidationStats()
    stats.record(run({ at: 1_000, created: 2, updated: 1, superseded: 0, skipped: 3 }))
    stats.record(run({ at: 2_000, outcome: 'nothing-written', created: 0, updated: 0, superseded: 0, skipped: 4 }))
    const snapshot = stats.snapshot(true)
    expect(snapshot).toMatchObject({ enabled: true, runs: 2, lastAt: 2_000, lastOutcome: 'nothing-written', lastCreated: 0, lastUpdated: 0, lastSkipped: 4 })
    expect(snapshot.totals).toEqual({ written: 3, skipped: 7 })
  })

  it('records skip reasons for gated or truncated runs', () => {
    const stats = new ConsolidationStats()
    stats.record(run({ outcome: 'skipped', reason: 'too-short', created: 0 }))
    stats.record(run({ outcome: 'parse-error', created: 0 }))
    const snapshot = stats.snapshot(true)
    expect(snapshot.lastOutcome).toBe('parse-error')
    expect(snapshot.lastReason).toBeUndefined()
  })

  it('caps the retained history but keeps cumulative totals', () => {
    const stats = new ConsolidationStats()
    for (let index = 0; index < 60; index += 1) stats.record(run({ at: index, created: 1 }))
    const snapshot = stats.snapshot(true)
    expect(snapshot.runs).toBe(50)
    expect(snapshot.lastAt).toBe(59)
    expect(snapshot.totals.written).toBe(60)
  })
})

describe('consolidation stats persistence (1.1.1-rc.3)', () => {
  let root: string | undefined

  afterEach(async () => {
    if (root !== undefined) await rm(root, { recursive: true, force: true })
    root = undefined
  })

  it('persists runs and session progress across restarts and prunes entries older than retentionDays', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-wh-stats-persist-'))
    const dayMs = 86_400_000
    const baseNow = 1_800_000_000_000
    const stats1 = new ConsolidationStats({ persistenceRoot: root, retentionDays: 30, now: () => baseNow })
    stats1.record(run({ at: baseNow - 40 * dayMs, outcome: 'written', created: 1, trigger: 'idle', sessionKey: consolidationSessionKey('old-sess') }))
    stats1.record(run({ at: baseNow - 1_000, outcome: 'truncated', created: 0, trigger: 'manual', maxTokens: 2048, sessionKey: consolidationSessionKey('cur-sess') }))
    stats1.recordSessionFailure('cur-sess', {
      fingerprint: 'a'.repeat(24),
      maxTokens: 2048,
      modelKey: 'p/m',
      outcome: 'truncated',
      at: baseNow - 1_000,
      trigger: 'manual',
      written: 0,
    })
    await stats1.flush()

    expect(existsSync(join(root, FORMAT_FILE))).toBe(true)
    expect(existsSync(join(root, CONSOLIDATION_STATE_FILE))).toBe(true)

    const stats2 = new ConsolidationStats({ persistenceRoot: root, retentionDays: 30, now: () => baseNow })
    const snap = stats2.snapshot(true, 60)
    // 超出 30 天的旧运行已被自动清理，仅保留最近一条截断诊断
    expect(snap.runs).toBe(1)
    expect(snap.lastOutcome).toBe('truncated')
    expect(snap.lastTrigger).toBe('manual')
    expect(snap.lastMaxTokens).toBe(2048)
    expect(snap.recentRuns).toHaveLength(1)
    expect(stats2.getSessionProgress('cur-sess')?.lastFailure).toMatchObject({ outcome: 'truncated', maxTokens: 2048 })
  })

  it('ignores corrupted state files and refuses to write into an unmarked non-empty legacy root', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-wh-stats-guard-'))
    await writeFile(join(root, 'legacy-note.md'), 'legacy data', 'utf8')
    const stats = new ConsolidationStats({ persistenceRoot: root })
    stats.record(run({ at: Date.now(), outcome: 'truncated', created: 0 }))
    await stats.flush()
    // 未迁移旧目录零触碰：不创建格式标记，也不写入诊断文件
    expect(existsSync(join(root, FORMAT_FILE))).toBe(false)
    expect(existsSync(join(root, CONSOLIDATION_STATE_FILE))).toBe(false)

    // 损坏的状态文件启动时静默降级，不抛异常
    const corruptRoot = await mkdtemp(join(tmpdir(), 'dsh-wh-stats-corrupt-'))
    try {
      await writeFile(join(corruptRoot, CONSOLIDATION_STATE_FILE), '{not-valid-json', 'utf8')
      const recovered = new ConsolidationStats({ persistenceRoot: corruptRoot })
      expect(recovered.snapshot(true).runs).toBe(0)
    } finally {
      await rm(corruptRoot, { recursive: true, force: true })
    }
  })

  it('clears persisted run history via clearHistory without throwing', async () => {
    root = await mkdtemp(join(tmpdir(), 'dsh-wh-stats-clear-'))
    const stats = new ConsolidationStats({ persistenceRoot: root })
    stats.record(run({ at: Date.now(), created: 2 }))
    await stats.flush()
    stats.clearHistory()
    await stats.flush()
    const raw = JSON.parse(await readFile(join(root, CONSOLIDATION_STATE_FILE), 'utf8')) as { runs: unknown[]; totals: { written: number } }
    expect(raw.runs).toEqual([])
    expect(raw.totals.written).toBe(0)
  })
})
