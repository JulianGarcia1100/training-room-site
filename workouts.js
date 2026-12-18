// Workouts view: day browser and search over site/data/programming/. All API text is rendered
// with textContent; links are created only for http(s) URLs.
import {
  addDays, dayLabel, formatRoute, groupByTrack, isStale, linkSegments, localToday, manifestDates,
  matches, nearestDays, searchMonths, snippet, syncAge, tokenize,
} from './workouts-logic.js';
import { guidance } from './target-logic.js';
import { BASELINE_DAYS, MIN_BASELINE_DAYS, recoveryCheck, recoveryLane } from './recovery-logic.js';

const BASE = 'data/programming/';
const PAGE = 40;

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};

let manifestPromise = null;
let dates = [];
const months = new Map();

export class HttpError extends Error {
  constructor(status) {
    super(`HTTP ${status}`);
    this.status = status;
  }
}

async function fetchJson(url, init) {
  const response = await fetch(url, init);
  if (!response.ok) throw new HttpError(response.status);
  return response.json();
}

export function loadManifest() {
  manifestPromise ??= fetchJson(`${BASE}manifest.json`, { cache: 'no-cache' }).then((manifest) => {
    dates = manifestDates(manifest);
    return manifest;
  });
  manifestPromise.catch(() => (manifestPromise = null));
  return manifestPromise;
}

function loadMonth(manifest, month) {
  const entry = manifest.months.find((m) => m.month === month);
  if (!entry) return Promise.resolve([]);
  if (!months.has(month)) {
    const promise = fetchJson(`${BASE}${month}.json?v=${entry.hash}`).then((data) => data.workouts);
    promise.catch(() => months.delete(month));
    months.set(month, promise);
  }
  return months.get(month);
}

function richText(text) {
  const p = el('p', { class: 'desc' });
  for (const part of linkSegments(text))
    p.append(part.href ? el('a', { href: part.href, rel: 'noopener noreferrer', target: '_blank', text: part.text }) : part.text);
  return p;
}

function syncLine(manifest) {
  const synced = manifest.syncedAt ? new Date(manifest.syncedAt) : null;
  const when = synced ? synced.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown';
  const line = el('p', { class: 'muted sync', text: `Programming synced ${when}. ${manifest.attribution}.` });
  if (!isStale(manifest.syncedAt)) return line;
  const hours = Math.floor(syncAge(manifest.syncedAt) / 3_600_000);
  return el('div', {}, line, el('p', { class: 'warn', role: 'status', text: `Out of date: last synced ${Number.isFinite(hours) ? `${hours} hours` : 'too long'} ago. Workouts may have changed since.` }));
}

function failure(target, error, retry) {
  const missing = error instanceof HttpError && error.status === 404;
  target.replaceChildren(el('div', { class: 'card state' },
    el('p', { text: missing ? 'Workouts are not published right now.' : 'Could not load workouts. Check your connection.' }),
    missing ? null : el('button', { type: 'button', class: 'btn', onclick: retry, text: 'Retry' })));
}

const coachBlocks = (section, rows, date) => guidance(section, rows, date).map((block) => el('div', { class: 'coach', 'data-kind': block.kind },
  el('strong', { text: block.lines[0] }),
  ...block.lines.slice(1).map((line) => el('p', { class: 'muted', text: line }))));

let dayRun = 0;

const stamp = (iso) => {
  const when = iso ? new Date(iso) : null;
  return when && !Number.isNaN(when.getTime())
    ? when.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : 'not recorded';
};
const SIGNAL_BADGE = { off: 'Outside your usual', ok: 'In line', missing: 'Not checked' };

function signalLane(signal) {
  const lane = recoveryLane(signal);
  if (!lane) return el('p', { class: 'muted', text: 'Comparison lane unavailable: the value or reference is missing.' });
  return el('div', { class: 'recovery-lane' },
    el('div', { class: 'lane-track', 'aria-hidden': 'true' },
      lane.rangeWidth === null
        ? el('span', { class: 'lane-reference', style: `left:${lane.reference}%` })
        : el('span', { class: 'lane-range', style: `left:${lane.reference}%;width:${lane.rangeWidth}%` }),
      el('span', { class: 'lane-value', style: `left:${lane.value}%` })),
    el('p', { class: 'muted', text: `${lane.scale}. Dot: recorded value; ${lane.rangeWidth === null ? signal.key === 'hrv' ? 'line: bottom of balanced range' : 'line: usual median' : 'band: balanced range'}.` }));
}

