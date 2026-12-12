// Deterministic targets for programmed sections. Only SugarWOD results dated strictly before the
// viewed day are used, and nothing is inferred about past effort that was not recorded.
import { programmedGoal, prescriptionCue } from './programmed-goals.js';
import { hasLoggedSet, recordedRunSplit, runDistance } from './pacing-plan.js';

const DAY = 86_400_000;
const STALE_LOAD_DAYS = 182;
const STALE_BENCHMARK_DAYS = 365;

export const norm = (value) => String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
const squash = (value) => String(value ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
// Result descriptions are the programmed text with line breaks removed, so equal text means the same workout.
export const same = (a, b) => squash(a) !== '' && squash(a) === squash(b);
const moveName = (value) => norm(value).replace(/&/g, 'and').replace(/\bdbs?\b/g, 'dumbbell').replace(/\bkbs?\b/g, 'kettlebell');
const generic = (title) => /^(?:(?:optional )?(?:workout|warm[ -]?up|cool[ -]?down|accessory|superset)(?: \d+)?(?: part \d+)?|part \d+|post|strength(?:[ /]skill)?(?: \(.*\))?)$/.test(norm(title));
const VARIANT_WORDS = new Set(['tempo', 'paused', 'pause', 'deficit', 'hang', 'power', 'block', 'deadstop']);

const days = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY);
const ago = (n) => (n < 14 ? `${n} days ago` : n < 70 ? `${Math.round(n / 7)} weeks ago` : `${Math.round(n / 30.4)} months ago`);
const round5 = (value) => Math.round(value / 5) * 5;
const span = (low, high) => (low === high ? `${low}` : `${low}\u2013${high}`);
export const rxLabel = (rx) => (norm(rx) === 'rx' ? 'RX' : norm(rx) === 'scaled' ? 'Scaled' : 'RX/scaled not recorded');
const mmss = (seconds) => `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, '0')}`;
export const heldAcrossSets = (body) => /\bsame (?:\w+ )?(?:weight|load) (?:across|for|on) (?:all |each |every )?(?:\d+ )?sets?\b/i.test(body);

export function parsePrescription(item) {
  const title = String(item.title ?? '').trim();
  const body = String(item.description ?? '');
  const lift = title.match(/^(.*\S)\s+(\d+)\s*[x\u00d7]\s*(\d+)$/i);
  const wave = lift ? null : title.match(/^(.*\S)\s+(\d+(?:\s*-\s*\d+)+)$/);
  const bodySets = body.match(/\b(\d+)\s*sets?\)?\s*:?\s*(?:of\s+)?(\d+)\s*(?:reps?\b|[a-z])/i);
  const bodyTimes = body.match(/\b(\d+)\s*[x\u00d7]\s*(\d+)\b/);
  const bodyWave = body.match(/\b(\d+(?:\s*-\s*\d+){2,})\b(?!\s*%)/);
  const rpe = body.match(/\bRPE\s*:?\s*(\d+(?:\.\d+)?)(?:\s*[-\u2013\u2014]\s*(\d+(?:\.\d+)?))?/i);
  const percent = body.match(/(\d{2,3})(?:\s*[-\u2013]\s*(\d{2,3}))?\s*%/);
  const bump = body.match(/\+\s*\d+(?:\.\d+)?\s*(?:lbs?|kgs?)\b/i);
  const scheme = wave?.[2] ?? (!lift && !bodySets && !bodyTimes ? bodyWave?.[1] : null);
  const rpeLow = rpe ? Number(rpe[1]) : null;
  const rpeHigh = rpe ? Number(rpe[2] ?? rpe[1]) : null;
  const base = lift?.[1] ?? wave?.[1] ?? title;
  const implementText = `${title} ${body}`;
  return {
    name: base.replace(/\s+/g, ' '),
    movement: generic(base) ? null : moveName(base),
    reps: lift ? Number(lift[3]) : bodySets ? Number(bodySets[2]) : !scheme && bodyTimes ? Number(bodyTimes[2]) : null,
    sets: lift && Number(lift[2]) > 1 ? Number(lift[2]) : bodySets ? Number(bodySets[1]) : !scheme && bodyTimes ? Number(bodyTimes[1]) : null,
    wave: scheme ? scheme.replace(/\s+/g, '') : null,
    rpe: rpe && rpeLow >= 1 && rpeHigh <= 10 && rpeLow <= rpeHigh ? { low: rpeLow, high: rpeHigh } : null,
    percent: percent ? `${percent[1]}${percent[2] ? `-${percent[2]}` : ''}` : null,
    bump: bump ? bump[0].replace(/\s+/g, '') : null,
    // The score is one top set (build up, heaviest, rep max), not a load held across every set.
    build: !heldAcrossSets(body) && /\bbuild\b|\bheaviest\b|\bestablish\b|\b\d+\s*-?\s*RM\b|\bheavy\s+(?:single|double|triple|\d+\s*-?\s*rep)/i.test(body),
    perSide: /\b(?:each|per)\s+(?:side|arm|leg|hand)\b/i.test(body),
    implement: /\b(?:dumbbells?|db)\b/i.test(implementText) ? 'dumbbell' : /\b(?:kettlebells?|kb)\b/i.test(implementText) ? 'kettlebell' : null,
  };
}

