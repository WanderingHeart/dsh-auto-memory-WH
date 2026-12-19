// @vitest-environment happy-dom
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryPage, type MemoryPageProps } from '../src/client/ManagementPage.tsx'
import { PANEL_CSS } from '../src/client/index.ts'
import { en, zh } from '../src/client/locales.ts'
import { fitGraphZoom, projectPoint, relaxGraph, rotatePoint, seedGraph } from '../src/client/graph.ts'
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
let container: HTMLDivElement, root: Root
const record = { name: 'alpha', title: 'Alpha', description: 'synthetic', body: '<script>unsafe()</script>', type: 'reference', status: 'candidate', revision: 'a'.repeat(64) }
const listing = { records: [record], total: 1, issues: [], maxBytes: 4096, storage: { root: 'synthetic', formatVersion: 1, readOnly: false, lastBackup: null }, audit: { degraded: false, dropped: 0, pending: 0, maxBytes: 1048576, retentionDays: 7 }, consolidation: { enabled: true, idleMinutes: 60, runs: 3, lastAt: 1794000000000, lastOutcome: 'written', lastCreated: 2, lastUpdated: 0, lastSkipped: 1, totals: { written: 7, skipped: 4 } } }
beforeEach(() => { window.localStorage.removeItem('dsh-auto-memory-wh:landing-view'); vi.stubGlobal('innerHeight', 1440); container = document.createElement('div'); document.body.append(container); root = createRoot(container) })
afterEach(async () => { await act(async () => root.unmount()); container.remove(); window.localStorage.removeItem('dsh-auto-memory-wh:landing-view'); vi.restoreAllMocks(); vi.unstubAllGlobals() })
async function setup(failure?: string, mergeSkipped: string[] = [], dictionary: typeof zh | typeof en = zh, startOnGraph = false) {
  const request = vi.fn(async (name: string, _data: unknown, _method?: string): Promise<unknown> => {
    if (name === 'sessions.active') return { sessions: [{ id: 's1', cwd: 'synthetic-project' }] }
    if (name === 'groups.all') {
      const { offset = 0, limit = 25 } = _data as { offset?: number; limit?: number }
      return { ...listing, records: listing.records.slice(offset, offset + limit), offset, limit }
    }
    if (name === 'memory.read') return record
    if (name === 'archive.list') return { archives: [{ id: 'archive-1', name: 'old', hash: 'b'.repeat(64), deletedAt: 'synthetic' }] }
    if (name === 'audit.events') return { status: { degraded: false, dropped: 0 }, entries: [{ timestamp: 'synthetic-time', bytes: 478, budget: 4096, records: [{ name: 'alpha' }], excluded: [] }] }
    if (name === 'memory.duplicates') return { scanned: 2, threshold: 0.8, groups: [{ similarity: 0.9, members: [record, { ...record, name: 'beta', title: 'Beta' }] }] }
    if (name === 'merge.autoScan') return {
      auto: [],
      ask: [{
        key: 'ask-1', topic: '考研', score: 16, reasons: ['同主题 +5'],
        members: [
          { name: 'reference-kaoyan-plan', title: '考研一年阶段计划', description: '', body: '', type: 'reference' },
          { name: 'topic-merged-mw96pe31', title: '合并：考研目标：华中科技大学', description: '', body: '', type: 'reference' },
        ],
      }],
      entries: [],
    }
    if (name === 'memory.mergeSuggest') return { scanned: 2, clusters: [{ sharedTokens: ['typescript'], suggestedName: 'typescript-merged', suggestedType: 'reference', score: 1, members: [{ name: 'alpha', description: 'synthetic', type: 'reference', status: 'candidate', revision: 'a'.repeat(64), updatedMs: 1 }, { name: 'beta', description: 'synthetic two', type: 'reference', status: 'candidate', revision: 'b'.repeat(64), updatedMs: 2 }] }] }
    if (name === 'memory.metrics') return { metrics: { writes: 3, writeErrors: 1, lockTimeouts: 1, busyErrors: 0, avgWriteMs: 20, maxWriteMs: 60, recoveries: 0, backups: 1, startedAt: 1 }, audit: { degraded: false, dropped: 0, pending: 0 }, storage: { root: '/synthetic', readOnly: false, formatVersion: 1 } }
    if (name === 'quality.report') return { scanned: 3, flagged: 2, byCode: { 'name-generic': 2, 'body-short': 1 }, thresholds: { descriptionMax: 240, bodyMin: 40, staleDays: 180, sectionsMax: 4 }, index: { bytes: 5000, budget: 4096, excluded: [{ id: 'memo', reason: 'budget' }] }, duplicates: { groups: 1, threshold: 0.8 }, records: [{ name: 'alpha', scope: 'user', type: 'reference', status: 'verified', issues: [{ code: 'name-generic', severity: 'warn', message: '名称过于通用，难以检索。', hint: '用主题化 kebab-case 名称。' }, { code: 'body-short', severity: 'info', message: '正文 20 字符，可能缺少原因或边界。', hint: '正文写结论、原因与边界。' }] }] }
    if (name === 'relatedness.forRecord') return { target: { name: 'alpha', scope: 'user' }, items: [{ name: 'beta', scope: 'user', score: 72, strength: 'strong', reasons: ['记录之间显式引用 +40', '标题/名称共享关键词 +17'] }], thresholds: { weak: 30, strong: 60 } }
    if (name === 'relatedness.graphAll') return { nodes: [{ name: 'alpha', title: 'Alpha', type: 'reference', scope: 'user', degree: 1 }, { name: 'beta', title: 'Beta', type: 'reference', scope: 'user', degree: 1 }], edges: [{ from: 'alpha', to: 'beta', score: 80 }], thresholds: { weak: 30, strong: 60 } }
    if (name === 'arc.view') return {
      narrative: null, modelAvailable: true, modelName: 'synthetic-model',
      overview: { activeTotal: 3, projects: [{ id: 'source:demo', title: 'demo', count: 1, summary: 'synthetic loose。', highlights: [] }], profile: [
        { id: 'topic:考研', title: '考研', count: 2, summary: '决定考华科；基础阶段。', highlights: [
          { key: 'user:kaoyan-start', name: 'kaoyan-start', title: '考研启动', description: '决定考华科', type: 'user', scope: 'user', origin: '个人', status: 'verified', at: 1793000000000 },
          { key: 'user:kaoyan-plan', name: 'kaoyan-plan', title: '复习计划', description: '基础阶段', type: 'user', scope: 'user', origin: '个人', status: 'candidate', at: 1794000000000 },
        ] },
      ], other: [] },
      chapters: [
        { topic: '考研', title: '考研', note: '升学目标', records: [
          { key: 'user:kaoyan-start', name: 'kaoyan-start', title: '考研启动', description: '决定考华科', type: 'user', scope: 'user', origin: '个人', status: 'verified', at: 1793000000000, supersedes: 'kaoyan-old' },
          { key: 'user:kaoyan-plan', name: 'kaoyan-plan', title: '复习计划', description: '基础阶段', type: 'user', scope: 'user', origin: '个人', status: 'candidate', at: 1794000000000 },
        ] },
        { topic: '未归类', title: '未归类', note: '尚未归类', records: [
          { key: 'project:loose', name: 'loose-note', description: 'synthetic loose', type: 'reference', scope: 'project', origin: 'demo', originPath: 'C:\\work\\demo', status: 'legacy', at: 0 },
        ] },
      ],
      total: 3, sources: [{ scope: 'user', slug: '_user', label: '个人', count: 2 }], skipped: 0, truncated: false, generatedMs: 1,
    }
    if (name === 'arc.generate') return { narrative: { fingerprint: 'synthetic', generatedMs: 2, sections: [
      { kind: 'about', title: '学习目标', text: '目前计划考华中科技大学。', sourceKeys: ['user:kaoyan-start'] },
    ] } }
    if (name === 'backup.status') return { enabled: true, intervalHours: 24, keep: 5, last: { createdAt: '2026-11-06T00:00:00.000Z', files: 9 } }
    if (name === 'export.markdown') return { format: 'wh-markdown-export', version: 1, scope: 'user', files: [{name:'alpha.md',content:'synthetic',bytes:9,sha256:'synthetic-hash'}] }
    if (name === 'export.package') return { format: 'wh-memory-export', version: 1, scope: 'user', checksum: 'abc123def456', records: [] }
    if (name === 'import.plan') return { checksum: 'abc123def456', creates: ['new-one'], updates: [], skipped: [], conflicts: ['alpha'] }
    if (name === 'import.apply') return { created: ['new-one'], updated: [], skipped: [], conflicts: [], forked: ['alpha-shared-123456'] }
    if (name === 'memory.merge') return { ok: true, target: 'merged', merged: ['alpha'], skipped: mergeSkipped }
    if (name === 'memory.write' && failure) throw new Error(failure)
    return { ok: true }
  })
  const props = { request, t: (key: keyof typeof zh) => dictionary[key], projectSessions: () => [{ id: 's1', cwd: 'synthetic-project' }] } as unknown as MemoryPageProps
  await act(async () => root.render(<MemoryPage {...props} />))
  if (!startOnGraph && container.querySelector('[aria-label="关系图"]')) await click('查看完整记忆')
  return request
}
function button(text: string): HTMLButtonElement { const el = Array.from(container.querySelectorAll('button')).find(b => b.textContent === text || b.getAttribute('aria-label') === text); if (!el) throw new Error('Button missing: ' + text); return el }
async function click(text: string) { await act(async () => button(text).click()) }
async function dropFile(file: File) {
  const root = container.querySelector('.dam-wh-root') as HTMLElement
  const event = new Event('drop', { bubbles: true, cancelable: true })
  Object.defineProperty(event, 'dataTransfer', { value: { files: [file], types: ['Files'] } })
  await act(async () => { root.dispatchEvent(event) })
}
async function field(label: string, value: string) {
  const el = container.querySelector(`[aria-label="${label}"]`) as HTMLElement
  if (el.getAttribute('role') === 'combobox') {
    await act(async () => { (el as HTMLButtonElement).click() })
    const list = container.querySelector(`[role="listbox"][aria-label="${label}"]`) as HTMLElement
    const option = Array.from(list.querySelectorAll<HTMLButtonElement>('[role="option"]')).find(item => item.dataset.value === value)
    if (!option) throw new Error(`Option missing for ${label}: ${value}`)
    await act(async () => { option.click() })
    return
  }
  const prototype = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  await act(async () => { Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(el, value); el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true })) })
}
describe('actual React management interactions', () => {
  it.each([[zh, '记忆库'], [en, 'Memory Library']] as const)('renders the localized heading %#', async (dictionary, title) => {
    await setup(undefined, [], dictionary)
    expect(container.querySelector('h1')?.textContent).toBe(title)
  })
  it('moves keyboard focus into the editor and restores it after discarding', async () => {
    await setup()
    const open = button('查看 / 编辑')
    open.focus()
    await click('查看 / 编辑')
    expect(document.activeElement).toBe(container.querySelector('[aria-label="记忆标题"]'))
    await click('取消')
    expect(document.activeElement).toBe(open)
    const create = button('新建')
    create.focus()
    await click('新建')
    expect(document.activeElement).toBe(container.querySelector('[aria-label="记忆标题"]'))
    await click('取消')
    expect(document.activeElement).toBe(create)
  })
  it('shows the supersede chain and keeps only save/cancel in the editor', async () => {
    const original = listing.records
    listing.records = [{ ...record, status: 'verified', supersededBy: 'alpha-new', supersedes: 'alpha-old' }] as unknown as typeof listing.records
    try {
      await setup()
      expect(container.textContent).toContain('被 alpha-new 取代')
      expect(container.textContent).toContain('取代了 alpha-old')
      await click('查看 / 编辑')
      const editor = container.querySelector('[aria-label="记忆编辑器"]') as HTMLElement
      const labels = Array.from(editor.querySelectorAll('.dam-wh-toolbar button')).map(item => item.textContent)
      expect(labels).toEqual(['保存', '取消'])
    } finally {
      listing.records = original
    }
  })
  it('keeps refresh and settings as icon buttons with a compact menu', async () => {
    await setup()
    const refresh = button('刷新')
    expect(refresh.getAttribute('title')).toBe('刷新')
    expect(refresh.textContent).toBe('')
    const settings = container.querySelector('summary[aria-label="设置"]')
    expect(settings).not.toBeNull()
    const menu = settings!.closest('details')!
    expect(menu.textContent).toContain('质量体检')
    expect(menu.textContent).toContain('查看归档')
    expect(menu.textContent).toContain('导出逐文件清单')
  })
  it('merges duplicate and topic groups in one click without a second confirmation', async () => {
    const request = await setup()
    await click('重复与合并')
    const section = container.querySelector('[aria-label="重复与合并"]')
    expect(section).not.toBeNull()
    expect(section!.textContent).not.toContain('已默认勾选')
    expect(section!.querySelector('[aria-label="相似度 90%"]')).not.toBeNull()
    expect(section!.textContent).toContain('typescript-merged')
    expect(section!.textContent).toContain('alpha-merged')
    expect(request).toHaveBeenCalledWith('memory.duplicates', expect.objectContaining({ scope: 'user', threshold: 0.8 }), 'POST')
    expect(request).toHaveBeenCalledWith('memory.mergeSuggest', expect.objectContaining({ scope: 'user', minShared: 2 }), 'POST')
    const confirm = vi.fn(() => { throw new Error('unexpected confirmation dialog') })
    vi.stubGlobal('confirm', confirm)
    await click('确认合并（2 组）')
    expect(confirm).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledWith('memory.merge', expect.objectContaining({ name: 'typescript-merged', confirm: true }), 'POST')
    expect(request).toHaveBeenCalledWith('memory.merge', expect.objectContaining({ name: 'alpha-merged', confirm: true }), 'POST')
    expect(container.querySelector('[aria-label="重复与合并"]')).toBeNull()
    expect(container.textContent).toContain('已合并 2 条来源。')
  })
  it('reports skipped stale members after merging', async () => {
    await setup(undefined, ['ts-build'])
    await click('重复与合并')
    vi.stubGlobal('confirm', vi.fn(() => { throw new Error('unexpected confirmation dialog') }))
    await click('确认合并（2 组）')
    expect(container.querySelector('[aria-label="重复与合并"]')).toBeNull()
    expect(container.textContent).toContain('2 条已失效或停用的来源被跳过')
  })
  it('shows Chinese titles instead of record slugs in the pending merge list (rc.12)', async () => {
    await setup()
    await click('重复与合并')
    const section = container.querySelector('[aria-label="自动合并"]') as HTMLElement
    expect(section.textContent).toContain('考研一年阶段计划')
    expect(section.textContent).toContain('合并：考研目标：华中科技大学')
    expect(section.textContent).not.toContain('reference-kaoyan-plan')
  })
  it('merges a pending group in one click without a confirmation dialog', async () => {
    const request = await setup()
    await click('重复与合并')
    const confirm = vi.fn(() => { throw new Error('unexpected confirmation dialog') })
    vi.stubGlobal('confirm', confirm)
    await click('合并这一组')
    expect(confirm).not.toHaveBeenCalled()
    expect(request).toHaveBeenCalledWith('merge.autoApply', expect.objectContaining({ key: 'ask-1' }), 'POST')
  })
  it('collapses the merge section from the same toolbar button', async () => {
    await setup()
    await click('重复与合并')
    expect(container.querySelector('[aria-label="重复与合并"]')).not.toBeNull()
    await click('重复与合并：收起')
    expect(container.querySelector('[aria-label="重复与合并"]')).toBeNull()
    expect(button('重复与合并')).not.toBeNull()
  })
  it('loads the complete memory library without requiring an active session', async () => {
    const request = await setup()
    expect(container.querySelector('[aria-label="记忆范围"]')).toBeNull()
    expect(container.querySelector('[aria-label="项目会话"]')).toBeNull()
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ offset: 0, limit: 10 }))
    expect(request.mock.calls.some(([name]) => name === 'sessions.active')).toBe(false)
  })
  it('retries an interrupted save with the original revision and unchanged draft after reconnect', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    let offline = true
    request.mockImplementation(async (name, data, method) => {
      if (name === 'memory.write' && offline) throw new TypeError('Failed to fetch')
      return original(name, data, method)
    })
    await click('查看 / 编辑'); await field('记忆正文', 'draft retained across outage')
    const saveButton = button('保存')
    saveButton.focus()
    await click('保存')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('连接中断，请保留草稿')
    expect((container.querySelector('[aria-label="记忆正文"]') as HTMLTextAreaElement).value).toBe('draft retained across outage')
    expect(document.activeElement).toBe(saveButton)
    offline = false
    await click('保存')
    const writes = request.mock.calls.filter(([name]) => name === 'memory.write')
    expect(writes).toHaveLength(2)
    expect(writes[1]).toEqual(writes[0])
    expect(writes[1][1]).toEqual(expect.objectContaining({ expectedRevision: record.revision, body: 'draft retained across outage', scope: 'user' }))
    expect(container.querySelector('[aria-label="记忆编辑器"]')).toBeNull()
    expect([button('查看 / 编辑'), button('刷新')]).toContain(document.activeElement)
  })
  it('retains an open draft when a read-only refresh fails before a blocked save', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    let blockReads = false
    let blockWrites = false
    request.mockImplementation(async (name, data, method) => {
      if ((name === 'groups.all' && blockReads) || (name === 'memory.write' && blockWrites)) throw new TypeError('Failed to fetch')
      return original(name, data, method)
    })
    await click('查看 / 编辑'); await field('记忆摘要', 'preflight-only draft')
    blockReads = true
    await click('刷新')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('连接中断')
    expect((container.querySelector('[aria-label="记忆摘要"]') as HTMLTextAreaElement).value).toBe('preflight-only draft')
    blockReads = false
    blockWrites = true
    await click('保存')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('未保存的草稿仍保留')
    expect((container.querySelector('[aria-label="记忆摘要"]') as HTMLTextAreaElement).value).toBe('preflight-only draft')
    expect(request.mock.calls.filter(([name]) => name === 'memory.write')).toHaveLength(1)
  })
  it('restores the save control after an asynchronous connection failure', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    let rejectWrite: ((error: Error) => void) | undefined
    request.mockImplementation((name, data, method) => name === 'memory.write'
      ? new Promise((_resolve, reject) => { rejectWrite = reject })
      : original(name, data, method))
    await click('查看 / 编辑')
    const saveButton = button('保存')
    saveButton.focus()
    await act(async () => { saveButton.click(); await Promise.resolve() })
    expect(saveButton.disabled).toBe(true)
    await act(async () => { rejectWrite!(new TypeError('Failed to fetch')); await Promise.resolve() })
    expect(container.querySelector('[role="alert"]')?.textContent).toContain('连接中断')
    expect(saveButton.disabled).toBe(false)
    expect(document.activeElement).toBe(saveButton)
  })
  it.each(['登录已失效', 'FORBIDDEN: session disposed'])('keeps draft and original scope on access failure: %s', async failure => {
    const request = await setup(failure)
    await click('查看 / 编辑'); await field('记忆正文', 'access failure draft')
    await click('保存')
    expect((container.querySelector('[aria-label="记忆正文"]') as HTMLTextAreaElement).value).toBe('access failure draft')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(failure)
    expect(request).toHaveBeenCalledWith('memory.write', expect.objectContaining({ scope: 'user', expectedRevision: record.revision }), 'POST')
    expect(container.querySelector('[aria-label="记忆编辑器"]')).not.toBeNull()
  })
  it('starts exactly one download per explicit export action', async () => {
    const downloads: string[]=[]
    vi.spyOn(URL,'createObjectURL').mockReturnValue('blob:synthetic')
    vi.spyOn(URL,'revokeObjectURL').mockImplementation(()=>{})
    vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(function(this: HTMLAnchorElement){downloads.push(this.download)})
    await setup(); await click('导出此范围的 Markdown')
    expect(downloads).toEqual(['wh-user-memories.md'])
    await click('导出逐文件清单')
    expect(downloads).toEqual(['wh-user-memories.md','wh-user-manifest.json'])
  })
  it('downloads the JSON package through a POST request', async () => {
    const downloads: string[] = []
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic')
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { downloads.push(this.download) })
    const request = await setup()
    await click('导出 JSON 包')
    expect(request).toHaveBeenCalledWith('export.package', expect.objectContaining({ scope: 'user' }), 'POST')
    expect(downloads).toEqual(['wh-user-package.json'])
  })
  it('previews a JSON package import and applies the chosen conflict strategy', async () => {
    const request = await setup()
    const input = container.querySelector('[aria-label="导入 JSON 包文件"]') as HTMLInputElement
    const file = new File([JSON.stringify({ format: 'wh-memory-export', records: [] })], 'pkg.json', { type: 'application/json' })
    Object.defineProperty(input, 'files', { value: [file], configurable: true })
    await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })) })
    const preview = container.querySelector('[aria-label="导入预览"]')
    expect(preview).not.toBeNull()
    expect(preview!.textContent).toContain('新增 1')
    expect(preview!.textContent).toContain('冲突 1')
    expect(preview!.textContent).toContain('alpha')
    expect((request.mock.calls.find(call => call[0] === 'import.plan')?.[1] as { package?: unknown }).package).toEqual({ format: 'wh-memory-export', records: [] })
    const forkLabel = Array.from(container.querySelectorAll('[aria-label="导入预览"] label')).find(label => label.textContent?.includes('两边都留'))
    expect(forkLabel).not.toBeUndefined()
    await act(async () => { (forkLabel!.querySelector('input') as HTMLInputElement).click() })
    await click('应用导入')
    const apply = request.mock.calls.find(call => call[0] === 'import.apply')
    expect(apply?.[1]).toMatchObject({ approvedChecksum: 'abc123def456', onConflict: 'fork' })
    expect(container.textContent).toContain('导入完成：新增 1')
    expect(container.querySelector('[aria-label="导入预览"]')).toBeNull()
  })
  it('rejects a dropped file that is not a WH memory package with a readable message', async () => {
    const request = await setup()
    await dropFile(new File(['111'], 'x.json', { type: 'application/json' }))
    expect(container.textContent).toContain('这不是 WH 记忆包')
    expect(container.querySelector('[aria-label="导入预览"]')).toBeNull()
    expect(request.mock.calls.some(call => call[0] === 'import.plan')).toBe(false)
  })
  it('accepts a dropped JSON package and shows its size and record count', async () => {
    const request = await setup()
    const pkg = { format: 'wh-memory-export', version: 1, scope: 'user', checksum: 'abc123def456', records: [{ name: 'a', body: 'x'.repeat(1400) }, { name: 'b' }] }
    await dropFile(new File([JSON.stringify(pkg)], 'pkg.json', { type: 'application/json' }))
    const preview = container.querySelector('[aria-label="导入预览"]')
    expect(preview).not.toBeNull()
    expect(preview!.textContent).toContain('2 条记录')
    expect(preview!.textContent).toMatch(/\d+(\.\d+)? (字节|KB)/)
    expect((request.mock.calls.find(call => call[0] === 'import.plan')?.[1] as { package?: unknown }).package).toEqual(pkg)
  })
  it('rejects a JSON package above the 2 MB panel limit before previewing', async () => {
    const request = await setup()
    await dropFile(new File([new Uint8Array(2 * 1024 * 1024 + 1)], 'big.json', { type: 'application/json' }))
    expect(container.textContent).toContain('超过 2.0 MB 上限')
    expect(container.querySelector('[aria-label="导入预览"]')).toBeNull()
    expect(request.mock.calls.some(call => call[0] === 'import.plan')).toBe(false)
  })
  it.each(['REVISION_CONFLICT: 内容已变化', '网络断开'])('preserves draft after %s', async failure => {
    const request = await setup(failure)
    await click('查看 / 编辑'); await field('记忆正文', 'unsaved new body')
    await click('保存')
    expect((container.querySelector('[aria-label="记忆正文"]') as HTMLTextAreaElement).value).toBe('unsaved new body')
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(failure)
    expect(request).toHaveBeenCalledWith('memory.write', expect.objectContaining({ body: 'unsaved new body', expectedRevision: record.revision }), 'POST')
  })
  it('saves edits without a review step', async () => {
    const request = await setup()
    await click('查看 / 编辑')
    expect(container.querySelector('script')).toBeNull()
    // v0.8.2：正文只在 textarea 中编辑，不再提供纯文本预览
    expect((container.querySelector('[aria-label="记忆正文"]') as HTMLTextAreaElement).value).toBe(record.body)
    // v1.0.0-rc.10：撤销人工审核，保存直接生效
    expect(container.textContent).not.toContain('保存即表示')
    expect(container.textContent).not.toContain('待审核')
    await field('记忆标题', 'Changed')
    await click('保存')
    expect(request).toHaveBeenCalledWith('memory.write', expect.objectContaining({ title: 'Changed' }), 'POST')
    const write = request.mock.calls.find(call => call[0] === 'memory.write')?.[1] as Record<string, unknown>
    expect(write.approve).toBeUndefined()
    expect(container.querySelector('[aria-label="记忆编辑器"]')).toBeNull()
  })
  it('opens the editor inside the edited record instead of the page bottom', async () => {
    await setup()
    await click('查看 / 编辑')
    expect(container.querySelector('article [aria-label="记忆编辑器"]')).not.toBeNull()
    expect(container.querySelector('article .dam-wh-editor')).not.toBeNull()
    await click('取消')
    await click('新建')
    expect(container.querySelector('article [aria-label="记忆编辑器"]')).toBeNull()
    expect(container.querySelector('[aria-label="记忆编辑器"]')).not.toBeNull()
  })
  it('closes the editor from the row toggle', async () => {
    await setup()
    await click('查看 / 编辑')
    expect(container.querySelector('[aria-label="记忆编辑器"]')).not.toBeNull()
    await click('查看 / 编辑：取消')
    expect(container.querySelector('[aria-label="记忆编辑器"]')).toBeNull()
  })
  it('preserves the source of an edited project record without a session selector', async () => {
    const request = await setup('keep draft')
    const original = request.getMockImplementation()!
    request.mockImplementation(async (name, data, method) => {
      if (name === 'groups.all') return { ...listing, records: [{ ...record, scope: 'project', sourceId: '--synthetic--' }] }
      return original(name, data, method)
    })
    await click('刷新')
    await click('查看 / 编辑'); await click('保存')
    expect(request).toHaveBeenCalledWith('memory.read', expect.objectContaining({ scope: 'project', sourceId: '--synthetic--', name: 'alpha' }))
    expect(request).toHaveBeenCalledWith('memory.write', expect.objectContaining({ scope: 'project', sourceId: '--synthetic--' }), 'POST')
  })
  it('shows archives/audit and confirms archive with revision', async () => {
    const request = await setup()
    await click('查看归档'); expect(container.querySelector('[aria-label="归档记录"]')?.textContent).toContain('old')
    await click('查看组装审计'); expect(container.textContent).toContain('478 / 4096 字节')
    await click('移至归档')
    expect(request.mock.calls.some(([name]) => name === 'memory.delete')).toBe(false)
    await click('确认归档')
    expect(request).toHaveBeenCalledWith('memory.delete', { scope: 'user', name: 'alpha', expectedRevision: record.revision }, 'POST')
    expect(container.querySelector('[aria-label="项目会话"]')).toBeNull()
  })
  it('shows automatic backup status', async () => {
    await setup()
    expect(container.textContent).toContain('自动备份：每 24 小时')
    expect(container.textContent).toContain('（9 个文件）')
  })
  it('shows process metrics on demand', async () => {
    await setup()
    await click('运行指标')
    const section = container.querySelector('[aria-label="运行指标"]')
    expect(section?.textContent).toContain('写入 3 次')
    expect(section?.textContent).toContain('锁超时 1')
    expect(section?.textContent).toContain('可写')
  })
  it('marks records for merge without merging until the single confirmation', async () => {
    const request = await setup()
    await click('重复与合并')
    const section = container.querySelector('[aria-label="重复与合并"]')
    expect(section?.textContent).toContain('alpha')
    expect(section?.textContent).toContain('beta')
    expect(request.mock.calls.some(([name]) => name === 'memory.merge')).toBe(false)
  })
  it('no longer offers batch review controls', async () => {
    await setup()
    expect(container.textContent).not.toContain('批量审核')
    expect(container.textContent).not.toContain('批量通过审核')
    expect(container.querySelector('[aria-label="选择 alpha"]')).toBeNull()
    expect(Array.from(container.querySelectorAll('button')).some(item => item.textContent === '未审核')).toBe(false)
  })
  it('no longer offers task as a memory type or renders task controls', async () => {
    await setup()
    await click('查看 / 编辑')
    const typeSelect = container.querySelector('[aria-label="记忆类型"]') as HTMLSelectElement
    expect(Array.from(typeSelect.options).map(option => option.value)).not.toContain('task')
    expect(container.querySelector('[aria-label="任务截止时间"]')).toBeNull()
    expect(container.querySelector('[aria-label="任务优先级"]')).toBeNull()
  })
})

