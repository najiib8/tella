import test from 'node:test';
import assert from 'node:assert/strict';
import { schedule, expand, defaults, parseQuick, dayKey, addDays, at, MIN } from '../core.js';

const now = new Date(2027, 0, 4, 9, 0).getTime(); // a Monday
const T = (day, h, m = 0) => new Date(2027, 0, day, h, m).getTime();
let n = 0;
const task = o => ({ id: 't' + n++, title: 'x', minutes: 60, priority: 'medium', split: true, chunk: 30, created: now, ...o });
const ev = (start, end, o) => ({ id: 'e' + n++, title: 'm', start, end, ...o });
const plan = (tasks, events = [], s = {}, t = now) =>
  schedule({ tasks, events, settings: { ...defaults(), gap: 0, ...s }, now: t });
const spans = p => p.blocks.map(b => [b.start, b.end]);

test('works around meetings and splits long tasks', () => {
  const a = task({ minutes: 120 });
  assert.deepEqual(spans(plan([a], [ev(T(4, 10), T(4, 11))]).get(a.id)), [[T(4, 9), T(4, 10)], [T(4, 11), T(4, 12)]]);
});
test('unsplittable tasks wait for a big enough gap', () => {
  const a = task({ minutes: 120, split: false });
  assert.deepEqual(spans(plan([a], [ev(T(4, 10), T(4, 11))]).get(a.id)), [[T(4, 11), T(4, 13)]]);
  const big = task({ minutes: 600, split: false });
  const p = plan([big]).get(big.id);
  assert.equal(p.finish, null); assert.equal(p.left, 600);
});
test('gap is kept around meetings and between tasks', () => {
  const a = task(), b = task();
  const p = plan([a, b], [ev(T(4, 9), T(4, 9, 30))], { gap: 10 });
  assert.deepEqual([...spans(p.get(a.id)), ...spans(p.get(b.id))], [[T(4, 9, 40), T(4, 10, 40)], [T(4, 10, 50), T(4, 11, 50)]]);
});
test('priority orders undated work and deadlines pull work forward', () => {
  const low = task({ priority: 'low' }), high = task({ priority: 'high' }), due = task({ priority: 'low', due: '2027-01-04' });
  const p = plan([low, high, due]);
  assert.ok(p.get(due.id).finish <= p.get(high.id).blocks[0].start);
  assert.ok(p.get(high.id).finish <= p.get(low.id).blocks[0].start);
});
test('a deadline is rescued when undated ASAP work would push it out', () => {
  const asap = task({ priority: 'asap', minutes: 480 }), due = task({ priority: 'low', due: '2027-01-04' });
  assert.equal(plan([asap, due]).get(due.id).late, false);
});
test('impossible deadlines are flagged late', () => {
  const a = task({ minutes: 600, due: '2027-01-04' });
  assert.equal(plan([a]).get(a.id).late, true);
});
test('a hopeless deadline does not reorder the rest', () => {
  const no = task({ minutes: 1200, due: '2027-01-04' }), a = task({ priority: 'high', due: '2027-01-05' }), b = task({ due: '2027-01-06' });
  const p = plan([b, no, a]);
  assert.deepEqual([p.get(a.id).blocks[0].start, p.get(b.id).blocks[0].start], [T(4, 9), T(4, 10)]);
});
test('missed work moves on; pinned and running work stays put', () => {
  const a = task(), pin = task({ pin: T(4, 14) }), run = task({ running: T(4, 12, 50) });
  const p = plan([a, pin, run], [], {}, T(4, 13));
  assert.deepEqual(spans(p.get(pin.id)), [[T(4, 14), T(4, 15)]]);
  assert.deepEqual(spans(p.get(run.id)), [[T(4, 12, 50), T(4, 13, 50)]]);
  assert.deepEqual(spans(p.get(a.id)), [[T(4, 15), T(4, 16)]]);
  const later = plan([pin], [], {}, T(4, 15, 30)).get(pin.id);
  assert.equal(later.blocks[0].start, T(4, 15, 30));
});
test('personal hours, start dates and weekends are respected', () => {
  const a = task({ hours: 'personal' }), b = task({ after: '2027-01-09' });
  const p = plan([a, b]);
  assert.equal(p.get(a.id).blocks[0].start, T(4, 18));
  assert.equal(p.get(b.id).blocks[0].start, T(11, 9));
});
test('random plans never overlap, leave hours, or lose minutes', () => {
  let seed = 7; const r = k => (seed = seed * 48271 % 2147483647) % k;
  for (let i = 0; i < 60; i++) {
    const events = Array.from({ length: r(12) }, () => { const s = at(addDays(now, r(8)), 480 + r(36) * 15); return ev(s, s + (1 + r(8)) * 15 * MIN); });
    const tasks = Array.from({ length: 1 + r(20) }, () => task({ minutes: 5 * (1 + r(50)), split: !!r(2), chunk: [15, 30, 60][r(3)],
      priority: ['asap', 'high', 'medium', 'low'][r(4)], due: r(2) ? dayKey(addDays(now, r(9))) : null }));
    const p = plan(tasks, events, { gap: r(2) * 10 }, now + r(500) * MIN);
    const all = [...p.values()].flatMap(x => x.blocks);
    for (const x of p.values()) assert.equal(x.left + x.blocks.reduce((s, b) => s + (b.end - b.start) / MIN, 0), x.task.minutes);
    for (const b of all) assert.ok(b.start >= at(b.start, 540) && b.end <= at(b.start, 1020));
    const line = all.sort((a, b) => a.start - b.start);
    for (let j = 1; j < line.length; j++) assert.ok(line[j].start >= line[j - 1].end);
    for (const b of all) for (const e of events) assert.ok(b.end <= e.start || b.start >= e.end);
  }
});
test('repeats expand and skip', () => {
  const e = ev(T(4, 9), T(4, 10), { repeat: 'weekdays', skips: ['2027-01-05'] });
  assert.deepEqual(expand([e], T(4, 0), T(11, 0)).map(o => new Date(o.start).getDate()), [4, 6, 7, 8]);
  assert.equal(expand([{ ...e, repeat: 'weekly' }], T(4, 0), T(19, 0)).length, 3);
});
test('quick add', () => {
  const q = s => parseQuick(s, now);
  assert.deepEqual(q('Draft report 1h 30m by fri !high #Acme'),
    { title: 'Draft report', minutes: 90, due: '2027-01-08', priority: 'high', project: 'Acme', hours: 'work' });
  assert.equal(q('Call mum 20 min due 3 Jan @personal').due, '2028-01-03');
  assert.deepEqual([q('Pay by June 5').due, q('Pay by 31 feb').due], ['2027-06-05', null]);
  assert.equal(q('Book 3 monitors').title, 'Book 3 monitors');
  assert.equal(q('Review 1.5h asap').minutes, 90);
});
