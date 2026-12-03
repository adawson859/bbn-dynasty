// Builds the model's league object for one football league. Pure — no network, no DOM.
import { DEFAULTS, valuePlayers } from '../../src/model.js';
import { ageFrom } from '../../src/league.js';

const num = (x) => (typeof x === 'number' && isFinite(x) ? x : 0);
const POS = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'];
const table = (pts) => { const o = {}; const ks = Object.keys(pts).map(Number).sort((a, b) => a - b); for (let a = 18; a <= 40; a++) { const lo = ks.filter((k) => k <= a).pop() ?? ks[0], hi = ks.find((k) => k >= a) ?? ks[ks.length - 1]; o[a] = lo === hi ? pts[lo] : pts[lo] + ((pts[hi] - pts[lo]) * (a - lo)) / (hi - lo); } return o; };
// Position age curves (share of peak production). Generic assumptions, adjustable in strength.
export const CURVES = {
  QB: table({ 21: 0.75, 23: 0.9, 25: 1, 32: 1, 34: 0.93, 36: 0.8, 38: 0.6, 40: 0.4 }),
  RB: table({ 21: 0.9, 22: 0.97, 23: 1, 25: 1, 26: 0.95, 27: 0.86, 28: 0.74, 29: 0.6, 30: 0.46, 31: 0.33, 32: 0.2 }),
  WR: table({ 21: 0.8, 22: 0.88, 23: 0.94, 24: 0.98, 25: 1, 28: 1, 29: 0.96, 30: 0.9, 31: 0.82, 32: 0.72, 33: 0.6, 34: 0.48, 35: 0.35 }),
  TE: table({ 21: 0.6, 22: 0.7, 23: 0.8, 24: 0.9, 25: 0.96, 26: 1, 29: 1, 30: 0.95, 31: 0.88, 32: 0.8, 33: 0.7, 34: 0.58, 35: 0.45 }),
  K: table({ 21: 1, 40: 1 }), DEF: table({ 21: 1, 40: 1 }),
};
export const FOOTBALL_DEFAULTS = { ...DEFAULTS, lockInSkill: 0, statsPriorGames: 4, horizonYears: 4, discount: 0.85, weeksPerSeason: 14, sdScale: 1, teamUncertainty: 0.07, depthCredit: 0.15, availHealthy: 0.97, lotteryMode: 'reverse-record', fpLabel: 'PPG', youthFloor: 0.65, firstOfficialWeek: 1 };

export const scoreNFL = (stats, scoring) => { if (!stats) return null; let fp = 0, n = 0; for (const k in scoring) if (stats[k] != null) { fp += scoring[k] * stats[k]; n++; } return n ? fp : null; };

const INJ = { QUESTIONABLE: [0.8, 0.3, 'Questionable'], DOUBTFUL: [0.2, 1, 'Doubtful'], OUT: [0.02, 2, 'Out (assumed ~2 wks)'], IR: [0, 99, 'IR — assumed out for the rest of this season'], PUP: [0, 99, 'PUP — assumed out for the rest of this season'], SUS: [0.02, 2, 'Suspended (assumed ~2 wks)'], NA: [0.5, 1, 'Not active'], COV: [0.5, 1, 'COVID list'] };

export function projectNFL(p, scoring, A) {
  const pg = (s) => (s && num(s.gp) > 0 ? scoreNFL(s, scoring) / s.gp : null);
  const fpProj = pg(p.proj), fpCur = p.cur && num(p.cur.gp) >= 1 ? pg(p.cur) : null, gp = num(p.cur?.gp);
  const fpWeek = p.week ? scoreNFL(p.week, scoring) : null;
  let fppg = null, basis = 'No data', source = 'none', lo = null, hi = null;
  if (p.override != null && isFinite(p.override)) { fppg = +p.override; basis = p.overrideSource === 'csv' ? 'CSV import (yours)' : 'Manual override (yours)'; source = 'override'; lo = fppg * 0.95; hi = fppg * 1.05; }
  else {
    if (fpCur != null && fpProj != null) { const w = gp / (gp + A.statsPriorGames); fppg = w * fpCur + (1 - w) * fpProj; source = 'blend'; basis = `Blend: ${Math.round(w * 100)}% this-season per game (${gp} GP) + ${Math.round((1 - w) * 100)}% Sleeper/Rotowire season projection`; }
    else if (fpCur != null) { fppg = fpCur; source = 'stats'; basis = `This-season stats only (${gp} GP)`; }
    else if (fpProj != null) { fppg = fpProj; source = 'proj'; basis = 'Sleeper/Rotowire season projection only — no games this season'; }
    if (fppg != null) { fppg = Math.max(0, fppg); const spread = fpCur != null && fpProj != null ? Math.abs(fpCur - fpProj) / 2 : fppg * 0.2; const se = Math.max(fppg * 0.07, Math.min(spread, fppg * 0.4) * (gp >= 8 ? 0.6 : 1)); lo = Math.max(0, fppg - se); hi = fppg + se; }
  }
  const sd = fppg != null ? 0.45 * fppg + 3 : 0;
  const k = String(p.injury || '').toUpperCase();
  let [availNow, outW, injLabel] = INJ[k] || [A.availHealthy, 0, 'Healthy'], outBasis = INJ[k] ? 'default assumption for this status' : 'no injury designation';
  if (p.outOverride != null && isFinite(p.outOverride)) { outW = +p.outOverride; outBasis = 'your setting'; if (outW <= 0) { availNow = A.availHealthy; injLabel = 'Treated as healthy (your setting)'; } else if (outW >= 30) { availNow = 0; injLabel = 'Out for the season (your setting)'; } else { availNow = Math.min(availNow, 0.05); injLabel = `Out ~${outW} wk${outW === 1 ? '' : 's'} (your setting)`; } }
  return { fppg, lo, hi, basis, source, sd, sdBasis: 'default volatility assumption', lock: fppg, availNow, outWeeks: outW, longTerm: outW >= 30, outBasis, injLabel, durability: 1, durBasis: '', fpProj, fpCur, fpWeek, gpCur: gp };
}

