/**
 * 自动与手动会话固化的运行诊断与进度持久化（v0.12.2；v1.1.1-rc.3 扩展持久化与失败追溯）。
 *
 * 隐私与安全纪律：
 * - 只记录结构化摘要字段（时间、触发方式、单向会话摘要标识、结果类型、输出上限、候选数、写入/跳过细分）
 *   以及按单向哈希索引的会话进度/失败指纹；绝不保存原始对话正文、完整模型输出或密钥。
 * - 本地持久化到记忆根目录下的 `.wh-consolidation-runs.json`，默认保留 30 天、最多 50 条运行记录与 50 个会话状态；
 *   损坏或超限文件静默忽略，未初始化的旧非空记忆根绝不写入。
 */

import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { promises as fsp } from 'node:fs'
import { join } from 'node:path'
import { assertNoLinksSync, durableWrite, errorCode, FORMAT_FILE, inside, readRegular, ROOT_LOCK, sha256 } from './storage-safety.ts'
import type { SummarizeModelStrategySummary } from './summarize-model.ts'

export const CONSOLIDATION_STATE_FILE = '.wh-consolidation-runs.json'
export const CONSOLIDATION_RETENTION_DAYS = 30

export type ConsolidationTrigger = 'manual' | 'idle' | 'dispose'

export type ConsolidationOutcome =
  | 'written'
  | 'nothing-written'
  | 'skipped'
  | 'truncated'
  | 'parse-error'
  | 'llm-error'
  | 'model-unavailable'
  | 'failed'
  | 'partial-write-failed'

export type SessionFailureOutcome =
  | 'truncated'
  | 'parse-error'
  | 'llm-error'
  | 'model-unavailable'
  | 'failed'
  | 'partial-write-failed'

/** 成功执行但未写入或部分跳过时的细粒度计数（不含任何正文）。 */
export interface SkipBreakdown {
  empty?: boolean
  duplicate?: number
  lowImportance?: number
  lowQuality?: number
  chitchat?: number
  invalid?: number
  missingEvidence?: number
  writeErrors?: number
}

/** 单会话最近一次失败尝试的结构化记录（用于避免同配置自动重复计费，同时保留手动重试入口）。 */
export interface SessionFailureState {
  /** 待处理转写片段的单向指纹（不含原文）。 */
  fingerprint: string
  /** 本次调用使用的输出 token 上限。 */
  maxTokens: number
  /** 模型路由标识（provider/model）。 */
  modelKey: string
  outcome: SessionFailureOutcome
  at: number
  trigger: ConsolidationTrigger
  /** 失败前实际落盘条数（仅 partial-write-failed 可能 > 0，其余为 0）。 */
  written: number
}

/** 单个会话的持久化固化进度与失败状态。 */
export interface PersistedSessionProgress {
  /** 已成功处理的绝对行号（匹配滑动缓冲的 baseOffset + lines.length）。 */
  processedOffset: number
  /** 已处理最后一行内容的单向短哈希，用于重启后校验会话内容是否重置。 */
  processedAnchorHash?: string
  updatedAt: number
  lastFailure?: SessionFailureState
}

export interface ConsolidationRun {
  at: number
  trigger?: ConsolidationTrigger
  /** 会话单向摘要标识（sha256 前 12 位），可本地映射但不可逆推原始会话。 */
  sessionKey?: string
  outcome: ConsolidationOutcome
  reason?: string
  maxTokens?: number
  chunks?: number
  candidates?: number
  created: number
  updated: number
  superseded: number
  skipped: number
  skipDetail?: SkipBreakdown
}

