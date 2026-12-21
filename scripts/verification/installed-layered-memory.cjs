// Installed layered memory probe on packaged DSH host services (0.2.x & 0.3.x); synthetic local only.
// Run with ELECTRON_RUN_AS_NODE=1 and the Desktop executable, so app.asar is readable.
const fs = require('node:fs')
const path = require('node:path')
const crypto = require('node:crypto')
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
const installedVersion = JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).version
const expectedVersion = process.argv[2] || installedVersion
const evidenceStage = process.argv[3] || `S05-${expectedVersion}-layered-host`
const evidenceDir = path.join(REPO_ROOT, 'docs/evidence', evidenceStage)
fs.mkdirSync(evidenceDir, { recursive: true })
fs.mkdirSync(path.join(REPO_ROOT, '.work/S05'), { recursive: true })
const scratch = fs.mkdtempSync(path.join(REPO_ROOT, '.work/S05/layered-'))
sanitizeIsolatedEnv(path.join(scratch, 'home'))

const result = {
  status: 'running',
  installedVersion,
  hostVersion: null,
  steps: [],
  boundary: 'Installed bundle with actual DSH host tools and prompt service, synthetic session objects and data; no live LLM, UI, VM or daily profile',
}

;(async () => {
  let host
  try {
    assert.equal(result.installedVersion, expectedVersion)
    const bundle = path.join(scratch, 'plugin.mjs')
    rewritePluginEntry({
      sourceFile: path.join(installed, 'lib/index.js'),
      profileNodeModules,
      outFile: bundle,
    })

    host = await startHostContext({
      scratchDir: scratch,
      bundleFile: bundle,
      pluginId: 'wh-layered',
      pluginConfig: { memoryDir: path.join(scratch, 'memory'), maxBytes: 65536, enableUserScope: true, autoSummarize: false },
      withAuth: false,
    })
    result.hostVersion = host.hostVersion

    const { ctx } = host
    const projectA = path.join(scratch, 'ackermann')
    const projectB = path.join(scratch, 'other')
    const agentA = { session: { id: 'synthetic-a1', header: { cwd: projectA } } }
    const agentA2 = { session: { id: 'synthetic-a2', header: { cwd: projectA } } }
    const agentB = { session: { id: 'synthetic-b', header: { cwd: projectB } } }
    for (const agent of [agentA, agentA2, agentB]) ctx.emit('agent/created', { agent })

    const write = ctx.tools.get('memory_write')
    const read = ctx.tools.get('memory_read')
    for (const type of ['user', 'feedback', 'project', 'reference']) {
      const args = {
        name: `layered-${type}`,
        scope: 'project',
        type,
        description: `PRIVATE_VM_DETAIL_${type}`,
        body: `PRIVATE_VM_DETAIL_${type}: synthetic environment`,
        userSummary: `User has reusable ${type} experience from an Ackermann car project.`,
      }
      const resultA = await write.execute(args, { agent: agentA })
      assert.equal(resultA.userSummary, 'written')
      const sameProject = await read.execute({ name: args.name, scope: 'project' }, { agent: agentA2 })
      assert.ok(sameProject.body.includes('PRIVATE_VM_DETAIL_'))
      await assert.rejects(read.execute({ name: args.name, scope: 'project' }, { agent: agentB }), /NOT_FOUND/)
      result.steps.push({ phase: type, detailInSecondSession: true, detailIsolatedFromOtherProject: true, abstractSaved: true })
    }

    const promptA = (await ctx.systemPrompt.assemble({ agent: agentA2 })).sections.find(x => x.name === 'memory-wh:index').text
    const promptB = (await ctx.systemPrompt.assemble({ agent: agentB })).sections.find(x => x.name === 'memory-wh:index').text
    assert.ok(promptA.includes('PRIVATE_VM_DETAIL_'))
    assert.ok(!promptB.includes('PRIVATE_VM_DETAIL_'))
    for (const type of ['user', 'feedback', 'project', 'reference']) {
      assert.ok(promptB.includes(`reusable ${type} experience`))
    }
    result.steps.push({ phase: 'actual host prompt assembly', sameProjectDetails: true, otherProjectAbstractsOnly: true })

    const artifact = path.join(REPO_ROOT, '.work', `dsh-auto-memory-wh-${expectedVersion}.tgz`)
    if (fs.existsSync(artifact)) {
      result.archiveSha256 = crypto.createHash('sha256').update(fs.readFileSync(artifact)).digest('hex')
    }
    result.installedBundleSha256 = crypto.createHash('sha256').update(fs.readFileSync(path.join(installed, 'lib/index.js'))).digest('hex')
    result.status = 'passed'
  } catch (error) {
    result.status = 'failed'
    result.error = { message: error.message, stack: error.stack }
    process.exitCode = 1
  } finally {
    if (host) await host.dispose({ cleanupScratch: true })
    else fs.rmSync(scratch, { recursive: true, force: true })
    fs.writeFileSync(path.join(evidenceDir, 'installed-layered-memory.json'), JSON.stringify(result, null, 2) + '\n')
    console.log(JSON.stringify(result, null, 2))
  }
})()
