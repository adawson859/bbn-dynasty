// Read-only Sleeper client for football. Public GET endpoints only; shared NFL data is fetched once for all leagues.
const BASE = 'https://api.sleeper.app';
const POSQ = ['QB', 'RB', 'WR', 'TE', 'K', 'DEF'].map((p) => `position[]=${p}`).join('&');
let memo = { dir: null, dirAt: 0 };

async function get(path, f = fetch, timeoutMs = 60000) {
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), timeoutMs);
    try { const r = await f(BASE + path, { signal: ctl.signal }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return await r.json(); }
    catch (e) { if (attempt || /^HTTP 4/.test(e.message)) throw e; }
    finally { clearTimeout(t); }
  }
}
const slimDir = (all, keep) => { const o = {}; for (const id of keep) { const p = all[id]; if (p) o[id] = { full_name: p.full_name || [p.first_name, p.last_name].filter(Boolean).join(' '), birth_date: p.birth_date, age: p.age, team: p.team, fantasy_positions: p.fantasy_positions, position: p.position, injury_status: p.injury_status, injury_body_part: p.injury_body_part, injury_notes: p.injury_notes, years_exp: p.years_exp, status: p.status, news_updated: p.news_updated, depth_chart_order: p.depth_chart_order }; } return o; };
const rows = (a) => (Array.isArray(a) ? a.filter((r) => r && r.stats && r.player_id).map((r) => ({ player_id: String(r.player_id), team: r.team, player: r.player && { first_name: r.player.first_name, last_name: r.player.last_name, fantasy_positions: r.player.fantasy_positions, position: r.player.position, team: r.player.team, injury_status: r.player.injury_status, years_exp: r.player.years_exp }, stats: r.stats })) : null);

// Find a user's football leagues from their Sleeper username.
export async function discover(username, fetchImpl = fetch) {
  const state = await get('/v1/state/nfl', fetchImpl);
  const user = await get(`/v1/user/${encodeURIComponent(username.trim())}`, fetchImpl);
  if (!user?.user_id) throw new Error(`No Sleeper user named "${username}"`);
  const leagues = await get(`/v1/user/${user.user_id}/leagues/nfl/${state.league_season || state.season}`, fetchImpl);
  return { state, user: { user_id: user.user_id, display_name: user.display_name }, leagues: (leagues || []).map((l) => ({ league_id: l.league_id, name: l.name, dynasty: l.settings?.type === 2, teams: l.total_rosters })) };
}

