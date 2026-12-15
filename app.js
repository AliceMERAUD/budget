/* Mon Budget — application de budget personnelle, 100 % locale et chiffrée.
 * Aucune donnée ne quitte l'appareil : tout est stocké dans IndexedDB,
 * chiffré en AES-GCM 256 avec une clé dérivée du mot de passe (PBKDF2-SHA256).
 */
'use strict';
(() => {

const APP_VERSION = '1.15.0';
const PBKDF2_ITER = 310000;
const VAULT_KEY = 'vault';

/* =====================================================================
 * Utilitaires
 * ===================================================================== */
const $ = (s, r = document) => r.querySelector(s);

function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  let value;
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') el.setAttribute('style', v);
    else if (k === 'value') value = v;
    else if (k === 'checked' || k === 'selected' || k === 'disabled') el[k] = !!v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k instanceof Node ? k : document.createTextNode(String(k)));
  }
  if (value !== undefined) el.value = value;
  return el;
}
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => (crypto.randomUUID ? crypto.randomUUID() :
  Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join(''));
const byName = (a, b) => a.name.localeCompare(b.name, 'fr');
const norm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().replace(/\s+/g, ' ').trim();

/* ---- Argent (stocké en centimes entiers pour éviter les erreurs d'arrondi) ---- */
const EUR = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
const EUR0 = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
const fmt = c => EUR.format(c / 100);
const fmt0 = c => EUR0.format(c / 100);
const fmtSigned = c => (c > 0 ? '+' : c < 0 ? '−' : '') + EUR.format(Math.abs(c) / 100);
const fmtAxis = c => {
  const v = c / 100, a = Math.abs(v);
  if (a >= 1e6) return (v / 1e6).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' M€';
  if (a >= 1000) return (v / 1000).toLocaleString('fr-FR', { maximumFractionDigits: 1 }) + ' k€';
  return Math.round(v).toLocaleString('fr-FR') + ' €';
};
const pct = (x, d = 0) => (x * 100).toLocaleString('fr-FR', { maximumFractionDigits: d }) + ' %';

/** Convertit "1 234,56", "1.234,56", "-12.30", "12,30-", "(45,00)" en centimes. null si illisible. */
function parseAmount(str) {
  if (str == null) return null;
  let s = String(str).trim().replace(/[\s  €]|EUR/gi, '');
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/^[−–-]/.test(s)) { neg = true; s = s.slice(1); }
  else if (s.startsWith('+')) s = s.slice(1);
  if (/[−–-]$/.test(s)) { neg = true; s = s.slice(0, -1); }
  else if (s.endsWith('+')) s = s.slice(0, -1);
  if (!/^[\d.,']+$/.test(s)) return null;
  s = s.replace(/'/g, '');
  const lc = s.lastIndexOf(','), ld = s.lastIndexOf('.');
  if (lc >= 0 && ld >= 0) {
    const dsep = lc > ld ? ',' : '.';
    s = s.split(dsep === ',' ? '.' : ',').join('').replace(',', '.');
  } else if (lc >= 0) {
    if ((s.match(/,/g) || []).length > 1) s = s.replace(/,/g, '');
    else s = s.replace(',', '.');
  } else if (ld >= 0) {
    if ((s.match(/\./g) || []).length > 1 || /^\d{1,3}\.\d{3}$/.test(s)) s = s.replace(/\./g, '');
  }
  const v = parseFloat(s);
  if (!isFinite(v)) return null;
  const c = Math.round(v * 100);
  return neg ? -c : c;
}

/* ---- Dates (format ISO AAAA-MM-JJ) ---- */
const pad = n => String(n).padStart(2, '0');
const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const today = () => isoDate(new Date());
const monthOf = iso => iso.slice(0, 7);
function addMonths(ym, n) {
  let y = +ym.slice(0, 4), m = +ym.slice(5, 7) + n;
  while (m > 12) { m -= 12; y++; }
  while (m < 1) { m += 12; y--; }
  return `${y}-${pad(m)}`;
}
const ymDate = ym => new Date(+ym.slice(0, 4), +ym.slice(5, 7) - 1, 1);
const monthLabel = ym => ymDate(ym).toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
const monthShort = ym => ymDate(ym).toLocaleDateString('fr-FR', { month: 'short' }).replace('.', '');
const lastDay = ym => isoDate(new Date(+ym.slice(0, 4), +ym.slice(5, 7), 0));
const dayLabel = iso => {
  const s = new Date(iso + 'T12:00').toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: iso.slice(0, 4) === today().slice(0, 4) ? undefined : 'numeric' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};
function validDate(y, m, d) {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(y, m - 1, d);
  if (dt.getMonth() !== m - 1) return null;
  return isoDate(dt);
}
const MONTHS_FR = { JAN: 1, FEV: 2, FEB: 2, MAR: 3, AVR: 4, APR: 4, MAI: 5, MAY: 5, JUIN: 6, JUN: 6, JUIL: 7, JUL: 7, AOU: 8, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12 };
/** Lit une date "jj/mm/aaaa", "jj/mm/aa", "aaaa-mm-jj", "jj-mm-aaaa". */
function parseDate(str) {
  const s = String(str || '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\b/);
  if (m) { let y = +m[3]; if (y < 100) y += 2000; return validDate(y, +m[2], +m[1]); }
  m = s.match(/^(\d{4})(\d{2})(\d{2})/);
  if (m) return validDate(+m[1], +m[2], +m[3]);
  return null;
}

/* ---- Divers ---- */
let toastTimer;
function toast(msg, ms = 2600) {
  document.querySelectorAll('.toast').forEach(t => t.remove());
  const t = h('div', { class: 'toast', role: 'status' }, msg);
  document.body.append(t);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.remove(), ms);
}
async function shareOrDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  try {
    const file = new File([blob], filename, { type: mime });
    if (navigator.canShare && navigator.canShare({ files: [file] }) && /Android|iPhone|iPad/i.test(navigator.userAgent)) {
      await navigator.share({ files: [file], title: filename });
      return;
    }
  } catch (e) { if (e.name === 'AbortError') return; }
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
function pickFiles(accept) {
  return new Promise(res => {
    const inp = h('input', { type: 'file', accept, multiple: true, style: 'display:none' });
    inp.addEventListener('change', () => { res([...inp.files]); inp.remove(); });
    document.body.append(inp); inp.click();
  });
}
function pickFile(accept) {
  return new Promise(res => {
    const inp = h('input', { type: 'file', accept, style: 'display:none' });
    inp.addEventListener('change', () => { res(inp.files[0] || null); inp.remove(); });
    document.body.append(inp); inp.click();
  });
}
async function readText(file) {
  const buf = await file.arrayBuffer();
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf).replace(/^﻿/, ''); }
  catch { return new TextDecoder('windows-1252').decode(buf); }
}

/* =====================================================================
 * Chiffrement (Web Crypto, intégré au navigateur)
 * ===================================================================== */
const te = new TextEncoder(), td = new TextDecoder();
function b64(buf) {
  const b = new Uint8Array(buf); let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function deriveKey(pass, salt, iter) {
  const base = await crypto.subtle.importKey('raw', te.encode(pass), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', salt, iterations: iter, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
async function seal(key, salt, iter, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, te.encode(JSON.stringify(obj)));
  return { app: 'mon-budget', v: 1, kdf: 'PBKDF2-SHA256', iter, salt: b64(salt), iv: b64(iv), ct: b64(ct), savedAt: new Date().toISOString() };
}
async function unseal(vault, pass) {
  if (!vault || vault.app !== 'mon-budget' || !vault.ct) throw new Error('format');
  const salt = unb64(vault.salt);
  const key = await deriveKey(pass, salt, vault.iter || PBKDF2_ITER);
  let pt;
  try { pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(vault.iv) }, key, unb64(vault.ct)); }
  catch { throw new Error('password'); }
  return { key, salt, iter: vault.iter || PBKDF2_ITER, data: JSON.parse(td.decode(pt)) };
}

/* =====================================================================
 * Stockage local (IndexedDB)
 * ===================================================================== */
const idb = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('mon-budget', 1);
    r.onupgradeneeded = () => r.result.createObjectStore('kv');
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction('kv', mode);
      const req = fn(t.objectStore('kv'));
      t.oncomplete = () => res(req ? req.result : undefined);
      t.onerror = () => rej(t.error);
      t.onabort = () => rej(t.error);
    });
  };
  return {
    get: k => run('readonly', s => s.get(k)),
    set: (k, v) => run('readwrite', s => s.put(v, k)),
    del: k => run('readwrite', s => s.delete(k)),
  };
})();

/* =====================================================================
 * État de l'application
 * ===================================================================== */
const PALETTE = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const ACCOUNT_TYPES = {
  courant: { label: 'Compte courant', emoji: '🏦' },
  epargne: { label: 'Épargne', emoji: '🐷' },
  invest: { label: 'Investissement', emoji: '📈' },
  especes: { label: 'Espèces', emoji: '💵' },
  autre: { label: 'Autre', emoji: '💳' },
};
const EMOJIS = ['🏠', '🛒', '🚗', '⛽', '🚆', '🍽️', '☕', '🍔', '🎉', '🎬', '🎮', '📚', '💊', '🩺', '📱', '💡', '⚡', '💧', '🌐', '🛍️', '👕', '💇', '🎁', '🐶', '👶', '🎓', '✈️', '🏖️', '🏋️', '🔧', '🧾', '🏛️', '💼', '💶', '↩️', '🏦', '🐷', '📈', '❤️', '📦'];

function defaultState() {
  const c = (name, emoji, kind, i) => ({ id: uid(), name, emoji, kind, color: PALETTE[i % 8] });
  return {
    version: 1,
    accounts: [{ id: uid(), name: 'Compte courant', type: 'courant', initial: 0, color: PALETTE[0] }],
    categories: [
      c('Logement', '🏠', 'expense', 0), c('Courses', '🛒', 'expense', 1), c('Transport', '🚗', 'expense', 2),
      c('Restaurants', '🍽️', 'expense', 3), c('Loisirs', '🎉', 'expense', 4), c('Santé', '💊', 'expense', 5),
      c('Abonnements', '📱', 'expense', 6), c('Factures & énergie', '⚡', 'expense', 7), c('Shopping', '🛍️', 'expense', 0),
      c('Cadeaux', '🎁', 'expense', 1), c('Frais bancaires', '🏛️', 'expense', 2), c('Divers', '📦', 'expense', 3),
      c('Salaire', '💼', 'income', 5), c('Remboursements', '↩️', 'income', 2), c('Autres revenus', '💶', 'income', 0),
    ],
    transactions: [],
    goals: [],
    rules: [],
    settings: { autoLock: 5, learn: true },
  };
}

let S = null, KEY = null, SALT = null, ITER = PBKDF2_ITER, hasVault = false;
let saveTimer = null, saveChain = Promise.resolve();

function save() { clearTimeout(saveTimer); saveTimer = setTimeout(flush, 250); }
function flush() {
  clearTimeout(saveTimer); saveTimer = null;
  if (!S || !KEY) return saveChain;
  const data = S, key = KEY, salt = SALT, iter = ITER;
  saveChain = saveChain
    .then(async () => { await idb.set(VAULT_KEY, await seal(key, salt, iter, data)); hasVault = true; })
    .catch(e => toast('⚠️ Erreur de sauvegarde : ' + e.message, 5000));
  return saveChain;
}

const acc = id => S.accounts.find(a => a.id === id);
/** Un compte clôturé n'apparaît plus après sa date de fin, mais ses mouvements restent dans l'historique. */
const isOpen = (a, date = today()) => !!a && (!a.closedAt || date < a.closedAt);
const openAccounts = (date = today()) => S.accounts.filter(a => isOpen(a, date));
const accLabel = a => `${accEmoji(a)} ${a.name}${a.closedAt ? ' (clôturé)' : ''}`;
const cat = id => S.categories.find(c => c.id === id);
const accEmoji = a => (ACCOUNT_TYPES[a.type] || ACCOUNT_TYPES.autre).emoji;

/** Solde calculé : solde de départ + mouvements (jusqu'à la date upTo). */
function calcBalance(accountId, upTo = null) {
  const a = acc(accountId); if (!a) return 0;
  let b = a.initial || 0;
  for (const t of S.transactions) {
    if (upTo && t.date > upTo) continue;
    if (t.type === 'transfer') {
      if (t.accountId === accountId) b -= t.amount;
      if (t.toAccountId === accountId) b += t.amount;
    } else if (t.accountId === accountId) b += t.type === 'income' ? t.amount : -t.amount;
  }
  return b;
}
/** Écart entre le solde saisi depuis la banque et le solde calculé à la même date (null si rien de saisi). */
function bankGap(a) { return a && a.bank ? a.bank.amount - calcBalance(a.id, a.bank.date) : null; }
/** Solde affiché : calculé, ou recalé sur le dernier solde saisi depuis la banque (mode « banque »). */
function balanceOf(accountId, upTo = null) {
  const a = acc(accountId); if (!a) return 0;
  if (a.closedAt && (upTo || today()) >= a.closedAt) return 0; // compte clôturé : plus compté à partir de sa date de fin
  const b = calcBalance(accountId, upTo);
  return a.mode === 'bank' && a.bank ? b + bankGap(a) : b;
}
const netWorth = (upTo = null) => S.accounts.reduce((s, a) => s + balanceOf(a.id, upTo), 0);

function monthStats(ym) {
  let inc = 0, exp = 0; const byCat = new Map(), incByCat = new Map();
  for (const t of S.transactions) {
    if (t.type === 'transfer' || monthOf(t.date) !== ym) continue;
    const k = t.categoryId || '';
    if (t.type === 'income') { inc += t.amount; incByCat.set(k, (incByCat.get(k) || 0) + t.amount); }
    else { exp += t.amount; byCat.set(k, (byCat.get(k) || 0) + t.amount); }
  }
  return { inc, exp, net: inc - exp, rate: inc > 0 ? (inc - exp) / inc : null, byCat, incByCat };
}
const DAY = 864e5;
const daysApart = (a, b) => Math.abs(new Date(a + 'T12:00') - new Date(b + 'T12:00')) / DAY;
/** Mouvement identique déjà enregistré (même compte, même montant, même jour ; ±4 jours pour un virement). */
function findSimilar(v, excludeId = null) {
  return S.transactions.find(t => t.id !== excludeId && t.type === v.type && t.amount === v.amount && t.accountId === v.accountId &&
    (v.type === 'transfer' ? t.toAccountId === v.toAccountId && daysApart(t.date, v.date) <= 4 : t.date === v.date));
}
/** Dépense ou revenu simple qui correspond à l'autre côté d'un virement (même montant, ±4 jours). */
function findCounterpart(accountId, type, amount, date, excludeIds = []) {
  return S.transactions
    .filter(t => !excludeIds.includes(t.id) && t.type === type && t.accountId === accountId && t.amount === amount && daysApart(t.date, date) <= 4)
    .sort((a, b) => daysApart(a.date, date) - daysApart(b.date, date))[0] || null;
}
const uncategorized = () => S.transactions.filter(t => t.type !== 'transfer' && !t.categoryId);

/* ---- Règles de catégorisation automatique ---- */
const STOP = new Set(['PRLV', 'PRELEVEMENT', 'PRELEVMT', 'SEPA', 'CB', 'CARTE', 'PAIEMENT', 'PAR', 'ACHAT', 'VIR', 'VIREMENT', 'VIRT', 'INST', 'INSTANTANE', 'RECU', 'EMIS', 'FACTURE', 'DU', 'LE', 'LA', 'DE', 'DES', 'EUR', 'EN', 'FAVEUR', 'TPE', 'REF', 'MOTIF', 'ECHEANCE', 'ECH', 'NUM', 'NO', 'FRAIS', 'COMMERCE', 'ELECTRONIQUE', 'DEBIT', 'CREDIT', 'POUR', 'AU', 'ET', 'SA', 'SAS', 'SARL', 'FR', 'WWW', 'COM', 'HTTPS', 'VERS', 'BENEFICIAIRE', 'BENEF', 'DONNEUR', 'ORDRE', 'MR', 'MME', 'MLLE']);
function merchantKey(label) {
  const words = norm(label)
    .replace(/[^A-Z0-9 ]/g, ' ')
    .split(' ')
    .filter(w => w.length > 1 && !/\d/.test(w) && !STOP.has(w));
  return words.slice(0, 2).join(' ') || null;
}
function suggest(label) {
  const n = norm(label).replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ');
  const rules = [...S.rules].sort((a, b) => b.pattern.length - a.pattern.length);
  for (const r of rules) if (r.pattern && n.includes(r.pattern)) return r.target;
  return '';
}
function targetLabel(target) {
  if (!target) return '—';
  if (target.startsWith('c:')) { const c = cat(target.slice(2)); return c ? `${c.emoji} ${c.name}` : '(catégorie supprimée)'; }
  if (target.startsWith('t:')) { const a = acc(target.slice(2)); return a ? `↔ Virement ${a.name}` : '(compte supprimé)'; }
  return '—';
}
function learnRule(label, target) {
  if (!S.settings.learn || !target) return;
  const key = merchantKey(label);
  if (!key) return;
  const ex = S.rules.find(r => r.pattern === key);
  if (ex) ex.target = target; else S.rules.push({ id: uid(), pattern: key, target });
}

/* =====================================================================
 * Fenêtres (bottom sheets)
 * ===================================================================== */
let currentSheet = null;
function openSheet(title, ...body) {
  closeSheet();
  const sheet = h('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title },
    h('div', { class: 'grip' }), h('h3', null, title), ...body);
  const ov = h('div', { class: 'overlay' }, sheet);
  ov.addEventListener('pointerdown', e => { if (e.target === ov) closeSheet(); });
  document.body.append(ov);
  currentSheet = ov;
  return sheet;
}
function closeSheet() { if (currentSheet) currentSheet.remove(); currentSheet = null; }

function askPassword(title, text, { confirm = false } = {}) {
  return new Promise(res => {
    const p1 = h('input', { type: 'password', autocomplete: confirm ? 'new-password' : 'current-password', required: true });
    const p2 = confirm ? h('input', { type: 'password', autocomplete: 'new-password' }) : null;
    const err = h('div', { class: 'err' });
    let done = false;
    const form = h('form', {
      onsubmit: e => {
        e.preventDefault();
        if (confirm && p1.value.length < 8) { err.textContent = '8 caractères minimum.'; return; }
        if (confirm && p1.value !== p2.value) { err.textContent = 'Les deux mots de passe sont différents.'; return; }
        done = true; closeSheet(); res(p1.value);
      }
    },
      text && h('p', { class: 'muted small' }, text),
      h('label', { class: 'f' }, h('span', null, 'Mot de passe'), p1),
      p2 && h('label', { class: 'f' }, h('span', null, 'Confirmer'), p2),
      err,
      h('div', { class: 'btns' },
        h('button', { type: 'button', class: 'btn', onclick: () => { closeSheet(); } }, 'Annuler'),
        h('button', { type: 'submit', class: 'btn primary' }, 'Valider')));
    openSheet(title, form);
    const obs = new MutationObserver(() => { if (!document.body.contains(form)) { obs.disconnect(); if (!done) res(null); } });
    obs.observe(document.body, { childList: true });
    setTimeout(() => p1.focus(), 50);
  });
}

/* =====================================================================
 * Écran de verrouillage
 * ===================================================================== */
function lockView() {
  const pass = h('input', { type: 'password', autocomplete: hasVault ? 'current-password' : 'new-password', placeholder: 'Mot de passe' });
  const pass2 = hasVault ? null : h('input', { type: 'password', autocomplete: 'new-password', placeholder: 'Confirmer le mot de passe' });
  const err = h('div', { class: 'err' });
  const btn = h('button', { type: 'submit', class: 'btn primary block' }, hasVault ? 'Déverrouiller' : 'Créer mon espace');

  async function submit(e) {
    e.preventDefault(); err.textContent = '';
    const pw = pass.value;
    if (!hasVault) {
      if (pw.length < 8) { err.textContent = 'Choisis au moins 8 caractères (une phrase, c\'est encore mieux).'; return; }
      if (pw !== pass2.value) { err.textContent = 'Les deux mots de passe sont différents.'; return; }
      btn.disabled = true; btn.textContent = 'Création…';
      SALT = crypto.getRandomValues(new Uint8Array(16)); ITER = PBKDF2_ITER;
      KEY = await deriveKey(pw, SALT, ITER);
      S = defaultState();
      await flush();
      requestPersist();
      render();
      toast('Espace créé et chiffré 🔒');
      return;
    }
    btn.disabled = true; btn.textContent = 'Déchiffrement…';
    try {
      const vault = await idb.get(VAULT_KEY);
      const r = await unseal(vault, pw);
      KEY = r.key; SALT = r.salt; ITER = r.iter; S = migrate(r.data);
      lastActivity = Date.now();
      requestPersist();
      render();
    } catch (ex) {
      btn.disabled = false; btn.textContent = 'Déverrouiller';
      err.textContent = ex.message === 'password' ? 'Mot de passe incorrect.' : 'Impossible de lire les données.';
      pass.select();
    }
  }

  async function restore() {
    const f = await pickFile('.json,application/json');
    if (!f) return;
    let vault;
    try { vault = JSON.parse(await readText(f)); if (vault.app !== 'mon-budget') throw 0; }
    catch { err.textContent = 'Ce fichier n\'est pas une sauvegarde Mon Budget.'; return; }
    const pw = await askPassword('Restaurer la sauvegarde', 'Entre le mot de passe utilisé au moment de la sauvegarde. Il deviendra ton mot de passe.');
    if (pw == null) return;
    try {
      const r = await unseal(vault, pw);
      KEY = r.key; SALT = r.salt; ITER = r.iter; S = migrate(r.data);
      await flush(); requestPersist(); render();
      toast('Sauvegarde restaurée ✅');
    } catch (ex) { err.textContent = ex.message === 'password' ? 'Mot de passe incorrect pour cette sauvegarde.' : 'Sauvegarde illisible.'; }
  }

  async function reset() {
    if (!confirm('Effacer définitivement toutes les données de cet appareil ?')) return;
    if (!confirm('Vraiment ? Sans sauvegarde, rien ne pourra être récupéré.')) return;
    await idb.del(VAULT_KEY); hasVault = false; render();
  }

  const box = h('div', { class: 'box' },
    h('img', { class: 'logo', src: 'icons/icon.svg', alt: '' }),
    h('h1', null, 'Mon Budget'),
    h('p', { class: 'muted' }, hasVault ? 'Tes données sont chiffrées sur cet appareil.' : 'Bienvenue ! Choisis un mot de passe pour chiffrer tes données.'),
    h('form', { onsubmit: submit },
      h('input', { type: 'text', name: 'username', value: 'Mon Budget', autocomplete: 'username', style: 'position:absolute;opacity:0;pointer-events:none;height:0;width:0', tabindex: '-1', 'aria-hidden': 'true' }),
      h('label', { class: 'f' }, pass),
      pass2 && h('label', { class: 'f' }, pass2),
      btn, err),
    !hasVault && h('div', { class: 'note' }, '🔐 Ce mot de passe sert de clé de chiffrement. Personne (pas même moi) ne peut le réinitialiser : si tu l\'oublies, les données sont perdues. Pense aux sauvegardes régulières dans Réglages.'),
    h('div', { class: 'btns' },
      h('button', { class: 'btn', type: 'button', onclick: restore }, 'Restaurer une sauvegarde'),
      hasVault && h('button', { class: 'btn danger', type: 'button', onclick: reset }, 'Mot de passe oublié')),
    h('p', { class: 'muted small' }, 'v' + APP_VERSION));
  setTimeout(() => pass.focus(), 50);
  return h('div', { class: 'lock' }, box);
}

function migrate(d) {
  const def = defaultState();
  d.accounts ||= []; d.categories ||= def.categories; d.transactions ||= []; d.goals ||= []; d.rules ||= [];
  d.settings = Object.assign({}, def.settings, d.settings || {});
  return d;
}
async function requestPersist() {
  try { if (navigator.storage && navigator.storage.persist) await navigator.storage.persist(); } catch { /* ignoré */ }
}

async function lock() {
  await flush();
  S = null; KEY = null; SALT = null;
  pendingImport = null;
  document.querySelectorAll('.toast').forEach(t => t.remove());
  closeSheet(); render();
}

/* Verrouillage automatique */
let lastActivity = Date.now(), hiddenAt = null;
['pointerdown', 'keydown', 'touchstart'].forEach(ev => addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true, capture: true }));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { hiddenAt = Date.now(); flush(); }
  else if (S && hiddenAt && S.settings.autoLock > 0 && Date.now() - hiddenAt > S.settings.autoLock * 60000) lock();
});
addEventListener('pagehide', () => flush());
setInterval(() => {
  if (S && S.settings.autoLock > 0 && Date.now() - lastActivity > S.settings.autoLock * 60000) lock();
}, 15000);

/* =====================================================================
 * Coquille : barre du haut, navigation, rendu
 * ===================================================================== */
let tab = 'home';
let curMonth = monthOf(today());
const TABS = [
  ['home', '🏠', 'Accueil', 'Tableau de bord'],
  ['tx', '📋', 'Mouvements', 'Mouvements'],
  ['import', '📥', 'Importer', 'Importer un relevé'],
  ['goals', '🎯', 'Objectifs', 'Objectifs'],
  ['settings', '⚙️', 'Réglages', 'Réglages'],
];
function go(t) { tab = t; render(); scrollTo(0, 0); }

