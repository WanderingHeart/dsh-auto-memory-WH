import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const manifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))

function parseSemver(ver) {
  const m = String(ver).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/)
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), m[4] ?? ''] : null
}

function compareSemver(a, b) {
  const pa = parseSemver(a)
  const pb = parseSemver(b)
  if (!pa || !pb) return String(a).localeCompare(String(b))
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return pa[i] - pb[i]
  if (!pa[3] && !pb[3]) return 0
  if (!pa[3]) return 1
  if (!pb[3]) return -1
  return pa[3].localeCompare(pb[3])
}

// 默认自动选择 .work 下低于当前版本的最新正式包作为基线版，当前 package.json 版本作为目标升级版
const targetVersion = process.argv[3] || manifest.version
function detectBaseVersion() {
  if (process.argv[2]) return process.argv[2]
  const workDir = join(repo, '.work')
  if (!existsSync(workDir)) throw new Error('.work directory missing')
  const versions = readdirSync(workDir)
    .map(name => name.match(/^dsh-auto-memory-wh-(\d+\.\d+\.\d+)\.tgz$/)?.[1])
    .filter(v => v && compareSemver(v, targetVersion) < 0)
    .sort(compareSemver)
  if (versions.length === 0) return targetVersion
  return versions[versions.length - 1]
}
const baseVersion = detectBaseVersion()

const testHomeName = 'clean-env-drill'
const home = join(repo, '.work', 'S05', testHomeName)
const profile = 'wh-release-final'
const memoryRoot = join(home, 'memory-wh')
const evidenceDir = join(repo, 'docs', 'evidence', 'S05-release')
const evidencePath = join(evidenceDir, 'clean-env-drill.json')
const cli = 'C:\\DeepSeek Harness\\resources\\runtime\\cli\\bin\\dsh.cmd'

