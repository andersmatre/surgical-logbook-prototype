import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import * as core from '../core.js';

test.beforeEach(async () => { await core.wipeAll(); });

const base = { student: 'S01', hospital: 'Masanga Hospital' };

test('a signature an administrator removed no longer counts; a new one does', () => {
  const ts = '2026-11-01T10:00:00.000Z';
  const e = { id: 'eeeeeeee-0000-4000-8000-000000000001', type: 'entry', ts, procedure: 'cs', role: 'supervised', performed_on: '2026-11-01', entered_on: '2026-11-01' };
  const s1 = { id: 'aaaaaaaa-0000-4000-8000-000000000001', type: 'sign', ts, target: e.id, supervisor: 'SUP-ANNA', supervisor_name: 'Dr Anna' };
  const un = { id: 'bbbbbbbb-0000-4000-8000-000000000001', type: 'unsign', ts, target: s1.id, entry: e.id, admin: 'ADMIN-ONE' };
  const s2 = { id: 'aaaaaaaa-0000-4000-8000-000000000002', type: 'sign', ts, target: e.id, supervisor: 'SUP-BEN', supervisor_name: 'Dr Ben' };
  assert.equal(core.derive([e, s1])[0].sign.supervisor, 'SUP-ANNA');
  assert.equal(core.derive([e, s1, un])[0].sign, null, 'removed: not signed');
  assert.equal(core.derive([e, s1, un, s2])[0].sign.supervisor, 'SUP-BEN', 'signed again');
});

test('logging, voiding and signing derive the right state', async () => {
  const a = await core.logEntry({ ...base, procedure: 'cs', role: 'independent' });
  const b = await core.logEntry({ ...base, procedure: 'cs', role: 'observing' });
  const c = await core.logEntry({ ...base, procedure: 'appendectomy', role: 'supervised' });
  await core.voidEntry(b.id);
  // signatures are made by a supervisor on the server and arrive with the sync
  await core.addPulled([{ id: 'aaaaaaaa-5151-4000-8000-000000000001', type: 'sign', ts: new Date().toISOString(), target: a.id, supervisor: 'SUP-ANNA', supervisor_name: 'Dr Anna' }]);

  const events = await core.allEvents();
  assert.equal(events.length, 5); // 3 entries + 1 void + 1 sign: nothing was edited or removed
  const entries = core.derive(events);
  assert.equal(entries.length, 2);
  assert.equal(entries.find((e) => e.id === a.id).sign.supervisor_name, 'Dr Anna');
  assert.equal(entries.find((e) => e.id === c.id).sign, null);

  const p = core.progress(entries);
  assert.equal(p.cs.performed, 1);
  assert.equal(p.cs.observing, 0); // the voided one is gone
  assert.equal(p.appendectomy.performed, 1);

  const m = core.metrics(events);
  assert.equal(m.entries_total, 3);
  assert.equal(m.entries_active, 2);
  assert.equal(m.entries_voided, 1);
  assert.equal(m.entries_signed, 1);
  // How the app is used is not measured: no seconds to log, offline flag or undo count anywhere.
  assert.equal(events[0].ms_to_log, undefined);
  assert.equal(events[0].online, undefined);
  assert.deepEqual(Object.keys(m).filter((k) => /ms|offline|undo|open/.test(k)), []);
});

test('late entries are flagged and "this week" is Monday to Sunday, like "This week" in History', async () => {
  const today = new Date();
  const old = new Date(today); old.setDate(old.getDate() - 20);
  await core.logEntry({ ...base, procedure: 'cs', role: 'independent' });
  await core.logEntry({ ...base, procedure: 'cs', role: 'supervised', performed_on: core.localDateISO(old) });
  const entries = core.derive(await core.allEvents());
  assert.equal(core.metrics(await core.allEvents()).late_entries, 1);
  assert.equal(core.weekEntries(entries).length, 1);
  assert.equal(core.progress(entries).cs.performed, 2, 'progress counts the old entry too');
  // Thursday 12 Nov 2026: the week began on Monday 9 Nov; Sunday 8 Nov is last week, though it is within 7 days
  const on = (performed_on) => ({ performed_on });
  assert.deepEqual(core.weekEntries([on('2026-11-09'), on('2026-11-12'), on('2026-11-08'), on('2026-11-06')], '2026-11-12').map((e) => e.performed_on),
    ['2026-11-09', '2026-11-12']);
  // How late a case was logged: the next morning is 1 day; a supervisor is told from LATE_DAYS (7) on
  assert.equal(core.daysLate({ performed_on: '2026-11-01', entered_on: '2026-11-02' }), 1);
  assert.equal(core.daysLate({ performed_on: '2026-11-01', entered_on: '2026-11-08' }), 7);
  assert.equal(core.LATE_DAYS, 7);
});