function render() {
  const app = $('#app');
  app.innerHTML = '';
  if (!S) { app.append(lockView()); return; }
  const def = TABS.find(t => t[0] === tab) || { categorize: ['', '', '', 'Catégoriser'], forecast: ['', '', '', 'Prévisions'], scenario: ['', '', '', 'Scénario'], subs: ['', '', '', 'Mes abonnements'], recalc: ['', '', '', 'Recalcul des comptes'] }[tab];
  const navTab = { categorize: 'tx', forecast: 'home', scenario: 'goals', subs: 'home', recalc: 'settings' }[tab] || tab;
  app.append(h('header', { class: 'topbar' },
    h('h1', null, def[3]),
    h('button', { class: 'btn sm', onclick: lock, 'aria-label': 'Verrouiller', title: 'Verrouiller' }, '🔒')));
  const view = h('main', { class: 'view' });
  app.append(view);
  const VIEWS = { home: homeView, tx: txView, categorize: categorizeView, forecast: forecastView, scenario: scenarioEditor, subs: subsView, recalc: recalcView, import: importView, goals: goalsView, settings: settingsView };
  view.append(...[].concat(VIEWS[tab]()).flat(Infinity).filter(x => x != null && x !== false && x !== ''));
  app.append(h('nav', { class: 'nav' }, TABS.map(([id, ico, label]) =>
    h('button', { class: navTab === id ? 'active' : '', onclick: () => go(id), 'aria-current': navTab === id ? 'page' : null },
      h('span', { class: 'ico' }, ico), label))));
  if (!['import', 'settings', 'categorize', 'forecast', 'scenario', 'subs', 'recalc'].includes(tab)) app.append(h('button', { class: 'fab', 'aria-label': 'Ajouter un mouvement', onclick: () => txForm() }, '+'));
}
function refresh() { const y = scrollY; render(); scrollTo(0, y); }

function monthNav(onChange) {
  const cur = monthOf(today());
  return h('div', { class: 'month-nav' },
    h('button', { 'aria-label': 'Mois précédent', onclick: () => { curMonth = addMonths(curMonth, -1); onChange(); } }, '‹'),
    h('div', { class: 'm' }, monthLabel(curMonth)),
    h('button', { 'aria-label': 'Mois suivant', disabled: curMonth >= cur, style: curMonth >= cur ? 'opacity:.3' : null, onclick: () => { if (curMonth < cur) { curMonth = addMonths(curMonth, 1); onChange(); } } }, '›'));
}

/* =====================================================================
 * Graphiques (SVG faits main, aucun script externe)
 * ===================================================================== */
function niceStep(raw) {
  if (raw <= 0) return 100;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const n = raw / mag;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * mag;
}
function attachTip(wrap, svg, cols, W, H) {
  const tip = h('div', { class: 'tip hidden' });
  wrap.append(tip);
  const show = (e) => {
    const r = svg.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width * W;
    const c = cols.find(c => x >= c.x0 && x < c.x1);
    if (!c) { tip.classList.add('hidden'); return; }
    tip.innerHTML = c.html;
    tip.classList.remove('hidden');
    const left = Math.min(Math.max(c.cx / W * 100, 18), 82);
    tip.style.left = left + '%';
    tip.style.top = (c.ty / H * 100) + '%';
    svg.querySelectorAll('.hl').forEach(el => el.setAttribute('opacity', el.dataset.i == c.i ? '1' : '0'));
  };
  svg.addEventListener('pointermove', show);
  svg.addEventListener('pointerdown', show);
  svg.addEventListener('pointerleave', () => { tip.classList.add('hidden'); svg.querySelectorAll('.hl').forEach(el => el.setAttribute('opacity', '0')); });
}
function barPath(x, y, w, base, r) {
  const hgt = base - y;
  if (hgt <= 0) return '';
  r = Math.min(r, w / 2, hgt);
  return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z`;
}
function incomeExpenseChart(months) {
  const data = months.map(m => ({ m, ...monthStats(m) }));
  const W = 360, H = 200, L = 46, R = 6, T = 10, B = 24;
  const step = niceStep(Math.max(1, ...data.map(d => Math.max(d.inc, d.exp))) / 4);
  const max = step * 4;
  const y = v => T + (H - T - B) * (1 - v / max);
  const cw = (W - L - R) / data.length;
  const bw = Math.max(3, Math.min(11, (cw - 8) / 2));
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Revenus et dépenses par mois">`;
  s += '<g class="grid">';
  for (let i = 0; i <= 4; i++) s += `<line x1="${L}" x2="${W - R}" y1="${y(step * i)}" y2="${y(step * i)}"/><text x="${L - 6}" y="${y(step * i) + 4}" text-anchor="end">${esc(fmtAxis(step * i))}</text>`;
  s += '</g>';
  const cols = [];
  data.forEach((d, i) => {
    const cx = L + i * cw + cw / 2;
    s += `<rect class="hl" data-i="${i}" x="${L + i * cw + 1}" y="${T}" width="${cw - 2}" height="${H - T - B}" rx="6" style="fill:var(--surface-2)" opacity="0"/>`;
    s += `<path d="${barPath(cx - bw - 1, y(d.inc), bw, y(0), 4)}" style="fill:var(--series-1)"/>`;
    s += `<path d="${barPath(cx + 1, y(d.exp), bw, y(0), 4)}" style="fill:var(--series-2)"/>`;
    if (cw > 22 || i % 2 === (data.length - 1) % 2) s += `<text x="${cx}" y="${H - 6}" text-anchor="middle">${esc(monthShort(d.m))}</text>`;
    cols.push({ i, x0: L + i * cw, x1: L + (i + 1) * cw, cx, ty: Math.min(y(d.inc), y(d.exp)),
      html: `<b>${esc(monthLabel(d.m))}</b><br>Revenus : ${esc(fmt0(d.inc))}<br>Dépenses : ${esc(fmt0(d.exp))}<br>Solde : ${esc(fmtSigned(d.net))}` });
  });
  s += `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" style="stroke:var(--text-2);stroke-width:1"/></svg>`;
  const wrap = h('div', { class: 'chart' });
  wrap.innerHTML = s;
  attachTip(wrap, wrap.firstChild, cols, W, H);
  return h('div', null,
    h('div', { class: 'legend' },
      h('span', null, h('i', { style: 'background:var(--series-1)' }), 'Revenus'),
      h('span', null, h('i', { style: 'background:var(--series-2)' }), 'Dépenses')),
    wrap);
}
function lineChart(points, label) {
  // points: [{m, v}]
  const W = 360, H = 180, L = 52, R = 10, T = 14, B = 24;
  let lo = Math.min(...points.map(p => p.v)), hi = Math.max(...points.map(p => p.v));
  if (hi === lo) { hi += Math.max(10000, Math.abs(hi) * 0.1); lo -= Math.max(10000, Math.abs(lo) * 0.1); }
  const step = niceStep((hi - lo) / 4);
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const cw = (W - L - R) / points.length;
  const x = i => L + i * cw + cw / 2;
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)}"><g class="grid">`;
  for (let v = lo; v <= hi + 1; v += step) s += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmtAxis(v))}</text>`;
  s += '</g>';
  const d = points.map((p, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
  const area = `${d}L${x(points.length - 1)},${H - B}L${x(0)},${H - B}Z`;
  s += `<path d="${area}" style="fill:var(--series-1);opacity:.08"/>`;
  s += `<path d="${d}" style="fill:none;stroke:var(--series-1);stroke-width:2;stroke-linejoin:round;stroke-linecap:round"/>`;
  const cols = [];
  points.forEach((p, i) => {
    s += `<g class="hl" data-i="${i}" opacity="0"><line x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${H - B}" style="stroke:var(--text-2);stroke-dasharray:3 3"/><circle cx="${x(i)}" cy="${y(p.v)}" r="5" style="fill:var(--series-1);stroke:var(--surface);stroke-width:2"/></g>`;
    if (cw > 22 || i % 2 === (points.length - 1) % 2) s += `<text x="${x(i)}" y="${H - 6}" text-anchor="middle">${esc(monthShort(p.m))}</text>`;
    cols.push({ i, x0: L + i * cw, x1: L + (i + 1) * cw, cx: x(i), ty: y(p.v), html: `<b>${esc(monthLabel(p.m))}</b><br>${esc(fmt(p.v))}` });
  });
  const last = points[points.length - 1];
  s += `<circle cx="${x(points.length - 1)}" cy="${y(last.v)}" r="4.5" style="fill:var(--series-1);stroke:var(--surface);stroke-width:2"/></svg>`;
  const wrap = h('div', { class: 'chart' });
  wrap.innerHTML = s;
  attachTip(wrap, wrap.firstChild, cols, W, H);
  return wrap;
}

/* =====================================================================
 * Accueil : KPI
 * ===================================================================== */
/* =====================================================================
 * Anti-arnaque : prélèvements récurrents et mouvements suspects
 * (analyse 100 % locale, à partir de tes mouvements)
 * ===================================================================== */
const PERIODS = [
  { days: 7, tol: 2, label: 'chaque semaine', short: '/sem.' },
  { days: 30.44, tol: 5, label: 'chaque mois', short: '/mois' },
  { days: 91.3, tol: 10, label: 'chaque trimestre', short: '/trim.' },
  { days: 365.25, tol: 20, label: 'chaque année', short: '/an' },
];
const median = a => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

function fraudScan() {
  const now = today();
  const ok = new Set(S.settings.okAlerts || []);
  const groups = new Map();
  const firstSeen = new Map(); // première apparition d'un commerçant (tous comptes)
  for (const t of S.transactions) {
    if (t.type !== 'expense') continue;
    const k = merchantKey(t.label);
    if (!k) continue;
    const gk = t.accountId + '|' + k;
    if (!groups.has(gk)) groups.set(gk, { key: k, accountId: t.accountId, txs: [] });
    groups.get(gk).txs.push(t);
    if (!firstSeen.has(k) || t.date < firstSeen.get(k)) firstSeen.set(k, t.date);
  }

  // 1) Prélèvements récurrents
  //  - mensuels : même bénéficiaire, même jour du mois (±3 jours), au moins 2 mois d'affilée,
  //    montant égal ou en augmentation d'un mois sur l'autre ;
  //  - hebdomadaires / trimestriels / annuels : intervalle régulier et montant stable.
  const recurring = [];
  const dom = d => +d.slice(8, 10);
  const mIdx = d => +d.slice(0, 4) * 12 + +d.slice(5, 7);
  const linked = (a, b) => {
    const gap = daysApart(a.date, b.date);
    if (gap < 26 || gap > 35) return false;
    const da = dom(a.date), db = dom(b.date), md = mIdx(b.date) - mIdx(a.date);
    if (md === 1) return Math.abs(da - db) <= 2 || (da >= 28 && db >= 28);
    if (md === 2) return da >= 28 && db <= 2;   // fin de mois décalée au 1er
    if (md === 0) return da <= 2 && db >= 28;
    return false;
  };
  const pushRec = (g, txs, p) => {
    const last = txs[txs.length - 1];
    const prev = txs.slice(0, -1).map(t => t.amount);
    const next = addDays(last.date, Math.round(p.days));
    const catCount = new Map(); g.txs.forEach(t => t.categoryId && catCount.set(t.categoryId, (catCount.get(t.categoryId) || 0) + 1));
    recurring.push({
      id: 'rec|' + g.accountId + '|' + g.key, key: g.key, accountId: g.accountId, label: last.label, period: p,
      count: txs.length, first: txs[0].date, last: last.date, next, active: now <= addDays(next, p.tol + 10),
      amount: last.amount, base: median(prev.slice(-6)), monthly: Math.round(last.amount * 30.44 / p.days),
      categoryId: [...catCount.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || null, txs,
    });
  };
  for (const g of groups.values()) {
    const txs = g.txs.sort((a, b) => a.date.localeCompare(b.date));
    if (txs.length < 2) continue;
    // Mensuel : la chaîne la plus récente de mois consécutifs
    let chain = null;
    for (let i = txs.length - 1; i >= 1 && !chain; i--) {
      const c = [txs[i]];
      let cur = txs[i];
      for (let j = i - 1; j >= 0; j--) {
        const p = txs[j];
        if (linked(p, cur) && p.amount <= cur.amount) { c.unshift(p); cur = p; }
        else if (daysApart(p.date, cur.date) > 35) break;
      }
      if (c.length >= 2) chain = c;
    }
    // Achats fréquents chez le même commerçant (courses…) : ce n'est pas un abonnement
    if (chain && txs.filter(t => t.date >= chain[0].date && t.date <= chain[chain.length - 1].date).length > chain.length * 1.5) chain = null;
    if (chain) { pushRec(g, chain, PERIODS[1]); continue; }
    // Autres rythmes
    const gaps = txs.slice(1).map((t, i) => daysApart(t.date, txs[i].date));
    const p = PERIODS.find(p => p !== PERIODS[1] && Math.abs(median(gaps) - p.days) <= p.tol);
    if (!p) continue;
    const fit = gaps.filter(d => Math.abs(d - p.days) <= p.tol).length / gaps.length;
    if (fit < 0.6) continue;
    const prev = txs.slice(0, -1).map(t => t.amount);
    const base = median(prev.slice(-6));
    if (!prev.slice(-6).every(a => Math.abs(a - base) <= base * 0.2)) continue;
    pushRec(g, txs, p);
  }
  recurring.sort((a, b) => b.monthly - a.monthly);
  // « Ce n'est pas un abonnement » : retirés de la liste, des totaux et des alertes d'abonnement
  const hiddenSubs = recurring.filter(r => (S.subs || {})[r.id]?.status === 'notsub');
  if (hiddenSubs.length) recurring.splice(0, recurring.length, ...recurring.filter(r => !hiddenSubs.includes(r)));

  // 2) Alertes
  const alerts = [];
  const add = a => { if (!ok.has(a.id)) alerts.push(a); };
  const recent = d => daysApart(now, d) <= 90 && d <= now;
  for (const r of recurring) {
    if (!r.active) continue;
    if (daysApart(now, r.first) <= 60) add({ id: 'new|' + r.accountId + '|' + r.key, level: 'warning', icon: '🆕', title: 'Nouveau prélèvement régulier',
      text: `${r.label} : ${fmt(r.amount)} ${r.period.label} depuis le ${new Date(r.first + 'T12:00').toLocaleDateString('fr-FR')}. Tu l'as bien souscrit ?`, tx: r.txs[r.txs.length - 1], q: r.key });
    if (r.amount > r.base * 1.1 && r.amount - r.base >= 100 && recent(r.last)) add({ id: 'hike|' + r.accountId + '|' + r.key + '|' + r.last, level: 'warning', icon: '📈', title: 'Hausse de prix',
      text: `${r.label} : ${fmt(r.amount)} au lieu de ${fmt(Math.round(r.base))} habituellement (+${pct((r.amount - r.base) / r.base)}).`, tx: r.txs[r.txs.length - 1], q: r.key });
  }
  // Virements sortants fréquents, non catégorisés et sans régularité
  const recKeys = new Set(recurring.map(r => r.accountId + '|' + r.key));
  for (const g of groups.values()) {
    const txs = g.txs.filter(t => !t.categoryId && recent(t.date) && /\bVIR\b|VIREMENT|\bVIRT\b/.test(norm(t.label)))
      .sort((a, b) => a.date.localeCompare(b.date));
    if (txs.length < 3 || recKeys.has(g.accountId + '|' + g.key)) continue;
    const amts = txs.map(t => t.amount), total = amts.reduce((a, b) => a + b, 0);
    const last = txs[txs.length - 1];
    add({ id: 'virfreq|' + g.accountId + '|' + g.key, kind: 'virfreq', level: 'warning', icon: '💸', title: 'Virements fréquents à valider',
      text: `${txs.length} virements non catégorisés vers « ${g.key.toLowerCase()} » en 3 mois, sans régularité (${fmt(Math.min(...amts))} à ${fmt(Math.max(...amts))}, total ${fmt(total)}). Tu les reconnais ?`,
      tx: last, txs, q: g.key, accountId: g.accountId });
  }
  for (const g of groups.values()) {
    const txs = g.txs.filter(t => recent(t.date));
    for (let i = 0; i < txs.length; i++) for (let j = i + 1; j < txs.length; j++) {
      const a = txs[i], b = txs[j];
      if (a.amount === b.amount && a.amount >= 500 && daysApart(a.date, b.date) <= 2) add({ id: 'double|' + [a.id, b.id].sort().join('|'), level: 'critical', icon: '⧉', title: 'Débité deux fois ?',
        text: `${a.label} : ${fmt(a.amount)} le ${new Date(a.date + 'T12:00').toLocaleDateString('fr-FR')} et le ${new Date(b.date + 'T12:00').toLocaleDateString('fr-FR')}.`, tx: b, q: g.key });
    }
  }
  for (const t of S.transactions) {
    if (t.type !== 'expense' || !recent(t.date)) continue;
    const k = merchantKey(t.label);
    const nl = norm(t.label);
    const known = /FRAIS|COTIS|COMMISSION|INTERET|AGIOS|TENUE/.test(nl);
    if (t.amount <= 100 && !known && (!k || (groups.get(t.accountId + '|' + k)?.txs.length || 0) <= 1)) add({ id: 'micro|' + t.id, level: 'warning', icon: '🔍', title: 'Petit débit inconnu',
      text: `${t.label || 'Sans libellé'} : ${fmt(t.amount)}. Les fraudeurs testent souvent une carte avec un tout petit montant avant un gros achat.`, tx: t, q: k || '' });
    if (/\bPRLV\b|PRELEVEMENT|PRELEVMT/.test(nl) && k && firstSeen.get(k) === t.date && daysApart(now, t.date) <= 45
        && !recurring.some(r => r.key === k && r.accountId === t.accountId && daysApart(now, r.first) <= 60)) add({ id: 'sepa|' + t.accountId + '|' + k, level: 'warning', icon: '🏛️', title: 'Nouvel organisme qui prélève',
      text: `${t.label} : ${fmt(t.amount)} le ${new Date(t.date + 'T12:00').toLocaleDateString('fr-FR')}. Premier prélèvement de cet organisme sur tes comptes.`, tx: t, q: k });
  }
  for (const r of recurring) {
    const st = (S.subs || {})[r.id];
    if (st && st.status === 'cancelled' && r.last > st.at) {
      const t = r.txs[r.txs.length - 1];
      add({ id: 'still|' + r.id + '|' + r.last, level: 'critical', icon: '🚫', title: 'Encore prélevé après résiliation',
        text: `${r.label} : ${fmt(r.amount)} le ${new Date(r.last + 'T12:00').toLocaleDateString('fr-FR')}, alors que tu l'as marqué résilié le ${new Date(st.at + 'T12:00').toLocaleDateString('fr-FR')}. Contacte l'organisme, puis ta banque pour faire rembourser.`, tx: t, q: r.key });
    }
  }
  alerts.sort((a, b) => (a.level === 'critical' ? 0 : 1) - (b.level === 'critical' ? 0 : 1) || b.tx.date.localeCompare(a.tx.date));
  return { recurring, alerts, hiddenSubs };
}

function dismissAlert(id) {
  S.settings.okAlerts = [...new Set([...(S.settings.okAlerts || []), id])].slice(-500);
  save(); refresh(); toast('✓ Marqué comme normal');
}

let showAllAlerts = false;
function fraudCard() {
  const { recurring, alerts } = fraudScan();
  const active = recurring.filter(r => r.active);
  const monthly = active.reduce((s, r) => s + r.monthly, 0);
  const levelColor = { warning: 'var(--warning)', critical: 'var(--critical)' };
  const shown = showAllAlerts ? alerts : alerts.slice(0, 3);
  return h('div', { class: 'card' },
    h('h2', null, '🛡️ Anti-arnaque'),
    alerts.length
      ? h('div', { class: 'muted small', style: 'margin:-4px 0 6px' }, `${alerts.length} point${alerts.length > 1 ? 's' : ''} à vérifier`)
      : h('div', { style: 'margin-bottom:8px' }, statusChip('good', 'Rien de suspect détecté')),
    shown.map(a => h('div', { style: `border-left:4px solid ${levelColor[a.level]};padding:8px 0 8px 12px;margin:8px 0;background:var(--surface-2);border-radius:0 10px 10px 0` },
      h('div', { class: 'row between' },
        h('b', { style: 'font-size:14.5px' }, `${a.icon} ${a.title}`),
        h('span', { class: 'status', style: 'padding-right:10px;white-space:nowrap;flex:none' }, h('span', { class: 'dot', style: `background:${levelColor[a.level]}` }), a.level === 'critical' ? '✕ Urgent' : '! À vérifier')),
      h('div', { class: 'small', style: 'margin:3px 10px 6px 0' }, a.text),
      h('div', { style: 'display:flex;gap:6px;padding-right:10px' },
        a.kind === 'virfreq'
          ? h('button', { class: 'btn sm', style: 'flex:1;padding:7px 4px', onclick: () => validateTransfers(a) }, '✓ Valider')
          : h('button', { class: 'btn sm', style: 'flex:1;padding:7px 4px', onclick: () => dismissAlert(a.id) }, '✓ Normal'),
        h('button', { class: 'btn sm', style: 'flex:1;padding:7px 4px', onclick: () => {
          if (a.kind === 'virfreq') { txFilter = { q: a.q.split(' ')[0], acc: a.accountId, cat: '', month: '' }; go('tx'); } else txForm(a.tx);
        } }, 'Voir'),
        h('button', { class: 'btn sm', style: 'flex:1.3;padding:7px 4px', onclick: () => fraudHelp() }, 'Pas moi ?')))),
    alerts.length > 3 && h('button', { class: 'btn sm block', style: 'width:100%', onclick: () => { showAllAlerts = !showAllAlerts; refresh(); } },
      showAllAlerts ? 'Réduire' : `Voir les ${alerts.length - 3} autre${alerts.length - 3 > 1 ? 's' : ''} alerte${alerts.length - 3 > 1 ? 's' : ''}`),
    h('button', { class: 'btn block', style: 'margin-top:10px;text-align:left;display:flex;justify-content:space-between;align-items:center', onclick: () => go('subs') },
      h('div', null, h('div', null, `📋 Mes abonnements (${active.length})`),
        h('div', { class: 'muted small', style: 'font-weight:400' }, active.length ? `${fmt0(monthly)} par mois · ${fmt0(monthly * 12)} par an` + (active.filter(r => subOf(r)?.status === 'tocancel').length ? ` · ${active.filter(r => subOf(r)?.status === 'tocancel').length} à résilier` : '') : 'détectés automatiquement au fil des imports')),
      h('span', { class: 'muted' }, '›')));
}

function recurringSheet(recurring) {
  const active = recurring.filter(r => r.active), stopped = recurring.filter(r => !r.active);
  const item = r => {
    const c = cat(r.categoryId), a = acc(r.accountId);
    return h('li', { onclick: () => { txFilter = { q: r.key.split(' ')[0], acc: r.accountId, cat: '', month: '' }; closeSheet(); go('tx'); } },
      h('div', { class: 'emoji' }, c ? c.emoji : '🔁'),
      h('div', { class: 'grow' },
        h('div', { class: 'ellipsis' }, r.label),
        h('div', { class: 'muted small ellipsis' }, `${r.period.label} · ${a ? a.name : ''} · ${r.active ? 'prochain vers le ' + new Date(r.next + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : 'dernier le ' + new Date(r.last + 'T12:00').toLocaleDateString('fr-FR')}`)),
      h('div', { style: 'text-align:right' }, h('div', { class: 'num', style: 'font-weight:600' }, fmt(r.amount)), h('div', { class: 'muted small num' }, r.period.short)));
  };
  const monthly = active.reduce((s, r) => s + r.monthly, 0);
  openSheet('Prélèvements réguliers',
    h('p', { class: 'muted small' }, 'Détectés automatiquement : même commerçant, montant stable, à intervalle régulier. Vérifie que tu les reconnais tous et que tu les utilises encore.'),
    active.length ? [h('div', { class: 'kpis' },
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Par mois'), h('div', { class: 'value num' }, fmt0(monthly))),
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Par an'), h('div', { class: 'value num' }, fmt0(monthly * 12)))),
      h('ul', { class: 'list' }, active.map(item))] : h('div', { class: 'empty' }, 'Aucun prélèvement régulier détecté pour l\'instant. Il en faut au moins deux occurrences.'),
    stopped.length > 0 && [h('div', { class: 'section-title' }, 'Semblent arrêtés'), h('ul', { class: 'list' }, stopped.map(item))],
    h('button', { class: 'btn block', style: 'margin-top:12px', onclick: closeSheet }, 'Fermer'));
}

/** Valider des virements répétés : on peut les classer d'un coup (et l'appli s'en souviendra). */
function validateTransfers(a) {
  const s = h('select', null,
    h('option', { value: '' }, '— Laisser sans catégorie —'),
    h('optgroup', { label: 'Dépenses' }, S.categories.filter(c => c.kind === 'expense').sort(byName).map(c => h('option', { value: 'c:' + c.id }, `${c.emoji} ${c.name}`))),
    openAccounts().length > 1 && h('optgroup', { label: 'Virement entre mes comptes' },
      openAccounts().filter(x => x.id !== a.accountId).map(x => h('option', { value: 't:' + x.id }, `↔ vers ${x.name}`))));
  openSheet('Valider ces virements',
    h('p', { class: 'muted small' }, `${a.txs.length} virements vers « ${a.q.toLowerCase()} » :`),
    h('ul', { class: 'list', style: 'margin-bottom:8px' }, a.txs.slice().reverse().map(t => h('li', { style: 'cursor:default;padding:7px 2px' },
      h('div', { class: 'grow small' }, h('div', { class: 'ellipsis' }, t.label), h('div', { class: 'muted' }, dayLabel(t.date))),
      h('div', { class: 'num', style: 'font-weight:600' }, fmtSigned(-t.amount))))),
    h('label', { class: 'f' }, h('span', null, 'Les classer dans (optionnel)'), s),
    h('p', { class: 'muted small' }, 'Si tu choisis une catégorie, elle est appliquée à tous ces virements et retenue pour les suivants.'),
    h('div', { class: 'btns' },
      h('button', { class: 'btn', onclick: () => { closeSheet(); fraudHelp(); } }, 'Pas moi ?'),
      h('button', { class: 'btn primary', onclick: () => {
        const target = s.value;
        if (target) {
          for (const t of a.txs) if (S.transactions.includes(t) && !t.categoryId && t.type === 'expense') classify(t, target);
          learnRule(a.txs[a.txs.length - 1].label, target);
        }
        S.settings.okAlerts = [...new Set([...(S.settings.okAlerts || []), a.id])].slice(-500);
        save(); closeSheet(); refresh();
        toast(target ? `✓ Validés et classés : ${targetLabel(target)}` : '✓ Virements validés');
      } }, '✓ Valider')));
}

function fraudHelp() {
  openSheet('Tu ne reconnais pas ce débit ?',
    h('ol', { style: 'padding-left:20px;line-height:1.6;margin:6px 0' },
      h('li', null, h('b', null, 'Vérifie d\'abord'), ' : un proche qui utilise ta carte, un abonnement oublié, un nom de société différent du nom commercial (ex. une maison mère).'),
      h('li', null, h('b', null, 'Paiement par carte inconnu'), ' : fais opposition sur ta carte tout de suite (appli de ta banque ou numéro au dos de la carte).'),
      h('li', null, h('b', null, 'Prélèvement SEPA'), ' : demande le remboursement à ta banque. Pour un prélèvement que tu avais autorisé, c\'est possible pendant 8 semaines ; s\'il n\'a jamais été autorisé, jusqu\'à 13 mois.'),
      h('li', null, h('b', null, 'Signale la fraude'), ' sur la plateforme officielle Perceval (service-public.fr) si ta carte a été utilisée à ton insu.')),
    h('p', { class: 'muted small' }, 'Ces alertes sont des indices calculés à partir de tes mouvements, pas une certitude : en cas de doute, ta banque reste l\'interlocuteur de référence.'),
    h('button', { class: 'btn primary block', onclick: closeSheet }, 'Compris'));
}

/** Répartition par catégorie (dépenses ou revenus) du mois affiché, comparée aux 3 mois précédents. */
function breakdownCard(kind, st) {
  const isInc = kind === 'income';
  const map = isInc ? st.incByCat : st.byCat;
  const total = isInc ? st.inc : st.exp;
  const cats = [...map.entries()].sort((a, b) => b[1] - a[1]);
  // Revenus : médiane sur 6 mois (un gros pic ponctuel ne fausse pas la référence) ; dépenses : moyenne sur 3 mois
  const prev = (isInc ? [1, 2, 3, 4, 5, 6] : [1, 2, 3]).map(i => monthStats(addMonths(curMonth, -i)));
  const prevMaps = prev.map(m => isInc ? m.incByCat : m.byCat);
  const maxC = cats.length ? cats[0][1] : 1;
  const extra = [];
  if (isInc && total) {
    const prevWithData = prev.filter(m => m.inc || m.exp);
    if (prevWithData.length) {
      const med = median(prevWithData.map(m => m.inc));
      const d = med ? (total - med) / med : null;
      if (d != null) extra.push(h('div', { class: 'muted small' }, `${d >= 0 ? '▲ +' : '▼ '}${pct(d)} par rapport à ton revenu médian (${fmt0(med)} sur ${prevWithData.length} mois)`));
    }
    // Revenus réguliers : même source présente dans au moins 2 des 3 mois précédents
    const seenIn = new Map();
    [1, 2, 3].forEach(i => {
      const ym = addMonths(curMonth, -i), keys = new Set();
      for (const t of S.transactions) if (t.type === 'income' && monthOf(t.date) === ym) keys.add(t.accountId + '|' + (merchantKey(t.label) || t.categoryId || ''));
      keys.forEach(k => seenIn.set(k, (seenIn.get(k) || 0) + 1));
    });
    let regular = 0;
    for (const t of S.transactions) if (t.type === 'income' && monthOf(t.date) === curMonth && (seenIn.get(t.accountId + '|' + (merchantKey(t.label) || t.categoryId || '')) || 0) >= 2) regular += t.amount;
    if (prevWithData.length >= 2) extra.push(h('div', { class: 'kpis', style: 'margin:10px 0 4px' },
      h('div', { class: 'kpi', style: 'padding:10px 12px' }, h('div', { class: 'label' }, '🔁 Réguliers'), h('div', { class: 'value num', style: 'font-size:18px' }, fmt0(regular)), h('div', { class: 'sub' }, pct(regular / total) + ' des revenus')),
      h('div', { class: 'kpi', style: 'padding:10px 12px' }, h('div', { class: 'label' }, '✨ Ponctuels'), h('div', { class: 'value num', style: 'font-size:18px' }, fmt0(total - regular)), h('div', { class: 'sub' }, 'primes, remboursements…'))));
  }
  return h('div', { class: 'card' },
    h('h2', null, isInc ? 'Revenus par source ' : 'Dépenses par catégorie ', h('span', { class: 'muted' }, '· ' + monthLabel(curMonth))),
    extra,
    cats.length ? h('div', { class: 'cat-bars' }, cats.map(([cid, v]) => {
      const c = cat(cid);
      const vals = prevMaps.map(m => m.get(cid) || 0);
      const avg = isInc ? median(vals) : vals.reduce((a, b) => a + b, 0) / vals.length;
      const diff = avg > 0 ? (v - avg) / avg : null;
      return h('div', { class: 'cb', style: 'cursor:pointer', onclick: () => { txFilter = { q: '', acc: '', cat: cid || '__none', month: curMonth }; go('tx'); } },
        h('div', { class: 'row between' },
          h('span', { class: 'ellipsis' }, c ? `${c.emoji} ${c.name}` : '🏷️ Non catégorisé'),
          h('span', { class: 'num' }, h('b', null, fmt0(v)), h('span', { class: 'muted small' }, ' · ' + pct(v / total)))),
        h('div', { class: 'track' }, h('span', { style: `width:${Math.max(2, v / maxC * 100)}%` + (isInc ? ';background:var(--series-1)' : '') })),
        diff != null && Math.abs(diff) >= 0.1 && h('div', { class: 'muted small', style: 'margin-top:3px' },
          `${diff > 0 ? '▲' : '▼'} ${diff > 0 ? '+' : ''}${pct(diff)} vs ${isInc ? 'médiane des 6' : 'moyenne des 3'} mois précédents`));
    })) : h('div', { class: 'empty' }, isInc ? 'Aucun revenu ce mois-ci.' : 'Aucune dépense ce mois-ci.'));
}

/* =====================================================================
 * Prévisions sur 5 ans
 * ===================================================================== */
function historyBase() {
  const cur = monthOf(today());
  const months = [1, 2, 3, 4, 5, 6].map(i => monthStats(addMonths(cur, -i))).filter(m => m.inc || m.exp);
  return {
    n: months.length,
    inc: months.length ? Math.round(median(months.map(m => m.inc)) / 100) * 100 : 0,
    exp: months.length ? Math.round(median(months.map(m => m.exp)) / 100) * 100 : 0,
  };
}
function getForecast() {
  if (!S.forecast) {
    const b = historyBase();
    S.forecast = { salary: b.inc, raise: 2, other: 0, expenses: b.exp, inflation: 2, yield: 1.5, events: [] };
  }
  return S.forecast;
}
/** Simulation mois par mois sur 60 mois. Prudent : pas d'augmentation, dépenses +10 %, rendement divisé par 2. */
function simulate(f, prudent = false) {
  let nw = netWorth(today());
  const start = monthOf(today());
  const pts = [];
  let interest = 0, negAt = null;
  for (let i = 1; i <= 60; i++) {
    const ym = addMonths(start, i);
    const y = Math.floor((i - 1) / 12);
    const yv = (f.years || {})[ym.slice(0, 4)] || {};
    const inc = (yv.inc ?? f.salary * Math.pow(1 + (prudent ? 0 : f.raise) / 100, y)) + f.other;
    const exp = (yv.exp ?? f.expenses * Math.pow(1 + f.inflation / 100, y)) * (prudent ? 1.1 : 1);
    const it = nw > 0 ? nw * (f.yield / (prudent ? 2 : 1)) / 100 / 12 : 0;
    const ev = f.events.filter(e => e.month === ym).reduce((s, e) => s + e.amount, 0);
    nw += it + inc - exp + ev;
    interest += it;
    if (nw < 0 && !negAt) negAt = ym;
    pts.push({ m: ym, v: Math.round(nw) });
  }
  return { pts, interest: Math.round(interest), negAt };
}
function forecastChart(series) {
  const W = 360, H = 200, L = 52, R = 10, T = 12, B = 24;
  const all = series.flatMap(s => s.pts.map(p => p.v)).concat([series[0].start]);
  let lo = Math.min(0, ...all), hi = Math.max(...all);
  if (hi === lo) hi = lo + 100000;
  const step = niceStep((hi - lo) / 4);
  lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
  const n = series[0].pts.length;
  const x = i => L + (W - L - R) * (i / n);
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Prévision du patrimoine sur 5 ans"><g class="grid">`;
  for (let v = lo; v <= hi + 1; v += step) s += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmtAxis(v))}</text>`;
  s += '</g>';
  if (lo < 0) s += `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" style="stroke:var(--text-2);stroke-width:1"/>`;
  series[0].pts.forEach((p, i) => { if (p.m.endsWith('-01')) s += `<text x="${x(i + 1)}" y="${H - 6}" text-anchor="middle">${p.m.slice(0, 4)}</text>`; });
  for (const se of series) {
    const d = `M${x(0)},${y(se.start)}` + se.pts.map((p, i) => `L${x(i + 1).toFixed(1)},${y(p.v).toFixed(1)}`).join('');
    s += `<path d="${d}" style="fill:none;stroke:${se.color};stroke-width:2;stroke-linejoin:round;stroke-linecap:round${se.dashed ? ';stroke-dasharray:5 4' : ''}"/>`;
  }
  const cols = [];
  series[0].pts.forEach((p, i) => {
    s += `<g class="hl" data-i="${i}" opacity="0"><line x1="${x(i + 1)}" x2="${x(i + 1)}" y1="${T}" y2="${H - B}" style="stroke:var(--text-2);stroke-dasharray:3 3"/>` +
      series.map(se => `<circle cx="${x(i + 1)}" cy="${y(se.pts[i].v)}" r="4.5" style="fill:${se.color};stroke:var(--surface);stroke-width:2"/>`).join('') + '</g>';
    const half = (W - L - R) / n / 2;
    cols.push({ i, x0: x(i + 1) - half, x1: x(i + 1) + half, cx: x(i + 1), ty: Math.min(...series.map(se => y(se.pts[i].v))),
      html: `<b>${esc(monthLabel(p.m))}</b>` + series.map(se => `<br>${esc(se.name)} : ${esc(fmt0(se.pts[i].v))}`).join('') });
  });
  s += '</svg>';
  const wrap = h('div', { class: 'chart' });
  wrap.innerHTML = s;
  attachTip(wrap, wrap.firstChild, cols, W, H);
  return h('div', null,
    h('div', { class: 'legend' }, series.map(se => h('span', null, h('i', { style: `background:${se.color};${se.dashed ? 'opacity:.6' : ''}` }), se.name))),
    wrap);
}

