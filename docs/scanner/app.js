const DATA_URL = "./live.json";
const SAMPLE_URL = "./sample.json";
const POLL_MS = 60000;
const STALE_MS = 10 * 60 * 1000;
// Pinned coins are always listed first; every other symbol in live.json follows in feed order (scanner sorts by 24h volume).
const COINS = ["BTC", "ETH", "SOL"];

const state = {
  data: null,
  sample: false,
  loading: true,
  error: false,
  fetching: false,
  tab: "live",
  detailId: null,
  open: new Set(),
  sig: "",
  chromeMode: "",
  viewKey: "",
  fetchedAt: 0,
};

const REFRESH_SVG = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.2-5.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M20 4.5V9h-4.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const TYPE_LABEL = {
  PDH: "Prev day high",
  PDL: "Prev day low",
  ROUND: "Round",
  SWING_HIGH: "Swing high",
  SWING_LOW: "Swing low",
  FVG: "Fair value gap",
  LIQUIDITY: "Liquidity",
  EMA: "EMA",
};

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function isNum(value) {
  if (value === null || value === undefined || value === "" || value === true || value === false) return false;
  return Number.isFinite(Number(value));
}

function humanize(value) {
  const known = {
    trend_down: "Trend down",
    trend_up: "Trend up",
    range: "Range",
    relief_bounce: "Relief bounce",
  };
  const raw = String(value ?? "").trim();
  if (!raw) return "";
  if (known[raw]) return known[raw];
  return raw.replace(/[_-]+/g, " ").replace(/\b([a-z])/g, (m) => m.toUpperCase());
}

function fmtPx(value) {
  if (!isNum(value)) return "–";
  const n = Number(value);
  const abs = Math.abs(n);
  let lo = 2;
  let hi = 2;
  if (abs >= 1000) { lo = hi = Math.abs(n - Math.round(n)) < 1e-6 ? 0 : 1; }
  else if (abs >= 100) { lo = hi = 2; }
  else if (abs >= 10) { lo = 2; hi = 3; }
  else if (abs >= 1) { lo = 2; hi = 4; }
  else if (abs > 0) {
    // sub-$1 coins (XRP, STRK, kPEPE...): keep about 5 significant figures so entry/stop/TP stay distinct
    lo = 4;
    hi = Math.min(6, Math.max(4, 4 - Math.floor(Math.log10(abs))));
  }
  return n.toLocaleString("en-US", {minimumFractionDigits: lo, maximumFractionDigits: hi});
}

function fmtPts(value) {
  if (!isNum(value)) return "–";
  const n = Math.abs(Number(value));
  const digits = n >= 100 ? 0 : n >= 10 ? 1 : 2;
  return n.toLocaleString("en-US", {maximumFractionDigits: digits, minimumFractionDigits: 0});
}

function fmtDist(level, price) {
  if (!isNum(level) || !isNum(price)) return "–";
  return fmtPts(Math.abs(Number(level) - Number(price))) + " pts";
}

function fmtPct(value) {
  if (!isNum(value)) return "–";
  const n = Number(value);
  const body = Math.abs(n).toFixed(1).replace(/\.0$/, "");
  if (n > 0) return "+" + body + "%";
  if (n < 0) return "−" + body + "%";
  return "0%";
}

function fmtR(value, signed) {
  if (!isNum(value)) return "–";
  const n = Number(value);
  const body = (Math.round(Math.abs(n) * 10) / 10).toFixed(1).replace(/\.0$/, "");
  if (!signed) return body + "R";
  if (n > 0) return "+" + body + "R";
  if (n < 0) return "−" + body + "R";
  return "0R";
}

function fmtWin(value) {
  if (!isNum(value)) return "–";
  let n = Number(value);
  if (n > 0 && n <= 1) n *= 100;
  const rounded = Math.round(n * 10) / 10;
  const body = Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  return body + "%";
}

function fmtSize(value) {
  if (value === null || value === undefined || value === "") return "–";
  if (typeof value === "number") return isNum(value) ? fmtPx(value) : "–";
  if (typeof value === "object") return "–";
  return String(value);
}

function fmtTime(iso) {
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return "–";
  const text = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }).format(t);
  return text + " ET";
}

function timeValue(iso) {
  const t = Date.parse(iso || "");
  return Number.isFinite(t) ? t : 0;
}

function ageInfo(iso, now) {
  const clock = now == null ? Date.now() : now;
  const t = Date.parse(iso || "");
  if (!Number.isFinite(t)) return {text: "Last update unknown", stale: false, mins: null};
  const mins = Math.max(0, Math.floor((clock - t) / 60000));
  const text = mins <= 0 ? "Last update just now" : "Last update " + mins + " min ago";
  return {text, stale: clock - t > STALE_MS, mins};
}

function passState(value) {
  if (value === true || value === 1 || value === "true") return "pass";
  if (value === false || value === 0 || value === "false") return "fail";
  return "pend";
}

