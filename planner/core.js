// Scheduling engine and quick-add parser. No DOM, no storage: everything here is pure.
// Times are epoch milliseconds; day keys are local "YYYY-MM-DD".
export const MIN = 60_000;
const HORIZON = 42; // days planned ahead
const RANK = { asap: 0, high: 1, medium: 2, low: 3 };
// A task without a close deadline is treated as if due this many days after it was created.
const SOFT_DAYS = { asap: 0, high: 3, medium: 8, low: 21 };

export const at = (day, minutes = 0) => {
  const d = new Date(day);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 0, minutes).getTime();
};
export const addDays = (t, n) => {
  const d = new Date(t);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n, d.getHours(), d.getMinutes()).getTime();
};
export const dayKey = t => {
  const d = new Date(t), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
export const fromKey = key => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
};
const ceil = (t, step) => Math.ceil(t / (step * MIN)) * step * MIN;
export const remaining = task => Math.max(5, task.minutes - (task.spent || 0));

const week = (weekday, weekend) => [0, 1, 2, 3, 4, 5, 6].map(d => ({ ...(d % 6 ? weekday : weekend) }));
export const defaults = () => ({
  gap: 10,
  work: week({ on: true, start: 540, end: 1020 }, { on: false, start: 540, end: 1020 }),
  personal: week({ on: true, start: 1080, end: 1260 }, { on: true, start: 600, end: 1080 }),
});