test('sync bookkeeping: only events the server has not confirmed count as unsynced', async () => {
  const a = await core.logEntry({ ...base, procedure: 'cs', role: 'observing' });
  await core.logEntry({ ...base, procedure: 'cs', role: 'assisting' });
  let events = await core.allEvents();
  assert.equal(core.unsyncedCount(events, await core.sentIds()), 2);
  await core.markSent([a.id]);
  assert.equal(core.unsyncedCount(events, await core.sentIds()), 1);
});

test('events pulled from the server are stored once and count as already sent', async () => {
  const fromServer = [
    { id: 'aaaaaaaa-0000-4000-8000-000000000001', type: 'entry', ts: '2026-10-01T08:00:00.000Z', student: 'S001', hospital: 'Bo Government Hospital', procedure: 'cs', role: 'independent', performed_on: '2026-10-01', entered_on: '2026-10-01', ms_to_log: 3000, online: true, schema: 1 },
    { id: 'aaaaaaaa-0000-4000-8000-000000000002', type: 'entry', ts: '2026-10-02T08:00:00.000Z', student: 'S001', hospital: 'Bo Government Hospital', procedure: 'appendectomy', role: 'observing', performed_on: '2026-10-02', entered_on: '2026-10-02', ms_to_log: 3000, online: true, schema: 1 },
  ];
  assert.equal(await core.addPulled(fromServer), 2);
  assert.equal(await core.addPulled(fromServer), 0); // the same events again: nothing new
  const events = await core.allEvents();
  assert.equal(events.length, 2);
  assert.equal(core.unsyncedCount(events, await core.sentIds()), 0);
  assert.equal(core.derive(events).length, 2);
});

test('each candidate has a separate local database', async () => {
  core.useUser('S001');
  await core.wipeAll();
  await core.logEntry({ ...base, procedure: 'cs', role: 'observing' });
  assert.equal((await core.allEvents()).length, 1);

  core.useUser('S002');
  await core.wipeAll();
  assert.equal((await core.allEvents()).length, 0); // S002 does not see S001's entry
  await core.logEntry({ ...base, student: 'S002', procedure: 'laparotomy', role: 'assisting' });

  core.useUser('S001');
  assert.equal((await core.allEvents()).length, 1);
  await core.wipeAll(); // logging out S001 leaves S002 alone
  core.useUser('S002');
  assert.equal((await core.allEvents()).length, 1);
  await core.wipeAll();
  core.useUser('default-test-user');
});

test('History groups entries by the week they were done (Monday to Sunday), newest first', () => {
  const e = (id, performed_on) => ({ id, performed_on });
  // as derive() gives them: newest logged first; c was logged last but done in September
  const groups = core.byWeek([e('c', '2026-09-30'), e('b', '2026-11-02'), e('a', '2026-11-02'), e('s', '2026-11-08'),
    e('o', '2026-11-01'), e('d', '2026-10-15'), e('x', '2025-12-01')]);
  assert.deepEqual(groups.map((g) => [g.week, g.entries.map((x) => x.id)]),
    [['2026-11-02', ['s', 'b', 'a']], ['2026-10-26', ['o']], ['2026-10-12', ['d']], ['2026-09-28', ['c']], ['2025-12-01', ['x']]],
    'Sunday ends the week; newest day first; the same day keeps its order');
  assert.equal(core.weekStart('2026-03-30'), '2026-03-30', 'a Monday is its own week start, also around summer time');
  assert.equal(core.weekStart('2026-03-29'), '2026-03-23');
  assert.equal(core.fmtWeek('2026-11-02', '2026-11-05'), 'This week');
  assert.equal(core.fmtWeek('2026-10-26', '2026-11-08'), 'Last week', 'on a Sunday too');
  assert.equal(core.fmtWeek('2026-10-26', '2026-11-09'), '26 Oct – 1 Nov', 'across a month');
  assert.equal(core.fmtWeek('2026-10-12', '2026-11-05'), '12 – 18 Oct', 'inside a month');
  assert.equal(core.fmtWeek('2025-12-29', '2026-11-05'), '29 Dec – 4 Jan', 'ends this year: no year');
  assert.equal(core.fmtWeek('2025-12-01', '2026-11-05'), '1 – 7 Dec 2025', 'an earlier year: with the year');
});

test('targets: the newest target event for a procedure wins, and 0 removes it', () => {
  const t = (procedure, count, ts) => ({ id: `${procedure}-${ts}`, type: 'target', procedure, count, ts });
  assert.deepEqual(core.targets([]), {}, 'none set');
  assert.deepEqual(core.targets([
    t('cs', 30, '2026-11-01T10:00:00Z'), t('appendectomy', 10, '2026-11-01T10:00:00Z'),
    t('cs', 20, '2026-11-03T09:00:00Z'), // changed later, for example by a second supervisor
    t('appendectomy', 0, '2026-11-04T09:00:00Z'), // removed
    { id: 'e1', type: 'entry', procedure: 'cs', role: 'independent', ts: '2026-11-05T09:00:00Z' }, // other events are ignored
  ]), { cs: 20 });
  assert.deepEqual(core.targets([t('cs', 20, '2026-11-03T09:00:00Z'), t('cs', 30, '2026-11-01T10:00:00Z')]), { cs: 20 }, 'by time, not by order in the list');
});