function scoreOf(checks) {
  const list = Array.isArray(checks) ? checks.filter((item) => item && typeof item === "object") : [];
  const met = list.filter((item) => passState(item.pass) === "pass").length;
  return {
    met,
    total: list.length,
    label: list.length ? met + "/" + list.length + " met" : "No checks",
  };
}


function warningList(item) {
  const list = Array.isArray(item && item.warnings) ? item.warnings.filter((w) => w && typeof w === "object") : [];
  return list.filter((w) => w.id || w.reason);
}

function warningsHtml(item, detailed) {
  const list = warningList(item);
  const counted = isNum(item && item.warning_count) ? Number(item.warning_count) : list.length;
  const n = list.length || counted;
  if (!n) return "";
  const label = n + " warning" + (n === 1 ? "" : "s");
  const chips = list.map((w) => '<span class="warn-chip">' + esc(w.id || "WARNING") + "</span>").join("");
  const reasons = detailed && list.length
    ? '<ul class="warn-reasons">' + list.map((w) => "<li><strong>" + esc(w.id || "") + "</strong> " + esc(w.reason || "") + "</li>").join("") + "</ul>"
    : "";
  return '<div class="warn-row"><span class="warn-count">' + esc(label) + "</span>" + chips + "</div>" + reasons;
}

function groupChecks(checks) {
  const list = Array.isArray(checks) ? checks.filter((item) => item && typeof item === "object") : [];
  if (!list.length) return [];
  const named = list.some((item) => item.group);
  if (!named) return [{name: "", items: list}];
  const order = [];
  const map = new Map();
  list.forEach((item) => {
    const name = item.group ? String(item.group) : "Other";
    if (!map.has(name)) {
      map.set(name, []);
      order.push(name);
    }
    map.get(name).push(item);
  });
  return order.map((name) => ({name, items: map.get(name)}));
}

function statusRank(status) {
  const u = String(status || "").trim().toUpperCase();
  if (u.startsWith("READY")) return 0;
  if (u.startsWith("WAIT")) return 1;
  if (u.startsWith("WATCH")) return 2;
  return 3;
}

function tierRank(tier) {
  const u = String(tier || "").trim().toUpperCase();
  if (u === "A") return 0;
  if (u === "B") return 1;
  if (u === "C") return 2;
  return 9;
}

function symRank(symbol) {
  const u = String(symbol || "");
  const i = COINS.indexOf(u.toUpperCase());
  if (i !== -1) return i;
  const keys = state.data && state.data.symbols && typeof state.data.symbols === "object" ? Object.keys(state.data.symbols) : [];
  const j = keys.indexOf(u);
  return COINS.length + (j === -1 ? keys.length : j);
}

function watchedNames() {
  const symbols = state.data && state.data.symbols && typeof state.data.symbols === "object" ? Object.keys(state.data.symbols) : [];
  const names = COINS.slice();
  symbols.forEach((n) => { if (!names.includes(n)) names.push(n); });
  return names;
}

function watchedLabel(sep) {
  const names = watchedNames();
  if (names.length <= 3) return names.join(sep);
  return COINS.join(sep) + " +" + (names.length - COINS.length);
}

function isNonFinalStatus(status) {
  const u = String(status || "").trim().toUpperCase();
  if (!u) return false;
  return u.startsWith("READY") || u.startsWith("WAIT") || u.startsWith("WATCH")
    || u.startsWith("FORMING") || u === "PENDING" || u === "CANDIDATE";
}

function statusView(status) {
  const raw = String(status ?? "").trim();
  const u = raw.toUpperCase();
  let kind = "neutral";
  let short = raw ? u : "–";
  if (u.startsWith("READY")) {
    kind = "ready";
    short = "READY";
  } else if (u.startsWith("WAIT")) {
    kind = "wait";
    short = "WAIT";
  } else if (u.startsWith("WATCH") || u.startsWith("FORMING") || u === "PENDING" || u === "CANDIDATE") {
    kind = "watch";
    short = u.startsWith("WATCH") ? "WATCH" : u;
  }
  let note = "";
  const match = raw.match(/^(?:READY|WAIT|WATCH)\s*[–—\-:]\s*(.+)$/i);
  if (match) {
    note = match[1].trim();
    if (note) note = note.charAt(0).toUpperCase() + note.slice(1);
  }
  return {kind, short, note};
}

function sideClass(side) {
  const u = String(side || "").toLowerCase();
  if (u === "long" || u === "short") return u;
  return "na";
}

function coinLetter(symbol) {
  const s = String(symbol || "?").toUpperCase();
  if (s === "BTC") return "B";
  if (s === "ETH") return "E";
  if (s === "SOL") return "S";
  const raw = String(symbol || "?");
  const base = /^k[A-Z]/.test(raw) ? raw.slice(1) : raw;
  return base.toUpperCase().slice(0, 2) || "?";
}

