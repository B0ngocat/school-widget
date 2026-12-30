// SchoolWidget-Dark.js — Scriptable widget for iPad: homework only, live from Schoology (dark theme).
// Small (2x2), Medium (4x2), or Large — the layout adapts to the widget size you pick.
// Overdue + today's homework, tests, and quizzes. Large also shows a one-line
// weather strip on top (condition icon, temp, feels-like, UV).
//
// SETUP: normally you never paste this file — SchoolWidget-Loader.js pulls
// it from GitHub on every run. Direct paste also works; add a Scriptable
// widget on the home screen and pick this script.
//
// The homework feed refreshes on its own (a job on Scout's side regenerates
// it from Schoology). The widget itself just fetches the feed URL below.
// iOS decides how often widgets refresh; tapping the widget opens Scriptable.

// ---------------------------------------------------------------------------
// CONFIG — tweak these freely.
// ---------------------------------------------------------------------------
const CONFIG = {
  // Public feed URL. Assignment titles + due dates only; no grades, no names.
  feedUrl: "https://b0ngocat.github.io/school-widget/today.json",
  // Fillscribe stats (MRR, sub counts). Token comes from the widget's
  // Parameter field first (visible in widget config), then Scriptable
  // Keychain ("fillscribe_stats_token"), then an in-app prompt. Never in this file.
  fillscribeUrl: "https://fillscribe.com/api/public-stats",
  // Verified coordinates (geocoded Nov 2026) for the weather strip.
  home:   { name: "Aventura",   tag: "Home",     lat: 25.97063, lon: -80.12587 },
  school: { name: "Plantation", tag: "Heritage", lat: 26.11984, lon: -80.30883 },
  schoolRadiusKm: 2,          // within this of school => school weather
  schoolHoursStartMin: 7 * 60 + 30,  // 7:30 AM, weekdays (fallback only)
  schoolHoursEndMin: 15 * 60 + 45,   // 3:45 PM, weekdays (fallback only)
};

// Widget family: Scriptable sets config.widgetFamily when running as a
// widget ('small' | 'medium' | 'large' | 'extraLarge'). In-app runs and
// the Node harness have no config — default to the full large layout.
const FAMILY = (typeof config !== 'undefined' && config.widgetFamily) || 'large';
const IS_SMALL = FAMILY === 'small';
const IS_MEDIUM = FAMILY === 'medium';

// Layout values per family. Small is a square, so it gets smaller type and
// fewer rows. maxTotalRows caps rows across both sections so small/medium
// never overflow their slot (the phone's medium slot is short).
const LAYOUT = IS_SMALL
  ? { pad: [12, 16, 10, 16], dateSize: 17, stampSize: 10, sectionSize: 10,
      titleSize: 13, metaSize: 10, labelSize: 10, emptySize: 15,
      maxToday: 2, maxOverdue: 1, maxTotalRows: 3, rowGap: 5, sectionGap: 4, headGap: 6 }
  : IS_MEDIUM
  ? { pad: [10, 12, 8, 12], dateSize: 15, stampSize: 10, sectionSize: 10,
      titleSize: 12, metaSize: 9, labelSize: 9, emptySize: 15,
      maxToday: 5, maxOverdue: 5, maxTotalRows: 5, rowGap: 5, sectionGap: 3, headGap: 4 }
  : { pad: [16, 18, 14, 18], dateSize: 18, stampSize: 11, sectionSize: 11,
      titleSize: 14, metaSize: 11, labelSize: 11, emptySize: 17,
      maxToday: 6, maxOverdue: 2, maxTotalRows: 6, rowGap: 9, sectionGap: 5, headGap: 10 };

// Dark theme — same layout and logic as the Blue version.
const THEME = {
  bg: new Color("#0b1220"),
  header: new Color("#ffffff"),
  text: new Color("#e2e8f0"),
  muted: new Color("#94a3b8"),
  accent: new Color("#60a5fa"),
  overdue: new Color("#f87171"),
  typeColor: {
    homework: new Color("#60a5fa"),
    test: new Color("#f87171"),
    quiz: new Color("#c084fc"),
    project: new Color("#34d399"),
    vacation: new Color("#38bdf8"),
  },
};

