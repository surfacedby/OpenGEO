import identity from "../brand/identity.json";
import { accessMark, accessStyles } from "../brand/access.js";
import { escapeHtml } from "./export.js";

/** Both entry points render before the workspace loads. Only pass trusted template fragments as content. */
export function accessShell(title: string, content: string, script = "") {
  const name = escapeHtml(identity.name);
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)} | ${name}</title><style>
${accessStyles}
body { margin:0; min-height:100vh; box-sizing:border-box }
.access-panel label { display:block; font-size:14px; font-weight:600; margin:24px 0 8px }
.access-panel input { width:100%; font:inherit; border:1px solid #acaabd; border-radius:9px; padding:11px 12px }
</style></head><body class="access-screen">
<main class="access-panel"><div class="access-brand">${accessMark}${name}</div>
<h1>${escapeHtml(title)}</h1>${content}</main>${script}</body></html>`;
}
