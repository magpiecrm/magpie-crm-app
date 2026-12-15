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

  it("keeps the links in an email's own text, and where they go, through the builder and out again", () => {
    const html =
      '<html><body><p>Hello,</p><p>See <a href="https://example.test/pricing">our new pricing</a> and the <a href="https://example.test/changelog">changelog</a>.</p>' +
      '<p><a href="https://example.test/updates/spring?ref=campaign">Read the full update</a></p><table><tr><td style="color: #333">Or <a href="{{ unsubscribe }}">unsubscribe</a></td></tr></table>' +
      '<p>Thanks for reading,<br>Sam Seller</p></body></html>'
    const { blocks, globalStyle } = loadDesign(html)
    const sent = compileHTML(blocks, globalStyle)
    for (const href of ['https://example.test/pricing', 'https://example.test/changelog', 'https://example.test/updates/spring?ref=campaign', '{{ unsubscribe }}']) {
      expect(sent).toContain(`href="${href}"`)
    }
    expect(sent).toContain('>our new pricing</a>')
    // Plain paragraphs are still text blocks to edit, with their line breaks.
    expect(blocks.find((b) => b.content === 'Hello,')?.type).toBe('text')
    expect(blocks.find((b) => b.content.startsWith('Thanks'))).toMatchObject({ type: 'text', content: 'Thanks for reading,\nSam Seller' })
    expect(sent).toContain('Thanks for reading,<br />Sam Seller')
  })

  it('opens empty for no body, and for the old placeholder body', () => {
    expect(loadDesign('').blocks).toEqual([])
    expect(loadDesign('<html><body><h1>Hello!</h1><p>This is a test campaign.</p></body></html>').blocks).toEqual([])
    // An email of somebody's that happens to say so is theirs.
    expect(textOf(loadDesign('<html><body><p>Hi Sam,</p><p>This is a test campaign. Tell me how it looks.</p></body></html>').blocks)).toContain('Tell me how it looks.')
  })
})