function markHtml(symbol) {
  const t = coinLetter(symbol);
  return '<span class="mark' + (t.length > 1 ? " two" : "") + '">' + esc(t) + "</span>";
}

function labelOf(level) {
  if (level && level.label) return String(level.label);
  const type = String(level && level.type || "").toUpperCase();
  if (TYPE_LABEL[type]) return TYPE_LABEL[type];
  if (level && level.type) return humanize(level.type);
  return "Level";
}

function splitLevels(levels, price) {
  const list = (Array.isArray(levels) ? levels : []).filter((level) => level && isNum(level.price));
  if (!isNum(price)) return {above: list.slice(0, 3), below: []};
  const mark = Number(price);
  const above = list
    .filter((level) => Number(level.price) > mark)
    .sort((a, b) => Number(a.price) - Number(b.price))
    .slice(0, 3)
    .sort((a, b) => Number(b.price) - Number(a.price));
  const below = list
    .filter((level) => Number(level.price) < mark)
    .sort((a, b) => Number(b.price) - Number(a.price))
    .slice(0, 3);
  return {above, below};
}

function candidatesOf(data) {
  const out = [];
  const seen = new Set();
  const symbols = data && data.symbols && typeof data.symbols === "object" ? data.symbols : {};
  Object.keys(symbols).forEach((sym) => {
    const block = symbols[sym];
    const forming = block && Array.isArray(block.forming) ? block.forming : [];
    forming.forEach((item, index) => {
      if (!item || typeof item !== "object") return;
      const id = String(item.id || sym + "-" + index);
      if (seen.has(id)) return;
      seen.add(id);
      out.push(Object.assign({}, item, {id, symbol: item.symbol || sym, _src: "forming"}));
    });
  });
  const calls = data && Array.isArray(data.calls) ? data.calls : [];
  calls.forEach((item, index) => {
    if (!item || typeof item !== "object" || !isNonFinalStatus(item.status)) return;
    const id = String(item.id || "call-" + index);
    if (seen.has(id)) return;
    seen.add(id);
    out.push(Object.assign({}, item, {id, _src: "call"}));
  });
  out.sort((a, b) => {
    const byStatus = statusRank(a.status) - statusRank(b.status);
    if (byStatus) return byStatus;
    const byTier = tierRank(a.tier) - tierRank(b.tier);
    if (byTier) return byTier;
    const bySym = symRank(a.symbol) - symRank(b.symbol);
    if (bySym) return bySym;
    return String(a.id).localeCompare(String(b.id));
  });
  return out;
}

function confirmedOf(data) {
  const calls = data && Array.isArray(data.calls) ? data.calls : [];
  return calls
    .filter((item) => item && typeof item === "object" && !isNonFinalStatus(item.status))
    .map((item, index) => Object.assign({}, item, {id: String(item.id || "call-" + index)}))
    .sort((a, b) => timeValue(b.time) - timeValue(a.time));
}

function gradedOf(data) {
  const rows = data && Array.isArray(data.graded) ? data.graded : [];
  return rows
    .filter((item) => item && typeof item === "object")
    .slice()
    .sort((a, b) => timeValue(b.time) - timeValue(a.time));
}

function findSetup(data, id) {
  return candidatesOf(data).find((item) => item.id === id) || null;
}

function tierHist(data, tier, fallback) {
  const stats = data && data.tier_stats && typeof data.tier_stats === "object" ? data.tier_stats : {};
  const key = String(tier || "");
  const row = stats[key] || stats[key.toUpperCase()] || stats[key.toLowerCase()] || null;
  if (row && typeof row === "object") return row;
  if (fallback && typeof fallback === "object") return fallback;
  return null;
}

function coinBlocks(data) {
  const symbols = data && data.symbols && typeof data.symbols === "object" ? data.symbols : {};
  const names = COINS.slice();
  Object.keys(symbols).forEach((name) => {
    if (!names.includes(name)) names.push(name);
  });
  return names.map((name) => ({
    name,
    block: symbols[name] && typeof symbols[name] === "object" ? symbols[name] : {},
  }));
}

function trendWord(value) {
  const u = String(value || "").toLowerCase();
  if (u === "up") return "Up";
  if (u === "down") return "Down";
  if (u === "mixed") return "Mixed";
  if (!u) return "–";
  return humanize(u);
}

function resultView(result) {
  const u = String(result || "").toLowerCase().replace(/\s+/g, "_");
  if (u === "win") return {kind: "win", label: "Win"};
  if (u === "loss") return {kind: "loss", label: "Loss"};
  if (u === "no_fill" || u === "nofill") return {kind: "mute", label: "No fill"};
  if (u === "open") return {kind: "open", label: "Open"};
  return {kind: "mute", label: result ? humanize(result) : "–"};
}

