// administrator.js — the screens an administrator sees: an overview (students, procedures and hospitals, each under
// its own tab), a page per student with their cases, the list of users with the things you do to an account, a form
// to add users, and More (backup, spreadsheets, a log of recent changes).
// Plain JavaScript, no build step. Needs internet; nothing is stored on the tablet.
// app.js decides when to show this (the logged-in account has the role "admin").

import { procName, findProcedure } from './config.js';
import * as core from './core.js';
import * as api from './api.js';
import {
  h, timeAgo, fmtDateTime, stat, cases, accountLines, appShell, pageScroll, setPageScroll, keepTyping, toast, openSheet, closeSheet, confirmSheet, saveBlob, fact, privacyFact, advancedCard,
  caseRow, procTile, procedureProgress, targetsForm, filterButton, openFilterSheet, signTag, segSwitch, popMenu, showPanel, closePanel, headedCard, overTime, batchCards, candidateTags, progressChart, lineWithTotal, ofTargets,
  tabWord,
} from './ui.js';

const ENDED = Symbol('session ended'); // the server ended the session; app.js shows the login screen
const DELIM_KEY = 'logbook.csvDelimiter';
const getDelim = () => { try { return localStorage.getItem(DELIM_KEY) === ',' ? ',' : ';'; } catch { return ';'; } };
const ROLE_NAME = { student: 'Candidate', supervisor: 'Supervisor', admin: 'Administrator' };

// Everything this screen remembers while it is open. Replaced on every new login.
const fresh = () => ({
  tab: 'overview', users: null, stats: null, audit: null,
  loading: false, error: '', query: '', filter: 'all', addRole: 'student', draft: { ids: '', id: '', name: '' },
  adding: false, // Manage users: the page to add users is open (instead of the list)
  standard: null, // Manage users: the Standard targets page is open (instead of the list); see standardView
  graphs: null, // Overview: the Graphs page is open (instead of the overview): { show, batch, candidate, hospital }
  people: 'anonymous', // the spreadsheets: 'anonymous' (codes instead of people) or 'names'; anonymous at every login
  picked: new Set(), // the spreadsheets ticked on Download data (none at first)
  delim: getDelim(), // the spreadsheets: ';' (Excel in most of Europe) or ','; remembered on this device
  overTab: 'students', studentQuery: '', procQuery: '', hospQuery: '', // Overview: the tab on show, and the search on each tab
  detail: null, // one student's page: { candidate, events, entries, loading, error }; part of the tab it was opened from
  detailTab: 'cases', // on a student's page: 'cases' or 'progress'
});
const ad = { token: null, ...fresh() };
let ctx = null; // { root, session, version, onAuthError, onLogout, openChangePassword }

export function mountAdministrator(c) {
  ctx = c;
  if (ad.token !== c.session.token) Object.assign(ad, { token: c.session.token, ...fresh() });
  paint();
  watchVisibility();
  if (ad.users === null && !ad.loading) loadAll();
}

// ---- drawing -----------------------------------------------------------------

// Redraw only if the administrator screen is on show: a slow reply must not paint over the login screen.
function draw() {
  if (ctx && ctx.root.querySelector('[data-admin]')) paint();
}

let bottomBar = null; // set while the page is drawn: the buttons for the bar at the bottom of the screen (Download data)
// The page of the tab, and over it, while a student is open, the student's pop-up (showPanel in ui.js), drawn again
// with it. panelTop: the pop-up starts at the top (another student, another tab) instead of where it was scrolled.
let panelTop = false;
function paint() {
  const y = pageScroll();
  const typing = keepTyping(ctx.root);
  bottomBar = null;
  const page = body();
  ctx.root.replaceChildren(appShell({ 'data-admin': '' }, [header(), nav()], page, bottomBar));
  if (y) setPageScroll(y);
  if (ad.detail) showPanel({ ...detailView(), label: `Candidate ${ad.detail.candidate}`, onClose: closeDetail, top: panelTop });
  else closePanel();
  panelTop = false;
  typing();
}

// Back to the list it was opened from, fetched again.
function closeDetail() {
  ad.detail = null;
  draw();
  if (!ad.loading) loadAll({ quiet: true });
}

function header() {
  return h('header', { class: 'top' },
    h('div', { class: 'brand' },
      h('strong', {}, 'CapaCare logbook'),
      h('span', { class: 'who' }, `Administrator · ${ctx.session.name || ctx.session.candidate}`)));
}

function nav() {
  // Manage users holds the list of every account and, behind its "Add users" button, the page to add users
  // the short names are shown when the tabs are too narrow for the long ones on one line (a phone)
  const tabs = [['overview', 'Overview'], ['users', 'Manage users', 'Manage'], ['download', 'Download data', 'Download'], ['more', 'More']];
  return h('nav', { class: 'nav' }, tabs.map(([id, label, short]) =>
    h('button', { class: 'tab' + (ad.tab === id ? ' on' : ''), onclick: () => goTab(id) }, tabWord(label, short))));
}

// There is no Refresh button: Overview, Manage users and More (recent changes, last backup) are fetched again each
// time they are opened, and when the app comes back on the screen (switched back to, screen turned on) while one of
// them is on show; what was there stays on show until the answer comes. A student's page likewise. Not while a pop-up
// is open, and not on the page to add users, where nothing from the server changes and a redraw could disturb typing.
// A student's page (and the page to add users) is part of the tab it was opened from; tapping that tab goes back.
const FETCHED = ['overview', 'users', 'more'];
function goTab(id) {
  ad.tab = id;
  ad.detail = null;
  ad.adding = false;
  ad.standard = null;
  ad.graphs = null;
  setPageScroll(0);
  draw();
  if (FETCHED.includes(id) && !ad.loading) loadAll({ quiet: true });
}

let watching = false;
function watchVisibility() {
  if (watching) return;
  watching = true;
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible' || !ctx || !ctx.root.querySelector('[data-admin]')) return;
    if (document.getElementById('overlay')?.classList.contains('open') || ad.loading || ad.detail?.loading || ad.adding || ad.standard) return;
    if (ad.detail) loadDetail(ad.detail.candidate, { quiet: true });
    else if (FETCHED.includes(ad.tab)) loadAll({ quiet: true });
  });
}

function body() {
  if (ad.error) return h('div', { class: 'card' }, h('p', { class: 'error' }, ad.error), h('button', { class: 'btn', onclick: () => loadAll() }, 'Try again'));
  if (ad.tab === 'users') return ad.adding ? addView() : ad.standard ? standardView() : usersView();
  if (ad.tab === 'download') return downloadView();
  if (ad.tab === 'more') return moreView();
  return overviewView();
}

// ---- talking to the server ---------------------------------------------------------

async function call(fn) {
  try { return await fn(ctx.session.token); }
  catch (e) {
    if (ctx.onAuthError(e)) return ENDED;
    throw e;
  }
}

async function loadAll({ quiet = false } = {}) {
  ad.loading = !quiet;
  ad.error = '';
  if (!quiet) draw();
  try {
    const [users, stats, audit] = await Promise.all([call(api.adminUsers), call(api.adminStats), call(api.adminAudit)]);
    if (users === ENDED || stats === ENDED || audit === ENDED) return;
    ad.users = users.users;
    ad.stats = stats;
    ad.audit = audit.log;
  } catch (e) { ad.error = e.message; }
  ad.loading = false;
  draw();
}

// ---- Overview --------------------------------------------------------------------------

// Tabs like those in a student's pop-up, whose blue line slides to the tab that is tapped
// (segSwitch in ui.js). key: where the open tab is kept in `ad`.
function switcher(key, tabs, label) {
  return segSwitch(label, tabs, ad[key], (id) => { ad[key] = id; draw(); });
}

