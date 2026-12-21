/**
 * 打包 DSH 宿主隔离验收底座（兼容 DSH 0.2.x 与 0.3.x）。
 * 必须在 ELECTRON_RUN_AS_NODE=1 且由 DeepSeek Harness.exe 执行（以便读取 app.asar）。
 * 全程只使用 .work/S05 下的合成临时目录与内存凭据，绝不触碰日常 ~/.dsh。
 */
const fs = require('node:fs')
const path = require('node:path')
const assert = require('node:assert/strict')
const { pathToFileURL } = require('node:url')

const REPO_ROOT = path.resolve(__dirname, '../../..')
const HOST_BASE = (process.env.DSH_HOST_BASE || 'C:/DeepSeek Harness/resources/app.asar/dsh').replace(/\\/g, '/')
const HOST_MODULES = HOST_BASE + '/node_modules'

function hostPkgDir(name) {
  const fullName = name.startsWith('@') ? name : `@deepseek-ai/${name}`
  return `${HOST_MODULES}/${fullName}`
}

function hasHostPkg(name) {
  return fs.existsSync(`${hostPkgDir(name)}/package.json`)
}

function loadHostPkg(name) {
  const dir = hostPkgDir(name)
  const meta = JSON.parse(fs.readFileSync(`${dir}/package.json`, 'utf8'))
  return require(`${dir}/${meta.main}`)
}

function getHostVersion() {
  return JSON.parse(fs.readFileSync(`${HOST_BASE}/package.json`, 'utf8')).version
}

/** 清理宿主机敏感环境变量并将 DSH_HOME 锁定到合成隔离目录。 */
function sanitizeIsolatedEnv(dshHome) {
  for (const key of Object.keys(process.env)) {
    if (/API_KEY|TOKEN|SECRET|PASSWORD|^DSH_/i.test(key)) delete process.env[key]
  }
  process.env.DSH_HOME = dshHome
}

/**
 * 重写插件入口 ESM 裸模块导入为绝对 file:// 路径，使临时 scratch 目录中的 bundle 可被
 * Cordis Loader 正确加载（优先从打包宿主解析 peer，其次隔离 profile，最后仓库 node_modules）。
 */
function rewritePluginEntry({ sourceFile, profileNodeModules, outFile }) {
  const source = fs.readFileSync(sourceFile, 'utf8')
  const rewritten = source.replace(/from "(@deepseek-ai\/[^"/]+|yaml)"/g, (_, name) => {
    const candidates = [
      { dir: `${HOST_MODULES}/${name}`, isHost: true },
      ...(profileNodeModules ? [{ dir: path.join(profileNodeModules, ...name.split('/')), isHost: false }] : []),
      { dir: path.join(REPO_ROOT, 'node_modules', ...name.split('/')), isHost: false },
    ]
    const hit = candidates.find(item => fs.existsSync(path.join(item.dir, 'package.json')))
    if (!hit) throw new Error(`Cannot resolve bare import "${name}" for isolated host probe`)
    const meta = JSON.parse(fs.readFileSync(path.join(hit.dir, 'package.json'), 'utf8'))
    const entry = hit.isHost
      ? meta.main
      : (meta.exports?.['.']?.import ?? meta.exports?.['.']?.default ?? meta.module ?? meta.main)
    return 'from ' + JSON.stringify(pathToFileURL(path.join(hit.dir, entry)).href)
  })
  fs.writeFileSync(outFile, rewritten)
  return { source, outFile }
}

/**
 * 启动最小可用打包 DSH 宿主上下文并加载指定插件 bundle，自动适配 0.2.x 与 0.3.x 鉴权/工具注册服务。
 */
