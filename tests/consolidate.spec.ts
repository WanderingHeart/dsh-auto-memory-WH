/**
 * P1 自动固化纯函数测试:捕获、缓冲容量、LLM 输出解析、候选 sanitize。
 */

import { describe, expect, it } from 'vitest'
import {
  appendCapped,
  appendCappedWithOffset,
  buildConsolidationPrompt,
  captureText,
  mergeChunkCandidates,
  parseCandidates,
  planTranscriptChunks,
  sanitizeCandidate,
} from '../src/consolidate.ts'

describe('captureText', () => {
  it('提取文本块并合并', () => {
    const message = { content: [{ type: 'text', text: '你好' }, { type: 'image', url: 'x' }, { type: 'text', text: '世界' }] }
    expect(captureText('user', message as never)).toBe('你好\n世界')
  })
  it('user 超长截断到 2000 并加省略号', () => {
    const text = 'a'.repeat(3000)
    const out = captureText('user', { content: [{ type: 'text', text }] } as never)
    expect(out?.length).toBe(2001)
    expect(out?.endsWith('…')).toBe(true)
  })
  it('assistant 截断到 500', () => {
    const out = captureText('assistant', { content: [{ type: 'text', text: 'b'.repeat(800) }] } as never)
    expect(out?.length).toBe(501)
  })
  it('无文本返回 null', () => {
    expect(captureText('user', { content: [{ type: 'image', url: 'x' }] } as never)).toBeNull()
    expect(captureText('user', undefined)).toBeNull()
  })
})