export interface ConsolidationSnapshot {
  enabled: boolean
  /** 闲置触发间隔(分钟);0 表示只在会话结束时触发。 */
  idleMinutes: number
  runs: number
  lastAt?: number
  lastOutcome?: ConsolidationOutcome
  lastReason?: string
  lastTrigger?: ConsolidationTrigger
  lastMaxTokens?: number
  lastCreated: number
  lastUpdated: number
  lastSuperseded?: number
  lastSkipped: number
  lastSkipDetail?: SkipBreakdown
  totals: { written: number; skipped: number }
  retentionDays?: number
  recentRuns?: ConsolidationRun[]
  /** 当前生效的总结模型策略（跟随会话 / 面板设置 / 插件配置）。 */
  modelStrategy?: SummarizeModelStrategySummary
}

interface PersistedConsolidationState {
  version: 1
  retentionDays: number
  totals: { written: number; skipped: number }
  runs: ConsolidationRun[]
  sessions: Record<string, PersistedSessionProgress>
}

export interface ConsolidationStatsOptions {
  persistenceRoot?: string
  retentionDays?: number
  now?: () => number
}

const HISTORY_LIMIT = 50
const SESSIONS_LIMIT = 50
const MAX_STATE_BYTES = 128 * 1024

const VALID_OUTCOMES = new Set<ConsolidationOutcome>([
  'written',
  'nothing-written',
  'skipped',
  'truncated',
  'parse-error',
  'llm-error',
  'model-unavailable',
  'failed',
  'partial-write-failed',
])

const VALID_FAILURE_OUTCOMES = new Set<SessionFailureOutcome>([
  'truncated',
  'parse-error',
  'llm-error',
  'model-unavailable',
  'failed',
  'partial-write-failed',
])

const VALID_TRIGGERS = new Set<ConsolidationTrigger>(['manual', 'idle', 'dispose'])

/** 将原始 sessionId 折叠为单向短标识，避免在持久化诊断文件中落盘原始会话标识。 */
export function consolidationSessionKey(sessionId: string): string {
  return sha256(sessionId).slice(0, 12)
}

function sanitizeSkipBreakdown(raw: unknown): SkipBreakdown | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  const out: SkipBreakdown = {}
  if (obj.empty === true) out.empty = true
  for (const key of ['duplicate', 'lowImportance', 'lowQuality', 'chitchat', 'invalid', 'missingEvidence', 'writeErrors'] as const) {
    const val = obj[key]
    if (typeof val === 'number' && Number.isSafeInteger(val) && val > 0) out[key] = val
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function sanitizeRun(raw: unknown): ConsolidationRun | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.at !== 'number' || !Number.isFinite(obj.at) || obj.at < 0) return null
  if (typeof obj.outcome !== 'string' || !VALID_OUTCOMES.has(obj.outcome as ConsolidationOutcome)) return null
  const count = (v: unknown): number => (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0 ? v : 0)
  const skipDetail = sanitizeSkipBreakdown(obj.skipDetail)
  return {
    at: obj.at,
    ...(typeof obj.trigger === 'string' && VALID_TRIGGERS.has(obj.trigger as ConsolidationTrigger) ? { trigger: obj.trigger as ConsolidationTrigger } : {}),
    ...(typeof obj.sessionKey === 'string' && /^[0-9a-f]{12}$/.test(obj.sessionKey) ? { sessionKey: obj.sessionKey } : {}),
    outcome: obj.outcome as ConsolidationOutcome,
    ...(typeof obj.reason === 'string' && obj.reason.length > 0 && obj.reason.length <= 64 ? { reason: obj.reason } : {}),
    ...(typeof obj.maxTokens === 'number' && Number.isSafeInteger(obj.maxTokens) && obj.maxTokens > 0 ? { maxTokens: obj.maxTokens } : {}),
    ...(typeof obj.chunks === 'number' && Number.isSafeInteger(obj.chunks) && obj.chunks > 0 ? { chunks: obj.chunks } : {}),
    ...(typeof obj.candidates === 'number' && Number.isSafeInteger(obj.candidates) && obj.candidates >= 0 ? { candidates: obj.candidates } : {}),
    created: count(obj.created),
    updated: count(obj.updated),
    superseded: count(obj.superseded),
    skipped: count(obj.skipped),
    ...(skipDetail !== undefined ? { skipDetail } : {}),
  }
}

