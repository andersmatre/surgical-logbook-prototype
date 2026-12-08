import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from '../server/app.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addUser, setDisabled, revokeSessions, resetPassword, generatePassword, initSchema, openDb, backupTo, bootstrapAdmin, databaseId, newDatabaseId,
} from '../server/lib.js';

async function start(opts = {}) {
  const s = await createServer({ dbPath: ':memory:', ...opts });
  const port = await s.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const call = async (path, { method = 'POST', body, token, headers = {} } = {}) => {
    const r = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let json = null;
    try { json = await r.json(); } catch { /* not json */ }
    return { status: r.status, body: json, headers: r.headers };
  };
  return { s, base, call };
}

let n = 0;
const entry = (over = {}) => ({
  id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`,
  type: 'entry', ts: new Date().toISOString(), student: 'SOMEONE-ELSE', hospital: 'Masanga Hospital',
  procedure: 'cs', role: 'independent', performed_on: '2026-10-20', entered_on: '2026-10-20',
  schema: 1, ...over,
});

// Logs in; if the account still has its initial password, changes it to `newPw`.
async function ready(t, candidate, initial, newPw) {
  await addUser(t.s.db, candidate, initial);
  const login = await t.call('/api/login', { body: { candidate, password: initial } });
  assert.equal(login.status, 200);
  const ch = await t.call('/api/password', { token: login.body.token, body: { old_password: initial, new_password: newPw } });
  assert.equal(ch.status, 200);
  return login.body.token;
}

test('health, wrong endpoints and unknown candidates', async () => {
  const t = await start();
  try {
    assert.equal((await t.call('/api/health', { method: 'GET' })).status, 200);
    assert.equal((await t.call('/api/nothing', { method: 'GET' })).status, 404);
    const r = await t.call('/api/login', { body: { candidate: 'NOBODY', password: 'whatever1' } });
    assert.equal(r.status, 401);
    assert.equal(r.body.message, 'Wrong number or password.'); // same message as a wrong password
  } finally { await t.s.close(); }
});

test('candidate numbers are case- and space-insensitive; wrong password gives the same generic message', async () => {
  const t = await start();
  try {
    await addUser(t.s.db, 'cc 123/45', 'initial-pw-1');
    const ok = await t.call('/api/login', { body: { candidate: ' cc123/45 ', password: 'initial-pw-1' } });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.candidate, 'CC123/45');
    assert.equal(ok.body.must_change_password, true);
    const bad = await t.call('/api/login', { body: { candidate: 'CC123/45', password: 'nope-nope' } });
    assert.equal(bad.status, 401);
    assert.equal(bad.body.message, 'Wrong number or password.');
  } finally { await t.s.close(); }
});

test('five failed attempts lock the account for ten minutes, then it opens again', async () => {
  let clock = Date.now();
  const t = await start({ now: () => clock });
  try {
    await addUser(t.s.db, 'S001', 'initial-pw-1');
    for (let i = 0; i < 5; i++) {
      assert.equal((await t.call('/api/login', { body: { candidate: 'S001', password: 'wrong-pass' } })).status, 401);
    }
    const locked = await t.call('/api/login', { body: { candidate: 'S001', password: 'initial-pw-1' } });
    assert.equal(locked.status, 429);
    clock += 11 * 60 * 1000;
    assert.equal((await t.call('/api/login', { body: { candidate: 'S001', password: 'initial-pw-1' } })).status, 200);
  } finally { await t.s.close(); }
});

test('initial password must be changed before syncing; password rules are enforced', async () => {
  const t = await start();
  try {
    await addUser(t.s.db, 'S001', 'initial-pw-1');
    const { body: { token } } = await t.call('/api/login', { body: { candidate: 'S001', password: 'initial-pw-1' } });

    const blocked = await t.call('/api/sync', { token, body: { events: [], cursor: 0 } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error, 'password_change_required');

    const wrongOld = await t.call('/api/password', { token, body: { old_password: 'not-it-123', new_password: 'brand-new-pw' } });
    assert.equal(wrongOld.status, 403);
    assert.equal((await t.call('/api/password', { token, body: { old_password: 'initial-pw-1', new_password: 'short' } })).status, 400);
    assert.equal((await t.call('/api/password', { token, body: { old_password: 'initial-pw-1', new_password: 'initial-pw-1' } })).status, 400);

    // a password equal to a (long enough) candidate number is refused, whatever the case
    await addUser(t.s.db, 'CAND-12345', 'initial-pw-9');
    const long = (await t.call('/api/login', { body: { candidate: 'CAND-12345', password: 'initial-pw-9' } })).body.token;
    const same = await t.call('/api/password', { token: long, body: { old_password: 'initial-pw-9', new_password: 'cand-12345' } });
    assert.equal(same.status, 400);
    assert.match(same.body.message, /candidate number/);

    assert.equal((await t.call('/api/password', { token, body: { old_password: 'initial-pw-1', new_password: 'brand-new-pw' } })).status, 200);

    assert.equal((await t.call('/api/sync', { token, body: { events: [], cursor: 0 } })).status, 200);
    assert.equal((await t.call('/api/login', { body: { candidate: 'S001', password: 'initial-pw-1' } })).status, 401);
    const again = await t.call('/api/login', { body: { candidate: 'S001', password: 'brand-new-pw' } });
    assert.equal(again.status, 200);
    assert.equal(again.body.must_change_password, false);
  } finally { await t.s.close(); }
});

test('changing the password logs out the other tablets', async () => {
  const t = await start();
  try {
    const first = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const other = (await t.call('/api/login', { body: { candidate: 'S001', password: 'second-pw-22' } })).body.token;
    assert.equal((await t.call('/api/sync', { token: other, body: { events: [], cursor: 0 } })).status, 200);
    await t.call('/api/password', { token: first, body: { old_password: 'second-pw-22', new_password: 'third-pw-333' } });
    assert.equal((await t.call('/api/sync', { token: other, body: { events: [], cursor: 0 } })).status, 401);
    assert.equal((await t.call('/api/sync', { token: first, body: { events: [], cursor: 0 } })).status, 200);
  } finally { await t.s.close(); }
});

test('sync is idempotent, restores data on a second tablet, and stamps the real owner', async () => {
  const t = await start();
  try {
    const tabletA = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const e1 = entry();
    const e2 = entry({ procedure: 'appendectomy', role: 'supervised' });
    const r1 = await t.call('/api/sync', { token: tabletA, body: { events: [e1, e2], cursor: 0 } });
    assert.deepEqual(r1.body.accepted.sort(), [e1.id, e2.id].sort());
    assert.equal(r1.body.events.length, 2);
    assert.ok(r1.body.cursor > 0);
    const stored = r1.body.events.find((e) => e.id === e1.id);
    assert.equal(stored.student, 'S001'); // client claimed SOMEONE-ELSE

    // resend the same events: no duplicates
    const r2 = await t.call('/api/sync', { token: tabletA, body: { events: [e1, e2], cursor: r1.body.cursor } });
    assert.equal(r2.body.events.length, 0);
    assert.equal(r2.body.cursor, r1.body.cursor);

    // a different tablet logs in and pulls everything from cursor 0
    const tabletB = (await t.call('/api/login', { body: { candidate: 'S001', password: 'second-pw-22' } })).body.token;
    const r3 = await t.call('/api/sync', { token: tabletB, body: { events: [], cursor: 0 } });
    assert.equal(r3.body.events.length, 2);

    // new event on B shows up on A with the cursor
    const e3 = entry({ procedure: 'laparotomy', role: 'observing' });
    await t.call('/api/sync', { token: tabletB, body: { events: [e3], cursor: r3.body.cursor } });
    const r4 = await t.call('/api/sync', { token: tabletA, body: { events: [], cursor: r1.body.cursor } });
    assert.deepEqual(r4.body.events.map((e) => e.id), [e3.id]);
  } finally { await t.s.close(); }
});

test('candidates cannot see each other\'s data', async () => {
  const t = await start();
  try {
    const a = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const b = await ready(t, 'S002', 'initial-pw-2', 'second-pw-33');
    await t.call('/api/sync', { token: a, body: { events: [entry()], cursor: 0 } });
    const seenByB = await t.call('/api/sync', { token: b, body: { events: [], cursor: 0 } });
    assert.equal(seenByB.body.events.length, 0);
    // the same event id from another student is a separate row, not a collision
    const shared = entry();
    assert.equal((await t.call('/api/sync', { token: a, body: { events: [shared], cursor: 0 } })).body.accepted.length, 1);
    assert.equal((await t.call('/api/sync', { token: b, body: { events: [shared], cursor: 0 } })).body.accepted.length, 1);
  } finally { await t.s.close(); }
});

test('invalid events are rejected individually and never stored', async () => {
  const t = await start();
  try {
    const token = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const good = entry();
    const bad = [
      entry({ role: 'god' }), entry({ performed_on: 'yesterday' }), entry({ procedure: 'DROP TABLE' }),
      { id: 'short', type: 'entry' }, entry({ type: 'explode' }), null,
    ];
    const r = await t.call('/api/sync', { token, body: { events: [good, ...bad], cursor: 0 } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.accepted, [good.id]);
    assert.equal(r.body.rejected.length, bad.length);
    assert.equal(r.body.events.length, 1);
    const tooMany = await t.call('/api/sync', { token, body: { events: Array.from({ length: 201 }, () => entry()), cursor: 0 } });
    assert.equal(tooMany.status, 413);
  } finally { await t.s.close(); }
});

test('entries from apps older than 0.13.0 are accepted, but how the app was used is not stored', async () => {
  const t = await start();
  try {
    const token = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const old = entry({ ms_to_log: 4200, online: true });
    const odd = entry({ ms_to_log: -5, online: 'yes' }); // once refused as "bad ms_to_log"; now simply ignored
    const r = await t.call('/api/sync', { token, body: { events: [old, odd], cursor: 0 } });
    assert.deepEqual(r.body.accepted, [old.id, odd.id]);
    for (const e of r.body.events) {
      assert.equal(e.ms_to_log, undefined);
      assert.equal(e.online, undefined);
    }
    const stored = t.s.db.prepare("SELECT payload FROM events WHERE type = 'entry'").all().map((x) => x.payload).join();
    assert.doesNotMatch(stored, /ms_to_log|online/);
  } finally { await t.s.close(); }
});

test('large histories are delivered in pages', async () => {
  const t = await start();
  try {
    const token = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    for (let batch = 0; batch < 6; batch++) {
      const events = Array.from({ length: 100 }, () => entry());
      await t.call('/api/sync', { token, body: { events, cursor: 0 } });
    }
    let cursor = 0;
    let total = 0;
    let pages = 0;
    for (;;) {
      const r = await t.call('/api/sync', { token, body: { events: [], cursor } });
      total += r.body.events.length;
      cursor = r.body.cursor;
      pages += 1;
      if (!r.body.has_more) break;
    }
    assert.equal(total, 600);
    assert.equal(pages, 2);
  } finally { await t.s.close(); }
});

test('disabling an account, revoking sessions and resetting a password cut access', async () => {
  const t = await start();
  try {
    const token = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    assert.equal((await t.call('/api/sync', { token, body: { events: [], cursor: 0 } })).status, 200);

    assert.equal(revokeSessions(t.s.db, 'S001'), 1); // the password change already removed the initial session
    assert.equal((await t.call('/api/sync', { token, body: { events: [], cursor: 0 } })).status, 401);

    const again = (await t.call('/api/login', { body: { candidate: 'S001', password: 'second-pw-22' } })).body.token;
    setDisabled(t.s.db, 'S001', true);
    assert.equal((await t.call('/api/sync', { token: again, body: { events: [], cursor: 0 } })).status, 401);
    assert.equal((await t.call('/api/login', { body: { candidate: 'S001', password: 'second-pw-22' } })).status, 401);
    setDisabled(t.s.db, 'S001', false);

    const pw = generatePassword();
    assert.match(pw, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
    await resetPassword(t.s.db, 'S001', pw);
    const login = await t.call('/api/login', { body: { candidate: 'S001', password: pw } });
    assert.equal(login.body.must_change_password, true);
  } finally { await t.s.close(); }
});

test('CORS only for the allowed origin; static serving only exposes the app files', async () => {
  const t = await start({ allowedOrigin: 'https://andersmatre.github.io', serveStatic: true });
  try {
    const pre = await fetch(`${t.base}/api/login`, { method: 'OPTIONS', headers: { origin: 'https://andersmatre.github.io', 'access-control-request-method': 'POST' } });
    assert.equal(pre.status, 204);
    assert.equal(pre.headers.get('access-control-allow-origin'), 'https://andersmatre.github.io');
    // Chrome's extra question when a public page calls a server on localhost
    const pna = await fetch(`${t.base}/api/login`, { method: 'OPTIONS', headers: { origin: 'https://andersmatre.github.io', 'access-control-request-method': 'POST', 'access-control-request-private-network': 'true' } });
    assert.equal(pna.headers.get('access-control-allow-private-network'), 'true');
    assert.equal(pre.headers.get('access-control-allow-private-network'), null);
    const evil = await fetch(`${t.base}/api/health`, { headers: { origin: 'https://evil.example' } });
    assert.equal(evil.headers.get('access-control-allow-origin'), null);

    assert.equal((await fetch(`${t.base}/`)).status, 200);
    assert.equal((await fetch(`${t.base}/app.js`)).status, 200);
    for (const p of ['/server/lib.js', '/package.json', '/data/logbook.db', '/../package.json', '/.git/config']) {
      assert.equal((await fetch(`${t.base}${p}`)).status, 404, p);
    }
  } finally { await t.s.close(); }
});

// ---- supervisors ------------------------------------------------------------------

// A supervisor account that has chosen its own password; returns its token.
async function supervisorReady(t, id = 'SUP-ANNA', name = 'Dr Anna Kamara') {
  await addUser(t.s.db, id, 'initial-sup-1', { role: 'supervisor', name });
  const login = await t.call('/api/login', { body: { candidate: id, password: 'initial-sup-1' } });
  assert.equal(login.body.role, 'supervisor');
  assert.equal(login.body.name, name);
  const ch = await t.call('/api/password', { token: login.body.token, body: { old_password: 'initial-sup-1', new_password: 'sup-own-secret-1' } });
  assert.equal(ch.status, 200);
  return login.body.token;
}
const sup = (t, token, path, body = {}) => t.call(`/api/sup/${path}`, { token, body });

test('candidates cannot create signatures; a supervisor cannot use the logbook sync', async () => {
  const t = await start();
  try {
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const e1 = entry();
    const forged = { id: '22222222-0000-4000-8000-000000000001', type: 'sign', ts: new Date().toISOString(), target: e1.id, supervisor: 'SUP-ANNA' };
    const r = await t.call('/api/sync', { token: student, body: { events: [e1, forged], cursor: 0 } });
    assert.deepEqual(r.body.accepted, [e1.id]);
    assert.deepEqual(r.body.rejected, [{ id: forged.id, reason: 'sign_not_allowed' }]);
    assert.equal(r.body.events.length, 1);

    const supToken = await supervisorReady(t);
    const s = await t.call('/api/sync', { token: supToken, body: { events: [], cursor: 0 } });
    assert.equal(s.status, 403);
    assert.equal(s.body.error, 'wrong_role');
    // and students cannot use the supervisor routes
    for (const p of ['students', 'candidates', 'assign', 'entries', 'sign', 'targets']) {
      assert.equal((await sup(t, student, p, { candidate: 'S001', ids: [e1.id] })).status, 403, p);
    }
  } finally { await t.s.close(); }
});

test('supervisor: add a candidate, see the entries, sign them; the candidate receives the signature', async () => {
  const t = await start();
  try {
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    await addUser(t.s.db, 'S002', 'initial-pw-2'); // never logged in, still listed
    const supToken = await supervisorReady(t);

    const e1 = entry();
    const e2 = entry({ procedure: 'appendectomy', role: 'supervised' });
    const e3 = entry({ procedure: 'laparotomy', role: 'observing' });
    const voidE3 = { id: '33333333-0000-4000-8000-000000000001', type: 'void', ts: new Date().toISOString(), target: e3.id };
    await t.call('/api/sync', { token: student, body: { events: [e1, e2, e3, voidE3], cursor: 0 } });

    // nothing is visible before the student is added
    assert.deepEqual((await sup(t, supToken, 'students')).body.students, []);
    assert.equal((await sup(t, supToken, 'entries', { candidate: 'S001' })).status, 403);

    const list = (await sup(t, supToken, 'candidates')).body.candidates;
    assert.deepEqual(list.map(({ last_received, ...c }) => c), [
      { candidate: 'S001', name: null, mine: false, entries: 2, last_logged: '2026-10-20' },
      { candidate: 'S002', name: null, mine: false, entries: 0, last_logged: null }]);
    assert.ok(list[0].last_received, 'when the tablet last sent something, like My candidates');
    assert.equal(list[1].last_received, null, 'never');
    assert.equal((await sup(t, supToken, 'assign', { candidate: ' s001 ' })).status, 200);
    assert.equal((await sup(t, supToken, 'assign', { candidate: 'S001' })).status, 200); // adding twice is harmless
    assert.equal((await sup(t, supToken, 'assign', { candidate: 'NOBODY' })).status, 404);
    assert.equal((await sup(t, supToken, 'assign', { candidate: 'SUP-ANNA' })).status, 404); // only students can be added

    const students = (await sup(t, supToken, 'students')).body.students;
    assert.equal(students.length, 1);
    assert.equal(students[0].candidate, 'S001');
    assert.equal(students[0].entries, 2, 'the deleted entry is not counted');
    assert.equal(students[0].unsigned, 2);
    assert.equal(students[0].last_logged, '2026-10-20', 'the newest day a case was logged on the tablet');
    // when the student's tablet last sent something: the supervisor's own signatures and targets do not count
    t.s.db.prepare("UPDATE events SET received_at = '2026-10-21T08:00:00.000Z' WHERE owner = 'S001'").run();

    // the supervisor sees what is needed to judge an entry, nothing else
    const view = (await sup(t, supToken, 'entries', { candidate: 'S001', cursor: 0 })).body;
    assert.equal(view.events.length, 4);
    const seen = view.events.find((e) => e.id === e1.id);
    assert.equal(seen.procedure, 'cs');
    assert.equal(seen.ms_to_log, undefined);
    assert.equal(seen.online, undefined);

    // sign: e1 and e2 work; e3 was deleted; an unknown id is skipped; signing twice is skipped
    const r = await sup(t, supToken, 'sign', { candidate: 'S001', ids: [e1.id, e2.id, e3.id, 'does-not-exist-1', e1.id] });
    assert.equal(r.status, 200);
    assert.equal(r.body.signed, 2);
    assert.deepEqual(r.body.skipped.map((x) => x.reason).sort(), ['deleted by the candidate', 'not found']);
    const again = await sup(t, supToken, 'sign', { candidate: 'S001', ids: [e1.id] });
    assert.equal(again.body.signed, 0);
    assert.equal(again.body.skipped[0].reason, 'already signed');
    assert.equal((await sup(t, supToken, 'students')).body.students[0].unsigned, 0);
    assert.equal((await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 5 } })).status, 200);
    assert.equal((await sup(t, supToken, 'students')).body.students[0].last_received, '2026-10-21T08:00:00.000Z', 'signing and targets are not the candidate sending');
    assert.equal((await sup(t, supToken, 'candidates')).body.candidates[0].last_received, '2026-10-21T08:00:00.000Z');

    // the student gets the signatures with the normal sync, including who signed
    const pulled = await t.call('/api/sync', { token: student, body: { events: [], cursor: 0 } });
    const signs = pulled.body.events.filter((e) => e.type === 'sign');
    assert.equal(signs.length, 2);
    assert.deepEqual(signs.map((s) => s.target).sort(), [e1.id, e2.id].sort());
    assert.equal(signs[0].supervisor, 'SUP-ANNA');
    assert.equal(signs[0].supervisor_name, 'Dr Anna Kamara');
    assert.equal(pulled.body.supervisors.length, 1);
    assert.equal(pulled.body.supervisors[0].name, 'Dr Anna Kamara');
  } finally { await t.s.close(); }
});

test('targets: only an assigned supervisor sets them, the server checks them, and the candidate receives them', async () => {
  const t = await start();
  try {
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const supToken = await supervisorReady(t);
    const other = await supervisorReady(t, 'SUP-BEN', 'Dr Ben Sesay');

    // only for one's own students
    assert.equal((await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 30 } })).status, 403);
    await sup(t, supToken, 'assign', { candidate: 'S001' });

    // checked: a known procedure that is offered, a whole number from 0 to 500; one bad value refuses everything
    for (const targets of [{ nonsense: 3 }, { cs: -1 }, { cs: 501 }, { cs: 2.5 }, { cs: '30' }, { other: 3 }, {}, [], null]) {
      const r = await sup(t, supToken, 'targets', { candidate: 'S001', targets });
      assert.equal(r.status, 400, JSON.stringify(targets));
      assert.equal(r.body.error, 'bad_targets');
    }
    assert.equal((await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 30, nonsense: 1 } })).status, 400);
    const none = (s) => t.s.db.prepare("SELECT COUNT(*) AS n FROM events WHERE owner = 'S001' AND type = 'target'").get().n;
    assert.equal(none(), 0, 'nothing stored from a refused request');

    // set two, then change one and remove the other; only what changes is stored
    let r = await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 30, appendectomy: 10, hydrocele: 0 } });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.changed.sort(), ['appendectomy', 'cs'], 'setting no target where there was none changes nothing');
    r = await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 30, appendectomy: 0 } });
    assert.deepEqual(r.body.changed, ['appendectomy']);
    assert.equal(none(), 3);

    // the student gets them with the normal sync, made by the server, with who set them
    const pulled = (await t.call('/api/sync', { token: student, body: { events: [], cursor: 0 } })).body.events.filter((e) => e.type === 'target');
    assert.deepEqual(pulled.map((e) => [e.procedure, e.count]), [['cs', 30], ['appendectomy', 10], ['appendectomy', 0]]);
    assert.equal(pulled[0].supervisor, 'SUP-ANNA');
    assert.equal(pulled[0].supervisor_name, 'Dr Anna Kamara');
    // and the supervisor sees them too, with the entries
    const seen = (await sup(t, supToken, 'entries', { candidate: 'S001', cursor: 0 })).body.events.filter((e) => e.type === 'target');
    assert.equal(seen.length, 3);

    // a student cannot make a target
    const forged = { id: '44444444-0000-4000-8000-000000000001', type: 'target', ts: new Date().toISOString(), procedure: 'cs', count: 1 };
    const f = await t.call('/api/sync', { token: student, body: { events: [forged], cursor: 0 } });
    assert.deepEqual(f.body.rejected, [{ id: forged.id, reason: 'target_not_allowed' }]);
    assert.equal(none(), 3);
    // nor a supervisor who is not assigned, and the action is in the administrators' log
    assert.equal((await sup(t, other, 'targets', { candidate: 'S001', targets: { cs: 1 } })).status, 403);
    const log = t.s.db.prepare("SELECT actor, target, detail FROM audit WHERE action = 'set_targets'").all().map((x) => ({ ...x }));
    assert.deepEqual(log, [{ actor: 'SUP-ANNA', target: 'S001', detail: '2' }, { actor: 'SUP-ANNA', target: 'S001', detail: '1' }]);
  } finally { await t.s.close(); }
});

test('standard targets: only an administrator sets them, every candidate gets them, and a supervisor can change them for one candidate', async () => {
  const t = await start();
  try {
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const supToken = await supervisorReady(t);
    const admin = await adminReady(t);
    await sup(t, supToken, 'assign', { candidate: 'S001' });
    const sync = async () => (await t.call('/api/sync', { token: student, body: { events: [], cursor: 0 } })).body;
    assert.deepEqual((await sync()).standard_targets, {}, 'none at first');

    // only administrators, checked like a supervisor's targets (all or nothing)
    assert.equal((await t.call('/api/admin/set_standard_targets', { token: supToken, body: { targets: { cs: 3 } } })).status, 403);
    assert.equal((await t.call('/api/admin/set_standard_targets', { token: student, body: { targets: { cs: 3 } } })).status, 403);
    for (const targets of [{ nonsense: 3 }, { cs: -1 }, { cs: 501 }, { cs: 2.5 }, { cs: '30' }, {}, [], null, { cs: 3, nonsense: 1 }]) {
      const r = await adm(t, admin, 'set_standard_targets', { targets });
      assert.equal(r.status, 400, JSON.stringify(targets));
      assert.equal(r.body.error, 'bad_targets');
    }
    let r = await adm(t, admin, 'set_standard_targets', { targets: { cs: 20, appendectomy: 10, hydrocele: 0 } });
    assert.deepEqual(r.body.changed.sort(), ['appendectomy', 'cs'], 'only what changes is stored');
    assert.deepEqual((await adm(t, admin, 'standard_targets')).body.targets, { cs: 20, appendectomy: 10 });
    assert.equal((await t.call('/api/admin/standard_targets', { token: supToken })).status, 403);

    // the student gets them with every sync (not as events), and the supervisor with the student's entries
    const s = await sync();
    assert.deepEqual(s.standard_targets, { cs: 20, appendectomy: 10 });
    assert.equal(s.events.filter((e) => e.type === 'target').length, 0);
    assert.deepEqual((await sup(t, supToken, 'entries', { candidate: 'S001', cursor: 0 })).body.standard_targets, { cs: 20, appendectomy: 10 });
    assert.deepEqual((await adm(t, admin, 'entries', { candidate: 'S001', cursor: 0 })).body.standard_targets, { cs: 20, appendectomy: 10 });

    // the supervisor sends the targets the student should have: the standard number changes nothing, another number
    // is the student's own, 0 is no target for this student
    r = await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 20, appendectomy: 0, hydrocele: 4 } });
    assert.deepEqual(r.body.changed.sort(), ['appendectomy', 'hydrocele']);
    const own = async () => (await sync()).events.filter((e) => e.type === 'target').map((e) => [e.procedure, e.count, !!e.none]);
    assert.deepEqual(await own(), [['appendectomy', 0, true], ['hydrocele', 4, false]]);
    // a later change of the standard reaches the student where the supervisor did not change it
    await adm(t, admin, 'set_standard_targets', { targets: { cs: 25, appendectomy: 12 } });
    const { currentTargets } = await import('../server/lib.js');
    assert.deepEqual(currentTargets(t.s.db, 'S001'), { cs: 25, hydrocele: 4 }, 'appendectomy stays without a target for this candidate');
    // typing the standard number again goes back to the standard (count 0, not none)
    r = await sup(t, supToken, 'targets', { candidate: 'S001', targets: { appendectomy: 12 } });
    assert.deepEqual(r.body.changed, ['appendectomy']);
    assert.deepEqual((await own()).at(-1), ['appendectomy', 0, false]);
    await adm(t, admin, 'set_standard_targets', { targets: { appendectomy: 15 } });
    assert.deepEqual(currentTargets(t.s.db, 'S001'), { cs: 25, appendectomy: 15, hydrocele: 4 }, 'follows the standard again');

    // in the administrators' log
    const log = t.s.db.prepare("SELECT actor, target, detail FROM audit WHERE action = 'set_standard_targets'").all().map((x) => ({ ...x }));
    assert.deepEqual(log, [{ actor: 'ADMIN-ONE', target: null, detail: '2' }, { actor: 'ADMIN-ONE', target: null, detail: '2' }, { actor: 'ADMIN-ONE', target: null, detail: '1' }]);
  } finally { await t.s.close(); }
});

test('a signed entry can no longer be deleted by the candidate', async () => {
  const t = await start();
  try {
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const supToken = await supervisorReady(t);
    const e1 = entry();
    await t.call('/api/sync', { token: student, body: { events: [e1], cursor: 0 } });
    await sup(t, supToken, 'assign', { candidate: 'S001' });
    await sup(t, supToken, 'sign', { candidate: 'S001', ids: [e1.id] });

    const voidIt = { id: '44444444-0000-4000-8000-000000000001', type: 'void', ts: new Date().toISOString(), target: e1.id };
    const r = await t.call('/api/sync', { token: student, body: { events: [voidIt], cursor: 0 } });
    assert.deepEqual(r.body.rejected, [{ id: voidIt.id, reason: 'signed_locked' }]);
    assert.equal(r.body.events.filter((e) => e.type === 'void').length, 0);
  } finally { await t.s.close(); }
});

test('an administrator can remove a signature: an unsign event, the case can be signed or deleted again', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const supToken = await supervisorReady(t);
    const e1 = entry();
    await t.call('/api/sync', { token: student, body: { events: [e1], cursor: 0 } });
    await sup(t, supToken, 'assign', { candidate: 'S001' });
    await sup(t, supToken, 'sign', { candidate: 'S001', ids: [e1.id] });
    const unsigned = async () => (await sup(t, supToken, 'students')).body.students[0].unsigned;
    assert.equal(await unsigned(), 0);

    // only an administrator: not the candidate's sync, not a supervisor
    const forged = { id: '55555555-0000-4000-8000-000000000001', type: 'unsign', ts: new Date().toISOString(), target: e1.id };
    assert.deepEqual((await t.call('/api/sync', { token: student, body: { events: [forged], cursor: 0 } })).body.rejected, [{ id: forged.id, reason: 'unsign_not_allowed' }]);
    assert.equal((await adm(t, supToken, 'unsign', { candidate: 'S001', id: e1.id })).status, 403);
    assert.equal((await adm(t, admin, 'unsign', { candidate: 'SUP-ANNA', id: e1.id })).status, 400, 'only candidates have cases');

    assert.equal((await adm(t, admin, 'unsign', { candidate: 'S001', id: e1.id })).status, 200);
    const again = await adm(t, admin, 'unsign', { candidate: 'S001', id: e1.id });
    assert.equal(again.status, 404, 'nothing left to remove');
    assert.equal(again.body.error, 'not_signed');
    assert.equal(await unsigned(), 1, 'back on To sign');

    // nothing was deleted: the sign event stays, an unsign event points at it, and the candidate's tablet gets it
    const pulled = (await t.call('/api/sync', { token: student, body: { events: [], cursor: 0 } })).body.events;
    const sign = pulled.find((e) => e.type === 'sign');
    const un = pulled.find((e) => e.type === 'unsign');
    assert.ok(sign && un);
    assert.equal(un.target, sign.id);
    assert.equal(un.entry, e1.id);
    assert.equal(un.admin, 'ADMIN-ONE');
    const log = (await adm(t, admin, 'audit')).body.log;
    assert.ok(log.some((l) => l.actor === 'ADMIN-ONE' && l.action === 'unsign' && l.target === 'S001' && l.detail === 'SUP-ANNA'), 'in Recent changes');
    const csv = (await raw(t, admin, 'export', { kind: 'entries' })).buf.toString();
    assert.doesNotMatch(csv.split('\n')[1], /SUP-ANNA/, 'the spreadsheet: not signed');

    // a supervisor can sign it again, and then the candidate cannot delete it
    assert.equal((await sup(t, supToken, 'sign', { candidate: 'S001', ids: [e1.id] })).body.signed, 1);
    assert.equal(await unsigned(), 0);
    const voidIt = { id: '44444444-0000-4000-8000-000000000002', type: 'void', ts: new Date().toISOString(), target: e1.id };
    assert.deepEqual((await t.call('/api/sync', { token: student, body: { events: [voidIt], cursor: 0 } })).body.rejected, [{ id: voidIt.id, reason: 'signed_locked' }]);
    // removed once more, the candidate can delete it
    assert.equal((await adm(t, admin, 'unsign', { candidate: 'S001', id: e1.id })).status, 200);
    assert.deepEqual((await t.call('/api/sync', { token: student, body: { events: [voidIt], cursor: 0 } })).body.accepted, [voidIt.id]);
  } finally { await t.s.close(); }
});

test('supervisors only reach their own candidates; removing a candidate ends the access', async () => {
  const t = await start();
  try {
    const s1 = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const s2 = await ready(t, 'S002', 'initial-pw-2', 'second-pw-33');
    const anna = await supervisorReady(t, 'SUP-ANNA', 'Dr Anna');
    const ben = await supervisorReady(t, 'SUP-BEN', 'Dr Ben');
    const a1 = entry();
    const a2 = entry();
    await t.call('/api/sync', { token: s1, body: { events: [a1], cursor: 0 } });
    await t.call('/api/sync', { token: s2, body: { events: [a2], cursor: 0 } });
    await sup(t, anna, 'assign', { candidate: 'S001' });
    await sup(t, ben, 'assign', { candidate: 'S002' });

    // Anna cannot read or sign Ben's student, even with a valid entry id
    assert.equal((await sup(t, anna, 'entries', { candidate: 'S002' })).status, 403);
    assert.equal((await sup(t, anna, 'sign', { candidate: 'S002', ids: [a2.id] })).status, 403);
    assert.equal((await sup(t, anna, 'sign', { candidate: 'S001', ids: [a2.id] })).body.signed, 0, 'an id that belongs to another candidate is not found');

    // two supervisors can share one student; the student sees both
    await sup(t, anna, 'assign', { candidate: 'S002' });
    assert.equal((await t.call('/api/sync', { token: s2, body: { events: [], cursor: 0 } })).body.supervisors.length, 2);

    // removing the assignment ends access straight away
    await sup(t, anna, 'unassign', { candidate: 'S001' });
    assert.equal((await sup(t, anna, 'entries', { candidate: 'S001' })).status, 403);
    assert.equal((await t.call('/api/sync', { token: s1, body: { events: [], cursor: 0 } })).body.supervisors.length, 0);

    // a disabled supervisor is logged out and no longer listed for the student
    setDisabled(t.s.db, 'SUP-BEN', true);
    assert.equal((await sup(t, ben, 'students')).status, 401);
    assert.equal((await t.call('/api/sync', { token: s2, body: { events: [], cursor: 0 } })).body.supervisors.length, 1);
  } finally { await t.s.close(); }
});

test('a supervisor must choose their own password before using the supervisor routes', async () => {
  const t = await start();
  try {
    await addUser(t.s.db, 'SUP-ANNA', 'initial-sup-1', { role: 'supervisor', name: 'Dr Anna' });
    const { body: { token } } = await t.call('/api/login', { body: { candidate: 'SUP-ANNA', password: 'initial-sup-1' } });
    const r = await sup(t, token, 'students');
    assert.equal(r.status, 403);
    assert.equal(r.body.error, 'password_change_required');
  } finally { await t.s.close(); }
});

test('a database made by v0.2 is upgraded in place and keeps its data', async () => {
  const old = new DatabaseSync(':memory:');
  old.exec(`
    CREATE TABLE users (candidate TEXT PRIMARY KEY, pw_hash TEXT NOT NULL, must_change INTEGER NOT NULL DEFAULT 1,
      disabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, last_login_at TEXT);
    CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, candidate TEXT NOT NULL REFERENCES users(candidate), created_at TEXT NOT NULL, last_seen TEXT NOT NULL);
    CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, owner TEXT NOT NULL REFERENCES users(candidate), id TEXT NOT NULL,
      payload TEXT NOT NULL, received_at TEXT NOT NULL, UNIQUE (owner, id));
    INSERT INTO users VALUES ('S001', 'x', 0, 0, '2026-09-01T00:00:00Z', NULL);
    INSERT INTO events (owner, id, payload, received_at) VALUES ('S001', 'aaaaaaaa-0000', '{"id":"aaaaaaaa-0000","type":"entry"}', '2026-09-01T00:00:00Z');
    INSERT INTO events (owner, id, payload, received_at) VALUES ('S001', 'bbbbbbbb-0000', '{"id":"bbbbbbbb-0000","type":"void","target":"aaaaaaaa-0000"}', '2026-09-01T00:00:00Z');
  `);
  initSchema(old);
  initSchema(old); // running it again changes nothing
  assert.equal(old.prepare("SELECT role FROM users WHERE candidate = 'S001'").get().role, 'student');
  assert.deepEqual(old.prepare('SELECT type, target FROM events ORDER BY seq').all().map((r) => ({ ...r })),
    [{ type: 'entry', target: null }, { type: 'void', target: 'aaaaaaaa-0000' }]);
  assert.ok(old.prepare("SELECT name FROM sqlite_master WHERE name = 'assignments'").get());
  assert.ok(old.prepare("SELECT name FROM sqlite_master WHERE name = 'standard_targets'").get(), 'and the table of standard targets (0.18.0)');
  assert.match(databaseId(old), /^[0-9a-f-]{36}$/, 'an older database gets a database id');
  const id = databaseId(old);
  initSchema(old);
  assert.equal(databaseId(old), id, 'made once, kept at every start');
  assert.match(old.prepare("SELECT value FROM settings WHERE key = 'pseudonym_key'").get().value, /^[0-9a-f]{64}$/, 'and the key for the anonymous spreadsheets');
});

test('every sync says which copy of the data it is; a backup copy and mark-restored get a new one', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logbook-dbid-'));
  const t = await start();
  try {
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const a = await t.call('/api/sync', { token: student, body: { events: [entry()], cursor: 0 } });
    const b = await t.call('/api/sync', { token: student, body: { events: [], cursor: 0 } });
    assert.match(a.body.db_id, /^[0-9a-f-]{36}$/);
    assert.equal(b.body.db_id, a.body.db_id, 'the same while the data is the same');
    const live = databaseId(t.s.db);
    assert.equal(a.body.db_id, live);

    // a backup gets an id of its own, so a server started from it after a restore is told apart; the live one keeps its id
    const file = path.join(dir, 'copy.db');
    backupTo(t.s.db, file);
    assert.equal(databaseId(t.s.db), live);
    const copy = openDb(file);
    assert.notEqual(databaseId(copy), live);
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM events').get().n, 1, 'the data itself is the same');
    copy.close();
    const r = await createServer({ dbPath: file });
    const port = await r.listen(0, '127.0.0.1');
    try {
      const restored = await (await fetch(`http://127.0.0.1:${port}/api/sync`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${student}` }, body: JSON.stringify({ events: [], cursor: 0 }),
      })).json();
      assert.equal(restored.events.length, 1, 'the restored server has the data and the session');
      assert.notEqual(restored.db_id, live, 'and tells the tablet it is another copy');
    } finally { await r.close(); }

    // after restoring a disk snapshot (the same id as before): admin.js mark-restored
    const before = databaseId(t.s.db);
    newDatabaseId(t.s.db);
    assert.notEqual(databaseId(t.s.db), before);
    assert.notEqual((await t.call('/api/sync', { token: student, body: { events: [], cursor: 0 } })).body.db_id, before);
  } finally { await t.s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('admin backup writes a complete, readable copy and refuses to overwrite', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logbook-backup-'));
  const t = await start();
  try {
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    await t.call('/api/sync', { token: student, body: { events: [entry(), entry()], cursor: 0 } });
    const file = path.join(dir, 'copy.db');
    backupTo(t.s.db, file);
    const copy = openDb(file);
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM events').get().n, 2);
    copy.close();
    assert.throws(() => backupTo(t.s.db, file), /already exists/);
  } finally { await t.s.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- administrators -----------------------------------------------------------------

async function adminReady(t, id = 'ADMIN-ONE') {
  await addUser(t.s.db, id, 'initial-adm-1', { role: 'admin', name: 'Admin One' });
  const login = await t.call('/api/login', { body: { candidate: id, password: 'initial-adm-1' } });
  assert.equal(login.body.role, 'admin');
  await t.call('/api/password', { token: login.body.token, body: { old_password: 'initial-adm-1', new_password: 'adm-own-secret-1' } });
  return login.body.token;
}
const adm = (t, token, path, body = {}) => t.call(`/api/admin/${path}`, { token, body });

test('administrator routes are closed to candidates and supervisors, and administrators have no logbook', async () => {
  const t = await start();
  try {
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const supToken = await supervisorReady(t);
    const admin = await adminReady(t);
    for (const token of [student, supToken]) {
      for (const p of ['users', 'stats', 'audit', 'create', 'reset', 'assign', 'entries']) {
        assert.equal((await adm(t, token, p, { role: 'student', id: 'X1' })).status, 403, p);
      }
    }
    assert.equal((await adm(t, null, 'users')).status, 401);
    assert.equal((await t.call('/api/sync', { token: admin, body: { events: [], cursor: 0 } })).status, 403);
    assert.equal((await sup(t, admin, 'students')).status, 403, 'an administrator cannot sign or add candidates as a supervisor');
    // an administrator must choose their own password first
    await addUser(t.s.db, 'ADMIN-TWO', 'initial-adm-2', { role: 'admin' });
    const fresh = (await t.call('/api/login', { body: { candidate: 'ADMIN-TWO', password: 'initial-adm-2' } })).body.token;
    assert.equal((await adm(t, fresh, 'users')).body.error, 'password_change_required');
  } finally { await t.s.close(); }
});

test('administrator creates accounts; the initial password is shown once and must be changed', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const one = await adm(t, admin, 'create', { role: 'student', id: ' cc 1234 ' });
    assert.equal(one.status, 200);
    assert.equal(one.body.id, 'CC1234');
    assert.match(one.body.password, /^[a-z2-9]{5}-[a-z2-9]{5}$/);
    const login = await t.call('/api/login', { body: { candidate: 'CC1234', password: one.body.password } });
    assert.equal(login.body.must_change_password, true);

    const sp = await adm(t, admin, 'create', { role: 'supervisor', id: 'SUP-ANNA', name: '  Dr  Anna Kamara ' });
    assert.equal(sp.status, 200);
    const spLogin = await t.call('/api/login', { body: { candidate: 'SUP-ANNA', password: sp.body.password } });
    assert.equal(spLogin.body.role, 'supervisor');
    assert.equal(spLogin.body.name, 'Dr Anna Kamara');

    assert.equal((await adm(t, admin, 'create', { role: 'student', id: 'CC1234' })).status, 409);
    assert.equal((await adm(t, admin, 'create', { role: 'student', id: '!' })).status, 400);
    assert.equal((await adm(t, admin, 'create', { role: 'owner', id: 'X123' })).status, 400);

    const many = await adm(t, admin, 'create_many', { ids: ['cc2001', 'CC2002', 'cc 2001', 'CC1234', 'bad id!', '', 'CC2003'] });
    assert.deepEqual(many.body.created.map((c) => c.id), ['CC2001', 'CC2002', 'CC2003']);
    assert.deepEqual(many.body.skipped.map((c) => c.reason).sort(), ['already exists', 'not a valid id']);
    assert.equal(new Set(many.body.created.map((c) => c.password)).size, 3, 'each account gets its own password');
    assert.equal((await adm(t, admin, 'create_many', { ids: [] })).status, 400);
    assert.equal((await adm(t, admin, 'create_many', { ids: Array.from({ length: 101 }, (_, i) => `ZZ${i}`) })).status, 413);

    const users = (await adm(t, admin, 'users')).body.users;
    assert.deepEqual(users.map((u) => u.id), ['ADMIN-ONE', 'SUP-ANNA', 'CC1234', 'CC2001', 'CC2002', 'CC2003']);
    assert.equal(users.find((u) => u.id === 'ADMIN-ONE').password_set, true);
    assert.equal(users.find((u) => u.id === 'CC1234').password_set, false);
  } finally { await t.s.close(); }
});

test('administrator can reset, disable, enable and log out accounts, but not harm their own', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');

    const rst = await adm(t, admin, 'reset', { id: 's001' });
    assert.equal(rst.status, 200);
    assert.equal((await t.call('/api/sync', { token: student, body: { events: [], cursor: 0 } })).status, 401, 'reset logs the candidate out everywhere');
    const again = await t.call('/api/login', { body: { candidate: 'S001', password: rst.body.password } });
    assert.equal(again.body.must_change_password, true);

    assert.equal((await adm(t, admin, 'disable', { id: 'S001' })).status, 200);
    assert.equal((await t.call('/api/login', { body: { candidate: 'S001', password: rst.body.password } })).status, 401);
    assert.equal((await adm(t, admin, 'enable', { id: 'S001' })).status, 200);
    assert.equal((await t.call('/api/login', { body: { candidate: 'S001', password: rst.body.password } })).status, 200);
    assert.equal((await adm(t, admin, 'revoke', { id: 'S001' })).body.sessions >= 1, true);

    assert.equal((await adm(t, admin, 'reset', { id: 'ADMIN-ONE' })).body.error, 'not_yourself');
    assert.equal((await adm(t, admin, 'disable', { id: 'ADMIN-ONE' })).body.error, 'not_yourself');
    assert.equal((await adm(t, admin, 'reset', { id: 'NOBODY' })).status, 404);
    assert.equal((await adm(t, admin, 'users')).status, 200, 'the administrator is still logged in');
  } finally { await t.s.close(); }
});

