// server/lib.js — database, accounts, passwords, signing and event validation. No HTTP here.
// Zero dependencies: uses Node's built-in sqlite and crypto modules (Node >= 22.13).

import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import {
  procName, roleLabel, surgicalApgar, shownAnswers, followUpLog, DETAIL_FIELDS, FOLLOWUP_FIELDS, TARGET_PROCEDURES, MAX_TARGET,
  MALE_ONLY, ASK_TECHNIQUE, ASK_MESH,
} from '../config.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT_N = 16384;

// ---- database ---------------------------------------------------------------

// Creates missing tables and upgrades a database made by an older version. Safe to run on every start.
// Rules for changing this function are in PROJECT.md ("Changing the database").
export function initSchema(db) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA secure_delete = ON;                   -- deleted data is overwritten in the file, not just marked free
    CREATE TABLE IF NOT EXISTS users (
      candidate     TEXT PRIMARY KEY,           -- account id: the candidate number (students) or a staff ID (supervisors)
      pw_hash       TEXT NOT NULL,
      must_change   INTEGER NOT NULL DEFAULT 1,
      disabled      INTEGER NOT NULL DEFAULT 0,
      created_at    TEXT NOT NULL,
      last_login_at TEXT,
      role          TEXT NOT NULL DEFAULT 'student',   -- 'student' | 'supervisor' | 'admin'
      display_name  TEXT                         -- supervisors and admins: shown to students next to a signature
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      candidate  TEXT NOT NULL REFERENCES users(candidate),
      created_at TEXT NOT NULL,
      last_seen  TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS events (
      seq         INTEGER PRIMARY KEY AUTOINCREMENT,
      owner       TEXT NOT NULL REFERENCES users(candidate),   -- always the student the event is about
      id          TEXT NOT NULL,
      type        TEXT,                          -- copied out of payload so it can be queried
      target      TEXT,                          -- same: the entry a void or sign refers to
      payload     TEXT NOT NULL,
      received_at TEXT NOT NULL,
      UNIQUE (owner, id)
    );
    CREATE INDEX IF NOT EXISTS events_owner_seq ON events (owner, seq);
    CREATE TABLE IF NOT EXISTS assignments (
      supervisor TEXT NOT NULL REFERENCES users(candidate),
      student    TEXT NOT NULL REFERENCES users(candidate),
      created_at TEXT NOT NULL,
      PRIMARY KEY (supervisor, student)
    );
    CREATE INDEX IF NOT EXISTS assignments_student ON assignments (student);
    CREATE TABLE IF NOT EXISTS audit (           -- who changed accounts and access, and when. Never holds passwords.
      id     INTEGER PRIMARY KEY AUTOINCREMENT,
      at     TEXT NOT NULL,
      actor  TEXT NOT NULL,                      -- an account id, or 'cli' / 'startup' for the command line and server start
      action TEXT NOT NULL,
      target TEXT,
      detail TEXT
    );
    CREATE TABLE IF NOT EXISTS settings (        -- values about the database itself, one row per key
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS standard_targets ( -- the targets for every student, set by an administrator (since 0.18.0)
      seq       INTEGER PRIMARY KEY AUTOINCREMENT, -- only added to: the newest row per procedure counts
      procedure TEXT NOT NULL,
      count     INTEGER NOT NULL,                  -- how many to perform; 0 removes the standard target
      set_by    TEXT NOT NULL,                     -- the administrator's account id
      set_at    TEXT NOT NULL
    );
  `);
  // The id of this copy of the data (databaseId). Made once; a backup copy gets a new one (backupTo).
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('db_id', ?)").run(crypto.randomUUID());
  // The secret behind the codes that replace people in the anonymous spreadsheets (pseudonyms). Made once, never shown.
  db.prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('pseudonym_key', ?)").run(crypto.randomBytes(32).toString('hex'));

  // Upgrade a database created by v0.2 (no roles, no type/target columns).
  const columns = (table) => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name));
  const users = columns('users');
  if (!users.has('role')) db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'student'");
  if (!users.has('display_name')) db.exec('ALTER TABLE users ADD COLUMN display_name TEXT');
  if (!columns('events').has('type')) {
    db.exec('ALTER TABLE events ADD COLUMN type TEXT');
    db.exec('ALTER TABLE events ADD COLUMN target TEXT');
    db.exec("UPDATE events SET type = json_extract(payload, '$.type'), target = json_extract(payload, '$.target')");
  }
  db.exec('CREATE INDEX IF NOT EXISTS events_owner_target ON events (owner, target)');
}

export function openDb(file = ':memory:') {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  initSchema(db);
  return db;
}

// A consistent copy of the live database (safe while the server runs). Used by `admin.js backup` and the app.
// The copy gets a database id of its own, so a server started from it after a restore tells the tablets (see databaseId).
export function backupTo(db, file) {
  const target = path.resolve(file);
  if (fs.existsSync(target)) throw new Error(`${target} already exists; choose a new file name.`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  db.prepare('VACUUM INTO ?').run(target);
  const copy = new DatabaseSync(target);
  try { newDatabaseId(copy); } finally { copy.close(); }
  return target;
}

// The id of this copy of the data, sent with every sync. A tablet remembers it; when it changes, the server was
// restored from a backup and has lost what came after it, so the tablet sends all its own events again and fetches
// everything from the start (syncCore in app.js). Sending twice is harmless: the server stores each event once.
export const databaseId = (db) => db.prepare("SELECT value FROM settings WHERE key = 'db_id'").get().value;

// Gives the database a new id: done to every backup copy, and by `admin.js mark-restored` after restoring a copy
// that was not made by backupTo (a disk snapshot from the host).
export function newDatabaseId(db) {
  initSchema(db); // a copy of an older database may not have the settings table yet
  const id = crypto.randomUUID();
  db.prepare("INSERT INTO settings (key, value) VALUES ('db_id', ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(id);
  return id;
}

// ---- passwords --------------------------------------------------------------

export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(pw, salt, 32, { N: SCRYPT_N, r: 8, p: 1 });
  return ['scrypt', SCRYPT_N, 8, 1, salt.toString('base64'), key.toString('base64')].join('$');
}

export async function verifyPassword(pw, stored) {
  const [alg, n, r, p, saltB64, keyB64] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const want = Buffer.from(keyB64, 'base64');
  const got = await scrypt(String(pw), Buffer.from(saltB64, 'base64'), want.length, { N: +n, r: +r, p: +p });
  return got.length === want.length && crypto.timingSafeEqual(got, want);
}

const ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789'; // no 0/o, 1/l/i
export function generatePassword() {
  let s = '';
  for (let i = 0; i < 10; i++) {
    s += ALPHABET[crypto.randomInt(ALPHABET.length)];
    if (i === 4) s += '-';
  }
  return s;
}

export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

// ---- account ids ------------------------------------------------------------

export const normCandidate = (s) => String(s ?? '').trim().toUpperCase().replace(/\s+/g, '');
export const validCandidate = (c) => /^[A-Z0-9/_-]{2,20}$/.test(c);

export function validatePassword(pw, candidate) {
  if (typeof pw !== 'string' || pw.length < 8) return 'The new password must be at least 8 characters.';
  if (pw.length > 200) return 'The new password is too long.';
  if (pw.toUpperCase() === candidate) return 'The password must not be your candidate number.';
  return null;
}

// ---- audit log ------------------------------------------------------------------

// Records who changed accounts or access. `actor` is an account id, or 'cli' / 'startup'.
export function logAudit(db, actor, action, target = null, detail = null, at = new Date()) {
  db.prepare('INSERT INTO audit (at, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)').run(at.toISOString(), actor, action, target, detail);
}

export const recentAudit = (db, limit = 50) =>
  db.prepare('SELECT at, actor, action, target, detail FROM audit ORDER BY id DESC LIMIT ?').all(limit).map((r) => ({ ...r }));

// ---- user administration (used by admin.js, the HTTP layer and tests) ---------

export const ROLES = ['student', 'supervisor', 'admin'];

export function cleanName(s) {
  const n = String(s ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().replace(/\s+/g, ' ');
  return n ? n.slice(0, 60) : null;
}

export async function addUser(db, candidate, password, { role = 'student', name = null, actor = 'cli' } = {}) {
  const c = normCandidate(candidate);
  if (!validCandidate(c)) throw new Error(`Invalid id: "${candidate}" (2-20 letters, numbers, / _ -)`);
  if (!ROLES.includes(role)) throw new Error(`Unknown role: ${role}`);
  const hash = await hashPassword(password);
  db.prepare('INSERT INTO users (candidate, pw_hash, must_change, disabled, created_at, role, display_name) VALUES (?, ?, 1, 0, ?, ?, ?)')
    .run(c, hash, new Date().toISOString(), role, cleanName(name));
  logAudit(db, actor, 'create', c, role);
  return c;
}

// First start of a new server: create the first administrator from ADMIN_ID and ADMIN_PASSWORD
// (set as secrets on the host), so no shell access is needed. Does nothing if the account exists.
export async function bootstrapAdmin(db, id, password) {
  const c = normCandidate(id);
  if (!c || !password) return null;
  if (!validCandidate(c)) throw new Error(`ADMIN_ID is not a valid account id: "${id}"`);
  if (db.prepare('SELECT 1 FROM users WHERE candidate = ?').get(c)) return null;
  await addUser(db, c, password, { role: 'admin', actor: 'startup' });
  return c;
}

export async function resetPassword(db, candidate, password, actor = 'cli') {
  const c = normCandidate(candidate);
  const res = db.prepare('UPDATE users SET pw_hash = ?, must_change = 1 WHERE candidate = ?').run(await hashPassword(password), c);
  if (!res.changes) throw new Error(`No such account: ${c}`);
  db.prepare('DELETE FROM sessions WHERE candidate = ?').run(c);
  logAudit(db, actor, 'reset_password', c);
  return c;
}

export function setDisabled(db, candidate, disabled, actor = 'cli') {
  const c = normCandidate(candidate);
  const res = db.prepare('UPDATE users SET disabled = ? WHERE candidate = ?').run(disabled ? 1 : 0, c);
  if (!res.changes) throw new Error(`No such account: ${c}`);
  if (disabled) db.prepare('DELETE FROM sessions WHERE candidate = ?').run(c);
  logAudit(db, actor, disabled ? 'disable' : 'enable', c);
  return c;
}

export function revokeSessions(db, candidate, actor = 'cli') {
  const c = normCandidate(candidate);
  const n = db.prepare('DELETE FROM sessions WHERE candidate = ?').run(c).changes;
  logAudit(db, actor, 'revoke_sessions', c, `${n}`);
  return n;
}

// Erases an account for good (GDPR: the right to erasure). The only time events are removed: everything
// the account owns goes, in one transaction. A student's entries, voids and the signatures on them are in
// the student's own stream, so they go too. A supervisor's signatures stay in the students' streams: they
// are part of those students' training records. The account must be disabled first, so nobody deletes
// by accident. With secure_delete on (initSchema), SQLite overwrites the removed data in the file.
// Backups taken before stay as they are.
export function deleteUser(db, candidate, actor = 'cli') {
  const c = normCandidate(candidate);
  const u = db.prepare('SELECT role, disabled FROM users WHERE candidate = ?').get(c);
  if (!u) throw new LookupError(`No such account: ${c}`);
  if (!u.disabled) throw new Error(`Disable ${c} before deleting it.`);
  const counts = {};
  db.exec('BEGIN');
  try {
    counts.events = db.prepare('DELETE FROM events WHERE owner = ?').run(c).changes;
    db.prepare('DELETE FROM sessions WHERE candidate = ?').run(c);
    counts.assignments = db.prepare('DELETE FROM assignments WHERE supervisor = ? OR student = ?').run(c, c).changes;
    db.prepare('DELETE FROM users WHERE candidate = ?').run(c);
    logAudit(db, actor, 'delete', c, `${u.role}, ${counts.events} events`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
  return counts;
}

export function renameUser(db, candidate, name, actor = 'cli') {
  const c = normCandidate(candidate);
  const res = db.prepare('UPDATE users SET display_name = ? WHERE candidate = ?').run(cleanName(name), c);
  if (!res.changes) throw new Error(`No such account: ${c}`);
  logAudit(db, actor, 'rename', c);
  return c;
}

// ---- supervisor <-> student assignments --------------------------------------

export class LookupError extends Error {}

// Returns 1 if the assignment is new, 0 if it already existed.
export function assign(db, supervisor, student, { now = new Date(), actor = 'cli' } = {}) {
  const s = normCandidate(supervisor);
  const c = normCandidate(student);
  const sup = db.prepare('SELECT role, disabled FROM users WHERE candidate = ?').get(s);
  if (!sup || sup.role !== 'supervisor' || sup.disabled) throw new LookupError(`No such supervisor: ${s}`);
  const stu = db.prepare('SELECT role, disabled FROM users WHERE candidate = ?').get(c);
  if (!stu || stu.role !== 'student' || stu.disabled) throw new LookupError(`No such candidate: ${c}`);
  const added = db.prepare('INSERT OR IGNORE INTO assignments (supervisor, student, created_at) VALUES (?, ?, ?)').run(s, c, now.toISOString()).changes;
  if (added) logAudit(db, actor, 'assign', c, s, now);
  return added;
}

export function unassign(db, supervisor, student, { actor = 'cli' } = {}) {
  const s = normCandidate(supervisor);
  const c = normCandidate(student);
  const n = db.prepare('DELETE FROM assignments WHERE supervisor = ? AND student = ?').run(s, c).changes;
  if (n) logAudit(db, actor, 'unassign', c, s);
  return n;
}

export const isAssigned = (db, supervisor, student) =>
  !!db.prepare('SELECT 1 FROM assignments WHERE supervisor = ? AND student = ?').get(supervisor, student);

// ---- overviews for administrators ---------------------------------------------------

const NOT_VOIDED = "NOT EXISTS (SELECT 1 FROM events v WHERE v.owner = e.owner AND v.type = 'void' AND v.target = e.id)";
// A signature that still stands: a 'sign' event for the entry e that no 'unsign' event (an administrator's "Remove
// signature", since 0.20.36) has withdrawn. g is the sign event, for the columns that need who signed and when.
export const LIVE_SIGN = `events g WHERE g.owner = e.owner AND g.type = 'sign' AND g.target = e.id
  AND NOT EXISTS (SELECT 1 FROM events u WHERE u.owner = g.owner AND u.type = 'unsign' AND u.target = g.id)`;

// Every account with what an administrator needs to see at a glance.
export function listUsers(db) {
  const rows = db.prepare(
    `SELECT u.candidate AS id, u.role, u.display_name AS name, u.disabled, u.must_change, u.last_login_at, u.created_at,
       (SELECT COUNT(*) FROM events e WHERE e.owner = u.candidate AND e.type = 'entry' AND ${NOT_VOIDED}) AS entries
     FROM users u ORDER BY CASE u.role WHEN 'admin' THEN 0 WHEN 'supervisor' THEN 1 ELSE 2 END, u.candidate`,
  ).all();
  const links = db.prepare(
    'SELECT a.supervisor, a.student, s.display_name AS supervisor_name FROM assignments a JOIN users s ON s.candidate = a.supervisor',
  ).all();
  const supervisorsOf = new Map();
  const studentsOf = new Map();
  for (const l of links) {
    if (!supervisorsOf.has(l.student)) supervisorsOf.set(l.student, []);
    supervisorsOf.get(l.student).push({ id: l.supervisor, name: l.supervisor_name || l.supervisor });
    if (!studentsOf.has(l.supervisor)) studentsOf.set(l.supervisor, []);
    studentsOf.get(l.supervisor).push(l.student);
  }
  return rows.map((r) => ({
    id: r.id, role: r.role, name: r.name, disabled: !!r.disabled, password_set: !r.must_change,
    last_login_at: r.last_login_at, created_at: r.created_at, entries: r.entries,
    supervisors: r.role === 'student' ? (supervisorsOf.get(r.id) || []) : undefined,
    students: r.role === 'supervisor' ? (studentsOf.get(r.id) || []) : undefined,
  }));
}

// Procedures across all students: totals, per procedure, and per student per procedure.
export function adminStats(db) {
  const entries = db.prepare(
    `SELECT e.owner AS student, json_extract(e.payload, '$.procedure') AS procedure, json_extract(e.payload, '$.role') AS role,
            json_extract(e.payload, '$.performed_on') AS performed_on, json_extract(e.payload, '$.hospital') AS hospital,
            json_extract(e.payload, '$.entered_on') AS entered_on,
            EXISTS (SELECT 1 FROM ${LIVE_SIGN}) AS signed
     FROM events e WHERE e.type = 'entry' AND ${NOT_VOIDED}`,
  ).all();
  const students = db.prepare("SELECT candidate, display_name, disabled FROM users WHERE role = 'student' ORDER BY candidate").all();
  const activeSupervisors = db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'supervisor' AND disabled = 0").get().n;
  const standard = standardTargets(db);

  const performedRole = (r) => r === 'supervised' || r === 'independent';
  const byProcedure = new Map();
  const byStudent = new Map(students.map((u) => [u.candidate, {
    candidate: u.candidate, name: u.display_name, disabled: !!u.disabled, entries: 0, performed: 0, signed: 0, last_performed_on: null, last_logged: null, target_share: null, by_procedure: {},
  }]));
  // For the graphs (the administrator's Graphs page): how many cases per candidate, hospital, procedure, role and
  // month the case was done, one row each, so the page can count them any way it is asked without asking again.
  const cube = new Map();
  const addToCube = (e, hospital) => {
    const m = String(e.performed_on || '').slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(m)) return;
    const key = JSON.stringify([e.student, hospital, e.procedure, e.role, m]);
    cube.set(key, (cube.get(key) || 0) + 1);
  };
  const byHospital = new Map();
  let signed = 0;
  for (const e of entries) {
    const hn = e.hospital || '(not recorded)';
    const hs = byHospital.get(hn) || { hospital: hn, entries: 0, performed: 0, observing: 0, assisting: 0, supervised: 0, independent: 0, students: new Set() };
    hs.entries += 1;
    addToCube(e, hn);
    if (hs[e.role] !== undefined) hs[e.role] += 1; // every role apart: supervised and independent since 0.20.26, observing and assisting since 0.20.42
    if (performedRole(e.role)) hs.performed += 1;
    hs.students.add(e.student);
    byHospital.set(hn, hs);

    const p = byProcedure.get(e.procedure) || { procedure: e.procedure, observing: 0, assisting: 0, supervised: 0, independent: 0, total: 0, performed: 0, students: new Set() };
    p[e.role] += 1;
    p.total += 1;
    if (performedRole(e.role)) p.performed += 1;
    p.students.add(e.student);
    byProcedure.set(e.procedure, p);

    const st = byStudent.get(e.student);
    if (!st) continue;
    st.entries += 1;
    if (e.signed) { st.signed += 1; signed += 1; }
    if (performedRole(e.role)) st.performed += 1;
    if (!st.last_performed_on || e.performed_on > st.last_performed_on) st.last_performed_on = e.performed_on;
    if (e.entered_on && (!st.last_logged || e.entered_on > st.last_logged)) st.last_logged = e.entered_on; // the day it was logged on the tablet
    const cell = st.by_procedure[e.procedure] || (st.by_procedure[e.procedure] = { performed: 0, total: 0 });
    cell.total += 1;
    if (performedRole(e.role)) cell.performed += 1;
  }
  const active = students.filter((u) => !u.disabled).length;
  // the targets in force for each candidate who has any (the standard, with what a supervisor changed), and how much
  // of them each has reached (target_share on the candidate's row, since 0.20.14)
  const targetsOf = Object.fromEntries(students.map((u) => [u.candidate, currentTargets(db, u.candidate, standard)]).filter(([, t]) => Object.keys(t).length));
  for (const st of byStudent.values()) {
    if (targetsOf[st.candidate]) st.target_share = targetShare(targetsOf[st.candidate], Object.fromEntries(Object.entries(st.by_procedure).map(([id, c]) => [id, c.performed])));
  }
  return {
    totals: { students: active, supervisors: activeSupervisors, entries: entries.length, signed, unsigned: entries.length - signed },
    procedures: [...byProcedure.values()].map((p) => ({ ...p, students: p.students.size })).sort((a, b) => b.total - a.total),
    last_backup: db.prepare("SELECT MAX(at) AS at FROM audit WHERE action = 'backup'").get().at,
    hospitals: [...byHospital.values()].map((x) => ({ ...x, students: x.students.size })).sort((a, b) => b.entries - a.entries),
    students: [...byStudent.values()],
    // [candidate, hospital, procedure, role, 'YYYY-MM', count] per combination that has a case
    cube: [...cube].map(([key, n]) => [...JSON.parse(key), n]),
    // the targets per candidate, for the line of how much of them is reached (the Graphs page)
    targets: targetsOf,
  };
}

// ---- CSV export for research and reporting ---------------------------------------
// Rows are one live (not deleted) entry each. Cells that start with = + - @ are prefixed with an
// apostrophe so a spreadsheet never treats a name as a formula.
function csvCell(v, delimiter) {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') return String(v);
  let s = String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /["\r\n]/.test(s) || s.includes(delimiter) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(header, rows, delimiter = ',') {
  const d = delimiter === ';' ? ';' : ',';
  return `\uFEFF${[header, ...rows].map((r) => r.map((c) => csvCell(c, d)).join(d)).join('\r\n')}\r\n`;
}

// The files an administrator can download. 'entries' is "Every case" on the screen (the id stays for the API),
// 'followups' is "Follow-up changes".
export const EXPORT_KINDS = ['progress', 'procedures', 'hospitals', 'entries', 'followups', 'codebook'];

// The follow-up answers of every entry, merged oldest to newest like derive() in core.js does on the tablet, without
// answers to questions that would no longer be asked (shownAnswers: the days until death after "Died" became "Alive").
// Key: owner + NUL + entry id. Value: { answers, on, log } (log: followUpLog in config.js, what each follow-up changed,
// the same as "View history" in the app; on = known_on of the newest follow-up that changed something, so a follow-up
// that only repeated the answers does not make it look newer).
function followUpOutcomes(db) {
  const rows = db.prepare(
    `SELECT e.owner, e.target, e.payload FROM events e WHERE e.type = 'followup' AND ${NOT_VOIDED}
     ORDER BY json_extract(e.payload, '$.ts'), e.seq`,
  ).all();
  const lists = new Map();
  for (const r of rows) {
    const key = `${r.owner}\u0000${r.target}`;
    if (!lists.has(key)) lists.set(key, []);
    lists.get(key).push(JSON.parse(r.payload));
  }
  const out = new Map();
  for (const [key, list] of lists) {
    const log = followUpLog(list);
    out.set(key, {
      answers: shownAnswers(FOLLOWUP_FIELDS, Object.assign({}, ...list.map((p) => p.answers))),
      on: log.length ? log[log.length - 1].on : null,
      log,
    });
  }
  return out;
}

const daysFrom = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);

// Where a case's follow-up stands: 'done' (it has answers) or 'open' (none yet; one can be added at any time).
const followUpStatus = (outcome) => (outcome && Object.keys(outcome.answers).length ? 'done' : 'open');

// In the anonymous files a person is a code instead of a candidate number and name: S- for a student, V- for a
// supervisor, then 8 characters made from the id with a secret key kept in the database (settings). The same person
// always gets the same code, in every file and every download, so files can be put side by side; the code cannot be
// turned back into the id without the key.
function pseudonym(db) {
  const key = db.prepare("SELECT value FROM settings WHERE key = 'pseudonym_key'").get().value;
  return (prefix, id) => (id ? `${prefix}-${crypto.createHmac('sha256', key).update(id).digest('hex').slice(0, 8).toUpperCase()}` : id);
}

// options: anonymous (codes instead of candidate numbers and names; supervisors too).
export function exportCsv(db, kind, delimiter = ',', { anonymous = false } = {}) {
  if (kind === 'codebook') return toCsv(['file', 'column', 'meaning', 'code', 'code_meaning'], codebookRows(), delimiter);
  const code = anonymous ? pseudonym(db) : null;
  // who a row is about: the candidate number and name, or one code
  const whoHead = anonymous ? ['candidate_code'] : ['candidate', 'name'];
  const who = (candidate, name) => (anonymous ? [code('S', candidate)] : [candidate, name]);
  const supervisor = (id) => (anonymous ? code('V', id) : id);
  const rows = db.prepare(
    `SELECT e.owner AS candidate, u.display_name AS name, e.id AS entry_id,
            json_extract(e.payload, '$.performed_on') AS performed_on, json_extract(e.payload, '$.entered_on') AS entered_on,
            json_extract(e.payload, '$.hospital') AS hospital, json_extract(e.payload, '$.procedure') AS procedure,
            json_extract(e.payload, '$.role') AS role, json_extract(e.payload, '$.details') AS details,
            (SELECT json_extract(g.payload, '$.supervisor') FROM ${LIVE_SIGN} ORDER BY g.seq LIMIT 1) AS signed_by,
            (SELECT json_extract(g.payload, '$.ts') FROM ${LIVE_SIGN} ORDER BY g.seq LIMIT 1) AS signed_at
     FROM events e JOIN users u ON u.candidate = e.owner
     WHERE e.type = 'entry' AND ${NOT_VOIDED}
     ORDER BY performed_on, e.owner, e.id`,
  ).all();
  const performed = (r) => r === 'supervised' || r === 'independent';
  const outcomes = followUpOutcomes(db);
  const outcomeOf = (r) => outcomes.get(`${r.candidate}\u0000${r.entry_id}`) || null;

  if (kind === 'entries') {
    // Details and follow-up answers as stored codes (option ids, numbers), one column per question, and the
    // Surgical Apgar added up (empty when a part is missing). The follow-up columns hold the newest answer;
    // followup_on is the day the newest follow-up was known, followup_day how many days after the operation.
    const detailIds = Object.keys(DETAIL_FIELDS);
    const followIds = Object.keys(FOLLOWUP_FIELDS);
    return toCsv(
      [...whoHead, 'entry_id', 'performed_on', 'entered_on', 'hospital', 'procedure_id', 'procedure', 'role_id', 'role', 'performed', 'signed', 'signed_by', 'signed_at',
        ...detailIds, 'surgical_apgar', 'followup_status', ...followIds.map((id) => `followup_${id}`), 'followup_on', 'followup_day'],
      rows.map((r) => {
        const d = r.details ? JSON.parse(r.details) : {};
        const o = outcomeOf(r) || { answers: {}, on: null };
        const status = followUpStatus(outcomeOf(r));
        return [...who(r.candidate, r.name), r.entry_id, r.performed_on, r.entered_on, r.hospital, r.procedure, procName(r.procedure), r.role, roleLabel(r.role, r.procedure),
          performed(r.role) ? 'yes' : 'no', r.signed_by ? 'yes' : 'no', supervisor(r.signed_by), r.signed_at,
          ...detailIds.map((id) => d[id]), surgicalApgar(d), status, ...followIds.map((id) => o.answers[id]), o.on,
          status === 'done' && o.on ? daysFrom(r.performed_on, o.on) : null];
      }),
      delimiter,
    );
  }

  if (kind === 'followups') {
    // "Follow-up changes": a row per answer a follow-up added or changed, the same as "View history" in the app
    // (followUpLog), so the history is not lost when only the newest answer is in Every case. Only cases that are
    // not deleted, and no undone follow-up; a save that changed nothing has no rows. change_no counts the saves that
    // changed something, per case (1 is the first); its rows have the same changed_at. from and to are the stored
    // codes, like the followup_ columns of Every case; from is empty when there was no answer before.
    return toCsv(
      [...whoHead, 'entry_id', 'performed_on', 'procedure_id', 'procedure', 'role_id', 'performed', 'change_no', 'first',
        'changed_at', 'known_on', 'followup_day', 'question', 'question_label', 'from', 'to'],
      rows.flatMap((r) => (outcomeOf(r)?.log || []).flatMap((l, i) => l.changes.map((c) => [
        ...who(r.candidate, r.name), r.entry_id, r.performed_on, r.procedure, procName(r.procedure), r.role, performed(r.role) ? 'yes' : 'no',
        i + 1, l.first ? 'yes' : 'no', l.ts, l.on, l.on ? daysFrom(r.performed_on, l.on) : null,
        c.id, FOLLOWUP_FIELDS[c.id] ? FOLLOWUP_FIELDS[c.id].label : null, c.from, c.to,
      ]))),
      delimiter,
    );
  }

  if (kind === 'progress') return progressCsv(db, rows, { whoHead, who, supervisor }, delimiter);

  // Counts per (group, procedure): by student, or by hospital. With the follow-ups: done, and open (none yet).
  const byHospital = kind === 'hospitals';
  const groups = new Map();
  for (const r of rows) {
    const g = byHospital ? (r.hospital || '(not recorded)') : r.candidate;
    const key = `${g}\u0000${r.procedure}`;
    const x = groups.get(key) || {
      g, name: r.name, procedure: r.procedure, observing: 0, assisting: 0, supervised: 0, independent: 0, signed: 0, done: 0, open: 0, people: new Set(),
    };
    x[r.role] += 1;
    if (r.signed_by) x.signed += 1;
    x[followUpStatus(outcomeOf(r))] += 1;
    x.people.add(r.candidate);
    groups.set(key, x);
  }
  const list = [...groups.values()].sort((a, b) => String(a.g).localeCompare(String(b.g)) || String(a.procedure).localeCompare(String(b.procedure)));
  const counts = (x) => [x.observing, x.assisting, x.supervised, x.independent, x.supervised + x.independent, x.observing + x.assisting + x.supervised + x.independent, x.signed,
    x.done, x.open];
  const countHead = ['observing', 'assisting', 'surgeon_supervised', 'surgeon_independent', 'performed', 'total', 'signed', 'followup_done', 'followup_open'];
  if (!byHospital && anonymous) list.sort((a, b) => code('S', a.g).localeCompare(code('S', b.g)) || String(a.procedure).localeCompare(String(b.procedure))); // not in candidate order
  return byHospital
    ? toCsv(['hospital', 'procedure_id', 'procedure', ...countHead, 'candidates'], list.map((x) => [x.g, x.procedure, procName(x.procedure), ...counts(x), x.people.size]), delimiter)
    : toCsv([...whoHead, 'procedure_id', 'procedure', ...countHead], list.map((x) => [...who(x.g, x.name), x.procedure, procName(x.procedure), ...counts(x)]), delimiter);
}

// Progress per student: a row per target in force (the standard, with what a supervisor changed for the student, as
// core.targets on the tablet), in the order a supervisor sees the procedures: the target, how many performed and
// the share, the other roles, where it comes from (standard or supervisor), and who set it and when. Students
// without targets have no rows.
function progressCsv(db, entries, { whoHead, who, supervisor }, delimiter) {
  const std = standardTargetRows(db);
  const standard = Object.fromEntries(Object.entries(std).map(([id, r]) => [id, r.count]));
  const list = [];
  for (const u of db.prepare("SELECT candidate, display_name AS name FROM users WHERE role = 'student'").all()) {
    const own = ownTargetEvents(db, u.candidate);
    for (const [id, count] of Object.entries(resolveTargets(standard, own))) {
      const mine = own[id] && own[id].count > 0 ? own[id] : null;
      list.push({ candidate: u.candidate, name: u.name, procedure: id, count, from: mine ? 'supervisor' : 'standard',
        by: mine ? supervisor(mine.supervisor) : null, on: String(mine ? mine.ts : std[id].set_at).slice(0, 10) });
    }
  }
  const done = new Map(); // owner + NUL + procedure -> counts per role
  for (const e of entries) {
    const key = `${e.candidate}\u0000${e.procedure}`;
    const c = done.get(key) || { observing: 0, assisting: 0, supervised: 0, independent: 0 };
    c[e.role] += 1;
    done.set(key, c);
  }
  const order = new Map(TARGET_PROCEDURES.map((p, i) => [p.id, i]));
  list.sort((a, b) => who(a.candidate, a.name)[0].localeCompare(who(b.candidate, b.name)[0]) || (order.get(a.procedure) ?? 1e9) - (order.get(b.procedure) ?? 1e9));
  return toCsv(
    [...whoHead, 'procedure_id', 'procedure', 'target', 'performed', 'percent', 'assisting', 'observing', 'target_from', 'target_set_by', 'target_set_on'],
    list.map((x) => {
      const c = done.get(`${x.candidate}\u0000${x.procedure}`) || { observing: 0, assisting: 0, supervised: 0, independent: 0 };
      const perf = c.supervised + c.independent;
      return [...who(x.candidate, x.name), x.procedure, procName(x.procedure), x.count, perf, Math.round((perf / x.count) * 100),
        c.assisting, c.observing, x.from, x.by, x.on];
    }),
    delimiter,
  );
}

// What every column of the other files means, and every code in them, made from config.js so it is never out of
// date. Rows: file, column, meaning, code, code_meaning (a coded column has a row per code).
function codebookRows() {
  const out = [];
  const add = (file, column, meaning) => out.push([file, column, meaning, null, null]);
  const codes = (file, column, options) => { for (const [code, label] of options) out.push([file, column, null, code, label]); };
  const all = 'all files';
  add(all, '', 'Only cases that are not deleted. Every file is made at the moment of downloading.');
  add(all, 'candidate', 'The candidate\'s candidate number (the files with names).');
  add(all, 'name', 'The candidate\'s name, if an administrator has set one (the files with names).');
  add(all, 'candidate_code', 'Instead of candidate and name in the anonymous files: S- and 8 characters. The same candidate always has the same code, in every file and download.');
  add(all, 'performed', 'Surgeon, supervised or Surgeon, independent (for a delivery: delivered, supervised or alone): the candidate did it.');
  add(all, 'followup_*', 'The follow-up can be added and changed at any time after the case (no time limit since version 0.15.0). done: it has answers. open: none yet. How late the newest answer came is in followup_day (Every case).');
  add(all, '', 'The same operation can be logged by several candidates (one operating, one assisting), each with their own follow-up. Nothing links them. To count patients or outcomes, use only the cases with performed = yes.');

  add('progress', '', 'A row per target a candidate has: the standard targets for every candidate, set by an administrator, with what a supervisor changed for that candidate (candidates without targets have no rows).');
  add('progress', 'procedure_id', 'The id of the procedure. It never changes, so use it to count or to join files.');
  add('progress', 'procedure', 'The name of the procedure.');
  add('progress', 'target', 'How many the candidate should perform (as surgeon). The newest target counts.');
  add('progress', 'performed', 'How many the candidate has performed (surgeon supervised or independent).');
  add('progress', 'percent', 'performed out of target, in per cent (can be more than 100).');
  add('progress', 'assisting', 'How many the candidate assisted.');
  add('progress', 'observing', 'How many the candidate observed.');
  add('progress', 'target_from', 'Where the target comes from.');
  codes('progress', 'target_from', [['standard', 'The standard target for every candidate, set by an administrator'], ['supervisor', 'Set by a supervisor for this candidate (different from the standard)']]);
  add('progress', 'target_set_by', 'The supervisor who set the target (a code, V- and 8 characters, in the anonymous file). Empty for a standard target.');
  add('progress', 'target_set_on', 'The day it was set.');

  for (const file of ['procedures', 'hospitals']) {
    add(file, '', file === 'procedures' ? 'A row per candidate and procedure.' : 'A row per hospital and procedure.');
    add(file, 'observing / assisting / surgeon_supervised / surgeon_independent', 'How many cases in each role.');
    add(file, 'performed', 'surgeon_supervised + surgeon_independent.');
    add(file, 'total', 'All cases.');
    add(file, 'signed', 'How many a supervisor has signed.');
    add(file, 'followup_done / followup_open', 'How many cases have a follow-up, and how many have none yet (see followup_*).');
    if (file === 'hospitals') add(file, 'candidates', 'How many candidates logged it there.');
  }

  const e = 'entries';
  add(e, '', 'Every case: a row per case.');
  add(e, 'entry_id', 'The case\'s own id (made on the tablet).');
  add(e, 'performed_on', 'The day it was done, as the candidate says.');
  add(e, 'entered_on', 'The day it was logged (from the tablet).');
  add(e, 'hospital', 'Where it was done, as chosen by the candidate.');
  add(e, 'procedure_id', 'The id of the procedure. It never changes, so use it to count or to join files.');
  add(e, 'procedure', 'The name of the procedure.');
  add(e, 'role_id', 'What the candidate did, as a code that never changes. Use it to count.');
  codes(e, 'role_id', [['observing', 'Observed'], ['assisting', 'Assisted'], ['supervised', 'Surgeon, supervised (delivered, supervised)'], ['independent', 'Surgeon, independent (delivered alone)']]);
  add(e, 'role', 'What the candidate did, in words (the words may change; role_id does not).');
  add(e, 'signed', 'yes when a supervisor has signed it.');
  add(e, 'signed_by', 'The supervisor who signed it (a code, V- and 8 characters, in the anonymous file).');
  add(e, 'signed_at', 'When it was signed (the server\'s clock).');
  // A question no longer asked (retired in config.js) says so: its column is only filled in older cases.
  const retired = (f) => (!f.retired ? '' : ` ${typeof f.retired === 'string' ? f.retired : 'No longer asked (from the first test version); only in older cases.'}`);
  const question = (prefix, fields, id) => {
    const f = fields[id];
    const col = `${prefix}${id}`;
    if (f.number) add(e, col, `${f.label}: a whole number from ${f.number.min} to ${f.number.max}. Empty: not answered.${retired(f)}`);
    else {
      add(e, col, `${f.label}. Empty: not answered (or not asked for this procedure).${retired(f)}`);
      codes(e, col, f.options);
    }
  };
  const names = (ids) => ids.map(procName).join(', ');
  add(e, '', `Not asked for every procedure. sex: not asked for gynaecology and obstetrics (female) or for ${names(MALE_ONLY)} (male). hernia_technique: only ${names(ASK_TECHNIQUE)}. mesh: only ${names(ASK_MESH)}. Until version 0.18 small procedures (such as wound cleaning and dressing, plaster cast, induction of labour) asked no operation time and no Surgical Apgar; since 0.19 every operation asks the same.`);
  for (const id of Object.keys(DETAIL_FIELDS)) question('', DETAIL_FIELDS, id);
  add(e, 'surgical_apgar', 'Surgical Apgar score, 0 to 10, from blood loss, lowest mean arterial pressure and lowest heart rate. Empty when a part is missing.');
  add(e, 'followup_status', 'done or open (see followup_* under all files).');
  for (const id of Object.keys(FOLLOWUP_FIELDS)) question('followup_', FOLLOWUP_FIELDS, id);
  add(e, 'followup_on', 'The day the follow-up was last changed (a save that changed nothing does not count). A later answer to the same question replaces an earlier one; every change is kept and shown in the app under "View history".');
  add(e, 'followup_day', 'How many days after the operation that was. There is no time limit, so a high number means the answers came late. Every earlier answer is in Follow-up changes.');

  const f = 'followups';
  add(f, '', 'Follow-up changes: a row per follow-up answer that was added or changed, oldest first per case, the same as "View history" in the app. Every case has only the newest answers; this file has how they came about. Join the two files on entry_id. A save that changed nothing has no rows; an undone follow-up and a deleted case are left out.');
  add(f, 'entry_id', 'The case (the same id as in Every case).');
  for (const c of ['performed_on', 'procedure_id', 'procedure', 'role_id']) add(f, c, 'The case, as in Every case.');
  add(f, 'change_no', 'Which save of this case\'s follow-up it was: 1 for the first, 2 for the next save that changed something, and so on. The rows of one save have the same change_no and changed_at.');
  add(f, 'first', 'yes for the first save (the follow-up was added), no for a later change.');
  add(f, 'changed_at', 'When it was saved, date and time from the tablet\'s clock (UTC).');
  add(f, 'known_on', 'The day it was saved on the tablet (the day the candidate says it was known).');
  add(f, 'followup_day', 'How many days after the operation (the birth, for a delivery that is not an operation) known_on was.');
  add(f, 'question', 'The question, as the id in the followup_ columns of Every case (followup_ + question). Its codes are explained there.');
  add(f, 'question_label', 'The question in words (the words may change; question does not).');
  add(f, 'from', 'The answer before this change, as a code. Empty: there was none (or it was no longer shown, like the days until death after "Died" was changed to "Alive").');
  add(f, 'to', 'The answer after this change, as a code.');
  return out;
}

// ---- events -------------------------------------------------------------------

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ROLE_IDS = ['observing', 'assisting', 'supervised', 'independent'];
const idOk = (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(s);

// Keeps only answers to known questions (DETAIL_FIELDS or FOLLOWUP_FIELDS in config.js) with an allowed value:
// an option id from the list, or a whole number in range. Anything else is left out, so free text never gets in.
// Returns null when nothing is left.
export function cleanAnswers(fields, answers) {
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return null;
  const out = {};
  for (const [id, f] of Object.entries(fields)) {
    if (!Object.hasOwn(answers, id)) continue;
    const v = answers[id];
    if (f.number) {
      if (Number.isInteger(v) && v >= f.number.min && v <= f.number.max) out[id] = v;
    } else if (f.options.some(([o]) => o === v)) out[id] = v;
  }
  return Object.keys(out).length ? out : null;
}

// The server stores only whitelisted fields, and always stamps the owner's account id
// itself: a client cannot write entries for someone else. Students cannot write
// signatures at all: those are created by the server when a supervisor signs.
export function validateEvent(ev, candidate) {
  if (!ev || typeof ev !== 'object') return { reason: 'not an object' };
  if (!idOk(ev.id)) return { reason: 'bad id' };
  if (typeof ev.ts !== 'string' || ev.ts.length > 32 || Number.isNaN(Date.parse(ev.ts))) return { reason: 'bad ts' };
  const base = { id: ev.id, type: ev.type, ts: ev.ts };

  if (ev.type === 'entry') {
    if (typeof ev.procedure !== 'string' || !/^[a-z0-9_]{1,40}$/.test(ev.procedure)) return { reason: 'bad procedure' };
    if (!ROLE_IDS.includes(ev.role)) return { reason: 'bad role' };
    if (!DATE.test(ev.performed_on) || !DATE.test(ev.entered_on)) return { reason: 'bad date' };
    if (typeof ev.hospital !== 'string' || ev.hospital.length > 100) return { reason: 'bad hospital' };
    // A wrong detail answer is dropped rather than refusing the whole entry: the entry itself is worth more.
    const details = cleanAnswers(DETAIL_FIELDS, ev.details);
    // ms_to_log and online, sent by apps older than 0.13.0, are no longer stored (usage is not measured).
    return {
      clean: {
        ...base, student: candidate, hospital: ev.hospital, procedure: ev.procedure, role: ev.role,
        performed_on: ev.performed_on, entered_on: ev.entered_on, schema: 1, ...(details ? { details } : {}),
      },
    };
  }
  if (ev.type === 'void') {
    if (!idOk(ev.target)) return { reason: 'bad target' };
    return { clean: { ...base, target: ev.target } };
  }
  if (ev.type === 'followup') {
    if (!idOk(ev.target)) return { reason: 'bad target' };
    if (!DATE.test(ev.known_on)) return { reason: 'bad date' };
    const answers = cleanAnswers(FOLLOWUP_FIELDS, ev.answers);
    if (!answers) return { reason: 'bad answers' };
    return { clean: { ...base, target: ev.target, known_on: ev.known_on, answers } };
  }
  if (ev.type === 'sign') return { reason: 'sign_not_allowed' };
  if (ev.type === 'unsign') return { reason: 'unsign_not_allowed' }; // only an administrator removes a signature (removeSignature)
  if (ev.type === 'target') return { reason: 'target_not_allowed' }; // only a supervisor sets targets (setTargets)
  return { reason: 'unknown type' };
}

// Returns 1 if stored, 0 if this owner already had an event with that id.
export function insertEvent(db, owner, ev, receivedAt) {
  return db.prepare('INSERT OR IGNORE INTO events (owner, id, type, target, payload, received_at) VALUES (?, ?, ?, ?, ?, ?)')
    .run(owner, ev.id, ev.type, ev.target ?? null, JSON.stringify(ev), receivedAt).changes;
}

const hasEvent = (db, owner, type, target) =>
  !!db.prepare('SELECT 1 FROM events WHERE owner = ? AND type = ? AND target = ?').get(owner, type, target);

// The signature that stands on an entry: its 'sign' event (the first, if there were ever two), or null. A signature
// that an administrator removed (an 'unsign' event pointing at the sign event's id) no longer counts.
export function liveSign(db, owner, entryId) {
  const row = db.prepare(
    `SELECT g.payload FROM events g WHERE g.owner = ? AND g.type = 'sign' AND g.target = ?
       AND NOT EXISTS (SELECT 1 FROM events u WHERE u.owner = g.owner AND u.type = 'unsign' AND u.target = g.id)
     ORDER BY g.seq LIMIT 1`,
  ).get(owner, entryId);
  return row ? JSON.parse(row.payload) : null;
}

// An entry that a supervisor has signed can no longer be deleted by the student (until an administrator removes the
// signature).
export const isSigned = (db, owner, entryId) => !!liveSign(db, owner, entryId);

// A request that cannot be carried out as given (the server turns it into a 400 with this message).
export class InputError extends Error {}

// ---- targets ------------------------------------------------------------------
// The standard targets are for every student, set by an administrator (the table standard_targets; the newest row
// per procedure counts, 0 removes it). A supervisor can give one student a different target: a 'target' event in the
// student's own events (newest per procedure wins). In such an event `count` > 0 is the student's own target, `none`
// (with count 0) is "no target for this student, whatever the standard says", and count 0 alone is "no own target":
// the standard applies, if there is one (so a target removed before 0.18.0 follows the standard). core.targets on the
// tablet works it out the same way.

// The latest standard row per procedure that still has a target: { procedure: { count, set_by, set_at } }.
export function standardTargetRows(db) {
  const out = {};
  for (const r of db.prepare('SELECT procedure, count, set_by, set_at FROM standard_targets ORDER BY seq').all()) {
    if (r.count > 0) out[r.procedure] = { count: r.count, set_by: r.set_by, set_at: r.set_at }; else delete out[r.procedure];
  }
  return out;
}

// The standard targets now in force, { procedure: number }. Sent with every sync, so a tablet has them offline.
export const standardTargets = (db) => Object.fromEntries(Object.entries(standardTargetRows(db)).map(([id, r]) => [id, r.count]));

// The newest 'target' event per procedure of one student, { procedure: event }.
function ownTargetEvents(db, owner) {
  const out = {};
  for (const r of db.prepare("SELECT payload FROM events WHERE owner = ? AND type = 'target' ORDER BY seq").all(owner)) {
    const e = JSON.parse(r.payload);
    out[e.procedure] = e;
  }
  return out;
}

// The targets in force from the standard and a student's own target events (see above), { procedure: number }.
function resolveTargets(standard, own) {
  const out = { ...standard };
  for (const [id, e] of Object.entries(own)) {
    if (e.count > 0) out[id] = e.count;
    else if (e.none) delete out[id];
  }
  return out;
}

// The targets now in force for a student, { procedure: number }: the standard, with the supervisor's changes.
export const currentTargets = (db, owner, standard = standardTargets(db)) => resolveTargets(standard, ownTargetEvents(db, owner));

// How much of the targets is reached, 0 to 1 (null without targets): the cases performed (supervised or independent),
// each procedure counted only up to its target, out of the sum of the targets. The same as core.targetCount on the
// tablet for this month. performed: { procedure: how many performed }. A candidate's row on a supervisor's My candidates
// and an administrator's Overview (since 0.20.14).
export function targetShare(targets, performed) {
  const goal = Object.values(targets).reduce((n, t) => n + t, 0);
  if (!goal) return null;
  return Object.entries(targets).reduce((n, [id, t]) => n + Math.min(performed[id] || 0, t), 0) / goal;
}

// The cases each procedure was performed (supervised or independent) by one student, not counting deleted ones.
export function performedByProcedure(db, owner) {
  const rows = db.prepare(
    `SELECT json_extract(e.payload, '$.procedure') AS procedure, COUNT(*) AS n FROM events e
     WHERE e.owner = ? AND e.type = 'entry' AND json_extract(e.payload, '$.role') IN ('supervised', 'independent') AND ${NOT_VOIDED}
     GROUP BY procedure`,
  ).all(owner);
  return Object.fromEntries(rows.map((r) => [r.procedure, r.n]));
}

// { procedure id: number } as sent by a supervisor or an administrator. All or nothing: one unknown procedure or a
// number out of range refuses the whole request.
function checkTargets(targets) {
  if (!targets || typeof targets !== 'object' || Array.isArray(targets)) throw new InputError('No targets were sent.');
  const known = new Set(TARGET_PROCEDURES.map((p) => p.id));
  const entries = Object.entries(targets);
  if (!entries.length) throw new InputError('No targets were sent.');
  if (entries.length > known.size) throw new InputError('Too many targets.');
  for (const [id, n] of entries) {
    if (!known.has(id)) throw new InputError('Unknown procedure.');
    if (!Number.isInteger(n) || n < 0 || n > MAX_TARGET) throw new InputError(`A target must be a whole number from 0 to ${MAX_TARGET}.`);
  }
  return entries;
}

// Sets targets for a student on behalf of a supervisor. The caller has already checked that the supervisor is
// assigned to `owner`. `targets` is { procedure id: number }: the target the student should have, 0 for none. Only
// what differs from the target in force is stored, as a 'target' event in the student's own events, so the student's
// tablet gets it with its next sync (like a signature). The same number as the standard means "follow the standard"
// (count 0), so a later change of the standard reaches this student too; 0 where there is a standard is `none`.
// Returns the procedure ids that changed.
export function setTargets(db, supervisor, owner, targets, nowIso) {
  const entries = checkTargets(targets);
  const standard = standardTargets(db);
  const now = currentTargets(db, owner, standard);
  const changed = entries.filter(([id, n]) => (now[id] || 0) !== n).map(([id]) => id);
  db.exec('BEGIN');
  try {
    for (const id of changed) {
      const n = targets[id];
      const as = standard[id] && n === standard[id] ? { count: 0 } : standard[id] && n === 0 ? { count: 0, none: true } : { count: n };
      insertEvent(db, owner, {
        id: crypto.randomUUID(), type: 'target', ts: nowIso, procedure: id, ...as,
        supervisor: supervisor.id, supervisor_name: supervisor.name || supervisor.id,
      }, nowIso);
    }
    if (changed.length) logAudit(db, supervisor.id, 'set_targets', owner, `${changed.length}`, new Date(nowIso));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return changed;
}

// Sets the standard targets for every student, on behalf of an administrator. `targets` as for setTargets, 0
// removing a standard target. Only what changes is stored (a row each); students whose supervisor set a different
// target keep it. Returns the procedure ids that changed.
export function setStandardTargets(db, actor, targets, nowIso) {
  const entries = checkTargets(targets);
  const now = standardTargets(db);
  const changed = entries.filter(([id, n]) => (now[id] || 0) !== n).map(([id]) => id);
  db.exec('BEGIN');
  try {
    const add = db.prepare('INSERT INTO standard_targets (procedure, count, set_by, set_at) VALUES (?, ?, ?, ?)');
    for (const id of changed) add.run(id, targets[id], actor, nowIso);
    if (changed.length) logAudit(db, actor, 'set_standard_targets', null, `${changed.length}`, new Date(nowIso));
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return changed;
}

// Removes the signature on one entry, on behalf of an administrator (since 0.20.36): nothing is deleted, an 'unsign'
// event is added to the student's events, pointing at the sign event (target), with the entry and who removed it.
// The tablets get it with their next sync, and the case is "Not signed yet" again: a supervisor can sign it again and
// the student can delete it. Returns the sign event that was withdrawn, or null when the entry has no signature.
export function removeSignature(db, actor, owner, entryId, nowIso) {
  if (!idOk(entryId)) return null;
  db.exec('BEGIN');
  try {
    const sign = liveSign(db, owner, entryId);
    if (sign) {
      insertEvent(db, owner, { id: crypto.randomUUID(), type: 'unsign', ts: nowIso, target: sign.id, entry: entryId, admin: actor }, nowIso);
      logAudit(db, actor, 'unsign', owner, sign.supervisor, new Date(nowIso));
    }
    db.exec('COMMIT');
    return sign;
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}

// Signs entries on behalf of a supervisor. The caller has already checked that the
// supervisor is assigned to `owner`. Returns { signed: [ids], skipped: [{id, reason}] }.
export function signEntries(db, supervisor, owner, ids, nowIso) {
  const out = { signed: [], skipped: [] };
  const seen = new Set();
  db.exec('BEGIN');
  try {
    for (const id of ids) {
      if (!idOk(id)) { out.skipped.push({ id: String(id).slice(0, 64), reason: 'bad id' }); continue; }
      if (seen.has(id)) continue;
      seen.add(id);
      if (!db.prepare("SELECT 1 FROM events WHERE owner = ? AND id = ? AND type = 'entry'").get(owner, id)) {
        out.skipped.push({ id, reason: 'not found' });
      } else if (hasEvent(db, owner, 'void', id)) {
        out.skipped.push({ id, reason: 'deleted by the candidate' });
      } else if (isSigned(db, owner, id)) {
        out.skipped.push({ id, reason: 'already signed' });
      } else {
        insertEvent(db, owner, {
          id: crypto.randomUUID(), type: 'sign', ts: nowIso, target: id,
          supervisor: supervisor.id, supervisor_name: supervisor.name || supervisor.id,
        }, nowIso);
        out.signed.push(id);
      }
    }
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return out;
}
