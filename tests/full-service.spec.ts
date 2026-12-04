import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import { MemoryStore } from '../src/store.ts'
import { registerMemoryApi } from '../src/memory-api.ts'
import { MEMORY_FEATURES } from '../src/features.ts'
import type { ManagementConfig } from '../src/management-api.ts'

let root: string
let store: MemoryStore
let routes: Map<string, (request: Request) => Promise<Response>>

function mount(overrides: Partial<ManagementConfig> = {}): void {
  routes = new Map()
  const connection = {
    requestRejection: () => undefined,
    fetch: { register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => {
      routes.set(route.path.split('/').pop()!, route.fetch)
      return () => {}
    } },
  }
  registerMemoryApi({ get: () => connection } as unknown as Context, store, root, {
    maxBytes: 4096, enableUserScope: true, resolveProject: () => undefined, listProjects: () => [], ...overrides,
  })
}

async function call(route: string, data: Record<string, unknown>, method: 'GET' | 'POST' = 'POST') {
  const query = method === 'GET' ? '?' + new URLSearchParams(Object.entries(data).map(([key, value]) => [key, String(value)])).toString() : ''
  const response = await routes.get(route)!(new Request('http://local/api/auto-memory-wh/' + route + query, {
    method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(data),
  }))
  return { status: response.status, data: await response.json() as Record<string, unknown> }
}

beforeEach(async () => { root = await fs.mkdtemp(join(tmpdir(), 'wh-full-service-')); store = new MemoryStore(root) })
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }) })

describe('single full service', () => {
  it('exposes every feature and has no edition switch route', async () => {
    mount()
    expect((await call('groups.list', { scope: 'user' }, 'GET')).data.features).toEqual(MEMORY_FEATURES)
    expect(routes.has('edition.set')).toBe(false)
    expect((await call('relatedness.graph', { scope: 'user' })).status).toBe(200)
    expect((await call('memory.duplicates', { scope: 'user' })).status).toBe(200)
  })

  it('lists and runs manual summaries when the host provides them', async () => {
    const run = vi.fn(async (sessionId: string) => sessionId === 'missing'
      ? { ok: false as const, reason: 'unknown-session' as const }
      : { ok: true as const, written: 1 })
    const sessions = [{ id: 's1', cwd: root, lastActivityAt: 1_700_000_000_000, lines: 4 }]
    mount({ consolidationSessions: limit => sessions.slice(0, limit), consolidationRun: run })
    expect((await call('consolidation.sessions', { limit: 3 }, 'GET')).data).toEqual({ sessions })
    expect((await call('consolidation.run', { sessionId: 's1' })).status).toBe(200)
    expect(run).toHaveBeenCalledWith('s1')
    expect((await call('consolidation.run', { sessionId: 'missing' })).status).toBe(404)
  })

  it('reports a missing host summary handler without an edition error', async () => {
    mount()
    const result = await call('consolidation.run', { sessionId: 's1' })
    expect(result.status).toBe(400)
    expect(result.data.code).toBe('FEATURE_UNAVAILABLE')
  })
})