describe('appendCapped(缓冲容量控制)', () => {
  it('正常追加', () => {
    expect(appendCapped(['a'], 'b')).toEqual(['a', 'b'])
  })
  it('超过条数上限丢最旧', () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line-${i}`)
    const out = appendCapped(lines, 'new')
    expect(out.length).toBeLessThanOrEqual(40)
    expect(out[out.length - 1]).toBe('new')
    expect(out).not.toContain('line-0')
  })
})

describe('parseCandidates(LLM 输出容错解析)', () => {
  it('纯 JSON 数组', () => {
    expect(parseCandidates('[{"name":"a"}]')).toEqual([{ name: 'a' }])
  })
  it('从包裹文本中提取', () => {
    expect(parseCandidates('Here you go:\n[{"name":"a"}]\nhope it helps')).toEqual([{ name: 'a' }])
  })
  it('无数组返回 null', () => {
    expect(parseCandidates('no json here')).toBeNull()
  })
  it('JSON 对象(非数组)返回 null', () => {
    expect(parseCandidates('{"name":"a"}')).toBeNull()
  })
})

describe('sanitizeCandidate', () => {
  it('合法候选原样通过', () => {
    const out = sanitizeCandidate(
      { name: 'User-Prefers-Python', title: '偏好 Python', description: ' d ', type: 'user', body: ' b ', scope: 'project' },
      true,
    )
    expect(out).toEqual({ name: 'user-prefers-python', title: '偏好 Python', description: 'd', type: 'user', body: 'b', scope: 'project', status: 'candidate' })
  })
  it('不可归一化 name(中文)丢弃', () => {
    expect(sanitizeCandidate({ name: '中文', description: 'd', type: 'user', body: 'b' }, true)).toBeNull()
  })
  it('保留字 memory 丢弃', () => {
    expect(sanitizeCandidate({ name: 'memory', description: 'd', type: 'user', body: 'b' }, true)).toBeNull()
  })
  it('非法 type 丢弃;缺省 type 为 reference', () => {
    expect(sanitizeCandidate({ name: 'a', description: 'd', type: 'bogus', body: 'b' }, true)).toBeNull()
    expect(sanitizeCandidate({ name: 'a', description: 'd', body: 'b' }, true)?.type).toBe('reference')
  })
  it('enableUserScope=false 时 user 请求降级为 project', () => {
    expect(sanitizeCandidate({ name: 'a', description: 'd', type: 'user', body: 'b', scope: 'user' }, false)?.scope).toBe('project')
  })
  it('超长字段截断', () => {
    const out = sanitizeCandidate({ name: 'a', description: 'x'.repeat(300), type: 'user', body: 'y'.repeat(3000) }, true)
    expect(out?.description.length).toBe(160)
    expect(out?.body.length).toBe(2000)
  })
  it('importance:1-10 整数 clamp;非法值丢弃字段回退类型缺省', () => {
    expect(sanitizeCandidate({ name: 'a', description: 'd', body: 'b', importance: 9 }, true)?.importance).toBe(9)
    expect(sanitizeCandidate({ name: 'a', description: 'd', body: 'b', importance: 99 }, true)?.importance).toBe(10)
    expect(sanitizeCandidate({ name: 'a', description: 'd', body: 'b', importance: 0 }, true)?.importance).toBe(1)
    expect(sanitizeCandidate({ name: 'a', description: 'd', body: 'b', importance: 'high' }, true)?.importance).toBeUndefined()
  })

  it('缺 description 或 body 丢弃', () => {
    expect(sanitizeCandidate({ name: 'a', body: 'b' }, true)).toBeNull()
    expect(sanitizeCandidate({ name: 'a', description: 'd' }, true)).toBeNull()
  })
})

describe('buildConsolidationPrompt', () => {
  it('包含已有记忆名、上限与转写文本', () => {
    const prompt = buildConsolidationPrompt(['alpha', 'beta'], 'USER: hi', 5)
    expect(prompt).toContain('alpha, beta')
    expect(prompt).toContain('AT MOST 5')
    expect(prompt).toContain('USER: hi')
  })
  it('0.7.2 指令链摘要:传入 digest 时注入 workspace-instructions 段与防重复措辞', () => {
    const prompt = buildConsolidationPrompt([], 'USER: hi', 5, '--- /x/AGENTS.md ---\n中文注释规则')
    expect(prompt).toContain('<workspace-instructions>')
    expect(prompt).toContain('中文注释规则')
    expect(prompt).toContain('NEVER persist')
  })
  it('未传 digest(向后兼容,如 L3 runner 旧调用)→ 无 workspace-instructions 段', () => {
    const prompt = buildConsolidationPrompt([], 'USER: hi', 5)
    expect(prompt).not.toContain('<workspace-instructions>')
  })
  it('空白 digest 视为未传(不注入空段)', () => {
    const prompt = buildConsolidationPrompt([], 'USER: hi', 5, '   \n  ')
    expect(prompt).not.toContain('<workspace-instructions>')
  })
  it('超多已有记忆名与超长指令摘要受长度上限控制', () => {
    const names = Array.from({ length: 200 }, (_, i) => `memory-entry-name-${String(i).padStart(3, '0')}`)
    const prompt = buildConsolidationPrompt(names, 'USER: hi', 2, '规则'.repeat(3000))
    expect(prompt).toContain('more)')
    expect(prompt.length).toBeLessThan(8000)
  })
})

describe('appendCappedWithOffset 与 planTranscriptChunks', () => {
  it('超过 40 行滑动淘汰时单调递增 baseOffset', () => {
    let state = { lines: [] as string[], baseOffset: 0 }
    for (let i = 0; i < 45; i += 1) {
      state = appendCappedWithOffset(state, `USER: line-${i}`)
    }
    expect(state.lines).toHaveLength(40)
    expect(state.baseOffset).toBe(5)
    expect(state.baseOffset + state.lines.length).toBe(45)
    expect(state.lines[0]).toBe('USER: line-5')
    expect(state.lines[39]).toBe('USER: line-44')
  })

  it('超过 24000 字符滑动淘汰时精确推进 baseOffset', () => {
    let state = { lines: [] as string[], baseOffset: 0 }
    for (let i = 0; i < 20; i += 1) {
      state = appendCappedWithOffset(state, `USER: ${'x'.repeat(1800)}-${i}`)
    }
    expect(state.baseOffset).toBeGreaterThan(0)
    expect(state.baseOffset + state.lines.length).toBe(20)
    expect(state.lines.join('\n').length).toBeLessThanOrEqual(24_000)
  })

  it('短会话单段执行；长会话按消息边界切分且每段限 1–2 项、总段数不超上限', () => {
    const shortLines = ['USER: 一', 'ASSISTANT: 二', 'USER: 三']
    expect(planTranscriptChunks(shortLines, { maxMemories: 5, maxTokens: 4096 })).toEqual([{ lines: shortLines, maxMemories: 5 }])

    const longLines: string[] = []
    for (let i = 0; i < 15; i += 1) {
      longLines.push(`USER: 第 ${i + 1} 轮用户输入`)
      longLines.push(`ASSISTANT: 第 ${i + 1} 轮助手回复`)
    }
    const chunks = planTranscriptChunks(longLines, { maxMemories: 5, maxTokens: 4096 })
    expect(chunks.length).toBeGreaterThan(1)
    expect(chunks.length).toBeLessThanOrEqual(4)
    expect(chunks.every(c => c.maxMemories <= 2)).toBe(true)
    expect(chunks.flatMap(c => c.lines)).toEqual(longLines)
  })

  it('跨段候选按名称与正文去重并优先保留高重要度版本', () => {
    const merged = mergeChunkCandidates([
      [{ name: 'alpha-rule', description: '旧描述', type: 'user', body: '内容一', importance: 5 }],
      [
        { name: 'alpha-rule', description: '更完整描述', type: 'user', body: '内容一改进', importance: 8 },
        { name: 'beta-rule', description: '不同名称同正文', type: 'user', body: '内容一', importance: 6 },
      ],
    ])
    expect(merged).toHaveLength(1)
    expect(merged[0]?.importance).toBe(8)
  })
})