const people = (n) => `${n} ${n === 1 ? 'candidate' : 'candidates'}`;
// Surgeries and Deliveries like the two lists of a new case: a delivery is a way of giving birth (delivery: true in
// config.js), everything else is a surgery; a caesarean is in both (the most common operation).
const isDelivery = (id) => !!findProcedure(id)?.delivery;
const isSurgery = (id) => !isDelivery(id) || id === 'cs';

// The numbers, "View graphs" under them, then three tabs: Candidates (a row each by batch, tap for their page), and
// Procedures and Hospitals (a tile each, the most cases first). The log of recent changes and the backup are under More.
function overviewView() {
  const s = ad.stats;
  if (!s) return h('section', {}, h('p', { class: 'muted' }, 'Loading…'));
  if (ad.graphs) return graphsView(s);
  const t = s.totals;
  const nothing = h('p', { class: 'muted' }, 'Nothing has been logged yet.');
  const lower = (q) => q.trim().toLowerCase();
  const pages = {
    students: () => studentsPart(s),
    procedures: () => (s.procedures.length
      ? searchable({
        key: 'procQuery', placeholder: 'Search procedure', items: s.procedures,
        matches: (p, q) => procName(p.procedure).toLowerCase().includes(lower(q)),
        // "N cases" small and grey at the end of the line, like on Progress (lineWithTotal in ui.js, since 0.20.27)
        item: (p) => procTile(procName(p.procedure), '', lineWithTotal(`Observed ${p.observing} · Assisted ${p.assisting} · Supervised ${p.supervised} · Independent ${p.independent} · ${people(p.students)}`, cases(p.total))),
        // like the two lists of a new case; a caesarean is under both here
        sections: [['Surgeries', (p) => isSurgery(p.procedure)], ['Deliveries', (p) => isDelivery(p.procedure)]],
        noMatch: 'No procedure matches.',
      })
      : nothing),
    hospitals: () => (s.hospitals.length
      ? searchable({
        key: 'hospQuery', placeholder: 'Search hospital', items: s.hospitals,
        matches: (x, q) => x.hospital.toLowerCase().includes(lower(q)),
        // every role, like Procedures (since 0.20.42; Supervised and Independent only before)
        item: (x) => procTile(x.hospital, '', lineWithTotal(`Observed ${x.observing || 0} · Assisted ${x.assisting || 0} · Supervised ${x.supervised || 0} · Independent ${x.independent || 0} · ${people(x.students)}`, cases(x.entries))),
        // one card with the country as its heading: every hospital in the list is in Sierra Leone (config.js HOSPITALS)
        sections: [['Sierra Leone', () => true]],
        noMatch: 'No hospital matches.',
      })
      : nothing),
  };
  return h('section', {}, // no heading: the open tab at the top (Overview) is the page's name
    h('div', { class: 'stats four' }, stat(t.students, 'candidates'), stat(t.supervisors, 'supervisors'), stat(t.entries, 'cases'), stat(s.hospitals.filter((x) => x.hospital !== '(not recorded)').length, 'hospitals')), // hospitals with at least one case
    // the small arrow on the right (.go, since 0.20.33): it opens a page, like the rows that open something
    h('button', { class: 'btn ghost wide page-btn go', type: 'button', onclick: () => { ad.graphs = { show: 'all' }; setPageScroll(0); draw(); } }, 'View graphs'),
    switcher('overTab', [['students', 'Candidates'], ['procedures', 'Procedures'], ['hospitals', 'Hospitals']], 'What to show'),
    (pages[ad.overTab] || pages.students)());
}


// Every candidate as a row, like a supervisor's My candidates, with a search: the candidate number, the name, how many
// cases and the day of the last one, and on the right how many wait for a signature. Grouped by batch (those who
// began in the same month: core.byBatch), a white card each, the newest batch first; the candidate numbers made
// another way last, under "No batch". The search narrows the rows and leaves out a batch with none. A batch as a whole
// over time: the Graphs page.
function studentsPart(s) {
  if (!s.students.length) return h('p', { class: 'muted' }, 'No candidates yet. Add them under "Manage users".');
  const input = h('input', { type: 'search', placeholder: 'Search name or candidate number', class: 'search', value: ad.studentQuery, autocapitalize: 'characters', autocomplete: 'off' });
  const list = h('div', {});
  const drawList = () => {
    ad.studentQuery = input.value;
    const q = core.normCandidate(input.value);
    const hit = (st) => st.candidate.includes(q) || (st.name || '').toUpperCase().replace(/\s+/g, '').includes(q);
    const cards = batchCards(s.students.filter(hit), studentRow); // a card per batch (batchCards in ui.js)
    list.replaceChildren(...(cards.length ? cards : [h('p', { class: 'muted' }, 'No candidate matches. Check the name or the candidate number.')]));
  };
  input.addEventListener('input', drawList);
  drawList();
  return [input, list];
}

// ---- Graphs ----------------------------------------------------------------------------------------
// A page of the Overview ("View graphs", with an arrow back), like Add users is a page of Manage users. The filters at
// the top choose what is counted: everyone, a batch, a candidate or a hospital; then the procedures, the role and the
// period (overTime in ui.js). The cases come as one table from the server (stats.cube: how many per candidate,
// hospital, procedure, role and month), so a new graph or a new filter needs nothing new from the server.
const SHOW_CHOICES = [['all', 'Everyone'], ['batch', 'A batch'], ['candidate', 'A candidate'], ['hospital', 'A hospital']];

function graphsView(s) {
  const g = ad.graphs;
  const rows = (s.cube || []).map(([candidate, hospital, procedure, role, month, n]) => ({ candidate, hospital, procedure, role, month, n }));
  const total = (list) => list.reduce((n, x) => n + x.n, 0);
  const pick = (title, options) => openFilterSheet(title, options, { tall: options.length > 6 });
  // the batches, candidates and hospitals to choose from: those with cases, the most first (batches: the newest first)
  const batches = core.byBatch(s.students).filter((x) => x.batch).map((x) => [x.batch.id, `Batch ${x.batch.id}`, new Set(x.list.map((st) => st.candidate))]);
  const candidates = s.students.map((st) => [st.candidate, st.name || st.candidate]).sort((a, b) => a[1].localeCompare(b[1]));
  const hospitals = s.hospitals.map((x) => [x.hospital, x.hospital]);
  const scoped = {
    all: () => rows,
    batch: () => { const b = batches.find(([id]) => id === g.batch); return b ? rows.filter((x) => b[2].has(x.candidate)) : []; },
    candidate: () => rows.filter((x) => x.candidate === g.candidate),
    hospital: () => rows.filter((x) => x.hospital === g.hospital),
  };
  // a choice that is gone (a batch without candidates now): the first one
  if (g.show === 'batch' && !batches.some(([id]) => id === g.batch)) g.batch = batches[0] && batches[0][0];
  if (g.show === 'candidate' && !candidates.some(([id]) => id === g.candidate)) g.candidate = candidates[0] && candidates[0][0];
  if (g.show === 'hospital' && !hospitals.some(([id]) => id === g.hospital)) g.hospital = hospitals[0] && hospitals[0][0];
  const set = (change) => { Object.assign(g, change); draw(); };

  // not Everyone, the page's start: Show and the batch, candidate or hospital are changed (a blue Change; overTime)
  const showChoice = { label: 'Show', changed: g.show !== 'all', value: SHOW_CHOICES.find(([id]) => id === g.show)[1], open: () => pick('Show',
    SHOW_CHOICES.map(([id, label]) => ({ label, n: id === 'all' ? total(rows) : { batch: batches, candidate: candidates, hospital: hospitals }[id].length, on: id === g.show, pick: () => set({ show: id }) }))) };
  const which = {
    batch: ['Batch', batches, g.batch, (id) => total(rows.filter((x) => batches.find(([b]) => b === id)[2].has(x.candidate)))],
    candidate: ['Candidate', candidates, g.candidate, (id) => total(rows.filter((x) => x.candidate === id))],
    hospital: ['Hospital', hospitals, g.hospital, (id) => total(rows.filter((x) => x.hospital === id))],
  }[g.show];
  // a candidate by name, with the number under it (the search finds both)
  const subOf = (id, label) => (g.show === 'candidate' && label !== id ? id : null);
  const whichChoice = which && which[1].length ? { label: which[0], changed: true, value: (which[1].find(([id]) => id === which[2]) || [, ''])[1], open: () => pick(which[0],
    which[1].map(([id, label]) => ({ label, sub: subOf(id, label), n: which[3](id), on: id === which[2], pick: () => set({ [g.show]: id }) }))) } : null;

  const back = h('button', {
    class: 'back-btn', type: 'button', 'aria-label': 'Back to the overview',
    onclick: () => { ad.graphs = null; setPageScroll(0); draw(); },
  });
  return h('section', { class: 'graphs-tab' },
    h('div', { class: 'detail-head' }, back, h('div', { class: 'detail-title' }, h('h2', {}, 'Graphs'))),
    which && !which[1].length ? h('p', { class: 'muted' }, `No ${which[0].toLowerCase()} to show yet.`) : null,
    overTime({
      key: 'graphs', rows: scoped[g.show](), before: [showChoice, whichChoice],
      // one candidate: the line of their targets too
      targets: g.show === 'candidate' ? (s.targets || {})[g.candidate] || null : null,
      onReset: () => { ad.graphs = { show: 'all' }; draw(); }, // Reset: Everyone again, like when the page opens
    }));
}

