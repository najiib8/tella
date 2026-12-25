import { MIN, schedule, expand, defaults, parseQuick, dayKey, fromKey, addDays, at, remaining } from './core.js';
import { openStore } from './store.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const fmt = o => { const f = new Intl.DateTimeFormat(undefined, o); return t => f.format(t); };
const time = fmt({ hour: 'numeric', minute: '2-digit' }), hourLabel = fmt({ hour: 'numeric' }), weekday = fmt({ weekday: 'short' }), short = fmt({ day: 'numeric', month: 'short' });
const long = m => m < 60 ? `${m} min` : `${Math.floor(m / 60)} h${m % 60 ? ` ${m % 60} min` : ''}`;
const when = t => dayKey(t) === dayKey(Date.now()) ? time(t) : dayKey(t) === dayKey(addDays(Date.now(), 1)) ? `tomorrow ${time(t)}` : `${weekday(t)} ${short(t)}, ${time(t)}`;
const inputTime = t => t ? `${dayKey(t)}T${clock((t - at(t)) / MIN)}` : '';
const clock = m => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
const fromClock = s => { const [h, m] = s.split(':').map(Number); return h * 60 + m; };
const newId = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const HOUR = 52, LABEL = { asap: 'ASAP', high: 'High', medium: '', low: 'Low' };

let docs = {}, store, plan = new Map(), first = at(Date.now()), history = [], showDone = false, loaded = false, dragging = false;
let draft = null; // {type, id, day, fields} while a dialog is open
const list = kind => Object.entries(docs).filter(([, d]) => d.kind === kind).map(([id, d]) => ({ ...d, id }));
const settings = () => ({ ...defaults(), ...docs.settings });
const dayCount = () => innerWidth <= 520 ? 1 : innerWidth <= 900 ? 3 : 7;