const TYPE_LABEL = { homework: "HW", test: "TEST", quiz: "QUIZ", project: "PROJ", vacation: "VAC" };
const CACHE_FEED = "school-widget-feed.json";
const CACHE_WEATHER = "school-widget-weather.json";
const CACHE_FILLS = "school-widget-fillscribe.json";

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------
function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function fmtTime(date) {
  const df = new DateFormatter();
  df.dateFormat = "h:mm a";
  return df.string(date);
}

function fmtDayShort(date) {
  const df = new DateFormatter();
  df.dateFormat = "EEE";
  return df.string(date);
}

// ---------------------------------------------------------------------------
// Data: feed with a local cache fallback.
// ---------------------------------------------------------------------------
function cachePath(name) {
  const fm = FileManager.local();
  return fm.joinPath(fm.documentsDirectory(), name);
}

function readCache(name) {
  try {
    const fm = FileManager.local();
    const p = cachePath(name);
    if (!fm.fileExists(p)) return null;
    return JSON.parse(fm.readString(p));
  } catch (e) {
    return null;
  }
}

function writeCache(name, obj) {
  try {
    FileManager.local().writeString(cachePath(name), JSON.stringify(obj));
  } catch (e) {
    // Cache is best-effort; the widget works without it.
  }
}

async function loadFeed() {
  try {
    const req = new Request(CONFIG.feedUrl);
    req.timeoutInterval = 15;
    const feed = await req.loadJSON();
    if (!feed || !Array.isArray(feed.items)) throw new Error("feed shape");
    const stamp = new Date();
    writeCache(CACHE_FEED, { savedAt: stamp.toISOString(), feed });
    return { feed, stamp, fromCache: false };
  } catch (e) {
    const cached = readCache(CACHE_FEED);
    if (cached && cached.feed && Array.isArray(cached.feed.items)) {
      return { feed: cached.feed, stamp: new Date(cached.savedAt), fromCache: true };
    }
    return { feed: null, stamp: null, fromCache: false };
  }
}

// Fillscribe notable stats for the medium right column when it would
// otherwise be empty (break, all caught up, 2 or fewer assignments).
const FILLS_TOKEN_KEY = "fillscribe_stats_token";

let fillsTokenPromise = null;
function fillscribeToken() {
  // Memoized so the in-app startup check and the medium stats load
  // share one prompt instead of asking twice in the same run.
  if (!fillsTokenPromise) fillsTokenPromise = collectFillscribeToken();
  return fillsTokenPromise;
}

async function collectFillscribeToken() {
  // 1) Widget Parameter field (long-press widget > Edit Widget > Parameter).
  //    Nathan's choice: simpler than the prompt, but visible in widget config.
  try {
    const param = (typeof args !== 'undefined' && args) ? args.widgetParameter : null;
    if (typeof param === 'string' && param.trim()) return param.trim();
  } catch (e) { /* fall through to Keychain */ }
  // 2) Keychain, saved by a previous prompt or a validated Parameter token.
  try {
    if (typeof Keychain !== 'undefined' && Keychain.contains(FILLS_TOKEN_KEY)) {
      const saved = Keychain.get(FILLS_TOKEN_KEY);
      if (saved) return saved.trim();
    }
  } catch (e) { /* fall through to prompt */ }
  // Widgets cannot prompt; only an in-app run can collect the token.
  const inApp = typeof config !== 'undefined' && config.runsInApp;
  if (!inApp || typeof Alert === 'undefined') return null;
  const alert = new Alert();
  alert.title = "Fillscribe stats token";
  alert.message = "Paste the token Scout sent you, or put it in the widget Parameter field instead. It is saved in Keychain, not in the widget code.";
  alert.addTextField("token");
  alert.addAction("Save");
  alert.addCancelAction("Later");
  if ((await alert.presentAlert()) !== 0) return null;
  const token = (alert.textFieldValue(0) || "").trim();
  if (!token) return null;
  try { Keychain.set(FILLS_TOKEN_KEY, token); } catch (e) { /* use it this run anyway */ }
  return token;
}

