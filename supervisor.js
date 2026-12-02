// supervisor.js — the screens a supervisor sees: their students, the cases waiting for a signature, each
// student's progress and targets, and a list to find more students. Plain JavaScript, no build step.
//
// A supervisor needs internet for everything here. Nothing is stored on the tablet: the list of
// students and their cases are fetched from the server each time, and signing is checked by the server.
// app.js decides when to show this (the logged-in account has the role "supervisor").

import { procName } from './config.js';
import * as core from './core.js';
import * as api from './api.js';
import {
  h, daysAgo, stat, cases, accountLines, appShell, pageScroll, setPageScroll, keepTyping, toast, closeSheet, confirmSheet, caseRow, fact, privacyFact, advancedCard,
  procedureProgress, openTargetsSheet, segSwitch, showPanel, closePanel, headedCard, batchCards, progressChart, candidateTags, ofTargets,
  tabWord,
} from './ui.js';

const ENDED = Symbol('session ended'); // the server ended the session; app.js shows the login screen

// Everything this screen remembers while it is open. Replaced on every new login.
const sv = {
  token: null, tab: 'students',
  students: null, candidates: null, query: '', myQuery: '', mineQuery: '', // query: the search on Manage students, Add; myQuery: on My students; mineQuery: on Manage students, Your candidates
  loading: false, error: '',
  detail: null, // { candidate, events, entries, selected:Set, loading, error }
  detailTab: 'sign', // on a student's page: 'sign', 'signed' or 'progress'
};
let ctx = null; // { root, session, version, onAuthError, onLogout, openChangePassword }

export function mountSupervisor(c) {
  ctx = c;
  if (sv.token !== c.session.token) {
    Object.assign(sv, { token: c.session.token, tab: 'students', students: null, candidates: null, query: '', myQuery: '', mineQuery: '', loading: false, error: '', detail: null, detailTab: 'sign' });
  }
  paint();
  watchVisibility();
  if (sv.students === null && !sv.loading) loadStudents();
}

// ---- drawing -----------------------------------------------------------------

// Redraw only if the supervisor screen is what is on show: a slow reply must not paint over the login screen.
function draw() {
  if (ctx && ctx.root.querySelector('[data-sv]')) paint();
}

// The page of the tab, and over it, while a student is open, the student's pop-up (showPanel in ui.js), drawn again
// with it. panelTop: the pop-up starts at the top (another student, another tab) instead of where it was scrolled.
let panelTop = false;
function paint() {
  const y = pageScroll();
  const typing = keepTyping(ctx.root);
  ctx.root.replaceChildren(appShell({ 'data-sv': '' }, [header(), nav()], body()));
  if (y) setPageScroll(y);
  if (sv.detail) showPanel({ ...detailView(), label: `Candidate ${sv.detail.candidate}`, onClose: closeDetail, top: panelTop });
  else closePanel();
  panelTop = false;
  typing();
}

// Back to My students, fetched again for the new counts.
function closeDetail() {
  sv.detail = null;
  loadStudents();
}

function header() {
  return h('header', { class: 'top' },
    h('div', { class: 'brand' },
      h('strong', {}, 'CapaCare logbook'),
      h('span', { class: 'who' }, `Supervisor · ${ctx.session.name || ctx.session.candidate}`)));
}

function nav() {
  const waiting = (sv.students || []).reduce((n, s) => n + s.unsigned, 0);
  const tabs = [['students', 'My candidates'], ['manage', 'Manage candidates'], ['more', 'More']];
  return h('nav', { class: 'nav' }, tabs.map(([id, label]) =>
    // a student's page is part of My students, so that tab stays chosen there; tapping it goes back to the list
    h('button', { class: 'tab' + (sv.tab === id ? ' on' : ''), onclick: () => goTab(id) },
      tabWord(label), id === 'students' && waiting > 0 ? h('span', { class: 'badge' }, waiting) : null)));
}

function body() {
  if (sv.tab === 'manage') return manageView();
  if (sv.tab === 'more') return moreView();
  return studentsView();
}

function goTab(id) {
  sv.tab = id;
  sv.detail = null;
  setPageScroll(0);
  // fetched again every time, so the list is never old; what was there stays on show until the answer comes
  if (id === 'students') loadStudents();
  if (id === 'manage') { loadCandidates(); loadStudents(); } // Add students and Remove students
  draw();
}

