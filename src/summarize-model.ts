/**
 * 总结用模型（autoSummarize / 手动总结）的配置解析、宿主目录枚举与本地持久化。
 *
 * 优先级（高 → 低）：
 * 1. 面板显式选择（保存在 `<memoryRoot>/settings.json` 的 `summarizeModel` 字段）；
 * 2. 插件配置（`Config.autoSummarizeProvider` + `Config.autoSummarizeModel`）；
 * 3. 跟随当前会话所用模型。
 *
 * 安全纪律：
 * - 一旦用户显式锁定了总结模型（无论来自面板设置还是插件 Config），当该模型或 provider
 *   从宿主移除、不可用或调用失败时，必须明确中止并提示用户重新选择，绝不静默回退到当前
 *   会话可能正在使用的高价模型。
 * - 读写 `settings.json` 保留文件中原有其他键，走符号链接检查与原子写，且绝不污染未初始化的
 *   旧非空目录。
 */

import { existsSync, lstatSync, mkdirSync, readFileSync } from 'node:fs'
import { promises as fsp } from 'node:fs'
import type { Context } from '@deepseek-ai/cordis'
import {
  assertNoLinksSync,
  durableWrite,
  errorCode,
  FORMAT_FILE,
  inside,
  readRegular,
  ROOT_LOCK,
} from './storage-safety.ts'

export const SETTINGS_FILE = 'settings.json'
const MAX_SETTINGS_BYTES = 64 * 1024
const MAX_MODEL_FIELD_LEN = 200

export interface SummarizeModelRef {
  provider: string
  model: string
}

export interface AvailableLlmModel {
  provider: string
  providerName: string
  id: string
  name: string
  description?: string
}

export type SummarizeModelSource = 'settings' | 'config' | 'session'

export interface SummarizeModelStrategySummary {
  source: SummarizeModelSource
  provider?: string
  model?: string
}

export interface SummarizeModelSelectionState {
  /** 保存在 memory-wh/settings.json 中的显式覆盖（null 表示未在面板覆盖）。 */
  settingsSelection: SummarizeModelRef | null
  /** 来自插件 Config 的配置（autoSummarizeProvider + autoSummarizeModel）。 */
  configSelection: SummarizeModelRef | null
  /** 当前实际生效的策略来源：settings > config > session。 */
  effectiveSource: SummarizeModelSource
  /** 当前生效的显式模型（effectiveSource === 'session' 时为 null）。 */
  effectiveModel: SummarizeModelRef | null
  /** 宿主当前已注册的可用模型清单。 */
  availableModels: AvailableLlmModel[]
  /** 宿主是否提供模型目录枚举能力（listProviders + listModels）。 */
  catalogAvailable: boolean
  /** 显式指定的模型在当前宿主是否可用（跟随会话时恒为 true）。 */
  effectiveModelAvailable: boolean
  /** 不可用或配置读取异常时的结构化说明。 */
  unavailableReason?: 'llm-unavailable' | 'provider-missing' | 'model-missing' | 'provider-error'
  warning?: string
}

interface HostLlmCatalogLike {
  listProviders?: () => ReadonlyArray<{ id: string; name?: string }>
  listModels?: (provider: string) => Promise<ReadonlyArray<{
    provider: string
    id: string
    name?: string
    description?: string
  }>>
}

/** 校验单个 provider 或 model 标识符（非空、限长、无控制字符）。 */
export function sanitizeModelIdentifier(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (trimmed.length === 0 || trimmed.length > MAX_MODEL_FIELD_LEN) return null
  if (/[\x00-\x1f\x7f]/.test(trimmed)) return null
  return trimmed
}

/** 校验并归一化一组 `{ provider, model }` 引用；字段无效时返回 null。 */
export function normalizeSummarizeModelRef(raw: unknown): SummarizeModelRef | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const obj = raw as Record<string, unknown>
  const provider = sanitizeModelIdentifier(obj.provider)
  const model = sanitizeModelIdentifier(obj.model)
  if (provider === null || model === null) return null
  return { provider, model }
}

/**
 * 同步读取 `<rootDir>/settings.json` 中的 `summarizeModel` 字段。
 * 文件不存在、损坏或不是常规文件时静默返回 null，绝不拖垮启动或会话总结。
 */
