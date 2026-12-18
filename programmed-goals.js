// These numbers come from the published prescription, not an athlete's history.
import { divisionCue, pacingPlan } from './pacing-plan.js';

const clockSeconds = (m, s) => Number(m) * 60 + Number(s);
const clock = (s) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

const primary = /\b(?:workout|wod|strength|skill|metcon|conditioning|intervals?|amrap|emom|finisher|superset|pump|sweat|accessory|monostructural)\b/i;
const support = /warm[ -]?up|cool[ -]?down|mobility|instructions?|scaling guide|scaling\/substitution|^scaling$|^rest day|^update$|welcome to|rpe scale| options!$/i;
const exercise = /\b(?:runs?|rows?|ski(?:erg)?|bik(?:e|ing)|swim|calories?|(?:pull|push|muscle|step|tuck|sit|v)[ -]?ups?|swings?|squats?|deadlifts?|cleans?|thrusters?|press(?:es)?|jerks?|snatch(?:es)?|shoulder to overhead|ghds?|burpees?|jumps?|lunges?|handstands?|planks?|holds?|carr(?:y|ies)|climbs?|toes to bar|(?:double|triple)[ -]unders?|curls?|raises?|extensions?|slips|dips?|hops?|crawls?|walks?|jog|hip thrusts?|bench|l-sits?|crossovers?|russian twists?)\b/i;
const workFormat = /\b(?:sets?|rounds?|amrap|emom|tabata|ladder|reps?|for time|on (?:a|an) .+ clock|build to|practice|zone \d|max distance)\b/i;

