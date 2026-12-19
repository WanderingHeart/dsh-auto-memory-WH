/** Production routes with a synthetic authenticated carrier; real Desktop auth is a separate gate. */
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { MemoryStore } from '../src/store.ts'
import { registerMemoryApi } from '../src/memory-api.ts'
import { renderMemoryIndexDetail } from '../src/prompt.ts'
import type { Config } from '../src/index.ts'
let root: string, store: MemoryStore
let routes: Map<string, (r: Request) => Promise<Response>>
let cwd: string, other: string
const sample = { scope: 'project', sessionId: 's1', name: 'alpha', description: 'synthetic description', body: 'synthetic body', type: 'project', expectedRevision: null }
function mount(enableUserScope = true, authenticated = true) {
  routes = new Map()
  const connection = { requestRejection: authenticated ? (r: Request) => r.headers.has('deny') ? 403 : undefined : undefined,
    fetch: { register: (route: { path: string; fetch: (r: Request) => Promise<Response> }) => { routes.set(route.path.split('/').pop()!, route.fetch); return () => {} } } }
  registerMemoryApi({ get: () => connection } as unknown as Context, store, root, { maxBytes: 4096, enableUserScope, resolveProject: id => ({ s1: cwd, s2: other } as Record<string, string>)[id], listProjects: () => [{ id: 's1', cwd }, { id: 's2', cwd: other }, { id: 'stale', cwd }] })
}
async function call(route: string, data: Record<string, unknown>, method = 'POST', headers: Record<string, string> = {}) {
  const url = 'http://local/api/auto-memory-wh/' + route
  const request = method === 'GET' ? new Request(url + '?' + new URLSearchParams(data as Record<string, string>), { headers }) : new Request(url, { method, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(data) })
  const response = await routes.get(route)!(request)
  return { status: response.status, data: await response.json() as any }
}
beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), 'wh-api-')); cwd = join(root, 'synthetic-project'); other = join(root, 'another-project'); store = new MemoryStore(root); mount() })
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })
describe('WH management boundary', () => {
  it('lists only host-confirmed active project sessions', async () => {
    const active = await call('sessions.active', {}, 'GET')
    expect(active.status).toBe(200)
    expect(active.data.sessions).toEqual([{ id: 's1', cwd }, { id: 's2', cwd: other }])
    expect((await call('sessions.active', { cwd }, 'GET')).status).toBe(400)
    expect((await call('sessions.active', {}, 'GET', { deny: '1' })).status).toBe(403)
  })
  it('requires carrier authentication and fails closed without it', async () => {
    expect((await call('memory.write', sample, 'POST', { deny: '1' })).status).toBe(403)
    mount(true, false)
    expect((await call('memory.write', sample)).status).toBe(503)
    expect(await store.read('alpha', 'project', cwd)).toBeNull()
  })
  it('supports DSH 0.3.x connection.admit authentication and fails closed on rejections or malformed responses', async () => {
    routes = new Map()
    const connection = {
      admit: (r: Request) => {
        if (r.headers.has('deny-401')) return { rejection: 401 }
        if (r.headers.has('deny-403')) return { rejection: 403 }
        if (r.headers.has('malformed')) return {}
        return { peer: { principal: { kind: 'owner' } } }
      },
      fetch: { register: (route: { path: string; fetch: (r: Request) => Promise<Response> }) => { routes.set(route.path.split('/').pop()!, route.fetch); return () => {} } },
    }
    registerMemoryApi({ get: () => connection } as unknown as Context, store, root, { maxBytes: 4096, enableUserScope: true, resolveProject: id => ({ s1: cwd } as Record<string, string>)[id], listProjects: () => [{ id: 's1', cwd }] })
    expect((await call('sessions.active', {}, 'GET')).status).toBe(200)
    expect((await call('sessions.active', {}, 'GET', { 'deny-401': '1' })).status).toBe(401)
    expect((await call('sessions.active', {}, 'GET', { 'deny-403': '1' })).status).toBe(403)
    expect((await call('sessions.active', {}, 'GET', { malformed: '1' })).status).toBe(403)
  })
  it('rejects unknown sessions, arbitrary cwd, status grants and retired bulk/import routes', async () => {
    expect((await call('memory.write', { ...sample, sessionId: 'unknown' })).status).toBe(403)
    expect((await call('memory.write', { ...sample, cwd: other })).status).toBe(400)
    expect((await call('memory.write', { ...sample, status: 'verified' })).status).toBe(400)
    expect([...routes.keys()].some(name => /claude|delete_all|prune/.test(name))).toBe(false)
  })
  it('candidate creation, explicit review, metadata preservation and stale editor conflict', async () => {
    const created = await call('memory.write', sample)
    expect(created.status).toBe(200); expect(created.data.record.status).toBe('candidate')
    const target = { scope: 'project', sessionId: 's1', name: 'alpha', expectedRevision: created.data.record.revision }
    expect((await call('memory.review', { ...target, status: 'verified', confirm: false })).status).toBe(400)
    const reviewed = await call('memory.review', { ...target, status: 'verified', confirm: true })
    expect(reviewed.data.record.status).toBe('verified')
    expect(renderMemoryIndexDetail(store, { maxBytes: 4096, enableUserScope: false } as Config, cwd).injected).toEqual(['alpha'])
    const patched = await call('memory.patch', { ...target, expectedRevision: reviewed.data.record.revision, pinned: true })
    expect(patched.data.record.status).toBe('verified')
    expect((await call('memory.write', { ...sample, body: 'stale replacement', expectedRevision: created.data.record.revision })).status).toBe(409)
    expect((await store.read('alpha', 'project', cwd))?.body).toBe('synthetic body')
    const changed = await call('memory.write', { ...sample, title: 'changed title', expectedRevision: patched.data.record.revision })
    expect(changed.data.record.status).toBe('candidate')
  })
  it('hides superseded records from the default list but keeps them filterable', async () => {
    const created = await call('memory.write', sample)
    const successor = await call('memory.write', { ...sample, name: 'beta', description: 'successor description' })
    await store.supersede('alpha', 'project', cwd, created.data.record.revision, 'beta')
    const listed = await call('groups.list', { scope: 'project', sessionId: 's1' }, 'GET')
    expect(listed.data.records.map((r: { name: string }) => r.name)).toEqual(['beta'])
    const filtered = await call('groups.list', { scope: 'project', sessionId: 's1', status: 'superseded' }, 'GET')
    expect(filtered.data.records.map((r: { name: string }) => r.name)).toEqual(['alpha'])
    expect(successor.status).toBe(200)
  })
  it('keeps superseded and disabled records out of the relationship graph', async () => {
    const old = await call('memory.write', sample)
    await call('memory.write', { ...sample, name: 'successor', description: 'current memory' })
    const muted = await call('memory.write', { ...sample, name: 'muted', description: 'disabled memory' })
    await store.supersede('alpha', 'project', cwd, old.data.record.revision, 'successor')
    await call('memory.patch', { scope: 'project', sessionId: 's1', name: 'muted', expectedRevision: muted.data.record.revision, disabled: true })
    const graph = await call('relatedness.graph', { scope: 'project', sessionId: 's1' })
    expect(graph.status).toBe(200)
    expect(graph.data.nodes.map((node: { name: string }) => node.name)).toEqual(['successor'])
    expect(graph.data.edges).toHaveLength(0)
    expect((await call('groups.list', { scope: 'project', sessionId: 's1', status: 'superseded' }, 'GET')).data.records).toHaveLength(1)
  })
  it('combines verified sources without a session selector and routes same-name records by source', async () => {
    await store.write({ name: 'shared', description: 'user summary', body: 'personal memory', type: 'user', status: 'verified' }, 'user')
    await store.write({ name: 'shared', description: 'project summary', body: 'project memory', type: 'project', status: 'verified' }, 'project', cwd)
    const listed = await call('groups.all', {}, 'GET')
    expect(listed.status).toBe(200)
    expect(listed.data.records.filter((record: { name: string }) => record.name === 'shared').map((record: { sourceId: string }) => record.sourceId).sort()).toHaveLength(2)
    const project = listed.data.records.find((record: { scope: string }) => record.scope === 'project')
    expect(project.sourceId).toMatch(/^--/)
    const read = await call('memory.read', { scope: 'project', sourceId: project.sourceId, name: 'shared' }, 'GET')
    expect(read.status).toBe(200)
    expect(JSON.stringify(read.data)).toContain('project memory')
    expect((await call('memory.read', { scope: 'project', sourceId: '--unknown--', name: 'shared' }, 'GET')).status).toBe(403)
    const filtered = await call('groups.all', { sourceId: project.sourceId }, 'GET')
    expect(filtered.data.records.map((record: { scope: string }) => record.scope)).toEqual(['project'])
    const graph = await call('relatedness.graphAll', { threshold: 30 })
    expect(graph.status).toBe(200)
    expect(graph.data.nodes.filter((node: { name: string }) => node.name === 'shared')).toHaveLength(2)
    expect(new Set(graph.data.nodes.map((node: { sourceId: string }) => node.sourceId)).size).toBe(2)
  })
  it('links cross-field content while metadata alone cannot create a graph edge', async () => {
    await store.write({ name: 'alpha', title: 'memory deployment', description: 'release pipeline', body: 'deploy the memory plugin', type: 'reference' }, 'user')
    await store.write({ name: 'beta', title: 'plugin release', description: 'memory deployment checklist', body: 'the release pipeline deploys the plugin', type: 'reference' }, 'user')
    await store.write({ name: 'gamma', title: 'gardening notes', description: 'plant tomatoes', body: 'water basil seedlings', type: 'reference' }, 'user')
    const graph = await call('relatedness.graphAll', {})
    expect(graph.status).toBe(200)
    expect(graph.data.nodes).toHaveLength(3)
    expect(graph.data.edges).toHaveLength(1)
    expect(graph.data.edges[0].score).toBeGreaterThanOrEqual(20)
    expect(graph.data.thresholds.weak).toBe(20)
  })
  it('orders the full memory list by latest update across sources', async () => {
    await store.write({ name: 'middle', description: 'middle memory', body: 'middle body', type: 'project', status: 'verified', createdMs: 100, updatedMs: 300 }, 'project', cwd)
    await store.write({ name: 'newest', description: 'newest memory', body: 'newest body', type: 'user', status: 'verified', createdMs: 200, updatedMs: 400 }, 'user')
    await store.write({ name: 'oldest', description: 'oldest memory', body: 'oldest body', type: 'user', status: 'verified', createdMs: 50, updatedMs: 100 }, 'user')
    const listed = await call('groups.all', {}, 'GET')
    expect(listed.data.records.map((item: { name: string }) => item.name)).toEqual(['newest', 'middle', 'oldest'])
  })
  it('enforces user disable and per-project reads, exports and pagination', async () => {
    await call('memory.write', sample); await call('memory.write', { ...sample, name: 'beta' })
    const page = await call('groups.list', { scope: 'project', sessionId: 's1', limit: 1, offset: 1 }, 'GET')
    expect(page.data.total).toBe(2); expect(page.data.records).toHaveLength(1); expect(page.data.records[0].body).toBeUndefined()
    expect((await call('groups.list', { scope: 'project', sessionId: 's2' }, 'GET')).data.total).toBe(0)
    expect((await call('memory.read', { scope: 'project', sessionId: 's2', name: 'alpha' }, 'GET')).status).toBe(404)
    const exported = await call('export.markdown', { scope: 'project', sessionId: 's1' }, 'GET')
    expect(exported.data.files).toHaveLength(2); expect(exported.data.includesAudit).toBe(false)
    expect(exported.data.files[0].bytes).toBe(Buffer.byteLength(exported.data.files[0].content))
    mount(false); expect((await call('groups.list', { scope: 'user' }, 'GET')).status).toBe(403)
  })
  it('archives with CAS and refuses altered archive hash', async () => {
    const created = await call('memory.write', sample)
    const deleted = await call('memory.delete', { scope: 'project', sessionId: 's1', name: 'alpha', expectedRevision: created.data.record.revision })
    expect(deleted.status).toBe(200)
    const archive = (await call('archive.list', { scope: 'project', sessionId: 's1' }, 'GET')).data.archives[0]
    expect(archive.id).toBe(deleted.data.archiveId)
    const restore = { scope: 'project', sessionId: 's1', id: archive.id, expectedHash: archive.hash }
    expect((await call('archive.restore', { ...restore, expectedHash: '0'.repeat(64) })).status).toBe(409)
    expect((await call('archive.restore', restore)).status).toBe(200)
    expect((await store.read('alpha', 'project', cwd))?.body).toBe('synthetic body')
  })
  it('rejects oversized requests without partial writes', async () => {
    expect((await call('memory.write', { ...sample, body: 'x'.repeat(40000) })).status).toBe(413)
    expect(await store.read('alpha', 'project', cwd)).toBeNull()
  })
})

