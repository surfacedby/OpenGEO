import { mkdirSync, copyFileSync, readdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Deploy a closed list of static files. Never expose the desktop distribution or workspace.
const output = resolve('release/website');
const files = {
  'site.css': 'website/site.css',
  'tour.js': 'website/tour.js',
  'audit-preview.webp': 'assets/audit-preview.webp',
  'provider-preview.webp': 'assets/provider-preview.webp',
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
  if (!item.isFile() || (!Object.hasOwn(files, item.name) && item.name !== 'contours.svg')) throw new Error('Unexpected website asset: ' + item.name);
}
for (const [file, source] of Object.entries(files)) copyFileSync(source, resolve(output, file));

// The two banks share a horizon but use different curves, like engraved contour lines.
function landscape() {
  const layers = [
    ['#e3f4d7', '#a5d5ae', 'M-12 64 C205 94 160 398 573 374 S1045 417 1160 255 S1396 36 1450 67'],
    ['#b8ebc0', '#6fba93', 'M-12 100 C175 289 213 134 356 332 S835 413 926 358 S1233 336 1450 95'],
    ['#73c39c', '#308666', 'M-12 186 C190 143 255 437 650 431 S1044 367 1144 353 S1333 182 1450 200'],
    ['#228069', '#69b092', 'M-12 285 C272 218 246 478 761 433 S913 326 1198 375 S1406 276 1450 246'],
    ['#023b32', '#24816a', 'M-12 323 C200 454 269 304 449 411 S802 500 974 423 S1201 453 1450 342'],
  ];
  const art = layers.map(([fill, stroke, line], index) => {
    const contour = Array.from({length: 28}, (_, i) =>
      '<use href="#c' + index + '" y="' + ((i + 1) * 5) + '"/>').join('');
    return '<path d="' + line + 'V540H-12Z" fill="' + fill + '"/>' +
      '<g fill="none" stroke="' + stroke + '" stroke-width=".85" opacity=".62">' +
      '<path id="c' + index + '" d="' + line + '"/>' + contour + '</g>';
  }).join('');
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1440 540" preserveAspectRatio="none">' +
    art + '<linearGradient id="shade" x2="0" y2="1"><stop stop-color="#023b32" stop-opacity="0"/><stop offset="1" stop-color="#023b32"/></linearGradient><path fill="url(#shade)" d="M0 445H1440V540H0Z"/></svg>';
}
writeFileSync(resolve(output, 'contours.svg'), landscape());