// Last resort only: use work written in the main prescription, never count a scaled option as another station.
export function prescriptionCue(section, kind, rows, date) {
  const { title = '', description = '' } = section;
  if (support.test(title) || section.track === 'Faith') return null;
  const alternative = /\b(?:functional|mini)[ -]pump\b/i.test(title);
  const body = alternative ? description?.replace(/^(?:instructions!|mini pump sessions|use this when)[^\n]*(?:\r?\n|$)/i, '') : description;
  const named = /\d/.test(title) && (exercise.test(title) || /\bzone \d\b/i.test(title));
  if (!body?.trim() && (!named || alternative)) return null;
  if (/^(?:#\s*daily mindset|(?:optional )?cool[ -]?down\b|home gym workout overview\s*$)/i.test(body.trim())) return null;
  const menu = /^\s*(?:\d+(?:m|ft|\s*[-:]\s*\d+|\s+(?:min|reps?)\b)|\d+(?:st|nd|rd|th) minute|\d+ [a-z]+[ -]?[a-z]*)/im.test(body);
  if (!kind && !primary.test(title) && !section.movements?.length && !named && !menu && !workFormat.test(body)
    && !(section.track === 'CrossFit HQ' && exercise.test(`${title} ${body}`))) return null;
  const lines = String(body || title).split(/\r?\n/).map((s) => s.trim().replace(/\*\*/g, '').replace(/^(?:[\u2022-]\s*|\*\s+)(?=\w)/, '')).filter(Boolean);
  const optionsAt = lines.findIndex((s) => /^(?:rx|scaled|intermediate|beginner|open|sweat)\s*[-:=]/i.test(s));
  const rxHeader = optionsAt === 0 && /^rx\s*[-:]$/i.test(lines[0]);
  const optionStart = rxHeader ? lines.findIndex((s, i) => i > 0 && /^(?:scaled|intermediate|beginner|open)\s*[-:=]/i.test(s)) : optionsAt;
  const main = lines.slice(rxHeader ? 1 : 0, optionStart < 0 ? undefined : optionStart);
  const work = main.filter((s) => s.length <= 100 && !/warm[ -]?up|cool[ -]?down|^[*(]|^(?:score|rest|note|if|use|see)\b/i.test(s) && (exercise.test(s)
    || /^(?::\d\d|\d+(?::\d\d|[-/]\d+)?(?:\/leg|\/arm)?)[ -]+[a-z]/i.test(s) && !/\b(?:sets?|rounds?|minutes?|seconds?|clock|time cap)\b/i.test(s)
    || /^(?:min(?:ute)?|mvmt) \d\s*[-:]|(?:skill session|transition work|practice)$/i.test(s)));
  if (!work.length && (/\d/.test(body) || named)) work.push(...(section.movements ?? []).filter(Boolean));
  if (!work.length && (named || exercise.test(title) && workFormat.test(body))) work.push(title);
  if (!work.length && /^\s*\d+ sets?:\s*\d+(?:-\d+)? reps?\b/im.test(body) && !primary.test(title)) work.push(title);
  if (!work.length && menu) {
    const station = main.find((s) => /\bzone \d (?:cardio|machine)|^\d+\s+min (?!rest|cap)\w/i.test(s));
    if (station) work.push(station);
  }
  if (!work.length && workFormat.test(body)) {
    const written = main.find((s) => /^(?:practice |max (?:unbroken |distance )?\w+ |build to (?:a )?heavy |move \d|station \d+:|start with \d|\d+[- ]seconds? max )|\(\d+\/\d+\)$/i.test(s)
      || /\b\d+\s*(?:seconds?|minutes?|reps?)\s+(?:max |\w+ (?:of |at ))[a-z]/i.test(s));
    if (written) work.push(written.split(/; |, | \+ /)[0]);
  }
  if (!work.length && optionStart >= 0) {
    const option = lines.slice(optionStart).find((s) => /^(?:rx|open|intermediate)\s*[-:]/i.test(s) && exercise.test(s) && s.length <= 100);
    if (option) work.push(option);
  }
  if (!work.length) return null;
  const cue = (...lines) => ({ kind: 'cue', lines });
  if (alternative) return cue(`Alternative session: ${work[0]}.`, 'If you choose this option instead of the full session, select a load or pace you can maintain for the written sets. Record the version you do; do not add it on to the full workout.');
  const earlier = rows.filter((r) => r.date < date && Date.parse(date) - Date.parse(r.date) <= 182 * 86400000 && r.rxOrScaled?.toLowerCase() === 'rx')
    .sort((a, b) => b.date.localeCompare(a.date));
  const skillClock = main[0]?.match(/^on an? (\d{1,2}:[0-5]\d) (?:running )?clock/i);
  if (/\bskill\b/i.test(title) && skillClock && optionStart >= 0) {
    const options = lines.slice(optionStart).filter((s) => /^(?:rx|intermediate|open)\s*[-:]/i.test(s));
    const practice = /\b(?:practice|transition work|development)\b/i.test(main.join(' '));
    const rx = options.find((s) => /^rx\s*[-:]/i.test(s));
    const bmu = /bar muscle[- ]?up/i.test(work[0]) && earlier.find((r) => !r.notes?.trim() && /^\d+:[0-5]\d$/.test(r.score)
      && /\d+ Bar Muscle[- ]?Ups?(?![a-z])/i.test(r.description?.split(/scaled\s*=/i)[0]));
    return cue(`Skill goal: use the ${skillClock[1]} clock for ${work[0].replace(/[.!]+$/, '')}.`,
      practice ? 'Aim for one short, controlled practice set each minute. Reset between attempts; stop the set when technique changes. This is a practice goal, not a prescribed rep quota.' : 'Use the clock to practice your chosen variation and record the cleanest set.',
      bmu && rx ? `Division check: your ${bmu.date} RX workout included bar muscle-ups. Try ${rx} if the transition is smooth; otherwise use a lower progression: ${options.filter((s) => s !== rx).join('; ') || 'the easier listed variation'}.` : `Start with the listed variation you can control: ${options.join('; ')}.`);
  }
  const limitation = kind === 'time' ? 'No comparable finish time; log yours with the version you did.' : 'Log the version and score you complete as a baseline.';
  const ladder = main.find((s) => /^\d+(?:\s*[-\u2013]\s*\d+){2,}$/.test(s));
  const rounds = main.map((s) => s.match(/^(\d+) rounds? for time\b/i)).find(Boolean);
  const timed = (strategy) => {
    const specialFormat = /\b(?:teams?|partners?|weighted vest|ruck|relay|penalty|time cap|rest|buy[- ]in|cash[- ]out|rpe|option \d)\b/i.test(`${title} ${body}`);
    const budget = specialFormat ? [] : pacingPlan(main, earlier);
    const division = divisionCue(work, optionStart < 0 ? [] : lines.slice(optionStart), earlier);
    return cue(...(budget.length ? [budget[0], strategy, ...budget.slice(1)] : [strategy, limitation]), ...(division ? [division] : []));
  };
  if (kind === 'time' && ladder && work.length >= 2 && !work.some((s) => /^\d/.test(s))) {
    const rungs = ladder.split(/[-\u2013]/).map(Number);
    const largest = Math.max(...rungs);
    return timed(`Plan your ${work.join(' and ')} breaks for the ${largest}-rep rung; don't race the small sets in ${ladder}.`);
  }
  if (kind === 'time' && rounds && Number(rounds[1]) > 1 && work.length >= 2) {
    return timed(`Make round one repeatable across ${rounds[1]} rounds: pace the ${work[0]} so you can start the ${work[1]} without a long stop. Check each round split.`);
  }
  if (kind === 'time' && work.length >= 2 && work.slice(1).includes(work[0])) {
    return timed(`Keep each ${work[0]} repeatable. Break the ${work[1]} into manageable sets from the start so you can keep moving on the next station.`);
  }
  const first = work[0];
  if (kind === 'time') return timed(work[1] ? `Keep ${first} repeatable so you can start ${work[1]} without a long break.` : `Choose a pace for ${first} that you can sustain; record where you need to break.`);
  if (kind === 'load' || /\b(?:strength|skill|accessory)\b/i.test(title) || /^\s*\d+ sets?:\s*\d+(?:-\d+)? reps?\b/im.test(body)) {
    return cue(`Practice goal: ${first}.`, `Use a variation you can repeat with consistent technique. Keep the written sets and rests; log the variation and load if used. No personal load target is available.`);
  }
  return cue(`Pacing focus: ${first}.`, work[1]
    ? `Choose a repeatable effort on the first station so you can start ${work[1]} without a long break. ${limitation}`
    : `Choose a pace you can sustain through the prescribed work. Note where you needed to break. ${limitation}`);
}

export function programmedGoal(section, kind) {
  const body = section.description ?? '';
  if (kind === 'rounds + reps') {
    const windows = [...body.matchAll(/^(?:(\d{1,2}:[0-5]\d) AMRAP|AMRAP (\d{1,2}:[0-5]\d))\s*$/gim)];
    if (windows.length !== 1 || /\b(?:teams?|partners?|rest|sets?|intervals?|emom)\b/i.test(body)) return null;
    const duration = (windows[0][1] ?? windows[0][2]).split(':');
    const seconds = clockSeconds(...duration);
    if (seconds < 120) return null;
    return { kind: 'cue', lines: [`Pacing goal: match your first-half rounds in the second half.`,
      `At ${clock(Math.floor(seconds / 2))}, note your rounds and reps. Aim to repeat that work by ${clock(seconds)}. This uses the programmed clock, not a predicted score.`] };
  }
  if (kind !== 'time') return null;
  const goal = body.match(/^[ *]*(?:(Part \d+) )?Target Time:\s*(\d+(?:\s*[-\u2013]\s*\d+)? minutes?)\s*$/im);
  if (goal) return { kind: 'cue', lines: [`Programmed target${goal[1] ? ` (${goal[1]})` : ''}: ${goal[2]}.`, 'This is the coach\u2019s time goal, not a previous finish.'] };

  // Don't turn a per-set, partner, optional or multi-part cutoff into a whole-workout goal.
  if ((body.match(/\btime cap\b/gi) ?? []).length !== 1 || /\b(?:teams?|partners?|option \d|per round|per set|part \d|rest until \d)\b/i.test(body)) return null;
  const cap = body.match(/(?:^|[.\n(])\s*\*?(?:(\d{1,2}):([0-5]\d) time cap|time cap\s*:?\s*(\d{1,2})\s*min(?:utes?)?)\s*[.)]?\s*$/im);
  if (!cap) return null;
  const seconds = clockSeconds(cap[1] ?? cap[3], cap[2] ?? 0);
  if (!seconds) return null;
  const lines = [`Programmed cap: ${clock(seconds)}.`, 'Use the cap as a cutoff, not a predicted finish. Record your finish time or how far you get.'];
  const cycle = body.match(/\brounds of :([0-5]\d) work\s*\/\s*:([0-5]\d) rest until all (\d+) reps are finished/i);
  if (cycle) {
    const work = Number(cycle[1]), rest = Number(cycle[2]), reps = Number(cycle[3]);
    const intervals = seconds / (work + rest);
    if (work && rest && Number.isInteger(intervals) && intervals > 1 && reps >= intervals) {
      const low = Math.floor(reps / intervals), high = Math.ceil(reps / intervals);
      lines[0] = `Pace target: ${low === high ? low : `${low}\u2013${high}`} reps per ${work}-second work interval.`;
      lines[1] = `To finish ${reps} reps within the ${clock(seconds)} cap, spread them over ${intervals} intervals (${work}s work / ${rest}s rest). This is cap pace, not a personal finish prediction.`;
    }
  }
  const options = body.match(/^Recommended Weights[.:\s]*\n((?:(?:Rx|Intermediate|Open)\s*[-:]\s*[^\n]+\n?)+)/im);
  if (options) lines.push(`Programmed loads (choose your division): ${options[1].trim().split(/\r?\n/).join('; ')}.`);
  return { kind: 'cue', lines };
}