describe('merge suggestions and merge apply', () => {
  async function seed() {
    for (const [name, body] of [['ts-build', 'typescript build pipeline uses esbuild bundling'], ['ts-build-notes', 'typescript build pipeline also bundles tests with esbuild']] as const) {
      await store.write({ name, description: body, body, type: 'reference', status: 'verified' }, 'project', cwd)
    }
    const first = (await store.read('ts-build', 'project', cwd))!
    const second = (await store.read('ts-build-notes', 'project', cwd))!
    return [{ name: first.name, revision: first.revision }, { name: second.name, revision: second.revision }]
  }
  it('suggests clusters and requires confirmation', async () => {
    const members = await seed()
    const suggest = await call('memory.mergeSuggest', { scope: 'project', sessionId: 's1', minShared: 2 })
    expect(suggest.status).toBe(200)
    expect(suggest.data.clusters).toHaveLength(1)
    expect(suggest.data.clusters[0].suggestedName).toBeTruthy()
    const refused = await call('memory.merge', { scope: 'project', sessionId: 's1', name: 'ts-merged', type: 'reference', members })
    expect(refused.status).toBe(400)
    expect(await store.read('ts-merged', 'project', cwd)).toBeNull()
  })
  it('creates a candidate target, supersedes sources and writes an audit event', async () => {
    const members = await seed()
    const applied = await call('memory.merge', { scope: 'project', sessionId: 's1', name: 'ts-merged', type: 'reference', members, confirm: true })
    expect(applied.status).toBe(200)
    expect(applied.data.target.status).toBe('candidate')
    const first = (await store.read('ts-build', 'project', cwd))!
    const second = (await store.read('ts-build-notes', 'project', cwd))!
    expect(first).toMatchObject({ status: 'superseded', supersededBy: 'ts-merged' })
    expect(second).toMatchObject({ status: 'superseded', supersededBy: 'ts-merged' })
    const merged = (await store.read('ts-merged', 'project', cwd))!
    expect(merged.body).toContain('## 来自 ts-build')
    expect(merged.body).toContain('## 来自 ts-build-notes')
    expect(merged.status).toBe('candidate')
    const audit = await (await import('../src/audit-log.ts')).readAudit(root)
    expect(audit.some(entry => entry.kind === 'merge_apply' && entry.target === 'ts-merged')).toBe(true)
  })
  it('ignores superseded records when scanning for duplicates and clusters', async () => {
    await seed()
    const first = (await store.read('ts-build', 'project', cwd))!
    await store.supersede('ts-build', 'project', cwd, first.revision!, 'ts-build-notes')
    const duplicates = await call('memory.duplicates', { scope: 'project', sessionId: 's1', threshold: 0.8 })
    expect(duplicates.status).toBe(200)
    expect(duplicates.data.groups).toHaveLength(0)
    const suggest = await call('memory.mergeSuggest', { scope: 'project', sessionId: 's1', minShared: 2 })
    expect(suggest.status).toBe(200)
    expect(suggest.data.clusters).toHaveLength(0)
  })
  it('skips stale superseded members instead of aborting the whole merge', async () => {
    await seed()
    const stale = (await store.read('ts-build', 'project', cwd))!
    await store.supersede('ts-build', 'project', cwd, stale.revision!, 'ts-build-notes')
    const notes = (await store.read('ts-build-notes', 'project', cwd))!
    const applied = await call('memory.merge', { scope: 'project', sessionId: 's1', name: 'ts-merged', type: 'reference', members: [{ name: stale.name, revision: stale.revision }, { name: notes.name, revision: notes.revision }], confirm: true })
    expect(applied.status).toBe(200)
    expect(applied.data.target).toBeNull()
    expect(applied.data.skipped).toContain('ts-build')
    expect(await store.read('ts-merged', 'project', cwd)).toBeNull()
  })
  it('merges the active members when one source is already superseded', async () => {
    await seed()
    await store.write({ name: 'ts-build-extra', description: 'typescript build pipeline extra notes', body: 'typescript build pipeline extra notes', type: 'reference', status: 'verified' }, 'project', cwd)
    const extra = (await store.read('ts-build-extra', 'project', cwd))!
    const first = (await store.read('ts-build', 'project', cwd))!
    await store.supersede('ts-build', 'project', cwd, first.revision!, 'ts-build-notes')
    const notes = (await store.read('ts-build-notes', 'project', cwd))!
    const applied = await call('memory.merge', { scope: 'project', sessionId: 's1', name: 'ts-merged', type: 'reference', members: [{ name: first.name, revision: first.revision }, { name: notes.name, revision: notes.revision }, { name: extra.name, revision: extra.revision }], confirm: true })
    expect(applied.status).toBe(200)
    expect(applied.data.target).not.toBeNull()
    expect(applied.data.merged.sort()).toEqual(['ts-build-extra', 'ts-build-notes'])
    expect(applied.data.skipped).toContain('ts-build')
  })
})

