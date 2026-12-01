// Μυϊκός Χάρτης — ελεγκτής εφαρμογής: αναζήτηση, καρτέλες, πρόγραμμα, αξιολόγηση, σύνδεση με τη σκηνή.
import { __G, T, LANG } from './lang.js';
import { MUSCLES, DEPTH_LABEL } from './data/muscles.js';
import { EXERCISES } from './data/exercises.js';
import './data/lang-apply.js';
import { SearchIndex, CONFIDENT } from './search.js';
import { getSample, analyzeExercise, moreExercises, coachReview, ERROR_TEXT, HIDE_CODES } from './claude.js';
import { Viewer } from './viewer.js';
import { fetchRig } from './rig.js';
import * as POSE from './pose.js';
import { Body } from './motion/body.js';
import { Player } from './motion/player.js';
import { MOTIONS } from './motion/library.js';
import { MotionUI, motionBar, motionSteps, motionIdFor } from './motion/ui.js';
import { RULES, SCORED, BANDS, analyze, suggest, summaryText, verdict, bandForScore, fmt as nf } from './review.js';
import { TEMPLATES, PACKS } from './templates.js';
import { evidenceFor } from './evidence.js';

const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* χωρίς αποθήκευση */ } },
};

const PRIMARY = '#ff3b12';
const SECONDARY = '#ffb01f';

// ------------------------------------------------------------------ δεδομένα
const exById = new Map(EXERCISES.map((e) => [e.id, e]));
let custom = store.get('mx.custom', []).filter((e) => e && e.id && Array.isArray(e.p));
for (const e of custom) { e.ai = true; exById.set(e.id, e); window.__mxCustom && window.__mxCustom(e); }
// οι ασκήσεις των προγραμμάτων που έστειλες στον χάρτη από την ενότητα «Προγράμματα» (δεν επανέρχονται στο άνοιγμα)
let userProgram = [];
let shownPrograms = [];

const index = new SearchIndex();
const indexExercise = (e) => index.add({ type: 'exercise', id: e.id, title: e.el, sub: e.en, aliases: [e.el, e.en, ...(e.aka ?? [])], ref: e });
EXERCISES.forEach(indexExercise);
custom.forEach(indexExercise);
for (const [id, m] of Object.entries(MUSCLES)) {
  index.add({ type: 'muscle', id, title: m.el, sub: m.common, aliases: [m.el, m.common, m.la, ...(m.aka ?? []), ...Object.values(m.parts ?? {})], ref: m });
}

function addCustom(ex) {
  exById.set(ex.id, ex);
  custom = [ex, ...custom.filter((c) => c.id !== ex.id)].slice(0, 80);
  store.set('mx.custom', custom);
  indexExercise(ex);
  resolveCache.clear();
}

const unitOf = (id) => id.split('.')[0];
function label(id) {
  const [u, p] = id.split('.');
  const m = MUSCLES[u];
  if (!m) return { main: id, sub: '' };
  return p ? { main: m.parts?.[p] ?? p, sub: m.el } : { main: m.el, sub: m.common !== m.el ? m.common : '' };
}

function exercisesFor(unit) {
  const out = [];
  for (const ex of exById.values()) {
    const pr = ex.p.filter((id) => unitOf(id) === unit);
    const se = ex.s.filter((id) => unitOf(id) === unit);
    if (pr.length) out.push({ ex, role: 'p', ids: pr });
    else if (se.length) out.push({ ex, role: 's', ids: se });
  }
  return out.sort((a, b) => (a.role === b.role ? 0 : a.role === 'p' ? -1 : 1) || (a.ex.ai ? 1 : 0) - (b.ex.ai ? 1 : 0));
}

// Μια άσκηση της βάσης που ταιριάζει καθαρά προηγείται μιας που αναγνώρισε το Claude (αυτές μένουν μόνο σε αυτόν
// τον browser): έτσι το ίδιο όνομα δίνει την ίδια άσκηση σε κάθε συσκευή.
function resolveExercise(text) {
  const r = index.search(text, 6).filter((x) => x.type === 'exercise');
  if (!r[0] || r[0].score < CONFIDENT) return null;
  if (r[0].ref.ai) { const b = r.find((x) => !x.ref.ai && x.score >= 0.8); if (b) return b.ref; }
  return r[0].ref;
}
// τα ονόματα των αποθηκευμένων προγραμμάτων ψάχνονται σε κάθε σχεδίαση της αξιολόγησης
const resolveCache = new Map();
function resolveName(name) {
  if (!resolveCache.has(name)) resolveCache.set(name, resolveExercise(name));
  return resolveCache.get(name);
}

// ------------------------------------------------------------------ σκηνή
let viewer = null;
let modelReady = false;
const state = { mode: null, ex: null, unit: null, ctl: null, claudeOff: false, level: 0 };

// ιστορικό καρτελών για τη γραμμή «Πίσω» (addons/programs.js)
const navStack = [];
let navRestoring = false;
function navSnapshot() {
  const m = state.mode;
  return m === 'exercise' && state.ex ? { m, k: state.ex.id, sc: panel().scrollTop }
    : m === 'muscle' && state.unit ? { m, k: state.unit, side: state.side, sc: panel().scrollTop }
      : m === 'program' || m === 'review' ? { m, k: '', sc: panel().scrollTop } : null;
}
function navPush(key) {
  if (navRestoring) return;
  const s = navSnapshot();
  if (s && `${s.m}:${s.k}` === key) return;
  if (s) {
    navStack.push(s);
    if (navStack.length > 30) navStack.shift();
  }
  // και το πρώτο βήμα από την αρχική γράφεται στο ιστορικό (όχι η αρχική επαναφορά κατά το άνοιγμα)
  if (s || state.mode === 'none') histPush();
}
function navBack() {
  while (navStack.length) {
    const s = navStack.pop();
    navRestoring = true;
    try {
      if (s.m === 'exercise') {
        const e = exById.get(s.k);
        if (!e) continue;
        showExercise(e, { frame: true });
      } else if (s.m === 'muscle') {
        if (!MUSCLES[s.k]) continue;
        showMuscle(s.k, { frame: true, side: s.side });
      } else if (s.m === 'review') showReview();
      else showProgram();
      panel().scrollTop = s.sc || 0;
      return;
    } finally {
      navRestoring = false;
    }
  }
}
// ------------------------------------------------------------------ «Πίσω» του κινητού / browser
// Κάθε βήμα μέσα στην εφαρμογή (νέα καρτέλα, αξιολόγηση, «Προγράμματα», φόρμα) γράφεται στο ιστορικό,
// ώστε το «Πίσω» να γυρίζει στο προηγούμενο βήμα· χωρίς προηγούμενο βήμα πάει στην αρχική. Μια «φρουρά»
// στη βάση του ιστορικού κρατά και το τελευταίο «Πίσω» μέσα στην εφαρμογή, αντί να τη βγάζει έξω.
const backHooks = [];
let histArmed = false, histUsed = false;
function armGuard() {
  if (histArmed) return;
  try { history.pushState({ mx: 'guard' }, ''); histArmed = histUsed = true; } catch { /* χωρίς ιστορικό */ }
}
function histPush() {
  armGuard();
  try { history.pushState({ mx: 'step' }, ''); } catch { /* χωρίς ιστορικό */ }
}
// ένα βήμα πίσω: ό,τι είναι ανοιχτό (προτάσεις, φόρμα, «Προγράμματα»), η προηγούμενη καρτέλα, η αρχική
function appBack() {
  if (!$('#suggest').hidden) { closeSuggest(); return; }
  for (const h of backHooks) if (h()) return;
  if (state.mode === 'review') { leaveReview(); return; }
  if (navStack.length) { navBack(); return; }
  if (state.mode !== 'none') window.__mxProgram.empty();
}
// το κουμπί «Πίσω» της καρτέλας περνά από το ιστορικό, ώστε να μένει συγχρονισμένο με του κινητού
function uiBack() {
  if (history.state && history.state.mx === 'step') history.back();
  else appBack();
}
window.addEventListener('popstate', (e) => {
  if (!histUsed) return;
  if (!e.state || !e.state.mx) histArmed = false;   // ξαναγύρισε στη βάση: η φρουρά καταναλώθηκε
  appBack();
  armGuard();
});
// ο Chrome παραλείπει στο «Πίσω» εγγραφές που μπήκαν χωρίς αλληλεπίδραση: η φρουρά μπαίνει με το πρώτο
// άγγιγμα ή πλήκτρο (και ξανά, αν χρειαστεί, σε κάθε επόμενο)
for (const t of ['pointerdown', 'keydown']) window.addEventListener(t, armGuard, { capture: true, passive: true });

function navLabel() {
  const s = navStack[navStack.length - 1];
  if (!s) return '';
  if (s.m === 'muscle') return __G('Πίσω στον μυ «') + (MUSCLES[s.k]?.el ?? '') + '»';
  if (s.m === 'exercise') return __G('Πίσω στην άσκηση «') + (exById.get(s.k)?.el ?? '') + '»';
  if (s.m === 'review') return T('Back to the review', 'Πίσω στην αξιολόγηση');
  return __G('Πίσω στο πρόγραμμα');
}

// σύνδεση με τα addons (προγράμματα, κίνηση): window.__mxProgram
window.__mxProgram = {
  exById: (id) => exById.get(id) || null,
  get: () => userProgram.slice(),
  shown: () => shownPrograms.slice(),
  navDepth: () => navStack.length,
  navLabel,
  back: uiBack,
  histPush,
  onBack: (fn) => backHooks.push(fn),
  // list: ονόματα ασκήσεων · ids: τα προγράμματα από τα οποία προέρχονται
  set(list, ids = []) {
    userProgram = list.filter((e) => typeof e === 'string' && e.trim());
    shownPrograms = ids.slice();
    renderChips();
  },
  clear: () => clearMap(),
  show: () => showProgram(),
  empty() {
    navStack.length = 0;
    cancelClaude();
    stopMotion();
    state.mode = 'none';
    state.ex = null;
    state.unit = null;
    panel().innerHTML = '<article><div class="eyebrow"><span>' + __G('Αρχική') + '</span></div><h2>' + __G('Διάλεξε τι θες να δεις') + '</h2><p class="sub">' + __G('Γράψε μια άσκηση στην αναζήτηση, πάτα έναν μυ στο σώμα, ή άνοιξε «Προγράμματα» και διάλεξε ένα πρόγραμμά σου.') + '</p>'
      + `<div class="actions"><button type="button" class="btn" data-act="review">${T('Review my programs', 'Αξιολόγηση των προγραμμάτων μου')}</button></div></article>`;
    panel().querySelector('[data-act="review"]').addEventListener('click', () => showReview());
    markChips();
    applyModelState(false);
    renderChips();
  },
  find: (t) => { try { return resolveExercise(t); } catch { return null; } },
  findLoose: (t) => { try { return looseId(t); } catch { return null; } },
  // τα προγράμματα όπως τα βλέπει η αξιολόγηση (μαζί με αλλαγές σετ που δεν γράφτηκαν ακόμα)
  programs: () => reviewPrograms(),
  templates: () => ({
    packs: PACKS.map((k) => ({ id: k.id, name: k.name, note: k.note, ids: TEMPLATES.filter((x) => x.pack === k.id).map((x) => x.id) })),
    list: TEMPLATES.map((t) => ({ id: t.id, name: t.name, perWeek: t.perWeek, items: t.items.filter((it) => exById.has(it.ex)).map((it) => ({ name: exById.get(it.ex).el, sets: it.sets })) })),
  }),
  addTemplates: (ids) => addTemplates(ids),
  // αξιολόγηση
  mode: () => state.mode,
  review: () => showReview(),
  leaveReview,
  onPrograms,
  flush: flushAll,
};

function highlightForExercise(ex) {
  const vals = new Map();
  if (!viewer) return vals;
  const put = (ids, v, color) => {
    for (const m of viewer.meshesFor(ids)) {
      const cur = vals.get(m.userData.id);
      if (!cur || cur.v < v) vals.set(m.userData.id, { v, color });
    }
  };
  put(ex.s, 0.62, SECONDARY);
  put(ex.p, 1, PRIMARY);
  return vals;
}

// σκελετός κίνησης: φορτώνεται μία φορά, όταν χρειαστεί
let rigPromise = null;
function ensureRig() {
  if (!rigPromise) rigPromise = fetchRig('rig.txt').then((rig) => { viewer.attachRig(rig); return rig; });
  return rigPromise;
}
let playerPromise = null;
function ensurePlayer() {
  if (!playerPromise) playerPromise = ensureRig().then((rig) => new Player(viewer, new Body(rig, viewer.meshes)));
  return playerPromise;
}
// κίνηση της άσκησης πάνω στο μοντέλο
let motionUI = null;
// για ασκήσεις του Claude χωρίς δική τους κίνηση: η πιο κοντινή άσκηση της βάσης (όνομα, αλλιώς μύες)
function guessMotion(ex) {
  for (const q of [ex.en, ex.el, ...(ex.aka ?? [])]) {
    if (!q) continue;
    const r = index.search(q, 6).filter((x) => x.type === 'exercise' && MOTIONS[x.id] && !x.ref.ai);
    if (r[0] && r[0].score >= CONFIDENT * 0.8) return r[0].id;
  }
  let best = null, bs = 0;
  for (const e of EXERCISES) {
    const sc = ex.p.reduce((a, id) => a + (e.p.some((x) => unitOf(x) === unitOf(id)) ? 2 : e.s.some((x) => unitOf(x) === unitOf(id)) ? 0.5 : 0), 0)
      + ex.s.reduce((a, id) => a + (e.p.concat(e.s).some((x) => unitOf(x) === unitOf(id)) ? 0.3 : 0), 0);
    if (sc > bs) { bs = sc; best = e.id; }
  }
  return best;
}
function attachMotion() {
  if (!viewer || !modelReady || state.mode !== 'exercise' || !state.ex) return;
  const mid = motionIdFor(state.ex, guessMotion);
  if (!mid) return;
  if (!motionUI) motionUI = new MotionUI({ stage: $('#stage'), ensurePlayer, onRest: () => applyModelState(true) });
  motionUI.attach(state.ex, mid, panel());
}
function stopMotion() { motionUI?.detach(); }

async function initViewer() {
  const stage = $('#stage');
  const loader = $('#loader');
  try {
    viewer = new Viewer(stage, { onHover, onPick, onInteract: hideTip });
    window.__mx = { viewer, state, ensurePlayer, MOTIONS };
  } catch (e) {
    loader.innerHTML = '<p class="msg">' + __G('Ο browser δεν υποστηρίζει WebGL, οπότε το τρισδιάστατο μοντέλο δεν μπορεί να εμφανιστεί. Η αναζήτηση και οι οδηγίες λειτουργούν κανονικά.') + '</p>';
    return;
  }
  const bytes = Number($('#app').dataset.anatomyBytes) || 0;
  try {
    await viewer.load('anatomy.txt', bytes, (p) => {
      $('#loadPct').textContent = `${Math.round(p * 100)}%`;
      $('#loadBar').style.width = `${p * 100}%`;
    });
  } catch (e) {
    loader.innerHTML = `<p class="msg">${__G('Το ανατομικό μοντέλο δεν φορτώθηκε (')}${esc(e.message ?? e)}${__G('). Ανανέωσε τη σελίδα για να ξαναδοκιμάσεις.')}</p>`;
    return;
  }
  loader.hidden = true;
  modelReady = true;
  for (const m of SCORED) for (const mesh of viewer.meshesFor(m.ids)) meshToScored.set(mesh.userData.id, m.id);
  // η καρτέλα μυός χρειάζεται το βάθος του μυός από το μοντέλο
  if (state.mode === 'muscle') showMuscle(state.unit, { frame: true, side: state.side });
  else if (state.mode === 'exercise' && motionIdFor(state.ex, guessMotion)) { applyModelState(false); attachMotion(); }
  else applyModelState(true);
}

