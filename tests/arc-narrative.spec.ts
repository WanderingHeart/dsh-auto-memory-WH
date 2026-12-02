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
    expect(input.items.map(item => item.key)).toEqual(['user:a', 'user:b'])
    expect(input.tooLarge).toBe(false)
    expect(arcNarrativePrompt(input)).not.toContain('old')
    expect(prepareArcNarrative([record('a'), record('b')]).fingerprint).toBe(input.fingerprint)
    expect(prepareArcNarrative([record('a', { description: '已改变' }), record('b')]).fingerprint).not.toBe(input.fingerprint)
  })

  it('accepts source-linked sections and rejects unknown or unsupported references', () => {
    const input = prepareArcNarrative([record('a')])
    const good = JSON.stringify({ sections: [{ kind: 'about', title: '背景', text: '用户在学习。', sourceKeys: ['user:a'] }] })
    expect(parseArcNarrative(good, input, 42)).toMatchObject({ generatedMs: 42, sections: [{ sourceKeys: ['user:a'] }] })
    expect(parseArcNarrative(good.replace('user:a', 'user:missing'), input)).toBeNull()
    expect(parseArcNarrative(good.replace('about', 'unknown'), input)).toBeNull()
    expect(parseArcNarrative('{"sections":[]}', input)).toBeNull()
  })

  it('refuses oversized inputs instead of silently pretending to summarize every record', () => {
    const input = prepareArcNarrative(Array.from({ length: 301 }, (_, index) => record(`item-${index}`)))
    expect(input.tooLarge).toBe(true)
    expect(input.items).toHaveLength(301)
  })
})