// There is no Refresh button: each page is fetched when it is opened, and the page on show is fetched again
// when the app comes back on the screen (switched back to, screen turned on), so entries students synced
// meanwhile show up by themselves. Not while a pop-up is open: that would change what it is about.
function refreshCurrent() {
  if (sv.detail) loadDetail(sv.detail.candidate, { quiet: true });
  else if (sv.tab === 'manage') { loadCandidates(); loadStudents(); }
  else if (sv.tab === 'students') loadStudents();
}

let watching = false;
function watchVisibility() {
  if (watching) return;
  watching = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !ctx || !ctx.root.querySelector('[data-sv]')) return;
    if (document.getElementById('overlay')?.classList.contains('open') || sv.loading || sv.detail?.loading) return;
    refreshCurrent();
  });
}

// ---- talking to the server ---------------------------------------------------------

async function call(fn) {
  try { return await fn(ctx.session.token); }
  catch (e) {
    if (ctx.onAuthError(e)) return ENDED;
    throw e;
  }
}

async function loadStudents() {
  sv.loading = true;
  sv.error = '';
  draw();
  try {
    const r = await call(api.supStudents);
    if (r === ENDED) return;
    sv.students = r.students;
  } catch (e) { sv.error = e.message; }
  sv.loading = false;
  draw();
}

async function loadCandidates() {
  sv.loading = true;
  sv.error = '';
  draw();
  try {
    const r = await call(api.supCandidates);
    if (r === ENDED) return;
    sv.candidates = r.candidates;
  } catch (e) { sv.error = e.message; }
  sv.loading = false;
  draw();
}

const nameOf = (candidate) => ((sv.students || []).find((s) => s.candidate === candidate) || {}).name || null;

// quiet: fetch again in the background; the page on show stays until the answer comes, and what the
// supervisor ticked stays ticked (new entries come in unticked, like on opening).
async function loadDetail(candidate, { quiet = false } = {}) {
  const old = quiet && sv.detail && sv.detail.candidate === candidate && !sv.detail.error ? sv.detail : null;
  const d = { candidate, events: [], entries: [], standard: {}, selected: new Set(), loading: true, error: '' };
  if (!old) {
    sv.detail = d;
    panelTop = true;
    draw();
  }
  let cursor = 0;
  try {
    for (let page = 0; page < 100; page++) {
      const at = cursor;
      const r = await call((t) => api.supEntries(t, candidate, at));
      if (r === ENDED) return;
      d.events.push(...r.events);
      d.standard = r.standard_targets || {}; // the standard targets for every student
      cursor = r.cursor;
      if (!r.has_more) break;
    }
    d.entries = core.derive(d.events);
    // nothing is ticked at first: the supervisor ticks what they supervised (or Tick all). Fetched again in the
    // background, what was ticked stays ticked as long as it is still waiting; new entries come in unticked.
    d.selected = new Set(old ? d.entries.filter((e) => !e.sign && old.selected.has(e.id)).map((e) => e.id) : []);
  } catch (e) { d.error = e.message; }
  d.loading = false;
  if (old) {
    if (sv.detail !== old || d.error) return; // moved on meanwhile, or no answer: keep what is on show
    sv.detail = d;
    draw();
  } else if (sv.detail === d) draw();
}

// ---- My students ----------------------------------------------------------------------

