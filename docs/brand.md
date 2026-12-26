# OpenGEO identity

Two violet arcs wrap around an open center to form the OpenGEO mark. The same shape appears in the workspace, browser tab, sign-in window and desktop icon. Keep provider logos separate so users can tell the app apart from the engines that supply answers.

Use violet `#603bdf` for primary actions and ink `#181928` for headings. On white or light backgrounds, use [the color symbol](../assets/symbol.svg) or [the full wordmark](../assets/wordmark.svg). Use the white variants on dark backgrounds and the ink variants for monochrome printing. Preserve the gradients, proportions and spacing.

The wordmark uses outlined Inter Bold with tight spacing. The SVGs contain no remote fonts, raster images or scripts.

Leave at least 24 units of clear space on the symbol's 128-unit grid and half the symbol width around the wordmark. Use the symbol alone at 16 pixels or larger. Keep the full wordmark at least 120 pixels wide.

The browser favicon uses `public/logo.svg`. Windows packaging uses `assets/app-icon.ico`. The desktop tray and Mac and Linux packages use `assets/app-icon.png`. Both desktop assets include a rounded white background.

## Renaming

Edit `brand/identity.json`, then run `node scripts/sync-identity.mjs`. The shared identity supplies the app title, sign-in page, OAuth display hint, desktop window/tray title, package name, installer display name, SVG titles and outlined wordmark. The sync updates public Markdown display names and regenerates distribution assets. Normal builds run it too.

Change `name` and `slug` for a display/package rename. Keep `appId` and `storageName` stable so existing desktop installations keep their database and protected connections. Export format identifiers, configuration environment names and OAuth registrations deliberately remain stable. A filesystem/repository rename is independent of the display name.

The product functionality does not depend on the name. Naming and confusing-similarity clearance remain publication checks. The name has earlier geospatial uses and current GEO project uses. An original drawing does not establish name clearance.

The name research found a [US filing, serial 99278124, reported abandoned on March 30, 2026](https://www.trademarkelite.com/trademark/trademark-detail/99278124/OPENGEO). This secondary record is a research lead, not worldwide clearance. Check current records through the [USPTO](https://www.uspto.gov/trademarks/search) before publication. [Boundless announced its change from OpenGeo in 2013](https://www.prnewswire.com/news-releases/opengeo-is-now-boundless-224065831.html).