function applyModelState(frame) {
  if (!viewer || !modelReady) return;
  viewer.hoverGroup = state.mode === 'review' ? reviewHoverGroup : null;
  if (state.mode === 'exercise') {
    viewer.setSelected(null);
    viewer.setHighlight(highlightForExercise(state.ex));
    if (frame) viewer.frameMeshes(viewer.meshesFor(state.ex.p));
  } else if (state.mode === 'muscle') {
    const vals = new Map();
    for (const m of viewer.meshesFor([state.unit])) vals.set(m.userData.id, { v: 1, color: PRIMARY });
    viewer.setHighlight(vals);
    viewer.setSelected(state.unit);
    if (frame) viewer.focusUnit(state.unit, state.side);
  } else if (state.mode === 'program') {
    viewer.setSelected(null);
    viewer.setHighlight(programHighlight().vals);
    if (frame) viewer.setView('three');
  } else if (state.mode === 'review') {
    viewer.setHighlight(reviewHighlight(lastResult), { xray: false });
    viewer.setSelectedIds(rv.muscle ? scoredMeshIds(rv.muscle) : []);
    if (frame) viewer.setView('front');
  } else {
    viewer.setSelected(null);
    viewer.setHighlight(new Map());
  }
  renderLegend();
}

function renderLegend() {
  const el = $('#legend');
  el.classList.toggle('rv-legend', state.mode === 'review');
  if (state.mode === 'exercise') {
    el.innerHTML = '<span><i class="dot p"></i>' + __G('Κύριοι μύες') + '</span><span><i class="dot s"></i>' + __G('Βοηθητικοί') + '</span><button type="button" class="clear" data-clear>' + __G('Φυσικά χρώματα') + '</button>';
    el.hidden = false;
  } else if (state.mode === 'program') {
    el.innerHTML = '<span>' + __G('Φόρτος προγράμματος') + '</span><span><small>' + __G('λίγος') + '</small><i class="ramp"></i><small>' + __G('πολύς') + '</small></span><button type="button" class="clear" data-clear>' + __G('Φυσικά χρώματα') + '</button>';
    el.hidden = false;
  } else if (state.mode === 'review') {
    const short = {
      top: T('Excellent 9–10', 'Άριστα 9–10'), good: T('Good 7–9', 'Καλά 7–9'), mid: T('Fair 4–7', 'Μέτρια 4–7'),
      low: T('Poor, below 4', 'Ελλιπώς <4'), excess: T('Too much, over 25 sets', 'Υπερβολικά >25 σετ'), none: T('Not trained', 'Καθόλου'),
    };
    el.innerHTML = `<span class="lg-title">${T('How well it is trained', 'Πόσο καλά δουλεύει')}</span>${Object.keys(short).map((b) => `<span><i class="dot" style="background:${BANDS[b].color}"></i>${short[b]}</span>`).join('')}<button type="button" class="clear" data-clear>${__G('Φυσικά χρώματα')}</button>`;
    el.hidden = false;
  } else if (state.mode === 'muscle') {
    el.innerHTML = '<button type="button" class="clear" data-clear>' + __G('Φυσικά χρώματα') + '</button>';
    el.hidden = false;
  } else el.hidden = true;
  el.querySelector('[data-clear]')?.addEventListener('click', clearHighlight);
}

function clearHighlight() {
  if (!viewer) return;
  viewer.setSelected(null);
  viewer.setHighlight(new Map());
  $('#legend').hidden = true;
}

// ------------------------------------------------------------------ tooltip & επιλογή στο μοντέλο
const tip = () => $('#tip');
function hideTip() { tip().hidden = true; }
function onHover(hit, ev) {
  const t = tip();
  if (!hit || !ev) { t.hidden = true; $('#stage').style.cursor = ''; return; }
  const d = hit.data;
  let html;
  const scored = state.mode === 'review' && lastResult ? lastResult.byId[meshToScored.get(d.id)] : null;
  if (scored) {
    html = `<b>${esc(scored.name)}</b>${nf(scored.score)}/10 · ${T(`${nf(scored.V)} sets/week · ${scored.hits}×/week`, `${nf(scored.V)} σετ/εβδ. · ${scored.hits}×/εβδ.`)}`;
  } else if (d.kind === 'muscle') {
    const m = MUSCLES[d.unit];
    const part = m?.parts?.[d.part];
    html = part && part !== m.el ? `<b>${esc(part)}</b>${esc(m.el)}` : `<b>${esc(m?.el ?? d.unit)}</b>${esc(m?.common ?? '')}`;
  } else if (d.kind === 'connective') html = `<b>${esc(d.name)}</b>${__G('Συνδετικός ιστός')}`;
  else if (d.kind === 'eye') html = `<b>${esc(d.name)}</b>`;
  else html = `<b>${esc(d.name)}</b>${__G('Οστό')}`;
  t.innerHTML = html;
  const r = $('#stage').getBoundingClientRect();
  t.style.left = `${Math.min(ev.clientX - r.left, r.width - 200)}px`;
  t.style.top = `${Math.min(ev.clientY - r.top, r.height - 60)}px`;
  t.hidden = false;
  $('#stage').style.cursor = d.kind === 'muscle' ? 'pointer' : '';
}

function onPick(hit) {
  hideTip();
  if (state.mode === 'review') {
    // στην αξιολόγηση ένα κλικ στο σώμα ανοίγει τον μυ στη λίστα «Μύες»
    const sid = hit ? meshToScored.get(hit.data.id) : null;
    rv.muscle = sid ?? null;
    if (sid) rv.tab = 'muscles';
    renderReview({ scrollTo: sid ? `[data-m="${sid}"]` : null });
    viewer.setSelectedIds(sid ? scoredMeshIds(sid) : []);
    return;
  }
  if (hit?.data.kind === 'muscle') {
    showMuscle(hit.data.unit, { side: hit.side, frame: false, part: hit.data.part });
  } else if (!hit) {
    clearHighlight();
  }
}

// ------------------------------------------------------------------ καρτέλες
const panel = () => $('#panel');

function mchip(id, role) {
  const l = label(id);
  return `<button type="button" class="mchip ${role}" data-unit="${esc(unitOf(id))}">${esc(l.main)}${l.sub ? ` <small>${esc(l.sub)}</small>` : ''}</button>`;
}
const list = (arr, cls = 'notes') => (arr?.length ? `<ul class="${cls}">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
const steps = (arr) => (arr?.length ? `<ol class="steps">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : '');

function showExercise(ex, { frame = true } = {}) {
  navPush('exercise:' + ex.id);
  cancelClaude();
  state.mode = 'exercise';
  state.ex = ex;
  state.unit = null;
  window.__mxSel && window.__mxSel('exercise', ex.el);
  const tags = [ex.eq ? `<span class="tag">${esc(ex.eq)}</span>` : '', ex.ai ? '<span class="tag ai">' + __G('Ανάλυση από Claude') + '</span>' : ''].join('');
  const mid = motionIdFor(ex, guessMotion);
  const likeName = mid && mid !== ex.id ? exById.get(mid)?.el : null;
  panel().innerHTML = `
    <article data-exid="${esc(ex.id)}">
      <div class="eyebrow"><span>${__G('Άσκηση')}</span>${tags}</div>
      <h2>${esc(ex.el)}</h2>
      ${ex.en && ex.en !== ex.el ? `<p class="sub">${esc(ex.en)}</p>` : ''}
      <h3>${__G('Κύριοι μύες')}</h3>
      <div class="mchips">${ex.p.map((id) => mchip(id, 'p')).join('')}</div>
      ${ex.s.length ? `<h3>${__G('Βοηθητικοί μύες')}</h3><div class="mchips">${ex.s.map((id) => mchip(id, 's')).join('')}</div>` : ''}
      ${ex.steps?.length ? `<h3>${__G('Πώς γίνεται')}</h3>${mid ? motionBar(ex, mid, likeName) + motionSteps(ex.steps) : steps(ex.steps)}` : ''}
      <div class="two">
        ${ex.tips?.length ? `<div><h3>${__G('Συμβουλές')}</h3>${list(ex.tips)}</div>` : ''}
        ${ex.errs?.length ? `<div><h3>${__G('Συχνά λάθη')}</h3>${list(ex.errs, 'notes bad')}</div>` : ''}
      </div>
      ${userProgram.length ? `<div class="actions"><button type="button" class="btn ghost" data-act="program">${__G('Όλο το πρόγραμμα στο σώμα')}</button></div>` : ''}
      ${ex.ai ? '<p class="disclaimer">' + __G('Η ανάλυση έγινε από το Claude και μπορεί να έχει ανακρίβειες.') + '</p>' : ''}
    </article>`;
  bindMuscleChips(panel());
  panel().querySelector('[data-act="program"]')?.addEventListener('click', () => showProgram());
  panel().scrollTop = 0;
  markChips();
  if (mid && viewer && modelReady) { applyModelState(false); attachMotion(); }
  else { stopMotion(); applyModelState(frame); }
}

function bindMuscleChips(root) {
  root.querySelectorAll('[data-unit]').forEach((b) => b.addEventListener('click', () => showMuscle(b.dataset.unit, { frame: true })));
}

function showMuscle(unit, { side, frame = true, part, extra } = {}) {
  const m = MUSCLES[unit];
  if (!m) return;
  navPush('muscle:' + unit);
  cancelClaude();
  stopMotion();
  state.mode = 'muscle';
  state.unit = unit;
  state.side = side;
  state.ex = null;
  window.__mxSel && window.__mxSel('muscle', unit);
  const depth = viewer && modelReady ? viewer.unitDepth(unit) : 0;
  const rows = exercisesFor(unit);
  const parts = Object.entries(m.parts ?? {});
  const exItem = ({ ex, role, ids }) => {
    const partNote = ids.some((i) => i.includes('.')) ? ` · ${ids.map((i) => label(i).main).join(', ')}` : '';
    return `<li><details>
      <summary><span class="nm">${esc(ex.el)}</span><span class="role ${role}">${role === 'p' ? __G('Κύριος') : __G('Βοηθητικός')}</span><span class="eqx">${esc(ex.eq || ex.en || '')}${esc(partNote)}${ex.ai ? ' · Claude' : ''}</span></summary>
      <div class="exbody" data-exid="${esc(ex.id)}">${steps(ex.steps)}${ex.tips?.length ? `<h3>${__G('Συμβουλή')}</h3>${list(ex.tips.slice(0, 2))}` : ''}
        <div class="actions"><button type="button" class="btn primary" data-ex="${esc(ex.id)}">${__G('Δείξε στο σώμα')}</button></div>
      </div></details></li>`;
  };
  const extraHtml = extra?.length ? `<h3>${__G('Νέες ιδέες από το Claude')}</h3><ul class="exlist">${extra.map((ex) => exItem({ ex, role: ex.p.some((i) => unitOf(i) === unit) ? 'p' : 's', ids: [] })).join('')}</ul>` : '';
  const prim = rows.filter((r) => r.role === 'p');
  const sec = rows.filter((r) => r.role === 's');
  panel().innerHTML = `
    <article>
      <div class="eyebrow"><span>${__G('Μυς ·')} ${esc(m.region)}</span><span class="tag">${DEPTH_LABEL[Math.min(depth, 2)]}</span></div>
      <h2>${esc(m.el)}</h2>
      <p class="latin">${esc(m.la)}</p>
      ${m.common && m.common !== m.el ? `<p class="sub">${__G('Στο γυμναστήριο: «')}${esc(m.common)}»</p>` : ''}
      <p class="fn">${esc(m.fn)}</p>
      ${depth > state.level ? `<div class="deep-note"><span>${__G('Βρίσκεται κάτω από άλλους μύες· στο σώμα φαίνεται σαν λάμψη.')}</span><button type="button" class="btn" data-level="${depth}">${__G('Αφαίρεσε τις πάνω στρώσεις')}</button></div>` : ''}
      ${parts.length > 1 ? `<h3>${__G('Τμήματα')}</h3><div class="parts">${parts.map(([k, v]) => `<button type="button" class="part${part === k ? ' on' : ''}" data-part="${esc(unit)}.${esc(k)}">${esc(v)}</button>`).join('')}</div>` : ''}
      ${extraHtml}
      ${prim.length ? `<h3>${__G('Ασκήσεις όπου είναι κύριος μυς (')}${prim.length})</h3><ul class="exlist">${prim.map(exItem).join('')}</ul>` : ''}
      ${sec.length ? `<h3>${__G('Συμμετέχει επίσης σε (')}${sec.length})</h3><ul class="exlist">${sec.map(exItem).join('')}</ul>` : ''}
      ${!rows.length && !extra?.length ? '<p class="msg">' + __G('Δεν υπάρχουν ασκήσεις με βάρη για αυτόν τον μυ στη βάση.') + '</p>' : ''}
      <div class="actions" id="aiRow"></div>
    </article>`;
  const root = panel();
  root.querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => showExercise(exById.get(b.dataset.ex), { frame: true })));
  root.querySelector('[data-level]')?.addEventListener('click', (e) => setLevel(Number(e.currentTarget.dataset.level)));
  root.querySelectorAll('[data-part]').forEach((b) => {
    const mesh = () => viewer?.byId.get(b.dataset.part);
    b.addEventListener('mouseenter', () => viewer?.setHover(mesh() ?? null));
    b.addEventListener('mouseleave', () => viewer?.setHover(null));
    b.addEventListener('focus', () => viewer?.setHover(mesh() ?? null));
    b.addEventListener('blur', () => viewer?.setHover(null));
    b.addEventListener('click', () => { const ms = mesh(); if (ms) viewer.frameMeshes([ms], { close: true }); });
  });
  root.scrollTop = 0;
  markChips();
  applyModelState(frame);
  offerMoreIdeas(unit, rows);
}

async function offerMoreIdeas(unit, rows) {
  const sample = await getSample();
  const row = $('#aiRow');
  if (!sample || state.claudeOff || !row || state.unit !== unit) return;
  row.innerHTML = '<button type="button" class="btn ghost" id="moreBtn">' + __G('Περισσότερες ασκήσεις από το Claude') + '</button>';
  $('#moreBtn').addEventListener('click', async () => {
    const ctl = new AbortController();
    state.ctl = ctl;
    row.innerHTML = '<div class="thinking"><i class="pulse"></i><span>' + __G('Το Claude ψάχνει ασκήσεις…') + '</span><button type="button" class="btn" id="stopBtn">' + __G('Διακοπή') + '</button></div>';
    $('#stopBtn').addEventListener('click', () => ctl.abort());
    try {
      const found = await moreExercises(unit, rows.map((r) => r.ex.el), { signal: ctl.signal });
      found.forEach(addCustom);
      if (state.unit === unit) showMuscle(unit, { frame: false, extra: found });
    } catch (e) {
      if (HIDE_CODES.has(e?.code)) state.claudeOff = true;
      if (state.unit !== unit) return;
      row.innerHTML = e?.code === 'cancelled' ? '' : `<p class="msg">${esc(ERROR_TEXT[e?.code] ?? __G('Κάτι πήγε στραβά. Δοκίμασε ξανά.'))}</p>`;
      if (e?.code === 'cancelled') offerMoreIdeas(unit, rows);
    } finally {
      if (state.ctl === ctl) state.ctl = null;
    }
  });
}

// ------------------------------------------------------------------ πρόγραμμα
const MAJOR = ['chest', 'deltoid', 'lats', 'trapezius', 'rhomboids', 'rotator_cuff', 'biceps', 'triceps', 'forearm_flex', 'rectus_abd', 'ext_oblique', 'transversus', 'erectors', 'glute_max', 'glute_med', 'quads', 'hamstrings', 'adductors', 'calves', 'tib_ant'];

function programExercises() {
  const seen = new Set();
  const out = [];
  for (const t of userProgram) {
    const ex = resolveExercise(t);
    if (ex && !seen.has(ex.id)) { seen.add(ex.id); out.push(ex); }
  }
  return out;
}

