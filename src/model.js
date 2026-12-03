// BBN Dynasty valuation engine. Pure functions, no DOM, no network — runs in browser and Node tests.
// Units: "FP" = BBN fantasy points under the league's Sleeper scoring settings.
// Dynasty value ("DV") = discounted weekly FP above replacement, summed over the horizon seasons.
// DV is a model estimate in league-scoring units. It is NOT a market price.

export const DEFAULTS = {
  // --- projection blend
  statsPriorGames: 12, // games of "prior" weight given to the projection when blending with season stats
  prevSeasonWeight: 0.35, // weight of last season relative to projection inside the prior
  defaultCV: 0.36, // game-to-game st.dev as share of mean when no game logs exist
  // --- Lock-In
  lockInSkill: 0.45, // locked score = mean + skill * sd  (0 = lock a random game, ~0.63 = optimal stopping over 3 games)
  // --- availability (probability a player has at least one usable game in a week)
  availHealthy: 0.96, availDTD: 0.9, availOut: 0.3, availIR: 0.03, availSus: 0.5,
  outWeeks: 3, irWeeks: 12, // assumed absence length (weeks) for rest-of-season math
  // --- dynasty
  horizonYears: 5, discount: 0.85, ageCurveStrength: 1, replacementRank: 96, replacementBand: 16,
  weeksPerSeason: 20, // converts weekly surplus into season points so DV reads as "discounted fantasy points above replacement"
  depthCredit: 0.12, // share of a top-bench player's surplus credited as injury cover in future seasons
  consolidation: 0.8, // k-th best asset in a package counts consolidation^k in the package-adjusted sum
  startTaxi: false,
  // --- season simulation
  sims: 3000, teamUncertainty: 0.06, maxPfUplift: 1.11, seed: 20261203,
  firstOfficialWeek: 7,
  lotteryOdds: [0.35, 0.27, 0.21, 0.17],
  lotteryMode: 'sequential', // 'sequential' = weighted draw for each of picks 1-4; 'first-only' = draw pick 1, rest by Max PF
  futureRegression: [1, 0.5, 0.25], // how much of this season's pick distribution carries to drafts 1, 2, 3 years out
  pickRankEquiv: { 1: [10, 14, 18, 23, 28, 34, 40, 46], 2: [52, 56, 60, 64, 68, 72, 76, 80], 3: [84, 87, 90, 93, 96, 99, 102, 105] },
  pickRangeLow: 0.5, pickRangeHigh: 1.6, classStrength: {},
};

export const SLOT_ELIG = { PG: ['PG'], SG: ['SG'], G: ['PG', 'SG'], SF: ['SF'], PF: ['PF'], F: ['SF', 'PF'], C: ['C'], UTIL: ['PG', 'SG', 'SF', 'PF', 'C'],
  // football
  QB: ['QB'], RB: ['RB'], WR: ['WR'], TE: ['TE'], K: ['K'], DEF: ['DEF'], FLEX: ['RB', 'WR', 'TE'], REC_FLEX: ['WR', 'TE'], WRRB_FLEX: ['RB', 'WR'], SUPER_FLEX: ['QB', 'RB', 'WR', 'TE'] };
export const TIERS = ['Superstar', 'Star', 'Starter', 'Rotation', 'Depth'];

// ---------- deterministic RNG ----------
export function rng(seed) {
  let a = seed >>> 0;
  const u = () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  u.normal = () => { let x = 0, y = 0; while (x === 0) x = u(); y = u(); return Math.sqrt(-2 * Math.log(x)) * Math.cos(2 * Math.PI * y); };
  return u;
}

// ---------- scoring ----------
// Apply league scoring to one stat line. Bonus keys are handled explicitly (Sleeper's season-total bonus fields are flags, not counts).
export function scoreLine(stats, scoring) {
  if (!stats) return null;
  let fp = 0, used = 0;
  for (const k in scoring) {
    if (k.startsWith('bonus_')) continue;
    if (stats[k] != null) { fp += scoring[k] * stats[k]; used++; }
  }
  return used ? fp : null;
}
export function scoreGame(stats, scoring) {
  let fp = scoreLine(stats, scoring) ?? 0;
  const pts = stats.pts || 0;
  if (pts >= 40) fp += scoring.bonus_pt_40p || 0;
  if (pts >= 50) fp += scoring.bonus_pt_50p || 0;
  return fp;
}

const AGE_CURVE_NBA = { 18: 0.62, 19: 0.7, 20: 0.78, 21: 0.85, 22: 0.91, 23: 0.955, 24: 0.985, 25: 1, 26: 1, 27: 1, 28: 1, 29: 0.99, 30: 0.97, 31: 0.94, 32: 0.9, 33: 0.85, 34: 0.79, 35: 0.72, 36: 0.64, 37: 0.55, 38: 0.46, 39: 0.38, 40: 0.3 };
export function ageMult(age, strength = 1, curveIn) {
  const AGE_CURVE = curveIn || AGE_CURVE_NBA; // a player may carry a position-specific curve (football)
  if (age == null) return 1;
  const a = Math.max(18, Math.min(40, age)), lo = Math.floor(a), hi = Math.ceil(a);
  const v = AGE_CURVE[lo] + (AGE_CURVE[hi] - AGE_CURVE[lo]) * (a - lo);
  return Math.pow(v, strength);
}

const mean = (a) => a.reduce((s, x) => s + x, 0) / (a.length || 1);
const sdev = (a) => { if (a.length < 2) return 0; const m = mean(a); return Math.sqrt(a.reduce((s, x) => s + (x - m) ** 2, 0) / (a.length - 1)); };
const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));

