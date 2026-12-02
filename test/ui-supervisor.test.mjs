// End-to-end test of the supervisor screens in jsdom against a real in-process server:
// first login -> own password -> add students -> sign some entries -> remove a student -> log out.
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { createServer } from '../server/app.js';
import { addUser, setStandardTargets } from '../server/lib.js';
import { TARGET_PROCEDURES } from '../config.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const dom = new JSDOM(html, { url: 'https://localhost/', pretendToBeVisual: true });
const { window } = dom;
window.scrollTo = () => {};
globalThis.window = window;
globalThis.document = window.document;
globalThis.MutationObserver = window.MutationObserver; // the "More below" hint (scrollHint in ui.js)
globalThis.requestAnimationFrame = window.requestAnimationFrame;
globalThis.localStorage = window.localStorage;
Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });
globalThis.LOGBOOK_SYNC_DELAY = 30;

const server = await createServer({ dbPath: ':memory:' });
const port = await server.listen(0, '127.0.0.1');
globalThis.LOGBOOK_API_BASE = `http://127.0.0.1:${port}`;

const post = async (path, token, body = {}) => (await fetch(`http://127.0.0.1:${port}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
})).json();

// Two students with entries on the server, as if they had synced from their tablets.
let n = 0;
async function studentWithEntries(candidate, procedures) {
  await addUser(server.db, candidate, 'initial-pw-1', { name: candidate === 'CC1001' ? 'Mohamed Kamara' : null });
  const token = (await post('/api/login', null, { candidate, password: 'initial-pw-1' })).token;
  await post('/api/password', token, { old_password: 'initial-pw-1', new_password: 'student-own-1' });
  const events = procedures.map((procedure) => ({
    id: `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, type: 'entry', ts: new Date().toISOString(),
    hospital: 'Masanga Hospital', procedure, role: 'supervised', performed_on: '2026-10-20', entered_on: '2026-10-20',
    schema: 1,
  }));
  await post('/api/sync', token, { events, cursor: 0 });
  return token;
}
const s1 = await studentWithEntries('CC1001', ['cs', 'appendectomy', 'lap_other']);
await studentWithEntries('CC1002', ['cs']);
await addUser(server.db, 'sup-anna', 'sup-initial-1', { role: 'supervisor', name: 'Dr Anna Kamara' });

const { init } = await import('../app.js');
const wait = (ms = 80) => new Promise((r) => setTimeout(r, ms));
const $ = (sel, scope = document) => scope.querySelector(sel);
const $$ = (sel, scope = document) => [...scope.querySelectorAll(sel)];
// After every tap and form: the screens say "candidate", never "student" (the word stays only in the code; CLAUDE.md).
const noStudent = () => assert.doesNotMatch(document.body.textContent, /student/i, 'the screens say candidate, never student');
const click = async (el, ms = 300) => { assert.ok(el, 'element to click exists'); el.click(); await wait(ms); noStudent(); };
const byText = (sel, text, scope = document) => $$(sel, scope).find((e) => e.textContent.includes(text));
const submit = async (form, ms = 500) => {
  form.dispatchEvent(new window.Event('submit', { cancelable: true, bubbles: true }));
  await wait(ms);
  noStudent();
};
const type = (input, value) => { input.value = value; input.dispatchEvent(new window.Event('input', { bubbles: true })); };
const signsOf = (c) => server.db.prepare("SELECT COUNT(*) AS n FROM events WHERE owner = ? AND type = 'sign'").get(c).n;

test.after(async () => { await server.close(); });

