import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp, ageOn } from '../server/app.js';

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(2000)]);
async function setup(t, more = {}) {
  const mail = {}, time = { now: Date.UTC(2026, 11, 25, 12) }, db = openDb(':memory:');
  const app = createApp({ db, secret: 'test', admins: ['admin@x.test'], clock: () => time.now, sendMail: async (to, code) => { mail[to] = code; }, ...more });
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  t.after(() => { server.close(); server.closeAllConnections(); db.close(); });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const client = () => {
    let cookie = '';
    return async (method, path, body, headers = {}) => {
      const raw = Buffer.isBuffer(body);
      const r = await fetch(base + path, { method, body: raw ? body : body && JSON.stringify(body), headers: { 'x-tella': '1', 'content-type': raw ? 'image/jpeg' : 'application/json', cookie, ...headers } });
      const set = r.headers.get('set-cookie'); if (set) cookie = set.split(';')[0];
      const type = r.headers.get('content-type') ?? '';
      return { status: r.status, body: type.includes('json') ? await r.json() : await r.arrayBuffer() };
    };
  };
  const signIn = async email => {
    const c = client();
    assert.equal((await c('POST', '/auth/request', { email })).status, 200);
    const v = await c('POST', '/auth/verify', { email, code: mail[email] });
    return Object.assign(c, { verify: v });
  };
  const details = { name: 'Ann', area: 'Leeds', dob: '1995-01-01', woman: true };
  const admin = await signIn('admin@x.test');
  await admin('POST', '/me/confirm', { ...details, name: 'Admin' });
  const member = async (name, area = 'Leeds') => {
    const c = await signIn(name.toLowerCase() + '@x.test');
    await c('POST', '/me/confirm', { ...details, name, area });
    await c('POST', '/me/selfie', JPEG);
    c.id = (await c('GET', '/me')).body.me.id;
    assert.equal((await admin('POST', `/admin/users/${c.id}/approve`)).status, 200);
    return c;
  };
  return { db, mail, time, client, signIn, details, admin, member };
}

test('age is worked out from the date of birth', () => {
  const now = new Date('2026-12-25T12:00:00Z');
  assert.equal(ageOn('2008-12-25', now), 18);
  assert.equal(ageOn('2008-12-26', now), 17);
  for (const bad of ['2001-02-30', '2030-01-01', '1800-01-01', 'x', undefined]) assert.equal(ageOn(bad, now), null);
});

test('email codes: wrong, expired, too many tries, used once', async t => {
  const { client, mail, time } = await setup(t), c = client(), email = 'a@x.test';
  assert.equal((await c('POST', '/auth/request', { email: 'nope' })).status, 400);
  await c('POST', '/auth/request', { email });
  const wrong = mail[email] === '000000' ? '111111' : '000000';
  for (let i = 0; i < 5; i++) assert.equal((await c('POST', '/auth/verify', { email, code: wrong })).status, 400);
  assert.equal((await c('POST', '/auth/verify', { email, code: mail[email] })).status, 400, 'locked after 5 tries');
  await c('POST', '/auth/request', { email });
  time.now += 11 * 60_000;
  assert.equal((await c('POST', '/auth/verify', { email, code: mail[email] })).status, 400, 'expired');
  await c('POST', '/auth/request', { email });
  assert.equal((await c('POST', '/auth/verify', { email, code: mail[email] })).status, 200);
  assert.equal((await client()('POST', '/auth/verify', { email, code: mail[email] })).status, 400, 'used once');
  await c('POST', '/auth/request', { email }); await c('POST', '/auth/request', { email });
  assert.equal((await c('POST', '/auth/request', { email })).status, 429);
});