export function readSettingsSummarizeModelSync(rootDir: string | undefined): {
  selection: SummarizeModelRef | null
  warning?: string
} {
  if (!rootDir) return { selection: null }
  try {
    assertNoLinksSync(rootDir)
    const file = inside(rootDir, SETTINGS_FILE)
    if (!existsSync(file)) return { selection: null }
    const stat = lstatSync(file)
    if (!stat.isFile() || stat.size > MAX_SETTINGS_BYTES) {
      return { selection: null, warning: 'settings.json 超过大小限制或不是普通文件，已忽略其中模型覆盖。' }
    }
    const parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { selection: null, warning: 'settings.json 格式无效，已忽略其中模型覆盖。' }
    }
    if (parsed.summarizeModel === undefined || parsed.summarizeModel === null) {
      return { selection: null }
    }
    const ref = normalizeSummarizeModelRef(parsed.summarizeModel)
    if (ref === null) {
      return { selection: null, warning: 'settings.json 中的 summarizeModel 字段无效，已忽略。' }
    }
    return { selection: ref }
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return { selection: null }
    return { selection: null, warning: '无法读取 settings.json，已暂时忽略其中的模型覆盖。' }
  }
}

/** 确认记忆根目录允许写入内部设置文件（有合法 WH 标记或空目录，绝不污染未迁移旧库）。 */
async function ensureWritableSettingsRoot(rootDir: string): Promise<boolean> {
  assertNoLinksSync(rootDir)
  const markerPath = inside(rootDir, FORMAT_FILE)
  try {
    const marker = JSON.parse((await readRegular(markerPath)).toString('utf8')) as {
      format?: unknown
      version?: unknown
    }
    return marker.format === 'dsh-auto-memory-wh' && marker.version === 1
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') return false
  }
  if (existsSync(rootDir)) {
    const entries = (await fsp.readdir(rootDir)).filter(
      name => name !== ROOT_LOCK + '.lock' && name !== SETTINGS_FILE,
    )
    for (const name of entries) {
      const target = inside(rootDir, name)
      const stat = await fsp.lstat(target)
      if (!stat.isDirectory() || (await fsp.readdir(target)).length !== 0) return false
    }
  } else {
    mkdirSync(rootDir, { recursive: true, mode: 0o700 })
  }
  await durableWrite(markerPath, JSON.stringify({ format: 'dsh-auto-memory-wh', version: 1 }) + '\n')
  return true
}

/**
 * 原子更新 `<rootDir>/settings.json` 中的 `summarizeModel` 字段，保留文件中原有的其他键。
 * 传入 `null` 表示清除面板覆盖（恢复跟随插件配置或当前会话模型）。
 */
export async function writeSettingsSummarizeModel(
  rootDir: string,
  selection: SummarizeModelRef | null,
): Promise<SummarizeModelRef | null> {
  const normalized = selection === null ? null : normalizeSummarizeModelRef(selection)
  if (selection !== null && normalized === null) {
    throw new Error('INVALID_MODEL: 总结模型参数无效。')
  }
  const writable = await ensureWritableSettingsRoot(rootDir)
  if (!writable) {
    throw new Error('READ_ONLY: 当前记忆目录为只读或尚未迁移，无法保存总结模型设置。')
  }
  const file = inside(rootDir, SETTINGS_FILE)
  let base: Record<string, unknown> = {}
  try {
    const raw = (await readRegular(file, MAX_SETTINGS_BYTES)).toString('utf8')
    const parsed = JSON.parse(raw) as unknown
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      base = { ...(parsed as Record<string, unknown>) }
    }
  } catch (error) {
    if (errorCode(error) !== 'ENOENT') {
      // 文件损坏时以干净对象覆盖，仅在确认可读性异常非 ENOENT 时保底重写
      base = {}
    }
  }
  if (normalized === null) {
    delete base.summarizeModel
  } else {
    base.summarizeModel = normalized
  }
  await durableWrite(file, JSON.stringify(base, null, 2) + '\n')
  return normalized
}

/** 机会式枚举宿主 `ctx.llm` 当前已注册的可用模型清单；不支持或局部报错时安全降级。 */
export async function listHostLlmModels(ctx: Context): Promise<{
  catalogAvailable: boolean
  models: AvailableLlmModel[]
  providers: Array<{ id: string; name: string }>
}> {
  let llm: HostLlmCatalogLike | undefined
  try {
    llm = (ctx as unknown as { get?: (name: string) => unknown }).get?.('llm') as HostLlmCatalogLike | undefined
  } catch {
    llm = undefined
  }
  if (!llm || typeof llm.listProviders !== 'function') {
    return { catalogAvailable: false, models: [], providers: [] }
  }
  let rawProviders: ReadonlyArray<{ id: string; name?: string }>
  try {
    rawProviders = llm.listProviders() ?? []
  } catch {
    return { catalogAvailable: false, models: [], providers: [] }
  }
  const providers = rawProviders
    .filter(item => typeof item?.id === 'string' && item.id.trim().length > 0)
    .map(item => ({ id: item.id, name: typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : item.id }))

  if (typeof llm.listModels !== 'function') {
    return { catalogAvailable: false, models: [], providers }
  }

  const settled = await Promise.allSettled(
    providers.map(async provider => {
      const items = await llm!.listModels!(provider.id)
      const list: AvailableLlmModel[] = []
      const seen = new Set<string>()
      for (const item of items ?? []) {
        if (typeof item?.id !== 'string' || item.id.trim().length === 0 || seen.has(item.id)) continue
        seen.add(item.id)
        list.push({
          provider: provider.id,
          providerName: provider.name,
          id: item.id,
          name: typeof item.name === 'string' && item.name.trim().length > 0 ? item.name.trim() : item.id,
          ...(typeof item.description === 'string' && item.description.trim().length > 0
            ? { description: item.description.trim() }
            : {}),
        })
      }
      return list
    }),
  )

  const models: AvailableLlmModel[] = []
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') models.push(...outcome.value)
  }
  return { catalogAvailable: true, models, providers }
}