// Only an RPE the athlete recorded counts as effort: the notes or a per-set field, never the programming text.
export function recordedRpe(row) {
  let rpe = null;
  try {
    const sets = JSON.parse(row.setDetails || '[]');
    const top = (Array.isArray(sets) ? sets : []).filter((s) => Number.isFinite(s?.rpe)).sort((a, b) => b.load - a.load)[0];
    rpe = top ? top.rpe : null;
  } catch { /* setDetails is not always JSON */ }
  if (rpe === null) {
    const match = String(row.notes ?? '').match(/\bRPE\s*[:@]?\s*(\d+(?:\.\d+)?)/i);
    rpe = match ? Number(match[1]) : null;
  }
  return rpe !== null && rpe >= 1 && rpe <= 10 ? rpe : null;
}

// Reps-in-reserve model (Epley): a load that allows r reps at RPE x equals one that allows r + (10 - x) to failure.
const effort = (reps, rpe) => 1 + (reps + 10 - rpe) / 30;
export const rpeLoad = (load, reps, fromRpe, toRpe) => (load * effort(reps, fromRpe)) / effort(reps, toRpe);

export function measurement(row) {
  const type = norm(row.scoreType);
  const score = String(row.score ?? '').trim();
  if (type === 'load') {
    const match = score.match(/^(\d+(?:\.\d+)?)\s*(lbs?|kgs?)?$/i);
    return match ? { kind: 'load', value: [Number(match[1])], unit: (match[2] ?? '').toLowerCase().replace(/s$/, ''), direction: 1 } : null;
  }
  if (!type || type === 'time') {
    const match = score.match(/^(\d+):([0-5]\d)(?::([0-5]\d))?$/);
    if (!match) return null;
    const seconds = match[3] === undefined ? Number(match[1]) * 60 + Number(match[2])
      : Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    return { kind: 'time', value: [seconds], unit: '', direction: -1 };
  }
  if (type === 'rounds + reps' && /^\d+\+\d+$/.test(score)) return { kind: type, value: score.split('+').map(Number), unit: '', direction: 1 };
  if (['reps', 'calories', 'meters', 'feet', 'inches'].includes(type) && /^\d+(?:\.\d+)?$/.test(score)) return { kind: type, value: [Number(score)], unit: '', direction: 1 };
  return null;
}

const compare = (a, b) => {
  for (let i = 0; i < a.measure.value.length; i++) {
    const delta = a.measure.value[i] - b.measure.value[i];
    if (delta) return delta * a.measure.direction;
  }
  return 0;
};
const newest = (a, b) => b.row.date.localeCompare(a.row.date) || compare(b, a);
const best = (items) => items.reduce((winner, item) => (!winner || compare(item, winner) > 0 ? item : winner), null);