// A search field right under the switch, and under it the list, which narrows while typing.
// What was typed is kept in ad[key] while the app is open, so a fresh answer from the server does not clear it.
// sections: [[heading, (item) => belongs]]: the list under small grey headings (like the week headings in History),
// only the headings that have something; an item can be under more than one (a caesarean: surgery and delivery).
// The tiles (Procedures, Hospitals) are rows in one white card per heading, like Progress (.prows.group).
function searchable({ key, placeholder, items, matches, item, noMatch, caps = false, sections = null, list = h('div', { class: sections ? '' : 'prows group' }) }) {
  const input = h('input', { type: 'search', placeholder, class: 'search', value: ad[key], autocapitalize: caps ? 'characters' : null, autocomplete: 'off' });
  const drawList = () => {
    ad[key] = input.value;
    const shown = items.filter((x) => matches(x, input.value));
    const content = !sections ? shown.map(item)
      : sections.map(([title, belongs]) => [title, shown.filter(belongs)]).filter(([, xs]) => xs.length)
        .map(([title, xs]) => headedCard(title, h('div', { class: 'prows group' }, xs.map(item))));
    list.replaceChildren(...(shown.length ? content : [h('p', { class: 'muted' }, noMatch)]));
  };
  input.addEventListener('input', drawList);
  drawList();
  return [input, list];
}

// A candidate on the Overview: the name and number, under it in grey "12 cases · 62% of targets · last case 3 Oct"
// (how much of the targets in that line since 0.20.33, a tag before); on the right the tags ("No new cases in the
// last 7 months", "Disabled"; candidateTags in ui.js; no "to sign": an administrator does not sign, since 0.20.15); and
// a small arrow at the edge that says it opens, like a case in History (.srow.go).
function studentRow(st) {
  const line = st.last_performed_on
    ? [cases(st.entries), st.target_share === null || st.target_share === undefined ? null : ofTargets(st.target_share), `last case ${core.fmtDate(st.last_performed_on)}`].filter(Boolean).join(' · ')
    : 'No cases yet';
  return h('li', {},
    h('button', { class: 'srow go', onclick: () => openStudent(st.candidate) },
      h('span', { class: 'srow-main' }, accountLines(st.candidate, st.name), h('span', { class: 'muted small' }, line)),
      candidateTags({ lastLogged: st.last_logged, disabled: st.disabled, signing: false })));
}

// ---- downloads ---------------------------------------------------------------------------------

const today = () => core.localDateISO(); // in file names: the day on this device, like everywhere else

async function downloadFile(label, fetcher, filename) {
  try {
    const blob = await call(fetcher);
    if (blob === ENDED) return;
    saveBlob(blob, filename);
    toast('File downloaded', { sub: `${label} · ${filename}` });
    loadAll({ quiet: true }); // the download is listed under Recent changes
  } catch (e) {
    toast('Could not download', { sub: e.message });
  }
}

// The spreadsheets an administrator can download (Download data): [kind, name on the screen, what is in it].
// Anonymous is chosen at every login, so names are only in a file when someone chose them on purpose.
const FILES = [
  ['progress', 'Progress per candidate', 'Each candidate\'s targets (the standard, or set by a supervisor), and how many they have done supervised or independent.'],
  ['procedures', 'Procedures per candidate', 'How many of each procedure, in each role, signed, and with a follow-up.'],
  ['hospitals', 'Procedures per hospital', 'The same, per hospital. Never has names in it.'],
  ['entries', 'Every case', 'A row per case, with every answer and the follow-up.'],
  ['followups', 'Follow-up changes', 'A row per follow-up answer that was added or changed, and when.'],
  ['codebook', 'Codebook', 'What each column and each code in the other files means.'],
];
const FILE_NAME = Object.fromEntries(FILES.map(([kind, title]) => [kind, title]));

// The Download data tab, laid out like a supervisor's To sign: the two choices (people, file format), then a row per
// file with a tick box (none ticked at first; tapping anywhere on the row ticks it), and in the bar at the bottom of
// the screen "Select all" and "Download N files". The backup is under More.
function downloadView() {
  const dlBtn = h('button', { class: 'btn', type: 'button', onclick: () => downloadPicked(ad.people === 'anonymous') });
  const allBtn = h('button', {
    class: 'btn ghost', type: 'button',
    onclick: () => {
      const tick = ad.picked.size < FILES.length;
      for (const [kind, box] of boxes) { box.checked = tick; if (tick) ad.picked.add(kind); else ad.picked.delete(kind); }
      update();
    },
  });
  const update = () => {
    const n = ad.picked.size;
    dlBtn.textContent = n ? `Download ${n} file${n === 1 ? '' : 's'}` : 'Select files to download';
    dlBtn.disabled = n === 0;
    allBtn.textContent = n < FILES.length ? 'Select all' : 'Select none';
  };
  const boxes = new Map();
  const rows = FILES.map(([kind, title, about]) => {
    const box = h('input', { type: 'checkbox', checked: ad.picked.has(kind), 'aria-label': title });
    boxes.set(kind, box);
    box.addEventListener('change', () => { if (box.checked) ad.picked.add(kind); else ad.picked.delete(kind); update(); });
    return h('li', { class: 'entry dl-row' },
      h('label', { class: 'dl-pick' }, box,
        h('span', { class: 'e-text' }, h('strong', {}, title), h('span', { class: 'e-sub' }, about))));
  });
  update();
  bottomBar = h('div', { class: 'sign-bar' }, allBtn, dlBtn);
  return h('section', { class: 'more-tab' }, // no heading: the open tab at the top (Download data) is the page's name
    // the two choices in one white card, like the rows under More: Anonymous on or off, and the file format
    h('div', { class: 'card downloads' }, h('div', { class: 'facts plain' }, anonymousRow(), formatRow())),
    headedCard('Files', h('ul', { class: 'list dl-files' }, rows)));
}