function forecastView() {
  const f = getForecast();
  const base = historyBase();
  const results = h('div');
  const euro = (key, label, hint) => {
    const inp = h('input', { type: 'text', inputmode: 'decimal', value: (f[key] / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 }).replace(/\s/g, ' ') });
    inp.addEventListener('input', () => { const v = parseAmount(inp.value.replace(/\s/g, '')); if (v != null) { f[key] = Math.abs(v); save(); drawResults(); } });
    return h('label', { class: 'f', style: 'margin:8px 0' }, h('span', null, label), inp, hint && h('span', { class: 'muted small', style: 'display:block;margin-top:3px' }, hint));
  };
  const percent = (key, label) => {
    const inp = h('input', { type: 'text', inputmode: 'decimal', value: String(f[key]).replace('.', ',') });
    inp.addEventListener('input', () => { const v = parseFloat(inp.value.replace(',', '.')); if (isFinite(v) && v > -50 && v < 100) { f[key] = v; save(); drawResults(); } });
    return h('label', { class: 'f', style: 'margin:8px 0' }, h('span', null, label), inp);
  };

  // Événements ponctuels
  const evList = h('div');
  function drawEvents() {
    evList.innerHTML = '';
    [...f.events].sort((a, b) => a.month.localeCompare(b.month)).forEach(e => evList.append(h('div', { class: 'row between', style: 'padding:8px 0;border-bottom:1px solid var(--border)' },
      h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, e.label || 'Événement'), h('div', { class: 'muted small' }, monthLabel(e.month))),
      h('span', { class: 'num ' + (e.amount > 0 ? 'pos' : ''), style: 'font-weight:600' }, fmtSigned(e.amount)),
      h('button', { class: 'btn sm', 'aria-label': 'Retirer', onclick: () => { f.events = f.events.filter(x => x !== e); save(); drawEvents(); drawResults(); } }, '✕'))));
  }
  drawEvents();
  const evLabel = h('input', { type: 'text', placeholder: 'Ex. Achat voiture, prime…' });
  const evAmount = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'Montant €' });
  const evMonth = h('input', { type: 'month', value: addMonths(monthOf(today()), 12) });
  const evType = h('select', null, h('option', { value: '-1' }, 'Dépense'), h('option', { value: '1' }, 'Rentrée d\'argent'));

  // Année par année : remplace le calcul automatique (augmentation / inflation) pour l'année choisie
  f.years ||= {};
  const fyMonths = Array.from({ length: 60 }, (_, i) => addMonths(monthOf(today()), i + 1));
  const fyYears = [...new Set(fyMonths.map(m => m.slice(0, 4)))];
  const yearAuto = y => {
    const i = fyMonths.findIndex(m => m.startsWith(y)) + 1, k = Math.floor((i - 1) / 12);
    return { inc: f.salary * Math.pow(1 + f.raise / 100, k), exp: f.expenses * Math.pow(1 + f.inflation / 100, k) };
  };
  const yCells = {};
  const yearInput = (y, key) => {
    const cur = (f.years[y] || {})[key];
    const inp = h('input', { type: 'text', inputmode: 'decimal', value: cur == null ? '' : euroVal(cur), style: 'min-height:38px;padding:6px 8px;font-size:15px;text-align:right' });
    inp.addEventListener('change', () => {
      const raw = inp.value.trim();
      const v = raw === '' ? null : parseAmount(raw.replace(/\s/g, ''));
      if (raw !== '' && v == null) return;
      const o = f.years[y] || {};
      if (v == null) delete o[key]; else { o[key] = Math.abs(v); inp.value = euroVal(o[key]); }
      if (o.inc == null && o.exp == null) delete f.years[y]; else f.years[y] = o;
      save(); drawResults();
    });
    return inp;
  };
  const yearTable = h('div', null,
    h('div', { class: 'section-title', style: 'margin-top:14px' }, '📅 Année par année (optionnel)'),
    h('p', { class: 'muted small', style: 'margin:0 0 6px' }, 'Salaire et dépenses par mois pour une année précise (ex. alternance puis embauche, vie chez tes parents puis loyer). Case vide = calcul automatique avec l\'augmentation et l\'inflation.'),
    h('div', { style: 'display:grid;grid-template-columns:48px 1fr 1fr;gap:6px;padding-bottom:4px' }, h('span'), h('span', { class: 'muted small' }, 'Salaire / mois'), h('span', { class: 'muted small' }, 'Dépenses / mois')),
    fyYears.map(y => {
      const inc = yearInput(y, 'inc'), exp = yearInput(y, 'exp');
      yCells[y] = { inc, exp };
      return h('div', { style: 'display:grid;grid-template-columns:48px 1fr 1fr;gap:6px;align-items:center;padding:3px 0' }, h('b', null, y), inc, exp);
    }));

  function drawResults() {
    for (const y of fyYears) { const a = yearAuto(y); yCells[y].inc.placeholder = euroVal(Math.round(a.inc / 100) * 100); yCells[y].exp.placeholder = euroVal(Math.round(a.exp / 100) * 100); }
    results.innerHTML = '';
    const start = netWorth(today());
    const main = simulate(f), safe = simulate(f, true);
    const at = (r, i) => r.pts[i - 1].v;
    const y1 = (f.years || {})[fyMonths[0].slice(0, 4)] || {};
    const inc1 = (y1.inc ?? f.salary) + f.other, exp1 = y1.exp ?? f.expenses;
    const monthlySave = inc1 - exp1;
    const rate = inc1 > 0 ? monthlySave / inc1 : null;
    results.append(...[
      h('div', { class: 'kpi hero', style: 'margin-top:12px' },
        h('div', { class: 'label' }, `Patrimoine estimé en ${monthLabel(main.pts[59].m)}`),
        h('div', { class: 'value num' }, fmt0(at(main, 60))),
        h('div', { class: 'sub' }, `Scénario prudent : ${fmt0(at(safe, 60))} · aujourd'hui : ${fmt0(start)}`)),
      h('div', { class: 'kpis' },
        h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Dans 1 an'), h('div', { class: 'value num' }, fmt0(at(main, 12))), h('div', { class: 'sub' }, 'prudent : ' + fmt0(at(safe, 12)))),
        h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Dans 3 ans'), h('div', { class: 'value num' }, fmt0(at(main, 36))), h('div', { class: 'sub' }, 'prudent : ' + fmt0(at(safe, 36)))),
        h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Épargne par mois'), h('div', { class: 'value num ' + (monthlySave >= 0 ? 'pos' : '') }, fmtSigned(monthlySave).replace(/,00/, '')), h('div', { class: 'sub' }, rate == null ? 'la 1re année' : `${pct(rate)} des revenus, la 1re année`)),
        h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Intérêts sur 5 ans'), h('div', { class: 'value num' }, fmt0(main.interest)), h('div', { class: 'sub' }, `à ${String(f.yield).replace('.', ',')} % par an`))),
      main.negAt && h('div', { class: 'card', style: 'border-left:4px solid var(--critical)' }, statusChip('critical', `Patrimoine négatif à partir de ${monthLabel(main.negAt)}`),
        h('div', { class: 'muted small', style: 'margin-top:4px' }, 'Avec ces hypothèses, tes dépenses dépassent tes revenus. Réduis les dépenses prévues ou revois tes événements.')),
      !main.negAt && safe.negAt && h('div', { class: 'card', style: 'border-left:4px solid var(--warning)' }, statusChip('warning', `Dans le scénario prudent, patrimoine négatif dès ${monthLabel(safe.negAt)}`)),
      h('div', { class: 'card' }, h('h2', null, 'Évolution prévue ', h('span', { class: 'muted' }, '· 5 ans')),
        forecastChart([
          { name: 'Prévu', pts: main.pts, start, color: 'var(--series-1)' },
          { name: 'Prudent', pts: safe.pts, start, color: 'var(--series-2)', dashed: true }]),
        h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Prudent = pas d\'augmentation de salaire, dépenses 10 % plus élevées, rendement divisé par deux.'))].filter(Boolean));
    // Objectifs d'épargne
    const goals = S.goals.filter(g => g.type === 'saving');
    if (goals.length) results.append(h('div', { class: 'card' }, h('h2', null, '🎯 Tes objectifs d\'épargne'),
      goals.map(g => {
        const { cur } = goalProgress(g);
        let txt;
        if (cur >= g.target) txt = statusChip('good', 'Déjà atteint');
        else {
          const hit = main.pts.find(p => cur + (p.v - start) >= g.target);
          const late = hit && g.deadline && hit.m > monthOf(g.deadline);
          txt = hit ? statusChip(late ? 'warning' : 'good', `Atteint vers ${monthLabel(hit.m)}${late ? ' (après l\'échéance)' : ''}`) : statusChip('critical', 'Pas atteint d\'ici 5 ans');
        }
        return h('div', { class: 'row between', style: 'padding:8px 0;border-bottom:1px solid var(--border);gap:10px' }, h('span', { class: 'ellipsis' }, `${g.emoji || '🎯'} ${g.name} · ${fmt0(g.target)}`), txt);
      }),
      h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Estimation si toute ton épargne mensuelle va vers cet objectif.')));
    results.append(h('p', { class: 'muted small', style: 'text-align:center' }, 'Projection indicative, basée sur tes hypothèses : ce n\'est pas un conseil financier.'));
  }

  const out = [
    h('button', { class: 'btn sm', style: 'margin-top:4px', onclick: () => go('home') }, '‹ Retour'),
    h('details', { class: 'card', open: !S.forecastSeen },
      h('summary', null, h('b', null, '⚙️ Mes hypothèses')),
      base.n > 0 && h('div', { class: 'note', style: 'margin:10px 0' },
        `D'après tes ${base.n} derniers mois : revenu médian ${fmt0(base.inc)}, dépenses médianes ${fmt0(base.exp)}. `,
        h('a', { href: '#', onclick: e => { e.preventDefault(); f.salary = base.inc; f.other = 0; f.expenses = base.exp; save(); refresh(); } }, 'Reprendre ces valeurs')),
      h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:0 10px' },
        euro('salary', 'Salaire net / mois aujourd\'hui (€)'), percent('raise', 'Augmentation / an (%)'),
        euro('expenses', 'Dépenses / mois aujourd\'hui (€)'), percent('inflation', 'Hausse des dépenses / an (%)'),
        euro('other', 'Autres revenus / mois (€)'), percent('yield', 'Rendement épargne / an (%)')),
      yearTable,
      h('div', { class: 'section-title', style: 'margin-top:14px' }, 'Grosses dépenses ou rentrées prévues'),
      evList,
      h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:10px' },
        evLabel, evAmount, evType, evMonth),
      h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => {
        const v = parseAmount(evAmount.value);
        if (!v || !evMonth.value) { toast('Indique un montant et un mois.'); return; }
        f.events.push({ id: uid(), label: evLabel.value.trim(), amount: Math.abs(v) * +evType.value, month: evMonth.value });
        evLabel.value = ''; evAmount.value = '';
        save(); drawEvents(); drawResults();
      } }, '＋ Ajouter cet événement')),
    results,
  ];
  S.forecastSeen = true; save();
  drawResults();
  return out;
}

function forecastCard() {
  const f = getForecast();
  const r = simulate(f);
  const v = r.pts[59].v;
  return h('div', { class: 'card', style: 'cursor:pointer', onclick: () => go('forecast') },
    h('div', { class: 'row between' },
      h('div', null, h('h2', { style: 'margin:0' }, '📈 Prévision à 5 ans'),
        h('div', { class: 'muted small' }, `Patrimoine estimé en ${monthLabel(r.pts[59].m)}`)),
      h('div', { style: 'text-align:right' }, h('div', { class: 'num', style: 'font-size:20px;font-weight:700' }, fmt0(v)), h('div', { class: 'muted small' }, 'Ajuster ›'))));
}

/* =====================================================================
 * Mes abonnements : liste des prélèvements réguliers, à garder / résilier
 * ===================================================================== */
