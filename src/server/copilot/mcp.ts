import crypto from 'crypto'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { applyBuilderAction } from '../../features/email-builder/applyAction'
import { SURVEY_ACTION_PREFIX, applySurveyBuilderAction } from '../../features/survey-builder/applyAction'
import { COPILOT_TOOLS } from './tools'
import { STORED_DESIGN_TOOLS } from './storedDesigns'
import { renderBlockReference, renderSurveyReference } from './prompt'
import { emitEvent, getSession, pushDesignSnapshot, pushSurveyDesignSnapshot } from './state'
import { needsApproval } from './permissions'
import type { CopilotSessionState } from './state'
import { isImageResult } from './types'
import { APP_NAME } from '../../brand'
import type { ClientAction, CopilotTool, ToolContext } from './types'

/** How long a blocked tool call waits for the user before giving up. */
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000

/**
 * Block until the user approves this call, or the request times out.
 *
 * The promise is held open inside the MCP handler, so the model is genuinely
 * paused — a denial means the tool never runs, rather than running and being
 * reported afterwards.
 */
async function awaitApproval(sessionId: string, tool: CopilotTool<any>, args: unknown): Promise<boolean> {
  const session = getSession(sessionId)
  if (!session) return false

  const id = crypto.randomUUID()
  return new Promise<boolean>(resolve => {
    let settled = false
    const settle = (approved: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      session.pendingApprovals.delete(id)
      resolve(approved)
    }

    const timer = setTimeout(() => settle(false), APPROVAL_TIMEOUT_MS)
    session.pendingApprovals.set(id, settle)

    emitEvent(sessionId, {
      type: 'permission_request',
      id,
      tool: tool.name,
      args,
      reason: tool.destructive
        ? 'This permanently changes data.'
        : 'Approval is required for every change in this mode.',
    })

    // Nobody is listening (no open stream), so nothing can ever approve it.
    if (session.listeners.size === 0) settle(false)
  })
}

/** Mirror a client-targeted mutation onto the server's copy of browser state. */
function applyToClientState(session: CopilotSessionState, action: ClientAction) {
  if (action.action === 'updatePersona') {
    const persona = session.clientState.persona ?? {}
    const args = action.args as Record<string, unknown>
    // Criteria merge key by key, as the form does (PersonaForm applyPersonaUpdates).
    session.clientState.persona = {
      ...persona,
      ...args,
      ...(args.criteria ? { criteria: { ...(persona.criteria as Record<string, unknown> | undefined), ...(args.criteria as Record<string, unknown>) } } : {}),
    }
    return
  }

  if (action.action.startsWith(SURVEY_ACTION_PREFIX)) {
    const surveyBuilder = session.clientState.surveyBuilder
    if (!surveyBuilder) return
    const next = applySurveyBuilderAction(
      { pages: surveyBuilder.pages as any, theme: surveyBuilder.theme as any },
      { action: action.action, args: action.args },
    )
    session.clientState.surveyBuilder = {
      ...surveyBuilder,
      pages: next.pages,
      theme: next.theme as unknown as Record<string, unknown>,
    }
    return
  }

  const builder = session.clientState.builder
  if (!builder) return
  const next = applyBuilderAction(
    { blocks: builder.blocks as any, globalStyle: builder.globalStyle as any },
    { action: action.action, args: action.args },
  )
  session.clientState.builder = {
    ...builder,
    blocks: next.blocks,
    globalStyle: next.globalStyle as unknown as Record<string, unknown>,
  }
}

export interface Gate {
  needsApproval(tool: CopilotTool<any>): boolean
  awaitApproval(tool: CopilotTool<any>, args: unknown): Promise<boolean>
}

type ToolContent =
  | { type: 'text'; text: string }
  | { type: 'image'; data: string; mimeType: string }

export interface ToolOutcome {
  isError?: boolean
  content: ToolContent[]
}

/**
 * Run one tool call: ask for approval when the gate says so, run the handler,
 * and turn the result (or failure) into content for the model. Shared by the
 * public MCP server and the copilot's agent loop, so every model gets the same
 * tools, the same approvals and the same error text.
 */