// "Anonymous" on or off: the whole row is one switch (a big touch target). Its text like the File format row under it
// (and the rows under More): "Anonymous" small and grey, and under it, plain, Yes or No. On at every login, so names
// are only in a file when someone turned it off on purpose. Changed in place, so the knob slides over.
function anonymousRow() {
  const text = (on) => (on ? 'Yes' : 'No');
  const sub = h('strong', {});
  const row = h('button', {
    class: 'toggle-row', type: 'button', role: 'switch',
    onclick: () => { ad.people = ad.people === 'anonymous' ? 'names' : 'anonymous'; show(); },
  }, h('span', { class: 'fact-text' }, h('span', {}, 'Anonymous'), sub), h('span', { class: 'toggle', 'aria-hidden': 'true' }));
  const show = () => {
    const on = ad.people === 'anonymous';
    row.setAttribute('aria-checked', String(on));
    sub.textContent = text(on);
  };
  show();
  return h('div', { class: 'fact' }, row);
}

// The file format: a row like the hospital, with "Change" opening a short menu (popMenu in ui.js). Remembered on
// this device.
const FORMATS = [[';', 'Excel'], [',', 'Other programs']];
function formatRow() {
  const name = (v) => FORMATS.find(([d]) => d === v)[1];
  const value = h('strong', {}, name(ad.delim));
  const list = h('div', { class: 'hlist' });
  const menu = popMenu({
    title: 'Choose file format', buttonLabel: 'Change file format', body: list,
    onOpen: () => list.replaceChildren(...FORMATS.map(([d, label]) => h('button', {
      class: d === ad.delim ? 'row-btn opt on' : 'row-btn opt', type: 'button',
      onclick: () => {
        menu.close();
        ad.delim = d;
        value.textContent = label;
        try { localStorage.setItem(DELIM_KEY, d); } catch { /* the choice is just not remembered */ }
      },
    }, label))),
  });
  return h('div', { class: 'fact' }, h('span', { class: 'fact-text' }, h('span', {}, 'File format'), value), menu.button, menu.panel);
}

// Downloads the ticked files one after the other, in the order of the list, then says so once. What was ticked stays
// ticked, so the same files can be downloaded again in the other format. (A browser may ask once whether this site
// may download several files.)
async function downloadPicked(anonymous) {
  const kinds = FILES.map(([kind]) => kind).filter((kind) => ad.picked.has(kind));
  const done = [];
  try {
    for (const kind of kinds) {
      const anon = anonymous && kind !== 'hospitals' && kind !== 'codebook'; // the hospital file and the codebook have no people in them
      const blob = await call((t) => api.adminExport(t, kind, ad.delim, anon));
      if (blob === ENDED) return;
      saveBlob(blob, `logbook-${kind}${anon ? '-anonymous' : ''}-${today()}.csv`);
      done.push(FILE_NAME[kind]);
    }
    toast(`${done.length} file${done.length === 1 ? '' : 's'} downloaded`, { sub: done.join(' · ') });
  } catch (e) {
    toast('Could not download', { sub: done.length ? `${done.join(' · ')} downloaded; then: ${e.message}` : e.message });
  }
  loadAll({ quiet: true }); // the downloads are listed under Recent changes
}

const AUDIT_TEXT = {
  // detail: the kind of file, with " (anonymous)" after it for a file with codes instead of names
  export: (e) => {
    const [kind, anon] = String(e.detail || '').split(' ');
    return `downloaded the ${anon ? 'anonymous ' : ''}"${FILE_NAME[kind] || kind}" spreadsheet`;
  },
  backup: () => 'downloaded a backup',
  mark_restored: () => 'marked the database as restored from a backup',
  create: (e) => `created the ${(ROLE_NAME[e.detail] || e.detail).toLowerCase()} account ${e.target}`,
  reset_password: (e) => `reset the password of ${e.target}`,
  disable: (e) => `disabled ${e.target}`,
  enable: (e) => `enabled ${e.target}`,
  revoke_sessions: (e) => `logged ${e.target} out everywhere`,
  delete: (e) => `deleted ${e.target} and its data for good`,
  rename: (e) => `changed the name of ${e.target}`,
  assign: (e) => `added ${e.target} to the candidates of ${e.detail}`,
  unassign: (e) => `removed ${e.target} from the candidates of ${e.detail}`,
  set_targets: (e) => `changed ${e.detail === '1' ? 'a target' : `${e.detail} targets`} for ${e.target}`,
  set_standard_targets: (e) => `changed ${e.detail === '1' ? 'a standard target' : `${e.detail} standard targets`} for every candidate`,
  unsign: (e) => `removed a signature${e.detail ? ` by ${e.detail}` : ''} from a case of ${e.target}`,
};

function auditList() {
  if (!ad.audit || !ad.audit.length) return h('p', { class: 'muted' }, 'Nothing yet.');
  return h('ul', { class: 'list tight' }, ad.audit.map((e) => h('li', { class: 'audit' },
    h('span', {}, h('strong', {}, e.actor), ' ', (AUDIT_TEXT[e.action] || ((x) => `${x.action} ${x.target || ''}`))(e)),
    h('span', { class: 'muted small audit-at' }, fmtDateTime(e.at))))); // a log: the date and time, not "3 days ago"
}

// ---- one student ---------------------------------------------------------------------------
// A big pop-up over the list it was opened from, like a supervisor's student (showPanel in ui.js): at the top, staying
// there, the candidate number with the name, Account (the same pop-up as under Users, which opens on top) and ×, and
// two tabs under them; then the numbers and the tab: Cases (a short row each under the heading of its week, like the
// student's History; tapping one opens the whole case on top, only to read) or Progress (as on the student's Progress).

const nameOf = (id) => ((ad.users || []).find((u) => u.id === id) || {}).name || null;

function openStudent(candidate) {
  closeSheet();
  ad.detailTab = 'cases';
  loadDetail(candidate);
}

// quiet: fetch again in the background; the page on show stays until the answer comes.
async function loadDetail(candidate, { quiet = false } = {}) {
  const old = quiet && ad.detail && ad.detail.candidate === candidate && !ad.detail.error ? ad.detail : null;
  const d = { candidate, events: [], entries: [], standard: {}, loading: true, error: '' };
  if (!old) {
    ad.detail = d;
    panelTop = true;
    draw();
  }
  try {
    let cursor = 0;
    for (let page = 0; page < 100; page++) {
      const at = cursor;
      const r = await call((t) => api.adminEntries(t, candidate, at));
      if (r === ENDED) return;
      d.events.push(...r.events);
      d.standard = r.standard_targets || {}; // the standard targets for every student
      cursor = r.cursor;
      if (!r.has_more) break;
    }
    d.entries = core.derive(d.events);
  } catch (e) { d.error = e.message; }
  d.loading = false;
  if (old) {
    if (ad.detail !== old || d.error) return; // moved on meanwhile, or no answer: keep what is on show
    ad.detail = d;
    draw();
  } else if (ad.detail === d) draw();
}