function ladderSvg(price, above, below) {
  const marks = [];
  above.forEach((level) => marks.push(Number(level.price)));
  below.forEach((level) => marks.push(Number(level.price)));
  if (isNum(price)) marks.push(Number(price));
  if (marks.length < 2) return "";
  const min = Math.min.apply(null, marks);
  const max = Math.max.apply(null, marks);
  const span = max - min || 1;
  const h = 112;
  const w = 28;
  const pad = 8;
  const y = (p) => pad + (1 - (p - min) / span) * (h - pad * 2);
  const mid = w / 2;
  let ticks = "";
  marks.forEach((p) => {
    if (isNum(price) && p === Number(price)) return;
    const yy = y(p).toFixed(1);
    ticks += '<line class="tk" x1="' + (mid - 6) + '" x2="' + (mid + 6) + '" y1="' + yy + '" y2="' + yy + '"/>';
  });
  let dot = "";
  if (isNum(price)) {
    const yy = y(Number(price)).toFixed(1);
    dot = '<circle class="mk" cx="' + mid + '" cy="' + yy + '" r="3.5"/>';
  }
  return '<svg class="ladder" viewBox="0 0 ' + w + " " + h + '" width="' + w + '" height="' + h + '" aria-hidden="true">'
    + '<line class="ax" x1="' + mid + '" x2="' + mid + '" y1="' + pad + '" y2="' + (h - pad) + '"/>'
    + ticks + dot + "</svg>";
}

function levelRows(levels, price) {
  if (!levels.length) return '<p class="none">None nearby</p>';
  return levels.map((level) => (
    '<div class="lv"><span class="lv-px">' + esc(fmtPx(level.price)) + '</span>'
    + '<span class="lv-name">' + esc(labelOf(level)) + '</span>'
    + '<span class="lv-d">' + esc(fmtDist(level.price, price)) + "</span></div>"
  )).join("");
}

function checksHtml(checks) {
  const groups = groupChecks(checks);
  if (!groups.length) return '<p class="pad">No checklist on this setup.</p>';
  return groups.map((group) => {
    const head = group.name ? '<h3 class="gname">' + esc(group.name) + "</h3>" : "";
    const rows = group.items.map((item) => {
      const st = passState(item.pass);
      const mark = st === "pass" ? "✓" : st === "fail" ? "✗" : "…";
      const word = st === "pass" ? "Pass" : st === "fail" ? "Fail" : "Pending";
      const detail = item.detail ? '<div class="cd">' + esc(item.detail) + "</div>" : "";
      return '<div class="check ' + st + '"><span class="mark-ic" aria-hidden="true">' + mark + '</span><div>'
        + '<span class="sr">' + word + '</span>'
        + '<div class="cr">' + esc(item.rule || "Check") + "</div>" + detail + "</div></div>";
    }).join("");
    return head + rows;
  }).join("");
}

function emptyHtml(message) {
  return '<div class="empty">'
    + '<svg class="empty-mark" width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">'
    + '<circle cx="23" cy="23" r="16" fill="none" stroke="#2a3140" stroke-width="1.6"/>'
    + '<circle cx="23" cy="23" r="8" fill="none" stroke="#3a4456" stroke-width="1.6"/>'
    + '<circle cx="23" cy="23" r="2.4" fill="#6ea8fe"/>'
    + "</svg>"
    + "<p>" + esc(message) + '</p>'
    + '<p class="age-line" data-age></p></div>';
}

function signalFace(item, mode) {
  const view = statusView(item.status);
  const score = scoreOf(item.checks);
  const side = sideClass(item.side);
  const tier = esc(String(item.tier || "–").toUpperCase());
  const open = mode !== "link" && state.open.has(item.id);
  const chev = mode === "link" ? "chev" : open ? "chev up" : "chev down";
  const note = view.note ? " · " + esc(view.note) : "";
  const strategy = item.strategy ? esc(item.strategy) + note : (view.note ? esc(view.note) : "");
  const scoreHtml = score.total ? '<span class="score">' + score.met + "/" + score.total + "</span>" : '<span class="score"></span>';
  const time = item.time ? '<div class="when-line">' + esc(fmtTime(item.time)) + "</div>" : "";
  return '<div class="sig-top">'
    + '<span class="side ' + side + '">' + esc(side === "na" ? (item.side || "–") : side) + "</span>"
    + markHtml(item.symbol)
    + '<span class="sym">' + esc(item.symbol || "–") + "</span>"
    + '<span class="tier ' + tier + '">' + tier + "</span>"
    + '<span class="badge ' + view.kind + '">' + esc(view.short) + "</span>"
    + scoreHtml
    + "</div>"
    + (strategy ? '<div class="strat">' + strategy + "</div>" : "")
    + time
    + warningsHtml(item, false)
    + '<div class="trio">'
    + '<div><span class="k">Entry</span><span class="v">' + esc(fmtPx(item.entry)) + "</span></div>"
    + '<div><span class="k">Stop</span><span class="v">' + esc(fmtPx(item.stop)) + "</span></div>"
    + '<div><span class="k">TP</span><span class="v">' + esc(fmtPx(item.tp)) + "</span></div>"
    + "</div>"
    + '<div class="rrow"><span class="r">' + esc(fmtR(item.r)) + "</span>"
    + '<span class="pts">stop ' + esc(fmtPts(item.stop_pts)) + " · tp " + esc(fmtPts(item.tp_pts)) + "</span>"
    + '<span class="' + chev + '" aria-hidden="true"></span></div>';
}

