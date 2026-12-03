import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { buildFootballLeague, FOOTBALL_DEFAULTS, scoreNFL, parseRankCsv, CURVES } from '../football/src/league.js';
import { runForecast, evaluateTrade, simulateSeason, teamLineup, ageMult } from '../src/model.js';

const fx = new URL('./fixtures/snapshot-nfl.json', import.meta.url);
const snap = existsSync(fx) ? JSON.parse(readFileSync(fx)) : null;
const build = (i = 0, user = {}) => buildFootballLeague(snap.shared, snap.leagues[i], user, FOOTBALL_DEFAULTS, new Date('2026-12-03'));

test('football scoring uses the league settings, including bonuses', () => {
  const s = { rec: 5, rec_yd: 80, rec_td: 1, bonus_rec_te: 5 };
  assert.equal(scoreNFL(s, { rec: 1, rec_yd: 0.1, rec_td: 6 }), 19);
  assert.equal(scoreNFL(s, { rec: 1, rec_yd: 0.1, rec_td: 6, bonus_rec_te: 0.5 }), 21.5);
  assert.equal(scoreNFL({}, { rec: 1 }), null);
});
test('position age curves: a 29-year-old RB has declined far more than a 29-year-old QB', () => {
  assert.ok(ageMult(29, 1, CURVES.RB) < 0.7 && ageMult(29, 1, CURVES.QB) === 1 && ageMult(29, 1, CURVES.WR) > 0.9);
});
test('six-team playoffs and reverse-standings draft order', () => {
  const teams = Array.from({ length: 12 }, (_, i) => ({ rosterId: i + 1, mean: 130 - i * 5, sd: 20, wins: 12 - i, losses: i, pf: 1500 - i * 50, maxPf: 1700 - i * 50 }));
  const A = { ...FOOTBALL_DEFAULTS, playoffTeams: 6, sims: 400 };
  const sim = simulateSeason(teams, [], A);
  assert.ok(Math.abs(sim.reduce((s, t) => s + t.playoffProb, 0) - 6) < 1e-9);
  assert.ok(Math.abs(sim.reduce((s, t) => s + t.champProb, 0) - 1) < 1e-9);
  assert.equal(sim[11].slotDist[0], 1); assert.equal(sim[6].slotDist[5], 1); // worst record picks first; best non-playoff team picks 6th
  assert.ok(sim[0].expSlot > 9 && sim[0].champProb > sim[5].champProb);
  for (let k = 0; k < 12; k++) assert.ok(Math.abs(sim.reduce((s, t) => s + t.slotDist[k], 0) - 1) < 1e-9);
});
test('rankings CSV import matches names and reports misses', () => {
  const players = new Map([['1', { id: '1', name: "Ja'Marr Chase" }], ['2', { id: '2', name: 'Marvin Harrison Jr.' }]]);
  const r = parseRankCsv('Rank,Player\n4,Marvin Harrison\n2,JaMarr Chase\n9,Somebody Else', players);
  assert.deepEqual(r.matched, { 1: 1, 2: 2 }); assert.deepEqual(r.unmatched, ['Somebody Else']);
});
test('live snapshot: every league builds, lineups are legal, values are positional', { skip: !snap }, () => {
  for (let i = 0; i < snap.leagues.length; i++) {
    const lg = build(i), A = lg.A;
    assert.ok(lg.myId != null, 'my roster found from username');
    assert.ok(lg.replByPos.QB > lg.replByPos.RB, 'QB replacement level is higher than RB in a one-QB league');
    for (const t of lg.teams) { const lu = teamLineup(t, lg, A, 'ros'); assert.equal(lu.starters.length, lg.slots.length); const ids = lu.starters.filter((s) => s.player).map((s) => s.player.id); assert.equal(new Set(ids).size, ids.length); for (const s of lu.starters) if (s.player && ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'].includes(s.slot)) assert.ok(s.player.positions.includes(s.slot)); }
    for (const p of lg.players.values()) { if (p.pos === 'K' || p.pos === 'DEF') assert.equal(p.dv, 0); if (p.est.fppg == null) assert.equal(p.est.source, 'none'); }
    const fc = runForecast(lg, A);
    assert.ok(Math.abs([...fc.sim.values()].reduce((s, t) => s + t.playoffProb, 0) - lg.playoffTeams) < 1e-6);
    assert.equal(lg.picks.length, 3 * lg.nTeams * lg.settings.draft_rounds);
  }
});
test('live snapshot: star-for-depth is flagged in football too', { skip: !snap }, () => {
  const lg = build(0), A = lg.A, me = lg.teams.find((t) => t.rosterId === lg.myId), other = lg.teams.find((t) => t.rosterId !== lg.myId);
  const mine = me.playerIds.map((id) => lg.players.get(id)).filter(Boolean).sort((a, b) => b.dv - a.dv);
  const theirs = other.playerIds.map((id) => lg.players.get(id)).filter((p) => p && p.dv > 0).sort((a, b) => a.dv - b.dv);
  const r = evaluateTrade(lg, { a: me.rosterId, b: other.rosterId, aGives: { players: [mine[0].id], picks: [] }, bGives: { players: theirs.slice(0, 3).map((p) => p.id), picks: [] } }, A);
  assert.ok(r.a.flags.some((f) => f.type === 'star-for-depth'));
});
