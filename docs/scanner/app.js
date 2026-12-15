"use strict";
const DATA_URL = "./scanner.json";
const POLL_MS = 60000;
const STALE_MS = 30 * 60 * 1000;
const state = {data: null, loading: true, error: false, fetching: false, tab: "live", sig: "", viewKey: "", fetchedAt: 0};

const REFRESH_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.2-5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M20 4.5V9h-4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const TITLES = {live: "Setup Scanner", calls: "Calls", record: "Record", levels: "Levels"};

function esc(v) { return String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[c])); }
function isNum(v) { return v !== null && v !== undefined && v !== "" && typeof v !== "boolean" && Number.isFinite(Number(v)); }
function fmtPx(v) {
  if (!isNum(v)) return "–";
  const n = Number(v), a = Math.abs(n);
  const max = a >= 10000 ? 1 : a >= 100 ? 2 : a >= 1 ? 2 : 4;
  return n.toLocaleString("en-US", {minimumFractionDigits: 0, maximumFractionDigits: max});
}
function fmtPts(v) {
  if (!isNum(v)) return "–";
  const n = Math.abs(Number(v));
  return n.toLocaleString("en-US", {maximumFractionDigits: n >= 100 ? 0 : 1, minimumFractionDigits: 0}) + " pts";
}
function fmtPct(v) {
  if (!isNum(v)) return "–";
  const n = Number(v), b = Math.abs(n).toFixed(1);
  return (n > 0 ? "+" : n < 0 ? "−" : "") + b + "%";
}
function fmtR(v) {
  if (!isNum(v)) return "–";
  const n = Number(v), b = (Math.round(Math.abs(n) * 100) / 100).toString();
  return (n > 0 ? "+" : n < 0 ? "−" : "") + b + "R";
}
function etShort(s) { // "2026-12-15 09:00 ET" -> "Dec 15 09:00 ET"
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}:\d{2})/.exec(s || "");
  if (!m) return s || "–";
  const mon = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m[2]) - 1];
  return mon + " " + Number(m[3]) + " " + m[4] + " ET";
}
function ageInfo(iso, now) {
  const t = Date.parse(iso || "");
  const clock = now == null ? Date.now() : now;
  if (!Number.isFinite(t)) return {text: "Last update unknown", stale: true, mins: null};
  const mins = Math.max(0, Math.floor((clock - t) / 60000));
  let text = mins <= 0 ? "Last update just now" : mins < 120 ? "Last update " + mins + " min ago" : "Last update " + Math.floor(mins / 60) + " h ago";
  return {text, stale: clock - t > STALE_MS, mins};
}
// Trend age = closed 1h bars since the 1h Supertrend (10,3) flipped. INFO ONLY: a label, never part of the gate or any rule.
function tagShort(t) { return t === "mature" ? "mature" : String(t || "").replace(/[()]/g, ""); }
function trendTxt(s) { return isNum(s.trend_age_h) ? "Trend age " + s.trend_age_h + "h · " + tagShort(s.trend_tag) : ""; }
function pill(cls, text) { return '<span class="pill ' + cls + '">' + esc(text) + "</span>"; }
function stCls(d) { return d === "bull" ? "up" : d === "bear" ? "down" : ""; }
function stWord(d) { return d === "bull" ? "Bullish" : d === "bear" ? "Bearish" : "n/a"; }

const STATUS = {
  open: {label: "ACTIVE", cls: "ready", note: "Entered at signal; TP1 not reached yet"},
  tp1_hit: {label: "RUNNER LIVE", cls: "ready", note: "TP1 hit (50% off); runner still open"},
  runner_hit: {label: "RUNNER HIT", cls: "ready", note: "Runner target reached"},
  stopped: {label: "STOPPED", cls: "stop", note: "Stop hit"},
};
function badgeOf(s) {
  if (s.skip) return {label: "SKIP", cls: "skip"};
  const m = STATUS[s.status];
  return m ? m : {label: String(s.status || "?").toUpperCase(), cls: "neutral"};
}