// Returns { head, body } for showPanel.
function detailView() {
  const d = ad.detail;
  const name = nameOf(d.candidate);
  // the numbers, which are the same on every tab, above the tabs: all in the heading, which stays while the rest scrolls
  const head = (tabs, stats = null) => h('div', { class: 'sheet-head' },
    h('div', { class: 'case-top' },
      h('div', { class: 'case-top-text' }, h('h3', { class: 'case-title' }, name || d.candidate), name ? h('p', { class: 'case-sub' }, d.candidate) : null),
      ad.users?.some((u) => u.id === d.candidate) ? h('button', { class: 'btn ghost acct-btn', type: 'button', onclick: () => openUser(d.candidate) }, 'Account', cogIcon()) : null), // the cog: it opens the account's settings, like a row under Manage users
    stats, tabs);
  if (d.loading) return { head: head(null), body: h('p', { class: 'muted' }, 'Loading cases…') };
  if (d.error) return { head: head(null), body: h('div', { class: 'card' }, h('p', { class: 'error' }, d.error), h('button', { class: 'btn', onclick: () => loadDetail(d.candidate) }, 'Try again')) };

  const signed = d.entries.filter((e) => e.sign).length;
  const none = h('p', { class: 'muted' }, 'This candidate has not logged anything yet.');
  const pages = {
    cases: () => (d.entries.length
      ? core.byWeek(d.entries).map((w) => [
        h('h3', { class: 'day-head' }, core.fmtWeek(w.week)),
        h('ul', { class: 'list' }, w.entries.map((e) => caseRow(e, { tags: signTag(e), who: name || d.candidate, onUnsign: (x, reopen) => confirmUnsign(d.candidate, x, reopen) })))]) // whose case it is, first in its pop-up; a signed one with "Remove signature"
      : none),
    // the standard for every student, with what a supervisor changed ("Standard: N" where it differs). No "Over
    // time" tab (removed in 0.20.4): the graphs are on the Graphs page.
    // the same graph as on a supervisor's page of the candidate (progressChart in ui.js, since 0.20.17), then the procedures
    progress: () => [
      progressChart(d.entries, core.targets(d.events, d.standard), { title: 'Towards the targets', note: 'Only supervised or independent cases count towards the targets' }),
      procedureProgress(d.entries, d.events, { standard: d.standard, compare: true, note: 'Standard, or set by a supervisor', none: 'No targets yet. A supervisor sets them.' }),
    ],
  };
  // its own label: the switch on the Overview under the pop-up is drawn at the same time (segSwitch slides by label)
  const tabs = segSwitch('What to show about the candidate', [['cases', 'Cases'], ['progress', 'Progress']], ad.detailTab, (id) => { ad.detailTab = id; panelTop = true; draw(); });
  return {
    head: head(tabs, h('div', { class: 'stats' }, stat(d.entries.length, 'cases'), stat(signed, 'signed'), stat(d.entries.length - signed, 'to sign'))),
    body: (pages[ad.detailTab] || pages.cases)(),
  };
}

// "Remove signature" in a signed case (since 0.20.36): asks first, then the server adds an 'unsign' event. The case is
// "Not signed yet" again, everywhere after the next sync: a supervisor can sign it again, the candidate can delete it.
// Listed under Recent changes. Cancel goes back to the case.
function confirmUnsign(candidate, e, reopen) {
  const by = e.sign.supervisor_name || e.sign.supervisor;
  const on = e.sign.ts ? ` on ${core.fmtDate(String(e.sign.ts).slice(0, 10))}` : '';
  confirmSheet({
    title: 'Remove the signature?',
    text: `${procName(e.procedure)}, ${core.fmtDate(e.performed_on)}, signed by ${by}${on}. The case will be "Not signed yet" again: a supervisor can sign it again, and the candidate can delete it.`,
    action: 'Remove signature', danger: true, cancel: reopen,
    onAction: async () => {
      try {
        const r = await call((t) => api.adminUnsign(t, candidate, e.id));
        if (r === ENDED) return;
        closeSheet();
        toast('Signature removed');
      } catch (err) {
        closeSheet();
        toast('Could not remove the signature', { sub: err.message });
      }
      loadDetail(candidate, { quiet: true }); // the case "Not signed yet", the numbers at the top
      loadAll({ quiet: true }); // the Overview's numbers, and Recent changes
    },
  });
}

// ---- Users ---------------------------------------------------------------------------------

// "Show": which kind of account, chosen like the filters in a student's History (filterButton and openFilterSheet in ui.js).
const SHOW = [['all', 'Everyone'], ['student', 'Candidates'], ['supervisor', 'Supervisors'], ['admin', 'Administrators']];
const searched = () => {
  const q = ad.query.trim().toUpperCase();
  return (ad.users || []).filter((u) => !q || u.id.includes(q) || (u.name || '').toUpperCase().includes(q));
};

// One big row per kind of account, with how many there are; the counts take the search into account.
function openShowFilter() {
  const base = searched();
  openFilterSheet('Show only', SHOW.map(([id, label]) => ({
    label, n: id === 'all' ? base.length : base.filter((u) => u.role === id).length, on: ad.filter === id,
    pick: () => { ad.filter = id; draw(); },
  })));
}

function usersView() {
  const input = h('input', { type: 'search', class: 'search', placeholder: 'Search name or candidate number', value: ad.query, autocomplete: 'off' });
  const show = SHOW.find(([id]) => id === ad.filter) || SHOW[0];
  const list = h('div', { class: 'users-list' }); // room under the Show filter (.users-list in style.css)
  // a white card per kind of account with its heading inside (headedCard); in the order the server sends them
  // (administrators, supervisors, students)
  const HEAD = { admin: 'Administrators', supervisor: 'Supervisors', student: 'Candidates' };
  const groups = (rows) => Object.keys(HEAD).map((role) => rows.filter((u) => u.role === role)).filter((g) => g.length)
    .map((g) => headedCard(HEAD[g[0].role], h('ul', { class: 'list' }, g.map(userRow))));
  // while one kind is chosen, as in History: "Showing N of M" and "Show all" (back to Everyone; the search stays)
  const count = h('span', {});
  const shown = ad.filter === 'all' ? null : h('div', { class: 'shown' }, count,
    h('button', { class: 'change', type: 'button', onclick: () => { ad.filter = 'all'; draw(); } }, 'Show all'));
  const drawList = () => {
    ad.query = input.value;
    const all = searched();
    const rows = all.filter((u) => ad.filter === 'all' || u.role === ad.filter);
    count.textContent = `Showing ${rows.length} of ${all.length}`;
    list.replaceChildren(...(rows.length ? groups(rows).flat() : [h('p', { class: 'muted' }, ad.users ? 'No accounts match.' : 'Loading…')]));
  };
  input.addEventListener('input', drawList);
  drawList();
  // no heading (the open tab at the top, Manage users, is the page's name); at the top "Add users", which opens the
  // page to add users, and beside it "Standard targets" (the targets for every candidate; a page too since 0.20.33):
  // wide white buttons like "View graphs" on the Overview (.page-btn), with its small arrow, as each opens a page
  const head = h('div', { class: 'users-head' },
    h('button', { class: 'btn ghost wide page-btn go', type: 'button', onclick: () => { ad.adding = true; setPageScroll(0); draw(); } }, 'Add users'),
    h('button', { class: 'btn ghost wide page-btn go', type: 'button', onclick: openStandardTargets }, 'Standard targets'));
  return h('section', {}, head, input,
    h('div', { class: 'filters one' }, filterButton('Show', show[1], ad.filter !== 'all', openShowFilter)),
    shown, list);
}

// The standard targets for every candidate: a page of Manage users with an arrow back, like Add users (since 0.20.33;
// before, the same pop-up as a supervisor's "Change targets", which a supervisor still has). The same rows to fill in
// (targetsForm in ui.js), fetched fresh when it opens; Save in the bar at the bottom of the screen, so it stays in
// reach while the list scrolls. A supervisor can change them for one candidate; those candidates keep their own.
// ad.standard: { targets (null while loading), error, kept: what was typed, so a fresh answer from the server keeps it }.
function openStandardTargets() {
  ad.standard = { targets: null, error: '', saving: false, kept: { values: {}, query: '' } };
  setPageScroll(0);
  draw();
  loadStandardTargets();
}

