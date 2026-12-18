// Renders public/favicon.svg into the PNG icons iOS and Android need.
// The PNGs are already in public/, so you only need this if you change the SVG.
// Run with: npm run icons  (needs Playwright: npx playwright install chromium)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { execSync } from 'node:child_process';

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); }
catch { ({ chromium } = require(require.resolve('playwright', { paths: [execSync('npm root -g').toString().trim()] }))); }

const svg = readFileSync(new URL('../public/favicon.svg', import.meta.url), 'utf8');
const out = [
  ['apple-touch-icon.png', 180, 1],
  ['pwa-192.png', 192, 1],
  ['pwa-512.png', 512, 1],
  ['pwa-512-maskable.png', 512, 0.8] // logo kept inside the maskable safe zone
];
const browser = await chromium.launch();
for (const [name, size, scale] of out) {
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  const inner = Math.round(size * scale);
  await page.setContent(`<body style="margin:0;background:#0a58ff;display:grid;place-items:center;height:100vh">
    <div style="width:${inner}px;height:${inner}px">${svg.replace('<svg ', '<svg width="100%" height="100%" ')}</div></body>`);
  await page.screenshot({ path: new URL(`../public/${name}`, import.meta.url).pathname });
  await page.close();
}
await browser.close();
console.log('icons written');
