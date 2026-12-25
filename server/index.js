import nodemailer from 'nodemailer';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { openDb } from './db.js';
import { createApp } from './app.js';

const env = process.env, production = env.NODE_ENV === 'production';
if (production) {
  const mail = env.GMAIL_USER || env.GMAIL_APP_PASSWORD ? ['GMAIL_USER', 'GMAIL_APP_PASSWORD'] : ['SMTP_URL', 'MAIL_FROM'];
  const missing = ['SECRET', 'ADMIN_EMAILS', ...mail].filter(k => !env[k]);
  if (missing.length) { console.error('Set these before starting: ' + missing.join(', ')); process.exit(1); }
  if (env.SECRET.length < 32) { console.error('SECRET must be at least 32 characters.'); process.exit(1); }
}
const path = env.DB_PATH || './data/tella.db';
mkdirSync(dirname(path), { recursive: true });

const gmail = env.GMAIL_USER && { host: 'smtp.gmail.com', port: 465, secure: true, auth: { user: env.GMAIL_USER, pass: (env.GMAIL_APP_PASSWORD || '').replace(/\s/g, '') } };
const mailer = gmail || env.SMTP_URL ? nodemailer.createTransport(gmail || env.SMTP_URL) : null;
const from = env.MAIL_FROM || `Tella <${env.GMAIL_USER}>`;
async function sendMail(to, code) {
  if (!mailer) return console.log(`[no email service set] code for ${to}: ${code}`);
  await mailer.sendMail({ from, to, subject: `${code} is your Tella code`, text: `Your Tella code is ${code}.\n\nIt works for 10 minutes. If you didn’t ask for it, ignore this email.` });
}

const db = openDb(path);
const port = Number(env.PORT) || 3000;
const server = createApp({
  db, sendMail, secret: env.SECRET || 'development-only', secure: production,
  admins: (env.ADMIN_EMAILS || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean),
  inviteOnly: env.INVITE_ONLY === '1', publicUrl: env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || '', mailCap: Number(env.MAIL_DAILY_CAP) || 400,
  trustProxy: Number(env.TRUST_PROXY ?? (production ? 1 : 0)),
}).listen(port, () => console.log(`Tella is running on port ${port}`));
for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => { server.close(() => { db.close(); process.exit(0); }); server.closeIdleConnections(); });
