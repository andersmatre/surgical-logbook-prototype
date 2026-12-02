# Instructions for AI assistants working in this repository

Read `PROJECT.md` first (what this is, the rules, where things are, how to make common changes). This file is the short version of what matters most.

## Before you finish any change
- Run `npm test`. All tests must pass. Add or update tests for what you changed.
- If behaviour, data, API or files changed, update `PROJECT.md` in the same change.
- If you changed an app file (anything the browser loads), release it: bump the version in `config.js`, `package.json`, `CACHE` in `sw.js` **and** the `Version **x.y.z**` line in section 2 of `PROJECT.md`; a new app file must also be added to `sw.js` ASSETS, `server/app.js` STATIC and the `Dockerfile`. `test/files.test.mjs` checks this.

## Rules that must not be broken
- The event log is append-only. Never add "edit entry". Mistakes are `void` events, signatures are `sign` events, a signature an administrator removes is an `unsign` event. The only exception is `deleteUser` (an administrator erasing a whole disabled account on request, GDPR); never use it for single entries.
- The server never trusts the client: owner is stamped by the server and `validateEvent` whitelists fields (a new field must be added there or it is silently dropped). Only the server creates `sign`, `unsign` and `target` events.
- No patient identifiers and no free text, in the UI or in events. Use fixed lists or numbers.
- Never rename, reuse or delete a procedure id or role id.
- Database changes are additive only, inside `initSchema()` in `server/lib.js`, with an upgrade test. Never drop or rename columns.
- No new runtime dependencies in the server and no build step for the app, unless the user explicitly agrees.
- Do not commit `data/`, `*.db`, passwords or tokens.

## Conventions
- Code, comments, UI text and docs are in English. The product owner often writes in Norwegian; answer in the language they use.
- UI is for people with low IT literacy on a tablet: big touch targets, short plain words, no jargon, nothing that needs e-mail.
- A person who logs cases is a **candidate** in everything people read (screens, messages, spreadsheets, docs), never "student". In the code, database and API the same thing is still called `student` (the role id, the `student` field of an entry, `assignments.student`, `/api/sup/students`, `isStudent` …), because ids are never renamed. So "student" in code means candidate; do not write it in new UI text. Careful: `candidate` in the code is the account id (the number) of every account, supervisors and administrators too. See section 2 of `PROJECT.md`.
- Plain JavaScript modules. Content (procedures, roles, hospitals) lives in `config.js`; logic elsewhere.
- Keep changes small and say what you could not test. You cannot test on a real tablet or deploy to a host; do not claim that you did.
