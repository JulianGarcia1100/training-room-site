// After-workout review at the top of the Results view: feedback on one day's recorded SugarWOD results.
import { garminClock, reviewDates, reviewDay, reviewDayStatus } from './retrospective-logic.js';
import { dayLabel, localToday } from './workouts-logic.js';

const el = (tag, props = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined && c !== false));
  return node;
};
const stamp = (iso) => {
  const when = iso ? new Date(iso) : null;
  return when && !Number.isNaN(when.getTime())
    ? when.toLocaleString(undefined, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : 'not recorded';
};
const shortDay = (iso) => dayLabel(iso, { weekday: 'short', month: 'short', day: 'numeric' });

const step = (date, label, symbol) => date
  ? el('a', { class: 'btn icon', href: `#/results/${date}`, 'aria-label': `${label}: ${shortDay(date)}`, text: symbol })
  : el('button', { class: 'btn icon', type: 'button', disabled: true, 'aria-label': label, text: symbol });

function progressChart(progress) {
  const section = el('section', { class: 'progress-chart', 'aria-label': 'Repeat-workout progress' },
    el('h3', { text: 'Repeat-workout progress' }));
  if (!progress.points.length) {
    section.append(el('p', { class: 'muted', text: progress.message }));
    return section;
  }
  section.append(
    el('p', { class: 'progress-comparison', text: progress.comparison }),
    el('p', { class: 'muted', text: `${progress.direction} ${progress.scale}${progress.limited ? ' Showing the latest eight comparable results.' : ''}` }),
    el('ol', { class: 'progress-plot' }, ...progress.points.map((point) =>
      el('li', { class: point.current ? 'current' : '' },
        el('span', { class: 'progress-date', text: point.date }),
        el('span', { class: 'progress-track', 'aria-hidden': 'true' },
          el('span', { class: 'progress-dot', style: `left:${point.position}%` })),
        el('span', { class: 'progress-score' }, point.score,
          point.current ? el('span', { class: 'progress-selected', text: 'Selected' }) : null)))));
  return section;
}

function reviewCard(review) {
  const { result, garmin } = review;
  const details = el('details', { class: 'rdetails' }, el('summary', { text: 'Details' }),
    ...review.lines.map((line) => el('p', { class: 'muted', text: line })));
  if (garmin?.heartRateContext) {
    const c = garmin.heartRateContext;
    details.append(el('p', { class: 'muted', text: `Average HR ${garmin.averageHeartRate} bpm is ${c.direction} the ${c.median} bpm median of ${c.count} earlier probable matches of similar duration. Different workouts, so this is context, not a cause or a grade.` }));
  }
  const garminText = garmin
    ? ['Probable Garmin match', `${garminClock(garmin.duration)} timer`,
      garmin.averageHeartRate != null ? `avg ${garmin.averageHeartRate} bpm` : null,
      garmin.maxHeartRate != null ? `max ${garmin.maxHeartRate} bpm` : null,
      garmin.calories != null ? `${garmin.calories} kcal` : null].filter(Boolean).join(' · ')
    : review.garminNote;
  return el('div', { class: 'retro' },
    el('div', { class: 'rhead' }, el('span', { class: 'rname', text: result.title }), el('span', { class: 'rbadge', text: `${result.score} · ${result.rxLabel}` })),
    el('p', { class: 'rheadline', text: review.headline }),
    review.takeaway ? el('p', { class: 'takeaway', text: review.takeaway }) : null,
    garminText ? el('p', { class: 'muted garmin', text: garminText }) : null,
    progressChart(review.progress),
    details);
}

let reviewRun = 0;
export async function renderReview(target, route, loadSnapshot) {
  const run = ++reviewRun;
  const snapshot = await loadSnapshot().catch(() => null);
  if (run !== reviewRun) return;
  if (!snapshot) {
    target.replaceChildren(el('h2', { text: 'After-workout review' }), el('p', { class: 'muted', text: 'No snapshot available yet.' }));
    return;
  }
  const rows = snapshot.sugarwod ?? [];
  const dates = reviewDates(rows);
  const date = route.date ?? dates[0];
  if (!date) {
    target.replaceChildren(el('h2', { text: 'After-workout review' }), el('p', { class: 'muted', text: 'No SugarWOD results are in the snapshot yet.' }));
    return;
  }
  const earlier = dates.find((d) => d < date) ?? null;
  const later = [...dates].reverse().find((d) => d > date) ?? null;
  const reviews = reviewDay(rows, snapshot.garmin?.activities ?? [], date, snapshot.sources);
  const status = reviewDayStatus(rows, date, localToday(), snapshot.sources);
  const { sugarwod, garmin } = snapshot.sources;
  target.replaceChildren(
    el('h2', { id: 'review-title', text: 'After-workout review' }),
    el('div', { class: 'datebar' }, step(earlier, 'Earlier results day', '\u2039'),
      el('span', { class: 'reviewdate', text: dayLabel(date, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) }),
      step(later, 'Later results day', '\u203a')),
    el('p', { class: 'muted', text: 'Feedback on your recorded results, compared only with earlier results in the same division.' }),
    ...(reviews.length ? reviews.map(reviewCard) : [el('p', { class: 'retro-status', role: 'status', text: status?.text ?? 'No SugarWOD results for this day.' })]),
    el('p', { class: 'muted basis' },
      `SugarWOD through ${sugarwod?.lastDate ?? 'no date'} (export received ${stamp(sugarwod?.lastExportReceivedAt)}); Garmin synced ${stamp(garmin?.apiSyncedAt)}. `,
      el('a', { href: `#/day/${date}`, text: `${shortDay(date)} workouts` })));
}