function signalCard(item, mode) {
  const id = esc(item.id);
  const side = sideClass(item.side);
  const open = mode !== "link" && state.open.has(item.id);
  const act = mode === "link" ? "open" : "toggle";
  let extra = "";
  if (mode !== "link") {
    const body = mode === "call" ? callBody(item) : checksHtml(item.checks)
      + '<button type="button" class="linkish" data-act="open" data-id="' + id + '">Full setup</button>';
    extra = '<div class="fold' + (open ? " open" : "") + '"><div class="fold-in"><div class="fold-body">' + body + "</div></div></div>";
  }
  return '<article class="card sig bias-' + side + '">'
    + '<button type="button" class="sig-btn" data-act="' + act + '" data-id="' + id + '" aria-expanded="' + (open ? "true" : "false") + '">'
    + signalFace(item, mode)
    + "</button>" + extra + "</article>";
}

function callBody(item) {
  const hist = tierHist(state.data, item.tier, item.hist);
  const cell = (label, value) => '<div><span class="k">' + esc(label) + "</span><b>" + esc(value) + "</b></div>";
  return '<p class="why">' + esc(item.why || "–") + "</p>" + warningsHtml(item, true) + "<div class=\"kv\">"
    + cell("Invalidation", fmtPx(item.invalidation))
    + cell("Win rate", hist ? fmtWin(hist.win_rate) : "–")
    + cell("Avg R", hist ? fmtR(hist.avg_r, true) : "–")
    + cell("Trades", hist && isNum(hist.trades) ? String(Math.round(Number(hist.trades))) : "–")
    + cell("HL size", fmtSize(item.size_hl))
    + cell("Propr size", fmtSize(item.size_propr))
    + "</div>";
}

function coinCard(name, block, compact) {
  const price = block.price;
  const trend = block.trend && typeof block.trend === "object" ? block.trend : {};
  const parts = splitLevels(block.key_levels, price);
  const chg = fmtPct(block.change_24h_pct);
  const chgClass = !isNum(block.change_24h_pct) ? "" : Number(block.change_24h_pct) > 0 ? "up" : Number(block.change_24h_pct) < 0 ? "down" : "";
  const h1 = String(trend.h1 || "").toLowerCase();
  const h4 = String(trend.h4 || "").toLowerCase();
  const pill = (cls, text) => '<span class="pill ' + cls + '">' + esc(text) + "</span>";
  const day = block.day_type ? pill("", humanize(block.day_type)) : "";
  const levels = '<div class="levels"><div>'
    + '<div class="k">Above</div>' + levelRows(parts.above, price)
    + '<div class="k sp">Below</div>' + levelRows(parts.below, price)
    + "</div>" + (ladderSvg(price, parts.above, parts.below) || "<span></span>")
    + "</div>";
  return '<article class="card coin">'
    + '<div class="coin-top">' + markHtml(name)
    + '<div class="symblock"><div class="sym">' + esc(name) + '</div><div class="chg ' + chgClass + '">' + esc(chg) + "</div></div>"
    + '<div class="px">' + esc(fmtPx(price)) + "</div></div>"
    + '<div class="pills">'
    + pill(h1 === "up" || h1 === "down" || h1 === "mixed" ? h1 : "", "1h " + trendWord(trend.h1))
    + pill(h4 === "up" || h4 === "down" || h4 === "mixed" ? h4 : "", "4h " + trendWord(trend.h4))
    + day
    + "</div>"
    + (parts.above.length || parts.below.length
      ? (compact ? '<details class="lv"><summary>Key levels</summary>' + levels + "</details>" : levels)
      : '<p class="none">No key levels yet.</p>')
    + "</article>";
}

function liveHtml() {
  const all = coinBlocks(state.data);
  const pinned = all.filter((item) => COINS.includes(item.name)).map((item) => coinCard(item.name, item.block, false)).join("");
  const others = all.filter((item) => !COINS.includes(item.name));
  const more = others.length
    ? '<h2 class="sec">More coins · top by volume</h2>' + others.map((item) => coinCard(item.name, item.block, true)).join("")
    : "";
  const coins = pinned + more;
  const forming = candidatesOf(state.data).filter((item) => item._src === "forming");
  const list = forming.length
    ? forming.map((item) => signalCard(item, "toggle")).join("")
    : emptyHtml("No setups right now. The scanner is watching " + watchedLabel(", ") + ".");
  return '<div class="stack">' + coins + '<h2 class="sec">Forming</h2>' + list + "</div>";
}