// ---------- player projection ----------
// input p: {id,name,age,positions,injury,yearsExp, proj:{stats}, cur:{stats(totals),gp}, prev:{stats,gp}, games:[fp...], teamGames, override}
// Returns the estimate plus an explicit `basis` label and uncertainty band. Never invents a number: fppg is null when no source exists.
export function projectPlayer(p, scoring, A = DEFAULTS) {
  const parts = [];
  const perGame = (s) => (s && s.gp > 0 ? Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v / s.gp])) : null);
  const projPG = p.proj && p.proj.pts != null ? (p.proj.gp > 1 ? perGame(p.proj) : p.proj) : null;
  const fpProj = projPG ? scoreLine(projPG, scoring) : null;
  const fpCur = p.cur && p.cur.gp > 0 ? scoreLine(perGame(p.cur), scoring) : null;
  const fpPrev = p.prev && p.prev.gp >= 10 ? scoreLine(perGame(p.prev), scoring) : null;
  const gpCur = p.cur?.gp || 0;
  let fppg = null, basis = 'No data', lo = null, hi = null, source = 'none';

  if (p.override != null && isFinite(p.override)) {
    fppg = +p.override; basis = p.overrideSource === 'csv' ? 'CSV import (yours)' : 'Manual override (yours)'; source = 'override';
    lo = fppg * 0.95; hi = fppg * 1.05;
  } else {
    // prior = projection (+ last season); likelihood = this season per game
    let prior = null, priorLabel = '';
    if (fpProj != null && fpPrev != null) { prior = (fpProj + A.prevSeasonWeight * fpPrev) / (1 + A.prevSeasonWeight); priorLabel = 'Sleeper/Rotowire proj + last season'; }
    else if (fpProj != null) { prior = fpProj; priorLabel = 'Sleeper/Rotowire proj'; }
    else if (fpPrev != null) { prior = fpPrev; priorLabel = 'last season stats'; }
    if (fpCur != null && prior != null) {
      const w = gpCur / (gpCur + A.statsPriorGames);
      fppg = w * fpCur + (1 - w) * prior; source = 'blend';
      basis = `Blend: ${Math.round(w * 100)}% this-season stats (${gpCur} GP) + ${Math.round((1 - w) * 100)}% ${priorLabel}`;
    } else if (fpCur != null) { fppg = fpCur; source = 'stats'; basis = `This-season stats only (${gpCur} GP) — no projection`; }
    else if (prior != null) { fppg = prior; source = fpProj != null ? 'proj' : 'prev'; basis = `${priorLabel} only — no games this season`; }
    if (fppg != null) {
      // bonus expectation from game logs when we have them (40/50-point games)
      if (p.games && p.games.length >= 3 && p.bonusPerGame) { fppg += p.bonusPerGame; parts.push('incl. 40/50-pt bonus rate from game logs'); }
      const srcs = [fpProj, fpCur, fpPrev].filter((x) => x != null);
      const spread = srcs.length > 1 ? (Math.max(...srcs) - Math.min(...srcs)) / 2 : fppg * 0.15;
      const se = Math.max(fppg * 0.05, Math.min(spread, fppg * 0.35) * (gpCur >= 15 ? 0.6 : 1));
      lo = Math.max(0, fppg - se); hi = fppg + se;
    }
  }
  // game-to-game volatility
  let sd, sdBasis;
  if (p.games && p.games.length >= 5) { sd = sdev(p.games); sdBasis = `${p.games.length} recent games`; }
  else { sd = fppg != null ? fppg * A.defaultCV + 2 : 0; sdBasis = 'default volatility assumption'; }
  // availability
  const inj = (p.injury || '').toUpperCase();
  let availNow = A.availHealthy, outW = 0, injLabel = 'Healthy';
  if (inj === 'DTD' || inj === 'GTD') { availNow = A.availDTD; outW = 0.5; injLabel = 'Day-to-day'; }
  else if (inj === 'OUT') { availNow = A.availOut; outW = A.outWeeks; injLabel = `Out (assumed ~${A.outWeeks} wks, return date unknown)`; }
  else if (inj === 'IR') { availNow = A.availIR; outW = A.irWeeks; injLabel = `IR (assumed ~${A.irWeeks} wks)`; }
  else if (inj === 'SUS') { availNow = A.availSus; outW = 1; injLabel = 'Suspended'; }
  // Long-term absence: listed Out/IR and no games at all this season once the team has played 10+ → assume out for the year.
  let longTerm = false, outBasis = inj ? 'default assumption for this status' : 'no injury designation';
  if ((inj === 'OUT' || inj === 'IR') && !(p.cur?.gp > 0) && (p.teamGames || 0) >= 10) { longTerm = true; outW = 99; availNow = 0.02; injLabel = 'Out — no games this season; assumed out for the year'; outBasis = 'auto: listed out with 0 games played'; }
  else if (inj === 'OUT' && (p.teamGames || 0) >= 10 && (p.cur?.gp || 0) / p.teamGames < 0.4) { outW = Math.max(outW, 6); availNow = Math.min(availNow, 0.1); injLabel = `Out — has missed most of the season; assumed ~${outW} more wks`; outBasis = 'auto: listed out, played under 40% of team games'; }
  // Your own call always wins: weeks out (0 = healthy, 99 = rest of season)
  if (p.outOverride != null && isFinite(p.outOverride)) {
    outW = +p.outOverride; longTerm = outW >= 30; outBasis = 'your setting';
    if (outW <= 0) { availNow = A.availHealthy; injLabel = 'Treated as healthy (your setting)'; }
    else if (longTerm) { availNow = 0.02; injLabel = 'Out for the season (your setting)'; }
    else { availNow = Math.min(availNow, outW < 1 ? A.availDTD : 0.05); injLabel = `Out ~${outW} wk${outW === 1 ? '' : 's'} (your setting)`; }
  }
  // durability from games-played rate (Lock-In only needs one game a week, so the penalty is mild)
  let durability = 1, durBasis = 'no games-played history';
  const tg = (p.teamGames || 0) + (p.prev?.gp ? 41 : 0), g = gpCur + 0.5 * (p.prev?.gp || 0); // last season counts half
  if (tg >= 20) { const r = clamp(g / tg, 0, 1); durability = clamp(0.5 * r + 0.5 * (1 - (1 - r) ** 3), 0.55, 1) / 0.985; durability = Math.min(1, durability); durBasis = `${g}/${tg} games played`; }
  if (parts.length) basis += ` (${parts.join('; ')})`;
  if (durBasis.includes('/')) durBasis = durBasis.replace(/^([\d.]+)\/(\d+)/, (m, a, b) => `${a} of ${b} weighted`);
  const lock = fppg != null ? fppg + A.lockInSkill * sd : null;
  return { longTerm, outBasis, fppg, lo, hi, basis, source, sd, sdBasis, lock, availNow, outWeeks: outW, injLabel, durability, durBasis, fpProj, fpCur, fpPrev, gpCur };
}

// rest-of-season weekly availability: the injury absence only costs the assumed weeks, not the whole season
export function availROS(est, weeksLeft, A = DEFAULTS) {
  const healthy = A.availHealthy * est.durability;
  const share = clamp(est.outWeeks / Math.max(1, weeksLeft), 0, 1);
  return share * Math.min(est.availNow, healthy) + (1 - share) * healthy;
}