describe('quality report', () => {
  it('renders lint results and does not modify records', async () => {
    const request = await setup()
    await click('质量体检')
    expect(request).toHaveBeenCalledWith('quality.report', { scope: 'user' }, 'POST')
    const section = container.querySelector('[aria-label="记忆质量体检"]')
    expect(section).not.toBeNull()
    expect(section!.textContent).toContain('扫描 3 条')
    expect(container.textContent).toContain('名称过于通用')
    expect(container.querySelector('[aria-label="alpha 的质量提示"]')).not.toBeNull()
    expect(section!.textContent).toContain('只读提示')
    expect(section!.textContent).toContain('索引占用 5000 / 4096 字节（超出预算，注入会被截断），1 条被排除')
    expect(section!.textContent).toContain('查看被索引排除的记录')
    expect(section!.textContent).toContain('memo · budget')
    expect(section!.textContent).toContain('近重复 1 组')
    expect(request).not.toHaveBeenCalledWith('memory.write', expect.anything(), expect.anything())
  })
})

describe('pagination and refresh (v0.6.0)', () => {
  it('keeps adjacent pages ready without clearing the list', async () => {
    const originalTotal = listing.total
    const originalRecords = listing.records
    listing.total = 12
    listing.records = Array.from({ length: 12 }, (_, index) => ({ ...record, name: `memory-${index}`, title: `Memory ${index}` }))
    try {
      const request = await setup()
      expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ offset: 0, limit: 10 }))
      expect(container.textContent).toContain('第 1 页 / 共 3 页')
      await click('下一页')
      expect(container.textContent).toContain('第 2 页 / 共 3 页')
      expect(container.textContent).toContain('Memory 5')
      expect(container.textContent).not.toContain('Memory 0')
      expect(container.textContent).not.toContain('正在载入下一组')
    } finally { listing.total = originalTotal; listing.records = originalRecords }
  })

  it('recalculates page boundaries when height changes, keeping the same page number', async () => {
    const originalTotal = listing.total
    const originalRecords = listing.records
    listing.total = 12
    listing.records = Array.from({ length: 12 }, (_, index) => ({ ...record, name: `memory-${index}`, title: `Memory ${index}` }))
    try {
      const request = await setup()
      await click('下一页')
      expect(container.textContent).toContain('第 2 页 / 共 3 页')
      vi.stubGlobal('innerHeight', 600)
      await act(async () => window.dispatchEvent(new Event('resize')))
      expect(container.textContent).toContain('第 2 页 / 共 4 页')
      expect(container.textContent).toContain('Memory 3')
      expect(container.textContent).not.toContain('Memory 6')
      expect(container.querySelectorAll('.dam-wh-group')).toHaveLength(3)
      vi.stubGlobal('innerHeight', 1440)
      await act(async () => window.dispatchEvent(new Event('resize')))
      expect(container.textContent).toContain('第 2 页 / 共 3 页')
      expect(container.textContent).toContain('Memory 5')
      expect(container.querySelectorAll('.dam-wh-group')).toHaveLength(5)
      expect(request.mock.calls.filter(([name, args]) => name === 'groups.all' && (args as { offset?: number }).offset === 5)).toHaveLength(0)
    } finally { listing.total = originalTotal; listing.records = originalRecords }
  })

  it('uses five cards in a 1024-pixel-high window', async () => {
    const originalTotal = listing.total
    const originalRecords = listing.records
    listing.total = 12
    listing.records = Array.from({ length: 12 }, (_, index) => ({ ...record, name: `memory-${index}`, title: `Memory ${index}` }))
    vi.stubGlobal('innerHeight', 1024)
    try {
      await setup()
      expect(container.querySelectorAll('.dam-wh-group')).toHaveLength(5)
      expect(container.textContent).toContain('第 1 页 / 共 3 页')
    } finally { listing.total = originalTotal; listing.records = originalRecords }
  })

  it('does not repeatedly add and remove a card near a resize threshold', async () => {
    const originalTotal = listing.total
    const originalRecords = listing.records
    listing.total = 12
    listing.records = Array.from({ length: 12 }, (_, index) => ({ ...record, name: `memory-${index}`, title: `Memory ${index}` }))
    vi.stubGlobal('innerHeight', 700)
    try {
      await setup()
      expect(container.querySelectorAll('.dam-wh-group')).toHaveLength(3)
      vi.stubGlobal('innerHeight', 785)
      await act(async () => window.dispatchEvent(new Event('resize')))
      expect(container.querySelectorAll('.dam-wh-group')).toHaveLength(3)
      vi.stubGlobal('innerHeight', 805)
      await act(async () => window.dispatchEvent(new Event('resize')))
      expect(container.querySelectorAll('.dam-wh-group')).toHaveLength(4)
      vi.stubGlobal('innerHeight', 785)
      await act(async () => window.dispatchEvent(new Event('resize')))
      expect(container.querySelectorAll('.dam-wh-group')).toHaveLength(4)
      vi.stubGlobal('innerHeight', 735)
      await act(async () => window.dispatchEvent(new Event('resize')))
      expect(container.querySelectorAll('.dam-wh-group--leaving')).toHaveLength(1)
    } finally { listing.total = originalTotal; listing.records = originalRecords }
  })

  it('keeps the previous cards visible while an uncached page loads', async () => {
    const originalTotal = listing.total
    const originalRecords = listing.records
    listing.total = 25
    listing.records = Array.from({ length: 25 }, (_, index) => ({ ...record, name: `memory-${index}`, title: `Memory ${index}` }))
    try {
      const request = await setup()
      const original = request.getMockImplementation()!
      let release: (() => void) | undefined
      request.mockImplementation(async (name, args, method) => {
        if (name === 'groups.all' && (args as { offset: number }).offset === 10) await new Promise<void>(resolve => { release = resolve })
        return original(name, args, method)
      })
      await click('下一页')
      expect(container.textContent).toContain('Memory 5')
      await click('下一页')
      expect(container.textContent).toContain('Memory 5')
      expect(container.textContent).toContain('正在载入下一组')
      await act(async () => { release?.() })
      expect(container.textContent).toContain('Memory 10')
      expect(container.textContent).not.toContain('Memory 5')
      expect(container.textContent).toContain('第 3 页 / 共 5 页')
      expect(request.mock.calls.filter(([name, args]) => name === 'groups.all' && (args as { offset?: number }).offset === 10)).toHaveLength(1)
    } finally { listing.total = originalTotal; listing.records = originalRecords }
  })

  it('keeps the current list mounted while a refresh is in flight', async () => {
    const request = await setup()
    const implementation = request.getMockImplementation()!
    let release: (() => void) | null = null
    request.mockImplementation(async (name, data, method) => {
      if (name === 'groups.all') await new Promise<void>(resolve => { release = resolve })
      return implementation(name, data, method)
    })
    await click('刷新')
    // 刷新过程中列表不应被卸载（否则页面变矮、滚动位置被夹回顶部）
    expect(container.textContent).toContain('Alpha')
    await act(async () => { release?.() })
  })
})