// ---- changes ----
function change(updates, message) {
  const before = Object.entries(updates).map(([id]) => [id, docs[id] ?? null]);
  history.push(before);
  if (history.length > 50) history.shift();
  apply(updates);
  if (message) toast(message);
}
function apply(updates) {
  docs = { ...docs };
  for (const [id, doc] of Object.entries(updates)) {
    if (doc) { const { id: _, ...clean } = doc; docs[id] = clean; } else delete docs[id];
    Promise.resolve(store.save(id, docs[id] ?? null)).catch(failed);
  }
  render();
}
function undo() {
  const before = history.pop();
  if (before) { apply(Object.fromEntries(before)); $('toast').hidden = true; }
}
const failed = e => { console.error(e); $('notice').textContent = 'That change may not be saved. Check your connection, then reload.'; };
let toastTimer;
function toast(text) {
  $('toast').firstElementChild.textContent = text;
  $('toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000);
}

const worked = t => t.running ? Math.max(0, Math.round((Date.now() - t.running) / MIN)) : 0;
const paused = t => ({ ...t, spent: (t.spent || 0) + worked(t), running: null });
function start(id) {
  const updates = { [id]: { ...docs[id], running: Date.now(), pin: null } };
  for (const t of list('task')) if (t.running && t.id !== id) updates[t.id] = paused(t);
  change(updates);
}
function toggleDone(id) {
  const t = docs[id];
  change({ [id]: t.done ? { ...t, done: null } : { ...paused(t), done: Date.now(), pin: null } }, t.done ? 'Back on your plan' : 'Done');
}

// ---- drawing ----
function render() {
  if (!loaded || dragging) return;
  const now = Date.now();
  plan = schedule({ tasks: list('task'), events: list('event'), settings: settings(), now });
  $('undo').disabled = !history.length;
  renderTasks(now);
  renderCalendar(now);
}

function renderTasks(now) {
  const running = list('task').find(t => t.running && !t.done);
  $('now').innerHTML = running ? `<div class="working"><h2>${esc(running.title)}</h2><p>Working since ${time(running.running)}. ${long(Math.max(0, running.minutes - (running.spent || 0) - worked(running)))} left.</p><button data-done="${running.id}">Done</button><button data-pause="${running.id}">Pause</button></div>` : '';
  const q = $('search').value.trim().toLowerCase();
  const match = t => !q || `${t.title} ${t.project} ${t.notes}`.toLowerCase().includes(q);
  $('show-done').setAttribute('aria-pressed', showDone);
  const row = (t, p) => {
    const bits = [t.done ? `Finished ${when(t.done)}` : p.blocks.length ? `${when(p.blocks[0].start)}` : '', long(t.done ? t.minutes : remaining(t)), LABEL[t.priority], t.project].filter(Boolean);
    const problem = !p ? '' : p.left ? (t.split ? `No room in the next 6 weeks for ${long(p.left)}` : `No single gap of ${long(p.left)}. Allow splitting or shorten it.`) : p.late ? `Finishes ${when(p.finish)}, after its ${short(fromKey(t.due))} deadline` : '';
    return `<div class="task${t.done ? ' done' : ''}"><button class="tick" data-done="${t.id}" aria-label="${t.done ? 'Reopen' : 'Finish'} ${esc(t.title)}"></button><button class="open" data-task="${t.id}"><b>${esc(t.title)}</b><small>${esc(bits.join(' · '))}${t.due && !problem && !t.done ? ` · due ${short(fromKey(t.due))}` : ''}</small>${problem ? `<br><small class="late">${problem}</small>` : ''}</button>${t.done || t.running ? '' : `<button class="go" data-start="${t.id}" aria-label="Start ${esc(t.title)}">Start</button>`}</div>`;
  };
  if (showDone) {
    const done = list('task').filter(t => t.done && match(t)).sort((a, b) => b.done - a.done);
    $('tasks').innerHTML = done.slice(0, 200).map(t => row(t)).join('') || '<p class="empty">No finished tasks to show.</p>';
    return;
  }
  const all = [...plan.values()], groups = new Map([['Needs attention', []], ['Today', []], ['Tomorrow', []], ['This week', []], ['Later', []]]);
  const today = at(now), tomorrow = addDays(today, 1);
  for (const p of all.sort((a, b) => (a.blocks[0]?.start ?? Infinity) - (b.blocks[0]?.start ?? Infinity))) {
    if (!match(p.task)) continue;
    const s = p.blocks[0]?.start;
    groups.get(p.late || p.left ? 'Needs attention' : s < tomorrow ? 'Today' : s < addDays(today, 2) ? 'Tomorrow' : s < addDays(today, 7) ? 'This week' : 'Later').push(p);
  }
  const html = [...groups].filter(([, ps]) => ps.length).map(([name, ps]) => `<h3>${name}</h3>${ps.map(p => row(p.task, p)).join('')}`).join('');
  $('tasks').innerHTML = html || (all.length ? '<p class="empty">No tasks match.</p>'
    : `<div class="empty"><p>${Object.keys(docs).length ? 'Nothing left to do.' : 'Add what you need to do and how long it takes. Daywright finds the time around your events.'}</p>${Object.keys(docs).length ? '' : '<button id="examples">Try it with examples</button>'}</div>`);
}

function lanes(items) {
  items.sort((a, b) => a.start - b.start || b.end - a.end);
  let group = [], end = 0;
  const close = () => { const n = Math.max(0, ...group.map(i => i.lane)) + 1; for (const i of group) i.of = n; group = []; };
  for (const i of items) {
    if (i.start >= end) { close(); end = 0; }
    const used = new Set(group.filter(g => g.end > i.start).map(g => g.lane));
    for (i.lane = 0; used.has(i.lane);) i.lane++;
    group.push(i); end = Math.max(end, i.end);
  }
  close();
  return items;
}

let scrolled = false;
function renderCalendar(now) {
  const n = dayCount(), days = Array.from({ length: n }, (_, i) => addDays(first, i)), s = settings();
  $('cal').style.setProperty('--n', n);
  $('range').textContent = n === 1 ? short(first) : `${short(first)} to ${short(days.at(-1))}`;
  $('heads').innerHTML = '<span></span>' + days.map(d => `<div class="${dayKey(d) === dayKey(now) ? 'is-today' : ''}">${weekday(d)}<b>${new Date(d).getDate()}</b></div>`).join('');
  const end = addDays(first, n);
  const items = [
    ...expand(list('event'), first, end).map(o => ({ ...o, title: o.event.title, attr: `data-event="${o.event.id}"`, cls: '' })),
    ...[...plan.values()].flatMap(p => p.blocks.map(b => ({ ...b, title: p.task.title, attr: `data-task="${p.task.id}"`, cls: `auto${b.running ? ' running' : ''}${b.pinned ? ' pinned' : ''}${p.late ? ' late' : ''}` }))),
  ];
  // Wall-clock minutes, so blocks sit on the right hour line on days when the clocks change.
  const mins = (t, day) => t <= day ? 0 : t >= addDays(day, 1) ? 1440 : new Date(t).getHours() * 60 + new Date(t).getMinutes();
  $('grid').innerHTML = `<div class="times">${Array.from({ length: 23 }, (_, i) => `<span style="top:${(i + 1) * HOUR}px">${hourLabel(new Date(2027, 0, 4, i + 1))}</span>`).join('')}</div>` + days.map(day => {
    const h = s.work[new Date(day).getDay()], tomorrow = addDays(day, 1);
    const today = lanes(items.filter(i => i.start < tomorrow && i.end > day).map(i => ({ ...i })));
    return `<div class="day" data-day="${day}">${h.on ? `<div class="open-hours" style="top:${h.start / 60 * HOUR}px;height:${(h.end - h.start) / 60 * HOUR}px;background-position-y:${-(h.start % 60) / 60 * HOUR}px"></div>` : ''}${today.map(i => {
      const a = mins(i.start, day), size = Math.max(14, (mins(i.end, day) - a) / 60 * HOUR);
      return `<button class="block ${i.cls}${i.end <= now ? ' past' : ''}${size < 40 ? ' short' : ''}" ${i.attr} data-start-at="${i.start}" data-end-at="${i.end}" style="top:${a / 60 * HOUR}px;height:${size}px;left:${i.lane / i.of * 100}%;width:${100 / i.of}%${size < 20 ? ';font-size:13px;line-height:1' : ''}"><b>${esc(i.title)}</b><small>${time(i.start)} to ${time(i.end)}</small>${i.event ? '<span class="size"></span>' : ''}</button>`;
    }).join('')}${dayKey(day) === dayKey(now) ? `<div class="line" style="top:${mins(now, day) / 60 * HOUR}px"></div>` : ''}</div>`;
  }).join('');
  if (!scrolled && $('cal').clientHeight) { $('cal').scrollTop = Math.max(0, Math.min(new Date(now).getHours() - 1, 16)) * HOUR; scrolled = true; }
}

// ---- dialogs ----
const FIELDS = {
  task: ['title', 'minutes', 'spent', 'priority', 'hours', 'due', 'after', 'project', 'pin', 'split', 'chunk', 'notes'],
  event: ['title', 'start', 'end', 'repeat', 'notes'],
};
const field = (type, name) => $(`${type[0]}-${name}`);
const read = el => el.type === 'checkbox' ? el.checked : el.value;
const write = (el, v) => { if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? ''; };
const newTask = o => ({ kind: 'task', title: '', minutes: 30, spent: 0, priority: 'medium', hours: 'work', due: null, after: null, project: '', pin: null, split: true, chunk: 30, notes: '', created: Date.now(), done: null, running: null, ...o });

function openItem(type, id, day, fields) {
  const doc = docs[id] ?? fields;
  if (!doc) return;
  draft = { type, id, day, isNew: !docs[id] };
  for (const name of FIELDS[type]) write(field(type, name), ['pin', 'start', 'end'].includes(name) && typeof doc[name] === 'number' ? inputTime(doc[name]) : doc[name]);
  const form = $(`${type}-form`), act = name => form.querySelector(`[data-act=${name}]`);
  form.querySelector('.error').textContent = '';
  act('delete').hidden = draft.isNew;
  if (type === 'task') {
    act('done').textContent = doc.done ? 'Reopen' : 'Mark done';
    act('done').hidden = draft.isNew;
    $('projects').innerHTML = [...new Set(list('task').map(t => t.project).filter(Boolean))].map(p => `<option value="${esc(p)}">`).join('');
  } else act('skip').hidden = draft.isNew || doc.repeat === 'none' || !day;
  $('task-heading').textContent = draft.isNew ? 'New task' : 'Task';
  $('event-heading').textContent = draft.isNew ? 'New event' : 'Event';
  $(`${type}-dialog`).showModal();
}
function newEvent(startAt) {
  openItem('event', newId('e'), null, { title: '', start: startAt, end: startAt + 30 * MIN, repeat: 'none', notes: '' });
}
const closeAll = () => document.querySelectorAll('dialog[open]').forEach(d => d.close());
document.querySelectorAll('dialog').forEach(d => {
  d.addEventListener('close', () => { draft = null; });
  d.querySelector('[data-act=close]').onclick = () => d.close();
});

$('task-form').onsubmit = e => {
  e.preventDefault();
  const v = Object.fromEntries(FIELDS.task.map(n => [n, read(field('task', n))])), { id } = draft, old = docs[id];
  const error = text => { e.target.querySelector('.error').textContent = text; };
  if (!v.title.trim()) return error('Give the task a title.');
  if (v.due && v.after && v.after > v.due) return error('The start date is after the due date.');
  const pin = v.pin ? new Date(v.pin).getTime() : null;
  if (pin && pin !== old?.pin && pin < Date.now()) return error('Pick a fixed time that is still to come.');
  change({ [id]: { ...newTask(), ...old, ...v, title: v.title.trim(), project: v.project.trim(), minutes: +v.minutes, spent: +v.spent, chunk: +v.chunk, due: v.due || null, after: v.after || null, pin } });
  closeAll();
};
$('event-form').onsubmit = e => {
  e.preventDefault();
  const v = Object.fromEntries(FIELDS.event.map(n => [n, read(field('event', n))])), { id } = draft;
  const s = new Date(v.start).getTime(), end = new Date(v.end).getTime();
  const error = text => { e.target.querySelector('.error').textContent = text; };
  if (!v.title.trim()) return error('Give the event a title.');
  if (!(end > s)) return error('The end must be after the start.');
  if (v.repeat !== 'none' && end - s > 1440 * MIN) return error('A repeating event can last up to one day.');
  change({ [id]: { kind: 'event', skips: [], ...docs[id], ...v, title: v.title.trim(), start: s, end } });
  closeAll();
};
document.querySelectorAll('[data-act=delete]').forEach(b => { b.onclick = () => {
  const { id } = draft, title = docs[id].title;
  closeAll(); change({ [id]: null }, `Deleted “${title}”`);
}; });
document.querySelector('[data-act=done]').onclick = () => { const { id } = draft; closeAll(); toggleDone(id); };
document.querySelector('[data-act=skip]').onclick = () => {
  const { id, day } = draft;
  closeAll(); change({ [id]: { ...docs[id], skips: [...(docs[id].skips || []), day] } }, 'Skipped that day');
};

let hoursDraft;
function showHours() {
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  $('s-days').innerHTML = [1, 2, 3, 4, 5, 6, 0].map(d => { const h = hoursDraft[$('s-kind').value][d]; return `<div class="hours"><label class="check"><input type="checkbox" id="s-on-${d}" ${h.on ? 'checked' : ''}>${names[d]}</label><input type="time" id="s-start-${d}" value="${clock(h.start)}" aria-label="${names[d]} from" required><input type="time" id="s-end-${d}" value="${clock(h.end)}" aria-label="${names[d]} until" required></div>`; }).join('');
}
function openSettings(from = settings()) {
  hoursDraft = structuredClone(from);
  $('s-gap').value = hoursDraft.gap;
  draft = { type: 'settings' };
  $('settings-form').querySelector('.error').textContent = '';
  showHours();
  $('settings-dialog').showModal();
}
$('s-kind').onchange = showHours;
$('s-gap').onchange = e => { hoursDraft.gap = +e.target.value; };
$('s-days').oninput = e => {
  const [, key, d] = e.target.id.split('-'), h = hoursDraft[$('s-kind').value][d];
  if (key === 'on') h.on = e.target.checked; else if (e.target.value) h[key] = fromClock(e.target.value);
};
$('settings-form').onsubmit = e => {
  e.preventDefault();
  if ([...hoursDraft.work, ...hoursDraft.personal].some(h => h.on && h.end <= h.start)) { e.target.querySelector('.error').textContent = 'Each day must end after it starts. Check both work and personal hours.'; return; }
  change({ settings: { kind: 'settings', gap: hoursDraft.gap, work: hoursDraft.work, personal: hoursDraft.personal } });
  closeAll();
};

// ---- controls ----
const HINT = 'Add a length, “by fri”, !high, #project or @personal.';
function hint() {
  const text = $('quick-text').value;
  if (!text.trim()) { $('quick-hint').textContent = HINT; return; }
  const q = parseQuick(text, Date.now());
  $('quick-hint').textContent = [long(q.minutes), q.due ? `due ${weekday(fromKey(q.due))} ${short(fromKey(q.due))}` : 'no deadline', `${LABEL[q.priority] || 'Medium'} priority`, q.project, q.hours === 'personal' ? 'personal hours' : ''].filter(Boolean).join(' · ');
}
$('quick-text').oninput = hint;
$('quick').onsubmit = e => {
  e.preventDefault();
  const q = parseQuick($('quick-text').value, Date.now());
  if (!q.title) { $('quick-hint').textContent = 'Give the task a name too.'; return; }
  const id = newId('t');
  change({ [id]: newTask(q) });
  const p = plan.get(id);
  toast(p?.blocks.length ? `Planned for ${when(p.blocks[0].start)}` : 'Added, but there is no room for it yet');
  $('quick-text').value = ''; hint();
};
$('side').addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.dataset.task) openItem('task', b.dataset.task);
  else if (b.dataset.done) toggleDone(b.dataset.done);
  else if (b.dataset.start) start(b.dataset.start);
  else if (b.dataset.pause) change({ [b.dataset.pause]: paused(docs[b.dataset.pause]) });
  else if (b.id === 'examples') examples();
});
$('search').oninput = () => renderTasks(Date.now());
$('show-done').onclick = () => { showDone = !showDone; render(); };
const move = n => { first = n ? addDays(first, n * dayCount()) : at(Date.now()); render(); };
$('prev').onclick = () => move(-1); $('next').onclick = () => move(1); $('today').onclick = () => move(0);
$('undo').onclick = undo; $('toast').lastElementChild.onclick = undo;
$('open-settings').onclick = () => openSettings();
$('new-event').onclick = () => newEvent(first > Date.now() ? at(first, 600) : Math.ceil(Date.now() / (30 * MIN)) * 30 * MIN);
const tab = name => { $('main').dataset.tab = name; $('tab-cal').setAttribute('aria-pressed', name === 'cal'); $('tab-list').setAttribute('aria-pressed', name === 'list'); render(); };
$('tab-cal').onclick = () => tab('cal'); $('tab-list').onclick = () => tab('list');
addEventListener('keydown', e => {
  if (draft || !loaded || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
  if ((e.metaKey || e.ctrlKey) && e.key === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === 'n') { e.preventDefault(); tab('list'); $('quick-text').focus(); }
  if (e.key === 't') move(0);
});

// Click empty time for a new event. Drag with a mouse or pen to move; on touch, tap to edit.
let suppress = false;
$('grid').addEventListener('click', e => {
  if (suppress) { suppress = false; return; }
  const b = e.target.closest('.block'), day = e.target.closest('.day');
  if (b?.dataset.task) openItem('task', b.dataset.task);
  else if (b) openItem('event', b.dataset.event, dayKey(+b.dataset.startAt));
  else if (day) newEvent(at(+day.dataset.day, Math.min(1410, Math.floor((e.clientY - day.getBoundingClientRect().top) / HOUR * 2) * 30)));
});
$('grid').addEventListener('pointerdown', e => {
  suppress = false;
  const b = e.target.closest('.block');
  if (!b || e.pointerType === 'touch' || e.button || b.classList.contains('running')) return;
  const resize = e.target.classList.contains('size'), y = e.clientY + $('cal').scrollTop, x = e.clientX, width = b.closest('.day').offsetWidth, height = b.offsetHeight;
  const s = +b.dataset.startAt, end = +b.dataset.endAt;
  let shift = 0, dayShift = 0, active = false;
  const onMove = m => {
    const dy = m.clientY + $('cal').scrollTop - y, dx = m.clientX - x;
    if (!active && Math.hypot(dx, dy) < 5) return;
    active = dragging = true;
    b.classList.add('drag');
    shift = Math.round(dy / HOUR * 4) * 15;
    if (resize) { shift = Math.max(shift, 15 - (end - s) / MIN); b.style.height = `${height + shift / 60 * HOUR}px`; return; }
    dayShift = Math.round(dx / width);
    b.style.transform = `translate(${dayShift * width}px,${shift / 60 * HOUR}px)`;
  };
  const stop = u => {
    for (const [n, f] of [['pointermove', onMove], ['pointerup', stop], ['pointercancel', stop]]) removeEventListener(n, f);
    dragging = false;
    if (!active) return;
    suppress = true; setTimeout(() => { suppress = false; }, 0);
    if (u.type === 'pointercancel' || (!shift && !dayShift)) return render();
    if (b.dataset.task) {
      const pin = addDays(s, dayShift) + shift * MIN;
      if (pin < Date.now()) { render(); return toast('That time has passed'); }
      return change({ [b.dataset.task]: { ...docs[b.dataset.task], pin } }, `Fixed to ${when(pin)}`);
    }
    const id = b.dataset.event, ev = docs[id], repeats = ev.repeat !== 'none';
    if (resize) return change({ [id]: { ...ev, end: ev.end + shift * MIN } }, repeats ? 'Changed every repeat' : '');
    const days = repeats && ev.repeat !== 'weekly' ? 0 : dayShift;
    change({ [id]: { ...ev, start: addDays(ev.start, days) + shift * MIN, end: addDays(ev.end, days) + shift * MIN,
      skips: (ev.skips || []).map(k => dayKey(addDays(fromKey(k), days))) } }, repeats ? 'Moved every repeat' : `Moved to ${when(addDays(s, days) + shift * MIN)}`);
  };
  addEventListener('pointermove', onMove); addEventListener('pointerup', stop); addEventListener('pointercancel', stop);
});

function examples() {
  const today = at(Date.now()), ev = (d, h, len, title, repeat = 'none') => [newId('e'), { kind: 'event', title, start: at(addDays(today, d), h * 60), end: at(addDays(today, d), h * 60 + len), repeat, notes: '', skips: [] }];
  const due = n => dayKey(addDays(today, n));
  const t = o => [newId('t'), newTask(o)];
  change(Object.fromEntries([
    ev(0, 9.5, 15, 'Team check-in', 'weekdays'), ev(0, 12.5, 45, 'Lunch', 'daily'), ev(1, 14, 60, 'Client call'), ev(3, 10, 90, 'Workshop'),
    t({ title: 'Write project proposal', minutes: 180, priority: 'high', due: due(4), project: 'Studio' }),
    t({ title: 'Send invoices', minutes: 30, due: due(3), project: 'Admin' }),
    t({ title: 'Prepare workshop slides', minutes: 120, due: due(6), project: 'Studio' }),
    t({ title: 'Tidy shared folder', minutes: 45, priority: 'low', project: 'Admin' }),
    t({ title: 'Plan the weekend', minutes: 30, hours: 'personal' }),
  ]), 'Added example events and tasks');
}

// ---- start ----
const hot = window.claude?.hot;
const formState = () => draft && draft.type !== 'settings' ? Object.fromEntries(FIELDS[draft.type].map(n => [n, read(field(draft.type, n))])) : null;
hot?.snapshot?.(() => ({ quick: $('quick-text').value, first, tab: $('main').dataset.tab, draft, fields: formState(), hours: draft?.type === 'settings' ? hoursDraft : null }));
let resume = {};
const resumed = hot?.ready ? new Promise(r => hot.ready(d => { resume = d || {}; r(); })) : Promise.resolve();
hint();
let resizeTimer;
addEventListener('resize', () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(render, 100); });
const tick = () => { if (!document.hidden) render(); };
// Redraw each minute, but never under a focused list button (it would lose keyboard focus).
setInterval(() => { if (!document.activeElement?.closest?.('#tasks,#grid,#now')) tick(); }, 30_000);
document.addEventListener('visibilitychange', tick);

const slow = setTimeout(() => { $('notice').textContent = 'Still opening your plan. Check your connection if this stays here.'; }, 10_000);
let mode;
openStore({
  onMode: m => { mode = m; },
  onError: e => { console.error(e); clearTimeout(slow); $('notice').textContent = 'Your saved plan could not be reached. Reload to try again.'; },
  onChange: async data => {
    docs = data;
    if (!loaded) {
      await resumed;
      clearTimeout(slow);
      loaded = true;
      $('main').inert = false;
      $('notice').textContent = mode === 'browser' ? 'Saved in this browser only.' : '';
      if (resume.quick) { $('quick-text').value = resume.quick; hint(); }
      if (resume.first) first = resume.first;
      if (resume.tab) tab(resume.tab);
      if (resume.hours) openSettings(resume.hours);
      else if (resume.draft && resume.fields) {
        openItem(resume.draft.type, resume.draft.id, resume.draft.day, resume.fields);
        for (const [n, v] of Object.entries(resume.fields)) write(field(resume.draft.type, n), v);
      }
    }
    render();
  },
}).then(s => { store = s; }, e => { console.error(e); $('notice').textContent = 'Your saved plan could not be opened. Reload to try again.'; });
