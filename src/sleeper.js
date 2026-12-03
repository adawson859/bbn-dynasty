// Read-only Sleeper client. Public endpoints only, GET only. No login, no writes, nothing is ever sent to the league.
const BASE = 'https://api.sleeper.app';
const POSQ = 'position[]=PG&position[]=SG&position[]=SF&position[]=PF&position[]=C';

async function get(path, timeoutMs = 45000, f = fetch) {
  try { return await getOnce(path, timeoutMs, f); }
  catch (e) { if (/^HTTP 4/.test(e.message)) throw e; return getOnce(path, timeoutMs, f); } // one retry on network hiccups
}
async function getOnce(path, timeoutMs, f) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await f(BASE + path, { signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}

let dirCache = null;
const KEEP = ['pts', 'reb', 'ast', 'stl', 'blk', 'to', 'tpm', 'dd', 'td', 'tf', 'ff', 'gp', 'min', 'sp', 'adp_dynasty'];
const slim = (rows) => (Array.isArray(rows) ? rows.filter((r) => r && r.stats && Object.keys(r.stats).length).map((r) => ({ player_id: r.player_id, team: r.team, date: r.date, company: r.company, player: r.player && { first_name: r.player.first_name, last_name: r.player.last_name, fantasy_positions: r.player.fantasy_positions, team: r.player.team, injury_status: r.player.injury_status, years_exp: r.player.years_exp }, stats: Object.fromEntries(KEEP.filter((k) => r.stats[k] != null).map((k) => [k, r.stats[k]])) })) : null);
const slimPlayers = (all, keep) => { const o = {}; for (const id of keep) { const p = all[id]; if (p) o[id] = { full_name: p.full_name, first_name: p.first_name, last_name: p.last_name, birth_date: p.birth_date, age: p.age, team: p.team, fantasy_positions: p.fantasy_positions, injury_status: p.injury_status, injury_body_part: p.injury_body_part, injury_notes: p.injury_notes, years_exp: p.years_exp, status: p.status, news_updated: p.news_updated, injury_start_date: p.injury_start_date }; } return o; };

// Returns {raw, coverage}. Every source is attempted independently; a failure is recorded, never papered over.
export async function syncLeague(leagueId, { logWeeks = 4, onProgress = () => {}, fetchImpl = fetch } = {}) {
  const coverage = [], raw = { gameLogs: {}, matchups: {} };
  const g = (p, ms) => get(p, ms, fetchImpl);
  const tryGet = async (label, path, { required = false, map = (x) => x, documented = true } = {}) => {
    onProgress(label);
    try { const v = map(await g(path)); coverage.push({ label, ok: true, documented, detail: Array.isArray(v) ? `${v.length} rows` : v && typeof v === 'object' ? `${Object.keys(v).length} entries` : 'ok' }); return v; }
    catch (e) { coverage.push({ label, ok: false, documented, detail: String(e.message || e) }); if (required) throw new Error(`${label}: ${e.message || e}`); return null; }
  };
  raw.league = await tryGet('League settings', `/v1/league/${leagueId}`, { required: true });
  if (!raw.league || raw.league.sport !== 'nba') throw new Error('That league ID is not an NBA league on Sleeper.');
  const season = raw.league.season;
  [raw.rosters, raw.users, raw.tradedPicks, raw.state, raw.drafts] = await Promise.all([
    tryGet('Rosters', `/v1/league/${leagueId}/rosters`, { required: true }), tryGet('Managers', `/v1/league/${leagueId}/users`), tryGet('Traded picks', `/v1/league/${leagueId}/traded_picks`), tryGet('NBA state (current week)', '/v1/state/nba'), tryGet('Drafts', `/v1/league/${leagueId}/drafts`),
  ]);
  const curWeek = +(raw.state?.week || raw.league.settings?.leg || 1), po = +(raw.league.settings?.playoff_week_start || 21);
  const draft = (raw.drafts || []).find((d) => String(d.season) === String(season));
  const jobs = [];
  if (draft) jobs.push(tryGet('Rookie draft results', `/v1/draft/${draft.draft_id}/picks`).then((v) => { raw.draftPicks = v; }));
  // matchups: completed weeks for the record, future weeks for the schedule
  jobs.push((async () => {
    onProgress('Matchups'); let ok = 0, fail = 0;
    await Promise.all(Array.from({ length: po - 1 }, (_, i) => i + 1).map(async (w) => { try { const m = await g(`/v1/league/${leagueId}/matchups/${w}`); raw.matchups[w] = (m || []).map((x) => ({ roster_id: x.roster_id, matchup_id: x.matchup_id, points: x.points, ...(w === curWeek ? { starters: x.starters, starters_points: x.starters_points, players_points: x.players_points } : {}) })); ok++; } catch { fail++; } }));
    coverage.push({ label: 'Matchups (results + schedule)', ok: fail === 0, documented: true, detail: `${ok} of ${po - 1} weeks loaded` });
  })());
  const q = `?season_type=regular&${POSQ}&order_by=pts`;
  jobs.push(tryGet(`Season projections ${season} (Rotowire via Sleeper)`, `/projections/nba/${season}${q}`, { map: slim, documented: false }).then((v) => { raw.proj = v; }));
  jobs.push(tryGet(`Season stats ${season}`, `/stats/nba/${season}${q}`, { map: slim, documented: false }).then((v) => { raw.statsCur = v; }));
  jobs.push(tryGet(`Season stats ${season - 1}`, `/stats/nba/${season - 1}${q}`, { map: slim, documented: false }).then((v) => { raw.statsPrev = v; }));
  for (let w = Math.max(1, curWeek - logWeeks + 1); w <= curWeek && logWeeks > 0; w++) jobs.push(tryGet(`Game logs week ${w}`, `/stats/nba/${season}/${w}${q}`, { map: slim, documented: false }).then((v) => { if (v) raw.gameLogs[w] = v; }));
  // league activity + trending (documented endpoints). Pending trade offers are private and never visible here.
  raw.transactions = [];
  for (let w = Math.max(1, curWeek - 2); w <= curWeek; w++) jobs.push(g(`/v1/league/${leagueId}/transactions/${w}`).then((v) => { raw.transactions.push(...(v || [])); }).catch(() => { raw.txFailed = true; }));
  jobs.push(tryGet('Trending adds (48h)', '/v1/players/nba/trending/add?lookback_hours=48&limit=25').then((v) => { raw.trendingAdd = v; }));
  jobs.push(tryGet('Trending drops (48h)', '/v1/players/nba/trending/drop?lookback_hours=48&limit=25').then((v) => { raw.trendingDrop = v; }));
  let allPlayers = null;
  // The directory is ~2.5 MB and Sleeper asks clients not to hammer it: reuse it for 30 minutes between live refreshes.
  if (dirCache && Date.now() - dirCache.at < 18e5) { allPlayers = dirCache.v; coverage.push({ label: 'Player directory (age, position, injury)', ok: true, documented: true, detail: `reused from ${Math.round((Date.now() - dirCache.at) / 60000)} min ago` }); }
  else jobs.push(tryGet('Player directory (age, position, injury)', '/v1/players/nba').then((v) => { allPlayers = v; if (v) dirCache = { v, at: Date.now() }; }));
  await Promise.all(jobs);
  const keep = new Set(); for (const r of raw.rosters || []) for (const id of r.players || []) keep.add(String(id));
  for (const arr of [raw.proj, raw.statsCur, raw.trendingAdd, raw.trendingDrop]) for (const r of arr || []) keep.add(String(r.player_id));
  for (const t of raw.transactions) for (const id of [...Object.keys(t.adds || {}), ...Object.keys(t.drops || {})]) keep.add(id);
  coverage.push({ label: 'League transactions (completed only)', ok: !raw.txFailed, documented: true, detail: `${raw.transactions.length} in the last 3 weeks` });
  raw.players = allPlayers ? slimPlayers(allPlayers, keep) : {};
  raw.syncedAt = new Date().toISOString();
  return { raw, coverage };
}