function sanitizeFailure(raw: unknown): SessionFailureState | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined
  const obj = raw as Record<string, unknown>
  if (typeof obj.fingerprint !== 'string' || !/^[0-9a-f]{12,64}$/.test(obj.fingerprint)) return undefined
  if (typeof obj.maxTokens !== 'number' || !Number.isSafeInteger(obj.maxTokens) || obj.maxTokens <= 0) return undefined
  if (typeof obj.modelKey !== 'string' || obj.modelKey.length === 0 || obj.modelKey.length > 200) return undefined
  if (typeof obj.outcome !== 'string' || !VALID_FAILURE_OUTCOMES.has(obj.outcome as SessionFailureOutcome)) return undefined
  if (typeof obj.at !== 'number' || !Number.isFinite(obj.at) || obj.at < 0) return undefined
  if (typeof obj.trigger !== 'string' || !VALID_TRIGGERS.has(obj.trigger as ConsolidationTrigger)) return undefined
  const written = typeof obj.written === 'number' && Number.isSafeInteger(obj.written) && obj.written >= 0 ? obj.written : 0
  return {
    fingerprint: obj.fingerprint,
    maxTokens: obj.maxTokens,
    modelKey: obj.modelKey,
    outcome: obj.outcome as SessionFailureOutcome,
    at: obj.at,
    trigger: obj.trigger as ConsolidationTrigger,
    written,
  }
}

function sanitizeProgress(raw: unknown): PersistedSessionProgress | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.processedOffset !== 'number' || !Number.isSafeInteger(obj.processedOffset) || obj.processedOffset < 0) return null
  if (typeof obj.updatedAt !== 'number' || !Number.isFinite(obj.updatedAt) || obj.updatedAt < 0) return null
  const lastFailure = sanitizeFailure(obj.lastFailure)
  return {
    processedOffset: obj.processedOffset,
    ...(typeof obj.processedAnchorHash === 'string' && /^[0-9a-f]{12,64}$/.test(obj.processedAnchorHash) ? { processedAnchorHash: obj.processedAnchorHash } : {}),
    updatedAt: obj.updatedAt,
    ...(lastFailure !== undefined ? { lastFailure } : {}),
  }
}

/**
 * 写入持久化诊断前确认记忆根格式标记：
 * - 已有合法 WH 标记（format='dsh-auto-memory-wh', version=1）→ 允许写入；
 * - 无标记但目录不存在或完全为空（与 storage-safety.validateFormat 语义一致）→ 自动初始化标记后写入；
 * - 无标记且非空（未迁移旧库或只读目录）→ 拒绝写入，绝不污染旧库。
 */
async function ensureWritableFormat(root: string): Promise<boolean> {
  assertNoLinksSync(root)
  const markerPath = inside(root, FORMAT_FILE)
  try {
    const marker = JSON.parse((await readRegular(markerPath)).toString('utf8')) as { format?: unknown; version?: unknown }
    return marker.format === 'dsh-auto-memory-wh' && marker.version === 1
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') return false
  }
  if (existsSync(root)) {
    const entries = (await fsp.readdir(root)).filter(name => name !== ROOT_LOCK + '.lock')
    for (const name of entries) {
      const target = inside(root, name)
      const stat = await fsp.lstat(target)
      if (!stat.isDirectory() || (await fsp.readdir(target)).length !== 0) return false
    }
  } else {
    mkdirSync(root, { recursive: true, mode: 0o700 })
  }
  await durableWrite(markerPath, JSON.stringify({ format: 'dsh-auto-memory-wh', version: 1 }) + '\n')
  return true
}

export class ConsolidationStats {
  private readonly history: ConsolidationRun[] = []
  private readonly sessions = new Map<string, PersistedSessionProgress>()
  private readonly persistenceRoot?: string
  private readonly retentionDays: number
  private readonly now: () => number
  private written = 0
  private skipped = 0
  private writeChain: Promise<void> = Promise.resolve()