function potentialHtml() {
  const list = candidatesOf(state.data);
  if (!list.length) return emptyHtml("No setups right now. The scanner is watching " + watchedLabel(", ") + ".");
  return '<div class="stack">' + list.map((item) => signalCard(item, "link")).join("") + "</div>";
}

function callsHtml() {
  const list = confirmedOf(state.data);
  if (!list.length) return emptyHtml("No confirmed calls right now. The scanner is watching " + watchedLabel(", ") + ".");
  return '<div class="stack">' + list.map((item) => signalCard(item, "call")).join("") + "</div>";
}

function tierKeys(data) {
  const stats = data && data.tier_stats && typeof data.tier_stats === "object" ? data.tier_stats : {};
  const keys = ["A", "B", "C"];
  Object.keys(stats).forEach((key) => {
    const upper = String(key).toUpperCase();
    if (!keys.includes(upper) && !keys.includes(key)) keys.push(key);
  });
  return keys;
}

function recordHtml() {
  const cards = tierKeys(state.data).map((tier) => {
    const hist = tierHist(state.data, tier, null);
    return '<article class="card stat"><div class="k">Tier ' + esc(tier) + "</div>"
      + '<div class="big">' + esc(hist ? fmtWin(hist.win_rate) : "–") + "</div>"
      + '<div class="sub">' + esc(hist ? fmtR(hist.avg_r, true) + " avg" : "No trades") + "</div>"
      + '<div class="sub">' + esc(hist && isNum(hist.trades) ? Math.round(Number(hist.trades)) + " trades" : "–") + "</div></article>";
  }).join("");
  const rows = gradedOf(state.data);
  const body = rows.length ? rows.map((item) => {
    const res = resultView(item.result);
    const side = sideClass(item.side);
    const rClass = !isNum(item.r) || Number(item.r) === 0 ? "" : Number(item.r) > 0 ? "pos" : "neg";
    const tier = esc(String(item.tier || "–").toUpperCase());
    return '<div class="row"><div class="row-top">'
      + '<span class="res ' + res.kind + '">' + esc(res.label) + "</span>"
      + markHtml(item.symbol)
      + '<span class="sym">' + esc(item.symbol || "–") + "</span>"
      + '<span class="side-txt ' + side + '">' + esc(side === "na" ? (item.side || "–") : side) + "</span>"
      + '<span class="tier ' + tier + '">' + tier + "</span>"
      + '<span class="rnum ' + rClass + '">' + esc(fmtR(item.r, true)) + "</span>"
      + '</div><div class="when">' + esc(fmtTime(item.time)) + "</div></div>";
  }).join("") : '<div class="row"><p class="pad">No graded calls yet.</p><p class="age-line" data-age></p></div>';
  return '<div class="stack"><div class="stats">' + cards + '</div><h2 class="sec">Graded</h2><div class="card rows">' + body + "</div></div>";
}

function detailHtml() {
  const item = findSetup(state.data, state.detailId);
  if (!item) return emptyHtml("This setup is no longer on the board.");
  const view = statusView(item.status);
  const score = scoreOf(item.checks);
  const side = sideClass(item.side);
  const tier = esc(String(item.tier || "–").toUpperCase());
  const pct = score.total ? Math.round((100 * score.met) / score.total) : 0;
  const scoreMain = score.total ? score.met + "/" + score.total : "–";
  const note = view.note ? '<div class="strat">' + esc(view.note) + "</div>" : "";
  const hist = tierHist(state.data, item.tier, item.hist);
  const priceCell = (label, value) => '<div><span class="k">' + label + '</span><span class="v">' + esc(value) + "</span></div>";
  const metaCell = (label, value) => '<div><span class="k">' + label + "</span><b>" + esc(value) + "</b></div>";
  const why = item.why
    ? '<h2 class="sec">Why</h2><article class="card summary"><p class="why">' + esc(item.why) + "</p></article>"
    : "";
  const histBlock = '<h2 class="sec">Tier ' + tier + ' history</h2><article class="card hist3">'
    + "<div><b>" + esc(hist ? fmtWin(hist.win_rate) : "–") + "</b><span>win rate</span></div>"
    + "<div><b>" + esc(hist ? fmtR(hist.avg_r, true) : "–") + "</b><span>avg R</span></div>"
    + "<div><b>" + esc(hist && isNum(hist.trades) ? String(Math.round(Number(hist.trades))) : "–") + "</b><span>trades</span></div>"
    + "</article>";
  return '<div class="stack detail">'
    + '<article class="card summary bias-' + side + '"><div class="sig-top">'
    + '<span class="side ' + side + '">' + esc(side === "na" ? (item.side || "–") : side) + "</span>"
    + markHtml(item.symbol)
    + '<span class="sym">' + esc(item.symbol || "–") + "</span>"
    + '<span class="tier ' + tier + '">' + tier + "</span>"
    + '<span class="badge ' + view.kind + '">' + esc(view.short) + "</span>"
    + '<span class="score"><b>' + esc(scoreMain) + "</b><small>" + (score.total ? "met" : "no checks") + "</small></span>"
    + "</div>"
    + (item.strategy ? '<div class="strat">' + esc(item.strategy) + "</div>" : "")
    + note
    + warningsHtml(item, true)
    + '<div class="meter" aria-hidden="true"><i style="width:' + pct + '%"></i></div>'
    + '<div class="trio">'
    + priceCell("Entry", fmtPx(item.entry))
    + priceCell("Stop", fmtPx(item.stop))
    + priceCell("TP", fmtPx(item.tp))
    + "</div>"
    + '<div class="rhero">' + esc(fmtR(item.r)) + "</div>"
    + '<div class="meta3">'
    + metaCell("Stop pts", fmtPts(item.stop_pts))
    + metaCell("TP pts", fmtPts(item.tp_pts))
    + metaCell("Invalidation", fmtPx(item.invalidation))
    + "</div></article>"
    + '<h2 class="sec">Requirements</h2><article class="card summary">' + checksHtml(item.checks) + "</article>"
    + why
    + histBlock
    + "</div>";
}

