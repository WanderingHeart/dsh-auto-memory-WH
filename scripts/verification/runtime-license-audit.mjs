/**
 * Read-only audit of a local candidate tarball, repository lockfile, THIRD_PARTY_NOTICES.md,
 * and (when present) the disposable wh-s05 isolated installation profile.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'

const repo = resolve(import.meta.dirname, '../..')
const repoManifest = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'))
const candidate = process.argv[2] ?? repoManifest.version
if (!/^(?:rc\.\d+|\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)$/.test(candidate)) {
  throw new Error('Candidate must look like rc.11 or a version such as 1.3.1')
}
const version = /^\d/.test(candidate) ? candidate : `0.1.0-${candidate}`
const stage = version
const archive = join(repo, '.work', `dsh-auto-memory-wh-${version}.tgz`)
const profileRoot = join(repo, '.work', 'S05', 'installation-home', 'profiles', 'wh-s05')
const installedNodeModules = join(profileRoot, 'node_modules')
const evidenceDir = join(repo, 'docs', 'evidence', `S05-${stage}-licenses`)

const sha = data => createHash('sha256').update(data).digest('hex').toUpperCase()
const archiveFile = name => execFileSync('tar', ['-xOzf', archive, `package/${name}`], { windowsHide: true })
const manifest = JSON.parse(archiveFile('package.json').toString('utf8'))
if (manifest.name !== 'dsh-auto-memory-wh' || manifest.version !== version) {
  throw new Error(`Unexpected candidate package: ${manifest.name}@${manifest.version} (expected ${version})`)
}

const packageFiles = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8', windowsHide: true })
  .trim()
  .split(/\r?\n/)
  .map(s => s.replace(/^package\//, ''))
  .sort()
for (const file of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'UPSTREAM.md', 'lib/index.js', 'lib/client.js', 'package.json']) {
  if (!packageFiles.includes(file)) throw new Error(`Missing ${file} in tarball`)
}

const hostCode = archiveFile('lib/index.js').toString('utf8')
const browserCode = archiveFile('lib/client.js').toString('utf8')
const lockfile = JSON.parse(readFileSync(join(repo, 'package-lock.json'), 'utf8'))
const notices = readFileSync(join(repo, 'THIRD_PARTY_NOTICES.md'), 'utf8')

// 解析当前精简格式 THIRD_PARTY_NOTICES.md 中的直接运行时依赖表：
// | `@deepseek-ai/cosmokit` | 1.8.3 | MIT | `SHA256` |
const runtimeTableRows = [
  ...notices.matchAll(/^\|\s*`?([^`|]+?)`?\s*\|\s*([0-9]+\.[0-9]+\.[0-9]+(?:-[^|\s]+)?)\s*\|\s*([^|]+?)\s*\|\s*`?([0-9A-Fa-f]{64})`?\s*\|$/gm),
].map(([, name, lockedVersion, declaredLicense, licenseSha256]) => ({
  name: name.trim(),
  lockedVersion: lockedVersion.trim(),
  declaredLicense: declaredLicense.trim(),
  noticeLicenseSha256: licenseSha256.trim().toUpperCase(),
}))

if (runtimeTableRows.length === 0) {
  throw new Error('THIRD_PARTY_NOTICES.md contains no runtime dependency table rows')
}

// 递归收集 package-lock.json 中从直接 dependencies 可达的运行时依赖集合
function collectRuntimeDepNames() {
  const direct = Object.keys(manifest.dependencies ?? {})
  const visited = new Set()
  const queue = [...direct]
  while (queue.length > 0) {
    const name = queue.shift()
    if (visited.has(name)) continue
    visited.add(name)
    const entry = lockfile.packages?.[`node_modules/${name}`]
    for (const child of Object.keys(entry?.dependencies ?? {})) {
      if (!visited.has(child)) queue.push(child)
    }
  }
  return [...visited].sort()
}

// 在隔离 wh-s05 profile 中沿实际模块解析链定位运行时依赖目录（兼容 pnpm 严格布局）
function resolveInstalledPackageDir(depName) {
  const directDir = join(installedNodeModules, ...depName.split('/'))
  if (existsSync(join(directDir, 'package.json'))) return directDir
  const pluginPkg = join(installedNodeModules, 'dsh-auto-memory-wh', 'package.json')
  if (!existsSync(pluginPkg)) return null

  const searchBases = [pluginPkg]
  for (const directDep of Object.keys(manifest.dependencies ?? {})) {
    try {
      const req = createRequire(pluginPkg)
      searchBases.push(req.resolve(`${directDep}/package.json`))
    } catch {
      // ignore
    }
  }
  for (const base of searchBases) {
    try {
      const req = createRequire(base)
      return dirname(req.resolve(`${depName}/package.json`))
    } catch {
      // try next base
    }
  }
  return null
}

function readLicenseInfo(pkgDir) {
  const pkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'))
  const licenseFile = ['LICENSE', 'LICENSE.md', 'LICENSE.txt'].find(file => existsSync(join(pkgDir, file)))
  if (!licenseFile) {
    return { version: pkg.version, license: pkg.license ?? null, licenseFile: null, licenseSha256: null, copyrightLine: null }
  }
  const bytes = readFileSync(join(pkgDir, licenseFile))
  const line = bytes.toString('utf8').split(/\r?\n/).find(s => /copyright|^©/i.test(s))?.trim() ?? null
  return { version: pkg.version, license: pkg.license ?? null, licenseFile, licenseSha256: sha(bytes), copyrightLine: line }
}

const runtimeDepNames = collectRuntimeDepNames()
const noticeByName = new Map(runtimeTableRows.map(row => [row.name, row]))
const missingFromNotice = runtimeDepNames.filter(name => !noticeByName.has(name))
const extraInNotice = runtimeTableRows.map(row => row.name).filter(name => !runtimeDepNames.includes(name))

const profileInstalled = existsSync(join(installedNodeModules, 'dsh-auto-memory-wh', 'package.json'))
const dependencies = runtimeDepNames.map(name => {
  const notice = noticeByName.get(name) ?? null
  const lockEntry = lockfile.packages?.[`node_modules/${name}`] ?? null
  const repoPkgDir = join(repo, 'node_modules', ...name.split('/'))
  const repoInfo = existsSync(join(repoPkgDir, 'package.json')) ? readLicenseInfo(repoPkgDir) : null
  const installedDir = profileInstalled ? resolveInstalledPackageDir(name) : null
  const installedInfo = installedDir ? readLicenseInfo(installedDir) : null

  const lockMatchesNotice = Boolean(
    notice && lockEntry && lockEntry.version === notice.lockedVersion && lockEntry.license === notice.declaredLicense,
  )
  const repoLicenseMatchesNotice = Boolean(
    notice && repoInfo && repoInfo.license === notice.declaredLicense
    && repoInfo.licenseSha256 === notice.noticeLicenseSha256 && Boolean(repoInfo.copyrightLine),
  )
  const installedLicenseOk = !profileInstalled || Boolean(
    notice && installedInfo && installedInfo.license === notice.declaredLicense
    && Boolean(installedInfo.licenseFile) && Boolean(installedInfo.copyrightLine),
  )

  return {
    name,
    declaredLicense: notice?.declaredLicense ?? lockEntry?.license ?? null,
    lockedVersion: lockEntry?.version ?? null,
    noticeVersion: notice?.lockedVersion ?? null,
    noticeLicenseSha256: notice?.noticeLicenseSha256 ?? null,
    repoLicenseSha256: repoInfo?.licenseSha256 ?? null,
    installedVersion: installedInfo?.version ?? null,
    installedLicense: installedInfo?.license ?? null,
    installedLicenseSha256: installedInfo?.licenseSha256 ?? null,
    installedSameAsLockedVersion: installedInfo ? installedInfo.version === lockEntry?.version : null,
    installedSameLicenseTextAsNotice: installedInfo && notice ? installedInfo.licenseSha256 === notice.noticeLicenseSha256 : null,
    copyrightLine: installedInfo?.copyrightLine ?? repoInfo?.copyrightLine ?? null,
    lockMatchesNotice,
    repoLicenseMatchesNotice,
    installedLicenseOk,
  }
})

const lockEntries = Object.entries(lockfile.packages ?? {}).filter(([pkgPath]) => pkgPath.startsWith('node_modules/'))
const missingLockLicenses = lockEntries
  .filter(([, info]) => typeof info.license !== 'string' || info.license.trim().length === 0)
  .map(([pkgPath]) => pkgPath)

const runtimeNoticeMismatches = dependencies
  .filter(dep => !dep.lockMatchesNotice || !dep.repoLicenseMatchesNotice || !dep.installedLicenseOk)
  .map(dep => dep.name)

const result = {
  candidate: {
    name: manifest.name,
    version: manifest.version,
    archiveSha256: sha(readFileSync(archive)),
    fileCount: packageFiles.length,
    licenseSha256: sha(archiveFile('LICENSE')),
    noticesSha256: sha(archiveFile('THIRD_PARTY_NOTICES.md')),
    upstreamSha256: sha(archiveFile('UPSTREAM.md')),
    runtimeDependencyDirectoriesEmbedded: packageFiles.some(s => s.startsWith('node_modules/')),
  },
  profileChecked: profileInstalled,
  dependencies,
  noticeConsistency: {
    lockEntries: lockEntries.length,
    missingLockLicenses,
    runtimeNoticeRows: runtimeTableRows.length,
    noticeRows: runtimeTableRows.length,
    missingFromNotice,
    extraInNotice,
    runtimeNoticeMismatches,
  },
  bundleReferences: {
    schemasteryExternalImport: /^import .* from "@deepseek-ai\/schemastery"/m.test(hostCode),
    yamlExternalImport: /^import .* from "yaml"/m.test(hostCode),
    reactHostRequire: /require\("react"\)/.test(browserCode),
  },
  limits: [
    'Local package, repository lockfile, THIRD_PARTY_NOTICES.md, and optional isolated wh-s05 profile only',
    'Does not determine complete legal obligations',
    'Does not scan vulnerabilities',
    'Does not prove absence of copied third-party source inside bundles',
  ],
}

result.pass = !result.candidate.runtimeDependencyDirectoriesEmbedded
  && Object.values(result.bundleReferences).every(Boolean)
  && missingLockLicenses.length === 0
  && missingFromNotice.length === 0
  && extraInNotice.length === 0
  && runtimeNoticeMismatches.length === 0

mkdirSync(evidenceDir, { recursive: true })
writeFileSync(join(evidenceDir, 'audit.json'), JSON.stringify(result, null, 2) + '\n')
console.log(JSON.stringify(result, null, 2))
if (!result.pass) process.exitCode = 1