// shared: {season, week, proj, weekProj, stats, players, user}; raw: one league's Sleeper payloads; user: {overrides, injury, dlf, lottery}
export function buildFootballLeague(shared, raw, userCfg = {}, Ain = FOOTBALL_DEFAULTS, today = new Date()) {
  const L = raw.league, scoring = L.scoring_settings || {}, S = L.settings || {}, nTeams = (raw.rosters || []).length;
  const slots = (L.roster_positions || []).filter((s) => s !== 'BN');
  const curWeek = shared.week, playoffStart = +(S.playoff_week_start || 15);
  const weeksLeft = Math.max(0, playoffStart - curWeek);
  const seasonShareLeft = Math.max(0.05, Math.min(1, (weeksLeft + 3) / 17));
  const pickRankEquiv = {}; for (let r = 1; r <= Math.max(3, +S.draft_rounds || 3); r++) pickRankEquiv[r] = Array.from({ length: nTeams }, (_, i) => { const n = (r - 1) * nTeams + i + 1; return r <= 4 ? Math.round(6 + 3 * n) : 900; });
  const A = { ...Ain, playoffTeams: +(S.playoff_teams || 6), pickRankEquiv, lotteryMode: userCfg.draftOrder?.[L.league_id] || Ain.lotteryMode };

  const idx = (arr) => new Map((arr || []).map((r) => [r.player_id, r]));
  const proj = idx(shared.proj), cur = idx(shared.stats), wk = idx(shared.weekProj);
  const rostered = new Set(); for (const r of raw.rosters || []) for (const id of r.players || []) rostered.add(String(id));
  const ids = new Set([...rostered, ...(shared.keep || [])]);
  const adp = [...proj.values()].map((r) => [r.player_id, r.stats.adp_dynasty_ppr]).filter(([, a]) => a && a < 900).sort((a, b) => a[1] - b[1]);
  const adpRank = new Map(adp.map(([id], i) => [id, i + 1]));
  const players = new Map();
  for (const id of ids) {
    const meta = shared.players?.[id] || {}, emb = proj.get(id)?.player || cur.get(id)?.player || {};
    const positions = (meta.fantasy_positions || emb.fantasy_positions || (meta.position ? [meta.position] : [])).filter((x) => POS.includes(x));
    if (!positions.length) continue;
    const isDef = positions[0] === 'DEF', ov = userCfg.overrides?.[L.league_id]?.[id];
    const name = isDef ? `${meta.team || id} D/ST` : meta.full_name || [emb.first_name, emb.last_name].filter(Boolean).join(' ') || `Player ${id}`;
    const p = { id, name, positions, pos: positions[0], nflTeam: meta.team || emb.team || null, nbaTeam: meta.team || emb.team || null, age: isDef ? null : ageFrom(meta.birth_date, today) ?? meta.age ?? null, yearsExp: meta.years_exp ?? emb.years_exp ?? null,
      injury: meta.injury_status ?? emb.injury_status ?? null, injuryNote: [meta.injury_body_part, meta.injury_notes].filter(Boolean).join(' — ') || null, newsUpdated: meta.news_updated || null, curve: CURVES[positions[0]],
      proj: proj.get(id)?.stats?.gp ? proj.get(id).stats : null, cur: cur.get(id)?.stats || null, week: wk.get(id)?.stats || null, override: ov?.v ?? null, overrideSource: ov?.src ?? null, outOverride: userCfg.injury?.[id] ?? null,
      adpRank: adpRank.get(id) ?? null, dlfRank: userCfg.dlf?.[id] ?? null, games: [], weekGames: [] };
    p.est = projectNFL(p, scoring, A);
    players.set(id, p);
  }
  // positional replacement: fill every starting slot in the league with the best available, see who is next at each position
  const pool = [...players.values()].filter((p) => p.est.lock != null).sort((a, b) => b.est.lock - a.est.lock), used = new Set(), starters = { QB: 0, RB: 0, WR: 0, TE: 0, K: 0, DEF: 0 };
  const elig = { FLEX: ['RB', 'WR', 'TE'], REC_FLEX: ['WR', 'TE'], WRRB_FLEX: ['RB', 'WR'], SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'] };
  for (const slot of [...slots].sort((a, b) => (elig[a] ? 1 : 0) - (elig[b] ? 1 : 0))) for (let t = 0; t < nTeams; t++) { const c = pool.find((p) => !used.has(p.id) && (elig[slot] || [slot]).includes(p.pos)); if (c) { used.add(c.id); starters[c.pos]++; } }
  const replByPos = {};
  for (const pos of POS) { const at = pool.filter((p) => p.pos === pos), s = starters[pos], band = at.slice(s, s + Math.max(3, Math.round(s * 0.25))); replByPos[pos] = band.length ? band.reduce((a, p) => a + p.est.lock, 0) / band.length : at.length ? at[at.length - 1].est.lock : 0; }
  for (const p of players.values()) p.repl = replByPos[p.pos] ?? 0;
  const nStart = slots.length * nTeams;
  const tierOf = (r) => (r <= nTeams ? 'Superstar' : r <= 3 * nTeams ? 'Star' : r <= nStart ? 'Starter' : r <= nStart + 3 * nTeams ? 'Rotation' : 'Depth');
  valuePlayers(players, { weeksLeft, seasonShareLeft, rosteredIds: rostered, tierOf }, A, {});
  // kickers and defenses are streamed, not held; young players are pulled toward Sleeper's dynasty ADP so production alone does not bury them
  const sortDv = () => [...players.values()].sort((a, b) => b.dv - a.dv);
  let byDv = sortDv();
  const rv0 = (r) => byDv[Math.max(0, Math.min(byDv.length - 1, Math.round(r) - 1))]?.dv || 0;
  for (const p of players.values()) {
    if (p.pos === 'K' || p.pos === 'DEF') { p.dv = p.dvLo = p.dvHi = 0; p.dvBasis = 'Kicker/defense: weekly streaming value only'; continue; }
    if (p.adpRank && (p.yearsExp ?? 9) <= 2) { const floor = A.youthFloor * rv0(p.adpRank); if (floor > p.dv) { p.dvLo = Math.min(p.dvLo || floor, floor * 0.5); p.dvHi = Math.max(p.dvHi, floor * 1.6); p.dv = floor; p.dvBasis = `Raised toward Sleeper dynasty ADP (rank ${p.adpRank}) — young player, production so far would undervalue him`; } }
  }
  byDv = sortDv(); byDv.forEach((p, i) => { p.dvRank = i + 1; });
  const rankValue = (r) => byDv[Math.max(0, Math.min(byDv.length - 1, Math.round(r) - 1))]?.dv || 0;

  const users = new Map((raw.users || []).map((u) => [u.user_id, u]));
  const teams = (raw.rosters || []).map((r) => { const u = users.get(r.owner_id) || {}; return { rosterId: r.roster_id, ownerId: r.owner_id, coOwners: r.co_owners || [], manager: u.display_name || `Roster ${r.roster_id}`, name: u.metadata?.team_name || u.display_name || `Roster ${r.roster_id}`, playerIds: (r.players || []).map(String), taxi: (r.taxi || []).map(String), reserve: (r.reserve || []).map(String), setStarters: (r.starters || []).map(String), sleeper: r.settings || {} }; }).sort((a, b) => a.rosterId - b.rosterId);
  const myId = teams.find((t) => t.ownerId === shared.user?.user_id || t.coOwners.includes(shared.user?.user_id))?.rosterId ?? null;
  const standings = new Map(teams.map((t) => { const s = t.sleeper; return [t.rosterId, { wins: num(s.wins), losses: num(s.losses), ties: num(s.ties), pf: num(s.fpts) + num(s.fpts_decimal) / 100, maxPf: num(s.ppts) + num(s.ppts_decimal) / 100, maxPfBasis: 'sleeper', recordBasis: 'sleeper' }]; }));
  const tot = [...standings.values()].reduce((a, s) => [a[0] + s.pf, a[1] + s.maxPf], [0, 0]); if (tot[0] > 0 && tot[1] > tot[0]) A.maxPfUplift = tot[1] / tot[0];
  const schedule = [];
  for (let w = curWeek; w < playoffStart; w++) { const m = raw.matchups?.[w]; if (!m) continue; const pairs = new Map(); for (const x of m) { if (x.matchup_id == null) continue; if (!pairs.has(x.matchup_id)) pairs.set(x.matchup_id, []); pairs.get(x.matchup_id).push(x.roster_id); } schedule.push([...pairs.values()].filter((p) => p.length === 2)); }
  const drafted = (raw.drafts || []).some((d) => String(d.season) === String(L.season) && d.status === 'complete');
  const nextDraftSeason = drafted ? +L.season + 1 : +L.season, rounds = +(S.draft_rounds || 3), picks = [];
  const tp = new Map((raw.tradedPicks || []).map((p) => [`${p.season}-${p.round}-${p.roster_id}`, p.owner_id])), tname = new Map(teams.map((t) => [t.rosterId, t.name]));
  for (let s = nextDraftSeason; s < nextDraftSeason + 3; s++) for (let r = 1; r <= rounds; r++) for (const t of teams) { const key = `${s}-${r}-${t.rosterId}`, owner = tp.get(key) ?? t.rosterId; picks.push({ key, season: s, round: r, originalRosterId: t.rosterId, ownerRosterId: owner, traded: owner !== t.rosterId, label: `${s} R${r} (${tname.get(t.rosterId)}'s)` }); }
  const ownerOf = new Map(); for (const t of teams) for (const id of t.playerIds) ownerOf.set(id, t.rosterId);
  const replLineup = slots.reduce((a, s) => a + (elig[s] ? Math.max(...elig[s].filter((x) => x !== 'QB').map((x) => replByPos[x])) : replByPos[s] ?? 0), 0);
  const deadline = +S.trade_deadline || 99;
  return { A, sport: 'nfl', leagueId: String(L.league_id), name: L.name, season: +L.season, curWeek, playoffStart, weeksLeft, seasonShareLeft, slots, scoring, players, teams, myId, standings, schedule, picks, repl: replByPos.WR, replByPos, replLineup, rankValue, nextDraftSeason, nTeams, rosterCap: (L.roster_positions || []).length + num(S.reserve_slots) + num(S.taxi_slots), ownerOf, raw, settings: S, playoffTeams: A.playoffTeams, tradeDeadlinePassed: deadline < curWeek, tradeDeadline: deadline, starters, firstOfficial: 1 };
}

// DLF (or any) rankings CSV → {playerId: rank}. Accepts name + rank/value columns; nothing is fetched from DLF.
export function parseRankCsv(text, players) {
  const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b\.?/g, '').replace(/[^a-z0-9]/g, '');
  const split = (l) => { const out = []; let c = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if ((ch === ',' || ch === '\t') && !q) { out.push(c.trim()); c = ''; } else c += ch; } out.push(c.trim()); return out; };
  const lines = text.split(/\r?\n/).filter((l) => l.trim()).map(split); if (!lines.length) return { matched: {}, unmatched: [], column: null };
  const head = lines[0].map(norm), ni = head.findIndex((h) => ['player', 'name', 'playername', 'fullname'].includes(h));
  let ri = head.findIndex((h) => ['rank', 'overall', 'overallrank', 'avg', 'average', 'ecr', 'rk'].includes(h)); const vi = head.findIndex((h) => ['value', 'tradevalue'].includes(h));
  const hasHead = ni >= 0, nameI = hasHead ? ni : lines[0].findIndex((c) => /[a-z]{2,} [a-z]{2,}/i.test(c));
  const byName = new Map(); for (const p of players.values()) byName.set(norm(p.name), p.id);
  const got = [], unmatched = [];
  lines.slice(hasHead ? 1 : 0).forEach((r, i) => { const id = byName.get(norm(r[nameI] ?? '')); const v = ri >= 0 ? parseFloat(r[ri]) : vi >= 0 ? -parseFloat(r[vi]) : i + 1; if (id && isFinite(v)) got.push([id, v]); else if (r[nameI]) unmatched.push(r[nameI]); });
  got.sort((a, b) => a[1] - b[1]);
  return { matched: Object.fromEntries(got.map(([id], i) => [id, i + 1])), unmatched, column: ri >= 0 ? lines[0][ri] : vi >= 0 ? lines[0][vi] : 'row order' };
}
