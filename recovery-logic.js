// Morning recovery check: a pure, deterministic read of Garmin sleep and recovery summaries for a
// viewed date. It reports observations against the owner's own baselines, never a score, a
// prediction or a changed target. Everything compared for date D was knowable at the 04:40 refresh:
// nothing dated on or after D feeds a baseline, and the full-day stress average is taken from D-1.
import { addDays } from './workouts-logic.js';

export const BASELINE_DAYS = 28;
export const MIN_BASELINE_DAYS = 14;
export const RESTING_HR_RISE = 3; // bpm above the usual
export const SLEEP_SHORT_SECONDS = 3600; // below the usual
// Any shortfall against Garmin's need fired on 185 of 213 real nights (median gap 1 h), so only a
// large shortfall counts; the plain gap is still shown.
export const SLEEP_NEED_SHORT_SECONDS = 7200;
export const STRESS_RISE = 10; // points above the usual
export const SIGNALS_TO_FLAG = 2;
export const STALE_SYNC_HOURS = 30;

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const num = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : null);
const above = (min) => (value) => { const n = num(value); return n !== null && n > min ? n : null; };
const positive = above(0);
const nonNegative = (value) => { const n = num(value); return n !== null && n >= 0 ? n : null; };

export function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function formatDuration(seconds) {
  const minutes = Math.round(Math.abs(seconds) / 60);
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')} min`;
}

// Each lane is independently scaled and labels its bounds; it is not a recovery score.
export function recoveryLane(signal) {
  const value = num(signal.value);
  const low = num(signal.key === 'hrv' ? signal.low : signal.baseline);
  const high = signal.key === 'hrv' ? num(signal.high) : null;
  if (value === null || low === null || value < 0 || low < 0) return null;
  const upper = high !== null && high >= low ? high : null;
  const values = [value, low, ...(upper === null ? [] : [upper])];
  const min = Math.max(0, Math.min(...values) * 0.8);
  const max = Math.max(...values) * 1.2 || 1;
  const position = (n) => 100 * (n - min) / (max - min);
  const format = signal.key === 'sleep' ? formatDuration : (n) => String(Math.round(n * 10) / 10);
  const unit = signal.key === 'restingHeartRate' ? ' bpm' : signal.key === 'hrv' ? ' ms' : signal.key === 'stress' ? ' stress points' : '';
  return {
    value: position(value), reference: position(low),
    rangeWidth: upper === null ? null : position(upper) - position(low),
    scale: `Scale ${format(min)} to ${format(max)}${unit}`,
  };
}

const round1 = (value) => Math.round(value * 10) / 10;
const signed = (value) => `${value > 0 ? '+' : value < 0 ? '\u2212' : '\u00b1'}${Math.abs(round1(value))}`;
const STATUS_LABEL = { NONE: 'none', POOR: 'poor', LOW: 'low', UNBALANCED: 'unbalanced', BALANCED: 'balanced', INVALID: 'invalid' };

// Median of the 28 days before `date` (never `date` itself or later). Needs MIN_BASELINE_DAYS usable days.
function baselineFor(byDate, date, pick, skip) {
  const values = [];
  for (let back = 1; back <= BASELINE_DAYS; back += 1) {
    const day = addDays(date, -back);
    if (day === skip) continue;
    const value = pick(byDate.get(day));
    if (value !== null) values.push(value);
  }
  return { days: values.length, median: values.length >= MIN_BASELINE_DAYS ? median(values) : null };
}

const thinBaseline = (days) => `Only ${days} usable day${days === 1 ? '' : 's'} before this date (need ${MIN_BASELINE_DAYS}).`;

function restingHeartRate(byDate, date, today) {
  const row = { key: 'restingHeartRate', label: 'Resting heart rate', date, status: 'missing' };
  const value = positive(byDate.get(date)?.restingHeartRate);
  const base = baselineFor(byDate, date, (r) => positive(r?.restingHeartRate));
  row.baselineDays = base.days;
  if (date === today) row.note = 'Today\u2019s value can still change as the day goes on.';
  if (value === null) return { ...row, detail: `No resting heart rate recorded for ${date}.` };
  if (base.median === null) return { ...row, value, valueText: `${value} bpm`, detail: thinBaseline(base.days) };
  const delta = value - base.median;
  const off = delta >= RESTING_HR_RISE;
  return {
    ...row, status: off ? 'off' : 'ok', value, valueText: `${value} bpm`, baseline: base.median,
    baselineText: `usual ${round1(base.median)} bpm`, delta,
    detail: `${signed(delta)} bpm vs your usual${off ? ` (flag at +${RESTING_HR_RISE} or more)` : ''}`,
  };
}