test('administrator can erase an account and its data for good, only after disabling it, never their own', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const s1 = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const s2 = await ready(t, 'S002', 'initial-pw-2', 'second-pw-33');
    const supToken = await supervisorReady(t);
    const [a, b] = [entry(), entry()];
    await t.call('/api/sync', { token: s1, body: { events: [a], cursor: 0 } });
    await t.call('/api/sync', { token: s2, body: { events: [b], cursor: 0 } });
    for (const [c, id] of [['S001', a.id], ['S002', b.id]]) {
      await sup(t, supToken, 'assign', { candidate: c });
      assert.equal((await sup(t, supToken, 'sign', { candidate: c, ids: [id] })).body.signed, 1);
    }
    const count = (sql, ...p) => t.s.db.prepare(sql).get(...p).n;

    assert.equal((await adm(t, admin, 'delete', { id: 'S001' })).body.error, 'disable_first', 'an active account cannot be deleted');
    assert.equal((await adm(t, admin, 'delete', { id: 'ADMIN-ONE' })).body.error, 'not_yourself');
    assert.equal((await adm(t, admin, 'delete', { id: 'NOBODY' })).status, 404);

    // a student: the account, the entries, the signatures on them, sessions and supervisor links all go
    await adm(t, admin, 'disable', { id: 'S001' });
    const del = await adm(t, admin, 'delete', { id: 's001' });
    assert.equal(del.status, 200);
    assert.equal(del.body.events, 2, 'the entry and its signature');
    assert.equal(count('SELECT COUNT(*) AS n FROM users WHERE candidate = ?', 'S001'), 0);
    assert.equal(count('SELECT COUNT(*) AS n FROM events WHERE owner = ?', 'S001'), 0);
    assert.equal(count('SELECT COUNT(*) AS n FROM assignments WHERE student = ?', 'S001'), 0);
    assert.equal(count('SELECT COUNT(*) AS n FROM sessions WHERE candidate = ?', 'S001'), 0);
    assert.equal((await t.call('/api/login', { body: { candidate: 'S001', password: 'second-pw-22' } })).status, 401);
    assert.ok(!(await adm(t, admin, 'users')).body.users.some((u) => u.id === 'S001'));
    assert.equal((await sup(t, supToken, 'students')).body.students.length, 1, 'the supervisor now sees only S002');

    // a supervisor: the account goes, the signatures stay in the students' own records
    await adm(t, admin, 'disable', { id: 'SUP-ANNA' });
    assert.equal((await adm(t, admin, 'delete', { id: 'SUP-ANNA' })).status, 200);
    assert.equal(count("SELECT COUNT(*) AS n FROM events WHERE owner = ? AND type = 'sign'", 'S002'), 1);
    assert.equal(count('SELECT COUNT(*) AS n FROM assignments WHERE supervisor = ?', 'SUP-ANNA'), 0);
    assert.equal((await t.call('/api/sync', { token: s2, body: { events: [], cursor: 0 } })).status, 200, 'S002 is untouched');

    const log = (await adm(t, admin, 'audit')).body.log.filter((l) => l.action === 'delete');
    assert.deepEqual(log.map((l) => [l.actor, l.target]), [['ADMIN-ONE', 'SUP-ANNA'], ['ADMIN-ONE', 'S001']]);
    assert.equal(t.s.db.prepare('PRAGMA secure_delete').get().secure_delete, 1, 'deleted data is overwritten in the file');
  } finally { await t.s.close(); }
});