// Default view: a status and one or two sentences of guidance. Values, baselines and dates sit in a
// collapsed Details section. Observations only: no score, and workout targets are never changed here.
function recoveryCard(result) {
  if (result.state === 'future' || result.state === 'unavailable') return null;
  const { freshness } = result;
  const card = el('section', { class: 'card recovery', 'data-state': result.state, 'aria-label': 'Morning recovery check' },
    el('h3', {}, 'Recovery', el('span', { class: 'rstatus', text: result.status }),
      el('span', { class: 'pill', text: `Night ending ${dayLabel(result.date, { weekday: 'short', month: 'short', day: 'numeric' })}` })),
    el('p', { class: 'rguidance', role: 'status', text: result.guidance }));
  if (freshness.stale) {
    card.append(el('p', { class: 'warn', role: 'status', text: freshness.apiSyncedAt
      ? `Garmin last synced ${stamp(freshness.apiSyncedAt)}, so this may be out of date.`
      : 'No Garmin sync time is recorded, so this may be out of date.' }));
  }
  const details = el('details', { class: 'rdetails' }, el('summary', { text: 'Details' }));
  if (result.signals.length) {
    details.append(el('ul', { class: 'rsignals' }, ...result.signals.map((s) => el('li', { 'data-status': s.status },
      el('div', { class: 'rhead' }, el('span', { class: 'rname', text: s.label }), el('span', { class: 'rbadge', text: SIGNAL_BADGE[s.status] })),
      s.valueText ? el('div', { class: 'rvalue', text: s.valueText }) : null,
      el('div', { class: 'muted', text: [s.baselineText, s.detail].filter(Boolean).join(' \u00b7 ') }),
      signalLane(s),
      ...(s.context ?? []).map((line) => el('div', { class: 'muted', text: line })),
      el('div', { class: 'muted', text: `${s.note ? `${s.note} ` : ''}Data date ${s.date}.` })))));
  }
  if (result.context.length) {
    details.append(el('p', { class: 'muted', text: `Also, not counted as signals: ${result.context.map((item) => `${item.label} ${item.value}`).join('; ')}.` }));
  }
  details.append(el('p', { class: 'muted basis' },
    `Compared with the median of the ${BASELINE_DAYS} days before ${result.date} (at least ${MIN_BASELINE_DAYS} days needed per signal), and flagged only when at least two different signals agree. `,
    `Snapshot built ${stamp(freshness.generatedAt)}; Garmin synced ${stamp(freshness.apiSyncedAt)}; newest sleep ${freshness.latestSleepDate ?? 'not available'}. `,
    'Training readiness, training status and recovery time are not available from Garmin\u2019s official API and are not shown.'));
  card.append(details);
  return card;
}