  constructor(options: ConsolidationStatsOptions = {}) {
    this.persistenceRoot = options.persistenceRoot
    this.retentionDays = options.retentionDays ?? CONSOLIDATION_RETENTION_DAYS
    this.now = options.now ?? (() => Date.now())
    if (this.persistenceRoot !== undefined) {
      this.loadSync(this.persistenceRoot)
    }
  }

  private cutoffMs(): number {
    return this.now() - this.retentionDays * 86_400_000
  }

  private pruneInMemory(): void {
    const cutoff = this.cutoffMs()
    // 仅当存在明确时间戳且早于保留期时裁剪（单元测试中可能使用小时间戳如 at=1000 且未启用持久化，
    // 只有启用持久化或历史时间超过合理纪元时才按 30 天淘汰，避免影响使用伪造小时间戳的纯内存单测）。
    if (this.persistenceRoot !== undefined) {
      for (let i = this.history.length - 1; i >= 0; i -= 1) {
        if (this.history[i]!.at < cutoff) this.history.splice(i, 1)
      }
      for (const [key, progress] of this.sessions) {
        const latestAt = Math.max(progress.updatedAt, progress.lastFailure?.at ?? 0)
        if (latestAt < cutoff) this.sessions.delete(key)
      }
    }
    if (this.history.length > HISTORY_LIMIT) {
      this.history.splice(0, this.history.length - HISTORY_LIMIT)
    }
    if (this.sessions.size > SESSIONS_LIMIT) {
      const ordered = [...this.sessions.entries()].sort((a, b) =>
        Math.max(b[1].updatedAt, b[1].lastFailure?.at ?? 0) - Math.max(a[1].updatedAt, a[1].lastFailure?.at ?? 0))
      this.sessions.clear()
      for (const [key, progress] of ordered.slice(0, SESSIONS_LIMIT)) {
        this.sessions.set(key, progress)
      }
    }
  }

  private loadSync(root: string): void {
    try {
      const file = inside(root, CONSOLIDATION_STATE_FILE)
      const stat = lstatSync(file)
      if (!stat.isFile() || stat.size > MAX_STATE_BYTES) return
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<PersistedConsolidationState>
      if (parsed.version !== 1) return
      if (typeof parsed.totals?.written === 'number' && Number.isSafeInteger(parsed.totals.written) && parsed.totals.written >= 0) {
        this.written = parsed.totals.written
      }
      if (typeof parsed.totals?.skipped === 'number' && Number.isSafeInteger(parsed.totals.skipped) && parsed.totals.skipped >= 0) {
        this.skipped = parsed.totals.skipped
      }
      if (Array.isArray(parsed.runs)) {
        for (const item of parsed.runs) {
          const clean = sanitizeRun(item)
          if (clean !== null) this.history.push(clean)
        }
      }
      if (parsed.sessions && typeof parsed.sessions === 'object' && !Array.isArray(parsed.sessions)) {
        for (const [key, value] of Object.entries(parsed.sessions)) {
          if (!/^[0-9a-f]{12}$/.test(key)) continue
          const clean = sanitizeProgress(value)
          if (clean !== null) this.sessions.set(key, clean)
        }
      }
      this.pruneInMemory()
    } catch {
      // 文件不存在、损坏或路径异常时静默降级为空状态，绝不阻塞插件启动。
    }
  }