async function loadFillscribe() {
  const token = await fillscribeToken();
  if (!token) return { setup: true };
  try {
    const req = new Request(CONFIG.fillscribeUrl);
    req.timeoutInterval = 15;
    req.headers = { "X-Stats-Token": token };
    const stats = await req.loadJSON();
    if (stats && stats.error === "unauthorized") {
      try { Keychain.remove(FILLS_TOKEN_KEY); } catch (e) { /* next in-app run re-prompts */ }
      return { setup: true, badToken: true };
    }
    if (!stats || typeof stats.active !== 'number') throw new Error("stats shape");
    // Token validated: stash it in Keychain so stats keep working even
    // if the widget Parameter is later cleared.
    try { Keychain.set(FILLS_TOKEN_KEY, token); } catch (e) { /* Parameter still works */ }
    writeCache(CACHE_FILLS, { savedAt: new Date().toISOString(), stats });
    return stats;
  } catch (e) {
    const cached = readCache(CACHE_FILLS);
    return cached && cached.stats ? cached.stats : null;
  }
}

// WMO weather codes -> short label + SF Symbol name + icon tint.
function weatherForCode(code, isNight) {
  if (code === 0) return { label: "Clear", symbol: isNight ? "moon.stars" : "sun.max", tint: isNight ? "#94a3b8" : "#f59e0b" };
  if (code === 1 || code === 2) return { label: "Partly cloudy", symbol: isNight ? "cloud.moon" : "cloud.sun", tint: "#f59e0b" };
  if (code === 3) return { label: "Cloudy", symbol: "cloud", tint: "#94a3b8" };
  if (code === 45 || code === 48) return { label: "Fog", symbol: "cloud.fog", tint: "#94a3b8" };
  if (code >= 51 && code <= 57) return { label: "Drizzle", symbol: "cloud.drizzle", tint: "#3b82f6" };
  if (code >= 61 && code <= 67) return { label: "Rain", symbol: "cloud.rain", tint: "#3b82f6" };
  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return { label: "Snow", symbol: "cloud.snow", tint: "#38bdf8" };
  if (code >= 80 && code <= 82) return { label: "Showers", symbol: "cloud.heavyrain", tint: "#3b82f6" };
  if (code >= 95) return { label: "Storms", symbol: "cloud.bolt.rain", tint: "#a78bfa" };
  return { label: "—", symbol: "cloud", tint: "#94a3b8" };
}

function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371, rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Location: GPS near school => Plantation, else Aventura; time-based fallback.
async function pickLocation() {
  try {
    const loc = await Promise.race([
      Location.current(),
      new Promise((resolve) => Timer.schedule(8000, false, () => resolve(null))),
    ]);
    if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) {
      const d = haversineKm(loc.latitude, loc.longitude, CONFIG.school.lat, CONFIG.school.lon);
      return d <= CONFIG.schoolRadiusKm ? CONFIG.school : CONFIG.home;
    }
  } catch (e) {
    // Location denied or unavailable — fall through to school hours.
  }
  const now = new Date();
  const day = now.getDay(); // 0 = Sunday
  const mins = now.getHours() * 60 + now.getMinutes();
  const inSchoolHours = day >= 1 && day <= 5 &&
    mins >= CONFIG.schoolHoursStartMin && mins < CONFIG.schoolHoursEndMin;
  return inSchoolHours ? CONFIG.school : CONFIG.home;
}

