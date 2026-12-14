import { describe, expect, it } from 'vitest'
import { compileHTML } from './compiler'
import { DEFAULT_GLOBAL_STYLE, designKind, extractDesign } from './design'
import type { EmailBlock } from '../types'

describe('designKind', () => {
  const text: EmailBlock[] = [{ id: 'b1', type: 'text', content: 'Hi' }]

  it('is built for a builder design with blocks', () => {
    expect(designKind(compileHTML(text, DEFAULT_GLOBAL_STYLE))).toBe('built')
  })

  it('is own for HTML the builder did not make', () => {
    expect(designKind('<!DOCTYPE html><html><body><p>Hi Alex</p></body></html>')).toBe('own')
  })

  it('is none for an empty body, and for the empty design a new campaign starts with', () => {
    expect(designKind('')).toBe('none')
    expect(designKind('  \n ')).toBe('none')
    expect(designKind(compileHTML([], DEFAULT_GLOBAL_STYLE))).toBe('none')
  })
})

describe('extractDesign', () => {
  it('round-trips compiled HTML, including content that would break the comment', () => {
    const blocks: EmailBlock[] = [{ id: 'b1', type: 'text', content: 'a -- b <!-- c --> d' }]
    const style = { ...DEFAULT_GLOBAL_STYLE, bodyBgColor: '#000000' }
    const design = extractDesign(compileHTML(blocks, style))
    expect(design).toEqual({ blocks, globalStyle: style })
  })

  it('fills in missing global style fields with defaults', () => {
    const html = '<!-- BLOCKS_DATA: {"blocks":[],"globalStyle":{"bodyWidth":480}} -->'
    expect(extractDesign(html)?.globalStyle).toEqual({ ...DEFAULT_GLOBAL_STYLE, bodyWidth: 480 })
  })

  it('returns null for foreign or corrupt HTML', () => {
    expect(extractDesign('<p>hello</p>')).toBeNull()
    expect(extractDesign('<!-- BLOCKS_DATA: {not json} -->')).toBeNull()
    expect(extractDesign('<!-- BLOCKS_DATA: {"globalStyle":{}} -->')).toBeNull()
  })
})