test('a supervisor logs in, adds candidates, signs selected entries, removes a candidate, logs out', async () => {
  await init();
  await wait();

  // ---- a supervisor logs in with the same field ("Candidate or supervisor number"), then the forced password change
  assert.match($('label[for="cand"]').textContent, /^Candidate or supervisor number$/);
  assert.doesNotMatch(document.body.textContent, /staff ID/i);
  $('#cand').value = 'sup-anna';
  $('#pw').value = 'sup-initial-1';
  await submit($('.setup-form'), 600);
  assert.match($('h1').textContent, /Choose your own password/);
  $('#oldpw').value = 'sup-initial-1';
  $('#newpw').value = 'sup-own-secret-1';
  $('#reppw').value = 'sup-own-secret-1';
  await submit($('.setup-form'), 700);

  // ---- the supervisor screen, with no students yet
  assert.ok($('[data-sv]'), 'supervisor screen');
  assert.equal($('.hosp-setup'), null, 'a supervisor is not asked for a hospital');
  assert.match($('.who').textContent, /Supervisor · Dr Anna Kamara/);
  assert.match($('.main').textContent, /No candidates yet/);
  assert.equal(byText('.tab', 'Log'), undefined, 'no logbook tabs');

  // ---- Manage students: one page, "Your students" (none yet) then "Add students"; search, add one, the other is still offered
  assert.deepEqual($$('.nav .tab').map((b) => b.textContent), ['My candidates', 'Manage candidates', 'More']);
  await click(byText('.tab', 'Manage candidates'));
  assert.deepEqual($$('.manage > .card.headed > .card-head').map((x) => x.textContent), ['Your candidates', 'Add candidates'], 'two parts, each a card with its heading inside, no tabs');
  assert.equal($('.main h2'), null, 'no heading: the open tab at the top is the name of the page');
  assert.match($('.manage').textContent, /None yet. Add them below./);
  assert.deepEqual($$('.add-list .addrow strong').map((e) => e.textContent), ['Mohamed Kamara', 'CC1002'], 'the name first, the number when there is none');
  const addSearch = () => $('[aria-label="Search candidates to add"]'); // Your candidates has a search of its own once it has someone
  assert.equal($$('.manage .search').length, 1, 'no search on Your candidates while it is empty');
  type(addSearch(), 'cc1002');
  assert.deepEqual($$('.add-list .addrow strong').map((e) => e.textContent), ['CC1002']);
  await click(byText('.btn', 'Add', $('.add-list .addrow')));
  assert.match($('#toast').textContent, /CC1002 is now one of your candidates/);
  assert.doesNotMatch($('#toast').textContent, /null/);
  assert.doesNotMatch($('.main').textContent, /null|undefined/);
  type(addSearch(), '');
  assert.deepEqual($$('.add-list .addrow strong').map((e) => e.textContent), ['Mohamed Kamara'], 'an added candidate leaves the list');
  type(addSearch(), 'zzz');
  assert.match($('.add-list').textContent, /No match/);
  type(addSearch(), 'mohamed');
  assert.match($('.add-list .addrow').textContent, /^Mohamed Kamara\s*CC1001/, 'a candidate can be found by name');
  assert.match($('.add-list .addrow').textContent, /3 cases · last case logged (\d+ days ago|\d+ \w+)/, 'with how many cases and when the last was logged, like My candidates');
  type(addSearch(), '');
  await click(byText('.btn', 'Add', $('.add-list .addrow')));
  assert.match($('.add-list').textContent, /Every candidate is already added/);

  // Your candidates has a search too (since 0.20.12)
  const mineSearch = $('[aria-label="Search your candidates"]');
  assert.ok(mineSearch, 'a search on Your candidates');
  type(mineSearch, 'mohamed');
  assert.deepEqual($$('.mine-list .addrow strong').map((e) => e.textContent), ['Mohamed Kamara']);
  type($('[aria-label="Search your candidates"]'), 'zzz');
  assert.match($('.mine-list').textContent, /None of your candidates match/);
  type($('[aria-label="Search your candidates"]'), '');
  assert.equal($$('.mine-list .addrow').length, 2);

  // ---- my students: the one with entries waiting comes first
  await click(byText('.tab', 'My candidates'), 500);
  // a card per batch, like an administrator's Overview: these candidate numbers are not year-month and a letter
  assert.deepEqual($$('.main .card.headed .card-head').map((x) => x.textContent), ['No batch']);
  const rows = $$('.srow');
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /CC1001/);
  assert.match(rows[0].textContent, /Mohamed Kamara/, 'the name is shown');
  assert.match(rows[0].textContent, /3 to sign/);
  assert.match(rows[1].textContent, /CC1002/);
  assert.match($('.nav .badge').textContent, /4/, 'badge counts all entries waiting');
  // a search like on Add students: by candidate number or name
  type($('.search'), 'mohamed');
  assert.deepEqual($$('.srow strong').map((e) => e.textContent), ['Mohamed Kamara'], 'found by name');
  type($('.search'), 'cc 1002');
  assert.deepEqual($$('.srow strong').map((e) => e.textContent), ['CC1002'], 'and by candidate number');
  type($('.search'), 'zzz');
  assert.match($('.main').textContent, /None of your candidates match/);
  type($('.search'), '');
  assert.equal($$('.srow').length, 2);

  // ---- one student: nothing is ticked at first; tick two, sign them
  // the student opens in a pop-up over My students, which stays as it was under it
  await click(rows[0], 500);
  assert.ok($('#panel.open .sheet'), 'a pop-up, not a page');
  assert.equal($('#panel .case-title').textContent, 'Mohamed Kamara', 'the name first');
  assert.match($('#panel .case-sub').textContent, /^CC1001$/);
  assert.equal($$('.main .srow').length, 2, 'My candidates is still under it');
  assert.equal($('.main .back-btn'), null, 'no arrow back: Close at the bottom closes it');
  const boxes = $$('.signlist input[type=checkbox]');
  assert.equal(boxes.length, 3);
  assert.ok(boxes.every((b) => !b.checked), 'nothing is ticked at first');
  assert.equal(byText('.btn', 'Select cases to sign').disabled, true);
  // each case is a short row; tapping it opens the case to read (no Delete, no follow-up button)
  const firstRow = $('.signlist .entry');
  assert.match(firstRow.querySelector('.e-sub').textContent, /^Operated with supervisor · \d+ \w+$/, 'the role and the date, like in History');
  assert.equal(firstRow.querySelectorAll('.e-sub')[1].textContent, 'Masanga Hospital', 'the hospital, on a line of its own');
  assert.doesNotMatch(firstRow.textContent, /Anaesthesia/, 'the rest is in the pop-up');
  await click(firstRow, 100);
  assert.ok($('#overlay .sheet .case-title'), 'the case opens, on top of the candidate');
  assert.match($('#overlay .sheet-head .case-sub').textContent, /^Mohamed Kamara · Operated with supervisor · /, 'whose case it is, before the role');
  assert.equal(byText('.sheet .link', 'Delete'), undefined, 'a supervisor cannot delete');
  await click(byText('.sheet-head .ctab', 'Follow-up'), 50);
  assert.equal(byText('.sheet .btn', 'follow-up'), undefined, 'a supervisor cannot add a follow-up');
  await click(byText('.sheet .btn', 'Close'), 100);
  assert.ok($('#panel.open'), 'closing the case goes back to the candidate');
  // tapping the tick box only ticks
  $('.signlist .pick').click();
  await wait(50);
  assert.equal($('#overlay').classList.contains('open'), false, 'the tick box does not open the case');
  assert.equal(boxes[0].checked, true);
  assert.equal(byText('.btn', 'Sign 1 case').textContent, 'Sign 1 case');
  // "Select all" / "Select none" on a row above the cases; Close and Sign at the bottom of the pop-up
  assert.deepEqual($$('#panel .sheet-foot .btn').map((b) => b.textContent), ['Close', 'Sign 1 case'], 'Close on the left, Sign on the right');
  assert.equal($('#panel .select-row span').textContent, '3 cases waiting');
  const all = () => $('#panel .select-row .change');
  assert.equal(all().textContent, 'Select all', 'not everything is ticked');
  await click(all(), 50);
  assert.ok(boxes.every((b) => b.checked));
  assert.equal(byText('.btn', 'Sign 3 cases').textContent, 'Sign 3 cases');
  assert.equal(all().textContent, 'Select none');
  await click(all(), 50);
  assert.ok(boxes.every((b) => !b.checked));
  assert.equal(byText('.btn', 'Select cases to sign').disabled, true);
  for (const b of boxes.slice(0, 2)) { b.checked = true; b.dispatchEvent(new window.Event('change')); }
  assert.equal(byText('.btn', 'Sign 2 cases').textContent, 'Sign 2 cases');
  await click(byText('.btn', 'Sign 2 cases'), 100);
  assert.match($('.sheet').textContent, /Sign 2 cases\?/);
  assert.deepEqual($$('.sheet .row .btn').map((b) => b.textContent), ['Cancel', 'Sign'], 'Cancel on the left, the action on the right, as everywhere');
  assert.match($('.sheet').textContent, /you supervised/);
  await click(byText('.sheet .btn', 'Sign'), 600);
  assert.match($('#toast').textContent, /Signed 2 cases/);
  assert.equal(signsOf('CC1001'), 2);
  assert.equal($$('.signlist input[type=checkbox]').length, 1, 'one entry is still waiting');
  assert.equal($('.signlist input[type=checkbox]').checked, false, 'the one left out stays unticked after signing');
  assert.ok($('#panel.open'), 'the candidate stays open after signing');
  assert.match($('#panel').textContent, /Mohamed Kamara/, 'the name is still there after signing');
  assert.match($('.nav .badge').textContent, /^2$/, 'the badge counts what is still waiting');
  assert.equal(byText('.btn', 'Select cases to sign').disabled, true);
  // the page has three tabs: To sign (open), Signed and Progress (no Over time since 0.20.4: graphs are for administrators)
  assert.deepEqual($$('.ctab').map((x) => x.textContent), ['To sign', 'Signed', 'Progress']);
  assert.equal($('.ctab.on').textContent, 'To sign');
  assert.match($('.nav .tab.on').textContent, /My candidates/, 'a candidate\'s page is part of My candidates: that tab stays chosen');
  assert.equal($$('.entry .tag.ok').length, 0, 'the signed ones are under Signed');
  await click(byText('.ctab', 'Signed'), 50);
  assert.equal($$('.entry .tag.ok').length, 2);
  assert.ok($$('#panel .day-head').length >= 1, 'the signed cases under a heading per week, like History (since 0.20.30)');
  assert.match($('.entry .tag.ok').textContent, /Signed · Dr Anna Kamara/);
  assert.equal($('.signlist'), null);
  await click(byText('.ctab', 'To sign'), 50);

  // the student's tablet would receive the signatures with its next sync
  const pulled = await post('/api/sync', s1, { events: [], cursor: 0 });
  assert.equal(pulled.events.filter((e) => e.type === 'sign').length, 2);

  // ---- no Refresh button: the page on show is fetched again when the app comes back on the screen,
  // and what the supervisor ticked stays ticked; a new entry comes in unticked
  assert.equal(byText('.top button', 'Refresh'), undefined, 'no Refresh button');
  const left = $('.signlist input[type=checkbox]');
  left.checked = true;
  left.dispatchEvent(new window.Event('change'));
  await post('/api/sync', s1, { events: [{
    id: '00000000-0000-4000-8000-000000000999', type: 'entry', ts: new Date().toISOString(), hospital: 'Masanga Hospital',
    procedure: 'hydrocele', role: 'supervised', performed_on: '2026-10-10', entered_on: '2026-10-21', schema: 1,
  }], cursor: pulled.cursor });
  document.dispatchEvent(new window.Event('visibilitychange'));
  await wait(500);
  assert.deepEqual($$('.signlist input[type=checkbox]').map((b) => b.checked).sort(), [false, true], 'the new entry shows up by itself, unticked; the ticked one stays ticked');
  // To sign: a heading per week the cases were done, like History (since 0.20.30): 20 Oct and 10 Oct are two weeks
  assert.equal($$('#panel .day-head').length, 2, 'a heading per week');
  assert.equal($$('#panel .signlist').length, 2, 'a card of rows per week');
  assert.equal(byText('.btn', 'Sign 1 case').textContent, 'Sign 1 case');
  // logged 11 days after it was done: worth a second look (a case logged the next day is normal: no tag)
  assert.deepEqual($$('.signlist .tag.warn').map((t) => t.textContent), ['Logged 11 days later']);

  // ---- Progress: the student's progress as the student sees it; no targets at first; set two in the pop-up
  await click(byText('.ctab', 'Progress'), 50);
  assert.match($('#panel').textContent, /No targets yet/);
  const ptiles = () => $$('#panel .ptile').map((t) => t.querySelector('.prow-top').textContent);
  assert.deepEqual($$('#panel .card-head').map((x) => x.textContent), ['Procedures with a target', 'Procedures without a target']);
  assert.deepEqual(ptiles(), ['Appendicectomy', 'Caesarean section', 'Laparotomy – other', 'Scrotal hydrocele'], 'every procedure with a case, like the candidate sees it');
  await click(byText('#panel .btn', 'Set targets'), 100);
  assert.match($('.sheet h3').textContent, /Targets for Mohamed Kamara/);
  assert.equal($('.sheet .targets-name').textContent, 'CC1001', 'the candidate number under the heading');
  assert.equal($$('.sheet .trow').length, TARGET_PROCEDURES.length, 'every procedure that is offered');
  assert.equal($('.sheet .trow label').textContent, 'Inguinal hernia repair', 'those on the standard New case list first');
  await click(byText('.sheet .btn', 'Save'), 50);
  assert.equal($('#overlay.open'), null, 'Save with nothing changed just closes');
  assert.ok($('#panel.open'), 'back on the candidate');
  await click(byText('#panel .btn', 'Set targets'), 100);
  type($('#t-cs'), '30');
  type($('.sheet .search'), 'appendic');
  assert.deepEqual($$('.sheet .trow').filter((r) => !r.hidden).map((r) => r.textContent), ['Appendicectomy'], 'the search narrows the list');
  type($('#t-appendectomy'), '600');
  await click(byText('.sheet .btn', 'Save'), 50);
  assert.match($('.sheet .error').textContent, /whole number from 0 to 500/, 'a number out of range is refused before sending');
  type($('#t-appendectomy'), '10');
  await click(byText('.sheet .btn', 'Save'), 700);
  assert.match($('#toast').textContent, /Targets saved/);
  assert.deepEqual(ptiles(), ['Appendicectomy1 / 10', 'Caesarean section1 / 30', 'Laparotomy – other', 'Scrotal hydrocele'], 'performed out of the target, on top');
  assert.match($('#panel').textContent, /The candidate sees these under Progress\./);
  // change one and remove the other (an empty field is no target)
  await click(byText('#panel .btn', 'Change targets'), 100);
  assert.equal($('#t-cs').value, '30', 'the current targets are filled in');
  type($('#t-cs'), '25');
  type($('#t-appendectomy'), '');
  await click(byText('.sheet .btn', 'Save'), 700);
  assert.deepEqual(ptiles(), ['Caesarean section1 / 25', 'Appendicectomy', 'Laparotomy – other', 'Scrotal hydrocele'], 'the removed target is gone');
  assert.equal($('.ctab.on').textContent, 'Progress', 'after saving, the Progress tab is still open');
  // the candidate's graph, in words for the supervisor (since 0.20.13), under Change targets
  assert.deepEqual($$('#panel .card-head').map((x) => x.textContent), ['Towards the targets', 'Procedures with a target', 'Procedures without a target']);
  assert.equal($('#panel .card-head-note').textContent, 'Only supervised or independent cases count towards the targets');
  assert.equal($('#panel .goal-count').textContent, '1 of 25 target cases done');
  assert.equal($('#panel .set-targets').nextElementSibling.querySelector('.card-head').textContent, 'Towards the targets', 'Change targets stays on top');
  // every role on one line, with a target or without (since 0.20.10)
  assert.equal($('#panel .ptile .proc-count').textContent, 'Observed 0 · Assisted 0 · Supervised 1 · Independent 01 case');
  assert.equal($('#panel .ptile .ptile-total').textContent, '1 case', 'with a target: how many cases in all on the right, under the bar (since 0.20.24)');
  // the student's tablet gets them with its next sync
  const targetsPulled = (await post('/api/sync', s1, { events: [], cursor: 0 })).events.filter((e) => e.type === 'target');
  assert.deepEqual(targetsPulled.map((e) => [e.procedure, e.count]), [['appendectomy', 10], ['cs', 30], ['appendectomy', 0], ['cs', 25]]);

  // ---- standard targets for every student (set by an administrator): the student has them unless the supervisor
  // changed them; where the student's target differs from the standard, "Standard: N" says so
  setStandardTargets(server.db, 'ADMIN-X', { cs: 20, lap_other: 3 }, new Date().toISOString());
  document.dispatchEvent(new window.Event('visibilitychange')); // fetched again when the app comes back on the screen
  await wait(500);
  assert.deepEqual(ptiles(), ['Laparotomy – other1 / 3', 'Caesarean section1 / 25', 'Appendicectomy', 'Scrotal hydrocele'], 'the standard, with the supervisor\'s own cs target');
  const tileText = (name) => byText('#panel .ptile', name).querySelector('.proc-count').textContent;
  assert.match(tileText('Caesarean section'), /Standard: 20/, 'different from the standard: it says so');
  assert.doesNotMatch(tileText('Laparotomy – other'), /Standard/, 'the same as the standard: nothing more');
  await click(byText('#panel .btn', 'Change targets'), 100);
  assert.match($('.sheet').textContent, /The standard for every candidate is filled in/);
  assert.equal($('#t-lap_other').value, '3', 'the standard is filled in');
  const noteOf = (id) => $(`#t-${id}`).closest('.trow').querySelector('.std-note').textContent;
  assert.equal(noteOf('cs'), 'Standard: 20', 'beside the number that differs from the standard');
  assert.equal(noteOf('lap_other'), '');
  type($('#t-lap_other'), '');
  assert.equal(noteOf('lap_other'), 'Standard: 3', 'updated while typing');
  type($('#t-lap_other'), '3');
  type($('#t-cs'), '20'); // back to the standard
  assert.equal(noteOf('cs'), '');
  await click(byText('.sheet .btn', 'Save'), 700);
  assert.deepEqual(ptiles(), ['Laparotomy – other1 / 3', 'Caesarean section1 / 20', 'Appendicectomy', 'Scrotal hydrocele']);
  assert.doesNotMatch($('#panel').textContent, /Standard:/, 'nothing differs from the standard now');
  setStandardTargets(server.db, 'ADMIN-X', { cs: 0, lap_other: 0 }, new Date().toISOString());

  // ---- Close closes the pop-up: back to My students; opened again, it starts on To sign
  assert.deepEqual($$('#panel .sheet-foot .btn').map((b) => b.textContent), ['Close'], 'only Close where there is nothing to sign');
  await click(byText('#panel .sheet-foot .btn', 'Close'), 500);
  assert.equal($('#panel.open'), null);
  assert.equal($$('.main .srow').length, 2);
  // the tags on a candidate's row (since 0.20.14): no targets now, nothing logged long ago, so only what waits
  assert.doesNotMatch($('.main').textContent, /of targets/, 'no targets: no share of them');
  assert.doesNotMatch($('.main').textContent, /No new cases/);
  await click(byText('.srow', 'CC1001'), 500);
  assert.equal($('#panel .ctab.on').textContent, 'To sign');
  assert.equal(byText('#panel button', 'Remove'), undefined, 'no Remove in the pop-up: that is under Manage candidates');
  await click(byText('#panel .sheet-foot .btn', 'Close'), 500);

  // ---- remove a student under Manage students, Your students: a row each with Remove, which asks; access ends
  await click(byText('.tab', 'Manage candidates'), 500);
  assert.deepEqual($$('.mine-list .addrow strong').map((e) => e.textContent).sort(), ['CC1002', 'Mohamed Kamara'], 'your candidates');
  assert.equal($('.mine-list [aria-label="Remove CC1001"]').className, 'btn small danger', 'filled red');
  await click($('[aria-label="Remove CC1001"]'), 100);
  assert.match($('.sheet').textContent, /Remove CC1001\?/);
  await click(byText('.sheet .btn', 'Remove'), 700);
  assert.match($('#toast').textContent, /CC1001 is no longer one of your candidates/);
  assert.deepEqual($$('.mine-list .addrow strong').map((e) => e.textContent), ['CC1002'], 'gone from Your candidates');
  assert.ok(byText('.add-list .addrow', 'CC1001'), 'and offered under Add candidates again');
  await click(byText('.tab', 'My candidates'), 500);
  assert.deepEqual($$('.srow strong').map((e) => e.textContent), ['CC1002']);
  assert.equal((await post('/api/sup/entries', (await post('/api/login', null, { candidate: 'SUP-ANNA', password: 'sup-own-secret-1' })).token, { candidate: 'CC1001' })).error, 'not_assigned');

  // ---- More tab, then log out; nothing was stored on the tablet
  await click(byText('.tab', 'More'));
  assert.match($('.main').textContent, /SUP-ANNA/);
  assert.equal($('.more-tab .fact').textContent, 'Supervisor numberSUP-ANNA','a supervisor reads "Supervisor number", not "Candidate number"');
  // the same More as a student's: Account rows, then "Advanced" with About and "Your data"
  assert.deepEqual($$('.more-tab > .card > .card-head, .more-tab summary strong').map((x) => x.textContent), ['Account', 'Advanced']);
  assert.equal($('details.advanced summary .muted').textContent, 'About', 'the line under "Advanced" says what is inside');
  assert.deepEqual($$('details.advanced .fact-text > span').map((x) => x.textContent), ['Version', 'Your data']);
  await click(byText('details.advanced .fact', 'Your data').querySelector('.change'));
  assert.match($('.sheet').textContent, /Which candidates you added/, 'a supervisor reads what is stored about supervisors');
  assert.doesNotMatch($('.sheet').textContent, /Each case you log/, 'and not what is stored about candidates');
  assert.doesNotMatch($('.sheet').textContent, /The supervisors who added you/, 'nor who can see a candidate\'s data');
  assert.match($('.sheet').textContent, /Your candidates see your name/);
  await click(byText('.sheet .btn', 'Close'));
  const dbs = (await indexedDB.databases()).map((d) => d.name);
  assert.deepEqual(dbs.filter((x) => /SUP-ANNA|surgical-logbook/.test(x)), [], 'no local logbook database for a supervisor');
  await click(byText('.btn', 'Log out'), 100);
  await click(byText('.sheet .btn.danger', 'Log out'), 500);
  assert.ok($('#cand'), 'login screen');
  assert.equal(localStorage.getItem('logbook.session'), null);
});

test('a supervisor whose session ended is sent back to login', async () => {
  $('#cand').value = 'SUP-ANNA';
  $('#pw').value = 'sup-own-secret-1';
  await submit($('.setup-form'), 700);
  assert.ok($('[data-sv]'));
  assert.equal($$('.srow').length, 1, 'the list is loaded fresh from the server after a new login');
  server.db.prepare('DELETE FROM sessions').run();
  await click(byText('.tab', 'My candidates'), 500); // the list is fetched again: the server says the session ended
  assert.ok($('#cand'), 'back at the login screen');
  assert.match(document.body.textContent, /session has ended/);
  assert.equal($('[data-sv]'), null, 'nothing from the supervisor screen is left on show');
});