async function loadWeather(place) {
  const url = "https://api.open-meteo.com/v1/forecast" +
    `?latitude=${place.lat}&longitude=${place.lon}` +
    "&current=temperature_2m,apparent_temperature,weather_code,is_day" +
    "&daily=uv_index_max" +
    "&temperature_unit=fahrenheit&timezone=America%2FNew_York&forecast_days=1";
  try {
    const req = new Request(url);
    req.timeoutInterval = 15;
    const wx = await req.loadJSON();
    if (!wx || !wx.current || wx.current.temperature_2m == null) throw new Error("weather shape");
    writeCache(CACHE_WEATHER, { savedAt: new Date().toISOString(), place: place.name, wx });
    return wx;
  } catch (e) {
    const cached = readCache(CACHE_WEATHER);
    if (cached && cached.wx && cached.wx.current && cached.place === place.name) return cached.wx;
    return null;
  }
}

// ---------------------------------------------------------------------------
// Widget building blocks
// ---------------------------------------------------------------------------
function addText(stack, str, font, color, opts = {}) {
  const t = stack.addText(str);
  t.font = font;
  t.textColor = color;
  if (opts.lineLimit) t.lineLimit = opts.lineLimit;
  if (opts.minScale) t.minimumScaleFactor = opts.minScale;
  if (opts.align === "center") t.centerAlignText();
  if (opts.align === "right") t.rightAlignText();
  return t;
}

// Type labels are plain colored text, NOT pills: on Nathan's phone (iOS 26
// Clear appearance) a nested stack's background renders as a blank white
// pill and its text never shows. Colored text renders reliably.
function addTypeLabel(stack, type) {
  const t = stack.addText(TYPE_LABEL[type] || "HW");
  t.font = Font.boldSystemFont(LAYOUT.labelSize);
  t.textColor = THEME.typeColor[type] || THEME.typeColor.homework;
  return t;
}

function addItemRow(col, item, now, isOverdueRow, sizes) {
  const due = new Date(item.due);
  const row = col.addStack();
  row.layoutHorizontally();
  row.centerAlignContent();
  addTypeLabel(row, item.type);
  row.addSpacer(7);
  const texts = row.addStack();
  texts.layoutVertically();
  addText(texts, item.title, Font.semiboldSystemFont(sizes ? sizes.title : LAYOUT.titleSize), THEME.text, { lineLimit: 1, minScale: 0.85 });
  const meta = item.type === 'vacation'
    ? (item.endDate && !sameDay(due, item.endDate)
        ? `${item.course} · ${fmtDayShort(due)}-${fmtDayShort(item.endDate)} · ${item.dayCount} days`
        : `${item.course} · ${fmtDayShort(due)}`)
    : isOverdueRow
    ? `${item.course} · was due ${fmtDayShort(due)} ${fmtTime(due)}`
    : sameDay(due, now)
    ? `${item.course} · due ${fmtTime(due)}`
    : `${item.course} · ${fmtDayShort(due)} ${fmtTime(due)}`;
  addText(texts, meta, Font.systemFont(sizes ? sizes.meta : LAYOUT.metaSize), isOverdueRow ? THEME.overdue : THEME.muted, { lineLimit: 1, minScale: 0.85 });
  col.addSpacer(sizes ? sizes.gap : LAYOUT.rowGap);
}