// ---------- lineup optimizer (exact, max-weight assignment over legal slots) ----------
// players: [{id, positions:[...], v:number}] ; slots: ['PG','SG','G',...]
export function optimizeLineup(players, slots) {
  const n = slots.length;
  const cand = players.filter((p) => p.v != null && p.v > 0 && p.positions?.length);
  // DP over slot bitmask (n<=10 → 1024 states), exact.
  const size = 1 << n;
  let dp = new Float64Array(size).fill(-1), back = [];
  dp[0] = 0;
  cand.forEach((p, pi) => {
    const elig = [];
    slots.forEach((s, i) => { if ((SLOT_ELIG[s] || SLOT_ELIG.UTIL).some((x) => p.positions.includes(x))) elig.push(i); });
    const nd = dp.slice(), nb = new Int16Array(size).fill(-1);
    for (let m = 0; m < size; m++) {
      if (dp[m] < 0) continue;
      for (const i of elig) {
        if (m & (1 << i)) continue;
        const k = m | (1 << i), t = dp[m] + p.v;
        if (t > nd[k] + 1e-9) { nd[k] = t; nb[k] = i; }
      }
    }
    dp = nd; back.push(nb);
  });
  let bestM = 0;
  for (let m = 1; m < size; m++) if (dp[m] > dp[bestM] + 1e-9) bestM = m;
  const total = dp[bestM], assign = new Array(n).fill(null);
  let m = bestM;
  for (let pi = cand.length - 1; pi >= 0 && m; pi--) {
    const i = back[pi][m];
    if (i >= 0) { assign[i] = cand[pi]; m ^= 1 << i; }
  }
  const startIds = new Set(assign.filter(Boolean).map((p) => p.id));
  return { total, starters: assign.map((p, i) => ({ slot: slots[i], player: p })), startIds, bench: players.filter((p) => !startIds.has(p.id)) };
}

// ---------- league model ----------
// league = { slots, scoring, weeksLeft, seasonWeeks, players: Map(id→player record incl. est), teams:[{rosterId,name,playerIds,taxi:[],reserve:[]}] }
export function buildEstimates(playersRaw, scoring, A = DEFAULTS) {
  const out = new Map();
  for (const p of playersRaw) out.set(p.id, { ...p, est: projectPlayer(p, scoring, A) });
  return out;
}

export function replacementLevel(players, rosteredIds, A = DEFAULTS) {
  const vals = [...players.values()].filter((p) => p.est.lock != null && (!rosteredIds || rosteredIds.has(p.id) || p.est.source !== 'none')).map((p) => p.est.lock).sort((a, b) => b - a);
  const band = vals.slice(A.replacementRank - A.replacementBand / 2, A.replacementRank + A.replacementBand / 2);
  return band.length ? mean(band) : (vals.length ? vals[vals.length - 1] : 0);
}

export function tierOf(rank) { return rank <= 8 ? 'Superstar' : rank <= 24 ? 'Star' : rank <= 72 ? 'Starter' : rank <= 110 ? 'Rotation' : 'Depth'; }

// Dynasty value of one player in isolation (surplus over replacement, aged and discounted).
export function playerDynastyValue(p, replIn, ctx, A = DEFAULTS, fppgOverride) {
  const repl = p.repl ?? replIn; // positional replacement when the sport supplies one
  const e = p.est;
  const base = fppgOverride ?? e.fppg;
  if (base == null) return 0;
  const lockRatio = e.fppg ? e.lock / e.fppg : 1;
  let v = 0;
  for (let y = 0; y < A.horizonYears; y++) {
    const age = p.age != null ? p.age + y : null;
    const f = base * (p.age != null ? ageMult(age, A.ageCurveStrength, p.curve) / ageMult(p.age, A.ageCurveStrength, p.curve) : Math.pow(0.97, y));
    const avail = y === 0 ? availROS(e, ctx.weeksLeft, A) : A.availHealthy * e.durability;
    const w = y === 0 ? ctx.seasonShareLeft : 1;
    // when the player is unavailable a replacement fills the slot, so absence costs only the surplus
    v += Math.max(0, f * lockRatio - repl) * avail * Math.pow(A.discount, y) * w * A.weeksPerSeason;
  }
  return v;
}

// Attach value, range, rank, tier to every player. Rookie "prospect floor" uses the league's own rookie-draft slot.
export function valuePlayers(players, ctx, A = DEFAULTS, rookieSlots = {}) {
  const repl = replacementLevel(players, ctx.rosteredIds, A);
  const list = [...players.values()];
  for (const p of list) {
    p.dv = playerDynastyValue(p, repl, ctx, A);
    p.dvLo = p.est.lo != null ? playerDynastyValue(p, repl, ctx, A, p.est.lo) : 0;
    p.dvHi = p.est.hi != null ? playerDynastyValue(p, repl, ctx, A, p.est.hi) : 0;
    p.dvBasis = 'Aged, discounted surplus over replacement';
  }
  const prod = (p) => (p.repl != null ? p.est.lock - p.repl : p.est.lock);
  const byLock = list.filter((p) => p.est.lock != null).sort((a, b) => prod(b) - prod(a));
  byLock.forEach((p, i) => { p.prodRank = i + 1; p.tier = (ctx.tierOf || tierOf)(i + 1); });
  list.forEach((p) => { if (!p.tier) { p.tier = 'Depth'; p.prodRank = null; } });
  const sorted = list.map((p) => p.dv).sort((a, b) => b - a);
  const rankValue = (r) => { const i = clamp(r - 1, 0, sorted.length - 1); const lo = Math.floor(i), hi = Math.min(sorted.length - 1, lo + 1); return sorted[lo] + (sorted[hi] - sorted[lo]) * (i - lo); };
  // prospect floor
  for (const p of list) {
    const slot = rookieSlots[p.id];
    if (slot && (p.yearsExp ?? 9) <= 0) {
      const eq = A.pickRankEquiv[slot.round]?.[slot.slot - 1];
      if (eq) { const floor = 0.7 * rankValue(eq); if (floor > p.dv) { p.dv = floor; p.dvHi = Math.max(p.dvHi, floor * A.pickRangeHigh); p.dvLo = Math.min(p.dvLo || floor, floor * A.pickRangeLow); p.dvBasis = `Prospect floor: drafted ${slot.round}.${String(slot.slot).padStart(2, '0')} this year (production alone would undervalue a rookie)`; } }
    }
  }
  const byDv = [...list].sort((a, b) => b.dv - a.dv);
  byDv.forEach((p, i) => { p.dvRank = i + 1; });
  return { repl, rankValue: (r) => { const s = byDv; const i = clamp(Math.round(r) - 1, 0, s.length - 1); return s[i]?.dv || 0; } };
}

