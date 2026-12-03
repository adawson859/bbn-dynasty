// Saves a read-only snapshot of the league for tests / offline inspection.  Usage: node scripts/snapshot.mjs [leagueId]
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { syncLeague } from '../src/sleeper.js';
import { BBN_LEAGUE_ID } from '../src/league.js';
// curl honours HTTPS_PROXY in restricted environments; plain fetch is used when it works.
const curlFetch = async (url) => { const out = execFileSync('curl', ['-s', '-m', '60', '-w', '\n%{http_code}', url], { maxBuffer: 1 << 28 }).toString(); const i = out.lastIndexOf('\n'); const code = +out.slice(i + 1); return { ok: code >= 200 && code < 300, status: code, json: async () => JSON.parse(out.slice(0, i)) }; };
const id = process.argv[2] || BBN_LEAGUE_ID;
const { raw, coverage } = await syncLeague(id, { fetchImpl: process.env.HTTPS_PROXY ? curlFetch : fetch, logWeeks: 4 });
writeFileSync(new URL('../tests/fixtures/snapshot.json', import.meta.url), JSON.stringify({ raw, coverage }));
for (const c of coverage) console.log(c.ok ? 'OK  ' : 'FAIL', c.label, '-', c.detail);
