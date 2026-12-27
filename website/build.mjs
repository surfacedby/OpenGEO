import { build } from 'vite';
import tailwind from '@tailwindcss/vite';
import { mkdirSync, mkdtempSync, readFileSync, copyFileSync, readdirSync, writeFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

// Deploy a closed list of static files. Never expose the desktop distribution or workspace.
const output = resolve('release/website');
const asset = createRequire(import.meta.url).resolve;
const files = {
  'demo.html': 'website/demo.html',
  'robots.txt': 'website/robots.txt',
  'sitemap.xml': 'website/sitemap.xml',
  'site.css': 'website/site.css',
  'tour.js': 'website/tour.js',
  'audit-preview.webp': 'assets/audit-preview.webp',
  'provider-preview.webp': 'assets/provider-preview.webp',
  'index.html': 'website/index.html',
  'app-icon.svg': 'assets/app-icon.svg',
  'wordmark.svg': 'assets/wordmark.svg',
  'demo-preview.webp': 'assets/demo-preview.webp',
  'inter.woff2': asset('@fontsource/inter/files/inter-latin-400-normal.woff2'),
  'inter-bold.woff2': asset('@fontsource/inter/files/inter-latin-700-normal.woff2'),
  'Inter-OFL.txt': 'assets/Inter-OFL.txt',
};
const logos = readdirSync('public/platforms').filter(name => /^[a-z][a-z0-9_]*\.svg$/.test(name));
mkdirSync(output, { recursive: true });
for (const item of readdirSync(output, { withFileTypes: true })) {
  if (item.isDirectory() && item.name === 'platforms' && readdirSync(resolve(output,item.name), {withFileTypes:true}).every(f => f.isFile() && logos.includes(f.name))) continue;
  if (!item.isFile() || (!Object.hasOwn(files, item.name) && !['contours.svg','demo.js','demo.css'].includes(item.name))) throw new Error('Unexpected website asset: ' + item.name);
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

// Bundle only the read-only tour. No client data, service configuration or desktop entry point.
const result = await build({
  configFile:false, publicDir:false, plugins:[tailwind()], esbuild:{jsx:'automatic'},
  build:{write:false, rollupOptions:{input:'website/client.tsx',output:{entryFileNames:'demo.js',assetFileNames:'demo.[ext]'}}},
});
const generated = Array.isArray(result) ? result.flatMap(r => r.output) : result.output;
if (generated.map(asset => asset.fileName).sort().join(',') !== 'demo.css,demo.js') throw new Error('Unexpected tour bundle');
for (const file of generated) writeFileSync(resolve(output,file.fileName), file.type === 'chunk' ? file.code : file.source);
mkdirSync(resolve(output,'platforms'), {recursive:true});
for (const name of logos) copyFileSync(resolve('public/platforms',name), resolve(output,'platforms',name));

// Render the same React tree as the interactive tour, outside the public asset directory.
const scratch = mkdtempSync(resolve('release', 'tour-render-'));
const entry = resolve(scratch, 'render.mjs');
try {
  await build({
    configFile:false, publicDir:false, esbuild:{jsx:'automatic'},
    build:{ssr:'website/render.tsx', outDir:scratch, rollupOptions:{output:{entryFileNames:'render.mjs',inlineDynamicImports:true}}},
  });
  const { overview } = await import(pathToFileURL(entry).href);
  const template = readFileSync(files['demo.html'], 'utf8');
  if (!overview || !template.includes('<!--overview-->')) throw new Error('Missing demo content');
  writeFileSync(resolve(output,'demo.html'), template.replace('<!--overview-->', () => overview));
} finally {
  if (readdirSync(scratch).includes('render.mjs')) unlinkSync(entry);
  rmdirSync(scratch);
}