async function loadStandardTargets() {
  const st = ad.standard;
  if (!st) return;
  st.error = '';
  try {
    const r = await call(api.adminStandardTargets);
    if (r === ENDED) return;
    st.targets = r.targets || {};
  } catch (e) {
    st.error = `Could not open the standard targets. ${e.message}`;
  }
  if (ad.standard === st) draw();
}

function closeStandardTargets() {
  ad.standard = null;
  setPageScroll(0);
  draw();
}

function standardView() {
  const st = ad.standard;
  const back = h('button', { class: 'back-btn', type: 'button', 'aria-label': 'Back to the list of users', onclick: closeStandardTargets });
  const head = h('div', { class: 'detail-head' }, back, h('div', { class: 'detail-title' }, h('h2', {}, 'Standard targets')));
  const intro = h('p', { class: 'muted small card-note' }, 'How many of each procedure every candidate should perform as surgeon. A supervisor can change them for one candidate. Leave empty for no target.');
  if (st.error) return h('section', { class: 'add-tab' }, head, h('div', { class: 'card' }, h('p', { class: 'error' }, st.error), h('button', { class: 'btn', type: 'button', onclick: () => { st.error = ''; draw(); loadStandardTargets(); } }, 'Try again')));
  if (!st.targets) return h('section', { class: 'add-tab' }, head, h('p', { class: 'muted' }, 'Loading…'));
  const form = targetsForm({ current: st.targets, kept: st.kept });
  const save = async () => {
    const changes = form.check();
    if (!changes || st.saving) return;
    if (!Object.keys(changes).length) { closeStandardTargets(); return; } // nothing changed: Save just goes back, like the pop-up
    st.saving = true;
    try {
      const s = await call((t) => api.adminSetStandardTargets(t, changes));
      if (s === ENDED) return;
      toast('Standard targets saved', { sub: 'Candidates see them under Progress after the next sync.' });
      if (ad.standard === st) closeStandardTargets();
      loadAll({ quiet: true }); // for Recent changes
    } catch (e) {
      st.saving = false;
      toast('Could not save the standard targets', { sub: e.message });
    }
  };
  bottomBar = h('div', { class: 'sign-bar' }, h('button', { class: 'btn save', type: 'button', onclick: save }, 'Save'));
  return h('section', { class: 'add-tab standard-tab' }, head,
    h('div', { class: 'card' }, h('h3', { class: 'card-head' }, 'For every candidate'), intro, form.search, form.list, form.err));
}

function userRow(u) {
  const meta = [ROLE_NAME[u.role], `last login ${u.last_login_at ? timeAgo(u.last_login_at) : 'never'}`, u.role === 'student' ? cases(u.entries) : null].filter(Boolean).join(' · ');
  // laid out like the rows on Overview and a supervisor's My candidates: the name, the id under it, then a grey line;
  // on the right the tag, then a cog (since 0.20.29; thin since 0.20.33), like the "+" and ">" on New case:
  // the row opens the account's settings
  return h('li', {},
    h('button', { class: 'srow', onclick: () => openUser(u.id) },
      h('span', { class: 'srow-main' },
        accountLines(u.id, u.name),
        h('span', { class: 'muted small' }, meta)),
      h('span', { class: 'srow-end' },
        u.disabled ? h('span', { class: 'tag' }, 'Disabled') : (!u.password_set ? h('span', { class: 'tag' }, 'First login waiting') : null),
        cogIcon())));
}

// A cog drawn in SVG (no icon file), thin like the "+" and ">" on New case (.srow-cog, in --icon). The shape is Feather's
// "settings" icon (MIT licence, feathericons.com).
function cogIcon() {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('class', 'srow-cog');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const circle = document.createElementNS(ns, 'circle');
  circle.setAttribute('cx', '12'); circle.setAttribute('cy', '12'); circle.setAttribute('r', '3');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z');
  svg.append(circle, path);
  return svg;
}

// Do something to an account, say so, and show the account again with fresh data.
async function act(id, fn, done, { reopen = true } = {}) {
  try {
    const r = await call(fn);
    if (r === ENDED) return undefined;
    toast(done);
    await loadAll({ quiet: true });
    if (reopen) openUser(id);
    return r;
  } catch (e) {
    toast('Could not do that', { sub: e.message });
    return undefined;
  }
}

// One account in a pop-up, laid out like the case pop-up and the pop-up for a new case: a heading that stays at the
// top (the id, the kind of account and the name, a tag on the right like in the list), grey boxes with a row per
// fact and an outlined button on the right for what can be done to it (like the hospital and date when logging), the
// people who are linked to it as rows in a grey box, and Close at the bottom. Erasing is a quiet red link at the
// bottom, like "Delete this case", and only for a disabled account: two separate steps, so nobody deletes by accident.
function openUser(id) {
  const u = (ad.users || []).find((x) => x.id === id);
  if (!u) { closeSheet(); return; }
  const me = u.id === ctx.session.candidate;
  const pill = (label, onclick, aria = null) => h('button', { class: 'change', type: 'button', onclick, 'aria-label': aria }, label);
  // a person: the main line, a grey line under it, and Remove on the right
  const person = (main, sub, onRemove) => h('div', { class: 'fact' },
    h('span', { class: 'fact-text' }, h('strong', {}, main), sub ? h('span', {}, sub) : null),
    pill('Remove', onRemove, `Remove ${main}`));
  const group = (title, note, rows, empty) => [
    h('h4', { class: 'acct-title' }, title),
    h('p', { class: 'muted small acct-note' }, note),
    rows.length ? h('div', { class: 'facts' }, rows) : h('p', { class: 'muted acct-empty' }, empty),
  ];

  const account = h('div', { class: 'facts' },
    fact('Name', u.name || 'Not set', pill(u.name ? 'Change' : 'Add', () => openRename(u), u.name ? 'Change name' : 'Add a name')),
    fact('Password', u.password_set ? 'Chosen by them' : 'The initial one, not changed yet', me ? null : pill('New password', () => confirmReset(u))),
    // not on your own account: it would log you out at once (Log out is under More)
    fact('Last login', timeAgo(u.last_login_at),
      me ? null : pill('Log out everywhere', () => act(u.id, (t) => api.adminRevoke(t, u.id), 'Logged out everywhere'))),
    fact('Status', u.disabled ? 'Disabled, cannot log in' : 'Active', me ? null : pill(u.disabled ? 'Enable' : 'Disable', () => confirmDisable(u))),
    // the student's page (from that page itself: just back to it)
    u.role === 'student'
      ? fact('Cases', String(u.entries), pill('View', () => (ad.detail?.candidate === u.id ? closeSheet() : openStudent(u.id)), 'View cases'))
      : null);

  let people = null;
  if (u.role === 'student') {
    const free = ad.users.filter((x) => x.role === 'supervisor' && !x.disabled && !u.supervisors.some((s) => s.id === x.id));
    people = [
      group('Supervisors', 'They can see this candidate\'s cases and sign them.',
        // a supervisor by name, like on the student's More; the id in grey under it
        u.supervisors.map((s) => person(s.name, s.name !== s.id ? s.id : null, () => act(u.id, (t) => api.adminUnassign(t, s.id, u.id), 'Removed'))),
        'None yet.'),
      free.length ? h('button', { class: 'btn ghost wide', type: 'button', onclick: () => openAddSupervisor(u, free) }, 'Add a supervisor') : null,
    ];
  }
  if (u.role === 'supervisor') {
    // a candidate by name, like everywhere else; the candidate number in grey under it
    people = group('Candidates', 'This supervisor can see their cases and sign them.',
      u.students.map((sid) => person(nameOf(sid) || sid, nameOf(sid) ? sid : null, () => act(u.id, (t) => api.adminUnassign(t, u.id, sid), 'Removed'))),
      'None yet. A supervisor adds candidates in the app, or you add a supervisor to a candidate here.');
  }

  const tag = u.disabled ? h('span', { class: 'tag' }, 'Disabled') : !u.password_set ? h('span', { class: 'tag' }, 'First login waiting') : null;
  openSheet([
    h('div', { class: 'sheet-head' },
      h('div', { class: 'case-top' },
        h('div', { class: 'case-top-text' },
          h('h3', { class: 'case-title' }, u.name || u.id),
          h('p', { class: 'case-sub' }, [ROLE_NAME[u.role], u.name ? u.id : null].filter(Boolean).join(' · '))),
        tag ? h('div', { class: 'e-tags' }, tag) : null)),
    h('div', { class: 'acct' },
      me ? h('p', { class: 'note-info' }, 'This is your own account. Change your password or log out under More. Another administrator is needed to reset or disable it.') : null,
      account,
      people,
      u.disabled && !me
        ? h('div', { class: 'case-del-row' }, h('button', { class: 'link danger', type: 'button', onclick: () => confirmDelete(u) }, 'Delete account and data for good'))
        : null),
    h('div', { class: 'sheet-foot' }, h('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Close')),
  ], { cls: 'on-bg' }); // grey like the pages and a student's pop-up, the rows in white cards
}

