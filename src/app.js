import { weeklyPath, DEFAULTS, runForecast, teamLineup, teamDynastyValue, pickValue, evaluateTrade, suggestTrades, lineupUpgrades, parseProjectionCsv, optimizeLineup } from './model.js';
import { buildLeague, BBN_LEAGUE_ID, BBN_BASELINES } from './league.js';
import { syncLeague } from './sleeper.js';
import { buildBriefing, askAssistant } from './assistant.js';

// ---------- state ----------
const LS = 'bbn.dynasty.v1';
const load = () => { try { return JSON.parse(localStorage.getItem(LS)) || {}; } catch { return {}; } };
const saved = load();
const S = {
  leagueId: saved.leagueId || BBN_LEAGUE_ID, myId: saved.myId ?? 1, A: { ...DEFAULTS, ...(saved.A || {}) },
  user: { overrides: {}, corrections: {}, baselines: null, injury: {}, ...(saved.user || {}) }, outTeam: null, grok: { baseUrl: 'https://api.x.ai/v1', model: '', apiKey: '', ...(saved.grok || {}) },
  auto: saved.auto ?? true, tab: 'dash', raw: null, coverage: [], lg: null, fc: null, ideas: null, status: '', error: '',
  trade: { a: null, b: null, aGives: { players: [], picks: [] }, bGives: { players: [], picks: [] }, incoming: false, result: null },
  pl: { q: '', filter: 'mine', sort: 'dv', dir: -1 }, chat: [],
};
const persist = () => { try { localStorage.setItem(LS, JSON.stringify({ leagueId: S.leagueId, myId: S.myId, auto: S.auto, A: diffA(), user: S.user, grok: S.grok })); } catch { /* storage unavailable */ } };
const diffA = () => Object.fromEntries(Object.entries(S.A).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(DEFAULTS[k])));

// ---------- helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const f1 = (x) => (x == null || !isFinite(x) ? '—' : x.toFixed(1));
const f0 = (x) => (x == null || !isFinite(x) ? '—' : Math.round(x).toLocaleString());
const pct = (x) => (x == null ? '—' : Math.round(x * 100) + '%');
const sgn = (x, d = 1) => (x == null || !isFinite(x) ? '—' : (x > 0 ? '+' : '') + x.toFixed(d));
const cls = (x) => (x > 0.05 ? 'pos' : x < -0.05 ? 'neg' : '');
const P = (id) => S.lg.players.get(id);
const T = (rid) => S.lg.teams.find((t) => t.rosterId === rid);
const tag = (text, kind = '') => `<span class="tag ${kind}">${esc(text)}</span>`;
const injTag = (p) => (p.injury ? tag(p.injury, /out|ir/i.test(p.injury) ? 'bad' : 'warn') : '');
const face = (p) => `<span class="face"><i>${esc(p.name.split(' ').map((w) => w[0]).slice(0, 2).join(''))}</i><img alt="" loading="lazy" src="https://sleepercdn.com/content/nba/players/thumb/${encodeURIComponent(p.id)}.jpg" onerror="if(!this.dataset.f){this.dataset.f=1;this.src=this.src.replace('/thumb','')}else this.remove()"></span>`;
const pface = (p) => `<span class="pf">${face(p)}<span>${pname(p)}</span></span>`;
const pname = (p) => `<b>${esc(p.name)}</b> <span class="mut">${esc(p.positions.join('/'))}${p.nbaTeam ? ' · ' + esc(p.nbaTeam) : ''}</span> ${injTag(p)}`;
const ago = (ms) => { if (!ms) return ''; const h = (Date.now() - ms) / 36e5; return h < 1 ? 'just now' : h < 48 ? `${Math.round(h)}h ago` : `${Math.round(h / 24)}d ago`; };
const distBars = (before, after) => { const mx = Math.max(...before, ...(after || [0]), 0.01); return `<div class="dist">${before.map((b, i) => `<div class="dcol" title="Pick ${i + 1}: ${pct(b)}${after ? ' → ' + pct(after[i]) : ''}"><div class="dbars"><i class="b0" style="height:${(b / mx) * 100}%"></i>${after ? `<i class="b1" style="height:${(after[i] / mx) * 100}%"></i>` : ''}</div><span>${i + 1}</span></div>`).join('')}</div>`; };

function recompute() {
  if (!S.raw) return;
  S.lg = buildLeague(S.raw, S.A, S.user);
  S.fc = runForecast(S.lg, S.A);
  S.ideas = null; S.trade.result = null;
  if (!T(S.myId)) S.myId = S.lg.teams[0]?.rosterId;
  if (S.trade.a == null || !T(S.trade.a)) S.trade.a = S.myId;
  if (S.trade.b == null || !T(S.trade.b) || S.trade.b === S.trade.a) S.trade.b = S.lg.teams.find((t) => t.rosterId !== S.trade.a)?.rosterId;
}

async function sync(quiet = false) {
  if (S.syncing) return; S.syncing = true;
  if (!quiet) { S.error = ''; S.status = 'Connecting to Sleeper…'; render(); }
  try {
    const { raw, coverage } = await syncLeague(S.leagueId.trim(), { onProgress: (l) => { S.status = `Loading: ${l}`; const el = $('#status'); if (el) el.textContent = S.status; } });
    const open = quiet && S.trade.result;
    S.raw = raw; S.coverage = coverage; S.status = ''; recompute(); persist();
    if (open) S.trade.result = evaluateTrade(S.lg, S.trade, S.A, S.fc); // keep an open trade on screen, re-run on fresh data
  } catch (e) { if (quiet) { S.syncing = false; return; } S.error = `Sync failed — ${e.message}. Nothing was changed; check the league ID and your connection, then try again.`; S.status = ''; }
  S.syncing = false;
  // a background refresh must not wipe something being typed
  if (quiet && document.activeElement && /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) return;
  render();
}
// Live mode: refresh from Sleeper every 2 minutes while the page is visible (Sleeper itself caches stats for a few minutes).
setInterval(() => { if (S.auto && S.raw && !document.hidden) sync(true); }, 120000);
document.addEventListener('visibilitychange', () => { if (S.auto && S.raw && !document.hidden && Date.now() - new Date(S.raw.syncedAt) > 120000) sync(true); });

// ---------- views ----------
const TABS = [['dash', 'Dashboard'], ['week', 'This Week'], ['outlook', 'Season Outlook'], ['players', 'Players'], ['trade', 'Trade Studio'], ['picks', 'Picks'], ['ideas', 'Star Ideas'], ['news', 'News'], ['ai', 'Assistant'], ['model', 'Model & Data']];

function render() {
  const lg = S.lg, failed = S.coverage.filter((c) => !c.ok);
  $('#app').innerHTML = `
  <header><div class="brand"><img class="crest" alt="Shadow Ballers logo" src="data:image/jpeg;base64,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"><div><h1>${esc(lg?.name || 'BBN Dynasty')} <small>Front Office</small></h1><div class="mut">${lg ? `${esc(T(S.myId)?.name || '')} · Season ${lg.season} · Week ${lg.curWeek} · synced ${new Date(S.raw.syncedAt).toLocaleTimeString()} · read-only ${S.auto ? '<span class="livedot"></span>live' : ''}` : 'Not synced yet'}</div></div></div>
    <div class="conn"><label>Sleeper league ID <input id="lid" value="${esc(S.leagueId)}" inputmode="numeric"></label>
    ${lg ? `<label>My team <select id="me">${lg.teams.map((t) => `<option value="${t.rosterId}" ${t.rosterId === S.myId ? 'selected' : ''}>${esc(t.name)} (#${t.rosterId})</option>`).join('')}</select></label>` : ''}
    <button id="sync" class="primary">${lg ? 'Re-sync' : 'Connect'}</button>
    <label class="live"><span><input type="checkbox" id="auto" ${S.auto ? 'checked' : ''}> Live refresh</span></label>
    ${lg ? `<a class="btn" target="_blank" rel="noopener" href="https://sleeper.com/leagues/${encodeURIComponent(lg.leagueId)}/team">Set lineup in Sleeper ↗</a>` : ''}<a class="btn" href="football/">Football ↗</a></div></header>
  ${S.status ? `<div class="banner" id="status">${esc(S.status)}</div>` : ''}${S.error ? `<div class="banner bad">${esc(S.error)}</div>` : ''}
  ${failed.length ? `<div class="banner warn"><b>Partial data:</b> ${failed.map((c) => esc(c.label)).join(', ')} could not be loaded. Affected estimates are marked or left blank — see Model &amp; Data.</div>` : ''}
  ${lg ? `<nav>${TABS.map(([k, l]) => `<button data-tab="${k}" class="${S.tab === k ? 'on' : ''}">${l}</button>`).join('')}</nav><main>${VIEW[S.tab]()}</main>` : S.status ? '' : '<main><div class="card"><p>Enter a Sleeper league ID and press Connect. Only Sleeper’s public read-only API is used — no login, and nothing is ever changed in your league.</p></div></main>'}
  <footer>Estimates, not prices. This tool reads public Sleeper data only and cannot make roster moves or trades.</footer>`;
}

