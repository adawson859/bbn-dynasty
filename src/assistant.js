// Optional AI assistant hookup (Grok / any OpenAI-compatible chat endpoint). Nothing is sent unless you press Ask.
import { teamLineup } from './model.js';

// A compact, plain-text briefing of the league as the model sees it. Also usable by copy/paste into any chatbot.
export function buildBriefing(lg, fc, myId, A) {
  const f = (x, d = 1) => (x == null ? '—' : x.toFixed(d)), L = [];
  L.push(`BBN Dynasty briefing — ${lg.name}, season ${lg.season}, week ${lg.curWeek}. 8-team NBA dynasty, Sleeper Lock-In scoring, slots ${lg.slots.join('/')}.`);
  L.push(`Scoring: ${Object.entries(lg.scoring).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  L.push('Numbers are model ESTIMATES (not market prices). FPPG = fantasy points per game; DV = discounted fantasy points above replacement over 5 seasons.');
  L.push('', 'TEAMS (weekly lineup mean, playoff %, expected draft slot):');
  for (const t of lg.teams) { const s = fc.sim.get(t.rosterId), i = fc.inputs.get(t.rosterId); L.push(`- ${t.name}${t.rosterId === myId ? ' (MY TEAM)' : ''}: ${f(i.mean, 0)} FP/wk, playoffs ${f(s.playoffProb * 100, 0)}%, exp slot ${f(s.expSlot, 2)}`); }
  for (const t of lg.teams) {
    const lu = teamLineup(t, lg, A, 'ros');
    L.push('', `${t.name}${t.rosterId === myId ? ' (MY TEAM)' : ''} roster — starters: ${lu.starters.map((s) => `${s.slot} ${s.player?.name || 'empty'}`).join(', ')}`);
    const ps = t.playerIds.map((id) => lg.players.get(id)).filter(Boolean).sort((a, b) => b.dv - a.dv).slice(0, t.rosterId === myId ? 30 : 12);
    L.push(ps.map((p) => `${p.name} (${p.positions.join('/')}, ${p.age ? Math.floor(p.age) : '?'}y, ${f(p.est.fppg)} FPPG, DV ${f(p.dv, 0)}${p.injury ? ', ' + p.injury : ''})`).join('; '));
  }
  L.push('', 'PICKS (current owner ← original team):');
  for (const t of lg.teams) L.push(`- ${t.name}: ${lg.picks.filter((p) => p.ownerRosterId === t.rosterId).map((p) => `${p.season} R${p.round}${p.traded ? ` (${lg.teams.find((x) => x.rosterId === p.originalRosterId)?.name})` : ''}`).join(', ')}`);
  return L.join('\n');
}

export async function askAssistant({ baseUrl, apiKey, model }, briefing, question, fetchImpl = fetch) {
  const r = await fetchImpl(baseUrl.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages: [{ role: 'system', content: 'You are a fantasy basketball assistant for one manager in an 8-team NBA dynasty league. Use the briefing data. The numbers are model estimates, not market prices; say so when it matters. Never claim a trade will be accepted.' }, { role: 'user', content: briefing + '\n\nQUESTION: ' + question }] }),
  });
  if (!r.ok) throw new Error(`Assistant endpoint returned HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json();
  return j.choices?.[0]?.message?.content ?? '(empty reply)';
}
