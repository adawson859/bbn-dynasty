import { runForecast, teamLineup, pickValue, evaluateTrade, suggestTrades, lineupUpgrades, optimizeLineup, weeklyPath } from '../../src/model.js';
import { buildFootballLeague, FOOTBALL_DEFAULTS, parseRankCsv } from './league.js';
import { syncFootball } from './data.js';

const $ = (s) => document.querySelector(s);
const LS = 'bbn.football.v1';
const load = () => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } };
const saved = load();
const S = { username: saved.username || 'adawson859', cur: saved.cur || null, auto: saved.auto ?? true, A: { ...FOOTBALL_DEFAULTS, ...(saved.A || {}) }, user: { overrides: {}, injury: {}, dlf: {}, draftOrder: {}, myId: {}, ...(saved.user || {}) },
  data: null, coverage: [], L: [], tab: 'overview', status: '', error: '', syncing: false, pl: { q: '', filter: 'mine', pos: 'all', sort: 'dv', dir: -1 }, trade: { a: null, b: null, aGives: { players: [], picks: [] }, bGives: { players: [], picks: [] }, result: null, incoming: false }, ideas: null };
const diffA = () => Object.fromEntries(Object.entries(S.A).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(FOOTBALL_DEFAULTS[k])));
const persist = () => { try { localStorage.setItem(LS, JSON.stringify({ username: S.username, cur: S.cur, auto: S.auto, A: diffA(), user: S.user })); } catch { /* storage unavailable */ } };

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = (x) => (x == null || !isFinite(x) ? '—' : x.toFixed(1));
const f0 = (x) => (x == null || !isFinite(x) ? '—' : Math.round(x).toLocaleString());
const pct = (x) => (x == null ? '—' : Math.round(x * 100) + '%');
const sgn = (x, d = 1) => (x == null || !isFinite(x) ? '—' : (x > 0 ? '+' : '') + x.toFixed(d));
const cls = (x) => (x > 0.05 ? 'pos' : x < -0.05 ? 'neg' : '');
const C = () => S.L.find((x) => x.lg.leagueId === S.cur) || S.L[0];
const LG = () => C().lg, FC = () => C().fc, ME = () => C().myId;
const P = (id) => LG().players.get(id);
const T = (rid) => LG().teams.find((t) => t.rosterId === rid);
const tag = (text, kind = '') => `<span class="tag ${kind}">${esc(text)}</span>`;
const injTag = (p) => (p.injury ? tag(p.injury, /out|ir|pup|sus/i.test(p.injury) ? 'bad' : 'warn') : '');
const face = (p) => `<span class="face"><i>${esc(p.pos === 'DEF' ? p.nflTeam || 'D' : p.name.split(' ').map((w) => w[0]).slice(0, 2).join(''))}</i>${p.pos === 'DEF' ? '' : `<img alt="" loading="lazy" src="https://sleepercdn.com/content/nfl/players/thumb/${encodeURIComponent(p.id)}.jpg" onerror="this.remove()">`}</span>`;
const pname = (p) => `<b>${esc(p.name)}</b> <span class="mut">${esc(p.pos)}${p.posRank ? p.posRank : ''}${p.nflTeam ? ' · ' + esc(p.nflTeam) : ''}</span> ${injTag(p)}`;
const pface = (p) => `<span class="pf">${face(p)}<span>${pname(p)}</span></span>`;
const ago = (ms) => { if (!ms) return ''; const h = (Date.now() - ms) / 36e5; return h < 1 ? 'just now' : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`; };
const distBars = (before, after) => { const mx = Math.max(...before, ...(after || [0]), 0.01); return `<div class="dist">${before.map((b, i) => `<div class="dcol" title="Pick ${i + 1}: ${pct(b)}${after ? ' → ' + pct(after[i]) : ''}"><div class="dbars"><i class="b0" style="height:${(b / mx) * 100}%"></i>${after ? `<i class="b1" style="height:${(after[i] / mx) * 100}%"></i>` : ''}</div><span>${i + 1}</span></div>`).join('')}</div>`; };
const phi = (z) => { const t = 1 / (1 + 0.2316419 * Math.abs(z)), d = 0.3989423 * Math.exp((-z * z) / 2), p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274)))); return z > 0 ? 1 - p : p; };
const rec = (s) => `${s.wins}-${s.losses}${s.ties ? '-' + s.ties : ''}`;

// This week's best legal lineup from Rotowire weekly projections (byes and inactive players have no projection and cannot start).
const canPlay = (p) => p.est.fpWeek != null && p.est.fpWeek > 0 && !/^(out|ir|pup|sus)$/i.test(p.injury || '') && !(p.est.outWeeks > 0 && p.outOverride != null);
function weekLineup(lg, team, extraIds = []) {
  const ps = [...team.playerIds.filter((id) => !team.taxi.includes(id)), ...extraIds].map((id) => lg.players.get(id)).filter(Boolean).map((p) => ({ id: p.id, name: p.name, positions: p.positions, v: canPlay(p) ? p.est.fpWeek : null, ref: p }));
  return optimizeLineup(ps, lg.slots);
}
const setTotal = (lg, team) => team.setStarters.reduce((s, id) => s + (lg.players.get(id) && canPlay(lg.players.get(id)) ? lg.players.get(id).est.fpWeek : 0), 0);

function recompute() {
  if (!S.data) return;
  S.L = S.data.leagues.map((raw) => {
    const lg = buildFootballLeague(S.data.shared, raw, S.user, S.A);
    const byPos = {}; for (const p of [...lg.players.values()].filter((x) => x.est.fppg != null).sort((a, b) => b.est.fppg - a.est.fppg)) { byPos[p.pos] = (byPos[p.pos] || 0) + 1; p.posRank = byPos[p.pos]; }
    const mine = S.user.myId[lg.leagueId];
    const myId = lg.teams.some((t) => t.rosterId === mine) ? mine : lg.myId ?? lg.teams[0]?.rosterId;
    return { lg, fc: runForecast(lg, lg.A), myId };
  });
  if (!S.L.some((x) => x.lg.leagueId === S.cur)) S.cur = S.L[0]?.lg.leagueId || null;
  resetTrade();
}
function resetTrade() { S.ideas = null; if (!S.L.length) return; const lg = LG(); S.trade = { a: ME(), b: lg.teams.find((t) => t.rosterId !== ME())?.rosterId, aGives: { players: [], picks: [] }, bGives: { players: [], picks: [] }, result: null, incoming: false }; }

async function sync(quiet = false) {
  if (S.syncing) return; S.syncing = true;
  if (!quiet) { S.error = ''; S.status = 'Connecting to Sleeper…'; render(); }
  try {
    const d = await syncFootball(S.username, { store: localStorage, onProgress: (l) => { S.status = `Loading: ${l}`; const el = $('#status'); if (el) el.textContent = S.status; } });
    if (!d.leagues.length) throw new Error('no football leagues found for that username this season');
    const keep = quiet ? { ...S.trade } : null;
    S.data = d; S.coverage = d.coverage; S.status = ''; recompute(); persist();
    if (keep?.result) { S.trade = keep; S.trade.result = evaluateTrade(LG(), S.trade, LG().A, FC()); }
  } catch (e) { if (quiet) { S.syncing = false; return; } S.error = `Sync failed — ${e.message}. Nothing was changed; check the username and your connection, then try again.`; S.status = ''; }
  S.syncing = false;
  if (quiet && document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  render();
}
setInterval(() => { if (S.auto && S.data && !document.hidden) sync(true); }, 600000);
document.addEventListener('visibilitychange', () => { if (S.auto && S.data && !document.hidden && Date.now() - new Date(S.data.shared.syncedAt) > 600000) sync(true); });

const TABS = [['overview', 'All Leagues'], ['dash', 'Dashboard'], ['week', 'This Week'], ['players', 'Players'], ['trade', 'Trade Studio'], ['picks', 'Picks'], ['ideas', 'Trade Ideas'], ['news', 'News'], ['model', 'Model & Data']];
const VIEW = {};

function render() {
  const has = S.L.length > 0, lg = has ? LG() : null, failed = S.coverage.filter((c) => !c.ok);
  $('#app').innerHTML = `
  <header><div class="brand"><span class="crest fb">🏈</span><div><h1>${esc(has && S.tab !== 'overview' ? lg.name : 'Dynasty Football')} <small>Front Office</small></h1><div class="mut">${has ? `${S.tab === 'overview' ? `${S.L.length} leagues` : esc(T(ME())?.name || '')} · Season ${lg.season} · Week ${lg.curWeek} · synced ${new Date(S.data.shared.syncedAt).toLocaleTimeString()} · read-only ${S.auto ? '<span class="livedot"></span>live' : ''}` : 'Not synced yet'}</div></div></div>
    <div class="conn"><label>Sleeper username <input id="uname" value="${esc(S.username)}" autocapitalize="off" autocomplete="off"></label>
    ${has && S.tab !== 'overview' ? `<label>My team <select id="me">${lg.teams.map((t) => `<option value="${t.rosterId}" ${t.rosterId === ME() ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>` : ''}
    <button id="sync" class="primary">${has ? 'Re-sync' : 'Connect'}</button>
    <label class="live"><span><input type="checkbox" id="auto" ${S.auto ? 'checked' : ''}> Live refresh</span></label>
    ${has && S.tab !== 'overview' ? `<a class="btn" target="_blank" rel="noopener" href="https://sleeper.com/leagues/${encodeURIComponent(lg.leagueId)}/team">Set lineup in Sleeper ↗</a>` : ''}<a class="btn" href="../">Basketball ↗</a></div></header>
  ${S.status ? `<div class="banner" id="status">${esc(S.status)}</div>` : ''}${S.error ? `<div class="banner bad">${esc(S.error)}</div>` : ''}
  ${failed.length ? `<div class="banner warn"><b>Partial data:</b> ${failed.map((c) => esc(c.label)).join(', ')} could not be loaded. Affected estimates are marked or left blank — see Model &amp; Data.</div>` : ''}
  ${has ? `<div class="lgs">${S.L.map((x) => `<button data-lg="${x.lg.leagueId}" class="${S.tab !== 'overview' && x.lg.leagueId === S.cur ? 'on' : ''}">${esc(x.lg.name)}</button>`).join('')}</div>
  <nav>${TABS.map(([k, l]) => `<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</nav><main>${VIEW[S.tab]()}</main>` : S.status ? '' : '<main><div class="card"><p>Enter your Sleeper username and press Connect. Only Sleeper’s public read-only API is used — no login, and nothing is ever changed in your leagues.</p></div></main>'}
  <footer>Estimates, not prices. This tool reads public Sleeper data only and cannot make roster moves or trades.</footer>`;
}

// ---------- all leagues ----------
VIEW.overview = () => {
  const rows = S.L.map((x) => { const lg = x.lg, me = lg.teams.find((t) => t.rosterId === x.myId), st = lg.standings.get(x.myId), sim = x.fc.sim.get(x.myId), wl = weekLineup(lg, me), set = new Set(me.setStarters); const changes = wl.starters.filter((s) => s.player && !set.has(s.player.id)).length; const seed = [...lg.teams].sort((a, b) => { const p = lg.standings.get(a.rosterId), q = lg.standings.get(b.rosterId); return q.wins - p.wins || q.pf - p.pf; }).findIndex((t) => t.rosterId === x.myId) + 1; return { x, lg, me, st, sim, wl, changes, seed, gain: wl.total - setTotal(lg, me) }; });
  const own = new Map();
  for (const r of rows) for (const id of r.me.playerIds) { const p = r.lg.players.get(id); if (!p || p.pos === 'K' || p.pos === 'DEF') continue; if (!own.has(id)) own.set(id, { p, in: [] }); own.get(id).in.push(r.lg.name); }
  const multi = [...own.values()].filter((o) => o.in.length > 1).sort((a, b) => b.in.length - a.in.length || b.p.dv - a.p.dv);
  return `<section class="card"><h2>Your leagues at a glance</h2><p class="mut">Tap a league to open its front office. Playoff odds come from ${S.A.sims.toLocaleString()} simulated finishes of the real remaining schedule.</p>
  <div class="tw"><table><thead><tr><th>League</th><th>Your team</th><th class="n">Record</th><th class="n">Seed now</th><th class="n">Playoffs</th><th class="n">Title</th><th class="n">This week (best lineup)</th><th>Lineup check</th><th class="n">Own 1st: exp. slot</th></tr></thead><tbody>
  ${rows.map((r) => `<tr><td><button class="link" data-lg="${r.lg.leagueId}"><b>${esc(r.lg.name)}</b></button><div class="mut sm">${r.lg.nTeams} teams · ${r.lg.playoffTeams} make playoffs · playoffs wk ${r.lg.playoffStart}</div></td><td>${esc(r.me.name)}</td><td class="n">${rec(r.st)}</td><td class="n">${r.seed} / ${r.lg.nTeams}</td><td class="n"><b>${pct(r.sim.playoffProb)}</b></td><td class="n">${pct(r.sim.champProb)}</td><td class="n">${f1(r.wl.total)}</td><td>${r.changes && r.gain > 0.3 ? `<span class="neg">${r.changes} change${r.changes > 1 ? 's' : ''} suggested</span> <span class="mut">(+${f1(r.gain)})</span>` : '<span class="pos">Lineup looks set</span>'}</td><td class="n">${r.sim.expSlot.toFixed(1)}</td></tr>`).join('')}</tbody></table></div></section>
  <section class="card"><h2>Players you hold in more than one league</h2><p class="mut">Shared exposure: one injury or bad week hits every league listed. Not a reason to sell on its own — just know where your risk is concentrated.</p>
  <div class="tw"><table><thead><tr><th>Player</th><th class="n">Age</th><th class="n">PPG</th><th>Status</th><th>Leagues</th></tr></thead><tbody>${multi.map((o) => `<tr><td>${pface(o.p)}</td><td class="n">${o.p.age ? o.p.age.toFixed(0) : '—'}</td><td class="n">${f1(o.p.est.fppg)}</td><td class="sm">${esc(o.p.est.injLabel)}</td><td>${o.in.map((n) => tag(n)).join(' ')}</td></tr>`).join('') || '<tr><td colspan="5" class="mut">No overlap between your rosters.</td></tr>'}</tbody></table></div></section>`;
};

// ---------- dashboard ----------
function picksTable(picks, sim) {
  if (!picks.length) return '<p class="mut">None.</p>';
  const lg = LG();
  return `<div class="tw"><table><thead><tr><th>Pick</th><th>Original team</th><th>Owner</th><th class="n">Exp slot</th><th>Slot odds</th><th class="n">Value (range)</th></tr></thead><tbody>${picks.map((p) => { const v = pickValue(p, sim, lg.rankValue, lg, lg.A); return `<tr><td><b>${p.season} R${p.round}</b></td><td>${esc(T(p.originalRosterId)?.name)}</td><td>${esc(T(p.ownerRosterId)?.name)} ${p.traded ? tag('traded') : ''}</td><td class="n">${v.expSlot.toFixed(1)}</td><td>${distBars(v.dist)}</td><td class="n">${f0(v.value)} <span class="mut">(${f0(v.lo)}–${f0(v.hi)})</span></td></tr>`; }).join('')}</tbody></table></div>`;
}
VIEW.dash = () => {
  const lg = LG(), A = lg.A, fc = FC(), me = T(ME()), sim = fc.sim.get(ME()), inp = fc.inputs.get(ME()), st = lg.standings.get(ME());
  const luR = teamLineup(me, lg, A, 'ros');
  const all = lg.teams.map((t) => ({ t, lu: teamLineup(t, lg, A, 'ros') }));
  const strengths = lg.slots.map((slot, i) => { const vals = all.map((x) => x.lu.starters[i].player?.v || 0); const mine = all.find((x) => x.t.rosterId === ME()).lu.starters[i]; return { slot, mine, rank: vals.filter((v) => v > (mine.player?.v || 0) + 1e-9).length + 1, avg: vals.reduce((a, b) => a + b, 0) / vals.length }; });
  const rows = [...lg.teams].sort((a, b) => { const x = lg.standings.get(a.rosterId), y = lg.standings.get(b.rosterId); return y.wins - x.wins || y.pf - x.pf; });
  const ups = lineupUpgrades(lg, ME(), A, 8);
  const core = (t) => t.playerIds.map((id) => lg.players.get(id)).filter((p) => p && p.dv > 0);
  const posRows = ['QB', 'RB', 'WR', 'TE'].map((pos) => { const mine = core(me).filter((p) => p.pos === pos), dv = mine.reduce((s, p) => s + p.dv, 0), lgDv = lg.teams.map((t) => core(t).filter((p) => p.pos === pos).reduce((s, p) => s + p.dv, 0)); const age = dv ? mine.reduce((s, p) => s + (p.age || 26) * p.dv, 0) / dv : null; return { pos, n: me.playerIds.map(P).filter((p) => p?.pos === pos).length, dv, rank: lgDv.filter((v) => v > dv + 1e-9).length + 1, age, best: mine.sort((a, b) => b.dv - a.dv).slice(0, 3) }; });
  const totDv = (t) => core(t).reduce((s, p) => s + p.dv, 0), dvRank = lg.teams.filter((t) => totDv(t) > totDv(me) + 1e-9).length + 1, luRank = all.filter((x) => x.lu.total > luR.total + 1e-9).length + 1;
  const window_ = luRank <= lg.nTeams / 3 ? (dvRank <= lg.nTeams / 2 ? ['Contender with staying power', 'ok', 'Top-third lineup now and a strong asset base. Consolidating depth into starters is the usual move.'] : ['Win-now, aging or thin', 'warn', 'The lineup is strong today but the long-term asset base ranks lower. Push now, and watch for chances to turn older players into picks after the season.']) : dvRank <= lg.nTeams / 3 ? ['Rising — assets ahead of results', 'ok', 'Long-term value is ahead of this year’s lineup. Patience, or package youth for an established starter if a playoff spot is in reach.'] : luRank > (2 * lg.nTeams) / 3 ? ['Rebuild', 'bad', 'Bottom-third lineup. Older producers are worth more to contenders than to you; picks and young players fit your timeline.'] : ['Middle of the pack', '', 'Neither clearly contending nor rebuilding — the hardest spot in dynasty. Decide a direction before the offseason.'];
  return `
  <div class="kpis">
    <div class="kpi"><span>Record</span><b>${rec(st)}</b><small>${f0(st.pf)} points for · from Sleeper</small></div>
    <div class="kpi"><span>Playoff probability</span><b>${pct(sim.playoffProb)}</b><small>${f1(sim.expWins)} expected wins · ${lg.playoffTeams} of ${lg.nTeams} qualify</small></div>
    <div class="kpi"><span>Title odds</span><b>${pct(sim.champProb)}</b><small>lineup ${f0(inp.mean)} ± ${f0(inp.sd)} a week</small></div>
    <div class="kpi"><span>Own 1st: expected slot</span><b>${sim.expSlot.toFixed(1)}</b><small>${pct(sim.firstPickProb)} chance at 1.01 · order ${A.lotteryMode === 'reverse-maxpf' ? 'by reverse Max PF' : 'by reverse standings'} (assumed)</small></div>
  </div>
  <div class="verdict ${window_[1]}"><b>Team window: ${window_[0]}.</b> ${window_[2]} <span class="mut">Lineup strength ranks ${luRank} of ${lg.nTeams}; total dynasty value ranks ${dvRank} of ${lg.nTeams}. A model read, not a verdict.</span></div>
  <div class="grid2">
  <section class="card"><h2>Roster by position</h2><p class="mut">Dynasty value (DV) held at each position against the rest of the league, with the value-weighted age of that group. Running backs age fastest; quarterbacks slowest.</p>
    <div class="tw"><table><thead><tr><th>Pos</th><th class="n">Players</th><th class="n">DV</th><th class="n">League rank</th><th class="n">Core age</th><th>Top assets</th></tr></thead><tbody>
    ${posRows.map((r) => `<tr><td><b>${r.pos}</b></td><td class="n">${r.n}</td><td class="n">${f0(r.dv)}</td><td class="n ${r.rank <= lg.nTeams / 3 ? 'pos' : r.rank > (2 * lg.nTeams) / 3 ? 'neg' : ''}">${r.rank} / ${lg.nTeams}</td><td class="n">${r.age ? r.age.toFixed(1) : '—'}</td><td class="sm">${r.best.map((p) => esc(p.name)).join(', ') || '<span class="mut">none above replacement</span>'}</td></tr>`).join('')}</tbody></table></div>
  </section>
  <section class="card"><h2>Lineup strength by slot</h2><p class="mut">Your rest-of-season starter in each slot against every other team’s.</p>
    <div class="tw"><table><thead><tr><th>Slot</th><th>Starter</th><th class="n">You</th><th class="n">Lg avg</th><th class="n">Rank</th></tr></thead><tbody>
    ${strengths.map((s) => `<tr><td>${s.slot.replace('SUPER_FLEX', 'SFLEX')}</td><td>${esc(s.mine.player?.name || '—')}</td><td class="n">${f1(s.mine.player?.v)}</td><td class="n">${f1(s.avg)}</td><td class="n ${s.rank <= lg.nTeams / 3 ? 'pos' : s.rank > (2 * lg.nTeams) / 3 ? 'neg' : ''}">${s.rank} / ${lg.nTeams}</td></tr>`).join('')}</tbody></table></div>
  </section></div>
  <section class="card"><h2>League standings &amp; outlook</h2><p class="mut">Record, points for and Max PF come straight from Sleeper. Seeding uses wins, then points for — ${tag('assumed', 'warn')} until checked against the league’s rules${lg.settings.divisions ? ' (this league has divisions; division-winner seeding is not modeled)' : ''}.</p>
    <div class="tw"><table><thead><tr><th>Team</th><th class="n">W-L</th><th class="n">PF</th><th class="n">Max PF</th><th class="n">Lineup/wk</th><th class="n">Exp W</th><th class="n">Playoffs</th><th class="n">Title</th><th class="n">Pick 1.01</th><th class="n">Exp slot</th></tr></thead><tbody>
    ${rows.map((t) => { const s = lg.standings.get(t.rosterId), m = fc.sim.get(t.rosterId), i = fc.inputs.get(t.rosterId); return `<tr class="${t.rosterId === ME() ? 'me' : ''}"><td><b>${esc(t.name)}</b> <span class="mut">${esc(t.manager)}</span></td><td class="n">${rec(s)}</td><td class="n">${f0(s.pf)}</td><td class="n">${f0(s.maxPf)}</td><td class="n">${f0(i.mean)} ± ${f0(i.sd)}</td><td class="n">${f1(m.expWins)}</td><td class="n">${pct(m.playoffProb)}</td><td class="n">${pct(m.champProb)}</td><td class="n">${pct(m.firstPickProb)}</td><td class="n">${m.expSlot.toFixed(1)}</td></tr>`; }).join('')}</tbody></table></div>
  </section>
  <div class="grid2">
  <section class="card"><h2>Players who would most improve your starters</h2><p class="mut">Gain to your best rest-of-season lineup if the player were simply added. Cost is ignored here — see Trade Ideas for offers.</p>
    <div class="tw"><table><thead><tr><th>Player</th><th>Team</th><th class="n">PPG</th><th class="n">Lineup gain</th></tr></thead><tbody>
    ${ups.map((u) => `<tr><td>${pface(u.player)}</td><td>${esc(u.team.name)}</td><td class="n">${f1(u.player.est.fppg)}</td><td class="n pos">+${f1(u.gain)}/wk</td></tr>`).join('') || '<tr><td colspan="4" class="mut">No one clears +1 a week.</td></tr>'}</tbody></table></div>
  </section>
  <section class="card"><h2>Your picks</h2>${picksTable(lg.picks.filter((p) => p.ownerRosterId === ME()), fc.sim)}</section></div>`;
};

// ---------- this week ----------
VIEW.week = () => {
  const lg = LG(), A = lg.A, me = T(ME()), wl = weekLineup(lg, me), set = new Set(me.setStarters.filter((x) => x !== '0'));
  const changes = wl.starters.filter((s) => s.player && set.size && !set.has(s.player.id)), sit = [...set].filter((id) => !wl.startIds.has(id)).map(P).filter(Boolean), gain = wl.total - setTotal(lg, me);
  const m = lg.raw.matchups?.[lg.curWeek] || [], mine = m.find((x) => x.roster_id === ME()), oppM = mine && m.find((x) => x.matchup_id === mine.matchup_id && x.roster_id !== ME()), opp = oppM && T(oppM.roster_id);
  let matchup = '<p class="mut">No matchup found for this week (bye, playoffs not yet seeded, or the schedule could not be read).</p>';
  if (opp) { const oppTot = setTotal(lg, opp), oppBest = weekLineup(lg, opp).total, sd1 = FC().inputs.get(ME()).sd, sd2 = FC().inputs.get(opp.rosterId).sd, pw = phi((wl.total - oppTot) / Math.sqrt(sd1 * sd1 + sd2 * sd2));
    matchup = `<div class="kpis"><div class="kpi"><span>${esc(me.name)}</span><b>${f1(wl.total)}</b><small>projected, best lineup${mine.points ? ` · ${f1(mine.points)} scored so far` : ''}</small></div><div class="kpi"><span>${esc(opp.name)}</span><b>${f1(oppTot)}</b><small>projected, their set lineup (best available ${f1(oppBest)})${oppM.points ? ` · ${f1(oppM.points)} so far` : ''}</small></div><div class="kpi"><span>Win probability</span><b>${pct(pw)}</b><small>from projections and typical weekly swing · an estimate</small></div></div>`; }
  const fas = [...lg.players.values()].filter((p) => !lg.ownerOf.has(p.id) && p.est.fppg != null).sort((a, b) => (b.est.fpWeek || 0) + b.est.fppg - (a.est.fpWeek || 0) - a.est.fppg).slice(0, 70);
  const baseR = teamLineup(me, lg, A, 'ros').total;
  const fa = fas.map((p) => ({ p, wk: weekLineup(lg, me, [p.id]).total - wl.total, ros: teamLineup({ ...me, playerIds: [...me.playerIds, p.id] }, lg, A, 'ros').total - baseR })).filter((x) => x.wk > 0.2 || x.ros > 0.2).sort((a, b) => b.wk + b.ros - a.wk - a.ros).slice(0, 12);
  const stash = [...lg.players.values()].filter((p) => !lg.ownerOf.has(p.id) && p.dv > 0 && p.pos !== 'K' && p.pos !== 'DEF').sort((a, b) => b.dv - a.dv).slice(0, 8);
  const dropC = me.playerIds.map(P).filter((p) => p && !wl.startIds.has(p.id) && !me.taxi.includes(p.id)).sort((a, b) => a.dv - b.dv || (a.est.fppg || 0) - (b.est.fppg || 0)).slice(0, 5);
  const hurt = me.playerIds.map(P).filter((p) => p && (p.injury || S.user.injury[p.id] != null)).sort((a, b) => (b.est.fppg || 0) - (a.est.fppg || 0));
  const opts = [['', 'Auto'], [0, 'Healthy'], [1, '1 wk'], [2, '2 wks'], [3, '3 wks'], [4, '4 wks'], [6, '6 wks'], [99, 'Rest of season']];
  const path = weeklyPath(me, lg, A);
  return `
  <div class="banner">This page <b>recommends</b>; it cannot set your lineup. Sleeper’s public API is read-only — make the moves in Sleeper (button at the top).</div>
  <section class="card"><h2>Week ${lg.curWeek} matchup</h2>${matchup}</section>
  <section class="card"><h2>Start / sit — week ${lg.curWeek}</h2>
    ${set.size ? (changes.length && gain > 0.05 ? `<p><b>Suggested changes to your current Sleeper lineup (+${f1(gain)} projected):</b> start ${changes.map((s) => `<b>${esc(s.player.name)}</b> (${s.slot})`).join(', ')}${sit.length ? `; sit ${sit.map((p) => `<b>${esc(p.name)}</b>`).join(', ')}` : ''}.</p>` : '<p class="pos">Your current Sleeper lineup already matches the projected optimum.</p>') : '<p class="mut">Current Sleeper lineup not available for comparison.</p>'}
    <p class="mut">Uses Sleeper’s Rotowire projection for this specific week, scored with this league’s settings. Players on bye or ruled out have no projection and cannot be chosen. Close calls (within a point or two) are coin flips — trust your read of the matchup.</p>
    <div class="tw"><table><thead><tr><th>Slot</th><th>Player</th><th class="n">This week</th><th class="n">Season PPG</th><th>In your Sleeper lineup?</th></tr></thead><tbody>
    ${wl.starters.map((s) => { const p = s.player?.ref; if (!p) return `<tr><td>${s.slot}</td><td colspan="4" class="neg">empty — no eligible player with a projection this week</td></tr>`; return `<tr><td>${s.slot.replace('SUPER_FLEX', 'SFLEX')}</td><td>${pface(p)}</td><td class="n"><b>${f1(p.est.fpWeek)}</b></td><td class="n">${f1(p.est.fppg)}</td><td>${set.has(p.id) ? '<span class="pos">Yes</span>' : set.size ? '<span class="neg">No — on your bench</span>' : ''}</td></tr>`; }).join('')}
    <tr><td></td><td><b>Projected total</b></td><td class="n"><b>${f1(wl.total)}</b></td><td></td><td></td></tr></tbody></table></div>
    <details><summary>Bench this week (${wl.bench.length})</summary><div class="tw"><table><tbody>${wl.bench.map((b) => b.ref).sort((a, b) => (b.est.fpWeek || 0) - (a.est.fpWeek || 0)).map((p) => `<tr><td>${pname(p)} ${me.taxi.includes(p.id) ? tag('taxi') : ''}</td><td class="n">${p.est.fpWeek ? f1(p.est.fpWeek) : '<span class="mut">bye / out</span>'}</td><td class="n">${f1(p.est.fppg)} PPG</td></tr>`).join('')}</tbody></table></div></details>
  </section>
  <div class="grid2"><section class="card"><h2>Waiver wire — help now</h2><p class="mut">Free agents ranked by what they would add to your lineup this week and over the rest of the season${lg.slots.includes('K') || lg.slots.includes('DEF') ? ' (kickers and defenses included — stream them by matchup)' : ''}.</p>
    <div class="tw"><table><thead><tr><th>Player</th><th class="n">This wk</th><th class="n">Gain this wk</th><th class="n">Gain / wk after</th></tr></thead><tbody>${fa.map((x) => `<tr><td>${pname(x.p)}</td><td class="n">${f1(x.p.est.fpWeek)}</td><td class="n ${cls(x.wk)}">${sgn(x.wk)}</td><td class="n ${cls(x.ros)}">${sgn(x.ros)}</td></tr>`).join('') || '<tr><td colspan="4" class="mut">No free agent would raise your starting lineup right now.</td></tr>'}</tbody></table></div></section>
  <section class="card"><h2>Waiver wire — dynasty stashes</h2><p class="mut">Unrostered players with the most long-term value, whether or not they help this week.</p>
    <div class="tw"><table><thead><tr><th>Player</th><th class="n">Age</th><th class="n">PPG</th><th class="n">DV</th></tr></thead><tbody>${stash.map((p) => `<tr><td>${pname(p)}</td><td class="n">${p.age ? p.age.toFixed(0) : '—'}</td><td class="n">${f1(p.est.fppg)}</td><td class="n">${f0(p.dv)}</td></tr>`).join('') || '<tr><td colspan="4" class="mut">Nothing above replacement is unrostered.</td></tr>'}</tbody></table></div>
    <h3>If you need a roster spot</h3><p class="mut sm">Lowest dynasty value among your non-starters (${me.playerIds.length} of ${lg.rosterCap} spots used). A suggestion to weigh.</p><div class="tw"><table><tbody>${dropC.map((p) => `<tr><td>${pname(p)}</td><td class="n">DV ${f0(p.dv)}</td><td class="n">${f1(p.est.fppg)} PPG</td></tr>`).join('')}</tbody></table></div></section></div>
  <section class="card"><h2>Injury assumptions — ${esc(me.name)}</h2><p class="mut">Sleeper gives a status but no return date, so weeks out are assumptions (IR and PUP default to the rest of this season). Set what you know and the forecasts, trades and pick odds update. Value in future seasons is not reduced. Rest-of-season lineup by week: ${path.weeks.map((v) => f0(v)).join(' · ')} (full strength ${f0(path.healthy)}).</p>
  <div class="tw"><table><thead><tr><th>Player</th><th>Sleeper status</th><th class="n">PPG</th><th>Model treats as</th><th>Your call</th></tr></thead><tbody>
  ${hurt.map((p) => `<tr><td>${pface(p)}</td><td class="sm">${esc(p.injuryNote || p.injury || '—')}</td><td class="n">${f1(p.est.fppg)}</td><td class="sm">${esc(p.est.injLabel)}<div class="mut">${esc(p.est.outBasis)}</div></td><td><select data-out="${p.id}">${opts.map(([v, l]) => `<option value="${v}" ${String(S.user.injury[p.id] ?? '') === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`).join('') || '<tr><td colspan="5" class="mut">No injury designations on this roster.</td></tr>'}</tbody></table></div></section>`;
};

// ---------- players ----------
const mkt = (p) => p.dlfRank ?? p.adpRank;
VIEW.players = () => {
  const lg = LG(), q = S.pl.q.toLowerCase(), ov = S.user.overrides[lg.leagueId] || {}, hasDlf = Object.keys(S.user.dlf).length > 0;
  let list = [...lg.players.values()].filter((p) => (!q || p.name.toLowerCase().includes(q)) && (S.pl.pos === 'all' || p.pos === S.pl.pos) && (S.pl.filter === 'all' || (S.pl.filter === 'mine' && lg.ownerOf.get(p.id) === ME()) || (S.pl.filter === 'rostered' && lg.ownerOf.has(p.id)) || (S.pl.filter === 'fa' && !lg.ownerOf.has(p.id))));
  const key = { dv: (p) => p.dv, fppg: (p) => p.est.fppg ?? -1, wk: (p) => p.est.fpWeek ?? -1, age: (p) => p.age ?? 99, name: (p) => p.name, mkt: (p) => -(mkt(p) ?? 9999) }[S.pl.sort];
  list.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * S.pl.dir);
  const total = list.length; list = list.slice(0, 150);
  const th = (k, l, n = true) => `<th class="${n ? 'n' : ''} sort" data-sort="${k}">${l}${S.pl.sort === k ? (S.pl.dir < 0 ? ' ▾' : ' ▴') : ''}</th>`;
  return `<section class="card"><h2>Player valuation — ${esc(lg.name)}</h2>
  <p class="mut">PPG is fantasy points per game under <b>this league’s</b> scoring. <b>DV</b> (dynasty value) is discounted points above a replacement-level starter <i>at the same position</i> over ${S.A.horizonYears} seasons, aged on a position-specific curve — a model estimate in scoring units, <b>not a market price</b>. The market column is ${hasDlf ? 'your imported DLF rank' : 'Sleeper’s dynasty ADP rank (import DLF rankings below to use those instead)'}. Replacement levels: ${['QB', 'RB', 'WR', 'TE'].map((k) => `${k} ${f1(lg.replByPos[k])}`).join(' · ')}.</p>
  <div class="row"><input id="pq" placeholder="Search player" value="${esc(S.pl.q)}"><select id="pf">${[['mine', 'My team'], ['rostered', 'All rostered'], ['fa', 'Free agents'], ['all', 'Everyone']].map(([k, l]) => `<option value="${k}" ${S.pl.filter === k ? 'selected' : ''}>${l}</option>`).join('')}</select><select id="ppos">${['all', 'QB', 'RB', 'WR', 'TE', 'K', 'DEF'].map((k) => `<option value="${k}" ${S.pl.pos === k ? 'selected' : ''}>${k === 'all' ? 'All positions' : k}</option>`).join('')}</select><span class="mut">${Math.min(150, total)} of ${total}</span></div>
  <div class="tw"><table class="players"><thead><tr>${th('name', 'Player', false)}<th>Owner</th>${th('age', 'Age')}${th('fppg', 'PPG (range)')}${th('wk', 'This wk')}<th>Status</th><th>Tier</th>${th('dv', 'DV (range)')}<th class="n">Model rank</th>${th('mkt', hasDlf ? 'DLF rank' : 'ADP rank')}<th>Your PPG</th></tr></thead><tbody>
  ${list.map((p) => { const e = p.est, o = lg.ownerOf.get(p.id), mk = mkt(p), gap = mk && p.dv > 0 ? p.dvRank - mk : null; return `<tr><td>${pname(p)}<div class="mut sm">${esc(e.basis)}${p.dvBasis && !p.dvBasis.startsWith('Aged') ? ' · ' + esc(p.dvBasis) : ''}</div></td><td>${o ? esc(T(o).name) : '<span class="mut">FA</span>'}</td><td class="n">${p.age ? p.age.toFixed(1) : '—'}</td><td class="n">${e.fppg == null ? tag('no data', 'bad') : `${f1(e.fppg)} <span class="mut">(${f1(e.lo)}–${f1(e.hi)})</span>`}</td><td class="n">${f1(e.fpWeek)}</td><td class="sm">${esc(e.injLabel)}</td><td>${tag(p.tier)}</td><td class="n"><b>${f0(p.dv)}</b> <span class="mut">(${f0(p.dvLo)}–${f0(p.dvHi)})</span></td><td class="n">${p.dv > 0 ? p.dvRank : '—'}</td><td class="n">${mk ?? '—'}${gap != null && Math.abs(gap) >= 25 ? `<div class="sm ${gap > 0 ? 'neg' : 'pos'}">${gap > 0 ? 'market higher' : 'model higher'}</div>` : ''}</td><td><input class="ov" data-ov="${p.id}" value="${ov[p.id]?.v ?? ''}" placeholder="—" inputmode="decimal"></td></tr>`; }).join('')}</tbody></table></div></section>
  <section class="card"><h2>Import DynastyLeagueFootball rankings (CSV)</h2><p class="mut">This app never logs in to or scrapes DLF. If DLF lets you download rankings as a spreadsheet, save it as CSV and load it here (a <code>player</code> or <code>name</code> column, plus <code>rank</code>/<code>avg</code>/<code>value</code>; otherwise row order is used). Ranks are shown beside the model as a second opinion and used for the buy/sell gaps in Trade Ideas — they do not overwrite the model. Stored in this browser only. ${hasDlf ? `<b>${Object.keys(S.user.dlf).length} players loaded.</b>` : ''}</p>
  <textarea id="csv" rows="3" placeholder="rank,player&#10;1,Ja'Marr Chase"></textarea><div class="row"><input type="file" id="csvfile" accept=".csv,text/csv,.txt"><button id="csvgo">Import rankings</button><button id="dlfclear">Clear rankings</button><button id="ovclear">Clear my PPG overrides (${Object.keys(ov).length})</button><span id="csvmsg" class="mut"></span></div></section>`;
};

// ---------- trade studio ----------
const assetList = (rid, side) => {
  const lg = LG(), t = T(rid), g = S.trade[side];
  const ps = t.playerIds.map(P).filter(Boolean).sort((a, b) => b.dv - a.dv || (b.est.fppg || 0) - (a.est.fppg || 0)), pk = lg.picks.filter((p) => p.ownerRosterId === rid);
  return `<div class="assets">${ps.map((p) => `<label class="${g.players.includes(p.id) ? 'sel' : ''}"><input type="checkbox" data-side="${side}" data-player="${p.id}" ${g.players.includes(p.id) ? 'checked' : ''}> <span>${esc(p.name)} <i class="mut">${p.pos}${p.age ? ' · ' + p.age.toFixed(0) : ''}</i> ${injTag(p)}</span><em>${f1(p.est.fppg)} · DV ${f0(p.dv)}</em></label>`).join('')}
  <div class="sep">Picks</div>${pk.map((p) => { const v = pickValue(p, FC().sim, lg.rankValue, lg, lg.A); return `<label class="${g.picks.includes(p.key) ? 'sel' : ''}"><input type="checkbox" data-side="${side}" data-pick="${p.key}" ${g.picks.includes(p.key) ? 'checked' : ''}> <span>${p.season} R${p.round}${p.traded ? ` <i class="mut">via ${esc(T(p.originalRosterId).name)}</i>` : ''}</span><em>slot ${v.expSlot.toFixed(1)} · DV ${f0(v.value)}</em></label>`; }).join('')}</div>`;
};
function verdict(me) {
  const l = me.lineupRos.delta, d = me.dynastyContext.delta, trap = me.flags.find((f) => f.type === 'star-for-depth'), scale = Math.max(40, Math.abs(me.raw.give) * 0.1);
  let v, why;
  if (trap && l <= 0) { v = ['Lean decline', 'bad']; why = 'You would be the side trading the star for depth, and your lineup gets worse.'; }
  else if (l > 0.5 && d > -scale) { v = ['Lean accept', 'ok']; why = 'Your starting lineup improves and you are not giving up meaningful long-term value.'; }
  else if (l < -0.5 && d < scale) { v = ['Lean decline', 'bad']; why = 'Your starting lineup gets worse without enough long-term value coming back.'; }
  else if (l > 0.5 && d <= -scale) { v = ['Counter', 'warn']; why = 'It helps this season but costs real long-term value — ask for a pick or a younger piece back.'; }
  else if (l <= -0.5 && d >= scale) { v = ['Counter, or accept if rebuilding', 'warn']; why = 'You gain long-term value but lose weekly points now; fine for a rebuild, costly for a playoff push.'; }
  else { v = ['Roughly neutral', '']; why = 'Small effects either way — decide on fit and your read of the players.'; }
  return `<div class="verdict ${v[1]}"><b>Model read: ${v[0]}.</b> ${why} <span class="mut">Based on lineup ${sgn(l)} a week and roster-context dynasty value ${sgn(d, 0)}. A model read, not a guarantee.</span></div>`;
}
function sidePanel(r) {
  const fb = r.forecast.before, fa = r.forecast.after, lg = LG();
  return `<div class="card side"><h3>${esc(r.name)}</h3>
  <h4>1 · Weekly starting lineup</h4>
  <div class="stat"><span>Rest of season</span><b class="${cls(r.lineupRos.delta)}">${sgn(r.lineupRos.delta)} / wk</b><small>${f1(r.lineupRos.before)} → ${f1(r.lineupRos.after)}</small></div>
  <div class="tw"><table><thead><tr><th>Incoming player</th><th>Tier</th><th>Would start?</th></tr></thead><tbody>${r.wouldStart.map((w) => `<tr><td>${esc(w.name)}</td><td>${tag(w.tier)}</td><td>${w.starts ? `<span class="pos">Yes — ${w.slot}</span>` : '<span class="neg">No — bench</span>'}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">No players incoming</td></tr>'}</tbody></table></div>
  <h4>2 · Dynasty value</h4>
  <div class="stat"><span>Roster-context change</span><b class="${cls(r.dynastyContext.delta)}">${sgn(r.dynastyContext.delta, 0)}</b><small>players ${sgn(r.dynastyContext.playersDelta, 0)} · picks ${sgn(r.dynastyContext.picksDelta, 0)} — what this roster can actually start over ${S.A.horizonYears} seasons</small></div>
  <div class="stat"><span>Package-adjusted</span><b class="${cls(r.adjusted.delta)}">${sgn(r.adjusted.delta, 0)}</b><small>gets ${f0(r.adjusted.get)} vs gives ${f0(r.adjusted.give)} (each extra piece discounted ×${S.A.consolidation})</small></div>
  <div class="stat naive"><span>Naive summed value</span><b>${sgn(r.raw.delta, 0)}</b><small>gets ${f0(r.raw.get)} vs gives ${f0(r.raw.give)} — for comparison only; this is the number that hides star-for-depth trades</small></div>
  <h4>3 · Depth</h4>
  <div class="stat"><span>Top-3 bench</span><b class="${cls(r.depth.benchTop3After - r.depth.benchTop3Before)}">${sgn(r.depth.benchTop3After - r.depth.benchTop3Before)}</b><small>${f1(r.depth.benchTop3Before)} → ${f1(r.depth.benchTop3After)} · roster ${r.depth.rosterBefore} → ${r.depth.rosterAfter} of ${lg.rosterCap}</small></div>
  <h4>4 · Uncertainty</h4>
  <div class="stat"><span>Lineup change range</span><b>${sgn(r.lineupRos.lo)} to ${sgn(r.lineupRos.hi)}</b><small>if incoming players land at the low / high end of their projection</small></div>
  <div class="stat"><span>Value range</span><b>${f0(r.uncertainty.getLo)}–${f0(r.uncertainty.getHi)}</b><small>received, vs ${f0(r.uncertainty.giveLo)}–${f0(r.uncertainty.giveHi)} given</small></div>
  <h4>5 · Season outlook</h4>
  <div class="tw"><table><thead><tr><th></th><th class="n">Before</th><th class="n">After</th></tr></thead><tbody>
  <tr><td>Typical week</td><td class="n">${f0(r.weekly.before.mean)}</td><td class="n">${f0(r.weekly.after.mean)}</td></tr>
  <tr><td>Expected wins</td><td class="n">${f1(fb.expWins)}</td><td class="n">${f1(fa.expWins)}</td></tr>
  <tr><td>Playoff probability</td><td class="n">${pct(fb.playoffProb)}</td><td class="n">${pct(fa.playoffProb)}</td></tr>
  <tr><td>Title odds</td><td class="n">${pct(fb.champProb)}</td><td class="n">${pct(fa.champProb)}</td></tr>
  <tr><td>Expected own-pick slot</td><td class="n">${fb.expSlot.toFixed(2)}</td><td class="n">${fa.expSlot.toFixed(2)}</td></tr></tbody></table></div></div>`;
}
const deadlineNote = (lg) => (lg.tradeDeadlinePassed ? `<div class="banner warn">Sleeper shows this league’s trade deadline as week ${lg.tradeDeadline}, which has passed. Trades here are for offseason planning; “this season” effects will not apply until trading reopens.</div>` : lg.tradeDeadline < 99 ? `<div class="banner">Trade deadline: week ${lg.tradeDeadline} (${lg.tradeDeadline - lg.curWeek} week${lg.tradeDeadline - lg.curWeek === 1 ? '' : 's'} away).</div>` : '');
VIEW.trade = () => {
  const lg = LG(), t = S.trade, r = t.result;
  const sel = (k) => `<select data-team="${k}">${lg.teams.map((x) => `<option value="${x.rosterId}" ${x.rosterId === t[k] ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
  const n = t.aGives.players.length + t.aGives.picks.length + t.bGives.players.length + t.bGives.picks.length;
  let out = `${deadlineNote(lg)}<section class="card"><h2>Trade Studio</h2>
  <p class="mut">Pick two teams, tick what each side sends, then evaluate. Nothing here touches Sleeper.</p>
  <label class="chk"><input type="checkbox" id="incoming" ${t.incoming ? 'checked' : ''}> <b>This is an offer I received</b> — give me an accept / counter / decline read. <span class="mut">Pending offers are private in Sleeper, so enter the offer here.</span></label>
  <div class="grid2"><div><h3>${sel('a')} sends</h3>${assetList(t.a, 'aGives')}</div><div><h3>${sel('b')} sends</h3>${assetList(t.b, 'bGives')}</div></div>
  <div class="row"><button id="evalTrade" class="primary" ${n ? '' : 'disabled'}>Evaluate trade</button><button id="clearTrade">Clear</button></div></section>`;
  if (r) {
    const flags = [...r.a.flags, ...r.b.flags], mine = r.a.rosterId === ME() ? r.a : r.b.rosterId === ME() ? r.b : null;
    out += `${t.incoming && mine ? verdict(mine) : ''}${flags.map((f) => `<div class="banner ${f.severity === 'high' ? 'bad' : 'warn'}">${f.type === 'star-for-depth' ? '⚠ ' : ''}${esc(f.text)}</div>`).join('')}
    <div class="grid2">${sidePanel(r.a)}${sidePanel(r.b)}</div>
    <section class="card"><h2>Pick forecast — before vs after this trade</h2><p class="mut">Each pick follows its <b>original team’s</b> finish, whoever owns it. Because the trade changes both rosters, the same pick has different odds afterward. Grey = before, colour = after.</p>
    <div class="tw"><table><thead><tr><th>Pick</th><th>Original team</th><th>Owner before → after</th><th>Slot distribution</th><th class="n">Exp slot</th><th class="n">Value</th><th class="n">Change</th></tr></thead><tbody>
    ${r.picks.filter((p) => p.inTrade || (p.pick.round === 1 && p.pick.season === lg.nextDraftSeason)).map((p) => `<tr class="${p.inTrade ? 'me' : ''}"><td><b>${p.pick.season} R${p.pick.round}</b> ${p.inTrade ? tag('in trade', 'ok') : ''}</td><td>${esc(T(p.pick.originalRosterId).name)}</td><td>${esc(T(p.ownerBefore).name)}${p.ownerAfter !== p.ownerBefore ? ' → <b>' + esc(T(p.ownerAfter).name) + '</b>' : ''}</td><td>${distBars(p.before.dist, p.after.dist)}</td><td class="n">${p.before.expSlot.toFixed(2)} → ${p.after.expSlot.toFixed(2)}</td><td class="n">${f0(p.before.value)} → ${f0(p.after.value)}</td><td class="n ${cls(p.delta)}">${sgn(p.delta, 0)}</td></tr>`).join('')}</tbody></table></div></section>`;
  }
  return out;
};

// ---------- picks ----------
VIEW.picks = () => {
  const lg = LG(), fc = FC(), mode = lg.A.lotteryMode;
  return `<section class="card"><h2>Rookie draft order outlook</h2><p class="mut">Non-playoff teams pick first, ${mode === 'reverse-maxpf' ? 'lowest Max PF first' : 'worst record first'}; playoff teams follow in reverse order of finish. ${tag('assumed', 'warn')} Sleeper’s public data does not say how this league orders its draft — pick the rule that matches your constitution.</p>
  <label>Draft order for non-playoff teams <select id="orderMode"><option value="reverse-record" ${mode === 'reverse-record' ? 'selected' : ''}>Reverse standings (worst record first)</option><option value="reverse-maxpf" ${mode === 'reverse-maxpf' ? 'selected' : ''}>Reverse Max PF (lowest potential points first — discourages tanking)</option></select></label>
  <div class="tw"><table><thead><tr><th>Team</th><th class="n">Playoffs</th><th class="n">Pick 1.01</th><th>Own-pick slot odds</th><th class="n">Exp slot</th></tr></thead><tbody>
  ${[...lg.teams].sort((a, b) => fc.sim.get(a.rosterId).expSlot - fc.sim.get(b.rosterId).expSlot).map((t) => { const s = fc.sim.get(t.rosterId); return `<tr class="${t.rosterId === ME() ? 'me' : ''}"><td><b>${esc(t.name)}</b></td><td class="n">${pct(s.playoffProb)}</td><td class="n">${pct(s.firstPickProb)}</td><td>${distBars(s.slotDist)}</td><td class="n">${s.expSlot.toFixed(1)}</td></tr>`; }).join('')}</tbody></table></div></section>
  ${[...new Set(lg.picks.map((p) => p.season))].map((s, i) => `<section class="card"><h2>${s} rookie draft ${i ? tag(`odds regressed ${Math.round((1 - (S.A.futureRegression[i] ?? 0.25)) * 100)}% toward even`, 'warn') : ''}</h2><p class="mut sm">Pick value = slot odds × the dynasty value of the veteran a pick at that slot is treated as equal to (1.01 ≈ the ${9}th most valuable player, falling about three ranks a pick). A generic assumption — rookie classes vary.</p>${picksTable(lg.picks.filter((p) => p.season === s && p.round <= 4), fc.sim)}</section>`).join('')}`;
};

// ---------- trade ideas ----------
VIEW.ideas = () => {
  const lg = LG();
  if (!S.ideas) S.ideas = suggestTrades(lg, ME(), lg.A, FC());
  const hasDlf = Object.keys(S.user.dlf).length > 0, src = hasDlf ? 'DLF' : 'Sleeper dynasty ADP';
  const ranked = [...lg.players.values()].filter((p) => mkt(p) && p.dv > 0 && lg.ownerOf.has(p.id) && Math.min(p.dvRank, mkt(p)) <= 120);
  const gapRow = (p) => `<tr><td>${pname(p)}</td><td>${esc(T(lg.ownerOf.get(p.id)).name)}</td><td class="n">${p.age ? p.age.toFixed(0) : '—'}</td><td class="n">${p.dvRank}</td><td class="n">${mkt(p)}</td></tr>`;
  const sell = ranked.filter((p) => lg.ownerOf.get(p.id) === ME() && p.dvRank - mkt(p) >= 20).sort((a, b) => b.dvRank - mkt(b) - (a.dvRank - mkt(a))).slice(0, 8);
  const buy = ranked.filter((p) => lg.ownerOf.get(p.id) !== ME() && mkt(p) - p.dvRank >= 20).sort((a, b) => mkt(b) - b.dvRank - (mkt(a) - a.dvRank)).slice(0, 10);
  const head = '<thead><tr><th>Player</th><th>Owner</th><th class="n">Age</th><th class="n">Model rank</th><th class="n">Market rank</th></tr></thead>';
  return `${deadlineNote(lg)}<section class="card"><h2>Trade ideas</h2><p class="mut">Scenarios, not predictions. Each offer is led by one real centerpiece with at most one sweetener, and must raise your starting lineup. “Plausible” means the model can see a reason for the other side; managers value players differently, so treat these as conversation starters.</p></section>
  <div class="grid2"><section class="card"><h2>Possible sell-highs on your roster</h2><p class="mut">The market (${src}) ranks these players well above where their production puts them in this league. If someone will pay the market price, that gap is yours to collect — unless you believe the market is right about a breakout.</p><div class="tw"><table>${head}<tbody>${sell.map(gapRow).join('') || '<tr><td colspan="5" class="mut">No large gaps.</td></tr>'}</tbody></table></div></section>
  <section class="card"><h2>Possible buy-lows on other rosters</h2><p class="mut">Producing above their market rank — often older players, or ones on unfashionable teams. Useful targets for a contender; less so for a rebuild.</p><div class="tw"><table>${head}<tbody>${buy.map(gapRow).join('') || '<tr><td colspan="5" class="mut">No large gaps.</td></tr>'}</tbody></table></div></section></div>
  ${S.ideas.map((x, i) => `<section class="card idea"><div class="ihead"><div><h3>Get ${esc(x.target.name)} <span class="mut">from ${esc(x.them.name)}</span></h3><div>Give <b>${esc(x.centerpiece.name)}</b>${x.sweetener ? ` + ${esc(x.sweetener.label)}` : ''}</div></div><div>${tag(x.plaus, x.plaus === 'Plausible' ? 'ok' : 'warn')} ${x.overpay ? tag('possible overpay', 'bad') : ''} ${tag(x.contending ? 'they: contending' : x.rebuilding ? 'they: rebuilding' : 'they: bubble')}</div></div>
  <div class="kpis sm"><div class="kpi"><span>Your lineup</span><b class="${cls(x.myLineup)}">${sgn(x.myLineup)}/wk</b></div><div class="kpi"><span>Your dynasty (context)</span><b class="${cls(x.myDynasty)}">${sgn(x.myDynasty, 0)}</b></div><div class="kpi"><span>Their lineup</span><b class="${cls(x.theirLineup)}">${sgn(x.theirLineup)}/wk</b></div><div class="kpi"><span>Their dynasty (context)</span><b class="${cls(x.theirDynasty)}">${sgn(x.theirDynasty, 0)}</b></div></div>
  <p><b>Why it helps you.</b> ${esc(x.whyMe)}</p><p><b>Why they might consider it.</b> ${esc(x.whyThem)}</p>
  <button data-idea="${i}">Open in Trade Studio (full simulation + pick repricing)</button></section>`).join('') || '<section class="card"><p>No starter-led offer clears the bar right now.</p></section>'}`;
};

// ---------- news ----------
VIEW.news = () => {
  const lg = LG(), all = [...lg.players.values()], sh = S.data.shared;
  const row = (p) => `<tr><td>${pname(p)}</td><td>${lg.ownerOf.has(p.id) ? esc(T(lg.ownerOf.get(p.id)).name) : '<span class="mut">FA</span>'}</td><td>${esc(p.injuryNote || (p.injury ? '' : 'No injury designation'))}</td><td class="mut">${ago(p.newsUpdated)}</td><td><a target="_blank" rel="noopener" href="https://news.google.com/search?q=${encodeURIComponent(p.name + ' NFL')}">headlines ↗</a></td></tr>`;
  const mine = all.filter((p) => lg.ownerOf.get(p.id) === ME() && p.newsUpdated).sort((a, b) => b.newsUpdated - a.newsUpdated).slice(0, 25);
  const inj = all.filter((p) => p.injury && lg.ownerOf.has(p.id) && lg.ownerOf.get(p.id) !== ME() && p.dv > 0).sort((a, b) => b.dv - a.dv).slice(0, 25);
  const trend = (arr) => (arr || []).map((x) => ({ p: P(String(x.player_id)), c: x.count })).filter((x) => x.p).slice(0, 12).map((x) => `<tr><td>${pname(x.p)}</td><td>${lg.ownerOf.has(x.p.id) ? esc(T(lg.ownerOf.get(x.p.id)).name) : tag('available', 'ok')}</td><td class="n">${f1(x.p.est.fppg)}</td><td class="n">${x.c.toLocaleString()}</td></tr>`).join('');
  const tx = (lg.raw.transactions || []).filter((x) => x.status === 'complete').sort((a, b) => b.created - a.created).slice(0, 20);
  return `<div class="banner">Sleeper’s public feed carries status changes, injury designations, trending adds/drops and league moves — not full articles. Each player has a headlines link for the story behind the update.</div>
  <section class="card"><h2>Your players — latest updates</h2><div class="tw"><table><thead><tr><th>Player</th><th>Owner</th><th>Status note</th><th>Updated</th><th></th></tr></thead><tbody>${mine.map(row).join('')}</tbody></table></div></section>
  <section class="card"><h2>Injured players of value on other rosters</h2><p class="mut">An injured star on someone else’s roster is sometimes the cheapest moment to ask — especially from a team still chasing a playoff spot.</p><div class="tw"><table><thead><tr><th>Player</th><th>Owner</th><th>Status note</th><th>Updated</th><th></th></tr></thead><tbody>${inj.map(row).join('')}</tbody></table></div></section>
  <div class="grid2"><section class="card"><h2>Trending adds (48h, all of Sleeper)</h2><div class="tw"><table><thead><tr><th>Player</th><th>In this league</th><th class="n">PPG</th><th class="n">Adds</th></tr></thead><tbody>${trend(sh.trendingAdd) || '<tr><td class="mut">Unavailable</td></tr>'}</tbody></table></div></section>
  <section class="card"><h2>Trending drops</h2><div class="tw"><table><thead><tr><th>Player</th><th>In this league</th><th class="n">PPG</th><th class="n">Drops</th></tr></thead><tbody>${trend(sh.trendingDrop) || '<tr><td class="mut">Unavailable</td></tr>'}</tbody></table></div></section></div>
  <section class="card"><h2>League activity (last two weeks)</h2>${tx.map((x) => { const adds = Object.entries(x.adds || {}), drops = Object.entries(x.drops || {}); return `<div class="tx"><span class="mut">${new Date(x.created).toLocaleDateString()}</span> ${tag(x.type.replace('_', ' '))} ${x.type === 'trade' ? x.roster_ids.map((rid) => `<b>${esc(T(rid)?.name)}</b> got ${esc([...adds.filter(([, v]) => v === rid).map(([id]) => P(id)?.name || id), ...(x.draft_picks || []).filter((p) => p.owner_id === rid).map((p) => `${p.season} R${p.round}`)].join(', '))}`).join(' · ') : `<b>${esc(T(x.roster_ids[0])?.name)}</b>${adds.length ? ' added ' + esc(adds.map(([id]) => P(id)?.name || id).join(', ')) : ''}${drops.length ? ' dropped ' + esc(drops.map(([id]) => P(id)?.name || id).join(', ')) : ''}`}</div>`; }).join('') || '<p class="mut">No activity loaded.</p>'}</section>`;
};

// ---------- model & data ----------
const ASSUME = [['statsPriorGames', 'Games of trust given to the preseason projection', 0, 12, 1], ['horizonYears', 'Dynasty horizon (seasons)', 1, 8, 1], ['discount', 'Yearly discount on future seasons', 0.5, 1, 0.01], ['ageCurveStrength', 'Age-curve strength (0 = ignore age)', 0, 2, 0.1], ['youthFloor', 'Pull of young players toward market ADP (0 = off)', 0, 1, 0.05],
  ['consolidation', 'Package discount per extra piece', 0.4, 1, 0.05], ['depthCredit', 'Credit for bench depth', 0, 0.5, 0.02], ['teamUncertainty', 'Team-strength uncertainty in season sim', 0, 0.2, 0.01], ['sims', 'Simulated seasons', 500, 10000, 500]];
VIEW.model = () => {
  const lg = LG(), st = lg.settings, src = { blend: 0, proj: 0, stats: 0, override: 0, none: 0 }, rost = [...lg.ownerOf.keys()].map(P).filter(Boolean);
  rost.forEach((p) => src[p.est.source]++);
  const sc = lg.scoring, key = [['Reception', sc.rec], ['Pass TD', sc.pass_td], ['Pass yard', sc.pass_yd], ['Interception', sc.pass_int], ['Rush/Rec TD', sc.rush_td], ['Rush yard', sc.rush_yd], ['TE reception bonus', sc.bonus_rec_te], ['RB reception bonus', sc.bonus_rec_rb], ['First down (rush/rec)', sc.rush_fd ?? sc.rec_fd]].filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(' · ');
  return `<section class="card"><h2>How the football model works</h2><ol class="expl">
  <li><b>Points per game.</b> Every stat Sleeper tracks is scored with this league’s own settings (${esc(key)}), so the same player is worth different amounts in each of your leagues. The estimate blends this season’s per-game production with Sleeper’s Rotowire season projection; more games played means more weight on what has actually happened.</li>
  <li><b>Positional scarcity.</b> A player is measured against a replacement-level starter at <i>his</i> position, found by filling every starting spot in the league. That is why a 15-point running back outranks a 17-point quarterback in a one-QB league.</li>
  <li><b>Age.</b> Each position has its own curve — running backs fall off from about 27, receivers around 30, tight ends peak late, quarterbacks last longest. Young players with little production are pulled toward Sleeper’s dynasty ADP so the model does not bury rookies.</li>
  <li><b>Dynasty value (DV).</b> Points above replacement, aged, discounted per year, summed over the horizon. A model estimate in fantasy points — never a market price. DLF rankings, if you import them, sit beside it as a second opinion.</li>
  <li><b>Trades.</b> Both teams’ legal lineups are re-optimized before and after, and each roster is re-valued by what it can actually start, so two bench players cannot add up to a star.</li>
  <li><b>Picks.</b> Seasons are simulated from team strength and the real remaining schedule, through a ${lg.playoffTeams}-team bracket. A pick’s slot odds follow its original team and are recomputed after any proposed trade.</li></ol></section>
  <section class="card"><h2>Data coverage</h2><div class="tw"><table><thead><tr><th>Source</th><th>Status</th><th>Detail</th></tr></thead><tbody>${S.coverage.map((c) => `<tr><td>${esc(c.label)} ${c.documented ? '' : tag('undocumented endpoint', 'warn')}</td><td>${tag(c.ok ? 'loaded' : 'failed', c.ok ? 'ok' : 'bad')}</td><td class="mut">${esc(c.detail)}</td></tr>`).join('')}</tbody></table></div>
  <p>Rostered players in ${esc(lg.name)} (${rost.length}): ${src.blend} blended, ${src.proj} projection only, ${src.stats} stats only, ${src.override} your overrides, <b>${src.none} with no data</b> (left blank, never guessed).</p></section>
  <section class="card"><h2>${esc(lg.name)} rules — verified vs. assumed</h2><div class="tw"><table><thead><tr><th>Rule</th><th>Value used</th><th>Source</th></tr></thead><tbody>
  ${[['Teams / playoff teams', `${lg.nTeams} / ${lg.playoffTeams}`, 'Sleeper', 1], ['Starting slots', lg.slots.join(', '), 'Sleeper', 1], ['Scoring', key, 'Sleeper', 1], ['Roster', `${lg.rosterCap} total (${st.reserve_slots || 0} IR, ${st.taxi_slots || 0} taxi)`, 'Sleeper', 1], ['Rookie draft rounds', st.draft_rounds, 'Sleeper', 1], ['Playoffs start', `week ${lg.playoffStart}`, 'Sleeper', 1], ['Trade deadline', lg.tradeDeadline < 99 ? `week ${lg.tradeDeadline}` : 'none set', 'Sleeper', 1], ['Record, points for, Max PF', 'as reported', 'Sleeper', 1],
    ['Playoff seeding', `wins, then points for${st.divisions ? ' — division winners not given priority' : ''}`, 'ASSUMED', 0], ['Playoff bracket', lg.playoffTeams === 6 ? 'top two seeds get a bye' : 'single elimination, no byes', 'ASSUMED', 0], ['Rookie draft order', lg.A.lotteryMode === 'reverse-maxpf' ? 'non-playoff teams by lowest Max PF; playoff teams by finish' : 'non-playoff teams by worst record; playoff teams by finish', 'ASSUMED — change on the Picks tab', 0], ['Taxi-squad players', 'cannot start; counted in dynasty value', 'ASSUMED', 0], ['Taxi eligibility, IR rules, waiver/FAAB rules, pick-trading limits, payouts', 'not modeled', 'UNVERIFIED', 0]].map(([a, b, c, k]) => `<tr><td>${a}</td><td>${esc(b)}</td><td>${tag(c, k === 1 ? 'ok' : 'warn')}</td></tr>`).join('')}</tbody></table></div>
  <p class="mut">No league constitution has been read for this league. Anything marked ASSUMED or UNVERIFIED should be checked against it; send a summary and these can be set properly.</p></section>
  <section class="card"><h2>Assumptions you can adjust (all leagues)</h2><div class="assume">${ASSUME.map(([k, l, mn, mx, s]) => `<label>${l}<input type="number" data-a="${k}" min="${mn}" max="${mx}" step="${s}" value="${S.A[k]}"></label>`).join('')}</div>
  <div class="row"><button id="resetA">Reset to defaults</button><button id="copyBrief">Copy league briefing for a chatbot</button><span id="copymsg" class="mut"></span></div></section>`;
};
function briefing() {
  const lg = LG(), fc = FC(), me = T(ME()), st = lg.standings.get(ME()), sim = fc.sim.get(ME());
  const roster = (t) => t.playerIds.map(P).filter(Boolean).sort((a, b) => b.dv - a.dv).map((p) => `${p.name} (${p.pos}, ${p.age ? p.age.toFixed(0) : '?'}, ${f1(p.est.fppg)} PPG, DV ${f0(p.dv)}${p.injury ? ', ' + p.injury : ''})`).join('; ');
  return `Dynasty football briefing — ${lg.name}, season ${lg.season}, week ${lg.curWeek}. ${lg.nTeams} teams, ${lg.playoffTeams} make the playoffs (start week ${lg.playoffStart}). Starting slots: ${lg.slots.join('/')}. Scoring: ${Object.entries(lg.scoring).filter(([, v]) => v).map(([k, v]) => `${k} ${v}`).join(', ')}.
All numbers are model estimates from public Sleeper data, not market prices. DV = discounted points above positional replacement over ${S.A.horizonYears} seasons.
My team: ${me.name} (${rec(st)}, playoff odds ${pct(sim.playoffProb)}, title odds ${pct(sim.champProb)}).
My roster: ${roster(me)}.
My picks: ${lg.picks.filter((p) => p.ownerRosterId === ME()).map((p) => p.label).join(', ')}.
Other teams:
${lg.teams.filter((t) => t.rosterId !== ME()).map((t) => { const s = lg.standings.get(t.rosterId); return `- ${t.name} (${rec(s)}, playoffs ${pct(fc.sim.get(t.rosterId).playoffProb)}): ${t.playerIds.map(P).filter((p) => p && p.dv > 0).sort((a, b) => b.dv - a.dv).slice(0, 12).map((p) => `${p.name} (${p.pos}, DV ${f0(p.dv)})`).join('; ')}`; }).join('\n')}`;
}

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const t = e.target.closest('button, a, th') || e.target, d = t.dataset || {};
  if (t.id === 'sync') { S.username = $('#uname').value.trim(); persist(); return sync(); }
  if (d.lg) { S.cur = d.lg; if (S.tab === 'overview') S.tab = 'dash'; resetTrade(); persist(); render(); return window.scrollTo(0, 0); }
  if (d.tab) { S.tab = d.tab; return render(); }
  if (d.sort) { if (S.pl.sort === d.sort) S.pl.dir *= -1; else { S.pl.sort = d.sort; S.pl.dir = d.sort === 'name' || d.sort === 'age' ? 1 : -1; } return render(); }
  if (t.id === 'evalTrade') { t.textContent = 'Simulating…'; await new Promise((r) => setTimeout(r, 20)); S.trade.result = evaluateTrade(LG(), S.trade, LG().A, FC()); return render(); }
  if (t.id === 'clearTrade') { S.trade.aGives = { players: [], picks: [] }; S.trade.bGives = { players: [], picks: [] }; S.trade.result = null; return render(); }
  if (d.idea) { const x = S.ideas[+d.idea].trade; Object.assign(S.trade, JSON.parse(JSON.stringify(x)), { incoming: false }); S.trade.result = evaluateTrade(LG(), S.trade, LG().A, FC()); S.tab = 'trade'; render(); return window.scrollTo(0, 0); }
  if (t.id === 'csvgo') { const file = $('#csvfile').files[0]; const text = file ? await file.text() : $('#csv').value; const all = new Map(); for (const x of S.L) for (const [id, p] of x.lg.players) all.set(id, p); const { matched, unmatched, column } = parseRankCsv(text, all); const n = Object.keys(matched).length; if (n) { S.user.dlf = matched; persist(); recompute(); render(); } $('#csvmsg').textContent = n ? `Loaded ${n} ranks (using ${column}); not matched: ${unmatched.length ? unmatched.slice(0, 6).join(', ') + (unmatched.length > 6 ? ` and ${unmatched.length - 6} more` : '') : 'none'}` : 'No player names recognized — check that the file has a player/name column.'; return; }
  if (t.id === 'dlfclear') { S.user.dlf = {}; persist(); recompute(); return render(); }
  if (t.id === 'ovclear') { delete S.user.overrides[S.cur]; persist(); recompute(); return render(); }
  if (t.id === 'resetA') { S.A = { ...FOOTBALL_DEFAULTS }; persist(); recompute(); return render(); }
  if (t.id === 'copyBrief') { const b = briefing(); try { await navigator.clipboard.writeText(b); $('#copymsg').textContent = `Copied (${b.length.toLocaleString()} characters). Paste it into your chatbot, then ask your question.`; } catch { $('#copymsg').textContent = 'Clipboard blocked by the browser.'; } }
});
document.addEventListener('change', (e) => {
  const t = e.target, d = t.dataset;
  if (t.id === 'me') { S.user.myId[S.cur] = +t.value; persist(); recompute(); return render(); }
  if (t.id === 'auto') { S.auto = t.checked; persist(); return; }
  if (d.out) { if (t.value === '') delete S.user.injury[d.out]; else S.user.injury[d.out] = +t.value; persist(); const tab = S.tab; recompute(); S.tab = tab; return render(); }
  if (t.id === 'pf') { S.pl.filter = t.value; return render(); }
  if (t.id === 'ppos') { S.pl.pos = t.value; return render(); }
  if (t.id === 'incoming') { S.trade.incoming = t.checked; return render(); }
  if (t.id === 'orderMode') { S.user.draftOrder[S.cur] = t.value; persist(); recompute(); return render(); }
  if (d.team) { S.trade[d.team] = +t.value; if (S.trade.a === S.trade.b) S.trade[d.team === 'a' ? 'b' : 'a'] = LG().teams.find((x) => x.rosterId !== +t.value).rosterId; S.trade.aGives = { players: [], picks: [] }; S.trade.bGives = { players: [], picks: [] }; S.trade.result = null; return render(); }
  if (d.side) { const g = S.trade[d.side], k = d.player ? 'players' : 'picks', v = d.player || d.pick; g[k] = t.checked ? [...g[k], v] : g[k].filter((x) => x !== v); S.trade.result = null; return render(); }
  if (d.ov) { const o = (S.user.overrides[S.cur] = S.user.overrides[S.cur] || {}); const v = parseFloat(t.value); if (isFinite(v)) o[d.ov] = { v, src: 'manual' }; else delete o[d.ov]; persist(); recompute(); return render(); }
  if (d.a) { S.A[d.a] = +t.value; persist(); recompute(); return render(); }
});
let qT; document.addEventListener('input', (e) => { if (e.target.id === 'pq') { S.pl.q = e.target.value; clearTimeout(qT); qT = setTimeout(() => { render(); const el = $('#pq'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 250); } });

render(); sync();