// Choose a supervisor for a student: a big row each, like the filters in History; one tap adds them.
function openAddSupervisor(u, free) {
  openSheet([
    h('h3', {}, 'Add a supervisor'),
    h('p', { class: 'muted' }, `They can see the cases of ${u.id} and sign them.`),
    h('div', { class: 'plist' }, free.map((x) => h('button', {
      class: 'row-btn opt', type: 'button', onclick: () => act(u.id, (t) => api.adminAssign(t, x.id, u.id), 'Added'),
    }, h('span', {}, x.name || x.id), x.name ? h('span', { class: 'muted small' }, x.id) : null))),
    h('button', { class: 'btn ghost wide', type: 'button', onclick: () => openUser(u.id) }, 'Cancel'),
  ], { tall: free.length > 6 });
}

function confirmDelete(u) {
  const what = u.role === 'student'
    ? `Everything about ${u.id} is erased from the server: the account, all ${cases(u.entries)} and the signatures on them.`
    : `The account ${u.id} is erased from the server. Signatures this person made stay in the candidates' logbooks, with the name.`;
  confirmSheet({
    title: `Delete ${u.id} for good?`, text: what,
    extra: h('p', { class: 'note' }, 'This cannot be undone. Use it when a person asks for their data to be deleted, or has left and their data is no longer needed. Backups taken earlier still contain the data.'),
    action: 'Delete for good', danger: true, cancel: () => openUser(u.id),
    onAction: () => act(u.id, (t) => api.adminDelete(t, u.id), `${u.id} deleted`, { reopen: false }).then((r) => {
      closeSheet();
      if (r && ad.detail?.candidate === u.id) { ad.detail = null; draw(); } // the page of the account that is gone
    }),
  });
}

// The name in a pop-up of its own, like the other pop-ups with something to save: Cancel and Save at the bottom
// (Save the bigger one); Cancel goes back to the account.
function openRename(u) {
  const input = h('input', {
    type: 'text', id: 'rename', value: u.name || '', autocomplete: 'off', maxlength: '60', 'aria-label': `Name for ${u.id}`,
    placeholder: u.role === 'supervisor' ? 'e.g. Dr Anna Kamara' : 'e.g. Mohamed Kamara',
  });
  const err = h('p', { class: 'error', role: 'alert' }, '');
  const who = { student: 'The candidate, their supervisors and administrators see it.', supervisor: 'Candidates see it next to a signature.', admin: 'It is shown at the top of their own screen.' };
  const save = async () => {
    // the same name (spaces aside): Save just goes back to the account, as after saving, without asking the server
    if (input.value.trim().replace(/\s+/g, ' ') === (u.name || '')) { openUser(u.id); return; }
    try {
      const r = await call((t) => api.adminRename(t, u.id, input.value));
      if (r === ENDED) return;
      toast('Name saved');
      await loadAll({ quiet: true });
      openUser(u.id);
    } catch (e) { err.textContent = e.message; }
  };
  input.addEventListener('input', () => { err.textContent = ''; });
  input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } });
  openSheet([
    h('h3', {}, u.name ? 'Change name' : 'Add a name'),
    h('p', { class: 'muted' }, `For ${u.id}. ${who[u.role] || ''}`),
    input, err,
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn ghost', type: 'button', onclick: () => openUser(u.id) }, 'Cancel'),
      h('button', { class: 'btn save', type: 'button', onclick: save }, 'Save')),
  ]);
}

function confirmReset(u) {
  confirmSheet({
    title: `New password for ${u.id}?`,
    text: 'They are logged out on all devices and must choose their own password at the next login. You will see the new initial password once.',
    action: 'Reset password', cancel: () => openUser(u.id),
    onAction: async () => {
      try {
        const r = await call((t) => api.adminReset(t, u.id));
        if (r === ENDED) return;
        await loadAll({ quiet: true });
        showPasswords('New initial password', [{ id: r.id, name: u.name, password: r.password }]);
      } catch (e) { toast('Could not reset', { sub: e.message }); closeSheet(); }
    },
  });
}

function confirmDisable(u) {
  if (u.disabled) { act(u.id, (t) => api.adminSetDisabled(t, u.id, false), 'Enabled'); return; }
  confirmSheet({
    title: `Disable ${u.id}?`,
    text: `They are logged out and cannot log in.${{ student: ' Their cases stay.', supervisor: ' Their signatures stay.' }[u.role] || ''} You can enable the account again.`,
    action: 'Disable', danger: true, cancel: () => openUser(u.id),
    onAction: () => act(u.id, (t) => api.adminSetDisabled(t, u.id, true), 'Disabled'),
  });
}

// The only time an initial password is visible. It cannot be looked up afterwards.
function showPasswords(title, rows, skipped = []) {
  const text = ['account,name,initial_password', ...rows.map((r) => `${r.id},${r.name || ''},${r.password}`)].join('\n');
  // a row per person in a grey box, like the people in an account's pop-up: the name, the id in grey under it, and the
  // password on the right; Done and Copy all at the bottom, like Cancel and Save
  openSheet([
    h('h3', {}, title),
    h('p', { class: 'note' }, 'Write these down or copy them now. They are not stored and cannot be shown again. Hand each one to the person through CapaCare, one at a time, not in a group chat.'),
    rows.length
      ? h('div', { class: 'facts pw-list' }, rows.map((r) => h('div', { class: 'fact pw-row' },
        h('span', { class: 'fact-text' }, h('strong', {}, r.name || r.id), r.name ? h('span', {}, r.id) : null),
        h('span', { class: 'mono pw', 'aria-label': `Initial password for ${r.id}` }, r.password))))
      : null,
    skipped.length ? h('p', { class: 'muted small' }, `Not created: ${skipped.map((x) => `${x.id} (${x.reason})`).join(', ')}`) : null,
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Done'),
      rows.length ? h('button', {
        class: 'btn save', type: 'button',
        onclick: async () => {
          try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Could not copy', { sub: 'Write the passwords down instead.' }); }
        },
      }, 'Copy all') : null),
  ]);
}

