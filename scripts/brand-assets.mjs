import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { resolve } from "node:path";
import sharp from "sharp";
import opentype from "opentype.js";
import { symbolBody } from "../brand/symbol.mjs";
mkdirSync("assets", { recursive: true });
writeFileSync("assets/Inter-OFL.txt", readFileSync("node_modules/@fontsource/inter/LICENSE"));
const identity = JSON.parse(readFileSync("brand/identity.json", "utf8"));
const escape = (value) => value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const body = symbolBody(identity);
const symbol = `<svg role="img" aria-labelledby="title" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><title id="title">${escape(identity.name)}</title>${body}</svg>`;
writeFileSync("public/logo.svg", symbol + "\n");
writeFileSync("assets/identity.json", JSON.stringify(identity, null, 2) + "\n");
for (const [name, color] of [
  ["symbol", identity.primary],
  ["symbol-ink", identity.ink],
  ["symbol-white", "#ffffff"],
])
  writeFileSync("assets/" + name + ".svg", symbol.replace(body, symbolBody(identity, color)));
// The bundled open font supplies outlined letters; release SVGs contain no font dependency.
const font = opentype.loadSync(
  resolve("node_modules/@fontsource/inter/files/inter-latin-700-normal.woff"),
);
// Optical spacing for the approved outlined wordmark, in a 100-unit em.
const positions = [0, 71.5, 124, 193, 218, 251.5, 305.5];
const word = [...identity.name].map((letter, i) =>
  '<path transform="translate(' + positions[i] + ')" d="' + font.charToGlyph(letter).getPath(0, 80, 100).toPathData(2) + '"/>'
).join('');
const width = 479;
for (const [name, color, ink] of [
  ["wordmark", identity.primary, identity.ink],
  ["wordmark-ink", identity.ink, identity.ink],
  ["wordmark-white", "#ffffff", "#ffffff"],
])
  writeFileSync(
    "assets/" + name + ".svg",
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' 96" role="img" aria-labelledby="title"><title id="title">' + escape(identity.name) + '</title>' +
      '<g transform="translate(0 -2)">' + symbolBody(identity, color) + '</g><g transform="translate(115 3)" fill="' + ink + '">' + word + '</g></svg>',
  );
await sharp(Buffer.from(readFileSync("assets/wordmark.svg", "utf8")))
  .resize(width * 3, 288)
  .extend({ top: 80, bottom: 80, left: 80, right: 80, background: "#ffffff" })
  .flatten({ background: "#ffffff" })
  .png()
  .toFile("assets/wordmark-preview.png");
for (const size of [16, 24, 32, 64, 128, 256, 512, 1024])
  await sharp(Buffer.from(symbol))
    .resize(size, size)
    .png()
    .toFile("assets/icon-" + size + ".png");
const icon = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160"><rect width="160" height="160" rx="36" fill="' +
  identity.dark + '"/><g transform="translate(28 31) scale(1.08)">' + symbolBody(identity, identity.mint) + '</g></svg>';
writeFileSync("assets/app-icon.svg", icon);
await sharp(Buffer.from(icon)).resize(1024).png().toFile("assets/app-icon.png");
const images = await Promise.all(
  [16, 32, 48, 64, 128, 256].map((s) =>
    sharp(Buffer.from(icon)).resize(s).png().toBuffer(),
  ),
);
const header = Buffer.alloc(6 + images.length * 16);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(images.length, 4);
let offset = header.length;
images.forEach((b, i) => {
  const size = [16, 32, 48, 64, 128, 256][i],
    start = 6 + i * 16;
  header[start] = size === 256 ? 0 : size;
  header[start + 1] = header[start];
  header.writeUInt16LE(1, start + 4);
  header.writeUInt16LE(32, start + 6);
  header.writeUInt32LE(b.length, start + 8);
  header.writeUInt32LE(offset, start + 12);
  offset += b.length;
});
writeFileSync("assets/app-icon.ico", Buffer.concat([header, ...images]));
console.log("Original brand assets generated.");
