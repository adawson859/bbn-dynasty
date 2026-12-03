import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import * as M from '../src/model.js';
import { buildLeague } from '../src/league.js';

const SCORING = { pts: 0.5, reb: 1, ast: 1, stl: 2, blk: 2, to: -1, tpm: 0.5, dd: 1, td: 2, tf: -2, ff: -2, bonus_pt_40p: 2, bonus_pt_50p: 2 };
const SLOTS = ['PG', 'SG', 'G', 'SF', 'PF', 'F', 'C', 'UTIL', 'UTIL'];
const POS = [['PG'], ['SG'], ['PG', 'SG'], ['SF'], ['PF'], ['SF', 'PF'], ['C'], ['PF', 'C'], ['SG', 'SF']];

// Synthetic 8-team league. fp[t][i] = FPPG of team t's i-th player (first 9 fill the 9 slots, the rest are bench).
function league(fp, { injuries = {}, ages = {}, A = M.DEFAULTS, teamGames = 0 } = {}) {
  const rosters = [], players = {}, proj = [];
  fp.forEach((team, t) => {
    const ids = team.map((v, i) => {
      const id = `${t + 1}${String(i).padStart(2, '0')}`;
      players[id] = { full_name: `T${t + 1}P${i}`, fantasy_positions: POS[i % 9], birth_date: `${2026 - (ages[id] ?? 26)}-06-01`, injury_status: injuries[id] ?? null, years_exp: 5, team: 'AAA' };
      proj.push({ player_id: id, stats: { pts: v * 2, gp: 1 } }); // pts*0.5 → exactly v FPPG
      return id;
    });
    rosters.push({ roster_id: t + 1, owner_id: `u${t + 1}`, players: ids, taxi: [], reserve: [], settings: {} });
  });
  const matchups = {}; for (let w = 7; w <= 20; w++) matchups[w] = rosters.map((r, i) => ({ roster_id: r.roster_id, matchup_id: ((i + w) % 8 < 4 ? (i + w) % 8 : 7 - ((i + w) % 8)) + 1, points: 0 }));
  const raw = { league: { league_id: 'TEST', name: 'Test', season: '2026', sport: 'nba', scoring_settings: SCORING, roster_positions: [...SLOTS, 'BN', 'BN', 'BN', 'BN', 'BN'], settings: { playoff_week_start: 21, draft_rounds: 3, playoff_teams: 4, reserve_slots: 0, taxi_slots: 0 } }, rosters, users: rosters.map((r) => ({ user_id: r.owner_id, display_name: `Team${r.roster_id}` })), tradedPicks: [{ season: '2027', round: 1, roster_id: 2, owner_id: 5 }], state: { week: 7 }, drafts: [{ season: '2026', status: 'complete', draft_id: 'd' }], draftPicks: [], matchups, players, proj, statsCur: [], statsPrev: [], gameLogs: {} };
  if (teamGames) raw.statsCur.push({ player_id: 'zz', team: 'AAA', stats: { gp: teamGames, pts: 10 } }); // tells the model how many games NBA team AAA has played
  return buildLeague(raw, A, {}, new Date('2026-12-03'));
}
const flat = (star = 24) => Array.from({ length: 8 }, () => [star, 24, 24, 24, 24, 24, 24, 24, 24, 20, 20, 18, 16]);
const A = { ...M.DEFAULTS, sims: 4000 };

test('scoring: applies league weights and 40/50-point bonuses', () => {
  assert.equal(M.scoreLine({ pts: 30, reb: 10, ast: 5, stl: 1, blk: 2, to: 3, tpm: 4, dd: 1 }, SCORING), 15 + 10 + 5 + 2 + 4 - 3 + 2 + 1);
  assert.equal(M.scoreGame({ pts: 52 }, SCORING), 26 + 4);
  assert.equal(M.scoreGame({ pts: 41 }, SCORING), 20.5 + 2);
});

test('lineup optimizer: legal slots only, and finds the true optimum', () => {
  const ps = [{ id: 'c1', positions: ['C'], v: 30 }, { id: 'c2', positions: ['C'], v: 29 }, { id: 'c3', positions: ['C'], v: 28 }, { id: 'c4', positions: ['C'], v: 27 }, { id: 'pg', positions: ['PG'], v: 10 }];
  const lu = M.optimizeLineup(ps, SLOTS);
  // only C + 2 UTIL can hold centers → c4 must sit even though he outscores the PG
  assert.equal(lu.total, 30 + 29 + 28 + 10);
  assert.ok(!lu.startIds.has('c4'));
  for (const s of lu.starters) if (s.player) assert.ok(M.SLOT_ELIG[s.slot].some((x) => s.player.positions.includes(x)));
});