const SUB_STATUS = {
  keep: { label: '✓ Je garde', short: 'Gardé' },
  tocancel: { label: '✂️ À résilier', short: 'À résilier' },
  cancelled: { label: '🚫 Résilié', short: 'Résilié' },
};
const subOf = r => (S.subs || {})[r.id] || null;
function setSub(r, status) {
  S.subs ||= {};
  const cur = S.subs[r.id];
  if (cur && cur.status === status) delete S.subs[r.id];
  else S.subs[r.id] = { status, at: today() };
  save(); refresh();
  if (S.subs[r.id] && status === 'cancelled') toast('🚫 Noté comme résilié : tu seras alertée si un nouveau prélèvement arrive.', 4000);
}
function subsView() {
  const { recurring, hiddenSubs } = fraudScan();
  const active = recurring.filter(r => r.active), stopped = recurring.filter(r => !r.active);
  const monthly = active.reduce((s, r) => s + r.monthly, 0);
  const toCancel = active.filter(r => subOf(r)?.status === 'tocancel');
  const unchecked = active.filter(r => !subOf(r));
  const card = r => {
    const c = cat(r.categoryId), a = acc(r.accountId), st = subOf(r);
    const stillCharged = st?.status === 'cancelled' && r.last > st.at;
    return h('div', { class: 'card', style: stillCharged ? 'border-left:4px solid var(--critical)' : (st?.status === 'tocancel' ? 'border-left:4px solid var(--warning)' : null) },
      h('div', { class: 'row', style: 'gap:12px' },
        h('div', { class: 'emoji' }, c ? c.emoji : '🔁'),
        h('div', { class: 'grow' }, h('div', { class: 'ellipsis', style: 'font-weight:600' }, r.label),
          h('div', { class: 'muted small' }, `${r.period.label} · ${a ? a.name : ''} · depuis ${new Date(r.first + 'T12:00').toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })}`)),
        h('div', { style: 'text-align:right' }, h('div', { class: 'num', style: 'font-weight:700' }, fmt(r.amount)), h('div', { class: 'muted small' }, `${fmt0(r.monthly * 12)}/an`))),
      h('div', { class: 'muted small', style: 'margin-top:6px' },
        r.active ? `Dernier prélèvement le ${new Date(r.last + 'T12:00').toLocaleDateString('fr-FR')} · prochain vers le ${new Date(r.next + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long' })}`
          : `Dernier prélèvement le ${new Date(r.last + 'T12:00').toLocaleDateString('fr-FR')}`,
        r.amount > r.base * 1.1 ? ` · ⚠️ en hausse (avant ${fmt(Math.round(r.base))})` : ''),
      stillCharged && h('div', { style: 'margin-top:6px' }, statusChip('critical', `Encore prélevé le ${new Date(r.last + 'T12:00').toLocaleDateString('fr-FR')} alors que tu l'as résilié le ${new Date(st.at + 'T12:00').toLocaleDateString('fr-FR')}`)),
      h('div', { style: 'display:flex;gap:6px;margin-top:10px' }, Object.entries(SUB_STATUS).map(([k, v]) =>
        h('button', { class: 'btn sm' + (st?.status === k ? ' primary' : ''), style: 'flex:1;padding:7px 2px;font-size:13px', onclick: () => setSub(r, k) }, v.label))),
      h('div', { style: 'display:flex;gap:6px;margin-top:6px' },
        h('button', { class: 'btn sm', style: 'flex:1;padding:7px 2px;font-size:13px', onclick: () => { txFilter = { q: r.key.split(' ')[0], acc: r.accountId, cat: '', month: '' }; go('tx'); } }, 'Voir les prélèvements'),
        h('button', { class: 'btn sm', style: 'flex:1;padding:7px 2px;font-size:13px', onclick: () => {
          S.subs ||= {}; S.subs[r.id] = { status: 'notsub', at: today() }; save(); refresh();
          toast('🙅 Retiré des abonnements (récupérable en bas de la page)');
        } }, '🙅 Pas un abonnement')));
  };
  return [
    h('button', { class: 'btn sm', style: 'margin-top:4px', onclick: () => go('home') }, '‹ Retour'),
    h('div', { class: 'kpis' },
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, `${active.length} abonnement${active.length > 1 ? 's' : ''} actif${active.length > 1 ? 's' : ''}`), h('div', { class: 'value num' }, fmt0(monthly)), h('div', { class: 'sub' }, 'par mois')),
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Par an'), h('div', { class: 'value num' }, fmt0(monthly * 12)), h('div', { class: 'sub' }, unchecked.length ? `${unchecked.length} à vérifier` : 'tous vérifiés ✓'))),
    toCancel.length > 0 && h('div', { class: 'card', style: 'border-left:4px solid var(--warning)' },
      statusChip('warning', `${toCancel.length} à résilier`),
      h('div', { class: 'small', style: 'margin-top:4px' }, `En les résiliant, tu économiserais ${fmt0(toCancel.reduce((s, r) => s + r.monthly, 0) * 12)} par an. Une fois fait, marque-les « Résilié » : l'appli te préviendra s'ils sont encore prélevés.`)),
    h('p', { class: 'muted small' }, 'Détectés automatiquement : dépenses chez le même bénéficiaire, au même jour du mois (à 2 jours près), au moins 2 mois d\'affilée, avec un montant égal ou en hausse. Passe-les en revue : est-ce que tu les utilises encore tous ?'),
    active.length ? active.map(card) : h('div', { class: 'empty' }, h('div', { class: 'big' }, '🔁'), 'Aucun abonnement détecté pour l\'instant. Importe quelques mois de relevés pour qu\'ils apparaissent.'),
    stopped.length > 0 && [h('div', { class: 'section-title' }, 'Semblent arrêtés'), stopped.map(card)],
    hiddenSubs.length > 0 && h('details', { class: 'card', style: 'margin-top:18px' },
      h('summary', null, `🙅 Retirés car ce ne sont pas des abonnements (${hiddenSubs.length})`),
      h('ul', { class: 'list' }, hiddenSubs.map(r => h('li', { style: 'cursor:default' },
        h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, r.label), h('div', { class: 'muted small' }, `${fmt(r.amount)} · ${(acc(r.accountId) || {}).name || ''}`)),
        h('button', { class: 'btn sm', onclick: () => { delete S.subs[r.id]; save(); refresh(); toast('Remis dans les abonnements'); } }, 'Remettre'))))),
  ];
}

/** Barres divergentes : revenus − dépenses de chaque mois (au-dessus de 0 = épargné, en dessous = déficit). */
function diffChart(months) {
  const data = months.map(m => { const st = monthStats(m); return { m, v: st.net, inc: st.inc, exp: st.exp }; });
  const W = 360, H = 190, L = 50, R = 6, T = 10, B = 24;
  const mx = Math.max(1, ...data.map(d => Math.abs(d.v)));
  const step = niceStep(mx / 2);
  const hi = Math.max(step, Math.ceil(Math.max(0, ...data.map(d => d.v)) / step) * step);
  const lo = Math.min(0, Math.floor(Math.min(0, ...data.map(d => d.v)) / step) * step);
  const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
  const cw = (W - L - R) / data.length, bw = Math.max(4, Math.min(16, cw - 8));
  let s = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Différence revenus moins dépenses par mois"><g class="grid">`;
  for (let v = lo; v <= hi + 1; v += step) s += `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${esc(fmtAxis(v))}</text>`;
  s += '</g>';
  const cols = [];
  data.forEach((d, i) => {
    const cx = L + i * cw + cw / 2, x0 = cx - bw / 2;
    s += `<rect class="hl" data-i="${i}" x="${L + i * cw + 1}" y="${T}" width="${cw - 2}" height="${H - T - B}" rx="6" style="fill:var(--surface-2)" opacity="0"/>`;
    if (d.v > 0) s += `<path d="${barPath(x0, y(d.v), bw, y(0), 4)}" style="fill:#00b894"/>`;
    else if (d.v < 0) { const top = y(0), bot = y(d.v), r = Math.min(4, bw / 2, bot - top); s += `<path d="M${x0},${top}V${bot - r}Q${x0},${bot} ${x0 + r},${bot}H${x0 + bw - r}Q${x0 + bw},${bot} ${x0 + bw},${bot - r}V${top}Z" style="fill:var(--critical)"/>`; }
    if (cw > 22 || i % 2 === (data.length - 1) % 2) s += `<text x="${cx}" y="${H - 6}" text-anchor="middle">${esc(monthShort(d.m))}</text>`;
    cols.push({ i, x0: L + i * cw, x1: L + (i + 1) * cw, cx, ty: Math.min(y(d.v), y(0)),
      html: `<b>${esc(monthLabel(d.m))}</b><br>Revenus : ${esc(fmt0(d.inc))}<br>Dépenses : ${esc(fmt0(d.exp))}<br>Différence : <b>${esc(fmtSigned(d.v))}</b>` });
  });
  s += `<line x1="${L}" x2="${W - R}" y1="${y(0)}" y2="${y(0)}" style="stroke:var(--text-2);stroke-width:1"/></svg>`;
  const wrap = h('div', { class: 'chart' });
  wrap.innerHTML = s;
  attachTip(wrap, wrap.firstChild, cols, W, H);
  const withData = data.filter(d => d.inc || d.exp);
  const total = withData.reduce((a, d) => a + d.v, 0);
  const pos = withData.filter(d => d.v >= 0).length;
  return h('div', null,
    h('div', { class: 'legend' },
      h('span', null, h('i', { style: 'background:#00b894' }), 'Épargné (revenus > dépenses)'),
      h('span', null, h('i', { style: 'background:var(--critical)' }), 'Déficit')),
    wrap,
    withData.length > 0 && h('div', { class: 'kpis', style: 'margin:10px 0 0' },
      h('div', { class: 'kpi', style: 'padding:10px 12px' }, h('div', { class: 'label' }, `Total sur ${withData.length} mois`), h('div', { class: 'value num ' + (total >= 0 ? 'pos' : ''), style: 'font-size:18px' }, fmtSigned(Math.round(total / 100) * 100).replace(/,00/, ''))),
      h('div', { class: 'kpi', style: 'padding:10px 12px' }, h('div', { class: 'label' }, 'Mois dans le vert'), h('div', { class: 'value num', style: 'font-size:18px' }, `${pos} / ${withData.length}`),
        h('div', { class: 'sub' }, 'moyenne ' + fmtSigned(Math.round(total / withData.length / 100) * 100).replace(/,00/, '') + '/mois'))));
}

function homeView() {
  const st = monthStats(curMonth);
  const isCur = curMonth === monthOf(today());
  const end = isCur ? today() : lastDay(curMonth);
  const nw = netWorth(end);
  const nwPrev = netWorth(lastDay(addMonths(curMonth, -1)));
  const out = [monthNav(refresh)];

  if (!S.transactions.length) {
    out.push(h('div', { class: 'card' },
      h('h2', null, '👋 Pour bien démarrer'),
      h('ol', { style: 'margin:0;padding-left:20px;line-height:1.8' },
        h('li', null, 'Crée tes comptes et indique leur solde (', h('a', { href: '#', onclick: e => { e.preventDefault(); go('settings'); } }, 'Réglages'), ')'),
        h('li', null, 'Importe un relevé PDF ou CSV (', h('a', { href: '#', onclick: e => { e.preventDefault(); go('import'); } }, 'Importer'), ')'),
        h('li', null, 'Ou ajoute un mouvement avec le bouton +'),
        h('li', null, 'Fixe-toi des objectifs 🎯'))));
  }

  out.push(h('div', { class: 'kpi hero', style: 'margin-top:12px' },
    h('div', { class: 'label' }, isCur ? 'Patrimoine total aujourd\'hui' : 'Patrimoine fin ' + monthLabel(curMonth)),
    h('div', { class: 'value num' }, fmt(nw)),
    h('div', { class: 'sub' }, h('span', { class: nw - nwPrev >= 0 ? 'pos' : '' }, fmtSigned(nw - nwPrev)), ' depuis le mois précédent')));

  out.push(h('div', { class: 'kpis' },
    h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Revenus'), h('div', { class: 'value num pos' }, fmt0(st.inc))),
    h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Dépenses'), h('div', { class: 'value num' }, fmt0(st.exp))),
    h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Revenus − dépenses'), h('div', { class: 'value num ' + (st.net >= 0 ? 'pos' : '') }, fmtSigned(Math.round(st.net / 100) * 100).replace(/,00/, ''))),
    h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Taux d\'épargne'), h('div', { class: 'value num' }, st.rate == null ? '—' : pct(st.rate)),
      h('div', { class: 'sub' }, 'part des revenus gardée'))));

  if (S.transactions.length) out.push(fraudCard());

  const unc = uncategorized().length;
  if (unc) out.push(h('div', { class: 'card', style: 'cursor:pointer', onclick: () => { txFilter = { q: '', acc: '', cat: '__none', month: '' }; go('tx'); } },
    h('div', { class: 'row between' }, h('div', null, '🏷️ ', h('b', null, unc), ` mouvement${unc > 1 ? 's' : ''} à catégoriser`), h('span', { class: 'muted' }, '›'))));

  // Comptes
  out.push(h('div', { class: 'card' },
    h('h2', null, 'Mes comptes'),
    h('ul', { class: 'list' }, S.accounts.filter(a => isOpen(a, end)).map(a => {
      const b = balanceOf(a.id, end);
      return h('li', { onclick: () => { txFilter = { q: '', acc: a.id, cat: '', month: '' }; go('tx'); } },
        h('div', { class: 'emoji' }, accEmoji(a)),
        h('div', { class: 'grow ellipsis' }, a.name, h('div', { class: 'muted small' }, (ACCOUNT_TYPES[a.type] || ACCOUNT_TYPES.autre).label)),
        h('div', { class: 'num', style: 'font-weight:600' }, fmt(b)));
    }))));

  // Plafonds du mois
  const caps = S.goals.filter(g => g.type === 'cap');
  if (caps.length) out.push(h('div', { class: 'card' }, h('h2', null, 'Plafonds du mois'), caps.map(g => capRow(g, curMonth))));

  out.push(breakdownCard('expense', st));
  out.push(breakdownCard('income', st));

  // Graphiques 12 mois
  const months = Array.from({ length: 12 }, (_, i) => addMonths(curMonth, i - 11));
  out.push(h('div', { class: 'card' }, h('h2', null, 'Revenus et dépenses ', h('span', { class: 'muted' }, '· 12 mois')), incomeExpenseChart(months)));
  out.push(h('div', { class: 'card' }, h('h2', null, 'Différence revenus − dépenses ', h('span', { class: 'muted' }, '· 12 mois')), diffChart(months)));
  if (S.transactions.length) out.push(forecastCard());
  out.push(h('div', { class: 'card' }, h('h2', null, 'Évolution du patrimoine ', h('span', { class: 'muted' }, '· 12 mois')),
    lineChart(months.map(m => ({ m, v: netWorth(m === monthOf(today()) ? today() : lastDay(m)) })), 'Évolution du patrimoine')));

  // Moyennes
  const last6 = Array.from({ length: 6 }, (_, i) => monthStats(addMonths(curMonth, -i)));
  const withData = last6.filter(m => m.inc || m.exp);
  if (withData.length >= 2) {
    const medInc = median(withData.map(m => m.inc));
    const avgExp = withData.reduce((s, m) => s + m.exp, 0) / withData.length;
    out.push(h('div', { class: 'kpis' },
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Revenu médian'), h('div', { class: 'value num' }, fmt0(medInc)), h('div', { class: 'sub' }, `sur ${withData.length} mois`)),
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Dépenses moyennes'), h('div', { class: 'value num' }, fmt0(avgExp)), h('div', { class: 'sub' }, `sur ${withData.length} mois`))));
  }
  return out;
}

/* =====================================================================
 * Mouvements
 * ===================================================================== */
let txFilter = { q: '', acc: '', cat: '', month: '' };
let txLimit = 150;

function txMatches(t) {
  const f = txFilter;
  if (f.acc && t.accountId !== f.acc && t.toAccountId !== f.acc) return false;
  if (f.month && monthOf(t.date) !== f.month) return false;
  if (f.cat === '__none' && (t.type === 'transfer' || t.categoryId)) return false;
  if (f.cat === '__transfer' && t.type !== 'transfer') return false;
  if (f.cat && !f.cat.startsWith('__') && t.categoryId !== f.cat) return false;
  if (f.q) {
    const q = norm(f.q);
    const c = cat(t.categoryId);
    const hay = norm(`${t.label} ${t.note || ''} ${c ? c.name : ''} ${(t.amount / 100).toFixed(2).replace('.', ',')}`);
    if (!hay.includes(q)) return false;
  }
  return true;
}
function txItem(t) {
  const c = cat(t.categoryId), a = acc(t.accountId);
  let emoji, sub, amtEl;
  if (t.type === 'transfer') {
    const to = acc(t.toAccountId);
    emoji = '↔️';
    sub = `${a ? a.name : '?'} → ${to ? to.name : '?'}`;
    let sign = 0;
    if (txFilter.acc === t.accountId) sign = -1; else if (txFilter.acc === t.toAccountId) sign = 1;
    amtEl = h('div', { class: 'num muted' }, sign ? fmtSigned(sign * t.amount) : fmt(t.amount));
  } else {
    emoji = c ? c.emoji : '🏷️';
    sub = `${c ? c.name : 'À catégoriser'} · ${a ? a.name : '?'}`;
    amtEl = h('div', { class: 'num ' + (t.type === 'income' ? 'pos' : 'neg'), style: 'font-weight:600' }, fmtSigned(t.type === 'income' ? t.amount : -t.amount));
  }
  return h('li', { onclick: () => txForm(t) },
    h('div', { class: 'emoji', style: !c && t.type !== 'transfer' ? 'outline:2px dashed var(--border)' : null }, emoji),
    h('div', { class: 'grow' }, h('div', { class: 'ellipsis' }, t.label || '(sans libellé)'), h('div', { class: 'muted small ellipsis' }, sub)),
    amtEl);
}
function txView() {
  const listBox = h('div');
  const months = [...new Set(S.transactions.map(t => monthOf(t.date)))].sort().reverse();
  const sel = (key, opts) => h('select', { onchange: e => { txFilter[key] = e.target.value; txLimit = 150; draw(); }, value: txFilter[key] }, opts);
  const search = h('input', { type: 'search', placeholder: '🔎 Rechercher (libellé, montant, note…)', value: txFilter.q, oninput: e => { txFilter.q = e.target.value; txLimit = 150; draw(); } });
  const filters = h('div', { class: 'card', style: 'padding:12px' },
    search,
    h('div', { style: 'display:grid;grid-template-columns:1fr 1fr 1fr;gap:8px;margin-top:8px' },
      sel('acc', [h('option', { value: '' }, 'Tous comptes'), ...S.accounts.map(a => h('option', { value: a.id }, a.name + (a.closedAt ? ' (clôturé)' : '')))]),
      sel('cat', [h('option', { value: '' }, 'Toutes catég.'), h('option', { value: '__none' }, '🏷️ À catégoriser'), h('option', { value: '__transfer' }, '↔️ Virements'),
        ...[...S.categories].sort(byName).map(c => h('option', { value: c.id }, `${c.emoji} ${c.name}`))]),
      sel('month', [h('option', { value: '' }, 'Tous les mois'), ...months.map(m => h('option', { value: m }, monthLabel(m)))])));

  function draw() {
    listBox.innerHTML = '';
    const items = S.transactions.filter(txMatches).sort((a, b) => b.date.localeCompare(a.date) || (b.created || 0) - (a.created || 0));
    let inc = 0, exp = 0;
    for (const t of items) { if (t.type === 'income') inc += t.amount; else if (t.type === 'expense') exp += t.amount; }
    listBox.append(h('div', { class: 'muted small', style: 'margin:4px 4px 0' },
      `${items.length} mouvement${items.length > 1 ? 's' : ''}`, items.length ? ` · entrées ${fmt0(inc)} · sorties ${fmt0(exp)}` : ''));
    if (!items.length) {
      listBox.append(h('div', { class: 'empty' }, h('div', { class: 'big' }, '🗂️'), S.transactions.length ? 'Aucun mouvement ne correspond aux filtres.' : 'Aucun mouvement pour l\'instant. Ajoute-en avec + ou importe un relevé.'));
      return;
    }
    let lastDay = null, ul = null;
    for (const t of items.slice(0, txLimit)) {
      if (t.date !== lastDay) {
        lastDay = t.date;
        listBox.append(h('div', { class: 'day-head' }, dayLabel(t.date)));
        ul = h('ul', { class: 'list card', style: 'margin:0;padding:2px 14px' });
        listBox.append(ul);
      }
      ul.append(txItem(t));
    }
    if (items.length > txLimit) listBox.append(h('button', { class: 'btn block', style: 'margin-top:12px', onclick: () => { txLimit += 300; draw(); } }, `Afficher plus (${items.length - txLimit} restants)`));
  }
  draw();
  const active = txFilter.acc || txFilter.cat || txFilter.month || txFilter.q;
  const unc = uncategorized().length;
  return [
    unc > 0 && h('button', { class: 'btn primary block', style: 'margin-top:8px', onclick: () => { catLimit = 60; go('categorize'); } }, `🏷️ Catégoriser (${unc} à classer)`),
    filters,
    active && h('button', { class: 'btn sm', onclick: () => { txFilter = { q: '', acc: '', cat: '', month: '' }; refresh(); } }, '✕ Effacer les filtres'),
    listBox];
}

/* =====================================================================
 * Page « Catégoriser » (accessible depuis Mouvements)
 * ===================================================================== */
let catLimit = 60;
/** Suggestion d'une règle, seulement si elle est valable pour ce mouvement. */
function validSuggestion(t) {
  const tg = suggest(t.label);
  if (tg.startsWith('c:')) { const c = cat(tg.slice(2)); return c && c.kind === t.type ? tg : ''; }
  if (tg.startsWith('t:')) { const a = acc(tg.slice(2)); return a && a.id !== t.accountId ? tg : ''; }
  return '';
}
/** Classe un mouvement (catégorie ou virement). Renvoie une note pour l'utilisateur, ou ''. */
function classify(t, target) {
  if (target.startsWith('c:')) { t.categoryId = target.slice(2); return ''; }
  if (!target.startsWith('t:')) return '';
  const other = target.slice(2);
  const out = t.type === 'expense';
  Object.assign(t, out ? { type: 'transfer', toAccountId: other, categoryId: null }
                       : { type: 'transfer', toAccountId: t.accountId, accountId: other, categoryId: null });
  // Déjà compté dans un virement existant ? → on supprime ce doublon
  const same = S.transactions.find(x => x !== t && x.type === 'transfer' && x.accountId === t.accountId && x.toAccountId === t.toAccountId
    && x.amount === t.amount && daysApart(x.date, t.date) <= 4);
  if (same) { S.transactions = S.transactions.filter(x => x !== t); return 'déjà compté dans un virement existant'; }
  // L'autre côté existe en simple revenu/dépense sur l'autre compte ? → fusion
  const cp = findCounterpart(other, out ? 'income' : 'expense', t.amount, t.date, [t.id]);
  if (cp) { S.transactions = S.transactions.filter(x => x !== cp); t.importHash2 ||= cp.importHash || null; return `fusionné avec « ${cp.label || 'mouvement'} » sur ${acc(other).name}`; }
  return '';
}
function classifyAndPropagate(t, target) {
  const key = merchantKey(t.label), acc0 = t.accountId, type0 = t.type;
  const notes = [classify(t, target)].filter(Boolean);
  learnRule(t.label, target);
  let n = 0;
  if (key) for (const u of uncategorized()) {
    if (u.accountId === acc0 && u.type === type0 && merchantKey(u.label) === key) {
      const note = classify(u, target); if (note) notes.push(note); n++;
    }
  }
  save();
  toast(`✓ ${targetLabel(target)}` + (n ? ` · +${n} similaire${n > 1 ? 's' : ''}` : '') + (notes.length ? ` · ${notes[0]}` : ''), 3500);
}

function categorizeView() {
  const list = uncategorized().sort((a, b) => b.date.localeCompare(a.date) || (b.created || 0) - (a.created || 0));
  const out = [h('button', { class: 'btn sm', style: 'margin-top:4px', onclick: () => go('tx') }, '‹ Retour aux mouvements')];
  if (!list.length) {
    out.push(h('div', { class: 'empty' }, h('div', { class: 'big' }, '🎉'), h('b', null, 'Tout est catégorisé !'), h('br'), 'Tes indicateurs sont à jour.'),
      h('button', { class: 'btn primary block', onclick: () => go('home') }, 'Voir le tableau de bord'));
    return out;
  }
  const sugg = list.map(t => [t, validSuggestion(t)]).filter(x => x[1]);
  out.push(h('div', { class: 'card' },
    h('b', null, `${list.length} mouvement${list.length > 1 ? 's' : ''} à catégoriser`),
    h('p', { class: 'muted small', style: 'margin:4px 0 0' }, 'Choisis une catégorie : la ligne disparaît et ton choix est retenu pour les mouvements similaires et les prochains imports.'),
    sugg.length > 0 && h('button', { class: 'btn primary block', style: 'margin-top:10px', onclick: () => {
      for (const [t, tg] of sugg) if (uncategorized().includes(t)) classify(t, tg);
      save(); toast(`✨ ${sugg.length} suggestion${sugg.length > 1 ? 's' : ''} appliquée${sugg.length > 1 ? 's' : ''}`); refresh();
    } }, `✨ Appliquer les ${sugg.length} suggestion${sugg.length > 1 ? 's' : ''}`)));

  for (const t of list.slice(0, catLimit)) {
    const a = acc(t.accountId);
    const kind = t.type;
    const s = h('select', null,
      h('option', { value: '' }, '— Choisir une catégorie —'),
      h('optgroup', { label: kind === 'income' ? 'Revenus' : 'Dépenses' },
        S.categories.filter(c => c.kind === kind).sort(byName).map(c => h('option', { value: 'c:' + c.id }, `${c.emoji} ${c.name}`))),
      S.accounts.filter(x => x.id !== t.accountId && isOpen(x, t.date)).length > 0 && h('optgroup', { label: 'Virement entre mes comptes' },
        S.accounts.filter(x => x.id !== t.accountId && isOpen(x, t.date)).map(x => h('option', { value: 't:' + x.id }, `↔ ${kind === 'expense' ? 'vers' : 'depuis'} ${x.name}`))),
      h('option', { value: '__new' }, '＋ Nouvelle catégorie…'));
    s.addEventListener('change', () => {
      let val = s.value;
      if (!val) return;
      if (val === '__new') {
        const name = (prompt('Nom de la nouvelle catégorie :') || '').trim();
        if (!name) { s.value = ''; return; }
        const c = { id: uid(), name, emoji: kind === 'income' ? '💶' : '📦', kind, color: PALETTE[S.categories.length % 8] };
        S.categories.push(c); val = 'c:' + c.id;
      }
      classifyAndPropagate(t, val); refresh();
    });
    const sg = validSuggestion(t);
    out.push(h('div', { class: 'imp' },
      h('div', { class: 'lbl', style: 'cursor:pointer', onclick: () => txForm(t) }, t.label || '(sans libellé)'),
      h('div', { class: 'row between', style: 'margin-top:4px' },
        h('span', { class: 'muted small' }, `${dayLabel(t.date)} · ${a ? a.name : '?'}`),
        h('span', { class: 'amt num ' + (kind === 'income' ? 'pos' : '') }, fmtSigned(kind === 'income' ? t.amount : -t.amount))),
      sg && h('button', { class: 'btn sm', style: 'margin-top:8px;width:100%', onclick: () => { classifyAndPropagate(t, sg); refresh(); } }, `✨ ${targetLabel(sg)} ?`),
      s));
  }
  if (list.length > catLimit) out.push(h('button', { class: 'btn block', style: 'margin-top:12px', onclick: () => { catLimit += 100; refresh(); } }, `Afficher plus (${list.length - catLimit} restants)`));
  return out;
}

function categorySelect(kind, selected) {
  const s = h('select', null,
    h('option', { value: '' }, '— À catégoriser —'),
    S.categories.filter(c => c.kind === kind).sort(byName).map(c => h('option', { value: c.id }, `${c.emoji} ${c.name}`)),
    h('option', { value: '__new' }, '＋ Nouvelle catégorie…'));
  s.value = selected || '';
  s.addEventListener('change', () => {
    if (s.value !== '__new') return;
    const name = (prompt('Nom de la nouvelle catégorie :') || '').trim();
    if (!name) { s.value = ''; return; }
    const c = { id: uid(), name, emoji: kind === 'income' ? '💶' : '📦', kind, color: PALETTE[S.categories.length % 8] };
    S.categories.push(c); save();
    s.insertBefore(h('option', { value: c.id }, `${c.emoji} ${c.name}`), s.lastChild);
    s.value = c.id;
  });
  return s;
}
function accountSelect(selected, exclude, { all = false } = {}) {
  const s = h('select', null, S.accounts.filter(a => a.id !== exclude && (all || isOpen(a) || a.id === selected)).map(a => h('option', { value: a.id }, accLabel(a))));
  if (selected) s.value = selected;
  return s;
}

function txForm(t = null, preset = {}) {
  if (!openAccounts().length && !t) { toast('Aucun compte ouvert : crée ou rouvre un compte dans Réglages.'); return; }
  const isNew = !t;
  const oa = openAccounts();
  let type = t ? t.type : (preset.type || 'expense');
  const amount = h('input', { type: 'text', inputmode: 'decimal', class: 'big num', placeholder: '0,00', value: t ? (t.amount / 100).toFixed(2).replace('.', ',') : '' });
  const date = h('input', { type: 'date', value: t ? t.date : today() });
  const fromAcc = accountSelect(t ? t.accountId : (txFilter.acc && isOpen(acc(txFilter.acc)) ? txFilter.acc : oa[0].id));
  const toAcc = accountSelect(t && t.toAccountId ? t.toAccountId : (oa[1] || oa[0]).id);
  const label = h('input', { type: 'text', placeholder: 'Ex. Courses Carrefour', value: t ? t.label : '' });
  const note = h('input', { type: 'text', placeholder: 'Optionnel', value: t ? (t.note || '') : '' });
  const catBox = h('div');
  const accLabel = h('span', null, 'Compte');
  const toWrap = h('label', { class: 'f' }, h('span', null, 'Vers le compte'), toAcc);
  const catWrap = h('label', { class: 'f' }, h('span', null, 'Catégorie'), catBox);
  let catSel;
  const seg = h('div', { class: 'seg' });
  const TYPES = [['expense', 'Dépense'], ['income', 'Revenu'], ['transfer', 'Virement']];

  function setType(ty) {
    const prevCat = catSel ? catSel.value : (t ? t.categoryId : '');
    type = ty;
    seg.innerHTML = '';
    TYPES.forEach(([k, l]) => seg.append(h('button', { type: 'button', class: k === type ? 'on' : '', onclick: () => setType(k) }, l)));
    catBox.innerHTML = '';
    if (type !== 'transfer') {
      const keep = cat(prevCat) && cat(prevCat).kind === type ? prevCat : '';
      catSel = categorySelect(type, keep);
      catBox.append(catSel);
    }
    catWrap.classList.toggle('hidden', type === 'transfer');
    toWrap.classList.toggle('hidden', type !== 'transfer');
    accLabel.textContent = type === 'transfer' ? 'Depuis le compte' : 'Compte';
  }
  setType(type);

  const err = h('div', { class: 'err' });
  const form = h('form', {
    onsubmit: e => {
      e.preventDefault();
      const v = parseAmount(amount.value);
      if (!v) { err.textContent = 'Indique un montant.'; return; }
      if (!date.value) { err.textContent = 'Indique une date.'; return; }
      if (type === 'transfer' && fromAcc.value === toAcc.value) { err.textContent = 'Choisis deux comptes différents.'; return; }
      const vals = {
        type, amount: Math.abs(v), date: date.value, accountId: fromAcc.value,
        toAccountId: type === 'transfer' ? toAcc.value : null,
        categoryId: type === 'transfer' ? null : (catSel.value && catSel.value !== '__new' ? catSel.value : null),
        label: label.value.trim(), note: note.value.trim(),
      };
      // Déjà enregistré ?
      const same = findSimilar(vals, t ? t.id : null);
      if (same && !confirm(`Un mouvement identique existe déjà (${dayLabel(same.date)} · ${same.label || 'sans libellé'} · ${fmt(same.amount)}).\n\nL'enregistrer quand même ?`)) return;
      // Virement : le mouvement d'en face existe déjà sur l'autre compte ? → on fusionne
      let mergeIds = [];
      if (type === 'transfer') {
        const cps = [];
        const ex = t ? [t.id] : [];
        if (!t || t.accountId !== vals.accountId) { const c = findCounterpart(vals.accountId, 'expense', vals.amount, vals.date, ex); if (c) cps.push(c); }
        if (!t || t.accountId !== vals.toAccountId) { const c = findCounterpart(vals.toAccountId, 'income', vals.amount, vals.date, ex); if (c) cps.push(c); }
        if (cps.length && confirm(`Ce virement apparaît déjà sur l'autre compte :\n${cps.map(c => `• ${acc(c.accountId).name} : ${c.type === 'income' ? '+' : '−'}${fmt(c.amount)} le ${dayLabel(c.date)} (${c.label || 'sans libellé'})`).join('\n')}\n\nLe fusionner avec ce virement pour ne pas le compter deux fois ?`)) mergeIds = cps.map(c => c.id);
      }
      const rec = t || { id: uid(), created: Date.now(), source: 'manual' };
      Object.assign(rec, vals);
      if (mergeIds.length) S.transactions = S.transactions.filter(x => !mergeIds.includes(x.id));
      if (isNew) S.transactions.push(rec);
      else if (rec.source === 'import' && rec.categoryId) learnRule(rec.label, 'c:' + rec.categoryId);
      save(); closeSheet(); refresh();
      toast(isNew ? 'Mouvement ajouté ✅' : 'Mouvement modifié ✅');
    }
  },
    seg,
    h('label', { class: 'f' }, h('span', null, 'Montant (€)'), amount),
    catWrap,
    h('label', { class: 'f' }, accLabel, fromAcc),
    toWrap,
    h('label', { class: 'f' }, h('span', null, 'Date'), date),
    h('label', { class: 'f' }, h('span', null, 'Libellé'), label),
    h('label', { class: 'f' }, h('span', null, 'Note'), note),
    err,
    h('div', { class: 'btns' },
      !isNew && h('button', { type: 'button', class: 'btn danger', onclick: () => {
        if (!confirm('Supprimer ce mouvement ?')) return;
        S.transactions = S.transactions.filter(x => x.id !== t.id); save(); closeSheet(); refresh(); toast('Mouvement supprimé');
      } }, 'Supprimer'),
      h('button', { type: 'submit', class: 'btn primary' }, isNew ? 'Ajouter' : 'Enregistrer')));
  openSheet(isNew ? 'Nouveau mouvement' : 'Modifier le mouvement', form);
  if (isNew) setTimeout(() => amount.focus(), 80);
}

/* =====================================================================
 * Import de relevés (PDF, CSV, OFX) — tout est lu localement
 * ===================================================================== */
let pendingImport = null;
let importAccount = null;

function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  return new Promise((res, rej) => {
    const s = h('script', { src: 'lib/pdf.min.js' });
    s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'lib/pdf.worker.min.js'; res(window.pdfjsLib); };
    s.onerror = () => rej(new Error('Impossible de charger le lecteur PDF.'));
    document.head.append(s);
  });
}