test('administrator assigns supervisors, sees every candidate, and the audit log records it without passwords', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const s1 = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    await ready(t, 'S002', 'initial-pw-2', 'second-pw-33');
    const supToken = await supervisorReady(t, 'SUP-ANNA', 'Dr Anna');
    const e1 = entry();
    await t.call('/api/sync', { token: s1, body: { events: [e1], cursor: 0 } });

    assert.equal((await adm(t, admin, 'assign', { supervisor: 'SUP-ANNA', student: 'S001' })).status, 200);
    assert.equal((await adm(t, admin, 'assign', { supervisor: 'S001', student: 'S002' })).status, 400, 'the first must be a supervisor');
    assert.equal((await sup(t, supToken, 'students')).body.students[0].candidate, 'S001');
    const listed = (await adm(t, admin, 'users')).body.users;
    assert.deepEqual(listed.find((u) => u.id === 'S001').supervisors, [{ id: 'SUP-ANNA', name: 'Dr Anna' }]);
    assert.deepEqual(listed.find((u) => u.id === 'SUP-ANNA').students, ['S001']);

    // an administrator can read a student's entries, but not sign
    const view = await adm(t, admin, 'entries', { candidate: 'S001', cursor: 0 });
    assert.equal(view.body.events.length, 1);
    assert.equal(view.body.events[0].ms_to_log, undefined);
    assert.equal((await adm(t, admin, 'entries', { candidate: 'SUP-ANNA' })).status, 400);
    assert.equal((await adm(t, admin, 'sign', { candidate: 'S001', ids: [e1.id] })).status, 404);

    assert.equal((await adm(t, admin, 'unassign', { supervisor: 'SUP-ANNA', student: 'S001' })).status, 200);
    assert.deepEqual((await sup(t, supToken, 'students')).body.students, []);

    // supervisors adding students themselves is recorded too
    await sup(t, supToken, 'assign', { candidate: 'S002' });
    await adm(t, admin, 'reset', { id: 'S002' });
    const log = (await adm(t, admin, 'audit')).body.log;
    const actions = log.map((l) => `${l.actor}:${l.action}:${l.target}`);
    assert.ok(actions.includes('ADMIN-ONE:assign:S001'));
    assert.ok(actions.includes('ADMIN-ONE:unassign:S001'));
    assert.ok(actions.includes('SUP-ANNA:assign:S002'), 'who added whom is recorded');
    assert.ok(actions.includes('ADMIN-ONE:reset_password:S002'));
    assert.equal(log[0].action, 'reset_password', 'newest first');
    assert.doesNotMatch(JSON.stringify(log), /password":"|[a-z2-9]{5}-[a-z2-9]{5}/, 'no password ever in the log');
  } finally { await t.s.close(); }
});

