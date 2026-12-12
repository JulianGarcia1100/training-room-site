// Pure helpers for the workouts view: dates, routes, search and safe text segments. No DOM access.

const pad = (n) => String(n).padStart(2, '0');
export const DAY_MS = 86_400_000;

// A day is a YYYY-MM-DD string. "Today" is the device's local calendar date.
export const localToday = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

export function validIso(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

// Calendar arithmetic in UTC on the date string itself, so no time zone can shift the day.
export function addDays(iso, days) {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + days));
  return `${t.getUTCFullYear()}-${pad(t.getUTCMonth() + 1)}-${pad(t.getUTCDate())}`;
}

export function dayLabel(iso, options = { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' }, locale) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString(locale, { ...options, timeZone: 'UTC' });
}

export function parseRoute(hash) {
  const raw = (hash ?? '').replace(/^#/, '');
  const [path, query = ''] = raw.split('?');
  const params = new URLSearchParams(query);
  const track = params.get('track') || null;
  const parts = path.split('/').filter(Boolean);
  if (parts[0] === 'search') return { view: 'search', q: params.get('q') ?? '', track };
  if (parts[0] === 'results') return { view: 'results', date: validIso(parts[1]) ? parts[1] : null };
  if (parts[0] === 'day' && validIso(parts[1])) return { view: 'day', date: parts[1], track, focus: params.get('w') || null };
  return { view: 'day', date: null, track, focus: null };
}

export function formatRoute(route) {
  const params = new URLSearchParams();
  if (route.view === 'results') return route.date ? `#/results/${route.date}` : '#/results';
  if (route.view === 'search') {
    if (route.q) params.set('q', route.q);
    if (route.track) params.set('track', route.track);
    const qs = params.toString();
    return `#/search${qs ? `?${qs}` : ''}`;
  }
  if (route.track) params.set('track', route.track);
  if (route.focus) params.set('w', route.focus);
  const qs = params.toString();
  if (!route.date) return `#/${qs ? `?${qs}` : ''}`;
  return `#/day/${route.date}${qs ? `?${qs}` : ''}`;
}

export const manifestDates = (manifest) =>
  manifest.months.flatMap((m) => m.days.map((d) => `${m.month}-${pad(d)}`));

// Nearest previous and next day with programming (binary search over sorted dates).
export function nearestDays(dates, iso) {
  let lo = 0;
  let hi = dates.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (dates[mid] < iso) lo = mid + 1;
    else hi = mid;
  }
  const next = dates[lo] === iso ? dates[lo + 1] : dates[lo];
  return { prev: dates[lo - 1] ?? null, next: next ?? null };
}

export function groupByTrack(workouts, date, trackOrder) {
  const groups = new Map();
  for (const w of workouts) {
    if (w.date !== date) continue;
    if (!groups.has(w.track)) groups.set(w.track, []);
    groups.get(w.track).push(w);
  }
  const rank = (t) => {
    const i = trackOrder.indexOf(t);
    return i < 0 ? trackOrder.length : i;
  };
  return [...groups]
    .sort(([a], [b]) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0))
    .map(([track, sections]) => ({ track, sections: [...sections].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1)) }));
}

// Lower-cased, accent-free text plus a map from each normalized character to its source index.
export function normalize(text) {
  let out = '';
  const map = [];
  for (let i = 0; i < text.length; i++) {
    const n = text[i].normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    out += n;
    for (let k = 0; k < n.length; k++) map.push(i);
  }
  map.push(text.length);
  return { text: out, map };
}

export const tokenize = (query) => [...new Set(normalize(query ?? '').text.split(/[^\p{L}\p{N}]+/u).filter(Boolean))];

const haystack = (w) => normalize(`${w.title}\n${w.description}\n${w.movements.join('\n')}`).text;

export const matches = (w, tokens) => {
  if (!tokens.length) return false;
  const text = haystack(w);
  return tokens.every((t) => text.includes(t));
};

// Ranges [start, end) in `text` where any token occurs.
export function highlightRanges(text, tokens) {
  const { text: norm, map } = normalize(text);
  const ranges = [];
  for (const t of tokens) {
    for (let i = norm.indexOf(t); i >= 0; i = norm.indexOf(t, i + t.length)) ranges.push([map[i], map[i + t.length - 1] + 1]);
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const r of ranges) {
    const last = merged.at(-1);
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([...r]);
  }
  return merged;
}

// A short excerpt around the first match (or the start), as plain-text segments flagged for highlighting.
export function snippet(text, tokens, radius = 60) {
  const flat = text.replace(/\s+/g, ' ').trim();
  const ranges = highlightRanges(flat, tokens);
  const center = ranges[0]?.[0] ?? 0;
  let start = Math.max(0, center - radius);
  let end = Math.min(flat.length, Math.max(center, start) + radius * 2);
  if (start > 0) start = flat.indexOf(' ', start) + 1 || start;
  const piece = flat.slice(start, end);
  const segments = [];
  let at = 0;
  for (const [s, e] of highlightRanges(piece, tokens)) {
    if (s > at) segments.push({ text: piece.slice(at, s), mark: false });
    segments.push({ text: piece.slice(s, e), mark: true });
    at = e;
  }
  if (at < piece.length) segments.push({ text: piece.slice(at), mark: false });
  if (start > 0) segments.unshift({ text: '… ', mark: false });
  if (end < flat.length) segments.push({ text: ' …', mark: false });
  return segments;
}

// Splits text into plain parts and http(s) links. Callers render both with textContent.
export function linkSegments(text) {
  const out = [];
  const re = /https?:\/\/[^\s<>"')\]]+/g;
  let at = 0;
  for (const m of text.matchAll(re)) {
    const href = m[0].replace(/[.,;:!?]+$/, '');
    if (m.index > at) out.push({ text: text.slice(at, m.index) });
    out.push({ text: href, href });
    at = m.index + href.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out;
}

export function syncAge(syncedAt, now = Date.now()) {
  const t = Date.parse(syncedAt ?? '');
  return Number.isFinite(t) ? now - t : Infinity;
}

export const isStale = (syncedAt, now = Date.now()) => syncAge(syncedAt, now) > DAY_MS;

// Months to search, newest first.
export const searchMonths = (manifest) => [...manifest.months].sort((a, b) => (a.month < b.month ? 1 : -1));
