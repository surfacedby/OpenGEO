import { Connections } from "./oauth.js";
import { Vault } from "./vault.js";
import {
  ProviderError,
  type Provider,
  type Model,
  type Citation,
  type CredentialInput,
} from "./contracts.js";
import { providerJson, isPublicEvidenceUrl, viewerDestination } from "./network.js";
import { deepseekComplete, deepseekJson, deepseekModels } from './deepseek.js';
import { Agent } from 'undici';
const chatGPTTimeoutMs = 15 * 60 * 1000;
const chatGPTAgent = new Agent({ headersTimeout: chatGPTTimeoutMs, bodyTimeout: chatGPTTimeoutMs });

/** Align socket and request deadlines so a reasoning pause does not discard a healthy subscription response. */
async function chatGPTResponse<T>(init: RequestInit, signal: AbortSignal, consume: (response: Response) => Promise<T>): Promise<T> {
  const request: RequestInit & { dispatcher: Agent } = { ...init, redirect: 'error', dispatcher: chatGPTAgent, signal: AbortSignal.any([signal, AbortSignal.timeout(chatGPTTimeoutMs)]) };
  try { return await consume(await fetch('https://api.openai.com/v1/responses', request)); }
  catch (error) {
    if (error instanceof ProviderError) throw error;
    const failure = error as { name?: string; cause?: { code?: string } };
    const timeout = failure.name === 'TimeoutError' || ['UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT'].includes(failure.cause?.code ?? '');
    throw new ProviderError('interrupted', timeout ? 'ChatGPT did not finish within the response allowance. Saved progress is kept; review plan usage before retrying.' : 'The ChatGPT connection ended before completion was confirmed. Saved progress is kept; review plan usage before retrying.', true);
  }
}
export type Completion = {
  text: string;
  costUsd: number | null;
  citations: Citation[];
  retrievedSources?: Citation[];
  model: string;
  webSearchConfirmed?: boolean;
  searchQueries?: string[];
  /** The cost was computed by OpenGEO from reported usage and published rates, not reported in dollars. */
  costEstimated?: boolean;
};
function reportedCost(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
export function parseDfs(body: any, platform?: string): Completion {
  const task = body?.tasks?.[0];
  if (body?.status_code !== 20000 || task?.status_code !== 20000)
    throw new ProviderError(
      "provider",
      "The measurement provider did not complete the task.",
      Boolean(task?.cost),
    );
  const result = task.result?.[0];
  if (!result)
    throw new ProviderError(
      "invalid_response",
      "Measurement returned no answer.",
      true,
    );
  const sections: any[] = Array.isArray(result.items) ? result.items
    .flatMap((item: any) => Array.isArray(item?.sections) ? item.sections : [])
    .filter((section: any) => section && typeof section === 'object') : [];
  const text = sections
    .filter((s: any) => s.type === "text" && typeof s.text === "string")
    .map((s: any) => s.text)
    .join("\n");
  // A malformed slot still occupies its original position in a numbered source list.
  const annotations: unknown[] = sections.flatMap((s: any) => Array.isArray(s.annotations) ? s.annotations : []);
  const evidence = dfsSourceEvidence(platform, text, annotations);
  if (!text.trim())
    throw new ProviderError(
      "invalid_response",
      "Measurement returned no usable answer.",
      true,
    );
  return {
    text,
    costUsd: reportedCost(task.cost),
    ...evidence,
    ...(typeof result.web_search === 'boolean' ? { webSearchConfirmed: result.web_search } : {}),
    ...(Array.isArray(result.fan_out_queries) ? { searchQueries: result.fan_out_queries
      .filter((query: unknown): query is string => typeof query === 'string' && !!query.trim())
      .map((query: string) => query.trim()) } : {}),
    model: result.model_name,
  };
}
function credentialHeaders(provider: Provider, credential: { key?: string; login?: string; password?: string }): Record<string, string> {
  return {
    "Content-Type": "application/json",
    ...(provider === "console" ? { "X-API-Key": credential.key ?? "" } : {
      Authorization: provider === "dataforseo"
        ? "Basic " + Buffer.from(credential.login + ":" + credential.password).toString("base64")
        : "Bearer " + credential.key,
    }),
  };
}
export class Providers {
  constructor(
    readonly vault: Vault,
    readonly connections: Connections,
  ) {}
  deepseekKey(): string {
    const key = this.vault.get("deepseek")?.key;
    if (typeof key !== "string" || !key) throw new ProviderError("auth", "Connect DeepSeek in Settings.");
    return key;
  }
  headers(provider: Provider): Record<string, string> {
    const c = this.vault.get(provider);
    if (!c)
      throw new ProviderError("auth", "Connect this provider in Settings.");
    return credentialHeaders(provider, c);
  }
  /** Validate with read-only account endpoints before replacing a working local credential. */
  async validateConnection(input: CredentialInput) {
    if (input.provider === "deepseek") {
      const balance = await deepseekJson("/user/balance", input.key);
      if (typeof balance.is_available !== "boolean" || !Array.isArray(balance.balance_infos))
        throw new ProviderError("invalid_response", "DeepSeek did not confirm this connection. Your previous connection was kept.");
      return;
    }
    const urls = {
      openrouter: "https://openrouter.ai/api/v1/key",
      dataforseo: "https://api.dataforseo.com/v3/appendix/user_data",
      console: "https://api.surfacedby.com/api/v1/console/capabilities",
    };
    const result = await providerJson(urls[input.provider], { headers: credentialHeaders(input.provider, input) }, 20000);
    if (input.provider === "dataforseo") {
      if (result.status_code !== 20000 || result.tasks?.[0]?.status_code !== 20000)
        throw new ProviderError("auth", "DataForSEO could not verify these credentials. Check your API login and password.");
    } else if (!result.data || typeof result.data !== "object" || Array.isArray(result.data)) {
      throw new ProviderError("invalid_response", "The provider did not confirm this connection. Your previous connection was kept.");
    }
  }
  async models(provider: Provider, platform = "chat_gpt"): Promise<Model[]> {
    if (provider === "chatgpt") {
      const b = await providerJson("https://api.openai.com/v1/models", {
        headers: {
          Authorization: "Bearer " + (await this.connections.token()),
        },
      });
      return (b.models ?? [])
        .filter((x: any) => x.visibility === "list")
        .map((x: any) => ({
          id: x.slug,
          name: x.display_name,
          contextLength: x.context_window ?? 32768,
          inputUsd: 0,
          outputUsd: 0,
        }));
    }
    if (provider === "openrouter") {
      const b = await providerJson("https://openrouter.ai/api/v1/models");
      return (b.data ?? [])
        .filter(
          (x: any) =>
            x.architecture?.output_modalities?.includes("text") &&
            x.supported_parameters?.includes("max_tokens") &&
            Number.isFinite(Number(x.pricing?.prompt)) &&
            Number.isFinite(Number(x.pricing?.completion)) &&
            Number(x.pricing?.prompt) >= 0 && Number(x.pricing?.completion) >= 0 &&
            x.pricing?.prompt != null && x.pricing?.completion != null &&
            Number(x.pricing?.request ?? 0) === 0,
        )
        .map((x: any) => ({
          id: x.id,
          name: x.name,
          contextLength: x.context_length,
          inputUsd: Number(x.pricing.prompt),
          outputUsd: Number(x.pricing.completion),
          maxOutputTokens: x.top_provider?.max_completion_tokens,
        }))
        .sort(
          (a: Model, b: Model) =>
            Number(b.id === "openai/gpt-6-sol") -
              Number(a.id === "openai/gpt-6-sol") ||
            a.name.localeCompare(b.name),
        );
    }
    if (provider === "dataforseo") {
      const b = await providerJson(
        "https://api.dataforseo.com/v3/ai_optimization/" +
          platform +
          "/llm_responses/models",
        { headers: this.headers(provider) },
      );
      if (b.status_code !== 20000)
        throw new ProviderError(
          "provider",
          "Unable to load measurement models.",
        );
      return (b.tasks?.[0]?.result ?? [])
        .filter((x: any) => x.web_search_supported !== false)
        .map((x: any) => ({
          id: x.model_name,
          name: x.model_name,
          contextLength: 32768,
          inputUsd: 0,
          outputUsd: 0,
        }));
    }
    if (provider === "deepseek") {
      const b = await deepseekJson("/models", this.deepseekKey());
      return deepseekModels((b.data ?? []).map((m: any) => m?.id).filter((id: unknown) => typeof id === "string"));
    }
    // Managed jobs have a quoted price; their model metadata is not a token-price catalog.
    return [];
  }
  async complete(
    provider: Provider,
    model: string,
    instructions: string,
    input: string,
    signal: AbortSignal,
    maxTokens = 4096,
    webSearch = false,
    prices?: Pick<Model, "inputUsd" | "outputUsd">,
  ): Promise<Completion> {
    if (provider === "openrouter") {
      if (!prices || ![prices.inputUsd, prices.outputUsd].every((price) => Number.isFinite(price) && price >= 0 && Number.isFinite(price * 1_000_000)))
        throw new ProviderError("estimate", "This model has no usable price bounds. Refresh the model list before running paid work.");
      const b = await providerJson(
        "https://openrouter.ai/api/v1/chat/completions",
        {
          method: "POST",
          headers: this.headers(provider),
          signal,
          body: JSON.stringify({
            model,
            messages: [
              { role: "system", content: instructions },
              { role: "user", content: input },
            ],
            max_tokens: maxTokens,
            usage: { include: true },
            provider: { require_parameters: true,
              max_price: { prompt: prices.inputUsd * 1_000_000, completion: prices.outputUsd * 1_000_000, request: 0 } },
          }),
        },
      );
      const choice = b.choices?.[0];
      if (choice?.finish_reason !== "stop")
        throw new ProviderError(
          "incomplete",
          "The model did not finish this pass. Review provider usage before retrying.",
          true,
        );
      if (
        typeof choice.message?.content !== "string" ||
        !choice.message.content.trim()
      )
        throw new ProviderError(
          "invalid_response",
          "No usable model output.",
          true,
        );
      return {
        text: choice.message.content,
        costUsd: reportedCost(b.usage?.cost),
        citations: safeCitations(choice.message?.annotations ?? []),
        model: b.model,
      };
    }
    if (provider === "deepseek") {
      const answer = await deepseekComplete(this.deepseekKey(), model, instructions, input, signal, maxTokens, webSearch);
      const citations = safeCitations(answer.links);
      return { text: answer.text, costUsd: answer.costUsd, costEstimated: true, citations, retrievedSources: otherSearchLinks(answer.retrievedSources, citations), model: answer.model,
        webSearchConfirmed: answer.webSearchConfirmed, searchQueries: answer.searchQueries };
    }
    if (provider !== "chatgpt")
      throw new ProviderError(
        "capability",
        "Select ChatGPT or OpenRouter for local content.",
      );
    return chatGPTResponse({
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + (await this.connections.token()),
      },
      body: JSON.stringify({
        model,
        instructions,
        input: [{ role: "user", content: input }],
        store: false,
        stream: true,
        // A visibility check needs a fresh search; merely offering the tool lets the model skip it.
        ...(webSearch ? { tools: [{ type: "web_search" }], tool_choice: "required" } : {}),
      }),
    }, signal, async r => {
    if (!r.ok) {
      const b = await r.json().catch(() => null);
      const code = b?.error?.code;
      throw new ProviderError(
        r.status === 429 ? "quota" : r.status === 401 ? "auth" : "provider",
        r.status === 429
          ? "ChatGPT usage limit reached. Manage usage or resume later."
          : code === "subscription_sharing_user_not_eligible" ? "This ChatGPT account is not eligible for plan sharing. Review account eligibility; repeated sign-in will not resolve this restriction."
          : code === "subscription_sharing_unsupported_capability" ? "This model or account does not allow the requested capability. Change the model or turn off web search before starting a new check."
          : "ChatGPT could not complete this request.",
        r.status >= 500,
      );
    }
    if (!r.body)
      throw new ProviderError("interrupted", "The stream did not start.", true);
    let buffer = "",
      text = "",
      completed = false, webSearchConfirmed = false;
    let citations: Citation[] = [], searchQueries: string[] = [];
    const finishedItems = new Map<number, any>();
    const decoder = new TextDecoder();
    responseStream: for await (const chunk of r.body) {
      buffer += decoder.decode(chunk, { stream: true });
      if (buffer.length > 2_000_000)
        throw new ProviderError(
          "invalid_response",
          "Response exceeded the size limit.",
          true,
        );
      let end;
      while ((end = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, end).trim();
        buffer = buffer.slice(end + 1);
        if (!line.startsWith("data:") || line === "data: [DONE]") continue;
        const event = JSON.parse(line.slice(5));
        if (event.type === "response.output_text.delta")
          text += event.delta ?? "";
        if (event.type === "response.output_item.done")
          finishedItems.set(event.output_index, event.item);
        if (event.type === "response.output_text.annotation.added")
          citations.push(...safeCitations([event.annotation]));
        if (text.length > 2_000_000)
          throw new ProviderError(
            "invalid_response",
            "Response exceeded the size limit.",
            true,
          );
        if (event.type === "response.completed") {
          completed = event.response?.status === "completed";
          // Plan sharing may omit output in the terminal event. Completed stream items still carry the actual tool and citation evidence.
          const output = event.response?.output?.length ? event.response.output : [...finishedItems.entries()].sort(([a], [b]) => a - b).map(([, item]) => item);
          webSearchConfirmed = output.some((item: any) => item.type === "web_search_call" && item.status === "completed");
          searchQueries = reportedSearches(output);
          const parts = output.flatMap((item: any) => item.content ?? []).filter((part: any) => part.type === "output_text");
          const finalText = parts.map((part: any) => part.text ?? "").join("\n");
          if (finalText.trim()) text = finalText;
          citations = safeCitations([...citations, ...parts.flatMap((part: any) => part.annotations ?? [])]);
          if (completed) break responseStream;
        }
        if (
          ["response.failed", "response.incomplete", "error"].includes(
            event.type,
          )
        ) {
          const code =
            event.response?.error?.code ?? event.error?.code ?? event.code;
          throw new ProviderError(
            String(code).includes("usage_limit") ? "quota" : "incomplete",
            "ChatGPT stopped this response. No paid fallback was used.",
            !String(code).includes("usage_limit"),
          );
        }
      }
    }
    if (!completed || !text.trim())
      throw new ProviderError(
        "interrupted",
        "ChatGPT did not confirm completion. Review usage before retrying.",
        true,
      );
    return { text, costUsd: 0, citations, model, webSearchConfirmed, searchQueries };
    });
  }
  async measure(
    platform: string,
    model: string,
    prompt: string,
    locale: string,
    signal: AbortSignal,
  ) {
    const b = await providerJson(
      "https://api.dataforseo.com/v3/ai_optimization/" +
        platform +
        "/llm_responses/live",
      {
        method: "POST",
        headers: this.headers("dataforseo"),
        signal,
        body: JSON.stringify([
          {
            model_name: model,
            user_prompt: prompt,
            web_search: true,
            max_output_tokens: 2048,
            ...(platform === "chat_gpt"
              ? { web_search_country_iso_code: locale.split("-")[1] ?? "US" }
              : {}),
          },
        ]),
      },
    );
    return parseDfs(b, platform);
  }
  async console(
    path: string,
    body?: unknown,
    key?: string,
    signal?: AbortSignal,
    method?: "POST" | "PATCH",
    onRetryAt?: (time: number) => void,
  ) {
    return providerJson("https://api.surfacedby.com/api/v1/console" + path, {
      method: method ?? (body ? "POST" : "GET"),
      headers: {
        ...this.headers("console"),
        ...(key ? { "Idempotency-Key": key } : {}),
      },
      signal,
      body: body ? JSON.stringify(body) : undefined,
    }, undefined, onRetryAt);
  }
}