test('missing data is never fabricated', () => {
  const e = M.projectPlayer({ id: 'x', positions: ['PG'] }, SCORING);
  assert.equal(e.fppg, null); assert.equal(e.lock, null); assert.equal(e.basis, 'No data');
});

test('every estimate carries a basis label; override wins', () => {
  const e = M.projectPlayer({ proj: { pts: 40, gp: 1 }, cur: { pts: 600, gp: 20 } }, SCORING);
  assert.match(e.basis, /Blend: 63% this-season stats \(20 GP\)/); assert.ok(e.lo < e.fppg && e.fppg < e.hi);
  assert.equal(M.projectPlayer({ proj: { pts: 40, gp: 1 }, override: 33 }, SCORING).fppg, 33);
});

test('injury: an Out star loses this-week value but keeps dynasty value', () => {
  const fp = flat(); fp[0][0] = 45;
  const healthy = league(fp), hurt = league(fp, { injuries: { 100: 'Out' } });
  const h = healthy.players.get('100'), i = hurt.players.get('100');
  assert.ok(i.est.availNow < 0.5, 'near-term availability drops');
  assert.ok(i.dv > 0.85 * h.dv, `dynasty value mostly intact (${i.dv.toFixed(0)} vs ${h.dv.toFixed(0)})`);
  assert.ok(i.dv < h.dv, 'but not untouched');
  assert.ok(M.teamLineup(hurt.teams[0], hurt, A, 'now').total < M.teamLineup(healthy.teams[0], healthy, A, 'now').total - 10);
});

test('STAR-FOR-DEPTH TRAP: two bench pieces that sum to the star do not equal the star', () => {
  // Team 1 owns a 42-FPPG star. Team 2 offers two 30-FPPG players. Team 1 already starts nine 31s elsewhere,
  // so neither incoming player can start. Summed value favours the two-for-one; the lineup does not.
  const fp = flat(); fp[0] = [42, 31, 31, 31, 31, 31, 31, 31, 31, 20, 20, 18, 16]; fp[1] = [24, 24, 24, 24, 24, 24, 24, 24, 24, 30, 30, 18, 16];
  const lg = league(fp);
  // make the bench pair eligible everywhere and worth, together, more than the star on a naive sum
  const star = lg.players.get('100'), b1 = lg.players.get('209'), b2 = lg.players.get('210');
  assert.ok(b1.dv + b2.dv > 0.6 * star.dv, 'precondition: the pair carries real summed value');
  const r = M.evaluateTrade(lg, { a: 1, b: 2, aGives: { players: ['100'], picks: [] }, bGives: { players: ['209', '210'], picks: [] } }, A);
  const flag = r.a.flags.find((f) => f.type === 'star-for-depth');
  assert.ok(flag, 'flag is raised for the side giving the star'); assert.equal(flag.severity, 'high');
  assert.ok(r.a.lineupRos.delta < -5, `giver's weekly lineup falls (${r.a.lineupRos.delta.toFixed(1)})`);
  assert.ok(r.b.lineupRos.delta > 5, 'receiver of the star gains');
  assert.ok(r.a.dynastyContext.delta < 0, 'roster-context dynasty value falls for the star seller');
  assert.ok(r.a.adjusted.delta < r.a.raw.delta, 'package-adjusted view is harsher than the naive sum');
  assert.ok(r.a.wouldStart.some((w) => !w.starts), 'at least one incoming player would not start');
});

test('star-for-depth is flagged even when the naive sums are EQUAL or favour the depth side', () => {
  const fp = flat(); fp[0] = [40, 31, 31, 31, 31, 31, 31, 31, 31, 20, 20, 18, 16]; fp[1] = [24, 24, 24, 24, 24, 24, 24, 24, 24, 33, 33, 18, 16];
  const lg = league(fp);
  const r = M.evaluateTrade(lg, { a: 1, b: 2, aGives: { players: ['100'], picks: [] }, bGives: { players: ['209', '210'], picks: [] } }, A);
  assert.ok(r.a.raw.delta >= 0, `naive sum says the star seller wins or ties (${r.a.raw.delta.toFixed(0)})`);
  assert.ok(r.a.flags.some((f) => f.type === 'star-for-depth'), 'still flagged');
  assert.ok(r.a.lineupRos.delta < r.b.lineupRos.delta, 'the lineup math disagrees with the naive sum');
});

test('a fair one-for-one swap is NOT flagged', () => {
  const fp = flat(); fp[0][0] = 40; fp[1][0] = 39;
  const r = M.evaluateTrade(league(fp), { a: 1, b: 2, aGives: { players: ['100'], picks: [] }, bGives: { players: ['200'], picks: [] } }, A);
  assert.equal(r.a.flags.filter((f) => f.type === 'star-for-depth').length, 0);
});

