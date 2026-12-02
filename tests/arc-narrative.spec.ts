import { describe, expect, it } from 'vitest'
import { arcNarrativePrompt, parseArcNarrative, prepareArcNarrative } from '../src/arc-narrative.ts'
import type { ArcSource } from '../src/arc.ts'

const record = (name: string, over: Partial<ArcSource> = {}): ArcSource => ({
  name, title: name, description: `记忆 ${name}`, type: 'user', scope: 'user', origin: '个人', sourceId: 'user', ...over,
})

describe('arc narrative input and validation', () => {
  it('covers all current records in a stable order and does not send bodies or replaced facts', () => {
    const input = prepareArcNarrative([
      record('b'), record('a'), record('old', { status: 'superseded' }), record('disputed', { status: 'disputed' }), record('hidden', { disabled: true }),
    ])
    expect(input.items.map(item => item.key)).toEqual(['m1', 'm2'])
    expect(input.sourceKeyByAlias).toEqual({ m1: 'user:a', m2: 'user:b' })
    expect(input.tooLarge).toBe(false)
    expect(arcNarrativePrompt(input)).not.toContain('old')
    expect(prepareArcNarrative([record('a'), record('b')]).fingerprint).toBe(input.fingerprint)
    expect(prepareArcNarrative([record('a', { description: '已改变' }), record('b')]).fingerprint).not.toBe(input.fingerprint)
  })

  it('accepts source-linked sections and rejects unknown or unsupported references', () => {
    const input = prepareArcNarrative([record('a')])
    const good = JSON.stringify({ sections: [{ kind: 'about', title: '背景', text: '用户在学习。', sourceKeys: ['m1'] }] })
    expect(parseArcNarrative(good, input, 42)).toMatchObject({ generatedMs: 42, sections: [{ sourceKeys: ['user:a'] }] })
    expect(parseArcNarrative(good.replace('m1', 'user:missing'), input)).toBeNull()
    expect(parseArcNarrative(good.replace('about', 'unknown'), input)).toBeNull()
    expect(parseArcNarrative('{"sections":[]}', input)).toBeNull()
  })

  it('refuses oversized inputs instead of silently pretending to summarize every record', () => {
    const input = prepareArcNarrative(Array.from({ length: 301 }, (_, index) => record(`item-${index}`)))
    expect(input.tooLarge).toBe(true)
    expect(input.items).toHaveLength(301)
  })

  it('hides exact identifiers and anchors old project records to their date', () => {
    const syntheticStudentId = 'TEST-STUDENT-0000'
    const syntheticMobile = `19${'0'.repeat(9)}`
    const input = prepareArcNarrative([record('project', {
      title: `学号：${syntheticStudentId} 的项目`, description: `邮箱 user@example.com，电话 ${syntheticMobile}，事项 #331 待处理`,
      type: 'project', updatedMs: Date.UTC(2026, 10, 7),
    })])
    const prompt = arcNarrativePrompt(input)
    expect(prompt).not.toContain(syntheticStudentId)
    expect(prompt).not.toContain('user@example.com')
    expect(prompt).not.toContain(syntheticMobile)
    expect(prompt).toContain('[手机号已隐去]')
    expect(prompt).toContain('#331')
    expect(prompt).toContain('2026-11-07')
    const result = parseArcNarrative(JSON.stringify({ sections: [{ kind: 'projects', title: '项目', text: `学号 ${syntheticStudentId} 的项目仍待处理。`, sourceKeys: ['m1'] }] }), input)
    expect(result?.sections[0]).toMatchObject({ asOf: '2026-11-07', text: '学号[已隐去] 的项目仍待处理。', sourceKeys: ['user:project'] })
    expect(prompt).not.toContain('user:project')
  })
})