function studentsView() {
  const list = sv.students;
  let content;
  if (sv.error) content = errorBox();
  else if (list === null) content = h('p', { class: 'muted' }, 'Loading…');
  else if (!list.length) {
    content = h('div', { class: 'card' },
      h('h3', {}, 'No candidates yet'),
      h('p', {}, 'Open "Manage candidates" and add the candidate numbers of the candidates you supervise. After that you can see their cases and sign them.'),
      h('button', { class: 'btn wide', onclick: () => goTab('manage') }, 'Add candidates'));
  } else {
    // a search like the one on Manage students: candidate number or name; the list narrows while typing. Under it a
    // white card per batch, the newest first, like an administrator's Overview (batchCards in ui.js, since 0.20.12)
    const input = h('input', { type: 'search', placeholder: 'Search name or candidate number', class: 'search', value: sv.myQuery, autocapitalize: 'characters', autocomplete: 'off' });
    const box = h('div', {});
    const row = (s) => h('li', {},
      // the small arrow at the right edge (.srow.go, since 0.20.34): the row opens the candidate, like an administrator's Overview
      h('button', { class: 'srow go', onclick: () => { sv.detailTab = 'sign'; loadDetail(s.candidate); } },
        h('span', { class: 'srow-main' },
          accountLines(s.candidate, s.name),
          h('span', { class: 'muted small' }, lastLogged(s, { share: true }))),
        // "No new cases in the last N months" and what waits for a signature (candidateTags in ui.js); how much of the
        // targets is in the grey line since 0.20.33 (a tag before), like an administrator's Overview
        candidateTags({ lastLogged: s.last_logged, toSign: s.unsigned, entries: s.entries })));
    const drawList = () => {
      sv.myQuery = input.value;
      const shown = list.filter(matches(input.value));
      box.replaceChildren(...(shown.length ? batchCards(shown, row)
        : [h('p', { class: 'muted' }, 'None of your candidates match. Check the name or the candidate number.')]));
    };
    input.addEventListener('input', drawList);
    drawList();
    content = [input, box];
  }
  return h('section', {}, content); // no heading: the open tab at the top (My students) is the page's name
}

// The search on every list of candidates: the candidate number or the name, case and spaces ignored.
const matches = (text) => {
  const q = core.normCandidate(text);
  return (c) => c.candidate.includes(q) || (c.name || '').toUpperCase().replace(/\s+/g, '').includes(q);
};

// "12 cases · last case logged 3 days ago" (the day the student logged it on their tablet), or just "No cases yet".
// share: "12 cases · 62% of targets · last case logged 3 days ago" when there are targets (My candidates, since 0.20.33).
const lastLogged = (s, { share = false } = {}) => (s.entries
  ? [cases(s.entries), share && s.target_share !== null && s.target_share !== undefined ? ofTargets(s.target_share) : null, `last case logged ${daysAgo(s.last_logged)}`].filter(Boolean).join(' · ')
  : 'No cases yet');

function errorBox() {
  return h('div', { class: 'card' },
    h('p', { class: 'error' }, sv.error),
    h('button', { class: 'btn', onclick: refreshCurrent }, 'Try again'));
}

// ---- one student ----------------------------------------------------------------------

