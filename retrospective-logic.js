// After-workout review for the Results page: one review per SugarWOD result on a date. Comparisons use only
// earlier results in the same division, and Garmin is attached only as a conservative, probable timer match.
import { heldAcrossSets, measurement, norm, parsePrescription, rxLabel, same } from './target-logic.js';

const DAY = 86_400_000;
const clock = (seconds) => {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
};
const localDate = (activity) => String(activity.startLocal ?? '').slice(0, 10);
const compareScores = (a, b) => {
  for (let i = 0; i < a.value.length; i++) {
    const delta = a.value[i] - b.value[i];
    if (delta) return delta * a.direction;
  }
  return 0;
};
const eligibleHiit = (activities, date) => activities.filter((activity) =>
  activity.type === 'hiit' && localDate(activity) === date && Number.isFinite(activity.durationSeconds));
const timedResult = (row) => {
  const score = measurement(row);
  return score?.kind === 'time' ? score.value[0] : null;
};
const fitsWindow = (duration, score) => duration >= score - 5 && duration <= score * 1.25 + 60;

// SugarWOD exports carry a date but no start time, so a Garmin activity is only a probable match: exactly one
// same-local-date HIIT activity and exactly one timed result whose score fits the timer window.
export function pairGarmin(rows, activities, date, sources = {}) {
  const hiit = eligibleHiit(activities, date);
  if (hiit.length > 1) return { state: 'ambiguous', activity: null, reason: 'more than one HIIT activity was recorded that day.' };
  if (hiit.length === 0) {
    const syncedAt = Date.parse(sources.garmin?.apiSyncedAt ?? '');
    const nextDayNoon = Date.parse(`${date}T00:00:00Z`) + DAY + DAY / 2;
    return !(syncedAt >= nextDayNoon)
      ? { state: 'unavailable', activity: null, reason: 'Garmin may not have synced through this date yet.' }
      : { state: 'unmatched', activity: null, reason: 'no HIIT activity was recorded that day.' };
  }
  const candidates = rows.filter((row) => row.date === date && timedResult(row) !== null && fitsWindow(hiit[0].durationSeconds, timedResult(row)));
  if (candidates.length > 1) return { state: 'ambiguous', activity: null, reason: 'more than one timed result fits the HIIT timer.' };
  if (candidates.length === 1) return { state: 'probable', activity: hiit[0], row: candidates[0], reason: null };
  return { state: 'unmatched', activity: null, reason: 'the HIIT timer does not fit this score.' };
}

function loggedSets(row) {
  try {
    const sets = JSON.parse(row.setDetails || '[]');
    return Array.isArray(sets) ? sets : [];
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    return [];
  }
}

const loadMovement = (row, prescription) => norm(row.barbellLift || prescription.movement);
const sameLoadPrescription = (row, prescription, other, otherPrescription) =>
  loadMovement(row, prescription) === loadMovement(other, otherPrescription)
  && ['movement', 'sets', 'reps', 'wave', 'build', 'perSide', 'implement']
    .every((key) => prescription[key] === otherPrescription[key]);