export async function syncFootball(username, { fetchImpl = fetch, onProgress = () => {}, store = null } = {}) {
  const coverage = [], g = (p) => get(p, fetchImpl);
  const tryGet = async (label, path, { map = (x) => x, documented = true } = {}) => {
    onProgress(label);
    try { const v = map(await g(path)); coverage.push({ label, ok: true, documented, detail: Array.isArray(v) ? `${v.length} rows` : 'ok' }); return v; }
    catch (e) { coverage.push({ label, ok: false, documented, detail: String(e.message || e) }); return null; }
  };
  onProgress('Finding your leagues');
  const { state, user, leagues } = await discover(username, fetchImpl);
  const season = state.league_season || state.season, week = +(state.week || state.leg || 1);
  const q = `?season_type=regular&${POSQ}&order_by=pts_ppr`;
  const shared = { state, season: +season, week, user };
  const jobs = [
    tryGet(`Season projections ${season} (Rotowire via Sleeper)`, `/projections/nfl/${season}${q}`, { map: rows, documented: false }).then((v) => { shared.proj = v; }),
    tryGet(`Week ${week} projections`, `/projections/nfl/${season}/${week}${q}`, { map: rows, documented: false }).then((v) => { shared.weekProj = v; }),
    tryGet(`Season stats ${season}`, `/stats/nfl/${season}${q}`, { map: rows, documented: false }).then((v) => { shared.stats = v; }),
    tryGet('Trending adds (48h)', '/v1/players/nfl/trending/add?lookback_hours=48&limit=25').then((v) => { shared.trendingAdd = v; }),
    tryGet('Trending drops (48h)', '/v1/players/nfl/trending/drop?lookback_hours=48&limit=25').then((v) => { shared.trendingDrop = v; }),
  ];
  const raws = [];
  for (const L of leagues) jobs.push((async () => {
    const id = L.league_id, raw = { matchups: {}, transactions: [] };
    try {
      [raw.league, raw.rosters, raw.users, raw.tradedPicks, raw.drafts] = await Promise.all([g(`/v1/league/${id}`), g(`/v1/league/${id}/rosters`), g(`/v1/league/${id}/users`), g(`/v1/league/${id}/traded_picks`), g(`/v1/league/${id}/drafts`)]);
      const po = +(raw.league.settings?.playoff_week_start || 15);
      const wks = []; for (let w = Math.min(week, po); w < po; w++) wks.push(w); if (!wks.includes(week)) wks.push(week);
      await Promise.all([...wks.map((w) => g(`/v1/league/${id}/matchups/${w}`).then((m) => { raw.matchups[w] = (m || []).map((x) => ({ roster_id: x.roster_id, matchup_id: x.matchup_id, points: x.points, starters: x.starters })); }).catch(() => { raw.matchupsFailed = true; })),
        ...[week - 1, week].filter((w) => w > 0).map((w) => g(`/v1/league/${id}/transactions/${w}`).then((v) => raw.transactions.push(...(v || []))).catch(() => {}))]);
      raws.push(raw); coverage.push({ label: `League: ${L.name}`, ok: !raw.matchupsFailed, documented: true, detail: `${raw.rosters.length} rosters, ${raw.tradedPicks.length} traded picks, ${Object.keys(raw.matchups).length} schedule weeks` });
    } catch (e) { coverage.push({ label: `League: ${L.name}`, ok: false, documented: true, detail: String(e.message || e) }); }
  })());
  // Player directory is ~15 MB: fetch at most once a day and keep only the players we use.
  let dir = null;
  if (memo.dir && Date.now() - memo.dirAt < 864e5) dir = memo.dir;
  else if (store) { try { const c = JSON.parse(store.getItem('bbn.nfl.dir') || 'null'); if (c && Date.now() - c.at < 864e5) { dir = c.v; shared.dirCached = c.at; } } catch { /* ignore */ } }
  let full = null;
  if (!dir) jobs.push(tryGet('Player directory (age, position, injury) — large, cached for a day', '/v1/players/nfl').then((v) => { full = v; }));
  else coverage.push({ label: 'Player directory (age, position, injury)', ok: true, documented: true, detail: 'reused from cache (refreshes daily)' });
  await Promise.all(jobs);
  const keep = new Set();
  for (const r of raws) { for (const x of r.rosters || []) for (const id of x.players || []) keep.add(String(id)); for (const t of r.transactions) for (const id of [...Object.keys(t.adds || {}), ...Object.keys(t.drops || {})]) keep.add(id); }
  for (const r of shared.proj || []) if ((r.stats.pts_ppr || 0) > 15 || (r.stats.adp_dynasty_ppr || 999) < 400) keep.add(r.player_id);
  for (const r of shared.stats || []) if ((r.stats.gp || 0) > 0 && (r.stats.pts_ppr || 0) > 10) keep.add(r.player_id);
  for (const r of [...(shared.trendingAdd || []), ...(shared.trendingDrop || [])]) keep.add(String(r.player_id));
  if (full) { dir = slimDir(full, keep); memo = { dir, dirAt: Date.now() }; if (store) { try { store.setItem('bbn.nfl.dir', JSON.stringify({ at: Date.now(), v: dir })); } catch { /* quota */ } } }
  else if (dir && [...keep].some((id) => !dir[id]) && raws.some((r) => r.rosters.some((x) => (x.players || []).some((id) => !dir[String(id)])))) { memo = { dir: null, dirAt: 0 }; if (store) { try { store.removeItem('bbn.nfl.dir'); } catch { /* ignore */ } } shared.dirStale = true; }
  shared.players = dir || {}; shared.keep = [...keep]; shared.syncedAt = new Date().toISOString();
  raws.sort((a, b) => leagues.findIndex((l) => l.league_id === a.league.league_id) - leagues.findIndex((l) => l.league_id === b.league.league_id));
  return { shared, leagues: raws, coverage };
}