test('the overview counts live entries per procedure and per candidate', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const a = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const b = await ready(t, 'S002', 'initial-pw-2', 'second-pw-33');
    await ready(t, 'S003', 'initial-pw-3', 'second-pw-44'); // nothing logged
    const supToken = await supervisorReady(t);

    const a1 = entry({ procedure: 'cs', role: 'independent', performed_on: '2026-10-01' });
    const a2 = entry({ procedure: 'cs', role: 'observing', performed_on: '2026-10-05' });
    const a3 = entry({ procedure: 'appendectomy', role: 'supervised', performed_on: '2026-10-03' });
    const a4 = entry({ procedure: 'laparotomy', role: 'assisting' });
    const voidA4 = { id: '55555555-0000-4000-8000-000000000001', type: 'void', ts: new Date().toISOString(), target: a4.id };
    const b1 = entry({ procedure: 'cs', role: 'supervised', performed_on: '2026-10-09' });
    await t.call('/api/sync', { token: a, body: { events: [a1, a2, a3, a4, voidA4], cursor: 0 } });
    await t.call('/api/sync', { token: b, body: { events: [b1], cursor: 0 } });
    await sup(t, supToken, 'assign', { candidate: 'S001' });
    await sup(t, supToken, 'sign', { candidate: 'S001', ids: [a1.id] });

    const r = (await adm(t, admin, 'stats')).body;
    assert.deepEqual(r.totals, { students: 3, supervisors: 1, entries: 4, signed: 1, unsigned: 3 });
    const cs = r.procedures.find((p) => p.procedure === 'cs');
    assert.deepEqual({ ...cs }, { procedure: 'cs', observing: 1, assisting: 0, supervised: 1, independent: 1, total: 3, performed: 2, students: 2 });
    assert.equal(r.procedures.find((p) => p.procedure === 'laparotomy'), undefined, 'a deleted entry is not counted');
    assert.equal(r.procedures[0].procedure, 'cs', 'most frequent first');

    const s1 = r.students.find((s) => s.candidate === 'S001');
    assert.equal(s1.entries, 3);
    assert.equal(s1.performed, 2);
    assert.equal(s1.signed, 1);
    assert.equal(s1.last_performed_on, '2026-10-05');
    assert.deepEqual(s1.by_procedure.cs, { performed: 1, total: 2 });
    assert.equal(r.students.find((s) => s.candidate === 'S003').entries, 0, 'candidates without entries are listed too');
    // for the Graphs page: how many cases per candidate, hospital, procedure, role and month (the deleted one is not
    // counted), and each candidate's targets
    const h = a1.hospital;
    assert.deepEqual([...r.cube].sort((x, y) => JSON.stringify(x).localeCompare(JSON.stringify(y))), [
      ['S001', h, 'appendectomy', 'supervised', '2026-10', 1], ['S001', h, 'cs', 'independent', '2026-10', 1], ['S001', h, 'cs', 'observing', '2026-10', 1],
      ['S002', h, 'cs', 'supervised', '2026-10', 1]]);
    assert.deepEqual(r.targets, {}, 'no targets yet');
    await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 5 } });
    const after = (await adm(t, admin, 'stats')).body;
    assert.deepEqual(after.targets, { S001: { cs: 5 } }, 'only candidates who have targets');
    // how much of the targets each candidate has reached (since 0.20.14): one performed caesarean of 5; null without
    // targets; and the day the last case was logged, for "No case in 6 months"
    assert.equal(after.students.find((s) => s.candidate === 'S001').target_share, 0.2);
    assert.equal(after.students.find((s) => s.candidate === 'S002').target_share, null);
    assert.match(after.students.find((s) => s.candidate === 'S001').last_logged, /^\d{4}-\d{2}-\d{2}$/);
    // the same number on a supervisor's My candidates
    const mine = (await sup(t, supToken, 'students')).body.students;
    assert.equal(mine.find((s) => s.candidate === 'S001').target_share, 0.2);
  } finally { await t.s.close(); }
});