function skeletons() {
  return '<div class="sk"></div><div class="sk"></div><div class="sk"></div>';
}

function errorHtml() {
  return '<div class="empty"><p>Couldn’t load scanner data.</p>'
    + '<button type="button" class="retry" data-act="retry">Try again</button></div>';
}

function viewHtml() {
  if (!state.data) return state.error ? errorHtml() : skeletons();
  if (state.detailId) return detailHtml();
  if (state.tab === "potential") return potentialHtml();
  if (state.tab === "calls") return callsHtml();
  if (state.tab === "record") return recordHtml();
  return liveHtml();
}

function headerHtml() {
  const onDetail = !!state.detailId;
  const detail = onDetail && state.data ? findSetup(state.data, state.detailId) : null;
  const titles = {
    live: "Setup Scanner",
    potential: "Potential trades",
    calls: "Calls",
    record: "Track record",
  };
  const title = onDetail ? (detail ? String(detail.symbol || "Setup") : "Setup") : (titles[state.tab] || "Setup Scanner");
  const kicker = state.tab === "live" ? "Live · " + watchedLabel(" ") : watchedLabel(" · ");
  const left = onDetail
    ? '<button type="button" class="back" data-act="back">‹ Back</button>'
    : '<p class="kicker">' + kicker + "</p>";
  return '<div class="top-row">' + left + '<a class="hub" href="../">Hub</a></div>'
    + '<div class="title-row"><h1 id="title">' + esc(title) + "</h1>"
    + '<button type="button" class="icon-btn' + (state.fetching ? " spin" : "") + '" id="refresh" data-act="refresh" aria-label="Refresh">'
    + REFRESH_SVG + "</button></div>"
    + '<p class="age" id="age"></p>';
}

function paintAge() {
  const nodes = document.querySelectorAll("#age, [data-age]");
  if (!state.data) {
    nodes.forEach((el) => {
      if (el.id === "age") el.textContent = state.loading ? "Loading…" : "Last update unknown";
      el.classList.remove("stale");
    });
    return;
  }
  const info = ageInfo(state.data.updated_at);
  nodes.forEach((el) => {
    el.textContent = info.text;
    el.classList.toggle("stale", !!info.stale);
  });
}

function paintTabs() {
  document.querySelectorAll(".tabbar button").forEach((btn) => {
    const on = btn.dataset.tab === state.tab;
    btn.classList.toggle("on", on);
    btn.setAttribute("aria-selected", on ? "true" : "false");
  });
  const dot = document.getElementById("ready-dot");
  if (!dot) return;
  const ready = !!(state.data && candidatesOf(state.data).some((item) => statusRank(item.status) === 0));
  dot.hidden = !ready;
}

function setSpin(on) {
  const btn = document.getElementById("refresh");
  if (btn) btn.classList.toggle("spin", !!on);
}

function paintChrome() {
  const mode = state.detailId
    ? "d:" + state.tab + ":" + state.detailId + ":" + (state.data ? "y" : "n")
    : "t:" + state.tab;
  const head = document.getElementById("head");
  if (head && mode !== state.chromeMode) {
    state.chromeMode = mode;
    head.innerHTML = headerHtml();
  }
  paintAge();
  paintTabs();
  const banner = document.getElementById("banner");
  if (banner) banner.hidden = !state.sample;
}

function render(opts) {
  const main = document.getElementById("main");
  if (!main) return;
  const y = main.scrollTop;
  const key = [state.detailId || "", state.tab, state.data ? "1" : "0", state.error ? "e" : ""].join("|");
  const changed = key !== state.viewKey;
  state.viewKey = key;
  main.innerHTML = '<div class="' + (changed ? "view" : "") + '">' + viewHtml() + "</div>";
  main.scrollTop = opts && opts.resetScroll ? 0 : y;
  paintAge();
}