export async function renderDay(target, route, navigate, loadSnapshot) {
  const run = ++dayRun;
  const today = localToday();
  const date = route.date ?? today;
  target.replaceChildren(el('p', { class: 'muted', text: 'Loading workouts…' }));
  let manifest;
  let workouts;
  try {
    manifest = await loadManifest();
    workouts = await loadMonth(manifest, date.slice(0, 7));
  } catch (error) {
    if (run === dayRun) failure(target, error, () => renderDay(target, route, navigate, loadSnapshot));
    return;
  }
  if (run !== dayRun) return;
  const go = (d, track = route.track) => navigate({ view: 'day', date: d, track });
  const trackOrder = manifest.tracks.map((t) => t.name);
  const groups = groupByTrack(workouts, date, trackOrder);
  const present = groups.map((g) => g.track);
  const track = route.track && present.includes(route.track) ? route.track : null;

  const picker = el('input', { type: 'date', value: date, min: manifest.first, max: manifest.last, 'aria-label': 'Pick a date', class: 'picker' });
  picker.addEventListener('change', () => picker.value && go(picker.value));
  const bar = el('div', { class: 'datebar' },
    el('button', { type: 'button', class: 'btn icon', 'aria-label': 'Previous day', onclick: () => go(addDays(date, -1)), text: '‹' }),
    picker,
    el('button', { type: 'button', class: 'btn icon', 'aria-label': 'Next day', onclick: () => go(addDays(date, 1)), text: '›' }),
    el('button', { type: 'button', class: 'btn', disabled: date === today, onclick: () => go(today), text: 'Today' }));

  const heading = el('h2', { class: 'daytitle' }, dayLabel(date), date === today ? el('span', { class: 'pill', text: 'Today' }) : null);

  const chips = el('div', { class: 'chips', role: 'toolbar', 'aria-label': 'Track filter' },
    ...[null, ...present].map((name) => el('button', {
      type: 'button', class: 'chip', 'aria-pressed': String(track === name),
      onclick: () => go(date, name), text: name ?? 'All',
    })));

  const cards = el('div', { class: 'cards' });
  const historySlots = [];
  if (!groups.length) {
    const { prev, next } = nearestDays(dates, date);
    const notYet = manifest.last && date > manifest.last;
    cards.append(el('div', { class: 'card state' },
      el('p', { text: notYet ? 'Nothing published for this day yet.' : 'No programming on this day.' }),
      el('div', { class: 'jumps' },
        prev ? el('button', { type: 'button', class: 'btn', onclick: () => go(prev), text: `← ${dayLabel(prev, { weekday: 'short', month: 'short', day: 'numeric' })}` }) : null,
        next ? el('button', { type: 'button', class: 'btn', onclick: () => go(next), text: `${dayLabel(next, { weekday: 'short', month: 'short', day: 'numeric' })} →` }) : null)));
  }
  for (const group of groups) {
    if (track && group.track !== track) continue;
    const card = el('details', { class: 'card track', open: true },
      el('summary', {}, el('span', { class: 'trackname', text: group.track }), el('span', { class: 'muted', text: `${group.sections.length} section${group.sections.length === 1 ? '' : 's'}` })));
    for (const s of group.sections) {
      const slot = el('div');
      historySlots.push({ section: s, slot });
      card.append(el('section', { class: `section${route.focus === s.id ? ' focus' : ''}`, id: `w-${s.id}` },
        el('h3', {}, s.title || 'Untitled', s.score && s.score !== 'Not Scored' ? el('span', { class: 'pill', text: s.score }) : null),
        slot,
        s.description ? richText(s.description) : null,
        s.movements.length ? el('p', { class: 'muted moves', text: `Movements: ${s.movements.join(', ')}` }) : null));
    }
    cards.append(card);
  }
  swipe(cards, () => go(addDays(date, 1)), () => go(addDays(date, -1)));
  const basis = el('div', {}, el('p', { class: 'muted', text: 'Loading suggestions\u2026' }));
  const recovery = el('div', { class: 'recovery-slot' });
  target.replaceChildren(el('div', { class: 'sticky' }, bar, present.length ? chips : null), heading, recovery, cards, basis, syncLine(manifest));
  try {
    const snapshot = await loadSnapshot();
    if (run !== dayRun) return;
    try {
      const card = recoveryCard(recoveryCheck(snapshot.garmin?.daily, date, today, {
        generatedAt: snapshot.generatedAt, apiSyncedAt: snapshot.sources?.garmin?.apiSyncedAt ?? null, now: new Date(),
      }));
      if (card) recovery.replaceChildren(card);
    } catch {
      recovery.replaceChildren(el('p', { class: 'warn', role: 'status', text: 'Could not show the recovery check. Workouts and suggestions are unaffected.' }));
    }
    let shown = 0;
    for (const { section, slot } of historySlots) {
      const blocks = coachBlocks(section, snapshot.sugarwod, date);
      shown += blocks.length;
      slot.replaceChildren(...blocks);
    }
    if (shown) {
      basis.replaceChildren(el('p', { class: 'muted', text: `Guidance uses the programmed workout. Personal comparisons use only SugarWOD results dated before ${date} (snapshot ${String(snapshot.generatedAt).slice(0, 10)}, latest result ${snapshot.sources.sugarwod.lastDate ?? 'not recorded'}).` }));
    } else {
      basis.remove();
    }
  } catch (error) {
    if (run !== dayRun) return;
    basis.replaceChildren(el('p', { class: 'warn', role: 'status', text: 'Could not load suggestions. Workouts are still available.' }),
      el('button', { type: 'button', class: 'btn', text: 'Retry suggestions', onclick: () => renderDay(target, route, navigate, loadSnapshot) }));
  }
  if (route.focus) document.getElementById(`w-${route.focus}`)?.scrollIntoView({ block: 'center' });
}

function swipe(node, onLeft, onRight) {
  let start = null;
  node.addEventListener('touchstart', (e) => (start = e.touches.length === 1 ? [e.touches[0].clientX, e.touches[0].clientY] : null), { passive: true });
  node.addEventListener('touchend', (e) => {
    if (!start) return;
    const dx = e.changedTouches[0].clientX - start[0];
    const dy = e.changedTouches[0].clientY - start[1];
    start = null;
    if (Math.abs(dx) > 80 && Math.abs(dy) < 50) (dx < 0 ? onLeft : onRight)();
  });
}