test('nobody gets in without confirming, a selfie and approval', async t => {
  const { client, signIn, details, admin, db } = await setup(t);
  assert.equal((await client()('GET', '/discover')).status, 401);
  const c = await signIn('b@x.test');
  assert.equal((await c('POST', '/me/confirm', { ...details, woman: false })).status, 400);
  assert.equal((await c('POST', '/me/confirm', { ...details, dob: '2010-01-01' })).status, 403);
  assert.equal((await c('POST', '/me/selfie', JPEG)).status, 409);
  assert.equal((await c('POST', '/me/confirm', details)).body.status, 'selfie');
  assert.equal((await c('POST', '/me/selfie', Buffer.alloc(3000))).status, 400);
  assert.equal((await c('POST', '/me/selfie', JPEG)).body.status, 'pending');
  for (const p of ['/discover', '/chats', '/groups', '/admin/queue']) assert.equal((await c('GET', p)).status, 403);
  const { people } = (await admin('GET', '/admin/queue')).body;
  assert.equal(people.length, 1);
  assert.equal((await admin('GET', `/admin/selfie/${people[0].id}`)).status, 200);
  await admin('POST', `/admin/users/${people[0].id}/retry`);
  assert.equal((await c('GET', '/me')).body.me.status, 'selfie');
  await c('POST', '/me/selfie', JPEG);
  await admin('POST', `/admin/users/${people[0].id}/approve`);
  assert.equal((await c('GET', '/discover')).status, 200);
  assert.equal(db.get('SELECT count(*) n FROM selfies').n, 0, 'selfie deleted after review');
  assert.equal((await c('GET', '/admin/queue')).status, 404);
});

test('requests without the app header are refused', async t => {
  const { client } = await setup(t);
  assert.equal((await client()('POST', '/auth/request', { email: 'a@x.test' }, { 'x-tella': '' })).status, 403);
});

test('say hi, accept, chat, unread, and outsiders stay out', async t => {
  const { member } = await setup(t), a = await member('Ann'), b = await member('Bea'), c = await member('Cat', 'York');
  const found = (await a('GET', '/discover')).body;
  assert.equal(found.at(-1).name, 'Cat', 'same area first');
  assert.ok(!('email' in found[0]) && !('dob' in found[0]), 'private details stay private');
  assert.equal((await a('POST', `/rooms/u${b.id}`, { body: 'hey' })).status, 403, 'not friends yet');
  await a('POST', `/people/${b.id}/hi`);
  assert.equal((await a('POST', `/people/${b.id}/accept`)).status, 409, 'cannot accept your own request');
  assert.equal((await b('GET', '/chats')).body.requests[0].name, 'Ann');
  await b('POST', `/people/${a.id}/accept`);
  assert.equal((await a('POST', `/rooms/u${b.id}`, { body: ' hello ' })).status, 200);
  assert.equal((await b('GET', '/chats')).body.chats[0].unread, 1);
  assert.equal((await b('GET', `/rooms/u${a.id}`)).body[0].body, 'hello');
  assert.equal((await b('GET', '/chats')).body.chats[0].unread, 0);
  assert.equal((await c('GET', `/rooms/u${a.id}`)).status, 403);
});

test('blocking ends the chat and hides both people, in groups too', async t => {
  const { member } = await setup(t), a = await member('Ann'), b = await member('Bea');
  const { id } = (await a('POST', '/groups', { name: 'Runners', about: 'Easy 5k', interest: 'Running' })).body;
  assert.equal((await b('GET', `/rooms/g${id}`)).status, 403);
  await b('POST', `/groups/${id}/join`);
  await b('POST', `/rooms/g${id}`, { body: 'hi all' });
  assert.equal((await a('GET', `/rooms/g${id}`)).body.length, 1);
  await a('POST', `/people/${b.id}/hi`); await b('POST', `/people/${a.id}/hi`);
  assert.equal((await a('GET', `/rooms/u${b.id}`)).status, 200, 'both saying hi makes friends');
  await a('POST', `/people/${b.id}/block`);
  assert.equal((await b('POST', `/rooms/u${a.id}`, { body: 'x' })).status, 403);
  assert.equal((await b('POST', `/people/${a.id}/hi`)).status, 404);
  assert.equal((await a('GET', `/rooms/g${id}`)).body.length, 0);
  assert.ok(!(await b('GET', '/discover')).body.some(p => p.name === 'Ann'));
  await b('POST', `/people/${a.id}/unblock`);
  assert.equal((await b('POST', `/people/${a.id}/hi`)).status, 404, 'only the blocker can undo it');
});