function oddsHtml(o) {
  if (!o) return '<div class="odds none-odds">Odds unavailable for this setup.</div>';
  const strong = o.verdict === "strong", edge = o.verdict === "edge";
  const lab = strong ? "STRONG" : edge ? "EDGE" : "WEAK (coin-flip)";
  const cls = strong ? "strong" : edge ? "edge" : "weak";
  return '<div class="odds"><div class="odds-top"><span class="odds-pct">' + esc(o.tp1_before_stop_pct) + '%</span>'
    + '<span class="odds-t">hit TP1 before the stop</span><span class="vd ' + cls + '">' + lab + "</span></div>"
    + '<div class="odds-sub">n=' + esc(o.n) + " similar setups (" + esc(o.label) + ") · 90% range " + esc(o.wilson90_pct[0]) + "–" + esc(o.wilson90_pct[1])
    + "% · break-even " + esc(o.breakeven_pct) + "% · runner " + esc(o.runner_R) + "R reached " + esc(o.runner_hit_pct) + "% · avg " + fmtR(o.avg_R)
    + (o.small_sample ? " · SMALL SAMPLE" : "") + (o.dropped && o.dropped.length ? " · dropped filters: " + esc(o.dropped.join(", ")) : "")
    + ". History to " + esc(o.data_to) + ".</div></div>";
}

function planHtml(s) {
  const kv = (k, v, sub) => '<div class="pk"><div class="k">' + k + '</div><div class="pv">' + v + (sub ? '<small>' + sub + "</small>" : "") + "</div></div>";
  return '<div class="plan">'
    + kv("Entry", fmtPx(s.entry))
    + kv("Stop", fmtPx(s.stop), fmtPts(s.stop_pts) + " (" + esc(s.stop_pct) + "%)")
    + kv("TP1 · 1R · 50% off", fmtPx(s.tp1), fmtPts(s.stop_pts))
    + kv("After TP1", "Stop → " + fmtPx(s.stop_to_entry_after_tp1), "entry (breakeven)")
    + kv("At +1.5R", "Runner stop → " + fmtPx(s.step_runner_stop_1p0R), "when price hits " + fmtPx(s.step_trigger_1p5R) + " (+1.0R)")
    + kv("Runner target · " + esc(s.runner_R) + "R", fmtPx(s.runner_target), fmtPts(Math.abs(s.entry - s.runner_target)))
    + "</div>";
}

function signalCard(s, opts) {
  const b = badgeOf(s);
  const o = opts || {};
  const lateNote = !s.skip && s.status === "open" && s.late ? '<div class="note warn">LATE: ' + esc(s.late_reason) + ". Do not chase.</div>" : "";
  const skip = s.skip ? '<div class="note skipbox"><b>SKIP</b> · ' + s.skip_reasons.map(esc).join("<br>") + "</div>" : "";
  const gate = '<div class="gate">1h Supertrend at signal: <b class="' + stCls(s.st_1h_at_signal) + '">' + esc(s.st_1h_at_signal) + "</b> · now: <b class=\"" + stCls(s.st_1h_now) + '">' + esc(s.st_1h_now)
    + "</b> · 4h (context): <b class=\"" + stCls(s.st_4h_now) + '">' + esc(s.st_4h_now) + "</b> · day type: <b>" + esc(s.day_type_at_signal || "n/a") + "</b>"
    + (isNum(s.trend_age_h) ? " · <b>" + esc(trendTxt(s)) + "</b> <span>(info only)</span>" : "") + "</div>";
  const head = '<div class="sig-top"><span class="side short">' + esc(s.side) + '</span><span class="sym">' + esc(s.coin) + " " + esc(s.tf) + "</span>"
    + '<span class="stype">' + esc(s.type) + '</span><span class="badge ' + b.cls + '">' + b.label + "</span></div>"
    + '<div class="when-line">Signal bar ' + esc(etShort(s.signal_bar_et)) + " · closed " + esc((s.signal_close_et || "").slice(11, 16)) + " · " + (s.age_hours < 48 ? s.age_hours + " h ago" : Math.round(s.age_hours / 24) + " d ago")
    + (isNum(s.trend_age_h) ? " · " + esc(trendTxt(s)) : "") + "</div>";
  const mini = '<div class="trio"><div><div class="k">Entry</div><span class="v">' + fmtPx(s.entry) + '</span></div><div><div class="k">Stop</div><span class="v">' + fmtPx(s.stop)
    + '</span></div><div><div class="k">Odds</div><span class="v">' + (s.odds ? esc(s.odds.tp1_before_stop_pct) + "%" : "–") + "</span></div></div>";
  if (o.compact) {
    return '<details class="card sig short' + (s.skip ? " is-skip" : "") + '"><summary class="sig-sum">' + head + mini
      + '<div class="rrow"><span class="pts">Stop ' + fmtPts(s.stop_pts) + " · " + esc(s.runner_R) + "R runner · " + esc(STATUS[s.status] ? STATUS[s.status].label.toLowerCase() : s.status) + '</span><span class="chev down"></span></div></summary>'
      + '<div class="fold-body">' + skip + lateNote + planHtml(s) + oddsHtml(s.odds) + gate + "</div></details>";
  }
  return '<article class="card sig short' + (s.skip ? " is-skip" : "") + '"><div class="sig-sum">' + head + "</div>"
    + '<div class="fold-body">' + skip + lateNote + planHtml(s) + oddsHtml(s.odds) + gate + "</div></article>";
}

