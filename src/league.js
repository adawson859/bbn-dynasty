// Turns raw Sleeper payloads into the league object the model uses. Pure — no network, no DOM.
import { DEFAULTS, buildEstimates, valuePlayers, scoreGame } from './model.js';

export const BBN_LEAGUE_ID = '1346843632002428928';
// Frozen Week 6 Max PF baselines supplied by the league owner (source: commissioner tracker, as relayed by the user).
export const BBN_BASELINES = { 1: 164, 2: 232, 3: 304.5, 4: 254, 5: 249.5, 6: 251, 7: 116.5, 8: 243 };

const POS = ['PG', 'SG', 'SF', 'PF', 'C'];
const num = (x) => (typeof x === 'number' && isFinite(x) ? x : 0);

export function ageFrom(birthDate, today = new Date()) {
  if (!birthDate) return null;
  const d = new Date(birthDate); if (isNaN(d)) return null;
  return (today - d) / (365.25 * 864e5);
}

// raw: {league, rosters, users, tradedPicks, state, drafts, draftPicks, matchups:{week:[...]}, players:{id:{}}, proj:[...], statsCur:[...], statsPrev:[...], gameLogs:{week:[...]}}
// user: {overrides:{id:{v,src}}, corrections:{rosterId:{maxPf,wins,losses,ties}}, baselines:{rosterId:n}}
export function buildLeague(raw, A = DEFAULTS, user = {}, today = new Date()) {
  const L = raw.league, scoring = L.scoring_settings || {}, notes = [];
  const slots = (L.roster_positions || []).filter((s) => s !== 'BN');
  const season = +L.season, curWeek = +(raw.state?.week || L.settings?.leg || 1);
  const playoffStart = +(L.settings?.playoff_week_start || 21);
  const firstOfficial = A.firstOfficialWeek;
  const weeksLeft = Math.max(0, playoffStart - curWeek);
  const lastWeek = playoffStart + 1;
  const seasonShareLeft = Math.max(0.05, Math.min(1, (lastWeek - curWeek + 1) / Math.max(1, lastWeek - firstOfficial + 1)));

  // ---- players
  const idx = (arr) => { const m = new Map(); for (const r of arr || []) if (r?.player_id && r.stats) m.set(String(r.player_id), r); return m; };
  const proj = idx(raw.proj), cur = idx(raw.statsCur), prev = idx(raw.statsPrev);
  const teamGames = {};
  for (const r of cur.values()) { const t = r.team || r.player?.team; if (t) teamGames[t] = Math.max(teamGames[t] || 0, num(r.stats.gp)); }
  const logs = new Map();
  for (const [wkNo, wk] of Object.entries(raw.gameLogs || {})) for (const g of wk || []) {
    const s = g.stats || {}; if (!(num(s.min) > 0 || num(s.sp) > 0)) continue; // did not play
    const id = String(g.player_id); if (!logs.has(id)) logs.set(id, []);
    logs.get(id).push({ week: +wkNo, date: g.date, fp: scoreGame(s, scoring), bonus: (num(s.pts) >= 40 ? num(scoring.bonus_pt_40p) : 0) + (num(s.pts) >= 50 ? num(scoring.bonus_pt_50p) : 0) });
  }
  const rostered = new Set(); for (const r of raw.rosters || []) for (const id of r.players || []) rostered.add(String(id));
  const extra = new Set(); for (const r of [...(raw.trendingAdd || []), ...(raw.trendingDrop || [])]) extra.add(String(r.player_id)); for (const t of raw.transactions || []) for (const id of [...Object.keys(t.adds || {}), ...Object.keys(t.drops || {})]) extra.add(id);
  const ids = new Set([...rostered, ...proj.keys(), ...cur.keys(), ...extra]);
  const list = [];
  for (const id of ids) {
    const meta = raw.players?.[id] || {}, emb = proj.get(id)?.player || cur.get(id)?.player || prev.get(id)?.player || {};
    const ps = proj.get(id)?.stats, hasProj = ps && ps.pts != null, cs = cur.get(id)?.stats, pvs = prev.get(id)?.stats;
    if (!rostered.has(id) && !extra.has(id) && !hasProj && !(cs && num(cs.gp) > 0)) continue;
    const positions = (meta.fantasy_positions || emb.fantasy_positions || []).filter((p) => POS.includes(p));
    const name = meta.full_name || [meta.first_name || emb.first_name, meta.last_name || emb.last_name].filter(Boolean).join(' ') || `Player ${id}`;
    const g = logs.get(id) || [], ov = user.overrides?.[id];
    list.push({
      id, name, positions, nbaTeam: meta.team || emb.team || null, age: ageFrom(meta.birth_date, today) ?? (meta.age ?? null), ageBasis: meta.birth_date ? 'birth date' : meta.age != null ? 'Sleeper age field' : 'unknown',
      yearsExp: meta.years_exp ?? emb.years_exp ?? null, injury: meta.injury_status ?? emb.injury_status ?? null, injuryNote: [meta.injury_body_part, meta.injury_notes].filter(Boolean).join(' — ') || null,
      proj: hasProj ? ps : null, cur: cs && num(cs.gp) > 0 ? cs : null, prev: pvs && num(pvs.gp) > 0 ? pvs : null,
      games: g.map((x) => x.fp), weekGames: g.filter((x) => x.week === curWeek).sort((a, b) => String(a.date).localeCompare(String(b.date))), newsUpdated: meta.news_updated || null, injuryStart: meta.injury_start_date || null, sleeperStatus: meta.status || null, bonusPerGame: g.length ? g.reduce((s, x) => s + x.bonus, 0) / g.length : 0, teamGames: teamGames[meta.team || emb.team] || 0,
      outOverride: user.injury?.[id] ?? null, override: ov?.v ?? null, overrideSource: ov?.src ?? null, adpDynasty: ps?.adp_dynasty && ps.adp_dynasty < 900 ? ps.adp_dynasty : null,
    });
  }
  const players = buildEstimates(list, scoring, A);

  // ---- teams
  const users = new Map((raw.users || []).map((u) => [u.user_id, u]));
  const teams = (raw.rosters || []).map((r) => { const u = users.get(r.owner_id) || {}; return { rosterId: r.roster_id, ownerId: r.owner_id, manager: u.display_name || `Roster ${r.roster_id}`, name: u.metadata?.team_name || u.display_name || `Roster ${r.roster_id}`, playerIds: (r.players || []).map(String), taxi: (r.taxi || []).map(String), reserve: (r.reserve || []).map(String), sleeper: r.settings || {} }; }).sort((a, b) => a.rosterId - b.rosterId);

  // ---- rookie draft slots (prospect floor) and next draft season
  const draft = (raw.drafts || []).find((d) => String(d.season) === String(season));
  const nextDraftSeason = !draft || draft.status === 'complete' ? season + 1 : season;
  const rookieSlots = {};
  if (draft?.status === 'complete') for (const p of raw.draftPicks || []) if (p.player_id) rookieSlots[String(p.player_id)] = { round: p.round, slot: p.draft_slot };

  const ctx = { weeksLeft, seasonShareLeft, rosteredIds: rostered };
  const { repl, rankValue } = valuePlayers(players, ctx, A, rookieSlots);

  // ---- official standings: only completed weeks >= firstOfficialWeek count
  const standings = new Map(teams.map((t) => [t.rosterId, { wins: 0, losses: 0, ties: 0, pf: 0, weeks: 0 }]));
  const schedule = [];
  for (let w = 1; w < playoffStart; w++) {
    const m = raw.matchups?.[w]; if (!m || !m.length) continue;
    const pairs = new Map(); for (const x of m) { if (x.matchup_id == null) continue; if (!pairs.has(x.matchup_id)) pairs.set(x.matchup_id, []); pairs.get(x.matchup_id).push(x); }
    const full = [...pairs.values()].filter((p) => p.length === 2);
    if (w >= curWeek) { schedule.push(full.map((p) => [p[0].roster_id, p[1].roster_id])); continue; }
    if (w < firstOfficial) continue;
    for (const [x, y] of full) {
      const sx = standings.get(x.roster_id), sy = standings.get(y.roster_id); if (!sx || !sy) continue;
      sx.pf += num(x.points); sy.pf += num(y.points); sx.weeks++; sy.weeks++;
      if (x.points > y.points) { sx.wins++; sy.losses++; } else if (y.points > x.points) { sy.wins++; sx.losses++; } else { sx.ties++; sy.ties++; }
    }
  }
  if (!schedule.length && weeksLeft > 0) notes.push('Remaining schedule could not be read from Sleeper matchups; season simulation uses no future games.');
  // ---- Official Max PF: commissioner correction > provisional proxy (Sleeper Max PF minus frozen baseline)
  const baselines = user.baselines || (String(L.league_id) === BBN_LEAGUE_ID ? BBN_BASELINES : {});
  for (const t of teams) {
    const st = standings.get(t.rosterId), corr = user.corrections?.[t.rosterId] || {};
    const sleeperPpts = num(t.sleeper.ppts) + num(t.sleeper.ppts_decimal) / 100, base = baselines[t.rosterId];
    st.sleeperMaxPf = sleeperPpts; st.baseline = base ?? null;
    if (corr.maxPf != null && corr.maxPf !== '') { st.maxPf = +corr.maxPf; st.maxPfBasis = 'official'; st.maxPfNote = 'Commissioner value (entered by you)'; }
    else if (base == null) { st.maxPf = sleeperPpts; st.maxPfBasis = 'proxy'; st.maxPfNote = 'Provisional: raw Sleeper Max PF (no Week 6 baseline on file for this league)'; }
    else if (sleeperPpts + 1e-9 < base) { st.maxPf = 0; st.maxPfBasis = 'unreliable'; st.maxPfNote = `Sleeper reports Max PF ${sleeperPpts}, below the frozen Week 6 baseline ${base}. Cannot derive a proxy — treated as 0 until the commissioner value is entered.`; }
    else { st.maxPf = sleeperPpts - base; st.maxPfBasis = 'proxy'; st.maxPfNote = `Provisional proxy: Sleeper Max PF ${sleeperPpts} − Week 6 baseline ${base}`; }
    for (const k of ['wins', 'losses', 'ties']) if (corr[k] != null && corr[k] !== '') { st[k] = +corr[k]; st.recordBasis = 'official'; }
    st.recordBasis = st.recordBasis || 'computed';
  }

  // ---- picks: original team tracked separately from current owner
  const rounds = +(L.settings?.draft_rounds || 3), picks = [];
  const tp = new Map((raw.tradedPicks || []).map((p) => [`${p.season}-${p.round}-${p.roster_id}`, p.owner_id]));
  const tname = new Map(teams.map((t) => [t.rosterId, t.name]));
  for (let s = nextDraftSeason; s < nextDraftSeason + 3; s++) for (let r = 1; r <= rounds; r++) for (const t of teams) {
    const key = `${s}-${r}-${t.rosterId}`, owner = tp.get(key) ?? t.rosterId;
    picks.push({ key, season: s, round: r, originalRosterId: t.rosterId, ownerRosterId: owner, traded: owner !== t.rosterId, label: `${s} R${r} (${tname.get(t.rosterId)}'s)` });
  }
  const rosterCap = (L.roster_positions || []).length + num(L.settings?.reserve_slots) + num(L.settings?.taxi_slots);
  const ownerOf = new Map(); for (const t of teams) for (const id of t.playerIds) ownerOf.set(id, t.rosterId);
  return { ownerOf, raw, leagueId: String(L.league_id), name: L.name, season, curWeek, playoffStart, firstOfficial, weeksLeft, seasonShareLeft, slots, scoring, players, teams, standings, schedule, picks, repl, rankValue, nextDraftSeason, nTeams: teams.length, rosterCap, rookieSlots, settings: L.settings || {}, notes, playoffTeams: +(L.settings?.playoff_teams || 4) };
}