export async function executeTool(tool: CopilotTool<any>, args: unknown, ctx: ToolContext, gate: Gate | null): Promise<ToolOutcome> {
  try {
    if (gate?.needsApproval(tool)) {
      const approved = await gate.awaitApproval(tool, args)
      if (!approved) {
        return {
          isError: true,
          content: [{
            type: 'text',
            text: `${tool.name} was declined by the user. Do not retry it; ask what they would like instead.`,
          }],
        }
      }
    }

    const result = await tool.handler(args as any, ctx)

    // Tools that render something return the pixels too, so the model can
    // actually look at its own output instead of reasoning about markup.
    if (isImageResult(result)) {
      const { __image, ...rest } = result
      return {
        content: [
          { type: 'text', text: JSON.stringify(rest, null, 2) },
          { type: 'image', data: __image.data, mimeType: __image.mimeType },
        ],
      }
    }

    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] }
  } catch (err: any) {
    // Return the failure as a tool error rather than throwing, so the
    // model sees what went wrong and can correct itself. The old harness
    // surfaced validation failures straight to the user and gave up.
    return {
      isError: true,
      content: [{ type: 'text', text: `${tool.name} failed: ${err?.message ?? String(err)}` }],
    }
  }
}

/**
 * Register `tools` on the public MCP server. There's no approval gate here:
 * outside AI apps ask their own user before running a tool that isn't
 * read-only. (The in-app copilot calls `executeTool` with its gate directly.)
 */
function registerTools(
  server: McpServer,
  tools: CopilotTool<any>[],
  ctx: ToolContext,
  gate: Gate | null,
  describe: (tool: CopilotTool<any>) => string = (tool) => tool.description,
) {
  for (const tool of tools) {
    server.registerTool(
      tool.name,
      {
        description: describe(tool),
        inputSchema: tool.input,
        annotations: {
          readOnlyHint: tool.readOnly ?? false,
          destructiveHint: tool.destructive ?? false,
          // Paid searches reach out to SocialFetch.
          openWorldHint: tool.costsCredits ?? false,
        },
      },
      (args: any) => executeTool(tool, args, ctx, gate) as Promise<any>,
    )
  }
}

/**
 * Tools an outside AI app (Claude, ChatGPT, Cursor, …) can use: everything that
 * works on the server's data, and the builder tools run against a saved design
 * (storedDesigns.ts) rather than one open in the browser — the same names and
 * arguments, plus which campaign, template or survey to work on.
 */
export const PUBLIC_TOOLS = [...COPILOT_TOOLS.filter((t) => t.target === 'server' && !t.browserOnly), ...STORED_DESIGN_TOOLS]