function coinCard(name, blk, sigs) {
  const h1 = blk.st_h1 || {}, h4 = blk.st_h4 || {}, day = blk.day || {};
  const chgCls = !isNum(blk.change_24h_pct) ? "" : blk.change_24h_pct > 0 ? "up" : blk.change_24h_pct < 0 ? "down" : "";
  const dayCls = day.type === "L2H" ? "down" : day.type === "H2L" ? "up" : "";
  const allowed = blk.short_allowed;
  const ta = blk.trend_age || null;
  const taTxt = ta ? "1h " + (ta.dir === "bull" ? "bullish" : "bearish") + " for " + ta.age_h + "h · " + tagShort(ta.tag) : "";
  const status = allowed
    ? '<div class="shortbar ok">SHORTS ALLOWED · 1h Supertrend bearish, day type ' + esc(day.type) + "</div>"
    : '<div class="shortbar no">SHORTS BLOCKED · ' + (blk.short_notes && blk.short_notes.length ? blk.short_notes.map(esc).join(" · ") : "day type unknown") + "</div>";
  const stRow = (label, st, gateTxt) => '<div class="strow"><div><div class="k">' + label + '</div><div class="stv ' + stCls(st.dir) + '">' + stWord(st.dir) + '</div></div>'
    + '<div class="stflip">flips ' + (st.flips_to === "bull" ? "bullish above " : "bearish below ") + "<b>" + fmtPx(st.flip_level) + "</b><br><span>" + fmtPts(st.dist_pts) + " away" + (gateTxt ? " · " + gateTxt : "") + "</span></div></div>";
  const dayTxt = day.type
    ? '<div class="dayrow"><div><div class="k">Day type</div><div class="stv ' + dayCls + '">' + esc(day.type) + '</div></div><div class="stflip">00:00 ET open <b>' + fmtPx(day.open_0000et) + "</b><br><span>price " + (day.above_open ? "above" : "below") + " open · " + (day.low_before_high ? "low before high" : "high before low")
      + " · " + esc(day.pos_pct) + "% of range</span></div></div>"
    : '<div class="dayrow"><div class="k">Day type</div><div class="none">Not available yet today.</div></div>';
  const rule = '<p class="rule">L2H = price above the 00:00 ET open, low before high, price in the top third of the range. Shorts are skipped on L2H days. H2L and RANGE are tradeable.</p>';
  const active = sigs.filter((s) => !s.resolved && s.age_hours <= 48);
  let sigHtml;
  if (active.length) sigHtml = '<div class="sec">Active signals</div><div class="stack">' + active.map((s) => signalCard(s)).join("") + "</div>";
  else if (sigs.length) sigHtml = '<div class="sec">No active signal · latest</div><div class="stack">' + signalCard(sigs[0], {compact: true}) + "</div>";
  else sigHtml = '<p class="none">No Retest WS signals in the detector window.</p>';
  return '<section class="coinblock"><article class="card coin"><div class="coin-top"><span class="mark">' + esc(name[0]) + '</span><div class="symblock"><div class="sym">' + esc(name)
    + '</div><div class="chg ' + chgCls + '">' + fmtPct(blk.change_24h_pct) + ' 24h</div></div><div class="px">' + fmtPx(blk.price) + "</div></div>"
    + '<div class="pills">' + pill(stCls(h1.dir), "1h ST " + (h1.dir || "n/a") + " (gate)") + pill(stCls(h4.dir), "4h ST " + (h4.dir || "n/a") + " (context)") + pill(dayCls, "Day " + (day.type || "n/a"))
    + (ta ? pill("mixed", "Trend age " + ta.age_h + "h · " + tagShort(ta.tag)) : "") + "</div>"
    + stRow("1h Supertrend (10,3) · the gate", h1, taTxt ? taTxt + " (info only)" : "") + stRow("4h Supertrend · context only", h4, "") + dayTxt + status + rule + "</article>" + sigHtml + "</section>";
}

