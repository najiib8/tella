import nodemailer from 'nodemailer';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb } from './db.js';
import { createApp } from './app.js';

const env = process.env, production = env.NODE_ENV === 'production';
if (production) {
  const missing = ['SECRET', 'SMTP_URL', 'MAIL_FROM', 'ADMIN_EMAILS'].filter(k => !env[k]);
  if (missing.length) { console.error('Set these before starting: ' + missing.join(', ')); process.exit(1); }
  if (env.SECRET.length < 32) { console.error('SECRET must be at least 32 characters.'); process.exit(1); }
}
const path = env.DB_PATH || './data/tella.db';
mkdirSync(dirname(path), { recursive: true });

const mailer = env.SMTP_URL ? nodemailer.createTransport(env.SMTP_URL) : null;
async function sendMail(to, code) {
  if (!mailer) return console.log(`[no email service set] code for ${to}: ${code}`);
  await mailer.sendMail({ from: env.MAIL_FROM, to, subject: `${code} is your Tella code`, text: `Your Tella code is ${code}.\n\nIt works for 10 minutes. If you didn’t ask for it, ignore this email.` });
}

const db = openDb(path);
const port = Number(env.PORT) || 3000;
const server = createApp({
  db, sendMail, secret: env.SECRET || 'development-only', secure: production,
  admins: (env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean),
  trustProxy: Number(env.TRUST_PROXY ?? (production ? 1 : 0)),
}).listen(port, () => console.log(`Tella is running on port ${port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => { db.close(); process.exit(0); }); server.closeIdleConnections(); });