// A top score alone does not establish completion. Apply the same gate to today's result and history.
function loadCaution(row, current, prescription) {
  const sets = loggedSets(row);
  const logged = sets.filter((set) => Number.isFinite(set?.load) && set.load > 0).length;
  const held = heldAcrossSets(row.description ?? '');
  const failed = /fail/i.test(row.notes ?? '') || sets.some((set) => set?.success === false);
  const countLine = prescription.sets > 0 && logged !== prescription.sets
    ? `The prescription calls for ${prescription.sets} sets, but ${logged} ${logged === 1 ? 'set is' : 'sets are'} logged, so it cannot confirm every prescribed set was completed.`
    : null;
  if (failed) return {
    headline: 'Top load logged; a failed set is noted',
    takeaway: held && prescription.sets > 0
      ? `The prescription asks for one load across all ${prescription.sets} sets; next time choose a load you can complete for every set, and log each set.`
      : 'Next time consider a slightly lighter, repeatable working load, and log each set.',
    lines: [countLine, 'A failed attempt is recorded, so this load is not graded as a completed result.'].filter(Boolean),
  };
  if (!loadMovement(row, prescription) || !(prescription.sets > 0) || !(prescription.reps > 0)) return {
    headline: 'Load recorded; comparison is unclear',
    takeaway: 'Log the movement, sets and reps so a future repeat has a like-for-like comparison.',
    lines: ['The movement or full set/rep scheme is unclear, so this result is not graded against earlier loads.'],
  };
  if (sets.length !== prescription.sets || logged !== sets.length
    || sets.some((set) => set.success !== true)
    || !sets.some((set) => set.load === current.value[0])
    || (held && sets.some((set) => set.load !== current.value[0]))) return {
    headline: 'Top load logged; set completion is unclear',
    takeaway: 'Next time log each completed set and its load so the result can be compared reliably.',
    lines: [countLine, held
      ? 'The set log cannot confirm the scored load was completed for every set.'
      : 'The set log cannot confirm all prescribed sets and the scored load were completed successfully.'].filter(Boolean),
  };
  if (row.notes?.trim()) return {
    headline: 'Load recorded; notes need context',
    takeaway: 'Keep recording each set and any changes to the prescribed reps or movement.',
    lines: ['Your note may qualify the recorded load or scheme, so this result is not graded against earlier loads.'],
  };
  return null;
}

const earlier = (row, rows) => rows.filter((item) => item.date && item.date < row.date && norm(item.rxOrScaled) === norm(row.rxOrScaled));
const noteBreaks = (row) => /\b(?:breaks?|broke|stopped)\b/i.test(row.notes ?? '');
const BREAK_TAKEAWAY = 'Your note records breaks; on a repeat, consider planned smaller sets from the start and note where breaks happen.';

function comparablePrior(row, rows, current, prescription) {
  return earlier(row, rows).filter((item) => same(item.description, row.description))
    .map((item) => ({ row: item, measure: measurement(item) }))
    .filter((item) => item.measure?.kind === current.kind && item.measure.unit === current.unit)
    .filter((item) => {
      if (!prescription) return true;
      const otherPrescription = parsePrescription(item.row);
      return sameLoadPrescription(row, prescription, item.row, otherPrescription)
        && !loadCaution(item.row, item.measure, otherPrescription);
    })
    .sort((a, b) => b.row.date.localeCompare(a.row.date));
}

