# Interface design system

AsCited uses a shared visual foundation across the workspace, setup, settings and task dialogs. Keep business rules and evidence calculations in their existing server modules.

## Foundation

`src/ui/tokens.css` owns colors, typography, spacing, radii, shadows and responsive page spacing. Use semantic names such as `--citation`, `--muted` and `--panel-space` instead of choosing a new color or padding for each screen. Green identifies primary actions and mentions. Blue identifies citations. Pair status colors with words or icons.

The interface uses Inter, Lucide icons, quiet borders and a pale canvas. Cards group related evidence or a task. Avoid putting every label inside another card.

## Shared components

| Component | Use |
| --- | --- |
| `PageHeader` | A title, short explanation and optional contextual action |
| `MetricCard` | A measured value, its denominator and an optional comparable-check change |
| `CoverageRing` | A real count and denominator, with an accessible text equivalent |
| `EmptyState` | Explain what is missing and offer a useful next step |
| `Section` | A content surface with one heading and consistent body spacing; do not nest panels for padding |
| `Guide` | Show what a first check produces, the steps involved and a single way to start. Use no invented results |
| `OutcomeStrip` | Filter saved evidence by count. Use a common denominator and independent bars when outcomes overlap |
| `Toolbar` | Search or context on the left, related list actions on the right |
| `Tabs` | Shared tab navigation with arrow-key, Home and End support |
| `Pagination` | The visible range, total and controls for moving through long lists |
| `Dialog` | Confirmations and task forms; `variant="drawer"` for full answer evidence and Ask settings |
| `Disclosure` | Expandable sources, searches and supporting details with consistent icons |
| `ActivityNotice` | Persistent progress and attention states when work continues on another screen |
| `Select` | Searchable keyboard selection, including inside native dialogs |
| `LanguageSelect` | The same language choices in setup and brand settings, preserving imported locales |

Panels, buttons, form controls, tabs and responsive tables share the base styles in `styles.css`. Feature styles own layout, not alternate themes. Dialog dropdowns portal into their nearest dialog so they remain interactive in its modal layer. Escape closes the dropdown first; closing a dialog returns focus to its opener.

Put the main action in `PageHeader` or in the first-use guide when the user needs context to get started. Show it once. Do not repeat the page introduction in a bordered banner directly below it. Use tabs to switch related views, one surface for a list, and dividers between rows. Let whitespace separate sections; a border is not a substitute for spacing. Reusable structures belong in `src/ui`, not copied JSX across screens. Render and inspect desktop and mobile states after changing shared components, including empty, populated, loading and error states.

## Screen patterns

| Area | Pattern |
| --- | --- |
| Overview | Evidence summary, citation coverage, comparable history and next action |
| Ask | A search field in the top bar; its settings drawer takes the question with engine cards, one limit and the estimate. Ask history shows one column per engine as answers arrive |
| Prompts | Tracked questions, Topics, AI suggestions, reported searches and Search Console. Open a Topic for its results, target pages and competitors |
| Visibility | Trends, readable chart data, question coverage grouped by topic and check history |
| Answers | Search and filter by outcome. An answer can recommend a brand and cite its website. Group results by question to compare engines |
| Sources | Follow citations from platforms to domains, then inspect individual pages and the answers behind them |
| Competitors | Compare named choices and recommendations. Keep websites that appear only in citations separate |
| Pages | Availability across inspected pages, metadata coverage on readable pages and links to exact matches. Keep discovery controls above the grouped catalog |
| Actions | Suggested changes, supporting evidence, progress and a handoff to Content |
| Content | Draft library, document editor, review and unsaved-change protection |
| Reports | Compare results over time, read the answers behind each measure and export the data |
| Brand | Selected website's name, language, competitors, business context and deletion |
| App settings | Compare connection status, capabilities, engines and billing across websites. Keep schedules, privacy and updates available without a brand |
| Setup | The same controls and surfaces with a short, explicit progress sequence |

## Evidence and scope

The answer drawer opens on the saved answer. Sources lists its citations. Searches shows only queries reported by the provider. Compare opens the other answers to that question when available. Keep filter totals separate from the number of rows on the current page.

The overview summary and answer filters use saved observations. They do not request new answers or spend provider credits. Distinguish a name in an answer from a link in its citations. Show missing data as unavailable and leave a gap for incomplete comparisons. Use the server's comparable measurement to calculate changes.

Traffic attribution, market-wide rankings, outreach and sentiment scores require additional collection or analysis. Do not add placeholder versions of these features to fill a layout. Existing audits, answers, citations, findings and drafts supply the visuals.

## Local verification

Build before browser checks. `scripts/analytics-ui-review.ts` checks desktop, tablet and mobile layouts, grouped prompts and the topic selector in Visibility, Answers, Sources and Competitors. It also checks header clipping, chart labels, evidence navigation, filters, answer drawers and saved draft navigation. `scripts/ask-ui-review.ts` checks Ask results and settings at the same widths, keyboard focus, dismissal, lost-response retries and progress across screens. `scripts/workflow-ui-review.ts` checks task dialogs, dropdowns, keyboard isolation, submission safety and a check limited to one topic. Connection and recheck review scripts cover provider availability and retained run settings.

These scripts use isolated local test records and keep paid work stopped. Their labelled screenshots are regression evidence, not public product claims. Public screenshots follow `SCREENSHOT_PROFILE.md`.
