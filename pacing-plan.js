// Scenario budgets, not measured rep speeds. Only cost a menu if every station and its count are understood.
const stations = [
  ['row', /^(\d+)(?:\/(\d+))?m row$/i],
  ['run', /^(\d+)m run$/i],
  ['clean', /^hang power cleans?$/i, 4, 6],
  ['overhead', /^shoulder to overhead$/i, 4, 6],
  ['deadlift', /^deadlifts?$/i, 5, 8],
  ['GHD', /^ghd(?:s| sit[- ]?ups?)?$/i, 3, 5],
  ['thruster', /^thrusters?$/i, 4, 6],
  ['bar muscle-up', /^bar muscle[- ]?ups?$/i, 6, 10],
];
const clock = (s) => `${Math.floor(Math.round(s) / 60)}:${String(Math.round(s) % 60).padStart(2, '0')}`;
const seconds = (m, s) => Number(m) * 60 + Number(s);
const pair = (a, b) => `${a}\u2013${b}`;

function station(line, ladder) {
  for (const [name, pattern, low, high] of stations) {
    if (!low) {
      const m = !ladder && line.match(pattern);
      if (m) return { name, n: +m[1], alt: +(m[2] ?? m[1]) };
    } else {
      const reps = ladder ? ['', ladder, line] : line.match(/^(\d+) (.+)$/);
      if (!reps) continue;
      const move = reps[2].replace(/ \(\d+\/\d+\)$/, '');
      if (pattern.test(move)) return { name, move, n: Number(reps[1]), low, high };
    }
  }
  return null;
}

// Some exports concatenate the next sentence with the split. Don't read a distance-qualified
// or ambiguous note (e.g. "per mile") as the time for the programmed run.
export function runDistance(item) {
  const rx = String(item.description ?? '').split(/scaled\s*=/i)[0].toLowerCase();
  if (!rx.includes('for time') || /team|partner|vest|shuttle|hill|trail|treadmill|sprint|ruck|rest|interval|option|amrap|rpe|%/i.test(`${item.title} ${rx}`)) return null;
  const run = /(?<![\d./x-])(\d+)\s*m(?:eter)?s?\s+run(?![a-z])/g;
  const distances = new Set([...rx.matchAll(run)].map((m) => Number(m[1])));
  return distances.size === 1 && !rx.replace(run, '').includes('run') ? [...distances][0] : null;
}

export function recordedRunSplit(row) {
  const distance = runDistance(row);
  const m = row.notes?.trim().match(/^[Rr]uns? took\s*~?(\d+):([0-5]\d)\s*[-\u2013]\s*(\d+):([0-5]\d)(?=$|[.!;\n]|[A-Z])/);
  if (!distance || !m) return null;
  const low = seconds(m[1], m[2]), high = seconds(m[3], m[4]);
  return low > 0 && high >= low ? { low, high, distance } : null;
}

function cardioSplit(name, earlier) {
  for (const row of earlier) {
    if (!/^\d+:[0-5]\d$/.test(row.score) || (row.scoreType && row.scoreType.toLowerCase() !== 'time')) continue;
    const body = String(row.description).split(/scaled\s*=/i)[0];
    if (/teams?|partners?|vest|shuttle|hill|trail/i.test(body)) continue;
    if (name === 'row' && /(?:\d+)m Row/i.test(body)) {
      const m = row.notes?.match(/kept rower pace below (\d+):([0-5]\d)\/500\b/i);
      if (m) {
        const base = seconds(m[1], m[2]);
        if (base > 0) return { distance: 500, low: base, high: base * 1.2, source: `Your ${row.date} RX note says below ${clock(base)}/500m; the plan allows up to 20% slower.` };
      }
    }
    if (name === 'run') {
      const split = recordedRunSplit(row);
      if (split) return { ...split, source: `Your ${row.date} RX note: ${pair(clock(split.low), clock(split.high))} per ${split.distance}m run. Shorter splits assume the same pace.` };
    }
  }
  return null;
}