const incomplete = (row) => /\b(?:cap(?:ped)?|dnf|did not (?:finish|complete)|didn['’]?t (?:finish|complete)|not completed|incomplete|unfinished|partial|failed|skipped|omitted|cut short|only \d+ (?:rounds?|reps?)|scaled|substitut(?:e|ed|ion)|modif(?:ied|ication)|instead)\b/i.test(`${row.score ?? ''} ${row.notes ?? ''}`);

// The chart is stricter than the review: ambiguous caps, modifications and duplicate days are omitted.
export function scoreProgress(row, rows) {
  const current = measurement(row);
  if (!current || !['rx', 'scaled'].includes(norm(row.rxOrScaled)) || incomplete(row)
    || /(?:\bcap\b|\btime\s*cap\b)/i.test(row.description ?? '')) {
    return { points: [], message: 'Progress chart unavailable: the score, division or completed workout is not clear enough to compare.' };
  }
  if (current.kind === 'load' && !current.unit) {
    return { points: [], message: 'Progress chart unavailable: the load unit was not recorded.' };
  }
  const prescription = current.kind === 'load' ? parsePrescription(row) : null;
  if (prescription && loadCaution(row, current, prescription)) {
    return { points: [], message: 'Progress chart unavailable: the completed load or set details are not clear enough to compare.' };
  }
  const prior = comparablePrior(row, rows, current, prescription).filter(({ row: item }) =>
    norm(item.title) === norm(row.title) && !incomplete(item));
  const counts = new Map();
  for (const item of prior) counts.set(item.row.date, (counts.get(item.row.date) ?? 0) + 1);
  const unique = prior.filter((item) => counts.get(item.row.date) === 1);
  if (!unique.length) return { points: [], message: 'No earlier comparable result; use this as a baseline for a future repeat.' };

  const entries = [...unique.slice(0, 7).reverse(), { row, measure: current }];
  const measures = entries.map((item) => item.measure);
  const ranked = current.kind === 'rounds + reps';
  const ranks = ranked ? [...measures].sort(compareScores).filter((item, index, list) => index === 0 || compareScores(item, list[index - 1]) !== 0) : [];
  const values = measures.map((item) => ranked ? ranks.findIndex((rank) => compareScores(item, rank) === 0) : item.value[0]);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const previous = unique[0];
  const comparison = compareScores(current, previous.measure);
  const difference = Number(Math.abs(current.value[0] - previous.measure.value[0]).toPrecision(12));
  const change = current.kind === 'rounds + reps' ? (comparison > 0 ? 'Ahead of' : 'Behind')
    : current.kind === 'time' ? `${clock(difference)} ${comparison > 0 ? 'faster than' : 'slower than'}`
      : `${difference} ${current.kind === 'load' ? current.unit : current.kind} ${comparison > 0 ? 'higher than' : 'lower than'}`;
  return {
    points: entries.map((item, index) => ({
      date: item.row.date, score: item.row.score, current: index === entries.length - 1,
      position: max === min ? 50 : 5 + 90 * (values[index] - min) / (max - min),
    })),
    direction: current.kind === 'time' ? 'Time: lower is faster.'
      : current.kind === 'load' ? `Load (${current.unit}): higher is more.`
        : `${current.kind}: higher is more.`,
    scale: ranked ? 'Dots are ordered by rounds, then reps; spacing shows rank, not rep differences.'
      : `Dots use a shared scale from ${entries[values.indexOf(min)].row.score} to ${entries[values.indexOf(max)].row.score}.`,
    comparison: comparison === 0 ? `Matched ${previous.row.score} on ${previous.row.date}.`
      : `${change} ${previous.row.score} on ${previous.row.date}.`,
    limited: unique.length > 7,
  };
}

// Returns a headline, an actionable takeaway (or null when nothing is supported) and supporting detail lines.
function scoreReview(row, rows) {
  const current = measurement(row);
  if (!current) return { headline: 'Result recorded', takeaway: null, lines: ['This score format cannot be compared reliably.'] };
  const prescription = current.kind === 'load' ? parsePrescription(row) : null;
  if (prescription) {
    const caution = loadCaution(row, current, prescription);
    if (caution) return caution;
  }
  const prior = comparablePrior(row, rows, current, prescription);
  const breaks = (current.kind === 'time' || current.kind === 'rounds + reps') && noteBreaks(row) ? BREAK_TAKEAWAY : null;
  if (prior.length) {
    const best = [...prior].sort((a, b) => compareScores(b.measure, a.measure))[0];
    const comparison = compareScores(current, best.measure);
    const diff = (current.value[0] - best.measure.value[0]) * current.direction;
    const unit = current.unit ? ` ${current.unit}` : '';
    const gap = current.kind === 'time' ? `${clock(Math.abs(diff))} ${diff > 0 ? 'faster' : 'slower'}`
      : current.kind === 'rounds + reps' ? (comparison > 0 ? 'ahead' : 'behind')
        : `${Math.abs(diff)}${unit} ${diff > 0 ? 'higher' : 'lower'}`;
    const lines = [comparison === 0
      ? `Same as your best earlier ${rxLabel(row.rxOrScaled)} score, ${best.row.score} on ${best.row.date}.`
      : `Best earlier ${rxLabel(row.rxOrScaled)} score: ${best.row.score} on ${best.row.date}; this result was ${gap}.`];
    if (prior[0] !== best) lines.push(`Most recent earlier result: ${prior[0].row.score} on ${prior[0].row.date}.`);
    return comparison === 0 ? { headline: 'Matched your best earlier result', takeaway: breaks ?? 'Use this as the reference for the next repeat.', lines }
      : comparison > 0 ? { headline: 'Ahead of your best earlier result', takeaway: breaks ?? 'Use this as the new reference for the next repeat.', lines }
        : { headline: 'Behind your best earlier result', takeaway: breaks ?? `Your ${best.row.score} on ${best.row.date} remains the reference to chase on a repeat.`, lines };
  }
  if (current.kind === 'load') {
    return { headline: 'Load recorded', takeaway: 'Log each set so a future repeat has a like-for-like comparison.',
      lines: ['No earlier completed result with the same workout, movement, set/rep scheme, division and unit is available for comparison.'] };
  }
  return { headline: 'A new baseline for this workout',
    takeaway: breaks ?? 'Use this as the reference for a future repeat; noting where you break will make that comparison more useful.',
    lines: [`No earlier result for the same workout in the ${rxLabel(row.rxOrScaled)} division is available for comparison.`] };
}

function heartRateContext(activity, rows, activities, date, sources) {
  if (!Number.isFinite(activity.averageHeartRate)) return null;
  const earlierDates = [...new Set(rows.filter((row) => row.date && row.date < date).map((row) => row.date))];
  const values = earlierDates.map((day) => pairGarmin(rows, activities, day, sources))
    .filter((pair) => pair.state === 'probable' && Number.isFinite(pair.activity.averageHeartRate)
      && Math.abs(pair.activity.durationSeconds - activity.durationSeconds) <= 300)
    .map((pair) => pair.activity.averageHeartRate).sort((a, b) => a - b);
  if (values.length < 5) return null;
  const mid = Math.floor(values.length / 2);
  const median = values.length % 2 ? values[mid] : Math.round((values[mid - 1] + values[mid]) / 2);
  return { median, count: values.length, direction: activity.averageHeartRate > median ? 'above' : activity.averageHeartRate < median ? 'below' : 'at' };
}

// Dates with at least one SugarWOD result, newest first.
export const reviewDates = (rows) => [...new Set(rows.map((row) => row.date).filter(Boolean))].sort().reverse();

export function reviewDay(rows, activities, date, sources = {}) {
  const results = rows.filter((row) => row.date === date);
  if (!results.length) return [];
  const pair = pairGarmin(rows, activities, date, sources);
  return results.map((row) => {
    const review = scoreReview(row, rows);
    const lines = [...review.lines];
    if (row.notes?.trim()) lines.push(`Your note: “${row.notes.trim()}”`);
    const timed = timedResult(row) !== null;
    const match = pair.state === 'probable' && pair.row === row;
    const garmin = match ? {
      duration: pair.activity.durationSeconds,
      averageHeartRate: pair.activity.averageHeartRate ?? null,
      maxHeartRate: pair.activity.maxHeartRate ?? null,
      calories: pair.activity.calories ?? null,
      heartRateContext: heartRateContext(pair.activity, rows, activities, date, sources),
    } : null;
    let garminNote = null;
    if (garmin) lines.push('Probable Garmin match: the only HIIT activity that day, with a timer that fits this score. Inferred from date and duration, not a confirmed identity.');
    else if (timed) garminNote = `No Garmin match: ${pair.state === 'probable' ? 'the HIIT timer fits another timed result.' : pair.reason}`;
    else lines.push(`Garmin not attributed: only timed results are paired with a HIIT timer${pair.state === 'probable' ? `; that day's timer fits ${pair.row.title}` : ''}.`);
    return {
      result: { date: row.date, title: row.title, score: row.score, scoreType: row.scoreType, rxOrScaled: row.rxOrScaled, rxLabel: rxLabel(row.rxOrScaled), notes: row.notes ?? '' },
      headline: review.headline,
      takeaway: review.takeaway,
      progress: scoreProgress(row, rows),
      lines,
      garmin,
      garminNote,
    };
  });
}

// Status for a date without SugarWOD results: not yet exported, or simply none in the snapshot.
export function reviewDayStatus(rows, date, today, sources = {}) {
  if (rows.some((row) => row.date === date)) return null;
  if (date > today) return { kind: 'future', text: 'No results yet: this date is in the future.' };
  const latest = sources.sugarwod?.lastDate ?? null;
  const received = sources.sugarwod?.lastExportReceivedAt;
  const receivedText = received ? ` Last export received ${received.slice(0, 10)}.` : '';
  return !latest || latest < date
    ? { kind: 'awaiting', text: `SugarWOD results run through ${latest ?? 'no date'}; this day is not in the snapshot yet.${receivedText}` }
    : { kind: 'none', text: `No SugarWOD results for this day are in the snapshot.${receivedText}` };
}

export const garminClock = (seconds) => (Number.isFinite(seconds) ? clock(seconds) : 'not recorded');
