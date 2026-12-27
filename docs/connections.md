# Connections and costs

For each answer, AsCited checks the higher of your current estimate and the one saved with the run or schedule. Lowering your estimate won’t let a previous approval buy more answers. To use a lower estimate for future scheduled checks, remove the old schedule and create a new one.

You can save a website, organize prompts and check public pages without an AI account. To collect answers, choose an **Answer connection** during setup or open **App settings > Connections**. A connection is available to every website on this installation. Choose which one to use each time you run a check.

| Connection | What it adds | What you need |
| --- | --- | --- |
| ChatGPT | Answer checks, analysis, question suggestions and content | An eligible subscription and the required account permissions. No separate API key; plan limits apply. |
| OpenRouter | Answers without live web search, question suggestions, analysis and content | An OpenRouter account with available credit. Connect with OAuth or an existing key. Model usage is billed by OpenRouter. |
| DataForSEO | Answer collection with web search requested | A login, API password and saved cost estimate per answer. Add OpenRouter for analysis and content. |
| DeepSeek | Visibility checks, scheduled checks and one-off answers with optional web searches by DeepSeek | An API key and sufficient balance for the planned requests. |
| SurfacedBy | Managed checks and insights; suggestions, reviews and drafts when supported | An account with credit and a server that supports the requested operation. Availability is checked before it is offered. |

![App settings showing ChatGPT, SurfacedBy, DataForSEO, OpenRouter and DeepSeek before sign-in](../assets/provider-preview.webp)

*This workspace has only a local website check for example.com. All five connections are optional.*

Connections apply to every website on this installation. If someone changes an account while you’re reviewing a check, confirm the current settings before starting. In Ask, choose **Review engines** and select the engines again. Your question stays in the editor.

Credentials are encrypted on your installation and excluded from project exports. After restoring a backup on a new device, reconnect the services you need before requesting new answers.

Use **Ask** for a one-off comparison. Use **Visibility** for a check you want to track over time. In **Prompts > Topics**, open a topic and choose **Check this topic** to limit the check to that group of questions.

## ChatGPT