function sleep(byDate, date) {
  const row = { key: 'sleep', label: 'Sleep', date, status: 'missing' };
  const source = byDate.get(date);
  const value = positive(source?.sleepSeconds);
  const need = positive(source?.sleepNeedSeconds);
  const base = baselineFor(byDate, date, (r) => positive(r?.sleepSeconds));
  row.baselineDays = base.days;
  if (value === null) return { ...row, detail: `No sleep recorded for the night ending ${date}.` };
  const parts = [];
  const reasons = [];
  let gap = '';
  let checked = 0;
  if (base.median !== null) {
    checked += 1;
    const short = base.median - value;
    parts.push(`usual ${formatDuration(base.median)}`);
    if (short >= SLEEP_SHORT_SECONDS) reasons.push(`${formatDuration(short)} below your usual`);
  }
  if (need !== null) {
    checked += 1;
    parts.push(`Garmin sleep need ${formatDuration(need)}`);
    if (need - value >= SLEEP_NEED_SHORT_SECONDS) reasons.push(`${formatDuration(need - value)} below Garmin\u2019s sleep need`);
    else if (value < need) gap = `${formatDuration(need - value)} below Garmin\u2019s sleep need (a gap this size is common for you and is not flagged)`;
  }
  const out = { ...row, value, valueText: formatDuration(value), baseline: base.median, need, baselineText: parts.join(' \u00b7 ') };
  if (!checked) return { ...out, detail: thinBaseline(base.days) };
  return { ...out, status: reasons.length ? 'off' : 'ok', reasons, detail: reasons.length ? reasons.join('; ') : gap || 'Within range of the comparisons that are available.' };
}

function hrv(byDate, date) {
  const row = { key: 'hrv', label: 'Overnight HRV', date, status: 'missing' };
  const source = byDate.get(date);
  const value = positive(source?.hrvLastNight);
  const low = positive(source?.hrvBalancedLow);
  const high = positive(source?.hrvBalancedUpper);
  const weekly = positive(source?.hrvWeeklyAverage);
  const status = typeof source?.hrvStatus === 'string' ? STATUS_LABEL[source.hrvStatus] ?? null : null;
  const context = [weekly !== null ? `7-day average ${round1(weekly)} ms` : null, status ? `Garmin status ${status}` : null].filter(Boolean);
  if (value === null) return { ...row, detail: `No overnight HRV recorded for the night ending ${date}.`, context };
  const out = { ...row, value, valueText: `${round1(value)} ms`, context };
  if (low === null) return { ...out, detail: 'Garmin did not give a balanced range for this night, so it is not compared.' };
  const off = value < low;
  return {
    ...out, status: off ? 'off' : 'ok', low, high,
    baselineText: `balanced range ${round1(low)}\u2013${high !== null ? round1(high) : '?'} ms`,
    detail: off ? `${round1(low - value)} ms below the bottom of your balanced range` : 'Within or above your balanced range.',
  };
}

// The completed previous day: the day being viewed is not finished at refresh time.
function stress(byDate, date) {
  const day = addDays(date, -1);
  const row = { key: 'stress', label: 'Daily stress', date: day, status: 'missing', note: `Previous day\u2019s (${day}) average: the full-day average for ${date} is not known at the morning refresh.` };
  const value = nonNegative(byDate.get(day)?.averageStressLevel);
  const base = baselineFor(byDate, date, (r) => nonNegative(r?.averageStressLevel), day);
  row.baselineDays = base.days;
  if (value === null) return { ...row, detail: `No average stress recorded for ${day}.` };
  if (base.median === null) return { ...row, value, valueText: `avg ${value}`, detail: thinBaseline(base.days) };
  const delta = value - base.median;
  const off = delta >= STRESS_RISE;
  return {
    ...row, status: off ? 'off' : 'ok', value, valueText: `avg ${value}`, baseline: base.median,
    baselineText: `usual ${round1(base.median)}`, delta,
    detail: `${signed(delta)} vs your usual${off ? ` (flag at +${STRESS_RISE} or more)` : ''}`,
  };
}