/** Extrait les lignes de texte du PDF, avec la position de chaque morceau. */
async function pdfToLines(buf) {
  const lib = await loadPdfJs();
  let doc, password;
  for (;;) {
    try {
      doc = await lib.getDocument({ data: buf.slice(0), password, isEvalSupported: false, disableFontFace: true, useSystemFonts: false, stopAtErrors: false }).promise;
      break;
    } catch (e) {
      if (e && e.name === 'PasswordException') {
        password = await askPassword('PDF protégé', 'Ce relevé est protégé par un mot de passe (souvent indiqué par ta banque).');
        if (password == null) throw new Error('Import annulé.');
        continue;
      }
      throw e;
    }
  }
  const pages = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    const items = tc.items
      .filter(i => i.str && i.str.trim())
      .map(i => ({ s: i.str.replace(/\s+/g, ' '), x: i.transform[4], y: i.transform[5], w: i.width || i.str.length * 4, hgt: Math.abs(i.transform[3]) || 8 }));
    items.sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const it of items) {
      const ln = lines.find(l => Math.abs(l.y - it.y) <= Math.max(2, Math.min(l.hgt, it.hgt) * 0.45));
      if (ln) { ln.items.push(it); } else lines.push({ y: it.y, hgt: it.hgt, items: [it] });
    }
    lines.sort((a, b) => b.y - a.y);
    for (const ln of lines) {
      ln.items.sort((a, b) => a.x - b.x);
      // regroupe les morceaux proches en "cellules" (les colonnes sont séparées par de grands espaces)
      const cells = [];
      for (const it of ln.items) {
        const last = cells[cells.length - 1];
        const gap = last ? it.x - (last.x + last.w) : Infinity;
        if (last && gap < Math.max(6, it.hgt * 0.9)) {
          last.s += (gap > 0.8 && !last.s.endsWith(' ') && !it.s.startsWith(' ') ? ' ' : '') + it.s;
          last.w = it.x + it.w - last.x;
        } else cells.push({ s: it.s, x: it.x, w: it.w });
      }
      cells.forEach(c => { c.s = c.s.trim(); });
      ln.cells = cells.filter(c => c.s);
      ln.text = ln.cells.map(c => c.s).join('   ');
    }
    pages.push(lines);
  }
  return pages;
}

const RE_AMOUNT_CELL = /^[+\-−–]?\s?\d{1,3}(?:[ .  ]\d{3})*,\d{2}\s?[+\-]?(?:\s?€|\s?EUR)?$|^[+\-−–]?\d+,\d{2}\s?[+\-]?(?:\s?€|\s?EUR)?$/i;
const RE_AMOUNT_DOT = /^[+\-−–]?\s?\d{1,3}(?:[, ]\d{3})*\.\d{2}(?:\s?€|\s?EUR)?$/i;
const RE_DATE_START = /^(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?(?!\d)/;
const RE_DATE_WORD = /^(\d{1,2})\s+(janv?|f[ée]vr?|mars?|avr|mai|juin|juil|ao[uû]t?|sept?|oct|nov|d[ée]c)[a-zéû]*\.?(?:\s+(\d{4}))?/i;
const RE_DATE_ONLY = /^\d{1,2}[\/.\-]\d{1,2}(?:[\/.\-]\d{2,4})?$/;
const RE_SKIP = /^(ANCIEN |NOUVEAU )?SOLDE|^TOTAL|^REPORT|^SOUS[ -]TOTAL|SOLDE (CREDITEUR|DEBITEUR|AU|EN|DISPONIBLE|PRECEDENT|INITIAL|FINAL)|^MONTANT TOTAL/;
const RE_JUNK = /PAGE \d|^\d+ ?\/ ?\d+$|RELEVE|IBAN|BIC|WWW\.|HTTP|CAPITAL DE|RCS |ORIAS|TEL\.|TELEPHONE|SOLDE|TOTAL/;

function parseDateAt(text, endDate) {
  let m = text.match(RE_DATE_START), d, mo, y;
  if (m) { d = +m[1]; mo = +m[2]; y = m[3] ? +m[3] : null; }
  else if ((m = text.match(RE_DATE_WORD))) {
    const k = norm(m[2]);
    d = +m[1]; mo = k.startsWith('JUIN') ? 6 : k.startsWith('JUI') ? 7 : MONTHS_FR[k.slice(0, 3)]; y = m[3] ? +m[3] : null;
    if (!mo) return null;
  } else return null;
  if (y != null && y < 100) y += 2000;
  if (y == null) {
    const ey = +endDate.slice(0, 4);
    y = ey;
    const cand = validDate(y, mo, d);
    if (cand && cand > endDate) y = ey - 1; // relevé à cheval sur deux années
  }
  const iso = validDate(y, mo, d);
  return iso ? { iso, len: m[0].length } : null;
}

function parsePdfStatement(pages) {
  const allText = pages.flat().map(l => l.text).join('\n');
  // Date de fin du relevé = date complète la plus récente trouvée dans le document
  let endDate = null;
  for (const m of allText.matchAll(/(\d{1,2})[\/.](\d{1,2})[\/.](\d{4})/g)) {
    const iso = validDate(+m[3], +m[2], +m[1]);
    if (iso && iso <= addDays(today(), 3) && (!endDate || iso > endDate)) endDate = iso;
  }
  endDate ||= today();
  // Montants à virgule (format français) ; sinon on accepte le point décimal
  const useDot = !pages.flat().some(l => l.cells.some(c => RE_AMOUNT_CELL.test(c.s)));
  const isAmt = s => (useDot ? RE_AMOUNT_DOT : RE_AMOUNT_CELL).test(s.trim());

  const rows = [];
  let cols = null;
  for (const lines of pages) {
    let cur = null;
    for (const ln of lines) {
      const nt = norm(ln.text);
      // En-tête de colonnes ?
      const words = ln.items.map(i => ({ n: norm(i.s), cx: i.x + i.w / 2, r: i.x + i.w }));
      const hasDeb = words.some(w => /\bDEBIT/.test(w.n)), hasCre = words.some(w => /\bCREDIT/.test(w.n));
      const hasMont = words.some(w => /^MONTANT/.test(w.n));
      if ((hasDeb && hasCre) || (hasMont && /DATE|LIBELLE|OPERATION|DESCRIPTION/.test(nt))) {
        cols = {};
        for (const w of words) {
          if (/\bDEBIT/.test(w.n) && !/CREDIT/.test(w.n)) cols.debit = w;
          else if (/\bCREDIT/.test(w.n) && !/DEBIT/.test(w.n)) cols.credit = w;
          else if (/^SOLDE|BALANCE/.test(w.n)) cols.solde = w;
          else if (/^MONTANT/.test(w.n)) cols.montant = w;
        }
        cur = null; continue;
      }
      const dt = parseDateAt(ln.text, endDate);
      const amtCells = ln.cells.filter(c => isAmt(c.s));
      const colOf = c => {
        if (!cols) return null;
        const cx = c.x + c.w / 2, r = c.x + c.w;
        let best = null, bd = Infinity;
        for (const [k, w] of Object.entries(cols)) {
          const d = Math.min(Math.abs(cx - w.cx), Math.abs(r - w.r));
          if (d < bd) { bd = d; best = k; }
        }
        return bd < 120 ? best : null;
      };
      const usable = amtCells.filter(c => colOf(c) !== 'solde');
      if (dt && usable.length) {
        const amtCell = usable.find(c => ['debit', 'credit', 'montant'].includes(colOf(c))) || usable[0];
        const labelCells = ln.cells.filter(c => !amtCells.includes(c) && !RE_DATE_ONLY.test(c.s));
        let label = labelCells.map(c => c.s).join(' ');
        // retire la (ou les) date(s) en début de ligne
        for (let k = 0; k < 2; k++) {
          const d2 = parseDateAt(label.trim(), endDate);
          if (d2) label = label.trim().slice(d2.len); else break;
        }
        label = label.replace(/\s+/g, ' ').trim();
        if (RE_SKIP.test(norm(label))) { cur = null; continue; }
        let v = parseAmount(amtCell.s.replace(/€|EUR/gi, ''));
        if (v == null) { cur = null; continue; }
        const col = colOf(amtCell);
        let guessed = false;
        if (col === 'debit') v = -Math.abs(v);
        else if (col === 'credit') v = Math.abs(v);
        else if (!/^[+\-−–]|[+\-]$/.test(amtCell.s.replace(/\s?(€|EUR)$/i, '').trim())) { v = -Math.abs(v); guessed = true; }
        const labelX = labelCells.length ? labelCells.find(c => !RE_DATE_ONLY.test(c.s))?.x ?? labelCells[0].x : 0;
        cur = { date: dt.iso, label, amount: v, guessed, labelX, extra: 0 };
        rows.push(cur);
      } else if (!dt && !amtCells.length && cur && cur.extra < 2 && ln.text.length < 90 && !RE_JUNK.test(nt)
                 && ln.cells[0] && ln.cells[0].x >= cur.labelX - 4) {
        cur.label = (cur.label + ' ' + ln.text.replace(/\s{2,}/g, ' ')).trim();
        cur.extra++;
      } else {
        cur = null;
      }
    }
  }
  return rows.filter(r => r.amount);
}
function addDays(iso, n) { const d = new Date(iso + 'T12:00'); d.setDate(d.getDate() + n); return isoDate(d); }

/* ---- CSV ---- */
function parseCSV(text) {
  const sample = text.split(/\r?\n/).filter(l => l.trim()).slice(0, 15);
  const score = d => sample.reduce((s, l) => s + (l.split(d).length - 1), 0);
  const delim = [';', '\t', ','].sort((a, b) => score(b) - score(a))[0];
  const rows = []; let row = [], field = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"') { if (text[i + 1] === '"') { field += '"'; i++; } else q = false; }
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(field.trim()); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field.trim()); field = '';
      if (row.some(c => c)) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field.trim()); if (row.some(c => c)) rows.push(row);
  return rows;
}
function csvAutoMap(rows) {
  let hi = -1;
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const n = rows[i].map(norm);
    if (n.some(c => /DATE/.test(c)) && n.some(c => /MONTANT|AMOUNT|DEBIT|CREDIT|LIBELLE|DESCRIPTION|LABEL/.test(c))) { hi = i; break; }
  }
  const map = { date: -1, label: -1, amount: -1, debit: -1, credit: -1, header: hi };
  if (hi >= 0) {
    const n = rows[hi].map(norm);
    const find = re => n.findIndex(c => re.test(c));
    map.date = find(/DATE.*OP|DATE D.OP|^DATE$/); if (map.date < 0) map.date = find(/DATE/);
    for (const re of [/LIBELLE/, /DESCRIPTION|LABEL|INTITULE/, /DETAIL|NATURE|BENEFICIAIRE|TIERS/, /OPERATION$/]) {
      map.label = n.findIndex((c, i) => re.test(c) && !/DATE/.test(c) && i !== map.date);
      if (map.label >= 0) break;
    }
    map.amount = find(/MONTANT|AMOUNT|SOMME/);
    map.debit = find(/DEBIT/);
    map.credit = find(/CREDIT/);
    if (map.amount >= 0 && (map.amount === map.debit || map.amount === map.credit)) map.amount = -1;
  } else {
    const r = rows.find(r => r.some(c => parseDate(c))) || rows[0] || [];
    map.date = r.findIndex(c => parseDate(c));
    for (let i = r.length - 1; i >= 0; i--) if (i !== map.date && parseAmount(r[i]) != null) { map.amount = i; break; }
    let best = -1, bl = 0;
    r.forEach((c, i) => { if (i !== map.date && i !== map.amount && c.length > bl && parseAmount(c) == null) { bl = c.length; best = i; } });
    map.label = best;
  }
  return map;
}
function csvToRows(rows, map) {
  const out = [];
  for (const r of rows.slice(map.header + 1)) {
    const date = parseDate(r[map.date]);
    if (!date) continue;
    let v;
    if (map.amount >= 0) v = parseAmount(r[map.amount]);
    else {
      const d = map.debit >= 0 ? parseAmount(r[map.debit]) : null;
      const c = map.credit >= 0 ? parseAmount(r[map.credit]) : null;
      if (d == null && c == null) continue;
      v = Math.abs(c || 0) - Math.abs(d || 0);
    }
    if (!v) continue;
    out.push({ date, label: (r[map.label] || '').replace(/\s+/g, ' ').trim(), amount: v, guessed: false });
  }
  return out;
}

/* ---- OFX / QFX ---- */
function parseOFX(text) {
  const out = [];
  for (const b0 of text.split(/<STMTTRN>/i).slice(1)) {
    const b = b0.split(/<\/STMTTRN>/i)[0];
    const tag = n => { const m = b.match(new RegExp('<' + n + '>([^<\\r\\n]*)', 'i')); return m ? m[1].trim() : ''; };
    const date = parseDate(tag('DTPOSTED').slice(0, 8));
    const v = parseAmount(tag('TRNAMT'));
    if (!date || !v) continue;
    const name = tag('NAME'), memo = tag('MEMO');
    out.push({ date, label: [name, memo && memo !== name ? memo : ''].filter(Boolean).join(' · '), amount: v, guessed: false });
  }
  return out;
}

/* ---- Préparation de la vérification ---- */
function importHash(accountId, date, amount, label) { return `${accountId}|${date}|${amount}|${norm(label).replace(/[^A-Z0-9]/g, '')}`; }
const allRows = () => pendingImport ? pendingImport.files.flatMap(f => f.rows) : [];
const fileOf = r => pendingImport.files.find(f => f.id === r.fileId);

/** Le mouvement est-il déjà enregistré ? (import précédent, saisie manuelle, ou virement venant de l'autre compte) */
function existingDup(accountId, r) {
  const hash = importHash(accountId, r.date, r.amount, r.label);
  if (S.transactions.some(t => t.importHash === hash || t.importHash2 === hash)) return 'Déjà importé';
  const t = S.transactions.find(t => {
    if (t.amount !== Math.abs(r.amount)) return false;
    if (t.type === 'transfer') {
      if (r.amount < 0 ? t.accountId !== accountId : t.toAccountId !== accountId) return false;
      return daysApart(t.date, r.date) <= 4;
    }
    return t.accountId === accountId && t.date === r.date && (t.type === 'income') === (r.amount > 0);
  });
  if (!t) return null;
  if (t.type === 'transfer') {
    const o = acc(r.amount < 0 ? t.toAccountId : t.accountId);
    return `Virement déjà enregistré ${r.amount < 0 ? 'vers' : 'depuis'} ${o ? o.name : '?'}`;
  }
  return 'Déjà présent ?';
}

/** Prépare les lignes d'un fichier (doublons, catégories suggérées par les règles). */
function buildFileRows(file, seen) {
  const accountId = file.accountId;
  file.rows = file.parsed.map(r => {
    const hash = importHash(accountId, r.date, r.amount, r.label);
    let dup = existingDup(accountId, r);
    if (!dup && seen.has(hash)) dup = 'En double dans les fichiers choisis';
    seen.add(hash);
    let target = suggest(r.label);
    if (target.startsWith('c:')) { const c = cat(target.slice(2)); if (!c || c.kind !== (r.amount > 0 ? 'income' : 'expense')) target = ''; }
    if (target.startsWith('t:') && (!acc(target.slice(2)) || target.slice(2) === accountId)) target = '';
    return { id: uid(), fileId: file.id, accountId, date: r.date, label: r.label, amount: r.amount, guessed: r.guessed,
      include: !dup, dup, target, hash, auto: !!target, touched: false, autoTransfer: false, pairedWith: null, mergeId: null };
  });
}

/** Repère tout seul les virements entre mes comptes (même montant, sens opposé, à 3 jours près). */
function autoDetectTransfers() {
  const rows = allRows();
  for (const r of rows) {
    if (r.touched || r.target || r.dup || !r.include) continue;
    // 1) L'autre côté est dans un autre fichier de cet import
    if (r.amount < 0) {
      const p = rows.filter(p => p.accountId !== r.accountId && p.amount === -r.amount && !p.touched && !p.dup
        && (!p.target || p.target === 't:' + r.accountId) && daysApart(p.date, r.date) <= 3)
        .sort((a, b) => daysApart(a.date, r.date) - daysApart(b.date, r.date))[0];
      if (p) { r.target = 't:' + p.accountId; r.autoTransfer = true; continue; }
    }
    // 2) L'autre côté est déjà enregistré (dépense ou revenu simple sur un autre compte)
    const type = r.amount < 0 ? 'income' : 'expense';
    const c = S.transactions
      .filter(t => t.type === type && t.accountId !== r.accountId && t.amount === Math.abs(r.amount) && daysApart(t.date, r.date) <= 3)
      .sort((a, b) => daysApart(a.date, r.date) - daysApart(b.date, r.date))[0];
    if (c) { r.target = 't:' + c.accountId; r.autoTransfer = true; }
  }
}