test('targets: the standard for every candidate, with what a supervisor changed for this candidate', () => {
  const t = (procedure, count, ts, over = {}) => ({ id: `${procedure}-${ts}`, type: 'target', procedure, count, ts, ...over });
  const standard = { cs: 20, appendectomy: 10, laparotomy: 5 };
  assert.deepEqual(core.targets([], standard), standard, 'no own targets: the standard');
  assert.deepEqual(core.targets([], undefined), {}, 'no standard sent yet (an older server)');
  assert.deepEqual(core.targets([
    t('cs', 30, '2026-11-01T10:00:00Z'), // the student's own target
    t('appendectomy', 0, '2026-11-01T10:00:00Z', { none: true }), // no target for this student
    t('laparotomy', 8, '2026-11-01T10:00:00Z'), t('laparotomy', 0, '2026-11-02T10:00:00Z'), // back to the standard
    t('hernia_ing', 4, '2026-11-01T10:00:00Z'), // a target the standard does not have
  ], standard), { cs: 30, laparotomy: 5, hernia_ing: 4 });
});

test('wipeAll removes everything', async () => {
  await core.setMeta('profile', { student: 'S01', hospital: 'Masanga Hospital' });
  await core.logEntry({ ...base, procedure: 'cs', role: 'observing' });
  assert.equal((await core.allEvents()).length, 1);

  await core.wipeAll();
  assert.equal((await core.allEvents()).length, 0);
  assert.equal(await core.getMeta('profile'), null);
});

test('dropEvent removes one event from the log and from the sent list', async () => {
  const a = await core.logEntry({ ...base, procedure: 'cs', role: 'observing' });
  const v = await core.voidEntry(a.id);
  await core.markSent([v.id]);
  await core.dropEvent(v.id);
  const events = await core.allEvents();
  assert.deepEqual(events.map((e) => e.id), [a.id]);
  assert.equal((await core.sentIds()).has(v.id), false);
  assert.equal(core.derive(events).length, 1); // the entry is back
});

test('details are stored with the entry; follow-ups are added on top, newest answer wins, and can be undone', async () => {
  const a = await core.logEntry({ ...base, procedure: 'cs', role: 'independent', details: { anaesthesia: 'spinal', duration_min: 40 } });
  const b = await core.logEntry({ ...base, procedure: 'cs', role: 'assisting', details: {} });
  assert.deepEqual(a.details, { anaesthesia: 'spinal', duration_min: 40 });
  assert.equal('details' in b, false, 'no answers, no details field');

  const f1 = await core.addFollowUp(a.id, { mother: 'alive', baby: 'alive' });
  await new Promise((r) => setTimeout(r, 5)); // a later ts
  await core.addFollowUp(a.id, { baby: 'died' });
  const wrong = await core.addFollowUp(b.id, { complication: 'bleeding' });
  await core.voidEntry(wrong.id); // Undo
  assert.equal(f1.known_on, core.localDateISO());

  const events = await core.allEvents();
  assert.equal(events.filter((e) => e.type === 'entry').length, 2, 'the entries themselves never change');
  const entries = core.derive(events);
  const ea = entries.find((e) => e.id === a.id);
  assert.deepEqual(ea.outcome, { mother: 'alive', baby: 'died' });
  assert.equal(ea.followups.length, 2);
  assert.deepEqual(entries.find((e) => e.id === b.id).outcome, {}, 'the undone follow-up is gone');
  assert.equal(entries.length, 2, 'voiding a follow-up does not remove the entry');

  const { DETAIL_FIELDS, FOLLOWUP_FIELDS } = await import('../config.js');
  assert.equal(core.answersText(DETAIL_FIELDS, ea.details), 'Anaesthesia: Spinal or epidural · Operation time: 40 minutes');
  assert.equal(core.answersText(FOLLOWUP_FIELDS, ea.outcome), 'Mother: Alive · Baby: Died after birth');
  assert.equal(core.answersText(DETAIL_FIELDS, undefined), '');

  assert.equal(core.followUpOpen, undefined, 'a follow-up has no time limit any more (since 0.15.0)');

  const m = core.metrics(events);
  assert.equal(m.entries_with_details, 1);
  assert.equal(m.followups, 3);
});

test('batches: candidates who began in the same month together, the newest first, other numbers last', async () => {
  const { batchOf } = await import('../config.js');
  assert.deepEqual(batchOf('1997-03D'), { id: '1997-03', year: 1997, month: 3 });
  assert.deepEqual(batchOf('2015-11AB'), { id: '2015-11', year: 2015, month: 11 });
  for (const c of ['CC1234', '1997-13D', '1997-03', '97-03D', 'SUP-ANNA', '']) assert.equal(batchOf(c), null, `${c} is no batch`);
  const groups = core.byBatch(['CC1001', '1997-03D', '1998-09A', '1997-03E', 'SUP-ANNA'].map((candidate) => ({ candidate })));
  assert.deepEqual(groups.map((g) => [g.batch && g.batch.id, g.list.map((x) => x.candidate)]),
    [['1998-09', ['1998-09A']], ['1997-03', ['1997-03D', '1997-03E']], [null, ['CC1001', 'SUP-ANNA']]]);
  assert.deepEqual(core.byBatch([]), []);
});

