// Bundles everything into ONE self-contained file: dist/bbn-dynasty.html (open by double-click or host anywhere).
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const r = await build({ entryPoints: ['src/app.js'], bundle: true, format: 'iife', minify: true, write: false, target: 'es2020' });
const css = readFileSync('styles.css', 'utf8'), js = r.outputFiles[0].text.replace(/<\/script/g, '<\\/script');
const html = readFileSync('index.html', 'utf8').replace('<link rel="stylesheet" href="styles.css">', `<style>${css}</style>`).replace('<script type="module" src="src/app.js"></script>', () => `<script>${js}</script>`);
mkdirSync('dist', { recursive: true });
const b64 = (f) => 'data:image/png;base64,' + readFileSync(f).toString('base64');
const html2 = html.replace('href="apple-touch-icon.png"', () => `href="${b64('apple-touch-icon.png')}"`).replace('href="favicon.png"', () => `href="${b64('favicon.png')}"`).replace('<link rel="manifest" href="manifest.webmanifest">', ''); writeFileSync('dist/bbn-dynasty.html', html2); writeFileSync('dist/index.html', html2);
console.log(`dist/bbn-dynasty.html  ${(html.length / 1024).toFixed(0)} KB`);