function programHighlight() {
  const exs = programExercises();
  const meshScore = new Map();
  const unitScore = new Map();
  for (const ex of exs) {
    const unitRole = new Map();
    for (const [ids, w] of [[ex.s, 0.5], [ex.p, 1]]) {
      for (const id of ids) unitRole.set(unitOf(id), Math.max(unitRole.get(unitOf(id)) ?? 0, w));
      if (viewer && modelReady) for (const m of viewer.meshesFor(ids)) meshScore.set(m.userData.id, (meshScore.get(m.userData.id) ?? 0) + w);
    }
    for (const [u, w] of unitRole) unitScore.set(u, (unitScore.get(u) ?? 0) + w);
  }
  const max = Math.max(1, ...meshScore.values());
  const vals = new Map();
  const a = hexToRgb(SECONDARY), b = hexToRgb(PRIMARY);
  for (const [id, sc] of meshScore) {
    const k = Math.min(1, sc / max);
    const c = a.map((x, i) => Math.round(x + (b[i] - x) * k));
    vals.set(id, { v: 0.55 + 0.45 * k, color: `rgb(${c.join(',')})` });
  }
  return { vals, unitScore, exs };
}
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }

function showProgram() {
  navPush('program:');
  cancelClaude();
  stopMotion();
  state.mode = 'program';
  state.ex = null;
  state.unit = null;
  window.__mxSel && window.__mxSel('program');
  const { unitScore, exs } = programHighlight();
  const rows = [...unitScore.entries()].sort((a, b) => b[1] - a[1]);
  const max = Math.max(1, ...unitScore.values());
  const gaps = MAJOR.filter((u) => !unitScore.has(u));
  panel().innerHTML = `
    <article>
      <div class="eyebrow"><span>${__G('Το πρόγραμμά σου')}</span><span class="tag">${exs.length} ${__G('ασκήσεις')}</span></div>
      <h2>${__G('Ποιους μύες δουλεύει όλο το πρόγραμμα')}</h2>
      <p class="sub">${__G('Κύρια συμμετοχή = 1 πόντος, βοηθητική = ½. Όσο πιο κόκκινο στο σώμα, τόσο περισσότερη δουλειά.')}</p>
      <h3>${__G('Φόρτος ανά μυ')}</h3>
      <div class="load-rows">${rows.map(([u, sc]) => `<button type="button" class="load-row" data-unit="${esc(u)}"><span>${esc(MUSCLES[u]?.el ?? u)}</span><span class="meter"><i style="width:${(sc / max) * 100}%"></i></span><span class="n">${sc % 1 ? sc.toFixed(1) : sc}</span></button>`).join('')}</div>
      ${gaps.length ? `<h3>${__G('Μεγάλες μυϊκές ομάδες που λείπουν')}</h3><div class="mchips">${gaps.map((u) => `<button type="button" class="mchip s" data-unit="${esc(u)}">${esc(MUSCLES[u].common || MUSCLES[u].el)}</button>`).join('')}</div><p class="sub">${__G('Πάτα μια ομάδα για να δεις ασκήσεις που τη δουλεύουν.')}</p>` : '<p class="msg">' + __G('Το πρόγραμμα καλύπτει όλες τις μεγάλες μυϊκές ομάδες.') + '</p>'}
      <h3>${__G('Ασκήσεις')}</h3>
      <div class="mchips">${exs.map((ex) => `<button type="button" class="chip" data-ex="${esc(ex.id)}">${esc(ex.el)}</button>`).join('')}</div>
    </article>`;
  bindMuscleChips(panel());
  panel().querySelectorAll('[data-ex]').forEach((b) => b.addEventListener('click', () => showExercise(exById.get(b.dataset.ex))));
  panel().scrollTop = 0;
  markChips();
  applyModelState(true);
}

// όνομα για τα chips: όπως λέγεται η άσκηση στη γλώσσα της εφαρμογής
function displayName(t) {
  try { return resolveExercise(t)?.el || t; } catch { return t; }
}

function renderChips() {
  const box = $('#chips');
  const items = [
    ...(userProgram.length ? ['<button type="button" class="chip all" data-all="1">' + __G('Όλο το πρόγραμμα') + '</button>'] : []),
    ...userProgram.map((t) => `<button type="button" class="chip" data-q="${esc(t)}">${esc(displayName(t))}</button>`),
  ];
  box.innerHTML = items.join('');
  box.querySelector('[data-all]')?.addEventListener('click', showProgram);
  box.querySelectorAll('[data-q]').forEach((b) => b.addEventListener('click', () => { $('#exInput').value = b.dataset.q; run(b.dataset.q); }));
  markChips();
}

// «Καθαρισμός χάρτη»: πίσω στο σώμα μόνο του, χωρίς άσκηση, μυ, προγράμματα, αναζήτηση ή επισημάνσεις
function clearMap() {
  flushAll();
  cancelClaude();
  stopMotion();
  userProgram = [];
  shownPrograms = [];
  const inp = $('#exInput');
  if (inp) inp.value = '';
  const sg = $('#suggest');
  if (sg) { sg.hidden = true; inp?.setAttribute('aria-expanded', 'false'); }
  rv.muscle = null;
  window.__mxSel && window.__mxSel(null);
  window.__mxProgram.empty();
  if (viewer && modelReady) {
    viewer.setSelectedIds?.([]);
    viewer.setView('three');
  }
  setLevel(0);
  window.scrollTo(0, 0);
}

function markChips() {
  document.querySelectorAll('#chips [data-q]').forEach((b) => {
    const on = state.mode === 'exercise' && resolveExercise(b.dataset.q)?.id === state.ex?.id;
    (b.classList.contains('chip-txt') ? b.parentElement : b).setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  $('#chips [data-all]')?.setAttribute('aria-pressed', state.mode === 'program' ? 'true' : 'false');
}

// ------------------------------------------------------------------ αξιολόγηση προγράμματος
// Βαθμολογεί τα αποθηκευμένα προγράμματα του χρήστη (addons/programs.js → window.__mxPrograms)
// με τους κανόνες του review.js. Οι αλλαγές από εδώ (σετ, φορές την εβδομάδα, ποια μετράνε στην
// εβδομάδα) γράφονται στο plan κάθε προγράμματος, μαζεμένες ανά ~0,7 s.
const BAND_INK = { none: '#14181f', low: '#ffffff', mid: '#14181f', good: '#14181f', top: '#0b2416', excess: '#ffffff' };
const pill = (score, band) => `<span class="rv-pill" style="background:${BANDS[band].color};color:${BAND_INK[band]}">${nf(score)}</span>`;
const meshToScored = new Map();
let lastResult = null;
// το πλάνο όπως είναι γραμμένο, ό,τι έγινε στην πράξη (καρτέλα Ημερολόγιο) και τα στοιχεία του ημερολογίου
let lastPlan = null, lastDone = null, lastCal = null;
const rv = { tab: 'programs', view: 'done', open: new Set(), opened: false, muscle: null, tips: false, allTips: false, target: null, coach: null, flash: '', sampleOK: false, sig: '' };
const progApi = () => window.__mxPrograms || null;
const pend = new Map();
const pendTimers = new Map();

function scoredMeshIds(id) {
  const m = SCORED.find((x) => x.id === id);
  return m && viewer && modelReady ? viewer.meshesFor(m.ids).map((x) => x.userData.id) : [];
}
function reviewHoverGroup(mesh) {
  const sid = meshToScored.get(mesh.userData.id);
  return sid ? new Set(scoredMeshIds(sid)) : new Set([mesh.userData.id]);
}
function reviewHighlight(result) {
  const vals = new Map();
  if (!viewer || !modelReady || !result) return vals;
  for (const m of result.muscles) {
    for (const mesh of viewer.meshesFor(m.ids)) vals.set(mesh.userData.id, { v: m.band === 'none' ? 0.85 : 0.97, color: BANDS[m.band].color });
  }
  return vals;
}

const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
function planOf(p) {
  const pl = p.plan && typeof p.plan === 'object' ? p.plan : {};
  return {
    perWeek: clampInt(pl.perWeek, 1, 6, 1),
    inWeek: pl.inWeek !== false,
    sets: (Array.isArray(pl.sets) ? pl.sets : []).filter((x) => x && typeof x.name === 'string').map((x) => ({ name: x.name, n: clampInt(x.n, 1, 20, 3) })),
  };
}
// σετ μιας άσκησης: ίδιο όνομα, αλλιώς ίδια άσκηση με άλλο όνομα (μετονομασία στα «Προγράμματα»), αλλιώς 3.
// Για μετονομασία μετράνε και τα «ορφανά» σετ (όνομα που δεν υπάρχει πια στη λίστα) με χαλαρότερο ταίριασμα.
function looseId(text) {
  const r = index.search(text, 3).filter((x) => x.type === 'exercise');
  return r[0] && r[0].score >= 0.5 ? r[0].id : null;
}
function setsOf(plan, name, names = null) {
  const same = plan.sets.find((x) => x.name === name);
  if (same) return same.n;
  const id = resolveName(name)?.id ?? looseId(name);
  if (!id) return 3;
  const moved = plan.sets.find((x) => resolveName(x.name)?.id === id)
    ?? (names ? plan.sets.find((x) => !names.includes(x.name) && looseId(x.name) === id) : null);
  return moved ? moved.n : 3;
}

// τα αποθηκευμένα προγράμματα όπως τα θέλει το analyze(), μαζί με τις αλλαγές που δεν γράφτηκαν ακόμα
function reviewPrograms() {
  const api = progApi();
  if (!api) return [];
  return api.list().map((raw) => {
    const p = pend.has(raw.id) ? { ...raw, ...pend.get(raw.id) } : raw;
    const plan = planOf(p);
    const names = (Array.isArray(p.exercises) ? p.exercises : []).filter((x) => typeof x === 'string' && x.trim());
    return {
      id: p.id, name: String(p.name ?? ''), perWeek: plan.perWeek, active: plan.inWeek, plan, names,
      items: names.map((name, i) => ({ i, name, ex: resolveName(name)?.id ?? null, sets: setsOf(plan, name, names) })),
    };
  });
}

// fn({names, plan}) → {names?, plan?}: αλλαγή ενός προγράμματος, που γράφεται λίγο αργότερα
function changeProgram(id, fn) {
  const p = reviewPrograms().find((x) => x.id === id);
  if (!p) return null;
  const next = fn({ names: p.names.slice(), plan: { ...p.plan, sets: p.plan.sets.map((x) => ({ ...x })) } });
  const names = next.names ?? p.names;
  const plan = next.plan ?? p.plan;
  // στο plan μένουν τα σετ κάθε άσκησης που υπάρχει στη λίστα, ρητά
  plan.sets = [...new Set(names)].map((name) => ({ name, n: setsOf(plan, name, names) }));
  pend.set(id, { ...pend.get(id), plan, ...(next.names ? { exercises: names } : {}) });
  clearTimeout(pendTimers.get(id));
  pendTimers.set(id, setTimeout(() => flushProgram(id), 700));
  if (rv.coach?.status !== 'thinking') rv.coach = null;
  return p;
}
async function flushProgram(id) {
  clearTimeout(pendTimers.get(id));
  pendTimers.delete(id);
  const ch = pend.get(id);
  const api = progApi();
  if (!ch || !api) return;
  try {
    await api.patch(id, ch);
  } catch {
    rv.flash = T('A change could not be saved. Try again.', 'Μια αλλαγή δεν αποθηκεύτηκε. Δοκίμασε ξανά.');
  }
  if (pend.get(id) === ch) pend.delete(id);
  if (state.mode === 'review') renderReview({ ifChanged: !rv.flash });
}
function flushAll() { for (const id of [...pend.keys()]) flushProgram(id); }
window.addEventListener('pagehide', flushAll);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushAll(); });

// τα προγράμματα άλλαξαν (εδώ, στην ενότητα «Προγράμματα» ή σε άλλη συσκευή)
function onPrograms() {
  if (state.mode === 'review') renderReview({ ifChanged: true });
  window.__mxProg?.refreshCards?.();
}

async function addTemplates(ids) {
  const api = progApi();
  if (!api || !api.ready()) return [];
  const taken = new Set(api.list().map((p) => p.name));
  const made = [];
  for (const id of ids) {
    const t = TEMPLATES.find((x) => x.id === id);
    if (!t) continue;
    const items = t.items.filter((it) => exById.has(it.ex));
    const names = items.map((it) => exById.get(it.ex).el);
    let name = t.name;
    for (let k = 2; taken.has(name); k++) name = `${t.name} ${k}`;
    taken.add(name);
    const pid = await api.create({ name, exercises: names, plan: { perWeek: t.perWeek, inWeek: true, sets: items.map((it, i) => ({ name: names[i], n: it.sets })) } });
    made.push({ id: pid, name, perWeek: t.perWeek });
  }
  return made;
}

function showReview({ frame = true } = {}) {
  navPush('review:');
  cancelClaude();
  stopMotion();
  state.mode = 'review';
  state.ex = null;
  state.unit = null;
  window.__mxSel && window.__mxSel('review');
  renderReview({ fresh: true });
  markChips();
  applyModelState(frame);
}

// «Χάρτης» ενώ φαίνεται η αξιολόγηση: πίσω στην προηγούμενη καρτέλα, αλλιώς στο πρόγραμμα/αρχική
function leaveReview() {
  if (state.mode !== 'review') return;
  flushAll();
  if (navStack.length) { navBack(); return; }
  navRestoring = true;
  try {
    if (userProgram.length) showProgram();
    else window.__mxProgram.empty();
  } finally {
    navRestoring = false;
  }
}

function muscleStatus(m) {
  const twice = (m.freqTarget ?? RULES.freqTarget) >= 2;
  if (m.V <= 0) return T(`Not trained. Target: at least ${m.min} sets a week${twice ? ', over 2 sessions' : ''}.`, `Δεν δουλεύει. Στόχος: τουλάχιστον ${m.min} σετ την εβδομάδα${twice ? ', σε 2 προπονήσεις' : ''}.`);
  const out = [];
  if (m.V < m.min) out.push(T(`${nf(m.V)} sets a week: about ${Math.ceil(m.min - m.V)} short of the ${m.min}-set target.`, `${nf(m.V)} σετ την εβδομάδα: λείπουν περίπου ${Math.ceil(m.min - m.V)} για τον στόχο των ${m.min}.`));
  else if (m.V <= m.max) out.push(T(`${nf(m.V)} sets a week: within the optimal ${m.min}–${m.max} range.`, `${nf(m.V)} σετ την εβδομάδα: μέσα στο βέλτιστο εύρος ${m.min}–${m.max}.`));
  else if (m.V <= RULES.excess) out.push(T(`${nf(m.V)} sets a week: a little above optimal, fine if you recover well.`, `${nf(m.V)} σετ την εβδομάδα: λίγο πάνω από το βέλτιστο, εντάξει αν αναρρώνεις καλά.`));
  else out.push(T(`${nf(m.V)} sets a week: a lot of volume for little extra benefit.`, `${nf(m.V)} σετ την εβδομάδα: πολύς όγκος με μικρό επιπλέον όφελος.`));
  const fq = twice ? 2 : 1;
  const times = (x) => (x === 1 ? T('once', '1 φορά') : T(`${nf(x)} times`, `${nf(x)} φορές`));
  out.push(m.hits <= 0 ? T('The sets are scattered: less than 1.5 in any session.', 'Τα σετ είναι σκόρπια: λιγότερα από 1,5 σε κάθε προπόνηση.')
    : m.hits >= fq ? (m.hits === 1 && !twice ? T('Trained once a week, which is enough for maintenance.', 'Δουλεύει 1 φορά την εβδομάδα, που αρκεί για διατήρηση.') : T(`Trained ${times(m.hits)} a week.`, `Δουλεύει ${times(m.hits)} την εβδομάδα.`))
      : T(`Trained ${times(m.hits)} a week (target: ${twice ? 'twice' : 'once'}).`, `Δουλεύει ${times(m.hits)} την εβδομάδα (στόχος: ${twice ? '2' : '1'}).`));
  if (m.maxS > m.cap) out.push(T(`Up to ${nf(m.maxS)} sets in one session; above about ${m.cap} the returns drop.`, `Έως ${nf(m.maxS)} σετ σε μία προπόνηση· πάνω από ~${m.cap} η απόδοση πέφτει.`));
  if (m.direct) out.push(T('Only direct ab work counts here (crunches, leg raises, ab wheel, planks…): squats, deadlifts and presses work the abs only a little. ', 'Εδώ μετράει μόνο η άμεση δουλειά κοιλιακών (crunches, ανυψώσεις ποδιών, ροδάκι, σανίδες…): τα καθίσματα, οι άρσεις και οι πιέσεις τους δουλεύουν ελάχιστα. ')
    + T(`Aim for ${m.min}–${m.max} hard sets a week of 8–20 reps${twice ? ', over 2–4 short sessions' : ''}.`, `Στόχος ${m.min}–${m.max} σκληρά σετ την εβδομάδα με 8–20 επαναλήψεις${twice ? ', σε 2–4 σύντομες προπονήσεις' : ''}.`));
  return out.join(' ');
}