test('over time: cases per month, the months a chart shows, the periods to choose and the share of the targets', () => {
  const e = (performed_on, role, procedure = 'cs') => ({ performed_on, role, procedure });
  const list = [e('2026-01-05', 'supervised'), e('2026-01-20', 'observing'), e('2026-03-01', 'independent'),
    e('2025-06-01', 'independent', 'appendectomy'), e('2025-06-02', 'assisting', 'appendectomy'), e(null, 'supervised')];
  const counts = core.byMonth(list);
  assert.deepEqual(counts, {
    '2026-01': { total: 2, performed: 1, observing: 1, assisting: 0, supervised: 1, independent: 0 },
    '2026-03': { total: 1, performed: 1, observing: 0, assisting: 0, supervised: 0, independent: 1 },
    '2025-06': { total: 2, performed: 1, observing: 0, assisting: 1, supervised: 0, independent: 1 },
  }, 'only months with a case; no date: left out; every role apart too (observing and assisting since 0.20.33)');
  // the server's table for the Graphs page: a row counts n cases
  assert.deepEqual(core.byMonth([{ procedure: 'cs', role: 'supervised', month: '2026-01', n: 3 }, { procedure: 'cs', role: 'assisting', month: '2026-01', n: 2 }]),
    { '2026-01': { total: 5, performed: 3, observing: 0, assisting: 2, supervised: 3, independent: 0 } });
  // which cases a graph counts: the procedures (all, surgeries, deliveries, a heading, one procedure) and the role
  const kinds = [{ procedure: 'cs', role: 'supervised' }, { procedure: 'normal_delivery', role: 'observing' }, { procedure: 'ing_hernia', role: 'assisting' }, { procedure: 'appendectomy', role: 'independent' }];
  const pick = (p, r) => kinds.filter(core.caseFilter(p, r)).map((x) => x.procedure);
  assert.deepEqual(pick('all', 'all'), ['cs', 'normal_delivery', 'ing_hernia', 'appendectomy']);
  assert.deepEqual(pick('surgery'), ['cs', 'ing_hernia', 'appendectomy'], 'a caesarean is an operation too');
  assert.deepEqual(pick('delivery'), ['cs', 'normal_delivery'], 'and a way of giving birth');
  assert.deepEqual(pick('h_hernia'), ['ing_hernia'], 'a heading: its kinds');
  assert.deepEqual(pick('appendectomy'), ['appendectomy']);
  assert.deepEqual(pick('all', 'performed'), ['cs', 'appendectomy'], 'performed: surgeon (or delivered), supervised or not');
  assert.deepEqual(pick('all', ['supervised', 'independent']), pick('all', 'performed'), 'several roles at once (since 0.20.31)');
  assert.deepEqual(pick('all', []), pick('all', 'all'), 'none chosen: all roles');
  assert.deepEqual(pick(['h_hernia', 'appendectomy']), ['ing_hernia', 'appendectomy'], 'several procedures at once (since 0.20.32)');
  assert.deepEqual(pick(['surgery', 'delivery']), ['cs', 'normal_delivery', 'ing_hernia', 'appendectomy'], 'a caesarean in both counts once');
  assert.deepEqual(pick([]), pick('all'), 'none chosen: all procedures');
  assert.deepEqual(pick('all', 'observing'), ['normal_delivery']);
  assert.deepEqual(core.chartMonths('last12', '2026-03-15'), ['2025-04', '2025-05', '2025-06', '2025-07', '2025-08', '2025-09', '2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03'], 'this month and the 11 before');
  assert.deepEqual(core.chartMonths('2025')[0], '2025-01');
  assert.equal(core.chartMonths('2025').length, 12);
  assert.deepEqual(core.chartPeriods(counts, '2026-12-01'), ['last12', '2026', '2025'], 'the last 12 months, then each year with a case, newest first');
  assert.deepEqual(core.chartPeriods({}, '2026-12-01'), ['last12']);
  // a procedure counts up to its target: 3 caesareans do not make up for the missing appendicectomy
  const share = core.targetShare([...list, e('2026-02-01', 'supervised'), e('2026-02-02', 'supervised')], { cs: 2, appendectomy: 2 }, core.chartMonths('2026'), '2026-04-10');
  assert.deepEqual(share.slice(0, 5), [0.5, 0.75, 0.75, 0.75, null], 'by the end of each month; a month to come: null');
  assert.equal(core.targetShare(list, {}, core.chartMonths('2026')), null, 'no targets: no line');
  // "No case in 6 months": the last case logged before the same day 6 months ago (31 Aug: 28 Feb, the month is shorter)
  assert.equal(core.quietSince('2026-06-01', '2026-12-01'), false, 'exactly 6 months: not yet');
  assert.equal(core.quietSince('2026-05-31', '2026-12-01'), true);
  assert.equal(core.quietSince('2026-02-28', '2026-08-31'), false);
  assert.equal(core.quietSince('2026-02-27', '2026-08-31'), true);
  assert.equal(core.quietSince(null, '2026-12-01'), false, 'never logged: no tag (the row says "No cases yet")');
  // the number in "No new cases in the last N months": whole months
  assert.equal(core.monthsSince('2026-04-15', '2026-12-01'), 7);
  assert.equal(core.monthsSince('2026-04-15', '2026-12-14'), 7);
  assert.equal(core.monthsSince('2026-04-15', '2026-12-15'), 8);
  assert.equal(core.monthsSince('2025-11-20', '2026-12-01'), 12, 'across a new year');
  assert.equal(core.monthsSince('2026-01-31', '2026-02-28'), 1, 'the last day of a shorter month');
  // the same as cases, for the candidate's own graph: 2 of 4 target cases, then 3, and it never goes down
  const count = core.targetCount([...list, e('2026-02-01', 'supervised'), e('2026-02-02', 'supervised')], { cs: 2, appendectomy: 2 }, core.chartMonths('2026'), '2026-04-10');
  assert.equal(count.goal, 4);
  assert.deepEqual(count.done.slice(0, 5), [2, 3, 3, 3, null]);
  assert.equal(core.targetCount(list, {}, core.chartMonths('2026')), null);
});

