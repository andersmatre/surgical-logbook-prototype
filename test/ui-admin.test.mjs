// End-to-end test of the administrator screens in jsdom against a real in-process server:
// first login -> own password -> overview -> add users -> user actions -> entries -> log out.
import 'fake-indexeddb/auto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { JSDOM } from 'jsdom';
import { createServer } from '../server/app.js';
import { addUser, standardTargets, setStandardTargets, signEntries } from '../server/lib.js';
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
const saved = []; // files the page hands to the browser as downloads
globalThis.LOGBOOK_SAVE_FILE = (blob, filename) => saved.push({ blob, filename });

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
  await addUser(server.db, candidate, 'initial-pw-1');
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
const tokA = await studentWithEntries('CC1001', ['cs', 'appendectomy']);
await studentWithEntries('CC1002', ['cs']);
await addUser(server.db, 'sup-anna', 'sup-initial-1', { role: 'supervisor', name: 'Dr Anna Kamara' });
await addUser(server.db, 'admin-anders', 'adm-initial-1', { role: 'admin', name: 'Anders' });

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
const clean = () => assert.doesNotMatch(document.body.textContent, /\bnull\b|undefined/);
const loginOk = async (candidate, password) => (await post('/api/login', null, { candidate, password })).token;

test.after(async () => { await server.close(); });