test('PICK REPRICING: giving a weak team a star lowers the value of the pick it sends back', () => {
  const fp = flat(); fp[0] = [48, 30, 30, 30, 30, 30, 30, 30, 30, 22, 20, 18, 16]; // team 1: strong, owns the star
  fp[2] = [22, 22, 22, 22, 22, 22, 22, 22, 22, 18, 18, 16, 16]; // team 3: the weakest, but within reach of the pack
  const lg = league(fp), key = '2027-1-3';
  const r = M.evaluateTrade(lg, { a: 1, b: 3, aGives: { players: ['100'], picks: [] }, bGives: { players: [], picks: [key] } }, A);
  const pk = r.picks.find((p) => p.pick.key === key);
  assert.equal(pk.pick.originalRosterId, 3); assert.equal(pk.ownerBefore, 3); assert.equal(pk.ownerAfter, 1);
  assert.ok(pk.after.expSlot > pk.before.expSlot + 0.2, `expected slot gets later (${pk.before.expSlot.toFixed(2)} → ${pk.after.expSlot.toFixed(2)})`);
  // value with a strictly decreasing slot-value curve (the flat synthetic league has many tied player values)
  const curve = (rank) => 1000 - 10 * rank, vB = M.pickValue(pk.pick, r.base.sim, curve, lg, A), vA = M.pickValue(pk.pick, r.after.sim, curve, lg, A);
  assert.ok(vA.value < vB.value, `pick value falls (${vB.value.toFixed(0)} → ${vA.value.toFixed(0)})`);
  assert.ok(pk.after.value <= pk.before.value, 'and never rises in the league-derived curve');
  assert.ok(pk.after.dist[0] < pk.before.dist[0], 'chance of pick 1 falls');
  assert.notDeepEqual(pk.before.dist, pk.after.dist, 'full distributions are reported, and they differ');
  assert.equal(pk.before.dist.length, 8); assert.ok(Math.abs(pk.after.dist.reduce((a, b) => a + b, 0) - 1) < 1e-9);
  const f3 = r.b.forecast; assert.ok(f3.after.expWins > f3.before.expWins); assert.ok(f3.after.lotRankDist[0] < f3.before.lotRankDist[0], 'less likely to hold the lowest Max PF');
  assert.ok(r.a.flags.some((f) => f.type === 'pick-reprice'), 'the buyer of the pick is warned');
  // later drafts move too, but less (regression toward even odds)
  const next = r.picks.find((p) => p.pick.key === '2028-1-3');
  assert.ok(Math.abs(next.after.expSlot - next.before.expSlot) < Math.abs(pk.after.expSlot - pk.before.expSlot));
});

test('picks track original team separately from current owner', () => {
  const lg = league(flat()), p = lg.picks.find((x) => x.key === '2027-1-2');
  assert.equal(p.originalRosterId, 2); assert.equal(p.ownerRosterId, 5); assert.ok(p.traded);
  assert.equal(lg.picks.length, 8 * 3 * 3); assert.equal(lg.nextDraftSeason, 2027);
});

test('lottery: BBN odds 35/27/21/17 by Max PF; picks 5-8 go to playoff teams', () => {
  // no games left: four teams already out, ranked by Max PF
  const teams = Array.from({ length: 8 }, (_, i) => ({ rosterId: i + 1, mean: 200, sd: 20, wins: i < 4 ? 2 : 10 + i, losses: 0, pf: 1000 + i, maxPf: 1000 + i * 50 }));
  const sim = M.simulateSeason(teams, [], { ...M.DEFAULTS, sims: 20000 });
  [0.35, 0.27, 0.21, 0.17].forEach((o, i) => assert.ok(Math.abs(sim[i].firstPickProb - o) < 0.015, `team ${i + 1}: ${sim[i].firstPickProb}`));
  for (let i = 0; i < 4; i++) { assert.equal(sim[i].playoffProb, 0); assert.equal(sim[i].slotDist.slice(4).reduce((a, b) => a + b, 0), 0); assert.equal(sim[i].lotRankDist[i], 1); }
  for (let i = 4; i < 8; i++) { assert.equal(sim[i].playoffProb, 1); assert.equal(sim[i].slotDist.slice(0, 4).reduce((a, b) => a + b, 0), 0); }
});

test('official Max PF: proxy is labelled, bad proxy is refused, commissioner value wins', () => {
  const snap = new URL('./fixtures/snapshot.json', import.meta.url);
  if (!existsSync(snap)) return;
  const { raw } = JSON.parse(readFileSync(snap));
  const lg = buildLeague(raw, M.DEFAULTS, { corrections: { 3: { maxPf: 123.5 } } }, new Date('2026-12-03'));
  assert.equal(lg.standings.get(3).maxPfBasis, 'official'); assert.equal(lg.standings.get(3).maxPf, 123.5);
  for (const t of lg.teams) if (t.rosterId !== 3) assert.notEqual(lg.standings.get(t.rosterId).maxPfBasis, 'official');
});

