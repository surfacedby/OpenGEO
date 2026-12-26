import { z } from "zod";
export const providers = [
  "chatgpt",
  "openrouter",
  "dataforseo",
  "console",
  "deepseek",
] as const;
export type Provider = (typeof providers)[number];
export const expectedConnectionsSchema = z.partialRecord(z.enum(providers), z.string().regex(/^[a-f0-9]{64}$/));
export type ConnectionRevisions = z.infer<typeof expectedConnectionsSchema>;
export const topicInput = z
  .object({
    id: z.string().uuid(),
    name: z.string().trim().min(1).max(100),
    goal: z.string().trim().max(300).default(""),
    prompts: z.array(z.string().trim().min(3).max(500)).max(200).default([]),
    targetUrls: z.array(z.string().url().max(2000)).max(20).default([]),
    competitors: z.array(z.string().trim().min(2).max(253)).default([]),
    reviewBy: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
    status: z.enum(["active", "closed"]).default("active"),
    createdAt: z.string().datetime(),
  })
  .strict();
export type Topic = z.infer<typeof topicInput>;
export const promptSource = z.enum(["manual", "suggestion", "search_console", "ai_search", "ask"]);
export type PromptSource = z.infer<typeof promptSource>;
export const projectInput = z
  .object({
    domain: z.string().max(253),
    brand: z.string().trim().min(1).max(100),
    aliases: z.array(z.string().trim().min(2).max(100)).default([]),
    strictBrandMatching: z.boolean().optional(),
    competitors: z.array(z.string().trim().min(2).max(253)).default([]),
    prompts: z.array(z.string().trim().min(3).max(500)).default([]),
    promptOrigins: z.array(z.object({ text: z.string().trim().min(3).max(500), source: promptSource }).strict()).optional(),
    locale: z
      .string()
      .max(40)
      .refine((value) => {
        try {
          new Intl.Locale(value);
          return true;
        } catch {
          return false;
        }
      }, "Use a valid language tag")
      .default("en-US"),
    knowledge: z.string().max(50000).default(""),
    topics: z.array(topicInput).max(50).default([])
      .refine((topics) => new Set(topics.map((topic) => topic.id)).size === topics.length, "Each topic needs its own identifier"),
  })
  .strict();
