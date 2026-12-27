import { mkdirSync, copyFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';

// Deploy a closed list of static files. Never expose the desktop distribution or workspace.
const output = resolve('release/website');
const files = {
  'index.html': 'website/index.html',
  'app-icon.svg': 'assets/app-icon.svg',
  'wordmark.svg': 'assets/wordmark.svg',
  'workspace-preview.webp': 'assets/workspace-preview.webp',
  'inter.woff2': 'node_modules/@fontsource/inter/files/inter-latin-400-normal.woff2',
  'inter-bold.woff2': 'node_modules/@fontsource/inter/files/inter-latin-700-normal.woff2',
  'Inter-OFL.txt': 'assets/Inter-OFL.txt',
};
mkdirSync(output, { recursive: true });
for (const item of readdirSync(output, { withFileTypes: true })) {
  if (!item.isFile() || !Object.hasOwn(files, item.name)) throw new Error('Unexpected website asset: ' + item.name);
}
for (const [file, source] of Object.entries(files)) copyFileSync(source, resolve(output, file));