// ---- Add users ---------------------------------------------------------------------------------

// A page of Manage users, opened with its "Add users" button, laid out like a student's page: a round arrow back to the
// list, the heading; then the kind of account in the same switch as Overview and Surgery/Delivery, and under it a white
// card like those under More: a heading, a grey line, then the fields, each with its label and a grey hint under it,
// and the button. After creating, the page stays open, to add more.
function addView() {
  const role = ad.addRole;
  const err = h('p', { class: 'error', role: 'alert' }, '');
  const label = (forId, text, hint = null) => [h('label', { for: forId }, text), hint ? h('p', { class: 'muted small field-hint' }, hint) : null];
  let form;

  if (role === 'student') {
    const ids = h('textarea', { id: 'ids', rows: '6', placeholder: '1997-03D Mohamed Kamara\n1997-03E Fatmata Bangura\n1998-09A', value: ad.draft.ids, autocapitalize: 'characters', spellcheck: 'false' });
    ids.addEventListener('input', () => { ad.draft.ids = ids.value; err.textContent = ''; });
    form = h('form', { class: 'setup-form' },
      label('ids', 'Candidate numbers and names', 'One candidate per line: the candidate number, then the name. The name can be left out and added later. Paste a whole list if you have one.'),
      ids, err, h('button', { class: 'btn wide', type: 'submit' }, 'Create accounts'));
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const list = parseStudents(ids.value);
      if (!list.length) { err.textContent = 'Type at least one candidate number.'; return; }
      await create(err, async () => {
        const created = [];
        const skipped = [];
        for (let i = 0; i < list.length; i += 100) {
          const chunk = list.slice(i, i + 100);
          const r = await call((t) => api.adminCreateMany(t, chunk));
          if (r === ENDED) return null;
          const names = new Map(chunk.map((p) => [core.normCandidate(p.id), p.name || '']));
          created.push(...r.created.map((x) => ({ ...x, name: names.get(x.id) || '' })));
          skipped.push(...r.skipped);
        }
        ad.draft.ids = '';
        return { title: `${created.length} account${created.length === 1 ? '' : 's'} created`, rows: created, skipped };
      });
    });
  } else {
    const id = h('input', { id: 'newid', type: 'text', placeholder: role === 'admin' ? 'e.g. ADMIN-ANNA' : 'e.g. SUP-ANNA', value: ad.draft.id, autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' });
    const name = h('input', { id: 'newname', type: 'text', placeholder: role === 'admin' ? 'e.g. Fatmata Bangura' : 'e.g. Dr Anna Kamara', value: ad.draft.name, autocomplete: 'off' });
    [id, name].forEach((i) => i.addEventListener('input', () => { ad.draft.id = id.value; ad.draft.name = name.value; err.textContent = ''; }));
    form = h('form', { class: 'setup-form' },
      label('newid', 'Candidate number', `What they log in with. For example ${role === 'admin' ? 'ADMIN-' : 'SUP-'} and a short name.`), id,
      // only supervisors sign; an administrator's name is only shown at the top of their own screen
      label('newname', 'Name', role === 'admin' ? 'Shown at the top of their own screen.' : 'Candidates see it next to a signature.'), name,
      err, h('button', { class: 'btn wide', type: 'submit' }, 'Create account'));
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const clean = core.normCandidate(id.value);
      if (!core.validCandidate(clean)) { err.textContent = 'The candidate number must be 2 to 20 letters, numbers, / _ or -.'; id.focus(); return; }
      await create(err, async () => {
        const r = await call((t) => api.adminCreate(t, role, clean, name.value));
        if (r === ENDED) return null;
        ad.draft.id = '';
        ad.draft.name = '';
        return { title: `${ROLE_NAME[role]} account created`, rows: [{ id: r.id, name: name.value.trim(), password: r.password }], skipped: [] };
      });
    });
  }

  const title = { student: 'New candidates', supervisor: 'New supervisor', admin: 'New administrator' }[role];
  const back = h('button', {
    class: 'back-btn', type: 'button', 'aria-label': 'Back to the list of users',
    onclick: () => { ad.adding = false; setPageScroll(0); draw(); if (!ad.loading) loadAll({ quiet: true }); },
  });
  return h('section', { class: 'add-tab' },
    h('div', { class: 'detail-head' }, back, h('div', { class: 'detail-title' }, h('h2', {}, 'Add users'))),
    switcher('addRole', [['student', 'Candidates'], ['supervisor', 'Supervisor'], ['admin', 'Administrator']], 'Kind of account'),
    h('div', { class: 'card' },
      h('h3', { class: 'card-head' }, title),
      h('p', { class: 'muted small card-note' }, `Each new account gets an initial password that works once. ${role === 'student' ? 'Each candidate' : 'They'} choose${role === 'student' ? 's' : ''} their own at the first login.`),
      form));
}

// "1997-03D Mohamed Kamara" per line. A line with only candidate numbers (each has a digit) is several candidates.
export function parseStudents(text) {
  const people = [];
  for (const line of String(text).split(/\r?\n/)) {
    const t = line.trim();
    if (!t) continue;
    const parts = t.split(/[\s,;]+/).filter(Boolean);
    if (parts.length > 1 && parts.every((p) => /\d/.test(p))) { parts.forEach((id) => people.push({ id })); continue; }
    const m = /^([^\s,;]+)[\s,;]+(.+)$/.exec(t);
    people.push(m ? { id: m[1], name: m[2].trim().replace(/\s+/g, ' ') } : { id: t });
  }
  return people;
}

async function create(err, run) {
  err.textContent = '';
  try {
    const res = await run();
    if (!res) return;
    await loadAll({ quiet: true });
    showPasswords(res.title, res.rows, res.skipped);
  } catch (e) { err.textContent = e.message; }
}

// ---- More ------------------------------------------------------------------------------------------

// Laid out like the student's More (fact, advancedCard in ui.js).
function moreView() {
  return h('section', { class: 'more-tab' },
    h('div', { class: 'card' }, h('h3', { class: 'card-head' }, 'Account'), // the heading inside, like every part of a page
      h('div', { class: 'facts plain' },
        fact('Candidate number', ctx.session.candidate),
        fact('Name', ctx.session.name || ctx.session.candidate)),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', onclick: ctx.openChangePassword }, 'Change password'),
        h('button', { class: 'btn ghost', onclick: confirmLogout }, 'Log out'))),
    backupCard(),
    // Recent changes (who changed which account, and every download) under About: rarely needed, and long
    advancedCard([
      ['About', [fact('Version', ctx.version), fact('Server', api.serverLabel()), privacyFact('admin')]],
      ['Recent changes', auditList()],
    ], 'About and recent changes'));
}

function backupCard() {
  const last = ad.stats && ad.stats.last_backup;
  return h('div', { class: 'card' }, h('h3', { class: 'card-head' }, 'Backup'),
    h('p', { class: 'muted' }, 'A complete copy of all data, in one file. If the server disk is ever lost, this file is the only way to get the data back. Keep it somewhere safe.'),
    h('div', { class: 'facts plain' }, fact('Last backup', timeAgo(last))),
    h('button', {
      class: 'btn wide', type: 'button',
      onclick: () => downloadFile('Backup', (t) => api.adminBackup(t), `logbook-backup-${today()}.db`),
    }, 'Download backup'),
    h('p', { class: 'muted small' }, 'The file contains all names, cases and the scrambled passwords of every account. Treat it with care.'));
}

function confirmLogout() {
  confirmSheet({
    title: 'Log out?', text: 'You will need your candidate number and password to log in again.',
    action: 'Log out', danger: true, onAction: ctx.onLogout,
  });
}