// A student opens in a big pop-up over My students (showPanel in ui.js), laid out like the case pop-up: at the top,
// staying there, the candidate number with the name under it, and under them the three tabs; then the numbers and the
// tab's cases, which scroll; at the bottom Close, and on To sign also Sign. (Removing a student is under Manage
// students.) Each case is a short row (caseRow in ui.js, shared with an administrator's student); tapping it opens
// the whole case on top, only to read. Returns { head, body, action } for showPanel.
function detailView() {
  const d = sv.detail;
  const name = nameOf(d.candidate);
  const who = name || d.candidate; // first on the grey line of a case pop-up: whose case it is
  // the numbers, which are the same on every tab, above the tabs: all in the heading, which stays while the rest scrolls
  const head = (tabs, stats = null) => h('div', { class: 'sheet-head' },
    h('div', { class: 'case-top' },
      h('div', { class: 'case-top-text' }, h('h3', { class: 'case-title' }, name || d.candidate), name ? h('p', { class: 'case-sub' }, d.candidate) : null)),
    stats, tabs);
  if (d.loading) return { head: head(null), body: h('p', { class: 'muted' }, 'Loading cases…') };
  if (d.error) return { head: head(null), body: h('div', { class: 'card' }, h('p', { class: 'error' }, d.error), h('button', { class: 'btn', onclick: () => loadDetail(d.candidate) }, 'Try again')) };

  const unsigned = d.entries.filter((e) => !e.sign);
  const signed = d.entries.filter((e) => e.sign);
  const signBtn = h('button', { class: 'btn save', type: 'button', onclick: () => confirmSign(d) });
  // "Select all" / "Select none" on a row above the cases (Close and Sign are at the bottom): Select none when
  // everything is selected. A round outlined button, like "Show all" in History.
  const allBtn = h('button', {
    class: 'change', type: 'button',
    onclick: () => {
      const tick = d.selected.size < unsigned.length;
      for (const [id, box] of boxes) { box.checked = tick; if (tick) d.selected.add(id); else d.selected.delete(id); }
      updateBtn();
    },
  });
  const updateBtn = () => {
    signBtn.textContent = d.selected.size ? `Sign ${cases(d.selected.size)}` : 'Select cases to sign';
    signBtn.disabled = d.selected.size === 0;
    allBtn.textContent = d.selected.size < unsigned.length ? 'Select all' : 'Select none';
  };

  const boxes = new Map();
  const rows = unsigned.map((e) => {
    const box = h('input', { type: 'checkbox', checked: d.selected.has(e.id), 'aria-label': `Select ${procName(e.procedure)}, ${core.fmtDate(e.performed_on)}` });
    boxes.set(e.id, box);
    box.addEventListener('change', () => { if (box.checked) d.selected.add(e.id); else d.selected.delete(e.id); updateBtn(); });
    // logged a week or more after the day it was done: worth a second look before signing (the next day is normal)
    const late = core.daysLate(e);
    return caseRow(e, { box, who, tags: late >= core.LATE_DAYS ? h('span', { class: 'tag warn' }, `Logged ${late} days later`) : null });
  });
  updateBtn();
  const rowOf = new Map(unsigned.map((e, i) => [e.id, rows[i]]));
  // A small grey heading per week the cases were done ("This week", "Last week", "2 – 8 Nov"), like the candidate's
  // History and an administrator's Cases (since 0.20.30); a white card of rows under each.
  const byWeek = (list, row, cls) => core.byWeek(list).map((w) => [
    h('h3', { class: 'day-head' }, core.fmtWeek(w.week)),
    h('ul', { class: cls }, w.entries.map(row))]);

  const none = h('p', { class: 'muted' }, 'This candidate has not logged anything yet.');
  let action = null;
  const pages = {
    // "N waiting" with Select all, the rows, and Sign at the bottom of the pop-up next to Close
    sign: () => {
      if (!unsigned.length) return d.entries.length ? h('p', { class: 'muted' }, 'Nothing waiting for a signature.') : none;
      action = signBtn;
      return [
        unsigned.length > 1 ? h('div', { class: 'shown select-row' }, h('span', {}, `${cases(unsigned.length)} waiting`), allBtn) : null,
        byWeek(unsigned, (e) => rowOf.get(e.id), 'list signlist'),
      ];
    },
    signed: () => (signed.length
      ? byWeek(signed, (e) => caseRow(e, { who, tags: h('span', { class: 'tag ok' }, `Signed · ${e.sign.supervisor_name || e.sign.supervisor}`) }), 'list')
      : d.entries.length ? h('p', { class: 'muted' }, 'Nothing signed yet.') : none),
    progress: () => progressPage(d),
  };

  // To sign, Signed and Progress: tabs whose blue line slides to the tab that is tapped (segSwitch in ui.js). No
  // "Over time" (removed in 0.20.4): the graphs are only on the administrator's Graphs page.
  const tabs = segSwitch('What to show about the candidate', [['sign', 'To sign'], ['signed', 'Signed'], ['progress', 'Progress']], sv.detailTab, (id) => { sv.detailTab = id; panelTop = true; draw(); });
  const body = (pages[sv.detailTab] || pages.sign)();
  return { head: head(tabs, h('div', { class: 'stats' }, stat(d.entries.length, 'cases'), stat(signed.length, 'signed'), stat(unsigned.length, 'to sign'))), body, action };
}

// ---- progress and targets -------------------------------------------------------------------
// A supervisor sets how many of each procedure a student should perform (as surgeon). The server stores them as
// 'target' events in the student's own events, so the student sees them on Progress after the next sync.

// The student's progress as the student sees it (procedureProgress in ui.js: the procedures with a target, then
// those without one), with "Set targets" / "Change targets" at the top.
// Where the student's target differs from the standard for every student, "Standard: N" is on its grey line.
// Under the button the same graph as on the candidate's Progress (progressChart in ui.js, since 0.20.13), with "the
// targets" instead of "your targets"; nothing without targets. (The cases and signed are in the heading of the pop-up.)
function progressPage(d) {
  const targets = core.targets(d.events, d.standard);
  const any = Object.keys(targets).length > 0;
  return [
    h('button', { class: 'btn ghost wide set-targets', type: 'button', onclick: () => openTargets(d) }, any ? 'Change targets' : 'Set targets'),
    progressChart(d.entries, targets, { title: 'Towards the targets', note: 'Only supervised or independent cases count towards the targets' }),
    procedureProgress(d.entries, d.events, {
      standard: d.standard, compare: true,
      note: 'The candidate sees these under Progress.', none: 'No targets yet. Set how many of each procedure the candidate should perform.',
    }),
  ];
}