function liveHtml() {
  const d = state.data;
  const parts = ["BTC", "ETH"].filter((c) => d.coins && d.coins[c]).map((c) => coinCard(c, d.coins[c], d.signals.filter((s) => s.coin === c)));
  const foot = '<p class="foot">Gate: 1h Supertrend (10,3) only. Plan: 50% off at 1R, stop to entry after TP1, at +1.5R the runner stop moves to +1.0R, runner 2R below 1h / 3R on 1h and up. Signals by Retest WS on Hyperliquid candles. Longs are not detected yet.</p>';
  return '<div class="stack">' + (parts.join("") || '<div class="empty card"><p>No coin data in the feed.</p></div>') + "</div>" + foot;
}

function callsHtml() {
  const d = state.data;
  if (!d.signals.length) return '<div class="empty card"><p>No Retest WS signals in the last 48 hours and none open.</p></div>';
  const act = d.signals.filter((s) => !s.resolved);
  const done = d.signals.filter((s) => s.resolved);
  let h = '<p class="foot top">Retest WS signals from the last 48 hours plus anything still open. Tap a card for the full plan.</p>';
  if (act.length) h += '<div class="sec">Open / running (' + act.length + ')</div><div class="stack">' + act.map((s) => signalCard(s, {compact: true})).join("") + "</div>";
  if (done.length) h += '<div class="sec sp">Finished (' + done.length + ")</div><div class=\"stack\">" + done.map((s) => signalCard(s, {compact: true})).join("") + "</div>";
  return h;
}

function recordHtml() {
  const d = state.data, o = d.signal_outcomes_48h_plus_open || {}, r = d.record || {};
  const stat = (k, v) => '<div class="card stat"><div class="k">' + k + '</div><div class="sv">' + v + "</div></div>";
  let h = '<div class="sec">Detector outcomes (last 48 h + open)</div><div class="stats">'
    + stat("Stopped", o.stopped || 0) + stat("TP1 hit", o.tp1_hit || 0) + stat("Runner hit", o.runner_hit || 0) + "</div>"
    + '<p class="foot top">Still open: ' + (o.open || 0) + ". Outcomes are the detector's simulation on real Hyperliquid candles with the standing plan. A short window; not a track record.</p>";
  h += '<div class="sec sp">Paper tracker ($25k paper, R only)</div>';
  if (!r.available) return h + '<div class="empty card"><p>No paper tracker data available.</p></div>';
  const bk = r.books || {};
  const names = {plan: "Plan", plan_trail: "Plan + trail", state: "Market state"};
  h += '<div class="stats">' + Object.keys(names).map((k) => {
    const b = bk[k] || {};
    return '<div class="card stat"><div class="k">' + names[k] + '</div><div class="sv">' + (b.net_R == null ? "–" : fmtR(b.net_R)) + "</div><div class=\"ss\">" + (b.wins || 0) + "/" + (b.closed || 0) + " wins · " + (b.open || 0) + " open</div></div>";
  }).join("") + "</div>";
  const closed = (bk.plan || {}).closed || 0;
  h += '<p class="foot top">Started ' + esc(r.started_et) + " ET · last run " + esc(r.last_run_et) + " ET. " + closed + " closed trades in the plan book so far, so there is no verdict yet (need " + esc(r.min_trades_for_verdict) + "). " + esc(r.note) + "</p>";
  if (r.trades && r.trades.length) {
    h += '<div class="sec sp">Plan book trades</div><div class="card rows">' + r.trades.map((t) => {
      const res = t.status === "closed" ? '<span class="rnum ' + (t.R_net > 0 ? "win" : t.R_net < 0 ? "loss" : "") + '">' + fmtR(t.R_net) + "</span>" : '<span class="rnum">open</span>';
      return '<div class="row"><div class="row-top"><span class="side short">short</span><span class="sym">' + esc(t.coin) + " " + esc(t.tf) + '</span><span class="stype">' + esc(t.setup) + "</span>" + res + "</div>"
        + '<div class="when">In ' + esc(t.entry_et) + " ET @ " + fmtPx(t.entry) + " · stop " + fmtPx(t.stop) + " · TP1 " + fmtPx(t.tp1) + (t.exit_et ? " · out " + esc(t.exit_et) + " (" + esc(t.exit_reason) + ")" : "") + " · day " + esc(t.day_type) + " · gate " + esc(t.gate) + "</div></div>";
    }).join("") + "</div>";
  }
  return h;
}

