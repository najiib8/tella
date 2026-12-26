import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createApp } from '../server/app.js';
import { Jobs } from '../server/jobs.js';
import { checkUrl, explain, formatArgs, isPrivateAddress, summarize } from '../server/ytdlp.js';

const ready = ['yt-dlp --version', 'ffmpeg -version'].every((c) => {
  const [cmd, arg] = c.split(' ');
  return spawnSync(cmd, [arg]).status === 0;
});
const real = { skip: ready ? false : 'needs yt-dlp and ffmpeg' };

let tmp, site, siteUrl, server, base, jobs;
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${s.address().port}`)));
const post = (p, body) => fetch(base + p, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

before(async () => {
  tmp = mkdtempSync(path.join(tmpdir(), 'vd-'));
  let clip = Buffer.alloc(0);
  if (ready) {
    const file = path.join(tmp, 'clip.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=d=2:s=320x240', '-f', 'lavfi', '-i', 'sine=d=2',
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', file]);
    clip = readFileSync(file);
  }
  site = createServer((req, res) => {
    if (req.url === '/holiday.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': clip.length });
      return res.end(req.method === 'HEAD' ? undefined : clip);
    }
    if (req.url === '/slow.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': 1e9 });
      return req.method === 'HEAD' ? res.end() : res.write(Buffer.alloc(2e5, clip));
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end('<title>Words</title>No clips here');
  });
  siteUrl = await listen(site);
  jobs = new Jobs({ dir: path.join(tmp, 'downloads') });
  await jobs.init();
  server = createServer(createApp({ jobs, allowPrivate: true }));
  base = await listen(server);
});
after(async () => {
  await jobs.close();
  for (const s of [server, site]) { s.closeAllConnections(); s.close(); }
  rmSync(tmp, { recursive: true, force: true });
});

async function finish(id) {
  for (let i = 0; i < 150; i++) {
    const job = await (await fetch(`${base}/api/jobs/${id}`)).json();
    if (job.status !== 'working') return job;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error('job did not finish');
}
function codecs(buffer) {
  const file = path.join(tmp, 'out');
  writeFileSync(file, buffer);
  return execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name', '-of', 'csv=p=0', file])
    .toString().trim().split('\n').sort();
}

test('finds and downloads a video', real, async () => {
  const url = `${siteUrl}/holiday.mp4`;
  const info = await (await post('/api/info', { url })).json();
  assert.equal(info.title, 'holiday');
  assert.equal(info.hasVideo, true);

  const res = await post('/api/jobs', { url, quality: 'best' });
  assert.equal(res.status, 201);
  const job = await finish((await res.json()).id);
  assert.equal(job.status, 'done', job.error);
  const file = await fetch(`${base}/api/jobs/${job.id}/file`);
  assert.match(file.headers.get('content-disposition'), /^attachment; filename="?holiday\.mp4"?/);
  assert.deepEqual(codecs(Buffer.from(await file.arrayBuffer())), ['aac', 'h264']);

  assert.equal((await fetch(`${base}/api/jobs/${job.id}`, { method: 'DELETE' })).status, 204);
  assert.equal((await fetch(`${base}/api/jobs/${job.id}/file`)).status, 404);
  assert.deepEqual(readdirSync(jobs.dir), []);
});

test('converts to MP3', real, async () => {
  const { id } = await (await post('/api/jobs', { url: `${siteUrl}/holiday.mp4`, quality: 'mp3' })).json();
  const job = await finish(id);
  assert.equal(job.file, 'holiday.mp3', job.error);
  assert.deepEqual(codecs(Buffer.from(await (await fetch(`${base}/api/jobs/${id}/file`)).arrayBuffer())), ['mp3']);
  await jobs.remove(id);
});

test('limits running downloads, and cancelling removes the partial file', real, async () => {
  const start = () => post('/api/jobs', { url: `${siteUrl}/slow.mp4` });
  const [a, b] = await Promise.all([start(), start()]);
  const third = await start();
  assert.equal(third.status, 400);
  assert.match((await third.json()).error, /already running/);
  const partial = () => readdirSync(jobs.dir, { recursive: true }).filter((f) => f.endsWith('.part')).length;
  for (let i = 0; partial() < 2; i++) {
    assert.ok(i < 100, 'downloads did not start');
    await new Promise((r) => setTimeout(r, 100));
  }
  for (const r of [a, b]) {
    await fetch(`${base}/api/jobs/${(await r.json()).id}`, { method: 'DELETE' });
  }
  assert.deepEqual(readdirSync(jobs.dir), []);
});

test('says when a page has no video', real, async () => {
  const res = await post('/api/info', { url: `${siteUrl}/page` });
  assert.equal(res.status, 400);
  assert.equal((await res.json()).error, 'No video was found at that link.');
});

test('refuses bad input', async () => {
  for (const url of ['', 'hello', 'file:///etc/passwd', '--exec=id']) {
    assert.equal((await post('/api/info', { url })).status, 400, url);
  }
  assert.equal((await post('/api/jobs', { url: `${siteUrl}/holiday.mp4`, quality: '--exec' })).status, 400);
  const form = await fetch(`${base}/api/jobs`, { method: 'POST', body: new URLSearchParams({ url: siteUrl }) });
  assert.equal(form.status, 415);
});

test('refuses private addresses', async () => {
  for (const url of ['http://localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://169.254.169.254/latest',
    'http://192.168.1.1/', 'http://[::1]/', 'http://[::ffff:10.0.0.1]/']) {
    await assert.rejects(checkUrl(url), /private or local/, url);
  }
  assert.equal(isPrivateAddress('8.8.8.8'), false);
  assert.equal(await checkUrl('https://8.8.8.8/v'), 'https://8.8.8.8/v');
});

test('asks for the password when one is set', async () => {
  const s = createServer(createApp({ jobs, password: 'a:b' }));
  const url = await listen(s);
  const as = (p) => fetch(url, { headers: { Authorization: `Basic ${Buffer.from(`me:${p}`).toString('base64')}` } });
  assert.equal((await fetch(url)).status, 401);
  assert.equal((await as('wrong')).status, 401);
  assert.equal((await as('a:b')).status, 200);
  assert.equal((await fetch(`${url}/healthz`)).status, 200);
  s.closeAllConnections();
  s.close();
});

test('reads formats and explains errors', () => {
  const info = summarize({ title: 'T', formats: [
    { vcodec: 'none' }, { vcodec: 'avc1', height: 720 }, { vcodec: 'vp9', height: 720 }, { vcodec: 'vp9', height: 1080 },
  ] });
  assert.deepEqual(info.heights, [1080, 720]);
  assert.throws(() => summarize({ is_live: true }), /Live/);
  assert.throws(() => summarize({ _type: 'playlist', entries: [{}, {}] }), /playlist/);
  assert.ok(formatArgs('720').includes('res:720,vcodec:h264,acodec:aac'));
  assert.match(explain('ERROR: [x] 1: This video is DRM protected'), /copy-protected/);
  assert.match(explain('ERROR: [youtube] 1: Sign in to confirm you’re not a bot.'), /thinks this server is a bot/);
  assert.match(explain('ERROR: [x] 1: HTTP Error 429: Too Many Requests'), /too many requests/);
});
