/**
 * 单一完整版特性契约与总结模型设置保护矩阵（替代早期三档 edition 矩阵）。
 * 验证：
 * 1. MEMORY_FEATURES 全部 8 项核心能力均启用且契约完整；
 * 2. parseSummarizeConfig 严格成对校验与异常类型拒绝；
 * 3. settings.json 原子保存、保留无关键、损坏 JSON / 非法值 fail-closed 暂停总结且拒绝盲覆写。
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const repo = join(here, '..', '..')
const stage = process.argv[2] ?? 'S05-edition-matrix'

const { MEMORY_FEATURES } = await import(pathToFileURL(join(repo, 'src/features.ts')).href)
const {
  SETTINGS_FILE,
  parseSummarizeConfig,
  readSettingsSummarizeModelSync,
  writeSettingsSummarizeModel,
} = await import(pathToFileURL(join(repo, 'src/summarize-model.ts')).href)

const checks = []
function check(name, ok, detail = '') {
  checks.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`)
}

const expectedFeatureKeys = ['reminders', 'autoSummarize', 'autoBackup', 'merge', 'graph', 'importExport', 'migration', 'batch']
const actualKeys = Object.keys(MEMORY_FEATURES)
check(
  'single-full-edition-feature-keys',
  expectedFeatureKeys.every(key => actualKeys.includes(key)) && actualKeys.length === expectedFeatureKeys.length,
  actualKeys.join(','),
)
check(
  'all-features-enabled',
  expectedFeatureKeys.every(key => MEMORY_FEATURES[key] === true),
  `${expectedFeatureKeys.length}/${expectedFeatureKeys.length} true`,
)

// parseSummarizeConfig 校验
check('config-both-omitted', parseSummarizeConfig(undefined, undefined) === null, 'follows session')
check(
  'config-valid-pair',
  JSON.stringify(parseSummarizeConfig('deepseek', 'deepseek-chat')) === JSON.stringify({ provider: 'deepseek', model: 'deepseek-chat' }),
  'deepseek / deepseek-chat',
)
let halfPairRejected = false
try { parseSummarizeConfig('deepseek', '') } catch { halfPairRejected = true }
check('config-half-pair-rejected', halfPairRejected, 'missing model rejected')
let badTypeRejected = false
try { parseSummarizeConfig(123, 'deepseek-chat') } catch { badTypeRejected = true }
check('config-non-string-rejected', badTypeRejected, 'non-string provider rejected')

// settings.json 读写与损坏保护
const root = mkdtempSync(join(tmpdir(), 'wh-features-settings-'))
const settingsPath = join(root, SETTINGS_FILE)
try {
  const initial = readSettingsSummarizeModelSync(root)
  check('settings-default-absent', initial.selection === null && !initial.warning, 'absent file follows session')

  await writeSettingsSummarizeModel(root, { provider: 'deepseek', model: 'deepseek-chat' })
  // 写入无关自定义字段，验证后续更新不会清空无关键
  const seeded = JSON.parse(readFileSync(settingsPath, 'utf8'))
  writeFileSync(settingsPath, JSON.stringify({ ...seeded, customKeep: 'ok' }, null, 2) + '\n', 'utf8')

  const saved = readSettingsSummarizeModelSync(root)
  check(
    'settings-roundtrip',
    saved.selection?.provider === 'deepseek' && saved.selection?.model === 'deepseek-chat' && !saved.warning,
    JSON.stringify(saved.selection),
  )

  await writeSettingsSummarizeModel(root, null)
  const afterReset = JSON.parse(readFileSync(settingsPath, 'utf8'))
  check(
    'settings-reset-preserves-unrelated-keys',
    !Object.hasOwn(afterReset, 'summarizeModel') && afterReset.customKeep === 'ok',
    JSON.stringify(afterReset),
  )

  // 损坏 JSON：读取必须告警暂停，且写入必须拒绝覆盖原文件
  writeFileSync(settingsPath, '{corrupt json', 'utf8')
  const corruptRead = readSettingsSummarizeModelSync(root)
  check('settings-corrupt-pauses', corruptRead.selection === null && Boolean(corruptRead.warning), corruptRead.warning ?? '')
  let corruptWriteBlocked = false
  try { await writeSettingsSummarizeModel(root, { provider: 'deepseek', model: 'deepseek-chat' }) } catch { corruptWriteBlocked = true }
  check('settings-corrupt-refuses-overwrite', corruptWriteBlocked && readFileSync(settingsPath, 'utf8') === '{corrupt json', 'original bytes preserved')

  // 无效 summarizeModel 字段：必须告警暂停
  writeFileSync(settingsPath, JSON.stringify({ summarizeModel: { provider: 'only-provider' } }) + '\n', 'utf8')
  const invalidModelRead = readSettingsSummarizeModelSync(root)
  check('settings-invalid-model-pauses', invalidModelRead.selection === null && Boolean(invalidModelRead.warning), invalidModelRead.warning ?? '')
} finally {
  rmSync(root, { recursive: true, force: true })
}

const evidenceDir = join(repo, 'docs', 'evidence', stage)
mkdirSync(evidenceDir, { recursive: true })
const result = {
  stage,
  kind: 'feature-and-settings-matrix',
  edition: 'single-full',
  pass: checks.every(item => item.ok),
  at: new Date().toISOString(),
  checks,
  features: MEMORY_FEATURES,
  boundary: [
    'Verifies the single full-feature contract and summarize-model settings fail-closed protection on synthetic temp directories.',
    'No host process or live model call is executed here.',
  ],
}
writeFileSync(join(evidenceDir, 'edition-matrix.json'), JSON.stringify(result, null, 2) + '\n')
console.log(`\n${result.pass ? 'PASS' : 'FAIL'} feature/settings matrix — evidence ${join(evidenceDir, 'edition-matrix.json')}`)
if (!result.pass) process.exitCode = 1
