import { createHash, timingSafeEqual } from 'node:crypto';
import path from 'node:path';
import express from 'express';
import { UserError, checkUrl, getInfo } from './ytdlp.js';

const sha = (s) => createHash('sha256').update(s).digest();

export function createApp({ jobs, password = '', allowPrivate = false }) {
  const app = express();
  app.disable('x-powered-by');

  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy':
        "default-src 'self'; img-src 'self' https: http:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
    });
    next();
  });
  app.get('/healthz', (req, res) => res.send('ok'));

  if (password) {
    app.use((req, res, next) => {
      const [scheme, value = ''] = (req.get('authorization') ?? '').split(' ');
      const given = Buffer.from(value, 'base64').toString().split(':').slice(1).join(':');
      if (scheme.toLowerCase() === 'basic' && timingSafeEqual(sha(given), sha(password))) return next();
      res.set('WWW-Authenticate', 'Basic realm="Video downloader", charset="UTF-8"').status(401).send('Password needed');
    });
  }

  app.use(express.static(path.join(import.meta.dirname, '../public')));

  // Browsers can't send JSON to another site without permission, so this blocks
  // other web pages from starting downloads.
  app.use('/api', (req, res, next) => {
    if (req.method === 'POST' && !req.is('application/json')) return res.status(415).json({ error: 'Send JSON.' });
    next();
  }, express.json({ limit: '10kb' }));

  app.post('/api/info', async (req, res) => {
    res.json(await getInfo(await checkUrl(req.body?.url, { allowPrivate })));
  });

  app.post('/api/jobs', async (req, res) => {
    const quality = String(req.body?.quality ?? 'best');
    if (!/^(best|mp3|[1-9]\d{1,3})$/.test(quality)) throw new UserError('Pick a quality from the list.');
    const url = await checkUrl(req.body?.url, { allowPrivate });
    res.status(201).json(view(await jobs.create(url, quality)));
  });

  app.param('id', (req, res, next, id) => {
    req.job = jobs.get(id);
    if (!req.job) return res.status(404).json({ error: 'That download has expired. Start it again.' });
    next();
  });
  app.get('/api/jobs/:id', (req, res) => res.set('Cache-Control', 'no-store').json(view(req.job)));
  app.get('/api/jobs/:id/file', (req, res) => {
    if (req.job.status !== 'done') return res.status(409).json({ error: 'That file isn’t ready.' });
    res.download(req.job.file, req.job.file, { root: req.job.dir, dotfiles: 'allow' });
  });
  app.delete('/api/jobs/:id', async (req, res) => {
    await jobs.remove(req.job.id);
    res.sendStatus(204);
  });

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof UserError) return res.status(400).json({ error: err.message });
    if (err.status >= 400 && err.status < 500) return res.status(err.status).json({ error: 'Bad request.' });
    console.error(err);
    const error = err.code === 'ENOENT' && err.syscall?.startsWith('spawn')
      ? 'The downloader isn’t installed on this server.' : 'Something went wrong. Try again.';
    res.status(500).json({ error });
  });
  return app;
}

const view = ({ id, status, stage, percent, file, error }) => ({ id, status, stage, percent, file, error });