/**
 * 校验显式指定的总结模型在当前宿主中是否可用。
 *
 * 原则：宁可安全中止总结，也绝不悄悄回退到会话的高价模型。
 * - 若宿主不存在 `llm` 服务 → 不可用（`llm-unavailable`）；
 * - 若宿主暴露 `listProviders()` 且指定 provider 未注册 → 不可用（`provider-missing`）；
 * - 若宿主对该 provider 暴露 `listModels()` 且返回了非空目录但不包含指定 model → 不可用（`model-missing`）；
 * - 若 `listModels()` 返回空目录（部分自定义适配器不披露目录）或宿主未暴露目录枚举（轻量测试替身）
 *   → 视为路由本身允许尝试；若随后 `llm.stream()` 报错，调用侧仍会直接失败而绝不回退。
 */
export async function verifyExplicitSummarizeModel(
  ctx: Context,
  target: SummarizeModelRef,
): Promise<{
  available: boolean
  reason?: 'llm-unavailable' | 'provider-missing' | 'model-missing' | 'provider-error'
}> {
  let llm: HostLlmCatalogLike | undefined
  try {
    llm = (ctx as unknown as { get?: (name: string) => unknown }).get?.('llm') as HostLlmCatalogLike | undefined
  } catch {
    llm = undefined
  }
  if (!llm) return { available: false, reason: 'llm-unavailable' }
  if (typeof llm.listProviders !== 'function') {
    return { available: true }
  }
  let providers: ReadonlyArray<{ id: string }>
  try {
    providers = llm.listProviders() ?? []
  } catch {
    return { available: false, reason: 'provider-error' }
  }
  if (!providers.some(item => item?.id === target.provider)) {
    return { available: false, reason: 'provider-missing' }
  }
  if (typeof llm.listModels !== 'function') {
    return { available: true }
  }
  try {
    const models = await llm.listModels(target.provider)
    if (Array.isArray(models) && models.length > 0 && !models.some(item => item?.id === target.model)) {
      return { available: false, reason: 'model-missing' }
    }
    return { available: true }
  } catch {
    return { available: false, reason: 'provider-error' }
  }
}

/** 同步计算当前生效的总结模型策略摘要（用于存储抽屉与日志诊断，不触发网络/目录异步 I/O）。 */
export function resolveEffectiveSummarizeStrategySync(
  rootDir: string | undefined,
  configSelection: SummarizeModelRef | null,
): SummarizeModelStrategySummary {
  const { selection: settingsSelection } = readSettingsSummarizeModelSync(rootDir)
  if (settingsSelection !== null) {
    return { source: 'settings', provider: settingsSelection.provider, model: settingsSelection.model }
  }
  if (configSelection !== null) {
    return { source: 'config', provider: configSelection.provider, model: configSelection.model }
  }
  return { source: 'session' }
}

/** 汇总面板与 API 所需的完整总结模型状态（含宿主目录与可用性校验）。 */
export async function resolveSummarizeModelState(
  ctx: Context,
  rootDir: string | undefined,
  configSelection: SummarizeModelRef | null,
): Promise<SummarizeModelSelectionState> {
  const { selection: settingsSelection, warning } = readSettingsSummarizeModelSync(rootDir)
  const effectiveSource: SummarizeModelSource = settingsSelection !== null
    ? 'settings'
    : configSelection !== null
      ? 'config'
      : 'session'
  const effectiveModel = effectiveSource === 'settings'
    ? settingsSelection
    : effectiveSource === 'config'
      ? configSelection
      : null

  const catalog = await listHostLlmModels(ctx)
  let effectiveModelAvailable = true
  let unavailableReason: SummarizeModelSelectionState['unavailableReason']
  if (effectiveModel !== null) {
    const check = await verifyExplicitSummarizeModel(ctx, effectiveModel)
    effectiveModelAvailable = check.available
    unavailableReason = check.reason
  }

  return {
    settingsSelection,
    configSelection,
    effectiveSource,
    effectiveModel,
    availableModels: catalog.models,
    catalogAvailable: catalog.catalogAvailable,
    effectiveModelAvailable,
    ...(unavailableReason !== undefined ? { unavailableReason } : {}),
    ...(warning !== undefined ? { warning } : {}),
  }
}
