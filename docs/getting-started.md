# Get started with OpenGEO

Find out whether AI answers mention your brand, which sources they cite, and what to improve next. Start with your website. You can save questions and check public pages before connecting an AI service.

## 1. Install and add your website

[Download the app for Windows or Mac](https://github.com/surfacedby/OpenGEO/releases), then follow the [installation guide](distribution.md). Source and Docker users can open their local instance at <http://localhost:4318>.

Enter your domain and choose **Save website**. Expand **Brand name and language** if you want to change the suggested name or set the language and region for answers. If ChatGPT is already connected, uncheck **Use my ChatGPT plan to suggest questions from public pages** to skip that request.

To add another site, choose **Add website**. If the domain is already saved, choose **Open existing website** to return to it. To bring in an exported project or backup, choose **Restore saved work**, select the file and review the contents before importing.

## 2. Choose questions and run a check

Write the questions your customers ask when choosing a product or service. For example, a bike shop might track “Where can I rent a cargo bike in Portland?” You can also ask a supported connection for suggestions based on your site. Review the selected questions and the optional usage-sharing setting.

- **Review check** appears when a service is connected and you have selected a question. With ChatGPT, choose **Check my questions** to use your plan. With a paid connection, **Review visibility check** opens the pricing and approval step.
- **Review website health** lets you check public pages without an AI account. The review screen includes an optional background crawl. This uses your internet connection while OpenGEO is running.
- **Finish later** saves your selected questions and opens the workspace without starting a visibility check or background crawl. It does not cancel a suggestion request already underway.

Open **Prompts** to edit your questions. Group them in **Topics** to check a subset, review **Suggested by AI**, or [find prompts in Google Search Console](search-console.md).

**AI searches** shows what an engine searched for while answering your questions. If a search looks useful, choose **Review prompt**, rewrite it the way a customer would ask and choose **Track prompt**. Saving a prompt never starts a check.

In **Tracked prompts**, look below a question to see where you added it. When the list has several sources, use **All sources** to filter it. Editing a question keeps its original source. Older prompts may have no recorded source.

To run a check from the workspace, choose **Run check** in **Overview** after connecting a service and saving prompts. Check the selected engine and any spending limit. Web search depends on the [connection](connections.md). OpenRouter answers without live search.

## 3. Read your results

In **Visibility**, compare how often answers mention your brand and how often they cite your site. **Answers** shows the full text. **Sources** shows which sites and pages appeared in citations. A missing answer does not count as a negative result.

In **Pages**, choose **Check website health** to inspect titles, descriptions, headings, canonical URLs, indexing instructions and structured data. For a larger site, use **Start discovery** to check pages in the background. **Stop discovery** keeps the pages already checked. OpenGEO respects robots.txt and reports partial coverage when it cannot read every page.

## 4. Decide what to work on

Review the businesses that came up in answers before adding them as competitors. In **Actions**, read the supporting answers and pages for each suggestion. If an answer cites another shop's rental guide, for example, compare its prices, pickup instructions and availability details with yours.

In **Content**, turn a useful idea into a brief or draft with a supported connection. Check the sources and factual claims before publishing. Use **Save draft** to keep manual edits before requesting an AI revision. Revisions preserve the original.

If you reopen a draft with unsaved edits, preview them first. Choose **Restore to editor** and then **Save draft** to keep the changes, or **Export recovered edits** to save a separate copy. Save recovered edits before exporting a project.

## 5. Recheck and keep a backup

After updating your site, repeat the same questions with the same engine and locale. Answers vary even when nothing changes. See [how comparisons work](methodology.md#compare-checks-fairly).

Open **App settings > Schedules** for daily or weekly checks. Confirm the website, time zone and any spending limits before saving. The desktop app must stay running. Closing the window leaves it in the tray, while **Quit** stops it. Docker can keep running on your host.

Choose **App settings > Data & privacy > Download backup** to keep a copy of saved work. Backups exclude provider credentials and can contain private research. Keep them somewhere secure.

## Manage websites and connections

**Brand** controls the selected website's name, aliases, language, competitors and business context.

- **Archive a website** to hide it while keeping its prompts, checks and drafts. First remove its schedules, finish or stop pending checks and resolve any outstanding cancellations. Open **Brand**, choose **Archive website**, then **Confirm archive**.
- **Restore a website** by choosing **Add website**, expanding **Archived websites** and choosing **Restore** next to the domain. Backups include archived websites. Importing a backup on a new device restores them as active websites.
- **Delete brand** removes that website's local work. Back up anything you want to keep first. Other websites and shared connections stay in place.

**App settings** manages shared connections, privacy preferences and updates across websites. Each schedule runs for the website you selected when creating it.

## If something stops

- **A connection expires or reaches its limit:** affected work pauses. Reconnect or wait for the service's limit to reset.
- **A paid request has an uncertain result:** check the provider account before approving a retry. OpenGEO does not automatically replay it or switch providers.
- **An audit cannot fetch a page:** inspect the recorded fetch result and your site's access rules. Unread pages are not treated as successfully audited.
- **The installer is blocked:** follow the platform-specific [installation instructions](distribution.md). Do not disable your computer's security protections globally.

For a reproducible bug, [open an issue](https://github.com/surfacedby/OpenGEO/issues) with your app version, operating system and steps to reproduce it. Remove credentials and private project data first.
