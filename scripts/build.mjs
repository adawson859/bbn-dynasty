// Bundles everything into ONE self-contained file: dist/bbn-dynasty.html (open by double-click or host anywhere).
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
const r = await build({ entryPoints: ['src/app.js'], bundle: true, format: 'iife', minify: true, write: false, target: 'es2020' });
const css = readFileSync('styles.css', 'utf8'), js = r.outputFiles[0].text.replace(/<\/script/g, '<\\/script');
const html = readFileSync('index.html', 'utf8').replace('<link rel="stylesheet" href="styles.css">', `<style>${css}</style>`).replace('<script type="module" src="src/app.js"></script>', () => `<script>${js}</script>`);
mkdirSync('dist', { recursive: true }); writeFileSync('dist/bbn-dynasty.html', html); writeFileSync('dist/index.html', html);
console.log(`dist/bbn-dynasty.html  ${(html.length / 1024).toFixed(0)} KB`);