let searchRun = 0;
let searchUI = null;

export async function renderSearch(target, route, navigate) {
  const run = ++searchRun;
  let manifest;
  try {
    manifest = await loadManifest();
  } catch (error) {
    failure(target, error, () => renderSearch(target, route, navigate));
    return;
  }
  // The form survives route updates while typing, so focus and caret are kept.
  if (!searchUI || !target.contains(searchUI.form)) {
    const input = el('input', { type: 'search', name: 'q', placeholder: 'Search workouts, e.g. deadlift', 'aria-label': 'Search workouts', enterkeyhint: 'search', autocomplete: 'off' });
    const select = el('select', { name: 'track', 'aria-label': 'Track' },
      el('option', { value: '', text: 'All tracks' }),
      ...manifest.tracks.map((t) => el('option', { value: t.name, text: t.name })));
    const submit = () => navigate({ view: 'search', q: input.value.trim(), track: select.value || null }, true);
    let timer;
    input.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(submit, 350);
    });
    select.addEventListener('change', submit);
    const form = el('form', { class: 'searchform', role: 'search', onsubmit: (e) => (e.preventDefault(), clearTimeout(timer), submit()) },
      input, select, el('button', { type: 'submit', class: 'btn', text: 'Search' }));
    searchUI = { form, input, select, body: el('div') };
    target.replaceChildren(form, searchUI.body, syncLine(manifest));
    input.value = route.q;
    if (!route.q) input.focus({ preventScroll: true });
  }
  const { input, select, body } = searchUI;
  if (document.activeElement !== input) input.value = route.q;
  select.value = route.track && manifest.tracks.some((t) => t.name === route.track) ? route.track : '';
  const status = el('p', { class: 'muted', role: 'status' });
  const list = el('ol', { class: 'results' });
  const more = el('button', { type: 'button', class: 'btn', hidden: true, text: 'Show more' });
  body.replaceChildren(status, list, more);

  const tokens = tokenize(route.q);
  if (!tokens.length) {
    status.textContent = 'Search titles, descriptions and movements across all programming.';
    return;
  }
  const found = [];
  let shown = 0;
  const show = () => {
    for (const w of found.slice(shown, shown + PAGE)) {
      const text = snippet(w.description || w.movements.join(', '), tokens);
      const title = snippet(w.title || 'Untitled', tokens, 200);
      const p = el('p', { class: 'snippet' });
      for (const s of text) p.append(s.mark ? el('mark', { text: s.text }) : s.text);
      const h = el('span', { class: 'rtitle' });
      for (const s of title) h.append(s.mark ? el('mark', { text: s.text }) : s.text);
      list.append(el('li', {}, el('a', { href: formatRoute({ view: 'day', date: w.date, track: w.track, focus: w.id }), class: 'result' },
        el('span', { class: 'muted', text: `${dayLabel(w.date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })} · ${w.track}` }), h, p)));
    }
    shown = Math.min(found.length, shown + PAGE);
    more.hidden = shown >= found.length;
  };
  more.addEventListener('click', show);

  const order = searchMonths(manifest);
  const pending = new Map();
  const want = (i) => {
    if (i < order.length && !pending.has(i)) pending.set(i, loadMonth(manifest, order[i].month).then((w) => ({ w }), (error) => ({ error })));
  };
  for (let i = 0; i < 4; i++) want(i);
  let failed = 0;
  for (let i = 0; i < order.length; i++) {
    want(i + 4);
    const { w, error } = await pending.get(i);
    if (run !== searchRun) return;
    if (error) failed++;
    else {
      const hits = w.filter((x) => (!route.track || x.track === route.track) && matches(x, tokens)).reverse();
      found.push(...hits);
      if (shown < PAGE && found.length > shown) show();
      else more.hidden = shown >= found.length;
    }
    status.textContent = `${found.length} result${found.length === 1 ? '' : 's'}${i + 1 < order.length ? ` · searching ${order[i + 1].month}… (${i + 1} of ${order.length} months)` : ''}`;
  }
  if (failed) {
    status.textContent += ` · ${failed} month${failed === 1 ? '' : 's'} failed to load. `;
    status.append(el('button', { type: 'button', class: 'btn', onclick: () => renderSearch(target, route, navigate), text: 'Retry' }));
  } else if (!found.length) status.textContent = 'No matches.';
}