function apply(data, sample) {
  let sig = "";
  try {
    sig = JSON.stringify(data);
  } catch (err) {
    sig = String(Date.now());
  }
  sig += sample ? "|s" : "|l";
  const same = sig === state.sig;
  state.data = data;
  state.sample = !!sample;
  state.sig = sig;
  state.loading = false;
  state.error = false;
  state.fetching = false;
  state.fetchedAt = Date.now();
  setSpin(false);
  paintChrome();
  if (!same) render({resetScroll: false});
  else paintAge();
}

async function load() {
  state.fetching = true;
  setSpin(true);
  try {
    const res = await fetch(DATA_URL + "?t=" + Date.now(), {cache: "no-store"});
    if (!res.ok) throw new Error(String(res.status));
    const json = await res.json();
    if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("shape");
    apply(json, false);
    return;
  } catch (err) {
    // A dropped connection keeps the last live board. A missing or invalid file falls back to the sample.
    const offline = err instanceof TypeError;
    if (offline && state.data && !state.sample) {
      state.fetching = false;
      setSpin(false);
      return;
    }
  }
  try {
    const res = await fetch(SAMPLE_URL + "?t=" + Date.now(), {cache: "no-store"});
    if (!res.ok) throw new Error("sample");
    const json = await res.json();
    if (!json || typeof json !== "object" || Array.isArray(json)) throw new Error("shape");
    apply(json, true);
  } catch (err) {
    state.loading = false;
    state.fetching = false;
    state.error = !state.data;
    setSpin(false);
    if (!state.data) {
      paintChrome();
      render({resetScroll: false});
    }
  }
}

function applyHash(initial) {
  let h = "";
  try {
    h = decodeURIComponent((location.hash || "").replace(/^#/, ""));
  } catch (err) {
    h = "";
  }
  if (h.startsWith("setup/")) {
    state.detailId = h.slice(6);
    if (initial) state.tab = "potential";
  } else {
    state.detailId = null;
    state.tab = h === "potential" || h === "calls" || h === "record" ? h : "live";
  }
}

function onClick(event) {
  const el = event.target.closest("[data-act]");
  if (!el) return;
  const act = el.dataset.act;
  if (act === "tab") {
    location.hash = el.dataset.tab || "live";
    return;
  }
  if (act === "open") {
    location.hash = "setup/" + encodeURIComponent(el.dataset.id || "");
    return;
  }
  if (act === "toggle") {
    const id = el.dataset.id || "";
    const card = el.closest(".sig");
    const fold = card && card.querySelector(".fold");
    if (state.open.has(id)) state.open.delete(id);
    else state.open.add(id);
    const open = state.open.has(id);
    if (fold) {
      fold.classList.toggle("open", open);
      el.setAttribute("aria-expanded", open ? "true" : "false");
      const chev = el.querySelector(".chev");
      if (chev) chev.className = open ? "chev up" : "chev down";
      return;
    }
    render({resetScroll: false});
    return;
  }
  if (act === "back") {
    location.hash = state.tab || "potential";
    return;
  }
  if (act === "refresh" || act === "retry") load();
}

function bindPull() {
  const main = document.getElementById("main");
  const ptr = document.getElementById("ptr");
  if (!main || !ptr) return;
  let pull = null;
  const hide = () => {
    ptr.hidden = true;
    ptr.classList.remove("go");
  };
  main.addEventListener("touchstart", (event) => {
    if (main.scrollTop > 2) {
      pull = null;
      return;
    }
    pull = {y: event.touches[0].clientY, dy: 0};
  }, {passive: true});
  main.addEventListener("touchmove", (event) => {
    if (!pull) return;
    pull.dy = event.touches[0].clientY - pull.y;
    if (pull.dy > 18 && main.scrollTop <= 2) {
      ptr.hidden = false;
      const go = pull.dy > 72;
      ptr.textContent = go ? "Release to refresh" : "Pull to refresh";
      ptr.classList.toggle("go", go);
    } else {
      hide();
    }
  }, {passive: true});
  const end = () => {
    const go = ptr.classList.contains("go");
    hide();
    pull = null;
    if (go) load();
  };
  main.addEventListener("touchend", end);
  main.addEventListener("touchcancel", () => {
    hide();
    pull = null;
  });
}

function boot() {
  document.addEventListener("click", onClick);
  window.addEventListener("hashchange", () => {
    applyHash(false);
    paintChrome();
    render({resetScroll: true});
  });
  bindPull();
  applyHash(true);
  paintChrome();
  render({resetScroll: true});
  load();
  setInterval(load, POLL_MS);
  setInterval(paintAge, 15000);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && Date.now() - state.fetchedAt > 15000) load();
  });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  }
}

window.__scanner = {
  splitLevels,
  candidatesOf,
  confirmedOf,
  gradedOf,
  scoreOf,
  ageInfo,
  groupChecks,
  isNonFinalStatus,
  passState,
  statusRank,
  tierRank,
  fmtPx,
  fmtR,
};

boot();