function sectionKind(section) {
  const score = norm(section.score);
  if (['time', 'load', 'rounds + reps', 'reps', 'calories', 'meters', 'feet', 'inches'].includes(score)) return score;
  // Blank-score sections are timed only when the text says so ("pressed for time" is not a timed workout).
  return !score && /\bfor time\b|^(?:part \d+ )?scor(?:e|ing)\s*=\s*time\s*$/im.test(String(section.description ?? '').replace(/pressed for time/gi, '')) ? 'time' : null;
}

const firstBy = (items, key) => {
  const seen = new Set();
  return items.filter((item) => !seen.has(key(item)) && seen.add(key(item)));
};
const repsText = (n) => `${n} rep${n === 1 ? '' : 's'}`;
const schemeLabel = (p) => p.wave ?? (p.reps ? `${p.sets > 1 ? `${p.sets}\u00d7${p.reps}` : repsText(p.reps)}${p.perSide ? ' each side' : ''}` : null);
const rpeText = (rpe) => (rpe.low === rpe.high ? `${rpe.low}` : `${rpe.low}\u2013${rpe.high}`);
const reserveText = (rpe) => `about ${span(10 - rpe.high, 10 - rpe.low)} ${10 - rpe.high === 1 && 10 - rpe.low === 1 ? 'rep' : 'reps'} in reserve`;
const implementNote = (p) => (p.implement ? `${p.implement === 'dumbbell' ? 'Dumbbell' : 'Kettlebell'} loads are shown as logged; per-hand vs total isn't recorded.` : null);

function loadHistory(section, p, rows, date) {
  return rows.filter((row) => row.date && row.date < date).flatMap((row) => {
    const measure = measurement(row);
    if (measure?.kind !== 'load' || !Number.isFinite(measure.value[0])) return [];
    const rp = parsePrescription(row);
    const movement = row.barbellLift ? moveName(row.barbellLift) : rp.movement;
    // Identical text is the same work only if the titles don't name different movements (generic accessory text repeats).
    const sameWork = same(row.description, section.description) && (!p.movement || !movement || movement === p.movement);
    return [{ row, measure, rp, movement, sameWork, rx: norm(row.rxOrScaled) }];
  }).sort(newest);
}

const sameScheme = (p, rp) => (p.wave || p.reps) && p.wave === rp.wave && p.reps === rp.reps;
// Why an earlier result is not like-for-like with the programmed work, or null when it is. A different programmed
// RPE is bridged only by an effort the athlete recorded; percent and implement differences are never converted.
function mismatch(p, h, { percent = true, effort = true } = {}) {
  if (p.implement !== h.rp.implement) return `different implement (${h.rp.implement ?? 'barbell or unstated'} vs ${p.implement ?? 'barbell or unstated'})`;
  if (p.perSide !== h.rp.perSide) return 'one side vs both sides';
  if (percent && p.percent !== h.rp.percent) return `different programmed percent (${h.rp.percent ? `${h.rp.percent}%` : 'none'} vs ${p.percent ? `${p.percent}%` : 'none'})`;
  if (percent && p.percent && p.bump !== h.rp.bump) return `different programmed add-on (${h.rp.bump ?? 'none'} vs ${p.bump ?? 'none'})`;
  if (effort && p.rpe && h.rp.rpe && rpeText(p.rpe) !== rpeText(h.rp.rpe) && recordedRpe(h.row) === null) {
    return `different programmed effort (RPE ${rpeText(h.rp.rpe)} then vs RPE ${rpeText(p.rpe)} now) and no recorded RPE to bridge it`;
  }
  return null;
}
// Multi-set work held at one load needs evidence over the same number of sets (or more, for a floor):
// one heavy top set is not proof of a load held for every set. When both score the heaviest set, top sets compare.
const setsOk = (p, rp, allowMore = false) => !(p.sets > 1) || (p.build && rp.build && rp.sets != null)
  || (!p.build && !rp.build && rp.sets != null && (allowMore ? rp.sets >= p.sets : rp.sets === p.sets));
const percentRange = (text) => {
  const [low, high = low] = String(text ?? '').split('-').map(Number);
  return low >= 30 && high <= 100 && low <= high ? { low, high } : null;
};
const stripVariants = (movement) => movement.split(' ').filter((word) => !VARIANT_WORDS.has(word)).join(' ');
const variantsOf = (movement) => movement.split(' ').filter((word) => VARIANT_WORDS.has(word));