/** Searches are kept as the provider reported them for completed search calls, so a reader can see which queries led to the cited pages. */
export function reportedSearches(output: unknown): string[] {
  const seen = new Set<string>(), queries: string[] = [];
  if (!Array.isArray(output)) return queries;
  for (const item of output) {
    if (item?.type !== "web_search_call" || item.status !== "completed" || !item.action || typeof item.action !== "object") continue;
    for (const query of [item.action.query, ...(Array.isArray(item.action.queries) ? item.action.queries : [])]) {
      if (typeof query !== "string") continue;
      const text = query.replace(/\s+/g, " ").trim().slice(0, 300);
      if (!text || seen.has(text.toLowerCase()) || queries.length >= 20) continue;
      seen.add(text.toLowerCase()); queries.push(text);
    }
  }
  return queries;
}
/** Perplexity numbers its original retrieval pool. Filtering unsafe or repeated URLs
 * before resolving those numbers would attribute the answer to a different page. */
function dfsSourceEvidence(platform: string | undefined, text: string, annotations: unknown[]) {
  if (platform !== 'perplexity') return { citations: safeCitations(annotations) };
  const referenced = new Set<number>();
  for (const match of text.matchAll(/\[(\d+)\]/g)) {
    const index = Number(match[1]) - 1;
    if (index >= 0 && index < annotations.length) referenced.add(index);
  }
  // Match the dashboard's historical annotation fallback when the split is unknown.
  if (!referenced.size) return { citations: safeCitations(annotations) };
  const citations = safeCitations(annotations.filter((_, index) => referenced.has(index)));
  const retrievedSources = otherSearchLinks(annotations.filter((_, index) => !referenced.has(index)), citations);
  return { citations, retrievedSources };
}

