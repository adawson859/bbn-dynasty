// Saves a read-only snapshot of the football leagues for tests.  Usage: node scripts/snapshot-nfl.mjs <sleeper-username>
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { syncFootball } from '../football/src/data.js';
const curlFetch = async (url) => { const out = execFileSync('curl', ['-s', '-m', '120', '-w', '\n%{http_code}', url], { maxBuffer: 1 << 29 }).toString(); const i = out.lastIndexOf('\n'); const code = +out.slice(i + 1); return { ok: code >= 200 && code < 300, status: code, json: async () => JSON.parse(out.slice(0, i)) }; };
const r = await syncFootball(process.argv[2], { fetchImpl: process.env.HTTPS_PROXY ? curlFetch : fetch });
writeFileSync(new URL('../tests/fixtures/snapshot-nfl.json', import.meta.url), JSON.stringify(r));
for (const c of r.coverage) console.log(c.ok ? 'OK  ' : 'FAIL', c.label, '-', c.detail);