test('an administrator gets an overview, adds users, manages accounts and sees entries', async () => {
  await init();
  await wait();

  // ---- login and the forced password change
  $('#cand').value = 'admin-anders';
  $('#pw').value = 'adm-initial-1';
  await submit($('.setup-form'), 600);
  assert.match($('h1').textContent, /Choose your own password/);
  $('#oldpw').value = 'adm-initial-1';
  $('#newpw').value = 'adm-own-secret-1';
  $('#reppw').value = 'adm-own-secret-1';
  await submit($('.setup-form'), 800);

  // ---- overview: the numbers, then three tabs; Students is open first
  assert.ok($('[data-admin]'), 'administrator screen');
  assert.equal($('.hosp-setup'), null, 'an administrator is not asked for a hospital');
  assert.match($('.who').textContent, /Administrator · Anders/);
  const stats = $$('.stats .stat, .stats > div').map((e) => e.textContent.replace(/\s+/g, ' ').trim());
  assert.ok(stats.some((t) => /^2\s*candidates/.test(t)), `candidates stat in ${stats}`);
  assert.ok(stats.some((t) => /^1\s*supervisors/.test(t)), 'supervisors stat');
  assert.ok(stats.some((t) => /^3\s*cases/.test(t)), 'cases stat');
  assert.ok(stats.some((t) => /^1\s*hospitals/.test(t)), 'hospitals with at least one case');
  assert.ok(!stats.some((t) => /to sign/.test(t)), 'no "to sign" on the overview');
  assert.equal($('.note.reminder'), null, 'no backup reminder on the overview: the backup is under More');
  assert.equal($('.main .stats.four').nextElementSibling.textContent, 'View graphs', 'the graphs under the numbers, above the tabs');
  assert.deepEqual($$('.log-parts .ctab').map((b) => b.textContent), ['Candidates', 'Procedures', 'Hospitals']);
  assert.doesNotMatch($('.main').textContent, /created the candidate account/, 'recent changes are under More');
  assert.equal($('.log-parts .ctab.on').textContent, 'Candidates');
  // tabs like Details and Follow-up in a case: the tapped one is open, and nothing is left over from the slide (the
  // simulated browser cannot animate, so only the end is checked here)
  await click(byText('.log-parts .ctab', 'Hospitals'), 100);
  assert.equal($('.log-parts .ctab.on').textContent, 'Hospitals');
  assert.equal($('.log-parts .tab-line'), null);
  assert.ok(!$('.log-parts').classList.contains('sliding'));
  await click(byText('.log-parts .ctab', 'Candidates'), 100);
  assert.equal($('.tbl'), null, 'no wide tables any more');
  // a row per student, like a supervisor's My students
  assert.deepEqual($$('.srow strong').map((e) => e.textContent), ['CC1001', 'CC1002']);
  // grouped by batch (core.byBatch); these numbers are not year-month and a letter, so one card "No batch", without
  // the numbers a batch has
  assert.deepEqual($$('.main .card.headed .card-head').map((e) => e.textContent), ['No batch']);
  assert.equal($('.main .batch-stats'), null);
  const row1 = byText('.srow', 'CC1001');
  assert.match(row1.textContent, /2 cases · last case 20 Oct/);
  assert.ok(row1.classList.contains('go'), 'a small arrow on the right: it opens (since 0.20.33)');
  assert.equal(row1.querySelector('.tag'), null, 'no "to sign" or "All signed" on a row: an administrator does not sign (since 0.20.15); no targets here either');
  type($('.search'), 'cc 1002');
  assert.deepEqual($$('.srow strong').map((e) => e.textContent), ['CC1002'], 'the search narrows the list');
  type($('.search'), 'zzz');
  assert.match($('.main').textContent, /No candidate matches/);
  type($('.search'), '');
  clean();
  // procedures and hospitals: a tile each, like the student's Progress
  await click(byText('.ctab', 'Procedures'));
  const csTile = byText('.ptile', 'Caesarean section');
  assert.equal(csTile.querySelector('.ptile-total').textContent, '2 cases', 'small and grey at the end of the line (since 0.20.27)');
  assert.equal(csTile.querySelector('.proc-count').textContent, 'Observed 0 · Assisted 0 · Supervised 2 · Independent 0 · 2 candidates2 cases');
  // a search on Procedures and Hospitals too, kept per tab
  // under small headings like the two lists of a new case: a caesarean is under both
  assert.deepEqual($$('.main .card-head').map((x) => [x.textContent, [...x.parentNode.querySelectorAll('.ptile strong')].map((e) => e.textContent)]),
    [['Surgeries', ['Caesarean section', 'Appendicectomy']], ['Deliveries', ['Caesarean section']]]);
  type($('.search'), 'APPEND');
  assert.deepEqual($$('.ptile strong').map((e) => e.textContent), ['Appendicectomy'], 'the search narrows the tiles, any case');
  type($('.search'), 'zzz');
  assert.match($('.main').textContent, /No procedure matches\./);
  type($('.search'), 'append');
  await click(byText('.ctab', 'Hospitals'));
  assert.equal($('.search').value, '', 'each tab has its own search');
  type($('.search'), 'zzz');
  assert.match($('.main').textContent, /No hospital matches\./);
  type($('.search'), 'masanga');
  await click(byText('.ctab', 'Procedures'));
  assert.equal($('.search').value, 'append', 'what was typed is kept');
  type($('.search'), '');
  await click(byText('.ctab', 'Hospitals'));
  assert.equal($('.search').value, 'masanga');
  assert.deepEqual($$('.ptile').map((t) => [t.querySelector('strong').textContent, t.querySelector('.ptile-total').textContent, t.querySelector('.proc-count').textContent]),
    [['Masanga Hospital', '3 cases', 'Observed 0 · Assisted 0 · Supervised 3 · Independent 0 · 2 candidates3 cases']], 'every role, like Procedures (since 0.20.42)');
  assert.equal(byText('.ptile', 'Masanga Hospital').tagName, 'DIV', 'a hospital is not a button: its graph is on the Graphs page');
  clean();

  // ---- Graphs ("View graphs" at the top of the Overview, a page with an arrow back): the filters at the top choose
  // what is counted (everyone, a batch, a candidate or a hospital; the procedures; the role; the period)
  await click(byText('.btn', 'View graphs'), 100);
  assert.equal($('.detail-title h2').textContent, 'Graphs');
  // what to show: a row per choice in one card, the whole value shown, Change on the right
  const filterValues = () => $$('.graph-setup .fact-text strong').map((x) => x.textContent);
  const choice = (label) => $$('.graph-setup .fact').find((f) => f.querySelector('.fact-text > span').textContent === label).querySelector('.change');
  assert.deepEqual(filterValues(), ['Everyone', 'All procedures', 'All roles', 'Last 12 months']);
  assert.equal($('.graph-setup .changed'), null, 'nothing changed yet: every Change is white');
  assert.equal($('.graph-setup .reset'), null, 'and no Reset');
  assert.deepEqual($$('.main .card-head').map((x) => x.textContent), ['What to show', 'Cases per month'], 'no target line for everyone');
  clean(); // without the target line, no stray "null" where it would be
  assert.deepEqual($$('.main .chart-legend > span').map((x) => x.textContent), ['Independent', 'Supervised', 'Assisted', 'Observed'], 'a colour per role, darkest first (since 0.20.33)');
  await click(choice('Period'), 50);
  await click(byText('.sheet .opt', '2026'), 50);
  assert.deepEqual($$('.graph-setup .change.changed').map((b) => b.getAttribute('aria-label')), ['Change period'], 'the changed choice is blue (since 0.20.33)');
  assert.equal($('.graph-setup-head .reset').textContent, 'Reset', 'and Reset on the line of "What to show"');
  const october = () => $$('.chart-col').map((c) => c.getAttribute('aria-label')).find((l) => l.startsWith('October 2026'));
  assert.equal(october(), 'October 2026: 3 cases, 3 supervised');
  await click(choice('Show'), 50);
  assert.deepEqual($$('.sheet .opt > span:first-child').map((x) => x.textContent), ['Everyone', 'A batch', 'A candidate', 'A hospital']);
  await click(byText('.sheet .opt', 'A hospital'), 50);
  assert.deepEqual(filterValues(), ['A hospital', 'Masanga Hospital', 'All procedures', 'All roles', '2026'], 'the first hospital; the other choices stay');
  assert.equal(october(), 'October 2026: 3 cases, 3 supervised');
  await click(choice('Show'), 50);
  await click(byText('.sheet .opt', 'A candidate'), 50);
  assert.equal(filterValues()[1], 'CC1001');
  assert.equal(october(), 'October 2026: 2 cases, 2 supervised');
  await click(choice('Procedures'), 50);
  assert.deepEqual($$('.sheet .opt > span:first-child').map((x) => x.textContent), ['All procedures', 'Surgeries', 'Deliveries', 'Appendicectomy', 'Caesarean section'],
    'all, surgeries, deliveries, then the procedures this candidate has');
  // several procedures at once (since 0.20.32): a tap ticks, Show applies
  await click(byText('.sheet .opt', 'Appendicectomy'), 20);
  await click(byText('.sheet .opt', 'Caesarean section'), 20);
  await click(byText('.sheet .btn', 'Show'), 50);
  assert.equal(filterValues()[2], 'Appendicectomy, Caesarean section');
  assert.equal(october(), 'October 2026: 2 cases, 2 supervised', 'both procedures counted');
  await click(choice('Procedures'), 50);
  assert.deepEqual($$('.sheet .opt.on > .opt-text').map((x) => x.textContent), ['Appendicectomy', 'Caesarean section'], 'what was chosen is ticked');
  await click(byText('.sheet .opt', 'Appendicectomy'), 20);
  await click(byText('.sheet .btn', 'Show'), 50);
  assert.equal(filterValues()[2], 'Caesarean section');
  assert.equal(october(), 'October 2026: 1 case, 1 supervised');
  await click(choice('Role'), 50);
  assert.deepEqual($$('.sheet .opt > span:first-child').map((x) => x.textContent), ['All roles', 'Independent', 'Supervised', 'Assisted', 'Observed'], 'no "Performed": independent and supervised apart (since 0.20.26)');
  // several roles at once (since 0.20.31): a tap ticks, Show applies
  await click(byText('.sheet .opt', 'Independent'), 20);
  await click(byText('.sheet .opt', 'Supervised'), 20);
  assert.deepEqual($$('.sheet .opt.on > .opt-text').map((x) => x.textContent), ['Independent', 'Supervised'], 'two ticked; "All roles" no longer');
  await click(byText('.sheet .btn', 'Show'), 50);
  assert.equal(filterValues()[3], 'Independent, Supervised');
  assert.equal(october(), 'October 2026: 1 case, 1 supervised');
  await click(choice('Role'), 50);
  await click(byText('.sheet .opt', 'All roles'), 20);
  await click(byText('.sheet .opt', 'Observed'), 20);
  await click(byText('.sheet .btn', 'Show'), 50);
  assert.equal(filterValues()[3], 'Observed');
  assert.equal(october(), 'October 2026: 0 cases');
  await click(choice('Show'), 50);
  await click(byText('.sheet .opt', 'A batch'), 50);
  assert.match($('.main').textContent, /No batch to show yet\./, 'none of these candidate numbers is a batch');
  await click($('.graph-setup .reset'), 50);
  assert.deepEqual(filterValues(), ['Everyone', 'All procedures', 'All roles', 'Last 12 months'], 'Reset: back to how the page started');
  assert.equal($('.graph-setup .changed'), null);
  assert.equal($('.graph-setup .reset'), null);
  await click($('.back-btn'), 100);
  assert.ok(byText('.btn', 'View graphs'), 'the arrow goes back to the overview');
  // a long list of choices (candidates, hospitals, procedures) has a search, which finds the grey line (a number) too
  const { openFilterSheet } = await import('../ui.js');
  openFilterSheet('Candidate', Array.from({ length: 10 }, (_, i) => ({ label: `Name ${i}`, sub: `1997-03${'ABCDEFGHIJ'[i]}`, n: i, pick: () => {} })));
  await wait(50);
  assert.ok($('.sheet .search'), 'more than 8 choices: a search');
  type($('.sheet .search'), '03c');
  assert.deepEqual($$('.sheet .opt').filter((o) => !o.hidden).map((o) => o.querySelector('.opt-text').textContent), ['Name 21997-03C']);
  type($('.sheet .search'), 'zzz');
  assert.ok(!byText('.sheet p', 'No match.').hidden);
  await click(byText('.sheet .btn', 'Cancel'), 50);
  clean();
  await click(byText('.tab', 'More'), 400);
  assert.match(byText('.card', 'Recent changes').textContent, /created the candidate account CC1001/, 'recent changes list under More');
  await click(byText('.tab', 'Overview'), 400);

  // ---- one student, in a pop-up over Students; the cases by week, each opens the case pop-up on top, only to read
  await click(byText('.ctab', 'Candidates'));
  await click(byText('.srow', 'CC1001'), 600);
  assert.ok($('#panel.open .sheet'), 'a pop-up, not a page');
  assert.equal($('#panel .case-title').textContent, 'CC1001');
  assert.equal($('.tab.on').textContent, 'Overview', 'opened from Overview');
  assert.ok(byText('.main .srow', 'CC1001'), 'the list is still under it');
  assert.deepEqual($$('#panel .stat').map((e) => [...e.children].map((c) => c.textContent).join(' ')), ['2 cases', '0 signed', '2 to sign']);
  assert.deepEqual($$('#panel .log-parts .ctab').map((b) => b.textContent), ['Cases', 'Progress'], 'no Over time: the graphs are on the Graphs page');
  assert.ok($('#panel .day-head'), 'a heading per week');
  const caseRows = $$('#panel .entry.tap');
  assert.equal(caseRows.length, 2);
  const appRow = caseRows.find((r) => /Appendicectomy/.test(r.textContent));
  assert.deepEqual($$('.e-sub', appRow).map((e) => e.textContent), ['Operated with supervisor · 20 Oct', 'Masanga Hospital']);
  assert.equal(appRow.querySelector('.tag').textContent, 'Not signed yet');
  await click(appRow);
  assert.equal($('#overlay .sheet .case-title').textContent, 'Appendicectomy');
  assert.deepEqual($$('#overlay .sheet .ctab').map((b) => b.textContent), ['Details', 'Follow-up']);
  assert.equal(byText('.sheet button', 'Delete this case'), undefined, 'an administrator cannot delete');
  assert.equal(byText('.sheet button', 'follow-up'), undefined, 'nor add a follow-up');
  clean();
  await click(byText('.sheet .btn', 'Close'));
  assert.ok($('#panel.open'), 'closing the case goes back to the candidate');
  await click(byText('#panel .ctab', 'Progress'));
  assert.match($('#panel').textContent, /No targets yet\. A supervisor sets them\./);
  assert.ok(byText('#panel .ptile', 'Appendicectomy'), 'procedures without a target');
  assert.equal($('#panel .goal-top'), null, 'no targets: no graph');
  // with a target: the same graph as on a supervisor's page of the candidate (since 0.20.17)
  setStandardTargets(server.db, 'ADMIN-ANDERS', { appendectomy: 4 }, new Date().toISOString());
  await click(byText('#panel .sheet-foot .btn', 'Close'), 400); // opened again, the candidate is fetched fresh
  await click(byText('.main .srow', 'CC1001'), 500);
  await click(byText('#panel .ctab', 'Progress'));
  assert.equal($('#panel .card-head').textContent, 'Towards the targets');
  assert.equal($('#panel .card-head-note').textContent, 'Only supervised or independent cases count towards the targets');
  setStandardTargets(server.db, 'ADMIN-ANDERS', { appendectomy: 0 }, new Date().toISOString()); // as before, for the tests below
  // Account: the same pop-up as under Users, on top; "View" by Cases there just goes back to the student
  assert.ok(byText('#panel .case-top .btn', 'Account').querySelector('.srow-cog'), 'a cog right of the word (since 0.20.33)');
  await click(byText('#panel .case-top .btn', 'Account'), 200);
  assert.ok(byText('#overlay .sheet .acct-title', 'Supervisors'));
  await click(byText('#overlay .sheet .fact', 'Cases').querySelector('.change'));
  assert.equal($('#overlay.open'), null);
  assert.equal($('#panel .case-title').textContent, 'CC1001');
  assert.deepEqual($$('#panel .sheet-foot .btn').map((b) => b.textContent), ['Close']);
  await click(byText('#panel .sheet-foot .btn', 'Close'), 400);
  assert.equal($('#panel.open'), null, 'back on the overview');
  assert.equal($('.log-parts .ctab.on').textContent, 'Candidates', 'on the tab it was opened from');

  // ---- Manage users: the list of every account, and (behind "Add users") the page to add users
  assert.deepEqual($$('.nav .tab').map((b) => b.textContent), ['Overview', 'Manage users', 'Download data', 'More'], 'four tabs at the top');
  await click(byText('.tab', 'Manage users'));
  assert.equal($('.main h2'), null, 'no heading: the open tab at the top is the name of the page');
  assert.ok(byText('.users-head .btn', 'Add users'), '"Add users" stays at the top');
  assert.equal($$('.main .srow').length, $$('.main .srow .srow-cog').length, 'a cog on the right of every account (since 0.20.29)');
  assert.ok($$('.main .srow').length > 0);
  // "Standard targets" beside it: a page with an arrow back, like Add users (since 0.20.33; a pop-up before, which a
  // supervisor still has), the same rows as a supervisor's targets, Save in the bar at the bottom
  assert.deepEqual($$('.users-head .btn').map((b) => b.textContent), ['Add users', 'Standard targets'], '"Add users" first, "Standard targets" beside it');
  assert.ok($$('.users-head .btn').every((b) => b.classList.contains('go')), 'each with the small arrow: it opens a page');
  await click(byText('.users-head .btn', 'Standard targets'), 200);
  assert.equal($('.main .detail-title h2').textContent, 'Standard targets');
  assert.equal($('.sheet'), null, 'a page, not a pop-up');
  assert.equal($$('.main .trow').length, TARGET_PROCEDURES.length, 'every procedure that can get a target');
  assert.equal($('.main .std-note'), null, 'no "Standard" notes on the standard itself');
  type($('#t-cs'), '15');
  type($('#t-appendectomy'), '8');
  await click(byText('.bottom-bar .btn', 'Save'), 500);
  assert.match($('#toast').textContent, /Standard targets saved/);
  assert.deepEqual(standardTargets(server.db), { cs: 15, appendectomy: 8 });
  assert.ok(byText('.users-head .btn', 'Standard targets'), 'saved: back to the list of users');
  await click(byText('.users-head .btn', 'Standard targets'), 200);
  assert.equal($('#t-cs').value, '15', 'filled in when opened again');
  type($('#t-cs'), '');
  type($('#t-appendectomy'), '');
  await click(byText('.bottom-bar .btn', 'Save'), 500);
  assert.deepEqual(standardTargets(server.db), {}, 'empty removes them');
  await click(byText('.users-head .btn', 'Standard targets'), 200);
  await click($('.back-btn'), 100);
  assert.ok(byText('.users-head .btn', 'Add users'), 'the arrow goes back to the list');
  assert.equal($$('.srow').length, 4);
  // a small heading per kind of account, like the week headings in History, each over its own rows
  const heads = () => $$('.main .card.headed > .card-head').map((e) => [e.textContent, e.parentNode.querySelectorAll('.srow').length]);
  assert.deepEqual(heads(), [['Administrators', 1], ['Supervisors', 1], ['Candidates', 2]]);
  type($('.search'), 'anna');
  assert.deepEqual($$('.srow strong').map((e) => e.textContent), ['Dr Anna Kamara'], 'the name first');
  assert.deepEqual(heads(), [['Supervisors', 1]], 'only the headings that have rows');
  // like the rows elsewhere: the name in medium, the id under it in plain text, then the grey line
  assert.deepEqual([...$('.srow .srow-main').children].map((e) => [e.tagName, e.className, e.textContent.replace(/ · last login.*/, '')]),
    [['STRONG', '', 'Dr Anna Kamara'], ['SPAN', 'small', 'SUP-ANNA'], ['SPAN', 'muted small', 'Supervisor']]);
  type($('.search'), '');
  // "Show": a button like the filters in History, a pop-up with a row per kind of account and how many there are
  assert.equal($('.main select'), null, 'no drop-down list');
  const showBtn = byText('.filter', 'Show');
  assert.match(showBtn.textContent, /Everyone/);
  assert.ok(!showBtn.classList.contains('on'));
  await click(showBtn, 100);
  assert.deepEqual($$('.sheet .opt').map((o) => [o.firstChild.textContent, o.querySelector('.opt-n').textContent]),
    [['Everyone', '4'], ['Candidates', '2'], ['Supervisors', '1'], ['Administrators', '1']]);
  assert.ok(byText('.sheet .opt', 'Everyone').classList.contains('on'), 'the current choice is marked');
  await click(byText('.sheet .opt', 'Candidates'), 100);
  assert.equal($('#overlay.open'), null, 'one tap chooses and closes');
  assert.equal($$('.srow').length, 2);
  assert.deepEqual(heads(), [['Candidates', 2]]);
  assert.match(byText('.filter', 'Show').textContent, /Candidates/);
  assert.ok(byText('.filter', 'Show').classList.contains('on'), 'coloured while not everyone is shown');
  // "Showing N of M" and "Show all", as in History; the numbers follow the search
  assert.equal($('.shown span').textContent, 'Showing 2 of 4');
  type($('.search'), 'cc1001');
  assert.equal($('.shown span').textContent, 'Showing 1 of 1');
  type($('.search'), 'zzz');
  assert.match($('.main').textContent, /No accounts match/);
  type($('.search'), '');
  await click(byText('.shown .change', 'Show all'), 100);
  assert.equal($$('.srow').length, 4);
  assert.equal($('.shown'), null, 'gone when everyone is shown');
  assert.match(byText('.filter', 'Show').textContent, /Everyone/);
  // the pop-up can also choose Everyone again
  await click(byText('.filter', 'Show'), 100);
  await click(byText('.sheet .opt', 'Supervisors'), 100);
  assert.equal($$('.srow').length, 1);
  await click(byText('.filter', 'Show'), 100);
  await click(byText('.sheet .opt', 'Everyone'), 100);
  assert.equal($$('.srow').length, 4);
  // a student from Manage users: the account's "View" opens the student's pop-up over the list; a tap on the dark
  // layer around it closes it
  await click(byText('.srow', 'CC1002'), 200);
  await click(byText('.sheet .fact', 'Cases').querySelector('.change'), 600);
  assert.equal($('#overlay.open'), null, 'the account closes');
  assert.equal($('#panel .case-title').textContent, 'CC1002');
  assert.equal($('.tab.on').textContent, 'Manage users');
  assert.equal($$('#panel .entry.tap').length, 1);
  await click($('#panel .scrim'), 400);
  assert.equal($('#panel.open'), null);
  assert.equal($$('.srow').length, 4, 'back on the list');

  // ---- add students in bulk: one already exists. "Add users" on Manage users opens a page with an arrow back
  await click(byText('.users-head .btn', 'Add users'));
  assert.equal($('.detail-title h2').textContent, 'Add users');
  assert.equal($('.tab.on').textContent, 'Manage users', 'part of Manage users');
  assert.equal($('.back-btn').getAttribute('aria-label'), 'Back to the list of users');
  // the kind of account in the same switch as elsewhere; the form in a card with a heading, like those under More
  assert.deepEqual($$('.log-parts .ctab').map((b) => b.textContent), ['Candidates', 'Supervisor', 'Administrator']);
  assert.equal($('.log-parts .ctab.on').textContent, 'Candidates');
  assert.equal($('.add-tab .card .card-head').textContent, 'New candidates');
  assert.match($('.add-tab .field-hint').textContent, /One candidate per line/);
  type($('#ids'), 'cc2001 Mohamed  Kamara\nCC2002, CC2003\nCC1001');
  await submit($('.setup-form'), 800);
  assert.match($('.sheet').textContent, /3 accounts created/);
  assert.match($('.sheet').textContent, /Not created: CC1001/);
  assert.match($('.sheet').textContent, /cannot be shown again/);
  // a row per person in a grey box: the name, the id in grey under it (only the id when there is no name), the password on the right
  assert.equal($('.sheet table'), null, 'no table');
  const pwRows = $$('.sheet .pw-row');
  const idOf = (r) => (r.querySelector('.fact-text span') || r.querySelector('.fact-text strong')).textContent;
  const shown = Object.fromEntries(pwRows.map((r) => [idOf(r), r.querySelector('.pw').textContent]));
  assert.deepEqual(Object.keys(shown), ['CC2001', 'CC2002', 'CC2003']);
  assert.ok(await loginOk('CC2001', shown.CC2001), 'the shown password works');
  assert.equal(pwRows[0].querySelector('.fact-text strong').textContent, 'Mohamed Kamara', 'the name is shown with the password, first');
  assert.deepEqual($$('.sheet .sheet-foot .btn').map((b) => b.textContent), ['Done', 'Copy all']);
  await click(byText('.sheet .btn', 'Done'));
  assert.equal($('#ids').value, '', 'the list is cleared');
  clean();

  // ---- add a supervisor
  await click(byText('.log-parts .ctab', 'Supervisor'));
  assert.equal($('.add-tab .card .card-head').textContent, 'New supervisor');
  assert.equal($('label[for=newname]').textContent, 'Name');
  assert.equal($('label[for=newname]').nextElementSibling.textContent, 'Candidates see it next to a signature.', 'the hint in grey under the label');
  type($('#newid'), 'sup-ben');
  type($('#newname'), 'Dr Ben Sesay');
  await submit($('.setup-form'), 800);
  assert.match($('.sheet').textContent, /Supervisor account created/);
  const supPw = $('.sheet .pw-row .pw').textContent;
  assert.equal(server.db.prepare("SELECT role, display_name FROM users WHERE candidate = 'SUP-BEN'").get().display_name, 'Dr Ben Sesay');
  assert.ok(await loginOk('SUP-BEN', supPw));
  await click(byText('.sheet .btn', 'Done'));

  // an invalid id is refused on the screen
  await click(byText('.log-parts .ctab', 'Administrator'));
  assert.equal($('label[for=newname]').nextElementSibling.textContent, 'Shown at the top of their own screen.', 'administrators do not sign, so no word about signatures');
  type($('#newid'), '!');
  await submit($('.setup-form'), 100);
  assert.match($('.error').textContent, /2 to 20/);

  // ---- the arrow goes back to the list; the new student has the name that was typed
  await click($('.back-btn'), 400);
  assert.ok(byText('.users-head .btn', 'Add users'), 'back on the list');
  assert.ok(byText('.srow', 'Mohamed Kamara'), 'the name is in the list');
  type($('.search'), 'mohamed');
  assert.deepEqual($$('.srow strong').map((e) => e.textContent), ['Mohamed Kamara'], 'search finds a name');
  type($('.search'), '');

  // ---- a student: give a supervisor access
  await click(byText('.srow', 'CC1002'), 200);
  // laid out like the case pop-up: a heading that stays, grey boxes with a row per fact and a round button on the right
  assert.equal($('.sheet .sheet-head .case-title').textContent, 'CC1002');
  assert.equal($('.sheet .sheet-head .case-sub').textContent, 'Candidate');
  assert.deepEqual($$('.sheet .acct > .facts:first-of-type .fact-text > span').map((e) => e.textContent), ['Name', 'Password', 'Last login', 'Status', 'Cases']);
  assert.equal(byText('.sheet .fact', 'Name').querySelector('.change').textContent, 'Add');
  assert.equal($('.sheet .link'), null, 'no underlined links (only "Delete … for good" for a disabled account)');
  assert.deepEqual($$('.sheet .sheet-foot .btn').map((b) => b.textContent), ['Close']);
  assert.match(byText('.sheet .acct-title', 'Supervisors').nextElementSibling.nextElementSibling.textContent, /None yet/);
  // ---- give the student a supervisor: a list to choose from, one tap adds
  assert.equal($('.sheet select'), null, 'no drop-down list');
  await click(byText('.sheet .btn', 'Add a supervisor'), 100);
  assert.match($('.sheet h3').textContent, /Add a supervisor/);
  await click(byText('.sheet .opt', 'Dr Anna Kamara'), 700);
  assert.match($('#toast').textContent, /Added/);
  assert.equal(server.db.prepare("SELECT COUNT(*) AS n FROM assignments WHERE supervisor = 'SUP-ANNA' AND student = 'CC1002'").get().n, 1);
  // a supervisor by name, the id in grey under it, Remove on the right; all in one grey box
  const supRow = byText('.sheet .acct .facts .fact', 'Dr Anna Kamara');
  assert.deepEqual([...supRow.querySelector('.fact-text').children].map((e) => e.textContent), ['Dr Anna Kamara', 'SUP-ANNA']);
  await click(byText('.sheet .btn', 'Add a supervisor'), 100);
  assert.deepEqual($$('.sheet .opt > span:first-child').map((e) => e.textContent), ['Dr Ben Sesay'], 'only supervisors not added yet');
  await click(byText('.sheet .btn', 'Cancel'), 100);
  assert.equal($('.sheet .case-title').textContent, 'CC1002', 'Cancel goes back to the account');
  await click(byText('.sheet .btn', 'Close'));
  // the supervisor's pop-up lists the student the same way
  await click(byText('.srow', 'SUP-ANNA'), 200);
  assert.equal($('.sheet .case-title').textContent, 'Dr Anna Kamara', 'the name first');
  assert.equal($('.sheet .case-sub').textContent, 'Supervisor · SUP-ANNA');
  assert.equal(byText('.sheet .fact', 'Cases'), undefined, 'cases only for a candidate');
  const studentRow = byText('.sheet .acct .facts .fact', 'CC1002');
  assert.ok(studentRow.closest('.facts').previousElementSibling.matches('.acct-note'), 'under the Candidates heading');
  await click(studentRow.querySelector('.change'), 700);
  assert.equal(server.db.prepare('SELECT COUNT(*) AS n FROM assignments').get().n, 0);
  assert.match($('.sheet').textContent, /None yet/);
  clean();
  await click(byText('.sheet .btn', 'Close'));
  await click(byText('.srow', 'CC1002'), 200);

  // ---- give a student a name afterwards: its own pop-up, Cancel and Save at the bottom
  await click(byText('.sheet .fact', 'Name').querySelector('.change'), 100);
  assert.equal($('.sheet h3').textContent, 'Add a name');
  assert.deepEqual($$('.sheet .sheet-foot .btn').map((b) => b.textContent), ['Cancel', 'Save']);
  await click(byText('.sheet .btn', 'Cancel'), 100);
  assert.equal($('.sheet .case-title').textContent, 'CC1002', 'Cancel goes back to the account');
  await click(byText('.sheet .fact', 'Name').querySelector('.change'), 100);
  type($('#rename'), '  Fatmata   Bangura ');
  await click(byText('.sheet .btn', 'Save'), 800);
  assert.match($('#toast').textContent, /Name saved/);
  assert.equal($('.sheet .case-title').textContent, 'Fatmata Bangura');
  assert.match($('.sheet .case-sub').textContent, /Candidate · CC1002/);
  assert.equal(server.db.prepare("SELECT display_name FROM users WHERE candidate = 'CC1002'").get().display_name, 'Fatmata Bangura');
  assert.equal(byText('.sheet .fact', 'Name').querySelector('.change').textContent, 'Change');

  // ---- reset a password: confirm first, then shown once
  await click(byText('.sheet .change', 'New password'), 100);
  assert.match($('.sheet').textContent, /New password for CC1002\?/);
  await click(byText('.sheet .btn', 'Cancel'), 100);
  await click(byText('.sheet .change', 'New password'), 100);
  await click(byText('.sheet .btn', 'Reset password'), 800);
  const newPw = $('.sheet .pw-row .pw').textContent;
  assert.ok(await loginOk('CC1002', newPw), 'the new initial password works');
  assert.equal((await post('/api/login', null, { candidate: 'CC1002', password: 'initial-pw-1' })).error, 'bad_credentials');
  await click(byText('.sheet .btn', 'Done'));

  // ---- disable and enable
  await click(byText('.srow', 'CC1002'), 200);
  await click(byText('.sheet .change', 'Disable'), 100);
  assert.match($('.sheet').textContent, /Disable CC1002\?/);
  await click(byText('.sheet .btn.danger', 'Disable'), 800);
  assert.match($('.sheet').textContent, /Disabled/);
  assert.equal((await post('/api/login', null, { candidate: 'CC1002', password: newPw })).error, 'bad_credentials');
  assert.equal($('.sheet .e-tags .tag').textContent, 'Disabled', 'a tag in the heading, like in the list');
  await click(byText('.sheet .change', 'Enable'), 800);
  assert.match($('.sheet').textContent, /Active/);
  assert.equal(byText('.sheet .link', 'for good'), undefined, 'an active account cannot be deleted');
  await click(byText('.sheet .btn', 'Close'));

  // ---- delete an account for good: only after disabling it, and after a second confirmation
  await click(byText('.srow', 'CC2003'), 200);
  await click(byText('.sheet .change', 'Disable'), 100);
  await click(byText('.sheet .btn.danger', 'Disable'), 800);
  await click(byText('.sheet .link', 'for good'), 100);
  assert.match($('.sheet').textContent, /Delete CC2003 for good\?/);
  assert.match($('.sheet').textContent, /cannot be undone/);
  await click(byText('.sheet .btn', 'Cancel'), 100);
  assert.equal(server.db.prepare("SELECT COUNT(*) AS n FROM users WHERE candidate = 'CC2003'").get().n, 1, 'Cancel deletes nothing');
  await click(byText('.sheet .link', 'for good'), 100);
  await click(byText('.sheet .btn.danger', 'Delete for good'), 800);
  assert.equal(server.db.prepare("SELECT COUNT(*) AS n FROM users WHERE candidate = 'CC2003'").get().n, 0);
  assert.equal(byText('.srow', 'CC2003'), undefined, 'gone from the user list');

  // ---- your own account offers no reset or disable
  await click(byText('.srow', 'ADMIN-ANDERS'), 200);
  assert.match($('.sheet').textContent, /your own account/);
  assert.equal(byText('.sheet .change', 'New password'), undefined);
  assert.equal(byText('.sheet .change', 'Disable'), undefined);
  assert.equal(byText('.sheet .change', 'Log out everywhere'), undefined, 'it would log you out at once: Log out is under More');
  await click(byText('.sheet .btn', 'Close'));

  // ---- the changes are listed under More
  await click(byText('.tab', 'More'), 400);
  assert.match($('.main').textContent, /ADMIN-ANDERS reset the password of CC1002/);
  assert.match($('.main').textContent, /disabled CC1002/);
  assert.match($('.main').textContent, /ADMIN-ANDERS deleted CC2003 and its data for good/);
  // a log: the date and time of each change, not "3 days ago"
  assert.ok($$('.audit .audit-at').every((e) => /^\d{1,2} \w{3}( \d{4})? \d{2}:\d{2}$/.test(e.textContent)), $$('.audit .audit-at').map((e) => e.textContent).join());
  assert.doesNotMatch($('.main').textContent, new RegExp(newPw), 'no password anywhere on the page');

  // ---- More, then log out
  assert.match($('.main').textContent, /ADMIN-ANDERS/);
  assert.deepEqual($$('.more-tab > .card > .card-head, .more-tab summary strong').map((x) => x.textContent), ['Account', 'Backup', 'Advanced']);
  // Recent changes is under Advanced, after About: shut at first, and it stays open when the tab is drawn again
  const changes = () => $('details.advanced');
  assert.equal(changes().querySelector('summary .muted').textContent, 'About and recent changes');
  assert.deepEqual($$('h3', changes()).map((e) => e.textContent), ['About', 'Recent changes']);
  assert.equal(changes().open, false);
  changes().querySelector('summary').click();
  await wait(50);
  assert.equal(changes().open, true);
  await click(byText('.tab', 'More'), 400);
  assert.equal(changes().open, true, 'still open after a fresh answer from the server');

  // ---- spreadsheet downloads, on their own tab: Anonymous on or off and the file format in one card, a row per file
  // with a tick box, and Select all and Download in the bar at the bottom of the screen, like a supervisor's To sign
  await click(byText('.tab', 'Download data'), 300);
  assert.equal($('.tab.on').textContent, 'Download data');
  assert.equal($('.main h2'), null, 'no heading: the open tab at the top is the name of the page');
  const dl = $('.downloads');
  assert.equal($('select', dl), null, 'no drop-down list');
  assert.equal($('.ctab', dl), null, 'no switch');
  const anon = $('.toggle-row', dl);
  assert.equal(anon.getAttribute('role'), 'switch');
  assert.equal(anon.getAttribute('aria-checked'), 'true', 'anonymous at first');
  assert.equal(anon.querySelector('.fact-text strong').textContent, 'Yes');
  const formatValue = () => byText('.fact', 'File format', dl).querySelector('strong').textContent;
  assert.equal(formatValue(), 'Excel', 'Excel format (;) at first');
  const formatMenu = $('.hpick', dl);
  assert.ok(formatMenu.hidden, 'the format menu is closed at first');
  await click($('[aria-label="Change file format"]', dl), 50);
  assert.ok(!formatMenu.hidden, '"Change" opens a menu, like the hospital');
  assert.deepEqual($$('.row-btn', formatMenu).map((b) => [b.textContent, b.classList.contains('on')]), [['Excel', true], ['Other programs', false]]);
  await click($('.hpick-x', formatMenu), 50);
  assert.ok(formatMenu.hidden, 'and × closes it');
  assert.deepEqual($$('.dl-files .dl-row strong').map((e) => e.textContent), ['Progress per candidate', 'Procedures per candidate', 'Procedures per hospital', 'Every case', 'Follow-up changes', 'Codebook']);
  assert.equal($$('.dl-files input[type=checkbox]:checked').length, 0, 'nothing ticked at first');
  const dlBtn = () => byText('.bottom-bar .btn', 'ownload');
  const allBtn = () => byText('.bottom-bar .btn', 'Select ');
  assert.equal(dlBtn().textContent, 'Select files to download');
  assert.ok(dlBtn().disabled);
  const tick = (title) => byText('.dl-row', title).querySelector('input').click(); // tapping the row ticks it too (a label)
  await click(allBtn(), 50);
  assert.equal(dlBtn().textContent, 'Download 6 files');
  assert.equal(allBtn().textContent, 'Select none');
  await click(allBtn(), 50);
  assert.equal(dlBtn().textContent, 'Select files to download');
  // anonymous: a code instead of the candidate number, and no names
  tick('Procedures per candidate');
  assert.equal(dlBtn().textContent, 'Download 1 file');
  await click(dlBtn(), 600);
  assert.match($('#toast').textContent, /1 file downloaded/);
  assert.equal(saved.length, 1);
  assert.match(saved[0].filename, /^logbook-procedures-anonymous-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv1 = await saved[0].blob.text(); // text() drops the byte order mark; the file itself keeps it
  assert.deepEqual([...Buffer.from(await saved[0].blob.arrayBuffer()).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(csv1, /^candidate_code;procedure_id;procedure;/);
  assert.match(csv1, /\nS-[0-9A-F]{8};cs;Caesarean section;0;0;1;0;1;1;0;0;1\r?\n/, 'counts, then follow-ups done and open');
  assert.doesNotMatch(csv1, /CC1001|CC1002/);
  // with names, in the other format
  await click(anon);
  assert.equal(anon.getAttribute('aria-checked'), 'false', 'tapping the row turns it off, in place');
  assert.equal(anon.querySelector('.fact-text strong').textContent, 'No');
  await click($('[aria-label="Change file format"]', dl), 50);
  await click(byText('.hpick .row-btn', 'Other programs', dl), 50);
  assert.ok(formatMenu.hidden, 'choosing closes the menu');
  assert.equal(formatValue(), 'Other programs');
  assert.equal(localStorage.getItem('logbook.csvDelimiter'), ',', 'remembered on this device');
  assert.ok(byText('.dl-row', 'Procedures per candidate').querySelector('input').checked, 'what was ticked stays ticked');
  tick('Procedures per candidate');
  tick('Codebook');
  tick('Every case');
  assert.equal(dlBtn().textContent, 'Download 2 files');
  await click(dlBtn(), 900);
  assert.match($('#toast').textContent, /2 files downloaded/);
  assert.equal(saved.length, 3, 'in the order of the list');
  assert.match(saved[1].filename, /^logbook-entries-\d{4}-\d{2}-\d{2}\.csv$/);
  const csv2 = await saved[1].blob.text();
  assert.match(csv2, /^candidate,name,entry_id,performed_on,entered_on,hospital,/);
  assert.match(csv2, /,procedure_id,procedure,role_id,role,/, 'the role as a code that never changes, and in words');
  assert.match(csv2, /,Masanga Hospital,cs,Caesarean section,/);
  assert.match(csv2, /,followup_status,/);
  assert.match(saved[2].filename, /^logbook-codebook-\d{4}-\d{2}-\d{2}\.csv$/);
  assert.match(await saved[2].blob.text(), /^file,column,meaning,code,code_meaning/);
  await click($('[aria-label="Change file format"]', dl), 50);
  await click(byText('.hpick .row-btn', 'Excel', dl), 50);
  clean();
  await click(byText('.tab', 'More'), 400);
  assert.match(byText('.card', 'Recent changes').textContent, /downloaded the anonymous "Procedures per candidate" spreadsheet/, 'downloads are listed under Recent changes');
  assert.match(byText('.card', 'Recent changes').textContent, /downloaded the "Every case" spreadsheet/);
  assert.match($('.main').textContent, /Treat it with care\./);
  assert.match($('.main').textContent, /Last backup\s*Never/);
  // the same More as a student's: "Advanced" with About (version, server) and "Your data"
  assert.deepEqual($$('details.advanced .fact-text > span').map((x) => x.textContent), ['Version', 'Server', 'Your data']);
  await click(byText('details.advanced .fact', 'Your data').querySelector('.change'));
  assert.match($('.sheet h3').textContent, /Your data/);
  await click(byText('.sheet .btn', 'Close'));
  await click(byText('.btn', 'Download backup'), 600);
  assert.equal(saved.length, 4);
  assert.match(saved[3].filename, /^logbook-backup-\d{4}-\d{2}-\d{2}\.db$/);
  assert.equal(Buffer.from(await saved[3].blob.arrayBuffer()).subarray(0, 15).toString(), 'SQLite format 3', 'a real database file');
  assert.match($('.main').textContent, /Last backup\s*just now/);
  await click(byText('.tab', 'Overview'));
  await click(byText('.tab', 'More'));
  await click(byText('.btn', 'Log out'), 100);
  await click(byText('.sheet .btn.danger', 'Log out'), 500);
  assert.ok($('#cand'), 'login screen');
  assert.equal(localStorage.getItem('logbook.session'), null);
});

test('an administrator removes a signature in the case pop-up (since 0.20.36)', async () => {
  await studentWithEntries('CC1500', ['cs', 'appendectomy']);
  const [csId] = server.db.prepare("SELECT id FROM events WHERE owner = 'CC1500' AND type = 'entry' ORDER BY seq").all().map((r) => r.id);
  signEntries(server.db, { id: 'SUP-ANNA', name: 'Dr Anna Kamara' }, 'CC1500', [csId], '2026-10-25T09:00:00.000Z');
  $('#cand').value = 'ADMIN-ANDERS';
  $('#pw').value = 'adm-own-secret-1';
  await submit($('.setup-form'), 800);
  await click(byText('.ctab', 'Candidates'));
  await click(byText('.srow', 'CC1500'), 600);
  assert.deepEqual($$('#panel .stat').map((e) => [...e.children].map((c) => c.textContent).join(' ')), ['2 cases', '1 signed', '1 to sign']);
  // not on a case that is not signed
  await click($$('#panel .entry.tap').find((r) => /Not signed yet/.test(r.textContent)));
  assert.equal(byText('.sheet button', 'Remove signature'), undefined, 'nothing to remove');
  await click(byText('.sheet .btn', 'Close'));
  const signedRow = () => $$('#panel .entry.tap').find((r) => r.querySelector('.tag.ok'));
  await click(signedRow());
  assert.match($('.sheet .case-signed').textContent, /Signed by Dr Anna Kamara on 25 Oct/);
  // asks first; Cancel goes back to the case
  await click(byText('.sheet button', 'Remove signature'));
  assert.equal($('.sheet h3').textContent, 'Remove the signature?');
  assert.match($('.sheet p').textContent, /signed by Dr Anna Kamara on 25 Oct. The case will be "Not signed yet" again/);
  await click(byText('.sheet .btn', 'Cancel'));
  assert.ok($('.sheet .case-signed'), 'back in the case');
  await click(byText('.sheet button', 'Remove signature'));
  await click(byText('.sheet .btn.danger', 'Remove signature'), 800);
  assert.match($('#toast').textContent, /Signature removed/);
  assert.equal($('#overlay .sheet'), null, 'the case closes');
  assert.equal(signedRow(), undefined, 'the case is not signed any more');
  assert.deepEqual($$('#panel .stat').map((e) => [...e.children].map((c) => c.textContent).join(' ')), ['2 cases', '0 signed', '2 to sign']);
  assert.equal(server.db.prepare("SELECT COUNT(*) AS n FROM events WHERE owner = 'CC1500' AND type = 'sign'").get().n, 1, 'the signature is not deleted: an unsign event is added');
  assert.equal(server.db.prepare("SELECT COUNT(*) AS n FROM events WHERE owner = 'CC1500' AND type = 'unsign'").get().n, 1);
  await click(byText('#panel .sheet-foot .btn', 'Close'), 300);
  await click(byText('.tab', 'More'), 500);
  assert.match(byText('.card', 'Recent changes').textContent, /removed a signature by SUP-ANNA from a case of CC1500/);
  clean();
  await click(byText('.btn', 'Log out'), 100);
  await click(byText('.sheet .btn.danger', 'Log out'), 500);
  assert.ok($('#cand'), 'login screen');
});

test('an administrator whose session ended is sent back to login', async () => {
  $('#cand').value = 'ADMIN-ANDERS';
  $('#pw').value = 'adm-own-secret-1';
  await submit($('.setup-form'), 800);
  assert.ok($('[data-admin]'));
  assert.equal(byText('.top button', 'Refresh'), undefined, 'no Refresh button');
  // a page on show is fetched again when the app comes back on the screen, and typing in the search goes on
  await click(byText('.tab', 'Manage users'), 600);
  const search = $('.search');
  search.focus();
  search.value = 'CC';
  search.dispatchEvent(new window.Event('input', { bubbles: true }));
  await addUser(server.db, 'CC1777', 'initial-pw-1');
  document.dispatchEvent(new window.Event('visibilitychange'));
  await wait(600);
  assert.ok(byText('.srow strong', 'CC1777'), 'an account added meanwhile shows up by itself');
  assert.equal(document.activeElement, $('.search'), 'the search field keeps the keyboard');
  assert.equal($('.search').value, 'CC');
  // a student's page too: a case synced meanwhile shows up when the app comes back on the screen
  await click(byText('.tab', 'Overview'), 600);
  await click(byText('.srow', 'CC1001'), 600);
  assert.equal($$('.entry.tap').length, 2);
  await post('/api/sync', tokA, {
    cursor: 0,
    events: [{ id: '00000000-0000-4000-8000-000000000999', type: 'entry', ts: new Date().toISOString(), hospital: 'Masanga Hospital', procedure: 'cs', role: 'assisting', performed_on: '2026-10-21', entered_on: '2026-10-21', schema: 1 }],
  });
  document.dispatchEvent(new window.Event('visibilitychange'));
  await wait(600);
  assert.equal($$('.entry.tap').length, 3, 'fetched again by itself');
  assert.equal($('#panel .case-title').textContent, 'CC1001', 'still the same candidate');
  server.db.prepare('DELETE FROM sessions').run();
  // fetched again: the server says the session ended; the student's pop-up does not stay over the login screen
  $('#panel .log-parts .ctab:not(.on)').click();
  document.dispatchEvent(new window.Event('visibilitychange'));
  await wait(600);
  assert.ok($('#cand'), 'back at the login screen');
  assert.equal($('#panel.open'), null);
  assert.match(document.body.textContent, /session has ended/);
  assert.equal($('[data-admin]'), null);
});
