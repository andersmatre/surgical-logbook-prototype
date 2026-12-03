// ui.js — small pieces of interface shared by the student app (app.js), the supervisor app (supervisor.js) and the
// administrator app (administrator.js): the DOM helper, toast, sheets, the password form, case rows and the case pop-up.
// Plain JavaScript, no build step.

import * as api from './api.js';
import {
  PRIVACY, DETAIL_FIELDS, FOLLOWUP_FIELDS, TARGET_PROCEDURES, MAX_TARGET, PROCEDURE_HEADINGS, findHeading, procName, roleDone, roleDoneBy,
  detailFieldsFor, followupFieldsFor, followUpLog, surgicalApgar, answerLabel,
} from './config.js';
import * as core from './core.js';

// ---- tiny DOM helper -------------------------------------------------------

export function h(tag, attrs, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (['value', 'checked', 'disabled', 'selected'].includes(k)) el[k] = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  const add = (kid) => {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) kid.forEach(add);
    else el.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  };
  kids.forEach(add);
  return el;
}

// How long ago, in plain words: "just now", "5 minutes ago", "3 hours ago", "12 days ago"; after a month the date
// ("6 Nov", with the year when it is not this year). "Never" when there is no time.
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const dayMonth = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
export const timeAgo = (iso) => {
  if (!iso) return 'Never';
  const d = new Date(iso);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'just now';
  if (s < 3600) return `${plural(Math.floor(s / 60), 'minute')} ago`;
  if (s < 86400) return `${plural(Math.floor(s / 3600), 'hour')} ago`;
  if (s < 31 * 86400) return `${plural(Math.floor(s / 86400), 'day')} ago`;
  return dayMonth(d);
};
// The same for a day ('YYYY-MM-DD'): "today", "yesterday", "3 days ago", after a month the date.
export const daysAgo = (day) => {
  if (!day) return 'never';
  const n = core.daysBetween(day, core.localDateISO());
  if (n <= 0) return 'today';
  if (n === 1) return 'yesterday';
  if (n < 31) return `${n} days ago`;
  return dayMonth(new Date(`${day}T00:00:00`));
};
// A date and time on the device's clock: "6 Nov 14:32" (with the year when it is not this year).
export const fmtDateTime = (iso) => {
  const d = new Date(iso);
  return `${dayMonth(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

export const stat = (n, label) => h('div', { class: 'stat' }, h('strong', {}, n), h('span', {}, label));
// An account in a row: the name first and plain, the id (candidate number) small under it; only the id when there is
// no name (since 0.19.8; before that the id came first). The same order in the heading of an account's pop-up.
export const accountLines = (id, name) => (name ? [h('strong', {}, name), h('span', { class: 'small' }, id)] : [h('strong', {}, id)]);
// A number of entries in words: "1 case", "3 cases".
export const cases = (n) => `${n} ${n === 1 ? 'case' : 'cases'}`;


// Hands a file to the browser as a download. Tests replace this with globalThis.LOGBOOK_SAVE_FILE.
export function saveBlob(blob, filename) {
  if (typeof globalThis.LOGBOOK_SAVE_FILE === 'function') { globalThis.LOGBOOK_SAVE_FILE(blob, filename); return; }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

// The screen once logged in: the header and tabs at the top, and under them the page, which scrolls on its own
// (.shell in style.css). The window itself never scrolls, so on an iPhone the header cannot be pulled along when
// the page is scrolled far or fast, or bounces at its ends. pageScroll and setPageScroll read and set where the
// page is scrolled to, to keep that when the screen is drawn again, or go back to the top on another tab.
// The content sits in .page, which on a touch screen is 1 px taller than the screen (style.css), so a short page can still be dragged and bounce.
// bottom: buttons that stay at the bottom of the screen (a supervisor's Sign, an administrator's Download), in a white bar under the page, as wide
// as the top bar; the page scrolls above it, not under it.
// The tabs at the top (.nav) are drawn anew with the whole screen, so where the open tab's blue line was at the last
// drawing is kept (navLine), and when another tab is open now the line slides over from there, like in the other rows
// of tabs (since 0.20.33). Only in the same app (attrs: a candidate's, a supervisor's, an administrator's) and the same
// width of screen; a drawing with the same tab open (a sync, an answer from the server) does not move it. Most tabs
// fetch their page when they open and draw the screen again when the answer comes, often while the line is still
// sliding: then the slide goes on in the new tabs from where it had got to (navSlide), instead of stopping short.
let navLine = null;
let navSlide = null;
const sameAt = (a, b) => !!a && !!b && a.left === b.left && a.top === b.top && a.width === b.width;
export function appShell(attrs, top, page, bottom = null) {
  const shell = h('div', { ...attrs, class: 'shell' }, h('div', { class: 'top-bar' }, top),
    h('main', { class: 'main' }, h('div', { class: 'page' }, page)),
    bottom ? h('div', { class: 'bottom-bar' }, h('div', { class: 'bottom-bar-in' }, bottom)) : null);
  const key = JSON.stringify(attrs);
  queueMicrotask(() => { // once the new screen is on show and can be measured
    const nav = shell.querySelector('.nav');
    if (!nav || !nav.isConnected) return;
    const same = !!navLine && navLine.key === key && navLine.navWidth === nav.clientWidth;
    const on = nav.querySelector('.tab.on');
    const at = lineAt(on);
    const now = performance.now();
    if (same && at && navLine.at && !sameAt(navLine.at, at)) { // another tab is open: slide over to it
      navSlide = { from: navLine.at, to: at, start: now };
      slideLine(nav, navSlide.from, on);
    } else if (same && navSlide && sameAt(navSlide.to, at) && now - navSlide.start < SLIDE_MS) { // drawn again mid-slide
      slideLine(nav, navSlide.from, on, now - navSlide.start);
    } else navSlide = null;
    navLine = { key, navWidth: nav.clientWidth, at };
  });
  return shell;
}
export const pageScroll = () => document.querySelector('.shell > .main')?.scrollTop || 0;
export function setPageScroll(y) {
  const page = document.querySelector('.shell > .main');
  if (page) page.scrollTop = y;
}

// Before a screen is drawn again (a fresh answer from the server): if a search field in it has the keyboard,
// returns a function that gives it back to the new search field, with the cursor where it was, so typing is
// never interrupted. Call it after drawing.
export function keepTyping(root) {
  const el = document.activeElement;
  if (!el || !root.contains(el) || !el.classList.contains('search')) return () => {};
  const { selectionStart: a, selectionEnd: b } = el;
  return () => {
    const next = root.querySelector('input.search');
    if (!next) return;
    next.focus();
    try { next.setSelectionRange(a, b); } catch { /* not every input type has a cursor */ }
  };
}

// ---- toast and sheets ------------------------------------------------------

let overlay;
let toastEl;
let toastTimer;

export function initUi({ overlayEl, toastElement }) {
  overlay = overlayEl;
  toastEl = toastElement;
  pressOnTouch();
}

// On a phone or tablet, a touch while something is still scrolling only stops the scrolling: the browser sends no
// click, so the button has to be tapped a second time. A finger that moves a little also loses the tap. That is
// right for buttons that scroll with the page (a touch there may just mean "stop"), but not for the buttons that
// stay in place while the content moves under them: Cancel and Save at the bottom of a pop-up, the tabs and the
// sync button at the top, Tick all and Sign in the bar at the bottom of a supervisor's page, Undo in the message at the bottom, Delete in the heading of a case. A touch on one of
// those always means "press", so it is pressed when the finger lifts, at once.
const STAY_PUT = '.sheet-foot, .sheet-head, .top-bar, .bottom-bar, #toast';
let pressInstalled = false;
function pressOnTouch() {
  if (pressInstalled) return;
  pressInstalled = true;
  let start = null;
  document.addEventListener('touchstart', (ev) => {
    const btn = ev.touches.length === 1 && ev.target.closest ? ev.target.closest('button') : null;
    const t = ev.changedTouches[0];
    start = btn && btn.closest(STAY_PUT) ? { btn, id: t.identifier, x: t.clientX, y: t.clientY } : null;
  }, { passive: true });
  document.addEventListener('touchcancel', () => { start = null; }, { passive: true });
  document.addEventListener('touchend', (ev) => {
    const s = start;
    start = null;
    if (!s) return;
    const t = [...ev.changedTouches].find((x) => x.identifier === s.id);
    if (!t || Math.hypot(t.clientX - s.x, t.clientY - s.y) > 16) return; // the finger really moved: a swipe, not a press
    ev.preventDefault(); // so the browser does not send a click of its own as well
    if (s.btn.disabled) return;
    const focused = document.activeElement;
    if (focused && focused !== s.btn && focused.blur) focused.blur(); // as a normal tap would (closes the keyboard)
    s.btn.click();
  }, { passive: false });
}

// A message that stays until it is acted on (a new version of the app: { persist: true }). Another message can
// show on top of it for a moment; when that one goes, this one comes back.
let persistent = null;

export function hideToast() {
  if (persistent) { if (toastEl.dataset.persist !== '1') showToast(persistent.msg, persistent.opts); return; }
  toastEl.classList.remove('show');
}

export function toast(msg, opts = {}) {
  if (opts.persist) persistent = { msg, opts };
  showToast(msg, opts);
}

function showToast(msg, opts) {
  clearTimeout(toastTimer);
  // Never pass null to replaceChildren: it would be written out as the text "null".
  const kids = [h('div', { class: 't-main' }, h('strong', {}, msg), opts.sub ? h('span', {}, opts.sub) : null)];
  if (opts.action) kids.push(h('button', { class: 't-act', onclick: () => { if (!opts.persist) hideToast(); opts.action.fn(); } }, opts.action.label));
  toastEl.replaceChildren(...kids);
  toastEl.dataset.persist = opts.persist ? '1' : '';
  toastEl.classList.add('show');
  if (!opts.sticky && !opts.persist) toastTimer = setTimeout(hideToast, opts.ms || 6000);
}

// Opens a pop-up in the middle of the screen. { tall: true } gives it a fixed height, for a list that
// gets shorter while you search, so the pop-up does not jump around.
// A pop-up with buttons at the bottom (.sheet-foot, like Cancel and Save) and maybe a heading at the top
// (.sheet-head) scrolls only what is between them (.sheet-body): the buttons and the heading never move, also
// not when an iPhone bounces at the end of the scrolling. The buttons always have a thin line on top; once the
// middle part is scrolled down, a line under the heading too (scrollHint). A tall one shows them over its list.
// cls: more classes, such as "on-bg" (the light grey of the pages, with white cards in it: an administrator's account).
// over: on top of the pop-up that is open, which stays as it is under it (a procedure from "All operations"); then
// closeSheet() (Cancel, a tap on the dark layer) closes only this one, and closeAllSheets() both.
export function openSheet(content, { tall = false, cls = '', over = false } = {}) {
  const sheet = h('div', { class: ['sheet', tall ? 'tall' : '', cls].filter(Boolean).join(' '), role: 'dialog', 'aria-modal': 'true' }, content);
  const scrim = h('div', { class: 'scrim', onclick: closeSheet });
  if (over && overlay.classList.contains('open')) overlay.append(h('div', { class: 'layer stacked' }, scrim, sheet));
  else overlay.replaceChildren(scrim, sheet);
  overlay.classList.add('open');
  const foot = sheet.querySelector(':scope > .sheet-foot');
  const list = sheet.querySelector(':scope > .plist');
  const head = sheet.querySelector(':scope > .sheet-head');
  if (foot) {
    const body = h('div', { class: 'sheet-body' }, [...sheet.children].filter((c) => c !== head && c !== foot));
    sheet.insertBefore(body, foot);
    sheet.classList.add('split');
    let top = head;
    if (!top) {
      top = h('div', { class: 'scroll-dock' }); // the fade at the top edge
      sheet.prepend(top);
    }
    scrollHint(body, foot, top);
  } else if (tall && list) scrollHint(list, sheet);
}

// Edge lines for people who are not used to scrolling: a thin grey line at the bottom edge of `scroller` while there
// is more further down, and at the top edge once it is scrolled down, so the content is clearly cut off there. Only a
// line, no arrow or button; a tap goes through it to what is under it. The line at the bottom is placed in `downHost`,
// the one at the top in `upHost`: elements with a position. If they hold the scroller (a list in a pop-up), the lines
// are put at the top and bottom of the list; otherwise CSS places them (.scroll-hint).
export function scrollHint(scroller, downHost, upHost = downHost) {
  const line = (dir) => h('div', { class: `scroll-hint ${dir}`, hidden: true, 'aria-hidden': 'true' });
  const down = line('down');
  const up = line('up');
  downHost.append(down);
  upHost.append(up);
  const inHost = downHost.contains(scroller);
  // only when it changes: the observer would see it. A line that comes later fades in (.fade); the first time
  // (below, while the pop-up opens) it does not, so it comes together with the pop-up and not a moment after it.
  let first = true;
  const show = (el, on) => {
    if (el.hidden !== on) return;
    if (on && !first) el.classList.add('fade');
    el.hidden = !on;
  };
  const update = () => {
    show(down, scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight > 12);
    show(up, scroller.scrollTop > 12);
    if (inHost) { // outside the scroller, so this does not wake the observer
      up.style.top = `${scroller.offsetTop}px`;
      down.style.top = `${scroller.offsetTop + scroller.clientHeight}px`;
    }
  };
  scroller.addEventListener('scroll', update, { passive: true });
  // answers that show more questions, a search that makes a list shorter, a screen that turns
  new MutationObserver(update).observe(scroller, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class'] });
  if (typeof ResizeObserver === 'function') new ResizeObserver(update).observe(scroller);
  update(); // at once, in the same picture as the pop-up (a list not yet on the screen measures 0 and shows none)
  first = false;
  requestAnimationFrame(update);
  return update;
}

// A small question on top of the open pop-up, which stays as it is underneath. "No" (or a tap outside) only
// closes the question; "Yes" closes it and runs onYes.
export function confirmOver({ title, text, yes, no, onYes }) {
  const close = () => layer.remove();
  const layer = h('div', { class: 'layer' },
    h('div', { class: 'scrim', onclick: close }),
    h('div', { class: 'sheet confirm', role: 'alertdialog', 'aria-modal': 'true' },
      h('h3', {}, title),
      h('p', {}, text),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost', type: 'button', onclick: close }, no),
        h('button', { class: 'btn', type: 'button', onclick: () => { close(); onYes(); } }, yes))));
  overlay.append(layer);
}

// Closes the pop-up on top: only that one if it was opened over another (openSheet's over), otherwise all.
export function closeSheet() {
  const top = overlay.lastElementChild;
  if (top && top.classList.contains('stacked')) { top.remove(); return; }
  closeAllSheets();
}
export function closeAllSheets() {
  overlay.classList.remove('open');
  overlay.replaceChildren();
}

// ---- the pop-up of one student (supervisors and administrators) ---------------------------------
// A big pop-up that stays open under the others: tapping a student opens their cases in it, so it is clear that
// something was opened on top of the list (like a new case), and closing it goes back to the list as it was. It
// has a layer of its own (#panel, under #overlay), so the pop-ups opened from it (a case, "Sign?", targets, the
// account) come on top of it, and when they close it is still there. The screen draws it again whenever it draws
// itself: showPanel with the new head and body, and the buttons for the bottom next to Close (action: Sign on To
// sign). What was scrolled stays, unless top is true (another tab, or another student). onClose: Close at the
// bottom, or a tap on the dark layer.
let panel;
export function showPanel({ head, body, action = null, label, onClose, top = false }) {
  if (!panel) { panel = h('div', { id: 'panel' }); overlay.after(panel); } // after, but under it (z-index): a pop-up opened on top is found first
  const old = panel.querySelector('.sheet-body');
  const y = top || !old ? 0 : old.scrollTop;
  const scroller = h('div', { class: 'sheet-body' }, body);
  // Close on the left and the action on the right, like Cancel and Save; Close alone when there is nothing to do
  const foot = h('div', { class: 'sheet-foot' }, h('button', { class: 'btn ghost', type: 'button', onclick: onClose }, 'Close'), action);
  const sheet = h('div', { class: 'sheet split student-sheet on-bg', role: 'dialog', 'aria-modal': 'true', 'aria-label': label }, head, scroller, foot);
  panel.replaceChildren(h('div', { class: 'scrim', onclick: onClose }), sheet);
  panel.classList.add('open');
  scroller.scrollTop = y;
  scrollHint(scroller, foot, head);
}
export function closePanel() {
  if (!panel) return;
  panel.classList.remove('open');
  panel.replaceChildren();
}

// ---- privacy notice ("Your data") -------------------------------------------------------
// The text lives in config.js. Shown from the first-login screen and from "Advanced" under More.

// Each part is a grey card with its heading, like the parts of the entry pop-up; several lines become a list.
// A line can be for one role only ({ for: 'student', text }), so each person reads only what is about them.
export function openPrivacy(role) {
  const part = ([title, lines]) => {
    const shown = lines.filter((l) => typeof l === 'string' || l.for === role).map((l) => (typeof l === 'string' ? l : l.text));
    return h('div', { class: 'pv-card' }, h('h4', {}, title),
      shown.length > 1 ? h('ul', { class: 'pv-list' }, shown.map((l) => h('li', {}, l))) : h('p', {}, shown[0]));
  };
  openSheet([
    h('h3', { class: 'pv-title' }, 'Your data'),
    PRIVACY.parts.map(part),
    part(['How long it is kept', [PRIVACY.keptFor]]),
    part(['Your rights', [
      `You can ask to see your data, to have mistakes corrected, or to have your account and your data deleted. Ask ${PRIVACY.contact}.`,
    ]]),
    h('button', { class: 'btn ghost wide', type: 'button', onclick: closeSheet }, 'Close'),
  ]);
}

// ---- the More tab, the same in all three apps --------------------------------------------

// A row like the hospital and date when logging: the label small and grey, the value under it, and anything else
// (a "Change" or "Read" button) on the right. Rows go in a .facts box (grey) or .facts.plain (in a white card).
export const fact = (label, value, ...extra) => h('div', { class: 'fact' }, h('span', { class: 'fact-text' }, h('span', {}, label), h('strong', {}, value)), ...extra);

// A menu that a "Change" button opens: a white box over the page, under the button (.hpick), with a title, a × and
// what is passed in (body). It closes with ×, the button again, Escape or a tap outside it. onOpen runs each time it
// opens, once it is on the screen. Returns the button and the menu: put both in one element with position: relative
// (.fact). The hospital (app.js) and the file format on an administrator's Download data.
export function popMenu({ title, buttonLabel, body, onOpen = () => {} }) {
  const close = () => {
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', escape, true);
  };
  const outside = (ev) => { if (!panel.contains(ev.target) && !button.contains(ev.target)) close(); };
  const escape = (ev) => { if (ev.key === 'Escape') { ev.stopPropagation(); close(); button.focus(); } };
  const panel = h('div', { class: 'hpick', role: 'dialog', 'aria-label': title, hidden: true },
    h('div', { class: 'hpick-head' },
      h('strong', {}, title),
      h('button', { class: 'hpick-x', type: 'button', 'aria-label': 'Close', onclick: () => close() }, '×')),
    body);
  const open = () => {
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
    onOpen();
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', escape, true);
  };
  const button = h('button', {
    class: 'change', type: 'button', 'aria-label': buttonLabel, 'aria-haspopup': 'dialog', 'aria-expanded': 'false',
    onclick: () => (panel.hidden ? open() : close()),
  }, 'Change');
  return { button, panel, close };
}

// Tabs like Details and Follow-up in a case: plain words across the width, a blue line under the open one (a student's
// pop-up, the administrator's pages). tabs: [[id, text]]; current: the open id; onPick(id) stores the choice and draws
// the page again. When another tab is tapped the blue line slides over to it, quickly: the page is drawn anew, so the switch
// that was tapped leaves where it was (by its label) for the new one to slide from. Nothing slides when a page just
// opens, or for people who ask for less motion.
const slideFrom = new Map();
export function segSwitch(label, tabs, current, onPick) {
  const i = Math.max(0, tabs.findIndex(([id]) => id === current));
  const el = h('div', { class: 'ctabs log-parts', role: 'tablist', 'aria-label': label },
    tabs.map(([id, text], k) => h('button', {
      class: k === i ? 'ctab on' : 'ctab', type: 'button', role: 'tab', 'aria-selected': String(k === i),
      onclick: () => { if (k !== i) { slideFrom.set(label, lineAt(el.querySelector('.ctab.on'))); onPick(id); } },
    }, tabWord(text))));
  // Only the tabs with this label slide: the label must be different from any other tabs drawn at the same time (a
  // student's pop-up over the Overview has its own, and the Overview its own). The slide starts once the new tabs
  // are on the screen (after the drawing that is going on now), when they can be measured.
  const from = slideFrom.get(label);
  slideFrom.delete(label);
  if (from) queueMicrotask(() => { if (el.isConnected) slideLine(el, from, el.querySelector('.ctab.on')); });
  return el;
}

// A tab's word, with its blue line right under it when the tab is open (.tab-word in style.css): every row of tabs,
// and the tabs at the top of the app. With a short name (short), a narrow tab at the top shows that instead, so the
// name stays on one line (style.css; the long name stays the text, the short one is only drawn).
export const tabWord = (text, short) => short
  ? h('span', { class: 'tab-word', 'data-short': short }, h('span', { class: 'tab-long' }, text))
  : h('span', { class: 'tab-word' }, text);

// Where a tab's blue line is: under its word, inside its row of tabs (.ctabs, which is positioned and is where the
// offsets lead). Offsets, not the box on the screen, so a pop-up that is still growing in does not throw it off.
function lineAt(tab) {
  const word = tab && tab.isConnected ? tab.querySelector('.tab-word') : null;
  if (!word) return null;
  let left = 0;
  let top = 0;
  for (let n = word; n && n !== tab.parentNode; n = n.offsetParent) { left += n.offsetLeft; top += n.offsetTop; }
  const box = { left: tab.offsetLeft, top: tab.offsetTop, width: tab.offsetWidth, height: tab.offsetHeight }; // the whole tab: its light blue slides too
  return { left, top: top + word.offsetHeight - 3, width: word.offsetWidth, box };
}

// The blue line slides from where it was (from: lineAt of the tab that was open) to the tab now open, quickly; the
// new tab's own line is hidden meanwhile (.sliding). Tabs differ in width, so it moves and changes width together.
// Nothing for people who ask for less motion, or where the browser cannot animate.
// elapsed: how far into the slide it starts (ms), when it goes on after the screen was drawn again (appShell).
// TRY-OUT (0.20.39): the open tab's light blue background slides along with the line (a .tab-bg behind the words,
// while the new tab's own background waits, .sliding in style.css). Set to false to slide only the line, as before.
const SLIDE_TAB_BACKGROUND = true;
const SLIDE_MS = 180;
function slideLine(row, from, to, elapsed = 0) {
  const end = lineAt(to);
  if (!from || !end || !end.width || typeof row.animate !== 'function' || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
  if (from.left === end.left && from.top === end.top && from.width === end.width) return;
  row.querySelectorAll(':scope > .tab-line, :scope > .tab-bg').forEach((n) => n.remove());
  const bar = h('span', { class: 'tab-line', 'aria-hidden': 'true' });
  row.append(bar);
  const bg = SLIDE_TAB_BACKGROUND && from.box && end.box ? h('span', { class: 'tab-bg', 'aria-hidden': 'true' }) : null;
  if (bg) row.prepend(bg);
  row.classList.add('sliding');
  if (bg) row.classList.add('sliding-bg');
  // Each piece is put where it ends and slides there from where it was with transform only (moved and stretched from
  // its top left corner), which the browser runs on its own: smooth also while it draws a whole new page under the
  // tabs at the top (since 0.20.39; left and width were animated before, which stuttered there).
  const how = { duration: SLIDE_MS, easing: 'cubic-bezier(.3, 0, .2, 1)', fill: 'forwards' };
  const place = (el, b) => Object.assign(el.style, { left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, ...(b.height ? { height: `${b.height}px` } : {}) });
  const slide = (el, a, b) => el.animate([
    { transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${b.height ? a.height / b.height : 1})` },
    { transform: 'none' }], how);
  place(bar, end);
  const anim = slide(bar, from, end);
  if (bg) place(bg, end.box);
  const bgAnim = bg ? slide(bg, from.box, end.box) : null;
  if (elapsed > 0) { anim.currentTime = elapsed; if (bgAnim) bgAnim.currentTime = elapsed; }
  const done = () => { if (bar.isConnected) { bar.remove(); bg?.remove(); row.classList.remove('sliding', 'sliding-bg'); } };
  anim.onfinish = done;
  anim.oncancel = done;
}

