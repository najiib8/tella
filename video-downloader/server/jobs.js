import { randomUUID } from 'node:crypto';
import { mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { UserError, explain, formatArgs, start, stop } from './ytdlp.js';

const num = (s) => (Number.isFinite(Number(s)) ? Number(s) : 0);

export class Jobs {
  #jobs = new Map();

  constructor({ dir, maxActive = 2, maxFileSize = '2G', ttlMs = 60 * 60_000 }) {
    Object.assign(this, { dir, maxActive, maxFileSize, ttlMs });
  }

  async init() {
    // Jobs live in memory, so files left by an earlier run belong to nobody.
    await mkdir(this.dir, { recursive: true });
    for (const name of await readdir(this.dir)) {
      if (/^job-[0-9a-f-]{36}$/.test(name)) await rm(path.join(this.dir, name), { recursive: true, force: true });
    }
  }

  get(id) { return this.#jobs.get(id); }

  async create(url, quality) {
    const active = [...this.#jobs.values()].filter((j) => j.status === 'working').length;
    if (active >= this.maxActive) {
      throw new UserError(`${this.maxActive} downloads are already running. Wait for one to finish.`);
    }
    const id = randomUUID();
    const job = { id, status: 'working', stage: 'Starting', percent: 0, file: null, error: null };
    job.dir = path.join(this.dir, `job-${id}`);
    this.#jobs.set(id, job);
    try {
      await mkdir(job.dir);
      this.#run(job, url, quality);
    } catch (e) {
      this.#jobs.delete(id);
      throw e;
    }
    return job;
  }

  #run(job, url, quality) {
    const child = start([
      ...formatArgs(quality),
      '--match-filters', '!is_live',
      '--max-filesize', this.maxFileSize,
      '--no-mtime', '--newline', '--progress',
      '--progress-template',
      'download:@P %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s',
      '--progress-template', 'postprocess:@F',
      '-P', job.dir, '-o', '%(title).120B.%(ext)s',
      '--', url,
    ]);
    job.child = child;
    let err = '';
    let rest = '';
    child.stdout.setEncoding('utf8').on('data', (d) => {
      const lines = (rest + d).split('\n');
      rest = lines.pop();
      for (const line of lines) {
        if (line.startsWith('@P ')) {
          const [done, total, estimate] = line.slice(3).split(' ').map(num);
          job.stage = 'Downloading';
          job.percent = Math.min(100, Math.round((100 * done) / (total || estimate || Infinity)));
        } else if (line.startsWith('@F')) {
          job.stage = 'Finishing';
          job.percent = 100;
        }
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-20_000); });
    child.on('error', (e) => {
      console.error('Could not start yt-dlp:', e.message);
      this.#fail(job, 'The downloader isn’t installed on this server.');
    });
    child.on('close', async (code) => {
      if (job.status !== 'working') return;
      if (code !== 0) return this.#fail(job, explain(err));
      try {
        const files = (await readdir(job.dir)).filter((f) => !/\.(part|ytdl)$/.test(f));
        if (files.length !== 1) {
          return this.#fail(job, `Nothing was saved. The video may be live, or larger than ${this.maxFileSize}.`);
        }
        Object.assign(job, { status: 'done', stage: 'Ready', percent: 100, file: files[0] });
        this.#expire(job);
      } catch (e) {
        console.error(e);
        this.#fail(job, 'The file could not be saved.');
      }
    });
  }

  #fail(job, error) {
    if (job.status !== 'working') return;
    Object.assign(job, { status: 'failed', stage: 'Failed', error });
    rm(job.dir, { recursive: true, force: true }).catch(console.error);
    this.#expire(job);
  }

  #expire(job) {
    job.timer = setTimeout(() => this.remove(job.id).catch(console.error), this.ttlMs);
    job.timer.unref();
  }

  async remove(id) {
    const job = this.#jobs.get(id);
    if (!job) return;
    this.#jobs.delete(id);
    clearTimeout(job.timer);
    if (job.status === 'working') {
      job.status = 'cancelled';
      if (job.child.pid) {
        const closed = new Promise((r) => job.child.once('close', r));
        stop(job.child);
        await closed;
      }
    }
    await rm(job.dir, { recursive: true, force: true });
  }

  async close() {
    await Promise.all([...this.#jobs.keys()].map((id) => this.remove(id)));
  }
}