const VIEW = {};

VIEW.dash = () => {
  const lg = S.lg, me = T(S.myId), sim = S.fc.sim.get(S.myId), inp = S.fc.inputs.get(S.myId), st = lg.standings.get(S.myId);
  const lu = teamLineup(me, lg, S.A, 'now'), luR = teamLineup(me, lg, S.A, 'ros');
  const bench = lu.bench.map((b) => b.ref).sort((a, b) => (b.est.lock || 0) - (a.est.lock || 0));
  const ups = lineupUpgrades(lg, S.myId, S.A, 10);
  // slot strengths vs league
  const all = lg.teams.map((t) => ({ t, lu: teamLineup(t, lg, S.A, 'ros') }));
  const strengths = lg.slots.map((slot, i) => { const vals = all.map((x) => x.lu.starters[i].player?.v || 0); const mine = all.find((x) => x.t.rosterId === S.myId).lu.starters[i]; const rank = vals.filter((v) => v > (mine.player?.v || 0) + 1e-9).length + 1; return { slot, mine, rank, avg: vals.reduce((a, b) => a + b, 0) / vals.length }; });
  const rows = [...lg.teams].sort((a, b) => { const x = lg.standings.get(a.rosterId), y = lg.standings.get(b.rosterId); return y.wins - x.wins || y.pf - x.pf || S.fc.sim.get(b.rosterId).playoffProb - S.fc.sim.get(a.rosterId).playoffProb; });
  return `
  <div class="kpis">
    <div class="kpi"><span>Official record</span><b>${st.wins}-${st.losses}${st.ties ? '-' + st.ties : ''}</b><small>weeks ${lg.firstOfficial}+ only · ${st.recordBasis}</small></div>
    <div class="kpi"><span>Available lineup, avg week</span><b>${f0(inp.mean)}</b><small>± ${f0(inp.sd)} · ${f0(inp.fullMean)} at full strength</small></div>
    <div class="kpi"><span>Playoff probability</span><b>${pct(sim.playoffProb)}</b><small>${f1(sim.expWins)} expected wins</small></div>
    <div class="kpi"><span>Own 1st: expected slot</span><b>${sim.expSlot.toFixed(2)}</b><small>${pct(sim.firstPickProb)} chance at pick 1</small></div>
  </div>
  <div class="grid2">
  <section class="card"><h2>Projected best lineup — this week</h2><p class="mut">Legal 9-slot optimum using this week’s availability. Total ${f1(lu.total)} expected FP (rest-of-season lineup: ${f1(luR.total)}).</p>
    <div class="tw"><table><thead><tr><th>Slot</th><th>Player</th><th class="n">Locked FP</th><th class="n">Avail.</th></tr></thead><tbody>
    ${lu.starters.map((s) => `<tr><td>${s.slot}</td><td>${s.player ? pface(s.player.ref) : '<span class="mut">empty</span>'}</td><td class="n">${f1(s.player?.ref.est.lock)}</td><td class="n">${s.player ? pct(s.player.ref.est.availNow) : ''}</td></tr>`).join('')}
    </tbody></table></div>
    <details><summary>Bench (${bench.length})</summary><div class="tw"><table><tbody>${bench.map((p) => `<tr><td>${pname(p)} ${me.taxi.includes(p.id) ? tag('taxi') : ''}</td><td class="n">${f1(p.est.lock)}</td><td class="n">${pct(p.est.availNow)}</td></tr>`).join('')}</tbody></table></div></details>
  </section>
  <section class="card"><h2>Lineup strength by slot</h2><p class="mut">Your rest-of-season starter in each slot against the other seven teams’ starters.</p>
    <div class="tw"><table><thead><tr><th>Slot</th><th>Starter</th><th class="n">You</th><th class="n">Lg avg</th><th class="n">Rank</th></tr></thead><tbody>
    ${strengths.map((s) => `<tr><td>${s.slot}</td><td>${esc(s.mine.player?.name || '—')}</td><td class="n">${f1(s.mine.player?.v)}</td><td class="n">${f1(s.avg)}</td><td class="n ${s.rank <= 3 ? 'pos' : s.rank >= 6 ? 'neg' : ''}">${s.rank} / ${lg.nTeams}</td></tr>`).join('')}</tbody></table></div>
  </section></div>
  <section class="card"><h2>League standings &amp; outlook</h2><p class="mut">Official record counts weeks ${lg.firstOfficial}+ only. Max PF is ${tag('official', 'ok')} when you enter the commissioner’s number, otherwise a ${tag('provisional', 'warn')} proxy.</p>
    <div class="tw"><table><thead><tr><th>Team</th><th class="n">W-L</th><th class="n">PF</th><th class="n">Official Max PF</th><th class="n">Lineup FP/wk</th><th class="n">Exp W</th><th class="n">Playoffs</th><th class="n">Lottery</th><th class="n">Pick 1</th><th class="n">Exp slot</th></tr></thead><tbody>
    ${rows.map((t) => { const s = lg.standings.get(t.rosterId), m = S.fc.sim.get(t.rosterId), i = S.fc.inputs.get(t.rosterId); return `<tr class="${t.rosterId === S.myId ? 'me' : ''}"><td><b>${esc(t.name)}</b> <span class="mut">${esc(t.manager)}</span></td><td class="n">${s.wins}-${s.losses}${s.ties ? '-' + s.ties : ''}</td><td class="n">${f1(s.pf)}</td><td class="n" title="${esc(s.maxPfNote)}">${f1(s.maxPf)} ${tag(s.maxPfBasis === 'official' ? 'official' : s.maxPfBasis === 'proxy' ? 'provisional' : 'needs value', s.maxPfBasis === 'official' ? 'ok' : s.maxPfBasis === 'proxy' ? 'warn' : 'bad')}</td><td class="n">${f0(i.mean)} ± ${f0(i.sd)}</td><td class="n">${f1(m.expWins)}</td><td class="n">${pct(m.playoffProb)}</td><td class="n">${pct(m.lotteryProb)}</td><td class="n">${pct(m.firstPickProb)}</td><td class="n">${m.expSlot.toFixed(2)}</td></tr>`; }).join('')}</tbody></table></div>
  </section>
  <div class="grid2">
  <section class="card"><h2>Players who would materially improve your starters</h2><p class="mut">Gain to your best rest-of-season lineup if the player were simply added. Cost is ignored here — see Star Ideas for offers.</p>
    <div class="tw"><table><thead><tr><th>Player</th><th>Team</th><th class="n">Locked FP</th><th class="n">Lineup gain</th></tr></thead><tbody>
    ${ups.map((u) => `<tr><td>${pface(u.player)} ${tag(u.player.tier)}</td><td>${esc(u.team.name)}</td><td class="n">${f1(u.player.est.lock)}</td><td class="n pos">+${f1(u.gain)}/wk</td></tr>`).join('') || '<tr><td colspan="4" class="mut">No one clears +1 FP/week.</td></tr>'}</tbody></table></div>
  </section>
  <section class="card"><h2>Your picks</h2>${picksTable(lg.picks.filter((p) => p.ownerRosterId === S.myId), S.fc.sim)}</section></div>`;
};

function picksTable(picks, sim, simAfter) {
  if (!picks.length) return '<p class="mut">None.</p>';
  return `<div class="tw"><table><thead><tr><th>Pick</th><th>Original team</th><th>Owner</th><th class="n">Exp slot</th><th>Slot odds</th><th class="n">Value (range)</th></tr></thead><tbody>${picks.map((p) => { const v = pickValue(p, sim, S.lg.rankValue, S.lg, S.A); return `<tr><td><b>${p.season} R${p.round}</b></td><td>${esc(T(p.originalRosterId)?.name)}</td><td>${esc(T(p.ownerRosterId)?.name)} ${p.traded ? tag('traded') : ''}</td><td class="n">${v.expSlot.toFixed(2)}</td><td>${distBars(v.dist)}</td><td class="n">${f0(v.value)} <span class="mut">(${f0(v.lo)}–${f0(v.hi)})</span></td></tr>`; }).join('')}</tbody></table></div>`;
}