// The pop-up with every procedure and a number field for each (openTargetsSheet in ui.js, which an administrator uses
// for the standard targets too), the student's targets filled in: the standard for every student, with what a
// supervisor changed. Where a number differs from the standard, the standard stands beside it. Save sends only what
// changed; the server stores the same number as the standard as "follow the standard".
function openTargets(d) {
  const std = d.standard || {};
  openTargetsSheet({
    title: `Targets for ${nameOf(d.candidate) || d.candidate}`,
    sub: nameOf(d.candidate) ? d.candidate : null,
    intro: Object.keys(std).length
      ? 'How many of each procedure the candidate should perform as surgeon. The standard for every candidate is filled in; change it only if this candidate needs something else. Leave empty for no target.'
      : 'How many of each procedure the candidate should perform as surgeon. Leave empty for no target.',
    current: core.targets(d.events, std),
    standard: std,
    onSave: async (changes) => {
      try {
        const r = await call((t) => api.supTargets(t, d.candidate, changes));
        if (r === ENDED) return;
        toast('Targets saved', { sub: 'The candidate sees them under Progress after the next sync.' });
        await loadDetail(d.candidate, { quiet: true }); // keeps what is ticked under To sign
      } catch (e) {
        toast('Could not save the targets', { sub: e.message });
      }
    },
  });
}

function confirmSign(d) {
  const ids = [...d.selected];
  if (!ids.length) return;
  confirmSheet({
    title: `Sign ${cases(ids.length)}?`,
    text: `You confirm that you supervised these procedures for ${d.candidate}. Your name is shown to the candidate next to each signature. A signature cannot be undone.`,
    action: 'Sign', onAction: () => doSign(d, ids),
  });
}

async function doSign(d, ids) {
  closeSheet();
  try {
    const r = await call((t) => api.supSign(t, d.candidate, ids));
    if (r === ENDED) return;
    const skipped = r.skipped.length ? `${r.skipped.length} skipped (already signed or deleted)` : undefined;
    toast(`Signed ${cases(r.signed)}`, { sub: skipped });
    // fetched again in the background: what was unticked stays unticked (it was left out on purpose). The list of
    // students too, for the new counts (the badge on My students); it is kept meanwhile, it has the student's name.
    loadStudents();
    await loadDetail(d.candidate, { quiet: true });
  } catch (e) {
    toast('Could not sign', { sub: e.message });
  }
}

function confirmRemove(candidate) {
  confirmSheet({
    title: `Remove ${candidate}?`,
    text: 'You will no longer see this candidate’s cases or be able to sign them. Signatures you already made stay. You can add the candidate again later.',
    action: 'Remove', danger: true,
    onAction: async () => {
      closeSheet();
      try {
        const r = await call((t) => api.supUnassign(t, candidate));
        if (r === ENDED) return;
        sv.students = null;
        sv.detail = null;
        toast('Removed', { sub: `${candidate} is no longer one of your candidates.` });
        // the lists fetched again: Manage students (on show) and My students (the count on its tab)
        loadCandidates();
        loadStudents();
      } catch (e) { toast('Could not remove', { sub: e.message }); }
    },
  });
}

// ---- Manage students ---------------------------------------------------------------------
// One page, no heading and no tabs of its own (the open tab at the top is its name), in two parts, each a white card
// with its heading inside (headedCard): "Your students" (the same list as My students, usually short, with Remove on
// each row, which asks first), then "Add students" (every student not yet yours, with a search and Add on each row).
// Both lists are fetched when the tab is opened.

function manageView() {
  if (sv.error) return h('section', {}, errorBox());
  return h('section', { class: 'manage' },
    headedCard('Your candidates', removePart()),
    headedCard('Add candidates', addPart()));
}