// ο βαθμός του μυός (η προπόνησή του) και τα άλλα σήματα για τον ίδιο μυ, που μετράνε στους δικούς τους παράγοντες
function muscleParts(m, result) {
  if (m.V <= 0) return '';
  const g = result.goal;
  const rows = [];
  const tgt = g && m.min !== m.baseMin ? T(`target ${m.min}+ sets for ${g.label.toLowerCase()}`, `στόχος ${m.min}+ σετ για ${g.label.toLowerCase()}`) : T(`target ${m.min}+ sets`, `στόχος ${m.min}+ σετ`);
  rows.push([T('Sets & times a week', 'Σετ & φορές την εβδομάδα'), result.mode === 'done' ? T('Calendar', 'Ημερολόγιο') : T('Programs', 'Προγράμματα'), nf(m.base) + '/10',
    tgt + (m.weeks ? T(` · met in ${m.met} of ${m.weeks.length} weeks`, ` · πιάστηκε ${m.met} από ${m.weeks.length} εβδομάδες`) : '') + T(' · this muscle’s score', ' · ο βαθμός του μυός')]);
  const hold = !!(g && g.hold);
  if (m.prog != null) rows.push([hold ? T('Loads held', 'Διατήρηση φορτίων') : T('Load progression', 'Πρόοδος φορτίου'), T('Progress', 'Πρόοδος'), nf(m.prog) + '/10',
    T(`${m.logged} of ${m.contrib.length} exercises logged · counts in the ${hold ? 'Loads held' : 'Progressive overload'} factor`, `${m.logged} από ${m.contrib.length} ασκήσεις καταγεγραμμένες · μετράει στον παράγοντα ${hold ? 'Διατήρηση φορτίων' : 'Πρόοδος φορτίου'}`)]);
  if (m.trend) rows.push([m.trend.name, T('Body', 'Σώμα'), (m.trend.delta >= 0 ? '+' : '−') + window.__mxBody.fmtCm(Math.abs(m.trend.delta)) + ' cm',
    T(`in ${m.trend.weeks} weeks`, `σε ${m.trend.weeks} εβδομάδες`) + (m.flat ? T(' · not growing', ' · δεν μεγαλώνει') : '') + T(' · counts in Body results', ' · μετράει στα Αποτελέσματα σώματος')]);
  return `<ul class="rv-mparts">${rows.map(([a, tab, v, note]) => `<li><span>${esc(a)} <small>· ${esc(tab)}</small></span><b>${esc(v)}</b><small>${esc(note)}</small></li>`).join('')}</ul>`;
}

// εβδομάδες του Ημερολογίου για έναν μυ: πιάστηκε ο εβδομαδιαίος στόχος (σετ και φορές);
const shortDate = (d) => { const [y, mo, da] = d.split('-').map(Number); return new Date(y, mo - 1, da, 12).toLocaleDateString(LANG === 'en' ? 'en-GB' : 'el-GR', { day: 'numeric', month: 'short' }); };
const WK_MARK = { met: '✓', part: '½', miss: '✗' };
function weekMarks(m) {
  if (!m.weeks) return '';
  return `<span class="rv-wks" aria-hidden="true">${m.weeks.map((w) => `<i class="wk-${w.state}"></i>`).join('')}</span><span class="sr">${esc(T(`, weekly target met in ${m.met} of ${m.weeks.length} weeks`, `, εβδομαδιαίος στόχος σε ${m.met} από ${m.weeks.length} εβδομάδες`))}</span>`;
}
function weekTable(m) {
  if (!m.weeks) return '';
  const fq = m.freqTarget ?? RULES.freqTarget;
  const times = (x) => (x === 1 ? T('1 time', '1 φορά') : T(`${x} times`, `${x} φορές`));
  return `<div class="rv-wtab">
    <p class="rv-wh">${esc(T(`Week by week: target ${m.min}+ sets over ${fq === 1 ? '1 session' : `${fq} sessions`}. Met in ${m.met} of ${m.weeks.length} weeks.`, `Εβδομάδα με εβδομάδα: στόχος ${m.min}+ σετ σε ${fq === 1 ? '1 προπόνηση' : `${fq} προπονήσεις`}. Πιάστηκε ${m.met} από ${m.weeks.length} εβδομάδες.`))}</p>
    <ul class="rv-wlist">${m.weeks.map((w) => `<li class="wk-${w.state}"><span class="rv-wm" aria-hidden="true">${WK_MARK[w.state]}</span><span>${esc(`${shortDate(w.start)} – ${shortDate(w.end)}`)}${w.gap ? ` <small>${esc(T('break left out', 'χωρίς το διάλειμμα'))}</small>` : ''}</span><b>${esc(T(`${nf(w.V)} sets · ${times(w.hits)}`, `${nf(w.V)} σετ · ${times(w.hits)}`))}</b><small>${esc(w.met ? T('target met', 'ο στόχος πιάστηκε') : w.state === 'part' ? T(`short of the target (${w.V < m.min ? `${nf(m.min - w.V)} sets` : ''}${w.V < m.min && w.hits < fq ? ', ' : ''}${w.hits < fq ? (fq - w.hits === 1 ? '1 session' : `${fq - w.hits} sessions`) : ''})`, `κάτω από τον στόχο (${w.V < m.min ? `${nf(m.min - w.V)} σετ` : ''}${w.V < m.min && w.hits < fq ? ', ' : ''}${w.hits < fq ? (fq - w.hits === 1 ? '1 προπόνηση' : `${fq - w.hits} προπονήσεις`) : ''})`) : w.V <= 0 ? T('not trained', 'δεν δούλεψε') : T('missed: under half the sets', 'χάθηκε: κάτω από τα μισά σετ'))}</small></li>`).join('')}</ul>
  </div>`;
}

function vbar(m) {
  const S = 30;
  const pct = (x) => `${(Math.min(S, Math.max(0, x)) / S) * 100}%`;
  return `<div class="rv-vbar" role="img" aria-label="${esc(T(`${nf(m.V)} sets, target ${m.min} to ${m.max}`, `${nf(m.V)} σετ, στόχος ${m.min} έως ${m.max}`))}">
    <i class="rv-zone" style="left:${pct(m.min)};width:calc(${pct(m.max)} - ${pct(m.min)})"></i>
    <i class="rv-mark" style="left:${pct(m.V)};background:${BANDS[m.band].color}"></i>
  </div>
  <div class="rv-vticks"><span style="left:0">0</span><span style="left:${pct(m.min)}">${m.min}</span><span style="left:${pct(m.max)}">${m.max}</span><span style="left:100%">30+</span></div>`;
}

const perWeekLabel = (n) => T(`${n}× / week`, `${n}× / εβδ.`);
const setsWord = (n) => T(n === 1 ? 'set' : 'sets', 'σετ');

function tabPrograms(progs) {
  const canAsk = !state.claudeOff;
  const cards = progs.map((p) => {
    const open = rv.open.has(p.id);
    const known = p.items.filter((it) => it.ex);
    const unknown = p.items.length - known.length;
    const perSession = known.reduce((a, it) => a + it.sets, 0);
    const items = p.items.map((it) => {
      const ex = it.ex ? exById.get(it.ex) : null;
      const nm = ex ? ex.el : it.name;
      return ex ? `<li>
          <span class="rv-iname">${esc(nm)}${ex.ai ? ' <small>Claude</small>' : ''}</span>
          <span class="rv-stepper"><button type="button" data-dec="${it.i}" data-key="dec:${esc(p.id)}:${it.i}" aria-label="${esc(T(`Fewer sets of ${nm}`, `Λιγότερα σετ για ${nm}`))}">−</button><output aria-live="polite">${it.sets} <small>${setsWord(it.sets)}</small></output><button type="button" data-inc="${it.i}" data-key="inc:${esc(p.id)}:${it.i}" aria-label="${esc(T(`More sets of ${nm}`, `Περισσότερα σετ για ${nm}`))}">+</button></span>
        </li>`
        : `<li class="rv-unknown">
          <span class="rv-iname">${esc(nm)} <small>${T('not recognised, not scored', 'δεν αναγνωρίστηκε, δεν βαθμολογείται')}</small></span>
          <span class="rv-stepper"><button type="button" data-dec="${it.i}" data-key="dec:${esc(p.id)}:${it.i}" aria-label="${esc(T(`Fewer sets of ${nm}`, `Λιγότερα σετ για ${nm}`))}">−</button><output aria-live="polite">${it.sets} <small>${setsWord(it.sets)}</small></output><button type="button" data-inc="${it.i}" data-key="inc:${esc(p.id)}:${it.i}" aria-label="${esc(T(`More sets of ${nm}`, `Περισσότερα σετ για ${nm}`))}">+</button></span>
          ${canAsk ? `<button type="button" class="rv-link rv-recog" data-recog="${it.i}" data-key="recog:${esc(p.id)}:${it.i}">${T('Recognise with Claude', 'Αναγνώριση με το Claude')}</button>` : ''}
        </li>`;
    }).join('');
    const meta = [
      T(`${p.items.length} ${p.items.length === 1 ? 'exercise' : 'exercises'}`, `${p.items.length} ${p.items.length === 1 ? 'άσκηση' : 'ασκήσεις'}`),
      T(`${perSession} sets per session`, `${perSession} σετ ανά προπόνηση`),
      p.active ? T(`${perSession * p.perWeek} sets a week`, `${perSession * p.perWeek} σετ την εβδομάδα`) : T('not in the week', 'εκτός εβδομάδας'),
      unknown ? T(`${unknown} not recognised`, `${unknown} δεν ${unknown === 1 ? 'αναγνωρίστηκε' : 'αναγνωρίστηκαν'}`) : '',
    ].filter(Boolean).join(' · ');
    return `<section class="rv-prog${p.active ? ' on' : ''}" data-pid="${esc(p.id)}">
      <div class="rv-phead">
        <input type="checkbox" id="rvon-${esc(p.id)}" data-on data-key="on:${esc(p.id)}" ${p.active ? 'checked' : ''}>
        <label for="rvon-${esc(p.id)}" class="rv-pname">${esc(p.name)}</label>
        <select data-week data-key="week:${esc(p.id)}" aria-label="${esc(T(`Times a week for ${p.name}`, `Φορές την εβδομάδα για ${p.name}`))}">${[1, 2, 3, 4, 5, 6].map((n) => `<option value="${n}"${n === p.perWeek ? ' selected' : ''}>${perWeekLabel(n)}</option>`).join('')}</select>
        <button type="button" class="rv-icon" data-toggle data-key="tog:${esc(p.id)}" aria-expanded="${open}" aria-label="${esc(open ? T(`Close ${p.name}`, `Κλείσιμο ${p.name}`) : T(`Sets of ${p.name}`, `Σετ του ${p.name}`))}">${open ? '▴' : '▾'}</button>
      </div>
      <p class="rv-pmeta">${meta}</p>
      ${open ? `<div class="rv-pbody">
        ${p.items.length ? `<ul class="rv-items">${items}</ul>` : `<p class="sub">${T('No exercises yet.', 'Δεν έχει ασκήσεις ακόμα.')}</p>`}
        <button type="button" class="rv-link" data-edit>${T('Add, remove or rename exercises in the Programs section', 'Πρόσθεσε, αφαίρεσε ή μετονόμασε ασκήσεις στην ενότητα «Προγράμματα»')}</button>
      </div>` : ''}
    </section>`;
  }).join('');
  return `
    <p class="sub">${T('The programs and exercises come from the Programs section, the only place to add or remove them. Here you set the sets of each exercise, how many times a week you do each program and which programs are in your week. The Progress tab always has the same exercises and sets.', 'Τα προγράμματα και οι ασκήσεις έρχονται από την ενότητα «Προγράμματα», τη μόνη όπου προσθέτεις ή αφαιρείς ασκήσεις. Εδώ ορίζεις τα σετ κάθε άσκησης, πόσες φορές την εβδομάδα κάνεις κάθε πρόγραμμα και ποια προγράμματα είναι στην εβδομάδα σου. Η καρτέλα Πρόοδος έχει πάντα τις ίδιες ασκήσεις και τα ίδια σετ.')}</p>
    <div class="rv-plist">${cards || `<p class="msg">${T('You have no saved programs yet. Create them in the Programs section, where you can also add a coach template for a complete week.', 'Δεν έχεις ακόμα αποθηκευμένα προγράμματα. Φτιάξε τα στην ενότητα «Προγράμματα», όπου μπορείς να προσθέσεις και πρότυπο προπονητή για ολόκληρη εβδομάδα.')}</p>`}</div>
    <div class="actions rv-actions">
      <button type="button" class="btn" data-goprog>${T('Open the Programs section', 'Άνοιξε την ενότητα «Προγράμματα»')}</button>
    </div>`;
}

// τι αλλάζει στους βαθμούς των μυών με τον κύριο στόχο (καρτέλα Στόχοι)
function goalNote(result) {
  const g = result.goal;
  if (!g || g.type === 'bulk') return '';
  const text = g.type === 'cut'
    ? T('Goal: fat loss. The set targets are the same as for growth: in diet studies, lifters who kept 10 or more weekly sets per muscle lost little or no muscle. Loads that hold count in full and your measurements do not have to grow.', 'Στόχος: απώλεια λίπους. Οι στόχοι σετ είναι ίδιοι με την ανάπτυξη: στις μελέτες με δίαιτα, όσοι κράτησαν 10 ή περισσότερα εβδομαδιαία σετ ανά μυ έχασαν ελάχιστους ή καθόλου μύες. Τα φορτία που κρατιούνται μετράνε πλήρως και οι περιφέρειες δεν χρειάζεται να μεγαλώνουν.')
    : T(`Goal: maintenance. The set targets are about ${Math.round(100 * g.sets)}% of those for growth and ${g.freq === 1 ? 'once a week per muscle is enough' : 'each muscle still needs two sessions a week'}. Loads that hold count in full.`, `Στόχος: διατήρηση. Οι στόχοι σετ είναι περίπου το ${Math.round(100 * g.sets)}% της ανάπτυξης και ${g.freq === 1 ? 'αρκεί 1 φορά την εβδομάδα ανά μυ' : 'κάθε μυς θέλει ακόμα 2 προπονήσεις την εβδομάδα'}. Τα φορτία που κρατιούνται μετράνε πλήρως.`);
  return `<p class="rv-note"><span>${esc(text)}</span></p>`;
}

