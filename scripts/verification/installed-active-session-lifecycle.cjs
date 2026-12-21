// Installed plugin lifecycle probe on packaged DSH host services (0.2.x & 0.3.x); synthetic local HTTP only.
// Run with ELECTRON_RUN_AS_NODE=1 and the Desktop executable, so app.asar is readable.
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const {
  REPO_ROOT,
  sanitizeIsolatedEnv,
  rewritePluginEntry,
  startHostContext,
} = require('./helpers/host-harness.cjs')

const testHome = process.argv[4] || 'installation-home'
const profile = process.argv[5] || 'wh-s05'
if (!/^[a-z][a-z0-9-]*$/.test(testHome) || !/^wh-[a-z0-9-]+$/.test(profile)) {
  throw new Error('Invalid isolated target')
}

const profileNodeModules = path.join(REPO_ROOT, '.work/S05', testHome, 'profiles', profile, 'node_modules')
const installed = path.join(profileNodeModules, 'dsh-auto-memory-wh')
const installedManifest = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8'))
const expectedVersion = process.argv[2] || installedManifest.version
const evidenceStage = process.argv[3] || `S05-${expectedVersion}-lifecycle`
if (!/^S05-(?:rc[0-9]+|\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:-lifecycle(?:-installed)?|-fault|-acl)?$/.test(evidenceStage)) {
  throw new Error(`Invalid evidence stage: ${evidenceStage}`)
}

const evidenceDir = path.join(REPO_ROOT, 'docs/evidence', evidenceStage)
fs.mkdirSync(evidenceDir, { recursive: true })
fs.mkdirSync(path.join(REPO_ROOT, '.work/S05'), { recursive: true })
const scratch = fs.mkdtempSync(path.join(REPO_ROOT, '.work/S05/active-session-'))
sanitizeIsolatedEnv(path.join(scratch, 'home'))

const result = {
  status: 'running',
  installedVersion: installedManifest.version,
  hostVersion: null,
  authMode: null,
  steps: [],
  boundary: 'Installed plugin code on packaged DSH host, synthetic memory and local HTTP only, no live model or daily profile',
}

;(async () => {
  let host
  try {
    assert.equal(result.installedVersion, expectedVersion)
    const memoryDir = path.join(scratch, 'memory')
    const bundle = path.join(scratch, 'plugin.mjs')
    rewritePluginEntry({
      sourceFile: path.join(installed, 'lib/index.js'),
      profileNodeModules,
      outFile: bundle,
    })

    host = await startHostContext({
      scratchDir: scratch,
      bundleFile: bundle,
      pluginId: 'wh-active',
      pluginConfig: { memoryDir, maxBytes: 4096, enableUserScope: true, autoSummarize: false },
      withAuth: true,
    })
    result.hostVersion = host.hostVersion
    result.authMode = host.authMode

    const { ctx, callApi } = host
    const active = async () => {
      const response = await callApi('sessions.active')
      assert.equal(response.status, 200)
      return (await response.json()).sessions
    }

    const old = { session: { id: 'synthetic-old-session', header: { cwd: path.join(scratch, 'project') } } }
    const fresh = { session: { id: 'synthetic-new-session', header: { cwd: old.session.header.cwd } } }

    // 1. 未认证拦截 + 创建前会话不可访问
    assert.equal((await callApi('sessions.active', {}, 'GET', { withCookie: false })).status, 401)
    assert.deepEqual(await active(), [])
    assert.equal((await callApi('groups.list', { scope: 'project', sessionId: old.session.id })).status, 403)
    result.steps.push({ phase: 'before agent creation', unauthenticatedStatus: 401, active: [], oldProjectStatus: 403 })

    // 2. 旧会话激活 → 可访问
    ctx.emit('agent/created', { agent: old })
    assert.deepEqual((await active()).map(item => item.id), [old.session.id])
    assert.equal((await callApi('groups.list', { scope: 'project', sessionId: old.session.id })).status, 200)
    result.steps.push({ phase: 'old agent active', active: [old.session.id], oldProjectStatus: 200 })

    // 3. 旧会话销毁 → 项目作用域立即收回，用户作用域保留
    ctx.emit('session/disposed', old.session)
    assert.deepEqual(await active(), [])
    assert.equal((await callApi('groups.list', { scope: 'project', sessionId: old.session.id })).status, 403)
    assert.equal((await callApi('groups.list', { scope: 'user' })).status, 200)
    result.steps.push({ phase: 'old session disposed', active: [], oldProjectStatus: 403, userStatus: 200 })

    // 4. 新会话激活 → 仅新会话可访问，旧会话仍 403
    ctx.emit('agent/created', { agent: fresh })
    assert.deepEqual((await active()).map(item => item.id), [fresh.session.id])
    assert.equal((await callApi('groups.list', { scope: 'project', sessionId: old.session.id })).status, 403)
    assert.equal((await callApi('groups.list', { scope: 'project', sessionId: fresh.session.id })).status, 200)
    result.steps.push({ phase: 'new agent active', active: [fresh.session.id], oldProjectStatus: 403, newProjectStatus: 200 })

    // 5. v1.3.1 回归：损坏 settings.json 暂停总结（settings-invalid）、半截重置返回 400、修复后恢复
    fs.mkdirSync(memoryDir, { recursive: true })
    const settingsFile = path.join(memoryDir, 'settings.json')
    fs.writeFileSync(settingsFile, '{corrupt json', 'utf8')
    const modelRes = await callApi('consolidation.model')
    assert.equal(modelRes.status, 200)
    const modelBody = await modelRes.json()
    assert.equal(modelBody.effectiveModelAvailable, false)
    assert.equal(modelBody.unavailableReason, 'settings-invalid')
    const badReset = await callApi('consolidation.modelSet', { provider: null, model: 'only-one-side' }, 'POST')
    assert.equal(badReset.status, 400)
    fs.writeFileSync(settingsFile, JSON.stringify({ version: 1 }, null, 2) + '\n', 'utf8')
    const recoveredRes = await callApi('consolidation.model')
    assert.equal(recoveredRes.status, 200)
    const recoveredBody = await recoveredRes.json()
    assert.equal(recoveredBody.effectiveModelAvailable, true)
    result.steps.push({
      phase: 'settings damage and recovery',
      unavailableReason: modelBody.unavailableReason,
      badResetStatus: badReset.status,
      recoveredAvailable: recoveredBody.effectiveModelAvailable,
    })

    result.status = 'passed'
  } catch (error) {
    result.status = 'failed'
    result.error = { message: error.message, stack: error.stack }
    process.exitCode = 1
  } finally {
    if (host) await host.dispose({ cleanupScratch: true })
    else fs.rmSync(scratch, { recursive: true, force: true })
    fs.writeFileSync(path.join(evidenceDir, 'installed-host-lifecycle.json'), JSON.stringify(result, null, 2) + '\n')
    console.log(JSON.stringify(result, null, 2))
  }
})()