// The "Your data" row: opens the privacy notice for this role.
export const privacyFact = (role) => fact('Your data', 'What is stored and who can see it',
  h('button', { class: 'change', type: 'button', onclick: () => openPrivacy(role) }, 'Read'));

// A card that folds open and shut (closed at first), with a big touch target: the title, a grey line under it
// saying what is inside, and an arrow on the right. "Advanced" under More, and an administrator's "Recent changes".
// Whether it is open is kept per key while the app is open, so a redraw of the tab (after a sync, or a fresh answer
// from the server) does not fold it shut.
const foldOpen = new Map();
export function foldCard(key, title, sub, content, cls = '') {
  return h('details', { class: `card fold ${cls}`.trim(), open: !!foldOpen.get(key), ontoggle: (ev) => { foldOpen.set(key, ev.target.open); } },
    h('summary', {}, h('span', { class: 'fold-title' }, h('strong', {}, title), h('span', { class: 'muted small' }, sub))),
    content);
}

// The things rarely needed, folded away at the bottom of More: parts of [heading, rows] (rows: a list of fact rows,
// or one element shown as it is, like an administrator's list of recent changes). The line under "Advanced" says
// what is inside: `sub`, or just the heading when there is one part, or "Data and about".
export function advancedCard(parts, sub = parts.length === 1 ? parts[0][0] : 'Data and about') {
  return foldCard('advanced', 'Advanced', sub,
    parts.map(([title, rows]) => [h('h3', {}, title), Array.isArray(rows) ? h('div', { class: 'facts plain' }, rows) : rows]), 'advanced');
}