function tabMuscles(result, plan) {
  const doneMode = result.mode === 'done';
  return `
    <p class="sub">${T('Each muscle is rated on its training for your goal: sets a week (primary muscle = 1 set, secondary = ½), times a week and sets per session. Its loads (Progress tab) and its measurement (Body tab) show in the details and count in their own factors. Tap a muscle, here or on the body, for details.', 'Κάθε μυς βαθμολογείται για την προπόνησή του με βάση τον στόχο σου: σετ την εβδομάδα (κύριος μυς = 1 σετ, βοηθητικός = ½), φορές την εβδομάδα και σετ ανά προπόνηση. Τα φορτία του (καρτέλα Πρόοδος) και η περιφέρειά του (καρτέλα Σώμα) φαίνονται στις λεπτομέρειες και μετράνε στους δικούς τους παράγοντες. Πάτα έναν μυ, εδώ ή πάνω στο σώμα, για λεπτομέρειες.')}</p>
    ${doneMode ? `<p class="rv-note"><span>${esc(T(`What you did, week by week: each of your last ${result.weeks} whole weeks in the Calendar is checked on its own, and the marks show whether the muscle got its weekly sets and times (✓ met, ½ short, ✗ missed). The score is the average of the weeks; the sets and times are weekly averages. Switch to “Your plan” at the top to see the plan as written.`, `Τι έκανες, εβδομάδα με εβδομάδα: καθεμία από τις τελευταίες ${result.weeks} ολόκληρες εβδομάδες του Ημερολογίου ελέγχεται χωριστά, και τα σημάδια δείχνουν αν ο μυς πήρε τα εβδομαδιαία σετ και τις φορές του (✓ στόχος, ½ λίγο κάτω, ✗ χάθηκε). Ο βαθμός είναι ο μέσος όρος των εβδομάδων· τα σετ και οι φορές είναι μέσοι όροι ανά εβδομάδα. Πάτα «Το πλάνο σου» πάνω για το πλάνο όπως είναι γραμμένο.`))}</span></p>` : ''}
    ${goalNote(result)}
    ${result.groups.map((g) => `
      <h3 class="rv-ghead" id="rvg-${g.id}"><span>${esc(g.name)}</span>${pill(g.score, g.band)}</h3>
      <ul class="rv-mrows">${g.muscles.map((m) => {
        const open = rv.muscle === m.id;
        return `<li>
          <button type="button" class="rv-mrow${open ? ' open' : ''}${m.weeks ? ' wk' : ''}" data-m="${m.id}" data-key="m:${m.id}" aria-expanded="${open}">
            <i class="dot" style="background:${BANDS[m.band].color}"></i>
            <span class="rv-mname">${esc(m.name)}</span>
            ${weekMarks(m)}
            <span class="rv-mnum">${nf(m.V)} <small>${setsWord(m.V)}</small></span>
            <span class="rv-mnum">${nf(m.hits)}×</span>
            ${pill(m.score, m.band)}
          </button>
          ${open ? `<div class="rv-mdetail">
            <p class="rv-mfull">${esc(m.full)}</p>
            ${vbar(m)}
            <p>${esc(muscleStatus(m))}</p>
            ${doneMode && plan ? `<p class="rv-mplan">${esc(T(`Your plan: ${nf(plan.byId[m.id].V)} sets, ${nf(plan.byId[m.id].hits)}× a week. Done: ${nf(m.V)} sets, ${nf(m.hits)}× a week.`, `Το πλάνο σου: ${nf(plan.byId[m.id].V)} σετ, ${nf(plan.byId[m.id].hits)}× την εβδομάδα. Έγιναν: ${nf(m.V)} σετ, ${nf(m.hits)}× την εβδομάδα.`))}</p>` : ''}
            ${weekTable(m)}
            ${muscleParts(m, result)}
            ${m.contrib.length ? `<ul class="rv-contrib">${m.contrib.map((c) => `<li><span>${esc(c.ex.el)} <small>· ${esc(c.program.name)} · ${c.sets} ${setsWord(c.sets)}${c.perWeek !== 1 ? ` × ${nf(c.perWeek)}` : ''}${c.role < 1 ? T(' · secondary ½', ' · βοηθητικός ½') : ''} · ${c.level ? esc(window.__mxProg.setsText(c.level.cur.sets)) : T('no logged load', 'χωρίς καταγραφή φορτίου')}</small></span><b>${nf(c.weekly)}</b></li>`).join('')}</ul>` : ''}
            <div class="actions"><button type="button" class="btn" data-look="${m.id}">${T('Show on the body', 'Δες στο σώμα')}</button><button type="button" class="btn ghost" data-exs="${esc(unitOf(m.ids[0]))}">${T('Exercises for this muscle', 'Ασκήσεις για τον μυ')}</button></div>
          </div>` : ''}
        </li>`;
      }).join('')}</ul>`).join('')}`;
}

function actionLabel(a, progs) {
  if (a.type === 'add') return `＋ ${esc(exById.get(a.ex)?.el ?? a.ex)} · ${a.sets} ${setsWord(a.sets)}`;
  if (a.type === 'template') {
    const t = TEMPLATES.find((x) => x.id === a.id);
    return T(`＋ Template “${esc(t?.name)}” ${t?.perWeek ?? 1}×/week`, `＋ Πρότυπο «${esc(t?.name)}» ${t?.perWeek ?? 1}×/εβδ.`);
  }
  if (a.type === 'perweek') {
    const p = progs.find((x) => x.id === a.program);
    return T(`Do “${esc(p?.name)}” ${a.n}×/week`, `Κάνε το «${esc(p?.name)}» ${a.n}×/εβδ.`);
  }
  if (a.type === 'progress') return T('Open Progress tab', 'Άνοιξε την Πρόοδο');
  if (a.type === 'tab') return a.id === 'goals' ? T('Open Goals', 'Άνοιξε τους Στόχους') : a.id === 'calendar' ? T('Open Calendar', 'Άνοιξε το Ημερολόγιο') : a.id === 'muscles' ? T('Open Muscles', 'Άνοιξε τους Μύες') : a.id === 'progress' ? T('Open Progress tab', 'Άνοιξε την Πρόοδο') : T('Open Body', 'Άνοιξε το Σώμα');
  return '';
}

function coachHtml(text) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  let html = '';
  let inList = false;
  for (const l of lines) {
    const isItem = /^[-•*]\s+/.test(l) || /^\d+[.)]\s+/.test(l);
    const body = esc(l.replace(/^[-•*]\s+|^\d+[.)]\s+/, '').replace(/\*\*/g, ''));
    if (isItem && !inList) { html += '<ul class="notes">'; inList = true; }
    if (!isItem && inList) { html += '</ul>'; inList = false; }
    html += isItem ? `<li>${body}</li>` : `<p>${body}</p>`;
  }
  return html + (inList ? '</ul>' : '');
}

const targetOf = (progs) => {
  const act = progs.filter((p) => p.active);
  return act.some((p) => p.id === rv.target) ? rv.target : act[0]?.id ?? progs[0]?.id ?? null;
};

// εισαγωγή των προτάσεων και οι γενικές αρχές, ανάλογα με τον κύριο στόχο
function tipsIntro(g) {
  const t = g ? g.type : 'bulk';
  if (t === 'cut') return T('The suggestions follow your goal, fat loss: what is missing to keep your muscle while you lose fat (the rule of 10 sets, each muscle twice a week, loads that hold) and for balance between muscles.', 'Οι προτάσεις ακολουθούν τον στόχο σου, την απώλεια λίπους: τι λείπει για να κρατήσεις τους μύες όσο χάνεις λίπος (ο κανόνας των 10 σετ, κάθε μυς 2 φορές την εβδομάδα, φορτία που κρατιούνται) και για την ισορροπία ανάμεσα στους μύες.');
  if (t === 'maintain') return T(`The suggestions follow your goal, maintenance: what is missing to keep your muscle (about ${Math.round(10 * g.sets)} sets per muscle a week, loads that hold) and for balance between muscles.`, `Οι προτάσεις ακολουθούν τον στόχο σου, τη διατήρηση: τι λείπει για να κρατήσεις τους μύες σου (περίπου ${Math.round(10 * g.sets)} σετ ανά μυ την εβδομάδα, φορτία που κρατιούνται) και για την ισορροπία ανάμεσα στους μύες.`);
  return T('The suggestions follow your goal, muscle gain: what is missing for the rule of 10 sets, for training each muscle twice a week, for loads that keep going up and for balance between muscles.', 'Οι προτάσεις ακολουθούν τον στόχο σου, τη μυϊκή ανάπτυξη: τι λείπει για τον κανόνα των 10 σετ, για τη συχνότητα 2 φορές την εβδομάδα, για φορτία που ανεβαίνουν και για την ισορροπία ανάμεσα στους μύες.');
}
function principles(g) {
  const t = g ? g.type : 'bulk';
  const effort = T('Effort: end sets 0–3 reps short of failure, in the 6–30 rep range.', 'Ένταση: τα σετ να τελειώνουν 0–3 επαναλήψεις πριν την αποτυχία, με 6–30 επαναλήψεις.');
  const [head, items] = t === 'cut' ? [T('What else fat loss needs', 'Τι άλλο χρειάζεται η απώλεια λίπους'), [
    T('Hold your loads and your sets: the same weight on the bar, the same number of sets. If you run out of energy, eat a little more (a smaller deficit) before you cut training.', 'Κράτα τα φορτία και τα σετ σου: τα ίδια κιλά στη μπάρα, ο ίδιος αριθμός σετ. Αν δεν έχεις ενέργεια, φάε λίγο περισσότερο (μικρότερο έλλειμμα) πριν κόψεις προπόνηση.'),
    effort,
    T('A moderate deficit: lose 0.5–1% of your body weight a week. Faster than that puts muscle and bone at risk.', 'Μέτριο έλλειμμα: χάνε 0,5–1% του βάρους σου την εβδομάδα. Πιο γρήγορα κινδυνεύουν μύες και οστά.'),
    T('Protein 2–2.4 g per kg of body weight a day, and 7–9 hours of sleep.', 'Πρωτεΐνη 2–2,4 g ανά κιλό σωματικού βάρους την ημέρα και 7–9 ώρες ύπνος.'),
  ]] : t === 'maintain' ? [T('What else maintenance needs', 'Τι άλλο χρειάζεται η διατήρηση'), [
    T('Hold your loads: the same weights and reps are what keep the muscle on fewer sets.', 'Κράτα τα φορτία σου: τα ίδια κιλά και οι ίδιες επαναλήψεις κρατούν τους μύες με λιγότερα σετ.'),
    effort,
    T('Eat around your maintenance calories, with protein 1.4–2 g per kg of body weight a day.', 'Τρώγε γύρω στις θερμίδες συντήρησης, με πρωτεΐνη 1,4–2 g ανά κιλό σωματικού βάρους την ημέρα.'),
    T('7–9 hours of sleep.', '7–9 ώρες ύπνος.'),
  ]] : [T('What else growth needs', 'Τι άλλο χρειάζεται για ανάπτυξη'), [
    T('Progressive overload: every 1–2 weeks a little more weight or 1–2 more reps.', 'Προοδευτική επιβάρυνση: κάθε 1–2 εβδομάδες λίγο περισσότερο βάρος ή 1–2 επαναλήψεις.'),
    effort,
    T('Rest 2–3 minutes on the big lifts, 1–2 on isolation exercises.', 'Ανάπαυση 2–3 λεπτά στις βασικές ασκήσεις, 1–2 στις απομονωμένες.'),
    T('Protein 1.6–2.2 g per kg of body weight a day, and 7–9 hours of sleep.', 'Πρωτεΐνη 1,6–2,2 g ανά κιλό σωματικού βάρους την ημέρα και 7–9 ώρες ύπνος.'),
  ]];
  return `<div class="rv-principles">
      <h3>${head}</h3>
      <ul class="notes">${items.map((x) => `<li>${x}</li>`).join('')}</ul>
    </div>`;
}

// η έρευνα πίσω από τις συμβουλές (evidence.js), με πρώτη την ομάδα του στόχου του χρήστη
function sourcesHtml(g) {
  const groups = evidenceFor(g ? g.type : 'bulk');
  return `<details class="rv-method rv-sources">
      <summary>${T('The research behind this advice', 'Η έρευνα πίσω από τις συμβουλές')}</summary>
      <p class="sub">${T('The rules and suggestions come from position stands of scientific bodies, meta-analyses and clinical trials. Each line says what the app takes from the source.', 'Οι κανόνες και οι προτάσεις βγαίνουν από θέσεις επιστημονικών φορέων, μετα-αναλύσεις και κλινικές μελέτες. Κάθε γραμμή λέει τι παίρνει η εφαρμογή από την πηγή.')}</p>
      ${groups.map((gr) => `<h4>${esc(gr.group)}</h4><ul class="notes">${gr.items.map((it) => `<li>${esc(it.say)} <a href="${esc(it.url)}" target="_blank" rel="noopener noreferrer">${esc(it.cite)}</a></li>`).join('')}</ul>`).join('')}
      <p class="sub">${T('Where research is thin (how many sets fit in one session, how long a session should be, starting loads), the app uses cautious coaching rules and gives them little or no weight in the score. This is general guidance, not medical advice: for a health condition, ask your doctor.', 'Όπου η έρευνα είναι λίγη (πόσα σετ χωράνε σε μία προπόνηση, πόσο να κρατά μια προπόνηση, αρχικά φορτία), η εφαρμογή χρησιμοποιεί συντηρητικούς πρακτικούς κανόνες που μετράνε λίγο ή καθόλου στον βαθμό. Είναι γενικές οδηγίες, όχι ιατρική συμβουλή: για θέμα υγείας ρώτησε τον γιατρό σου.')}</p>
    </details>`;
}