const startable = (team, id, A) => A.startTaxi || !(team.taxi || []).includes(id);

// Expected weekly lineup for a team. mode 'now' uses this-week availability, 'ros' uses rest-of-season availability.
export function teamLineup(team, lg, A = DEFAULTS, mode = 'now', yearOffset = 0) {
  const ps = team.playerIds.map((id) => lg.players.get(id)).filter(Boolean).map((p) => {
    const e = p.est;
    let v = null;
    if (e.lock != null && startable(team, p.id, A)) {
      const healthy = A.availHealthy * e.durability, wk = typeof mode === 'number';
      // mode: 'now' | 'ros' (season average) | 'healthy' (everyone available) | k (k weeks from now, using each player's assumed return)
      const avail = yearOffset > 0 || mode === 'healthy' ? healthy : mode === 'now' ? e.availNow : wk ? (mode < e.outWeeks ? Math.min(e.availNow, healthy) : healthy) : availROS(e, lg.weeksLeft, A);
      const age = p.age != null ? ageMult(p.age + yearOffset, A.ageCurveStrength, p.curve) / ageMult(p.age, A.ageCurveStrength, p.curve) : Math.pow(0.97, yearOffset);
      const L = e.lock * age, R = p.repl ?? lg.repl ?? 0;
      // this week: strict expected value. Rest of season / future: a replacement-level player covers absences.
      v = (mode === 'now' && yearOffset === 0) || (wk && avail < 0.5) ? L * avail : L - (1 - avail) * Math.max(0, L - R);
    }
    return { id: p.id, name: p.name, positions: p.positions, v, ref: p };
  });
  return optimizeLineup(ps, lg.slots);
}

// Monte-Carlo weekly score distribution (availability draws + game noise), common random numbers via seed.
export function teamWeekly(team, lg, A = DEFAULTS, draws = 80) {
  const r = rng(A.seed + 7919);
  const ps = team.playerIds.map((id) => lg.players.get(id)).filter((p) => p && p.est.lock != null && startable(team, p.id, A));
  const av = ps.map((p) => A.availHealthy * p.est.durability); // full-health baseline; injuries are layered on week by week in teamSimInputs
  const scores = [];
  for (let d = 0; d < draws; d++) {
    const pool = [];
    ps.forEach((p, i) => { const u = r(), z = r.normal(); if (u < av[i]) pool.push({ id: p.id, positions: p.positions, v: p.est.lock, z, sd: p.est.sd }); });
    const lu = optimizeLineup(pool, lg.slots);
    let s = 0;
    for (const st of lu.starters) if (st.player) s += st.player.v + (A.sdScale ?? 0.75) * st.player.sd * st.player.z;
    scores.push(s);
  }
  return { mean: mean(scores), sd: Math.max(8, sdev(scores)) };
}

// Roster-context dynasty value: what the roster can actually START over the horizon (+ small depth credit).
// This is the measure that cannot be fooled by adding two bench players to "equal" a star.
export function teamDynastyValue(team, lg, A = DEFAULTS) {
  let total = 0; const years = [];
  const replLineup = lg.replLineup ?? lg.repl * lg.slots.length;
  for (let y = 0; y < A.horizonYears; y++) {
    const lu = teamLineup(team, lg, A, 'ros', y);
    const bench = lu.bench.filter((b) => b.v != null).sort((a, b) => b.v - a.v).slice(0, 4);
    const depth = bench.reduce((s, b) => s + Math.max(0, b.v - (b.ref?.repl ?? lg.repl)), 0) * A.depthCredit;
    const w = Math.pow(A.discount, y) * (y === 0 ? lg.seasonShareLeft : 1);
    const val = (lu.total - replLineup + depth) * w * A.weeksPerSeason;
    years.push({ y, lineup: lu.total, depth, val }); total += val;
  }
  // prospects whose value is a draft-slot floor rather than production still count
  for (const id of team.playerIds) { const p = lg.players.get(id); if (p && p.dvBasis?.startsWith('Prospect floor')) total += p.dv * 0.6; }
  return { total, years };
}