test('the procedure list: ids are valid and unique, every group and Log-tab button exists, roles are worded per procedure', async () => {
  const cfg = await import('../config.js');
  const ids = cfg.ALL_PROCEDURES.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, 'no id is used twice, retired ones included');
  for (const id of ids) assert.match(id, /^[a-z0-9_]{1,40}$/, `${id} is an id the server accepts`);
  const groups = new Set(cfg.PROCEDURE_GROUPS.map((g) => g.id));
  for (const p of cfg.PROCEDURES) assert.ok(p.group ? groups.has(p.group) : p.delivery, `${p.id} is an operation in a known group, or a delivery`);
  for (const g of groups) assert.ok(cfg.PROCEDURES.some((p) => p.group === g && p.id === `other_${g}`), `the group ${g} has an "Other"`);
  for (const id of [...cfg.expandHeadings(cfg.LOG_OPERATIONS), ...cfg.LOG_DELIVERIES]) {
    assert.ok(cfg.PROCEDURES.some((p) => p.id === id), `${id} is offered`);
  }
  // the headings: ids that are never a procedure id, kinds that are offered operations, each kind under one heading
  const kinds = cfg.PROCEDURE_HEADINGS.flatMap((x) => x.ids);
  assert.equal(new Set(kinds).size, kinds.length, 'a kind is under one heading only');
  for (const x of cfg.PROCEDURE_HEADINGS) {
    assert.match(x.id, /^h_[a-z0-9_]{1,38}$/);
    assert.equal(cfg.findProcedure(x.id), undefined, `${x.id} is not a procedure id`);
    assert.ok(groups.has(x.group));
    for (const id of x.ids) assert.equal(cfg.PROCEDURES.find((p) => p.id === id)?.group, x.group, `${id} is an offered operation in the heading's group`);
  }
  assert.deepEqual(cfg.LOG_OPERATIONS.map((id) => (cfg.findHeading(id) || cfg.findProcedure(id)).name),
    ['Hernia repair', 'Appendicectomy', 'Laparotomy', 'Amputation', 'Wound management', 'Scrotal hydrocele'], 'CapaCare\'s list');
  assert.deepEqual(cfg.findHeading('h_wound').ids.map(cfg.procName),
    ['Wound cleaning and dressing', 'Wound suturing', 'Debridement (removing dead tissue)', 'Secondary closure of wound', 'Skin graft']);
  // renamed in 0.19 (the ids stay), and the plain laparotomy retired: old cases keep a name
  assert.equal(cfg.procName('appendectomy'), 'Appendicectomy');
  assert.equal(cfg.procName('cystectomy'), 'Removal of ovarian cyst');
  assert.equal(cfg.procName('strang_hernia'), 'Laparotomy – strangulated hernia');
  assert.equal(cfg.procName('laparotomy'), 'Laparotomy');
  assert.ok(!cfg.PROCEDURES.some((p) => p.id === 'laparotomy'), 'no longer offered');
  // a target can be set for every procedure that is offered, each once, those on the New case tab first
  assert.deepEqual(cfg.TARGET_PROCEDURES.map((p) => p.id).sort(), cfg.PROCEDURES.map((p) => p.id).sort());
  assert.deepEqual(cfg.TARGET_PROCEDURES.slice(0, cfg.PROCEDURES_TOP.length), cfg.PROCEDURES_TOP);
  for (const id of cfg.expandHeadings(cfg.LOG_OPERATIONS)) assert.ok(cfg.findProcedure(id).group && !cfg.findProcedure(id).delivery, `${id} is an operation`);
  for (const id of cfg.LOG_DELIVERIES) assert.ok(cfg.findProcedure(id).delivery, `${id} is a delivery`);
  assert.ok(cfg.LOG_DELIVERIES.includes('breech_extraction') && cfg.findProcedure('breech_extraction').group, 'a breech extraction is a delivery and an operation');
  // The ids of the first list are kept, so entries made before still show a name.
  for (const id of ['cs', 'ing_hernia', 'abscess', 'placenta', 'burns', 'other']) assert.notEqual(cfg.procName(id), id);

  // A caesarean is an operation and keeps the surgical wording; a normal delivery uses the obstetric logbook's.
  assert.equal(cfg.roleLabel('independent', 'cs'), 'Surgeon, independent');
  assert.equal(cfg.roleLabel('independent', 'normal_delivery'), 'Delivered alone');
  assert.equal(cfg.roleDone('supervised', 'forceps_delivery'), 'Delivered with supervisor');
  assert.equal(cfg.roleDone('observing', 'normal_delivery'), 'Observed');
  assert.equal(cfg.roleDone('supervised', 'not_a_procedure'), 'Operated with supervisor');
  // a supervisor reads the student's case: not "my own"
  assert.equal(cfg.roleDone('independent', 'cs'), 'Operated on my own');
  assert.equal(cfg.roleDoneBy('independent', 'cs'), 'Operated alone');
  assert.equal(cfg.roleDoneBy('independent', 'forceps_delivery'), 'Delivered alone');
  assert.equal(cfg.roleDoneBy('supervised', 'cs'), 'Operated with supervisor', 'the others are worded the same');
  assert.equal(cfg.roleDoneBy('nope', 'cs'), 'nope');
  assert.equal(cfg.roleLabel('nonsense'), 'nonsense');
  // Everything is logged afterwards: the roles are in the past tense everywhere, the stored ids stay as they are.
  assert.deepEqual(cfg.ROLES.map((r) => [r.id, r.label]).slice(0, 2), [['observing', 'Observed'], ['assisting', 'Assisted']]);
  assert.ok(cfg.ROLES.every((r) => !/ing\b/.test(r.label) && !/ing\b/.test(r.done) && !/ing\b/.test(r.birth.label || '')), 'no "-ing" words');
  // The questions: an operation, a delivery, or both (each question once); every id is a known question.
  const ids2 = (parts) => parts.flatMap((p) => p.ids);
  assert.ok(ids2(cfg.detailFieldsFor('appendectomy')).includes('sapgar_hr') && !ids2(cfg.detailFieldsFor('appendectomy')).includes('gravida'));
  assert.ok(ids2(cfg.detailFieldsFor('normal_delivery')).includes('baby2_weight_g') && !ids2(cfg.detailFieldsFor('normal_delivery')).includes('anaesthesia'));
  for (const p of cfg.PROCEDURES) {
    const d = ids2(cfg.detailFieldsFor(p.id));
    const f = ids2(cfg.followupFieldsFor(p.id));
    assert.equal(new Set(d).size, d.length, `${p.id} asks each detail once`);
    assert.equal(new Set(f).size, f.length, `${p.id} asks each follow-up once`);
    for (const id of d) assert.ok(cfg.DETAIL_FIELDS[id], `${id} is a detail question`);
    for (const id of f) assert.ok(cfg.FOLLOWUP_FIELDS[id], `${id} is a follow-up question`);
  }
  assert.ok(ids2(cfg.detailFieldsFor('cs')).includes('cs_reason') && ids2(cfg.detailFieldsFor('cs')).includes('sapgar_map'), 'a caesarean asks both logbooks');
  assert.ok(ids2(cfg.followupFieldsFor('cs')).includes('mother') && !ids2(cfg.followupFieldsFor('cs')).includes('patient'));
  // The follow-up asks about each baby born alive, named like in the details; a stillbirth is already in the details.
  const titles = (p, d) => cfg.followupFieldsFor(p, d).map((x) => x.title);
  assert.deepEqual(titles('cs'), ['Mother', 'Baby', 'Complications', 'Hospital stay'], 'one baby when the number was not answered');
  assert.deepEqual(titles('cs', { babies: '2' }), ['Mother', 'Baby', 'Second baby', 'Complications', 'Hospital stay']);
  assert.deepEqual(titles('normal_delivery', { babies: '3', baby2_outcome: 'fresh_stillbirth' }), ['Mother', 'Baby', 'Third baby', 'Hospital stay'],
    'the complications of a birth are asked when it is logged, not in the follow-up');
  assert.deepEqual(titles('cs', { baby_outcome: 'macerated' }), ['Mother', 'Complications', 'Hospital stay'], 'no card for a stillborn baby');
  assert.deepEqual(titles('appendectomy', { babies: '2' }), ['Patient', 'Complications', 'Hospital stay'], 'never at an operation without a birth');
  assert.deepEqual(cfg.FOLLOWUP_FIELDS.baby2_died_day.showIf, { baby2_after: ['died'] }, 'the days only after "Died"');
  // Surgical Apgar: the three parts added up; the blood loss can come from millilitres.
  assert.equal(cfg.surgicalApgar({ sapgar_blood: '2', sapgar_map: '3', sapgar_hr: '1' }), 6);
  assert.equal(cfg.surgicalApgar({ blood_loss_ml: 1200, sapgar_map: '3', sapgar_hr: '4' }), 7);
  assert.equal(cfg.surgicalApgar({ sapgar_map: '3', sapgar_hr: '4' }), null);
  assert.ok(cfg.HOSPITALS.includes('Masanga Hospital') && cfg.HOSPITALS.includes('Bo Government Hospital'), 'names already stored on tablets are still in the list');
  assert.ok(cfg.HOSPITALS.includes('34 Military Hospital') && cfg.HOSPITALS.includes('PCMH, Freetown'), 'renamed by CapaCare');
  for (const gone of ['Dr. Boima', 'Lunsar Eye Hospital', 'Wilberforce Military Hospital', 'PCM Hospital, Freetown']) assert.ok(!cfg.HOSPITALS.includes(gone), `${gone} is not offered`);
  assert.ok(!cfg.HOSPITALS.includes('Serabu Eye Clinic') && cfg.HOSPITALS.includes('Serabu Catholic Hospital'), 'Serabu Eye Clinic removed (0.20.42), not the hospital');
  assert.ok(cfg.HOSPITALS.includes('UMC Rotifunk, Moyamba') && cfg.HOSPITALS.includes('Jojoima CHC, Kailahun'), 'added in 0.20.42');
  assert.equal(cfg.HOSPITALS.at(-1), 'Other');
});