function percentOpener(section, p, candidates) {
  if (!['back squat', 'front squat', 'bench press', 'deadlift', 'shoulder press'].includes(p.movement)
    || p.wave || p.perSide || p.implement || p.bump || !p.sets || !p.reps) return null;
  // Only a flat prescription explicitly tied to this lift's 1RM, not a wave, training max or % of another lift.
  const prescription = String(section.description).trim().match(/^(\d+) sets:\s*(\d+) reps\s*@\s*(\d+(?:\.\d+)?)(?:[-\u2013](\d+(?:\.\d+)?))?%\s*(?:of\s+)?1RM(?:\s*\(or RPE [\d.]+\/10\))?[ \t]*(?:\r?\n[-* ]*rest [^\n]+)?$/i);
  if (!prescription || Number(prescription[1]) !== p.sets || Number(prescription[2]) !== p.reps) return null;
  const pct = Number(prescription[3]), upper = Number(prescription[4] ?? pct);
  if (pct < 30 || pct > 85 || upper < pct || upper > 95) return null;
  for (const h of candidates) {
    const reps = h.rp.reps, load = h.measure.value[0];
    if (h.rx !== 'rx' || h.movement !== p.movement || h.rp.movement !== p.movement || !(load > 0) || h.row.notes?.trim()) continue;
    const max = norm(h.row.description).match(/^build (?:up )?to an? ([1-5])\s*-?\s*rm (.+)$/);
    if (!max || Number(max[1]) !== reps || max[2] !== p.movement) continue;
    if (!hasLoggedSet(h.row)) continue;
    const est = reps === 1 ? load : load * (1 + reps / 30);
    const opener = 5 * Math.floor(est * pct / 500);
    if (!opener) continue;
    const unit = h.measure.unit ? ` ${h.measure.unit}` : '';
    return { kind: 'estimate', lines: [`Opening set (${reps === 1 ? 'moderate' : 'low'} confidence): about ${opener}${unit}.`,
      `${pct}% of ${reps === 1 ? 'your logged' : 'an estimated'} ${Math.round(est)}${unit} single, from ${h.row.score} in the ${reps}RM test on ${h.row.date} (RX)${reps === 1 ? '.' : '; Epley estimate, not a tested single.'}`,
      `For ${schemeLabel(p)}, start at or below that opening load (rounded down to 5). The log does not establish a load for every set.${p.rpe ? ` Adjust to the programmed RPE ${rpeText(p.rpe)}.` : ''}`] };
  }
  return null;
}

