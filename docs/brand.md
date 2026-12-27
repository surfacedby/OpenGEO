# AsCited by SurfacedBy

Two closing quotation marks echo the end of an answer. The cut in each tail suggests a folded page, the source behind the answer.

Use the [wordmark](../assets/wordmark.svg) on light backgrounds and the [white wordmark](../assets/wordmark-white.svg) on dark ones. The lettering is outlined Inter Bold. Leave at least half the symbol width clear around the wordmark. The minimum widths are 120 pixels for the wordmark and 16 for the [symbol](../assets/symbol.svg).

The primary green is #00624e and the text ink is #0d211f. Desktop icons use mint #aaffd5 on deep green #003f34. Keep engine logos separate from the product identity.

## Building the assets

Edit [the identity](../brand/identity.json) and run `node scripts/sync-identity.mjs`. The shared quote shape renders in the browser tab, workspace, locked sign-in pages, desktop tray and installer. The generator also emits the outlined lettering and icon sizes.

The public project is [surfacedby/AsCited](https://github.com/surfacedby/AsCited). Keep the original app ID, data folder and Mac Keychain namespace stable across upgrades. See the [installation guide](distribution.md#updating-from-opengeo) before changing a storage or distribution identifier.