/** Only publicly linkable pages distinct from citations belong in the optional search evidence. */
export function otherSearchLinks(raw: unknown, citations: Citation[]): Citation[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const citedUrls = new Set(citations.map(source => new URL(source.url).href));
  return safeCitations(raw).filter(source => !citedUrls.has(new URL(source.url).href));
}
/** Citation metadata is projected explicitly, without supplier tracking fields or invented links. */
export function safeCitations(annotations: unknown): Citation[] {
  const seen = new Map<string, Citation>();
  if (!Array.isArray(annotations)) return [];
  for (const annotation of annotations) {
    if (!annotation || typeof annotation !== "object" || Array.isArray(annotation)) continue;
    const citation = annotation.url_citation ?? annotation;
    if (!citation || typeof citation !== "object" || Array.isArray(citation)) continue;
    if (typeof citation.url !== "string" || !isPublicEvidenceUrl(citation.url)) continue;
    const destination = viewerDestination(citation.url);
    const url = destination ?? citation.url;
    const href = new URL(url).href;
    const source: Citation = seen.get(href) ?? { url };
    if (!source.title && typeof citation.title === 'string') source.title = citation.title;
    if (destination) source.viewerUrl ??= citation.url;
    else {
      const original = citation.viewerUrl ?? citation.original_url;
      if (typeof original === 'string' && viewerDestination(original) === href) source.viewerUrl ??= original;
    }
    if (source.viewerUrl) source.url = href;
    seen.set(href, source);
  }
  return [...seen.values()];
}
