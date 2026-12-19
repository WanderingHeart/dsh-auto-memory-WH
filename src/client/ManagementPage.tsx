import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { PropsLocale, PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type { MemoryFace } from './index.ts'
import { fitGraphZoom, projectPoint, relaxGraph, rotatePoint, seedGraph, type GraphNode, type GraphPoint } from './graph.ts'
import { MEMORY_FEATURES, type MemoryFeatures } from '../features.ts'
type Scope = 'user' | 'project'
interface GraphNodeView { name: string; title: string; type: string; scope: string; sourceId?: string; degree: number }
interface GraphEdgeView { from: string; to: string; score: number }
interface GraphView { nodes: GraphNodeView[]; edges: GraphEdgeView[]; thresholds: { weak: number; strong: number } }
interface GraphPick { scope: Scope; name: string; sourceId?: string }
type LandingView = 'graph' | 'list'
const LANDING_VIEW_KEY = 'dsh-auto-memory-wh:landing-view'
function savedLandingView(): LandingView {
  try { return window.localStorage.getItem(LANDING_VIEW_KEY) === 'list' ? 'list' : 'graph' }
  catch { return 'graph' }
}
interface Row { name: string; scope?: Scope; sourceId?: string; origin?: string; originPath?: string; title?: string; description: string; type: string; body?: string; revision: string; status: string; pinned?: boolean; disabled?: boolean; trustReason?: string; supersededBy?: string; supersedes?: string; topic?: string; dueAt?: number; remindAt?: number; priority?: number; taskStatus?: string }
interface SourceSummaryView { sourceId: string; scope: Scope; label: string; path?: string; count: number }
interface SummarizeModelRefView { provider: string; model: string }
interface AvailableModelView { provider: string; providerName: string; id: string; name: string; description?: string }
interface SummarizeModelStrategyView { source: 'settings' | 'config' | 'session'; provider?: string; model?: string; blocked?: string }
interface SummarizeModelStateView { settingsSelection: SummarizeModelRefView | null; configSelection: SummarizeModelRefView | null; effectiveSource: 'settings' | 'config' | 'session'; effectiveModel: SummarizeModelRefView | null; availableModels: AvailableModelView[]; catalogAvailable: boolean; effectiveModelAvailable: boolean; unavailableReason?: string; warning?: string }
interface SkipBreakdownView { empty?: boolean; duplicate?: number; lowImportance?: number; lowQuality?: number; chitchat?: number; invalid?: number; missingEvidence?: number; writeErrors?: number }
interface ConsolidationRunView { at: number; trigger?: string; sessionKey?: string; outcome: string; reason?: string; maxTokens?: number; chunks?: number; candidates?: number; created: number; updated: number; superseded: number; skipped: number; skipDetail?: SkipBreakdownView }
interface ListResult { records: Row[]; total: number; offset: number; limit: number; sources?: SourceSummaryView[]; issues: string[]; maxBytes: number; storage: { root: string; rootSource?: string; readOnly: boolean; reason?: string; formatVersion: number | null; lastBackup: string | null }; audit: { degraded: boolean; dropped: number; pending: number; maxBytes: number; retentionDays: number }; schedule?: { available: boolean; mapped: number; lastReconcileAt?: number; lastError?: string }; consolidation?: { enabled: boolean; idleMinutes?: number; runs: number; lastAt?: number; lastOutcome?: string; lastReason?: string; lastTrigger?: string; lastMaxTokens?: number; lastCreated: number; lastUpdated: number; lastSuperseded?: number; lastSkipped: number; lastSkipDetail?: SkipBreakdownView; totals?: { written: number; skipped: number }; retentionDays?: number; recentRuns?: ConsolidationRunView[]; modelStrategy?: SummarizeModelStrategyView }; features?: MemoryFeatures }
/** v0.12.0：宿主没给 features（旧 mock/旧宿主）时按全功能渲染，保持既有测试不变。 */
/** v0.12.3：工具栏「总结」浮层里的候选会话。 */
interface SummarySessionFailure { outcome: string; at: number; maxTokens: number; written: number }
interface SummarySession { id: string; cwd?: string; title?: string; lastActivityAt: number; lines: number; lastFailure?: SummarySessionFailure }
interface SummaryDiagnostics { captures: number; routes: number; agents: number; autoSummarize: boolean }
const SUMMARY_REASONS: Record<string, string> = {
  'too-short': '这段对话还太短，至少要 2 个用户轮次、600 字符。',
  'nothing-new': '没有新的内容可总结。',
  busy: '这个会话正在总结，请稍候。',
  'llm-unavailable': '当前没有可用的模型服务。',
  'configured-model-unavailable': '指定的总结模型当前不可用，已暂停总结以避免误用当前会话模型，请重新选择。',
  'llm-error': '模型调用失败，0 条写入；会话已保留，可稍后重试。',
  aborted: '总结被中止。',
  truncated: '输出被截断，这次没有写入（0 条写入）；会话已保留，可以调大 autoSummarizeMaxTokens 后重试。',
  'parse-error': '模型输出格式不符合要求，这次没有写入（0 条写入）；会话已保留，可直接重试。',
  'partial-write-failed': '部分写入后遇到存储异常中断；会话已保留，修复存储后可安全重试。',
  'retry-suppressed': '相同内容在当前配置下已尝试过并失败，调整配置或产生新对话后会自动重试，也可手动重试。',
  failed: '总结失败，0 条写入；会话已保留，请查看插件日志。',
}
function formatSkipDetail(detail: SkipBreakdownView | undefined): string {
  if (!detail) return ''
  const parts: string[] = []
  if (detail.duplicate) parts.push(`重复 ${detail.duplicate} 条`)
  if (detail.lowQuality) parts.push(`质量不达标 ${detail.lowQuality} 条`)
  if (detail.lowImportance) parts.push(`重要度不足 ${detail.lowImportance} 条`)
  if (detail.chitchat) parts.push(`闲聊 ${detail.chitchat} 条`)
  if (detail.invalid) parts.push(`字段无效 ${detail.invalid} 条`)
  if (detail.missingEvidence) parts.push(`缺少可核对依据 ${detail.missingEvidence} 条`)
  return parts.join('、')
}
function zeroWriteFeedback(reason: string | undefined, skipDetail: SkipBreakdownView | undefined): string {
  if (reason === 'empty') return '总结完成，没有新增记忆（模型返回空结果，未发现值得长期保存的新事实）。'
  if (reason === 'all-duplicate') return '总结完成，没有新增记忆（候选均与已有记忆重复，已跳过）。'
  if (reason === 'low-quality') return '总结完成，没有新增记忆（候选名称过于通用或质量未达标）。'
  if (reason === 'low-importance') return '总结完成，没有新增记忆（候选重要度未达到门槛）。'
  if (reason === 'chitchat') return '总结完成，没有新增记忆（内容属于寒暄或闲聊）。'
  if (reason === 'invalid-candidates') return '总结完成，没有新增记忆（候选缺少有效字段或依据）。'
  const detailText = formatSkipDetail(skipDetail)
  if (detailText) return `总结完成，没有新增记忆（${detailText}）。`
  return '总结完成，没有新增记忆；内容可能重复或未达到记忆质量要求。'
}
function sessionFailureHint(failure: SummarySessionFailure): string {
  if (failure.outcome === 'truncated') return `本会话上次因输出截断，0 条写入（上限 ${failure.maxTokens}），可调整后重试`
  if (failure.outcome === 'parse-error') return '本会话上次输出格式异常，0 条写入，可点击重试'
  if (failure.outcome === 'llm-error') return '本会话上次模型调用失败，0 条写入，可点击重试'
  if (failure.outcome === 'model-unavailable') return '本会话上次指定的总结模型不可用，已暂停总结以避免误用会话模型'
  if (failure.outcome === 'partial-write-failed') return `本会话上次写入 ${failure.written} 条后中断，可点击继续重试`
  return '本会话上次总结失败，0 条写入，可点击重试'
}
function triggerLabel(trigger: string | undefined): string {
  if (trigger === 'manual') return '手动'
  if (trigger === 'idle') return '闲置'
  if (trigger === 'dispose') return '会话结束'
  return ''
}
/** 相对时间：面板浮层里只需粗粒度。 */
function relativeActivity(at: number): string {
  const minutes = Math.max(0, Math.round((Date.now() - at) / 60000))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  return `${Math.floor(hours / 24)} 天前`
}
/** 宿主有时把会话标题填成“@路径”；面板显示时换成可读的“未命名会话 · 目录名”。 */
function sessionLabel(row: { title?: string; cwd?: string }): string {
  const title = row.title?.trim()
  const pathLike = !title || title.startsWith('@') || /^[A-Za-z]:[\\/]/.test(title) || title.startsWith('\\\\')
  if (!pathLike) return title
  const base = (row.cwd ?? '').split(/[\\/]/).filter(Boolean).pop()
  return base ? `未命名会话 · ${base}` : '未命名会话'
}
interface Archive { id: string; name: string; hash: string; deletedAt: string }
interface AuditView { status: { degraded: boolean; dropped: number }; entries: Array<{ timestamp: string; bytes: number; budget: number; detailsTruncated: boolean; records: Array<{ name: string }>; excluded: Array<{ id: string; reason: string }> }> }
interface DuplicateView { scanned: number; threshold: number; groups: Array<{ similarity: number; members: Row[] }> }
interface QualityIssueView { code: string; severity: string; message: string; hint: string }
interface QualityView { scanned: number; flagged: number; byCode: Record<string, number>; records: Array<{ name: string; scope: string; type: string; status: string; issues: QualityIssueView[] }>; index?: { bytes: number; budget: number; excluded: Array<{ id: string; reason: string }> }; duplicates?: { groups: number; threshold: number } }
interface RelatednessHitView { name: string; scope: string; score: number; strength: 'weak' | 'strong'; reasons: string[] }
interface RelatedView { target: { name: string; scope: string }; items: RelatednessHitView[]; thresholds: { weak: number; strong: number } }
/** v1.0.0-rc.7：JSON 包导入的只读预演结果（与 transfer.ts 的 ImportPlan 对应）。 */
interface ImportPlanView { checksum: string; creates: string[]; updates: string[]; skipped: string[]; conflicts: string[] }
/** v1.0.0-rc.9：面板导入的单文件上限；超过就提示拆包，不进入预演。 */
const MAX_TRANSFER_BYTES = 2 * 1024 * 1024
function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} 字节`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
/** 人物弧光：跨来源当前概览与可展开的历史时间线，均为只读。 */
interface ArcEntryView { key: string; name: string; sourceId?: string; title: string; description: string; type: string; scope: string; origin: string; originPath?: string; status: string; at: number; updatedMs?: number; supersededBy?: string; supersedes?: string }
interface ArcChapterView { topic: string; title: string; note?: string; records: ArcEntryView[] }
interface ArcOverviewSectionView { id: string; title: string; count: number; summary: string; highlights: ArcEntryView[] }
interface ArcNarrativeView { fingerprint: string; generatedMs: number; sections: Array<{ kind: 'about' | 'preferences' | 'projects' | 'other'; title: string; text: string; sourceKeys: string[]; asOf?: string }> }
interface ArcViewData { chapters: ArcChapterView[]; overview: { activeTotal: number; profile: ArcOverviewSectionView[]; projects: ArcOverviewSectionView[]; other: ArcOverviewSectionView[] }; narrative: ArcNarrativeView | null; modelAvailable: boolean; modelName: string | null; total: number; skipped: number; truncated: boolean; sources: Array<{ scope: string; slug: string; label: string; path?: string; count: number }>; generatedMs: number }
interface MergeMember { name: string; description: string; type: string; status: string; revision: string; updatedMs: number }
interface MergeCluster { sharedTokens: string[]; suggestedName: string; suggestedType: string; score: number; members: MergeMember[] }
interface MergeView { scanned: number; clusters: MergeCluster[] }
interface MetricsView { metrics: { writes: number; writeErrors: number; lockTimeouts: number; busyErrors: number; avgWriteMs: number; maxWriteMs: number; recoveries: number; backups: number; startedAt: number }; audit: { degraded: boolean; dropped: number; pending: number }; storage: { root: string; readOnly: boolean; formatVersion: number | null } }
interface Draft { row: Row; scope: Scope; sourceId?: string; expectedRevision: string | null; body: string }
export type MemoryPageProps = PropsRuntime<'main'> & PropsLocale<'autoMemoryWH'> & MemoryFace
const statusLabels: Record<string, string> = { candidate: '自动记录', verified: '系统确认', legacy: '旧记录', disputed: '有争议', superseded: '已取代' }
// v0.9.0: 任务提醒只存在宿主原生“自动化任务”，面板不再编辑任务字段。
const MEMORY_TYPE_OPTIONS = ['user', 'feedback', 'project', 'reference'] as const
const typeLabels: Record<string, string> = { user: '用户', feedback: '反馈', project: '项目', reference: '参考' }
const MAX_PAGE_SIZE = 5
const LIST_BATCH_SIZE = MAX_PAGE_SIZE * 2
/** 容量只在越过阈值一段距离后变化，避免拖动窗口时反复增减卡片。 */
function pageSizeForHeight(height: number, current?: number): number {
  const next = Math.max(1, Math.min(MAX_PAGE_SIZE, Math.floor((height - 90) / 170)))
  if (current === undefined || next === current) return next
  if (next > current && height < 90 + 170 * (current + 1) + 20) return current
  if (next < current && height >= 90 + 170 * current - 20) return current
  return next
}
const exclusionLabels: Record<string, string> = { ...statusLabels, disabled: '已静音', stale: '已过期', budget: '超过预算' }
function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
}

/**
 * 视图切换或浮层/抽屉关闭时生成纯视觉退场快照层，播放真实淡出动画：
 * 剥离 role/aria-label/id 并设 aria-hidden="true" 与 pointer-events:none，
 * 不阻塞后续点击，也不干扰无障碍树与自动化测试断言。
 */
function spawnFadeOutGhost(
  source: HTMLElement | null,
  variant: 'drawer' | 'popover',
  host: HTMLElement | null,
  fixed = false,
): boolean {
  if (!source || !host || prefersReducedMotion()) return false
  const rect = source.getBoundingClientRect()
  if (rect.width <= 0 || rect.height <= 0) return false
  const hostRect = fixed ? { left: 0, top: 0 } : host.getBoundingClientRect()
  const parent = fixed ? document.body : host
  // 清理同类型未播完的旧退场层，避免快速连续关闭时产生多层重影
  for (const stale of Array.from(parent.querySelectorAll(`.dam-wh-fade-ghost--${variant}`))) stale.remove()
  const clone = source.cloneNode(true) as HTMLElement
  const scrub = (node: Element): void => {
    node.removeAttribute('id')
    node.removeAttribute('role')
    node.removeAttribute('aria-label')
    node.removeAttribute('aria-labelledby')
    node.removeAttribute('tabindex')
    for (const child of Array.from(node.children)) scrub(child)
  }
  scrub(clone)
  clone.setAttribute('aria-hidden', 'true')
  clone.classList.add('dam-wh-fade-ghost', `dam-wh-fade-ghost--${variant}`)
  if (fixed) clone.classList.add('dam-wh-fade-ghost--fixed')
  clone.style.left = `${rect.left - hostRect.left}px`
  clone.style.top = `${rect.top - hostRect.top}px`
  clone.style.width = `${rect.width}px`
  clone.style.height = `${rect.height}px`
  clone.style.right = 'auto'
  clone.style.bottom = 'auto'
  parent.appendChild(clone)
  const remove = (): void => { clone.remove() }
  clone.addEventListener('animationend', remove, { once: true })
  window.setTimeout(remove, 180)
  return true
}

function message(error: unknown): string {
  if (error instanceof TypeError && /fetch|network/i.test(error.message)) return '连接中断，请保留草稿并在恢复连接后重试。'
  return error instanceof Error ? error.message : '操作失败，请重试。'
}
function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }))
  const link = document.createElement('a'); link.href = url; link.download = name; link.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
/** v0.8.0：重复与合并统一成一组行，相似度用百分比进度条展示。 */
interface MergeRow { key: string; title: string; members: Array<{ name: string; revision: string; status: string; type: string }>; similarity: number; name: string; type: string }
/** v1.0.0-rc.2：主题感知的自动合并计划与撤销账本。 */
interface AutoMergePlanView { key: string; topic: string; score: number; reasons: string[]; members: Array<{ name: string; title?: string }> }
interface AutoMergeEntryView { id: string; at: string; topic: string; target: string; sources: string[]; score: number }
interface AutoMergeView { auto: AutoMergePlanView[]; ask: AutoMergePlanView[]; entries: AutoMergeEntryView[] }
function idleCadenceLabel(minutes: number | undefined): string {
  const value = minutes ?? 0
  if (value <= 0) return '会话结束时触发一次'
  if (value === 60) return '闲置一小时触发一次'
  if (value % 60 === 0) return `闲置 ${value / 60} 小时触发一次`
  return `闲置 ${value} 分钟触发一次`
}

function consolidationOutcomeLabel(outcome: string | undefined, reason: string | undefined): string {
  if (outcome === 'written') return '已写入记忆'
  if (outcome === 'nothing-written') {
    if (reason === 'empty') return '未产生可保存的新记忆（模型返回空结果）'
    if (reason === 'all-duplicate') return '未产生可保存的新记忆（全部重复）'
    if (reason === 'low-quality') return '未产生可保存的新记忆（质量不足）'
    if (reason === 'low-importance') return '未产生可保存的新记忆（重要度不足）'
    if (reason === 'chitchat') return '未产生可保存的新记忆（寒暄闲聊）'
    if (reason === 'invalid-candidates') return '未产生可保存的新记忆（候选无效）'
    return '未产生可保存的新记忆'
  }
  if (outcome === 'skipped') return reason === 'too-few-turns' ? '未达到用户发言轮次门槛' : reason === 'too-short' ? '未达到字数门槛' : '未达到总结门槛'
  if (outcome === 'truncated') return '模型输出被截断，未写入'
  if (outcome === 'parse-error') return '模型输出格式错误，未写入'
  if (outcome === 'llm-error') return '模型调用失败，未写入'
  if (outcome === 'model-unavailable') return '指定总结模型不可用，已暂停避免误用会话模型'
  if (outcome === 'partial-write-failed') return '部分写入后中断，可重试'
  if (outcome === 'failed') return '总结失败，未写入'
  return '结果未记录'
}

const USER_SCOPE_COLOR = '#3b82f6'
/** 高对比度项目色板（刻意避开蓝色系，与全局蓝清晰拉开色相；完整记忆卡片与 3D 关系图共用）。 */
const PROJECT_ACCENT_COLORS = [
  '#10b981', // 翡翠绿
  '#f59e0b', // 暖琥珀橙
  '#e11d48', // 玫瑰红
  '#a855f7', // 亮紫晶
  '#ea580c', // 赤陶橘红
  '#db2777', // 洋红粉
  '#65a30d', // 橄榄青柠
  '#0d9488', // 深碧青
] as const
const PROJECT_COLOR_SLOTS = PROJECT_ACCENT_COLORS.length
/** 为不同项目分配稳定且不碰撞的颜色槽位（8 个以内按排序唯一分配，超出循环复用）。 */
function buildProjectColorMap(
  sources: readonly SourceSummaryView[],
  items: ReadonlyArray<{ scope?: string; sourceId?: string }>,
): Map<string, number> {
  const ids = new Set<string>()
  for (const item of sources) if (item.scope === 'project' && item.sourceId) ids.add(item.sourceId)
  for (const item of items) if (item.scope === 'project' && item.sourceId) ids.add(item.sourceId)
  const ordered = Array.from(ids).sort((a, b) => a.localeCompare(b))
  const map = new Map<string, number>()
  ordered.forEach((id, index) => { map.set(id, index % PROJECT_COLOR_SLOTS) })
  return map
}
function projectColorIndex(sourceId: string | undefined, colorMap: Map<string, number>): number {
  if (!sourceId) return 0
  const assigned = colorMap.get(sourceId)
  if (assigned !== undefined) return assigned
  let hash = 0
  for (let i = 0; i < sourceId.length; i += 1) hash = ((hash * 31) + sourceId.charCodeAt(i)) >>> 0
  return hash % PROJECT_COLOR_SLOTS
}
function scopeNodeColor(scope: string | undefined, sourceId: string | undefined, colorMap: Map<string, number>): string {
  if (scope !== 'project') return USER_SCOPE_COLOR
  return PROJECT_ACCENT_COLORS[projectColorIndex(sourceId, colorMap)] ?? PROJECT_ACCENT_COLORS[0]
}
const MODEL_VALUE_SEP = '\u001f'
function encodeModelOption(provider: string, model: string): string {
  return `${provider}${MODEL_VALUE_SEP}${model}`
}
function decodeModelOption(raw: string): SummarizeModelRefView | null {
  const index = raw.indexOf(MODEL_VALUE_SEP)
  if (index <= 0 || index >= raw.length - 1) return null
  return { provider: raw.slice(0, index), model: raw.slice(index + 1) }
}
interface SoftSelectOption {
  value: string
  label: string
  title?: string
  group?: string
}

/** 自定义圆角柔和下拉选择器，替代原生 Windows 直角 select 弹出框。 */
function SoftSelect({
  ariaLabel,
  value,
  options,
  disabled,
  onChange,
}: {
  ariaLabel: string
  value: string
  options: SoftSelectOption[]
  disabled?: boolean
  onChange: (next: string) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLDivElement>(null)
  const selected = options.find(item => item.value === value) ?? options[0]

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (!wrapRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  const rendered: ReactNode[] = []
  let lastGroup: string | undefined
  for (const opt of options) {
    if (opt.group && opt.group !== lastGroup) {
      lastGroup = opt.group
      rendered.push(<div key={`group:${opt.group}`} className="dam-wh-soft-select-group">{opt.group}</div>)
    }
    const isSelected = opt.value === value
    rendered.push(
      <button
        key={opt.value}
        type="button"
        role="option"
        aria-selected={isSelected}
        data-value={opt.value}
        title={opt.title}
        className="dam-wh-soft-select-option"
        onClick={() => {
          setOpen(false)
          if (opt.value !== value) onChange(opt.value)
        }}
      >
        <span className="dam-wh-soft-select-text">{opt.label}</span>
        {isSelected && <span className="dam-wh-soft-select-check" aria-hidden="true">
          <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3.2 8.4 6.5 11.6 12.8 4.8" /></svg>
        </span>}
      </button>,
    )
  }

  return <div ref={wrapRef} className="dam-wh-soft-select">
    <button
      type="button"
      role="combobox"
      aria-label={ariaLabel}
      aria-haspopup="listbox"
      aria-expanded={open}
      data-value={value}
      disabled={disabled}
      title={selected?.title}
      className="dam-wh-soft-select-trigger"
      onClick={() => setOpen(previous => !previous)}
    >
      <span className="dam-wh-soft-select-text">{selected?.label ?? ''}</span>
      <span className="dam-wh-soft-select-chev" aria-hidden="true">
        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 6l4 4 4-4" /></svg>
      </span>
    </button>
    {open && <div role="listbox" aria-label={ariaLabel} className="dam-wh-soft-select-list">
      {rendered}
    </div>}
  </div>
}

function summarizeModelStrategyLabel(strategy: SummarizeModelStrategyView | undefined): string {
  if (strategy?.blocked) return '设置异常，已暂停总结，请检查 settings.json'
  if (!strategy || strategy.source === 'session' || !strategy.provider || !strategy.model) return '跟随当前会话模型'
  const origin = strategy.source === 'settings' ? '面板设置' : '插件配置'
  return `已锁定 ${strategy.provider} / ${strategy.model}（${origin}）`
}
function sanitizeTargetName(value: string): string {
  return value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'merged-memory'
}
function RefreshIcon(): ReactNode {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5V5h-2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
}
function GearIcon(): ReactNode {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6.8 1.6h2.4l.35 1.55c.3.12.6.27.87.45l1.5-.5 1.2 2.08-1.18 1.05c.02.16.03.33.03.5s-.01.34-.03.5l1.18 1.05-1.2 2.08-1.5-.5c-.27.18-.57.33-.87.45l-.35 1.55H6.8l-.35-1.55a5.3 5.3 0 0 1-.87-.45l-1.5.5-1.2-2.08 1.18-1.05a5.4 5.4 0 0 1-.03-.5c0-.17.01-.34.03-.5L2.88 5.18l1.2-2.08 1.5.5c.27-.18.57-.33.87-.45L6.8 1.6Z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" /><circle cx="8" cy="6.5" r="1.7" stroke="currentColor" strokeWidth="1.3" /></svg>
}
function SearchIcon(): ReactNode {
  return <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="4.2" stroke="currentColor" strokeWidth="1.5" /><path d="m10.4 10.4 3 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
}
/** v0.8.2：设置项统一收进左侧悬浮抽屉，不再堆在页面最下方。 */
type PanelKind = 'storage' | 'archive' | 'audit' | 'metrics' | 'quality' | 'migration'
const panelLabels: Record<PanelKind, string> = { storage: '存储', archive: '归档记录', audit: '组装审计', metrics: '运行指标', quality: '记忆质量体检', migration: '迁移检查' }
function SimilarityBar({ value, label = '相似度' }: { value: number; label?: string }): ReactNode {
  const percent = Math.round(Math.max(0, Math.min(1, value)) * 100)
  return <div className="dam-wh-bar" role="img" aria-label={`${label} ${percent}%`}><div className="dam-wh-bar-track"><div className="dam-wh-bar-fill" style={{ width: `${percent}%` }} /></div><span className="dam-wh-bar-label">{percent}%</span></div>
}

/** v0.10.0：关系图——自绘 3D 投影，无第三方依赖；节点颜色与完整记忆来源配色完全统一。 */
function graphNodeKey(node: Pick<GraphNodeView, 'scope' | 'name'>): string {
  return `${('sourceId' in node && node.sourceId) || node.scope}:${node.name}`
}

function MemoryGraphView({ request, onPick, refresh, sources }: { request: MemoryFace['request']; onPick: (node: GraphNodeView) => void; refresh: number; sources: readonly SourceSummaryView[] }): ReactNode {
  const [view, setView] = useState<GraphView | null>(null)
  const [error, setError] = useState('')
  const [hover, setHover] = useState<string | null>(null)
  const [focusSource, setFocusSource] = useState<string | null>(null)
  const [legendMoreOpen, setLegendMoreOpen] = useState(false)
  const focusSourceRef = useRef<string | null>(null)
  const legendMoreRef = useRef<HTMLDivElement>(null)
  const hoverRef = useRef<string | null>(null)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const projectedRef = useRef<ReadonlyMap<string, { x: number; y: number; depth: number; scale: number }> | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const nodesRef = useRef<GraphNode[]>([])
  const layoutSignatureRef = useRef('')
  const rotationRef = useRef({ x: -0.22, y: 0.5 })
  const pointerInsideRef = useRef(false)
  const speedTransitionRef = useRef({ from: 1, to: 1, startedAt: 0 })
  const zoomRef = useRef(1)
  const fitRef = useRef({ width: 0, height: 0, zoom: 1 })
  const dragRef = useRef<{ x: number; y: number; moved: number } | null>(null)
  const speedAt = (time: number): number => {
    const { from, to, startedAt } = speedTransitionRef.current
    return from + (to - from) * Math.max(0, Math.min(1, (time - startedAt) / 500))
  }
  const setPointerInside = (inside: boolean): void => {
    if (pointerInsideRef.current === inside) return
    const time = performance.now()
    speedTransitionRef.current = { from: speedAt(time), to: inside ? 0.5 : 1, startedAt: time }
    pointerInsideRef.current = inside
  }
  const updateHover = (key: string | null): void => {
    if (hoverRef.current === key) return
    hoverRef.current = key
    setHover(key)
  }

  useEffect(() => {
    let alive = true
    setError('')
    void (async () => {
      try {
        const result = await request('relatedness.graphAll', { threshold: 20 }, 'POST') as GraphView
        if (!alive) return
        setView(result)
        const layoutSignature = JSON.stringify([
          result.nodes.map(graphNodeKey).sort(),
          result.edges.map(edge => `${edge.from}\u0000${edge.to}`).sort(),
        ])
        if (layoutSignature !== layoutSignatureRef.current) {
          nodesRef.current = relaxGraph(seedGraph(result.nodes), result.edges)
          fitRef.current = { width: 0, height: 0, zoom: 1 }
          zoomRef.current = 1
          layoutSignatureRef.current = layoutSignature
        }
      } catch (failure) {
        if (alive) setError(message(failure))
      }
    })()
    return () => { alive = false }
  }, [request, refresh])

  useEffect(() => {
    focusSourceRef.current = focusSource
  }, [focusSource])

  useEffect(() => {
    if (!legendMoreOpen) return
    const onPointerDown = (event: MouseEvent): void => {
      if (!legendMoreRef.current?.contains(event.target as Node)) setLegendMoreOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        setLegendMoreOpen(false)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown, true)
    }
  }, [legendMoreOpen])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !view) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    let frame = 0
    let running = true
    const reduced = typeof window !== 'undefined' && !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    const edgesByKey = view.edges.map(edge => ({ ...edge, fromKey: edge.from, toKey: edge.to }))
    const names = new Set(view.nodes.map(graphNodeKey))
    const colorMap = buildProjectColorMap(sources, view.nodes)

    const draw = (time = performance.now()): void => {
      if (!running) return
      const rect = canvas.getBoundingClientRect()
      const ratio = window.devicePixelRatio || 1
      const width = Math.max(300, Math.round(rect.width))
      const height = Math.max(300, Math.round(rect.height))
      if (fitRef.current.width !== width || fitRef.current.height !== height) {
        fitRef.current = { width, height, zoom: fitGraphZoom(nodesRef.current, { width, height, rotationX: rotationRef.current.x }) }
      }
      if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
        canvas.width = Math.round(width * ratio)
        canvas.height = Math.round(height * ratio)
      }
      ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
      ctx.clearRect(0, 0, width, height)
      if (!reduced && !dragRef.current) rotationRef.current.y += 0.0016 * speedAt(time)
      const rotation = rotationRef.current
      const projected = new Map<string, { x: number; y: number; depth: number; scale: number }>()
      for (const node of nodesRef.current) {
        const point = projectPoint(rotatePoint({ x: node.x, y: node.y, z: node.z }, rotation.x, rotation.y), { width, height, zoom: fitRef.current.zoom * zoomRef.current })
        projected.set(graphNodeKey(node), point)
      }
      projectedRef.current = projected
      const pointer = pointerRef.current
      if (pointer && !dragRef.current) {
        const x = pointer.x - rect.left, y = pointer.y - rect.top
        if (x >= 0 && y >= 0 && x <= width && y <= height) {
          const current = hoverRef.current ? projected.get(hoverRef.current) : undefined
          const currentDistance = current ? Math.hypot(current.x - x, current.y - y) : Number.POSITIVE_INFINITY
          let nearest: { key: string; distance: number } | null = null
          for (const [key, point] of projected) {
            const distance = Math.hypot(point.x - x, point.y - y)
            if (distance <= 14 && (!nearest || distance < nearest.distance)) nearest = { key, distance }
          }
          updateHover(currentDistance <= 24 ? hoverRef.current : nearest?.key ?? null)
        }
      }
      const nodeSourceKey = (node: Pick<GraphNodeView, 'scope' | 'sourceId'>): string =>
        node.scope === 'project' ? (node.sourceId ?? 'project') : 'user'
      const focused = focusSourceRef.current
      for (const edge of edgesByKey) {
        if (!names.has(edge.from) || !names.has(edge.to)) continue
        const fromNode = view.nodes.find(node => graphNodeKey(node) === edge.from)
        const toNode = view.nodes.find(node => graphNodeKey(node) === edge.to)
        const a = fromNode && projected.get(graphNodeKey(fromNode))
        const b = toNode && projected.get(graphNodeKey(toNode))
        if (!a || !b || !a.scale || !b.scale) continue
        const strength = Math.min(1, edge.score / 100)
        const fromHit = !focused || nodeSourceKey(fromNode) === focused
        const toHit = !focused || nodeSourceKey(toNode) === focused
        const edgeAlpha = !focused
          ? (0.06 + strength * 0.22)
          : fromHit && toHit
            ? (0.14 + strength * 0.34)
            : (fromHit || toHit)
              ? (0.08 + strength * 0.14)
              : 0.03
        ctx.strokeStyle = `rgba(120,140,200,${edgeAlpha})`
        ctx.lineWidth = (fromHit && toHit ? 0.8 : 0.6) + strength * 1.6
        ctx.beginPath()
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(b.x, b.y)
        ctx.stroke()
      }
      const ordered = [...nodesRef.current].sort((left, right) => (projected.get(graphNodeKey(left))?.depth ?? 0) - (projected.get(graphNodeKey(right))?.depth ?? 0))
      for (const node of ordered) {
        const point = projected.get(graphNodeKey(node))
        if (!point) continue
        const active = hoverRef.current === graphNodeKey(node)
        const hit = !focused || nodeSourceKey(node) === focused
        const radius = 0.7 * Math.max(6, Math.min(12, (6.5 + Math.min(4, node.degree * 0.55)) * (0.85 + point.scale * 0.2))) * (focused && hit ? 1.12 : 1)
        ctx.beginPath()
        ctx.arc(point.x, point.y, radius, 0, Math.PI * 2)
        ctx.fillStyle = scopeNodeColor(node.scope, node.sourceId, colorMap)
        ctx.globalAlpha = hit ? (0.85 + Math.min(0.15, Math.max(0, point.scale - 0.6))) : 0.16
        ctx.fill()
        ctx.globalAlpha = 1
        // 同属个人画像只用外圈标记类别；画布中的连线仍须由内容证据支持。
        if (node.scope === 'user' && node.type === 'user') {
          ctx.beginPath()
          ctx.arc(point.x, point.y, radius + 3, 0, Math.PI * 2)
          ctx.strokeStyle = USER_SCOPE_COLOR
          ctx.lineWidth = 1.3
          ctx.globalAlpha = hit ? 0.75 : 0.12
          ctx.stroke()
          ctx.globalAlpha = 1
        }
        if (active) {
          ctx.strokeStyle = '#1f2328'
          ctx.lineWidth = 1.6
          ctx.stroke()
        }
      }
      frame = window.requestAnimationFrame(draw)
    }
    draw()
    return () => { running = false; window.cancelAnimationFrame(frame) }
  }, [view, sources])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !view?.nodes.length) return
    const handleWheel = (event: WheelEvent): void => {
      event.preventDefault()
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1)
      zoomRef.current = Math.max(0.5, Math.min(2.2, zoomRef.current - delta * 0.0012))
    }
    canvas.addEventListener('wheel', handleWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', handleWheel)
  }, [view])

  const pickAt = (clientX: number, clientY: number): GraphNodeView | null => {
    const canvas = canvasRef.current
    const projected = projectedRef.current
    if (!canvas || !view || !projected) return null
    const rect = canvas.getBoundingClientRect()
    let best: { node: GraphNodeView; distance: number } | null = null
    for (const node of view.nodes) {
      const point = projected.get(graphNodeKey(node))
      if (!point) continue
      const distance = Math.hypot(point.x - (clientX - rect.left), point.y - (clientY - rect.top))
      if (distance <= 14 && (!best || distance < best.distance)) best = { node, distance }
    }
    return best?.node ?? null
  }
  const hovered = view?.nodes.find(node => graphNodeKey(node) === hover)
  const legendColorMap = useMemo(() => buildProjectColorMap(sources, view?.nodes ?? []), [sources, view])
  const labelBySourceId = useMemo(
    () => new Map(sources.filter(item => item.scope === 'project').map(item => [item.sourceId, item.label])),
    [sources],
  )
  const { userLegend, inlineProjects, overflowProjects } = useMemo(() => {
    const counts = new Map<string, number>()
    for (const node of view?.nodes ?? []) {
      const key = node.scope === 'project' ? (node.sourceId ?? 'project') : 'user'
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    const userCount = counts.get('user') ?? 0
    const userItem = (userCount > 0 || sources.some(item => item.scope === 'user'))
      ? { key: 'user', label: '全局记忆', color: USER_SCOPE_COLOR, count: userCount }
      : null
    const projectItems: Array<{ key: string; label: string; color: string; count: number }> = []
    for (const [sourceId, colorIdx] of legendColorMap) {
      const count = counts.get(sourceId) ?? 0
      if ((view?.nodes.length ?? 0) > 0 && count === 0) continue
      const label = labelBySourceId.get(sourceId) ?? sourceId.replace(/^--|--$/g, '')
      projectItems.push({
        key: sourceId,
        label: `项目 · ${label}`,
        color: PROJECT_ACCENT_COLORS[colorIdx] ?? PROJECT_ACCENT_COLORS[0],
        count,
      })
    }
    projectItems.sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
    // 项目 ≤ 3 个直接单行平铺；超过 3 个时仅铺节点最多的前 2 个 + 溢出浮层，避免挤压画布。
    const inline = projectItems.length <= 3 ? projectItems : projectItems.slice(0, 2)
    const overflow = projectItems.length <= 3 ? [] : projectItems.slice(2)
    return {
      userLegend: userItem,
      inlineProjects: inline,
      overflowProjects: overflow,
    }
  }, [sources, view, legendColorMap, labelBySourceId])

  const toggleFocusSource = (key: string): void => {
    setFocusSource(previous => previous === key ? null : key)
  }
  const focusedOverflowItem = focusSource !== null ? overflowProjects.find(item => item.key === focusSource) ?? null : null
  const hasLegend = Boolean(userLegend) || inlineProjects.length > 0
  const hoveredColor = hovered ? scopeNodeColor(hovered.scope, hovered.sourceId, legendColorMap) : undefined
  const hoveredOrigin = hovered
    ? (hovered.scope === 'project'
      ? `项目 · ${labelBySourceId.get(hovered.sourceId ?? '') ?? (hovered.sourceId ?? '项目').replace(/^--|--$/g, '')}`
      : hovered.type === 'user' ? '个人画像 · 全局记忆' : '全局记忆')
    : ''

  return <section aria-label="关系图" className="dam-wh-graph">
    <div className="dam-wh-toolbar">
      <strong>关系图</strong>
      <span className="dam-wh-note">{view ? `${view.edges.length} 条关联 · 阈值 ${view.thresholds.weak} 分` : '正在计算…'}</span>
      {hasLegend && <div className="dam-wh-graph-legend" aria-label="关系图颜色图例">
        {userLegend && <button
          type="button"
          className="dam-wh-legend-btn"
          aria-pressed={focusSource === 'user'}
          data-dim={focusSource && focusSource !== 'user' ? '1' : undefined}
          title="点击高亮全局记忆节点，再次点击取消"
          onClick={() => toggleFocusSource('user')}
        >
          <i className="dam-wh-scope-dot" style={{ background: userLegend.color }} aria-hidden="true" />
          <span className="dam-wh-legend-label">{userLegend.label}</span>
        </button>}
        {inlineProjects.map(item => <button
          key={item.key}
          type="button"
          className="dam-wh-legend-btn"
          aria-pressed={focusSource === item.key}
          data-dim={focusSource && focusSource !== item.key ? '1' : undefined}
          title={`点击高亮 ${item.label}（${item.count} 条），再次点击取消`}
          onClick={() => toggleFocusSource(item.key)}
        >
          <i className="dam-wh-scope-dot" style={{ background: item.color }} aria-hidden="true" />
          <span className="dam-wh-legend-label">{item.label}</span>
        </button>)}
        {overflowProjects.length > 0 && <div ref={legendMoreRef} className="dam-wh-legend-more-wrap">
          <button
            type="button"
            className="dam-wh-legend-btn"
            aria-label="展开更多项目图例"
            aria-expanded={legendMoreOpen}
            aria-pressed={focusedOverflowItem !== null}
            data-dim={focusSource && !focusedOverflowItem ? '1' : undefined}
            title={focusedOverflowItem ? `已聚焦 ${focusedOverflowItem.label}（${focusedOverflowItem.count} 条），点击切换或取消` : `查看其余 ${overflowProjects.length} 个项目`}
            onClick={() => setLegendMoreOpen(open => !open)}
          >
            {focusedOverflowItem ? <>
              <i className="dam-wh-scope-dot" style={{ background: focusedOverflowItem.color }} aria-hidden="true" />
              <span className="dam-wh-legend-label">{focusedOverflowItem.label}</span>
            </> : <span>+{overflowProjects.length} 个项目</span>}
          </button>
          {legendMoreOpen && <div role="menu" aria-label="更多项目图例" className="dam-wh-legend-popover">
            {overflowProjects.map(item => <button
              key={item.key}
              type="button"
              role="menuitemcheckbox"
              aria-checked={focusSource === item.key}
              className="dam-wh-soft-select-option"
              onClick={() => { toggleFocusSource(item.key); setLegendMoreOpen(false) }}
            >
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 0, flex: 1 }}>
                <i className="dam-wh-scope-dot" style={{ background: item.color }} aria-hidden="true" />
                <span className="dam-wh-soft-select-text">{item.label}</span>
              </span>
              <span className="dam-wh-legend-count">{item.count}</span>
              {focusSource === item.key && <span className="dam-wh-soft-select-check" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3.2 8.4 6.5 11.6 12.8 4.8" /></svg>
              </span>}
            </button>)}
          </div>}
        </div>}
      </div>}
    </div>
    {error && <p role="alert">{error}</p>}
    {view && view.nodes.length === 0 && <p>记忆库里还没有可展示的记忆。</p>}
    {view && view.nodes.length > 0 && <>
      <canvas ref={canvasRef} className="dam-wh-graph-canvas"
        onPointerEnter={() => setPointerInside(true)}
        onPointerDown={event => { event.currentTarget.setPointerCapture?.(event.pointerId); dragRef.current = { x: event.clientX, y: event.clientY, moved: 0 }; pointerRef.current = null; updateHover(null) }}
        onPointerMove={event => {
          const drag = dragRef.current
          if (drag) {
            const dx = event.clientX - drag.x
            const dy = event.clientY - drag.y
            drag.moved += Math.abs(dx) + Math.abs(dy)
            rotationRef.current = { x: Math.max(-1.3, Math.min(1.3, rotationRef.current.x + dy * 0.008)), y: rotationRef.current.y + dx * 0.008 }
            dragRef.current = { x: event.clientX, y: event.clientY, moved: drag.moved }
            return
          }
          setPointerInside(true)
          pointerRef.current = { x: event.clientX, y: event.clientY }
        }}
        onPointerUp={event => {
          const drag = dragRef.current
          dragRef.current = null
          if (drag && drag.moved < 6) {
            const hit = pickAt(event.clientX, event.clientY)
            if (hit) onPick(hit)
          }
        }}
        onPointerLeave={() => { dragRef.current = null; pointerRef.current = null; setPointerInside(false); updateHover(null) }}
        onLostPointerCapture={() => { dragRef.current = null }}
        onPointerCancel={() => { dragRef.current = null; pointerRef.current = null; setPointerInside(false); updateHover(null) }}
      />
      <p className="dam-wh-graph-hint" aria-live="polite" aria-atomic="true">
        {hovered ? <>
          <i className="dam-wh-scope-dot" style={{ background: hoveredColor }} aria-hidden="true" />
          <span className="dam-wh-graph-hint-origin">{hoveredOrigin}</span>
          <span aria-hidden="true">·</span>
          <span className="dam-wh-graph-hint-title">{hovered.title ?? hovered.name}</span>
        </> : '\u00a0'}
      </p>
      <p className="dam-wh-note">拖拽旋转、滚轮缩放、点击节点跳到该条记忆；全局记忆为蓝色，蓝色双圈表示个人画像类别，连线只表示内容关联。各项目使用不同颜色，点击图例可聚焦来源。该视图只读。</p>
    </>}
  </section>
}

/**
 * v1.0.0-rc.3：人物弧光——把记忆按主题成章、章内按时间串成一条线。
 *
 * 与关系图互补：关系图看“此刻谁和谁相关”，弧光看“时间上怎么演变”。
 * 跨用户层与全部项目合成，只读；点击条目跳到该条记忆。
 */
function MemoryArcView({ request, target, onPick, onClose, refresh }: { request: MemoryFace['request']; target: { scope: Scope; sessionId?: string }; onPick: (entry: ArcEntryView) => void; onClose: () => void; refresh: number }): ReactNode {
  const [view, setView] = useState<ArcViewData | null>(null)
  const [error, setError] = useState('')
  const [narrative, setNarrative] = useState<ArcNarrativeView | null>(null)
  const [generating, setGenerating] = useState(false)
  useEffect(() => {
    let alive = true
    setError('')
    void (async () => {
      try {
        const result = await request('arc.view', { ...target }, 'POST') as ArcViewData
        if (alive) { setView(result); setNarrative(result.narrative) }
      } catch (failure) {
        if (alive) setError(message(failure))
      }
    })()
    return () => { alive = false }
  }, [request, target, refresh])
  const when = (at: number): string => at > 0 ? new Date(at).toLocaleDateString('zh-CN') : '时间未知'
  const generateNarrative = async (): Promise<void> => {
    setError('')
    setGenerating(true)
    try {
      const result = await request('arc.generate', { ...target }, 'POST') as { narrative: ArcNarrativeView }
      setNarrative(result.narrative)
    } catch (failure) {
      setError(message(failure))
    } finally {
      setGenerating(false)
    }
  }
  const entryByKey = new Map(view?.chapters.flatMap(chapter => chapter.records.map(entry => [entry.key, entry] as const)) ?? [])
  const renderSections = (sections: ArcOverviewSectionView[], kind: string): ReactNode => sections.map(section => <article key={`${kind}:${section.id}`} className="dam-wh-arc-chapter">
    <h5>{section.title} <span className="dam-wh-badge">{section.count} 条</span></h5>
    <p>{section.summary}</p>
    <div className="dam-wh-toolbar">{section.highlights.map(entry => <button key={entry.key} className="dam-wh-btn" onClick={() => onPick(entry)}>{entry.title}</button>)}</div>
  </article>)
  return <section aria-label="人物弧光" className="dam-wh-arc">
    <div className="dam-wh-toolbar">
      <strong>人物弧光</strong>
      <span className="dam-wh-note">{view ? `汇总已保存的记忆 · ${view.overview.activeTotal} 条当前记忆` : '正在整理…'}</span>
      <button className="dam-wh-btn" onClick={onClose}>返回</button>
    </div>
    {error && <p role="alert">{error}</p>}
    {view?.truncated && <p role="alert">记录过多，只整理了前 {view.total} 条；弧光是只读视图，不影响存储。</p>}
    {view !== null && view.skipped > 0 && <p className="dam-wh-note">有 {view.skipped} 个文件无法解析或读取，已跳过，未当作有效记忆。</p>}
    {view && view.chapters.length === 0 && <p role="status">记忆库里还没有记录。</p>}
    {view && view.overview.activeTotal > 0 && <section aria-label="长期概览" className="dam-wh-arc-overview">
      <div className="dam-wh-toolbar">
        <h3>长期概览</h3>
        <button className="dam-wh-btn" disabled={generating || !view.modelAvailable || view.truncated} title={!view.modelAvailable ? '请先在 DSH 会话中选择可用模型' : undefined} onClick={() => { void generateNarrative() }}>{generating ? '整理中…' : narrative ? '重新整理' : '生成概览'}</button>
      </div>
      <p className="dam-wh-note">手动生成时，会把当前记忆的标题、摘要和记录日期交给最近活跃会话所选模型{view.modelName ? `（${view.modelName}）` : ''}；可能产生模型费用。精确标识会被隐去。概览保存在本机，记忆变化后失效；可点开依据核对，不会写回记忆。</p>
      {!view.modelAvailable && <p className="dam-wh-note">当前没有可用模型；选择模型后重新打开人物弧光即可生成。</p>}
      {narrative?.sections.map((section, index) => <article key={`${section.kind}:${index}`} className="dam-wh-arc-chapter">
        <h5>{section.title}</h5>
        {section.asOf && <p className="dam-wh-note">所引项目记忆最晚更新于 {section.asOf}；此后的状态请核对原始记忆。</p>}
        <p>{section.text}</p>
        <div className="dam-wh-toolbar">{section.sourceKeys.map(key => {
          const entry = entryByKey.get(key)
          return entry ? <button key={key} className="dam-wh-btn" onClick={() => onPick(entry)}>{entry.title}</button> : null
        })}</div>
      </article>)}
    </section>}
    {view && view.overview.activeTotal > 0 && <details className="dam-wh-arc-classified" open={!narrative}>
      <summary>{narrative ? '查看分类记忆' : '分类记忆'}</summary>
      <section aria-label="记忆概览" className="dam-wh-arc-overview">
      <p className="dam-wh-note">汇总各会话已保存的记忆；自动或手动总结产生的新记忆保存后也会出现在这里。要点可点开原始记录核对。</p>
      {view.overview.profile.length > 0 && <>
        <h4>关于你与偏好</h4>
        {renderSections(view.overview.profile, 'profile')}
      </>}
      {view.overview.projects.length > 0 && <>
        <h4>项目进展</h4>
        {renderSections(view.overview.projects, 'project')}
      </>}
      {view.overview.other.length > 0 && <>
        <h4>其他记忆</h4>
        {renderSections(view.overview.other, 'other')}
      </>}
      </section>
    </details>}
    {view && <details className="dam-wh-arc-timeline"><summary>查看时间线与来源</summary>
    {view.sources.length > 0 && <p className="dam-wh-note">来源：{view.sources.map(source => `${source.label} ${source.count}`).join(' · ')}</p>}
    {view.chapters.map(chapter => <section key={chapter.topic} className="dam-wh-arc-chapter" aria-label={`篇章 ${chapter.title}`}>
      <h3>{chapter.title} <span className="dam-wh-badge">{chapter.records.length} 条</span></h3>
      {chapter.note && <p className="dam-wh-note">{chapter.note}</p>}
      <ol className="dam-wh-arc-list">{chapter.records.map(entry => <li key={entry.key}>
        <time dateTime={entry.at > 0 ? new Date(entry.at).toISOString() : undefined}>{when(entry.at)}</time>
        <button className="dam-wh-arc-title" onClick={() => onPick(entry)}>{entry.title}</button>
        <span className="dam-wh-badge" title={entry.originPath ?? entry.origin}>{entry.origin}</span>
        <span className="dam-wh-badge">{statusLabels[entry.status] ?? entry.status}</span>
        {entry.supersededBy && <span className="dam-wh-note">被 {entry.supersededBy} 取代</span>}
        {entry.supersedes && <span className="dam-wh-note">取代了 {entry.supersedes}</span>}
        {entry.description && <p className="dam-wh-desc">{entry.description}</p>}
      </li>)}</ol>
    </section>)}
    <p className="dam-wh-note">时间线按主题成章、章内按时间排序；只读，不会修改或合并任何记忆。</p>
    </details>}
  </section>
}
interface MergeHistoryEntry { id: string; target: string; title: string; at: string; kind: string; sources: string[]; body: string; available: boolean; canUndo: boolean }

export function MemoryPage({ request, t }: MemoryPageProps): ReactNode {
  const scope: Scope = 'user'
  const sessionId = ''
  const [query, setQuery] = useState(''), [status, setStatus] = useState(''), [type, setType] = useState(''), [sourceFilter, setSourceFilter] = useState('')
  const [knownSources, setKnownSources] = useState<SourceSummaryView[]>([])
  const [offset, setOffset] = useState(0), [refresh, setRefresh] = useState(0)
  const [pageSize, setPageSize] = useState(() => pageSizeForHeight(window.innerHeight))
  const pageSizeRef = useRef(pageSize)
  const [displayedOffset, setDisplayedOffset] = useState(0)
  const [renderCount, setRenderCount] = useState(pageSize)
  const rootRef = useRef<HTMLDivElement>(null)
  const shellRef = useRef<HTMLDivElement>(null)
  const viewStageRef = useRef<HTMLDivElement>(null)
  const listCacheRef = useRef(new Map<string, ListResult>())
  const prefetchingRef = useRef(new Map<string, Promise<ListResult>>())
  const [data, setData] = useState<ListResult | null>(null)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState(''), [busy, setBusy] = useState(false), [loading, setLoading] = useState(false)
  const [deleting, setDeleting] = useState<Row | null>(null)
  const [archives, setArchives] = useState<Archive[] | null>(null)
  const [audit, setAudit] = useState<AuditView | null>(null)
  const [mergeRows, setMergeRows] = useState<MergeRow[] | null>(null)
  const [mergePick, setMergePick] = useState<string[]>([])
  const [mergeNote, setMergeNote] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [history, setHistory] = useState<MergeHistoryEntry[] | null>(null)
  const [historyError, setHistoryError] = useState('')
  const historyRef = useRef<HTMLDivElement>(null)
  const historyButtonRef = useRef<HTMLButtonElement>(null)
  const [autoMerge, setAutoMerge] = useState<AutoMergeView | null>(null)
  const [metricsView, setMetricsView] = useState<MetricsView | null>(null)
  const [quality, setQuality] = useState<QualityView | null>(null)
  const [related, setRelated] = useState<{ forName: string; view: RelatedView } | null>(null)
  const [backupNote, setBackupNote] = useState<string | null>(null)
  const [migration, setMigration] = useState<{ legacyFiles: number; targetFiles: number; guidance: string } | null>(null)
  const [backupInfo, setBackupInfo] = useState<{ enabled: boolean; intervalHours: number; keep: number; last: { createdAt: string; files: number } | null } | null>(null)
  const [panel, setPanel] = useState<PanelKind | null>(null)
  const [defaultView, setDefaultView] = useState<LandingView>(savedLandingView)
  const [graphOpen, setGraphOpen] = useState(() => savedLandingView() === 'graph')
  const [draftReturnToGraph, setDraftReturnToGraph] = useState(false)
  const [graphPick, setGraphPick] = useState<GraphPick | null>(null)
  const [arcOpen, setArcOpen] = useState(false)
  const [arcReturnToGraph, setArcReturnToGraph] = useState(false)
  /** v1.0.0-rc.7：JSON 包导入——文件内容、只读预演与冲突策略。 */
  const [transferPlan, setTransferPlan] = useState<{ pkg: unknown; plan: ImportPlanView; bytes: number; records: number } | null>(null)
  const [transferChoice, setTransferChoice] = useState<'skip' | 'fork'>('skip')
  const [transferNote, setTransferNote] = useState('')
  const [dragging, setDragging] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  // v0.12.3：工具栏「总结」浮层——列出最近活跃、有未固化内容的会话。
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [summarySessions, setSummarySessions] = useState<SummarySession[] | null>(null)
  const [summaryDiag, setSummaryDiag] = useState<SummaryDiagnostics | null>(null)
  const [summaryModelState, setSummaryModelState] = useState<SummarizeModelStateView | null>(null)
  const [summaryModelSaving, setSummaryModelSaving] = useState(false)
  const [summaryRunning, setSummaryRunning] = useState<string | null>(null)
  const [summaryNote, setSummaryNote] = useState('')
  /** 过滤条件变化才清空列表；分页和窗口尺寸变化继续显示当前卡片。 */
  const lastListFilterRef = useRef('')
  const titleInputRef = useRef<HTMLInputElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const settingsRef = useRef<HTMLDetailsElement>(null)
  const filterRef = useRef<HTMLDetailsElement>(null)
  const summaryRef = useRef<HTMLDetailsElement>(null)
  const transferInputRef = useRef<HTMLInputElement>(null)
  const drawerRef = useRef<HTMLElement>(null)
  const editorRef = useRef<HTMLElement>(null)
  const transferRef = useRef<HTMLElement>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  /** 面板相对容器右缘的偏移：让面板悬浮在设置菜单左侧，两者并列。 */
  const [drawerRight, setDrawerRight] = useState(404)
  const refreshButtonRef = useRef<HTMLButtonElement>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const editorWasOpenRef = useRef(false)
  const editorFocusPendingRef = useRef(false)
  const returnFocusPendingRef = useRef(false)
  const saveFocusRef = useRef<HTMLElement | null>(null)
  const targetScope = graphPick?.scope ?? scope
  const targetSourceId = graphPick?.sourceId
  const target = useMemo(() => ({ scope: targetScope, ...(targetSourceId ? { sourceId: targetSourceId } : {}) }), [targetScope, targetSourceId])
  const rowTarget = (row: Row): { scope: Scope; sourceId?: string } => ({ scope: row.scope ?? 'user', ...(row.sourceId ? { sourceId: row.sourceId } : {}) })
  const rowKey = (row: Row): string => `${row.sourceId ?? row.scope ?? 'user'}:${row.name}`
  const visibleRecords = graphPick
    ? data?.records.filter(record => rowKey(record) === `${graphPick.sourceId ?? graphPick.scope}:${graphPick.name}`) ?? []
    : data?.records.slice(Math.max(0, displayedOffset - data.offset), Math.max(0, displayedOffset - data.offset) + renderCount) ?? []
  const fadeDrawer = useCallback((): boolean => {
    return spawnFadeOutGhost(drawerRef.current, 'drawer', shellRef.current)
  }, [])
  const fadePopover = useCallback((el: HTMLElement | null, fixed = false): void => {
    spawnFadeOutGhost(el, 'popover', shellRef.current, fixed)
  }, [])
  const closePanel = useCallback((): void => {
    fadeDrawer()
    setPanel(null)
  }, [fadeDrawer])
  const closeHistory = useCallback((): void => {
    fadePopover(historyRef.current, true)
    setHistoryOpen(false)
  }, [fadePopover])
  const closeMerge = useCallback((): void => {
    for (const node of Array.from(viewStageRef.current?.querySelectorAll<HTMLElement>('.dam-wh-merge') ?? [])) {
      fadePopover(node)
    }
    setMergeRows(null)
    setMergePick([])
    setAutoMerge(null)
  }, [fadePopover])
  const closeTransferPlan = useCallback((): void => {
    fadePopover(transferRef.current)
    setTransferPlan(null)
  }, [fadePopover])
  const closeGraphRecord = (returnToGraph: boolean): void => {
    setGraphPick(null)
    setDraft(null)
    setRelated(null)
    setDeleting(null)
    setError('')
    setGraphOpen(returnToGraph)
    if (!returnToGraph) {
      setQuery('')
      setStatus('')
      setType('')
      setOffset(0)
    }
  }
  const cancelDraft = (): void => {
    if (draft?.expectedRevision === null && draftReturnToGraph) {
      setGraphOpen(true)
    } else {
      fadePopover(editorRef.current)
    }
    setDraft(null)
    setRelated(null)
  }
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const measure = (): void => {
      const height = root.getBoundingClientRect().height || window.innerHeight
      const next = pageSizeForHeight(height, pageSizeRef.current)
      const previous = pageSizeRef.current
      if (next === previous) return
      pageSizeRef.current = next
      setPageSize(next)
      setOffset(current => Math.floor(current / previous) * next)
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(root)
    window.addEventListener('resize', measure)
    return () => { observer?.disconnect(); window.removeEventListener('resize', measure) }
  }, [])
  const previousDisplayedOffsetRef = useRef(displayedOffset)
  useEffect(() => {
    if (previousDisplayedOffsetRef.current !== displayedOffset) {
      previousDisplayedOffsetRef.current = displayedOffset
      setRenderCount(pageSize)
      return
    }
    if (pageSize >= renderCount || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      setRenderCount(pageSize)
      return
    }
    const timer = window.setTimeout(() => setRenderCount(pageSize), 180)
    return () => window.clearTimeout(timer)
  }, [pageSize, displayedOffset, renderCount])
  useEffect(() => {
    if (!historyOpen) return
    let alive = true
    setHistory(null); setHistoryError('')
    void request('merge.history', { scope, ...(sessionId ? { sessionId } : {}) }, 'POST').then(result => {
      if (alive) setHistory((result as { entries: MergeHistoryEntry[] }).entries)
    }).catch(failure => { if (alive) setHistoryError(message(failure)) })
    return () => { alive = false }
  }, [historyOpen, scope, sessionId, refresh, request])
  useEffect(() => {
    if (!historyOpen) return
    historyRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const outside = (event: MouseEvent): void => {
      const node = event.target as Node
      if (!historyRef.current?.contains(node) && !historyButtonRef.current?.contains(node)) closeHistory()
    }
    document.addEventListener('mousedown', outside)
    return () => document.removeEventListener('mousedown', outside)
  }, [historyOpen, closeHistory])
  // v0.6.1:质量体检结果按记录名并入列表,每条下面直接显示,不必再翻到底部
  const qualityIssues = new Map((quality?.records ?? []).map(record => [record.name, record.issues]))
  const reload = useCallback(() => { listCacheRef.current.clear(); setRefresh(n => n + 1) }, [])
  /** v0.8.8：打开功能面板时保留设置菜单，并把面板悬浮在菜单左侧（像右键子菜单）。 */
  const openPanel = (next: PanelKind): void => {
    const menu = settingsRef.current?.querySelector('.dam-wh-settings-menu') as HTMLElement | null
    const menuWidth = menu?.getBoundingClientRect().width ?? 300
    setDrawerRight(window.innerWidth < 760 ? 0 : Math.round(menuWidth) + 62)
    setPanel(next)
    if (next === 'archive') void act(async () => { const result = await request('archive.list', target) as { archives: Archive[] }; setArchives(result.archives) }, false)
    else if (next === 'audit') void act(async () => setAudit(await request('audit.events', target) as AuditView), false)
    else if (next === 'metrics') void act(async () => setMetricsView(await request('memory.metrics', target, 'POST') as MetricsView), false)
    else if (next === 'quality') void act(async () => setQuality(await request('quality.report', target, 'POST') as QualityView), false)
    else if (next === 'migration') void act(async () => setMigration(await request('migration.status', {}) as { legacyFiles: number; targetFiles: number; guidance: string }), false)
  }
  /** v0.8.6：设置菜单与展开面板都支持点空白处/Esc 关闭，不再必须点右上角叉。 */
  useEffect(() => {
    const onPointerDown = (event: MouseEvent): void => {
      const node = event.target as Node
      const settings = settingsRef.current
      const inSettings = settings?.contains(node) ?? false
      const inDrawer = drawerRef.current?.contains(node) ?? false
      // 工具栏浮层互斥：点其它按钮或空白处会收起旧浮层。
      // 先收起所有不包含点击目标的 details，避免两个浮层叠在一起。
      for (const menu of Array.from(document.querySelectorAll<HTMLDetailsElement>('details.dam-wh-filter[open]'))) {
        if (menu.contains(node)) continue
        fadePopover(menu.querySelector<HTMLElement>('.dam-wh-filter-menu'))
        menu.removeAttribute('open')
        if (menu === filterRef.current) setFilterOpen(false)
        if (menu === summaryRef.current) setSummaryOpen(false)
      }
      if (inSettings || inDrawer) return
      if (settings?.open) {
        fadePopover(settings.querySelector<HTMLElement>('.dam-wh-settings-menu'))
        settings.removeAttribute('open')
        setSettingsOpen(false)
      }
      if (drawerRef.current) closePanel()
      else setPanel(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => { document.removeEventListener('mousedown', onPointerDown) }
  }, [closePanel, fadePopover])
  /** v0.8.9：Esc 依次收起打开的新建/重复与合并/筛选/搜索/设置/面板。 */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      if (historyOpen) { closeHistory(); historyButtonRef.current?.focus(); return }
      if (draft) cancelDraft()
      if (mergeRows) closeMerge()
      if (status) setStatus('')
      if (type) setType('')
      if (sourceFilter) setSourceFilter('')
      if (searchOpen) setSearchOpen(false)
      if (settingsOpen) {
        fadePopover(settingsRef.current?.querySelector<HTMLElement>('.dam-wh-settings-menu') ?? null)
        settingsRef.current?.removeAttribute('open')
        setSettingsOpen(false)
      }
      if (filterOpen) {
        fadePopover(filterRef.current?.querySelector<HTMLElement>('.dam-wh-filter-menu') ?? null)
        filterRef.current?.removeAttribute('open')
        setFilterOpen(false)
      }
      if (summaryOpen) {
        fadePopover(summaryRef.current?.querySelector<HTMLElement>('.dam-wh-filter-menu') ?? null)
        summaryRef.current?.removeAttribute('open')
        setSummaryOpen(false)
      }
      if (panel) closePanel()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => { document.removeEventListener('keydown', onKeyDown) }
  }, [historyOpen, closeHistory, closePanel, closeMerge, fadePopover, draft, draftReturnToGraph, mergeRows, status, type, sourceFilter, searchOpen, settingsOpen, filterOpen, summaryOpen, panel])
  useEffect(() => {
    if (draft && !editorWasOpenRef.current) editorFocusPendingRef.current = true
    if (!draft && editorWasOpenRef.current) {
      returnFocusPendingRef.current = true
      saveFocusRef.current = null
    }
    editorWasOpenRef.current = !!draft
    if (draft && !busy && editorFocusPendingRef.current) {
      titleInputRef.current?.focus()
      editorFocusPendingRef.current = false
    } else if (draft && !busy && saveFocusRef.current) {
      const previous = saveFocusRef.current
      const destination = previous.isConnected && !previous.hasAttribute('disabled') ? previous : titleInputRef.current
      destination?.focus()
      saveFocusRef.current = null
    }
    if (!draft && !busy && returnFocusPendingRef.current) {
      const previous = returnFocusRef.current
      const destination = previous?.isConnected && !previous.hasAttribute('disabled') ? previous : refreshButtonRef.current
      destination?.focus()
      returnFocusRef.current = null
      returnFocusPendingRef.current = false
    }
  }, [draft, busy])
  const rememberFocus = (): void => {
    const active = document.activeElement
    returnFocusRef.current = active instanceof HTMLElement && active.closest('.dam-wh-root') ? active : null
  }
  useEffect(() => {
    let live = true
    const activeSourceId = graphPick?.sourceId ?? sourceFilter
    const filterKey = JSON.stringify([query, status, type, activeSourceId, graphPick?.name ?? ''])
    const switchedFilter = lastListFilterRef.current !== filterKey
    lastListFilterRef.current = filterKey
    if (switchedFilter) setData(null)
    const prefix = `${filterKey}|${refresh}|`
    const cached = Array.from(listCacheRef.current.entries()).find(([key, result]) => key.startsWith(prefix)
      && result.offset <= offset
      && (offset + pageSize <= result.offset + result.records.length || result.offset + result.records.length >= result.total))?.[1]
    if (cached) {
      setData(cached)
      if (cached.sources) setKnownSources(cached.sources)
      setDisplayedOffset(offset)
      setLoading(false)
      return () => { live = false }
    }
    setLoading(true)
    // 换页时保留上一页，直到新批次到齐；一次读取当前页和相邻页。
    const key = `${prefix}${offset}`
    const pending = prefetchingRef.current.get(key)
    const load = pending ?? request('groups.all', { query, status, type, offset, limit: LIST_BATCH_SIZE, ...(activeSourceId ? { sourceId: activeSourceId } : {}) })
      .then(value => ({ ...(value as ListResult), offset, limit: LIST_BATCH_SIZE }))
    void load.then(result => {
      if (!live) return
      listCacheRef.current.set(key, result)
      if (listCacheRef.current.size > 4) listCacheRef.current.delete(listCacheRef.current.keys().next().value!)
      setData(result)
      if (result.sources) setKnownSources(result.sources)
      setDisplayedOffset(offset)
      setLoading(false)
    }).catch(err => { if (live) { setError(message(err)); setLoading(false) } })
    return () => { live = false }
  }, [request, query, status, type, sourceFilter, offset, pageSize, refresh, graphPick?.sourceId])
  useEffect(() => {
    if (!data || loading || graphPick || displayedOffset !== offset) return
    const end = data.offset + data.records.length
    if (data.records.length < data.limit || end >= data.total || end - (offset + pageSize) >= pageSize) return
    const filterKey = JSON.stringify([query, status, type, sourceFilter, ''])
    const key = `${filterKey}|${refresh}|${end}`
    if (listCacheRef.current.has(key) || prefetchingRef.current.has(key)) return
    const pending = request('groups.all', { query, status, type, offset: end, limit: LIST_BATCH_SIZE, ...(sourceFilter ? { sourceId: sourceFilter } : {}) })
      .then(value => ({ ...(value as ListResult), offset: end, limit: LIST_BATCH_SIZE }))
    prefetchingRef.current.set(key, pending)
    void pending.then(result => {
      listCacheRef.current.set(key, result)
      if (listCacheRef.current.size > 4) listCacheRef.current.delete(listCacheRef.current.keys().next().value!)
    }).catch(() => {}).finally(() => { prefetchingRef.current.delete(key) })
  }, [data, loading, graphPick, displayedOffset, offset, pageSize, query, status, type, sourceFilter, refresh, request])
  useEffect(() => { setArchives(null); setAudit(null); setMergeRows(null); setMergePick([]); setAutoMerge(null); setQuality(null); setDeleting(null) }, [scope, sessionId])
  useEffect(() => {
    let live = true
    void request('backup.status', {}).then(value => { if (live) setBackupInfo(value as { enabled: boolean; intervalHours: number; keep: number; last: { createdAt: string; files: number } | null }) }).catch(() => {})
    return () => { live = false }
  }, [request])
  async function act(action: () => Promise<void>, refreshList = true): Promise<void> {
    setBusy(true); setError('')
    try { await action(); if (refreshList) reload() } catch (err) { setError(message(err)) } finally { setBusy(false) }
  }
  /** v1.0.0-rc.7：导出可跨端导入的 JSON 包（含校验和）。 */
  async function exportPackage(): Promise<void> {
    const pkg = await request('export.package', target, 'POST')
    download(`wh-${scope}-package.json`, JSON.stringify(pkg, null, 2), 'application/json')
    setTransferNote(`已导出 ${scope === 'user' ? '用户层' : '项目层'} JSON 包`)
  }
  /** 读取选择的文件；优先用 File.text()，旧浏览器退回 FileReader。 */
  async function readTransferFile(file: File): Promise<string> {
    if (typeof file.text === 'function') return file.text()
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result ?? ''))
      reader.onerror = () => reject(reader.error ?? new Error('读取文件失败'))
      reader.readAsText(file)
    })
  }
  /** v1.0.0-rc.9：先看体积，过大直接提示拆包；预演展示文件大小与记录数。 */
  async function loadTransferFile(file: File): Promise<void> {
    setTransferPlan(null); setTransferNote('')
    if (file.size > MAX_TRANSFER_BYTES) {
      setTransferNote(`文件 ${formatBytes(file.size)} 超过 ${formatBytes(MAX_TRANSFER_BYTES)} 上限，请拆分包后再导入。`)
      return
    }
    let pkg: unknown
    try { pkg = JSON.parse(await readTransferFile(file)) } catch { setTransferNote('无法读取：文件不是有效的 JSON。请选择面板“导出 JSON 包”生成的文件。'); return }
    if (typeof pkg !== 'object' || pkg === null || !Array.isArray((pkg as { records?: unknown }).records)) {
      setTransferNote('这不是 WH 记忆包：文件里没有 records 列表。请选择面板“导出 JSON 包”生成的文件。')
      return
    }
    try {
      const plan = await request('import.plan', { ...target, package: pkg }, 'POST') as ImportPlanView
      const records = (pkg as { records: unknown[] }).records.length
      setTransferPlan({ pkg, plan, bytes: file.size, records })
      setTransferChoice('skip')
    } catch (err) { setTransferNote(message(err)) }
  }
  async function applyTransfer(): Promise<void> {
    if (!transferPlan) return
    await act(async () => {
      const result = await request('import.apply', { ...target, package: transferPlan.pkg, approvedChecksum: transferPlan.plan.checksum, onConflict: transferChoice }, 'POST') as { created: string[]; updated: string[]; skipped: string[]; conflicts: string[]; forked: string[] }
      setTransferNote(`导入完成：新增 ${result.created.length}、更新 ${result.updated.length}、跳过 ${result.skipped.length}、保留双方 ${result.forked.length}`)
      closeTransferPlan()
    })
  }
  const edit = (row: Row): void => { rememberFocus(); setRelated(null); void act(async () => {
    const source = rowTarget(row)
    const record = await request('memory.read', { ...source, name: row.name }) as Row
    setDraft({ row: { ...record, ...source }, scope: source.scope, sourceId: source.sourceId, expectedRevision: record.revision, body: record.body ?? '' })
    try {
      const view = await request('relatedness.forRecord', { ...source, name: row.name, limit: 5 }, 'POST') as RelatedView
      setRelated({ forName: rowKey(row), view })
    } catch {
      // 相关性只是辅助信息，算不出来不影响编辑。
    }
  }, false) }
  const save = (): void => { if (!draft) return; const current = draft; saveFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; void act(async () => {
    await request('memory.write', { scope: current.scope, ...(current.sourceId ? { sourceId: current.sourceId } : {}), name: current.row.name, title: current.row.title ?? '', description: current.row.description, type: current.row.type, body: current.body, expectedRevision: current.expectedRevision }, 'POST')
    fadePopover(editorRef.current)
    setDraft(null)
  }) }
  const changeDraft = (patch: Partial<Row>): void => setDraft(previous => previous ? { ...previous, row: { ...previous.row, ...patch } } : null)
  // Older hosts may omit features; the current service always exposes all features.
  const features = data?.features ?? MEMORY_FEATURES
  // 总结指定对话是写入来源选择，不影响跨会话记忆库的浏览。
  async function loadSummarySessions(): Promise<void> {
    setSummaryNote('')
    try {
      const result = await request('consolidation.sessions', { limit: 3 }, 'GET') as { sessions: SummarySession[]; diagnostics?: SummaryDiagnostics; modelState?: SummarizeModelStateView }
      setSummarySessions(result.sessions)
      setSummaryDiag(result.diagnostics ?? null)
      if (result.modelState !== undefined) setSummaryModelState(result.modelState)
    } catch (err) {
      setSummarySessions([])
      setSummaryNote(message(err))
    }
  }
  async function updateSummaryModel(rawValue: string): Promise<void> {
    setSummaryModelSaving(true)
    setSummaryNote('')
    try {
      const decoded = rawValue === '' ? null : decodeModelOption(rawValue)
      if (rawValue !== '' && !decoded) throw new Error('模型选项无效，请刷新后重新选择。')
      const next = await request('consolidation.modelSet', decoded ? { provider: decoded.provider, model: decoded.model } : { provider: null, model: null }, 'POST') as SummarizeModelStateView
      setSummaryModelState(next)
      setSummaryNote(next.settingsSelection
        ? `已保存总结模型：${next.settingsSelection.provider} / ${next.settingsSelection.model}`
        : next.configSelection
          ? `已清除面板覆盖，恢复使用插件配置：${next.configSelection.provider} / ${next.configSelection.model}`
          : '已切回跟随当前会话模型。')
      reload()
    } catch (err) {
      setSummaryNote(message(err))
    } finally {
      setSummaryModelSaving(false)
    }
  }
  async function runSummary(id: string): Promise<void> {
    setSummaryRunning(id)
    setSummaryNote('正在总结…')
    try {
      const result = await request('consolidation.run', { sessionId: id }, 'POST') as { ok: boolean; written?: number; reason?: string; model?: string; skipDetail?: SkipBreakdownView }
      const note = result.ok
        ? result.written === 0 ? zeroWriteFeedback(result.reason, result.skipDetail)
          : result.written === undefined ? '总结完成，请在列表里确认是否有新记忆。' : `已写入 ${result.written} 条记忆，可在列表里查看。`
        : result.reason === 'configured-model-unavailable'
          ? `指定的总结模型${result.model ? `（${result.model}）` : ''}当前不可用，已暂停总结以避免误用当前会话模型，请在上方重新选择。`
          : result.reason === 'partial-write-failed' && typeof result.written === 'number'
            ? `部分写入后中断（已写入 ${result.written} 条）；会话已保留，排查存储后可安全重试去重。`
            : (SUMMARY_REASONS[result.reason ?? ''] ?? '没有可写入的内容。')
      await loadSummarySessions()
      setSummaryNote(note)
      reload()
    } catch (err) {
      setSummaryNote(message(err))
    } finally {
      setSummaryRunning(null)
    }
  }
  const renderSummaryMenu = (): ReactNode => {
    if (!features.autoSummarize) return null
    const modelGroups: Array<{ provider: string; providerName: string; models: AvailableModelView[] }> = []
    if (summaryModelState) {
      const byProvider = new Map<string, { provider: string; providerName: string; models: AvailableModelView[] }>()
      for (const item of summaryModelState.availableModels) {
        let group = byProvider.get(item.provider)
        if (!group) {
          group = { provider: item.provider, providerName: item.providerName || item.provider, models: [] }
          byProvider.set(item.provider, group)
          modelGroups.push(group)
        }
        group.models.push(item)
      }
    }
    const settingsInvalid = summaryModelState?.unavailableReason === 'settings-invalid'
    const selectedModelValue = settingsInvalid ? 'settings-invalid' : summaryModelState?.settingsSelection
      ? encodeModelOption(summaryModelState.settingsSelection.provider, summaryModelState.settingsSelection.model)
      : ''
    const selectedMissingFromCatalog = Boolean(
      summaryModelState?.settingsSelection
      && !summaryModelState.availableModels.some(
        item => item.provider === summaryModelState.settingsSelection!.provider && item.id === summaryModelState.settingsSelection!.model,
      ),
    )
    const defaultOptionLabel = summaryModelState?.configSelection
      ? `跟随插件配置（${summaryModelState.configSelection.provider} / ${summaryModelState.configSelection.model}）`
      : '跟随当前会话模型'
    return <details className="dam-wh-filter" ref={summaryRef} onToggle={event => {
      const open = (event.target as HTMLDetailsElement).open
      setSummaryOpen(open)
      if (open) void loadSummarySessions()
    }}>
      <summary className="dam-wh-btn" onClick={() => { if (summaryRef.current?.open) fadePopover(summaryRef.current.querySelector<HTMLElement>('.dam-wh-filter-menu')) }}>总结{summaryRunning ? ' · 进行中' : ''}</summary>
      <div className="dam-wh-filter-menu dam-wh-summary-menu" role="group" aria-label="选择要总结的会话">
        <div className="dam-wh-summary-head">
          <p className="dam-wh-note">选一个最近活跃的会话，立即把尚未摘要的对话整理成记忆。</p>
          <button className="dam-wh-icon-btn" aria-label="刷新总结会话" title="刷新" disabled={summaryRunning !== null || summaryModelSaving} onClick={() => { void loadSummarySessions() }}><RefreshIcon /></button>
        </div>
        {summaryModelState && <div className="dam-wh-summary-model">
          <div className="dam-wh-field-label">
            <span>总结模型</span>
            <SoftSelect
              ariaLabel="总结模型"
              disabled={busy || summaryRunning !== null || summaryModelSaving}
              value={selectedModelValue}
              options={[
                ...(settingsInvalid ? [{ value: 'settings-invalid', label: '设置异常，已暂停总结' }] : []),
                { value: '', label: defaultOptionLabel },
                ...(selectedMissingFromCatalog && summaryModelState.settingsSelection
                  ? [{ value: selectedModelValue, label: `当前不可用：${summaryModelState.settingsSelection.provider} / ${summaryModelState.settingsSelection.model}` }]
                  : []),
                ...modelGroups.flatMap(group => group.models.map(item => ({
                  value: encodeModelOption(item.provider, item.id),
                  label: item.name === item.id ? item.name : `${item.name} (${item.id})`,
                  group: group.providerName,
                }))),
              ]}
              onChange={next => { void updateSummaryModel(next) }}
            />
          </div>
          {settingsInvalid ? (
            <p className="dam-wh-summary-warn" role="alert">{summaryModelState.warning ?? '已暂停总结，请检查 settings.json。'}</p>
          ) : !summaryModelState.effectiveModelAvailable && summaryModelState.effectiveModel ? (
            <p className="dam-wh-summary-warn" role="alert">所选模型（{summaryModelState.effectiveModel.provider} / {summaryModelState.effectiveModel.model}）当前不可用，已暂停总结以避免误用当前会话模型，请重新选择或切回跟随会话。</p>
          ) : summaryModelState.effectiveSource === 'settings' && summaryModelState.effectiveModel ? (
            <p className="dam-wh-note">自动与手动总结均使用此模型（已保存至 settings.json）。</p>
          ) : summaryModelState.effectiveSource === 'config' && summaryModelState.effectiveModel ? (
            <p className="dam-wh-note">当前由插件配置指定：{summaryModelState.effectiveModel.provider} / {summaryModelState.effectiveModel.model}。</p>
          ) : (
            <p className="dam-wh-note">{summaryModelState.availableModels.length > 0 ? '默认跟随当前会话模型；可单独锁定低成本模型。' : '默认跟随当前会话模型（当前宿主未列出可选模型）。'}</p>
          )}
          {!settingsInvalid && summaryModelState.warning && <p className="dam-wh-summary-warn">{summaryModelState.warning}</p>}
        </div>}
        {summarySessions === null && <p role="status">正在读取会话…</p>}
        {summarySessions?.length === 0 && <p role="status">没有可总结的活跃会话。只有在宿主内存里、且包含对话内容的会话才会列出。{summaryDiag && `（内存中 ${summaryDiag.captures} 个会话、${summaryDiag.routes} 个有模型路由、${summaryDiag.agents} 个活跃代理）`}</p>}
        {summarySessions?.map(row => <button key={row.id} className="dam-wh-btn dam-wh-summary-row" title={row.cwd} disabled={busy || summaryRunning !== null} onClick={() => { void runSummary(row.id) }}>
          <span className="dam-wh-summary-cwd">{sessionLabel(row)}</span>
          <span className="dam-wh-summary-meta">{summaryRunning === row.id ? '总结中…' : `${relativeActivity(row.lastActivityAt)} · ${row.lines} 行未固化`}</span>
          {row.lastFailure && <span className="dam-wh-summary-warn">{sessionFailureHint(row.lastFailure)}</span>}
        </button>)}
        {summaryNote && <p className="dam-wh-note" role="status">{summaryNote}</p>}
      </div>
    </details>
  }
  const editor = draft ? (
    <section ref={editorRef} aria-label="记忆编辑器" className="dam-wh-group dam-wh-editor">
    <h2>编辑</h2>
    <label className="dam-wh-editor-field">名称 <input className="dam-wh-input" aria-label="记忆名称" disabled={draft.expectedRevision !== null || busy} value={draft.row.name} maxLength={64} onChange={e => changeDraft({ name: e.target.value })} /></label>
    <label className="dam-wh-editor-field">标题 <input className="dam-wh-input" ref={titleInputRef} aria-label="记忆标题" disabled={busy} value={draft.row.title ?? ''} maxLength={160} onChange={e => changeDraft({ title: e.target.value })} /></label>
    <label className="dam-wh-editor-field">类型 <select className="dam-wh-input" aria-label="记忆类型" disabled={busy} value={draft.row.type} onChange={e => changeDraft({ type: e.target.value })}>{MEMORY_TYPE_OPTIONS.map(t => <option key={t} value={t}>{typeLabels[t] ?? t}</option>)}</select></label>
    <label className="dam-wh-editor-field">摘要 <textarea className="dam-wh-textarea dam-wh-editor-summary" aria-label="记忆摘要" disabled={busy} rows={1} value={draft.row.description} maxLength={500} onChange={e => changeDraft({ description: e.target.value })} onFocus={e => e.currentTarget.classList.add('dam-wh-editor--grow')} onBlur={e => e.currentTarget.classList.remove('dam-wh-editor--grow')} /></label>
    <label className="dam-wh-editor-field">正文 <textarea className="dam-wh-textarea dam-wh-editor-body" aria-label="记忆正文" disabled={busy} rows={1} value={draft.body} maxLength={8000} onChange={e => setDraft({ ...draft, body: e.target.value })} onFocus={e => e.currentTarget.classList.add('dam-wh-editor--grow')} onBlur={e => e.currentTarget.classList.remove('dam-wh-editor--grow')} /></label>
    {related && related.forName === rowKey(draft.row) && <details open aria-label="相关记忆"><summary>相关记忆（只读）</summary>
    <p className="dam-wh-note">按共享词、显式引用、同项目与时间邻近打分；只作参考，不会自动合并或改写。</p>
    {related.view.items.length === 0
    ? <p role="status">没有达到阈值（{related.view.thresholds.weak} 分）的相关记录。</p>
    : <ul>{related.view.items.map(item => <li key={item.scope + ':' + item.name}><SimilarityBar value={item.score / 100} label="相关度" /><span>{item.strength === 'strong' ? '强相关' : '弱相关'} · {item.name}（{item.scope === 'project' ? '项目' : '用户'}）</span></li>)}</ul>}
    </details>}
    <p className="dam-wh-editor-review">保存后立即生效，并会在下一次会话自动使用。</p>
    <div className="dam-wh-toolbar"><button className="dam-wh-btn dam-wh-btn-primary" disabled={busy} onClick={save}>保存</button><button disabled={busy} onClick={cancelDraft}>取消</button></div>
    </section>
  ) : null

  return <div ref={rootRef} className={`dam-wh-root${graphOpen && data && features.graph ? ' dam-wh-root--graph' : ''}`}
    onDragOver={event => { if (event.dataTransfer?.types.includes('Files')) { event.preventDefault(); if (!dragging) setDragging(true) } }}
    onDragLeave={event => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false) }}
    onDrop={event => {
      if (!event.dataTransfer?.files.length) return
      event.preventDefault(); setDragging(false)
      const file = event.dataTransfer.files[0]
      if (file) void loadTransferFile(file)
    }}>
    {dragging && <div className="dam-wh-dropzone" aria-hidden="true">松开以预演导入 JSON 包</div>}
    <div ref={shellRef} className="dam-wh-shell">
    <header className="dam-wh-header"><h1 className="dam-wh-title">{t('title')}</h1>
    <div className="dam-wh-header-actions">
      <label className={searchOpen ? 'dam-wh-search dam-wh-search--open' : 'dam-wh-search'}>
        <input ref={searchInputRef} aria-label="搜索记忆" placeholder="搜索记忆" tabIndex={searchOpen ? 0 : -1} value={query} maxLength={256} onChange={event => { setQuery(event.target.value); setOffset(0) }} onKeyDown={event => { if (event.key === 'Escape') setSearchOpen(false) }} />
      </label>
      <button className="dam-wh-icon-btn" aria-label="搜索" title="搜索" onClick={() => { setSearchOpen(open => { const next = !open; if (next) setTimeout(() => searchInputRef.current?.focus(), 0); return next }) }}><SearchIcon /></button>
      <button ref={refreshButtonRef} className="dam-wh-icon-btn" aria-label="刷新" title="刷新" onClick={reload} disabled={busy}><span key={refresh} className={refresh > 0 ? 'dam-wh-refresh-turn' : undefined}><RefreshIcon /></span></button>
      <details className="dam-wh-settings" ref={settingsRef} onToggle={event => setSettingsOpen((event.target as HTMLDetailsElement).open)}>
        <summary className="dam-wh-icon-btn" aria-label="设置" title="设置" onClick={() => { if (settingsRef.current?.open) { fadePopover(settingsRef.current.querySelector<HTMLElement>('.dam-wh-settings-menu')); if (panel) closePanel() } }}><GearIcon /></summary>
        <div className="dam-wh-settings-menu" role="group" aria-label="设置菜单">
          {features.graph && <button className="dam-wh-btn" title="选择下次打开记忆页时显示的页面" onClick={() => {
            const next = defaultView === 'graph' ? 'list' : 'graph'
            setDefaultView(next)
            try { window.localStorage.setItem(LANDING_VIEW_KEY, next) } catch { /* 本次仍可切换，受限环境下不持久化 */ }
          }}>默认入口：{defaultView === 'graph' ? '关系图' : '完整记忆'}</button>}
          <button className="dam-wh-btn" disabled={busy} onClick={() => openPanel('storage')}>存储</button>
          <button className="dam-wh-btn" disabled={busy} onClick={() => openPanel('archive')}>查看归档</button>
          <button className="dam-wh-btn" disabled={busy} onClick={() => openPanel('audit')}>查看组装审计</button>
          <button className="dam-wh-btn" disabled={busy} onClick={() => openPanel('metrics')}>运行指标</button>
          <button className="dam-wh-btn" disabled={busy} onClick={() => openPanel('quality')}>质量体检</button>
          {features.autoBackup && <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => { const result = await request('backup.now', {}, 'POST') as { files: number }; setBackupNote(`已备份 ${result.files} 个文件`) }, true) }}>立即备份</button>}
          {features.importExport && <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => {
            const result = await request('export.markdown', target) as { files: Array<{ name: string; content: string; sha256: string; bytes: number }> }
            download(`wh-${scope}-memories.md`, result.files.map(f => `# ${f.name}\n\n${f.content}`).join('\n\n---\n\n'), 'text/markdown;charset=utf-8')
          }) }}>导出此范围的 Markdown</button>}
          {features.importExport && <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => {
            const result = await request('export.markdown', target)
            download(`wh-${scope}-manifest.json`, JSON.stringify(result, null, 2), 'application/json')
          }) }}>导出逐文件清单</button>}
          {features.importExport && <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => { await exportPackage() }) }}>导出 JSON 包</button>}
          {features.importExport && <button className="dam-wh-btn" disabled={busy} onClick={() => transferInputRef.current?.click()}>导入 JSON 包</button>}
          <input ref={transferInputRef} className="dam-wh-hidden-file" type="file" accept=".json,application/json" aria-label="导入 JSON 包文件" onChange={event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void loadTransferFile(file) }} />
          {features.migration && <button className="dam-wh-btn" disabled={busy} onClick={() => openPanel('migration')}>迁移检查</button>}
          {backupNote && <span className="dam-wh-note">{backupNote}</span>}
          {backupInfo && <span className="dam-wh-note">自动备份：{backupInfo.enabled ? `每 ${backupInfo.intervalHours} 小时，保留 ${backupInfo.keep} 份` : '未开启'}{backupInfo.last ? `；最近 ${new Date(backupInfo.last.createdAt).toLocaleString()}（${backupInfo.last.files} 个文件）` : '；尚无备份'}</span>}
        </div>
      </details>
    </div></header>
    {transferPlan && <section ref={transferRef} className="dam-wh-transfer" aria-label="导入预览">
      <h2>导入预览</h2>
      <p className="dam-wh-note">文件 {formatBytes(transferPlan.bytes)} · {transferPlan.records} 条记录 · 校验和 {transferPlan.plan.checksum.slice(0, 8)} · 新增 {transferPlan.plan.creates.length} · 更新 {transferPlan.plan.updates.length} · 相同 {transferPlan.plan.skipped.length} · 冲突 {transferPlan.plan.conflicts.length}</p>
      {transferPlan.plan.conflicts.length > 0 && <div className="dam-wh-transfer-conflicts">
        <p>这些本地记录内容不同：{transferPlan.plan.conflicts.join('、')}</p>
        <label><input type="radio" name="dam-wh-transfer-choice" checked={transferChoice === 'skip'} onChange={() => setTransferChoice('skip')} /> 保留本地版本，跳过远端</label>
        <label><input type="radio" name="dam-wh-transfer-choice" checked={transferChoice === 'fork'} onChange={() => setTransferChoice('fork')} /> 两边都留（远端另存为独立版本）</label>
      </div>}
      <div className="dam-wh-toolbar">
        <button className="dam-wh-btn dam-wh-btn-primary" disabled={busy} onClick={() => void applyTransfer()}>应用导入</button>
        <button className="dam-wh-btn" disabled={busy} onClick={closeTransferPlan}>取消</button>
      </div>
    </section>}
    {transferNote && <p role="status" className="dam-wh-note">{transferNote}</p>}
    {mergeNote && <p role="status" className="dam-wh-note">{mergeNote}</p>}
    {error && <div role="alert" className="dam-wh-evidence">{error} {draft && '未保存的草稿仍保留，请不要关闭编辑器。'}</div>}
    {loading && !data && <p role="status">正在读取…</p>}
    <div ref={viewStageRef} className="dam-wh-view-stage">
    {graphPick && <div className="dam-wh-toolbar" aria-label="记忆导航">
      <button className="dam-wh-btn" disabled={busy || !!draft} onClick={() => closeGraphRecord(true)}>返回关系图</button>
      <button className="dam-wh-btn" disabled={busy || !!draft} onClick={() => closeGraphRecord(false)}>返回完整记忆</button>
    </div>}
    {graphOpen && data && features.graph ? <>
      <div className="dam-wh-toolbar dam-wh-toolbar--primary">
        <button className="dam-wh-btn" disabled={busy} onClick={() => { setGraphOpen(false); setQuery(''); setStatus(''); setType(''); setSourceFilter(''); setOffset(0) }}>查看完整记忆</button>
        <button className="dam-wh-btn" disabled={busy || !!graphPick || (draft !== null && draft.expectedRevision !== null) || (data.storage.readOnly && !(draft !== null && draft.expectedRevision === null))} onClick={() => {
          if (draft && draft.expectedRevision === null) { cancelDraft(); return }
          rememberFocus(); setDraftReturnToGraph(true); setGraphOpen(false); setArcOpen(false); setDraft({ row: { name: '', description: '', type: 'reference', status: 'candidate', revision: '', scope: 'user', sourceId: 'user' }, scope: 'user', sourceId: 'user', body: '', expectedRevision: null })
        }}>{draft && draft.expectedRevision === null ? '新增：取消' : '新建'}</button>
        {renderSummaryMenu()}
        {features.graph && <button className="dam-wh-btn" disabled={busy} onClick={() => { setArcReturnToGraph(true); setArcOpen(true); setGraphOpen(false); setDraft(null); setMergeRows(null); setMergePick([]) }}>人物弧光</button>}
      </div>
      <MemoryGraphView request={request} refresh={refresh} sources={data.sources ?? knownSources} onPick={node => { setGraphOpen(false); setData(null); setGraphPick({ scope: node.scope === 'project' ? 'project' : 'user', name: node.name, sourceId: node.sourceId }); setMergeRows(null); setMergePick([]); setMergeNote(''); setSearchOpen(false); setStatus(''); setType(''); setQuery(node.name); setOffset(0); setError('') }} />
      </> : arcOpen ? <MemoryArcView request={request} refresh={refresh} target={target} onPick={entry => {
        setArcOpen(false)
        setData(null)
        setGraphPick({ scope: entry.scope === 'project' ? 'project' : 'user', name: entry.name, sourceId: entry.sourceId })
        setStatus('')
        setType('')
        setQuery(entry.name)
        setOffset(0)
      }} onClose={() => { setArcOpen(false); setGraphOpen(arcReturnToGraph) }} />
      : data && <>
      {data.audit.degraded && <p role="alert">审计已降级，记录可能不完整。请检查存储与锁状态。</p>}
      {data.issues.length > 0 && <p role="alert">有 {data.issues.length} 项文件或存储异常，未将异常内容当作有效记忆。</p>}
      {!graphPick && <div className="dam-wh-toolbar dam-wh-toolbar--primary">
        <button className="dam-wh-btn" disabled={busy || !!draft} onClick={() => { setGraphPick(null); setGraphOpen(true); setArcOpen(false); setQuery(''); setStatus(''); setType(''); setSourceFilter(''); setOffset(0) }}>返回关系图</button>
        <button className="dam-wh-btn" disabled={busy || !!graphPick || (draft !== null && draft.expectedRevision !== null) || (data.storage.readOnly && !(draft !== null && draft.expectedRevision === null))} onClick={() => {
          if (draft && draft.expectedRevision === null) { cancelDraft(); return }
          rememberFocus(); setDraftReturnToGraph(false); setGraphOpen(false); setArcOpen(false); setDraft({ row: { name: '', description: '', type: 'reference', status: 'candidate', revision: '', scope: 'user', sourceId: 'user' }, scope: 'user', sourceId: 'user', body: '', expectedRevision: null })
        }}>{draft && draft.expectedRevision === null ? '新增：取消' : '新建'}</button>
        {renderSummaryMenu()}
        {features.merge && <button className="dam-wh-btn" disabled={busy} onClick={() => {
          if (mergeRows) { closeMerge(); setMergeNote(''); return }
          void act(async () => {
          setMergeNote('')
          const [duplicateView, mergeView, autoView] = await Promise.all([
            request('memory.duplicates', { ...target, threshold: 0.8 }, 'POST') as Promise<DuplicateView>,
            request('memory.mergeSuggest', { ...target, minShared: 2 }, 'POST') as Promise<MergeView>,
            request('merge.autoScan', { ...target }, 'POST') as Promise<AutoMergeView>,
          ])
          setAutoMerge({ auto: autoView?.auto ?? [], ask: autoView?.ask ?? [], entries: autoView?.entries ?? [] })
          const rows: MergeRow[] = [
            ...mergeView.clusters.map((cluster, i) => ({ key: `cluster:${i}`, title: `主题簇：${cluster.sharedTokens.join('、')}`, members: cluster.members.map(member => ({ name: member.name, revision: member.revision, status: member.status, type: member.type })), similarity: cluster.score, name: cluster.suggestedName, type: cluster.suggestedType })),
            ...duplicateView.groups.map((group, i) => ({ key: `dup:${i}`, title: `近重复：${group.members[0]?.name ?? ''}`, members: group.members.map(member => ({ name: member.name, revision: member.revision, status: member.status, type: member.type })), similarity: group.similarity, name: sanitizeTargetName(`${group.members[0]?.name ?? 'memory'}-merged`), type: group.members[0]?.type === 'task' ? 'reference' : (group.members[0]?.type ?? 'reference') })),
          ]
          setMergeRows(rows)
          setMergePick(rows.filter(row => row.similarity >= 0.8).map(row => row.key))
        }, false) }}>{mergeRows ? '重复与合并：收起' : '重复与合并'}</button>}
        <details className="dam-wh-filter" ref={filterRef} onToggle={event => setFilterOpen((event.target as HTMLDetailsElement).open)}><summary className="dam-wh-btn" onClick={() => { if (filterRef.current?.open) fadePopover(filterRef.current.querySelector<HTMLElement>('.dam-wh-filter-menu')) }}>筛选{sourceFilter ? ' · 已启用' : ''}</summary>
          <div className="dam-wh-filter-menu dam-wh-filter-menu--combined">
            {(() => {
              const sources = data.sources ?? knownSources
              const userSource = sources.find(item => item.scope === 'user')
              const projectSources = sources.filter(item => item.scope === 'project')
              const totalSources = sources.reduce((sum, item) => sum + item.count, 0)
              const projectTotal = projectSources.reduce((sum, item) => sum + item.count, 0)
              const isProjectFilter = sourceFilter === 'project' || (sourceFilter !== '' && sourceFilter !== 'user')
              const scopeSelectValue = isProjectFilter ? 'project' : sourceFilter
              return <>
                <div className="dam-wh-field-label">
                  <span>来源</span>
                  <SoftSelect
                    ariaLabel="筛选来源"
                    disabled={busy}
                    value={scopeSelectValue}
                    options={[
                      { value: '', label: sources.length > 0 ? `全部来源（${totalSources}）` : '全部来源' },
                      { value: 'user', label: userSource ? `全局记忆（${userSource.count}）` : '全局记忆' },
                      { value: 'project', label: `全部项目（${projectTotal}）` },
                    ]}
                    onChange={next => { setSourceFilter(next); setOffset(0) }}
                  />
                </div>
                {isProjectFilter && <div className="dam-wh-field-label">
                  <span>项目</span>
                  <SoftSelect
                    ariaLabel="筛选项目"
                    disabled={busy}
                    value={sourceFilter}
                    options={[
                      { value: 'project', label: `全部项目（${projectTotal}）` },
                      ...projectSources.map(item => ({
                        value: item.sourceId,
                        label: `项目 · ${item.label}（${item.count}）`,
                        title: item.path,
                      })),
                    ]}
                    onChange={next => { setSourceFilter(next); setOffset(0) }}
                  />
                </div>}
              </>
            })()}
            {sourceFilter && <button className="dam-wh-btn" disabled={busy} onClick={() => { setSourceFilter(''); setOffset(0) }}>清除筛选</button>}
          </div>
        </details>
        {features.graph && <button className="dam-wh-btn" disabled={busy} onClick={() => { setArcReturnToGraph(false); setArcOpen(true); setGraphOpen(false); setDraft(null); setMergeRows(null); setMergePick([]) }}>人物弧光</button>}
      </div>}
      {mergeRows && !graphPick && <section aria-label="重复与合并" className="dam-wh-merge">
        <h2>重复与合并（{mergeRows.length} 组）</h2>
        {mergeRows.length === 0 && <p>未发现可合并的组。</p>}
        {mergeRows.map(row => <article key={row.key}>
          <label><input type="checkbox" aria-label={`选择合并 ${row.title}`} checked={mergePick.includes(row.key)} disabled={busy} onChange={event => setMergePick(previous => event.target.checked ? [...previous, row.key] : previous.filter(key => key !== row.key))} /> {row.title}</label>
          <SimilarityBar value={row.similarity} />
          <ul>{row.members.map(member => <li key={member.name}>{member.name} · {statusLabels[member.status] ?? member.status}</li>)}</ul>
          <p className="dam-wh-note">合并后名称：{row.name}（{typeLabels[row.type] ?? row.type}）</p>
        </article>)}
        {mergeRows.length > 0 && <button className="dam-wh-btn dam-wh-btn-primary" disabled={busy || mergePick.length === 0} onClick={() => {
          void act(async () => {
            const rows = mergeRows.filter(row => mergePick.includes(row.key))
            let merged = 0
            const skipped: string[] = []
            const failures: string[] = []
            for (const row of rows) {
              try {
                const result = await request('memory.merge', { ...target, name: row.name, type: row.type, members: row.members.map(member => ({ name: member.name, revision: member.revision })), confirm: true }, 'POST') as { merged?: string[]; skipped?: string[] }
                merged += result.merged?.length ?? 0
                if (result.skipped?.length) skipped.push(...result.skipped)
              } catch (error) {
                failures.push(`${row.name}：${message(error)}`)
              }
            }
            setMergeRows(null); setMergePick([])
            setMergeNote(failures.length > 0
              ? `已合并 ${merged} 条来源；${failures.length} 组未完成：${failures.join('；')}`
              : skipped.length > 0
                ? `已合并 ${merged} 条来源；${skipped.length} 条已失效或停用的来源被跳过。`
                : `已合并 ${merged} 条来源。`)
          })
        }}>确认合并（{mergePick.length} 组）</button>}
      </section>}
      {mergeRows && autoMerge && <section aria-label="自动合并" className="dam-wh-merge">
        <h2>自动合并（同主题且相关 ≥60%）</h2>
        <p>同主题且相关性 ≥60% 会自动合并为一条记忆，来源标记为被取代；同主题但相关 &lt;60%，或跨主题但相关 ≥60%，只进入下方待确认，撤销即可恢复。</p>
        {autoMerge.auto.length === 0 && <p>没有达到自动合并条件的记录。</p>}
        {autoMerge.auto.map(plan => <article key={plan.key}>
          <strong>主题：{plan.topic} · {Math.round(plan.score)}%</strong>
          <ul>{plan.members.map(member => <li key={member.name} title={member.name}>{member.title ?? member.name}</li>)}</ul>
          <p className="dam-wh-note">{plan.reasons.join('；')}</p>
          <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => {
            await request('merge.autoApply', { ...target, key: plan.key }, 'POST')
            const next = await request('merge.autoScan', { ...target }, 'POST') as AutoMergeView
            setAutoMerge(next)
          }) }}>立即合并</button>
        </article>)}
        <h2>待确认（只满足一项：同主题或相关 ≥60%）</h2>
        {autoMerge.ask.length === 0 && <p>没有需要确认的合并。</p>}
        {autoMerge.ask.map(plan => <article key={plan.key}>
          <strong>{Math.round(plan.score)}% · 主题：{plan.topic}</strong>
          <ul>{plan.members.map(member => <li key={member.name} title={member.name}>{member.title ?? member.name}</li>)}</ul>
          <p className="dam-wh-note">{plan.reasons.join('；')}</p>
          <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => {
            await request('merge.autoApply', { ...target, key: plan.key }, 'POST')
            const next = await request('merge.autoScan', { ...target }, 'POST') as AutoMergeView
            setAutoMerge(next)
          }) }}>合并这一组</button>
        </article>)}
        <div className="dam-wh-history-heading"><h2>最近自动合并（可撤销）</h2><button ref={historyButtonRef} className="dam-wh-btn" aria-expanded={historyOpen} onClick={() => { if (historyOpen) closeHistory(); else setHistoryOpen(true) }}>查看全部合并</button></div>
        {historyOpen && <div ref={historyRef} role="dialog" aria-label="全部合并记忆" className="dam-wh-history-popup">
          <div className="dam-wh-drawer-head"><h2>全部合并记忆</h2><button className="dam-wh-icon-btn" aria-label="关闭合并记录" onClick={() => { closeHistory(); historyButtonRef.current?.focus() }}>×</button></div>
          <p className="dam-wh-note">当前范围内的自动、手动及历史合并。旧记录可能缺少方式或撤销信息。</p>
          {historyError && <p role="alert">{historyError}</p>}
          {!history && !historyError && <p role="status">正在加载…</p>}
          {history?.length === 0 && <p>还没有合并记录。</p>}
          {history?.map(entry => <article key={entry.id}>
            <strong>{entry.title}</strong>
            <p className="dam-wh-note">{entry.at ? new Date(entry.at).toLocaleString() : '时间未知'} · {entry.kind === 'automatic' ? '自动合并' : '手动 / 历史合并'} · 来源：{entry.sources.join('、')}</p>
            {entry.available ? <details><summary>查看合并内容</summary><pre className="dam-wh-history-body">{entry.body}</pre></details> : <p>合并目标已归档或不存在。</p>}
            {entry.canUndo && <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => {
              await request('merge.undo', { id: entry.id }, 'POST')
              setAutoMerge(await request('merge.autoScan', { ...target }, 'POST') as AutoMergeView)
            }) }}>撤销这次合并</button>}
          </article>)}
        </div>}
        {autoMerge.entries.length === 0 && <p>还没有自动合并记录。</p>}
        {[...autoMerge.entries].sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || b.id.localeCompare(a.id)).slice(0, 3).map(entry => <article key={entry.id}>
          <strong>{entry.target}</strong>
          <p className="dam-wh-note">{new Date(entry.at).toLocaleString()} · 主题：{entry.topic} · {Math.round(entry.score)}% · 来源：{entry.sources.join('、')}</p>
          <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => {
            await request('merge.undo', { id: entry.id }, 'POST')
            const next = await request('merge.autoScan', { ...target }, 'POST') as AutoMergeView
            setAutoMerge(next)
          }) }}>撤销这次合并</button>
        </article>)}
      </section>}
      {editor && draft && draft.expectedRevision === null && editor}
      {!visibleRecords.length && <p role="status">{graphPick ? '此记忆当前未出现在记忆库中。' : '记忆库或当前筛选条件下没有记忆。'}</p>}
      {(() => {
        const projectColors = buildProjectColorMap(data.sources ?? knownSources, visibleRecords)
        return <div className="dam-wh-groups">{visibleRecords.map((row, index) => <article className={`dam-wh-group${!graphPick && index >= pageSize ? ' dam-wh-group--leaving' : ''}`} data-scope={row.scope ?? 'user'} data-project-color={row.scope === 'project' ? String(projectColorIndex(row.sourceId, projectColors)) : undefined} key={rowKey(row)}>
        <div style={{ padding: 14 }}>
          <h2 style={{ margin: '0 0 6px', fontSize: 15 }}>{row.title || row.name}</h2><p className="dam-wh-desc">{row.description}</p>
          <p className="dam-wh-card-meta">
            {row.scope === 'project'
              ? <span className="dam-wh-badge dam-wh-badge--scope-project" title={row.originPath ?? row.origin ?? row.sourceId}>项目 · {row.origin || row.sourceId || '未命名项目'}</span>
              : <span className="dam-wh-badge dam-wh-badge--scope-user">全局记忆</span>}
            <span className="dam-wh-badge dam-wh-badge--cand">{statusLabels[row.status] ?? row.status}</span>
            {row.topic && <span className="dam-wh-badge">主题：{row.topic}</span>}
            {row.pinned && <span>置顶</span>}
            {row.supersededBy && <span>被 {row.supersededBy} 取代</span>}
            {row.supersedes && <span>取代了 {row.supersedes}</span>}
          </p>
          {row.scope !== 'project' && qualityIssues.get(row.name) && <ul className="dam-wh-note" aria-label={`${row.name} 的质量提示`}>{qualityIssues.get(row.name)!.map(item => <li key={item.code}>{item.severity === 'warn' ? '警告' : '提示'}：{item.message} {item.hint}</li>)}</ul>}
          <div className="dam-wh-toolbar">
            <button className="dam-wh-btn" disabled={busy || (!!draft && rowKey(draft.row) !== rowKey(row))} onClick={() => { if (draft && rowKey(draft.row) === rowKey(row)) cancelDraft(); else edit(row) }}>{draft && rowKey(draft.row) === rowKey(row) ? '查看 / 编辑：取消' : '查看 / 编辑'}</button>
            <button className="dam-wh-btn" disabled={busy || data.storage.readOnly} onClick={() => { void act(async () => { await request('memory.patch', { ...rowTarget(row), name: row.name, expectedRevision: row.revision, pinned: !row.pinned }, 'POST') }) }}>{row.pinned ? '取消置顶' : '置顶'}</button>
            {deleting && rowKey(deleting) === rowKey(row) ? <>
              <span className="dam-wh-note">确认归档？内容可恢复。</span>
              <button className="dam-wh-btn" disabled={busy} onClick={() => { const pending = deleting; void act(async () => { await request('memory.delete', { ...rowTarget(pending), name: pending.name, expectedRevision: pending.revision }, 'POST'); setDeleting(null) }) }}>确认归档</button>
              <button className="dam-wh-btn" disabled={busy} onClick={() => setDeleting(null)}>取消</button>
            </> : <button className="dam-wh-btn" disabled={busy || data.storage.readOnly} onClick={() => setDeleting(row)}>移至归档</button>}
          </div>
          {editor && draft && draft.expectedRevision !== null && rowKey(draft.row) === rowKey(row) && editor}
        </div></article>)}</div>
      })()}
      {editor && draft && draft.expectedRevision !== null && !data.records.some(record => rowKey(record) === rowKey(draft!.row)) && <>{editor}</>}
      {!graphPick && <div className="dam-wh-toolbar"><button disabled={busy || loading || offset === 0} onClick={() => setOffset(n => Math.max(0, n - pageSize))}>上一页</button><span>第 {Math.floor(offset / pageSize) + 1} 页 / 共 {Math.max(1, Math.ceil(data.total / pageSize))} 页</span><button disabled={busy || loading || offset + pageSize >= data.total} onClick={() => setOffset(n => n + pageSize)}>下一页</button>{loading && <span className="dam-wh-note" role="status">正在载入下一组…</span>}</div>}
    </>}
    </div>
    {panel && <aside ref={drawerRef} className="dam-wh-drawer" role="dialog" aria-label={panelLabels[panel]} style={{ right: drawerRight }}>
      <div className="dam-wh-drawer-head"><h2>{panelLabels[panel]}</h2><button className="dam-wh-icon-btn" aria-label="关闭面板" title="关闭" onClick={closePanel}>×</button></div>
      <div key={panel} className="dam-wh-drawer-body">
        {panel === 'storage' && data && <>
          <p>目录：<code>{data.storage.root}</code></p>
          <p>来源：{data.storage.rootSource ?? '插件配置'}；格式：{data.storage.formatVersion ?? '尚未初始化'}；{data.storage.readOnly ? `只读：${data.storage.reason}` : '可写'}</p>
          <p>当前范围最近快照：{data.storage.lastBackup ?? '尚无'}。索引预算：{data.maxBytes} UTF-8 字节。</p>
          <p>审计保留：{data.audit.retentionDays} 天 / {data.audit.maxBytes} 字节；待写：{data.audit.pending}；本进程丢失：{data.audit.dropped}。</p>
          <p>宿主调度：{data.schedule?.available ? '已连接（任务提醒走原生“自动化任务”）' : '不可用：memory_remind 会明确报错'}。</p>
          <p>会话总结（手动与自动）：{data.consolidation?.enabled ? `自动已开启，${idleCadenceLabel(data.consolidation.idleMinutes)}${data.consolidation.runs > 0 ? `；最近一次 ${data.consolidation.lastAt ? new Date(data.consolidation.lastAt).toLocaleString() : '—'}${triggerLabel(data.consolidation.lastTrigger) ? `（${triggerLabel(data.consolidation.lastTrigger)}）` : ''}：${consolidationOutcomeLabel(data.consolidation.lastOutcome, data.consolidation.lastReason)}，写入 ${data.consolidation.lastCreated + data.consolidation.lastUpdated + (data.consolidation.lastSuperseded ?? 0)} 条候选，跳过 ${data.consolidation.lastSkipped} 条${data.consolidation.lastMaxTokens ? `，上限 ${data.consolidation.lastMaxTokens}` : ''}（累计写入 ${data.consolidation.totals?.written ?? 0}）` : ''}。` : '自动未开启（config `autoSummarize`）。'}</p>
          {data.consolidation?.modelStrategy && <p>总结模型：{summarizeModelStrategyLabel(data.consolidation.modelStrategy)}。</p>}
          {data.consolidation?.recentRuns && data.consolidation.recentRuns.length > 0 && <details className="dam-wh-consolidation-runs"><summary>最近总结运行记录（{data.consolidation.recentRuns.length} 条）</summary>
            <p className="dam-wh-note">仅本地保存摘要计数，不含对话原文；自动保留 {data.consolidation.retentionDays ?? 30} 天、最多 50 条。</p>
            <ul>{data.consolidation.recentRuns.map((item, idx) => <li key={`${item.at}:${idx}`}>
              {new Date(item.at).toLocaleString()}{triggerLabel(item.trigger) ? ` · ${triggerLabel(item.trigger)}` : ''} · {consolidationOutcomeLabel(item.outcome, item.reason)} · 写入 {item.created + item.updated + item.superseded} / 跳过 {item.skipped}{item.maxTokens ? ` · 上限 ${item.maxTokens}` : ''}
            </li>)}</ul>
          </details>}
          {backupInfo && <p>自动备份：{backupInfo.enabled ? `每 ${backupInfo.intervalHours} 小时，保留 ${backupInfo.keep} 份` : '未开启'}{backupInfo.last ? `；最近 ${new Date(backupInfo.last.createdAt).toLocaleString()}（${backupInfo.last.files} 个文件）` : '；尚无备份'}</p>}
          <div className="dam-wh-toolbar"><button className="dam-wh-btn" disabled={busy || !features.autoBackup} onClick={() => { void act(async () => { const result = await request('backup.now', {}, 'POST') as { files: number }; setBackupNote(`已备份 ${result.files} 个文件`) }) }}>立即备份</button>{backupNote && <span className="dam-wh-note">{backupNote}</span>}</div>
        </>}
        {panel === 'archive' && <section aria-label="归档记录"><p>归档仍保留正文；恢复不会覆盖同名新记录。</p>{archives === null && <p role="status">正在读取…</p>}{archives?.length === 0 && <p>暂无归档。</p>}{archives?.map(item => <p key={item.id}>{item.name} · {item.deletedAt} <button className="dam-wh-btn" disabled={busy} onClick={() => { void act(async () => { await request('archive.restore', { ...target, id: item.id, expectedHash: item.hash }, 'POST'); setArchives(null) }) }}>恢复</button></p>)}</section>}
        {panel === 'audit' && <section aria-label="组装审计">
          <p>选择会话后查看该项目最近 50 次组装尝试；名称列表只显示当前范围。字节数是当次完整片段的总量，不是 token 数。</p>
          {audit === null && <p role="status">正在读取…</p>}
          {audit?.status.degraded && <p role="alert">审计不完整，本进程已丢失 {audit.status.dropped} 条。</p>}
          {audit?.entries.length === 0 && <p>当前没有可显示的记录。</p>}
          {audit?.entries.map((event, i) => <article key={i}><p>{event.timestamp} · {event.bytes} / {event.budget} 字节</p><p>已选：{event.records.map(r => r.name).join('、') || '无'}</p><p>未选：{event.excluded.map(r => `${r.id.slice(r.id.lastIndexOf(':') + 1)}（${exclusionLabels[r.reason] ?? r.reason}）`).join('、') || '无'}{event.detailsTruncated && '；详细名单因长度限制未全部记录'}</p></article>)}
        </section>}
        {panel === 'metrics' && <section aria-label="运行指标">
          {metricsView === null ? <p role="status">正在读取…</p> : <>
            <p>写入 {metricsView.metrics.writes} 次，平均 {metricsView.metrics.avgWriteMs} ms，最长 {metricsView.metrics.maxWriteMs} ms；错误 {metricsView.metrics.writeErrors}（锁超时 {metricsView.metrics.lockTimeouts}、忙 {metricsView.metrics.busyErrors}）；恢复 {metricsView.metrics.recoveries} 次，备份 {metricsView.metrics.backups} 次。</p>
            <p>审计：{metricsView.audit.degraded ? '已降级' : '正常'}（丢弃 {metricsView.audit.dropped}、队列 {metricsView.audit.pending}）；存储：{metricsView.storage.readOnly ? '只读' : '可写'}，格式版本 {metricsView.storage.formatVersion ?? '未知'}。</p>
          </>}
        </section>}
        {panel === 'quality' && <section aria-label="记忆质量体检">
          {quality === null ? <p role="status">正在读取…</p> : <>
            <p>扫描 {quality.scanned} 条，{quality.flagged} 条有提示。只读提示，不会改写任何记忆；优先处理“警告”项。</p>
            <p>阈值：描述 ≤240 字符、正文 ≥40 字符、超过 180 天未更新的记录视为过期。</p>
            {quality.index && <p>索引占用 {quality.index.bytes} / {quality.index.budget} 字节{quality.index.bytes > quality.index.budget ? '（超出预算，注入会被截断）' : ''}{quality.index.excluded.length > 0 ? `，${quality.index.excluded.length} 条被排除` : ''}。保留顺序：pinned → 重要度×时效 → 名称；预算不足时先丢尾部。</p>}
            {quality.index && quality.index.excluded.length > 0 && <details><summary>查看被索引排除的记录</summary><ul>{quality.index.excluded.map(entry => <li key={entry.id}>{entry.id} · {entry.reason}</li>)}</ul><p>被排除的记录仍完整保存在磁盘上，只是不进入索引；归档、修正或提升重要度后可重新纳入。</p></details>}
            {quality.duplicates && <p>近重复 {quality.duplicates.groups} 组（阈值 {Math.round(quality.duplicates.threshold * 100)}%）：用“重复与合并”逐组查看，再归档或改写；流程不会自动合并。</p>}
            {quality.flagged === 0 && <p>未发现需要处理的提示。</p>}
            {quality.records.length > 0 && <p>各条的提示已显示在对应记录下面（“警告”优先处理）。</p>}
          </>}
        </section>}
        {panel === 'migration' && <section aria-label="迁移检查">
          {migration === null ? <p role="status">正在读取…</p> : <p role="status">旧库 {migration.legacyFiles} 条，当前 {migration.targetFiles} 条。{migration.guidance}</p>}
        </section>}
      </div>
    </aside>}
  </div></div>
}