test('report, ban, and a banned email cannot return', async t => {
  const { member, admin, client, mail } = await setup(t), a = await member('Ann'), b = await member('Bea');
  await a('POST', `/people/${b.id}/hi`); await b('POST', `/people/${a.id}/accept`);
  await b('POST', `/rooms/u${a.id}`, { body: 'rude thing' });
  assert.equal((await a('POST', `/people/${b.id}/report`, { reason: 'made up' })).status, 400);
  await a('POST', `/people/${b.id}/report`, { reason: 'Fake profile or scam' });
  const { reports } = (await admin('GET', '/admin/queue')).body;
  assert.deepEqual(reports[0].evidence, ['rude thing']);
  await admin('POST', `/admin/users/${b.id}/ban`);
  assert.equal((await b('GET', '/me')).status, 401);
  assert.equal((await admin('GET', '/admin/queue')).body.reports.length, 0);
  const again = client(), email = 'bea@x.test';
  await again('POST', '/auth/request', { email });
  assert.equal((await again('POST', '/auth/verify', { email, code: mail[email] })).status, 403);
});

test('deleting an account removes its data', async t => {
  const { member, db } = await setup(t), a = await member('Ann'), b = await member('Bea');
  await a('POST', `/people/${b.id}/hi`); await b('POST', `/people/${a.id}/accept`);
  await a('POST', `/rooms/u${b.id}`, { body: 'hello' });
  await a('DELETE', '/me');
  assert.equal((await a('GET', '/me')).status, 401);
  assert.equal(db.get("SELECT count(*) n FROM users WHERE email='ann@x.test'").n, 0);
  assert.equal(db.get('SELECT count(*) n FROM messages').n, 0);
  assert.equal((await b('GET', '/chats')).body.chats.length, 0);
});

test('invite-only: a code lets one person in, once, without a selfie', async t => {
  const { signIn, details, admin, time, db } = await setup(t, { inviteOnly: true });
  const make = async note => (await admin('POST', '/admin/invites', { note })).body.code;
  const code = await make('Bea'), b = await signIn('b@x.test'), c = await signIn('c@x.test');
  assert.equal((await b('POST', '/me/confirm', details)).status, 403);
  assert.equal((await b('POST', '/me/confirm', { ...details, invite: 'WRONG' })).status, 403);
  assert.equal((await b('GET', '/discover')).status, 403);
  assert.equal((await b('POST', '/admin/invites', { note: 'me' })).status, 403);
  const typed = ` ${code.slice(0, 5).toLowerCase()}-${code.slice(5)} `;
  const joined = (await b('POST', '/me/confirm', { ...details, invite: typed })).body;
  assert.deepEqual([joined.status, joined.vouched], ['active', 'invite']);
  assert.equal((await b('POST', '/admin/invites', { note: 'me' })).status, 404);
  assert.equal((await c('POST', '/me/confirm', { ...details, invite: code })).status, 403, 'used once');
  await b('DELETE', '/me');
  assert.equal((await c('POST', '/me/confirm', { ...details, invite: code })).status, 403, 'still used after she leaves');
  const cancelled = await make('x'); await admin('POST', `/admin/invites/${cancelled}/cancel`);
  assert.equal((await c('POST', '/me/confirm', { ...details, invite: cancelled })).status, 403);
  const late = await make('Cat'); time.now += 15 * 864e5;
  assert.equal(db.get('SELECT count(*) n FROM invites WHERE used_at IS NULL AND expires>?', time.now).n, 0);
  assert.equal((await c('POST', '/me/confirm', { ...details, invite: late })).status, 403, 'expired');
});

test('daily email cap', async t => {
  const { client } = await setup(t, { mailCap: 2 }), c = client(); // the admin used one
  assert.equal((await c('POST', '/auth/request', { email: 'a@x.test' })).status, 200);
  assert.equal((await c('POST', '/auth/request', { email: 'b@x.test' })).status, 429);
});

test('link previews use the full web address', async t => {
  for (const [publicUrl, want] of [['https://tella.example.com/', 'https://tella.example.com/share.png'], ['"><script>', '/share.png']]) {
    const db = openDb(':memory:'), app = createApp({ db, secret: 'test', sendMail: async () => {}, publicUrl });
    const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    t.after(() => { server.close(); server.closeAllConnections(); db.close(); });
    const root = `http://127.0.0.1:${server.address().port}`, html = await (await fetch(root + '/')).text();
    assert.ok(html.includes(`og:image" content="${want}"`) && !html.includes('%BASE%'));
    assert.equal((await fetch(root + '/share.png')).headers.get('content-type'), 'image/png');
  }
});
