import path from 'node:path';
import { createApp } from './app.js';
import { Jobs } from './jobs.js';

const { PORT = 3000, HOST = '127.0.0.1', APP_PASSWORD = '', MAX_FILE_SIZE = '2G' } = process.env;

if (!['127.0.0.1', 'localhost', '::1'].includes(HOST) && !APP_PASSWORD) {
  console.error('Set APP_PASSWORD before letting other devices connect. Without it anyone could use your server.');
  process.exit(1);
}

const jobs = new Jobs({
  dir: path.resolve(process.env.DOWNLOAD_DIR || path.join(import.meta.dirname, '../downloads')),
  maxFileSize: MAX_FILE_SIZE,
});
await jobs.init();
const server = createApp({ jobs, password: APP_PASSWORD }).listen(PORT, HOST, (err) => {
  if (err) throw err;
  console.log(`Video downloader: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`);
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    server.close();
    await jobs.close();
    process.exit(0);
  });
}
