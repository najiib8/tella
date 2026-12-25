const $ = q => document.querySelector(q), app = $('#app');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON = {
  discover: 'M12 3l2.5 6.500L21 12l-6.500 2.500L12 21l-2.500-6.500L3 12l6.500-2.500z',
  groups: 'M9 11a3.500 3.500 0 1 0 0-7 3.500 3.500 0 0 0 0 7zM2.500 20c0-4 2.500-6 6.500-6s6.500 2 6.500 6M16 4.500a3.500 3.500 0 0 1 0 6.500M18 14.500c2.300.7 3.500 2.500 3.500 5.500',
  chats: 'M4 5h16v11H11l-5 4v-4H4z', you: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21c0-5 3-7 8-7s8 2 8 7',
  review: 'M12 3l8 3v6c0 5-3.500 8-8 9-4.500-1-8-4-8-9V6zM8.500 12l2.500 2.500 4.500-5',
  back: 'M15 5l-7 7 7 7', more: 'M12 5.500v.01M12 12v.01M12 18.500v.01', send: 'M4 12l16-8-6 16-3-7z',
};
const TITLE = { discover: 'Discover', groups: 'Groups', chats: 'Chats', you: 'You', review: 'Review' };

// Remembered on this device, because phones often reload the page when someone leaves to read the email
const kept = {
  get(k) { try { return JSON.parse(localStorage.getItem('tella-' + k)); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem('tella-' + k) : localStorage.setItem('tella-' + k, JSON.stringify(v)); } catch { /* private browsing */ } },
};
// An invite link looks like /#invite=ABCDE-FGHJK. The part after # is never sent to the server's logs.
const linked = /^#invite=([A-Za-z0-9-]{5,20})$/.exec(location.hash)?.[1];
if (linked) { kept.set('invite', linked.toUpperCase()); history.replaceState(null, '', location.pathname); }

let inviteOnly = false, me = null, opt = { interests: [], reasons: [] }, tab = 'discover', email = '', data = {}, chats = null;
let room = null, msgs = [], drafts = {}, photo = null, turn = 0, toastTimer, undo, backTo;

async function api(method, path, body) {
  const blob = body instanceof Blob;
  let r;
  try {
    r = await fetch('/api' + path, { method, headers: { 'X-Tella': '1', ...(body ? { 'Content-Type': blob ? 'image/jpeg' : 'application/json' } : {}) }, body: blob ? body : body && JSON.stringify(body) });
  } catch { throw new Error('You seem to be offline. Please try again.'); }
  const out = await r.json().catch(() => ({}));
  if (r.ok) return out;
  if (r.status === 401 && me) { me = null; room = null; sheet(); draw(); }
  throw Object.assign(new Error(out.error || 'Something went wrong. Please try again.'), { status: r.status });
}
const get = p => api('GET', p), post = (p, b) => api('POST', p, b ?? {});

function toast(message, onUndo) {
  clearTimeout(toastTimer); undo = onUndo;
  $('#toast').innerHTML = `<span>${esc(message)}</span>${onUndo ? '<button data-a="undo">Undo</button>' : ''}`;
  $('#toast').hidden = false; toastTimer = setTimeout(() => { $('#toast').hidden = true; }, 4500);
}
function sheet(html) {
  if (html) backTo ??= document.activeElement;
  $('#over').innerHTML = html ? `<div class="shade" data-a="close"><div class="sheet" role="dialog" aria-modal="true">${html}<button class="btn" type="button" data-a="close">Cancel</button></div></div>` : '';
  app.inert = !!html;
  if (html) $('.sheet button, .sheet input').focus(); else { if (backTo?.isConnected) backTo.focus(); backTo = null; }
}

const av = (x, group) => `<div class="av c${x.id % 6} ${group ? 'gr' : ''}" aria-hidden="true">${esc([...x.name][0]?.toUpperCase())}</div>`;
const btn = (a, i, label, cls = '') => `<button type="button" class="btn ${cls}" data-a="${a}" data-i="${esc(i)}">${label}</button>`;
const pretty = c => c.slice(0, 5) + '-' + c.slice(5);
const line = p => `${esc(p.name)}, ${p.age}`;