export type ProjectInput = z.infer<typeof projectInput>;
export type Project = ProjectInput & { id: string; createdAt: string };
export const setupDraft = z.object({
  step: z.number().int().min(0).max(3),
  projectId: z.string().uuid().optional(),
  provider: z.enum(providers),
  localOnly: z.boolean(),
  backgroundCrawl: z.boolean().optional(),
  discoveryJobId: z.string().uuid().optional(),
  checkJobId: z.string().uuid().optional(),
  questionRows: z.array(z.object({ id: z.string().uuid(), text: z.string().max(500), selected: z.boolean(), source: promptSource.optional() }).strict()).max(200).optional(),
}).strict();
export type SetupDraft = z.infer<typeof setupDraft> & { revision?: string };
export type Citation = { url: string; title?: string; viewerUrl?: string };
export const websiteCategories = ['organization', 'product', 'publisher', 'directory', 'marketplace', 'platform', 'community'] as const;
export type WebsiteCategory = typeof websiteCategories[number];
export type DiscoveredWebsite = {
  name: string; domain: string; observationIds: string[];
  role?: 'competitor' | 'reference' | 'both';
  reason?: string;
  category?: WebsiteCategory;
  categoryEvidence?: { observationId: string; quote: string; source: 'answer' | 'citation'; url?: string };
};
export type Observation = {
  id: string;
  projectId: string;
  jobId: string;
  prompt: string;
  provider: Provider;
  platform: string;
  model: string;
  locale: string;
  observedAt: string;
  capturedAt?: string;
  cached?: boolean;
  country?: string;
  answer: string;
  citations: Citation[];
  retrievedSources?: Citation[];
  surface: "api" | "consumer_interface" | "unknown";
  retrieval?: "web_search" | "model_only" | "provider_managed";
  webSearchConfirmed?: boolean;
  searchQueries?: string[];
  /** Presence includes a citation or the displayed domain. Older checks only have this combined result. */
  mentioned: boolean;
  namedInAnswer?: boolean;
  explicitRecommendation?: boolean;
  otherChoices?: string[];
  mentionMethod?: 'visible_prose' | 'contextual_prose';
  ambiguousName?: true;
  cited: boolean;
  costUsd: number | null;
};
export type PageEvidence = {
  id: string;
  url: string;
  fetchedAt: string;
  status: number;
  title: string;
  description: string;
  h1: string[];
  text: string;
  canonical: string;
  noindex: boolean;
  schemaTypes: string[];
  structuredDataLimitations?: string[];
  links: string[];
};
/** The workspace is polled every few seconds, so its pages leave out the text and links that only evidence views read. */
export type PageSummary = Omit<PageEvidence, "text" | "links">;
export type ManagedSourceEvidence = {
  id: string;
  jobId: string;
  url: string;
  title: string;
  text: string;
  fetchedAt: string;
  provenance: "managed_public_page";
};
export const auditCoverage = z.object({
  attempted: z.number().int().nonnegative(),
  fetched: z.number().int().nonnegative(),
  failed: z.array(z.object({ url: z.string(), reason: z.string() })),
  excludedByRobots: z.array(z.string()),
  skippedNonHtml: z.array(z.string()).default([]),
  truncated: z.boolean(),
  remainingDiscovered: z.number().int().nonnegative(),
  maxPages: z.number().int().positive(),
});
export type AuditCoverage = z.infer<typeof auditCoverage>;
export const opportunityDetails = z.object({
  type: z.enum(['page_update', 'new_content', 'site_change']),
  pageLabel: z.string().trim().min(1).max(100),
  pageTitle: z.string().trim().min(1).max(300),
  benefit: z.string().trim().min(1).max(600),
  topic: z.string().trim().min(1).max(500).optional(),
}).strict();
/** A shared change can address several questions. A site diagnosis never grants draft authority. */
export const consoleFindingEvidence = z.object({
  kind: z.enum(["diagnosis", "opportunity"]),
  prompt: z.string().min(1).optional(),
  action: z.string().min(1).optional(),
  change: z.object({ id: z.string().min(1), lead: z.boolean(), prompts: z.number().int().positive() }).strict().optional(),
  unresolvedAnswers: z.number().int().positive().optional(),
}).strict();
export type Finding = {
  id: string;
  projectId: string;
  jobId: string;
  title: string;
  description: string;
  priority: "high" | "medium" | "low";
  targetUrl: string;
  pageCheckedAt?: string;
  evidenceIds: string[];
  steps: string[];
  confidence: "known" | "inferred";
  status: "open" | "doing" | "done";
  kind: string;
  /** The reviewed action plan's page order, independent of database insertion or export order. */
  planOrder?: number;
  /** Within a local analysis, the primary candidate for this action and its related tasks. */
  planGroup?: number;
  /** SurfacedBy's identifier for an opportunity it produced. */
  remoteId?: string;
  /** The check that published this advice, even after the opportunity is measured again. */
  remoteScanId?: string;
  evidenceAsOf?: string | null;
  consoleEvidence?: z.infer<typeof consoleFindingEvidence>;
  opportunity?: z.infer<typeof opportunityDetails>;
};
export const contentTask = z.object({
  mode: z.enum(["article", "page_update"]),
  findingId: z.string().min(1).max(200).optional(),
  targetUrl: z.string().url().optional(),
  recommendation: z.object({
    title: z.string().max(200),
    description: z.string().max(3000),
    steps: z.array(z.string().max(2000)),
  }).strict().optional(),
}).strict()
  .refine(task => Boolean(task.findingId) === Boolean(task.recommendation) && (!task.targetUrl || Boolean(task.findingId)), 'Keep the opportunity and target page together')
  .refine(task => task.mode !== 'page_update' || Boolean(task.findingId && task.targetUrl), 'A page update requires its source opportunity and target page');