// An RX tag identifies a division, not which member of a weight pair the athlete lifted.
export function divisionCue(work, options, earlier) {
  const scaled = options.find((s) => /^scaled\s*[-:=]/i.test(s));
  if (!scaled || scaled.length > 120) return null;
  const lift = work.map((s) => s.match(/^(?:(\d+) )?([a-z][a-z -]+?) \((\d+\/\d+)\)$/i)).find(Boolean);
  if (!lift) return null;
  const name = lift[2].toLowerCase().replace(/s$/, '');
  const token = new RegExp(`(\\d+) ${name}s? \\((\\d+/\\d+)\\)`, 'i');
  const found = earlier.filter((r) => !r.notes?.trim() && (!r.scoreType || r.scoreType.toLowerCase() === 'time') && /^\d+:[0-5]\d$/.test(r.score))
    .map((r) => ({ date: r.date, match: r.description?.split(/scaled\s*=|sweat\s*=|intermediate\s*[-=]/i)[0].match(token) })).filter((r) => r.match);
  const source = found.find((r) => r.match[1] === lift[1] && r.match[2] === lift[3]) ?? found.find((r) => r.match[2] === lift[3]) ?? found[0];
  if (source) return `Division check: ${source.date} RX included ${source.match[0]}. Try today's ${lift[3]} only if the reps stay repeatable; this isn't the same workout. ${scaled}`;
  const press = name === 'thruster' && earlier.find((r) => r.scoreType === 'Load' && /^Push Press \d+x\d+$/i.test(r.title)
    && r.barbellLift === 'Push Press' && !r.notes?.trim() && hasLoggedSet(r));
  return `Division check: ${press ? `your push press (${press.score}, ${press.date}) is overhead work, not a thruster benchmark. ` : ''}Start with ${scaled.replace(/^scaled\s*[-:=]\s*/i, '')} (scaled) unless ${lift[2]} at ${lift[3]} and the other written movements are repeatable in warm-up.`;
}

export function hasLoggedSet(row) {
  let sets;
  try { sets = JSON.parse(row.setDetails ?? '[]'); } catch { return false; }
  const load = String(row.score).match(/^(\d+(?:\.\d+)?)\s*(?:lbs?|kgs?)?$/i);
  return !!load && +load[1] > 0 && Array.isArray(sets) && sets.some((s) => s?.success === true && s.load === +load[1]);
}

export function pacingPlan(main, earlier) {
  const header = main[0]?.match(/^(?:(\d+) rounds? )?for time:?$/i);
  if (!header) return [];
  const count = Number(header[1] ?? 1);
  if (count < 1 || count > 20) return [];
  const ladder = main[1]?.match(/^\d+(?:[-\u2013]\d+){2,}$/)?.[0].split(/[-\u2013]/).map(Number);
  if (ladder && header[1]) return [];
  const items = main.slice(ladder ? 2 : 1).map((s) => station(s, ladder?.reduce((a, b) => a + b, 0)));
  if (items.length < 2 || items.some((s) => !s || s.n <= 0)) return [];
  if (new Set(items.filter((s) => s.name === 'run').map((s) => s.n)).size > 1) return [];
  const changes = items.length * count * (ladder?.length ?? 1) - 1;
  let low = changes * 10, high = changes * 20, altLow = low, altHigh = high;
  const rates = new Set(), sources = new Set();
  for (const s of items) {
    let a = s.low, b = s.high;
    if (!a) {
      const pace = cardioSplit(s.name, earlier);
      if (!pace || s.n < pace.distance / 2 || s.n > pace.distance) return [];
      a = pace.low / pace.distance; b = pace.high / pace.distance;
      sources.add(pace.source);
      rates.add(`${pair(clock(pace.low * s.n / pace.distance), clock(pace.high * s.n / pace.distance))} per ${s.n}m ${s.name}`);
    } else {
      rates.add(`${pair(a, b)}s/${s.name} rep`);
    }
    low += count * s.n * a; high += count * s.n * b;
    altLow += count * (s.alt ?? s.n) * a; altHigh += count * (s.alt ?? s.n) * b;
  }
  const minutes = (a, b) => a < 120 ? pair(clock(a), clock(b)) : `${pair(Math.round(a / 60), Math.ceil(b / 60))} min`;
  let split = count > 1 ? `; about ${pair(clock(low / count), clock(high / count))}/round` : '';
  if (ladder) {
    const peak = Math.max(...ladder);
    const rung = (key, change) => clock(peak * items.reduce((sum, s) => sum + s[key], 0) + (items.length - 1) * change);
    split = `; allow ${pair(rung('low', 10), rung('high', 20))} for the ${peak}-rep rung`;
  }
  return [`Planning target (low confidence): ${minutes(low, high)}${split}${altLow !== low ? ` (${minutes(altLow, altHigh)} with the shorter distance)` : ''}.`,
    `If sustainable in warm-up: ${[...rates].join(', ')}, including short breaks; allow 10\u201320s to change stations. These are pacing assumptions, not a past finish.`, ...sources];
}