// ---------- season + lottery simulation ----------
// teams: [{rosterId, mean, sd, wins, losses, ties, pf, maxPf}] ; schedule: [[ [a,b],... ] per remaining week]
export function simulateSeason(teams, schedule, A = DEFAULTS) {
  const r = rng(A.seed), n = teams.length, idx = new Map(teams.map((t, i) => [t.rosterId, i]));
  const nPO = Math.min(A.playoffTeams ?? 4, n), nLot = n - nPO, odds = A.lotteryOdds.slice(0, nLot);
  const out = teams.map(() => ({ wins: 0, playoff: 0, slot: new Array(n).fill(0), lotRank: new Array(nLot).fill(0), maxPf: 0, pf: 0, champ: 0 }));
  const sims = A.sims;
  for (let s = 0; s < sims; s++) {
    const shock = teams.map(() => 1 + A.teamUncertainty * r.normal());
    const w = teams.map((t) => t.wins + 0.5 * (t.ties || 0)), pf = teams.map((t) => t.pf || 0), mp = teams.map((t) => t.maxPf || 0);
    const draw = (i, k) => (teams[i].means?.[Math.min(k, teams[i].means.length - 1)] ?? teams[i].mean) * shock[i] + teams[i].sd * r.normal();
    for (let k = 0; k < schedule.length; k++) { const week = schedule[k];
      const sc = new Array(n).fill(null);
      for (const [a, b] of week) {
        const i = idx.get(a), j = idx.get(b); if (i == null || j == null) continue;
        sc[i] = draw(i, k); sc[j] = draw(j, k);
        if (sc[i] > sc[j]) w[i]++; else if (sc[j] > sc[i]) w[j]++; else { w[i] += 0.5; w[j] += 0.5; }
      }
      for (let i = 0; i < n; i++) if (sc[i] != null) { pf[i] += sc[i]; mp[i] += sc[i] * A.maxPfUplift; }
    }
    const order = teams.map((_, i) => i).sort((a, b) => w[b] - w[a] || pf[b] - pf[a]);
    const po = order.slice(0, nPO), lot = order.slice(nPO);
    // playoffs: 1v4, 2v3, final + 3rd place game
    const game = (a, b, k) => (draw(a, k) >= draw(b, k) ? [a, b] : [b, a]), K = schedule.length;
    let places;
    if (nPO === 4) { const [w1, l1] = game(po[0], po[3], K), [w2, l2] = game(po[1], po[2], K); const [c, ru] = game(w1, w2, K + 1), [t3, t4] = game(l1, l2, K + 1); places = [c, ru, t3, t4]; }
    else if (nPO === 6) { // top two seeds get a bye
      const [wa, la] = game(po[2], po[5], K), [wb, lb] = game(po[3], po[4], K);
      const [f1, s1] = game(po[0], wb, K + 1), [f2, s2] = game(po[1], wa, K + 1);
      const [c, ru] = game(f1, f2, K + 2), [t3, t4] = game(s1, s2, K + 2), [t5, t6] = game(la, lb, K + 1); places = [c, ru, t3, t4, t5, t6];
    } else places = po;
    const slotOf = new Array(n).fill(0);
    places.forEach((t, k) => { slotOf[t] = n - k; }); // champion picks last
    // lottery: lowest Max PF gets the best odds
    const ranked = A.lotteryMode === 'reverse-record' ? [...lot].reverse() : [...lot].sort((a, b) => mp[a] - mp[b]);
    ranked.forEach((t, k) => { out[t].lotRank[k]++; });
    let pool = ranked.map((t, k) => ({ t, o: odds[k] ?? 0 }));
    for (let pick = 1; pick <= nLot; pick++) {
      let chosen = 0;
      if ((pick === 1 || A.lotteryMode === 'sequential') && A.lotteryMode !== 'reverse-record' && A.lotteryMode !== 'reverse-maxpf') {
        const tot = pool.reduce((x, q) => x + q.o, 0); let u = r() * tot;
        for (let k = 0; k < pool.length; k++) { u -= pool[k].o; if (u <= 0) { chosen = k; break; } }
      }
      slotOf[pool[chosen].t] = pick; pool.splice(chosen, 1);
    }
    for (let i = 0; i < n; i++) { out[i].wins += w[i]; out[i].pf += pf[i]; out[i].maxPf += mp[i]; out[i].slot[slotOf[i] - 1]++; }
    po.forEach((t) => { out[t].playoff++; }); out[places[0]].champ++;
  }
  return teams.map((t, i) => {
    const o = out[i], dist = o.slot.map((c) => c / sims);
    return { rosterId: t.rosterId, expWins: o.wins / sims, playoffProb: o.playoff / sims, champProb: o.champ / sims, lotteryProb: 1 - o.playoff / sims, firstPickProb: dist[0], slotDist: dist, expSlot: dist.reduce((s, p, k) => s + p * (k + 1), 0), lotRankDist: o.lotRank.map((c) => c / sims), expMaxPf: o.maxPf / sims, expPf: o.pf / sims };
  });
}

// ---------- picks ----------
export function slotValue(round, slot, rankValue, A = DEFAULTS) { const eq = A.pickRankEquiv[round]?.[slot - 1]; return eq ? rankValue(eq) : 0; }

// Slot distribution for a pick of `yearsOut` (1 = next draft). Further-out drafts regress toward uniform.
export function pickDistribution(simTeam, yearsOut, A = DEFAULTS) {
  const w = A.futureRegression[Math.min(yearsOut, A.futureRegression.length) - 1] ?? 0.25, n = simTeam.slotDist.length;
  return simTeam.slotDist.map((p) => w * p + (1 - w) / n);
}
export function pickValue(pick, simByRoster, rankValue, lg, A = DEFAULTS) {
  const st = simByRoster.get(pick.originalRosterId);
  const yearsOut = Math.max(1, pick.season - lg.nextDraftSeason + 1);
  const dist = st ? pickDistribution(st, yearsOut, A) : new Array(lg.nTeams).fill(1 / lg.nTeams);
  const cls = A.classStrength?.[pick.season] ?? 1, disc = Math.pow(A.discount, yearsOut - 1 + (1 - lg.seasonShareLeft) * 0 + 0.5);
  let v = 0;
  dist.forEach((p, k) => { v += p * slotValue(pick.round, k + 1, rankValue, A); });
  v *= cls * disc;
  return { value: v, lo: v * A.pickRangeLow, hi: v * A.pickRangeHigh, dist, expSlot: dist.reduce((s, p, k) => s + p * (k + 1), 0), yearsOut };
}

// package-adjusted sum: best asset full weight, each further asset discounted (roster spots and lineup slots are finite)
export function packageValue(values, A = DEFAULTS) { return [...values].sort((a, b) => b - a).reduce((s, v, k) => s + v * Math.pow(A.consolidation, k), 0); }

// ---------- league state helpers ----------
// Best legal lineup for each remaining week (index 0 = this week … through two playoff weeks), given who can actually play.
export function weeklyPath(team, lg, A = DEFAULTS) {
  const n = (lg.weeksLeft || 0) + 2, memo = new Map(), weeks = [];
  const ps = team.playerIds.map((id) => lg.players.get(id)).filter(Boolean);
  for (let k = 0; k < n; k++) {
    const sig = ps.filter((p) => k < p.est.outWeeks).map((p) => p.id).join(',');
    if (!memo.has(sig)) memo.set(sig, teamLineup(team, lg, A, k).total);
    weeks.push(memo.get(sig));
  }
  return { weeks, healthy: teamLineup(team, lg, A, 'healthy').total };
}

export function teamSimInputs(lg, A = DEFAULTS, teamsOverride) {
  return (teamsOverride || lg.teams).map((t) => {
    const wk = teamWeekly(t, lg, A), st = lg.standings.get(t.rosterId) || {}, path = weeklyPath(t, lg, A);
    // week-by-week expected score: full-health simulation, shifted by who is actually available that week
    const means = path.weeks.map((x) => wk.mean + x - path.healthy), avg = means.slice(0, Math.max(1, lg.weeksLeft)).reduce((a, b) => a + b, 0) / Math.max(1, Math.min(means.length, lg.weeksLeft || 1));
    return { rosterId: t.rosterId, mean: avg, fullMean: wk.mean, means, sd: wk.sd, wins: st.wins || 0, losses: st.losses || 0, ties: st.ties || 0, pf: st.pf || 0, maxPf: st.maxPf || 0 };
  });
}
export function runForecast(lg, A = DEFAULTS, teamsOverride) {
  const inputs = teamSimInputs(lg, A, teamsOverride);
  const sim = simulateSeason(inputs, lg.schedule, A);
  return { inputs: new Map(inputs.map((x) => [x.rosterId, x])), sim: new Map(sim.map((x) => [x.rosterId, x])) };
}