const JOIN = {
  email: () => `<form class="f" data-f="email"><img class="hero" src="/icon.svg" alt="Tella"><h3 tabindex="-1">${inviteOnly && kept.get('invite') ? 'You’re invited to Tella' : inviteOnly ? 'Women only. By invitation.' : 'Women only. Everyone verified.'}</h3><p>A women-only place to find friends to do things with. Sign in or join with your email.</p><label>Email<input name="email" type="email" required maxlength="200" autocomplete="email" value="${esc(email)}"></label><button class="btn go">Send my code</button><p class="mut"><a href="/privacy.html">What Tella keeps about you</a></p></form>`,
  code: () => `<form class="f" data-f="code"><h3 tabindex="-1">Check your email</h3><p>Enter the 6-digit code we sent to <b>${esc(email)}</b>. It works for 10 minutes.</p><label>Code<input name="code" required inputmode="numeric" pattern="\\s*[0-9]{6}\\s*" title="6 digits" maxlength="8" autocomplete="one-time-code"></label><button class="btn go">Continue</button><button type="button" class="btn" data-a="other-email">Use another email</button></form>`,
  new: () => `<form class="f" data-f="confirm"><h3 tabindex="-1">About you</h3><p>Tella is a space for women aged 18 or over. Accounts that break this rule are removed.</p>${inviteOnly && !me.admin ? `<label>Invite code<input name="invite" required maxlength="20" value="${esc(kept.get('invite'))}" autocomplete="off" autocapitalize="characters"></label>` : ''}<label>First name<input name="name" required maxlength="30" autocomplete="given-name"></label><label>Date of birth<input name="dob" type="date" required autocomplete="bday"></label><label>Town or area<input name="area" required maxlength="60" autocomplete="address-level2"></label><p class="mut">Members see your name, age and area. They never see your email or date of birth.</p><label class="sw"><span>I’m a woman</span><input name="woman" type="checkbox" required></label><button class="btn go">Continue</button></form>`,
  selfie: () => `<form class="f" data-f="selfie"><h3 tabindex="-1">Take a quick selfie</h3><p>A person on our team checks it to keep fake accounts out. It’s never shown to members. We delete it from Tella once it’s been checked, but a copy can stay in our private backups for a week or so.</p>${photo ? `<img class="oval" alt="Your selfie" src="${photo.url}">` : ''}<label class="btn file ${photo ? '' : 'go'}"><span>${photo ? 'Take another' : 'Take selfie'}</span><input type="file" id="file" accept="image/*" capture="user"></label>${photo ? '<button class="btn go">Send for checking</button>' : ''}</form>`,
  pending: () => `<div class="empty"><h3 tabindex="-1">We’re checking your selfie</h3><p class="mut">You’ll get in as soon as someone on our team approves it. You can close the app and come back later.</p>${btn('refresh', '', 'Check again', 'go')}</div>`,
};

