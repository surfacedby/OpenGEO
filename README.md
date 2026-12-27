<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/wordmark-white.svg">
  <img src="assets/wordmark.svg" width="248" alt="AsCited">
</picture>

# Does AI recommend your business?

See which brands get mentioned, which pages get cited and what to improve on your site.

AsCited is a free, open-source app by [SurfacedBy](https://surfacedby.com). Your projects, evidence and drafts stay in a workspace on your computer.

[Download for Windows or Mac](#download) | [Getting started](docs/getting-started.md) | [Connections](docs/connections.md) | [Self-hosting](docs/distribution.md#docker)

[![AsCited interactive demo showing a month of recommendations, citations and competitor comparisons](assets/demo-preview.webp)](https://ascited.com/demo)

[Try the interactive demo](https://ascited.com/demo) to explore 20 questions across nine engines. The figures are illustrative. Available engines depend on your connection.

## What you can do

- **Check your AI visibility.** Choose the questions your customers ask. See which answers mention your brand and which link to your website. Open the full answers and citations behind the numbers.
- **Ask once, compare answers.** Type a single question and read the available engines side by side. Keep these answers separate from your tracked results, or add the question to a Topic for future checks.
- **Organize your prompts.** Group questions into Topics for a product, service or customer need, with their own checks and results. In **Prompts**, review AI suggestions, see searches reported with answers and turn Google Search Console queries into questions.
- **Check your website's health.** Find concrete improvements to titles, descriptions, headings, indexing and structured data. Run this optional scan with or without an AI connection.
- **Find your next improvement.** Review suggested page updates, new resources and site changes alongside the evidence behind them.
- **Write with your sources in view.** Develop briefs and drafts from your pages and collected evidence. Keep the sources and factual review notes with each draft.
- **Check again after an update.** Repeat the same questions and answer settings, and compare the collected answers over time.
- **Manage several websites.** Keep separate projects, export your work and make backups. AsCited has no software-imposed project limit.

This work is often called generative engine optimization (GEO) or answer engine optimization (AEO). AsCited gives you a way to measure and work on it; it cannot promise a mention, citation or ranking.

## Download

**Already using OpenGEO?** Keep your existing workspace. [Read the update instructions](docs/distribution.md#updating-from-opengeo) before installing.

The desktop app includes its runtime and browser. You do not need Node.js, Docker or an Apple developer account.

| Your computer | Download |
| --- | --- |
| Windows x64 | [Windows installer](https://github.com/surfacedby/AsCited/releases/download/v0.1.0-beta.16/AsCited-0.1.0-beta.16-windows-x64.exe) |
| Mac with an Apple M-series chip | [Apple Silicon DMG](https://github.com/surfacedby/AsCited/releases/download/v0.1.0-beta.16/AsCited-0.1.0-beta.16-macos-arm64.dmg) |
| Mac with an Intel processor | [Intel DMG](https://github.com/surfacedby/AsCited/releases/download/v0.1.0-beta.16/AsCited-0.1.0-beta.16-macos-x64.dmg) |

**This is a public beta.** Windows is unsigned; Mac downloads are ad hoc signed and not notarized. Your computer may show a warning or block installation. Both Mac versions were tested on macOS 15. Read the [installation guide](docs/distribution.md) for checksums, first-launch instructions and current limitations. Linux users can [run from source or use Docker](docs/distribution.md#docker).

## Your first session

1. Enter your domain and choose **Save website**. No AI account is required. If you have a backup, choose **Restore saved work** instead.
2. Add questions your customers ask. Connect a service and choose **Review check**, or choose **Finish later** to save your questions without starting a check. You can also check website health in **Pages**.
3. Open **Visibility** to see how often you appear. Read the **Answers** and follow their **Sources**. Review suggested changes in **Actions** and work on a draft in **Content**.

These steps follow the current source. Earlier builds use **Scans**, **Responses** and **Opportunities** for **Pages**, **Answers** and **Actions**.

![Pages showing the example.com homepage, its availability and four checks to review](assets/audit-preview.webp)

*Open **Pages** to see which URLs need attention. In this example.com audit, select **4 to review** to inspect the findings for the homepage.*

## Choose your connection

Open **App settings > Connections** once for all your websites. Use an eligible **ChatGPT subscription**, choose a model through **OpenRouter**, or connect **SurfacedBy** for managed checks and analysis. **DataForSEO** and **DeepSeek** can collect answers on their own. Pair DataForSEO with OpenRouter for analysis and content.

Local audits and project storage are free to use without a provider. Connected services have their own eligibility rules, limits and charges. AsCited asks for spending approval where required and never silently switches you to a paid provider. [Compare the connections](docs/connections.md).

## Your workspace stays yours

Projects and saved evidence live in local SQLite storage. Credentials are encrypted separately and excluded from project exports. Selected AI services receive the inputs needed for the work you request.

Optional usage sharing is preselected during setup. Uncheck it before finishing, or turn it off in **App settings > Data & privacy**. It shares activity counts, not your websites, prompts, answers or credentials. [Read the privacy details](docs/privacy.md).

## Guides and contributing

- [Getting started](docs/getting-started.md): from your first website to a recheck.
- [Installation and self-hosting](docs/distribution.md): downloads, Docker, remote access, updates and backups.
- [Private access over Tailscale](docs/remote-access.md): server setup, workspace sign-in and connections from another device.
- [Connections and costs](docs/connections.md): choose a service and understand what it collects.
- [How measurements work](docs/methodology.md): mentions, citations, missing answers and comparisons.
- [Development](docs/development.md): run from source, use the CLI or connect MCP.

Found a bug or have an idea? [Open an issue](https://github.com/surfacedby/AsCited/issues). Contributions to the app, documentation and accessibility are welcome; see [CONTRIBUTING.md](CONTRIBUTING.md). Report vulnerabilities through the [security policy](SECURITY.md).

AsCited is maintained by [Ali Khallad (@bomsn)](https://github.com/bomsn) at [SurfacedBy](https://surfacedby.com). The application uses the [MIT license](LICENSE). Bundled libraries keep their own [licenses and notices](THIRD_PARTY_NOTICES.md).

Find official builds at [ascited.com](https://ascited.com) and [GitHub Releases](https://github.com/surfacedby/AsCited/releases). If you redistribute a modified version, please give it a distinct name and icon, identify its publisher and point its updater to your own releases. You can describe it as a fork of AsCited. These branding requests add no conditions to the MIT license.