test('the questions per procedure: the same for every operation, technique and mesh, no sex where the procedure says it, complications at the birth', async () => {
  const cfg = await import('../config.js');
  const parts = (p) => Object.fromEntries(cfg.detailFieldsFor(p).map((x) => [x.title, x.ids]));
  // an operation: the patient, the operation and the Surgical Apgar
  assert.deepEqual(parts('appendectomy'), { Patient: ['sex', 'age_years'], Operation: ['urgency', 'anaesthesia', 'duration_min'], 'Surgical Apgar': ['sapgar_blood', 'sapgar_map', 'sapgar_hr'] });
  // a small procedure asks the same since 0.19 (operation time and Surgical Apgar too)
  assert.deepEqual(parts('dressing'), parts('appendectomy'));
  assert.ok(cfg.PROCEDURES.every((p) => !cfg.detailFieldsFor(p.id).some((x) => x.title === 'Procedure')), 'no "Procedure" part any more');
  // the technique (inguinal only) and the mesh (every hernia) first under Operation; the side is no longer asked
  assert.deepEqual(parts('ing_hernia').Operation, ['hernia_technique', 'mesh', 'urgency', 'anaesthesia', 'duration_min']);
  for (const id of ['fem_hernia', 'umb_hernia', 'ventral_hernia', 'strang_hernia']) assert.deepEqual(parts(id).Operation, ['mesh', 'urgency', 'anaesthesia', 'duration_min'], id);
  assert.deepEqual(parts('chest_tube').Operation, ['urgency', 'anaesthesia', 'duration_min']);
  assert.ok(cfg.PROCEDURES.every((p) => !cfg.detailFieldsFor(p.id).some((x) => x.ids.includes('side'))), 'the side is no longer asked');
  assert.ok(cfg.DETAIL_FIELDS.side.retired, 'but old cases still show it');
  assert.deepEqual(cfg.DETAIL_FIELDS.hernia_technique.options.map((o) => o[1]), ['Bassini', 'Desarda', 'Moloney darn', 'Lichtenstein', 'Shouldice', 'Other']);
  assert.equal(cfg.answerLabel(cfg.DETAIL_FIELDS, 'baby_presentation', 'cephalic'), 'Cephalic');
  // a breech extraction asks about the mother and the baby, and the operation
  assert.deepEqual(Object.keys(parts('breech_extraction')), ['Mother', 'Baby', 'Second baby', 'Third baby', 'Complications', 'Operation', 'Surgical Apgar']);
  // the sex is given: gynaecology and obstetrics (female), circumcision, orchidectomy, hydrocele (male)
  assert.deepEqual(parts('hysterectomy').Patient, ['age_years']);
  assert.deepEqual(parts('induction'), { Patient: ['age_years'], Operation: ['urgency', 'anaesthesia', 'duration_min'], 'Surgical Apgar': ['sapgar_blood', 'sapgar_map', 'sapgar_hr'] });
  assert.deepEqual(parts('hydrocele'), { Patient: ['age_years'], Operation: ['urgency', 'anaesthesia', 'duration_min'], 'Surgical Apgar': ['sapgar_blood', 'sapgar_map', 'sapgar_hr'] });
  // the complications at the birth: both can be answered; no shoulder dystocia at a caesarean
  assert.deepEqual(parts('normal_delivery').Complications, ['pph', 'shoulder_dystocia']);
  assert.deepEqual(parts('vacuum_delivery').Complications, ['pph', 'shoulder_dystocia']);
  assert.deepEqual(parts('cs').Complications, ['pph']);
  for (const id of [...cfg.ASK_TECHNIQUE, ...cfg.ASK_MESH, ...cfg.MALE_ONLY]) assert.ok(cfg.findProcedure(id), `${id} is a procedure`);
  // the old follow-up question is kept for old cases, marked as no longer asked
  assert.ok(cfg.FOLLOWUP_FIELDS.mat_complication.retired);
  for (const p of cfg.PROCEDURES) assert.ok(!cfg.followupFieldsFor(p.id).some((x) => x.ids.includes('mat_complication')), `${p.id}: not in the follow-up any more`);
  assert.equal(cfg.FOLLOWUP_DAYS, undefined, 'no time limit for a follow-up');
});