function tabTips(result, progs, opts = {}) {
  if (!rv.tips) {
    return `
      <p class="sub">${tipsIntro(result.goal)}</p>
      <div class="actions"><button type="button" class="btn primary" data-showtips>${T('Give me suggestions to improve', 'Δώσε μου προτάσεις βελτίωσης')}</button></div>`;
  }
  const tips = suggest(result, progs, exById, opts);
  const shown = rv.allTips ? tips : tips.slice(0, 6);
  const target = targetOf(progs);
  const coach = rv.coach;
  return `
    ${progs.length && tips.some((t) => t.actions.some((a) => a.type === 'add')) ? `<div class="rv-target"><label for="rvTarget">${T('Exercises you add go to (you confirm them in the Programs section)', 'Οι ασκήσεις που προσθέτεις πηγαίνουν στο (τις επιβεβαιώνεις στην ενότητα «Προγράμματα»)')}</label><select id="rvTarget" data-tiptarget data-key="target">${progs.map((p) => `<option value="${esc(p.id)}"${p.id === target ? ' selected' : ''}>${esc(p.name)}${p.active ? '' : T(' (not in the week)', ' (εκτός εβδομάδας)')}</option>`).join('')}</select></div>` : ''}
    ${tips.length ? `<ol class="rv-suggs">${shown.map((t, i) => `
      <li class="rv-sugg kind-${t.kind}">
        <div class="rv-sugg-head">${t.muscle ? pill(t.muscle.score, t.muscle.band) : ''}<b>${esc(t.title)}</b></div>
        <p>${esc(t.text)}</p>
        ${t.items?.length ? `<ul class="rv-startlist">${t.items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}
        ${t.actions.length ? `<div class="rv-sugg-actions">${t.actions.map((a, j) => `<button type="button" class="btn" data-act="${a.type}" data-ex="${esc(a.ex ?? '')}" data-sets="${a.sets ?? ''}" data-id="${esc(a.id ?? '')}" data-program="${esc(a.program ?? '')}" data-pid="${esc(a.pid ?? '')}" data-n="${a.n ?? ''}" data-key="act:${i}:${j}">${actionLabel(a, progs)}</button>`).join('')}</div>` : ''}
      </li>`).join('')}</ol>
      ${tips.length > shown.length ? `<button type="button" class="rv-link" data-alltips>${T(`All suggestions (${tips.length})`, `Όλες οι προτάσεις (${tips.length})`)}</button>` : ''}`
    : `<p class="msg">${T('Nothing important to change: the program meets the goal for every muscle.', 'Δεν βρήκα κάτι σημαντικό να αλλάξεις. Το πρόγραμμα καλύπτει τον στόχο για όλους τους μύες.')}</p>`}
    ${rv.sampleOK && !state.claudeOff && result.weeklySessions ? `<div class="rv-coach">
      <h3>${T('A coach’s opinion from Claude', 'Γνώμη προπονητή από το Claude')}</h3>
      ${coach?.status === 'thinking' ? `<div class="thinking"><i class="pulse"></i><span>${T('Claude is studying your program…', 'Το Claude μελετά το πρόγραμμα…')}</span><button type="button" class="btn" data-coachstop>${__G('Διακοπή')}</button></div>` : ''}
      <div class="rv-coach-out" id="rvCoachOut">${coach?.text ? coachHtml(coach.text) : ''}</div>
      ${coach?.msg ? `<p class="msg">${esc(coach.msg)}</p>` : ''}
      ${coach?.status !== 'thinking' ? `<button type="button" class="btn ghost" data-coach>${coach?.text ? T('Ask for a new opinion', 'Ζήτα νέα γνώμη') : T('Ask for an opinion on the whole program', 'Ζήτα γνώμη για όλο το πρόγραμμα')}</button>` : ''}
    </div>` : ''}
    ${principles(result.goal)}
    ${sourcesHtml(result.goal)}`;
}

// οι τρεις παράγοντες του συνολικού βαθμού: Προπόνηση, Πρόοδος φορτίου, Αποτελέσματα σώματος
const pctPill = (p) => { const b = bandForScore(Math.min(10, p / 10)); return `<span class="rv-pill" style="background:${BANDS[b].color};color:${BAND_INK[b]}">${Math.round(p)}%</span>`; };
function factorCards(result) {
  const F = Object.fromEntries((result.factors || []).map((f) => [f.id, f]));
  const share = (id) => (F[id] ? `${Math.round(100 * F[id].share)}%` : '');
  const card = (id, tab, name, note, score) => `<button type="button" class="rv-fac" data-tab="${tab}" data-key="fac:${id}"><span class="rv-fac-n">${name}</span><small>${note}</small>${score != null ? pill(score, bandForScore(score)) : '<span class="rv-pill rv-pill-na">–</span>'}</button>`;
  const hold = !!(result.goal && result.goal.hold);
  const br = result.bodyRes;
  return card('training', 'muscles', T('Training', 'Προπόνηση'), `${share('training')} · ${result.mode === 'done' ? T('your Calendar', 'το Ημερολόγιό σου') : T('your plan', 'το πλάνο σου')}`, result.sub.training)
    + (F.overload ? card('overload', 'progress', hold ? T('Loads held', 'Διατήρηση φορτίων') : T('Progressive overload', 'Πρόοδος φορτίου'), `${share('overload')} · ${T('Progress tab', 'καρτέλα Πρόοδος')}`, F.overload.score) : '')
    + card('body', 'body', T('Body results', 'Αποτελέσματα σώματος'), F.body ? `${share('body')} · ${T('Body tab', 'καρτέλα Σώμα')}` : br && br.stale ? T('not counted: measure again', 'δεν μετράει: μετρήσου ξανά') : T('not counted yet: needs 2 measurements', 'δεν μετράει ακόμα: θέλει 2 μετρήσεις'), F.body ? F.body.score : null);
}

// τι βαθμολογεί το «Τι έκανες»: κανονικά, χωρίς σύντομο διάλειμμα, σε μακρύ διάλειμμα ή μετά την επιστροφή
function doneNote(cal, plan, pct, period) {
  const r = cal.rate;
  const wk = (d) => Math.round(d / 7);
  const planTxt = T(` Your plan as written scores ${nf(plan.overall)}.`, ` Το πλάνο σου όπως είναι γραμμένο παίρνει ${nf(plan.overall)}.`);
  if (r.mode === 'long') return T(`On a long break: ${wk(cal.gap)} weeks since your last session. Rated on your last 4 weeks of training before it, minus ${nf(r.deduct, 2)} for the break.`, `Σε μακρύ διάλειμμα: ${wk(cal.gap)} εβδομάδες από την τελευταία προπόνηση. Βαθμός από τις 4 εβδομάδες προπόνησης πριν από αυτό, μείον ${nf(r.deduct, 2)} για το διάλειμμα.`) + planTxt;
  if (r.mode === 'back') return T(`Back after a ${wk(r.brk.days)}-week break: for your first 2 weeks back, rated on the 4 weeks of training before it, minus ${nf(r.deduct, 2)}.`, `Επιστροφή μετά από διάλειμμα ${wk(r.brk.days)} εβδομάδων: τις 2 πρώτες εβδομάδες, βαθμός από τις 4 εβδομάδες προπόνησης πριν από αυτό, μείον ${nf(r.deduct, 2)}.`) + planTxt;
  const n = r.sessions.length;
  if (r.mode === 'skip') return T(`Rated on the ${n} sessions of your last ${r.weeks} whole weeks of training; your ${r.skip.days}-day break is left out (the Calendar tab still shows the missed sessions).`, `Βαθμός από τις ${n} προπονήσεις των τελευταίων ${r.weeks} ολόκληρων εβδομάδων προπόνησης· το διάλειμμα ${r.skip.days} ημερών μένει έξω (η καρτέλα Ημερολόγιο δείχνει ακόμα τις χαμένες προπονήσεις).`) + planTxt;
  const rp = r.adherence != null ? Math.round(100 * r.adherence) : pct;
  if (r.sinceBack) return T(`Rated on the ${n} sessions of your last ${r.weeks} whole weeks, since your break${rp != null ? ` (${rp}% of your plan)` : ''}.`, `Βαθμός από τις ${n} προπονήσεις των τελευταίων ${r.weeks} ολόκληρων εβδομάδων, μετά το διάλειμμα${rp != null ? ` (${rp}% του πλάνου)` : ''}.`) + planTxt;
  return T(`Rated on the ${n} sessions you logged in the ${period}${rp != null ? ` (${rp}% of your plan)` : ''}.`, `Βαθμός από τις ${n} προπονήσεις που κατέγραψες τις ${period}${rp != null ? ` (${rp}% του πλάνου)` : ''}.`) + planTxt;
}

// fresh: νέα καρτέλα (πάνω-πάνω) · ifChanged: μόνο αν άλλαξαν τα δεδομένα · scrollTo/focus: επιλογείς
function renderReview({ fresh = false, ifChanged = false, scrollTo = null, focus = null } = {}) {
  const api = progApi();
  const ready = !!api && api.ready();
  const progs = ready ? reviewPrograms() : [];
  const sig = JSON.stringify([ready, window.__mxProg ? window.__mxProg.sig() : '', window.__mxBody ? window.__mxBody.sig() : '', window.__mxCal ? window.__mxCal.sig() : '', progs.map((p) => [p.id, p.name, p.perWeek, p.active, p.items.map((it) => [it.name, it.ex, it.sets])])]);
  if (ifChanged && !fresh && sig === rv.sig && $('#panel > article.review')) return;
  rv.sig = sig;
  if (ready && !rv.opened) {
    rv.opened = true;
    if (progs.length) rv.open.add(progs[0].id);
  }
  // το πλάνο όπως είναι γραμμένο και, όταν το Ημερολόγιο καλύπτει ≥ 2 εβδομάδες, ό,τι έγινε στην πράξη
  const plan = analyze(progs, exById);
  const cal = ready && window.__mxCal ? window.__mxCal.stats(progs) : null;
  const done = cal && cal.ready ? analyze(progs, exById, { done: { sessions: cal.rate.sessions, weeks: cal.rate.weeks, blocks: cal.rate.blocks, deduct: cal.rate.deduct } }) : null;
  const result = done && rv.view !== 'plan' ? done : plan;
  lastResult = ready ? result : null;
  lastPlan = ready ? plan : null; lastDone = done; lastCal = cal;

  // η γραμμή «Πίσω» (addons/programs.js) μένει: αλλάζει μόνο το περιεχόμενο του <article>
  let art = $('#panel > article.review');
  const ae = document.activeElement;
  const keep = !fresh && art && ae && art.contains(ae) && ae.dataset.key
    ? { key: ae.dataset.key, value: ae.tagName === 'INPUT' && ae.type !== 'checkbox' ? ae.value : null, s: ae.selectionStart, e: ae.selectionEnd } : null;
  const prevScroll = panel().scrollTop;
  const pageScroll = window.scrollY;
  if (fresh || !art) {
    panel().innerHTML = '<article class="review"></article>';
    art = $('#panel > article.review');
    art.addEventListener('click', onReviewClick);
    art.addEventListener('change', onReviewChange);
  }
  // ο κύριος στόχος (καρτέλα Στόχοι): με αυτόν βγαίνει όλη η αξιολόγηση· το κουμπί ανοίγει την επιλογή του
  const goalName = (window.__mxBody?.goalLabel() || T('Muscle gain', 'Μυϊκή ανάπτυξη')).toLowerCase();
  const eyebrow = `<div class="eyebrow"><span>${T('Program review', 'Αξιολόγηση προγράμματος')}</span><button type="button" class="tag tagbtn" data-tab="goals" data-key="goaltag" aria-label="${esc(T(`Goal: ${goalName}. Change your goal`, `Στόχος: ${goalName}. Άλλαξε τον στόχο σου`))}">${T('Goal: ', 'Στόχος: ')}${esc(goalName)} <span aria-hidden="true">›</span></button></div>`;
  if (!ready) {
    art.innerHTML = `${eyebrow}<h2>${T('Your programs', 'Τα προγράμματά σου')}</h2><div class="thinking"><i class="pulse"></i><span>${T('Loading your programs…', 'Φόρτωση των προγραμμάτων σου…')}</span></div>`;
    if (state.mode === 'review') applyModelState(false);
    return;
  }
  const ob = bandForScore(result.overall);
  const tabs = [['programs', T('Programs', 'Προγράμματα')], ['calendar', T('Calendar', 'Ημερολόγιο')], ['muscles', T('Muscles', 'Μύες')], ['progress', T('Progress', 'Πρόοδος')], ['body', T('Body', 'Σώμα')], ['goals', T('Goals', 'Στόχοι')], ['tips', T('Suggestions', 'Προτάσεις')]];
  const nSess = result.weeklySessions;
  // «Τι έκανες» / «Το πλάνο σου»
  const rspan = cal && cal.rate ? cal.rate.span : 0;
  const period = rspan >= 28 ? T('last 4 weeks', 'τελευταίες 4 εβδομάδες') : T(`last ${Math.round(rspan / 7)} weeks`, `τελευταίες ${Math.round(rspan / 7)} εβδομάδες`);
  // προπονήσεις που έγιναν / του πλάνου, στο ίδιο παράθυρο με τον βαθμό (ολόκληρες εβδομάδες)
  const pct = cal && cal.rate && cal.rate.adherence != null ? Math.round(100 * cal.rate.adherence) : cal && cal.adherence != null ? Math.round(100 * cal.adherence) : null;
  const viewBar = done ? `<div class="rv-view">
      <div class="seg" role="group" aria-label="${esc(T('Score from', 'Βαθμός από'))}"><button type="button" data-view="done" data-key="view:done" aria-pressed="${result === done}">${T('What you did', 'Τι έκανες')}</button><button type="button" data-view="plan" data-key="view:plan" aria-pressed="${result === plan}">${T('Your plan', 'Το πλάνο σου')}</button></div>
      <p class="rv-viewnote">${result === done ? doneNote(cal, plan, pct, period)
    : T(`Rated on your plan as written. What you actually did scores ${nf(done.overall)}.`, `Βαθμός του πλάνου όπως είναι γραμμένο. Ό,τι έκανες στην πράξη παίρνει ${nf(done.overall)}.`)}</p>
    </div>`
    : `<p class="rv-viewnote">${cal && cal.logged
      ? T(`Rated on your plan as written. ${cal.daysLeft} more ${cal.daysLeft === 1 ? 'day' : 'days'} in the Calendar and it also rates what you actually did.`, `Βαθμός του πλάνου όπως είναι γραμμένο. Ακόμα ${cal.daysLeft} ${cal.daysLeft === 1 ? 'μέρα' : 'μέρες'} στο Ημερολόγιο και βαθμολογείται και ό,τι έκανες στην πράξη.`)
      : T('Rated on your plan as written.', 'Βαθμός του πλάνου όπως είναι γραμμένο.')} <button type="button" class="rv-link" data-tab="calendar" data-key="viewcal">${cal && cal.logged ? T('Open the Calendar', 'Άνοιξε το Ημερολόγιο') : T('Log your sessions in the Calendar', 'Κατέγραψε τις προπονήσεις στο Ημερολόγιο')}</button></p>`;
  art.innerHTML = `
    ${eyebrow}
    <div class="rv-head">
      <div class="rv-ring" style="--p:${result.overall / 10};--c:${BANDS[ob].color}" role="img" aria-label="${esc(T(`Overall score ${nf(result.overall)} out of 10`, `Συνολικός βαθμός ${nf(result.overall)} στα 10`))}"><b>${nf(result.overall)}</b><small>/10</small></div>
      <div class="rv-headtxt">
        <h2>${esc(verdict(result.overall, result.goal?.type))}</h2>
        <p class="sub">${T(`${nf(nSess)} ${nSess === 1 ? 'session' : 'sessions'} a week · ${result.weeklySets} sets · ${result.onTarget} of ${result.muscles.length} muscles on target`, `${nf(nSess)} ${nSess === 1 ? 'προπόνηση' : 'προπονήσεις'} την εβδομάδα · ${result.weeklySets} σετ · ${result.onTarget} από ${result.muscles.length} μύες στον στόχο`)}</p>
      </div>
    </div>
    ${viewBar}
    ${rv.flash ? `<p class="rv-flash" role="status">${esc(rv.flash)}</p>` : ''}
    <div class="rv-factors">${factorCards(result)}</div>
    <div class="rv-subs">
      <div><span>${T('Volume', 'Όγκος')}</span>${pill(result.sub.volume, bandForScore(result.sub.volume))}</div>
      <div><span>${T('Frequency', 'Συχνότητα')}</span>${pill(result.sub.frequency, bandForScore(result.sub.frequency))}</div>
      <div><span>${T('Balance', 'Ισορροπία')}</span>${pill(result.sub.balance, bandForScore(result.sub.balance))}</div>
      ${result.sub.routine != null ? `<button type="button" class="rv-subbtn" data-tab="goals" data-key="sub:goals"><span>${T('Workouts & bones', 'Προπονήσεις & οστά')}</span>${pill(result.sub.routine, bandForScore(result.sub.routine))}</button>` : ''}
      ${result.targets ? `<button type="button" class="rv-subbtn" data-tab="muscles" data-key="sub:targets"><span>${T('Weekly targets', 'Εβδομαδιαίοι στόχοι')}</span>${pctPill(result.targets.pct)}</button>` : ''}
      ${done && pct != null ? `<button type="button" class="rv-subbtn" data-tab="calendar" data-key="sub:cal"><span>${T('Sessions done', 'Προπονήσεις')}</span>${pctPill(pct)}</button>` : ''}
    </div>
    <div class="rv-gbars">${result.groups.map((g) => `
      <button type="button" class="rv-gbar" data-group="${g.id}" data-key="g:${g.id}">
        <span class="rv-gname">${esc(g.name)}</span>
        <span class="rv-track"><i style="width:${g.score * 10}%;background:${BANDS[g.band].color}"></i></span>
        <b>${nf(g.score)}</b>
      </button>`).join('')}</div>
    <div class="rv-tabs" role="tablist" aria-label="${esc(T('Review', 'Αξιολόγηση'))}">${tabs.map(([id, name]) => `<button type="button" role="tab" id="rvtab-${id}" aria-selected="${rv.tab === id}" aria-controls="rvTabpanel" data-tab="${id}" data-key="tab:${id}">${name}</button>`).join('')}</div>
    <div class="rv-tabpanel" id="rvTabpanel" role="tabpanel" aria-labelledby="rvtab-${rv.tab}">
      ${rv.tab === 'programs' ? tabPrograms(progs) : rv.tab === 'calendar' ? '<div id="rvCal"></div>' : rv.tab === 'muscles' ? tabMuscles(result, plan) : rv.tab === 'progress' ? '<div id="rvProg"></div>' : rv.tab === 'body' ? '<div id="rvBody"></div>' : rv.tab === 'goals' ? '<div id="rvGoals"></div>' : tabTips(plan, progs, { done, cal })}
    </div>
    <details class="rv-method">
      <summary>${T('How the score works', 'Πώς βγαίνει ο βαθμός')}</summary>
      <ul class="notes">
        <li>${T('Your primary goal (Goals tab) sets the rules. Muscle gain, the default: everything below, with loads that keep going up. Fat loss: the same sets and frequency, because in diet studies lifters who kept 10 or more weekly sets per muscle lost little or no muscle; loads that hold count in full and your measurements do not have to grow. Maintenance: about 60% of the sets and once a week per muscle are enough, as long as the loads hold (from age 60: about 80% and twice a week).', 'Ο κύριος στόχος σου (καρτέλα Στόχοι) ορίζει τους κανόνες. Μυϊκή ανάπτυξη, η προεπιλογή: όλα τα παρακάτω, με φορτία που ανεβαίνουν συνεχώς. Απώλεια λίπους: ίδια σετ και συχνότητα, γιατί στις μελέτες με δίαιτα όσοι κράτησαν 10 ή περισσότερα εβδομαδιαία σετ ανά μυ έχασαν ελάχιστους ή καθόλου μύες· τα φορτία που κρατιούνται μετράνε πλήρως και οι περιφέρειες δεν χρειάζεται να μεγαλώνουν. Διατήρηση: περίπου το 60% των σετ και 1 φορά την εβδομάδα ανά μυ αρκούν, όσο τα φορτία κρατιούνται (από τα 60: περίπου 80% και 2 φορές την εβδομάδα).')}</li>
        <li>${T('We count hard sets (6–30 reps, ending 0–3 reps short of failure). The primary muscle of an exercise gets 1 set, a secondary muscle ½.', 'Μετράμε σκληρά σετ (6–30 επαναλήψεις, 0–3 πριν την αποτυχία). Ο κύριος μυς μιας άσκησης παίρνει 1 σετ, ο βοηθητικός ½.')}</li>
        <li>${T('Volume, the rule of 10: each muscle group needs at least 10 sets a week, ideally 10–20. Below that the score drops in proportion (6 sets = 6/10). The small assisting muscles (rotator cuff, forearms, shins, hip flexors, front delts, upper traps, obliques, brachialis) need at least 6.', 'Όγκος, ο κανόνας του 10: κάθε μυϊκή ομάδα θέλει τουλάχιστον 10 σετ την εβδομάδα, ιδανικά 10–20. Με λιγότερα ο βαθμός πέφτει αναλογικά (6 σετ = 6/10). Οι μικροί βοηθητικοί μύες (στροφικό πέταλο, πήχεις, κνήμη, καμπτήρες ισχίου, μπροστινός ώμος, άνω τραπεζοειδής, λοξοί, βραχιόνιος) θέλουν τουλάχιστον 6.')}</li>
        <li>${T('Abs are scored differently: only direct ab exercises count (the big lifts maintain the abs but hardly grow them), the target is 8–16 hard sets a week over at least 2 sessions, and up to about 8 sets in one session (abs recover fast, so total weekly sets matter more than how often).', 'Οι κοιλιακοί βαθμολογούνται αλλιώς: μετράνε μόνο οι ασκήσεις κοιλιακών (τα μεγάλα πολυαρθρικά τους διατηρούν αλλά σχεδόν δεν τους μεγαλώνουν), ο στόχος είναι 8–16 σκληρά σετ την εβδομάδα σε τουλάχιστον 2 προπονήσεις και έως ~8 σετ σε μία (αναρρώνουν γρήγορα, οπότε μετράνε περισσότερο τα συνολικά σετ της εβδομάδας παρά η συχνότητα).')}</li>
        <li>${T('Frequency: each muscle at least twice a week (a session counts when it gives the muscle 1.5 sets or more). With maintenance as your goal, once a week is enough.', 'Συχνότητα: κάθε μυς τουλάχιστον 2 φορές την εβδομάδα (μια προπόνηση μετράει αν δίνει ≥1,5 σετ στον μυ). Με στόχο τη διατήρηση αρκεί 1 φορά την εβδομάδα.')}</li>
        <li>${T('Distribution: up to about 10 sets for the same muscle in one session.', 'Κατανομή: έως ~10 σετ για τον ίδιο μυ σε μία προπόνηση.')}</li>
        <li>${T('Muscle score = its training: 70% volume + 25% frequency + 5% distribution. With the Calendar it is worked out for each week on its own and then averaged, so a week that misses the target counts against it. The loads of its exercises (Progress tab) and its measurement (Body tab) are shown with each muscle and count in their own factors. Group score = average of its muscles, with the big muscles counting three times.', 'Βαθμός μυός = η προπόνησή του: 70% όγκος + 25% συχνότητα + 5% κατανομή. Με το Ημερολόγιο βγαίνει για κάθε εβδομάδα χωριστά και μετά ο μέσος όρος, οπότε μια εβδομάδα που δεν πιάνει τον στόχο μετράει εναντίον του. Τα φορτία των ασκήσεών του (καρτέλα Πρόοδος) και η περιφέρειά του (καρτέλα Σώμα) φαίνονται σε κάθε μυ και μετράνε στους δικούς τους παράγοντες. Βαθμός ομάδας = μέσος όρος των μυών της, με τους μεγάλους μύες να μετράνε τρεις φορές.')}</li>
        <li>${T('What you did and your plan: once your Calendar tab covers 2 whole weeks, the Training factor is worked out twice. “What you did” takes your last 4 weeks of logged sessions (whole weeks only) and checks each week on its own: did each muscle get its weekly sets and times for your goal? A muscle’s score is the average of its weeks, and Weekly targets is the share of muscle-weeks that met the target (big muscles count more). “Your plan” rates the plan as written. Sessions done = sessions logged ÷ sessions in your plan; it is shown on its own and not added again, because the missed sets already lower the weekly scores.', 'Τι έκανες και το πλάνο σου: μόλις η καρτέλα Ημερολόγιο καλύψει 2 ολόκληρες εβδομάδες, ο παράγοντας Προπόνηση βγαίνει δύο φορές. Το «Τι έκανες» παίρνει τις προπονήσεις των τελευταίων 4 εβδομάδων (μόνο ολόκληρες εβδομάδες) και ελέγχει κάθε εβδομάδα χωριστά: πήρε κάθε μυς τα εβδομαδιαία σετ και τις φορές που θέλει ο στόχος σου; Ο βαθμός του μυός είναι ο μέσος όρος των εβδομάδων του, και οι «Εβδομαδιαίοι στόχοι» είναι το ποσοστό των εβδομάδων ανά μυ που έπιασαν τον στόχο (οι μεγάλοι μύες μετράνε περισσότερο). Το «Το πλάνο σου» βαθμολογεί το πλάνο όπως είναι γραμμένο. Προπονήσεις = όσες καταγράφηκαν ÷ όσες έχει το πλάνο σου· φαίνεται χωριστά και δεν προστίθεται ξανά, γιατί τα σετ που χάθηκαν ήδη χαμηλώνουν τους εβδομαδιαίους βαθμούς.')}</li>
        <li>${T('Breaks (Calendar tab): up to 7 days without a session is normal. A break of 8–28 days is left out of “What you did”, which reaches back to cover 4 weeks of training (only the most recent break). After more than 28 days without a session, strength and muscle start to go, so “What you did” becomes your last 4 weeks of training minus 0.5 (1–2 months off), 1 (2–3 months) or 1.5 (more); the deduction halves for your first 2 weeks back, then the score rates only your training since you came back. The size of the deduction is a cautious practical rule: research shows losses grow with time off but gives no score scale.', 'Διαλείμματα (καρτέλα Ημερολόγιο): έως 7 μέρες χωρίς προπόνηση είναι κανονικό. Ένα διάλειμμα 8–28 ημερών μένει έξω από το «Τι έκανες», που πηγαίνει πιο πίσω για να καλύψει 4 εβδομάδες προπόνησης (μόνο το πιο πρόσφατο διάλειμμα). Μετά από πάνω από 28 μέρες χωρίς προπόνηση η δύναμη και οι μύες αρχίζουν να μειώνονται, οπότε το «Τι έκανες» γίνεται οι τελευταίες 4 εβδομάδες προπόνησης μείον 0,5 (1–2 μήνες), 1 (2–3 μήνες) ή 1,5 (περισσότερο)· η αφαίρεση μισή τις 2 πρώτες εβδομάδες μετά την επιστροφή, και μετά βαθμολογείται μόνο η προπόνηση από την επιστροφή. Το μέγεθος της αφαίρεσης είναι συντηρητικός πρακτικός κανόνας: η έρευνα δείχνει ότι η απώλεια μεγαλώνει με τον χρόνο, αλλά δεν δίνει κλίμακα βαθμού.')}</li>
        <li>${T('Overall score = three factors. Training 60%: 75% the muscles + 15% balance (push/pull, quads/hamstrings, upper/lower body) + 10% workouts a week and bone loading for your goal. Progressive overload 20% (Progress tab). Body results 20% (Body tab). A factor without data (no measurements 2+ weeks apart yet, or the last one older than 8 weeks) is left out and the others share its weight. The split is a practical rule: research supports each part (weekly sets and frequency, progressive overload, the pace of weight change) but gives no weights for combining them, so the training itself, with the strongest evidence, counts most.', 'Συνολικός βαθμός = τρεις παράγοντες. Προπόνηση 60%: 75% οι μύες + 15% ισορροπία (ώθηση/έλξη, τετρακέφαλοι/οπίσθιοι, άνω/κάτω σώμα) + 10% προπονήσεις την εβδομάδα και φόρτιση οστών για τον στόχο σου. Πρόοδος φορτίου 20% (καρτέλα Πρόοδος). Αποτελέσματα σώματος 20% (καρτέλα Σώμα). Ένας παράγοντας χωρίς στοιχεία (χωρίς ακόμα μετρήσεις με απόσταση 2+ εβδομάδων, ή με την τελευταία πάνω από 8 εβδομάδες πριν) μένει έξω και οι άλλοι μοιράζονται το βάρος του. Η κατανομή είναι πρακτικός κανόνας: η έρευνα στηρίζει κάθε μέρος (εβδομαδιαία σετ και συχνότητα, προοδευτική επιβάρυνση, ρυθμός αλλαγής βάρους) αλλά δεν δίνει βάρη για να συνδυαστούν, οπότε μετράει περισσότερο η ίδια η προπόνηση, που έχει την ισχυρότερη τεκμηρίωση.')}</li>
        <li>${T('Body results: how your measurements moved over the last 8 weeks (at least 2 measurements, 2+ weeks apart), judged for your goal. The pace of your weight counts most (fat loss 0.5–1% a week; muscle gain 0.1–0.5% a week, or 0 to −0.5% while losing fat when your target weight is lower; maintenance about stable), then your waist (it shows belly fat and shrinks with exercise even without weight loss), then body fat, muscle and muscle measurements, which count less because a home scale can be off by about 2 points on each change. A change smaller than the measuring error counts as stable.', 'Αποτελέσματα σώματος: πώς άλλαξαν οι μετρήσεις σου τις τελευταίες 8 εβδομάδες (τουλάχιστον 2 μετρήσεις, με απόσταση 2+ εβδομάδων), για τον στόχο σου. Μετράει περισσότερο ο ρυθμός του βάρους (απώλεια λίπους 0,5–1% την εβδομάδα· μυϊκή ανάπτυξη 0,1–0,5% την εβδομάδα, ή 0 έως −0,5% με ταυτόχρονη απώλεια λίπους όταν το βάρος-στόχος είναι χαμηλότερο· διατήρηση περίπου σταθερό), μετά η μέση (δείχνει το κοιλιακό λίπος και μικραίνει με την άσκηση ακόμα και χωρίς απώλεια βάρους), και μετά το λίπος, οι μύες και οι περιφέρειες των μυών, που μετράνε λιγότερο γιατί μια οικιακή ζυγαριά μπορεί να πέφτει έξω περίπου 2 μονάδες σε κάθε αλλαγή. Μια αλλαγή μικρότερη από το σφάλμα της μέτρησης μετράει ως σταθερή.')}</li>
        <li>${T('Bones: fat, muscle and bone add up to 100% of your body (Body tab), and the bone figure of a home scale is an estimate, not a measurement of bone density. The review checks what does protect bone: how many sessions a week include heavy lifts for the legs, hips and back (bone guidelines ask for 2–3). It counts in the Training factor, with your workouts a week for your goal, and the suggestions add bone advice for your goal.', 'Οστά: λίπος, μύες και οστά κάνουν το 100% του σώματος (καρτέλα Σώμα), και το νούμερο των οστών σε μια οικιακή ζυγαριά είναι εκτίμηση, όχι μέτρηση οστικής πυκνότητας. Η αξιολόγηση ελέγχει αυτό που πράγματι προστατεύει τα οστά: πόσες προπονήσεις την εβδομάδα έχουν βαριές ασκήσεις για πόδια, ισχίο και πλάτη (οι οδηγίες για τα οστά ζητούν 2–3). Μετράει στον παράγοντα Προπόνηση, μαζί με τις προπονήσεις την εβδομάδα για τον στόχο σου, και οι προτάσεις προσθέτουν συμβουλές για τα οστά ανάλογα με τον στόχο σου.')}</li>
        <li>${T('Progressive overload (factor, 20%): it judges only your loads. Half is how many of your exercises have logged sets, the other half is whether you keep raising them. After 2 weeks at the same load you are ready to progress; after 4 weeks the lift counts as stalled. With fat loss or maintenance as your goal the figure is called Loads held: a level that stays the same counts in full, and only a level lower than the one before brings it down. Breaks are scored in the Calendar, not here: days of a break (8+ days without a session) do not count toward the 2 and 4 weeks, and for 6 weeks after a break of more than 4 weeks a level below the one before it shows as Rebuilding and counts 70%. Log each set in the Progress tab; the number of sets comes from the Programs tab.', 'Πρόοδος φορτίου (παράγοντας, 20%): κρίνει μόνο τα φορτία σου. Το μισό είναι πόσες ασκήσεις έχουν καταγεγραμμένα σετ και το άλλο μισό αν συνεχίζεις να τα ανεβάζεις. Μετά από 2 εβδομάδες με το ίδιο φορτίο είσαι έτοιμος να ανέβεις· μετά από 4 εβδομάδες η άσκηση θεωρείται κολλημένη. Με στόχο απώλεια λίπους ή διατήρηση ο δείκτης λέγεται «Διατήρηση φορτίων»: ένα επίπεδο που μένει ίδιο μετράει πλήρως και τον κατεβάζει μόνο ένα επίπεδο χαμηλότερο από το προηγούμενο. Τα διαλείμματα βαθμολογούνται στο Ημερολόγιο, όχι εδώ: οι μέρες ενός διαλείμματος (8+ μέρες χωρίς προπόνηση) δεν μετράνε στις 2 και 4 εβδομάδες, και για 6 εβδομάδες μετά από διάλειμμα πάνω από 4 εβδομάδων ένα επίπεδο κάτω από το προηγούμενο φαίνεται ως «Ξαναχτίζεται» και μετράει 70%. Κατάγραψε κάθε σετ στην καρτέλα Πρόοδος· ο αριθμός των σετ έρχεται από την καρτέλα Προγράμματα.')}</li>
      </ul>
    </details>`;
  if (window.__mxProg && rv.tab === 'progress') window.__mxProg.mountTab(art.querySelector('#rvProg'), progs);
  if (window.__mxCal && rv.tab === 'calendar') window.__mxCal.mountTab(art.querySelector('#rvCal'), progs);
  if (window.__mxBody && rv.tab === 'body') window.__mxBody.mountTab(art.querySelector('#rvBody'), { sessions: result.weeklySessions });
  if (window.__mxBody && rv.tab === 'goals') window.__mxBody.mountGoals(art.querySelector('#rvGoals'), { sessions: result.weeklySessions }, result.bodyFit);
  rv.flash = '';
  if (fresh) panel().scrollTop = 0;
  else {
    panel().scrollTop = prevScroll;
    if (Math.abs(window.scrollY - pageScroll) > 2) window.scrollTo(0, pageScroll);
  }
  const want = (focus && art.querySelector(focus)) || (keep && art.querySelector(`[data-key="${CSS.escape(keep.key)}"]`));
  if (want) {
    if (keep && keep.value !== null && want.dataset.key === keep.key) {
      want.value = keep.value;
      try { want.setSelectionRange(keep.s, keep.e); } catch { /* όχι πεδίο κειμένου */ }
    }
    want.focus({ preventScroll: true });
  }
  if (scrollTo) art.querySelector(scrollTo)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  if (modelReady && state.mode === 'review') viewer.setHighlight(reviewHighlight(result), { xray: false });
}

function programOf(el) {
  const id = el.closest('[data-pid]')?.dataset.pid;
  return id ? reviewPrograms().find((p) => p.id === id) ?? null : null;
}

async function onReviewClick(e) {
  const t = e.target.closest('button');
  if (!t) return;
  const d = t.dataset;
  const p = programOf(t);
  const api = progApi();
  if (d.view) { rv.view = d.view; renderReview(); return; }
  if (d.tab) { rv.tab = d.tab; renderReview(); return; }
  if (d.group) { rv.tab = 'muscles'; renderReview({ scrollTo: `#rvg-${d.group}` }); return; }
  if ('toggle' in d && p) {
    if (rv.open.has(p.id)) rv.open.delete(p.id); else rv.open.add(p.id);
    renderReview();
    return;
  }
  if (('inc' in d || 'dec' in d) && p) {
    const i = Number(d.inc ?? d.dec);
    const name = p.names[i];
    if (name === undefined) return;
    changeProgram(p.id, ({ plan }) => {
      const cur = plan.sets.find((x) => x.name === name);
      const n = Math.min(20, Math.max(1, (cur?.n ?? 3) + ('inc' in d ? 1 : -1)));
      if (cur) cur.n = n; else plan.sets.push({ name, n });
      return { plan };
    });
    renderReview();
    return;
  }
  // η προσθήκη/αφαίρεση ασκήσεων γίνεται μόνο στην ενότητα «Προγράμματα»
  if ('edit' in d && p) { flushAll(); api?.openEdit(p.id, { returnTo: 'review' }); return; }
  if ('goprog' in d) { flushAll(); api?.show?.(); return; }
  if ('recog' in d && p) { recognise(p, Number(d.recog), t); return; }
  if (d.m) {
    rv.muscle = rv.muscle === d.m ? null : d.m;
    viewer?.setSelectedIds(rv.muscle ? scoredMeshIds(rv.muscle) : []);
    renderReview();
    return;
  }
  if (d.look) {
    viewer?.setSelectedIds(scoredMeshIds(d.look));
    const m = SCORED.find((x) => x.id === d.look);
    if (viewer && modelReady && m) viewer.frameMeshes(viewer.meshesFor(m.ids));
    return;
  }
  if (d.exs) { showMuscle(d.exs, { frame: true }); return; }
  if ('showtips' in d) { rv.tips = true; renderReview({ focus: '.rv-sugg-actions .btn, [data-coach]' }); return; }
  if ('alltips' in d) { rv.allTips = true; renderReview(); return; }
  if ('coach' in d) { runCoach(); return; }
  if ('coachstop' in d) { cancelClaude(); return; }
  if (d.act) {
    if (d.act === 'tab') { rv.tab = d.id; renderReview({ scrollTo: '#rvTabpanel' }); return; }
    if (d.act === 'progress') {
      rv.tab = 'progress';
      if (window.__mxProg) window.__mxProg.focus = { ex: d.ex, pid: d.pid || null };
      renderReview({ scrollTo: `[data-pgex="${CSS.escape(d.ex)}"]${d.pid ? `[data-pgpid="${CSS.escape(d.pid)}"]` : ''}` });
      return;
    }
    const progs = reviewPrograms();
    if (d.act === 'add') {
      const pid = targetOf(progs);
      const prog = progs.find((x) => x.id === pid);
      const ex = exById.get(d.ex);
      const n = Number(d.sets) || 3;
      if (!prog || !ex) return;
      const have = prog.items.find((it) => it.ex === d.ex);
      if (have) {
        // ήδη στο πρόγραμμα: μόνο περισσότερα σετ (τα σετ ορίζονται εδώ)
        changeProgram(pid, ({ plan }) => {
          const cur = plan.sets.find((x) => x.name === have.name);
          if (cur) cur.n = Math.min(20, cur.n + n); else plan.sets.push({ name: have.name, n: Math.min(20, have.sets + n) });
          return { plan };
        });
        rv.flash = T(`${ex.el}: +${n} sets in “${prog.name}”.`, `${ex.el}: +${n} σετ στο «${prog.name}».`);
      } else {
        // νέα άσκηση: μπαίνει από την ενότητα «Προγράμματα», όπου την επιβεβαιώνεις με «Αποθήκευση»
        flushAll();
        api?.openEdit(pid, { append: [{ name: ex.el, sets: n }], returnTo: 'review', note: T(`“${ex.el}” · ${n} sets was added to the list from the review. Press Save to keep it, or Cancel.`, `Το «${ex.el}» · ${n} σετ προστέθηκε στη λίστα από την αξιολόγηση. Πάτα «Αποθήκευση» για να μείνει ή «Άκυρο».`) });
        return;
      }
    } else if (d.act === 'template') {
      const tp = window.__mxProgram.templates().list.find((x) => x.id === d.id);
      if (!tp) return;
      const sets = {};
      tp.items.forEach((it) => { sets[it.name] = it.sets; });
      flushAll();
      api?.openNew(tp.items.map((it) => it.name).join('\n'), { name: tp.name, sets, plan: { perWeek: tp.perWeek, inWeek: true }, returnTo: 'review', note: T(`Coach template “${tp.name}”, ${tp.perWeek}× a week. Press Save to add it to your programs.`, `Πρότυπο προπονητή «${tp.name}», ${tp.perWeek}×/εβδ. Πάτα «Αποθήκευση» για να μπει στα προγράμματά σου.`) });
      return;
    } else if (d.act === 'perweek') {
      const prog = changeProgram(d.program, ({ plan }) => ({ plan: { ...plan, perWeek: Number(d.n) || 2, inWeek: true } }));
      if (prog) rv.flash = T(`“${prog.name}” is now ${Number(d.n) || 2} times a week.`, `Το «${prog.name}» μπήκε ${Number(d.n) || 2} φορές την εβδομάδα.`);
    }
    if (state.mode === 'review') renderReview({ focus: '[data-tiptarget], .rv-sugg-actions .btn' });
  }
}

async function onReviewChange(e) {
  const t = e.target;
  const p = programOf(t);
  if ('on' in t.dataset && p) {
    changeProgram(p.id, ({ plan }) => ({ plan: { ...plan, inWeek: t.checked } }));
    renderReview();
    return;
  }
  if ('week' in t.dataset && p) {
    changeProgram(p.id, ({ plan }) => ({ plan: { ...plan, perWeek: clampInt(t.value, 1, 6, 1) } }));
    renderReview();
    return;
  }
  if ('tiptarget' in t.dataset) rv.target = t.value;
}

// άσκηση που δεν αναγνωρίστηκε: το Claude την αναλύει και μπαίνει στη βάση (η λίστα του προγράμματος δεν αλλάζει)
async function recognise(p, i, btn) {
  const name = p.names[i];
  if (!name) return;
  const li = btn.closest('li');
  btn.disabled = true;
  const say = (html) => { let m = li.querySelector('.rv-recogmsg'); if (!m) { m = document.createElement('div'); m.className = 'rv-recogmsg'; li.appendChild(m); } m.innerHTML = html; };
  const sample = state.claudeOff ? null : await getSample();
  if (!sample) { say(`<p class="msg">${T('Claude is not available right now. Check the name in the Programs section.', 'Το Claude δεν είναι διαθέσιμο τώρα. Έλεγξε το όνομα στην ενότητα «Προγράμματα».')}</p>`); btn.disabled = false; return; }
  say(`<div class="thinking"><i class="pulse"></i><span>${T('Asking Claude…', 'Ρωτάω το Claude…')}</span></div>`);
  try {
    const r = await analyzeExercise(name, {});
    if (!r.recognized) { say(`<p class="msg">${esc(T(`Claude did not recognise “${name}” as an exercise. Correct it in the Programs section.`, `Το Claude δεν αναγνώρισε το «${name}» ως άσκηση. Διόρθωσέ το στην ενότητα «Προγράμματα».`))}</p>`); btn.disabled = false; return; }
    addCustom({ ...r.exercise, aka: [...new Set([...(r.exercise.aka || []), name])] });
    renderReview();
  } catch (err) {
    if (HIDE_CODES.has(err?.code)) state.claudeOff = true;
    say(`<p class="msg">${esc(ERROR_TEXT[err?.code] ?? __G('Δεν ήταν δυνατή η ανάλυση αυτή τη στιγμή.'))}</p>`);
    btn.disabled = false;
  }
}

async function runCoach() {
  if (!lastResult) return;
  cancelClaude();
  const ctl = new AbortController();
  state.ctl = ctl;
  const again = !!rv.coach?.text;
  rv.coach = { status: 'thinking', text: '' };
  renderReview({ scrollTo: '.rv-coach' });
  try {
    const text = await coachReview(summaryText(lastPlan || lastResult, reviewPrograms(), exById, { done: lastDone, cal: lastCal }), {
      signal: ctl.signal,
      again,
      goal: lastResult.goal,
      onText: ({ text: t }) => { rv.coach.text = t; const out = $('#rvCoachOut'); if (out) out.innerHTML = coachHtml(t); },
    });
    rv.coach = { status: 'done', text };
  } catch (err) {
    if (HIDE_CODES.has(err?.code)) state.claudeOff = true;
    rv.coach = { status: 'error', text: err?.text ?? '', msg: err?.code === 'cancelled' ? '' : ERROR_TEXT[err?.code] ?? T('An opinion is not available right now.', 'Δεν ήταν δυνατή η γνώμη αυτή τη στιγμή.') };
  } finally {
    if (state.ctl === ctl) state.ctl = null;
    if (state.mode === 'review' && rv.tab === 'tips') renderReview();
  }
}

// ------------------------------------------------------------------ αναζήτηση
function cancelClaude() {
  if (state.ctl) { state.ctl.abort(); state.ctl = null; }
}

async function run(query) {
  const q = query.trim();
  closeSuggest();
  if (!q) return;
  const results = index.search(q, 8);
  const best = results[0];
  if (best && best.score >= CONFIDENT) { open(best); return; }
  await askClaude(q, results);
}

function open(item) {
  if (item.type === 'exercise') showExercise(item.ref, { frame: true });
  else showMuscle(item.id, { frame: true });
}

async function askClaude(q, results) {
  const sample = state.claudeOff ? null : await getSample();
  if (!sample) { renderNotFound(q, results); return; }
  cancelClaude();
  const ctl = new AbortController();
  state.ctl = ctl;
  state.mode = 'thinking';
  panel().innerHTML = `
    <article>
      <div class="eyebrow"><span>${__G('Νέα άσκηση')}</span><span class="tag ai">Claude</span></div>
      <h2>${esc(q)}</h2>
      <p class="sub">${__G('Δεν υπάρχει στη βάση, οπότε τη ρωτάω στο Claude.')}</p>
      <div class="thinking"><i class="pulse"></i><span>${__G('Αναλύω ποιους μύες δουλεύει…')}</span><button type="button" class="btn" id="stopBtn">${__G('Διακοπή')}</button></div>
      <div class="stream" id="stream"></div>
    </article>`;
  $('#stopBtn').addEventListener('click', () => ctl.abort());
  try {
    const r = await analyzeExercise(q, { signal: ctl.signal, onText: ({ text }) => { const s = $('#stream'); if (s) s.textContent = text; } });
    if (state.ctl !== ctl) return;
    state.ctl = null;
    if (!r.recognized) { renderNotFound(q, results, __G('Το Claude δεν το αναγνώρισε ως σωματική άσκηση.')); return; }
    addCustom(r.exercise);
    showExercise(r.exercise, { frame: true });
  } catch (e) {
    if (state.ctl === ctl) state.ctl = null;
    if (HIDE_CODES.has(e?.code)) state.claudeOff = true;
    if (e?.code === 'cancelled') { renderNotFound(q, results); return; }
    renderNotFound(q, results, ERROR_TEXT[e?.code] ?? __G('Δεν ήταν δυνατή η ανάλυση αυτή τη στιγμή.'));
  }
}

function renderNotFound(q, results, message) {
  state.mode = 'none';
  state.ex = null;
  state.unit = null;
  const sugg = results.slice(0, 6);
  panel().innerHTML = `
    <article>
      <div class="eyebrow"><span>${__G('Αναζήτηση')}</span></div>
      <h2>${__G('Δεν βρέθηκε «')}${esc(q)}»</h2>
      ${message ? `<p class="msg">${esc(message)}</p>` : '<p class="sub">' + __G('Δοκίμασε πιο απλή περιγραφή, ελληνικά ή αγγλικά (π.χ. «κωπηλατική», «lat pulldown»), ή πάτα έναν μυ στο σώμα.') + '</p>'}
      ${sugg.length ? `<h3>${__G('Μήπως εννοείς')}</h3><div class="mchips">${sugg.map((r, i) => `<button type="button" class="mchip s" data-i="${i}">${esc(r.title)} <small>${r.type === 'muscle' ? __G('μυς') : __G('άσκηση')}</small></button>`).join('')}</div>` : ''}
    </article>`;
  panel().querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => open(sugg[Number(b.dataset.i)])));
  markChips();
  applyModelState(false);
}