function context(byDate, date, today) {
  const row = byDate.get(date) ?? {};
  const items = [];
  const add = (label, value, unit = '') => { if (value !== null) items.push({ label, value: `${value}${unit}` }); };
  add('Sleep score', positive(row.sleepScore));
  for (const [label, key] of [['Deep', 'sleepDeepSeconds'], ['Light', 'sleepLightSeconds'], ['REM', 'sleepRemSeconds'], ['Awake', 'sleepAwakeSeconds']]) {
    const seconds = nonNegative(row[key]);
    if (seconds !== null) items.push({ label, value: formatDuration(seconds) });
  }
  add('Overnight heart rate', positive(row.sleepAverageHeartRate), ' bpm');
  add('Sleep stress', nonNegative(row.sleepAverageStress));
  add(date === today ? 'Body Battery high so far' : 'Body Battery high', nonNegative(row.bodyBatteryHighestValue));
  return items;
}

export const SIGNAL_COUNT = 4;

// Short names for the visible guidance; the values and baselines stay in the signal rows.
const OFF_PHRASE = {
  restingHeartRate: 'resting heart rate is up',
  sleep: 'sleep was short',
  hrv: 'overnight HRV is below your range',
  stress: 'yesterday\u2019s stress was high',
};
const joinList = (items) => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`);
const capitalize = (text) => text.charAt(0).toUpperCase() + text.slice(1);

// garmin: snapshot.garmin.daily rows; meta: { generatedAt, apiSyncedAt, now }.
export function recoveryCheck(daily, date, today, meta = {}) {
  if (!ISO.test(date ?? '') || !ISO.test(today ?? '')) return { state: 'unavailable', date, signals: [], context: [] };
  if (date > today) return { state: 'future', date, signals: [], context: [] };
  const byDate = new Map();
  for (const row of Array.isArray(daily) ? daily : []) if (row && ISO.test(row.date ?? '')) byDate.set(row.date, row);
  const latestSleepDate = [...byDate.entries()].filter(([, r]) => positive(r.sleepSeconds) !== null).map(([d]) => d).sort().at(-1) ?? null;
  const now = meta.now instanceof Date ? meta.now : new Date();
  const synced = meta.apiSyncedAt ? new Date(meta.apiSyncedAt) : null;
  const syncAgeHours = synced && !Number.isNaN(synced.getTime()) ? (now - synced) / 3600000 : null;
  const freshness = {
    generatedAt: meta.generatedAt ?? null, apiSyncedAt: meta.apiSyncedAt ?? null, latestSleepDate,
    syncAgeHours, stale: date === today && (syncAgeHours === null || syncAgeHours > STALE_SYNC_HOURS),
  };
  const base = { date, nightEnding: date, freshness, signals: [], context: [] };

  if (positive(byDate.get(date)?.sleepSeconds) === null) {
    const waiting = date === today || latestSleepDate === null || date > latestSleepDate;
    return {
      ...base, state: waiting ? 'awaiting-sync' : 'no-data',
      status: waiting ? 'Awaiting sync' : 'No data',
      guidance: waiting
        ? `Sleep for the night ending ${date} has not synced (newest: ${latestSleepDate ?? 'none'}), so there is no recovery read yet. Sync the watch in Garmin Connect and go by how the warm-up feels until the next refresh.`
        : `No Garmin sleep was recorded for the night ending ${date}. Nothing is filled in or estimated.`,
    };
  }

  const signals = [restingHeartRate(byDate, date, today), sleep(byDate, date), hrv(byDate, date), stress(byDate, date)];
  const off = signals.filter((s) => s.status === 'off');
  const missing = signals.filter((s) => s.status === 'missing');
  const checked = SIGNAL_COUNT - missing.length;
  const common = { ...base, signals, context: context(byDate, date, today), offKeys: off.map((s) => s.key), checked };

  const phrases = off.map((s) => OFF_PHRASE[s.key]);
  if (off.length >= SIGNALS_TO_FLAG) {
    return {
      ...common, state: 'flagged', status: 'Ease in',
      guidance: `Recovery signals are off your usual: ${joinList(phrases)}. Start easy and scale the load back if the warm-up feels heavy or flat; workout targets are unchanged.`,
    };
  }
  // A "steady" verdict is only given when the missing signals could not have changed it.
  if (off.length + missing.length >= SIGNALS_TO_FLAG) {
    return {
      ...common, state: 'incomplete', status: 'Not enough data',
      guidance: `Too little Garmin data to compare against your usual, so there is no recovery read${off.length ? ` (${joinList(phrases)})` : ''}. Go by how the warm-up feels.`,
    };
  }
  return {
    ...common, state: 'steady', status: 'Steady',
    guidance: off.length
      ? `${capitalize(phrases[0])}, but one signal on its own does not change the plan. Train as planned and let the warm-up confirm it.`
      : `Nothing stands out against your usual${missing.length ? ` in the ${checked} checks that had data` : ''}. Train as planned and let the warm-up confirm it.`,
  };
}