const VIEW = {
  discover() {
    const p = data.discover[0];
    if (!p) return `<div class="empty"><h3>That’s everyone for now</h3><p class="mut">Look again at people you skipped, or join a group.</p>${btn('reset', '', 'See skipped people', 'go')}${btn('tab', 'groups', 'Browse groups')}</div>`;
    const n = p.shared.length;
    return `<p class="mut">${n ? `You share ${n} interest${n > 1 ? 's' : ''}` : 'Someone new to you'}${p.sameArea ? ', and you’re in the same area' : ''}</p><article class="card"><div class="pic c${p.id % 6}" aria-hidden="true">${esc([...p.name][0]?.toUpperCase())}</div><div class="tx"><div><h3>${line(p)}</h3><span class="ok">${p.vouched === 'invite' ? 'Invited member' : 'Verified member'}</span><p class="mut">${esc(p.area)}</p></div>${p.bio ? `<p>${esc(p.bio)}</p>` : ''}<div class="chips">${p.interests.map(i => `<span class="chip ${p.shared.includes(i) ? 'on' : ''}">${esc(i)}</span>`).join('')}</div></div></article><div class="two">${btn('skip', p.id, 'Skip')}${btn('hi', p.id, 'Say hi', 'go')}</div>${btn('person', p.id + '|' + p.name, 'Report or block')}`;
  },
  groups: () => `${btn('new-group', '', 'Start a group', 'go')}<div>${data.groups.map(g => `<div class="row">${av(g, 1)}<div class="g"><b>${esc(g.name)}</b><span class="mut">${esc(g.about)}</span><span class="mut">${esc(g.interest)}, ${g.members} member${g.members === 1 ? '' : 's'}</span></div>${g.joined ? btn('open', 'g' + g.id + '|' + g.name, 'Open') : btn('join', g.id + '|' + g.name, 'Join', 'go')}</div>`).join('') || '<p class="empty mut">No groups yet. Start the first one.</p>'}</div>`,
  chats: () => `${chats.requests.length ? `<h3 class="sec">Friend requests</h3>${chats.requests.map(p => `<div class="card"><div class="tx"><div class="row">${av(p)}<div class="g"><b>${line(p)}</b><span class="mut">${esc(p.area)}</span></div></div>${p.bio ? `<p>${esc(p.bio)}</p>` : ''}<div class="two">${btn('decline', p.id, 'Decline')}${btn('accept', p.id + '|' + p.name, 'Accept', 'go')}</div></div></div>`).join('')}` : ''}<h3 class="sec">Messages</h3><div>${chats.chats.map(c => `<button class="row" data-a="open" data-i="${c.room}|${esc(c.name)}">${av(c, c.group)}<div class="g"><b>${esc(c.name)}</b><span class="mut cut">${c.last ? (c.last.sender === me.id ? 'You: ' : c.group ? esc(c.last.name) + ': ' : '') + esc(c.last.body) : 'Say something first'}</span></div>${c.unread ? `<span class="dot">${c.unread}</span>` : ''}</button>`).join('') || '<p class="empty mut">No chats yet. Say hi to someone in Discover.</p>'}</div>`,
  you: () => `<form class="f" data-f="profile"><p class="tip"><b>${me.vouched === 'invite' ? 'Invited member' : 'Verified member'}</b><br>Signed in as ${esc(me.email)}</p><label>First name<input name="name" required maxlength="30" value="${esc(me.name)}"></label><label>Town or area<input name="area" required maxlength="60" value="${esc(me.area)}"></label><label>About you<textarea name="bio" maxlength="300">${esc(me.bio)}</textarea></label><h3 class="sec">Your interests</h3><div class="chips">${opt.interests.map(i => `<button type="button" class="chip ${me.interests.includes(i) ? 'on' : ''}" aria-pressed="${me.interests.includes(i)}" data-a="int" data-i="${esc(i)}">${esc(i)}</button>`).join('')}</div><button class="btn go">Save profile</button></form><h3 class="sec">Blocked people</h3><div>${chats.blocked.map(p => `<div class="row">${av(p)}<div class="g"><b>${esc(p.name)}</b></div>${btn('unblock', p.id, 'Unblock')}</div>`).join('') || '<p class="mut">You haven’t blocked anyone.</p>'}</div>${btn('logout', '', 'Sign out')}${btn('delete', '', 'Delete my account', 'bad')}`,
  review: () => `${data.review.invites ? `<h3 class="sec">Invites</h3><p class="mut">Only invite women you know. Each code lets one person in without a selfie, and lasts 14 days.</p>${btn('new-invite', '', 'Create an invite', 'go')}<div>${data.review.invites.map(v => `<div class="row"><div class="g"><b>${pretty(v.code)}</b><span class="mut">For ${esc(v.note)}, until ${new Date(v.expires).toLocaleDateString()}</span></div>${btn('share-invite', v.code + '|' + v.note, 'Send', 'go')}${btn('cancel-invite', v.code, 'Cancel')}</div>`).join('')}</div>` : ''}<h3 class="sec">New members</h3>${data.review.people.map(p => `<div class="card"><div class="tx"><img class="selfie" src="/api/admin/selfie/${p.id}" alt="Selfie from ${esc(p.name)}"><div><b>${line(p)}</b><p class="mut">${esc(p.area)}</p></div>${btn('approve', p.id, 'Approve', 'go')}${btn('retry', p.id, 'Ask for a new selfie')}${btn('ban', p.id + '|' + p.name, 'Remove and ban', 'bad')}</div></div>`).join('') || '<p class="mut">Nobody is waiting.</p>'}<h3 class="sec">Reports</h3>${data.review.reports.map(r => `<div class="card"><div class="tx"><div><b>${esc(r.name)}: ${esc(r.reason)}</b><p class="mut">Reported by ${esc(r.by)}, ${new Date(r.at).toLocaleString()}</p></div>${r.detail ? `<p>${esc(r.detail)}</p>` : ''}${r.evidence.length ? `<details><summary>Recent messages from ${esc(r.name)}</summary>${r.evidence.map(m => `<p>${esc(m)}</p>`).join('')}</details>` : ''}${btn('close-report', r.id, 'No action needed')}${r.target ? btn('ban', r.target + '|' + r.name, 'Remove and ban', 'bad') : '<p class="mut">They have deleted their account.</p>'}</div></div>`).join('') || '<p class="mut">No open reports.</p>'}`,
};