// Medium grid: 2 assignments on the left, 3 on the right, 5 visible.
// Entries are { item, isOverdueRow } in priority order (overdue first,
// then due today), filled down the left column, then the right. Left
// cells get slightly larger type since there are only two of them.
// Plain colored bold labels, no pills.
// Right-column Fillscribe stats: MRR, active/trialing, past due, new today.
function addFillscribeStats(col, stats) {
  addText(col, "FILLSCRIBE", Font.boldSystemFont(10), THEME.accent, { lineLimit: 1 });
  col.addSpacer(3);
  if (stats.setup) {
    addText(col, stats.badToken ? "token rejected" : "token needed",
      Font.boldSystemFont(13), THEME.text, { lineLimit: 1 });
    addText(col, "paste token in", Font.systemFont(11), THEME.muted, { lineLimit: 1 });
    addText(col, "widget Parameters", Font.systemFont(11), THEME.muted, { lineLimit: 1 });
    return;
  }
  const mrr = stats.mrr_cents != null ? `$${(stats.mrr_cents / 100).toFixed(2)}` : "—";
  addText(col, `${mrr} MRR`, Font.boldSystemFont(16), THEME.text, { lineLimit: 1, minScale: 0.85 });
  col.addSpacer(2);
  addText(col, `${stats.active} active · ${stats.trialing ?? 0} trial`,
    Font.systemFont(11), THEME.muted, { lineLimit: 1, minScale: 0.85 });
  if (stats.past_due > 0) {
    addText(col, `${stats.past_due} past due`, Font.semiboldSystemFont(11), THEME.overdue, { lineLimit: 1 });
  }
  addText(col, `+${stats.new_today ?? 0} today`, Font.systemFont(11), THEME.muted, { lineLimit: 1 });
}

function addAssignmentGrid(widget, entries, now, stats) {
  const grid = widget.addStack();
  grid.layoutHorizontally();
  grid.topAlignContent();
  const specs = [
    { width: 158, capacity: 2, sizes: { title: 13, meta: 9, gap: 9 } },
    { width: 142, capacity: 3, sizes: { title: 11, meta: 8, gap: 5 } },
  ];
  const cols = specs.map((spec, c) => {
    if (c > 0) grid.addSpacer(10);
    const col = grid.addStack();
    col.layoutVertically();
    col.size = new Size(spec.width, 0);
    return col;
  });
  entries.slice(0, 5).forEach((entry, i) => {
    const c = i < specs[0].capacity ? 0 : 1;
    addItemRow(cols[c], entry.item, now, entry.isOverdueRow, specs[c].sizes);
  });
  // Right column empty (2 or fewer entries): Fillscribe stats fill it.
  if (entries.length <= specs[0].capacity && stats) addFillscribeStats(cols[1], stats);
  return cols;
}