export function applyTrade(lg, trade) {
  // trade = {a: rosterId, b: rosterId, aGives:{players:[],picks:[pickKey]}, bGives:{...}}
  const teams = lg.teams.map((t) => ({ ...t, playerIds: [...t.playerIds], taxi: [...(t.taxi || [])] }));
  const A_ = teams.find((t) => t.rosterId === trade.a), B_ = teams.find((t) => t.rosterId === trade.b);
  const move = (from, to, ids) => { for (const id of ids) { from.playerIds = from.playerIds.filter((x) => x !== id); from.taxi = from.taxi.filter((x) => x !== id); if (!to.playerIds.includes(id)) to.playerIds.push(id); } };
  move(A_, B_, trade.aGives.players); move(B_, A_, trade.bGives.players);
  const picks = lg.picks.map((p) => (trade.aGives.picks.includes(p.key) ? { ...p, ownerRosterId: trade.b } : trade.bGives.picks.includes(p.key) ? { ...p, ownerRosterId: trade.a } : p));
  return { teams, picks };
}

// ---------- trade evaluation ----------
export function evaluateTrade(lg, trade, A = DEFAULTS, base) {
  base = base || runForecast(lg, A);
  const after = applyTrade(lg, trade);
  const fc = runForecast(lg, A, after.teams);
  const P = (id) => lg.players.get(id);
  const pv = (key, sim) => pickValue(lg.picks.find((p) => p.key === key), sim, lg.rankValue, lg, A);
  const side = (rid, gives, gets) => {
    const tb = lg.teams.find((t) => t.rosterId === rid), ta = after.teams.find((t) => t.rosterId === rid);
    const luNowB = teamLineup(tb, lg, A, 'now'), luNowA = teamLineup(ta, lg, A, 'now');
    const luRosB = teamLineup(tb, lg, A, 'ros'), luRosA = teamLineup(ta, lg, A, 'ros');
    const dvB = teamDynastyValue(tb, lg, A), dvA = teamDynastyValue(ta, lg, A);
    const gotP = gets.players.map(P), gaveP = gives.players.map(P);
    // picks are valued with the AFTER-trade forecast when received/kept, BEFORE-trade when judging what was given at agreement time
    const gotPk = gets.picks.map((k) => ({ key: k, before: pv(k, base.sim), after: pv(k, fc.sim) }));
    const gavePk = gives.picks.map((k) => ({ key: k, before: pv(k, base.sim), after: pv(k, fc.sim) }));
    const sum = (a) => a.reduce((s, x) => s + x, 0);
    const rawGet = sum(gotP.map((p) => p.dv)) + sum(gotPk.map((x) => x.after.value));
    const rawGive = sum(gaveP.map((p) => p.dv)) + sum(gavePk.map((x) => x.after.value));
    const rawGetNaive = sum(gotP.map((p) => p.dv)) + sum(gotPk.map((x) => x.before.value));
    const rawGiveNaive = sum(gaveP.map((p) => p.dv)) + sum(gavePk.map((x) => x.before.value));
    const adjGet = packageValue([...gotP.map((p) => p.dv), ...gotPk.map((x) => x.after.value)], A);
    const adjGive = packageValue([...gaveP.map((p) => p.dv), ...gavePk.map((x) => x.after.value)], A);
    // picks this team owns after the trade (all of them reprice if the original team's outlook moved)
    const ownedAfter = after.picks.filter((p) => p.ownerRosterId === rid), ownedBefore = lg.picks.filter((p) => p.ownerRosterId === rid);
    const pkB = sum(ownedBefore.map((p) => pickValue(p, base.sim, lg.rankValue, lg, A).value)), pkA = sum(ownedAfter.map((p) => pickValue(p, fc.sim, lg.rankValue, lg, A).value));
    const wouldStart = gotP.map((p) => { const s = luRosA.starters.find((x) => x.player?.id === p.id); const sNow = luNowA.starters.find((x) => x.player?.id === p.id); return { id: p.id, name: p.name, tier: p.tier, lock: p.est.lock, starts: !!s, slot: s?.slot || null, startsNow: !!sNow }; });
    const benchB = luRosB.bench.filter((b) => b.v != null).sort((a, b) => b.v - a.v), benchA = luRosA.bench.filter((b) => b.v != null).sort((a, b) => b.v - a.v);
    const top3 = (b) => sum(b.slice(0, 3).map((x) => x.v));
    const wB = base.inputs.get(rid), wA = fc.inputs.get(rid), sB = base.sim.get(rid), sA = fc.sim.get(rid);
    // uncertainty: lineup delta if every received player hits low/high end
    const rng_ = (which) => {
      const tweak = new Map(lg.players); gotP.forEach((p) => { const e = { ...p.est }; const f = e.fppg ? (which === 'lo' ? e.lo : e.hi) / e.fppg : 1; e.lock = e.lock * f; tweak.set(p.id, { ...p, est: e }); });
      return teamLineup(ta, { ...lg, players: tweak }, A, 'ros').total - luRosB.total;
    };
    const res = {
      rosterId: rid, name: tb.name, lineupNow: { before: luNowB.total, after: luNowA.total, delta: luNowA.total - luNowB.total }, lineupRos: { before: luRosB.total, after: luRosA.total, delta: luRosA.total - luRosB.total, lo: rng_('lo'), hi: rng_('hi') },
      lineupAfter: luRosA, lineupBefore: luRosB, weekly: { before: wB, after: wA },
      dynastyContext: { before: dvB.total + pkB, after: dvA.total + pkA, delta: dvA.total + pkA - dvB.total - pkB, playersDelta: dvA.total - dvB.total, picksDelta: pkA - pkB },
      raw: { get: rawGet, give: rawGive, delta: rawGet - rawGive, getNaive: rawGetNaive, giveNaive: rawGiveNaive }, adjusted: { get: adjGet, give: adjGive, delta: adjGet - adjGive },
      uncertainty: { getLo: sum(gotP.map((p) => p.dvLo)) + sum(gotPk.map((x) => x.after.lo)), getHi: sum(gotP.map((p) => p.dvHi)) + sum(gotPk.map((x) => x.after.hi)), giveLo: sum(gaveP.map((p) => p.dvLo)) + sum(gavePk.map((x) => x.after.lo)), giveHi: sum(gaveP.map((p) => p.dvHi)) + sum(gavePk.map((x) => x.after.hi)) },
      depth: { benchTop3Before: top3(benchB), benchTop3After: top3(benchA), rosterBefore: tb.playerIds.length, rosterAfter: ta.playerIds.length }, wouldStart, forecast: { before: sB, after: sA }, flags: [],
    };
    // star-for-depth detection
    const pos_ = gaveP.concat(gotP).some((p) => p.repl != null), m_ = (p) => (pos_ ? (p.est.lock || 0) - (p.repl || 0) : p.est.lock || 0), fl = A.fpLabel || 'locked FP';
    const gaveSorted = [...gaveP].sort((a, b) => m_(b) - m_(a)), star = gaveSorted[0];
    const bestBack = Math.max(0, ...gotP.map(m_));
    const nGet = gotP.length + gotPk.length, nGive = gaveP.length + gavePk.length;
    if (star && (star.tier === 'Superstar' || star.tier === 'Star') && nGet > nGive && bestBack < (pos_ ? 0.75 : 0.9) * m_(star)) {
      const nonStart = wouldStart.filter((w) => !w.starts).length;
      const looksEven = rawGet >= 0.9 * rawGive;
      res.flags.push({ type: 'star-for-depth', severity: res.lineupRos.delta < 0 ? 'high' : 'medium', text: `Star-for-depth: ${tb.name} sends ${star.name} (${star.tier}, ${pos_ ? '+' + m_(star).toFixed(1) + ' over replacement' : star.est.lock.toFixed(1) + ' ' + fl}) for ${nGet} lesser pieces; best player back is ${pos_ ? '+' : ''}${bestBack.toFixed(1)}. ${looksEven ? `Summed value looks ${rawGet >= rawGive ? 'even or better' : 'close'} (${rawGet.toFixed(0)} vs ${rawGive.toFixed(0)}), but ` : ''}the starting lineup changes by ${res.lineupRos.delta >= 0 ? '+' : ''}${res.lineupRos.delta.toFixed(1)} FP/week${nonStart ? ` and ${nonStart} of ${gotP.length} incoming players would not start` : ''}. One lineup slot cannot be filled by two bench players.` });
    }
    const cap = lg.rosterCap; if (cap && ta.playerIds.length > cap) res.flags.push({ type: 'roster', severity: 'medium', text: `${tb.name} would hold ${ta.playerIds.length} players; roster capacity is ${cap}. Someone must be dropped.` });
    return res;
  };
  const a = side(trade.a, trade.aGives, trade.bGives), b = side(trade.b, trade.bGives, trade.aGives);
  // pick repricing table: every pick originally belonging to either team, plus picks in the deal
  const keys = new Set([...trade.aGives.picks, ...trade.bGives.picks]);
  const picks = lg.picks.filter((p) => keys.has(p.key) || p.originalRosterId === trade.a || p.originalRosterId === trade.b).map((p) => {
    const before = pickValue(p, base.sim, lg.rankValue, lg, A), aft = pickValue(p, fc.sim, lg.rankValue, lg, A);
    const newOwner = after.picks.find((x) => x.key === p.key).ownerRosterId;
    return { pick: p, inTrade: keys.has(p.key), ownerBefore: p.ownerRosterId, ownerAfter: newOwner, before, after: aft, delta: aft.value - before.value };
  });
  for (const pk of picks) if (pk.inTrade && (Math.abs(pk.delta) > 0.08 * Math.max(1, pk.before.value) || Math.abs(pk.after.expSlot - pk.before.expSlot) > 0.25)) {
    const tgt = pk.ownerAfter === trade.a ? a : b;
    tgt.flags.push({ type: 'pick-reprice', severity: pk.after.expSlot > pk.before.expSlot ? 'medium' : 'low', text: `${pk.pick.label}: this trade itself moves the pick from an expected slot of ${pk.before.expSlot.toFixed(2)} to ${pk.after.expSlot.toFixed(2)} (value ${pk.before.value.toFixed(0)} → ${pk.after.value.toFixed(0)}) because it changes the original team's outlook.` });
  }
  return { a, b, picks, base, after: fc, afterState: after };
}