function loadGuidance(section, p, rows, date) {
  if (p.movement && /\b(?:workout|strength|session|circuit|emom|amrap)\b/.test(p.movement)) p = { ...p, movement: null };
  const history = loadHistory(section, p, rows, date);
  const fresh = (h) => days(h.row.date, date) <= STALE_LOAD_DAYS;
  const related = history.filter((h) => h.sameWork || (p.movement && h.movement === p.movement));
  const shape = (h) => (h.sameWork ? h.rp.reps === p.reps && h.rp.wave === p.wave : sameScheme(p, h.rp)) && setsOk(p, h.rp);
  const exactAll = related.filter((h) => shape(h) && !mismatch(p, h));
  // Completed loads at more reps stay true whatever the percent or effort was, but not across implements or sides.
  const loadFact = (h) => !mismatch(p, h, { percent: false, effort: false });
  const lead = exactAll.find(fresh) ?? related.find(fresh) ?? exactAll[0] ?? related[0];
  const group = (items) => items.filter((h) => lead && h.rx === lead.rx && h.measure.unit === lead.measure.unit);
  const exact = group(exactAll);
  const note = [implementNote(p), p.bump ? `Programmed "${p.bump}": the text does not say what it is added to, so it is not included here.` : null].filter(Boolean).join(' ') || null;
  const label = schemeLabel(p);
  // Build-to-heavy work scores one top set, so a target is for that set, never for every set.
  const top = (rp) => (rp.build && rp.reps ? (rp.reps === 1 ? 'heaviest single' : `heaviest ${rp.reps}-rep set`) : null);
  const headline = (range) => (top(p) ? `Work up toward ${range} for the ${top(p)}` : `Suggested${label ? ` for ${label}` : ''}: ${range}`);
  const buildLine = top(p) ? `Build across the programmed ${label} as written; this load is for the top set only, not every set.` : null;
  const effortLine = p.rpe ? `Programmed target RPE ${rpeText(p.rpe)}. Past results have no recorded RPE, so effort is not factored in.` : null;
  if (exact.length && fresh(exact[0])) {
    const latest = exact[0];
    const load = latest.measure.value[0];
    const unit = latest.measure.unit ? ` ${latest.measure.unit}` : '';
    const where = `${rxLabel(latest.row.rxOrScaled)}${top(latest.rp) ? `, ${top(latest.rp)}` : latest.rp.wave || latest.rp.reps ? `, ${schemeLabel(latest.rp)}` : ''}`;
    const earlier = firstBy(exact.slice(1), (h) => h.row.date).slice(0, 2).map((h) => `${h.row.score} (${h.row.date})`);
    const basis = `${latest.row.score} on ${latest.row.date} (${where})${earlier.length ? `. Earlier: ${earlier.join(', ')}` : ''}.`;
    const rpe = recordedRpe(latest.row);
    if (rpe !== null && p.rpe && p.reps >= 1 && p.reps <= 10 && latest.rp.reps === p.reps) {
      const low = Math.max(1, p.rpe.low === p.rpe.high ? p.rpe.low - 0.5 : p.rpe.low);
      const high = Math.min(10, p.rpe.low === p.rpe.high ? p.rpe.high + 0.5 : p.rpe.high);
      const from = round5(rpeLoad(load, p.reps, rpe, low));
      const to = Math.min(round5(rpeLoad(load, p.reps, rpe, high)), round5(load * 1.1));
      return [{ kind: 'target', lines: [headline(`${span(Math.min(from, to), to)}${unit}`),
        `Based on ${latest.row.score} for ${p.reps} at recorded RPE ${rpe} on ${latest.row.date} (${where}).`,
        buildLine,
        `Programmed target RPE ${rpeText(p.rpe)}. Estimated with a reps-in-reserve model, rounded to 5, capped at +10%: a guide, not a prediction.`, note].filter(Boolean) }];
    }
    const step = Math.max(5, Math.round((load * 0.025) / 5) * 5);
    return [{ kind: 'target', lines: [headline(`${span(load, load + step)}${unit}`),
      `Based on ${basis}`,
      buildLine,
      'Repeat it, or step up about 2.5% (rounded to 5) if it moves fast. A progression rule from your latest comparable result, not a prediction.',
      effortLine, note].filter(Boolean) }];
  }
  const other = group(related);
  const pct = percentRange(p.percent);
  const scaledFrom = pct && p.reps && !p.wave ? other.find((h) => h.rp.reps === p.reps && !h.rp.wave && percentRange(h.rp.percent) && h.rp.bump === p.bump && setsOk(p, h.rp) && !mismatch(p, h, { percent: false }) && fresh(h)) : null;
  if (scaledFrom) {
    const base = percentRange(scaledFrom.rp.percent);
    const mid = (base.low + base.high) / 2;
    const load = scaledFrom.measure.value[0];
    const unit = scaledFrom.measure.unit ? ` ${scaledFrom.measure.unit}` : '';
    return [{ kind: 'target', lines: [`Suggested for ${label}: ${span(round5((load * pct.low) / mid), round5((load * pct.high) / mid))}${unit}`,
      `Scaled from ${scaledFrom.row.score} on ${scaledFrom.row.date} (${rxLabel(scaledFrom.row.rxOrScaled)}), programmed at ${scaledFrom.rp.percent}%. Today is programmed at ${p.percent}%.`,
      'Assumes you lifted at the programmed percent, which your log does not record. Rounded to 5: a guide, not a prediction.', note].filter(Boolean) }];
  }
  const opener = percentOpener(section, p, other.filter(fresh));
  if (opener) return [opener];
  // Same work programmed at an easier RPE: the completed load is attainable at today's harder effort, but the log
  // does not say how much more, so it is a floor, not a projected increase.
  const easier = p.rpe ? other.find((h) => shape(h) && h.rp.rpe && h.rp.rpe.high < p.rpe.low && !mismatch(p, h, { effort: false }) && fresh(h)) : null;
  if (easier) {
    return [{ kind: 'target', lines: [`Starting floor: ${easier.row.score} or more${top(p) ? ` for the ${top(p)}` : ''}`,
      `You did ${easier.row.score} on ${easier.row.date} (${rxLabel(easier.row.rxOrScaled)}, ${top(easier.rp) ?? schemeLabel(easier.rp)}) when it was programmed at RPE ${rpeText(easier.rp.rpe)}; today is programmed at RPE ${rpeText(p.rpe)}.`,
      buildLine,
      'Your log has no recorded RPE, so how much harder you can go is unknown: start there and add weight only while reps stay crisp. A floor, not a prediction.',
      note].filter(Boolean) }];
  }
  const floor = p.reps ? other.find((h) => h.rp.reps > p.reps && setsOk(p, h.rp, true) && loadFact(h) && fresh(h)) : null;
  if (floor) {
    const old = exact.length ? exact[0] : null;
    return [{ kind: 'target', lines: [`Starting floor: ${floor.row.score} or more${top(p) ? ` for the ${top(p)}` : ''}`,
      `You did ${repsText(floor.rp.reps)} at ${floor.row.score}${floor.rp.build ? ' (heaviest set)' : ''} on ${floor.row.date} (${rxLabel(floor.row.rxOrScaled)}), so ${repsText(p.reps)} at that load is attainable.`,
      buildLine,
      'A floor from a higher-rep result, not a prediction: your log does not say how much more, so add weight only if every rep moves well.',
      old ? `Older ${repsText(p.reps)} result: ${old.row.score} on ${old.row.date} (${ago(days(old.row.date, date))}), too old to target.` : null,
      effortLine, note].filter(Boolean) }];
  }
  if (exact.length) {
    const latest = exact[0];
    return [{ kind: 'reference', lines: [`Reference only: ${latest.row.score} on ${latest.row.date} (${ago(days(latest.row.date, date))})`,
      'Too old to set a target from. Work up to a load that fits the prescription, then log it.', note].filter(Boolean) }];
  }
  if (other.length) {
    const perScheme = firstBy(other, (h) => `${h.rp.wave}|${h.rp.sets}|${h.rp.reps}|${h.rp.build}`).slice(0, 2);
    const describe = (h) => `${h.row.score}${h.rp.wave || h.rp.reps ? ` for ${schemeLabel(h.rp)}` : ' (reps not recorded)'}${h.rp.build ? ' (heaviest set)' : ''} on ${h.row.date}${fresh(h) ? '' : ` (${ago(days(h.row.date, date))})`}`;
    const what = p.sets > 1 && perScheme.some((h) => h.rp.reps === p.reps) ? 'sets or set structure' : 'rep count';
    const reps = p.sets > 1 ? label : p.reps ? repsText(p.reps) : label;
    const unlike = other.find((h) => shape(h) && mismatch(p, h));
    const why = unlike ? `Not like-for-like: ${mismatch(p, unlike)}` : `Different ${what}${reps ? ` than the programmed ${reps}` : ''}`;
    return [{ kind: 'reference', lines: [`Reference only: ${perScheme.map(describe).join('; ')}`,
      perScheme.some(fresh) ? `${why}, so no load is projected.`
        : `${why} and too old to set a target from.`,
      p.rpe ? `Work by effort: ${label} at RPE ${rpeText(p.rpe)} (${reserveText(p.rpe)}), then log it.` : null, note].filter(Boolean) }];
  }
  const kin = p.movement && history.find((h) => h.movement && h.movement !== p.movement && stripVariants(h.movement) === stripVariants(p.movement));
  if (kin) {
    const differs = [...new Set([...variantsOf(p.movement), ...variantsOf(kin.movement)].filter((w) => variantsOf(p.movement).includes(w) !== variantsOf(kin.movement).includes(w)))];
    return [{ kind: 'reference', lines: [`Related lift, not the same: ${kin.row.barbellLift || kin.rp.name} ${kin.row.score} on ${kin.row.date}`,
      `Differs: ${differs.join(', ')}. No load is projected.`] }];
  }
  if (!p.movement || !(p.reps || p.wave)) return [];
  if (p.build && /^double overhand deadlifts?$/.test(p.movement)) {
    const usual = history.find((h) => fresh(h) && h.rx === 'rx' && h.movement === 'deadlift' && h.rp.movement === 'deadlift' && h.rp.build && h.rp.reps && hasLoggedSet(h.row));
    if (usual) return [{ kind: 'cue', lines: [`Build to a controlled double-overhand set of ${p.reps}; keep the prescribed grip throughout ${label}.`,
      `Reference only: ${usual.row.score} for ${usual.rp.reps} on ${usual.row.date} (RX, deadlift top set; grip not established). Choose your opener in warm-up and add only if all reps stay secure without changing grip. Log the heaviest clean set; the earlier lift cannot set a number for this grip.`] }];
  }
  return [{ kind: 'cue', lines: [`No earlier ${p.name} in your log to compare.`,
    `Baseline: ${label}${p.rpe ? ` at RPE ${rpeText(p.rpe)} (${reserveText(p.rpe)})` : ''}. ${top(p) ? `Build gradually with the prescribed technique; log the ${top(p)}, not the sum of the sets.` : 'Choose a load that fits, then log it so there is something to build on.'}`] }];
}