describe('process metrics route', () => {
  it('reports in-process write counters and storage snapshot', async () => {
    await store.write({ name: 'metrics-one', description: 'metrics sample', body: 'metrics sample body', type: 'reference', status: 'verified' }, 'project', cwd)
    const res = await call('memory.metrics', { scope: 'project', sessionId: 's1' })
    expect(res.status).toBe(200)
    expect(res.data.metrics.writes).toBeGreaterThanOrEqual(1)
    expect(res.data.metrics.avgWriteMs).toBeGreaterThanOrEqual(0)
    expect(res.data.audit).toMatchObject({ degraded: false })
    expect(res.data.storage.root).toBe(root)
  })
})

describe('transfer routes', () => {
  it('exports a checksummed package and plans an import', async () => {
    await store.write({ name: 'wire-alpha', description: 'wire sample', body: 'wire body', type: 'reference', status: 'verified' }, 'project', cwd)
    const exported = await call('export.package', { scope: 'project', sessionId: 's1' })
    expect(exported.status).toBe(200)
    expect(exported.data.format).toBe('wh-memory-export')
    expect(exported.data.checksum).toMatch(/^[0-9a-f]{64}$/)
    const planned = await call('import.plan', { scope: 'project', sessionId: 's1', package: exported.data })
    expect(planned.status).toBe(200)
    expect(planned.data.skipped).toContain('wire-alpha')
    const refused = await call('import.apply', { scope: 'project', sessionId: 's1', package: exported.data })
    expect(refused.status).toBe(400)
  })
  it('can keep both sides when an import conflicts with reviewed content', async () => {
    await store.write({ name: 'wire-alpha', description: 'wire sample', body: 'wire body', type: 'reference', status: 'verified' }, 'project', cwd)
    const exported = await call('export.package', { scope: 'project', sessionId: 's1' })
    const { exportChecksum } = await import('../src/transfer.ts')
    const changed = { ...exported.data, records: (exported.data.records as Array<Record<string, unknown>>).map(record => record.name === 'wire-alpha' ? { ...record, body: 'wire body from another device' } : record) }
    changed.checksum = exportChecksum(changed.records as never, 'project')
    const forked = await call('import.apply', { scope: 'project', sessionId: 's1', package: changed, approvedChecksum: changed.checksum, onConflict: 'fork' })
    expect(forked.status).toBe(200)
    expect(forked.data.conflicts).toEqual([])
    expect(forked.data.forked).toHaveLength(1)
    expect((await store.read('wire-alpha', 'project', cwd))?.body).toBe('wire body')
    expect((await store.read(forked.data.forked[0], 'project', cwd))?.body).toBe('wire body from another device')
  })
})