// ---- password form (forced at first login, or chosen from the More tab) --------------

// onAuthError(e) returns true when the error was "session ended" and has been handled.
export function passwordForm({ forced, candidate, token, onDone, onAuthError }) {
  const label = forced ? 'Save and continue' : 'Change password';
  const old = h('input', { id: 'oldpw', type: 'password', autocomplete: 'current-password' });
  const nw = h('input', { id: 'newpw', type: 'password', autocomplete: 'new-password' });
  const rep = h('input', { id: 'reppw', type: 'password', autocomplete: 'new-password' });
  const show = h('input', { type: 'checkbox', id: 'showpw2' });
  show.addEventListener('change', () => { [old, nw, rep].forEach((i) => { i.type = show.checked ? 'text' : 'password'; }); });
  const err = h('p', { class: 'error', role: 'alert' }, '');
  const btn = h('button', { class: 'btn wide', type: 'submit' }, label);
  const form = h('form', { class: 'setup-form' },
    h('label', { for: 'oldpw' }, forced ? 'The password you were given' : 'Current password'), old,
    h('label', { for: 'newpw' }, 'New password (at least 8 characters)'), nw,
    h('label', { for: 'reppw' }, 'Type the new password again'), rep,
    h('label', { class: 'checkrow', for: 'showpw2' }, show, h('span', {}, 'Show passwords')),
    err, btn);
  [old, nw, rep].forEach((i) => i.addEventListener('input', () => { err.textContent = ''; }));

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    err.textContent = '';
    if (!old.value) { err.textContent = 'Type the current password.'; old.focus(); return; }
    if (nw.value.length < 8) { err.textContent = 'The new password must be at least 8 characters.'; nw.focus(); return; }
    if (nw.value.toUpperCase() === candidate) { err.textContent = 'The password must not be your candidate number.'; nw.focus(); return; }
    if (nw.value !== rep.value) { err.textContent = 'The two new passwords are not the same.'; rep.focus(); return; }
    btn.disabled = true;
    btn.textContent = 'Saving…';
    try {
      await api.changePassword(token, old.value, nw.value);
      await onDone();
    } catch (e) {
      if (onAuthError(e)) return;
      err.textContent = e.message;
      btn.disabled = false;
      btn.textContent = label;
    }
  });
  return form;
}