VIEW.week = () => {
  const lg = S.lg, me = T(S.myId), lu = teamLineup(me, lg, S.A, 'now');
  const cur = (lg.raw.matchups?.[lg.curWeek] || []).find((m) => m.roster_id === S.myId) || {};
  const setIds = new Set((cur.starters || []).map(String));
  const changes = lu.starters.filter((s) => s.player && setIds.size && !setIds.has(s.player.id));
  const benchSet = [...setIds].filter((id) => id !== '0' && !lu.startIds.has(id)).map(P).filter(Boolean);
  const c = [0, 0, 0.4, 0.63];
  const base = teamLineup(me, lg, S.A, 'ros').total;
  const fa = [...lg.players.values()].filter((p) => !lg.ownerOf.has(p.id) && p.est.lock != null && p.est.lock > lg.repl * 0.85).map((p) => ({ p, gain: teamLineup({ ...me, playerIds: [...me.playerIds, p.id] }, lg, S.A, 'ros').total - base })).filter((x) => x.gain > 0.2).sort((a, b) => b.gain - a.gain).slice(0, 10);
  const dropC = me.playerIds.map(P).filter((p) => p && !lu.startIds.has(p.id)).sort((a, b) => a.dv - b.dv || (a.est.lock || 0) - (b.est.lock || 0)).slice(0, 4);
  return `
  <div class="banner">This page <b>recommends</b>; it cannot set your lineup. Sleeper’s public API is read-only, and automating a logged-in account is off the table — make the moves in the Sleeper app.</div>
  <section class="card"><h2>Recommended starters — week ${lg.curWeek}</h2>
    ${setIds.size ? (changes.length ? `<p><b>Suggested changes vs. your current Sleeper lineup:</b> start ${changes.map((s) => `<b>${esc(s.player.name)}</b> (${s.slot})`).join(', ')}${benchSet.length ? `; sit ${benchSet.map((p) => `<b>${esc(p.name)}</b>`).join(', ')}` : ''}.</p>` : '<p class="pos">Your current Sleeper lineup already matches the model’s optimum.</p>') : '<p class="mut">Current Sleeper lineup not available for comparison.</p>'}
    <p class="mut">Lock-In guide: with <i>n</i> games left this week after the one just played, lock that score only if it beats the threshold. Thresholds come from each player’s mean and game-to-game spread (optimal-stopping rule). The NBA schedule is not in Sleeper’s public feed, so check games remaining in the app.</p>
    <div class="tw"><table><thead><tr><th>Slot</th><th>Player</th><th class="n">Mean</th><th class="n">± SD</th><th>Games this week (FP)</th><th class="n">Lock if ≥ (1 left)</th><th class="n">(2 left)</th><th class="n">(3 left)</th></tr></thead><tbody>
    ${lu.starters.map((s) => { const p = s.player?.ref; if (!p) return `<tr><td>${s.slot}</td><td colspan="7" class="mut">empty — no eligible healthy player</td></tr>`; const e = p.est; return `<tr><td>${s.slot}</td><td>${pface(p)}</td><td class="n">${f1(e.fppg)}</td><td class="n">${f1(e.sd)}</td><td>${p.weekGames.map((g) => `<span class="chip" title="${esc(g.date)}">${f1(g.fp)}</span>`).join(' ') || '<span class="mut">none yet</span>'}</td>${[1, 2, 3].map((n) => `<td class="n">${f1(e.fppg + c[n] * e.sd)}</td>`).join('')}</tr>`; }).join('')}</tbody></table></div>
  </section>
  <div class="grid2"><section class="card"><h2>Free agents worth a look</h2><p class="mut">Unrostered players ranked by what they would add to your rest-of-season starting lineup.</p>
    <div class="tw"><table><thead><tr><th>Player</th><th class="n">FPPG</th><th class="n">Lineup gain</th><th>Basis</th></tr></thead><tbody>${fa.map((x) => `<tr><td>${pname(x.p)}</td><td class="n">${f1(x.p.est.fppg)}</td><td class="n ${cls(x.gain)}">${sgn(x.gain)}</td><td class="mut sm">${esc(x.p.est.basis)}</td></tr>`).join('') || '<tr><td colspan="4" class="mut">No free agent would raise your starting lineup right now.</td></tr>'}</tbody></table></div></section>
  <section class="card"><h2>If you need a roster spot</h2><p class="mut">Lowest dynasty value among your non-starters (${me.playerIds.length}/${lg.rosterCap} roster spots used). A suggestion to weigh, not a verdict.</p>
    <div class="tw"><table><tbody>${dropC.map((p) => `<tr><td>${pname(p)}</td><td class="n">DV ${f0(p.dv)}</td><td class="n">${f1(p.est.fppg)} FPPG</td></tr>`).join('')}</tbody></table></div></section></div>`;
};

