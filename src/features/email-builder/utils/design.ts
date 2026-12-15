import type { EmailBlock, GlobalStyle } from '../types'
import type { BuilderDesign } from '../applyAction'
import { EMAIL_FONT_STACKS } from './html'
import { parseHTMLToBlocks } from './parser'

export const DEFAULT_GLOBAL_STYLE: GlobalStyle = {
  bodyWidth: 600,
  bodyBgColor: '#ffffff',
  canvasBgColor: '#ffffff',
  buttonBgColor: '#27272a',
  buttonTextColor: '#ffffff',
  buttonRadius: 4,
  fontFamily: EMAIL_FONT_STACKS[0].value,
  paddingX: 20,
  paddingY: 20,
  lineHeight: 1.5,
  linkColor: '#2563eb',
  cardMode: false,
  cardRadius: 5,
  cardGap: 10,
}

/**
 * Read the block model that `compileHTML` embeds as a `BLOCKS_DATA` comment.
 *
 * String-only (no DOM), so the server — copilot tools, template storage — can
 * use it as well as the browser. Returns null for HTML the builder didn't
 * produce.
 */
export function extractDesign(html: string): BuilderDesign | null {
  const match = html.match(/<!-- BLOCKS_DATA: ([\s\S]*?) -->/)
  if (!match) return null
  try {
    const parsed = JSON.parse(match[1])
    if (!Array.isArray(parsed.blocks)) return null
    return {
      blocks: parsed.blocks as EmailBlock[],
      globalStyle: { ...DEFAULT_GLOBAL_STYLE, ...(parsed.globalStyle ?? {}) },
    }
  } catch (e) {
    console.error('Failed to parse blocks metadata', e)
    return null
  }
}

/** What an email's body is: made in the builder, HTML of its own (pasted, or the copilot's), or nothing yet. */
export type DesignKind = 'built' | 'own' | 'none'

/**
 * Which of those a stored body is. A builder design with no blocks is `none`:
 * that's the empty body a new campaign starts with.
 */
export function designKind(html: string): DesignKind {
  const design = extractDesign(html)
  if (design) return design.blocks.length > 0 ? 'built' : 'none'
  return html.trim() ? 'own' : 'none'
}

/**
 * Turn any stored email HTML into an editable design. Falls back from the
 * embedded block model, to a best-effort DOM parse, to a single raw `html`
 * block. Browser-only: the DOM parse needs `DOMParser`.
 */
export function loadDesign(html: string): BuilderDesign {
  const blank = { blocks: [], globalStyle: DEFAULT_GLOBAL_STYLE }
  if (!html || !html.trim()) return blank

  const embedded = extractDesign(html)
  if (embedded) return embedded

  // The placeholder body early versions gave a brand-new campaign: nothing but its
  // own sentence, under its greeting. An email that only has that sentence in it
  // is somebody's, and would open as an empty canvas and be saved over.
  const words = html.replace(/<(style|title|head)[\s\S]*?<\/\1>|<[^>]+>/gi, ' ').replace(/\s+/g, ' ').trim()
  if (/^(Hello!? )?This is a test campaign\.$/.test(words)) return blank

  try {
    const parsedBlocks = parseHTMLToBlocks(html)
    if (parsedBlocks.length > 0) return { blocks: parsedBlocks, globalStyle: DEFAULT_GLOBAL_STYLE }
  } catch (e) {
    console.error('HTML DOM Parsing failed, falling back to raw block', e)
  }

  return {
    blocks: [{ id: 'imported_html', type: 'html', content: html }],
    globalStyle: DEFAULT_GLOBAL_STYLE,
  }
}