/** Associe chaque virement à son autre côté : ligne d'un autre fichier (ignorée) ou mouvement déjà enregistré (fusionné). */
function analyzeBatch() {
  const rows = allRows();
  rows.forEach(r => { r.pairedWith = null; r.mergeId = null; });
  const used = new Set(), merged = new Set();
  for (const r of [...rows].sort((a, b) => a.amount - b.amount)) { // sorties d'argent d'abord
    if (!r.include || used.has(r.id) || !r.target.startsWith('t:')) continue;
    const other = r.target.slice(2);
    const p = rows.filter(p => p !== r && !used.has(p.id) && p.accountId === other && p.amount === -r.amount
      && daysApart(p.date, r.date) <= 4 && (!p.target.startsWith('t:') || p.target === 't:' + r.accountId))
      .sort((a, b) => daysApart(a.date, r.date) - daysApart(b.date, r.date))[0];
    if (p) { used.add(r.id); used.add(p.id); p.pairedWith = r.id; continue; }
    const c = findCounterpart(other, r.amount < 0 ? 'income' : 'expense', Math.abs(r.amount), r.date, [...merged]);
    if (c) { r.mergeId = c.id; merged.add(c.id); }
  }
}

/** Reconnaît le compte d'un relevé grâce à l'identifiant saisi dans le compte (ex. n° de compte). */
function detectAccount(raw) {
  const n = norm(raw || '').replace(/[^A-Z0-9]/g, '');
  for (const a of S.accounts) {
    const m = norm(a.match || '').replace(/[^A-Z0-9]/g, '');
    if (m.length >= 5 && n.includes(m)) return a.id;
  }
  return null;
}

async function readStatement(file) {
  const name = file.name || 'relevé';
  const ext = name.split('.').pop().toLowerCase();
  if (ext === 'pdf' || file.type === 'application/pdf') {
    const pages = await pdfToLines(await file.arrayBuffer());
    const raw = pages.map((p, i) => `--- Page ${i + 1} ---\n` + p.map(l => l.text).join('\n')).join('\n');
    return { kind: 'pdf', raw, csv: null, parsed: parsePdfStatement(pages) };
  }
  const text = await readText(file);
  if (/<OFX>|<STMTTRN>/i.test(text)) return { kind: 'ofx', raw: text.slice(0, 20000), csv: null, parsed: parseOFX(text) };
  const table = parseCSV(text);
  const map = csvAutoMap(table);
  return { kind: 'csv', raw: text.slice(0, 20000), csv: { table, map }, parsed: csvToRows(table, map) };
}

async function handleImportFiles(files) {
  files = [...files].filter(Boolean);
  if (!files.length) return;
  pendingImport ||= { files: [] };
  const seen = new Set(allRows().map(r => r.hash));
  const failed = [];
  let i = 0;
  for (const file of files) {
    i++;
    toast(`Lecture ${files.length > 1 ? `${i}/${files.length} ` : ''}: ${file.name}…`, 60000);
    try {
      const st = await readStatement(file);
      const f = { id: uid(), fileName: file.name, ...st, accountId: detectAccount(st.raw) || importAccount || (openAccounts()[0] || S.accounts[0]).id };
      f.autoAccount = !!detectAccount(st.raw);
      buildFileRows(f, seen);
      pendingImport.files.push(f);
    } catch (e) {
      console.error(e);
      failed.push(`${file.name} : ${e.message || 'lecture impossible'}`);
    }
  }
  if (!pendingImport.files.length) pendingImport = null;
  else { autoDetectTransfers(); analyzeBatch(); }
  document.querySelectorAll('.toast').forEach(t => t.remove());
  if (failed.length) toast('❌ ' + failed.join(' · '), 7000);
  refresh();
}

function importView() {
  if (pendingImport) return importReview();
  if (!importAccount || !acc(importAccount)) importAccount = (openAccounts()[0] || S.accounts[0] || {}).id;
  if (!S.accounts.length) return [h('div', { class: 'card' }, 'Crée d\'abord un compte dans Réglages.')];
  const accSel = accountSelect(importAccount, null, { all: true });
  accSel.addEventListener('change', () => { importAccount = accSel.value; });
  return [
    h('div', { class: 'card' },
      h('h2', null, '1. Compte concerné'), accSel,
      h('p', { class: 'muted small' }, 'Tu pourras changer le compte de chaque fichier à l\'étape suivante. Astuce : renseigne le n° de compte dans Réglages → Comptes pour qu\'il soit reconnu tout seul.'),
      h('h2', { style: 'margin-top:18px' }, '2. Choisis un ou plusieurs relevés'),
      h('button', { class: 'btn primary block', onclick: async () => { handleImportFiles(await pickFiles('.pdf,.csv,.ofx,.qfx,.txt,application/pdf,text/csv')); } }, '📄 Choisir des relevés (PDF, CSV, OFX)'),
      h('p', { class: 'muted small' }, 'Tu peux en sélectionner plusieurs d\'un coup. Les fichiers sont lus sur ton appareil : rien n\'est envoyé.')),
    h('div', { class: 'note' },
      h('b', null, '💡 Bon à savoir'),
      h('ul', { style: 'margin:6px 0 0;padding-left:18px' },
        h('li', null, 'Un virement vers un autre de tes comptes crédite automatiquement ce compte : un seul relevé suffit.'),
        h('li', null, 'Si tu importes aussi le relevé de l\'autre compte, le virement est reconnu et n\'est pas compté deux fois.'),
        h('li', null, 'Les mouvements déjà enregistrés sont détectés et décochés.'),
        h('li', null, 'Tes choix de catégorie sont retenus pour les prochains imports.'),
        h('li', null, 'Si ta banque propose un export CSV ou OFX, il est souvent plus fiable que le PDF.'))),
  ];
}

function importReview() {
  const P = pendingImport;
  const go2 = h('button', { class: 'btn primary block' });
  const rows = allRows();
  const toImport = rows.filter(r => r.include && !r.pairedWith);
  go2.textContent = `Importer ${toImport.length} mouvement${toImport.length > 1 ? 's' : ''}`;
  go2.disabled = !toImport.length;
  const after = () => { analyzeBatch(); refresh(); };
  const onlyTodo = S.settings.importView === 'todo';
  const isTodo = r => r.include && !r.pairedWith && !r.target;
  const visible = r => !onlyTodo || isTodo(r);

  function targetSelect(r) {
    const kind = r.amount > 0 ? 'income' : 'expense';
    const s = h('select', null,
      h('option', { value: '' }, '— À catégoriser plus tard —'),
      h('optgroup', { label: kind === 'income' ? 'Revenus' : 'Dépenses' },
        S.categories.filter(c => c.kind === kind).sort(byName).map(c => h('option', { value: 'c:' + c.id }, `${c.emoji} ${c.name}`))),
      S.accounts.filter(x => x.id !== r.accountId && isOpen(x, r.date)).length > 0 && h('optgroup', { label: 'Virement entre mes comptes' },
        S.accounts.filter(x => x.id !== r.accountId && isOpen(x, r.date)).map(x => h('option', { value: 't:' + x.id }, `↔ ${r.amount < 0 ? 'vers' : 'depuis'} ${x.name}`))),
      h('option', { value: '__new' }, '＋ Nouvelle catégorie…'));
    s.value = r.target;
    s.addEventListener('change', () => {
      let val = s.value;
      if (val === '__new') {
        const name = (prompt('Nom de la nouvelle catégorie :') || '').trim();
        if (!name) { s.value = r.target; return; }
        const c = { id: uid(), name, emoji: kind === 'income' ? '💶' : '📦', kind, color: PALETTE[S.categories.length % 8] };
        S.categories.push(c); save();
        val = 'c:' + c.id;
      }
      Object.assign(r, { target: val, auto: false, autoTransfer: false, touched: true });
      // même choix pour les autres lignes du même commerçant encore vides
      const key = merchantKey(r.label);
      let n = 0;
      if (key && val) for (const o of allRows()) {
        if (o !== r && !o.target && o.accountId === r.accountId && merchantKey(o.label) === key && (o.amount > 0) === (r.amount > 0)) { o.target = val; o.touched = true; n++; }
      }
      if (n) toast(`Appliqué aussi à ${n} autre${n > 1 ? 's' : ''} ligne${n > 1 ? 's' : ''} similaire${n > 1 ? 's' : ''}`);
      else if (onlyTodo && val) toast(`✓ Classé : ${targetLabel(val)}`);
      after();
    });
    return s;
  }

  function rowEl(r) {
    const paired = r.pairedWith ? rows.find(x => x.id === r.pairedWith) : null;
    const on = r.include && !paired;
    const cb = h('input', { type: 'checkbox', checked: on, disabled: !!paired, 'aria-label': 'Importer cette ligne' });
    cb.addEventListener('change', () => { r.include = cb.checked; r.touched = true; after(); });
    const sign = h('button', { class: 'sign', title: 'Inverser le sens (entrée/sortie)', onclick: () => {
      r.amount = -r.amount; r.guessed = false; r.touched = true; if (r.target.startsWith('c:')) r.target = ''; after();
    } }, '±');
    const dateIn = h('input', { type: 'date', value: r.date, style: 'min-height:34px;padding:4px 8px;font-size:14px;width:auto' });
    dateIn.addEventListener('change', () => { if (dateIn.value) { r.date = dateIn.value; after(); } });
    const lbl = h('div', { class: 'lbl', contenteditable: 'true', spellcheck: 'false' }, r.label || '(sans libellé)');
    lbl.addEventListener('blur', () => { r.label = lbl.textContent.trim(); });
    const merged = r.mergeId ? S.transactions.find(t => t.id === r.mergeId) : null;
    const other = r.target.startsWith('t:') ? acc(r.target.slice(2)) : null;
    return h('div', { class: 'imp' + (on ? '' : ' off') },
      h('div', { class: 'top' }, cb,
        h('div', { class: 'grow' },
          lbl,
          h('div', { class: 'row between', style: 'margin-top:6px;flex-wrap:wrap;gap:6px' },
            dateIn,
            h('span', { class: 'row', style: 'gap:6px' }, h('span', { class: 'amt num ' + (r.amount > 0 ? 'pos' : '') }, fmtSigned(r.amount)), !paired && sign)),
          h('div', { style: 'margin-top:4px;display:flex;gap:6px;flex-wrap:wrap' },
            paired && h('span', { class: 'badge' }, `↔ Déjà compté avec le virement de « ${fileOf(paired).fileName} »`),
            !paired && r.dup && h('span', { class: 'badge' }, '⚠️ ' + r.dup),
            !paired && r.guessed && h('span', { class: 'badge' }, 'Sens deviné : vérifie ±'),
            !paired && r.autoTransfer && h('span', { class: 'badge' }, '✨ Virement détecté'),
            !paired && !r.autoTransfer && r.auto && r.target && h('span', { class: 'badge' }, '✨ Catégorie auto'),
            on && other && h('span', { class: 'badge' }, `${other.name} : ${r.amount < 0 ? '+' : '−'}${fmt(Math.abs(r.amount))}`),
            on && merged && h('span', { class: 'badge' }, `🔗 Fusionné avec « ${merged.label || 'mouvement'} » déjà enregistré`)),
          !paired && targetSelect(r))));
  }

  function fileSection(f) {
    const accSel = accountSelect(f.accountId, null, { all: true });
    accSel.style.cssText = 'min-height:40px;padding:6px 10px;font-size:15px;margin-top:8px';
    accSel.addEventListener('change', () => {
      f.accountId = accSel.value; f.autoAccount = false;
      const seen = new Set(allRows().filter(r => r.fileId !== f.id).map(r => r.hash));
      buildFileRows(f, seen); autoDetectTransfers(); after();
    });
    const n = f.rows.filter(r => r.include && !r.pairedWith).length;
    const out = [h('div', { class: 'card', style: 'margin-top:18px' },
      h('div', { class: 'row between' },
        h('div', { class: 'grow' },
          h('b', { class: 'ellipsis', style: 'display:block' }, '📄 ' + f.fileName),
          h('div', { class: 'muted small' }, `${f.rows.length} ligne${f.rows.length > 1 ? 's' : ''} lue${f.rows.length > 1 ? 's' : ''} · ${n} à importer`)),
        h('button', { class: 'btn sm', 'aria-label': 'Retirer ce fichier', onclick: () => {
          P.files = P.files.filter(x => x !== f);
          if (!P.files.length) pendingImport = null; else { autoDetectTransfers(); analyzeBatch(); }
          refresh();
        } }, '✕')),
      h('label', { class: 'f', style: 'margin:6px 0 0' }, h('span', null, f.autoAccount ? 'Compte (reconnu automatiquement)' : 'Compte de ce relevé'), accSel))];
    if (f.kind === 'csv' && f.csv) {
      const { table, map } = f.csv;
      const headers = map.header >= 0 ? table[map.header] : (table[0] || []).map((_, i) => `Colonne ${i + 1}`);
      const colSel = (key, label) => {
        const s = h('select', null, h('option', { value: '-1' }, '—'), headers.map((x, i) => h('option', { value: String(i) }, x || `Colonne ${i + 1}`)));
        s.value = String(map[key]);
        s.addEventListener('change', () => {
          map[key] = +s.value; f.parsed = csvToRows(table, map);
          buildFileRows(f, new Set(allRows().filter(r => r.fileId !== f.id).map(r => r.hash)));
          autoDetectTransfers(); after();
        });
        return h('label', { class: 'f', style: 'margin:6px 0' }, h('span', null, label), s);
      };
      out.push(h('details', { class: 'card' }, h('summary', null, 'Colonnes du CSV (si l\'import est incorrect)'),
        h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:0 10px' },
          colSel('date', 'Date'), colSel('label', 'Libellé'), colSel('amount', 'Montant (signé)'), colSel('debit', 'Débit'), colSel('credit', 'Crédit')),
        h('p', { class: 'muted small' }, 'Utilise soit « Montant », soit « Débit » + « Crédit ».')));
    }
    if (!f.rows.length) out.push(h('div', { class: 'empty' }, h('div', { class: 'big' }, '🤔'), 'Aucun mouvement reconnu dans ce fichier. Ouvre « Texte extrait » : il montre ce que l\'appli a lu, utile pour l\'adapter à ta banque.'));
    const shown = [...f.rows].filter(visible).sort((a, b) => a.date.localeCompare(b.date));
    shown.forEach(r => out.push(rowEl(r)));
    const hidden = f.rows.length - shown.length;
    if (f.rows.length && hidden) out.push(h('div', { class: 'muted small', style: 'text-align:center;margin:8px 0' },
      shown.length ? `${hidden} ligne${hidden > 1 ? 's' : ''} déjà classée${hidden > 1 ? 's' : ''} ou ignorée${hidden > 1 ? 's' : ''} masquée${hidden > 1 ? 's' : ''}` : '✓ Tout est classé dans ce fichier'));
    if (f.raw) out.push(h('details', { class: 'card' }, h('summary', null, 'Texte extrait (diagnostic)'), h('pre', { class: 'raw' }, f.raw)));
    return out;
  }

  go2.addEventListener('click', () => {
    const list = allRows().filter(r => r.include && !r.pairedWith).sort((a, b) => a.date.localeCompare(b.date));
    const removeIds = new Set(list.map(r => r.mergeId).filter(Boolean));
    const removed = S.transactions.filter(t => removeIds.has(t.id));
    S.transactions = S.transactions.filter(t => !removeIds.has(t.id));
    let n = 0, nt = 0;
    for (const r of list) {
      const rec = { id: uid(), created: Date.now() + n, source: 'import', importHash: r.hash, date: r.date, label: r.label, note: '', amount: Math.abs(r.amount) };
      if (r.target.startsWith('t:')) {
        const other = r.target.slice(2);
        Object.assign(rec, { type: 'transfer', accountId: r.amount < 0 ? r.accountId : other, toAccountId: r.amount < 0 ? other : r.accountId, categoryId: null });
        const partner = allRows().find(p => p.pairedWith === r.id);
        const m = removed.find(t => t.id === r.mergeId);
        rec.importHash2 = partner ? partner.hash : (m && m.importHash) || null;
        nt++;
      } else {
        Object.assign(rec, { type: r.amount > 0 ? 'income' : 'expense', accountId: r.accountId, toAccountId: null, categoryId: r.target.startsWith('c:') ? r.target.slice(2) : null });
      }
      if (r.target && !r.auto && !r.autoTransfer) learnRule(r.label, r.target);
      S.transactions.push(rec); n++;
    }
    save();
    pendingImport = null;
    toast(`✅ ${n} mouvement${n > 1 ? 's' : ''} importé${n > 1 ? 's' : ''}` + (nt ? ` dont ${nt} virement${nt > 1 ? 's' : ''} entre comptes` : ''), 4000);
    const unc = uncategorized().length;
    if (unc) txFilter = { q: '', acc: '', cat: '__none', month: '' };
    go(unc ? 'tx' : 'home');
  });

  const dups = rows.filter(r => r.dup && !r.pairedWith).length;
  const pairs = rows.filter(r => r.pairedWith).length;
  const out = [
    h('div', { class: 'card' },
      h('div', { class: 'row between' },
        h('div', { class: 'grow' },
          h('b', null, `${P.files.length} fichier${P.files.length > 1 ? 's' : ''} · ${rows.length} ligne${rows.length > 1 ? 's' : ''}`),
          h('div', { class: 'muted small' }, [dups && `${dups} déjà enregistrée${dups > 1 ? 's' : ''}`, pairs && `${pairs} virement${pairs > 1 ? 's' : ''} présent${pairs > 1 ? 's' : ''} sur deux relevés`].filter(Boolean).join(' · ') || 'Vérifie puis importe')),
        h('button', { class: 'btn sm', onclick: () => { pendingImport = null; refresh(); } }, 'Annuler')),
      h('div', { class: 'btns' },
        h('button', { class: 'btn sm', onclick: () => { allRows().forEach(r => { r.include = true; r.touched = true; }); after(); } }, 'Tout cocher'),
        h('button', { class: 'btn sm', onclick: () => { allRows().forEach(r => { r.include = false; r.touched = true; }); after(); } }, 'Tout décocher'),
        h('button', { class: 'btn sm', onclick: async () => handleImportFiles(await pickFiles('.pdf,.csv,.ofx,.qfx,.txt,application/pdf,text/csv')) }, '＋ Fichiers'))),
    h('div', { class: 'seg', style: 'margin-top:12px' },
      [['all', `Tout voir (${rows.length})`], ['todo', `À classer (${rows.filter(isTodo).length})`]].map(([k, l]) =>
        h('button', { class: (S.settings.importView || 'all') === k ? 'on' : '', onclick: () => { S.settings.importView = k; save(); refresh(); } }, l))),
    ...P.files.flatMap(fileSection),
  ];
  if (rows.length) out.push(h('div', { class: 'sticky-actions' }, go2));
  return out;
}

/* =====================================================================
 * Objectifs
 * ===================================================================== */
/* Périmètre d'un objectif : null = tout (toutes catégories / tous comptes) */
const goalAccs = g => g.accountIds !== undefined ? g.accountIds : (g.accountId ? [g.accountId] : null);
const goalCats = g => g.categoryIds !== undefined ? g.categoryIds : (g.categoryId ? [g.categoryId] : null);
const shortList = (arr, max = 3) => arr.length <= max ? arr.join(', ') : arr.slice(0, max - 1).join(', ') + ` +${arr.length - max + 1}`;
const accsText = g => { const a = goalAccs(g); return !a ? 'Tous les comptes' : shortList(a.map(id => (acc(id) || {}).name || '?')); };
const catsText = g => { const c = goalCats(g); return !c ? 'Toutes les dépenses' : shortList(c.map(id => { const x = cat(id); return x ? `${x.emoji} ${x.name}` : '?'; })); };
function goalTitle(g) {
  if (g.name) return g.name;
  const c = goalCats(g);
  return !c ? 'Toutes les dépenses' : catsText(g);
}
function capSpent(g, ym) {
  const cats = goalCats(g), accs = goalAccs(g);
  let s = 0;
  for (const t of S.transactions) {
    if (t.type !== 'expense' || monthOf(t.date) !== ym) continue;
    if (cats && !cats.includes(t.categoryId)) continue;
    if (accs && !accs.includes(t.accountId)) continue;
    s += t.amount;
  }
  return s;
}
function goalProgress(g) {
  const accs = goalAccs(g);
  const cur = accs ? accs.reduce((s, id) => s + balanceOf(id), 0) : netWorth();
  return { cur, ratio: g.target > 0 ? Math.max(0, cur / g.target) : 0 };
}
/** Retire une catégorie ou un compte supprimé des objectifs ; supprime l'objectif s'il ne reste rien. */
function pruneGoals(kind, id) {
  S.goals = S.goals.filter(g => {
    const list = kind === 'cat' ? (g.type === 'cap' ? goalCats(g) : null) : goalAccs(g);
    if (!list || !list.includes(id)) return true;
    const rest = list.filter(x => x !== id);
    if (!rest.length) return false;
    if (kind === 'cat') { g.categoryIds = rest; delete g.categoryId; } else { g.accountIds = rest; delete g.accountId; }
    return true;
  });
}
function monthsBetween(fromIso, toIso) {
  const a = new Date(fromIso + 'T12:00'), b = new Date(toIso + 'T12:00');
  return (b.getFullYear() - a.getFullYear()) * 12 + (b.getMonth() - a.getMonth()) + (b.getDate() >= a.getDate() ? 0 : -1);
}
function statusChip(level, text) {
  const map = { good: ['var(--good)', '✓'], warning: ['var(--warning)', '!'], critical: ['var(--critical)', '✕'] };
  const [c, ic] = map[level];
  return h('span', { class: 'status' }, h('span', { class: 'dot', style: `background:${c}` }), ic + ' ' + text);
}
function capRow(g, ym) {
  const spent = capSpent(g, ym);
  const r = g.target > 0 ? spent / g.target : 0;
  const level = r > 1 ? 'critical' : r >= 0.8 ? 'warning' : 'good';
  const color = { good: 'var(--good)', warning: 'var(--warning)', critical: 'var(--critical)' }[level];
  const text = r > 1 ? `Dépassé de ${fmt0(spent - g.target)}` : `Reste ${fmt0(g.target - spent)}`;
  const cats = goalCats(g), accs = goalAccs(g);
  const scope = [(g.name || (cats && cats.length > 1)) ? catsText(g) : null, accs ? accsText(g) : null].filter(Boolean).join(' · ');
  return h('div', { style: 'margin:10px 0', onclick: () => goalForm(g) },
    h('div', { class: 'row between' }, h('span', { class: 'ellipsis' }, goalTitle(g)), h('span', { class: 'num' }, h('b', null, fmt0(spent)), h('span', { class: 'muted' }, ' / ' + fmt0(g.target)))),
    scope && h('div', { class: 'muted small ellipsis' }, scope),
    h('div', { class: 'bar' }, h('span', { style: `width:${Math.min(100, r * 100)}%;background:${color}` })),
    h('div', { class: 'row between', style: 'margin-top:4px' }, statusChip(level, text), h('span', { class: 'muted small' }, pct(r))));
}
/* =====================================================================
 * Scénarios (onglet de Objectifs) : salaire et dépenses mois par mois sur 5 ans
 * ===================================================================== */
let goalsTab = 'goals', editScenarioId = null;
const SC_COLORS = ['#257de0', '#f47230', '#00b894', '#f2a600'];
function scenarios() {
  if (!S.scenarios || !S.scenarios.length) {
    const b = historyBase();
    S.scenarios = [{ id: uid(), name: 'Actuel', salary: b.inc, expenses: b.exp, over: {} }];
  }
  return S.scenarios;
}
const scMonths = () => { const s = monthOf(today()); return Array.from({ length: 60 }, (_, i) => addMonths(s, i + 1)); };
function runScenario(sc) {
  let nw = netWorth(today());
  return scMonths().map(m => {
    const o = sc.over[m] || {}, yv = (sc.years || {})[m.slice(0, 4)] || {};
    const inc = o.inc ?? yv.inc ?? sc.salary, exp = o.exp ?? yv.exp ?? sc.expenses;
    nw += inc - exp;
    return { m, inc, exp, net: inc - exp, nw, edited: o.inc != null || o.exp != null };
  });
}
const euroVal = c => (c / 100).toLocaleString('fr-FR', { maximumFractionDigits: 2 }).replace(/\s/g, ' ');