VIEW.outlook = () => {
  const lg = S.lg, sel = T(S.outTeam) ? S.outTeam : S.myId, team = T(sel);
  const rows = lg.teams.map((t) => { const p = weeklyPath(t, lg, S.A), n = Math.max(1, lg.weeksLeft); const out = t.playerIds.map(P).filter((x) => x && x.est.lock != null && x.est.outWeeks >= 1 && x.est.lock > lg.repl); return { t, p, now: p.weeks[0], avg: p.weeks.slice(0, n).reduce((a, b) => a + b, 0) / n, full: p.healthy, out }; });
  const mx = Math.max(...rows.map((r) => r.full));
  const r = rows.find((x) => x.t.rosterId === sel), wkMax = Math.max(r.full, ...r.p.weeks), wkMin = Math.min(...r.p.weeks) * 0.9;
  const luNow = teamLineup(team, lg, S.A, 0), luFull = teamLineup(team, lg, S.A, 'healthy');
  const lineup = (lu, other) => `<div class="tw"><table><tbody>${lu.starters.map((s) => `<tr class="${s.player && !other.startIds.has(s.player.id) ? 'diff' : ''}"><td>${s.slot}</td><td>${s.player ? pface(s.player.ref) : '<span class="mut">empty</span>'}</td><td class="n">${f1(s.player?.ref.est.lock)}</td></tr>`).join('')}<tr><td></td><td><b>Lineup total</b></td><td class="n"><b>${f1(lu.total)}</b></td></tr></tbody></table></div>`;
  const hurt = team.playerIds.map(P).filter((p) => p && (p.injury || p.est.outWeeks > 0 || S.user.injury[p.id] != null)).sort((a, b) => (b.est.lock || 0) - (a.est.lock || 0));
  const opts = [['', 'Auto'], [0, 'Healthy'], [1, '1 wk'], [2, '2 wks'], [3, '3 wks'], [4, '4 wks'], [6, '6 wks'], [8, '8 wks'], [12, '12 wks'], [99, 'Rest of season']];
  return `<section class="card"><h2>Who can actually play — league view</h2><p class="mut">Each team’s best legal lineup from the players available, against what the roster would score at full health. “On the shelf” is the weekly production sitting on injured players right now. Season forecasts everywhere in the app use the week-by-week numbers, not the full-strength ones.</p>
  <div class="tw"><table><thead><tr><th>Team</th><th class="n">Available now</th><th class="n">Rest-of-season avg</th><th class="n">Full strength</th><th class="n">On the shelf</th><th>Strength</th><th>Starter-level players out</th></tr></thead><tbody>
  ${[...rows].sort((a, b) => b.avg - a.avg).map((x) => `<tr class="${x.t.rosterId === S.myId ? 'me' : ''}"><td><b>${esc(x.t.name)}</b></td><td class="n">${f1(x.now)}</td><td class="n"><b>${f1(x.avg)}</b></td><td class="n">${f1(x.full)}</td><td class="n ${x.full - x.now > 3 ? 'neg' : ''}">${f1(Math.max(0, x.full - x.now))}</td><td><div class="meter"><i style="width:${(x.full / mx) * 100}%"></i><b style="width:${(x.now / mx) * 100}%"></b></div></td><td class="sm">${x.out.map((p) => `${esc(p.name)} <span class="mut">(${p.est.longTerm ? 'season' : '~' + p.est.outWeeks + ' wk'})</span>`).join(', ') || '<span class="mut">none</span>'}</td></tr>`).join('')}</tbody></table></div></section>
  <section class="card"><div class="ihead"><h2>Week-by-week projection</h2><label>Team <select id="outTeam">${lg.teams.map((t) => `<option value="${t.rosterId}" ${t.rosterId === sel ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label></div>
  <p class="mut">Best available lineup for each remaining week as injured players are assumed to return. The line marks full strength (${f1(r.full)}).</p>
  <div class="weeks" style="--full:${((r.full - wkMin) / (wkMax - wkMin)) * 100}%">${r.p.weeks.map((v, k) => `<div class="wk"><span>${f0(v)}</span><i style="height:${Math.max(4, ((v - wkMin) / (wkMax - wkMin)) * 100)}%" class="${v < r.full - 3 ? 'short' : ''}"></i><em>${lg.curWeek + k >= lg.playoffStart ? 'PO' : 'W' + (lg.curWeek + k)}</em></div>`).join('')}</div></section>
  <div class="grid2"><section class="card"><h2>Best available lineup — this week</h2>${lineup(luNow, luFull)}</section><section class="card"><h2>Full-strength lineup</h2><p class="mut sm">Highlighted rows differ from the other lineup.</p>${lineup(luFull, luNow)}</section></div>
  <section class="card"><h2>Injury assumptions — ${esc(team.name)}</h2><p class="mut">Sleeper gives a status but no return date, so the weeks out are assumptions. Set what you know and every projection, trade and pick forecast updates. Dynasty value beyond this season is not reduced.</p>
  <div class="tw"><table><thead><tr><th>Player</th><th>Sleeper status</th><th class="n">GP</th><th class="n">Locked FP</th><th>Model treats as</th><th>Your call</th></tr></thead><tbody>
  ${hurt.map((p) => `<tr><td>${pface(p)}</td><td class="sm">${esc(p.injuryNote || p.injury || '—')}</td><td class="n">${p.est.gpCur}${p.teamGames ? '/' + p.teamGames : ''}</td><td class="n">${f1(p.est.lock)}</td><td class="sm">${esc(p.est.injLabel)}<div class="mut">${esc(p.est.outBasis)}</div></td><td><select data-out="${p.id}">${opts.map(([v, l]) => `<option value="${v}" ${String(S.user.injury[p.id] ?? '') === String(v) ? 'selected' : ''}>${l}</option>`).join('')}</select></td></tr>`).join('') || '<tr><td colspan="6" class="mut">No injury designations on this roster.</td></tr>'}</tbody></table></div>
  <details><summary>Mark a player with no designation as out</summary><p class="mut sm">Pick anyone on this roster.</p><div class="row"><select id="outAdd">${team.playerIds.map(P).filter((p) => p && !hurt.includes(p)).map((p) => `<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select><button id="outAddGo">Mark out for the season</button></div></details></section>`;
};

VIEW.players = () => {
  const lg = S.lg, q = S.pl.q.toLowerCase();
  let list = [...lg.players.values()].filter((p) => (!q || p.name.toLowerCase().includes(q)) && (S.pl.filter === 'all' || (S.pl.filter === 'mine' && lg.ownerOf.get(p.id) === S.myId) || (S.pl.filter === 'rostered' && lg.ownerOf.has(p.id)) || (S.pl.filter === 'fa' && !lg.ownerOf.has(p.id))));
  const key = { dv: (p) => p.dv, fppg: (p) => p.est.fppg ?? -1, lock: (p) => p.est.lock ?? -1, age: (p) => p.age ?? 99, name: (p) => p.name }[S.pl.sort];
  list.sort((a, b) => (key(a) > key(b) ? 1 : key(a) < key(b) ? -1 : 0) * S.pl.dir);
  const total = list.length; list = list.slice(0, 150);
  const th = (k, l, n = true) => `<th class="${n ? 'n' : ''} sort" data-sort="${k}">${l}${S.pl.sort === k ? (S.pl.dir < 0 ? ' ▾' : ' ▴') : ''}</th>`;
  return `<section class="card"><h2>Player valuation</h2>
  <p class="mut">FPPG is BBN fantasy points per game under your league’s scoring. <b>DV</b> (dynasty value) is discounted fantasy points above replacement over ${S.A.horizonYears} seasons — a model estimate in scoring units, <b>not a market price</b>. Every number shows its basis. Replacement level: ${f1(lg.repl)} locked FP.</p>
  <div class="row"><input id="pq" placeholder="Search player" value="${esc(S.pl.q)}"><select id="pf">${[['mine', 'My team'], ['rostered', 'All rostered'], ['fa', 'Free agents'], ['all', 'Everyone']].map(([k, l]) => `<option value="${k}" ${S.pl.filter === k ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="mut">${Math.min(150, total)} of ${total}</span></div>
  <div class="tw"><table class="players"><thead><tr>${th('name', 'Player', false)}<th>Owner</th>${th('age', 'Age')}${th('fppg', 'FPPG (range)')}${th('lock', 'Locked')}<th class="n">± SD</th><th>Status</th><th>Tier</th>${th('dv', 'DV (range)')}<th>Your FPPG</th></tr></thead><tbody>
  ${list.map((p) => { const e = p.est, o = lg.ownerOf.get(p.id); return `<tr><td>${pname(p)}<div class="mut sm">${esc(e.basis)}${p.dvBasis?.startsWith('Prospect') ? ' · ' + esc(p.dvBasis) : ''}</div></td><td>${o ? esc(T(o).name) : '<span class="mut">FA</span>'}</td><td class="n">${p.age ? p.age.toFixed(1) : '—'}</td><td class="n">${e.fppg == null ? tag('no data', 'bad') : `${f1(e.fppg)} <span class="mut">(${f1(e.lo)}–${f1(e.hi)})</span>`}</td><td class="n">${f1(e.lock)}</td><td class="n" title="${esc(e.sdBasis)}">${f1(e.sd)}</td><td class="sm">${esc(e.injLabel)}<div class="mut">${esc(e.durBasis)}</div></td><td>${tag(p.tier)}</td><td class="n"><b>${f0(p.dv)}</b> <span class="mut">(${f0(p.dvLo)}–${f0(p.dvHi)})</span></td><td><input class="ov" data-ov="${p.id}" value="${S.user.overrides[p.id]?.v ?? ''}" placeholder="—" inputmode="decimal"></td></tr>`; }).join('')}</tbody></table></div></section>
  <section class="card"><h2>Import projections (CSV)</h2><p class="mut">Columns: <code>player,fppg</code> (or <code>player_id,fppg</code> with Sleeper IDs). Imported values replace the estimate for those players and are labelled as yours.</p>
  <textarea id="csv" rows="4" placeholder="player,fppg&#10;Victor Wembanyama,41.5"></textarea><div class="row"><input type="file" id="csvfile" accept=".csv,text/csv"><button id="csvgo">Import</button><button id="ovclear">Clear all overrides (${Object.keys(S.user.overrides).length})</button><span id="csvmsg" class="mut"></span></div></section>`;
};

// ----- trade studio -----
const assetList = (rid, side) => {
  const lg = S.lg, t = T(rid), g = S.trade[side];
  const ps = t.playerIds.map(P).filter(Boolean).sort((a, b) => b.dv - a.dv), pk = lg.picks.filter((p) => p.ownerRosterId === rid);
  return `<div class="assets">${ps.map((p) => `<label class="${g.players.includes(p.id) ? 'sel' : ''}"><input type="checkbox" data-side="${side}" data-player="${p.id}" ${g.players.includes(p.id) ? 'checked' : ''}> <span>${esc(p.name)} <i class="mut">${p.positions.join('/')}</i> ${injTag(p)}</span><em>${f1(p.est.fppg)} · DV ${f0(p.dv)}</em></label>`).join('')}
  <div class="sep">Picks</div>${pk.map((p) => { const v = pickValue(p, S.fc.sim, lg.rankValue, lg, S.A); return `<label class="${g.picks.includes(p.key) ? 'sel' : ''}"><input type="checkbox" data-side="${side}" data-pick="${p.key}" ${g.picks.includes(p.key) ? 'checked' : ''}> <span>${p.season} R${p.round}${p.traded ? ` <i class="mut">via ${esc(T(p.originalRosterId).name)}</i>` : ''}</span><em>slot ${v.expSlot.toFixed(1)} · DV ${f0(v.value)}</em></label>`; }).join('')}</div>`;
};

function verdict(me) {
  const l = me.lineupRos.delta, d = me.dynastyContext.delta, trap = me.flags.find((f) => f.type === 'star-for-depth');
  const scale = Math.max(150, Math.abs(me.raw.give) * 0.1);
  let v, why;
  if (trap && l <= 0) { v = ['Lean decline', 'bad']; why = 'You would be the side trading the star for depth, and your lineup gets worse.'; }
  else if (l > 0.5 && d > -scale) { v = ['Lean accept', 'ok']; why = 'Your starting lineup improves and you are not giving up meaningful long-term value.'; }
  else if (l < -0.5 && d < scale) { v = ['Lean decline', 'bad']; why = 'Your starting lineup gets worse without enough long-term value coming back.'; }
  else if (l > 0.5 && d <= -scale) { v = ['Counter', 'warn']; why = 'It helps this season but costs real long-term value — ask for a pick or a younger piece back.'; }
  else if (l <= -0.5 && d >= scale) { v = ['Counter or accept if rebuilding', 'warn']; why = 'You gain long-term value but lose weekly points now; fine for a rebuild, costly for a playoff push.'; }
  else { v = ['Roughly neutral', '']; why = 'Small effects either way — decide on fit and your read of the players.'; }
  return `<div class="verdict ${v[1]}"><b>Model read: ${v[0]}.</b> ${why} <span class="mut">Based on lineup ${sgn(l)} FP/wk and roster-context dynasty value ${sgn(d, 0)}. A model read, not a guarantee.</span></div>`;
}

function sidePanel(r, other) {
  const fb = r.forecast.before, fa = r.forecast.after;
  return `<div class="card side"><h3>${esc(r.name)}</h3>
  <h4>1 · Weekly starting lineup</h4>
  <div class="stat"><span>This week</span><b class="${cls(r.lineupNow.delta)}">${sgn(r.lineupNow.delta)} FP</b><small>${f1(r.lineupNow.before)} → ${f1(r.lineupNow.after)}</small></div>
  <div class="stat"><span>Rest of season</span><b class="${cls(r.lineupRos.delta)}">${sgn(r.lineupRos.delta)} FP/wk</b><small>${f1(r.lineupRos.before)} → ${f1(r.lineupRos.after)}</small></div>
  <div class="tw"><table><thead><tr><th>Incoming player</th><th>Tier</th><th>Would start?</th></tr></thead><tbody>${r.wouldStart.map((w) => `<tr><td>${esc(w.name)}</td><td>${tag(w.tier)}</td><td>${w.starts ? `<span class="pos">Yes — ${w.slot}</span>${w.startsNow ? '' : ' <span class="mut">(not this week: availability)</span>'}` : '<span class="neg">No — bench</span>'}</td></tr>`).join('') || '<tr><td colspan="3" class="mut">No players incoming</td></tr>'}</tbody></table></div>
  <h4>2 · Dynasty value</h4>
  <div class="stat"><span>Roster-context change</span><b class="${cls(r.dynastyContext.delta)}">${sgn(r.dynastyContext.delta, 0)}</b><small>players ${sgn(r.dynastyContext.playersDelta, 0)} · picks ${sgn(r.dynastyContext.picksDelta, 0)} — what this roster can actually start over ${S.A.horizonYears} seasons</small></div>
  <div class="stat"><span>Package-adjusted</span><b class="${cls(r.adjusted.delta)}">${sgn(r.adjusted.delta, 0)}</b><small>gets ${f0(r.adjusted.get)} vs gives ${f0(r.adjusted.give)} (each extra piece discounted ×${S.A.consolidation})</small></div>
  <div class="stat naive"><span>Naive summed value</span><b>${sgn(r.raw.delta, 0)}</b><small>gets ${f0(r.raw.get)} vs gives ${f0(r.raw.give)} — shown for comparison only; this is the number that hides star-for-depth trades</small></div>
  <h4>3 · Depth</h4>
  <div class="stat"><span>Top-3 bench</span><b class="${cls(r.depth.benchTop3After - r.depth.benchTop3Before)}">${sgn(r.depth.benchTop3After - r.depth.benchTop3Before)}</b><small>${f1(r.depth.benchTop3Before)} → ${f1(r.depth.benchTop3After)} FP · roster ${r.depth.rosterBefore} → ${r.depth.rosterAfter} of ${S.lg.rosterCap}</small></div>
  <h4>4 · Uncertainty</h4>
  <div class="stat"><span>Lineup change range</span><b>${sgn(r.lineupRos.lo)} to ${sgn(r.lineupRos.hi)}</b><small>if incoming players land at the low / high end of their projection</small></div>
  <div class="stat"><span>Value range</span><b>${f0(r.uncertainty.getLo)}–${f0(r.uncertainty.getHi)}</b><small>received, vs ${f0(r.uncertainty.giveLo)}–${f0(r.uncertainty.giveHi)} given</small></div>
  <h4>5 · Season outlook</h4>
  <div class="tw"><table><thead><tr><th></th><th class="n">Before</th><th class="n">After</th></tr></thead><tbody>
  <tr><td>Typical week</td><td class="n">${f0(r.weekly.before.mean)}</td><td class="n">${f0(r.weekly.after.mean)}</td></tr>
  <tr><td>Expected wins</td><td class="n">${f1(fb.expWins)}</td><td class="n">${f1(fa.expWins)}</td></tr>
  <tr><td>Playoff probability</td><td class="n">${pct(fb.playoffProb)}</td><td class="n">${pct(fa.playoffProb)}</td></tr>
  <tr><td>Lottery probability</td><td class="n">${pct(fb.lotteryProb)}</td><td class="n">${pct(fa.lotteryProb)}</td></tr>
  <tr><td>Lowest Max PF (35% seat)</td><td class="n">${pct(fb.lotRankDist[0])}</td><td class="n">${pct(fa.lotRankDist[0])}</td></tr>
  <tr><td>Chance at pick 1</td><td class="n">${pct(fb.firstPickProb)}</td><td class="n">${pct(fa.firstPickProb)}</td></tr>
  <tr><td>Expected own-pick slot</td><td class="n">${fb.expSlot.toFixed(2)}</td><td class="n">${fa.expSlot.toFixed(2)}</td></tr></tbody></table></div></div>`;
}

VIEW.trade = () => {
  const lg = S.lg, t = S.trade, r = t.result;
  const sel = (k) => `<select data-team="${k}">${lg.teams.map((x) => `<option value="${x.rosterId}" ${x.rosterId === t[k] ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
  const n = t.aGives.players.length + t.aGives.picks.length + t.bGives.players.length + t.bGives.picks.length;
  const recent = (lg.raw.transactions || []).filter((x) => x.type === 'trade' && x.status === 'complete').sort((a, b) => b.created - a.created);
  let out = `<section class="card"><h2>Trade Studio</h2>
  <p class="mut">Pick two teams, tick what each side sends, then evaluate. Nothing here touches Sleeper.</p>
  <label class="chk"><input type="checkbox" id="incoming" ${t.incoming ? 'checked' : ''}> <b>This is an offer I received</b> — give me an accept / counter / decline read. <span class="mut">Pending offers are private in Sleeper, so they can’t be pulled in automatically; enter the offer here.</span></label>
  <div class="grid2"><div><h3>${sel('a')} sends</h3>${assetList(t.a, 'aGives')}</div><div><h3>${sel('b')} sends</h3>${assetList(t.b, 'bGives')}</div></div>
  <div class="row"><button id="evalTrade" class="primary" ${n ? '' : 'disabled'}>Evaluate trade</button><button id="clearTrade">Clear</button></div></section>`;
  if (r) {
    const flags = [...r.a.flags, ...r.b.flags];
    const mine = r.a.rosterId === S.myId ? r.a : r.b.rosterId === S.myId ? r.b : null;
    out += `${t.incoming && mine ? verdict(mine) : ''}${flags.map((f) => `<div class="banner ${f.severity === 'high' ? 'bad' : 'warn'}">${f.type === 'star-for-depth' ? '⚠ ' : ''}${esc(f.text)}</div>`).join('')}
    <div class="grid2">${sidePanel(r.a, r.b)}${sidePanel(r.b, r.a)}</div>
    <section class="card"><h2>Pick forecast — before vs after this trade</h2><p class="mut">Each pick follows its <b>original team’s</b> finish, whoever owns it. Because the trade changes both rosters, the same pick has different odds afterward. Grey = before, colour = after. ${S.A.sims.toLocaleString()} simulated seasons each, same random draws.</p>
    <div class="tw"><table><thead><tr><th>Pick</th><th>Original team</th><th>Owner before → after</th><th>Slot distribution</th><th class="n">Exp slot</th><th class="n">Value</th><th class="n">Change</th></tr></thead><tbody>
    ${r.picks.filter((p) => p.inTrade || p.pick.round === 1).map((p) => `<tr class="${p.inTrade ? 'me' : ''}"><td><b>${p.pick.season} R${p.pick.round}</b> ${p.inTrade ? tag('in trade', 'ok') : ''}</td><td>${esc(T(p.pick.originalRosterId).name)}</td><td>${esc(T(p.ownerBefore).name)}${p.ownerAfter !== p.ownerBefore ? ' → <b>' + esc(T(p.ownerAfter).name) + '</b>' : ''}</td><td>${distBars(p.before.dist, p.after.dist)}</td><td class="n">${p.before.expSlot.toFixed(2)} → ${p.after.expSlot.toFixed(2)}</td><td class="n">${f0(p.before.value)} → ${f0(p.after.value)}<div class="mut sm">${f0(p.after.lo)}–${f0(p.after.hi)}</div></td><td class="n ${cls(p.delta)}">${sgn(p.delta, 0)}</td></tr>`).join('')}</tbody></table></div></section>`;
  }
  out += `<section class="card"><h2>Recent completed league trades</h2><p class="mut">From Sleeper’s public transaction log (last 3 weeks). Load one to see how it looks on today’s numbers — note that rosters already reflect it, so this replays the reverse view.</p>
  ${recent.length ? recent.map((x, i) => { const [ra, rb] = x.roster_ids; const got = (rid) => [...Object.entries(x.adds || {}).filter(([, v]) => v === rid).map(([id]) => P(id)?.name || id), ...(x.draft_picks || []).filter((p) => p.owner_id === rid).map((p) => `${p.season} R${p.round}`)].join(', '); return `<div class="tx"><span class="mut">${new Date(x.created).toLocaleDateString()}</span> <b>${esc(T(ra)?.name)}</b> got ${esc(got(ra))} · <b>${esc(T(rb)?.name)}</b> got ${esc(got(rb))} <button data-undo="${i}">Analyze</button></div>`; }).join('') : '<p class="mut">No completed trades in the window.</p>'}</section>`;
  return out;
};

VIEW.picks = () => {
  const lg = S.lg;
  return `<section class="card"><h2>Lottery outlook</h2><p class="mut">Non-playoff teams are ranked by Official Max PF; first-pick odds ${S.A.lotteryOdds.map((o) => Math.round(o * 100) + '%').join(' / ')} (lowest Max PF first — <b>assumed</b>, confirm against the constitution). Picks 5–8 follow playoff finish.</p>
  <div class="tw"><table><thead><tr><th>Team</th><th class="n">Playoffs</th>${S.A.lotteryOdds.map((o, i) => `<th class="n">Seat ${i + 1} (${Math.round(o * 100)}%)</th>`).join('')}<th>Own-pick slot odds</th><th class="n">Exp slot</th></tr></thead><tbody>
  ${lg.teams.map((t) => { const s = S.fc.sim.get(t.rosterId); return `<tr class="${t.rosterId === S.myId ? 'me' : ''}"><td><b>${esc(t.name)}</b></td><td class="n">${pct(s.playoffProb)}</td>${s.lotRankDist.map((x) => `<td class="n">${pct(x)}</td>`).join('')}<td>${distBars(s.slotDist)}</td><td class="n">${s.expSlot.toFixed(2)}</td></tr>`; }).join('')}</tbody></table></div></section>
  ${[...new Set(lg.picks.map((p) => p.season))].map((s, i) => `<section class="card"><h2>${s} draft ${i ? tag(`regressed ${Math.round((1 - (S.A.futureRegression[i] ?? 0.25)) * 100)}% toward even odds`, 'warn') : ''}</h2>${picksTable(lg.picks.filter((p) => p.season === s), S.fc.sim)}</section>`).join('')}`;
};

VIEW.ideas = () => {
  if (!S.ideas) S.ideas = suggestTrades(S.lg, S.myId, S.A, S.fc);
  return `<section class="card"><h2>Star acquisition ideas</h2><p class="mut">Scenarios, not predictions. Each offer is led by one real centerpiece with at most one sweetener, and must raise your starting lineup. “Plausible” means the model can see a reason for the other side; managers value players differently, so treat these as conversation starters.</p></section>
  ${S.ideas.map((x, i) => `<section class="card idea"><div class="ihead"><div><h3>Get ${esc(x.target.name)} <span class="mut">from ${esc(x.them.name)}</span></h3><div>Give <b>${esc(x.centerpiece.name)}</b>${x.sweetener ? ` + ${esc(x.sweetener.label)}` : ''}</div></div><div>${tag(x.plaus, x.plaus === 'Plausible' ? 'ok' : 'warn')} ${x.overpay ? tag('possible overpay', 'bad') : ''} ${tag(x.contending ? 'they: contending' : x.rebuilding ? 'they: rebuilding' : 'they: bubble')}</div></div>
  <div class="kpis sm"><div class="kpi"><span>Your lineup</span><b class="${cls(x.myLineup)}">${sgn(x.myLineup)}/wk</b></div><div class="kpi"><span>Your dynasty (context)</span><b class="${cls(x.myDynasty)}">${sgn(x.myDynasty, 0)}</b></div><div class="kpi"><span>Their lineup</span><b class="${cls(x.theirLineup)}">${sgn(x.theirLineup)}/wk</b></div><div class="kpi"><span>Their dynasty (context)</span><b class="${cls(x.theirDynasty)}">${sgn(x.theirDynasty, 0)}</b></div></div>
  <p><b>Why it helps you.</b> ${esc(x.whyMe)}</p><p><b>Why they might consider it.</b> ${esc(x.whyThem)}</p>
  <p class="mut sm">Target DV ${f0(x.target.dv)} (${f0(x.target.dvLo)}–${f0(x.target.dvHi)}) · your package, adjusted ${f0(x.adjGive)}.</p><button data-idea="${i}">Open in Trade Studio (full simulation + pick repricing)</button></section>`).join('') || '<section class="card"><p>No starter-led offer clears the bar right now. Loosen the assumptions in Model &amp; Data or check the Dashboard upgrade list.</p></section>'}`;
};

VIEW.news = () => {
  const lg = S.lg, all = [...lg.players.values()];
  const row = (p) => `<tr><td>${pname(p)}</td><td>${lg.ownerOf.has(p.id) ? esc(T(lg.ownerOf.get(p.id)).name) : '<span class="mut">FA</span>'}</td><td>${esc(p.injuryNote || (p.injury ? '' : 'No injury designation'))}${p.injuryStart ? ` <span class="mut">since ${esc(p.injuryStart)}</span>` : ''}</td><td class="mut">${ago(p.newsUpdated)}</td><td><a target="_blank" rel="noopener" href="https://news.google.com/search?q=${encodeURIComponent(p.name + ' NBA')}">headlines ↗</a></td></tr>`;
  const mine = all.filter((p) => lg.ownerOf.get(p.id) === S.myId && p.newsUpdated).sort((a, b) => b.newsUpdated - a.newsUpdated).slice(0, 25);
  const inj = all.filter((p) => p.injury && lg.ownerOf.has(p.id) && lg.ownerOf.get(p.id) !== S.myId).sort((a, b) => (b.newsUpdated || 0) - (a.newsUpdated || 0)).slice(0, 30);
  const trend = (arr) => (arr || []).map((x) => ({ p: P(String(x.player_id)), c: x.count })).filter((x) => x.p).slice(0, 12).map((x) => `<tr><td>${pname(x.p)}</td><td>${lg.ownerOf.has(x.p.id) ? esc(T(lg.ownerOf.get(x.p.id)).name) : tag('available', 'ok')}</td><td class="n">${f1(x.p.est.fppg)}</td><td class="n">${x.c.toLocaleString()}</td></tr>`).join('');
  const tx = (lg.raw.transactions || []).filter((x) => x.status === 'complete').sort((a, b) => b.created - a.created).slice(0, 20);
  return `<div class="banner">Sleeper’s public API carries status changes, injury designations, trending adds/drops and league moves — not full news articles. Each player has a headlines link for the story behind the update.</div>
  <section class="card"><h2>Your players — latest updates</h2><div class="tw"><table><thead><tr><th>Player</th><th>Owner</th><th>Status note</th><th>Updated</th><th></th></tr></thead><tbody>${mine.map(row).join('')}</tbody></table></div></section>
  <section class="card"><h2>Injuries around the league</h2><p class="mut">An injured star on someone else’s roster is sometimes the cheapest moment to ask.</p><div class="tw"><table><thead><tr><th>Player</th><th>Owner</th><th>Status note</th><th>Updated</th><th></th></tr></thead><tbody>${inj.map(row).join('')}</tbody></table></div></section>
  <div class="grid2"><section class="card"><h2>Trending adds (48h, all Sleeper)</h2><div class="tw"><table><thead><tr><th>Player</th><th>In BBN</th><th class="n">FPPG</th><th class="n">Adds</th></tr></thead><tbody>${trend(lg.raw.trendingAdd) || '<tr><td class="mut">Unavailable</td></tr>'}</tbody></table></div></section>
  <section class="card"><h2>Trending drops</h2><div class="tw"><table><thead><tr><th>Player</th><th>In BBN</th><th class="n">FPPG</th><th class="n">Drops</th></tr></thead><tbody>${trend(lg.raw.trendingDrop) || '<tr><td class="mut">Unavailable</td></tr>'}</tbody></table></div></section></div>
  <section class="card"><h2>League activity</h2>${tx.map((x) => { const adds = Object.entries(x.adds || {}), drops = Object.entries(x.drops || {}); return `<div class="tx"><span class="mut">${new Date(x.created).toLocaleDateString()}</span> ${tag(x.type.replace('_', ' '))} ${x.type === 'trade' ? x.roster_ids.map((rid) => `<b>${esc(T(rid)?.name)}</b> got ${esc([...adds.filter(([, v]) => v === rid).map(([id]) => P(id)?.name || id), ...(x.draft_picks || []).filter((p) => p.owner_id === rid).map((p) => `${p.season} R${p.round}`)].join(', '))}`).join(' · ') : `<b>${esc(T(x.roster_ids[0])?.name)}</b>${adds.length ? ' added ' + esc(adds.map(([id]) => P(id)?.name || id).join(', ')) : ''}${drops.length ? ' dropped ' + esc(drops.map(([id]) => P(id)?.name || id).join(', ')) : ''}`}</div>`; }).join('') || '<p class="mut">No activity loaded.</p>'}</section>`;
};

VIEW.ai = () => `<section class="card"><h2>Connect your Grok bot</h2>
  <p class="mut">Two ways to use it. <b>Copy briefing</b> works with any chatbot and needs no key. <b>Direct connection</b> calls an OpenAI-compatible chat endpoint (xAI’s Grok API by default) from your browser with your own API key. The key is stored only in this browser and sent only to the URL below. <b>Not yet verified:</b> I could not test a live Grok call without your key, and some providers block browser calls — if Ask fails, use Copy briefing.</p>
  <div class="row"><button id="copyBrief" class="primary">Copy league briefing</button><span id="copymsg" class="mut"></span></div>
  <div class="form"><label>API base URL <input id="gUrl" value="${esc(S.grok.baseUrl)}"></label><label>Model name <input id="gModel" value="${esc(S.grok.model)}" placeholder="exact model ID from your xAI console"></label><label>API key <input id="gKey" type="password" value="${esc(S.grok.apiKey)}" placeholder="stored in this browser only"></label></div>
  <textarea id="gQ" rows="3" placeholder="e.g. Which of my veterans should I sell before the deadline, and to whom?"></textarea>
  <div class="row"><button id="gAsk">Ask</button><span id="gmsg" class="mut"></span></div>
  ${S.chat.map((m) => `<div class="chat ${m.role}"><b>${m.role === 'user' ? 'You' : 'Assistant'}</b><div>${esc(m.text).replace(/\n/g, '<br>')}</div></div>`).join('')}</section>`;

const ASSUME = [
  ['lockInSkill', 'Lock-In skill (0 = random game, 0.63 = perfect)', 0, 1, 0.05], ['statsPriorGames', 'Games of trust given to the projection', 0, 40, 1], ['defaultCV', 'Default volatility (share of mean) when no game logs', 0.1, 0.6, 0.02],
  ['availOut', 'Weekly availability while “Out”', 0, 1, 0.05], ['outWeeks', 'Assumed weeks missed when “Out”', 0, 14, 1], ['irWeeks', 'Assumed weeks missed on IR', 0, 20, 1],
  ['horizonYears', 'Dynasty horizon (seasons)', 1, 8, 1], ['discount', 'Yearly discount on future seasons', 0.5, 1, 0.01], ['ageCurveStrength', 'Age-curve strength (0 = ignore age)', 0, 2, 0.1], ['replacementRank', 'Replacement level (player rank)', 60, 160, 2],
  ['consolidation', 'Package discount per extra piece', 0.4, 1, 0.05], ['depthCredit', 'Credit for bench depth', 0, 0.5, 0.02], ['teamUncertainty', 'Team-strength uncertainty in season sim', 0, 0.2, 0.01], ['maxPfUplift', 'Max PF ÷ actual PF', 1, 1.4, 0.01], ['sims', 'Simulated seasons', 500, 10000, 500], ['firstOfficialWeek', 'First official week', 1, 20, 1],
];
VIEW.model = () => {
  const lg = S.lg, src = { blend: 0, proj: 0, stats: 0, prev: 0, override: 0, none: 0 }, rost = [...lg.ownerOf.keys()].map(P).filter(Boolean);
  rost.forEach((p) => src[p.est.source]++);
  const withLogs = rost.filter((p) => p.games.length >= 5).length;
  return `<section class="card"><h2>How the model works</h2><ol class="expl">
  <li><b>Fantasy points per game.</b> Each stat line is scored with your league’s Sleeper settings (${Object.entries(lg.scoring).map(([k, v]) => `${k} ${v}`).join(', ')}). The estimate blends this season’s per-game stats with Sleeper’s Rotowire projection and last season; the more games played, the more weight on this season. Your overrides and CSV imports win over everything.</li>
  <li><b>Lock-In.</b> Each starter counts one game a week, chosen by you. Locked value = mean + skill × game-to-game spread. Missing a few games matters less than in total-points formats, so durability is a mild penalty.</li>
  <li><b>Injuries.</b> Status lowers this week’s availability and an assumed number of weeks, then the player returns to normal. Future seasons are untouched, so a hurt star keeps his dynasty value.</li>
  <li><b>Dynasty value (DV).</b> Locked points above replacement level, aged along a generic curve, discounted per year, summed over the horizon. It is a model estimate in fantasy points — never a market price.</li>
  <li><b>Trades.</b> Both teams’ legal nine-man lineups are re-optimized before and after. A second measure re-values each <i>roster</i> by what it can actually start over the horizon, so two bench players cannot add up to a star. The naive sum is displayed only as a contrast.</li>
  <li><b>Picks.</b> Thousands of seasons are simulated from team strength, the real remaining schedule and your lottery rules. A pick’s slot odds follow its original team — and are recomputed after any proposed trade.</li></ol></section>
  <section class="card"><h2>Data coverage</h2><div class="tw"><table><thead><tr><th>Source</th><th>Status</th><th>Detail</th></tr></thead><tbody>${S.coverage.map((c) => `<tr><td>${esc(c.label)} ${c.documented ? '' : tag('undocumented endpoint', 'warn')}</td><td>${tag(c.ok ? 'loaded' : 'failed', c.ok ? 'ok' : 'bad')}</td><td class="mut">${esc(c.detail)}</td></tr>`).join('')}</tbody></table></div>
  <p>Rostered players (${rost.length}): ${src.blend} blended, ${src.proj} projection only, ${src.stats} stats only, ${src.prev} last season only, ${src.override} your overrides, <b>${src.none} with no data</b> (left blank, never guessed). Game-log volatility for ${withLogs}; the rest use the default assumption.</p></section>
  <section class="card"><h2>League rules — verified vs. assumed</h2><div class="tw"><table><thead><tr><th>Rule</th><th>Value used</th><th>Source</th></tr></thead><tbody>
  ${[['Teams / playoff teams', `${lg.nTeams} / ${lg.playoffTeams}`, 'Sleeper', 1], ['Starting slots', lg.slots.join(', '), 'Sleeper', 1], ['Scoring weights', 'see above — matched Sleeper’s locked scores exactly in testing', 'Sleeper', 1], ['Roster capacity', `${lg.rosterCap} (bench, ${lg.settings.reserve_slots} IR, ${lg.settings.taxi_slots} taxi)`, 'Sleeper', 1], ['Rookie draft rounds', lg.settings.draft_rounds, 'Sleeper', 1], ['Playoffs start', `week ${lg.playoffStart}`, 'Sleeper', 1], ['Weeks 1–6 excluded; Week 6 Max PF baselines', Object.entries(S.user.baselines || BBN_BASELINES).map(([k, v]) => `${k}: ${v}`).join(', '), 'You (from the tracker)', 2], ['First-pick odds', S.A.lotteryOdds.map((o) => o * 100 + '%').join(', '), 'You', 2], ['Which team gets 35%', 'lowest Official Max PF', 'ASSUMED', 0], ['Picks 2–4', S.A.lotteryMode === 'sequential' ? 'drawn in turn with the same weights' : 'by Max PF order after pick 1', 'ASSUMED', 0], ['Picks 5–8', '4th place → 5 … champion → 8', 'You (order assumed)', 0], ['Rounds 2–3 order', 'same as round 1', 'ASSUMED', 0], ['Standings tiebreak', 'wins, then points for', 'ASSUMED (Sleeper default)', 0], ['Taxi / IR eligibility, trade deadline, pick-trading limits', 'not modeled', 'UNVERIFIED', 0]].map(([a, b, c, k]) => `<tr><td>${a}</td><td>${esc(b)}</td><td>${tag(c, k === 1 ? 'ok' : k === 2 ? '' : 'warn')}</td></tr>`).join('')}</tbody></table></div>
  <p class="mut">The constitution and commissioner tracker could not be opened (permission denied), so anything marked ASSUMED or UNVERIFIED still needs checking against them.</p>
  <label>Picks 2–4 rule <select id="lotMode"><option value="sequential" ${S.A.lotteryMode === 'sequential' ? 'selected' : ''}>Weighted draw for each pick</option><option value="first-only" ${S.A.lotteryMode === 'first-only' ? 'selected' : ''}>Only pick 1 is drawn; rest by Max PF</option></select></label></section>
  <section class="card"><h2>Commissioner corrections</h2><p class="mut">Sleeper does not publish Official Max PF. Enter the commissioner’s numbers to replace the provisional proxy; leave blank to keep the proxy. Record fields override the computed week-${lg.firstOfficial}+ record.</p>
  <div class="tw"><table><thead><tr><th>Team</th><th class="n">Week 6 baseline</th><th class="n">Sleeper Max PF</th><th>Proxy</th><th>Official Max PF</th><th>W</th><th>L</th></tr></thead><tbody>
  ${lg.teams.map((t) => { const s = lg.standings.get(t.rosterId), c = S.user.corrections[t.rosterId] || {}; return `<tr><td><b>${esc(t.name)}</b> #${t.rosterId}</td><td class="n"><input class="ov" data-base="${t.rosterId}" value="${s.baseline ?? ''}"></td><td class="n">${f1(s.sleeperMaxPf)}</td><td class="sm">${esc(s.maxPfNote)}</td>${['maxPf', 'wins', 'losses'].map((k) => `<td><input class="ov" data-corr="${t.rosterId}" data-k="${k}" value="${c[k] ?? ''}" placeholder="—"></td>`).join('')}</tr>`; }).join('')}</tbody></table></div></section>
  <section class="card"><h2>Assumptions you can adjust</h2><div class="assume">${ASSUME.map(([k, l, mn, mx, st]) => `<label>${l}<input type="number" data-a="${k}" min="${mn}" max="${mx}" step="${st}" value="${S.A[k]}"></label>`).join('')}
  <label>Start taxi-squad players in lineups<select data-a="startTaxi"><option value="false" ${S.A.startTaxi ? '' : 'selected'}>No</option><option value="true" ${S.A.startTaxi ? 'selected' : ''}>Yes</option></select></label></div>
  <div class="row"><button id="resetA">Reset to defaults</button></div></section>`;
};

// ---------- events ----------
document.addEventListener('click', async (e) => {
  const t = e.target;
  if (t.id === 'sync') { S.leagueId = $('#lid').value; persist(); return sync(); }
  if (t.dataset.tab) { S.tab = t.dataset.tab; return render(); }
  if (t.dataset.sort) { if (S.pl.sort === t.dataset.sort) S.pl.dir *= -1; else { S.pl.sort = t.dataset.sort; S.pl.dir = t.dataset.sort === 'name' || t.dataset.sort === 'age' ? 1 : -1; } return render(); }
  if (t.id === 'evalTrade') { t.textContent = 'Simulating…'; await new Promise((r) => setTimeout(r, 20)); S.trade.result = evaluateTrade(S.lg, S.trade, S.A, S.fc); return render(); }
  if (t.id === 'clearTrade') { S.trade.aGives = { players: [], picks: [] }; S.trade.bGives = { players: [], picks: [] }; S.trade.result = null; return render(); }
  if (t.dataset.idea) { const x = S.ideas[+t.dataset.idea].trade; Object.assign(S.trade, JSON.parse(JSON.stringify(x)), { incoming: false }); S.trade.result = evaluateTrade(S.lg, S.trade, S.A, S.fc); S.tab = 'trade'; render(); return window.scrollTo(0, 0); }
  if (t.dataset.undo) { const x = (S.lg.raw.transactions || []).filter((y) => y.type === 'trade' && y.status === 'complete').sort((a, b) => b.created - a.created)[+t.dataset.undo]; const [ra, rb] = x.roster_ids; const has = (rid, id) => T(rid).playerIds.includes(id); const pk = (rid) => (x.draft_picks || []).filter((p) => p.owner_id === rid).map((p) => `${p.season}-${p.round}-${p.roster_id}`).filter((k) => S.lg.picks.some((q) => q.key === k && q.ownerRosterId === rid)); Object.assign(S.trade, { a: ra, b: rb, incoming: false, aGives: { players: Object.entries(x.adds).filter(([id, v]) => v === ra && has(ra, id)).map(([id]) => id), picks: pk(ra) }, bGives: { players: Object.entries(x.adds).filter(([id, v]) => v === rb && has(rb, id)).map(([id]) => id), picks: pk(rb) } }); S.trade.result = evaluateTrade(S.lg, S.trade, S.A, S.fc); render(); return window.scrollTo(0, 0); }
  if (t.id === 'csvgo') { const file = $('#csvfile').files[0]; const text = file ? await file.text() : $('#csv').value; const { matched, unmatched } = parseProjectionCsv(text, S.lg.players); for (const [id, v] of Object.entries(matched)) S.user.overrides[id] = { v, src: 'csv' }; persist(); recompute(); render(); $('#csvmsg').textContent = `Imported ${Object.keys(matched).length}; not matched: ${unmatched.length ? unmatched.slice(0, 8).join(', ') : 'none'}`; return; }
  if (t.id === 'outAddGo') { S.user.injury[$('#outAdd').value] = 99; persist(); recompute(); return render(); }
  if (t.id === 'ovclear') { S.user.overrides = {}; persist(); recompute(); return render(); }
  if (t.id === 'resetA') { S.A = { ...DEFAULTS }; persist(); recompute(); return render(); }
  if (t.id === 'copyBrief') { const b = buildBriefing(S.lg, S.fc, S.myId, S.A); try { await navigator.clipboard.writeText(b); $('#copymsg').textContent = `Copied (${b.length.toLocaleString()} characters). Paste it into Grok, then ask your question.`; } catch { $('#gQ').value = b; $('#copymsg').textContent = 'Clipboard blocked — the briefing is in the box below; select all and copy.'; } return; }
  if (t.id === 'gAsk') { S.grok = { baseUrl: $('#gUrl').value.trim(), model: $('#gModel').value.trim(), apiKey: $('#gKey').value.trim() }; persist(); const q = $('#gQ').value.trim(); if (!q || !S.grok.apiKey || !S.grok.model) { $('#gmsg').textContent = 'Add a question, model name and API key first.'; return; } $('#gmsg').textContent = 'Asking…'; try { const a = await askAssistant(S.grok, buildBriefing(S.lg, S.fc, S.myId, S.A), q); S.chat.unshift({ role: 'assistant', text: a }, { role: 'user', text: q }); render(); } catch (err) { $('#gmsg').textContent = `Failed: ${err.message}. You can still use Copy league briefing.`; } }
});
document.addEventListener('change', (e) => {
  const t = e.target, d = t.dataset;
  if (t.id === 'me') { S.myId = +t.value; S.trade.a = S.myId; persist(); recompute(); return render(); }
  if (t.id === 'auto') { S.auto = t.checked; persist(); return; }
  if (t.id === 'outTeam') { S.outTeam = +t.value; return render(); }
  if (d.out) { if (t.value === '') delete S.user.injury[d.out]; else S.user.injury[d.out] = +t.value; persist(); recompute(); return render(); }
  if (t.id === 'pf') { S.pl.filter = t.value; return render(); }
  if (t.id === 'incoming') { S.trade.incoming = t.checked; return render(); }
  if (t.id === 'lotMode') { S.A.lotteryMode = t.value; persist(); recompute(); return render(); }
  if (d.team) { S.trade[d.team] = +t.value; if (S.trade.a === S.trade.b) S.trade[d.team === 'a' ? 'b' : 'a'] = S.lg.teams.find((x) => x.rosterId !== +t.value).rosterId; S.trade.aGives = { players: [], picks: [] }; S.trade.bGives = { players: [], picks: [] }; S.trade.result = null; return render(); }
  if (d.side) { const g = S.trade[d.side], k = d.player ? 'players' : 'picks', v = d.player || d.pick; g[k] = t.checked ? [...g[k], v] : g[k].filter((x) => x !== v); S.trade.result = null; return render(); }
  if (d.ov) { const v = parseFloat(t.value); if (isFinite(v)) S.user.overrides[d.ov] = { v, src: 'manual' }; else delete S.user.overrides[d.ov]; persist(); recompute(); return render(); }
  if (d.corr) { const c = (S.user.corrections[d.corr] = S.user.corrections[d.corr] || {}); if (t.value.trim() === '' || !isFinite(+t.value)) delete c[d.k]; else c[d.k] = +t.value; persist(); recompute(); return render(); }
  if (d.base) { S.user.baselines = { ...(S.user.baselines || (S.leagueId === BBN_LEAGUE_ID ? BBN_BASELINES : {})) }; if (t.value.trim() === '' || !isFinite(+t.value)) delete S.user.baselines[d.base]; else S.user.baselines[d.base] = +t.value; persist(); recompute(); return render(); }
  if (d.a) { S.A[d.a] = t.tagName === 'SELECT' ? t.value === 'true' : +t.value; persist(); recompute(); return render(); }
});
let qT; document.addEventListener('input', (e) => { if (e.target.id === 'pq') { S.pl.q = e.target.value; clearTimeout(qT); qT = setTimeout(() => { render(); const el = $('#pq'); el.focus(); el.setSelectionRange(el.value.length, el.value.length); }, 250); } });

render(); sync();