/** Every occurrence of the events that touches [from, to). */
export function expand(events, from, to) {
  const out = [];
  for (const e of events) {
    const length = e.end - e.start;
    if (!e.repeat || e.repeat === 'none') {
      if (e.end > from && e.start < to) out.push({ event: e, start: e.start, end: e.end });
      continue;
    }
    const base = new Date(e.start), clock = base.getHours() * 60 + base.getMinutes();
    for (let day = Math.max(at(e.start), addDays(at(from), -1)); day < to; day = addDays(day, 1)) {
      const wd = new Date(day).getDay();
      if (e.repeat === 'weekdays' && wd % 6 === 0) continue;
      if (e.repeat === 'weekly' && wd !== base.getDay()) continue;
      if (e.skips?.includes(dayKey(day))) continue;
      const start = at(day, clock);
      if (start + length > from && start < to) out.push({ event: e, start, end: start + length });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function openSlots(hours, busy, from, now) {
  const slots = [];
  for (let i = 0; i < HORIZON; i++) {
    const day = addDays(at(now), i), h = hours[new Date(day).getDay()];
    if (!h.on || h.end <= h.start) continue;
    const end = at(day, h.end);
    let cursor = Math.max(at(day, h.start), from);
    for (const b of busy) {
      if (b.end <= cursor) continue;
      if (b.start >= end) break;
      if (b.start > cursor) slots.push({ start: cursor, end: b.start });
      cursor = Math.max(cursor, b.end);
    }
    if (cursor < end) slots.push({ start: cursor, end });
  }
  return slots.map(s => ({ start: ceil(s.start, 5), end: s.end })).filter(s => s.end > s.start);
}

/** How much of `left` minutes to place in a gap of `room`; 0 means skip the gap. */
function chunk(left, room, task) {
  if (!task.split) return room >= left ? left : 0;
  const min = Math.min(task.chunk || 30, left);
  let take = Math.min(left, room, Math.max(120, min));
  if (take < min) return 0;
  const rest = left - take;
  if (rest > 0 && rest < min) { // never leave a scrap too small to be useful
    if (room >= left) take = left;
    else if (left - min >= min) take = left - min;
  }
  return take;
}

function run(order, fixed, settings, now, plan0) {
  const gap = settings.gap * MIN;
  const pad = b => ({ start: b.start - gap, end: b.end + gap });
  const busy = fixed.map(pad).sort((a, b) => a.start - b.start);
  const plan = new Map([...plan0].map(([k, v]) => [k, { ...v, blocks: [...v.blocks] }]));
  for (const task of order) {
    const p = plan.get(task.id);
    const from = Math.max(ceil(now, 15), task.after ? fromKey(task.after) : 0);
    for (const slot of openSlots(settings[task.hours || 'work'], busy, from, now)) {
      let cursor = slot.start;
      while (p.left > 0) {
        const take = chunk(p.left, Math.floor((slot.end - cursor) / MIN), task);
        if (take <= 0) break;
        const block = { task, start: cursor, end: cursor + take * MIN };
        p.blocks.push(block);
        busy.push(pad(block));
        p.left -= take;
        cursor = ceil(block.end + gap, 5);
      }
      if (!p.left) break;
    }
    busy.sort((a, b) => a.start - b.start);
  }
  for (const p of plan.values()) {
    p.blocks.sort((a, b) => a.start - b.start);
    p.finish = p.left ? null : p.blocks.at(-1)?.end ?? null;
    p.late = !!p.task.due && (p.finish === null || p.finish > p.deadline);
  }
  return plan;
}

/** Returns Map(taskId -> {task, blocks, left, finish, late, deadline}). */
export function schedule({ tasks, events, settings, now }) {
  const open = tasks.filter(t => !t.done);
  const meetings = expand(events, now, addDays(at(now), HORIZON + 1));
  const fixed = [...meetings], plan = new Map(), auto = [];

  for (const task of open) {
    const p = { task, blocks: [], left: remaining(task), deadline: task.due ? addDays(fromKey(task.due), 1) : Infinity };
    plan.set(task.id, p);
    if (task.running) {
      // Work in progress keeps its place. It ends at the next meeting; the rest is planned again.
      const next = meetings.find(m => m.start > now && m.start > task.running)?.start ?? Infinity;
      const end = Math.max(Math.min(task.running + p.left * MIN, next), ceil(now + 1, 5));
      p.blocks.push({ task, start: task.running, end, running: true });
      p.left = Math.max(0, p.left - Math.round((end - task.running) / MIN));
    } else if (task.pin && task.pin + p.left * MIN > now) {
      p.blocks.push({ task, start: task.pin, end: task.pin + p.left * MIN, pinned: true });
      p.left = 0;
    }
    fixed.push(...p.blocks);
    if (p.left) auto.push(task);
  }

  const urgency = t => t.priority === 'asap' ? 0
    : Math.min(plan.get(t.id).deadline, addDays(t.created, SOFT_DAYS[t.priority]));
  let order = auto.sort((a, b) =>
    urgency(a) - urgency(b) || RANK[a.priority] - RANK[b.priority] || a.created - b.created || (a.id < b.id ? -1 : 1));
  let best = run(order, fixed, settings, now, plan);

  // Rescue missed deadlines: move each late task ahead of work that can wait, if that helps overall.
  const misses = plan => [...plan.values()].reduce((s, p) => s + (p.late ? 4 - RANK[p.task.priority] : 0), 0);
  let score = misses(best);
  // First, a deadline that cannot be met anyway steps back so it doesn't drag others down with it.
  for (const late of order.filter(t => best.get(t.id).late).slice(0, 15)) {
    const rest = order.filter(t => t !== late), i = rest.findLastIndex(t => t.due) + 1;
    const next = [...rest.slice(0, i), late, ...rest.slice(i)];
    const candidate = run(next, fixed, settings, now, plan), s = misses(candidate);
    if (s < score) [best, score, order] = [candidate, s, next];
  }
  for (const late of order.filter(t => best.get(t.id).late).slice(0, 15)) {
    const rest = order.filter(t => t !== late);
    const tries = [0, Math.max(0, rest.findIndex(t => t.priority !== 'asap'))];
    for (const i of new Set(tries.reverse())) {
      const next = [...rest.slice(0, i), late, ...rest.slice(i)];
      const candidate = run(next, fixed, settings, now, plan), s = misses(candidate);
      if (s < score) { [best, score, order] = [candidate, s, next]; break; }
    }
  }
  return best;
}

const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const wd = '(?:sun|mon|tues?|wed(?:nes)?|thu(?:rs?)?|fri|sat(?:ur)?)(?:day)?';
const mo = `(?:${MONTHS.join('|')})[a-z]*`;
const DATE = new RegExp(`\\b(?:by|due)\\s+(today|tomorrow|\\d{4}-\\d\\d-\\d\\d|(?:next\\s+)?${wd}|\\d{1,2}\\s+${mo}|${mo}\\s+\\d{1,2})\\b`, 'i');

function readDate(text, now) {
  const s = text.toLowerCase();
  if (s === 'today') return dayKey(now);
  if (s === 'tomorrow') return dayKey(addDays(now, 1));
  if (/^\d{4}/.test(s)) return dayKey(fromKey(s)) === s ? s : null;
  const month = MONTHS.findIndex(m => new RegExp(`\\b${m}`).test(s));
  if (/\d/.test(s)) {
    const today = new Date(now), n = Number(s.match(/\d+/)[0]);
    let d = new Date(today.getFullYear(), month, n);
    if (d.getTime() < at(now)) d = new Date(today.getFullYear() + 1, month, n);
    return d.getMonth() === month ? dayKey(d) : null;
  }
  const next = s.startsWith('next'), day = DAYS.indexOf(s.replace(/^next\s+/, '').slice(0, 3));
  let ahead = (day - new Date(now).getDay() + 7) % 7;
  if (next && ahead === 0) ahead = 7;
  return dayKey(addDays(now, ahead));
}

/** "Draft report 2h by fri !high #Acme @personal" -> task fields. */
export function parseQuick(text, now) {
  const out = { minutes: 30, priority: 'medium', due: null, project: '', hours: 'work' };
  let s = ` ${text} `;
  const take = (re, fn) => { const m = s.match(re); if (m && fn(m) !== false) s = s.replace(m[0], ' '); };
  take(/\s(?:(\d+(?:\.\d+)?)\s*h(?:ours?|rs?)?)(?:\s*(\d+)\s*m(?:in(?:ute)?s?)?)?(?=\s)/i, m => {
    const n = Math.round((m[1] * 60 + Number(m[2] || 0)) / 5) * 5;
    if (n < 5 || n > 6000) return false;
    out.minutes = n;
  });
  take(/\s(\d+)\s*m(?:in(?:ute)?s?)?(?=\s)/i, m => {
    const n = Math.round(m[1] / 5) * 5;
    if (n < 5 || n > 6000) return false;
    out.minutes = n;
  });
  take(DATE, m => { const d = readDate(m[1], now); if (!d) return false; out.due = d; });
  take(/\s!(asap|high|medium|low)(?=\s)/i, m => { out.priority = m[1].toLowerCase(); });
  take(/\s(asap)(?=\s)/i, () => { out.priority = 'asap'; });
  take(/\s@(work|personal)(?=\s)/i, m => { out.hours = m[1].toLowerCase(); });
  take(/\s#([^\s#]+)(?=\s)/, m => { out.project = m[1].slice(0, 40); });
  out.title = s.replace(/\s+/g, ' ').trim();
  return out;
}
