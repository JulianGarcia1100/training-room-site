// Hash router: #/day/YYYY-MM-DD?track=..., #/search?q=...&track=..., #/results. No hash shows today.
import { formatRoute, parseRoute } from './workouts-logic.js';
import { renderReview } from './results-review.js';
import { renderDay, renderSearch } from './workouts.js';

const $ = (selector) => document.querySelector(selector);
const PAGE = 25;

const text = (value) => (value === null || value === undefined || value === '' ? '\u2014' : String(value));
const date = (iso) => (iso ? iso.slice(0, 10) : 'no data');

function row(cells, wideIndexes = [], labels = []) {
  const tr = document.createElement('tr');
  cells.forEach((value, i) => {
    const td = document.createElement('td');
    td.textContent = text(value);
    if (labels[i]) td.dataset.label = labels[i];
    if (wideIndexes.includes(i)) td.className = 'wide';
    tr.append(td);
  });
  return tr;
}

const duration = (seconds) =>
  seconds == null ? null : `${Math.floor(Math.round(seconds / 60) / 60)}h ${String(Math.round(seconds / 60) % 60).padStart(2, '0')}m`;
const km = (meters) => (meters == null ? null : `${(meters / 1000).toFixed(2)} km`);
const energy = (kcal) => (kcal == null ? null : kcal.toLocaleString(undefined, { maximumFractionDigits: 1 }));

async function load(path) {
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

let snapshotPromise = null;
function loadSnapshot() {
  snapshotPromise ??= load('data/snapshot.json');
  snapshotPromise.catch(() => (snapshotPromise = null));
  return snapshotPromise;
}

// The results tables load only when the Results view is first opened.
let resultsLoaded = null;
async function renderResults() {
  const snapshot = await loadSnapshot().catch(() => null);
  if (!snapshot) {
    $('#sources').textContent = 'No snapshot available yet.';
    resultsLoaded = null;
    return;
  }
  const { sugarwod, garmin } = snapshot.sources;
  $('#sources').textContent =
    `Snapshot generated ${date(snapshot.generatedAt)}, not live. SugarWOD: ${sugarwod.resultCount} results, latest ${date(sugarwod.lastDate)}` +
    (sugarwod.lastExportReceivedAt ? `, export received ${date(sugarwod.lastExportReceivedAt)}` : '') +
    `. Garmin: ${garmin ? `${garmin.activityCount} activities, latest ${date(garmin.lastActivityLocal)}; daily data through ${date(garmin.lastDailyDate)}. ${garmin.apiSyncedAt ? `API synced ${date(garmin.apiSyncedAt)}` : 'Archive only; API not connected yet'}` : 'not connected yet'}.`;
  let shown = 0;
  const body = $('#sugarwod tbody');
  const more = $('#more');
  const showMore = () => {
    for (const r of snapshot.sugarwod.slice(shown, shown + PAGE))
      body.append(row([r.date, r.title, r.score, r.scoreType, r.rxOrScaled, r.pr, r.notes], [1, 6]));
    shown += PAGE;
    more.hidden = shown >= snapshot.sugarwod.length;
  };
  more.addEventListener('click', showMore);
  showMore();

  const paged = (selector, button, entries, cells) => {
    const labels = [...document.querySelectorAll(`${selector} th`)].map((th) => th.textContent);
    let shown = 0;
    const show = () => {
      for (const entry of entries.slice(shown, shown + PAGE))
        $(`${selector} tbody`).append(row(cells(entry), [], labels));
      shown += PAGE;
      $(button).hidden = shown >= entries.length;
    };
    $(button).addEventListener('click', show);
    show();
  };
  $('#garmin-range').textContent = garmin
    ? `${garmin.activityCount} activities from ${date(garmin.firstActivityLocal)} to ${date(garmin.lastActivityLocal)}. Activity titles use generic types to keep places private.`
    : 'No Garmin activities stored.';
  const lastReadiness = snapshot.garmin.daily.find((d) => d.trainingReadiness != null)?.date;
  $('#daily-range').textContent = garmin
    ? `${snapshot.garmin.daily.length} days from ${date(garmin.firstDailyDate)} to ${date(garmin.lastDailyDate)}. Missing measurements stay blank.` +
      (lastReadiness ? ` Readiness is archive-only (last value ${date(lastReadiness)}); Garmin\u2019s official API does not provide it, so it is not updated.` : '')
    : 'No Garmin daily data stored.';
  paged('#garmin', '#more-garmin', snapshot.garmin.activities, (a) =>
    [a.startLocal, a.name, a.type, duration(a.durationSeconds), km(a.distanceMeters), a.averageHeartRate, a.maxHeartRate, energy(a.calories)]);
  paged('#daily', '#more-daily', snapshot.garmin.daily, (d) =>
      [
        d.date, d.totalSteps, d.restingHeartRate, duration(d.sleepSeconds), d.sleepScore,
        d.bodyBatteryLowestValue == null || d.bodyBatteryHighestValue == null ? null : `${d.bodyBatteryLowestValue}\u2013${d.bodyBatteryHighestValue}`,
        d.averageStressLevel, d.trainingReadiness, d.hrvLastNight,
      ]);
}

let current = parseRoute(location.hash);

function navigate(route, replace = false) {
  const hash = formatRoute(route);
  if (hash === location.hash) return;
  if (replace) history.replaceState(null, '', hash);
  else history.pushState(null, '', hash);
  render();
}

function render() {
  const previous = current;
  current = parseRoute(location.hash);
  for (const view of ['day', 'search', 'results']) $(`#view-${view}`).hidden = current.view !== view;
  for (const tab of document.querySelectorAll('nav a')) tab.setAttribute('aria-current', String(tab.dataset.view === current.view));
  if (current.view === 'results') {
    renderReview($('#review'), current, loadSnapshot);
    resultsLoaded ??= renderResults();
  } else if (current.view === 'search') renderSearch($('#view-search'), current, navigate);
  else renderDay($('#view-day'), current, navigate, loadSnapshot);
  if (previous.view !== current.view || current.view === 'day') window.scrollTo(0, 0);
}

document.addEventListener('keydown', (e) => {
  if (current.view !== 'day' || e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')) return;
  if (e.key === 'ArrowLeft') document.querySelector('[aria-label="Previous day"]')?.click();
  if (e.key === 'ArrowRight') document.querySelector('[aria-label="Next day"]')?.click();
});
window.addEventListener('hashchange', render);
$('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  $('#main').focus();
  $('#main').scrollIntoView();
});
render();
