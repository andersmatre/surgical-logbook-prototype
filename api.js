// api.js — talks to the logbook server. Every failure becomes an ApiError with a message
// that can be shown to the student as is.

import { API_BASE } from './config.js';

// For testing the hosted app against a server on your own computer: open the app once with
// ?api=http://localhost:8080 and the address is remembered ("?api=" with nothing clears it).
// Only localhost addresses are accepted, so a link can never send someone's password to another server.
const OVERRIDE_KEY = 'logbook.api';
const LOCAL = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/;

export function applyApiParam(search) {
  try {
    const p = new URLSearchParams(search);
    if (!p.has('api')) return;
    const v = p.get('api').trim().replace(/\/$/, '');
    if (!v) localStorage.removeItem(OVERRIDE_KEY);
    else if (LOCAL.test(v)) localStorage.setItem(OVERRIDE_KEY, v);
  } catch { /* storage blocked: the override simply does not apply */ }
}

export function apiOverride() {
  try {
    const v = localStorage.getItem(OVERRIDE_KEY);
    return v && LOCAL.test(v) ? v : null;
  } catch { return null; }
}

const base = () => String(globalThis.LOGBOOK_API_BASE ?? apiOverride() ?? API_BASE).replace(/\/$/, '');
export const serverLabel = () => base() || globalThis.location?.origin || '';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status; // 0 = could not reach the server
    this.code = code;
  }
}

async function call(path, { body, token } = {}) {
  let res;
  try {
    res = await fetch(base() + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body || {}),
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(25000) : undefined, // slow links
    });
  } catch {
    throw new ApiError(0, 'network', 'Could not reach the server. Check the internet connection and try again.');
  }
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'error', (data && data.message) || `Server error (${res.status}).`);
  return data;
}

// Downloads (CSV, backup): returns the file as a Blob.
async function download(path, { body, token }) {
  let res;
  try {
    res = await fetch(base() + path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body || {}),
      signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(120000) : undefined,
    });
  } catch {
    throw new ApiError(0, 'network', 'Could not reach the server. Check the internet connection and try again.');
  }
  if (!res.ok) {
    let data = null;
    try { data = await res.json(); } catch { /* not JSON */ }
    throw new ApiError(res.status, (data && data.error) || 'error', (data && data.message) || `Server error (${res.status}).`);
  }
  return res.blob();
}

export const login = (candidate, password) => call('/api/login', { body: { candidate, password } });
export const logout = (token) => call('/api/logout', { token });
export const changePassword = (token, old_password, new_password) => call('/api/password', { token, body: { old_password, new_password } });
export const sync = (token, events, cursor) => call('/api/sync', { token, body: { events, cursor } });

// Supervisor calls. The server checks the role and that the student is assigned to the caller.
export const supStudents = (token) => call('/api/sup/students', { token });
export const supCandidates = (token) => call('/api/sup/candidates', { token });
export const supAssign = (token, candidate) => call('/api/sup/assign', { token, body: { candidate } });
export const supUnassign = (token, candidate) => call('/api/sup/unassign', { token, body: { candidate } });
export const supEntries = (token, candidate, cursor) => call('/api/sup/entries', { token, body: { candidate, cursor } });
export const supSign = (token, candidate, ids) => call('/api/sup/sign', { token, body: { candidate, ids } });
export const supTargets = (token, candidate, targets) => call('/api/sup/targets', { token, body: { candidate, targets } });

// Administrator calls (the server checks the role).
export const adminUsers = (token) => call('/api/admin/users', { token });
export const adminStats = (token) => call('/api/admin/stats', { token });
export const adminAudit = (token) => call('/api/admin/audit', { token });
export const adminCreate = (token, role, id, name) => call('/api/admin/create', { token, body: { role, id, name } });
export const adminCreateMany = (token, people) => call('/api/admin/create_many', { token, body: { people } });
export const adminRename = (token, id, name) => call('/api/admin/rename', { token, body: { id, name } });
export const adminExport = (token, kind, delimiter, anonymous = false) => download('/api/admin/export', { token, body: { kind, delimiter, anonymous } });
export const adminBackup = (token) => download('/api/admin/backup', { token });
export const adminReset = (token, id) => call('/api/admin/reset', { token, body: { id } });
export const adminSetDisabled = (token, id, disabled) => call(`/api/admin/${disabled ? 'disable' : 'enable'}`, { token, body: { id } });
export const adminRevoke = (token, id) => call('/api/admin/revoke', { token, body: { id } });
export const adminDelete = (token, id) => call('/api/admin/delete', { token, body: { id } });
export const adminAssign = (token, supervisor, student) => call('/api/admin/assign', { token, body: { supervisor, student } });
export const adminUnassign = (token, supervisor, student) => call('/api/admin/unassign', { token, body: { supervisor, student } });
export const adminEntries = (token, candidate, cursor) => call('/api/admin/entries', { token, body: { candidate, cursor } });
export const adminUnsign = (token, candidate, id) => call('/api/admin/unsign', { token, body: { candidate, id } });
export const adminStandardTargets = (token) => call('/api/admin/standard_targets', { token });
export const adminSetStandardTargets = (token, targets) => call('/api/admin/set_standard_targets', { token, body: { targets } });