// προτάσεις κατά την πληκτρολόγηση
let suggestions = [];
let active = -1;
function renderSuggest() {
  const ul = $('#suggest');
  const input = $('#exInput');
  if (!suggestions.length) { closeSuggest(); return; }
  ul.innerHTML = suggestions.map((r, i) => `<li role="option" id="sg${i}" aria-selected="${i === active}" data-i="${i}"><span class="kind">${r.type === 'muscle' ? __G('Μυς') : __G('Άσκηση')}</span><span class="nm">${esc(r.title)}</span><span class="sub">${esc(r.sub || '')}</span></li>`).join('');
  ul.hidden = false;
  input.setAttribute('aria-expanded', 'true');
  input.setAttribute('aria-activedescendant', active >= 0 ? `sg${active}` : '');
  ul.querySelectorAll('li').forEach((li) => li.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const it = suggestions[Number(li.dataset.i)];
    input.value = it.title;
    closeSuggest();
    open(it);
  }));
}
function closeSuggest() {
  $('#suggest').hidden = true;
  $('#exInput').setAttribute('aria-expanded', 'false');
  suggestions = [];
  active = -1;
}

function bindSearch() {
  const input = $('#exInput');
  input.addEventListener('input', () => {
    suggestions = input.value.trim().length >= 2 ? index.search(input.value, 7) : [];
    active = -1;
    renderSuggest();
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && suggestions.length) { e.preventDefault(); active = (active + 1) % suggestions.length; renderSuggest(); }
    else if (e.key === 'ArrowUp' && suggestions.length) { e.preventDefault(); active = (active - 1 + suggestions.length) % suggestions.length; renderSuggest(); }
    else if (e.key === 'Escape') closeSuggest();
    else if (e.key === 'Enter' && active >= 0 && suggestions[active]) {
      e.preventDefault();
      const it = suggestions[active];
      input.value = it.title;
      closeSuggest();
      open(it);
    }
  });
  input.addEventListener('blur', () => setTimeout(closeSuggest, 120));
  $('#searchForm').addEventListener('submit', (e) => { e.preventDefault(); run(input.value); });
}