const nav = () => ['discover', 'groups', 'chats', 'you', ...(me.admin ? ['review'] : [])].map(t => {
  const n = t === 'chats' ? chats.requests.length + chats.chats.reduce((a, c) => a + c.unread, 0) : t === 'review' ? chats.review : 0;
  return `<button data-a="tab" data-i="${t}" ${t === tab ? 'aria-current="page"' : ''}>${icon(ICON[t])}${TITLE[t]}${n ? `<span class="dot">${n}</span>` : ''}</button>`;
}).join('');
const time = at => new Date(at).toLocaleString([], { ...(Date.now() - at > 864e5 ? { day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit' });
const bubbles = () => (room.key[0] === 'u' ? '<p class="tip">Meeting up? Choose a public place and tell someone where you’ll be.</p>' : '') + (msgs.map(m => `<div class="m ${m.sender === me.id ? 'me' : ''}">${room.key[0] === 'g' && m.sender !== me.id ? `<button class="who" data-a="person" data-i="${m.sender}|${esc(m.name)}">${esc(m.name)}</button>\n` : ''}${esc(m.body)}<small>${time(m.at)}</small></div>`).join('') || '<p class="empty mut">No messages yet. Say hello!</p>');

function draw() {
  if (!me || me.status !== 'active') {
    const step = me ? me.status : email && data.sent ? 'code' : 'email';
    app.innerHTML = `<header><h2>${step === 'email' ? '' : 'Tella'}</h2>${me ? btn('logout', '', 'Sign out') : ''}</header><main>${(JOIN[step] ?? JOIN.email)()}</main>`;
  } else if (room) {
    app.innerHTML = `<header><button class="ic" data-a="back" aria-label="Back">${icon(ICON.back)}</button>${av({ id: +room.key.slice(1), name: room.name }, room.key[0] === 'g')}<b class="cut">${esc(room.name)}</b><button class="ic" data-a="more" aria-label="More options">${icon(ICON.more)}</button></header><main class="msgs" aria-live="polite">${bubbles()}</main><form id="send" data-f="send"><input name="body" aria-label="Message" placeholder="Message" maxlength="1000" autocomplete="off" value="${esc(drafts[room.key])}"><button class="ic" aria-label="Send">${icon(ICON.send)}</button></form>`;
    down();
  } else app.innerHTML = `<header><h2>${TITLE[tab]}</h2></header><main>${VIEW[tab]()}</main><nav aria-label="Main">${nav()}</nav>`;
}
const down = () => { const m = $('main'); m.scrollTop = m.scrollHeight; };

// Loads what the current screen needs, then draws it. `turn` drops answers that arrive after the person has moved on.
async function load() {
  const t = ++turn;
  if (me?.status === 'active') {
    const src = { discover: '/discover', groups: '/groups', review: '/admin/queue' }[tab];
    const [c, d, m] = await Promise.all([get('/chats'), room ? null : src && get(src), room && get('/rooms/' + room.key)]);
    if (t !== turn) return;
    chats = c; if (d) data[tab] = d; if (m) msgs = m;
  }
  draw();
}
async function refresh() { const r = await get('/me'); me = r.me; opt = r.options; await load(); }

async function poll() {
  if (document.hidden || !me) return;
  const t = turn;
  if (me.status === 'pending') { const r = await get('/me'); if (t === turn && r.me.status !== 'pending') { me = r.me; await load(); } return; }
  if (me.status !== 'active' || !chats) return;
  if (room) {
    let more;
    try { more = await get(`/rooms/${room.key}?after=${msgs.at(-1)?.id ?? 0}`); } catch (e) {
      if (e.status === 403 && t === turn) { room = null; tab = 'chats'; await load(); toast('This chat has ended.'); }
      return;
    }
    if (t !== turn || !room) return;
    const seen = new Set(msgs.map(m => m.id)); more = more.filter(m => !seen.has(m.id));
    if (more.length) { const m = $('main'), low = m.scrollHeight - m.scrollTop - m.clientHeight < 80; msgs.push(...more); m.innerHTML = bubbles(); if (low) down(); }
  } else {
    const c = await get('/chats');
    if (t !== turn || JSON.stringify(c) === JSON.stringify(chats)) return;
    chats = c; if (tab === 'chats') draw(); else $('nav').innerHTML = nav();
  }
}
(function loop() { setTimeout(async () => { try { await poll(); } catch { /* try again next time */ } loop(); }, 4000); })();

// Shrinks the photo and re-encodes it, which also strips hidden details such as location
async function shrink(file) {
  const url = URL.createObjectURL(file), img = new Image();
  try {
    img.src = url; await img.decode();
    const k = Math.min(1, 1000 / Math.max(img.naturalWidth, img.naturalHeight)), c = document.createElement('canvas');
    c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.85));
  } catch { throw new Error('That photo couldn’t be read. Please try another.'); } finally { URL.revokeObjectURL(url); }
}

const split = i => { const k = i.indexOf('|'); return k < 0 ? [i, ''] : [i.slice(0, k), i.slice(k + 1)]; };
const next = id => { data.discover = data.discover.filter(p => p.id !== +id); return data.discover.length ? (turn++, draw()) : load(); };
const reviewed = message => async path => { await post(path); await load(); toast(message); };
const ACT = {
  close: () => sheet(), undo: () => { $('#toast').hidden = true; return undo?.(); }, refresh,
  'other-email': () => { data.sent = false; kept.set('code'); draw(); $('input').focus(); },
  tab: i => { tab = i; room = null; return load(); },
  back: () => { room = null; return load(); },
  open: async i => { const [key, name] = split(i); room = { key, name }; msgs = []; try { await load(); } catch (e) { room = null; await load(); throw e; } },
  skip: async i => { await post(`/people/${i}/skip`); await next(i); toast('Skipped', async () => { await post(`/people/${i}/unskip`); await load(); }); },
  reset: async () => { await post('/discover/reset'); await load(); if (!data.discover.length) toast('No one new yet. Check back soon.'); },
  hi: async i => { await post(`/people/${i}/hi`); await next(i); toast('You said hi. If they accept, you can chat.'); },
  accept: async i => { const [id, name] = split(i); await post(`/people/${id}/accept`); return ACT.open(`u${id}|${name}`); },
  decline: async i => { await post(`/people/${i}/decline`); await load(); toast('Declined. They won’t be told.'); },
  join: async i => { const [id, name] = split(i); await post(`/groups/${id}/join`); return ACT.open(`g${id}|${name}`); },
  leave: async i => { await post(`/groups/${i}/leave`); sheet(); room = null; await load(); toast('You left the group.'); },
  more: () => room.key[0] === 'g' ? sheet(`<h3>${esc(room.name)}</h3><p class="mut">To report or block someone, tap their name above a message.</p>${btn('leave', room.key.slice(1), 'Leave group', 'bad')}`) : ACT.person(`${room.key.slice(1)}|${room.name}`),
  person: i => { const [, name] = split(i); sheet(`<h3>${esc(name)}</h3>${btn('report', i, 'Report')}${btn('block', i, 'Block', 'bad')}`); },
  report: i => { const [id, name] = split(i); sheet(`<form class="f" data-f="report" data-id="${id}"><h3 tabindex="-1">Report ${esc(name)}</h3><label>What’s wrong?<select name="reason">${opt.reasons.map(r => `<option>${esc(r)}</option>`).join('')}</select></label><label>Anything else we should know?<textarea name="detail" maxlength="500"></textarea></label><p class="mut">Our team will also see their recent messages from chats you share. They won’t know who reported them.</p><button class="btn go">Send report</button></form>`); },
  block: async i => { const [id, name] = split(i); await post(`/people/${id}/block`); sheet(); if (room?.key[0] === 'u') room = null; await load(); toast(`${name} is blocked. You can undo this in You.`); },
  unblock: async i => { await post(`/people/${i}/unblock`); chats = await get('/chats'); draw(); },
  int: i => { const b = document.querySelector(`[data-a=int][data-i="${CSS.escape(i)}"]`), on = b.classList.toggle('on'); b.setAttribute('aria-pressed', on); },
  'new-group': () => sheet(`<form class="f" data-f="group"><h3 tabindex="-1">Start a group</h3><label>Name<input name="name" required maxlength="40"></label><label>What’s it for?<input name="about" required maxlength="140"></label><label>Interest<select name="interest">${opt.interests.map(i => `<option>${esc(i)}</option>`).join('')}</select></label><button class="btn go">Start group</button></form>`),
  logout: async () => { await post('/auth/logout'); location.reload(); },
  delete: () => sheet(`<h3>Delete your account?</h3><p>This removes your profile, friends and every message you’ve sent. It can’t be undone.</p>${btn('delete-now', '', 'Delete my account', 'bad')}`),
  'delete-now': async () => { await api('DELETE', '/me'); location.reload(); },
  approve: i => reviewed('Approved')(`/admin/users/${i}/approve`), retry: i => reviewed('They’ll be asked for a new selfie')(`/admin/users/${i}/retry`),
  ban: i => { const [id, name] = split(i); sheet(`<h3>Remove and ban ${esc(name)}?</h3><p>They’ll be signed out and can’t join again with the same email.</p>${btn('ban-now', id, 'Remove and ban', 'bad')}`); },
  'ban-now': async i => { await reviewed('Removed and banned')(`/admin/users/${i}/ban`); sheet(); },
  'new-invite': () => sheet('<form class="f" data-f="invite"><h3 tabindex="-1">Create an invite</h3><label>Who is it for?<input name="note" required maxlength="40" autocomplete="off"></label><p class="mut">Only the review team sees this.</p><button class="btn go">Create invite</button></form>'),
  'share-invite': i => {
    const [code, note] = split(i), link = `${location.origin}/#invite=${pretty(code)}`;
    const words = `Hi! I’d like you to try Tella, a women-only app for finding friends to do things with. This link is just for you, and works once: ${link}`;
    sheet(`<h3>Invite for ${esc(note)}</h3><p class="tip">${esc(words)}</p><a class="btn go link" href="https://wa.me/?text=${encodeURIComponent(words)}" target="_blank" rel="noopener">Send on WhatsApp</a>${btn('copy', words, 'Copy message')}<p class="mut">Whoever opens this link first can use it, so send it to her directly and not to a group.</p>`);
  },
  copy: async i => { try { await navigator.clipboard.writeText(i); } catch { throw new Error('Copying didn’t work. Press and hold the message to copy it.'); } sheet(); toast('Message copied'); },
  'cancel-invite': i => reviewed('Invite cancelled')(`/admin/invites/${i}/cancel`),
  'close-report': i => reviewed('Report closed')(`/admin/reports/${i}/close`),
};
const FORM = {
  email: async f => { email = f.email; await post('/auth/request', { email }); data.sent = true; kept.set('code', { email, at: Date.now() }); draw(); $('input').focus(); },
  code: async f => { await post('/auth/verify', { email, code: f.code.trim() }); data.sent = false; kept.set('code'); await refresh(); },
  confirm: async f => { me = await post('/me/confirm', { name: f.name, dob: f.dob, area: f.area, invite: f.invite, woman: f.woman === 'on' }); kept.set('invite'); if (me.status === 'active') tab = 'you'; await load(); $('h3')?.focus(); },
  selfie: async () => { me = await post('/me/selfie', photo.blob); URL.revokeObjectURL(photo.url); photo = null; draw(); },
  profile: async f => { me = await api('PATCH', '/me', { ...f, interests: [...document.querySelectorAll('.chip.on')].map(b => b.dataset.i) }); draw(); toast('Profile saved'); },
  invite: async f => { const { code } = await post('/admin/invites', f); sheet(); await load(); ACT['share-invite'](`${code}|${f.note}`); },
  report: async (f, el) => { await post(`/people/${el.dataset.id}/report`, f); sheet(); toast('Thank you. Our team will look at this.'); },
  group: async f => { const { id } = await post('/groups', f); sheet(); await ACT.open(`g${id}|${f.name}`); },
  send: async f => {
    const key = room.key; if (!f.body.trim()) return;
    await post('/rooms/' + key, { body: f.body }); drafts[key] = '';
    if (room?.key !== key) return;
    const i = $('#send input'); i.value = ''; i.focus(); await poll(); down();
  },
};

const busy = new Set();
async function run(key, el, fn) {
  if (busy.has(key)) return;
  busy.add(key); const b = el?.matches('form') ? el.querySelector('.btn.go') : null; if (b) b.disabled = true;
  try { await fn(); } catch (e) { console.warn(e); toast(e.message); } finally { busy.delete(key); if (b) b.disabled = false; }
}
document.addEventListener('click', e => {
  const b = e.target.closest('[data-a]');
  if (!b || (b.className === 'shade' && e.target !== b)) return;
  run(b.dataset.a + b.dataset.i, b, () => ACT[b.dataset.a](b.dataset.i));
});
document.addEventListener('submit', e => {
  e.preventDefault(); const f = e.target;
  run(f.dataset.f, f, () => FORM[f.dataset.f](Object.fromEntries(new FormData(f)), f));
});
document.addEventListener('input', e => { if (room && e.target.name === 'body') drafts[room.key] = e.target.value; });
document.addEventListener('change', e => {
  if (e.target.id !== 'file' || !e.target.files[0]) return;
  const file = e.target.files[0];
  run('photo', null, async () => { const blob = await shrink(file); if (photo) URL.revokeObjectURL(photo.url); photo = { blob, url: URL.createObjectURL(blob) }; draw(); });
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('.sheet')) sheet(); });

const sent = kept.get('code');
if (sent && Date.now() - sent.at < 6e5) { email = sent.email; data.sent = true; }
get('/config').then(c => { inviteOnly = c.inviteOnly; }, () => {}).then(refresh).catch(e => { draw(); if (e.status !== 401) toast(e.message); });