describe('scope metadata, source filtering, and summarize model routes (issue #10)', () => {
  it('returns origin labels, disambiguated project sources, and filters by user / all projects / specific project', async () => {
    const dupA = join(root, 'team-a', 'app')
    const dupB = join(root, 'team-b', 'app')
    await store.write({ name: 'global-pref', description: 'global preference', body: 'use Chinese', type: 'user', status: 'verified' }, 'user')
    await store.write({ name: 'proj-a-note', description: 'project a fact', body: 'team a body', type: 'project', status: 'verified' }, 'project', dupA)
    await store.write({ name: 'proj-b-note', description: 'project b fact', body: 'team b body', type: 'reference', status: 'verified' }, 'project', dupB)

    const all = await call('groups.all', {}, 'GET')
    expect(all.status).toBe(200)
    expect(all.data.total).toBe(3)
    expect(all.data.sources).toHaveLength(3)
    const userSource = all.data.sources.find((s: { scope: string }) => s.scope === 'user')
    expect(userSource).toMatchObject({ sourceId: 'user', scope: 'user', label: '全局记忆', count: 1 })
    const projectLabels = all.data.sources.filter((s: { scope: string }) => s.scope === 'project').map((s: { label: string }) => s.label).sort()
    expect(projectLabels).toEqual(['team-a/app', 'team-b/app'])

    const globalRow = all.data.records.find((r: { name: string }) => r.name === 'global-pref')
    expect(globalRow).toMatchObject({ scope: 'user', sourceId: 'user', origin: '全局记忆' })
    expect(globalRow.originPath).toBeUndefined()
    const projARow = all.data.records.find((r: { name: string }) => r.name === 'proj-a-note')
    expect(projARow).toMatchObject({ scope: 'project', origin: 'team-a/app', originPath: dupA })

    // 仅全局记忆
    const onlyUser = await call('groups.all', { sourceId: 'user' }, 'GET')
    expect(onlyUser.status).toBe(200)
    expect(onlyUser.data.records.map((r: { name: string }) => r.name)).toEqual(['global-pref'])
    // 筛选时 sources 列表仍保留全部来源及计数
    expect(onlyUser.data.sources).toHaveLength(3)

    // 全部项目记忆
    const allProjects = await call('groups.all', { sourceId: 'project' }, 'GET')
    expect(allProjects.status).toBe(200)
    expect(allProjects.data.records.map((r: { name: string }) => r.name).sort()).toEqual(['proj-a-note', 'proj-b-note'])

    // 指定具体项目
    const onlyProjA = await call('groups.all', { sourceId: projARow.sourceId }, 'GET')
    expect(onlyProjA.status).toBe(200)
    expect(onlyProjA.data.records.map((r: { name: string }) => r.name)).toEqual(['proj-a-note'])
  })

  it('exposes consolidation.model, consolidation.modelSet, and modelState on consolidation.sessions', async () => {
    let selected: { provider: string; model: string } | null = null
    const buildState = () => ({
      settingsSelection: selected,
      configSelection: null,
      effectiveSource: selected ? 'settings' as const : 'session' as const,
      effectiveModel: selected,
      availableModels: [{ provider: 'deepseek', providerName: 'DeepSeek', id: 'deepseek-chat', name: 'DeepSeek Chat' }],
      catalogAvailable: true,
      effectiveModelAvailable: true,
    })
    routes = new Map()
    const connection = {
      requestRejection: () => undefined,
      fetch: { register: (route: { path: string; fetch: (r: Request) => Promise<Response> }) => { routes.set(route.path.split('/').pop()!, route.fetch); return () => {} } },
    }
    registerMemoryApi({ get: () => connection } as unknown as Context, store, root, {
      maxBytes: 4096,
      enableUserScope: true,
      consolidationSessions: () => [],
      consolidationModelState: async () => buildState(),
      consolidationModelSet: async next => {
        if (next && next.model === 'bad-model') throw new Error('MODEL_UNAVAILABLE: 所选模型不可用。')
        selected = next
        return buildState()
      },
    })

    const sessionsRes = await call('consolidation.sessions', { limit: '3' }, 'GET')
    expect(sessionsRes.status).toBe(200)
    expect(sessionsRes.data.modelState.effectiveSource).toBe('session')

    const getRes = await call('consolidation.model', {}, 'GET')
    expect(getRes.status).toBe(200)
    expect(getRes.data.availableModels).toHaveLength(1)

    // 只传 provider 不传 model 被拒绝
    expect((await call('consolidation.modelSet', { provider: 'deepseek' })).status).toBe(400)
    // 不可用模型被拒绝
    expect((await call('consolidation.modelSet', { provider: 'deepseek', model: 'bad-model' })).status).toBe(400)

    const setRes = await call('consolidation.modelSet', { provider: 'deepseek', model: 'deepseek-chat' })
    expect(setRes.status).toBe(200)
    expect(setRes.data.settingsSelection).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    expect(setRes.data.effectiveSource).toBe('settings')

    for (const payload of [{}, { model: null }, { provider: [], model: [] }, { provider: 1, model: false }, { provider: '', model: '' }]) {
      expect((await call('consolidation.modelSet', payload)).status).toBe(400)
      expect(selected).toEqual({ provider: 'deepseek', model: 'deepseek-chat' })
    }
    const resetRes = await call('consolidation.modelSet', { provider: null, model: null })
    expect(resetRes.status).toBe(200)
    expect(resetRes.data.settingsSelection).toBeNull()
    expect(resetRes.data.effectiveSource).toBe('session')
  })
})