function scenariosView() {
  const list = scenarios();
  const start = netWorth(today());
  const runs = list.map(sc => runScenario(sc));
  const out = [];
  out.push(h('div', { class: 'card' }, h('h2', null, 'Comparaison ', h('span', { class: 'muted' }, '· patrimoine sur 5 ans')),
    forecastChart(list.map((sc, i) => ({ name: sc.name, pts: runs[i].map(r => ({ m: r.m, v: r.nw })), start, color: SC_COLORS[i % 4] }))),
    h('table', { style: 'width:100%;border-collapse:collapse;margin-top:10px;font-size:13.5px' },
      h('thead', null, h('tr', { class: 'muted' }, h('th', { style: 'text-align:left;font-weight:500' }, ''), ['1 an', '3 ans', '5 ans'].map(t => h('th', { style: 'text-align:right;font-weight:500' }, t)))),
      h('tbody', null, list.map((sc, i) => h('tr', { style: 'border-top:1px solid var(--border)' },
        h('td', { style: 'padding:7px 0' }, h('span', { class: 'dot', style: `background:${SC_COLORS[i % 4]};margin-right:6px` }), sc.name),
        [12, 36, 60].map(n => h('td', { class: 'num', style: 'text-align:right' }, fmt0(runs[i][n - 1].nw)))))))));

  list.forEach((sc, i) => {
    const r = runs[i];
    const avg = r.reduce((s, x) => s + x.net, 0) / r.length;
    const edits = r.filter(x => x.edited).length;
    out.push(h('div', { class: 'card' },
      h('div', { class: 'row between' }, h('b', null, h('span', { class: 'dot', style: `background:${SC_COLORS[i % 4]};margin-right:8px` }), sc.name),
        h('b', { class: 'num' }, fmt0(r[59].nw))),
      h('div', { class: 'muted small', style: 'margin-top:4px' },
        `Par défaut : salaire ${fmt0(sc.salary)}, dépenses ${fmt0(sc.expenses)} par mois · épargne moyenne ${fmtSigned(Math.round(avg / 100) * 100).replace(/,00/, '')}/mois`,
        Object.keys(sc.years || {}).length ? ` · ${Object.keys(sc.years).length} année${Object.keys(sc.years).length > 1 ? 's' : ''} personnalisée${Object.keys(sc.years).length > 1 ? 's' : ''}` : '',
        edits ? ` · ${edits} mois modifié${edits > 1 ? 's' : ''}` : ''),
      h('div', { class: 'btns', style: 'margin-top:10px' },
        h('button', { class: 'btn sm primary', onclick: () => { editScenarioId = sc.id; go('scenario'); } }, '✏️ Modifier'),
        list.length < 4 && h('button', { class: 'btn sm', onclick: () => {
          list.push({ id: uid(), name: sc.name + ' (copie)', salary: sc.salary, expenses: sc.expenses, years: JSON.parse(JSON.stringify(sc.years || {})), over: JSON.parse(JSON.stringify(sc.over)) });
          save(); refresh();
        } }, 'Dupliquer'),
        list.length > 1 && h('button', { class: 'btn sm danger', onclick: () => {
          if (!confirm(`Supprimer le scénario « ${sc.name} » ?`)) return;
          S.scenarios = list.filter(x => x !== sc); save(); refresh();
        } }, 'Supprimer'))));
  });
  if (list.length < 4) out.push(h('button', { class: 'btn primary block', onclick: () => {
    const b = historyBase();
    const sc = { id: uid(), name: `Scénario ${list.length + 1}`, salary: b.inc, expenses: b.exp, over: {} };
    list.push(sc); save(); editScenarioId = sc.id; go('scenario');
  } }, '＋ Nouveau scénario'));
  else out.push(h('p', { class: 'muted small', style: 'text-align:center' }, '4 scénarios maximum, pour que le graphique reste lisible.'));
  out.push(h('p', { class: 'muted small', style: 'text-align:center' }, `Point de départ : ton patrimoine actuel (${fmt0(start)}). Projection indicative, ce n'est pas un conseil financier.`));
  return out;
}

function scenarioEditor() {
  const sc = scenarios().find(x => x.id === editScenarioId);
  if (!sc) { goalsTab = 'scenarios'; tab = 'goals'; return goalsView(); }
  const idx = scenarios().indexOf(sc);
  const months = scMonths();
  const cells = {}; // m -> {inc, exp, net, nw, row}
  const yearHead = {};
  const summary = h('div', { class: 'kpis' });

  function update() {
    const r = runScenario(sc);
    for (const x of r) {
      const c = cells[x.m]; if (!c) continue;
      const yv = (sc.years || {})[x.m.slice(0, 4)] || {};
      c.inc.placeholder = euroVal(yv.inc ?? sc.salary); c.exp.placeholder = euroVal(yv.exp ?? sc.expenses);
      c.net.textContent = fmtSigned(x.net).replace(/,00/, '');
      c.net.className = 'num small ' + (x.net >= 0 ? 'pos' : '');
      c.nw.textContent = fmt0(x.nw);
      c.row.style.background = x.edited ? 'color-mix(in srgb, var(--accent) 8%, transparent)' : '';
    }
    for (const [y, c] of Object.entries(yearCells)) {
      c.inc.placeholder = euroVal(sc.salary); c.exp.placeholder = euroVal(sc.expenses);
      const net = r.filter(x => x.m.startsWith(y)).reduce((s, x) => s + x.net, 0);
      c.tot.textContent = fmtSigned(net).replace(/,\d\d/, '');
      c.tot.className = 'num small ' + (net >= 0 ? 'pos' : '');
    }
    for (const [y, el] of Object.entries(yearHead)) {
      const ys = r.filter(x => x.m.startsWith(y));
      const net = ys.reduce((s, x) => s + x.net, 0);
      el.textContent = `épargne ${fmtSigned(net).replace(/,00/, '')} · fin : ${fmt0(ys[ys.length - 1].nw)}`;
    }
    summary.innerHTML = '';
    summary.append(
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Patrimoine dans 5 ans'), h('div', { class: 'value num' }, fmt0(r[59].nw))),
      h('div', { class: 'kpi' }, h('div', { class: 'label' }, 'Épargne totale sur 5 ans'), h('div', { class: 'value num ' + (r[59].nw >= netWorth(today()) ? 'pos' : '') }, fmtSigned(r.reduce((s, x) => s + x.net, 0)).replace(/,\d\d/, ''))));
  }
  const setOver = (m, key, raw) => {
    const v = raw.trim() === '' ? null : parseAmount(raw.replace(/\s/g, ''));
    if (raw.trim() !== '' && v == null) return;
    const o = sc.over[m] || {};
    if (v == null) delete o[key]; else o[key] = Math.abs(v);
    if (o.inc == null && o.exp == null) delete sc.over[m]; else sc.over[m] = o;
    save(); update();
  };
  const moneyInput = (value, onChange) => {
    const inp = h('input', { type: 'text', inputmode: 'decimal', value: value == null ? '' : euroVal(value), style: 'min-height:38px;padding:6px 8px;font-size:15px;text-align:right' });
    inp.addEventListener('change', () => {
      onChange(inp.value);
      const v = inp.value.trim() ? parseAmount(inp.value.replace(/\s/g, '')) : null;
      if (v != null) inp.value = euroVal(Math.abs(v));
    });
    return inp;
  };
  const name = h('input', { type: 'text', value: sc.name });
  name.addEventListener('change', () => { sc.name = name.value.trim() || sc.name; save(); });
  const baseInc = moneyInput(sc.salary, raw => { const v = parseAmount(raw.replace(/\s/g, '')); if (v != null) { sc.salary = Math.abs(v); save(); update(); } });
  const baseExp = moneyInput(sc.expenses, raw => { const v = parseAmount(raw.replace(/\s/g, '')); if (v != null) { sc.expenses = Math.abs(v); save(); update(); } });

  const years = [...new Set(months.map(m => m.slice(0, 4)))];
  sc.years ||= {};
  const yearCells = {};
  const setYear = (y, key, raw) => {
    const v = raw.trim() === '' ? null : parseAmount(raw.replace(/\s/g, ''));
    if (raw.trim() !== '' && v == null) return;
    const o = sc.years[y] || {};
    if (v == null) delete o[key]; else o[key] = Math.abs(v);
    if (o.inc == null && o.exp == null) delete sc.years[y]; else sc.years[y] = o;
    save(); update();
  };
  const yearTable = h('div', { class: 'card' },
    h('h2', null, '📅 Année par année ', h('span', { class: 'muted' }, '· montants par mois')),
    h('div', { style: 'display:grid;grid-template-columns:52px 1fr 1fr 70px;gap:6px;padding:0 0 4px' },
      h('span'), h('span', { class: 'muted small' }, 'Salaire'), h('span', { class: 'muted small' }, 'Dépenses'), h('span', { class: 'muted small', style: 'text-align:right' }, 'Épargne / an')),
    years.map(y => {
      const yv = sc.years[y] || {};
      const n = months.filter(m => m.startsWith(y)).length;
      const inc = moneyInput(yv.inc, raw => setYear(y, 'inc', raw));
      const exp = moneyInput(yv.exp, raw => setYear(y, 'exp', raw));
      const tot = h('span', { class: 'num small' });
      yearCells[y] = { inc, exp, tot };
      return h('div', { style: 'display:grid;grid-template-columns:52px 1fr 1fr 70px;gap:6px;align-items:center;padding:3px 0' },
        h('span', null, h('b', null, y), n < 12 ? h('div', { class: 'muted', style: 'font-size:11px' }, `${n} mois`) : null), inc, exp,
        h('div', { style: 'text-align:right' }, tot));
    }),
    h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Case vide = valeur par défaut. Pour un changement en cours d\'année (embauche en septembre, déménagement…), ouvre l\'année plus bas et modifie les mois concernés.'));
  const yearBlocks = years.map((y, yi) => {
    const ym = months.filter(m => m.startsWith(y));
    const head = h('span', { class: 'muted small' });
    yearHead[y] = head;
    const rows = ym.map(m => {
      const o = sc.over[m] || {};
      const inc = moneyInput(o.inc, raw => setOver(m, 'inc', raw));
      const exp = moneyInput(o.exp, raw => setOver(m, 'exp', raw));
      const net = h('span', { class: 'num small' }), nw = h('span', { class: 'muted small num' });
      const row = h('div', { style: 'display:grid;grid-template-columns:62px 1fr 1fr 74px;gap:6px;align-items:center;padding:4px 4px;border-radius:8px' },
        h('span', { class: 'small', style: 'text-transform:capitalize' }, monthShort(m)),
        inc, exp, h('div', { style: 'text-align:right;line-height:1.15' }, net, h('br'), nw));
      cells[m] = { inc, exp, net, nw, row };
      return row;
    });
    return h('details', { class: 'card' },
      h('summary', null, h('b', null, y), ' ', head),
      h('div', { style: 'display:grid;grid-template-columns:62px 1fr 1fr 74px;gap:6px;padding:4px' },
        h('span'), h('span', { class: 'muted small' }, 'Revenus'), h('span', { class: 'muted small' }, 'Dépenses'), h('span', { class: 'muted small', style: 'text-align:right' }, 'Épargne / total')),
      rows);
  });

  const out = [
    h('button', { class: 'btn sm', style: 'margin-top:4px', onclick: () => { goalsTab = 'scenarios'; go('goals'); } }, '‹ Retour aux scénarios'),
    h('div', { class: 'card' },
      h('div', { class: 'row', style: 'gap:8px' }, h('span', { class: 'dot', style: `background:${SC_COLORS[idx % 4]};width:14px;height:14px` }), h('label', { class: 'f grow', style: 'margin:0' }, name)),
      h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-top:10px' },
        h('label', { class: 'f', style: 'margin:0' }, h('span', null, 'Salaire / mois par défaut (€)'), baseInc),
        h('label', { class: 'f', style: 'margin:0' }, h('span', null, 'Dépenses / mois par défaut (€)'), baseExp)),
      h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Utilisés pour toutes les années que tu ne précises pas.')),
    summary,
    yearTable,
    h('div', { class: 'section-title' }, '🗓️ Mois par mois'),
    ...yearBlocks,
    h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => {
      if (!Object.keys(sc.over).length) { toast('Aucun mois modifié.'); return; }
      if (!confirm('Effacer toutes les modifications mois par mois de ce scénario ? (les montants par année sont conservés)')) return;
      sc.over = {}; save(); refresh();
    } }, 'Effacer les modifications mois par mois'),
  ];
  update();
  return out;
}

function goalsView() {
  const seg = h('div', { class: 'seg', style: 'margin:4px 0 6px' },
    [['goals', '🎯 Objectifs'], ['scenarios', '🧪 Scénarios']].map(([k, l]) => h('button', { class: goalsTab === k ? 'on' : '', onclick: () => { goalsTab = k; refresh(); } }, l)));
  if (goalsTab === 'scenarios') return [seg, ...scenariosView()];
  const savings = S.goals.filter(g => g.type === 'saving');
  const caps = S.goals.filter(g => g.type === 'cap');
  const out = [seg];
  out.push(h('div', { class: 'section-title' }, '🎯 Objectifs d\'épargne'));
  if (!savings.length) out.push(h('div', { class: 'card muted' }, 'Ex. « Fonds d\'urgence : 3 000 € sur le livret A d\'ici juin ».'));
  for (const g of savings) {
    const { cur, ratio } = goalProgress(g);
    const done = cur >= g.target;
    let plan = null;
    if (!done && g.deadline) {
      const m = Math.max(1, monthsBetween(today(), g.deadline));
      plan = g.deadline < today() ? 'Échéance dépassée' : `Il reste ${m} mois → ${fmt0(Math.ceil((g.target - cur) / m / 100) * 100)} à mettre de côté par mois`;
    }
    out.push(h('div', { class: 'card', style: 'cursor:pointer', onclick: () => goalForm(g) },
      h('div', { class: 'row between', style: 'gap:10px' }, h('b', { class: 'ellipsis' }, `${g.emoji || '🎯'} ${g.name}`), h('span', { class: 'muted small ellipsis', style: 'max-width:50%' }, accsText(g))),
      h('div', { class: 'row between', style: 'margin-top:6px' }, h('span', { class: 'num' }, h('b', null, fmt0(cur)), h('span', { class: 'muted' }, ' / ' + fmt0(g.target))), h('b', { class: 'num' }, pct(Math.min(ratio, 1)))),
      h('div', { class: 'bar' }, h('span', { style: `width:${Math.min(100, ratio * 100)}%;background:${done ? 'var(--good)' : 'var(--accent)'}` })),
      h('div', { class: 'muted small', style: 'margin-top:6px' },
        done ? statusChip('good', 'Objectif atteint 🎉') : [g.deadline ? `Échéance : ${new Date(g.deadline + 'T12:00').toLocaleDateString('fr-FR', { day: 'numeric', month: 'long', year: 'numeric' })}` : 'Sans échéance', plan && h('div', null, plan)])));
  }
  out.push(h('div', { class: 'section-title' }, '🚦 Plafonds de dépenses mensuels'));
  if (!caps.length) out.push(h('div', { class: 'card muted' }, 'Ex. « Sorties (restaurants + loisirs) : 250 € max par mois », ou « Toutes mes dépenses : 1 800 € ».'));
  else {
    out.push(monthNav(refresh));
    out.push(h('div', { class: 'card' }, caps.map(g => {
      const hist = Array.from({ length: 6 }, (_, i) => addMonths(curMonth, -i - 1)).filter(m => S.transactions.some(t => monthOf(t.date) === m));
      const ok = hist.filter(m => capSpent(g, m) <= g.target).length;
      return h('div', { style: 'cursor:pointer;border-bottom:1px solid var(--border);padding-bottom:6px' }, capRow(g, curMonth),
        hist.length ? h('div', { class: 'muted small', style: 'margin:-4px 0 6px' }, `Respecté ${ok} mois sur les ${hist.length} précédents`) : null);
    })));
  }
  out.push(h('button', { class: 'btn primary block', style: 'margin-top:16px', onclick: () => goalForm() }, '＋ Nouvel objectif'));
  out.push(h('button', { class: 'btn block', style: 'margin-top:10px', onclick: () => go('forecast') }, '📈 Voir mes prévisions sur 5 ans'));
  return out;
}
/** Sélection multiple en pastilles, avec une pastille « Tout ». */
function multiChips(items, selected, allLabel) {
  let sel = selected ? new Set(selected) : null;
  const el = h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' });
  function draw() {
    el.innerHTML = '';
    el.append(h('button', { type: 'button', class: 'chip' + (sel ? '' : ' on'), onclick: () => { sel = null; draw(); } }, allLabel));
    items.forEach(([id, label]) => el.append(h('button', { type: 'button', class: 'chip' + (sel && sel.has(id) ? ' on' : ''), onclick: () => {
      if (!sel) sel = new Set();
      if (sel.has(id)) sel.delete(id); else sel.add(id);
      if (!sel.size) sel = null;
      draw();
    } }, label)));
  }
  draw();
  return { el, get: () => sel ? [...sel] : null };
}
function goalForm(g = null) {
  const isNew = !g;
  let type = g ? g.type : 'saving';
  const seg = h('div', { class: 'seg' });
  const body = h('div');
  const name = h('input', { type: 'text', placeholder: 'Ex. Fonds d\'urgence', value: g && g.type === 'saving' ? g.name : '' });
  const capName = h('input', { type: 'text', placeholder: 'Ex. Sorties', value: g && g.type === 'cap' ? (g.name || '') : '' });
  const target = h('input', { type: 'text', inputmode: 'decimal', placeholder: '0', value: g ? (g.target / 100).toString().replace('.', ',') : '' });
  const accItems = S.accounts.filter(a => isOpen(a) || (g && (goalAccs(g) || []).includes(a.id))).map(a => [a.id, accLabel(a)]);
  const savAccs = multiChips(accItems, g && g.type === 'saving' ? goalAccs(g) : null, 'Tous mes comptes');
  const capAccs = multiChips(accItems, g && g.type === 'cap' ? goalAccs(g) : null, 'Tous les comptes');
  const capCats = multiChips(S.categories.filter(c => c.kind === 'expense').sort(byName).map(c => [c.id, `${c.emoji} ${c.name}`]),
    g && g.type === 'cap' ? goalCats(g) : null, 'Toutes les dépenses');
  const deadline = h('input', { type: 'date', value: g && g.deadline ? g.deadline : '' });
  function draw() {
    seg.innerHTML = '';
    [['saving', 'Épargner un montant'], ['cap', 'Limiter des dépenses']].forEach(([k, l]) => seg.append(h('button', { type: 'button', class: k === type ? 'on' : '', onclick: () => { type = k; draw(); } }, l)));
    body.innerHTML = '';
    if (type === 'saving') body.append(
      h('label', { class: 'f' }, h('span', null, 'Nom'), name),
      h('label', { class: 'f' }, h('span', null, 'Montant à atteindre (€)'), target),
      h('div', { class: 'f' }, h('span', { class: 'muted small', style: 'display:block;margin-bottom:6px' }, 'Suivi sur le solde de (un ou plusieurs comptes)'), savAccs.el),
      h('label', { class: 'f' }, h('span', null, 'Date limite (optionnel)'), deadline));
    else body.append(
      h('div', { class: 'f' }, h('span', { class: 'muted small', style: 'display:block;margin-bottom:6px' }, 'Catégories concernées (une ou plusieurs)'), capCats.el),
      h('div', { class: 'f' }, h('span', { class: 'muted small', style: 'display:block;margin-bottom:6px' }, 'Comptes concernés'), capAccs.el),
      h('label', { class: 'f' }, h('span', null, 'Plafond par mois (€)'), target),
      h('label', { class: 'f' }, h('span', null, 'Nom (optionnel)'), capName));
  }
  draw();
  const err = h('div', { class: 'err' });
  openSheet(isNew ? 'Nouvel objectif' : 'Modifier l\'objectif', h('form', {
    onsubmit: e => {
      e.preventDefault();
      const v = parseAmount(target.value);
      if (!v || v <= 0) { err.textContent = 'Indique un montant.'; return; }
      const rec = g || { id: uid() };
      delete rec.accountId; delete rec.categoryId;
      if (type === 'saving') {
        if (!name.value.trim()) { err.textContent = 'Donne un nom à l\'objectif.'; return; }
        Object.assign(rec, { type, name: name.value.trim(), target: v, accountIds: savAccs.get(), categoryIds: null, deadline: deadline.value || null, emoji: '🎯' });
      } else {
        Object.assign(rec, { type, name: capName.value.trim(), target: v, categoryIds: capCats.get(), accountIds: capAccs.get(), deadline: null });
      }
      if (isNew) S.goals.push(rec);
      save(); closeSheet(); refresh();
    }
  }, seg, body, err,
    h('div', { class: 'btns' },
      !isNew && h('button', { type: 'button', class: 'btn danger', onclick: () => { if (confirm('Supprimer cet objectif ?')) { S.goals = S.goals.filter(x => x.id !== g.id); save(); closeSheet(); refresh(); } } }, 'Supprimer'),
      h('button', { type: 'submit', class: 'btn primary' }, isNew ? 'Créer' : 'Enregistrer'))));
}

/* =====================================================================
 * Réglages : comptes, catégories, règles, sécurité, sauvegardes
 * ===================================================================== */
/* =====================================================================
 * Recalcul des comptes : solde calculé (départ + mouvements) vs solde saisi depuis la banque
 * ===================================================================== */
function accountMoves(accountId, upTo = null) {
  let sum = 0, n = 0;
  for (const t of S.transactions) {
    if (upTo && t.date > upTo) continue;
    if (t.type === 'transfer') {
      if (t.accountId === accountId) { sum -= t.amount; n++; }
      if (t.toAccountId === accountId) { sum += t.amount; n++; }
    } else if (t.accountId === accountId) { sum += t.type === 'income' ? t.amount : -t.amount; n++; }
  }
  return { sum, n };
}
function recalcView() {
  const out = [h('button', { class: 'btn sm', style: 'margin-top:4px', onclick: () => go('settings') }, '‹ Retour aux réglages'),
    h('p', { class: 'muted small' }, 'Le solde calculé = solde de départ + tous les mouvements enregistrés. Le solde saisi est celui que tu recopies depuis ta banque. Un écart signale souvent un relevé non importé, un mouvement en double ou un solde de départ incorrect.')];
  const totCalc = openAccounts().reduce((s, a) => s + calcBalance(a.id), 0), totShown = netWorth();
  out.push(h('div', { class: 'kpis' },
    h('div', { class: 'kpi' }, h('div', { class: 'label' }, '🧮 Patrimoine calculé'), h('div', { class: 'value num' }, fmt0(totCalc))),
    h('div', { class: 'kpi' }, h('div', { class: 'label' }, '👁️ Patrimoine affiché'), h('div', { class: 'value num' }, fmt0(totShown)),
      h('div', { class: 'sub' }, totShown === totCalc ? 'identique au calcul' : `écart ${fmtSigned(totShown - totCalc)}`))));

  for (const a of openAccounts()) {
    const mv = accountMoves(a.id);
    const calc = calcBalance(a.id);
    const gap = bankGap(a);
    const mode = a.mode === 'bank' && a.bank ? 'bank' : 'calc';
    const seg = h('div', { class: 'seg', style: 'margin:10px 0' },
      [['calc', '🧮 Calculé'], ['bank', '🏦 Saisi (banque)']].map(([k, l]) => h('button', {
        class: mode === k ? 'on' : '', disabled: k === 'bank' && !a.bank, style: k === 'bank' && !a.bank ? 'opacity:.4' : null,
        onclick: () => { a.mode = k; save(); refresh(); toast(k === 'bank' ? 'Le solde affiché suit maintenant celui de ta banque' : 'Le solde affiché est maintenant le solde calculé'); } }, l)));
    const line = (label, value, strong) => h('div', { class: 'row between', style: 'padding:5px 0;border-bottom:1px solid var(--border)' },
      h('span', { class: strong ? '' : 'muted small' }, label), h('span', { class: 'num', style: strong ? 'font-weight:700' : null }, value));
    const bAmt = h('input', { type: 'text', inputmode: 'decimal', placeholder: 'Solde banque €', value: '' });
    const bDate = h('input', { type: 'date', value: today() });
    out.push(h('div', { class: 'card' },
      h('div', { class: 'row', style: 'gap:10px' }, h('div', { class: 'emoji' }, accEmoji(a)), h('b', { class: 'grow ellipsis' }, a.name),
        h('span', { class: 'num', style: 'font-weight:700' }, fmt(balanceOf(a.id)))),
      h('div', { class: 'muted small', style: 'margin-top:2px' }, `Solde affiché dans l'appli (${mode === 'bank' ? 'd\'après ta banque' : 'calculé'})`),
      seg,
      line('Solde de départ', fmt(a.initial || 0)),
      line(`Mouvements (${mv.n})`, fmtSigned(mv.sum)),
      line('= Solde calculé aujourd\'hui', fmt(calc), true),
      a.bank ? [
        line(`Saisi à la main le ${new Date(a.bank.date + 'T12:00').toLocaleDateString('fr-FR')}`, fmt(a.bank.amount), true),
        line(`Calculé au ${new Date(a.bank.date + 'T12:00').toLocaleDateString('fr-FR')}`, fmt(a.bank.amount - gap)),
        h('div', { class: 'row between', style: 'padding:8px 0' },
          Math.abs(gap) < 1 ? statusChip('good', 'Aucun écart') : statusChip(Math.abs(gap) >= 10000 ? 'critical' : 'warning', `Écart de ${fmtSigned(gap)}`),
          Math.abs(gap) >= 1 && h('span', { class: 'muted small' }, gap > 0 ? 'la banque a plus' : 'la banque a moins')),
        Math.abs(gap) >= 1 && h('div', { style: 'display:flex;gap:6px;flex-wrap:wrap' },
          h('button', { class: 'btn sm', style: 'flex:1', onclick: () => {
            if (!confirm(`Ajuster le solde de départ de ${fmtSigned(gap)} pour que le calcul corresponde à ta banque ?`)) return;
            a.initial = (a.initial || 0) + gap; save(); refresh(); toast('✓ Solde de départ ajusté : plus d\'écart');
          } }, 'Ajuster le départ (écart → 0)'),
          h('button', { class: 'btn sm', style: 'flex:1', onclick: () => { txFilter = { q: '', acc: a.id, cat: '', month: '' }; go('tx'); } }, 'Voir les mouvements')),
      ] : h('p', { class: 'muted small', style: 'margin:8px 0 0' }, 'Aucun solde saisi pour l\'instant : indique celui de ta banque ci-dessous pour comparer.'),
      h('div', { style: 'display:grid;grid-template-columns:1fr 1fr auto;gap:6px;margin-top:10px;align-items:center' }, bAmt, bDate,
        h('button', { class: 'btn sm primary', onclick: () => {
          const v = parseAmount(bAmt.value);
          if (v == null || !bDate.value) { toast('Indique le solde de ta banque et sa date.'); return; }
          a.bank = { amount: v, date: bDate.value };
          if (!a.mode) a.mode = 'bank';
          save(); refresh(); toast('Solde banque enregistré');
        } }, 'Saisir')),
      h('div', { class: 'muted small', style: 'margin-top:4px' }, 'Solde lu dans ton appli bancaire, à la date indiquée (mouvements du jour compris).')));
  }
  return out;
}