test('the first administrator can be created from settings, once, without touching an existing account', async () => {
  const db = openDb(':memory:');
  assert.equal(await bootstrapAdmin(db, 'admin-anders', 'first-secret-1'), 'ADMIN-ANDERS');
  const row = db.prepare("SELECT role, must_change FROM users WHERE candidate = 'ADMIN-ANDERS'").get();
  assert.equal(row.role, 'admin');
  assert.equal(row.must_change, 1, 'must choose their own password at first login');
  const hash = db.prepare("SELECT pw_hash FROM users WHERE candidate = 'ADMIN-ANDERS'").get().pw_hash;
  assert.equal(await bootstrapAdmin(db, 'ADMIN-ANDERS', 'another-secret-2'), null, 'second start creates nothing');
  assert.equal(db.prepare("SELECT pw_hash FROM users WHERE candidate = 'ADMIN-ANDERS'").get().pw_hash, hash, 'and does not reset the password');
  assert.equal(await bootstrapAdmin(db, '', 'x'), null);
  await assert.rejects(() => bootstrapAdmin(db, 'bad id!', 'secret-secret'), /not a valid/);
  assert.equal(db.prepare("SELECT actor FROM audit WHERE action = 'create'").get().actor, 'startup');
});

// ---- names, exports, backup download, sessions ---------------------------------------------