// ---- "Show only" filters -----------------------------------------------------------
// A student's History (procedure, role) and an administrator's Users (kind of account).

// A big button: what it filters, small and grey, and what is chosen under it, with an arrow on the right. Coloured
// when something other than "all" is chosen (on).
export function filterButton(label, value, on, onclick) {
  return h('button', { class: 'filter' + (on ? ' on' : ''), type: 'button', onclick },
    h('span', { class: 'filter-text' }, h('span', {}, label), h('strong', {}, value)));
}

// A pop-up with one big row per choice and how many it has; one tap chooses. options: [{ label, n, on, pick }].
// over: on top of a pop-up that is open (a graph's choices in a candidate's pop-up), so closing goes back to it.
// o.sub: a small grey line under a choice (a candidate's number under the name), found by the search too. With more
// than 8 choices a search at the top (a candidate, a hospital, a procedure), which narrows the list while typing.
export function openFilterSheet(title, options, { tall = false, over = false, search = options.length > 8 } = {}) {
  const rows = options.map((o) => {
    const row = h('button', {
      class: 'row-btn opt' + (o.on ? ' on' : ''), type: 'button', onclick: () => { closeSheet(); o.pick(); },
    }, h('span', { class: 'opt-text' }, h('span', {}, o.label), o.sub ? h('span', { class: 'muted small' }, o.sub) : null), h('span', { class: 'opt-n' }, String(o.n)));
    row.dataset.find = `${o.label} ${o.sub || ''}`.toLowerCase();
    return row;
  });
  const none = h('p', { class: 'muted', hidden: true }, 'No match.');
  const input = search ? h('input', { type: 'search', class: 'search', placeholder: 'Search', 'aria-label': `Search ${title.toLowerCase()}`, autocomplete: 'off' }) : null;
  if (input) {
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      for (const row of rows) row.hidden = !!q && !row.dataset.find.includes(q);
      none.hidden = rows.some((row) => !row.hidden);
    });
  }
  openSheet([
    h('h3', {}, title),
    input,
    h('div', { class: 'plist' }, rows),
    none,
    h('button', { class: 'btn ghost wide', type: 'button', onclick: closeSheet }, 'Cancel'),
  ].filter(Boolean), { tall: tall || search, over });
}

// Like openFilterSheet, but several can be chosen (a graph's roles, since 0.20.31): one big row per choice with how
// many it has, a tap ticks or unticks it (light blue when ticked, with a tick on the left); "All roles" at the top
// unticks them all, which means all. Cancel and Show at the bottom; Show calls onApply with the ids ticked ([]: all).
// options: [{ id, label, n, on }].
// With more than 8 choices (the procedures) a search at the top, like openFilterSheet's; what is ticked stays ticked
// while the search hides it.
export function openMultiSheet(title, options, { allLabel, allN, onApply, over = false, search = options.length > 8 }) {
  const picked = new Set(options.filter((o) => o.on).map((o) => o.id));
  const allRow = h('button', { class: 'row-btn opt', type: 'button' },
    h('span', { class: 'opt-text' }, h('span', {}, allLabel)), h('span', { class: 'opt-n' }, String(allN)));
  const rows = options.map((o) => {
    const row = h('button', { class: 'row-btn opt multi', type: 'button' },
      h('span', { class: 'opt-text' }, h('span', {}, o.label)), h('span', { class: 'opt-n' }, String(o.n)));
    row.dataset.find = o.label.toLowerCase();
    row.addEventListener('click', () => { if (picked.has(o.id)) picked.delete(o.id); else picked.add(o.id); paint(); });
    return [o.id, row];
  });
  const none = h('p', { class: 'muted', hidden: true }, 'No match.');
  const input = search ? h('input', { type: 'search', class: 'search', placeholder: 'Search', 'aria-label': `Search ${title.toLowerCase()}`, autocomplete: 'off' }) : null;
  if (input) {
    input.addEventListener('input', () => {
      const q = input.value.trim().toLowerCase();
      allRow.hidden = !!q;
      for (const [, row] of rows) row.hidden = !!q && !row.dataset.find.includes(q);
      none.hidden = rows.some(([, row]) => !row.hidden);
    });
  }
  const paint = () => {
    allRow.classList.toggle('on', picked.size === 0);
    allRow.setAttribute('aria-pressed', String(picked.size === 0));
    for (const [id, row] of rows) { row.classList.toggle('on', picked.has(id)); row.setAttribute('aria-pressed', String(picked.has(id))); }
  };
  allRow.addEventListener('click', () => { picked.clear(); paint(); });
  paint();
  openSheet([
    h('h3', {}, title),
    h('p', { class: 'muted small' }, 'Choose one or more.'),
    input,
    h('div', { class: 'plist' }, allRow, rows.map(([, row]) => row)),
    none,
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Cancel'),
      // in the order of the list, so the value reads the same every time
      h('button', { class: 'btn save', type: 'button', onclick: () => { closeSheet(); onApply(options.map((o) => o.id).filter((id) => picked.has(id))); } }, 'Show')),
  ].filter(Boolean), { over, tall: search });
}

// ---- cases and procedures in lists ------------------------------------------------

// Signed (green), or Not signed yet (grey: waiting is normal, not a warning).
export const signTag = (e) => (e.sign ? h('span', { class: 'tag ok' }, 'Signed') : h('span', { class: 'tag' }, 'Not signed yet'));

// A pop-up that asks before doing something: the title, a line of text, and Cancel on the left and the action on
// the right (as Cancel and Save everywhere). danger: the action in red. cancel: what Cancel does (closes by default).
export function confirmSheet({ title, text, action, onAction, danger = false, cancel = closeSheet, extra = null }) {
  openSheet([
    h('h3', {}, title),
    text ? h('p', {}, text) : null,
    extra,
    h('div', { class: 'row' },
      h('button', { class: 'btn ghost', type: 'button', onclick: cancel }, 'Cancel'),
      h('button', { class: danger ? 'btn danger' : 'btn', type: 'button', onclick: onAction }, action)),
  ]);
}

// One case as a short row on a supervisor's or an administrator's page of one student, like the student's History: the
// procedure, under it the role and the date, then the hospital, tags on the right. Tapping it opens the whole case in
// the same pop-up the student sees (openCase), only to read. The role is worded about the student ("Operated alone").
// box: a tick box on the left (a supervisor's To sign); tapping the box ticks, it does not open the case.
// who: the student's name (or candidate number), first on the grey line of the case pop-up, before the role.
// onUnsign(e, reopen): "Remove signature" in the pop-up of a signed case (an administrator, since 0.20.36); reopen
// opens the case again (Cancel in the question that follows).
export function caseRow(e, { box = null, tags = [], who = null, onUnsign = null } = {}) {
  const open = () => openCase(e, { roleText: roleDoneBy, who, onUnsign: onUnsign ? (x) => onUnsign(x, open) : null });
  return h('li', {
    class: box ? 'entry tap has-box' : 'entry tap', role: 'button', tabindex: '0',
    'aria-label': `Open ${procName(e.procedure)}, ${core.fmtDate(e.performed_on)}`,
    onclick: open,
    onkeydown: (ev) => { if (ev.target === ev.currentTarget && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); open(); } },
  },
    box ? h('label', { class: 'pick', onclick: (ev) => ev.stopPropagation() }, box) : null,
    h('div', { class: 'e-text' },
      h('strong', {}, procName(e.procedure)),
      h('span', { class: 'e-sub' }, `${roleDoneBy(e.role, e.procedure)} · ${core.fmtDate(e.performed_on)}`),
      e.hospital ? h('span', { class: 'e-sub' }, e.hospital) : null), // where it was done, on a line of its own
    h('div', { class: 'e-tags' },
      Object.keys(e.outcome || {}).length ? h('span', { class: 'tag fu' }, 'Follow-up added') : null,
      tags));
}

// A white tile for one procedure (or hospital): the name and a number on top, a bar when there is a target
// (bar: { done, of }), and a grey line under it. The student's Progress, an administrator's Overview.
// The grey line of a tile with "N cases" at its right end, small and grey like the rest (.ptile-sub): Progress, and an
// administrator's procedures and hospitals (since 0.20.27; before that blue on the right, in the middle of the tile).
export const lineWithTotal = (text, total) => h('span', { class: 'ptile-sub' }, h('span', {}, text), h('span', { class: 'ptile-total' }, total));

