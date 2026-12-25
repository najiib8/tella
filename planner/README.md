# Daywright

A personal calendar that plans your tasks for you. Add a task with a length and a deadline and it finds time around your events. If you don't start something, it moves to the next free time.

Nothing here depends on Tella, the app in the rest of this repository.

## Run it

```bash
cd planner
python3 -m http.server 8080
```

Open http://localhost:8080. Your plan is saved in that browser only. When published as a Claude artifact, it is saved privately to each person's account instead.

Run the tests with `node --test` from this folder.

## Files

- `core.js`: the scheduling rules and the quick-add parser. No screen or storage code.
- `store.js`: saving, in the account or the browser.
- `app.js`, `index.html`, `style.css`: the screen.

## How it schedules

1. Events, running tasks and tasks fixed to a time stay where they are.
2. Other tasks go in order of urgency: ASAP first, then the nearer of the deadline and a date set by priority.
3. Each goes in the first free time inside its hours, split into pieces of up to 2 hours if allowed.
4. If a deadline would be missed, it tries moving that task earlier. Tasks that still can't make it are listed under **Needs attention**.

It plans 6 weeks ahead.

## Not built yet

Google or Outlook calendar sync, booking links, shared projects, tasks that depend on other tasks, repeating tasks, and reminders.