// ------------------------------------------------------------------ χειριστήρια σκηνής
function setLevel(L) {
  state.level = L;
  document.querySelectorAll('#layerSeg [data-level]').forEach((b) => b.setAttribute('aria-pressed', String(Number(b.dataset.level) === L)));
  viewer?.setLevel(L);
  if (state.mode === 'muscle') {
    const note = panel().querySelector('.deep-note');
    if (note && viewer && viewer.unitDepth(state.unit) <= L) note.remove();
  }
}

function bindControls() {
  document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => { if (!motionUI?.view(b.dataset.view)) viewer?.setView(b.dataset.view); }));
  document.querySelectorAll('#layerSeg [data-level]').forEach((b) => b.addEventListener('click', () => setLevel(Number(b.dataset.level))));
}

// ------------------------------------------------------------------ εκκίνηση
function start() {
  store.set('mx.program', []);
  renderChips();
  bindSearch();
  bindControls();
  $('#mapReset')?.addEventListener('click', clearMap);
  // ο χάρτης είναι η αρχική σελίδα: ανοίγει πάντα με μόνο το σώμα· άσκηση, μυς ή αξιολόγηση μόνο με ρητό σύνδεσμο (#…)
  const hash = decodeURIComponent(location.hash.slice(1));
  if (hash && exById.has(hash)) showExercise(exById.get(hash), { frame: true });
  else if (hash && MUSCLES[hash]) showMuscle(hash, { frame: true });
  else if (hash === 'review') showReview();
  else window.__mxProgram.empty();
  getSample().then((s) => {
    rv.sampleOK = !!s;
    if (s && state.mode === 'review' && rv.tab === 'tips' && rv.tips) renderReview();
  });
  initViewer();
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
else start();
