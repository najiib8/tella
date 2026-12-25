import express from 'express';
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const INTERESTS = ['Climbing', 'Board games', 'Photography', 'Baking', 'Running', 'Live music', 'Gardening', 'Sci-fi', 'Football', 'Crochet', 'Hiking', 'Languages'];
export const REASONS = ['Unwanted or rude messages', 'Fake profile or scam', 'Seems to be under 18', 'Something else'];
const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, SESSION = 30 * DAY;

class Oops extends Error { constructor(status, message) { super(message); this.status = status; } }
const need = (ok, status, message) => { if (!ok) throw new Oops(status, message); };
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

export function ageOn(dob, now = new Date()) {
  const m = /^(\d{4})-(\d\d)-(\d\d)$/.exec(dob ?? '');
  if (!m) return null;
  const [y, mo, d] = m.slice(1).map(Number), date = new Date(Date.UTC(y, mo - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d || date > now) return null;
  const had = now.getUTCMonth() > mo - 1 || (now.getUTCMonth() === mo - 1 && now.getUTCDate() >= d);
  const age = now.getUTCFullYear() - y - (had ? 0 : 1);
  return age > 120 ? null : age;
}

export function createApp({ db, sendMail, secret, admins = [], secure = false, trustProxy = 0, inviteOnly = false, publicUrl = '', mailCap = 400, clock = Date.now }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', trustProxy);
  const hmac = s => createHmac('sha256', secret).update(s).digest('hex');
  const sha = s => createHash('sha256').update(s).digest('hex');
  const isAdmin = u => admins.includes(u.email);
  const COOKIE = secure ? '__Host-tella' : 'tella';
  const cookie = { httpOnly: true, sameSite: 'lax', secure, path: '/' };

  function limit(key, max, window, message = 'Too many tries. Please wait a while and try again.') {
    const now = clock();
    db.run('DELETE FROM hits WHERE at < ?', now - DAY);
    need(db.get('SELECT count(*) n FROM hits WHERE key=? AND at>?', key, now - window).n < max, 429, message);
    db.run('INSERT INTO hits VALUES(?,?)', key, now);
  }

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': "default-src 'self'; img-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
      'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
      ...(secure ? { 'Strict-Transport-Security': 'max-age=31536000' } : {}),
    });
    next();
  });
  app.get('/healthz', (req, res) => res.send('ok'));
  // WhatsApp and others need full web addresses to show the preview card
  const base = /^https?:\/\/[\w.:-]+\/?$/.test(publicUrl) ? publicUrl.replace(/\/$/, '') : '';
  const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8').replaceAll('%BASE%', base);
  app.get(['/', '/index.html'], (req, res) => res.set('Cache-Control', 'no-cache').type('html').send(page));
  app.use(express.static(fileURLToPath(new URL('../public', import.meta.url)), { index: false }));

  const api = express.Router();
  app.use('/api', api);
  api.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    // Other sites cannot send this header without permission, which stops cross-site request forgery
    need(req.method === 'GET' || req.get('x-tella') === '1', 403, 'Request refused.');
    const token = (req.get('cookie') ?? '').split(/;\s*/).find(c => c.startsWith(COOKIE + '='))?.slice(COOKIE.length + 1);
    if (token) {
      req.session = sha(token);
      req.user = db.get('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user WHERE s.hash=? AND s.expires>?', req.session, clock());
    }
    next();
  });
  api.use(express.json({ limit: '20kb' }));
  api.use((req, res, next) => { req.body ??= {}; next(); });

  api.get('/config', (req, res) => res.json({ inviteOnly }));

  // ---- Sign in with an emailed code ----
  const emailOf = v => {
    const e = text(v, 200).toLowerCase();
    need(/^[^\s@<>",;:\\]+@[^\s@<>",;:\\]+\.[^\s@<>",;:\\]+$/.test(e), 400, 'Enter a valid email address.');
    return e;
  };
  api.post('/auth/request', async (req, res) => {
    const email = emailOf(req.body.email);
    limit('ip:' + hmac(req.ip), 60, HOUR);
    limit('mail:' + hmac(email), 5, HOUR);
    limit('mail-total', mailCap, DAY, 'We can’t send any more codes today. Please try again tomorrow.');
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    db.run('INSERT OR REPLACE INTO codes(email,hash,expires) VALUES(?,?,?)', email, hmac(email + ':' + code), clock() + 10 * MIN);
    try { await sendMail(email, code); } catch (e) {
      console.error('Email could not be sent:', e.message);
      throw new Oops(502, 'We couldn’t send the email. Please try again.');
    }
    res.json({ ok: true });
  });
  api.post('/auth/verify', (req, res) => {
    const email = emailOf(req.body.email), now = clock();
    limit('verify:' + hmac(req.ip), 200, HOUR);
    const row = db.get('SELECT * FROM codes WHERE email=?', email);
    need(row && row.expires > now && row.tries < 5, 400, 'That code has expired. Ask for a new one.');
    db.run('UPDATE codes SET tries=tries+1 WHERE email=?', email);
    const given = Buffer.from(hmac(email + ':' + text(req.body.code, 20)));
    need(timingSafeEqual(given, Buffer.from(row.hash)), 400, 'That code doesn’t match. Try again.');
    db.run('DELETE FROM codes WHERE email=?', email);
    need(!db.get('SELECT 1 FROM banned WHERE email_hash=?', hmac(email)), 403, 'This account can’t use Tella.');
    db.run('INSERT OR IGNORE INTO users(email,created_at) VALUES(?,?)', email, now);
    const token = randomBytes(32).toString('base64url');
    db.run('DELETE FROM sessions WHERE expires<?', now);
    db.run('INSERT INTO sessions VALUES(?,?,?)', sha(token), db.get('SELECT id FROM users WHERE email=?', email).id, now + SESSION);
    res.cookie(COOKIE, token, { ...cookie, maxAge: SESSION }).json({ ok: true });
  });

  // ---- Everything below needs a session ----
  api.use((req, res, next) => { need(req.user, 401, 'Please sign in.'); next(); });
  api.post('/auth/logout', (req, res) => {
    db.run('DELETE FROM sessions WHERE hash=?', req.session);
    res.clearCookie(COOKIE, cookie).json({ ok: true });
  });

  const me = u => ({ id: u.id, email: u.email, status: u.status, name: u.name, age: ageOn(u.dob, new Date(clock())), area: u.area, bio: u.bio, interests: JSON.parse(u.interests), admin: isAdmin(u), vouched: u.vouched });
  const person = u => ({ id: u.id, name: u.name, age: ageOn(u.dob, new Date(clock())), area: u.area, bio: u.bio, interests: JSON.parse(u.interests), vouched: u.vouched });
  const fresh = req => me(db.get('SELECT * FROM users WHERE id=?', req.user.id));

  api.get('/me', (req, res) => res.json({ me: me(req.user), options: { interests: INTERESTS, reasons: REASONS } }));
  api.delete('/me', (req, res) => {
    db.run('DELETE FROM users WHERE id=?', req.user.id);
    db.run('DELETE FROM codes WHERE email=?', req.user.email);
    db.checkpoint();
    res.clearCookie(COOKIE, cookie).json({ ok: true });
  });
  api.post('/me/confirm', (req, res) => {
    need(req.user.status === 'new', 409, 'You’ve already done this step.');
    const name = text(req.body.name, 30), area = text(req.body.area, 60), age = ageOn(req.body.dob, new Date(clock()));
    need(name, 400, 'Enter your first name.');
    need(area, 400, 'Enter your town or area.');
    need(req.body.woman === true, 400, 'Tella is for women only.');
    need(age !== null, 400, 'Enter your date of birth.');
    need(age >= 18, 403, 'You need to be 18 or over to join.');
    const byInvite = inviteOnly && !isAdmin(req.user);
    if (byInvite) limit('invite:' + req.user.id, 10, HOUR);
    db.tx(() => {
      // In an invite-only trial, a code from someone who knows her takes the place of the selfie
      if (byInvite) need(db.run('UPDATE invites SET used_at=?1 WHERE code=?2 AND used_at IS NULL AND expires>?1', clock(), text(req.body.invite, 40).toUpperCase().replace(/[^A-Z0-9]/g, '')).changes, 403, 'That invite code doesn’t work. Ask for a new one.');
      db.run('UPDATE users SET name=?, area=?, dob=?, confirmed_at=?, status=?, vouched=? WHERE id=?', name, area, req.body.dob, clock(), byInvite || isAdmin(req.user) ? 'active' : 'selfie', byInvite ? 'invite' : 'selfie', req.user.id);
    });
    res.json(fresh(req));
  });
  api.post('/me/selfie', express.raw({ type: 'image/jpeg', limit: '1500kb' }), (req, res) => {
    need(req.user.status === 'selfie', 409, 'You’ve already done this step.');
    const b = req.body;
    need(Buffer.isBuffer(b) && b.length > 1000 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff, 400, 'That photo couldn’t be read. Please try another.');
    db.tx(() => {
      db.run('INSERT OR REPLACE INTO selfies VALUES(?,?,?)', req.user.id, b, clock());
      db.run("UPDATE users SET status='pending' WHERE id=?", req.user.id);
    });
    res.json(fresh(req));
  });

  // ---- Verified members only ----
  api.use((req, res, next) => { need(req.user.status === 'active', 403, 'Your account isn’t verified yet.'); next(); });

  api.patch('/me', (req, res) => {
    const name = text(req.body.name, 30), area = text(req.body.area, 60);
    need(name && area, 400, 'Name and area can’t be empty.');
    const list = Array.isArray(req.body.interests) ? INTERESTS.filter(i => req.body.interests.includes(i)) : [];
    db.run('UPDATE users SET name=?, area=?, bio=?, interests=? WHERE id=?', name, area, text(req.body.bio, 300), JSON.stringify(list), req.user.id);
    res.json(fresh(req));
  });

  const blocked = (x, y) => !!db.get('SELECT 1 FROM blocks WHERE (user=? AND other=?) OR (user=? AND other=?)', x, y, y, x);
  const link = (x, y) => db.get('SELECT * FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)', x, y, y, x);
  const unlink = (x, y) => db.run('DELETE FROM friends WHERE (a=? AND b=?) OR (a=? AND b=?)', x, y, y, x);

  api.get('/discover', (req, res) => {
    const u = req.user, mine = JSON.parse(u.interests), near = u.area.toLowerCase();
    const list = db.all(`SELECT * FROM users u WHERE status='active' AND id<>?1
      AND NOT EXISTS(SELECT 1 FROM friends WHERE (a=?1 AND b=u.id) OR (b=?1 AND a=u.id))
      AND NOT EXISTS(SELECT 1 FROM skips WHERE user=?1 AND other=u.id)
      AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user=?1 AND other=u.id) OR (other=?1 AND user=u.id))
      ORDER BY id DESC LIMIT 500`, u.id).map(person)
      .map(p => ({ ...p, sameArea: p.area.toLowerCase() === near, shared: p.interests.filter(i => mine.includes(i)) }))
      .sort((x, y) => y.sameArea - x.sameArea || y.shared.length - x.shared.length);
    res.json(list.slice(0, 20));
  });
  api.post('/discover/reset', (req, res) => { db.run('DELETE FROM skips WHERE user=?', req.user.id); res.json({ ok: true }); });

  api.post('/people/:id/:action', (req, res) => {
    const my = req.user.id, id = Number(req.params.id), { action } = req.params;
    const other = Number.isInteger(id) && id !== my && db.get("SELECT * FROM users WHERE id=? AND status='active'", id);
    need(other, 404, 'That person isn’t on Tella any more.');
    const l = link(my, id);
    if (action === 'unblock') db.run('DELETE FROM blocks WHERE user=? AND other=?', my, id);
    else if (action === 'block') db.tx(() => { unlink(my, id); db.run('INSERT OR IGNORE INTO blocks VALUES(?,?)', my, id); });
    else if (action === 'report') {
      need(REASONS.includes(req.body.reason), 400, 'Choose a reason.');
      limit('report:' + my, 20, DAY);
      const seen = db.all(`SELECT body, at, room FROM messages WHERE sender=?1 AND (room=?2 OR room IN (SELECT 'g:'||grp FROM members WHERE user=?3)) ORDER BY id DESC LIMIT 20`, id, dm(my, id), my).reverse();
      db.run('INSERT INTO reports(reporter,target,target_name,reason,detail,evidence,at) VALUES(?,?,?,?,?,?,?)', my, id, other.name, req.body.reason, text(req.body.detail, 500), JSON.stringify(seen), clock());
    } else {
      need(!blocked(my, id), 404, 'That person isn’t on Tella any more.');
      if (action === 'skip') db.run('INSERT OR IGNORE INTO skips VALUES(?,?)', my, id);
      else if (action === 'unskip') db.run('DELETE FROM skips WHERE user=? AND other=?', my, id);
      else if (action === 'hi') {
        if (l && l.b === my && l.status !== 'accepted') db.run("UPDATE friends SET status='accepted' WHERE a=? AND b=?", id, my);
        else if (!l) { limit('hi:' + my, 30, DAY, 'You’ve said hi to a lot of people today. Try again tomorrow.'); db.run("INSERT INTO friends VALUES(?,?,'pending')", my, id); }
      } else if (action === 'accept' || action === 'decline') {
        need(l?.b === my && l.status === 'pending', 409, 'That request has gone.');
        db.run('UPDATE friends SET status=? WHERE a=? AND b=?', action === 'accept' ? 'accepted' : 'declined', id, my);
      } else throw new Oops(404, 'Not found.');
    }
    res.json({ ok: true });
  });

  // ---- Groups ----
  api.get('/groups', (req, res) => res.json(db.all(`SELECT g.id, g.name, g.interest, g.about,
    (SELECT count(*) FROM members m JOIN users u ON u.id=m.user WHERE grp=g.id AND u.status='active') members,
    EXISTS(SELECT 1 FROM members WHERE grp=g.id AND user=?) joined FROM groups g ORDER BY joined DESC, members DESC, g.id DESC LIMIT 200`, req.user.id)));
  api.post('/groups', (req, res) => {
    const name = text(req.body.name, 40), about = text(req.body.about, 140);
    need(name && about, 400, 'Give your group a name and a short description.');
    need(INTERESTS.includes(req.body.interest), 400, 'Choose an interest.');
    limit('group:' + req.user.id, 5, DAY, 'You can start 5 groups a day.');
    const id = db.tx(() => {
      const g = Number(db.run('INSERT INTO groups(name,interest,about,created_by) VALUES(?,?,?,?)', name, req.body.interest, about, req.user.id).lastInsertRowid);
      db.run('INSERT INTO members VALUES(?,?)', g, req.user.id);
      return g;
    });
    res.json({ id });
  });
  api.post('/groups/:id/:action', (req, res) => {
    const id = Number(req.params.id);
    need(Number.isInteger(id) && db.get('SELECT 1 FROM groups WHERE id=?', id), 404, 'That group has gone.');
    if (req.params.action === 'join') db.run('INSERT OR IGNORE INTO members VALUES(?,?)', id, req.user.id);
    else if (req.params.action === 'leave') db.run('DELETE FROM members WHERE grp=? AND user=?', id, req.user.id);
    else throw new Oops(404, 'Not found.');
    res.json({ ok: true });
  });

  // ---- Chats. The page names a room u<person id> or g<group id> ----
  const dm = (x, y) => `d:${Math.min(x, y)}:${Math.max(x, y)}`;
  function room(req) {
    const m = /^([ug])(\d{1,12})$/.exec(req.params.room), my = req.user.id, id = Number(m?.[2]);
    if (m?.[1] === 'g') {
      need(db.get('SELECT 1 FROM members WHERE grp=? AND user=?', id, my), 403, 'You’re not in this group.');
      return 'g:' + id;
    }
    need(m && link(my, id)?.status === 'accepted' && db.get("SELECT 1 FROM users WHERE id=? AND status='active'", id), 403, 'You can’t message this person.');
    return dm(my, id);
  }
  // Messages from anyone blocked, in either direction, or banned are hidden
  const VISIBLE = `m.sender IN (SELECT id FROM users WHERE status='active') AND NOT EXISTS(SELECT 1 FROM blocks WHERE (user=?1 AND other=m.sender) OR (other=?1 AND user=m.sender))`;
  api.get('/rooms/:room', (req, res) => {
    const r = room(req), my = req.user.id, after = Math.max(0, Number.parseInt(req.query.after, 10) || 0);
    const list = db.all(`SELECT * FROM (SELECT m.id, m.body, m.at, m.sender, u.name FROM messages m JOIN users u ON u.id=m.sender WHERE m.room=?2 AND m.id>?3 AND ${VISIBLE} ORDER BY m.id DESC LIMIT 200) ORDER BY id`, my, r, after);
    if (list.length) db.run('INSERT INTO reads VALUES(?1,?2,?3) ON CONFLICT(user,room) DO UPDATE SET last=max(last,?3)', my, r, list.at(-1).id);
    res.json(list);
  });
  api.post('/rooms/:room', (req, res) => {
    const r = room(req), body = text(req.body.body, 1000);
    need(body, 400, 'Write a message first.');
    limit('msg:' + req.user.id, 40, MIN, 'Slow down a little, then try again.');
    res.json({ id: Number(db.run('INSERT INTO messages(room,sender,body,at) VALUES(?,?,?,?)', r, req.user.id, body, clock()).lastInsertRowid) });
  });
  api.get('/chats', (req, res) => {
    const my = req.user.id;
    const info = r => ({
      last: db.get(`SELECT m.id, m.body, m.sender, u.name FROM messages m JOIN users u ON u.id=m.sender WHERE m.room=?2 AND ${VISIBLE} ORDER BY m.id DESC LIMIT 1`, my, r) ?? null,
      unread: db.get(`SELECT count(*) n FROM messages m WHERE m.room=?2 AND m.sender<>?1 AND m.id>coalesce((SELECT last FROM reads WHERE user=?1 AND room=?2),0) AND ${VISIBLE}`, my, r).n,
    });
    const friends = db.all(`SELECT u.* FROM friends f JOIN users u ON u.id=CASE WHEN f.a=?1 THEN f.b ELSE f.a END WHERE (f.a=?1 OR f.b=?1) AND f.status='accepted' AND u.status='active'`, my)
      .map(u => ({ room: 'u' + u.id, id: u.id, name: u.name, ...info(dm(my, u.id)) }));
    const groups = db.all('SELECT g.id, g.name FROM members m JOIN groups g ON g.id=m.grp WHERE m.user=?', my)
      .map(g => ({ room: 'g' + g.id, id: g.id, name: g.name, group: true, ...info('g:' + g.id) }));
    res.json({
      requests: db.all("SELECT u.* FROM friends f JOIN users u ON u.id=f.a WHERE f.b=? AND f.status='pending' AND u.status='active'", my).map(person),
      chats: [...friends, ...groups].sort((x, y) => (y.last?.id ?? 0) - (x.last?.id ?? 0)),
      blocked: db.all('SELECT u.id, u.name FROM blocks b JOIN users u ON u.id=b.other WHERE b.user=?', my),
      review: isAdmin(req.user) ? db.get("SELECT (SELECT count(*) FROM users WHERE status='pending')+(SELECT count(*) FROM reports WHERE open=1) n").n : 0,
    });
  });

  // ---- Review team ----
  api.use('/admin', (req, res, next) => { need(isAdmin(req.user), 404, 'Not found.'); next(); });
  api.get('/admin/queue', (req, res) => res.json({
    invites: inviteOnly ? db.all('SELECT code, note, expires FROM invites WHERE used_at IS NULL AND expires>? ORDER BY created_at DESC', clock()) : null,
    people: db.all("SELECT * FROM users WHERE status='pending' ORDER BY id LIMIT 50").map(person),
    reports: db.all('SELECT r.*, u.name reporter_name FROM reports r LEFT JOIN users u ON u.id=r.reporter WHERE open=1 ORDER BY r.id LIMIT 50')
      .map(r => ({ id: r.id, target: r.target, name: r.target_name, by: r.reporter_name ?? 'a former member', reason: r.reason, detail: r.detail, evidence: JSON.parse(r.evidence).map(m => m.body), at: r.at })),
  }));
  api.post('/admin/invites', (req, res) => {
    const note = text(req.body.note, 40), abc = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
    need(inviteOnly, 409, 'Invites are turned off.');
    need(note, 400, 'Say who this invite is for.');
    const code = Array.from({ length: 10 }, () => abc[randomInt(abc.length)]).join('');
    db.run('INSERT INTO invites(code,note,created_at,expires) VALUES(?,?,?,?)', code, note, clock(), clock() + 14 * DAY);
    res.json({ code });
  });
  api.post('/admin/invites/:code/cancel', (req, res) => { db.run('DELETE FROM invites WHERE code=? AND used_at IS NULL', req.params.code); res.json({ ok: true }); });
  api.get('/admin/selfie/:id', (req, res) => {
    const s = db.get('SELECT image FROM selfies WHERE user=?', Number(req.params.id) || 0);
    need(s, 404, 'No selfie.');
    res.type('image/jpeg').send(Buffer.from(s.image));
  });
  api.post('/admin/users/:id/:action', (req, res) => {
    const { action } = req.params, u = db.get('SELECT * FROM users WHERE id=?', Number(req.params.id) || 0);
    need(u, 404, 'That account has gone.');
    need(!isAdmin(u), 400, 'You can’t change a reviewer’s account.');
    if (action === 'ban') db.tx(() => {
      db.run("UPDATE users SET status='banned' WHERE id=?", u.id);
      db.run('INSERT OR IGNORE INTO banned VALUES(?,?)', hmac(u.email), clock());
      db.run('DELETE FROM sessions WHERE user=?', u.id);
      db.run('DELETE FROM selfies WHERE user=?', u.id);
      db.run('UPDATE reports SET open=0 WHERE target=?', u.id);
    });
    else {
      need(action === 'approve' || action === 'retry', 404, 'Not found.');
      need(u.status === 'pending', 409, 'Someone has already reviewed this account.');
      db.tx(() => {
        db.run('UPDATE users SET status=? WHERE id=?', action === 'approve' ? 'active' : 'selfie', u.id);
        db.run('DELETE FROM selfies WHERE user=?', u.id); // selfies are only kept until they are checked
      });
    }
    db.checkpoint();
    res.json({ ok: true });
  });
  api.post('/admin/reports/:id/close', (req, res) => { db.run('UPDATE reports SET open=0 WHERE id=?', Number(req.params.id) || 0); res.json({ ok: true }); });

  api.use(() => { throw new Oops(404, 'Not found.'); });
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    const status = err.status ?? 500;
    if (status >= 500 && !(err instanceof Oops)) console.error(err);
    res.status(status).json({ error: err instanceof Oops ? err.message : status === 413 ? 'That’s too big to send.' : 'Something went wrong. Please try again.' });
  });
  return app;
}