function levelsHtml() {
  const d = state.data;
  const cards = ["BTC", "ETH", "SOL"].filter((c) => d.coins && d.coins[c]).map((c) => {
    const b = d.coins[c], px = b.price, tr = b.trend || {};
    const above = (b.key_levels || []).filter((l) => l.price > px).sort((a, z) => a.price - z.price).slice(0, 4).reverse();
    const below = (b.key_levels || []).filter((l) => l.price <= px).sort((a, z) => z.price - a.price).slice(0, 4);
    const rows = (list) => list.length ? list.map((l) => '<div class="lv"><span class="lv-px">' + fmtPx(l.price) + '</span><span class="lv-name">' + esc(l.label) + '</span><span class="lv-d">' + fmtPts(Math.abs(l.price - px)) + "</span></div>").join("") : '<p class="none">None nearby.</p>';
    const chgCls = !isNum(b.change_24h_pct) ? "" : b.change_24h_pct > 0 ? "up" : "down";
    const tw = (v) => v === "up" ? "Up" : v === "down" ? "Down" : "Mixed";
    return '<article class="card coin"><div class="coin-top"><span class="mark">' + esc(c[0]) + '</span><div class="symblock"><div class="sym">' + esc(c) + '</div><div class="chg ' + chgCls + '">' + fmtPct(b.change_24h_pct) + '</div></div><div class="px">' + fmtPx(px) + "</div></div>"
      + '<div class="pills">' + pill(tr.h1 || "", "1h EMA " + tw(tr.h1)) + pill(tr.h4 || "", "4h EMA " + tw(tr.h4)) + "</div>"
      + '<div class="k sp2">Above</div>' + rows(above) + '<div class="k sp">Below</div>' + rows(below) + "</article>";
  });
  return '<p class="foot top">Reference levels: round numbers, EMAs, prior-day and session highs/lows, 1h swings. Context only; the Live tab is the system.</p><div class="stack">' + cards.join("") + "</div>";
}

function errorHtml() {
  return '<div class="empty card"><p>Could not load the feed.</p><p class="age-line" data-age></p><button type="button" class="retry" data-act="retry">Try again</button></div>';
}
function viewHtml() {
  if (!state.data) return state.error ? errorHtml() : '<div class="stack"><div class="sk"></div><div class="sk"></div></div>';
  if (state.tab === "calls") return callsHtml();
  if (state.tab === "record") return recordHtml();
  if (state.tab === "levels") return levelsHtml();
  return liveHtml();
}