const raw = async (t, token, path, body = {}) => {
  const r = await fetch(`${t.base}/api/admin/${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(body),
  });
  return { status: r.status, headers: r.headers, buf: Buffer.from(await r.arrayBuffer()) };
};

test('candidates can have a name; an administrator creates, changes and sees it; supervisors see it for candidates', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const made = (await adm(t, admin, 'create_many', { people: [{ id: 'cc1', name: '  Mohamed   Kamara ' }, { id: 'CC2' }, 'CC3'] })).body;
    assert.deepEqual(made.created.map((x) => x.id), ['CC1', 'CC2', 'CC3']);
    const users = (await adm(t, admin, 'users')).body.users;
    assert.equal(users.find((u) => u.id === 'CC1').name, 'Mohamed Kamara');
    assert.equal(users.find((u) => u.id === 'CC2').name, null);
    assert.equal((await adm(t, admin, 'create_many', { ids: ['CC4'] })).body.created.length, 1, 'the older ids form still works');

    assert.equal((await adm(t, admin, 'rename', { id: 'CC2', name: 'Fatmata Bangura' })).status, 200);
    assert.equal((await adm(t, admin, 'stats')).body.students.find((s) => s.candidate === 'CC2').name, 'Fatmata Bangura');
    assert.equal((await adm(t, admin, 'rename', { id: 'NOBODY', name: 'x' })).status, 404);
    assert.match((await adm(t, admin, 'audit')).body.log.map((e) => e.action).join(), /rename/);

    // the student sees the name at login and in sync
    const login = await t.call('/api/login', { body: { candidate: 'CC1', password: made.created[0].password } });
    assert.equal(login.body.name, 'Mohamed Kamara');
    // a supervisor sees names for the students it can choose from and for its own students
    const supToken = await supervisorReady(t);
    const list = (await sup(t, supToken, 'candidates')).body.candidates;
    assert.equal(list.find((c) => c.candidate === 'CC1').name, 'Mohamed Kamara');
    await sup(t, supToken, 'assign', { candidate: 'CC1' });
    assert.equal((await sup(t, supToken, 'students')).body.students[0].name, 'Mohamed Kamara');
    // students cannot rename anyone
    const s = await t.call('/api/login', { body: { candidate: 'CC1', password: made.created[0].password } });
    await t.call('/api/password', { token: s.body.token, body: { old_password: made.created[0].password, new_password: 'second-pw-22' } });
    assert.equal((await adm(t, s.body.token, 'rename', { id: 'CC1', name: 'x' })).status, 403);
  } finally { await t.s.close(); }
});

test('CSV exports: counts per candidate, per hospital and every entry; safe for spreadsheets; administrators only', async () => {
  const t = await start({ now: () => Date.parse('2026-11-09T12:00:00Z') }); // a fixed day: the file names
  try {
    const admin = await adminReady(t);
    const a = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const b = await ready(t, 'S002', 'initial-pw-2', 'second-pw-33');
    await adm(t, admin, 'rename', { id: 'S001', name: '=HYPERLINK("x")' });
    await adm(t, admin, 'rename', { id: 'S002', name: 'Doe, Jane' });
    const supToken = await supervisorReady(t);
    const e1 = entry({ procedure: 'cs', role: 'independent', hospital: 'Masanga Hospital' });
    const e2 = entry({ procedure: 'cs', role: 'observing', hospital: 'Bo Government Hospital' });
    const e3 = entry({ procedure: 'appendectomy', role: 'supervised', hospital: 'Masanga Hospital' });
    const e4 = entry({ procedure: 'appendectomy', role: 'assisting', hospital: 'Masanga Hospital', performed_on: '2026-08-01', entered_on: '2026-08-01' }); // old: still open, there is no time limit
    const gone = entry({ procedure: 'laparotomy', role: 'assisting' });
    // first "Died" with the days and the cause, then corrected to "Alive": the days and the cause no longer count
    const wrongFirst = { id: '77777777-0000-4000-8000-000000000000', type: 'followup', ts: '2026-10-25T10:00:00.000Z', target: e1.id, known_on: '2026-10-25', answers: { mother: 'died', died_day: 3, death_cause: 'sepsis' } };
    const followUp = { id: '77777777-0000-4000-8000-000000000001', type: 'followup', ts: new Date().toISOString(), target: e1.id, known_on: '2026-11-01', answers: { mother: 'alive' } };
    // the same answer again later (a second tablet): it changes nothing, so followup_on stays the day of the real change
    const repeat = { id: '77777777-0000-4000-8000-000000000002', type: 'followup', ts: new Date(Date.now() + 1000).toISOString(), target: e1.id, known_on: '2026-11-05', answers: { mother: 'alive' } };
    await t.call('/api/sync', { token: a, body: { events: [e1, e2, gone, wrongFirst, followUp, repeat, { id: '66666666-0000-4000-8000-000000000001', type: 'void', ts: new Date().toISOString(), target: gone.id }], cursor: 0 } });
    await t.call('/api/sync', { token: b, body: { events: [e3, e4], cursor: 0 } });
    await sup(t, supToken, 'assign', { candidate: 'S001' });
    await sup(t, supToken, 'sign', { candidate: 'S001', ids: [e1.id] });

    const get = async (kind, delimiter, anonymous = false, named = anonymous && kind !== 'hospitals' && kind !== 'codebook') => {
      const r = await raw(t, admin, 'export', { kind, delimiter, anonymous });
      assert.equal(r.status, 200);
      assert.match(r.headers.get('content-type'), /text\/csv/);
      assert.match(r.headers.get('content-disposition'), new RegExp(`attachment; filename="logbook-${kind}${named ? '-anonymous' : ''}-2026-11-09\\.csv"`));
      const text = r.buf.toString('utf8');
      assert.ok(text.startsWith('﻿'), 'byte order mark so Excel reads UTF-8');
      assert.doesNotMatch(text, /student/i, `${kind}: the spreadsheets say candidate, never student`);
      return text.slice(1).split('\r\n').filter(Boolean);
    };

    const entries = await get('entries');
    assert.equal(entries[0], 'candidate,name,entry_id,performed_on,entered_on,hospital,procedure_id,procedure,role_id,role,performed,signed,signed_by,signed_at,'
      + 'sex,age_years,gravida,para,children_alive,induction,babies,'
      + 'baby_outcome,baby_presentation,baby_sex,baby_weight_g,baby_apgar1,baby_apgar5,baby2_outcome,baby2_presentation,baby2_sex,baby2_weight_g,baby2_apgar1,baby2_apgar5,'
      + 'baby3_outcome,baby3_presentation,baby3_sex,baby3_weight_g,baby3_apgar1,baby3_apgar5,pph,shoulder_dystocia,side,hernia_technique,mesh,urgency,cs_reason,anaesthesia,duration_min,blood_loss_ml,'
      + 'sapgar_blood,sapgar_map,sapgar_hr,cs_indication,surgical_apgar,followup_status,followup_mat_complication,followup_patient,followup_mother,followup_died_day,'
      + 'followup_death_cause,followup_wound_infection,followup_reoperation,followup_referral,followup_days_in_hospital,followup_complication,followup_baby,'
      + 'followup_baby_after,followup_baby_died_day,followup_baby2_after,followup_baby2_died_day,followup_baby3_after,followup_baby3_died_day,followup_on,followup_day');
    assert.equal(entries.length, 5, 'header and four live entries; the deleted one is left out');
    const col = (line, name) => line.split(',').at(entries[0].split(',').indexOf(name) - entries[0].split(',').length); // from the end: names and roles may hold commas
    // follow-up: done (with the day it was last changed, and how many days after the operation), or open (none yet, at any age)
    const firstLine = entries.find((l) => l.includes(e1.id));
    assert.deepEqual([col(firstLine, 'followup_status'), col(firstLine, 'followup_mother'), col(firstLine, 'followup_on'), col(firstLine, 'followup_day')], ['done', 'alive', '2026-11-01', '12']);
    assert.deepEqual([col(firstLine, 'followup_died_day'), col(firstLine, 'followup_death_cause')], ['', ''], 'answers to questions no longer asked are left out');
    assert.equal(col(entries.find((l) => l.includes(e3.id)), 'followup_status'), 'open');
    assert.equal(col(entries.find((l) => l.includes(e4.id)), 'followup_status'), 'open', 'more than 6 weeks old: still open, never "missed"');
    const first = entries.find((l) => l.includes(e1.id));
    assert.match(first, /^S001,"'=HYPERLINK\(""x""\)",/, 'a name starting with = cannot become a formula');
    assert.match(first, /Masanga Hospital,cs,Caesarean section,independent,"Surgeon, independent"/, 'the role as a code that never changes, and in words');
    assert.match(first, /,yes,yes,SUP-ANNA,\d{4}-/, 'performed, signed, who signed');
    assert.match(entries.find((l) => l.includes(e2.id)), /,Observed,no,no,+open,+$/, 'not signed, no details, no follow-up yet: only the status');
    assert.match(entries.find((l) => l.includes(e3.id)), /^S002,"Doe, Jane",/, 'commas in a name are quoted');

    // ---- follow-up changes: a row per answer added or changed, the same as "View history"; the repeat has no rows
    const fus = await get('followups');
    assert.equal(fus[0], 'candidate,name,entry_id,performed_on,procedure_id,procedure,role_id,performed,change_no,first,changed_at,known_on,followup_day,question,question_label,from,to');
    const head = fus[0].split(',');
    const pick = (line) => { const c = line.split(','); return ['change_no', 'first', 'known_on', 'followup_day', 'question', 'from', 'to'].map((n) => c[head.indexOf(n)]); };
    assert.deepEqual(fus.slice(1).map(pick), [
      ['1', 'yes', '2026-10-25', '5', 'mother', '', 'died'],
      ['1', 'yes', '2026-10-25', '5', 'died_day', '', '3'],
      ['1', 'yes', '2026-10-25', '5', 'death_cause', '', 'sepsis'],
      ['2', 'no', '2026-11-01', '12', 'mother', 'died', 'alive'],
    ], 'oldest first; the save that only repeated "Alive" is not there');
    assert.ok(fus.slice(1).every((l) => l.includes(e1.id) && l.includes(',cs,Caesarean section,independent,yes,')), 'the case, as in Every case');
    assert.match(fus[1], /,2026-10-25T10:00:00\.000Z,/, 'when it was saved');
    assert.match(fus[1], /^S001,/);

    const procs = await get('procedures');
    assert.equal(procs[0], 'candidate,name,procedure_id,procedure,observing,assisting,surgeon_supervised,surgeon_independent,performed,total,signed,followup_done,followup_open');
    assert.ok(procs.includes("S001,\"'=HYPERLINK(\"\"x\"\")\",cs,Caesarean section,1,0,0,1,1,2,1,1,1"), procs.join('\n'));
    assert.ok(procs.includes('S002,"Doe, Jane",appendectomy,Appendicectomy,0,1,1,0,1,2,0,0,2'), procs.join('\n'));
    assert.equal(procs.length, 3, 'header, S001 caesarean, S002 appendectomy');

    const hosp = await get('hospitals', ';');
    assert.equal(hosp[0], 'hospital;procedure_id;procedure;observing;assisting;surgeon_supervised;surgeon_independent;performed;total;signed;followup_done;followup_open;candidates');
    assert.ok(hosp.includes('Masanga Hospital;appendectomy;Appendicectomy;0;1;1;0;1;2;0;0;2;1'), hosp.join('\n'));
    assert.ok(hosp.includes('Bo Government Hospital;cs;Caesarean section;1;0;0;0;0;1;0;0;1;1'));

    // ---- progress per student: the targets in force (the newest per procedure; 0 removes one), performed and the share
    assert.equal((await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 4, appendectomy: 2 } })).status, 200);
    assert.equal((await sup(t, supToken, 'targets', { candidate: 'S001', targets: { cs: 5, appendectomy: 0 } })).status, 200);
    let prog = await get('progress');
    assert.equal(prog[0], 'candidate,name,procedure_id,procedure,target,performed,percent,assisting,observing,target_from,target_set_by,target_set_on');
    assert.deepEqual(prog.slice(1), ["S001,\"'=HYPERLINK(\"\"x\"\")\",cs,Caesarean section,5,1,20,0,1,supervisor,SUP-ANNA,2026-11-09"], 'one target left; S002 has none');
    // a standard target reaches every student, without a supervisor; S001 keeps the supervisor's own cs target
    assert.equal((await adm(t, admin, 'set_standard_targets', { targets: { cs: 10, appendectomy: 3 } })).status, 200);
    prog = await get('progress');
    assert.deepEqual(prog.slice(1).filter((l) => l.startsWith('S001')), [
      "S001,\"'=HYPERLINK(\"\"x\"\")\",appendectomy,Appendicectomy,3,0,0,0,0,standard,,2026-11-09",
      "S001,\"'=HYPERLINK(\"\"x\"\")\",cs,Caesarean section,5,1,20,0,1,supervisor,SUP-ANNA,2026-11-09",
    ]); // in the order a supervisor sees the procedures (TARGET_PROCEDURES)
    assert.ok(prog.some((l) => /^S002,.*,cs,Caesarean section,10,.*,standard,,2026-11-09$/.test(l)), prog.join('\n'));
    assert.equal((await adm(t, admin, 'set_standard_targets', { targets: { cs: 0, appendectomy: 0 } })).status, 200); // as before

    // ---- anonymous: a code instead of each candidate number and name (supervisors too), the same in every file and download
    const anonEntries = await get('entries', ',', true);
    assert.match(anonEntries[0], /^candidate_code,entry_id,/);
    const all = (await Promise.all(['entries', 'procedures', 'progress', 'followups'].map((k) => get(k, ',', true)))).flat().join('\n');
    for (const secret of ['S001', 'S002', 'HYPERLINK', 'Doe', 'SUP-ANNA']) assert.ok(!all.includes(secret), `${secret} is not in the anonymous files`);
    const codeOf = (line) => line.split(',')[0];
    const s1 = codeOf(anonEntries.find((l) => l.includes(e1.id)));
    assert.match(s1, /^S-[0-9A-F]{8}$/);
    assert.notEqual(s1, codeOf(anonEntries.find((l) => l.includes(e3.id))), 'two candidates, two codes');
    assert.match(anonEntries.find((l) => l.includes(e1.id)), /,yes,yes,V-[0-9A-F]{8},/, 'the supervisor who signed is a code too');
    assert.equal(codeOf((await get('progress', ',', true))[1]), s1, 'the same code in another file');
    assert.equal(codeOf((await get('followups', ',', true))[1]), s1, 'and in Follow-up changes');
    assert.equal(codeOf((await get('entries', ',', true)).find((l) => l.includes(e1.id))), s1, 'and in a later download');
    const anonHosp = await get('hospitals', ';', true);
    assert.deepEqual(anonHosp, hosp, 'the hospital file has no people in it: the same either way');

    // ---- the codebook: every column of the case file is explained, and every code
    const book = await get('codebook', ',', true);
    assert.equal(book[0], 'file,column,meaning,code,code_meaning');
    const explained = new Set(book.slice(1).map((l) => l.split(',')[1]));
    for (const c of entries[0].split(',')) assert.ok(explained.has(c), `the codebook explains ${c}`);
    const inFile = (file) => new Set(book.slice(1).filter((l) => l.startsWith(`${file},`) || l.startsWith('all files,')).map((l) => l.split(',')[1]));
    for (const c of fus[0].split(',')) assert.ok(inFile('followups').has(c), `the codebook explains ${c} of Follow-up changes`);
    assert.ok(book.includes('entries,followup_mother,,died,Died'), 'a row per code');
    assert.ok(book.includes('entries,role_id,,supervised,"Surgeon, supervised (delivered, supervised)"'), 'a code per role');
    assert.ok(book.some((l) => l.startsWith('entries,followup_mat_complication,') && l.includes('No longer asked')), 'a question no longer asked says so');
    assert.ok(book.some((l) => l.startsWith('entries,cs_indication,') && l.includes('No longer asked')));
    assert.ok(book.some((l) => l.startsWith('entries,side,') && l.includes('No longer asked')), 'side is no longer asked (since 0.19)');
    assert.ok(book.includes('entries,hernia_technique,,lichtenstein,Lichtenstein'), 'the new question, with its codes');
    assert.ok(explained.has('candidate_code'));

    assert.equal((await adm(t, admin, 'export', { kind: 'everything' })).status, 400);
    assert.equal((await raw(t, a, 'export', { kind: 'entries' })).status, 403);
    assert.equal((await raw(t, supToken, 'export', { kind: 'entries' })).status, 403);
    const stats = (await adm(t, admin, 'stats')).body;
    assert.deepEqual(stats.hospitals.map((h) => [h.hospital, h.entries, h.performed, h.students]), [['Masanga Hospital', 3, 2, 2], ['Bo Government Hospital', 1, 0, 1]]); // the old assisted appendectomy too
    assert.deepEqual(stats.hospitals.map((h) => [h.observing, h.assisting, h.supervised, h.independent]), [[0, 1, 1, 1], [1, 0, 0, 0]], 'every role per hospital (since 0.20.42)');
    const log = (await adm(t, admin, 'audit')).body.log.map((e) => `${e.action}:${e.detail}`).join();
    assert.match(log, /export:entries,/);
    assert.match(log, /export:entries \(anonymous\)/, 'the log says when a file was anonymous');
    assert.match(log, /export:codebook,/, 'a codebook is never called anonymous');
  } finally { await t.s.close(); }
});

test('an administrator can download a complete backup that opens as a database', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const a = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    await t.call('/api/sync', { token: a, body: { events: [entry()], cursor: 0 } });
    assert.equal((await raw(t, a, 'backup')).status, 403);
    const r = await raw(t, admin, 'backup');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /logbook-backup-\d{4}-\d{2}-\d{2}\.db/);
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lb-')), 'copy.db');
    fs.writeFileSync(file, r.buf);
    const copy = new DatabaseSync(file);
    assert.equal(copy.prepare("SELECT COUNT(*) AS n FROM events WHERE type = 'entry'").get().n, 1);
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
    copy.close();
    assert.deepEqual(fs.readdirSync(os.tmpdir()).filter((f) => f.startsWith('logbook-backup-')), [], 'no temporary copy is left behind');
    assert.match((await adm(t, admin, 'audit')).body.log.map((e) => e.action).join(), /backup/);
  } finally { await t.s.close(); }
});

test('sessions last a year of use, and a logged-out user is told why', async () => {
  let clock = Date.parse('2026-01-01T10:00:00Z');
  const t = await start({ now: () => clock });
  try {
    await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const login = (await t.call('/api/login', { body: { candidate: 'S001', password: 'second-pw-22' } })).body.token;
    clock += 300 * 24 * 3600 * 1000; // ten months without opening the app
    assert.equal((await t.call('/api/sync', { token: login, body: { events: [], cursor: 0 } })).status, 200);
    clock += 300 * 24 * 3600 * 1000; // another ten months: the use above kept the session alive
    assert.equal((await t.call('/api/sync', { token: login, body: { events: [], cursor: 0 } })).status, 200);
    clock += 400 * 24 * 3600 * 1000; // more than a year of silence
    const gone = await t.call('/api/sync', { token: login, body: { events: [], cursor: 0 } });
    assert.equal(gone.status, 401);
    assert.match(gone.body.message, /unused for a year/);
    const again = (await t.call('/api/login', { body: { candidate: 'S001', password: 'second-pw-22' } })).body.token;
    revokeSessions(t.s.db, 'S001');
    const unknown = await t.call('/api/sync', { token: again, body: { events: [], cursor: 0 } });
    assert.match(unknown.body.message, /ended on the server/);
  } finally { await t.s.close(); }
});

test('details and follow-ups: only known questions and allowed answers are stored; supervisors and the CSV see them', async () => {
  const t = await start();
  try {
    const admin = await adminReady(t);
    const student = await ready(t, 'S001', 'initial-pw-1', 'second-pw-22');
    const supToken = await supervisorReady(t);
    await sup(t, supToken, 'assign', { candidate: 'S001' });

    const e1 = entry({ details: { urgency: 'emergency', anaesthesia: 'spinal', duration_min: 45, cs_indication: 'obstructed', note: 'free text', side: 'up', mesh: 'Yes' } });
    const e2 = entry({ procedure: 'appendectomy', details: { duration_min: 0 } });
    const e3 = entry({ procedure: 'laparotomy', details: 'spinal' });
    const fu = (target, answers, over = {}) => ({
      id: `44444444-0000-4000-8000-${String(++n).padStart(12, '0')}`, type: 'followup', ts: new Date().toISOString(),
      target, known_on: '2026-10-25', answers, ...over,
    });
    const f1 = fu(e1.id, { mother: 'alive', baby: 'stillbirth', complication: 'none' }, { ts: '2026-10-25T10:00:00.000Z' });
    const f2 = fu(e1.id, { complication: 'wound_infection', patient: 'the name' }, { ts: '2026-10-30T10:00:00.000Z', known_on: '2026-10-30' });
    const fBadAnswers = fu(e1.id, { comment: 'free text' });
    const fBadTarget = fu('x', { complication: 'none' });
    const fBadDate = fu(e1.id, { complication: 'none' }, { known_on: 'yesterday' });
    const fGone = fu(e2.id, { patient: 'died' });
    const undoGone = { id: '55555555-0000-4000-8000-000000000001', type: 'void', ts: new Date().toISOString(), target: fGone.id };

    const r = await t.call('/api/sync', { token: student, body: { events: [e1, e2, e3, f1, f2, fBadAnswers, fBadTarget, fBadDate, fGone, undoGone], cursor: 0 } });
    assert.deepEqual(r.body.rejected.map((x) => x.reason), ['bad answers', 'bad target', 'bad date']);
    const stored = (id) => r.body.events.find((e) => e.id === id);
    assert.deepEqual(stored(e1.id).details, { urgency: 'emergency', anaesthesia: 'spinal', duration_min: 45, cs_indication: 'obstructed' },
      'unknown questions and answers that are not on the list are dropped');
    assert.equal(stored(e2.id).details, undefined, 'a number out of range is dropped; the entry itself is kept');
    assert.equal(stored(e3.id).details, undefined);
    assert.deepEqual(stored(f2.id).answers, { complication: 'wound_infection' });

    // a follow-up is not a change: a signed entry still takes follow-ups
    await sup(t, supToken, 'sign', { candidate: 'S001', ids: [e1.id] });
    const late = fu(e1.id, { mother: 'died', baby_after: 'died', baby_died_day: 3, baby2_after: 'maybe' }, { ts: '2026-11-02T10:00:00.000Z', known_on: '2026-11-02' });
    assert.deepEqual((await t.call('/api/sync', { token: student, body: { events: [late], cursor: 0 } })).body.accepted, [late.id]);
    assert.deepEqual(JSON.parse(t.s.db.prepare('SELECT payload FROM events WHERE id = ?').get(late.id).payload).answers,
      { mother: 'died', baby_after: 'died', baby_died_day: 3 }, 'the follow-up of a baby is kept; an answer not on the list is dropped');

    const view = (await sup(t, supToken, 'entries', { candidate: 'S001', cursor: 0 })).body.events;
    assert.equal(view.find((e) => e.id === e1.id).details.anaesthesia, 'spinal', 'supervisors see the details');
    assert.ok(view.find((e) => e.id === late.id), 'and the follow-ups');

    const res = await raw(t, admin, 'export', { kind: 'entries', delimiter: ';' }); // ';' because a role name has a comma
    const lines = res.buf.toString('utf8').slice(1).split('\r\n').filter(Boolean);
    const head = lines[0].split(';');
    const row = (id) => { const cells = lines.find((l) => l.includes(id)).split(';'); return (col) => cells[head.indexOf(col)]; };
    const one = row(e1.id);
    assert.equal(one('anaesthesia'), 'spinal');
    assert.equal(one('duration_min'), '45');
    assert.equal(one('surgical_apgar'), '', 'no Surgical Apgar when its parts were not answered');
    assert.equal(one('followup_complication'), 'wound_infection', 'the newest answer wins');
    assert.equal(one('followup_mother'), 'died');
    assert.equal(one('followup_baby'), 'stillbirth', 'an answer not given again is kept');
    assert.equal(one('followup_on'), '2026-11-02');
    assert.deepEqual([one('followup_baby_after'), one('followup_baby_died_day')], ['died', '3'], 'the baby in the spreadsheet');
    assert.equal(row(e2.id)('followup_patient'), '', 'an undone follow-up is left out');
  } finally { await t.s.close(); }
});
