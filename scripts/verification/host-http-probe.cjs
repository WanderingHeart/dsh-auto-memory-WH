// Actual packaged Connection, WebServer and Loader with an ephemeral credential provider (0.2.x & 0.3.x).
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')
const {
  REPO_ROOT,
  sanitizeIsolatedEnv,
  rewritePluginEntry,
  startHostContext,
} = require('./helpers/host-harness.cjs')

const evidence = process.env.WH_EVIDENCE_FILE || path.join(REPO_ROOT, 'docs/evidence/S05/host-http-probe.json')
fs.mkdirSync(path.dirname(evidence), { recursive: true })
fs.mkdirSync(path.join(REPO_ROOT, '.work/S05'), { recursive: true })
const scratch = fs.mkdtempSync(path.join(REPO_ROOT, '.work/S05/http-'))
sanitizeIsolatedEnv(path.join(scratch, 'home'))

const result = {
  status: 'running',
  hostVersion: null,
  authMode: null,
  checks: [],
  limitation: 'Actual packaged HTTP auth, route bridge and Cordis Loader. In-memory fresh credentials, synthetic agent lifecycle events, rewritten bundle imports. No official profile installation or real Desktop frontend.',
}

;(async () => {
  let host
  try {
    const bundle = path.join(scratch, 'plugin.mjs')
    rewritePluginEntry({
      sourceFile: path.join(REPO_ROOT, 'lib/index.js'),
      profileNodeModules: null,
      outFile: bundle,
    })
    const settings = { memoryDir: path.join(scratch, 'memory'), autoSummarize: false, maxBytes: 4096, enableUserScope: true }
    host = await startHostContext({
      scratchDir: scratch,
      bundleFile: bundle,
      pluginId: 'wh-test',
      pluginConfig: settings,
      withAuth: true,
    })
    result.hostVersion = host.hostVersion
    result.authMode = host.authMode

    const { ctx, route, callApi, listToolNames } = host
    const registeredMemoryTools = listToolNames().filter(name => name.startsWith('memory_')).sort()
    for (const coreTool of ['memory_write', 'memory_read', 'memory_list', 'memory_search', 'memory_delete']) {
      assert.ok(registeredMemoryTools.includes(coreTool), `missing core memory tool: ${coreTool}`)
    }
    result.registeredTools = registeredMemoryTools
    result.checks.push(`actual Loader activates the plugin and its ${registeredMemoryTools.length} memory tools`)

    assert.equal((await fetch(route + 'groups.list?scope=user')).status, 401)
    assert.equal((await callApi('groups.list', { scope: 'user' }, 'GET', { headers: { origin: 'https://untrusted.invalid' } })).status, 403)
    assert.equal((await callApi('groups.list', { scope: 'user' }, 'GET', { headers: { cookie: 'invalid=1' } })).status, 401)
    assert.equal((await callApi('groups.list', { scope: 'user' })).status, 200)
    result.checks.push('real login cookie required; missing/tampered cookies and cross-origin requests rejected')

    const agent = { session: { id: 'synthetic-session', header: { cwd: path.join(scratch, 'project') } } }
    assert.equal((await callApi('groups.list', { scope: 'project', sessionId: agent.session.id })).status, 403)
    ctx.emit('agent/created', { agent })

    const data = { scope: 'project', sessionId: agent.session.id, name: 'synthetic-record', description: 'synthetic safe fact', type: 'project', body: 'No user data.', expectedRevision: null }
    const created = await callApi('memory.write', data, 'POST')
    assert.equal(created.status, 200)
    const first = (await created.json()).record
    assert.equal(first.status, 'candidate')

    const review = await callApi('memory.review', { scope: 'project', sessionId: agent.session.id, name: data.name, expectedRevision: first.revision, status: 'verified', confirm: true }, 'POST')
    assert.equal(review.status, 200)
    const section = (await ctx.systemPrompt.assemble({ agent })).sections.find(s => s.name === 'memory-wh:index')
    assert.match(section.text, /synthetic-record/)
    assert.equal((await callApi('memory.write', { ...data, expectedRevision: first.revision, body: 'stale edit' }, 'POST')).status, 409)
    assert.equal((await callApi('groups.list', { scope: 'project', sessionId: 'different' })).status, 403)
    result.checks.push('actual HTTP bridge supports review, strict project scope, prompt inclusion and 409 conflicts')

    ctx.emit('session/disposed', agent.session)
    assert.equal((await callApi('groups.list', { scope: 'project', sessionId: agent.session.id })).status, 403)

    await ctx.loader.remove('wh-test')
    await ctx.loader.await()
    assert.equal((await callApi('groups.list', { scope: 'user' })).status, 404)
    assert.equal(listToolNames().filter(name => name.startsWith('memory_')).length, 0)

    await ctx.loader.create({ id: 'wh-test', name: pathToFileURL(bundle).href, config: settings })
    await ctx.loader.await()
    ctx.emit('agent/created', { agent })
    const listed = await callApi('groups.list', { scope: 'project', sessionId: agent.session.id })
    assert.equal(listed.status, 200)
    assert.equal((await listed.json()).total, 1)
    assert.match((await ctx.systemPrompt.assemble({ agent })).sections.find(s => s.name === 'memory-wh:index').text, /synthetic-record/)
    result.checks.push('session disposal revokes project mapping; Loader unload/remount removes routes and tools while retaining reviewed data')
    result.status = 'passed'
  } catch (error) {
    result.status = 'failed'
    result.error = { message: error.message, stack: error.stack }
    process.exitCode = 1
  } finally {
    if (host) await host.dispose({ cleanupScratch: true })
    else fs.rmSync(scratch, { recursive: true, force: true })
    fs.writeFileSync(evidence, JSON.stringify(result, null, 2) + '\n')
    console.log(JSON.stringify(result, null, 2))
  }
})()