describe('related memories (v0.7.0)', () => {
  it('shows scored related records in the editor', async () => {
    await setup()
    await click('查看 / 编辑')
    const section = container.querySelector('[aria-label="相关记忆"]')
    expect(section).not.toBeNull()
    expect(section!.textContent).toContain('强相关 · beta')
    expect(section!.querySelector('[aria-label="相关度 72%"]')).not.toBeNull()
    // v0.8.2：只展示进度条与结论，不再展示分数构成明细
    expect(section!.textContent).not.toContain('记录之间显式引用 +40')
    expect(section!.textContent).toContain('只作参考')
  })

  it('renders the empty state when nothing passes the threshold', async () => {
    const request = await setup()
    const implementation = request.getMockImplementation()!
    request.mockImplementation(async (name, data, method) => name === 'relatedness.forRecord'
      ? { target: { name: 'alpha', scope: 'user' }, items: [], thresholds: { weak: 30, strong: 60 } }
      : implementation(name, data, method))
    await click('查看 / 编辑')
    expect(container.textContent).toContain('没有达到阈值（30 分）的相关记录')
  })

  it('keeps editing usable when the relatedness request fails', async () => {
    const request = await setup()
    const implementation = request.getMockImplementation()!
    request.mockImplementation(async (name, data, method) => {
      if (name === 'relatedness.forRecord') throw new Error('offline')
      return implementation(name, data, method)
    })
    await click('查看 / 编辑')
    expect(container.querySelector('[aria-label="记忆编辑器"]')).not.toBeNull()
    expect(container.querySelector('[aria-label="相关记忆"]')).toBeNull()
  })
})