test('an answer to a question that is no longer asked does not count (after "Died" was changed to "Alive")', async () => {
  const cfg = await import('../config.js');
  assert.deepEqual(cfg.shownAnswers(cfg.FOLLOWUP_FIELDS, { patient: 'alive', died_day: 3 }), { patient: 'alive' });
  assert.deepEqual(cfg.shownAnswers(cfg.FOLLOWUP_FIELDS, { mother: 'alive', died_day: 3, death_cause: 'sepsis' }), { mother: 'alive' });
  assert.deepEqual(cfg.shownAnswers(cfg.FOLLOWUP_FIELDS, { mother: 'died', died_day: 3, death_cause: 'sepsis' }), { mother: 'died', died_day: 3, death_cause: 'sepsis' });
  assert.deepEqual(cfg.shownAnswers(cfg.FOLLOWUP_FIELDS, { baby_after: 'alive', baby_died_day: 2, wound_infection: 'no' }), { baby_after: 'alive', wound_infection: 'no' });
  // on the tablet: the follow-ups of a case merged, the newer answer winning
  const a = await core.logEntry({ ...base, procedure: 'laparotomy', role: 'independent' });
  await core.addFollowUp(a.id, { patient: 'died', died_day: 3 });
  await new Promise((r) => setTimeout(r, 5)); // a later ts
  await core.addFollowUp(a.id, { patient: 'alive' });
  assert.deepEqual(core.derive(await core.allEvents())[0].outcome, { patient: 'alive' });
});