function paintChrome() {
  const title = document.getElementById("title"); if (title) title.textContent = TITLES[state.tab] || "Setup Scanner";
  const info = state.data ? ageInfo(state.data.updated_at) : {text: state.loading ? "Loading…" : "Last update unknown", stale: !state.loading && state.error};
  const age = document.getElementById("age");
  if (age) { age.textContent = info.text; age.classList.toggle("stale", !!info.stale); }
  const bar = document.getElementById("stale");
  if (bar) {
    const show = state.data && info.stale;
    bar.hidden = !show;
    if (show) bar.textContent = "STALE DATA · the feed is " + (info.mins >= 120 ? Math.floor(info.mins / 60) + " h" : info.mins + " min") + " old (limit 30 min). Prices and signals below may be out of date. Do not trade from this page until it refreshes.";
  }
  document.querySelectorAll(".tabbar button").forEach((b) => { const on = b.dataset.tab === state.tab; b.classList.toggle("on", on); b.setAttribute("aria-selected", on ? "true" : "false"); });
  const dot = document.getElementById("ready-dot");
  if (dot) dot.hidden = !(state.data && state.data.signals.some((s) => !s.resolved && !s.skip && s.status === "open" && s.age_hours <= 48 && !s.late));
  const rb = document.getElementById("refresh") || document.querySelector("[data-act=refresh]");
  if (rb) rb.classList.toggle("spin", !!state.fetching);
}

function render(reset) {
  const main = document.getElementById("main"); if (!main) return;
  const y = main.scrollTop;
  const key = [state.tab, state.data ? "1" : "0", state.error ? "e" : ""].join("|");
  const changed = key !== state.viewKey; state.viewKey = key;
  const openIds = Array.from(main.querySelectorAll("details[open]")).map((el) => el.dataset.k);
  main.innerHTML = '<div class="' + (changed ? "view" : "") + '">' + viewHtml() + "</div>";
  main.scrollTop = reset ? 0 : y;
  paintChrome();
}

async function load() {
  state.fetching = true; paintChrome();
  try {
    const res = await fetch(DATA_URL + "?t=" + Date.now(), {cache: "no-store"});
    if (!res.ok) throw new Error(String(res.status));
    const json = await res.json();
    if (!json || json.version !== 2 || !json.coins || !Array.isArray(json.signals)) throw new Error("shape");
    const sig = JSON.stringify(json);
    const same = sig === state.sig;
    state.data = json; state.sig = sig; state.error = false; state.loading = false;
    state.fetching = false; state.fetchedAt = Date.now();
    if (!same) render(false);
  } catch (err) {
    state.fetching = false; state.loading = false;
    if (!state.data) state.error = true;
    render(false);
  }
  paintChrome();
}

function setTab(t) { state.tab = TITLES[t] ? t : "live"; if (location.hash.slice(1) !== state.tab) history.replaceState(null, "", "#" + state.tab); render(true); }
function onClick(ev) {
  const el = ev.target.closest("[data-act]"); if (!el) return;
  const act = el.dataset.act;
  if (act === "tab") setTab(el.dataset.tab);
  else if (act === "refresh" || act === "retry") load();
}
function bindPull() {
  const main = document.getElementById("main"), ptr = document.getElementById("ptr"); let y0 = null, pull = 0;
  main.addEventListener("touchstart", (e) => { y0 = main.scrollTop <= 0 ? e.touches[0].clientY : null; pull = 0; }, {passive: true});
  main.addEventListener("touchmove", (e) => { if (y0 == null) return; pull = e.touches[0].clientY - y0; ptr.hidden = pull < 24; ptr.textContent = pull > 90 ? "Release to refresh" : "Pull to refresh"; }, {passive: true});
  main.addEventListener("touchend", () => { ptr.hidden = true; if (y0 != null && pull > 90) load(); y0 = null; pull = 0; });
}
function boot() {
  const h = location.hash.slice(1); if (TITLES[h]) state.tab = h;
  document.addEventListener("click", onClick);
  window.addEventListener("hashchange", () => { const t = location.hash.slice(1); if (TITLES[t] && t !== state.tab) setTab(t); });
  bindPull(); paintChrome(); render(true); load();
  setInterval(() => { if (!document.hidden) load(); }, POLL_MS);
  setInterval(paintChrome, 15000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) load(); });
  window.addEventListener("pageshow", () => load());
  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});
}
if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", boot); else boot();
