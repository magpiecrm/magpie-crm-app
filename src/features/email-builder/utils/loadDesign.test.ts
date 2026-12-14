import { beforeAll, describe, expect, it } from 'vitest'
// @ts-expect-error jsdom has no type declarations here; only its DOMParser and Node are used.
import { JSDOM } from 'jsdom'
import { compileHTML } from './compiler'
import { DEFAULT_GLOBAL_STYLE, loadDesign } from './design'
import type { EmailBlock } from '../types'

// loadDesign reads HTML the builder didn't make with the browser's DOMParser. Lent from jsdom
// here rather than a jsdom test environment, which test/setup/isolateEnv.ts doesn't run in.
beforeAll(() => {
  const { window } = new JSDOM('')
  Object.assign(globalThis, { DOMParser: window.DOMParser, Node: window.Node })
})

/** Every block's text, sections included. */
const textOf = (blocks: EmailBlock[]): string => blocks.map((b) => `${b.content ?? ''} ${textOf(b.children ?? [])}`).join(' ')

describe('loadDesign', () => {
  it('opens a builder design as it was saved', () => {
    const blocks: EmailBlock[] = [{ id: 'b1', type: 'text', content: 'Saved in the builder' }]
    expect(loadDesign(compileHTML(blocks, DEFAULT_GLOBAL_STYLE))).toEqual({ blocks, globalStyle: DEFAULT_GLOBAL_STYLE })
  })

  it("opens an email's own HTML as blocks, greeting and all", () => {
    const html = '<!DOCTYPE html><html><body><p>Hello!</p><p>Our spring update is out.</p></body></html>'
    const { blocks } = loadDesign(html)
    expect(blocks.length).toBeGreaterThan(0)
    expect(textOf(blocks)).toContain('Hello!')
    expect(textOf(blocks)).toContain('Our spring update is out.')
  })

  it('opens empty for no body, and for the old placeholder body', () => {
    expect(loadDesign('').blocks).toEqual([])
    expect(loadDesign('<html><body><h1>Hello!</h1><p>This is a test campaign.</p></body></html>').blocks).toEqual([])
  })
})