async function startHostContext({ scratchDir, bundleFile, pluginId = 'wh-probe', pluginConfig, withAuth = true }) {
  const { Context, Service } = loadHostPkg('cordis')
  const { CredentialProvider } = loadHostPkg('dsh-credentials')

  class MemoryCredentials extends CredentialProvider {
    records = new Map()
    async modifyRecord(key, fn) {
      const change = await fn(this.records.get(key))
      if (change) this.records.set(key, change)
      return this.records.get(key)
    }
  }

  // DSH 0.3.x 中 dsh-system-prompt 依赖 sessionProjections 服务
  class SyntheticSessionProjections extends Service {
    constructor(ctx) {
      super(ctx, 'sessionProjections', true)
    }
    async register(definition) {
      return {
        definition,
        project: () => definition?.initial ?? null,
        get: () => definition?.initial ?? null,
        read: async () => definition?.initial ?? null,
        dispose: () => {},
      }
    }
  }

  const ctx = new Context()
  await ctx.plugin(MemoryCredentials, {})
  await ctx.plugin(loadHostPkg('dsh-host-webserver').default, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(loadHostPkg('dsh-client-connection'), {})

  let authMode = 'none'
  if (withAuth) {
    if (hasHostPkg('dsh-host-authentication-token')) {
      // DSH 0.3.x：使用真实的 token 浏览器登录插件（走 connection.authentication + admit）
      await ctx.plugin(loadHostPkg('dsh-host-authentication-token'), {})
      authMode = 'dsh-host-authentication-token'
    } else {
      authMode = 'legacy-connection'
    }
  }

  const systemPromptPkg = loadHostPkg('dsh-system-prompt')
  if (Array.isArray(systemPromptPkg.default?.inject) && systemPromptPkg.default.inject.includes('sessionProjections')) {
    await ctx.plugin(SyntheticSessionProjections, {})
  }
  await ctx.plugin(systemPromptPkg.default, {})
  await ctx.plugin(loadHostPkg('dsh-tools').default, {})

  // 工具注册表/执行器在 0.3.x 改名为 dsh-tool-registry-native，0.2.x 为 dsh-tool-executor-native
  if (hasHostPkg('dsh-tool-registry-native')) {
    await ctx.plugin(loadHostPkg('dsh-tool-registry-native'), {})
  } else if (hasHostPkg('dsh-tool-executor-native')) {
    await ctx.plugin(loadHostPkg('dsh-tool-executor-native'), {})
  }

  await ctx.plugin(loadHostPkg('cordis-plugin-loader').default, { baseUrl: pathToFileURL(scratchDir + '/').href })
  await ctx.loader.create({
    id: pluginId,
    name: pathToFileURL(bundleFile).href,
    config: pluginConfig,
  })
  await ctx.loader.await()
  assert.ok(ctx.get('systemPrompt'), 'systemPrompt service did not activate on packaged host')
  assert.ok(ctx.get('tools'), 'tools service did not activate on packaged host')

  const origin = ctx.webServer.getOrigin()
  let cookie = ''

  if (withAuth) {
    if (authMode === 'dsh-host-authentication-token') {
      const entries = []
      ctx.emit('webserver/entry-url', origin + '/', entries)
      const loginEntry = entries.find(item => typeof item?.url === 'string' && item.url.includes('token='))
      assert.ok(loginEntry, 'dsh-host-authentication-token did not provide a login entry URL')
      const login = await fetch(loginEntry.url, { redirect: 'manual' })
      assert.equal(login.status, 303, `expected 303 login redirect, got ${login.status}`)
      const setCookie = login.headers.get('set-cookie')
      assert.ok(setCookie, 'token login did not return a session cookie')
      cookie = setCookie.split(';')[0]
    } else {
      ctx.webServer.register({
        kind: 'exact',
        path: '/',
        handler: (req, res) => {
          if (ctx.connection.authorizeIndex(req, res)) {
            res.writeHead(200)
            res.end('synthetic probe')
          }
        },
      })
      const login = await fetch(ctx.connection.authenticatedUrl(origin + '/'), { redirect: 'manual' })
      assert.equal(login.status, 303)
      cookie = login.headers.get('set-cookie').split(';')[0]
    }
  }

  const route = origin + '/api/auto-memory-wh/'
  const callApi = (name, data = {}, method = 'GET', options = {}) => {
    const withCookie = options.withCookie !== false
    const extraHeaders = options.headers ?? {}
    const headers = {
      ...(withCookie && cookie ? { cookie } : {}),
      'content-type': 'application/json',
      ...extraHeaders,
    }
    const query = method === 'GET' && data && Object.keys(data).length > 0 ? '?' + new URLSearchParams(data) : ''
    return fetch(route + name + query, {
      method,
      headers,
      ...(method === 'POST' ? { body: JSON.stringify(data) } : {}),
    })
  }

  return {
    ctx,
    origin,
    cookie,
    route,
    authMode,
    hostVersion: getHostVersion(),
    callApi,
    listToolNames() {
      if (typeof ctx.tools.getAll === 'function') return ctx.tools.getAll().map(item => item.name)
      if (typeof ctx.tools.schemas === 'function') return ctx.tools.schemas().map(item => item.name)
      throw new Error('Unsupported ToolsService API: neither getAll() nor schemas() exists')
    },
    async dispose({ cleanupScratch = true } = {}) {
      await ctx.fiber.dispose().catch(() => {})
      if (cleanupScratch && scratchDir) {
        fs.rmSync(scratchDir, { recursive: true, force: true })
      }
    },
  }
}

module.exports = {
  REPO_ROOT,
  HOST_BASE,
  HOST_MODULES,
  hasHostPkg,
  loadHostPkg,
  getHostVersion,
  sanitizeIsolatedEnv,
  rewritePluginEntry,
  startHostContext,
}