// ---------- star acquisition ideas ----------
export function suggestTrades(lg, myId, A = DEFAULTS, base, opts = {}) {
  base = base || runForecast(lg, A);
  const me = lg.teams.find((t) => t.rosterId === myId);
  const myLu = teamLineup(me, lg, A, 'ros');
  const myDv = teamDynastyValue(me, lg, A).total;
  const untouch = new Set(opts.untouchable || []);
  const pkVal = new Map(lg.picks.map((p) => [p.key, pickValue(p, base.sim, lg.rankValue, lg, A)]));
  const ideas = [];
  for (const them of lg.teams) {
    if (them.rosterId === myId) continue;
    const thSim = base.sim.get(them.rosterId), contending = thSim.playoffProb >= 0.55, rebuilding = thSim.playoffProb <= 0.35;
    const thLu = teamLineup(them, lg, A, 'ros'), thDv = teamDynastyValue(them, lg, A).total;
    for (const tid of them.playerIds) {
      const T = lg.players.get(tid);
      if (!T || T.est.lock == null || !['Superstar', 'Star', 'Starter'].includes(T.tier)) continue;
      const gainAlone = teamLineup({ ...me, playerIds: [...me.playerIds, tid] }, lg, A, 'ros').total - myLu.total;
      if (gainAlone < (opts.minGain ?? 3)) continue;
      const cands = [];
      const myAssets = me.playerIds.map((id) => lg.players.get(id)).filter((p) => p && !untouch.has(p.id) && p.dv > 0.35 * T.dv && p.dv < 1.25 * T.dv);
      for (const C of myAssets) {
        const sweeteners = [null];
        lg.picks.filter((p) => p.ownerRosterId === myId).forEach((p) => sweeteners.push({ pick: p.key, v: pkVal.get(p.key).value, label: p.label }));
        me.playerIds.map((id) => lg.players.get(id)).filter((p) => p && p.id !== C.id && !untouch.has(p.id) && p.dv > 0 && p.dv < 0.5 * C.dv).forEach((p) => sweeteners.push({ player: p.id, v: p.dv, label: p.name }));
        for (const S of sweeteners) {
          const giveVals = [C.dv, ...(S ? [S.v] : [])];
          const adjGive = packageValue(giveVals, A);
          if (adjGive < 0.85 * T.dv || adjGive > 1.3 * T.dv) continue;
          if (S && C.dv >= 0.95 * T.dv) continue; // centerpiece already covers it — no sweetener needed
          const gP = [C.id, ...(S?.player ? [S.player] : [])];
          const meAfter = { ...me, playerIds: [...me.playerIds.filter((x) => !gP.includes(x)), tid] };
          const thAfter = { ...them, playerIds: [...them.playerIds.filter((x) => x !== tid), ...gP] };
          const myL = teamLineup(meAfter, lg, A, 'ros').total - myLu.total;
          if (myL <= 0.5) continue;
          const thLuA = teamLineup(thAfter, lg, A, 'ros');
          const thL = thLuA.total - thLu.total;
          const cStarts = thLuA.startIds.has(C.id);
          const myD = teamDynastyValue(meAfter, lg, A).total - myDv - (S?.pick ? S.v : 0);
          const thD = teamDynastyValue(thAfter, lg, A).total - thDv + (S?.pick ? S.v : 0);
          // plausibility: the other side needs a reason. Contenders care about the lineup now; rebuilders about dynasty value.
          const k = A.weeksPerSeason; // one FP/week over a season
          const theirScore = contending ? thL * k * 1.2 + thD * 0.5 : rebuilding ? thD + thL * k * 0.3 : thD * 0.8 + thL * k * 0.6;
          const starterLed = cStarts || C.dv >= 0.7 * T.dv;
          if (!starterLed) continue;
          const plaus = theirScore >= 0 ? 'Plausible' : theirScore > -0.12 * T.dv ? 'A stretch' : null;
          if (!plaus) continue;
          if (myD < -0.35 * T.dv) continue; // too costly in long-term value to call it an idea
          const overpay = adjGive > 1.15 * T.dv || myD < -0.15 * T.dv;
          const score = myL * 4 * A.weeksPerSeason / 4 + myD * 0.6 + Math.min(theirScore, 0.1 * T.dv) * 0.6 - (overpay ? 0.1 * T.dv : 0) - (S ? 0.02 * T.dv : 0);
          cands.push({ score, target: T, them, centerpiece: C, sweetener: S, myLineup: myL, myDynasty: myD, theirLineup: thL, theirDynasty: thD, adjGive, cStarts, plaus, overpay, contending, rebuilding, gainAlone,
            trade: { a: myId, b: them.rosterId, aGives: { players: gP, picks: S?.pick ? [S.pick] : [] }, bGives: { players: [tid], picks: [] } } });
        }
      }
      cands.sort((x, y) => y.score - x.score);
      const seen = new Set();
      for (const c of cands) { if (seen.has(c.centerpiece.id)) continue; seen.add(c.centerpiece.id); ideas.push(c); if (seen.size >= (opts.perTarget ?? 2)) break; }
    }
  }
  ideas.sort((x, y) => y.score - x.score);
  for (const i of ideas) {
    const T = i.target, C = i.centerpiece;
    i.whyMe = `${T.name} (${T.tier}, ${T.est.lock.toFixed(1)} ${A.fpLabel || 'locked FP'}) would start for you and lifts your best lineup by ${i.myLineup.toFixed(1)} FP/week after the outgoing pieces are removed. Roster-context dynasty change: ${i.myDynasty >= 0 ? '+' : ''}${i.myDynasty.toFixed(0)}.`;
    const mode = i.contending ? 'is in the playoff picture, so lineup points now matter most' : i.rebuilding ? 'is unlikely to make the playoffs, so age and long-term value matter more than this season' : 'is on the bubble';
    i.whyThem = `${i.them.name} ${mode}. ${C.name}${C.age ? ` (age ${Math.floor(C.age)})` : ''} ${i.cStarts ? 'would start for them' : 'would not start for them right away'}; their lineup moves ${i.theirLineup >= 0 ? '+' : ''}${i.theirLineup.toFixed(1)} FP/week and their roster-context dynasty value ${i.theirDynasty >= 0 ? '+' : ''}${i.theirDynasty.toFixed(0)}.${i.sweetener ? ` The sweetener (${i.sweetener.label}) closes the gap without turning the offer into a pile of depth.` : ''}`;
  }
  return ideas.slice(0, opts.limit ?? 14);
}

