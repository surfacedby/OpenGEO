import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { localCall, requestId, reviewConnections, submission } from "./local-client.js";
import identity from "../brand/identity.json";
import { previewInput, askInput } from './asks.js';
import { jobRequest, resumeApproval } from './contracts.js';
import packageInfo from "../package.json";
const server = new McpServer({ name: identity.name, version: packageInfo.version });
async function call(path: string, body?: unknown, id?: string) {
  const { ok, data: result } = await localCall(path, body, id);
  return {
    isError: !ok,
    content: [{ type: "text" as const, text: JSON.stringify(result) }],
  };
}
server.registerTool(
  "list_projects",
  {
    description: "List local " + identity.name + " projects",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  () => call("/projects"),
);
server.registerTool(
  "review_connections",
  {
    description: "Review connected providers and their current settings. Pass expectedConnections to start_workflow to reject a changed connection or configured request estimate.",
    inputSchema: {},
    annotations: { readOnlyHint: true },
  },
  async () => ({ content: [{ type: "text" as const, text: JSON.stringify(await reviewConnections()) }] }),
);
server.registerTool(
  "read_workspace",
  {
    description: "Read local evidence, opportunities and drafts",
    inputSchema: { projectId: z.string().uuid() },
    annotations: { readOnlyHint: true },
  },
  ({ projectId }) => call("/projects/" + projectId + "/workspace"),
);
server.registerTool(
  "start_audit",
  {
    description:
      "Audit public pages. This contacts the website but does not use a paid provider.",
    inputSchema: { projectId: jobRequest.shape.projectId, requestId },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  input => call("/jobs", ...submission({ ...input, kind: "audit" })),
);
server.registerTool(
  "start_workflow",
  {
    description:
      "Run a selected provider workflow with an explicitly approved USD budget. Never substitute providers. DeepSeek runs measure and recheck only; recommendations, suggestions, competitors and content stay with the other providers.",
    inputSchema: {
      ...z.object(jobRequest.shape).pick({ projectId: true, contentId: true, findingId: true, contentMode: true,
        revisionInstructions: true, model: true, platform: true, topic: true, webSearch: true,
        measurementJobId: true, auditJobId: true, topicId: true, expectedConnections: true,
        expectedProjectRevision: true, discoverCompetitors: true, prepareRecommendations: true }).shape,
      kind: jobRequest.shape.kind.exclude(["audit", "ask"]),
      provider: jobRequest.shape.provider.unwrap(),
      maxCostUsd: jobRequest.shape.maxCostUsd.unwrap(),
      requestId,
    },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  (input) => call("/jobs", ...submission(input)),
);
server.registerTool(
  "read_job",
  {
    description: "Read workflow status",
    inputSchema: { id: z.string().uuid() },
    annotations: { readOnlyHint: true },
  },
  ({ id }) => call("/jobs/" + id),
);
server.registerTool(
  "preview_resume",
  {
    description: "Read the saved spending ceiling and uncertain requests before approving a paused workflow.",
    inputSchema: { id: z.string().uuid() },
    annotations: { readOnlyHint: true },
  },
  ({ id }) => call("/jobs/" + id + "/resume-preview"),
);
server.registerTool(
  "resume_workflow",
  {
    description: "Resume only after reviewing preview_resume. When the account changed, get explicit consent and pass its exact connectionChange as confirmedConnection. A blocked submission must be recovered separately.",
    inputSchema: { id: z.string().uuid(), ...resumeApproval.shape },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  ({ id, ...approval }) => call("/jobs/" + id + "/resume", approval),
);
server.registerTool(
  "recover_console_submission",
  {
    description: "When preview_resume allows recovery, retrieve the original SurfacedBy check and charge. This saves the matched receipt locally without starting or resuming a check. Review again afterward.",
    inputSchema: { id: z.string().uuid() },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  ({ id }) => call("/jobs/" + id + "/recover-console-submission", {}),
);
server.registerTool(
  "cancel_workflow",
  {
    description: "Stop a saved workflow and request remote cancellation. Completed work may remain billable; inspect the saved receipt afterward.",
    inputSchema: { id: z.string().uuid() },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  },
  ({ id }) => call("/jobs/" + id + "/cancel", {}),
);
server.registerTool(
  "list_ask_engines",
  {
    description: "List the engines an ask can use for a project, whether each is available and why not, how each is priced, and the default spending limit.",
    inputSchema: { projectId: z.string().uuid() },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  ({ projectId }) => call("/projects/" + projectId + "/asks/engines"),
);
server.registerTool(
  "estimate_ask",
  {
    description: "Estimate one question on the chosen engines without running it. Pass the returned expectedConnections to ask_engines to check the reviewed accounts and configured estimate. SurfacedBy prices are checked again against the spending limit. ChatGPT uses the connected plan and its limits; SurfacedBy returns a quote; DataForSEO uses the saved per-request estimate and its actual charge can differ; DeepSeek returns the most one answer can cost, and its recorded cost is computed from reported tokens and searches.",
    inputSchema: { projectId: jobRequest.shape.projectId, ...previewInput.shape },
    annotations: { readOnlyHint: true, openWorldHint: true },
  },
  ({ projectId, ...input }) => call("/projects/" + projectId + "/asks/estimate", input),
);
server.registerTool(
  "ask_engines",
  {
    description: "Ask one question of the chosen engines once. Pass expectedConnections from estimate_ask. The shared spending limit must cover the estimates. OpenGEO never substitutes an engine. One-off answers stay outside visibility evidence.",
    inputSchema: { projectId: jobRequest.shape.projectId, ...askInput.shape, requestId },
    annotations: { readOnlyHint: false, openWorldHint: true },
  },
  ({ projectId, ...input }) => call("/projects/" + projectId + "/asks", ...submission(input)),
);
server.registerTool(
  "read_ask",
  {
    description: "Read one ask's answers per engine with their state, citations, searches and cost, or every ask for the project when askId is omitted.",
    inputSchema: { projectId: z.string().uuid(), askId: z.string().uuid().optional() },
    annotations: { readOnlyHint: true },
  },
  ({ projectId, askId }) => call("/projects/" + projectId + "/asks" + (askId ? "/" + askId : "")),
);
await server.connect(new StdioServerTransport());