test('the follow-up log: what each follow-up changed, without the ones that changed nothing; no time limit', async () => {
  const cfg = await import('../config.js');
  const fu = (id, ts, answers) => ({ id, type: 'followup', ts, known_on: ts.slice(0, 10), answers });
  const log = cfg.followUpLog([
    fu('f1', '2026-10-01T10:00:00.000Z', { patient: 'alive', wound_infection: 'no' }),
    fu('f2', '2026-10-03T10:00:00.000Z', { wound_infection: 'no' }), // the same answer again (a second tablet): no change
    fu('f3', '2026-10-09T10:00:00.000Z', { patient: 'died', died_day: 8 }),
  ]);
  assert.deepEqual(log.map((l) => [l.id, l.on, l.first]), [['f1', '2026-10-01', true], ['f3', '2026-10-09', false]], 'f2 changed nothing, so it is not in the log');
  assert.deepEqual(log[0].changes, [{ id: 'patient', from: undefined, to: 'alive' }, { id: 'wound_infection', from: undefined, to: 'no' }]);
  assert.deepEqual(log[1].changes, [{ id: 'patient', from: 'alive', to: 'died' }, { id: 'died_day', from: undefined, to: 8 }]);
  // "Died" back to "Alive" and then "Died" again: the days until death were hidden in between, so they count as new
  const back = cfg.followUpLog([
    fu('a', '2026-10-01T10:00:00.000Z', { patient: 'died', died_day: 3 }),
    fu('b', '2026-10-02T10:00:00.000Z', { patient: 'alive' }),
    fu('c', '2026-10-05T10:00:00.000Z', { patient: 'died', died_day: 3 }),
  ]);
  assert.deepEqual(back[2].changes, [{ id: 'patient', from: 'alive', to: 'died' }, { id: 'died_day', from: undefined, to: 3 }]);
  assert.deepEqual(cfg.followUpLog([]), []);
  assert.deepEqual(cfg.followUpLog(undefined), []);

  // a case from a year ago can still get a follow-up on the tablet
  const old = await core.logEntry({ ...base, procedure: 'laparotomy', role: 'independent', performed_on: '2025-01-15' });
  await core.addFollowUp(old.id, { patient: 'alive' });
  const e = core.derive(await core.allEvents()).find((x) => x.id === old.id);
  assert.deepEqual(e.outcome, { patient: 'alive' });
  assert.equal(cfg.followUpLog(e.followups).length, 1);
});