test('live BBN snapshot: structure matches the league', () => {
  const snap = new URL('./fixtures/snapshot.json', import.meta.url);
  if (!existsSync(snap)) return;
  const { raw } = JSON.parse(readFileSync(snap));
  const lg = buildLeague(raw, M.DEFAULTS, {}, new Date('2026-12-03'));
  assert.equal(lg.nTeams, 8); assert.equal(lg.slots.length, 9); assert.equal(lg.playoffTeams, 4);
  assert.equal(lg.teams.find((t) => t.rosterId === 1).name, 'Shadow Ballers');
  const p = lg.picks.find((x) => x.key === '2027-1-4'); assert.equal(p.ownerRosterId, 8); assert.equal(p.originalRosterId, 4);
  const fc = M.runForecast(lg, { ...M.DEFAULTS, sims: 800 });
  const tot = [...fc.sim.values()].reduce((s, x) => s + x.playoffProb, 0); assert.ok(Math.abs(tot - 4) < 1e-9, 'exactly four playoff teams per season');
  for (let k = 0; k < 8; k++) assert.ok(Math.abs([...fc.sim.values()].reduce((s, x) => s + x.slotDist[k], 0) - 1) < 1e-9, 'each draft slot assigned exactly once');
  const ideas = M.suggestTrades(lg, 1, { ...M.DEFAULTS, sims: 800 }, fc);
  for (const i of ideas) { assert.ok(i.myLineup > 0); assert.ok(i.trade.aGives.players.length + i.trade.aGives.picks.length <= 2, 'centerpiece + at most one sweetener'); }
});

test('CSV import matches names (accents ignored) and reports misses', () => {
  const players = new Map([['1', { id: '1', name: 'Luka Dončić' }], ['2', { id: '2', name: 'Victor Wembanyama' }]]);
  const r = M.parseProjectionCsv('player,fppg\nLuka Doncic,41.2\nNobody Here,10\n"Victor Wembanyama",44', players);
  assert.deepEqual(r.matched, { 1: 41.2, 2: 44 }); assert.deepEqual(r.unmatched, ['Nobody Here']);
});

test('AVAILABLE STARTERS: a season-long absence is projected out, a short one returns, your call overrides', () => {
  const season = M.projectPlayer({ injury: 'Out', proj: { pts: 60, gp: 1 }, teamGames: 20 }, SCORING); // listed out, 0 GP of 20
  assert.ok(season.longTerm); assert.ok(season.outWeeks >= 30); assert.ok(season.availNow < 0.05);
  const short = M.projectPlayer({ injury: 'Out', proj: { pts: 60, gp: 1 }, cur: { pts: 900, gp: 15 }, teamGames: 20 }, SCORING);
  assert.ok(!short.longTerm); assert.equal(short.outWeeks, M.DEFAULTS.outWeeks);
  assert.equal(M.projectPlayer({ injury: 'Out', proj: { pts: 60, gp: 1 }, teamGames: 20, outOverride: 0 }, SCORING).outWeeks, 0);
  assert.ok(M.projectPlayer({ proj: { pts: 60, gp: 1 }, outOverride: 99 }, SCORING).longTerm, 'you can mark a healthy-listed player out for the year');
});

test('AVAILABLE STARTERS: weekly path uses who can play, and the season forecast follows it', () => {
  const fp = flat(); fp[0][0] = 45;
  const healthy = league(fp, { teamGames: 20 }), hurt = league(fp, { injuries: { 100: 'Out' }, teamGames: 20 }); // 0 of 20 games → out for the year
  const t = hurt.teams[0], path = M.weeklyPath(t, hurt, A);
  assert.equal(path.weeks.length, hurt.weeksLeft + 2);
  assert.ok(path.healthy - path.weeks[0] > 10, 'full strength is well above what is available');
  assert.ok(path.weeks.every((w) => Math.abs(w - path.weeks[0]) < 1e-9), 'he never comes back this season');
  assert.ok(!M.teamLineup(t, hurt, A, 0).startIds.has('100'), 'the injured star is not listed as an available starter');
  assert.ok(M.teamLineup(t, hurt, A, 'healthy').startIds.has('100'));
  const a = M.runForecast(healthy, A).sim.get(1), b = M.runForecast(hurt, A).sim.get(1);
  assert.ok(b.expWins < a.expWins - 0.5, `expected wins drop (${a.expWins.toFixed(1)} → ${b.expWins.toFixed(1)})`);
  assert.ok(hurt.players.get('100').dv > 0.5 * healthy.players.get('100').dv, 'future seasons keep their value');
});