export type ContentTask = z.infer<typeof contentTask>;
export const jobKinds = ["audit", "discover", "competitors", "measure", "diagnose", "content", "revise", "recheck", "ask"] as const;
export const jobInput = z
  .object({
    projectId: z.string().uuid(),
    kind: z.enum(jobKinds),
    contentId: z.string().uuid().optional(),
    findingId: z.string().uuid().optional(),
    contentMode: z.enum(["article", "page_update"]).optional(),
    revisionInstructions: z.string().trim().min(3).max(2000).optional(),
    provider: z.enum(providers).optional(),
    model: z.string().max(150).optional(),
    platform: z.string().regex(/^[a-z][a-z0-9_]{0,63}$/).default("chat_gpt"),
    maxCostUsd: z.number().finite().min(0).max(10000).default(0),
    topic: z.string().max(1000).optional(),
    render: z.boolean().default(false),
    webSearch: z.boolean().default(true),
    discoverCompetitors: z.boolean().optional(),
    prepareRecommendations: z.boolean().optional(),
    measurementJobId: z.string().uuid().optional(),
    auditJobId: z.string().uuid().optional(),
    maxPages: z.number().int().positive().max(100000).default(100),
    background: z.boolean().optional(),
    topicId: z.string().uuid().optional(),
    askId: z.string().uuid().optional(),
    question: z.string().trim().min(3).max(500).optional(),
  })
  .strict()
  .refine(input => !input.prepareRecommendations || ['measure', 'recheck'].includes(input.kind) && ['chatgpt', 'openrouter'].includes(input.provider ?? ''), 'Automatic recommendations require a ChatGPT or OpenRouter visibility check')
  .refine(input => !input.background || input.kind === 'audit', 'Only website checks run in paced background batches')
  .refine((input) => !input.topicId || ["measure", "recheck"].includes(input.kind), "Only visibility checks can be limited to a topic")
  .refine((input) => input.kind === "ask" ? Boolean(input.askId && input.question) : !input.askId && !input.question, "An ask needs one question and its identifier")
  .refine((input) => input.provider !== "deepseek" || ["ask", "measure", "recheck"].includes(input.kind), "DeepSeek runs Asks and visibility checks only")
  .refine((input) => input.kind !== 'revise' || (!!input.contentId && !!input.revisionInstructions), 'Choose a draft and describe the revision')
  .refine((input) => input.kind !== 'competitors' || !!input.measurementJobId, 'Choose a saved visibility check')
  .refine((input) => (input.kind === 'discover') === !!input.auditJobId, 'Question suggestions read one website audit')
  .refine(input => (!input.findingId && !input.contentMode) || input.kind === 'content', 'Content options apply only to a new draft')
  .refine(input => input.contentMode !== 'page_update' || !!input.findingId, 'Choose a page improvement before drafting its changes');
export type JobInput = z.infer<typeof jobInput>;
export const jobRequest = jobInput.safeExtend({
  expectedProjectRevision: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  expectedConnections: expectedConnectionsSchema.optional(),
});
export const resumeApproval = z.object({
  reviewed: z.boolean(),
  confirmedConnection: z.string().min(1).max(200).optional(),
  maxCostUsd: z.number().finite().min(0).max(10000).optional(),
}).strict();
/** An ask's answers are saved apart from observations, so no evidence view, rate or trend can read them. */
export const answerKind = (job: Pick<JobInput, "kind">) => job.kind === "ask" ? "ask-answer" : "observation";
export type Job = JobInput & {
  id: string;
  status:
    "queued" | "running" | "paused" | "completed" | "failed" | "cancelled";
  createdAt: string;
  updatedAt: string;
  step: number;
  progress: string;
  error: string | null;
  result: unknown;
  spentUsd: number;
  costBasis?: "reported" | "includes_estimates";
  requestedAnswers?: number;
  /** Set when the user acknowledges a run that did not finish, so it stops asking for attention. */
  dismissedAt?: string;
  /** Local crawl batches yield the worker to interactive work until this time. */
  availableAt?: string;
};
export type Model = {
  id: string;
  name: string;
  contextLength: number;
  inputUsd: number;
  outputUsd: number;
  maxOutputTokens?: number;
};
export class ProviderError extends Error {
  constructor(
    public code: string,
    message: string,
    public uncertain = false,
    public remoteCode?: string,
    public httpStatus?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}
export const credentialInput = z.discriminatedUnion("provider", [
  z
    .object({ provider: z.literal("openrouter"), key: z.string().min(10) })
    .strict(),
  z
    .object({
      provider: z.literal("dataforseo"),
      login: z.string().min(1),
      password: z.string().min(1),
    })
    .strict(),
  z
    .object({ provider: z.literal("console"), key: z.string().min(10) })
    .strict(),
  z
    .object({ provider: z.literal("deepseek"), key: z.string().trim().min(10).max(500) })
    .strict(),
]);
export type CredentialInput = z.infer<typeof credentialInput>;
