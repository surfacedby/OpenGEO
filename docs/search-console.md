# Find prompts in Google Search Console

In **Prompts**, open **Search Console** to see searches that brought your website into Google results. Impressions tell you how often your pages appeared. Clicks tell you how often people opened them. Neither measures how often people ask an AI the same question.

## Use a report from Google

1. Choose the correct website in Google Search Console. Under **Performance**, open **Search results**, choose your dates and open **Queries**.
2. Export the report as CSV, unzip it and choose **Queries.csv** in OpenGEO. The importer currently reads the English export headers. The file stays on your computer. Google exports up to 1,000 representative rows and carries the report filters into the export.
3. Select a query to use as written or edit it into the question you want to test. For example, “sleeping bag child temperature” might become “What temperature rating should I choose for a child's sleeping bag?” Select **Track selected prompts** to save your choices. Starting a visibility check is a separate action.

Open **Tracked prompts** to find your saved questions. Each new one shows **From Search Console**, even after you edit it. OpenGEO saves the wording you chose and its source. The original query, click count and impressions from the report are never attached as extra fields. If you already track the same question, it keeps its original source.

## Read queries directly from Google

For repeated use, the operator of an OpenGEO installation can configure a Google Cloud service account. Enable the Google Search Console API in its Cloud project. In the property's **Settings → Users and permissions**, give its email address restricted access. Keep its JSON key outside the OpenGEO source, backups and shared folders. Set the server environment variable `OPENGEO_SEARCH_CONSOLE_KEY_FILE` to that file's absolute path and restart your own OpenGEO server. In Docker, mount the key read-only and use its container path. Everyone with access to this OpenGEO workspace can read matching properties through that connection.

Choose **Find connected properties**, select the property, then **Load recent queries**. OpenGEO requests read-only access and reads up to 1,000 queries from the last 28 reporting days ending three days ago, using Google's Pacific reporting dates. A domain property can cover multiple sites, so OpenGEO restricts the request to pages on the project's hostname and its www equivalent. A URL-prefix property also retains its own path restriction.

Google can omit low-volume queries. An empty report means Google returned no visible rows for that scope. Revoke the service account's property access to disconnect it at Google.

[Google's guide to report exports](https://support.google.com/webmasters/answer/12919797) · [Search Analytics API](https://developers.google.com/webmaster-tools/v1/searchanalytics/query)