export function procTile(name, count, sub, bar = null, cls = '') {
  return h('div', { class: cls ? `ptile ${cls}` : 'ptile' },
    h('div', { class: 'prow-top' }, h('strong', {}, name), h('span', { class: 'pcount' }, count)),
    bar ? h('div', { class: 'bar', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': String(bar.of), 'aria-valuenow': String(bar.done), 'aria-label': name },
      h('div', { class: 'fill', style: `width:${Math.min(100, Math.round((bar.done / bar.of) * 100))}%` })) : null,
    h('div', { class: 'proc-count' }, sub));
}

// ---- over time: the charts (since 0.20.0) ----------------------------------------------------------
// A candidate (administrator and supervisor), a hospital and a batch (administrator): one bar per month, a part in its
// own colour per role (since 0.20.33; before, dark for performed and light for observed or assisted): independent at the
// bottom and darkest, then supervised, assisted, and observed on top and lightest; for a candidate with targets, a
// line of how much of the targets was reached. "Period" chooses the last 12 months or a year. Plain HTML with a little
// SVG (no library, no build step), so the text stays its normal size on every screen. Colours: --role-* in style.css,
// one hue from light to dark, checked with the dataviz validator (monotone, visible steps, the lightest 2.3:1 on white).
// [role id, its name on the graph], from the bottom of a bar up; the legend lists them in this order.
const CHART_ROLES = [['independent', 'Independent'], ['supervised', 'Supervised'], ['assisting', 'Assisted'], ['observing', 'Observed']];
// "1 independent, 3 supervised, 1 observed": the roles a month has, in the order of the bars
const splitRoles = (v) => CHART_ROLES.filter(([r]) => v[r]).map(([r, name]) => `${v[r]} ${name.toLowerCase()}`).join(', ');
const MONTH_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (m) => `${MONTH_LONG[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
const periodName = (p) => (p === 'last12' ? 'Last 12 months' : p);
const pct = (x) => `${Math.round(x * 100)}%`;
// "62% of targets": in the grey line of a candidate's row (a supervisor's My candidates, an administrator's Overview)
export const ofTargets = (share) => `${pct(share)} of targets`;

// Round steps for the left axis, at most 4 between 0 and the top (never less than 4, so one case is not a full bar).
function axisTicks(max) {
  const m = Math.max(4, max);
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].find((s) => Math.ceil(m / s) <= 4) || Math.ceil(m / 4);
  return Array.from({ length: Math.ceil(m / step) + 1 }, (_, i) => i * step);
}

// The frame both charts share: the grid lines with their numbers on the left, a column per month (a button, so a tap,
// the mouse or the keyboard shows that month in a small box above it), and the months under it. content(i): what is
// drawn in column i; marks: anything drawn over the columns (the line).
function chartFrame({ months, ticks, fmt = String, label, content = () => null, tipAt, marks = null }) {
  const top = ticks[ticks.length - 1];
  const tip = h('div', { class: 'chart-tip', hidden: true });
  const show = (i) => {
    tip.textContent = label(i);
    tip.hidden = false;
    tip.style.left = `${((i + 0.5) / months.length) * 100}%`;
    tip.style.bottom = `calc(${Math.min(100, (tipAt(i) / top) * 100)}% + 10px)`;
    tip.className = `chart-tip${i < 2 ? ' start' : i > months.length - 3 ? ' end' : ''}`; // not cut off at the edges
  };
  const hide = () => { tip.hidden = true; };
  // A mouse shows the box while it is over a column; the keyboard while a column has the focus. A finger (or pen)
  // taps it on and, tapping the same column again, off (since 0.20.40; before, it stayed until the page was left);
  // tapping another column moves it there. via: how the column being pressed was reached (null: the keyboard).
  let via = null;
  const cols = months.map((m, i) => h('button', {
    class: 'chart-col', type: 'button', 'aria-label': label(i),
    onpointerdown: (ev) => { via = ev.pointerType || 'mouse'; },
    onpointerenter: (ev) => { if (ev.pointerType === 'mouse') show(i); },
    onpointerleave: (ev) => { if (ev.pointerType === 'mouse') hide(); },
    onfocus: () => { if (!via) show(i); },
    onblur: () => { via = null; hide(); },
    onclick: () => {
      const finger = via && via !== 'mouse';
      via = null;
      if (finger && !tip.hidden && tip.textContent === label(i)) hide();
      else show(i);
    },
  }, content(i)));
  return h('div', { class: 'chart' },
    h('div', { class: 'chart-plot' },
      ticks.map((t) => h('div', { class: 'chart-grid', style: `bottom:${(t / top) * 100}%` }, h('span', {}, fmt(t)))),
      h('div', { class: 'chart-cols' }, cols),
      marks, tip),
    h('div', { class: 'chart-x', 'aria-hidden': 'true' }, months.map((m, i) => h('span', {},
      h('span', { class: 'mo-long' }, MONTH_SHORT[Number(m.slice(5)) - 1]), h('span', { class: 'mo-short' }, MONTH_SHORT[Number(m.slice(5)) - 1][0]),
      // the year under the first month and under every January
      i === 0 || m.endsWith('-01') ? h('span', { class: 'chart-yr' }, m.slice(0, 4)) : null))));
}

function barChart(months, vals) {
  const ticks = axisTicks(Math.max(0, ...vals.map((v) => v.total)));
  const top = ticks[ticks.length - 1];
  return chartFrame({
    months, ticks,
    label: (i) => [`${monthName(months[i])}: ${cases(vals[i].total)}`, splitRoles(vals[i])].filter(Boolean).join(', '),
    tipAt: (i) => vals[i].total,
    // a part per role that has cases, observed on top and independent at the bottom, a 2 px gap between them
    content: (i) => (vals[i].total ? h('span', { class: 'chart-bar', style: `height:${(vals[i].total / top) * 100}%` },
      [...CHART_ROLES].reverse().map(([r]) => (vals[i][r] ? h('span', { class: `seg seg-${r}`, style: `flex-grow:${vals[i][r]}` }) : null))) : null),
  });
}

function lineChart(months, shares, label = (i) => (shares[i] === null ? `${monthName(months[i])}: not yet` : `${monthName(months[i])}: ${pct(shares[i])} of the targets`)) {
  const known = shares.map((s, i) => [s, i]).filter(([s]) => s !== null);
  const x = (i) => ((i + 0.5) / months.length) * 100;
  const last = known[known.length - 1];
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('class', 'chart-line');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('preserveAspectRatio', 'none');
  svg.setAttribute('aria-hidden', 'true');
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'polyline');
  line.setAttribute('points', known.map(([s, i]) => `${x(i)},${100 - s * 100}`).join(' '));
  svg.append(line);
  return chartFrame({
    months, ticks: [0, 0.5, 1], fmt: pct,
    label,
    tipAt: (i) => shares[i] || 0,
    marks: [svg,
      ...known.map(([s, i]) => h('span', { class: 'chart-dot', style: `left:${x(i)}%;bottom:${s * 100}%` })),
      // the value at the end of the line, the only number written on the chart
      last ? h('span', { class: `chart-end${last[1] > months.length - 3 ? ' end' : ''}`, style: `left:${x(last[1])}%;bottom:${last[0] * 100}%` }, pct(last[0])) : null],
  });
}

// The candidate's own graph, at the top of Progress (since 0.20.5): how much of the targets is reached, month by month
// over the last 12 months. Only cases that count towards a target (performed, each procedure up to its target), so the
// line only goes up: a quiet month makes it flat, never lower. Above it the share in big, "N of M target cases" and,
// when there is any, "+N this month". No choices: one number and one line. null without targets.
// title and note: the candidate's own words by default; a supervisor's page of a candidate says "the targets"
// (since 0.20.13).
export function progressChart(entries, targets, { title = 'Towards your targets', note = 'Only supervised or independent cases count towards your targets' } = {}) {
  const months = core.chartMonths('last12');
  const t = core.targetCount(entries, targets, months);
  if (!t) return null;
  const now = t.done[t.done.length - 1];
  const gained = now - t.done[t.done.length - 2];
  const shares = t.done.map((n) => (n === null ? null : n / t.goal));
  // the rule under the heading, where they look (cardHead)
  return headedCard({ title, note },
    h('div', { class: 'goal-top' },
      h('strong', { class: 'goal-pct' }, pct(now / t.goal)),
      h('div', { class: 'goal-text' },
        h('span', { class: 'goal-count' }, `${now} of ${t.goal} target cases done`),
        gained > 0 ? h('span', { class: 'goal-gain' }, `+${gained} this month`) : null)),
    lineChart(months, shares, (i) => `${monthName(months[i])}: ${t.done[i]} of ${t.goal} (${pct(shares[i])})`));
}

// What a graph counts, chosen with the filter buttons above it, kept per graph (key) while the app is open, so a new
// sync does not reset it: the period ('last12' or a year), the procedures and the role (core.caseFilter).
const graphChoice = new Map();
// The roles to choose on a graph: supervised and independent apart (since 0.20.26; "Performed" for both before).
const ROLE_CHOICES = [['all', 'All roles'], ['independent', 'Independent'], ['supervised', 'Supervised'], ['assisting', 'Assisted'], ['observing', 'Observed']];
const procChoiceName = (p) => ({ all: 'All procedures', surgery: 'Surgeries', delivery: 'Deliveries' }[p] || (findHeading(p) ? findHeading(p).name : procName(p)));

// rows: cases (entries) or rows of the administrator's table ({ procedure, role, month, n }; core.byMonth takes both).
// targets: { procedure: number } for one candidate, or null: then a line of how much of them is reached, when all
// procedures are counted. before: the page's own choices that come first ({ label, value, open }: the administrator's
// Graphs page, Show and which one). Every choice is a row of one white card "What to show", like the rows under More:
// the label small and grey, the whole value under it (nothing cut off), "Change" on the right; it scopes every chart
// under it. A choice that is not what the page starts with (changed: true) has its "Change" filled blue, and then a
// "Reset" at the top right of the card goes back to how the page started (since 0.20.33). onReset: the page puts its own
// choices back (the administrator's Show) and draws itself again; without it only this part is drawn again.
export function overTime({ key, rows, targets = null, before = [], onReset = null }) {
  const wrap = h('div', { class: 'over-time' });
  const draw = () => {
    const c = { period: 'last12', procs: [], role: [], ...(graphChoice.get(key) || {}) };
    // the roles and the procedures chosen, each a list; empty: all (several roles at once since 0.20.31, several
    // procedures since 0.20.32)
    const asList = (x) => (Array.isArray(x) ? x : x === 'all' ? [] : [x]);
    const roles = asList(c.role);
    const procs = asList(c.procs);
    const set = (change) => { graphChoice.set(key, { ...c, ...change }); draw(); };
    const over = () => !!wrap.closest('#overlay'); // in a pop-up: the choices open on top of it
    const all = core.byMonth(rows);
    const periods = core.chartPeriods(all);
    const period = periods.includes(c.period) ? c.period : 'last12';
    const months = core.chartMonths(period);
    const shown = rows.filter(core.caseFilter(procs, roles));
    const counts = core.byMonth(shown);
    const vals = months.map((m) => counts[m] || { total: 0, performed: 0, observing: 0, assisting: 0, supervised: 0, independent: 0 });
    const casesIn = (list) => list.reduce((n, e) => n + (Number.isInteger(e.n) ? e.n : 1), 0);
    const inPeriod = (p) => core.chartMonths(p).reduce((n, m) => n + ((counts[m] && counts[m].total) || 0), 0);

    // the procedures to choose: all, surgeries, deliveries, then every heading and procedure that has a case here,
    // the most first
    const byRole = rows.filter(core.caseFilter('all', roles));
    const used = new Map();
    for (const e of byRole) used.set(e.procedure, (used.get(e.procedure) || 0) + (Number.isInteger(e.n) ? e.n : 1));
    const headings = PROCEDURE_HEADINGS.map((x) => [x.id, x.ids.reduce((n, id) => n + (used.get(id) || 0), 0)]).filter(([, n]) => n);
    const procOptions = [['surgery', casesIn(byRole.filter(core.caseFilter('surgery')))], ['delivery', casesIn(byRole.filter(core.caseFilter('delivery')))],
      ...[...headings, ...used].sort((a, b) => b[1] - a[1] || procChoiceName(a[0]).localeCompare(procChoiceName(b[0])))];
    const byProcs = rows.filter(core.caseFilter(procs, 'all'));

    const reset = () => { graphChoice.delete(key); if (onReset) onReset(); else draw(); };
    const choices = [
      ...before.filter(Boolean),
      // several procedures can be chosen together (since 0.20.32): "Appendicectomy, Caesarean section"
      { label: 'Procedures', changed: procs.length > 0, value: procs.length ? procs.map(procChoiceName).join(', ') : 'All procedures', open: () => openMultiSheet('Procedures',
        procOptions.map(([p, n]) => ({ id: p, label: procChoiceName(p), n, on: procs.includes(p) })),
        { allLabel: 'All procedures', allN: casesIn(byRole), over: over(), onApply: (ids) => set({ procs: ids }) }) },
      // several roles can be chosen together (since 0.20.31): "Independent, Supervised"
      { label: 'Role', changed: roles.length > 0, value: roles.length ? ROLE_CHOICES.filter(([r]) => roles.includes(r)).map(([, label]) => label).join(', ') : 'All roles', open: () => openMultiSheet('Role',
        ROLE_CHOICES.filter(([r]) => r !== 'all').map(([r, label]) => ({ id: r, label, n: casesIn(byProcs.filter(core.caseFilter('all', r))), on: roles.includes(r) })),
        { allLabel: 'All roles', allN: casesIn(byProcs), over: over(), onApply: (ids) => set({ role: ids }) }) },
      { label: 'Period', changed: period !== 'last12', value: periodName(period), open: () => openFilterSheet('Period',
        periods.map((p) => ({ label: periodName(p), n: inPeriod(p), on: p === period, pick: () => set({ period: p }) })), { over: over() }) },
    ];
    const anyChanged = choices.some((x) => x.changed);
    const setup = (list) => h('div', { class: 'card graph-setup' },
      h('div', { class: 'graph-setup-head' }, h('h3', { class: 'card-head' }, 'What to show'),
        anyChanged ? h('button', { class: 'change reset', type: 'button', onclick: reset }, 'Reset') : null),
      h('div', { class: 'facts plain' }, list.map((x) => fact(x.label, x.value,
        h('button', { class: x.changed ? 'change changed' : 'change', type: 'button', 'aria-label': `Change ${x.label.toLowerCase()}`, onclick: x.open }, 'Change')))));
    if (!rows.length) { wrap.replaceChildren(setup(before.filter(Boolean)), h('p', { class: 'muted' }, 'Nothing has been logged yet.')); return; }

    // the line of the targets: one candidate's, and only when every procedure is counted (a target is about all of them)
    // also with exactly supervised and independent chosen: those are the cases that count towards a target
    const countsTowards = !roles.length || (roles.length === 2 && roles.includes('supervised') && roles.includes('independent'));
    const shares = targets && !procs.length && countsTowards ? core.targetShare(rows, targets, months) : null;
    // the plain line under the bars: the last 3 months, or the whole year
    const span = period === 'last12' ? vals.slice(-3) : vals;
    const sum = (k) => span.reduce((n, v) => n + v[k], 0);
    const lastShare = shares && shares.filter((x) => x !== null).pop();
    // .filter(Boolean): no target line is null, and replaceChildren would write null out as the text "null"
    wrap.replaceChildren(...[
      setup(choices),
      headedCard('Cases per month',
        // a key per role, darkest first (two until 0.20.32: "Independent or supervised", "Observed or assisted")
        h('div', { class: 'chart-legend' }, CHART_ROLES.map(([r, name]) => h('span', {}, h('i', { class: `key key-${r}` }), name))),
        barChart(months, vals),
        // every role it has, like a month's numbers on a bar (since 0.20.33; before, only supervised and independent)
        h('p', { class: 'chart-sum' }, [`${period === 'last12' ? 'Last 3 months' : period}: ${cases(sum('total'))}`, splitRoles(Object.fromEntries(CHART_ROLES.map(([r]) => [r, sum(r)])))].filter(Boolean).join(', '))),
      shares ? headedCard({ title: 'Towards the targets', note: 'Each procedure counts up to its target' },
        lineChart(months, shares),
        h('p', { class: 'chart-sum' }, lastShare === undefined ? 'Not started yet.' : `${pct(lastShare)} of the targets reached${period === 'last12' ? '' : ` by the end of ${period}`}.`)) : null,
    ].filter(Boolean));
  };
  draw();
  return wrap;
}

// Procedure ids in the order the supervisor sees them (TARGET_PROCEDURES); an id not in that list comes last.
const targetOrder = (ids) => {
  const pos = new Map(TARGET_PROCEDURES.map((p, i) => [p.id, i]));
  return [...ids].sort((a, b) => (pos.get(a) ?? 1e9) - (pos.get(b) ?? 1e9));
};

// A part of a page: one white card with its heading at the top, inside it, in the main colour (.card-head). Every
// part's heading in the app looks like this (since 0.17.4), like "Your role" and "Mother" in the new case pop-up: New
// case (Operations, Deliveries), Progress, Manage students, an administrator's lists, Files. The rows (a .list,
// .prows.group or .proc-list) fill the card from edge to edge under it, with a thin line between them. The weeks in
// History are not parts but dividers of one list: they keep their small grey heading above the card (.day-head).
// title can be { title, note }: a short grey note under the heading, on the left ("Set by CapaCare or your
// supervisor" on Progress).
export function headedCard(title, ...body) {
  const head = typeof title === 'object' && title ? cardHead(title.title, title.note) : cardHead(title);
  return h('section', { class: 'card headed' }, head, body);
}

// The tags on the right of a candidate's row (a supervisor's My candidates, an administrator's Overview; since
// 0.20.14), from left to right: "No new cases in the last 7 months" (when the last case was logged more than 6 months
// ago, with how many whole months) and, for a supervisor (signing: true), "3 to sign" or "All signed" (an administrator
// does not sign: no such tag since 0.20.15). disabled: only "Disabled". How much of the targets is reached ("62% of
// targets") was a light blue tag here from 0.20.14 to 0.20.32; since 0.20.33 it is in the row's grey line (ofTargets).
export function candidateTags({ lastLogged = null, toSign = 0, entries = 0, disabled = false, signing = true }) {
  const tags = disabled ? [h('span', { class: 'tag' }, 'Disabled')] : [
    // first, so it is the leftmost (since 0.20.16)
    // how many whole months since the last case was logged (since 0.20.18; before that "No case in 6 months")
    core.quietSince(lastLogged) ? h('span', { class: 'tag warn' }, `No new cases in the last ${core.monthsSince(lastLogged)} months`) : null,
    !signing ? null : toSign > 0 ? h('span', { class: 'tag warn' }, `${toSign} to sign`) : entries ? h('span', { class: 'tag ok' }, 'All signed') : null,
  ].filter(Boolean);
  return tags.length ? h('span', { class: 's-tags' }, tags) : null;
}

// Candidates by batch (those who began in the same month: core.byBatch), a white card each with "Batch 1997-03" and
// "Began March 1997" under it, the newest batch first; the candidate numbers made another way last, under "No batch".
// list: the candidates to show (already narrowed by a search); row(c): one row (an <li>). An administrator's Overview
// and a supervisor's My candidates (since 0.20.12). An empty array when the list is empty.
export function batchCards(list, row) {
  return core.byBatch(list).map((g) => headedCard(
    g.batch ? { title: `Batch ${g.batch.id}`, note: `Began ${MONTH_LONG[g.batch.month - 1]} ${g.batch.year}` } : { title: 'No batch', note: 'Not year-month and a letter' },
    h('ul', { class: 'list' }, g.list.map(row))));
}

// The heading of a card (.card-head), with an optional short grey note under it, on the left (since 0.20.11; no full
// stop: "Set by CapaCare or your supervisor", "These supervisors can see your cases and sign them").
export function cardHead(title, note = null) {
  return note
    ? h('div', { class: 'card-head-row' }, h('h3', { class: 'card-head' }, title), h('span', { class: 'muted small card-head-note' }, note))
    : h('h3', { class: 'card-head' }, title);
}

// One student's procedures, as on the student's Progress: "Procedures with a target" (a row each: performed out of
// the target, a bar, observed and assisted), then "Procedures without a target" that have at least one case, the most
// cases first. Each heading's rows are one white card (.prows.group). note: the line under the first heading; none:
// when there are no targets. standard: the standard targets for every student ({ procedure: number }, set by an
// administrator), which core.targets combines with what a supervisor changed. compare (a supervisor's and an
// administrator's page of a student): where the student's target differs from the standard, "Standard: N" (or
// "Standard: none") at the end of the grey line, so what is different for this student is easy to see.
// Every role on the grey line of a procedure (since 0.20.4): observed, assisted, supervised and independent (the
// last two together are "performed", the number that counts towards a target).
const everyRole = (p) => `Observed ${p.observing} · Assisted ${p.assisting} · Supervised ${p.supervised} · Independent ${p.independent}`;

export function procedureProgress(entries, events, { note, none, standard = {}, compare = false }) {
  const std = standard || {};
  const prog = core.progress(entries);
  const targets = core.targets(events, std);
  const withTarget = Object.keys(targets);
  const others = Object.entries(prog).filter(([id, p]) => !(id in targets) && p.total > 0)
    .sort((a, b) => b[1].total - a[1].total || procName(a[0]).localeCompare(procName(b[0])));
  const differs = (id) => compare && Object.keys(std).length > 0 && (targets[id] || 0) !== (std[id] || 0);
  const stdNote = (id) => (differs(id) ? [' · ', h('span', { class: 'std-diff' }, `Standard: ${std[id] || 'none'}`)] : null);
  const targetTile = (id) => {
    const p = prog[id] || { performed: 0, assisting: 0, observing: 0, supervised: 0, independent: 0 };
    // every role on one line, like the procedures without a target (0.20.6 to 0.20.9: "Counts" and "Doesn't count" on
    // two lines; the rule is now beside the heading of the graph)
    // under the bar: the roles on the left, how many cases in all on the right (since 0.20.24)
    return procTile(procName(id), `${p.performed} / ${targets[id]}`,
      lineWithTotal([everyRole(p), stdNote(id)], cases(p.total || 0)),
      { done: p.performed, of: targets[id] });
  };
  return [
    withTarget.length // "Set by your supervisor" on the right of the heading; "No targets yet" under it, as the card's content
      ? headedCard({ title: 'Procedures with a target', note }, h('div', { class: 'prows group' }, targetOrder(withTarget).map(targetTile)))
      : headedCard('Procedures with a target', h('p', { class: 'muted small prog-note' }, none)),
    others.length
      ? headedCard('Procedures without a target',
        // like a procedure with a target, without the bar: the roles and, on the right of the same line, "3 cases" (since 0.20.25)
        h('div', { class: 'prows group' }, others.map(([id, p]) => procTile(procName(id), '',
          lineWithTotal([everyRole(p), stdNote(id)], cases(p.total))))))
      : null,
  ];
}

// The pop-up to set targets: every procedure that can get one (TARGET_PROCEDURES, those on the New case tab first), a
// search, and a number field each, the targets now in force filled in (current); empty or 0 is no target. A
// supervisor uses it for one student, with the standard for every student (standard): where a number differs from
// it, "Standard: N" stands beside the field, updated while typing, so typing the standard number again goes back to
// the standard. An administrator uses it for the standard itself (no standard). Save calls onSave with only what
// changed ({ procedure: number }); with nothing changed Save just closes.
export function openTargetsSheet({ title, sub = null, intro, current, standard = null, onSave }) {
  const form = targetsForm({ current, standard });
  const save = () => {
    const changes = form.check();
    if (!changes) return;
    closeSheet(); // also with nothing changed: Save then just closes
    if (Object.keys(changes).length) onSave(changes);
  };
  openSheet([
    h('h3', {}, title),
    sub ? h('p', { class: 'case-sub targets-name' }, sub) : null,
    h('p', { class: 'muted' }, intro),
    form.search,
    form.list,
    form.err,
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Cancel'),
      h('button', { class: 'btn save', type: 'button', onclick: save }, 'Save')),
  ]);
}

// The targets to fill in: a search, a row per procedure with a number, and a line for a mistake. The supervisor's
// pop-up (openTargetsSheet) and the administrator's Standard targets page (since 0.20.33) use the same one.
// kept: { values: { id: typed text }, query } to keep what was typed when the page is drawn again (the administrator's
// page is drawn again on a fresh answer from the server); a pop-up needs none. check() returns { id: number } of what
// changed from current, or null after showing what is wrong.
export function targetsForm({ current, standard = null, kept = null }) {
  const err = h('p', { class: 'error', role: 'alert' }, '');
  const fields = new Map();
  const std = standard && Object.keys(standard).length ? standard : null;
  const rows = TARGET_PROCEDURES.map((p) => {
    const typed = kept && Object.hasOwn(kept.values, p.id) ? kept.values[p.id] : null;
    const input = h('input', {
      type: 'number', inputmode: 'numeric', min: '0', max: String(MAX_TARGET), step: '1', class: 'num', id: `t-${p.id}`,
      value: typed ?? (current[p.id] ? String(current[p.id]) : ''), placeholder: '–',
    });
    if (kept) input.addEventListener('input', () => { kept.values[p.id] = input.value; });
    fields.set(p.id, input);
    let note = null;
    if (std) {
      note = h('span', { class: 'muted small std-note' });
      const show = () => {
        const v = input.value.trim();
        note.textContent = (v === '' ? 0 : Number(v)) === (std[p.id] || 0) ? '' : `Standard: ${std[p.id] || 'none'}`;
      };
      input.addEventListener('input', show);
      show();
    }
    return h('div', { class: 'trow', 'data-name': p.name.toLowerCase() }, h('label', { for: `t-${p.id}` }, p.name), note, input);
  });
  const search = h('input', { type: 'text', class: 'search', placeholder: 'Find a procedure', 'aria-label': 'Find a procedure', autocomplete: 'off', value: kept ? kept.query : '' });
  const narrow = () => {
    const q = search.value.trim().toLowerCase();
    if (kept) kept.query = search.value;
    for (const r of rows) r.hidden = !!q && !r.dataset.name.includes(q);
  };
  search.addEventListener('input', narrow);
  narrow();
  const check = () => {
    const changes = {};
    for (const [id, input] of fields) {
      const v = input.value.trim();
      const n = v === '' ? 0 : Number(v);
      if (!Number.isInteger(n) || n < 0 || n > MAX_TARGET) {
        err.textContent = `Type a whole number from 0 to ${MAX_TARGET}, or leave it empty.`;
        search.value = ''; narrow();
        input.focus();
        return null;
      }
      if (n !== (current[id] || 0)) changes[id] = n;
    }
    err.textContent = '';
    return changes;
  };
  return { search, list: h('div', { class: 'tlist' }, rows), err, check };
}

// ---- a case in a pop-up --------------------------------------------------------

// A case in a pop-up (a student's History, a supervisor's student page), kept quiet on purpose. At the top what
// matters most: the procedure, the date and hospital, and the role with Signed / Not signed (like the row in the list). Under it two plain tabs: "Details"
// (the answers of the form) and "Follow-up". The answers are in grey cards, a row per answered question (the
// question on the left, the answer on the right); a card only has a heading when the tab has several (Mother, Baby,
// Operation ...). Changing a case is not possible (the log only grows). With onDelete an unsigned entry can be deleted
// with a red "Delete this case" on the line of the tabs, on the right; with onFollowUp a follow-up can be added on the Follow-up tab next to
// Close. A supervisor gets neither: they only read.
// roleText: how the role is worded (roleDone for the student; a supervisor passes roleDoneBy).
// tab: the tab to open on ('details', or 'followup' when coming back from the follow-up form).
// who: for a supervisor or administrator, whose case it is (the student's name), first on the grey line, before the role.
export function openCase(e, { onDelete = null, onFollowUp = null, onUnsign = null, roleText = roleDone, tab: firstTab = 'details', who = null } = {}) {
  const row = (label, value) => h('div', { class: 'case-row' }, h('span', {}, label), h('span', {}, value));
  // A heading that only repeats the tab's name ("Details", "Follow-up") is left out.
  const part = (title, rows) => (rows.length
    ? h('section', { class: 'case-part' }, title === 'Details' || title === 'Follow-up' ? null : h('h4', {}, title), rows)
    : null);
  // The answers in the parts of the form; an answer to a question no longer asked comes last, under "Other".
  const parts = (fields, list, answers, fallbackTitle, extra = {}) => {
    const has = (id) => answers && answers[id] != null;
    const asked = new Set(list.flatMap((p) => p.ids));
    const rest = Object.keys(fields).filter((id) => has(id) && !asked.has(id));
    return [...list, ...(rest.length ? [{ title: 'Other', ids: rest }] : [])].map((p) => part(p.title || fallbackTitle, [
      ...p.ids.filter(has).map((id) => row((p.ask && p.ask[id]) || fields[id].ask || fields[id].label, answerLabel(fields, id, answers[id]))),
      ...(extra[p.title] && p.ids.some(has) ? [extra[p.title]] : []),
    ]));
  };
  const apgar = surgicalApgar(e.details);
  const late = e.performed_on !== e.entered_on;
  const hasOutcome = Object.keys(e.outcome || {}).length > 0;
  const details = parts(DETAIL_FIELDS, detailFieldsFor(e.procedure), e.details, 'Details',
    apgar == null ? {} : { 'Surgical Apgar': row('Score', `${apgar} of 10`) }).filter(Boolean);
  const followUp = parts(FOLLOWUP_FIELDS, followupFieldsFor(e.procedure, e.details), e.outcome, 'Follow-up').filter(Boolean);
  // A follow-up can be added at any time, so the tab says when it was last changed ("Added 5 Nov" when it has not
  // been changed since), and "View history", small and quiet, folds open the log of changes under it, newest first.
  let refit = () => {}; // set once the pop-up is open (keepFitting): puts it back in its place after a size change
  const fuLog = followUpLog(e.followups);
  const last = fuLog[fuLog.length - 1];
  const history = fuLog.length > 1 ? followUpHistory(fuLog) : null;
  const histBtn = history ? h('button', {
    class: 'link fu-hist-btn', type: 'button', 'aria-expanded': 'false',
    onclick: () => {
      history.hidden = !history.hidden;
      histBtn.setAttribute('aria-expanded', String(!history.hidden));
      histBtn.textContent = history.hidden ? 'View history' : 'Hide history';
      refit(); // grows or shrinks around its home (keepFitting)
      if (!history.hidden) history.scrollIntoView?.({ block: 'nearest' }); // the log in view, under the answers
    },
  }, 'View history') : null;
  const updated = last ? h('p', { class: 'muted small fu-updated' },
    h('span', {}, `${fuLog.length > 1 ? 'Last updated' : 'Added'} ${core.fmtDate(last.on || String(last.ts).slice(0, 10))}`), histBtn) : null;

  const caseTab = h('div', { class: 'case-tab', id: 'case-tab-details', role: 'tabpanel' },
    details.length ? details : h('p', { class: 'muted case-note' }, 'No details were filled in.'));
  const followTab = h('div', { class: 'case-tab', id: 'case-tab-followup', role: 'tabpanel', hidden: true },
    followUp.length ? followUp : h('p', { class: 'muted case-note' }, 'No follow-up yet.'),
    updated, history);
  // Add or update the follow-up: only on the Follow-up tab, next to Close (bigger, like Save elsewhere). Any time.
  const followBtn = onFollowUp
    ? h('button', { class: 'btn save', type: 'button', hidden: true, onclick: () => onFollowUp(e) }, hasOutcome ? 'Update follow-up' : 'Add follow-up')
    : null;
  const tab = (id, label) => h('button', {
    class: 'ctab', type: 'button', role: 'tab', 'data-tab': id, 'aria-controls': `case-tab-${id}`, onclick: () => show(id),
  }, tabWord(label));
  const tabs = h('div', { class: 'ctabs', role: 'tablist', 'aria-label': 'Details or follow-up' }, tab('details', 'Details'), tab('followup', 'Follow-up'));
  // Delete: a quiet red link at the bottom of the case, under both tabs as it is about the whole case, like "Delete
  // account and data for good" in an account. Only an unsigned case, and only for the student (onDelete). It asks first.
  const del = e.sign || !onDelete ? null : h('div', { class: 'case-del-row' }, h('button', {
    class: 'link danger case-del', type: 'button', onclick: () => onDelete(e),
  }, 'Delete this case'));
  // Remove signature: the same quiet red link, only on a signed case, only for an administrator (onUnsign, since
  // 0.20.36). It asks first.
  const unsign = e.sign && onUnsign ? h('div', { class: 'case-del-row' }, h('button', {
    class: 'link danger case-del case-unsign', type: 'button', onclick: () => onUnsign(e),
  }, 'Remove signature')) : null;
  const show = (id) => {
    const from = lineAt(tabs.querySelector('.ctab.on')); // the blue line slides from there, like on the other tabs
    for (const b of tabs.querySelectorAll('.ctab')) {
      b.classList.toggle('on', b.dataset.tab === id);
      b.setAttribute('aria-selected', String(b.dataset.tab === id));
    }
    caseTab.hidden = id !== 'details';
    followTab.hidden = id !== 'followup';
    if (followBtn) followBtn.hidden = id !== 'followup';
    if (caseTab.parentNode) caseTab.parentNode.scrollTop = 0; // the other tab starts at its top
    refit(); // back to its home in the middle when it fits (keepFitting)
    if (from) slideLine(tabs, from, tabs.querySelector('.ctab.on'));
  };
  show(firstTab === 'followup' ? 'followup' : 'details');

  const signedBy = e.sign
    ? `Signed by ${e.sign.supervisor_name || e.sign.supervisor}${e.sign.ts ? ` on ${core.fmtDate(String(e.sign.ts).slice(0, 10))}` : ''}`
    : null;
  openSheet([
    h('div', { class: 'sheet-head' }, // stays at the top while the case scrolls
      // like the row in the list: the procedure, under it in grey your role, the date (and hospital), and the tags on
      // the right (Follow-up, Signed or Not signed); who signed it and when in a grey line under it
      h('div', { class: 'case-top' },
        h('div', { class: 'case-top-text' },
          h('h3', { class: 'case-title' }, procName(e.procedure)),
          h('p', { class: 'case-sub' }, [
            who,
            roleText(e.role, e.procedure),
            late ? `${core.fmtDate(e.performed_on)} (logged ${core.fmtDate(e.entered_on)})` : core.fmtDate(e.performed_on),
          ].filter(Boolean).join(' · ')),
          e.hospital ? h('p', { class: 'case-sub case-hosp' }, e.hospital) : null), // the hospital on a line of its own, like in the rows
        h('div', { class: 'e-tags' },
          hasOutcome ? h('span', { class: 'tag fu' }, 'Follow-up added') : null,
          signTag(e))),
      signedBy ? h('p', { class: 'case-sub case-signed' }, signedBy) : null,
      h('div', { class: 'case-tabbar' }, tabs)),
    caseTab,
    followTab,
    del,
    unsign,
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn ghost', type: 'button', onclick: closeSheet }, 'Close'),
      followBtn),
  ], { cls: 'on-bg' }); // a pop-up to read: grey like the pages, the answers in white cards
  refit = keepFitting(caseTab.closest('.sheet'));
}

// The log of a case's follow-ups (followUpLog in config.js), newest first: a white card per change with the day and
// time it was saved ("Changed 12 Nov 14:05", the first one "Added"), a row per answer it changed, the earlier answer
// first ("Alive → Died"). Hidden until "View history" is tapped.
function followUpHistory(log) {
  const said = (id, v) => (v == null ? '' : answerLabel(FOLLOWUP_FIELDS, id, v));
  return h('div', { class: 'fu-history', hidden: true },
    [...log].reverse().map((l) => h('section', { class: 'case-part' },
      h('h4', {}, `${l.first ? 'Added' : 'Changed'} ${fmtDateTime(l.ts)}`),
      l.changes.map((c) => h('div', { class: 'case-row' },
        h('span', {}, FOLLOWUP_FIELDS[c.id] ? FOLLOWUP_FIELDS[c.id].label : c.id),
        h('span', {}, c.from == null ? said(c.id, c.to) : `${said(c.id, c.from)} → ${said(c.id, c.to)}`))))));
}

// Where the case pop-up sits when its size changes (another tab, "View history" opening or closing, the tablet turned).
// It has a home: where it opened, in the middle of the screen for the height it opened with. It always goes back
// there when it fits, so after "View history" and "Hide history" it is exactly where it was. Its top edge stays at
// home while it grows or shrinks, so the heading and the tabs do not jump; only when it would run off the bottom does
// it move up, just enough to stay whole on the screen (16 px from the edge, like #overlay), and back down when it
// shrinks again. A ResizeObserver on the pop-up and the overlay (the size of the screen) runs this before the screen is
// drawn, so it is never seen off the screen; it stops when the pop-up is closed. Returns the function, so a change
// can also refit at once (and browsers without ResizeObserver still refit on a tab or "View history").
function keepFitting(sheet) {
  if (!sheet) return () => {};
  const opened = sheet.offsetHeight; // its height when it opened: home is the middle for that height
  const fit = () => {
    if (!sheet.isConnected) return;
    const h = sheet.offsetHeight;
    const home = Math.max(16, (window.innerHeight - opened) / 2);
    const t = Math.max(16, Math.min(home, window.innerHeight - 16 - h));
    sheet.style.alignSelf = 'flex-start';
    sheet.style.marginTop = `${Math.round(t - 16)}px`;
  };
  fit();
  if (typeof ResizeObserver === 'function') {
    const watch = new ResizeObserver(() => { if (sheet.isConnected) fit(); else watch.disconnect(); });
    watch.observe(sheet);
    watch.observe(overlay);
  }
  return fit;
}