const PUBLIC_INSTRUCTIONS = (app: string) => `Tools for ${app}, a B2B prospecting and email marketing app.

Read before you write: call getLists, getCampaigns, getSavedTemplates or getSurveys for real IDs, and getBlocks or getSurveyDesign for real block ids, rather than guessing.

Build emails from blocks, never hand-written HTML. The builder tools (getBlocks, applyTemplate, addBlock, updateBlock, deleteBlock, moveBlock, setGlobalStyle, replaceBlocks, addItem/updateItem/deleteItem/moveItem, applyBrandToDesign, compileEmail, previewEmail) take a campaignId or a savedTemplateId and save each change to it straight away, as a design the user can open and edit in the app's builder. To make an email: createCampaign (or createSavedTemplate with source "blank") without htmlContent, then listTemplates and applyTemplate to start from a layout, then adapt it block by block, then previewEmail to look at it. Sent campaigns can't be changed: duplicateCampaign first. Surveys work the same way with a surveyId (getSurveyDesign, addSurveyBlock, updateSurveyBlock, setSurveyPageLogic, setSurveyTheme, previewSurvey…).

Deals, tasks and proposals: getDeals finds a deal; addTask, getTasks and updateTask manage follow-ups (the user is notified when one falls due). A proposal is a page for a deal that the client opens from a private link and can accept: createProposal (start "layout" fills it in from the deal), then write it with the builder tools and its proposalId, then shareProposal for the link or sendProposal to email it. getProposals says whether it's been opened or accepted.

Sequences (cold outreach): createSequence drafts a first email and follow-ups (plain text, follow-ups replying in the same thread); previewSequenceEmail shows one as a contact gets it; previewEnrollment and enrollInSequence add a list's contacts; setSequenceStatus "active" starts sending in the sequence's hours, under its daily cap; getEnrollments shows who replied (replies stop a person's emails). Starting and enrolling send email, so confirm with the user.

Automations ("when this happens, do that", Automate in the app): getAutomationOptions gives the real ids, then createAutomation saves one switched off (its result says in words what it does and what would stop it being switched on); getAutomation says how its runs went and why one failed. setAutomationEnabled on, and runAutomation, make it send email and use prospect credits, so confirm with the user first; updateAutomation changes what a switched-on one does from then on.

Lists from existing contacts: previewListFilters says how many match and can be emailed, then createListFromFilters makes the list. It fills once; addNewListMatches adds who matches later. Show the user the count first.

Custom contact fields: getContactFields lists them and createContactField adds one; setContactValues writes values, as does addContacts with custom; emails use them as {{ contact.custom.<key> }}. Built-in details like a contact's name can't be changed.

Every marketing email needs an {{ unsubscribe }} link (the footer block has one), images need alt text, and image URLs come from searchImages, never invented.

searchPeople uses one of the account's prospect credits for each person it shows, so only search when the user asked for it.

${renderBlockReference()}

${renderSurveyReference()}`

/** The public MCP server behind `/api/mcp`, for one authenticated MCP key. */
export function buildPublicMcpServer(): McpServer {
  const server = new McpServer(
    { name: APP_NAME, version: '1.0.0' },
    {
      instructions: PUBLIC_INSTRUCTIONS(APP_NAME),
    },
  )
  const ctx: ToolContext = {
    sessionId: 'public-mcp',
    getClientState: () => ({}),
    emitClientAction: () => {
      throw new Error('That only works inside the app\'s own copilot, with the builder open.')
    },
  }
  registerTools(server, PUBLIC_TOOLS, ctx, null, (tool) =>
    tool.costsCredits ? `${tool.description} Uses prospect credits on every call.` : tool.description,
  )
  return server
}

/**
 * The approval gate for one in-app copilot conversation: its permission mode
 * decides what needs asking, and the user answers in the chat.
 */
export function sessionGate(sessionId: string): Gate {
  return {
    needsApproval: (tool) => needsApproval(tool.name, getSession(sessionId)?.permissionMode ?? 'ask'),
    awaitApproval: (tool, args) => awaitApproval(sessionId, tool, args),
  }
}

/** Tool context for one in-app copilot conversation, with its live browser state. */
export function sessionToolContext(sessionId: string): ToolContext {
  return {
    sessionId,
    getClientState: () => getSession(sessionId)?.clientState ?? {},
    emitClientAction: (action) => {
      const session = getSession(sessionId)
      if (!session) {
        throw new Error('Copilot session has expired. Ask the user to send the message again.')
      }
      // Snapshot before mutating so `undoLastChange` has something to restore.
      // `restoreDesign` is itself the undo, so it must not record one.
      if (action.action.startsWith(SURVEY_ACTION_PREFIX)) {
        if (action.action !== 'survey.restoreDesign') pushSurveyDesignSnapshot(session, action.action)
      } else if (action.action !== 'restoreDesign' && action.action !== 'updatePersona') {
        pushDesignSnapshot(session, action.action)
      }
      session.pendingClientActions.push(action)
      // Apply it to our copy too, using the same reducer the browser runs.
      // Otherwise getBlocks/compileEmail keep reporting the design as it was at
      // the start of the turn, and the model loops trying to make its own edits
      // take effect.
      applyToClientState(session, action)
    },
  }
}