// Compare a changed round count only when the entire remaining prescription still agrees,
// including loads, reps, transitions and scaling options. Exported rows omit line breaks.
function roundFormat(body) {
  const text = String(body ?? '').trim().toLowerCase();
  if (/\b(?:amrap|rest|sets?|partners?|teams?|intervals?|cap|buy[- ]?in|cash[- ]?out)\b/.test(text)) return null;
  const match = text.match(/^(?:for time\s*:?\s*)?(\d+)\s*rounds(?:\s+for time)?\s*:?\s*(\d[\s\S]+)$/);
  if (!match || /rounds\b/.test(match[2]) || !/[a-z]/.test(match[2])) return null;
  return { rounds: Number(match[1]), menu: match[2].replace(/\s/g, '') };
}

function roundEstimate(section, rows, date) {
  const plan = roundFormat(section.description);
  if (!plan || plan.rounds < 2 || /team|partner|relay|interval/i.test(section.title)) return null;
  const candidates = rows.filter((r) => r.date < date && days(r.date, date) <= STALE_BENCHMARK_DAYS
    && norm(r.title) === norm(section.title) && norm(r.rxOrScaled) === 'rx' && !r.notes?.trim()).map((row) => ({ row, measure: measurement(row), format: roundFormat(row.description) }))
    .filter(({ measure, format }) => measure?.kind === 'time' && measure.value[0] > 0 && format?.menu === plan.menu
      && format.rounds >= 4 && Math.abs(plan.rounds - format.rounds) === 1).sort(newest);
  if (!candidates.length) return null;
  const { row, measure, format } = candidates[0];
  const pace = measure.value[0] / format.rounds;
  return { kind: 'estimate', lines: [`Pace estimate (low confidence, RX): about ${mmss(pace * plan.rounds)} for ${plan.rounds} rounds.`,
    `You logged ${row.score} on ${row.date} for ${format.rounds} rounds with the same per-round work. Aim for roughly ${mmss(pace)} per round if sustainable; the round count is different, so this is not a previous finish.`] };
}

