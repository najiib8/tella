# Tella

A women-only app for finding friends to do things with. It runs in a phone or computer browser and can be added to the Home Screen.

## Try it on your computer

You need Node 22.13 or later.

```bash
npm install
ADMIN_EMAILS=you@example.com npm start
```

Open http://localhost:3000. With no email service set up, sign-in codes are printed in the terminal. Accounts in `ADMIN_EMAILS` skip the selfie and get a **Review** tab.

Run the tests with `npm test`.

## How joining works

1. A 6-digit code is emailed. It lasts 10 minutes and allows 5 tries.
2. The person gives their name, date of birth (18 or over) and area, and confirms they are a woman.
3. They send a selfie, which waits for a reviewer.
4. A reviewer approves it, asks for another, or bans the account. The selfie is deleted from the app's database after any of these.

Nobody can see members, groups or chats before step 4.

## Put it online

The `Dockerfile` runs on any host that offers containers **with persistent storage mounted at `/data`** and HTTPS. Run one copy only, because the data is in a single SQLite file. Set the values in `.env.example` in the host's settings; the app won't start in production without the required ones.

Hosting backups can keep copies of the database, including unreviewed selfies, so set a short backup lifetime.

## Before opening it to the public

- Write down who can join, including whether trans women are welcome, so every reviewer decides the same way.
- Get legal advice on women-only membership and on handling selfies, and add a privacy policy and terms.
- Decide who reviews selfies and reports, and how quickly.

## Not built yet

Profile photos, distance-based Nearby, push notifications, app store versions, and removing single messages or groups.