// Players on other rosters who would raise my starting lineup if simply added (ignores cost).
export function lineupUpgrades(lg, myId, A = DEFAULTS, limit = 12) {
  const me = lg.teams.find((t) => t.rosterId === myId), base = teamLineup(me, lg, A, 'ros').total, out = [];
  for (const t of lg.teams) if (t.rosterId !== myId) for (const id of t.playerIds) {
    const p = lg.players.get(id); if (!p || p.est.lock == null) continue;
    const g = teamLineup({ ...me, playerIds: [...me.playerIds, id] }, lg, A, 'ros').total - base;
    if (g > 1) out.push({ player: p, team: t, gain: g });
  }
  return out.sort((a, b) => b.gain - a.gain).slice(0, limit);
}

// ---------- CSV ----------
export function parseProjectionCsv(text, players) {
  const rows = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(',').map((c) => c.trim().replace(/^"|"$/g, '')));
  if (!rows.length) return { matched: {}, unmatched: [] };
  const norm = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const head = rows[0].map(norm); let ni = head.findIndex((h) => ['player', 'name', 'playername'].includes(h)), ii = head.findIndex((h) => ['playerid', 'sleeperid', 'id'].includes(h)), vi = head.findIndex((h) => ['fppg', 'projection', 'proj', 'fp', 'points'].includes(h));
  const hasHead = vi >= 0; if (!hasHead) { ni = 0; vi = 1; ii = -1; }
  const byName = new Map(); for (const p of players.values()) byName.set(norm(p.name), p.id);
  const matched = {}, unmatched = [];
  for (const r of rows.slice(hasHead ? 1 : 0)) {
    const v = parseFloat(r[vi]); if (!isFinite(v)) { unmatched.push(r.join(',')); continue; }
    const id = ii >= 0 && players.has(r[ii]) ? r[ii] : byName.get(norm(r[ni] ?? ''));
    if (id) matched[id] = v; else unmatched.push(r[ni] ?? r.join(','));
  }
  return { matched, unmatched };
}