function runSplit(section, rows, date) {
  const distance = runDistance(section);
  if (!distance) return null;
  for (const row of rows.filter((r) => r.date < date && days(r.date, date) <= STALE_BENCHMARK_DAYS && norm(r.rxOrScaled) === 'rx' && r.notes)
    .sort((a, b) => b.date.localeCompare(a.date))) {
    if (measurement(row)?.kind !== 'time') continue;
    const split = recordedRunSplit(row);
    if (split?.distance !== distance) continue;
    const { low, high } = split;
    return { kind: 'estimate', lines: [`Run split (low confidence, RX): aim near ${mmss(high)} per ${distance}m run.`,
      `Your ${row.date} RX note puts the same distance at ${mmss(low)}\u2013${mmss(high)} in different work. Start at the slower end; this is a run target, not a finish time for today\u2019s workout.`] };
  }
  return null;
}

function benchmarkGuidance(section, p, kind, rows, date) {
  const matches = rows.filter((row) => row.date && row.date < date).flatMap((row) => {
    const measure = measurement(row);
    if (measure?.kind !== kind || !Number.isFinite(measure.value[0])) return [];
    const exact = same(row.description, section.description);
    if (!exact && (generic(row.title) || moveName(row.title) !== moveName(section.title))) return [];
    return [{ row, measure, exact, rx: norm(row.rxOrScaled) }];
  }).sort(newest);
  const unit = { time: '', 'rounds + reps': '', reps: ' reps', calories: ' cal', meters: ' m', feet: ' ft', inches: ' in' }[kind];
  const rounds = kind === 'time' ? Number(section.description?.match(/\b(\d+)\s*(?:rounds?|sets)\b/i)?.[1]) : NaN;
  const blocks = [...new Set(matches.map((m) => m.rx))].sort((a, b) => (b === 'rx') - (a === 'rx')).slice(0, 2).map((rx) => {
    const items = matches.filter((m) => m.rx === rx);
    const exact = items.filter((m) => m.exact);
    const latest = (exact[0] ?? items[0]);
    const age = days(latest.row.date, date);
    const fact = `${latest.row.score}${unit} on ${latest.row.date} (${rxLabel(rx)})`;
    if (!latest.exact) return { kind: 'reference', lines: [`Reference only: ${fact}`, 'Same title, different workout text, so it is not directly comparable.'] };
    if (age > STALE_BENCHMARK_DAYS) return { kind: 'reference', lines: [`Reference only: ${fact}, ${ago(age)}`] };
    const top = best(exact);
    return { kind: 'benchmark', lines: [`Beat ${latest.row.score}${unit}: last time ${latest.row.date} (${rxLabel(rx)})`,
      top !== latest ? `Best on record: ${top.row.score}${unit} on ${top.row.date}.` : null,
      Number.isFinite(rounds) && rounds > 1 ? `That pace was about ${mmss(latest.measure.value[0] / rounds)} per round over ${rounds} rounds.` : null].filter(Boolean) };
  });
  if (blocks.some((b) => b.kind === 'benchmark')) return blocks;
  const programmed = programmedGoal(section, kind);
  if (programmed) {
    if (p.rpe) programmed.lines.push(`Programmed effort: RPE ${rpeText(p.rpe)}/10, not a recorded result.`);
    return [programmed];
  }
  const pace = kind === 'time' && (roundEstimate(section, rows, date) ?? runSplit(section, rows, date));
  if (pace) return [pace];
  if (blocks.length || !p.rpe) return blocks;
  return [{ kind: 'cue', lines: [`No earlier result for this workout. Programmed effort: RPE ${rpeText(p.rpe)}/10 (a target, not a completed result).`,
    'Log your score as a baseline.'] }];
}

// Returns zero or more target, estimate, reference, benchmark or cue blocks for one programmed section.
export function guidance(section, rows, date) {
  if (!date) return [];
  const kind = sectionKind(section);
  if (kind) {
    const p = parsePrescription(section);
    const blocks = kind === 'load' ? loadGuidance(section, p, rows, date) : benchmarkGuidance(section, p, kind, rows, date);
    if (blocks.length) {
      if (kind === 'load' && blocks[0].kind === 'reference' && heldAcrossSets(section.description)) {
        blocks[0].lines.push(`Use a warm-up set to choose one ${/\bsame moderate (?:weight|load)/i.test(section.description) ? 'moderate ' : ''}load you can repeat${schemeLabel(p) ? ` for ${schemeLabel(p)}` : ' across the sets'}. Keep it constant rather than building to a top set.`);
      }
      return blocks;
    }
  }
  const cue = prescriptionCue(section, kind, rows, date);
  return cue ? [cue] : [];
}