// Your students, a row each like on Add students, with Remove on the right, filled red (it asks first). A search at
// the top, like Add candidates (since 0.20.12): the list narrows while typing.
function removePart() {
  if (sv.students === null) return h('p', { class: 'muted' }, 'Loading…');
  const mine = sv.students;
  if (!mine.length) return h('p', { class: 'muted' }, 'None yet. Add them below.');
  const input = h('input', { type: 'search', placeholder: 'Search name or candidate number', class: 'search', value: sv.mineQuery, autocapitalize: 'characters', autocomplete: 'off', 'aria-label': 'Search your candidates' });
  const list = h('div', { class: 'list mine-list' });
  const drawList = () => {
    sv.mineQuery = input.value;
    const shown = mine.filter(matches(input.value));
    list.replaceChildren(...(shown.length
      ? shown.map((c) => h('div', { class: 'addrow' },
        h('span', { class: 'srow-main' }, accountLines(c.candidate, c.name),
          h('span', { class: 'muted small' }, lastLogged(c))),
        // filled red, as Add is filled blue
        h('button', { class: 'btn small danger', type: 'button', 'aria-label': `Remove ${c.candidate}`, onclick: () => confirmRemove(c.candidate) }, 'Remove')))
      : [h('p', { class: 'muted' }, 'None of your candidates match. Check the name or the candidate number.')]));
  };
  input.addEventListener('input', drawList);
  drawList();
  return [input, list];
}

function addPart() {
  const list = h('div', { class: 'list add-list' }); // the same list and rows as My students, with Add on the right
  const more = h('p', { class: 'muted small', hidden: true }); // "Showing 40 of 120", under the card
  const input = h('input', { type: 'search', placeholder: 'Search name or candidate number', class: 'search', value: sv.query, autocapitalize: 'characters', autocomplete: 'off', 'aria-label': 'Search candidates to add' });
  const drawList = () => {
    sv.query = input.value;
    more.hidden = true;
    if (sv.error) { list.replaceChildren(errorBox()); return; }
    if (sv.candidates === null) { list.replaceChildren(h('p', { class: 'muted' }, 'Loading…')); return; }
    const q = core.normCandidate(input.value);
    const all = sv.candidates.filter((c) => !c.mine && (c.candidate.includes(q) || (c.name || '').toUpperCase().replace(/\s+/g, '').includes(q)));
    const shown = all.slice(0, 40);
    list.replaceChildren(
      ...(shown.length
        ? shown.map((c) => h('div', { class: 'addrow' },
          h('span', { class: 'srow-main' }, accountLines(c.candidate, c.name),
            h('span', { class: 'muted small' }, lastLogged(c))),
          h('button', { class: 'btn small', type: 'button', onclick: () => addStudent(c, drawList) }, 'Add')))
        : [h('p', { class: 'muted' }, q ? 'No match. Check the candidate number, or ask CapaCare to create the account.' : 'Every candidate is already added.')]));
    more.hidden = all.length <= shown.length;
    more.textContent = `Showing ${shown.length} of ${all.length}. Type to narrow down.`;
  };
  input.addEventListener('input', drawList);
  drawList();
  return [input, list, more];
}

async function addStudent(c, drawList) {
  try {
    const r = await call((t) => api.supAssign(t, c.candidate));
    if (r === ENDED) return;
    c.mine = true;
    loadStudents(); // fetched again in the background: My students and Remove students get the new student
    toast('Added', { sub: `${c.candidate} is now one of your candidates.` });
    drawList();
  } catch (e) { toast('Could not add', { sub: e.message }); }
}

// ---- More -----------------------------------------------------------------------------

// Laid out like the student's More (fact, advancedCard in ui.js).
function moreView() {
  return h('section', { class: 'more-tab' },
    h('div', { class: 'card' }, h('h3', { class: 'card-head' }, 'Account'), // the heading inside, like every part of a page
      h('div', { class: 'facts plain' },
        fact('Supervisor number', ctx.session.candidate),
        fact('Name shown to candidates', ctx.session.name || ctx.session.candidate)),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', onclick: ctx.openChangePassword }, 'Change password'),
        h('button', { class: 'btn ghost', onclick: confirmLogout }, 'Log out'))),
    advancedCard([['About', [fact('Version', ctx.version), privacyFact('supervisor')]]]));
}

function confirmLogout() {
  confirmSheet({
    title: 'Log out?', text: 'You will need your supervisor number and password to log in again.',
    action: 'Log out', danger: true, onAction: ctx.onLogout,
  });
}