AsCited implements the [published subscription-sharing protocol](https://developers.openai.com/siwc/token-sharing-open-source/) independently. Eligibility, preview access and permissions can change; a ChatGPT account does not automatically guarantee access. The example DevKit is not bundled.

Checks request web search through your connection. Search availability depends on your account and chosen answer settings. Results are samples and can differ from a conversation you start on the ChatGPT website or app.

When self-hosting in local mode, use a [local port forward](distribution.md#remote-access) so the sign-in browser can reach the callback on the AsCited host. Optional [private-network mode](remote-access.md#connect-ai-services) also supports pasting the exact one-time loopback redirect URL into the authenticated workspace. Do not expose an unprotected backend or share that URL to make sign-in work.

## OpenRouter

Choose a model after connecting. This connection answers without live web search. Source links must come from the returned evidence; an answer is not proof of a current web search.

OpenRouter bills for the selected model. AsCited bounds output and estimates cost using model rates; rates can change. Review the approved ceiling before running work.

## DataForSEO

After connecting, choose **Manage** on the DataForSEO card, enter your **Spending estimate per answer (USD)** and choose **Save estimate**. This estimate applies to all websites. Disconnecting or replacing these credentials clears the estimate. Save a new one before collecting answers. You can collect answers with DataForSEO alone. Connect OpenRouter as well for analysis and content. Results can differ from a conversation in a chat app. AsCited keeps the original settings privately so trends only compare matching checks.

A direct DataForSEO request has no per-request dollar cap. Its actual charge can exceed an estimate. Use conservative estimates in AsCited and spending controls in the provider account.

## SurfacedBy

SurfacedBy is optional. You can keep using local projects and exports without a managed account.

AsCited checks the connected server's capabilities before offering managed work. A visibility scan collects answers and waits for SurfacedBy's analysis and recommendations. Ask requests one answer per selected engine without buying a full scan. Suggestions and drafts require a separate price review when available.

Engine availability comes from your connected account. Full checks and single-question checks may support different engines. Ask shows which engines can answer one question, and checks availability again before starting paid work. An unavailable single-question check is never replaced with a full scan.

**Managed features are experimental in this beta.** The desktop release does not certify live supplier quality, billing and refund recovery, worker activation, usage delivery or historical imports. Availability depends on the connected service; see the [beta notes](releases/v0.1.0-beta.4.md).

## DeepSeek

DeepSeek runs visibility checks (all questions or one topic, on demand or on a schedule) and one-off Asks. It collects answers only: recommendations, question suggestions, competitor reviews and content stay with your other connections. Paste an API key from the [DeepSeek platform](https://platform.deepseek.com/api_keys); AsCited checks it against DeepSeek's balance endpoint before saving it. The key is sent to `api.deepseek.com` and nowhere else.

DeepSeek can search the web automatically during a check or Ask, with up to four searches per answer. AsCited shows the reported searches and cited pages with the answer.

DeepSeek bills input tokens (less when its cache is hit), output tokens, and $0.75 per 1,000 searches that return results. Peak-hour rates, 01:00 to 04:00 and 06:00 to 10:00 UTC on weekdays, are twice the off-peak rates. AsCited keeps a dated copy of the [published prices](https://api-docs.deepseek.com/quick_start/pricing) and costs each answer from the token counts DeepSeek reports, at the rate in force when each request started. DeepSeek does not report a charge, so the recorded cost is labelled as an estimate. DeepSeek bills Chinese public holidays off-peak; AsCited costs them at peak, which errs high.

The Ask price reads "up to": it reserves an allowance for the answer and its searches at peak rates. Before each paid request, AsCited checks that the remaining allowance covers its input, output and search charges. A growing search conversation can pause before another request. Actual usage can be lower; the provider's billing record remains authoritative. An insufficient balance also pauses the answer without switching providers.

A visibility check applies the same rule to every question. Each answer starts only if its allowance fits the remaining check budget. The suggested budget is a starting point, not a guarantee that every answer will finish. If it runs out, the check pauses and keeps completed answers. A schedule adds a monthly spending ceiling; a scheduled check that cannot fit does not start. These limits control spending, not a subscription or expiring credits.

A DeepSeek check is a reading of its own. The brand view shows the newest check from any connection, labelled with its engine, and each engine keeps its own trend and comparison. Recommendations keep reading the newest check from a connection that prepares them, so a DeepSeek check never replaces them.

## Google Search Console

Open **Prompts > Search Console** to [turn Google search queries into prompts](search-console.md) with a CSV export or a read-only connection. The **AI searches** tab shows searches reported by AI services while answering your prompts.

## Spending, pauses and cancellation

Ask selects your ChatGPT plan by default when it’s connected. Choose paid engines for each question. One spending limit covers them together. For example, two answers quoted at $0.10 and $0.30 fit a $0.40 limit.

For a website already connected to SurfacedBy, AsCited checks each selected engine's quote before starting the group. If a quote fails, refresh prices, edit the question or deselect that engine.

For a new website, Ask uses the one-answer prices published by your SurfacedBy connection to check whether your selection fits your limit. Previewing prices leaves the website unregistered. When you start the Ask, AsCited registers the website and requests a quote for each answer. An engine whose quote exceeds its share of your limit stops before purchase. If the price is unavailable, refresh prices or choose another engine before starting.

Your direct DataForSEO connection uses your saved per-request estimate. Its actual charge can differ. AsCited records the reported cost and stops further work if it exceeds the limit. After an ask, selection returns to your ChatGPT plan.

SurfacedBy prices come from the connected service. When it supplies a single-answer price menu, Ask shows each engine's maximum price before you type. Estimates are free. After you enter your question, Ask shows the current quote's dollar amount and expiry, refreshes expired quotes, and lets you retry an unavailable price. Execution checks a current quote against your approved limit and reserves only that quoted maximum. A $0.10 quote under a $1 limit holds $0.10, leaving the rest of your credit available. Unused reserved credits are returned when the final charge is confirmed. The original valuation and reservation stay with the run for its charge and refund; an app update or later price change does not rewrite its receipt.

If the app loses the response, use its retry option with the same settings. For [CLI and MCP requests](development.md#prices-and-retries), save a request ID before starting and reuse it when retrying. Without that ID, check Ask history first to avoid paying twice. A request key cannot add engines or raise an existing Ask's approval. An Ask leaves the website's saved brand settings in SurfacedBy intact. One-off answers stay in Ask history even after you track the question, and future visibility checks collect their own answers.

AsCited never silently substitutes a paid provider. If access expires or a quota is reached, affected work pauses with its progress preserved. A reset time is shown only when the service supplies one.

If a schedule shows **On hold**, check the account in **App settings**. Switch back to the original ChatGPT profile if it’s still available. After replacing an API key, remove the old schedule and create a new one to approve the replacement.

A run budget controls whether another provider request starts. It cannot undo a charge already incurred. Completed paid work is retained. For managed operations, an approved maximum can be held until the final receipt confirms the charge and release of unused credit.

If a response is lost, AsCited checks the saved request identity before retrying. An uncertain paid request pauses for review rather than purchasing a replacement. Cancellation stops further local work and requests remote cancellation when supported; only a confirmed refund reduces the receipt. An unconfirmed cancellation remains unresolved.

Connected services receive the task inputs needed for the operation you request. Read [privacy and data handling](privacy.md) and each provider's own data policy before sending sensitive material.
