// Centralized TanStack Query keys. Use these everywhere instead of inline
// arrays so query reads and `invalidateQueries` calls stay in sync.
//
// Note: list-of-contacts has two historical shapes that are intentionally
// preserved here — `listContacts` (the list-detail page) and `contactsByList`
// (the contacts page filter). They address different caches.

export const queryKeys = {
  prospects: {
    status: () => ['prospects', 'status'] as const,
    senderHealth: () => ['prospects', 'sender-health'] as const,
    /** Revealed emails for the current search: in-memory only, never fetched. */
    reveals: () => ['prospects', 'reveals'] as const,
    companies: (filters: unknown) => ['prospects', 'companies', filters] as const,
    people: (filters: unknown) => ['prospects', 'people', filters] as const,
    /** Hiring and funding signals for the companies on screen, by company key. */
    signals: (keys: string[]) => ['prospects', 'signals', keys] as const,
    job: (id: string) => ['prospects', 'job', id] as const,
    personas: () => ['prospects', 'personas'] as const,
    persona: (id: string) => ['prospects', 'personas', id] as const,
    personaStats: () => ['prospects', 'personas', 'stats'] as const,
    personaDraftStatus: () => ['prospects', 'personaDraftStatus'] as const,
    /** The AI's persona draft or suggested search, running on the server (aiRuns.ts). */
    aiRun: (kind: 'personas' | 'search') => ['prospects', 'aiRun', kind] as const,
  },
  email: {
    lists: () => ['email', 'lists'] as const,
    senders: () => ['email', 'senders'] as const,
    defaultSender: () => ['email', 'defaultSender'] as const,
    contacts: () => ['email', 'contacts'] as const,
    contactsAll: () => ['email', 'contacts', 'all'] as const,
    contactsByList: (listId: number | null) => ['email', 'contacts', 'list', listId] as const,
    listContacts: (listId: string | number) => ['email', 'list', listId, 'contacts'] as const,
    /** Every list's page: `['email', 'list']` also matches things that aren't contacts. */
    listPages: () => ['email', 'list'] as const,
    listUnconfirmed: (listId: number) => ['email', 'list', listId, 'unconfirmed'] as const,
    listFilterFields: () => ['email', 'listFilterFields'] as const,
    campaigns: () => ['email', 'campaigns'] as const,
    campaign: (id: string | number | undefined) => ['email', 'campaign', id] as const,
    campaignActivity: (id: string | number) => ['email', 'campaign', id, 'activity'] as const,
    /** A campaign draft's spam score; `draftKey` is a short hash of what's scored. Every one: `spamScores()`. */
    spamScore: (draftKey: string) => ['email', 'spamScore', draftKey] as const,
    spamScores: () => ['email', 'spamScore'] as const,
    contact: (email: string) => ['email', 'contact', email] as const,
    contactDetails: () => ['email', 'contact'] as const,
    forms: () => ['email', 'forms'] as const,
    form: (id: string) => ['email', 'forms', id] as const,
    formSubmissions: (formId: string) => ['email', 'forms', formId, 'submissions'] as const,
    contactFields: () => ['email', 'contactFields'] as const,
    contactColumns: () => ['email', 'contactColumns'] as const,
  },
  sales: {
    companies: () => ['sales', 'companies'] as const,
    company: (id: string) => ['sales', 'companies', id] as const,
    pipelines: () => ['sales', 'pipelines'] as const,
    /** Without filters, the prefix of every deals list (for invalidating them all). */
    deals: (filters?: unknown) => (filters === undefined ? (['sales', 'deals'] as const) : (['sales', 'deals', filters] as const)),
    deal: (id: string) => ['sales', 'deal', id] as const,
    /** Without filters, the prefix of every tasks list (the Tasks page, the sidebar count, a record's tasks). */
    proposals: (dealId: string) => ['sales', 'proposals', dealId] as const,
    proposal: (id: string) => ['sales', 'proposal', id] as const,
    tasks: (filters?: unknown) => (filters === undefined ? (['sales', 'tasks'] as const) : (['sales', 'tasks', filters] as const)),
  },
  sequences: {
    list: () => ['sequences'] as const,
    sequence: (id: string) => ['sequences', id] as const,
    enrollments: (id: string) => ['sequences', id, 'enrollments'] as const,
    /** Who has replied, for its Replies tab. */
    replies: (id: string) => ['sequences', id, 'replies'] as const,
    /** Its spam score, for the steps and settings being edited (`draftKey`, a short hash). */
    spamScore: (id: string, draftKey: string) => ['sequences', id, 'spamScore', draftKey] as const,
    mailboxes: () => ['mailboxes'] as const,
  },
  automations: {
    list: () => ['automations'] as const,
    automation: (id: string) => ['automations', id] as const,
    runs: (id: string) => ['automations', id, 'runs'] as const,
    /** Lists, forms, sequences and the rest the editor chooses from. */
    options: () => ['automations', 'options'] as const,
  },
  /** Sell → Inbox: conversations with people who replied to a sequence. */
  inbox: {
    all: () => ['inbox'] as const,
    list: (filters?: unknown) => ['inbox', 'list', filters] as const,
    /** One person's conversation with a sequence (by enrollment). */
    conversation: (enrollmentId: string) => ['inbox', 'conversation', enrollmentId] as const,
    waiting: () => ['inbox', 'waiting'] as const,
  },
  surveys: {
    list: () => ['surveys'] as const,
    survey: (id: string) => ['surveys', id] as const,
    summary: (id: string, filters?: unknown) => ['surveys', id, 'summary', filters] as const,
    responses: (id: string, filters?: unknown) => ['surveys', id, 'responses', filters] as const,
  },
  templates: {
    list: () => ['templates'] as const,
    template: (id: string) => ['templates', id] as const,
  },
  copilot: {
    chats: () => ['copilot', 'chats'] as const,
    chat: (id: string) => ['copilot', 'chats', id] as const,
    providers: () => ['copilot', 'providers'] as const,
  },
  settings: {
    /** Everything the settings menu's status dots and Overview read. */
    all: () => ['settings'] as const,
    copilot: () => ['settings', 'copilot'] as const,
    sending: () => ['settings', 'sending'] as const,
    sendingDomains: () => ['settings', 'sending', 'domains'] as const,
    sendingHealth: () => ['settings', 'sending', 'health'] as const,
    warmup: () => ['settings', 'warmup'] as const,
    warmupHistory: (address: string) => ['settings', 'warmup', 'history', address] as const,
    warmupPlacement: () => ['settings', 'warmup', 'placement'] as const,
    warmupStanding: () => ['settings', 'warmup', 'standing'] as const,
    placementTest: (id: string) => ['settings', 'warmup', 'placement-test', id] as const,
    team: () => ['settings', 'team'] as const,
    teamInvites: () => ['settings', 'team', 'invites'] as const,
    signInOptions: () => ['settings', 'signInOptions'] as const,
    apiKeys: () => ['settings', 'apiKeys'] as const,
    mcpKeys: () => ['settings', 'mcpKeys'] as const,
    usage: () => ['settings', 'usage'] as const,
    billing: () => ['settings', 'billing'] as const,
  },
  notifications: {
    list: () => ['notifications'] as const,
  },
  /** Who's signed in, for the sidebar's account row. */
  account: () => ['account'] as const,
} as const