// Collapse consecutive same-name vacation days into one range row, so a
// week of "Winter break" is one line: Winter break · Mon-Sat.
function collapseVacation(items) {
  const out = [];
  for (const it of items) {
    const last = out[out.length - 1];
    const prevEnd = last && (last.endDate || last.dueDate);
    const gapDays = prevEnd ? Math.round((it.dueDate - prevEnd) / 86400000) : 99;
    if (last && last.title === it.title && last.course === it.course && gapDays <= 1) {
      last.endDate = it.dueDate;
      last.dayCount = (last.dayCount || 1) + 1;
    } else {
      out.push({ ...it, dayCount: 1 });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function buildWidget() {
  const widget = new ListWidget();
  widget.backgroundColor = THEME.bg;
  widget.setPadding(...LAYOUT.pad);

  const now = new Date();
  // In-app runs default to the large layout, where Fillscribe stats
  // never load, so collect the token up front regardless of family.
  // Widget runs cannot prompt and skip this entirely.
  if (typeof config !== 'undefined' && config.runsInApp) {
    await fillscribeToken();
  }
  // Feed + weather (large only) load in parallel.
  const feedPromise = loadFeed();
  const wxPromise = (async () => loadWeather(await pickLocation()))();
  const fillsPromise = IS_MEDIUM ? loadFillscribe() : Promise.resolve(null);
  const [{ feed, stamp, fromCache }, wx, fillsStats] = await Promise.all([feedPromise, wxPromise, fillsPromise]);

  // One-line weather strip on top, all sizes (compact on small/medium).
  if (wx && wx.current) {
    const cur = wx.current;
    const cond = weatherForCode(cur.weather_code, cur.is_day === 0);
    const uv = wx.daily && wx.daily.uv_index_max && wx.daily.uv_index_max[0];
    const wxRow = widget.addStack();
    wxRow.layoutHorizontally();
    wxRow.centerAlignContent();
    const icon = wxRow.addImage(SFSymbol.named(cond.symbol).image);
    icon.imageSize = new Size(18, 18);
    icon.tintColor = new Color(cond.tint);
    wxRow.addSpacer(6);
    const parts = [`${Math.round(cur.temperature_2m)}°`];
    if (cur.apparent_temperature != null) parts.push(`Feels ${Math.round(cur.apparent_temperature)}°`);
    if (uv != null) parts.push(`UV ${Math.round(uv)}`);
    addText(wxRow, parts.join(" · "), Font.semiboldSystemFont(13), THEME.text, { lineLimit: 1 });
    widget.addSpacer(6);
  }

  const df = new DateFormatter();
  df.dateFormat = IS_SMALL ? "EEE, MMM d" : "EEEE, MMMM d";
  // No updated-time stamp (Nathan, Dec 28): date only.
  addText(widget, df.string(now), Font.boldSystemFont(LAYOUT.dateSize), THEME.header, { lineLimit: 1, minScale: 0.9 });
  widget.addSpacer(LAYOUT.headGap);

  const items = (feed?.items || []).map((it) => ({ ...it, dueDate: new Date(it.due) }))
    .filter((it) => !Number.isNaN(it.dueDate.getTime()))
    .sort((a, b) => a.dueDate - b.dueDate);

  // Overdue means confirmed-unsubmitted work past its due time. Items with
  // status "unknown" are in-class tests/quizzes or classwork already done
  // in class — they must never show as overdue, even after their due time
  // passes. The feed can hold them as same-day reminders, and the old
  // clock-only check flipped them to OVERDUE and left them there for days.
  const overdue = items.filter((it) => it.status === 'not_submitted' && it.dueDate < now);
  const today = items.filter((it) => it.dueDate >= now && sameDay(it.dueDate, now));
  const upcoming = items.filter((it) => it.dueDate >= now && !sameDay(it.dueDate, now));

  if (!feed) {
    addText(widget, "Homework unavailable", Font.boldSystemFont(LAYOUT.emptySize), THEME.text, { lineLimit: 1 });
    widget.addSpacer(4);
    addText(widget, "The feed didn't load and no saved copy exists.", Font.systemFont(LAYOUT.titleSize), THEME.muted, { lineLimit: 2 });
  }

  // Combined row budget: small/medium show at most maxTotalRows across both
  // sections, so the widget never overflows its slot.
  const overdueShown = overdue.slice(0, LAYOUT.maxOverdue);
  const todayCap = Math.max(0, Math.min(LAYOUT.maxToday, LAYOUT.maxTotalRows - overdueShown.length));
  const todayShown = today.slice(0, todayCap);
  const hidden = (overdue.length - overdueShown.length) + (today.length - todayShown.length);

  // Vacation mode (feed.mode === 'vacation'): daily schedule rows,
  // today first then upcoming days. No OVERDUE/DUE TODAY sections.
  if (feed && feed.mode === 'vacation') {
    const sched = collapseVacation(items.filter((it) => it.dueDate >= now));
    addText(widget, 'VACATION', Font.boldSystemFont(LAYOUT.sectionSize), THEME.accent, { lineLimit: 1 });
    widget.addSpacer(LAYOUT.sectionGap);
    if (IS_MEDIUM) {
      // Break: schedule left (2), Fillscribe stats right.
      addAssignmentGrid(widget, sched.slice(0, 2).map((item) => ({ item, isOverdueRow: false })), now, fillsStats);
    } else {
      for (const it of sched.slice(0, LAYOUT.maxTotalRows)) addItemRow(widget, it, now, false);
    }
    if (!IS_MEDIUM && sched.length > LAYOUT.maxTotalRows) {
      addText(widget, `+${sched.length - LAYOUT.maxTotalRows} more`, Font.systemFont(LAYOUT.metaSize), THEME.muted, { lineLimit: 1 });
    }
  } else if (feed && IS_MEDIUM && (overdue.length > 0 || today.length > 0)) {
    // Medium: one combined 2x2 grid, overdue first, then due today.
    const entries = [
      ...overdue.map((item) => ({ item, isOverdueRow: true })),
      ...today.map((item) => ({ item, isOverdueRow: false })),
    ];
    const head = [
      overdue.length > 0 ? `OVERDUE · ${overdue.length}` : null,
      today.length > 0 ? `DUE TODAY · ${today.length}` : null,
      entries.length > 5 ? `+${entries.length - 5} more` : null,
    ].filter(Boolean).join('   ');
    addText(widget, head, Font.boldSystemFont(LAYOUT.sectionSize),
      overdue.length > 0 ? THEME.overdue : THEME.accent, { lineLimit: 1 });
    widget.addSpacer(LAYOUT.sectionGap);
    addAssignmentGrid(widget, entries, now, fillsStats);
  } else if (feed && overdue.length > 0) {
    addText(widget, `OVERDUE · ${overdue.length}`, Font.boldSystemFont(LAYOUT.sectionSize), THEME.overdue, { lineLimit: 1 });
    widget.addSpacer(LAYOUT.sectionGap);
    for (const it of overdueShown) addItemRow(widget, it, now, true);
  }

  if (feed && !IS_MEDIUM && feed.mode !== 'vacation' && today.length > 0) {
    addText(widget, `DUE TODAY · ${today.length}`, Font.boldSystemFont(LAYOUT.sectionSize), THEME.accent, { lineLimit: 1 });
    widget.addSpacer(LAYOUT.sectionGap);
    for (const it of todayShown) addItemRow(widget, it, now, false);
  } else if (feed && feed.mode !== 'vacation' && overdue.length === 0 && !(IS_MEDIUM && today.length > 0)) {
    addText(widget, "All caught up", Font.boldSystemFont(LAYOUT.emptySize), THEME.text, { lineLimit: 1 });
    widget.addSpacer(4);
    if (IS_MEDIUM && upcoming.length > 0) {
      addAssignmentGrid(widget, upcoming.map((item) => ({ item, isOverdueRow: false })), now, fillsStats);
    } else if (upcoming.length > 0) {
      const nx = upcoming[0];
      addText(widget, `Next: ${nx.title}`, Font.systemFont(LAYOUT.titleSize), THEME.text, { lineLimit: 1, minScale: 0.85 });
      addText(widget, `${nx.course} · ${fmtDayShort(nx.dueDate)} ${fmtTime(nx.dueDate)}`,
        Font.systemFont(LAYOUT.metaSize), THEME.muted, { lineLimit: 1 });
    } else if (IS_MEDIUM && fillsStats) {
      addAssignmentGrid(widget, [], now, fillsStats);
    } else {
      addText(widget, "Nothing coming up.", Font.systemFont(LAYOUT.titleSize), THEME.muted, { lineLimit: 1 });
    }
  }
  if (feed && !IS_MEDIUM && feed.mode !== 'vacation' && hidden > 0) {
    widget.addSpacer(LAYOUT.sectionGap);
    addText(widget, `+${hidden} more`, Font.systemFont(LAYOUT.metaSize), THEME.muted, { lineLimit: 1 });
  }
  widget.addSpacer();

  return widget;
}

async function main() {
  let widget;
  try {
    widget = await buildWidget();
  } catch (e) {
    // Never crash: render a minimal fallback widget.
    widget = new ListWidget();
    widget.backgroundColor = THEME.bg;
    widget.setPadding(16, 18, 16, 18);
    const t = widget.addText("School Widget");
    t.font = Font.boldSystemFont(18);
    t.textColor = THEME.header;
    const s = widget.addText("Couldn't load right now — check connection and try again.");
    s.font = Font.systemFont(13);
    s.textColor = THEME.muted;
  }
  Script.setWidget(widget);
  Script.complete();
}

await main();