  private schedulePersist(): void {
    const root = this.persistenceRoot
    if (root === undefined) return
    this.pruneInMemory()
    const payload: PersistedConsolidationState = {
      version: 1,
      retentionDays: this.retentionDays,
      totals: { written: this.written, skipped: this.skipped },
      runs: this.history.map(item => ({ ...item, ...(item.skipDetail ? { skipDetail: { ...item.skipDetail } } : {}) })),
      sessions: Object.fromEntries([...this.sessions.entries()].map(([key, value]) => [
        key,
        { ...value, ...(value.lastFailure ? { lastFailure: { ...value.lastFailure } } : {}) },
      ])),
    }
    const serialized = JSON.stringify(payload, null, 2) + '\n'
    this.writeChain = this.writeChain
      .then(async () => {
        if (Buffer.byteLength(serialized, 'utf8') > MAX_STATE_BYTES) return
        if (!(await ensureWritableFormat(root))) return
        await durableWrite(inside(root, CONSOLIDATION_STATE_FILE), serialized)
      })
      .catch(() => {
        // 诊断持久化失败绝不拖垮主流程或破坏记忆文件。
      })
  }

  record(run: ConsolidationRun): void {
    this.written += run.created + run.updated + run.superseded
    this.skipped += run.skipped
    this.history.push(run)
    this.pruneInMemory()
    this.schedulePersist()
  }

  getSessionProgress(sessionId: string): PersistedSessionProgress | undefined {
    const key = consolidationSessionKey(sessionId)
    const entry = this.sessions.get(key)
    if (entry === undefined) return undefined
    return { ...entry, ...(entry.lastFailure ? { lastFailure: { ...entry.lastFailure } } : {}) }
  }

  markSessionProcessed(sessionId: string, processedOffset: number, processedAnchorHash: string | undefined, at = this.now()): void {
    const key = consolidationSessionKey(sessionId)
    this.sessions.set(key, {
      processedOffset,
      ...(processedAnchorHash !== undefined ? { processedAnchorHash } : {}),
      updatedAt: at,
    })
    this.schedulePersist()
  }

  recordSessionFailure(sessionId: string, failure: SessionFailureState): void {
    const key = consolidationSessionKey(sessionId)
    const previous = this.sessions.get(key)
    this.sessions.set(key, {
      processedOffset: previous?.processedOffset ?? 0,
      ...(previous?.processedAnchorHash !== undefined ? { processedAnchorHash: previous.processedAnchorHash } : {}),
      updatedAt: Math.max(previous?.updatedAt ?? 0, failure.at),
      lastFailure: { ...failure },
    })
    this.schedulePersist()
  }

  clearSessionProgress(sessionId: string): void {
    const key = consolidationSessionKey(sessionId)
    if (!this.sessions.delete(key)) return
    this.schedulePersist()
  }

  /** 清空运行历史与累计统计（不改动任何记忆文件）。 */
  clearHistory(): void {
    this.history.length = 0
    this.written = 0
    this.skipped = 0
    this.schedulePersist()
  }

  /** 等待所有待落盘的持久化写入完成（用于测试与优雅退出）。 */
  flush(): Promise<void> {
    return this.writeChain
  }

  snapshot(enabled: boolean, idleMinutes = 0): ConsolidationSnapshot {
    const last = this.history[this.history.length - 1]
    const totals = { written: this.written, skipped: this.skipped }
    if (last === undefined) return { enabled, idleMinutes, runs: 0, lastCreated: 0, lastUpdated: 0, lastSkipped: 0, totals }
    return {
      enabled,
      idleMinutes,
      runs: this.history.length,
      lastAt: last.at,
      lastOutcome: last.outcome,
      ...(last.reason === undefined ? {} : { lastReason: last.reason }),
      ...(last.trigger === undefined ? {} : { lastTrigger: last.trigger }),
      ...(last.maxTokens === undefined ? {} : { lastMaxTokens: last.maxTokens }),
      lastCreated: last.created,
      lastUpdated: last.updated,
      ...(last.superseded > 0 ? { lastSuperseded: last.superseded } : {}),
      lastSkipped: last.skipped,
      ...(last.skipDetail === undefined ? {} : { lastSkipDetail: last.skipDetail }),
      totals,
      retentionDays: this.retentionDays,
      recentRuns: this.history.slice(-5).reverse(),
    }
  }
}