describe('header, filters and side drawer (v0.8.2)', () => {
  it('reveals the search field from the header icon and hides it on Escape', async () => {
    const request = await setup()
    expect(container.querySelector('.dam-wh-search--open')).toBeNull()
    await click('搜索')
    expect(container.querySelector('.dam-wh-search--open')).not.toBeNull()
    await field('搜索记忆', 'alpha')
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ query: 'alpha' }))
    const input = container.querySelector('[aria-label="搜索记忆"]') as HTMLInputElement
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelector('.dam-wh-search--open')).toBeNull()
  })

  it('keeps only the source filters inside the popover beside the toolbar', async () => {
    const request = await setup()
    const details = Array.from(container.querySelectorAll<HTMLDetailsElement>('details.dam-wh-filter')).find(item => item.querySelector('summary')?.textContent?.startsWith('筛选'))!
    expect(details.querySelector('[aria-label="筛选状态"]')).toBeNull()
    expect(details.querySelector('[aria-label="筛选类型"]')).toBeNull()
    expect(details.querySelector('[aria-label="筛选来源"]')).not.toBeNull()
    await field('筛选来源', 'user')
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ sourceId: 'user' }))
    await click('清除筛选')
    expect((container.querySelector('[aria-label="筛选来源"]') as HTMLElement).dataset.value).toBe('')
    expect(container.textContent).toContain('Alpha')
  })

  // v1.0.0-rc.10：撤销人工审核，“未审核”筛选入口一并移除
  it('no longer offers a pending-review filter', async () => {
    await setup()
    expect(Array.from(container.querySelectorAll('button')).some(item => item.textContent === '未审核')).toBe(false)
    expect(container.textContent).not.toContain('待审核')
  })

  // v0.8.9：新建按钮在同一位置切换为“新增：取消”，点击即完全丢弃草稿
  it('toggles a fresh draft and discards it without saving', async () => {
    const request = await setup()
    await click('新建')
    expect(button('新增：取消')).not.toBeNull()
    expect(container.querySelector('[aria-label="记忆编辑器"]')).not.toBeNull()
    await click('新增：取消')
    expect(container.querySelector('[aria-label="记忆编辑器"]')).toBeNull()
    expect(button('新建')).not.toBeNull()
    expect(request.mock.calls.some(([name]) => name === 'memory.write')).toBe(false)
  })

  it('returns new drafts and the arc to the page where they were opened', async () => {
    await setup(undefined, [], zh, true)
    await click('新建')
    await click('取消')
    expect(container.querySelector('[aria-label="关系图"]')).not.toBeNull()
    await click('人物弧光')
    expect(container.querySelector('[aria-label="人物弧光"]')).not.toBeNull()
    await click('返回')
    expect(container.querySelector('[aria-label="关系图"]')).not.toBeNull()
    await click('查看完整记忆')
    await click('新建')
    await click('取消')
    expect(container.querySelector('[aria-label="关系图"]')).toBeNull()
    await click('人物弧光')
    await click('返回')
    expect(container.querySelector('[aria-label="关系图"]')).toBeNull()
    expect(container.textContent).toContain('Alpha')
  })

  it('closes the filter and a fresh draft with Escape', async () => {
    await setup()
    const details = Array.from(container.querySelectorAll<HTMLDetailsElement>('details.dam-wh-filter')).find(item => item.querySelector('summary')?.textContent?.startsWith('筛选'))!
    const summary = details.querySelector('summary') as HTMLElement
    await act(async () => { summary.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(details.open).toBe(true)
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(details.open).toBe(false)
    await click('新建')
    expect(container.querySelector('[aria-label="记忆编辑器"]')).not.toBeNull()
    await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(container.querySelector('[aria-label="记忆编辑器"]')).toBeNull()
  })

  it('opens settings views in a left side drawer instead of the page bottom', async () => {
    await setup()
    await click('存储')
    const drawer = container.querySelector('aside[role="dialog"]')
    expect(drawer?.getAttribute('aria-label')).toBe('存储')
    expect(drawer!.textContent).toContain('synthetic')
    expect(container.textContent).not.toContain('存储与审计状态')
    await click('关闭面板')
    expect(container.querySelector('aside[role="dialog"]')).toBeNull()
  })

  // v0.8.8：点设置项时保留菜单，面板悬浮在菜单左侧（像右键子菜单）
  it('keeps the settings menu open and floats the panel beside it', async () => {
    await setup()
    const summary = container.querySelector('summary[aria-label="设置"]') as HTMLElement
    await act(async () => {
      summary.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const details = container.querySelector('details.dam-wh-settings') as HTMLDetailsElement
    expect(details.open).toBe(true)
    await click('存储')
    expect(details.open).toBe(true)
    const drawer = container.querySelector('aside[role="dialog"]') as HTMLElement
    expect(drawer).not.toBeNull()
    expect(drawer.getAttribute('style') ?? '').toContain('right')
  })

  it('uses a bare 编辑 heading with no plain-text preview block', async () => {
    await setup()
    await click('查看 / 编辑')
    expect(container.querySelector('.dam-wh-editor h2')?.textContent).toBe('编辑')
    expect(container.querySelector('.dam-wh-editor pre')).toBeNull()
  })

  // v0.8.6：抽屉改为锚定面板右上角，且点空白处/Esc 可以关闭
  it('anchors the drawer under the header and closes it on an outside click', async () => {
    await setup()
    await click('存储')
    const drawer = container.querySelector('aside[role="dialog"]') as HTMLElement
    expect(drawer).not.toBeNull()
    expect(drawer.parentElement?.className ?? '').not.toContain('dam-wh-root')
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(container.querySelector('aside[role="dialog"]')).toBeNull()
  })

  it('closes the settings menu when clicking outside it', async () => {
    await setup()
    const summary = container.querySelector('summary[aria-label="设置"]') as HTMLElement
    await act(async () => {
      summary.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    })
    const details = container.querySelector('details.dam-wh-settings') as HTMLDetailsElement
    expect(details.open).toBe(true)
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(details.open).toBe(false)
  })
  it('opens the relationship graph when entering the memory panel and keeps the full list accessible', async () => {
    const request = await setup(undefined, [], zh, true)
    expect(container.querySelector('[aria-label="关系图"]')).not.toBeNull()
    expect(request).toHaveBeenCalledWith('relatedness.graphAll', { threshold: 20 }, 'POST')
    await click('查看完整记忆')
    expect(container.querySelector('[aria-label="关系图"]')).toBeNull()
    expect(container.textContent).toContain('Alpha')
    await act(async () => root.unmount())
    root = createRoot(container)
    await setup(undefined, [], zh, true)
    expect(container.querySelector('[aria-label="关系图"]')).not.toBeNull()
  })
  it('keeps graph as the default and saves a chosen full-list landing view', async () => {
    await setup(undefined, [], zh, true)
    expect(container.querySelector('[aria-label="关系图"]')).not.toBeNull()
    await click('默认入口：关系图')
    expect(window.localStorage.getItem('dsh-auto-memory-wh:landing-view')).toBe('list')
    await act(async () => root.unmount())
    root = createRoot(container)
    await setup()
    expect(container.querySelector('[aria-label="关系图"]')).toBeNull()
    expect(container.textContent).toContain('Alpha')
    await click('返回关系图')
    expect(container.querySelector('[aria-label="关系图"]')).not.toBeNull()
    await click('默认入口：完整记忆')
    expect(window.localStorage.getItem('dsh-auto-memory-wh:landing-view')).toBe('graph')
  })
  it('refreshes the open graph and Character Arc while rotating the refresh icon once', async () => {
    const request = await setup(undefined, [], zh, true)
    const calls = (name: string) => request.mock.calls.filter(call => call[0] === name).length
    expect(calls('relatedness.graphAll')).toBe(1)
    const oldIcon = button('刷新').querySelector('span')
    await click('刷新')
    expect(calls('relatedness.graphAll')).toBe(2)
    expect(button('刷新').querySelector('span')).not.toBe(oldIcon)
    expect(button('刷新').querySelector('.dam-wh-refresh-turn')).not.toBeNull()
    await click('人物弧光')
    expect(calls('arc.view')).toBe(1)
    await click('刷新')
    expect(calls('arc.view')).toBe(2)
  })
  it('keeps graph actions compact and puts the full-list actions in one ordered toolbar', async () => {
    const request = await setup()
    const listRows = container.querySelectorAll('.dam-wh-toolbar--primary')
    expect(listRows).toHaveLength(1)
    expect(Array.from(listRows[0]!.querySelectorAll(':scope > button, :scope > details > summary')).map(item => item.textContent?.trim())).toEqual(['返回关系图', '新建', '总结', '重复与合并', '筛选', '人物弧光'])
    expect(container.querySelector('.dam-wh-toolbar--secondary')).toBeNull()
    expect(container.textContent).not.toContain('档位')
    await click('返回关系图')
    const graphTools = container.querySelector('.dam-wh-toolbar--primary')!
    expect(Array.from(graphTools.querySelectorAll(':scope > button, :scope > details > summary')).map(item => item.textContent?.trim())).toEqual(['查看完整记忆', '新建', '总结', '人物弧光'])
    const section = container.querySelector('[aria-label="关系图"]')
    expect(section).not.toBeNull()
    expect(section!.textContent).toContain('1 条关联 · 阈值 30 分')
    expect(section!.textContent).not.toContain('2 条记忆')
    expect(section!.textContent).not.toContain('查看完整记忆')
    expect(section!.querySelector('canvas.dam-wh-graph-canvas')).not.toBeNull()
    expect(request).toHaveBeenCalledWith('relatedness.graphAll', { threshold: 20 }, 'POST')
    await click('查看完整记忆')
    expect(container.querySelector('[aria-label="关系图"]')).toBeNull()
  })
  it('keeps manual session summarization while removing the browsing selectors', async () => {
    const request = await setup()
    expect(container.querySelector('.dam-wh-header [aria-label="记忆范围"]')).toBeNull()
    expect(container.querySelector('[aria-label="项目会话"]')).toBeNull()
    const summary = Array.from(container.querySelectorAll('summary')).find(item => item.textContent === '总结') as HTMLElement
    await act(async () => summary.click())
    expect(request).toHaveBeenCalledWith('consolidation.sessions', { limit: 3 }, 'GET')
  })
  it('confines wheel zoom to the graph canvas and restores the scrolling list layout', async () => {
    await setup(undefined, [], zh, true)
    const page = container.querySelector('.dam-wh-root') as HTMLElement
    const canvas = container.querySelector('canvas.dam-wh-graph-canvas') as HTMLCanvasElement
    expect(page.classList.contains('dam-wh-root--graph')).toBe(true)

    const canvasWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 })
    await act(async () => { canvas.dispatchEvent(canvasWheel) })
    expect(canvasWheel.defaultPrevented).toBe(true)

    const outsideWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 })
    await act(async () => { page.dispatchEvent(outsideWheel) })
    expect(outsideWheel.defaultPrevented).toBe(false)

    await click('查看完整记忆')
    expect(page.classList.contains('dam-wh-root--graph')).toBe(false)
  })
  it('transitions linearly over 500 ms on graph entry and exit', async () => {
    const arc = vi.fn((x: number, y: number, _radius: number, _start: number, _end: number) => {})
    const context = {
      setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
      stroke: vi.fn(), arc, fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as unknown as typeof HTMLCanvasElement.prototype.getContext)
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 400, width: 640, height: 400, toJSON: () => ({}),
    } as DOMRect)
    let nextFrame: FrameRequestCallback | undefined
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation(callback => { nextFrame = callback; return 1 })
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const now = vi.spyOn(performance, 'now').mockReturnValue(16)
    await setup(undefined, [], zh, true)
    const canvas = container.querySelector('canvas.dam-wh-graph-canvas') as HTMLCanvasElement
    const positions = (start: number) => arc.mock.calls.slice(start).map(([x, y]) => ({ x, y }))
    const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y)
    const before = positions(0)
    expect(before.length).toBeGreaterThan(0)
    await act(async () => { nextFrame?.(16) })
    const normal = positions(before.length)
    const index = normal.reduce((best, point, i) => distance(before[i]!, point) > distance(before[best]!, normal[best]!) ? i : best, 0)
    const normalStep = distance(before[index]!, normal[index]!)
    expect(normalStep).toBeGreaterThan(0)
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: normal[index]!.x, clientY: normal[index]!.y }))
      nextFrame?.(16)
    })
    const entered = positions(before.length * 2)
    expect(distance(normal[index]!, entered[index]!) / normalStep).toBeCloseTo(1, 2)
    expect(container.querySelector('.dam-wh-graph-hint')?.textContent?.trim()).not.toBe('')
    await act(async () => { nextFrame?.(266) })
    const halfway = positions(before.length * 3)
    expect(distance(entered[index]!, halfway[index]!) / normalStep).toBeCloseTo(0.75, 2)
    await act(async () => { nextFrame?.(516) })
    const slowed = positions(before.length * 4)
    expect(distance(halfway[index]!, slowed[index]!) / normalStep).toBeCloseTo(0.5, 2)
    now.mockReturnValue(516)
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }))
      nextFrame?.(516)
    })
    const left = positions(before.length * 5)
    expect(distance(slowed[index]!, left[index]!) / normalStep).toBeCloseTo(0.5, 2)
    await act(async () => { nextFrame?.(766) })
    const restoring = positions(before.length * 6)
    expect(distance(left[index]!, restoring[index]!) / normalStep).toBeCloseTo(0.75, 2)
    await act(async () => { nextFrame?.(1016) })
    const restored = positions(before.length * 7)
    expect(distance(restoring[index]!, restored[index]!) / normalStep).toBeCloseTo(1, 2)
    now.mockReturnValue(1016)
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: restored[index]!.x, clientY: restored[index]!.y }))
      nextFrame?.(1016)
    })
    const reentered = positions(before.length * 8)
    expect(distance(restored[index]!, reentered[index]!) / normalStep).toBeCloseTo(1, 2)
    await act(async () => { nextFrame?.(1266) })
    const slowingAgain = positions(before.length * 9)
    expect(distance(reentered[index]!, slowingAgain[index]!) / normalStep).toBeCloseTo(0.75, 2)
    now.mockReturnValue(1266)
    await act(async () => {
      canvas.dispatchEvent(new MouseEvent('pointerout', { bubbles: true }))
      nextFrame?.(1266)
    })
    const reversed = positions(before.length * 10)
    expect(distance(slowingAgain[index]!, reversed[index]!) / normalStep).toBeCloseTo(0.75, 2)
    await act(async () => { nextFrame?.(1516) })
    const recovering = positions(before.length * 11)
    expect(distance(reversed[index]!, recovering[index]!) / normalStep).toBeCloseTo(0.875, 2)
  })
  it('opens a graph node in the matching memory list and provides both return paths', async () => {
    const request = await setup()
    const context = {
      setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
      stroke: vi.fn(), arc: vi.fn(), fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as unknown as typeof HTMLCanvasElement.prototype.getContext)
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 400, width: 640, height: 400, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})

    await click('返回关系图')
    const graphNodes = [
      { name: 'alpha', title: 'Alpha', type: 'reference', scope: 'user', degree: 1 },
      { name: 'beta', title: 'Beta', type: 'reference', scope: 'user', degree: 1 },
    ]
    const graphEdges = [{ from: 'alpha', to: 'beta', score: 80 }]
    const positioned = relaxGraph(seedGraph(graphNodes), graphEdges)
    const point = positioned[0]!
    const projected = projectPoint(rotatePoint(point, -0.22, 0.5016), { width: 640, height: 400, zoom: fitGraphZoom(positioned, { width: 640, height: 400 }) })
    const canvas = container.querySelector('canvas.dam-wh-graph-canvas') as HTMLCanvasElement
    canvas.setPointerCapture = vi.fn()
    await act(async () => {
      for (const type of ['pointerdown', 'pointerup']) {
        const event = new MouseEvent(type, { bubbles: true, clientX: projected.x, clientY: projected.y })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        canvas.dispatchEvent(event)
      }
    })

    expect(container.querySelector('[aria-label="关系图"]')).toBeNull()
    expect(container.textContent).toContain('返回关系图')
    expect(container.textContent).toContain('返回完整记忆')
    expect(Array.from(container.querySelectorAll('[aria-label="记忆导航"] button')).map(item => item.textContent)).toEqual(['返回关系图', '返回完整记忆'])
    expect(container.querySelector('.dam-wh-toolbar--primary')).toBeNull()
    expect(container.querySelector('.dam-wh-toolbar--secondary')).toBeNull()
    expect(container.querySelector('[aria-label="记忆范围"]')).toBeNull()
    expect(container.querySelector('[aria-label="项目会话"]')).toBeNull()
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ query: 'alpha', status: '', type: '' }))

    await click('返回关系图')
    expect(container.querySelector('[aria-label="关系图"]')).not.toBeNull()
    await click('查看完整记忆')
    await click('返回关系图')
    const canvasAgain = container.querySelector('canvas.dam-wh-graph-canvas') as HTMLCanvasElement
    canvasAgain.setPointerCapture = vi.fn()
    await act(async () => {
      for (const type of ['pointerdown', 'pointerup']) {
        const event = new MouseEvent(type, { bubbles: true, clientX: projected.x, clientY: projected.y })
        Object.defineProperty(event, 'pointerId', { value: 1 })
        canvasAgain.dispatchEvent(event)
      }
    })
    await click('返回完整记忆')
    expect(container.querySelector('[aria-label="关系图"]')).toBeNull()
    expect(container.querySelector('[aria-label="记忆导航"]')).toBeNull()
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ query: '', status: '', type: '' }))
  })
  it('routes project-graph nodes to their own scopes without carrying a project session into user memory', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    const graphNodes = [
      { name: 'alpha', title: 'Alpha', type: 'user', scope: 'user', sourceId: 'user', degree: 1 },
      { name: 'project-one', title: 'Project One', type: 'project', scope: 'project', sourceId: '--synthetic--', degree: 1 },
    ]
    const graphEdges = [{ from: 'user:alpha', to: '--synthetic--:project-one', score: 80 }]
    request.mockImplementation(async (name: string, data: any, method?: string) => {
      if (name === 'relatedness.graphAll') return { nodes: graphNodes, edges: graphEdges, thresholds: { weak: 30, strong: 60 } }
      if (name === 'groups.all' && data.sourceId === '--synthetic--') return { ...listing, records: [{ ...record, name: 'project-one', title: 'Project One', scope: 'project', sourceId: '--synthetic--' }] }
      return original(name, data, method)
    })
    const context = {
      setTransform: vi.fn(), clearRect: vi.fn(), beginPath: vi.fn(), moveTo: vi.fn(), lineTo: vi.fn(),
      stroke: vi.fn(), arc: vi.fn(), fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation((() => context) as unknown as typeof HTMLCanvasElement.prototype.getContext)
    vi.spyOn(HTMLCanvasElement.prototype, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 400, width: 640, height: 400, toJSON: () => ({}),
    } as DOMRect)
    vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(1)
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {})
    const positioned = relaxGraph(seedGraph(graphNodes), graphEdges)
    const pick = async (index: number): Promise<void> => {
      const node = positioned[index]!
      const point = projectPoint(rotatePoint(node, -0.22, 0.5016), { width: 640, height: 400, zoom: fitGraphZoom(positioned, { width: 640, height: 400 }) })
      const canvas = container.querySelector('canvas.dam-wh-graph-canvas') as HTMLCanvasElement
      canvas.setPointerCapture = vi.fn()
      await act(async () => {
        for (const type of ['pointerdown', 'pointerup']) {
          const event = new MouseEvent(type, { bubbles: true, clientX: point.x, clientY: point.y })
          Object.defineProperty(event, 'pointerId', { value: 1 })
          canvas.dispatchEvent(event)
        }
      })
    }
    await click('返回关系图')
    await pick(1)
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ sourceId: '--synthetic--', query: 'project-one' }))
    expect(container.textContent).toContain('Project One')
    await click('返回关系图')
    await pick(0)
    const selectedUserCall = request.mock.calls.findLast(([name, data]) => name === 'groups.all' && (data as { query?: string }).query === 'alpha')
    expect(selectedUserCall?.[1]).toMatchObject({ sourceId: 'user', query: 'alpha' })
    expect(selectedUserCall?.[1]).not.toHaveProperty('sessionId')
    expect(container.textContent).toContain('Alpha')
  })
  it('shows a cross-session overview first and keeps the historical timeline available', async () => {
    const request = await setup()
    await click('人物弧光')
    const arc = container.querySelector('[aria-label="人物弧光"]')
    expect(arc).not.toBeNull()
    expect(arc!.textContent).toContain('汇总已保存的记忆 · 3 条当前记忆')
    expect(arc!.textContent).toContain('决定考华科；基础阶段。')
    const timeline = arc!.querySelector('details.dam-wh-arc-timeline') as HTMLDetailsElement
    expect(timeline.open).toBe(false)
    await act(async () => { timeline.open = true })
    expect(timeline.textContent).toContain('来源：个人 2')
    const chapters = Array.from(arc!.querySelectorAll('section.dam-wh-arc-chapter'))
    expect(chapters.map(chapter => chapter.querySelector('h3')!.textContent)).toEqual(['考研 2 条', '未归类 1 条'])
    const titles = Array.from(chapters[0].querySelectorAll('button.dam-wh-arc-title')).map(entry => entry.textContent)
    expect(titles).toEqual(['考研启动', '复习计划'])
    expect(chapters[0].textContent).toContain('取代了 kaoyan-old')
    expect(chapters[1].textContent).toContain('时间未知')
    expect(chapters[1].textContent).toContain('demo')
    expect(request).toHaveBeenCalledWith('arc.view', expect.objectContaining({ scope: 'user' }), 'POST')
    await click('复习计划')
    expect(container.querySelector('[aria-label="人物弧光"]')).toBeNull()
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ query: 'kaoyan-plan' }))
    await click('返回完整记忆')
    await click('人物弧光')
    await click('返回')
    expect(container.querySelector('[aria-label="人物弧光"]')).toBeNull()
  })
  it('shows a manually generated narrative with a link back to its source memory', async () => {
    const request = await setup()
    await click('人物弧光')
    await click('生成概览')
    const narrative = container.querySelector('[aria-label="长期概览"]')!
    expect(narrative.textContent).toContain('目前计划考华中科技大学。')
    expect((container.querySelector('details.dam-wh-arc-classified') as HTMLDetailsElement).open).toBe(false)
    expect(request).toHaveBeenCalledWith('arc.generate', expect.objectContaining({ scope: 'user' }), 'POST')
    await click('考研启动')
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ query: 'kaoyan-start' }))
  })
  it('does not report a source memory missing while its exact list is still loading', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    let release: ((value: unknown) => void) | undefined
    request.mockImplementation(async (name: string, data: any, method?: string) => {
      if (name === 'groups.all' && data.query === 'kaoyan-start') return await new Promise<unknown>(resolve => { release = resolve })
      return original(name, data, method)
    })
    await click('人物弧光')
    await click('考研启动')
    expect(release).toBeDefined()
    expect(container.textContent).toContain('正在读取')
    expect(container.textContent).not.toContain('此记忆当前未出现在记忆库中')
    await act(async () => release!({ ...listing, records: [{ ...record, name: 'kaoyan-start', title: '考研启动', scope: 'user', sourceId: 'user' }], offset: 0, limit: 10 }))
    expect(container.textContent).toContain('考研启动')
  })
  it('removes tier selection and tier labels from the panel', async () => {
    await setup()
    expect(container.querySelector('[aria-label="功能档位"]')).toBeNull()
    expect(Array.from(container.querySelectorAll('summary')).some(item => item.textContent === '档位')).toBe(false)
    const settings = container.querySelector('details.dam-wh-settings > summary') as HTMLElement
    await act(async () => { settings.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await click('存储')
    const drawer = container.querySelector('[role="dialog"][aria-label="存储"]')
    expect(drawer?.textContent).not.toContain('功能档')
    expect(drawer?.textContent).toContain('会话总结（手动与自动）：自动已开启，闲置一小时触发一次')
    expect(drawer?.textContent).toContain('已写入记忆')
  })
  it('shows why a completed summary produced no memory', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    request.mockImplementation(async (name, data, method) => {
      const result = await original(name, data, method)
      return name === 'groups.all' ? { ...(result as object), consolidation: { ...listing.consolidation, lastOutcome: 'nothing-written', lastCreated: 0, lastUpdated: 0, lastSkipped: 0 } } : result
    })
    await click('刷新')
    const settings = container.querySelector('details.dam-wh-settings > summary') as HTMLElement
    await act(async () => { settings.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await click('存储')
    const drawer = container.querySelector('[role="dialog"][aria-label="存储"]')
    expect(drawer?.textContent).toContain('未产生可保存的新记忆，写入 0 条候选')
  })
  it('closes toolbar popovers on outside click and keeps only one open', async () => {
    const request = await setup()
    request.mockImplementation(async (name: string) => {
      if (name === 'consolidation.sessions') return { sessions: [], diagnostics: { captures: 2, routes: 1, agents: 1, autoSummarize: true } }
      return listing
    })
    await click('刷新')
    const find = (label: string) => Array.from(container.querySelectorAll('summary')).find(item => item.textContent === label) as HTMLElement
    const summaryOf = (el: HTMLElement) => el.closest('details') as HTMLDetailsElement

    const summarize = find('总结')
    await act(async () => { summarize.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(summaryOf(summarize).open).toBe(true)
    expect(container.textContent).toContain('内存中 2 个会话')

    // 点另一个工具栏按钮:之前的浮层收起,避免两个浮层重叠。
    const filter = find('筛选')
    await act(async () => { filter.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(summaryOf(summarize).open).toBe(false)
    await act(async () => { filter.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(summaryOf(filter).open).toBe(true)

    // 点空白处:剩下的浮层也收起。
    await act(async () => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
    expect(summaryOf(filter).open).toBe(false)
  })

  it('shows a readable label when the host titles a session with a path', async () => {
    const request = await setup()
    request.mockImplementation(async (name: string) => {
      if (name === 'consolidation.sessions') return { sessions: [{ id: 's9', cwd: 'C:\\Users\\x\\auto-memory', title: '@C:\\Users\\x\\auto-memory', lastActivityAt: Date.now() - 60_000, lines: 2 }] }
      return listing
    })
    await click('刷新')
    const summary = Array.from(container.querySelectorAll('summary')).find(item => item.textContent === '总结') as HTMLElement
    await act(async () => { summary.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    const row = container.querySelector('button.dam-wh-summary-row') as HTMLButtonElement
    expect(row.textContent).toContain('未命名会话 · auto-memory')
    expect(row.textContent).not.toContain('C:\\Users\\x\\auto-memory')
  })

  it('summarizes a recent session from the toolbar popover', async () => {
    const request = await setup()
    let written = 1
    request.mockImplementation(async (name: string) => {
      if (name === 'consolidation.sessions') return { sessions: [{ id: 's1', cwd: 'C:\\Users\\x\\project', title: '帮我记住周三体检', lastActivityAt: Date.now() - 120_000, lines: 3 }] }
      if (name === 'consolidation.run') return { ok: true, written }
      return listing
    })
    await click('刷新')
    const summary = Array.from(container.querySelectorAll('summary')).find(item => item.textContent === '总结') as HTMLElement
    expect(summary).toBeTruthy()
    await act(async () => { summary.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(request).toHaveBeenCalledWith('consolidation.sessions', { limit: 3 }, 'GET')
    const row = container.querySelector('button.dam-wh-summary-row') as HTMLButtonElement
    expect(row.textContent).toContain('帮我记住周三体检')
    expect(row.textContent).not.toContain('C:\\Users\\x\\project')
    expect(row.getAttribute('title')).toBe('C:\\Users\\x\\project')
    expect(row.textContent).toContain('3 行未固化')
    const refreshSummary = container.querySelector('button[aria-label="刷新总结会话"]') as HTMLButtonElement
    expect(refreshSummary).toBeTruthy()
    const callsBeforeRefresh = request.mock.calls.filter(call => call[0] === 'consolidation.sessions').length
    await act(async () => { refreshSummary.click() })
    expect(request.mock.calls.filter(call => call[0] === 'consolidation.sessions').length).toBe(callsBeforeRefresh + 1)
    await act(async () => { row.click() })
    expect(request).toHaveBeenCalledWith('consolidation.run', { sessionId: 's1' }, 'POST')
    expect(container.textContent).toContain('已写入 1 条记忆，可在列表里查看。')
    written = 0
    await act(async () => { (container.querySelector('button.dam-wh-summary-row') as HTMLButtonElement).click() })
    expect(container.textContent).toContain('总结完成，没有新增记忆')
  })

  it('shows last truncation hint on a retained session row, classifies zero-write outcomes, and renders persisted run history in storage drawer', async () => {
    const request = await setup()
    let runReply: Record<string, unknown> = { ok: false, reason: 'truncated' }
    request.mockImplementation(async (name: string) => {
      if (name === 'consolidation.sessions') {
        return {
          sessions: [{
            id: 's-trunc',
            cwd: 'C:\\Users\\x\\project',
            title: '长对话重试测试',
            lastActivityAt: Date.now() - 60_000,
            lines: 30,
            lastFailure: { outcome: 'truncated', at: Date.now() - 30_000, maxTokens: 2048, written: 0 },
          }],
        }
      }
      if (name === 'consolidation.run') return runReply
      if (name === 'groups.all') {
        return {
          ...listing,
          consolidation: {
            ...listing.consolidation,
            lastOutcome: 'truncated',
            lastTrigger: 'manual',
            lastMaxTokens: 2048,
            lastCreated: 0,
            lastUpdated: 0,
            lastSkipped: 0,
            retentionDays: 30,
            recentRuns: [
              { at: 1794000000000, trigger: 'manual', outcome: 'truncated', maxTokens: 2048, created: 0, updated: 0, superseded: 0, skipped: 0 },
            ],
          },
        }
      }
      return listing
    })
    await click('刷新')
    const summary = Array.from(container.querySelectorAll('summary')).find(item => item.textContent === '总结') as HTMLElement
    await act(async () => { summary.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    const row = container.querySelector('button.dam-wh-summary-row') as HTMLButtonElement
    expect(row.textContent).toContain('本会话上次因输出截断，0 条写入（上限 2048），可调整后重试')

    await act(async () => { row.click() })
    expect(container.textContent).toContain('输出被截断，这次没有写入（0 条写入）')

    runReply = { ok: true, written: 0, reason: 'empty', skipDetail: { empty: true } }
    await act(async () => { (container.querySelector('button.dam-wh-summary-row') as HTMLButtonElement).click() })
    expect(container.textContent).toContain('模型返回空结果')

    runReply = { ok: false, reason: 'partial-write-failed', written: 1 }
    await act(async () => { (container.querySelector('button.dam-wh-summary-row') as HTMLButtonElement).click() })
    expect(container.textContent).toContain('部分写入后中断（已写入 1 条）')

    const settings = container.querySelector('details.dam-wh-settings > summary') as HTMLElement
    await act(async () => { settings.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await click('存储')
    const drawer = container.querySelector('[role="dialog"][aria-label="存储"]')!
    expect(drawer.textContent).toContain('最近总结运行记录（1 条）')
    expect(drawer.textContent).toContain('不含对话原文；自动保留 30 天')
  })

  it('uses symmetric standard horizontal padding for the search input without dead icon inset', () => {
    expect(PANEL_CSS).toContain('.dam-wh-search input{')
    expect(PANEL_CSS).toMatch(/\.dam-wh-search input\{[^}]*padding:7px 10px;/)
  })

  it('defines smooth search collapse, crisp button micro-interactions, and drawer/popover fade transitions without sluggish view-switch fade', () => {
    expect(PANEL_CSS).toMatch(/\.dam-wh-search\{[^}]*flex:0 0 auto;[^}]*width:0;[^}]*opacity:0;[^}]*transition:/)
    expect(PANEL_CSS).toContain('.dam-wh-btn:hover:not(:disabled)')
    expect(PANEL_CSS).toContain('.dam-wh-btn:active:not(:disabled)')
    expect(PANEL_CSS).toContain('.dam-wh-icon-btn:hover:not(:disabled)')
    expect(PANEL_CSS).toContain('.dam-wh-icon-btn:active:not(:disabled)')
    expect(PANEL_CSS).toMatch(/\.dam-wh-settings-menu \.dam-wh-btn\{[^}]*border-color:transparent;/)
    expect(PANEL_CSS).toMatch(/\.dam-wh-settings-menu \.dam-wh-btn:hover:not\(:disabled\)\{[^}]*background:var\(--dsw-alias-interactive-bg-hover[^}]*border-color:transparent;[^}]*transform:none;/)
    expect(PANEL_CSS).not.toContain('@keyframes dam-wh-view-in')
    expect(PANEL_CSS).not.toContain('@keyframes dam-wh-view-out')
    expect(PANEL_CSS).toContain('@keyframes dam-wh-drawer-out')
    expect(PANEL_CSS).toContain('@keyframes dam-wh-pop-in')
    expect(PANEL_CSS).toContain('@keyframes dam-wh-pop-out')
    expect(PANEL_CSS).toContain('@keyframes dam-wh-panel-fade')
    expect(PANEL_CSS).toContain('@media (prefers-reduced-motion: reduce)')
  })

  it('switches main views immediately without fade ghosts while still fading out closed drawers and popovers unless reduced motion is requested', async () => {
    await setup(undefined, [], zh, true)
    const rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return {
        x: 16, y: 24, top: 24, left: 16, bottom: 264, right: 416,
        width: 400, height: 240, toJSON: () => ({}),
      } as DOMRect
    })
    const originalMatchMedia = window.matchMedia
    let reduced = false
    window.matchMedia = vi.fn().mockImplementation((query: string) => ({
      matches: reduced && query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      expect(container.querySelector('.dam-wh-view-stage')).not.toBeNull()
      await click('查看完整记忆')
      expect(container.querySelector('.dam-wh-fade-ghost')).toBeNull()
      expect(container.querySelector('[aria-label="关系图"]')).toBeNull()

      const settingsSummary = container.querySelector('details.dam-wh-settings > summary') as HTMLElement
      await act(async () => { settingsSummary.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      await click('存储')
      await click('关闭面板')
      expect(container.querySelector('[role="dialog"][aria-label="存储"]')).toBeNull()
      const drawerGhost = container.querySelector('.dam-wh-fade-ghost--drawer')
      expect(drawerGhost).not.toBeNull()
      expect(drawerGhost?.getAttribute('aria-hidden')).toBe('true')
      expect(drawerGhost?.getAttribute('role')).toBeNull()

      await act(async () => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
      expect(container.querySelector('.dam-wh-fade-ghost--popover')).not.toBeNull()

      for (const ghost of Array.from(container.querySelectorAll('.dam-wh-fade-ghost'))) ghost.remove()
      reduced = true
      await act(async () => { settingsSummary.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
      await act(async () => { document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })) })
      expect(container.querySelector('.dam-wh-fade-ghost')).toBeNull()
    } finally {
      rectSpy.mockRestore()
      window.matchMedia = originalMatchMedia
    }
  })
})

describe('merge history popup (1.0.1)', () => {
  it('shows only the newest three automatic merges and all history on demand', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    const entries = Array.from({ length: 5 }, (_, i) => ({ id: `am-${i}`, target: `merged-${i}`, at: `2026-11-${10+i}T00:00:00Z`, topic: 'test', score: 80, sources: ['a','b'] }))
    request.mockImplementation(async (name, payload, method) => {
      if (name === 'merge.autoScan') return { auto: [], ask: [], entries }
      if (name === 'merge.history') return { entries: [...entries.map(e => ({ ...e, title: e.target, kind: 'automatic', body: 'merged text', available: true, canUndo: true })), { id: 'manual', title: 'Manual history', target: 'manual', at: '', kind: 'historical', sources: ['c','d'], body: 'manual text', available: true, canUndo: false }] }
      return original(name, payload, method)
    })
    await click('重复与合并')
    const section = container.querySelector('[aria-label="自动合并"]')!
    expect(section.textContent).toContain('merged-4')
    expect(section.textContent).toContain('merged-2')
    expect(section.textContent).not.toContain('merged-0')
    expect(section.textContent!.indexOf('merged-4')).toBeLessThan(section.textContent!.indexOf('merged-3'))
    await click('查看全部合并')
    const popup = container.querySelector('[role="dialog"][aria-label="全部合并记忆"]')!
    expect(popup.textContent).toContain('merged-0')
    expect(popup.textContent).toContain('Manual history')
    await act(async () => popup.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(container.querySelector('[aria-label="全部合并记忆"]')).not.toBeNull()
    await act(async () => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    expect(container.querySelector('[aria-label="全部合并记忆"]')).toBeNull()
    await click('查看全部合并'); await click('关闭合并记录')
    expect(container.querySelector('[aria-label="全部合并记忆"]')).toBeNull()
    await click('查看全部合并')
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(container.querySelector('[aria-label="全部合并记忆"]')).toBeNull()
    expect(container.querySelector('[aria-label="自动合并"]')).not.toBeNull()
  })
})

describe('scope badges, quick source filtering, and summarize model selector (issue #10)', () => {
  it('labels global vs project memory cards with data-scope and filters quickly by source', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    const allRows = [
      { ...record, name: 'global-one', title: '全局偏好', scope: 'user' as const, sourceId: 'user', origin: '全局记忆' },
      { ...record, name: 'proj-one', title: '项目构建说明', scope: 'project' as const, sourceId: 'proj-demo', origin: 'demo-app', originPath: 'C:\\work\\demo-app' },
      { ...record, name: 'proj-two', title: '第二项目部署', scope: 'project' as const, sourceId: 'proj-web', origin: 'web-app', originPath: 'C:\\work\\web-app' },
    ]
    const sources = [
      { sourceId: 'user', scope: 'user' as const, label: '全局记忆', count: 1 },
      { sourceId: 'proj-demo', scope: 'project' as const, label: 'demo-app', path: 'C:\\work\\demo-app', count: 1 },
      { sourceId: 'proj-web', scope: 'project' as const, label: 'web-app', path: 'C:\\work\\web-app', count: 1 },
    ]
    request.mockImplementation(async (name, payload, method) => {
      if (name === 'groups.all') {
        const args = payload as { sourceId?: string; offset?: number; limit?: number }
        const filtered = allRows.filter(item => {
          if (!args.sourceId) return true
          if (args.sourceId === 'user') return item.scope === 'user'
          if (args.sourceId === 'project') return item.scope === 'project'
          return item.sourceId === args.sourceId
        })
        return { ...listing, records: filtered, total: filtered.length, sources, offset: args.offset ?? 0, limit: args.limit ?? 10 }
      }
      return original(name, payload, method)
    })

    await click('刷新')
    const cards = Array.from(container.querySelectorAll<HTMLElement>('.dam-wh-groups .dam-wh-group'))
    expect(cards).toHaveLength(3)
    expect(cards[0]?.dataset.scope).toBe('user')
    expect(cards[0]?.dataset.projectColor).toBeUndefined()
    expect(cards[0]?.textContent).toContain('全局记忆')
    expect(cards[1]?.dataset.scope).toBe('project')
    expect(cards[1]?.textContent).toContain('项目 · demo-app')
    expect(cards[1]?.querySelector('.dam-wh-badge--scope-project')?.getAttribute('title')).toBe('C:\\work\\demo-app')
    expect(cards[2]?.dataset.scope).toBe('project')
    expect(cards[2]?.textContent).toContain('项目 · web-app')
    // 不同项目分配不同的颜色槽位
    expect(cards[1]?.dataset.projectColor).toBeTruthy()
    expect(cards[2]?.dataset.projectColor).toBeTruthy()
    expect(cards[1]?.dataset.projectColor).not.toBe(cards[2]?.dataset.projectColor)

    const getSourceSelect = () => container.querySelector<HTMLButtonElement>('details.dam-wh-filter [aria-label="筛选来源"]')!
    const getProjectSelect = () => container.querySelector<HTMLButtonElement>('details.dam-wh-filter [aria-label="筛选项目"]')
    const filterSummary = () => getSourceSelect().closest('details')!.querySelector('summary')
    expect(getSourceSelect()).not.toBeNull()
    expect(getProjectSelect()).toBeNull()
    expect(container.querySelector('details.dam-wh-filter [aria-label="筛选类型"]')).toBeNull()

    await field('筛选来源', 'project')
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ sourceId: 'project' }))
    expect(getProjectSelect()).not.toBeNull()
    await act(async () => { getProjectSelect()!.click() })
    const projectList = container.querySelector('[role="listbox"][aria-label="筛选项目"]')!
    expect(Array.from(projectList.querySelectorAll<HTMLElement>('[role="option"]')).map(o => o.dataset.value)).toEqual(['project', 'proj-demo', 'proj-web'])
    await act(async () => { getProjectSelect()!.click() })

    await field('筛选项目', 'proj-demo')
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ sourceId: 'proj-demo' }))
    expect(getSourceSelect().dataset.value).toBe('project')
    expect(getProjectSelect()?.dataset.value).toBe('proj-demo')
    expect(filterSummary()?.textContent).toBe('筛选 · 已启用')
    expect(container.querySelectorAll('.dam-wh-groups .dam-wh-group')).toHaveLength(1)
    expect(container.textContent).toContain('项目构建说明')
    expect(container.textContent).not.toContain('全局偏好')

    await field('筛选项目', 'project')
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ sourceId: 'project' }))
    expect(getSourceSelect().dataset.value).toBe('project')
    expect(getProjectSelect()?.dataset.value).toBe('project')

    await field('筛选来源', 'user')
    expect(request).toHaveBeenCalledWith('groups.all', expect.objectContaining({ sourceId: 'user' }))
    expect(getProjectSelect()).toBeNull()
    expect(container.querySelectorAll('.dam-wh-groups .dam-wh-group')).toHaveLength(1)
    expect(container.textContent).toContain('全局偏好')

    await click('清除筛选')
    expect(getSourceSelect().dataset.value).toBe('')
    expect(getProjectSelect()).toBeNull()
    expect(filterSummary()?.textContent).toBe('筛选')
  })

  it('lets the user select a dedicated summarize model, persists via consolidation.modelSet, and warns when unavailable', async () => {
    const request = await setup()
    const original = request.getMockImplementation()!
    let modelState = {
      settingsSelection: null as { provider: string; model: string } | null,
      configSelection: null as { provider: string; model: string } | null,
      effectiveSource: 'session' as 'session' | 'settings' | 'config',
      effectiveModel: null as { provider: string; model: string } | null,
      availableModels: [
        { provider: 'deepseek', providerName: 'DeepSeek', id: 'deepseek-chat', name: 'DeepSeek Chat' },
        { provider: 'openai', providerName: 'OpenAI', id: 'gpt-4o-mini', name: 'GPT-4o Mini' },
      ],
      catalogAvailable: true,
      effectiveModelAvailable: true,
    }
    request.mockImplementation(async (name, payload, method) => {
      if (name === 'consolidation.sessions') {
        return {
          sessions: [{ id: 's1', cwd: 'C:\\work\\demo', title: '测试会话', lastActivityAt: Date.now() - 60_000, lines: 4 }],
          modelState,
        }
      }
      if (name === 'consolidation.modelSet') {
        const body = payload as { provider: string | null; model: string | null }
        modelState = {
          ...modelState,
          settingsSelection: body.provider && body.model ? { provider: body.provider, model: body.model } : null,
          effectiveSource: body.provider && body.model ? 'settings' : 'session',
          effectiveModel: body.provider && body.model ? { provider: body.provider, model: body.model } : null,
          effectiveModelAvailable: true,
        }
        return modelState
      }
      if (name === 'consolidation.run') {
        return { ok: false, reason: 'configured-model-unavailable', model: 'removed/old-mini' }
      }
      if (name === 'groups.all') {
        return {
          ...listing,
          consolidation: {
            ...listing.consolidation,
            modelStrategy: modelState.effectiveModel
              ? { source: modelState.effectiveSource, ...modelState.effectiveModel }
              : { source: 'session' },
          },
        }
      }
      return original(name, payload, method)
    })

    await click('刷新')
    const summary = Array.from(container.querySelectorAll('summary')).find(item => item.textContent === '总结') as HTMLElement
    await act(async () => { summary.dispatchEvent(new MouseEvent('click', { bubbles: true })) })

    const modelSelect = container.querySelector<HTMLButtonElement>('[aria-label="总结模型"]')!
    expect(modelSelect).not.toBeNull()
    expect(modelSelect.dataset.value).toBe('')

    await field('总结模型', 'deepseek\u001fdeepseek-chat')
    expect(request).toHaveBeenCalledWith('consolidation.modelSet', { provider: 'deepseek', model: 'deepseek-chat' }, 'POST')
    expect(container.textContent).toContain('已保存总结模型：deepseek / deepseek-chat')

    // 存储抽屉同步展示当前锁定的总结模型策略
    const settings = container.querySelector('details.dam-wh-settings > summary') as HTMLElement
    await act(async () => { settings.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await click('存储')
    const drawer = container.querySelector('[role="dialog"][aria-label="存储"]')!
    expect(drawer.textContent).toContain('总结模型：已锁定 deepseek / deepseek-chat（面板设置）')

    // 当已选模型不可用时，展示醒目告警且手动总结明确告知不回退到会话模型
    modelState = {
      ...modelState,
      settingsSelection: { provider: 'removed', model: 'old-mini' },
      effectiveSource: 'settings',
      effectiveModel: { provider: 'removed', model: 'old-mini' },
      effectiveModelAvailable: false,
    }
    await act(async () => { summary.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="刷新总结会话"]')?.click() })
    expect(container.textContent).toContain('当前不可用，已暂停总结以避免误用当前会话模型')
    await act(async () => { container.querySelector<HTMLButtonElement>('button.dam-wh-summary-row')?.click() })
    expect(container.textContent).toContain('removed/old-mini')
    expect(container.textContent).toContain('避免误用当前会话模型')

    Object.assign(modelState, {
      settingsSelection: null, effectiveModel: null, effectiveModelAvailable: false,
      unavailableReason: 'settings-invalid', warning: '设置损坏，已暂停总结。',
    })
    await act(async () => { container.querySelector<HTMLButtonElement>('button[aria-label="刷新总结会话"]')?.click() })
    expect(container.querySelector('.dam-wh-summary-model [role="alert"]')?.textContent).toBe('设置损坏，已暂停总结。')
    expect(container.querySelector('[aria-label="总结模型"]')?.textContent).toContain('设置异常，已暂停总结')
    expect(container.textContent).not.toContain('默认跟随当前会话模型')
  })

  it('caps inline graph legend items when there are more than 3 projects and toggles source focus', async () => {
    const request = await setup(undefined, [], zh, true)
    const original = request.getMockImplementation()!
    const manySources = [
      { sourceId: 'user', scope: 'user' as const, label: '全局记忆', count: 1 },
      { sourceId: 'proj-a', scope: 'project' as const, label: 'alpha', count: 3 },
      { sourceId: 'proj-b', scope: 'project' as const, label: 'beta', count: 2 },
      { sourceId: 'proj-c', scope: 'project' as const, label: 'gamma', count: 1 },
      { sourceId: 'proj-d', scope: 'project' as const, label: 'delta', count: 1 },
    ]
    request.mockImplementation(async (name, payload, method) => {
      if (name === 'groups.all') return { ...listing, sources: manySources }
      if (name === 'relatedness.graphAll') {
        return {
          nodes: [
            { name: 'u1', title: '全局项', type: 'user', scope: 'user', sourceId: 'user', degree: 1 },
            { name: 'a1', title: 'A1', type: 'project', scope: 'project', sourceId: 'proj-a', degree: 1 },
            { name: 'a2', title: 'A2', type: 'project', scope: 'project', sourceId: 'proj-a', degree: 1 },
            { name: 'b1', title: 'B1', type: 'project', scope: 'project', sourceId: 'proj-b', degree: 1 },
            { name: 'c1', title: 'C1', type: 'project', scope: 'project', sourceId: 'proj-c', degree: 1 },
            { name: 'd1', title: 'D1', type: 'project', scope: 'project', sourceId: 'proj-d', degree: 1 },
          ],
          edges: [],
          thresholds: { weak: 20, strong: 60 },
        }
      }
      return original(name, payload, method)
    })

    await click('刷新')
    const legend = container.querySelector('[aria-label="关系图颜色图例"]')!
    expect(legend).not.toBeNull()
    expect(legend.textContent).toContain('全局记忆')
    expect(legend.textContent).toContain('项目 · alpha')
    expect(legend.textContent).toContain('项目 · beta')
    expect(legend.textContent).toContain('+2 个项目')

    // 点击全局记忆图例切换聚焦
    const globalBtn = Array.from(legend.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('全局记忆'))!
    await act(async () => { globalBtn.click() })
    expect(globalBtn.getAttribute('aria-pressed')).toBe('true')
    await act(async () => { globalBtn.click() })
    expect(globalBtn.getAttribute('aria-pressed')).toBe('false')

    // 展开溢出浮层：仅列出未在顶栏平铺的其余项目（不重复全局和前两个项目）
    const moreBtn = legend.querySelector<HTMLButtonElement>('[aria-label="展开更多项目图例"]')!
    await act(async () => { moreBtn.click() })
    const popover = container.querySelector('[aria-label="更多项目图例"]')!
    expect(popover).not.toBeNull()
    expect(popover.textContent).not.toContain('全局记忆')
    expect(popover.textContent).not.toContain('项目 · alpha')
    expect(popover.textContent).not.toContain('项目 · beta')
    expect(popover.textContent).toContain('项目 · gamma')
    expect(popover.textContent).toContain('项目 · delta')
    const gammaItem = Array.from(popover.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.includes('项目 · gamma'))!
    await act(async () => { gammaItem.click() })
    expect(container.querySelector('[aria-label="更多项目图例"]')).toBeNull()
    expect(moreBtn.getAttribute('aria-pressed')).toBe('true')
    // 选中溢出项目后，顶栏按钮直接显示该项目名称，再次取消后恢复 +2 个项目
    expect(moreBtn.textContent).toContain('项目 · gamma')
    expect(moreBtn.textContent).not.toContain('+2 个项目')

    await act(async () => { moreBtn.click() })
    const gammaAgain = Array.from(container.querySelectorAll<HTMLButtonElement>('[aria-label="更多项目图例"] button')).find(b => b.textContent?.includes('项目 · gamma'))!
    await act(async () => { gammaAgain.click() })
    expect(moreBtn.getAttribute('aria-pressed')).toBe('false')
    expect(moreBtn.textContent).toContain('+2 个项目')
  })
})