const checks = []
function check(name, ok, detail) {
  checks.push({ name, ok, detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

function runIsolated(phase, extra = []) {
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
    join(repo, 'scripts', 'verification', 'isolated-cli.ps1'),
    '-Phase', phase, '-TestHome', testHomeName, '-Profile', profile,
    ...extra,
  ], { cwd: repo, encoding: 'utf8', timeout: 900_000 })
  if (result.status !== 0) throw new Error(`isolated-cli ${phase} failed: ${result.stderr || result.stdout}`)
  return result.stdout + result.stderr
}

function installedVersion() {
  const manifestPath = join(home, 'profiles', profile, 'node_modules', 'dsh-auto-memory-wh', 'package.json')
  if (!existsSync(manifestPath)) return null
  return JSON.parse(readFileSync(manifestPath, 'utf8')).version
}

function install(version) {
  const tgz = join(repo, '.work', `dsh-auto-memory-wh-${version}.tgz`)
  if (!existsSync(tgz)) throw new Error(`missing candidate ${tgz}`)
  runIsolated('Install', ['-Package', tgz, '-AllowDownload', '-ForceReinstall'])
  const installed = installedVersion()
  if (installed !== version) throw new Error(`expected ${version}, installed ${installed}`)
  return installed
}

function listFiles(directory) {
  const files = []
  for (const entry of readdirSync(directory)) {
    const full = join(directory, entry)
    const stat = statSync(full)
    if (stat.isDirectory()) {
      if (entry === '.backups' || entry === '.archive' || entry === 'node_modules') continue
      files.push(...listFiles(full))
    } else if (!entry.endsWith('.lock') && entry !== 'audit.jsonl' && !entry.endsWith('.tmp')) {
      files.push(full)
    }
  }
  return files
}

function digest() {
  const root = memoryRoot
  const lines = listFiles(root).sort().map(file => {
    const rel = relative(root, file).replace(/\\/g, '/')
    return `${rel}:${createHash('sha256').update(readFileSync(file)).digest('hex')}`
  })
  return { sha256: createHash('sha256').update(lines.join('\n')).digest('hex'), files: lines.length }
}

function seedMemory() {
  if (existsSync(join(memoryRoot, 'MEMORY.md'))) return false
  mkdirSync(join(memoryRoot, '_user'), { recursive: true })
  writeFileSync(join(memoryRoot, '.wh-format.json'), JSON.stringify({ format: 'dsh-auto-memory-wh', version: 1 }, null, 2) + '\n')
  const records = [
    ['clean-alpha', 'Synthetic alpha', 'Synthetic deterministic record written by the clean-environment drill.', 'verified'],
    ['clean-beta', 'Synthetic beta', 'Second synthetic record used to verify that upgrades never rewrite memory files.', 'candidate'],
  ]
  for (const [name, title, description, status] of records) {
    const frontmatter = [
      '---',
      `name: ${name}`,
      `title: ${title}`,
      `description: ${description}`,
      'type: reference',
      ...(status === 'verified' ? ['status: verified', `reviewHash: ${createHash('sha256').update(JSON.stringify([name, title, description, 'reference', `Body of ${name}.`])).digest('hex')}`] : []),
      `created: ${Date.now() - 60_000}`,
      `updated: ${Date.now() - 60_000}`,
      '---',
      '',
      `Body of ${name}.`,
      '',
    ].join('\n')
    writeFileSync(join(memoryRoot, '_user', `${name}.md`), frontmatter)
  }
  writeFileSync(join(memoryRoot, 'MEMORY.md'), '# Memory index\n\n')
  return true
}

const startedAt = new Date().toISOString()
// 每次执行从全新隔离目录开始，避免历史锁文件干扰
rmSync(home, { recursive: true, force: true })
const before = { version: installedVersion(), digest: null }

runIsolated('Initialize')
seedMemory()
const seeded = digest()
check('memory-seeded', seeded.files >= 4, `${seeded.files} files`)

const installedBase = install(baseVersion)
const digestBase = digest()
check(`install-${baseVersion}`, installedBase === baseVersion, installedBase)
check('data-readable-after-install', digestBase.sha256 === seeded.sha256, digestBase.sha256.slice(0, 16))

const installedTarget = install(targetVersion)
const digestTarget = digest()
check(`upgrade-${targetVersion}`, installedTarget === targetVersion, installedTarget)
check('memory-unchanged-by-upgrade', digestTarget.sha256 === digestBase.sha256, digestTarget.sha256.slice(0, 16))

const rolledBack = install(baseVersion)
const digestRollback = digest()
check(`rollback-${baseVersion}`, rolledBack === baseVersion, rolledBack)
check('memory-unchanged-by-rollback', digestRollback.sha256 === digestBase.sha256, digestRollback.sha256.slice(0, 16))

const restored = install(targetVersion)
check('restore-final-candidate', restored === targetVersion && digest().sha256 === seeded.sha256, restored)

const dsh = spawnSync('powershell.exe', ['-NoProfile', '-Command', `& '${cli}' --version`], { encoding: 'utf8' })
const dshVersion = `${dsh.stdout ?? ''}\n${dsh.stderr ?? ''}`.match(/\d+\.\d+\.\d+(?:-[\w.]+)?/)?.[0] ?? ''
check('dsh-version-recorded', dshVersion.length > 0, dshVersion)

mkdirSync(evidenceDir, { recursive: true })
const report = {
  stage: 'S05-release',
  kind: 'clean-environment-drill',
  pass: checks.every(item => item.ok),
  at: startedAt,
  finishedAt: new Date().toISOString(),
  environment: {
    isolatedHome: `.work/S05/${testHomeName}`,
    profile,
    dshVersion,
    memoryRoot: `.work/S05/${testHomeName}/memory-wh`,
  },
  versions: { seededBeforeInstall: before.version, installed: baseVersion, upgraded: targetVersion, rolledBack: baseVersion },
  digests: {
    seeded: seeded.sha256,
    afterInstall: digestBase.sha256,
    afterUpgrade: digestTarget.sha256,
    afterRollback: digestRollback.sha256,
    files: seeded.files,
  },
  checks,
  boundary: [
    'Synthetic memory tree: two user records and a placeholder index, no real data.',
    'Install/upgrade/rollback go through isolated-cli.ps1 with the exact local tgz artifacts.',
    'Does not boot the UI; this run verifies CLI installation and data preservation only.',
    'Fresh logical profile: isolated DSH_HOME and pnpm store, no API keys or real profile; not a fresh Windows user or VM.',
  ],
}
writeFileSync(evidencePath, JSON.stringify(report, null, 2) + '\n')
console.log(`\n${report.pass ? 'PASS' : 'FAIL'} clean-environment drill (${baseVersion} -> ${targetVersion} -> ${baseVersion} -> ${targetVersion})`)
console.log(`evidence: ${evidencePath}`)
if (!report.pass) process.exitCode = 1