/** Bloc « Clôturer / Rouvrir » du formulaire de compte. */
function closeBlock(a) {
  if (a.closedAt) return h('div', { class: 'note', style: 'margin:14px 0 4px' },
    `🔒 Compte clôturé le ${new Date(a.closedAt + 'T12:00').toLocaleDateString('fr-FR')}${a.closedAt > today() ? ' (à venir)' : ''}. Ses mouvements restent dans l'historique et les analyses des mois passés.`,
    h('button', { type: 'button', class: 'btn sm', style: 'margin-top:8px;width:100%', onclick: () => { delete a.closedAt; save(); closeSheet(); refresh(); toast('Compte rouvert'); } }, 'Rouvrir le compte'));
  const date = h('input', { type: 'date', value: today() });
  const info = h('div', { class: 'muted small', style: 'margin:6px 0' });
  const others = openAccounts().filter(x => x.id !== a.id);
  const target = h('select', null, h('option', { value: '' }, 'Ne pas virer le solde restant'), others.map(x => h('option', { value: x.id }, `↔ Virer le solde vers ${x.name}`)));
  const upd = () => {
    const b = balanceOf(a.id, date.value || today());
    info.textContent = Math.abs(b) < 1 ? `Solde au ${new Date((date.value || today()) + 'T12:00').toLocaleDateString('fr-FR')} : 0 € ✓` :
      `Il reste ${fmt(b)} sur ce compte à cette date. Vire-le vers un autre compte pour qu'il reste dans ton patrimoine.`;
    target.parentElement && (target.parentElement.style.display = Math.abs(b) < 1 ? 'none' : '');
  };
  date.addEventListener('change', upd);
  const box = h('details', { style: 'margin:14px 0 4px;border:1px solid var(--border);border-radius:12px;padding:10px 12px' },
    h('summary', null, '🔒 Clôturer ce compte'),
    h('p', { class: 'muted small' }, 'Le compte disparaîtra des listes et du patrimoine après la date de fin. Ses mouvements sont gardés pour l\'historique.'),
    h('label', { class: 'f', style: 'margin:6px 0' }, h('span', null, 'Date de fin'), date),
    info,
    h('label', { class: 'f', style: 'margin:6px 0' }, target),
    h('button', { type: 'button', class: 'btn danger block', onclick: () => {
      if (!openAccounts().some(x => x.id !== a.id)) { toast('Garde au moins un autre compte ouvert.'); return; }
      const d = date.value || today();
      const b = balanceOf(a.id, d);
      if (Math.abs(b) >= 1 && target.value) {
        S.transactions.push({ id: uid(), created: Date.now(), source: 'manual', type: 'transfer', amount: Math.abs(b), date: d,
          accountId: b > 0 ? a.id : target.value, toAccountId: b > 0 ? target.value : a.id, categoryId: null, label: `Clôture ${a.name}`, note: '' });
      } else if (Math.abs(b) >= 1 && !confirm(`Il reste ${fmt(b)} sur « ${a.name} » au ${new Date(d + 'T12:00').toLocaleDateString('fr-FR')}. Ce montant ne sera plus compté dans ton patrimoine. Clôturer quand même ?`)) return;
      else if (Math.abs(b) < 1 && !confirm(`Clôturer « ${a.name} » au ${new Date(d + 'T12:00').toLocaleDateString('fr-FR')} ?`)) return;
      // Après la clôture le compte est vide : on le note comme solde « banque » à cette date (garde l'historique juste)
      if (Math.abs(b) < 1 || target.value) { a.bank = { amount: 0, date: d }; a.mode = a.mode || 'bank'; }
      a.closedAt = d;
      save(); closeSheet(); refresh();
      toast(`🔒 « ${a.name} » clôturé${Math.abs(b) >= 1 && target.value ? ` · ${fmt(Math.abs(b))} viré vers ${acc(target.value).name}` : ''}`, 4000);
    } }, 'Clôturer le compte'));
  setTimeout(upd, 0);
  return box;
}

function accountForm(a = null) {
  const isNew = !a;
  const name = h('input', { type: 'text', placeholder: 'Ex. Livret A', value: a ? a.name : '' });
  const type = h('select', null, Object.entries(ACCOUNT_TYPES).map(([k, v]) => h('option', { value: k }, `${v.emoji} ${v.label}`)));
  type.value = a ? a.type : 'courant';
  const real = h('input', { type: 'text', inputmode: 'decimal', placeholder: a ? (balanceOf(a.id) / 100).toFixed(2).replace('.', ',') : '0,00', value: '' });
  const realDate = h('input', { type: 'date', value: today() });
  const match = h('input', { type: 'text', placeholder: 'Ex. 12345678901', value: a ? (a.match || '') : '' });
  const err = h('div', { class: 'err' });
  const nTx = a ? S.transactions.filter(t => t.accountId === a.id || t.toAccountId === a.id).length : 0;
  openSheet(isNew ? 'Nouveau compte' : 'Modifier le compte', h('form', {
    onsubmit: e => {
      e.preventDefault();
      if (!name.value.trim()) { err.textContent = 'Donne un nom au compte.'; return; }
      const bal = real.value.trim() ? parseAmount(real.value) : null;
      if (real.value.trim() && bal == null) { err.textContent = 'Solde illisible.'; return; }
      const bankDate = realDate.value || today();
      if (isNew) S.accounts.push({ id: uid(), name: name.value.trim(), type: type.value, initial: bal || 0, color: PALETTE[S.accounts.length % 8], match: match.value.trim(),
        bank: { amount: bal || 0, date: bankDate }, mode: 'bank' });
      else {
        a.name = name.value.trim(); a.type = type.value; a.match = match.value.trim();
        if (bal != null) { a.bank = { amount: bal, date: bankDate }; if (!a.mode) a.mode = 'bank'; }
      }
      save(); closeSheet(); refresh();
    }
  },
    h('label', { class: 'f' }, h('span', null, 'Nom'), name),
    h('label', { class: 'f' }, h('span', null, 'Type'), type),
    h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:10px' },
      h('label', { class: 'f', style: 'margin-bottom:0' }, h('span', null, 'Solde indiqué par ta banque (€)'), real),
      h('label', { class: 'f', style: 'margin-bottom:0' }, h('span', null, 'Le'), realDate)),
    h('p', { class: 'muted small' }, isNew ? 'Recopie le solde affiché par ta banque. Tu pourras le comparer au solde calculé à partir des mouvements.' :
      [`Solde calculé : ${fmt(calcBalance(a.id))}`, a.bank ? ` · saisi : ${fmt(a.bank.amount)} le ${new Date(a.bank.date + 'T12:00').toLocaleDateString('fr-FR')}` : '', '. ',
        h('a', { href: '#', onclick: e => { e.preventDefault(); closeSheet(); go('recalc'); } }, 'Voir le recalcul et l\'écart')]),
    h('label', { class: 'f' }, h('span', null, 'N° de compte (optionnel)'), match),
    h('p', { class: 'muted small' }, 'Tel qu\'il apparaît sur tes relevés (au moins 5 caractères, les espaces sont ignorés). Il sert à reconnaître tout seul le compte quand tu importes plusieurs relevés.'),
    !isNew && closeBlock(a),
    err,
    h('div', { class: 'btns' },
      !isNew && h('button', { type: 'button', class: 'btn danger', onclick: () => {
        if (S.accounts.length === 1) { toast('Il faut garder au moins un compte.'); return; }
        if (!confirm(nTx ? `Supprimer « ${a.name} » et ses ${nTx} mouvements ?` : `Supprimer « ${a.name} » ?`)) return;
        S.transactions = S.transactions.filter(t => t.accountId !== a.id && t.toAccountId !== a.id);
        S.accounts = S.accounts.filter(x => x.id !== a.id);
        pruneGoals('acc', a.id);
        S.rules = S.rules.filter(r => r.target !== 't:' + a.id);
        save(); closeSheet(); refresh();
      } }, 'Supprimer'),
      h('button', { type: 'submit', class: 'btn primary' }, isNew ? 'Créer' : 'Enregistrer'))));
}

function categoryForm(c = null, kind = 'expense') {
  const isNew = !c;
  let emoji = c ? c.emoji : '📦', color = c ? c.color : PALETTE[S.categories.length % 8], k = c ? c.kind : kind;
  const name = h('input', { type: 'text', placeholder: 'Ex. Sport', value: c ? c.name : '' });
  const grid = h('div', { class: 'emoji-grid' });
  const drawGrid = () => { grid.innerHTML = ''; EMOJIS.forEach(e => grid.append(h('button', { type: 'button', class: e === emoji ? 'on' : '', onclick: () => { emoji = e; drawGrid(); } }, e))); };
  drawGrid();
  const seg = h('div', { class: 'seg' });
  const drawSeg = () => { seg.innerHTML = ''; [['expense', 'Dépense'], ['income', 'Revenu']].forEach(([kk, l]) => seg.append(h('button', { type: 'button', class: kk === k ? 'on' : '', onclick: () => { k = kk; drawSeg(); } }, l))); };
  drawSeg();
  const err = h('div', { class: 'err' });
  const used = c ? S.transactions.filter(t => t.categoryId === c.id).length : 0;
  openSheet(isNew ? 'Nouvelle catégorie' : 'Modifier la catégorie', h('form', {
    onsubmit: e => {
      e.preventDefault();
      if (!name.value.trim()) { err.textContent = 'Donne un nom.'; return; }
      if (isNew) S.categories.push({ id: uid(), name: name.value.trim(), emoji, color, kind: k });
      else {
        if (c.kind !== k && used && !confirm(`${used} mouvements utilisent cette catégorie. Changer son type les rendra « à catégoriser ». Continuer ?`)) return;
        if (c.kind !== k) S.transactions.forEach(t => { if (t.categoryId === c.id) t.categoryId = null; });
        Object.assign(c, { name: name.value.trim(), emoji, color, kind: k });
      }
      save(); closeSheet(); refresh();
    }
  },
    seg,
    h('label', { class: 'f' }, h('span', null, 'Nom'), name),
    h('div', { class: 'f' }, h('span', { class: 'muted small' }, 'Icône'), grid),
    err,
    h('div', { class: 'btns' },
      !isNew && h('button', { type: 'button', class: 'btn danger', onclick: () => {
        if (!confirm(used ? `Supprimer « ${c.name} » ? Ses ${used} mouvements deviendront « à catégoriser ».` : `Supprimer « ${c.name} » ?`)) return;
        S.transactions.forEach(t => { if (t.categoryId === c.id) t.categoryId = null; });
        S.categories = S.categories.filter(x => x.id !== c.id);
        S.rules = S.rules.filter(r => r.target !== 'c:' + c.id);
        pruneGoals('cat', c.id);
        save(); closeSheet(); refresh();
      } }, 'Supprimer'),
      h('button', { type: 'submit', class: 'btn primary' }, isNew ? 'Créer' : 'Enregistrer'))));
}

function ruleForm(r = null) {
  const isNew = !r;
  const pattern = h('input', { type: 'text', placeholder: 'Ex. CARREFOUR', value: r ? r.pattern : '' });
  const target = h('select', null,
    h('optgroup', { label: 'Dépenses' }, S.categories.filter(c => c.kind === 'expense').sort(byName).map(c => h('option', { value: 'c:' + c.id }, `${c.emoji} ${c.name}`))),
    h('optgroup', { label: 'Revenus' }, S.categories.filter(c => c.kind === 'income').sort(byName).map(c => h('option', { value: 'c:' + c.id }, `${c.emoji} ${c.name}`))),
    h('optgroup', { label: 'Virement interne avec' }, S.accounts.filter(a => isOpen(a) || (r && r.target === 't:' + a.id)).map(a => h('option', { value: 't:' + a.id }, `↔ ${a.name}`))));
  if (r) target.value = r.target;
  openSheet(isNew ? 'Nouvelle règle' : 'Modifier la règle', h('form', {
    onsubmit: e => {
      e.preventDefault();
      const p = norm(pattern.value).replace(/[^A-Z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();
      if (!p) return;
      if (isNew) S.rules.push({ id: uid(), pattern: p, target: target.value });
      else Object.assign(r, { pattern: p, target: target.value });
      save(); closeSheet(); refresh();
    }
  },
    h('label', { class: 'f' }, h('span', null, 'Si le libellé contient'), pattern),
    h('label', { class: 'f' }, h('span', null, 'Alors classer en'), target),
    h('p', { class: 'muted small' }, 'Les majuscules et les accents sont ignorés. Si plusieurs règles correspondent, la plus précise (la plus longue) gagne.'),
    h('div', { class: 'btns' },
      !isNew && h('button', { type: 'button', class: 'btn danger', onclick: () => { S.rules = S.rules.filter(x => x.id !== r.id); save(); closeSheet(); refresh(); } }, 'Supprimer'),
      h('button', { type: 'submit', class: 'btn primary' }, 'Enregistrer'))));
}

function settingsView() {
  const out = [];
  // Comptes
  out.push(h('div', { class: 'section-title' }, 'Comptes'));
  out.push(h('div', { class: 'card', style: 'padding:4px 16px' },
    h('ul', { class: 'list' }, openAccounts().map(a => h('li', { onclick: () => accountForm(a) },
      h('div', { class: 'emoji' }, accEmoji(a)),
      h('div', { class: 'grow ellipsis' }, a.name, h('div', { class: 'muted small' }, (ACCOUNT_TYPES[a.type] || ACCOUNT_TYPES.autre).label)),
      h('div', { style: 'text-align:right' }, h('div', { class: 'num' }, fmt(balanceOf(a.id))),
        a.bank && Math.abs(bankGap(a)) >= 1 && h('div', { class: 'small', style: 'color:var(--critical)' }, `écart ${fmtSigned(bankGap(a))}`))))),
    h('div', { style: 'display:flex;gap:8px;margin:8px 0 10px' },
      h('button', { class: 'btn', style: 'flex:1', onclick: () => accountForm() }, '＋ Ajouter'),
      h('button', { class: 'btn', style: 'flex:1', onclick: () => go('recalc') }, '🔄 Recalcul & écarts'))));
  const closed = S.accounts.filter(a => !isOpen(a));
  if (closed.length) out.push(h('details', { class: 'card' },
    h('summary', null, `🔒 Comptes clôturés (${closed.length})`),
    h('ul', { class: 'list' }, closed.map(a => h('li', { onclick: () => accountForm(a) },
      h('div', { class: 'emoji', style: 'opacity:.6' }, accEmoji(a)),
      h('div', { class: 'grow ellipsis' }, a.name, h('div', { class: 'muted small' }, `Clôturé le ${new Date(a.closedAt + 'T12:00').toLocaleDateString('fr-FR')} · ${S.transactions.filter(t => t.accountId === a.id || t.toAccountId === a.id).length} mouvements gardés`)),
      h('span', { class: 'muted' }, '›')))),
    h('p', { class: 'muted small' }, 'Leurs mouvements restent dans l\'historique, les indicateurs et les graphiques des mois passés.')));

  // Catégories
  for (const [kind, title] of [['expense', 'Catégories de dépenses'], ['income', 'Catégories de revenus']]) {
    out.push(h('div', { class: 'section-title' }, title));
    out.push(h('div', { class: 'card', style: 'padding:12px' },
      h('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' },
        S.categories.filter(c => c.kind === kind).sort(byName).map(c => h('button', { class: 'chip', onclick: () => categoryForm(c) }, `${c.emoji} ${c.name}`)),
        h('button', { class: 'chip', style: 'border-style:dashed', onclick: () => categoryForm(null, kind) }, '＋ Ajouter'))));
  }

  // Règles
  out.push(h('div', { class: 'section-title' }, `Règles automatiques (${S.rules.length})`));
  const learn = h('input', { type: 'checkbox', checked: S.settings.learn, style: 'width:22px;height:22px;accent-color:var(--accent)' });
  learn.addEventListener('change', () => { S.settings.learn = learn.checked; save(); });
  const rulesList = h('ul', { class: 'list' }, [...S.rules].sort((a, b) => a.pattern.localeCompare(b.pattern)).map(r => h('li', { onclick: () => ruleForm(r) },
    h('div', { class: 'grow' }, h('div', { class: 'ellipsis', style: 'font-family:ui-monospace,monospace;font-size:14px' }, r.pattern), h('div', { class: 'muted small ellipsis' }, '→ ' + targetLabel(r.target))))));
  out.push(h('div', { class: 'card' },
    h('label', { class: 'row', style: 'cursor:pointer' }, learn, h('span', null, 'Retenir mes choix de catégorie à chaque import')),
    S.rules.length > 0 && h('details', { style: 'margin-top:10px' }, h('summary', null, 'Voir les règles'), rulesList),
    h('button', { class: 'btn block', style: 'margin-top:10px', onclick: () => ruleForm() }, '＋ Ajouter une règle'),
    h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => {
      let n = 0;
      for (const t of S.transactions) {
        if (t.type === 'transfer' || t.categoryId) continue;
        const tg = suggest(t.label);
        if (tg.startsWith('c:')) { const c = cat(tg.slice(2)); if (c && c.kind === t.type) { t.categoryId = c.id; n++; } }
      }
      save(); toast(n ? `${n} mouvement${n > 1 ? 's' : ''} catégorisé${n > 1 ? 's' : ''} ✨` : 'Aucun mouvement à catégoriser avec les règles actuelles.'); refresh();
    } }, '✨ Appliquer les règles aux mouvements non catégorisés')));

  // Sécurité
  out.push(h('div', { class: 'section-title' }, 'Sécurité'));
  const al = h('select', null, [[1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [0, 'Jamais']].map(([v, l]) => h('option', { value: String(v) }, l)));
  al.value = String(S.settings.autoLock);
  al.addEventListener('change', () => { S.settings.autoLock = +al.value; save(); });
  out.push(h('div', { class: 'card' },
    h('label', { class: 'f', style: 'margin-top:0' }, h('span', null, 'Verrouillage automatique après inactivité'), al),
    h('button', { class: 'btn block', onclick: async () => {
      const old = await askPassword('Mot de passe actuel');
      if (old == null) return;
      try { await unseal(await idb.get(VAULT_KEY), old); } catch { toast('Mot de passe actuel incorrect.'); return; }
      const nw = await askPassword('Nouveau mot de passe', '8 caractères minimum. Une courte phrase est idéale.', { confirm: true });
      if (nw == null) return;
      SALT = crypto.getRandomValues(new Uint8Array(16)); ITER = PBKDF2_ITER;
      KEY = await deriveKey(nw, SALT, ITER);
      await flush(); toast('Mot de passe changé 🔒');
    } }, '🔑 Changer le mot de passe'),
    h('button', { class: 'btn block', style: 'margin-top:8px', onclick: lock }, '🔒 Verrouiller maintenant'),
    h('p', { class: 'muted small' }, 'Tes données sont chiffrées (AES-256) sur cet appareil et ne sont jamais envoyées sur Internet.')));

  // Sauvegarde
  out.push(h('div', { class: 'section-title' }, 'Sauvegardes'));
  const persisted = h('span', { class: 'muted small' });
  if (navigator.storage && navigator.storage.persisted) navigator.storage.persisted().then(p => { persisted.textContent = p ? '✓ Stockage protégé contre l\'effacement automatique du navigateur.' : 'Astuce : installe l\'appli sur l\'écran d\'accueil pour que le navigateur ne vide pas ses données.'; });
  out.push(h('div', { class: 'card' },
    h('button', { class: 'btn primary block', onclick: async () => {
      await flush();
      const vault = await idb.get(VAULT_KEY);
      await shareOrDownload(`mon-budget-sauvegarde-${today()}.json`, JSON.stringify(vault), 'application/json');
      S.settings.lastBackup = today(); save();
    } }, '💾 Exporter une sauvegarde chiffrée'),
    h('p', { class: 'muted small' }, 'Le fichier est chiffré avec ton mot de passe : tu peux le ranger sans risque sur Google Drive, iCloud, etc.',
      S.settings.lastBackup ? ` Dernière sauvegarde : ${new Date(S.settings.lastBackup + 'T12:00').toLocaleDateString('fr-FR')}.` : ' Aucune sauvegarde pour l\'instant.'),
    h('button', { class: 'btn block', onclick: async () => {
      const f = await pickFile('.json,application/json');
      if (!f) return;
      let vault;
      try { vault = JSON.parse(await readText(f)); if (vault.app !== 'mon-budget') throw 0; } catch { toast('Ce fichier n\'est pas une sauvegarde Mon Budget.'); return; }
      const pw = await askPassword('Restaurer', 'Mot de passe de cette sauvegarde. Attention : les données actuelles seront remplacées.');
      if (pw == null) return;
      try {
        const r = await unseal(vault, pw);
        if (!confirm('Remplacer toutes les données actuelles par celles de la sauvegarde ?')) return;
        S = migrate(r.data); await flush(); refresh(); toast('Sauvegarde restaurée ✅');
      } catch (ex) { toast(ex.message === 'password' ? 'Mot de passe incorrect.' : 'Sauvegarde illisible.'); }
    } }, '📂 Restaurer une sauvegarde'),
    h('button', { class: 'btn block', style: 'margin-top:8px', onclick: () => {
      if (!confirm('Le fichier CSV ne sera PAS chiffré. Continuer ?')) return;
      const q = s => `"${String(s ?? '').replace(/"/g, '""')}"`;
      const lines = [['Date', 'Type', 'Montant', 'Compte', 'Vers compte', 'Catégorie', 'Libellé', 'Note'].join(';')];
      const TY = { income: 'Revenu', expense: 'Dépense', transfer: 'Virement' };
      for (const t of [...S.transactions].sort((a, b) => a.date.localeCompare(b.date))) {
        const v = t.type === 'expense' ? -t.amount : t.amount;
        lines.push([t.date, TY[t.type], (v / 100).toFixed(2).replace('.', ','), q((acc(t.accountId) || {}).name), q((acc(t.toAccountId) || {}).name || ''), q((cat(t.categoryId) || {}).name || ''), q(t.label), q(t.note)].join(';'));
      }
      shareOrDownload(`mon-budget-export-${today()}.csv`, '﻿' + lines.join('\r\n'), 'text/csv');
    } }, '📤 Exporter en CSV (Excel)'),
    h('div', { style: 'margin-top:10px' }, persisted)));

  // Zone sensible
  out.push(h('div', { class: 'section-title' }, 'Zone sensible'));
  out.push(h('div', { class: 'card' },
    h('button', { class: 'btn danger block', onclick: async () => {
      if (!confirm('Effacer TOUTES les données de cet appareil ?')) return;
      if (!confirm('Dernière confirmation : as-tu une sauvegarde ? Cette action est définitive.')) return;
      await idb.del(VAULT_KEY); S = null; KEY = null; hasVault = false; render();
    } }, '🗑️ Tout effacer'),
    h('p', { class: 'muted small', style: 'text-align:center' }, `Mon Budget v${APP_VERSION} · ${S.transactions.length} mouvements`)));
  return out;
}

/* =====================================================================
 * Démarrage
 * ===================================================================== */
async function boot() {
  if (!window.crypto || !crypto.subtle) {
    $('#app').innerHTML = '';
    $('#app').append(h('div', { class: 'lock' }, h('div', { class: 'box' }, h('h1', null, 'Connexion non sécurisée'), h('p', null, 'Ouvre l\'application en HTTPS (par exemple via GitHub Pages) : le chiffrement n\'est disponible que sur une connexion sécurisée.'))));
    return;
  }
  try { hasVault = !!(await idb.get(VAULT_KEY)); }
  catch (e) {
    $('#app').innerHTML = '';
    $('#app').append(h('div', { class: 'lock' }, h('div', { class: 'box' }, h('h1', null, 'Stockage indisponible'), h('p', null, 'Le navigateur bloque le stockage local (navigation privée ?). Ouvre l\'application dans une fenêtre normale.'))));
    return;
  }
  render();
  if ('serviceWorker' in navigator && location.protocol === 'https:') {
    navigator.serviceWorker.register('sw.js').catch(() => { /* hors ligne indisponible */ });
  }
}

// Exposé uniquement pour les tests automatisés (aucune donnée sensible)
window.__MB_TEST__ = { parseAmount, parseDate, parseCSV, csvAutoMap, csvToRows, parseOFX, merchantKey, parsePdfStatement, pdfToLines };

boot();
})();
