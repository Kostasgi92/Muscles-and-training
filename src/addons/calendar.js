/* Training calendar: which program you did (or plan to do) on each day.
   days = {"YYYY-MM-DD": [{pid, done}]}  pid = program id · done: true = done, false = planned
   (a plan on a day that has passed and was not marked done shows as "not done").
   Stored in this browser (localStorage "mx.cal") and, when available, privately per user in the artifact db (doc "__cal").
   window.__mxCal: stats(programs) for the review (the last 4 weeks), mountTab(host, programs), sig, onChange. */
(() => {
  'use strict';
  const EL = window.__mxLang === 'el';
  const T = (en, el) => (EL ? el : en);
  const KEY = 'mx.cal';
  // Η αξιολόγηση «Τι έκανες» χρησιμοποιεί τις τελευταίες 4 εβδομάδες, και μόνο όταν το ημερολόγιο καλύπτει ≥ 2 εβδομάδες
  // (πρακτικός κανόνας: λιγότερες μέρες δίνουν ασταθή εβδομαδιαίο μέσο όρο).
  const WINDOW = 28, MIN_DAYS = 14;
  // Διαλείμματα (χρόνος από την τελευταία προπόνηση): έως 7 μέρες κανονικά, 8–28 μέρες σύντομο διάλειμμα, πάνω από 28
  // μακρύ. Τα 4 εβδομάδες είναι το όριο βραχυπρόθεσμης/μακροπρόθεσμης αποπροπόνησης (Mujika & Padilla 2000)· η δύναμη
  // κρατιέται ~3 εβδομάδες και μετά πέφτει (McMaster 2013), η απώλεια μεγαλώνει με τη διάρκεια (Bosquet 2013) και
  // ξανακερδίζεται γρηγορότερα (Ogasawara 2013, Staron 1991). Το μέγεθος της αφαίρεσης δεν το ορίζει η έρευνα: είναι
  // πρακτικός κανόνας, μικρός και με ανώτατο όριο.
  const SHORT_BREAK = 8, LONG_BREAK = 28, BACK_DAYS = 14, REBUILD_DAYS = 42;
  const deductFor = (days) => (days <= 60 ? 0.5 : days <= 90 ? 1 : 1.5);

  /* ------------------------------------------------------------ dates */
  const pad = (n) => String(n).padStart(2, '0');
  const iso = (d) => d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  const today = () => iso(new Date());
  const parse = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d, 12); };
  const addDays = (s, n) => { const d = parse(s); d.setDate(d.getDate() + n); return iso(d); };
  const between = (a, b) => Math.round((parse(b) - parse(a)) / 86400000);
  const isDate = (s) => /^\d{4}-\d\d-\d\d$/.test(s || '');
  const dow = (s) => (parse(s).getDay() + 6) % 7;            // Δευτέρα = 0
  const LOC = EL ? 'el-GR' : 'en-GB';
  const fmtLong = (s) => { try { return parse(s).toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }); } catch (e) { return s; } };
  const fmtDay = (s) => { try { return parse(s).toLocaleDateString(LOC, { weekday: 'long', day: 'numeric', month: 'long' }); } catch (e) { return s; } };
  const monthName = (y, m) => { try { const t = new Date(y, m, 1, 12).toLocaleDateString(LOC, { month: 'long', year: 'numeric' }); return t.charAt(0).toUpperCase() + t.slice(1); } catch (e) { return `${m + 1}/${y}`; } };
  const nf = (x, d = 1) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString(LOC === 'el-GR' ? 'el-GR' : 'en-US', { maximumFractionDigits: d });

  /* ------------------------------------------------------------ store */
  function clean(d) {
    const src = d && d.days && typeof d.days === 'object' ? d.days : {};
    const days = {};
    Object.keys(src).filter(isDate).sort().forEach((k) => {
      if (!Array.isArray(src[k])) return;
      const seen = new Set();
      const arr = src[k].filter((e) => e && typeof e.pid === 'string' && e.pid && !seen.has(e.pid) && seen.add(e.pid)).map((e) => ({ pid: e.pid, done: !!e.done }));
      if (arr.length) days[k] = arr;
    });
    return { days };
  }
  let data = clean(null);
  try { data = clean(JSON.parse(localStorage.getItem(KEY) || 'null')); } catch (e) { /* ignore */ }
  const listeners = [];
  const emit = () => listeners.slice().forEach((f) => { try { f(); } catch (e) { /* ignore */ } });
  let cloudDoc = null;
  function persist() {
    try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* ignore */ }
    if (cloudDoc) cloudDoc.set({ days: data.days, createdAt: 0, updatedAt: Date.now() }).catch(() => {});
    emit();
  }
  async function initCloud() {
    try {
      if (!(window.claude && typeof window.claude.use === 'function')) return;
      const db = await window.claude.use('db');
      const user = await window.claude.use('user');
      const uid = db && user ? await user.id() : null;
      if (!db || !uid) return;
      const doc = db.doc('data/users/' + uid + '/__cal');
      cloudDoc = doc;
      doc.onSnapshot((snap) => {
        if (snap.exists) {
          const remote = clean(snap.data());
          if (JSON.stringify(remote) !== JSON.stringify(data)) {
            data = remote;
            try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (e) { /* ignore */ }
            emit();
          }
        } else if (Object.keys(data.days).length) {
          doc.set({ days: data.days, createdAt: 0, updatedAt: Date.now() }).catch(() => {});
        }
      }, () => {});
    } catch (e) { /* local only */ }
  }

  /* ------------------------------------------------------------ stats for the review */
  const hasEx = (p) => (p.items || []).some((it) => it.ex && it.sets > 0);
  // κενά ≥ 8 μερών ανάμεσα σε προπονήσεις, και από την τελευταία προπόνηση ως σήμερα (σε εξέλιξη)
  // {from, to: μέρες χωρίς προπόνηση, days: μέρες από την προπόνηση πριν, long, ongoing, before, back, daysBack}
  function gaps(doneDates, t) {
    const out = [];
    for (let i = 1; i < doneDates.length; i++) {
      const g = between(doneDates[i - 1], doneDates[i]);
      if (g >= SHORT_BREAK) out.push({ from: addDays(doneDates[i - 1], 1), to: addDays(doneDates[i], -1), days: g, long: g > LONG_BREAK, ongoing: false, before: doneDates[i - 1], back: doneDates[i], daysBack: between(doneDates[i], t) });
    }
    const last = doneDates[doneDates.length - 1];
    if (last) {
      const g = between(last, t);
      if (g >= SHORT_BREAK) out.push({ from: addDays(last, 1), to: t, days: g, long: g > LONG_BREAK, ongoing: true, before: last, back: null, daysBack: null });
    }
    return out;
  }
  // για την καρτέλα Πρόοδος: όλα τα διαλείμματα, το μακρύ που κρατάει τώρα και το μακρύ από το οποίο επέστρεψες πρόσφατα
  function breaks() {
    const t = today();
    const doneDates = Object.keys(data.days).filter((d) => d <= t && data.days[d].some((e) => e.done)).sort();
    if (!doneDates.length) return null;
    const list = gaps(doneDates, t);
    const latest = list[list.length - 1] || null;
    const lastLong = list.slice().reverse().find((b) => b.long && !b.ongoing) || null;
    const longNow = latest && latest.ongoing && latest.long ? latest : null;
    return {
      list, today: t, longNow, deduct: longNow ? deductFor(longNow.days) : 0,
      rebuild: !longNow && lastLong && lastLong.daysBack < REBUILD_DAYS ? lastLong : null, rebuildDays: REBUILD_DAYS,
    };
  }
  // Οι τελευταίες 4 εβδομάδες (ή από την πρώτη καταγραφή, αν είναι πιο πρόσφατη). Η σημερινή μέρα μετράει μόνο αν
  // έχει ήδη καταγραφεί προπόνηση, για να μη «χάνεται» μια προπόνηση που δεν έγινε ακόμα.
  function stats(programs) {
    programs = programs || [];
    const t = today();
    const byId = new Map(programs.map((p) => [p.id, p]));
    const doneOn = (d) => (data.days[d] || []).filter((e) => e.done && byId.has(e.pid));
    const doneDates = Object.keys(data.days).filter((d) => d <= t && doneOn(d).length).sort();
    const first = doneDates[0] || null;
    const end = doneOn(t).length ? t : addDays(t, -1);
    let start = addDays(end, -(WINDOW - 1));
    if (first && first > start) start = first;
    const span = first && start <= end ? between(start, end) + 1 : 0;
    const weeks = span / 7;
    const sessions = [];
    const count = new Map();
    doneDates.filter((d) => d >= start && d <= end).forEach((d) => {
      const pids = doneOn(d).map((e) => e.pid);
      sessions.push({ date: d, pids });
      pids.forEach((id) => count.set(id, (count.get(id) || 0) + 1));
    });
    const active = programs.filter((p) => p.active && p.perWeek > 0 && hasEx(p));
    const plannedPerWeek = active.reduce((a, p) => a + p.perWeek, 0);
    const done = [...count.values()].reduce((a, b) => a + b, 0);
    const planned = plannedPerWeek * weeks;
    const perProgram = programs.filter((p) => active.includes(p) || count.has(p.id)).map((p) => ({
      id: p.id, name: p.name, done: count.get(p.id) || 0, planned: active.includes(p) ? p.perWeek * weeks : 0, perWeek: active.includes(p) ? p.perWeek : 0,
    }));
    const lastDone = doneDates.length ? doneDates[doneDates.length - 1] : null;
    // σχέδια σε μέρες που πέρασαν (μέσα στο παράθυρο) χωρίς «έγινε»
    const notDone = Object.keys(data.days).filter((d) => d >= start && d < t).reduce((a, d) => a + data.days[d].filter((e) => !e.done && byId.has(e.pid)).length, 0);

    // --- το παράθυρο του βαθμού «Τι έκανες» (rate). Τα «Προπονήσεις που έγιναν» μένουν στις τελευταίες 4 εβδομάδες.
    //  normal: οι τελευταίες 4 εβδομάδες · skip: χωρίς το πιο πρόσφατο σύντομο διάλειμμα (το παράθυρο πάει πιο πίσω)
    //  long: σε μακρύ διάλειμμα, οι 4 εβδομάδες προπόνησης πριν από αυτό, μείον αφαίρεση ανάλογα με τη διάρκεια
    //  back: τις 2 πρώτες εβδομάδες μετά από μακρύ διάλειμμα, το ίδιο με μισή αφαίρεση· μετά μόνο η προπόνηση μετά από αυτό
    const brs = gaps(doneDates, t);
    const latest = brs.length ? brs[brs.length - 1] : null;
    const lastLong = brs.slice().reverse().find((b) => b.long && !b.ongoing) || null;
    const before4 = (b) => { const e = b.before; let s0 = addDays(e, -(WINDOW - 1)); if (first > s0) s0 = first; return { start: s0, end: e }; };
    // οι μέρες που μετράνε (από την πιο πρόσφατη προς τα πίσω)
    const daysBack = (from, to) => { const out = []; for (let d = to; d >= from; d = addDays(d, -1)) out.push(d); return out; };
    let rate, counted = [];
    if (!first) rate = { mode: 'none', deduct: 0, brk: null };
    else if (latest && latest.ongoing && latest.long) {
      const w = before4(latest);
      counted = daysBack(w.start, w.end);
      rate = { mode: 'long', deduct: deductFor(latest.days), brk: latest };
    } else if (lastLong && lastLong === latest && lastLong.daysBack < BACK_DAYS) {
      const w = before4(lastLong);
      counted = daysBack(w.start, w.end);
      rate = { mode: 'back', deduct: deductFor(lastLong.days) / 2, brk: lastLong };
    } else {
      const floor = lastLong && lastLong.back > first ? lastLong.back : first;
      const sb = latest && !latest.long ? { from: latest.from, to: latest.ongoing ? end : latest.to, days: latest.days, ongoing: latest.ongoing } : null;
      for (let d = end; counted.length < WINDOW && d >= floor; d = addDays(d, -1)) if (!(sb && d >= sb.from && d <= sb.to)) counted.push(d);
      const rStart = counted.length ? counted[counted.length - 1] : end;
      const used = sb && counted.length && sb.to >= rStart && sb.from <= end ? sb : null;
      // sinceBack: το παράθυρο φτάνει ως την επιστροφή από μακρύ διάλειμμα (λιγότερες από 4 εβδομάδες από τότε)
      rate = { mode: used ? 'skip' : 'normal', deduct: 0, brk: used ? latest : null, skip: used, sinceBack: !!(lastLong && floor === lastLong.back && counted.length < WINDOW) };
    }
    // ολόκληρες εβδομάδες των 7 μετρημένων ημερών, από την πιο πρόσφατη προς τα πίσω· οι μέρες που περισσεύουν στην αρχή
    // (λιγότερες από 7) μένουν έξω, γιατί οι στόχοι (σετ και φορές ανά μυ) είναι εβδομαδιαίοι
    const nW = Math.floor(counted.length / 7);
    const blocks = [];
    for (let i = nW - 1; i >= 0; i--) {
      const ds = counted.slice(i * 7, i * 7 + 7);
      const set = new Set(ds);
      blocks.push({ start: ds[ds.length - 1], end: ds[0], gap: between(ds[ds.length - 1], ds[0]) + 1 > 7, sessions: doneDates.filter((d) => set.has(d)).map((d) => ({ date: d, pids: doneOn(d).map((e) => e.pid) })) });
    }
    rate.blocks = blocks;
    rate.counted = counted.length;
    rate.span = nW * 7;
    rate.weeks = nW;
    rate.start = blocks.length ? blocks[0].start : null;
    rate.end = blocks.length ? blocks[blocks.length - 1].end : null;
    rate.sessions = blocks.flatMap((b) => b.sessions);
    rate.ready = nW * 7 >= MIN_DAYS && rate.sessions.length > 0;
    // προπονήσεις που έγιναν / του πλάνου μέσα στο παράθυρο του βαθμού (για τις προτάσεις: χωρίς το διάλειμμα που μένει έξω)
    const rc = new Map();
    rate.sessions.forEach((s) => s.pids.forEach((id) => rc.set(id, (rc.get(id) || 0) + 1)));
    rate.done = [...rc.values()].reduce((a, b) => a + b, 0);
    rate.planned = plannedPerWeek * rate.weeks;
    rate.adherence = rate.planned > 0 ? rate.done / rate.planned : null;
    rate.perWeekDone = rate.weeks ? rate.done / rate.weeks : 0;
    rate.perProgram = programs.filter((p) => active.includes(p) || rc.has(p.id)).map((p) => ({
      id: p.id, name: p.name, done: rc.get(p.id) || 0, planned: active.includes(p) ? p.perWeek * rate.weeks : 0, perWeek: active.includes(p) ? p.perWeek : 0,
    }));
    return {
      ready: rate.ready, rate, latestBreak: latest, gapKind: latest && latest.ongoing ? (latest.long ? 'long' : 'short') : null,
      logged: !!first, first, start, end, span, weeks, daysLeft: Math.max(0, MIN_DAYS - (rate.counted || 0)),
      sessions, done, days: sessions.length, planned, plannedPerWeek, perWeekDone: weeks ? done / weeks : 0,
      adherence: planned > 0 ? done / planned : null, perProgram, lastDone, gap: lastDone ? between(lastDone, t) : null, notDone, minDays: MIN_DAYS, window: WINDOW,
    };
  }
  const sig = () => JSON.stringify(data.days) + '@' + today();

  /* ------------------------------------------------------------ edits */
  function setEntry(date, pid, done) {          // done: true | false (σχέδιο) | null (διαγραφή)
    const arr = (data.days[date] || []).filter((e) => e.pid !== pid);
    if (done !== null) arr.push({ pid, done: !!done });
    if (arr.length) data.days[date] = arr; else delete data.days[date];
    persist();
  }
  function clearDay(date) { delete data.days[date]; persist(); }

  /* ------------------------------------------------------------ DOM */
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    for (const k in props || {}) {
      const v = props[k];
      if (v == null || v === false) continue;
      if (k === 'class') e.className = v; else if (k === 'text') e.textContent = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else e.setAttribute(k, v === true ? '' : v);
    }
    kids.flat(Infinity).forEach((c) => { if (c != null && c !== false) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  // σύντομη ετικέτα για κάθε πρόγραμμα: αρχικά των λέξεων («Push + Triceps» → PT), αλλιώς δύο γράμματα («Legs» → Le)
  function labels(programs) {
    const out = new Map();
    const used = new Set();
    programs.forEach((p) => {
      const words = String(p.name || '?').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      let a = words.length > 1 ? (words[0][0] + words[1][0]).toUpperCase() : (words[0] || '?').slice(0, 2);
      a = a.charAt(0).toUpperCase() + a.slice(1);
      let b = a, n = 2;
      while (used.has(b)) b = a.slice(0, 1) + n++;
      used.add(b);
      out.set(p.id, b);
    });
    return out;
  }
  const ui = { y: null, m: null, sel: null };

  function mountTab(host, programs) {
    if (!host) return;
    programs = programs || [];
    const t = today();
    if (ui.y == null) { const d = parse(t); ui.y = d.getFullYear(); ui.m = d.getMonth(); }
    if (!ui.sel) ui.sel = t;
    const lab = labels(programs);
    const byId = new Map(programs.map((p) => [p.id, p]));
    const st = stats(programs);
    const focusKey = document.activeElement && host.contains(document.activeElement) ? document.activeElement.dataset.key : null;
    host.replaceChildren();
    host.classList.add('cal');
    host.appendChild(h('p', { class: 'sub', text: T('Tap a day, then the program you did. Days ahead can be planned. The review uses what you actually did, while the Programs tab keeps your plan.', 'Πάτα μια μέρα και μετά το πρόγραμμα που έκανες. Τις επόμενες μέρες μπορείς να τις προγραμματίσεις. Η αξιολόγηση χρησιμοποιεί ό,τι έκανες στην πράξη, ενώ η καρτέλα Προγράμματα κρατά το πλάνο σου.') }));
    if (!programs.length) { host.appendChild(h('p', { class: 'msg', text: T('You have no programs yet. Create them in the Programs section.', 'Δεν έχεις ακόμα προγράμματα. Φτιάξε τα στην ενότητα «Προγράμματα».') })); return; }

    // --- σύνοψη
    host.appendChild(summary(st, lab));

    // --- μήνας
    const nav = (dm) => () => { const d = new Date(ui.y, ui.m + dm, 1, 12); ui.y = d.getFullYear(); ui.m = d.getMonth(); rerender(); };
    host.appendChild(h('div', { class: 'cal-head' },
      h('button', { type: 'button', class: 'cal-nav', 'data-key': 'cal:prev', 'aria-label': T('Previous month', 'Προηγούμενος μήνας'), onclick: nav(-1), text: '‹' }),
      h('h3', { class: 'cal-month', 'aria-live': 'polite', text: monthName(ui.y, ui.m) }),
      h('button', { type: 'button', class: 'cal-nav', 'data-key': 'cal:next', 'aria-label': T('Next month', 'Επόμενος μήνας'), onclick: nav(1), text: '›' }),
      h('button', { type: 'button', class: 'btn cal-today', 'data-key': 'cal:today', onclick: () => { const d = parse(t); ui.y = d.getFullYear(); ui.m = d.getMonth(); ui.sel = t; rerender(); }, text: T('Today', 'Σήμερα') })));

    const first = iso(new Date(ui.y, ui.m, 1, 12));
    const lastDay = new Date(ui.y, ui.m + 1, 0, 12).getDate();
    const wdNames = Array.from({ length: 7 }, (_, i) => { try { return new Date(2024, 0, 1 + i, 12).toLocaleDateString(LOC, { weekday: 'short' }); } catch (e) { return String(i + 1); } });
    const table = h('table', { class: 'cal-grid' },
      h('caption', { class: 'cal-sr', text: monthName(ui.y, ui.m) }),
      h('thead', {}, h('tr', {}, wdNames.map((n) => h('th', { scope: 'col', text: n })), h('th', { scope: 'col', class: 'cal-wk', title: T('Sessions done that week / sessions in your plan', 'Προπονήσεις που έγιναν την εβδομάδα / προπονήσεις του πλάνου σου') }, h('span', { 'aria-hidden': 'true', text: '✓' }), h('span', { class: 'cal-sr', text: T('Sessions done that week / in your plan', 'Προπονήσεις της εβδομάδας / του πλάνου') })))));
    const tbody = h('tbody');
    let day = 1 - dow(first);
    while (day <= lastDay) {
      const tr = h('tr');
      let weekDone = 0, weekStart = null;
      for (let c = 0; c < 7; c++, day++) {
        if (day < 1 || day > lastDay) { tr.appendChild(h('td', { class: 'cal-empty' })); continue; }
        const d = iso(new Date(ui.y, ui.m, day, 12));
        if (!weekStart) weekStart = addDays(d, -c);
        const ents = data.days[d] || [];
        weekDone += ents.filter((e) => e.done && byId.has(e.pid)).length;
        const badges = ents.map((e) => {
          const p = byId.get(e.pid);
          const kind = e.done ? 'done' : d < t ? 'miss' : 'plan';
          return h('span', { class: 'cal-b ' + kind + (p ? '' : ' gone'), text: p ? lab.get(p.id) : '?' });
        });
        const desc = ents.map((e) => { const p = byId.get(e.pid); return (p ? p.name : T('deleted program', 'διαγραμμένο πρόγραμμα')) + ' (' + (e.done ? T('done', 'έγινε') : d < t ? T('planned, not done', 'προγραμματισμένο, δεν έγινε') : T('planned', 'προγραμματισμένο')) + ')'; }).join(', ');
        tr.appendChild(h('td', {}, h('button', {
          type: 'button', class: 'cal-day' + (d === t ? ' today' : '') + (d === ui.sel ? ' sel' : '') + (d > t ? ' future' : ''),
          'data-key': 'cal:d:' + d, 'aria-pressed': String(d === ui.sel), 'aria-current': d === t ? 'date' : null,
          'aria-label': fmtLong(d) + (desc ? ': ' + desc : ''),
          onclick: () => { ui.sel = d; rerender(); },
        }, h('span', { class: 'cal-n', text: String(day) }), h('span', { class: 'cal-bs' }, badges.slice(0, 2), badges.length > 2 ? h('span', { class: 'cal-more', text: '+' + (badges.length - 2) }) : null))));
      }
      // σύνολο εβδομάδας: έγιναν / πλάνο (μόνο για εβδομάδες που έχουν αρχίσει)
      const started = weekStart && weekStart <= t;
      tr.appendChild(h('td', { class: 'cal-wk' }, started ? h('span', { class: 'cal-wkn' + (st.plannedPerWeek && weekDone >= st.plannedPerWeek ? ' full' : ''), text: st.plannedPerWeek ? `${weekDone}/${st.plannedPerWeek}` : String(weekDone) }) : null));
      tbody.appendChild(tr);
    }
    table.appendChild(tbody);
    host.appendChild(h('div', { class: 'cal-wrap' }, table));

    // --- υπόμνημα
    host.appendChild(h('ul', { class: 'cal-legend' },
      programs.map((p) => h('li', {}, h('span', { class: 'cal-b done', text: lab.get(p.id) }), h('span', { text: p.name + (p.active ? '' : T(' (not in your week)', ' (εκτός εβδομάδας)')) }))),
      h('li', { class: 'cal-keys' }, h('span', { class: 'cal-b done', text: 'A' }), h('span', { text: T('done', 'έγινε') }), h('span', { class: 'cal-b plan', text: 'A' }), h('span', { text: T('planned', 'προγραμματισμένο') }), h('span', { class: 'cal-b miss', text: 'A' }), h('span', { text: T('planned, not done', 'δεν έγινε') }))));

    // --- η επιλεγμένη μέρα
    host.appendChild(dayEditor(ui.sel, programs, lab, byId, t));

    function rerender() { mountTab(host, programs); }
    const want = focusKey && host.querySelector(`[data-key="${CSS.escape(focusKey)}"]`);
    if (want) want.focus({ preventScroll: true });
  }

  function summary(st, lab) {
    const box = h('div', { class: 'cal-sum' });
    if (!st.logged) {
      box.appendChild(h('p', { class: 'cal-sum-t', text: T('No sessions logged yet', 'Δεν έχεις καταγράψει ακόμα προπονήσεις') }));
      box.appendChild(h('p', { class: 'bd-hint', text: T(`After ${st.minDays} days of logging, the review also rates what you actually did, not only your plan. You can fill in past days too.`, `Μετά από ${st.minDays} μέρες καταγραφής, η αξιολόγηση βαθμολογεί και ό,τι έκανες στην πράξη, όχι μόνο το πλάνο σου. Μπορείς να συμπληρώσεις και μέρες που πέρασαν.`) }));
      return box;
    }
    const full = st.span >= st.window;
    box.appendChild(h('p', { class: 'cal-sum-t', text: full ? T('Last 4 weeks', 'Τελευταίες 4 εβδομάδες') : T(`Since you started logging (${st.span} ${st.span === 1 ? 'day' : 'days'})`, `Από την πρώτη καταγραφή (${st.span} ${st.span === 1 ? 'μέρα' : 'μέρες'})`) }));
    const pct = st.adherence != null ? Math.round(100 * st.adherence) : null;
    // πριν συμπληρωθεί μία εβδομάδα, οι μέσοι όροι ανά εβδομάδα δεν λένε τίποτα: μόνο το πλήθος
    const wk = st.span >= 7;
    const rows = !wk ? [
      [T('Sessions logged', 'Προπονήσεις που καταγράφηκαν'), String(st.done)],
      [T('Last session', 'Τελευταία προπόνηση'), st.gap === 0 ? T('today', 'σήμερα') : st.gap === 1 ? T('yesterday', 'χθες') : T(`${st.gap} days ago`, `πριν από ${st.gap} μέρες`)],
    ] : [
      [T('Sessions done', 'Προπονήσεις που έγιναν'), st.planned > 0 ? T(`${st.done} of ${Math.round(st.planned)} in your plan (${pct}%)`, `${st.done} από ${Math.round(st.planned)} του πλάνου (${pct}%)`) : String(st.done)],
      [T('A week', 'Την εβδομάδα'), nf(st.perWeekDone) + (st.plannedPerWeek ? T(` (plan: ${st.plannedPerWeek})`, ` (πλάνο: ${st.plannedPerWeek})`) : '')],
      [T('Last session', 'Τελευταία προπόνηση'), st.gap === 0 ? T('today', 'σήμερα') : st.gap === 1 ? T('yesterday', 'χθες') : T(`${st.gap} days ago`, `πριν από ${st.gap} μέρες`)],
    ];
    box.appendChild(h('dl', { class: 'cal-dl' }, rows.map(([k, v]) => [h('dt', { text: k }), h('dd', { text: v })])));
    if (st.perProgram.length) box.appendChild(h('ul', { class: 'cal-pp' }, st.perProgram.map((p) => h('li', {},
      h('span', { class: 'cal-b done', text: lab.get(p.id) }), h('span', { class: 'cal-ppn', text: p.name }),
      h('b', { text: !wk ? String(p.done) : p.planned > 0 ? T(`${p.done} of ${Math.round(p.planned)}`, `${p.done} από ${Math.round(p.planned)}`) : T(`${p.done} (not in your plan)`, `${p.done} (εκτός πλάνου)`) })))));
    const r = st.rate || {};
    const wks = (d) => Math.round(d / 7);
    if (r.mode === 'long') box.appendChild(h('p', { class: 'cal-brk', text: T(`On a long break (${wks(st.gap)} weeks). “What you did” uses your last 4 weeks of training before it, minus ${nf(r.deduct, 2)}: 0.5 after 1–2 months off, 1 after 2–3 months, 1.5 after that.`, `Σε μακρύ διάλειμμα (${wks(st.gap)} εβδομάδες). Το «Τι έκανες» χρησιμοποιεί τις 4 εβδομάδες προπόνησης πριν από αυτό, μείον ${nf(r.deduct, 2)}: 0,5 μετά από 1–2 μήνες, 1 μετά από 2–3 μήνες, 1,5 μετά.`) }));
    else if (r.mode === 'back') box.appendChild(h('p', { class: 'cal-brk', text: T(`Back after a ${wks(r.brk.days)}-week break. For your first 2 weeks back, “What you did” uses the 4 weeks before it, minus ${nf(r.deduct, 2)}; then only your training since you came back.`, `Επιστροφή μετά από διάλειμμα ${wks(r.brk.days)} εβδομάδων. Τις 2 πρώτες εβδομάδες το «Τι έκανες» χρησιμοποιεί τις 4 εβδομάδες πριν από αυτό, μείον ${nf(r.deduct, 2)}· μετά μόνο την προπόνηση από την επιστροφή.`) }));
    else if (r.mode === 'skip') box.appendChild(h('p', { class: 'cal-brk', text: T(`A ${r.skip.days}-day break: up to 4 weeks off costs little, so “What you did” leaves it out and looks further back. The missed sessions still count above.`, `Διάλειμμα ${r.skip.days} ημερών: έως 4 εβδομάδες κοστίζουν λίγο, οπότε το «Τι έκανες» το αφήνει έξω και κοιτάζει πιο πίσω. Οι χαμένες προπονήσεις μετράνε ακόμα παραπάνω.`) }));
    if (r.mode !== 'long' && r.mode !== 'back') box.appendChild(h('p', { class: 'bd-hint', text: st.ready
      ? T('The review rates these sessions under “What you did”, next to your plan.', 'Η αξιολόγηση βαθμολογεί αυτές τις προπονήσεις στο «Τι έκανες», δίπλα στο πλάνο σου.')
      : T(`${st.daysLeft} more ${st.daysLeft === 1 ? 'day' : 'days'} of logging and the review also rates what you actually did. You can fill in past days too.`, `Ακόμα ${st.daysLeft} ${st.daysLeft === 1 ? 'μέρα' : 'μέρες'} καταγραφής και η αξιολόγηση βαθμολογεί και ό,τι έκανες στην πράξη. Μπορείς να συμπληρώσεις και μέρες που πέρασαν.`) }));
    return box;
  }

  function dayEditor(d, programs, lab, byId, t) {
    const ents = data.days[d] || [];
    const future = d > t;
    const sec = h('section', { class: 'cal-ed', 'aria-label': fmtLong(d) });
    sec.appendChild(h('h4', { class: 'cal-ed-t' }, h('span', { text: fmtDay(d).replace(/^./, (c) => c.toUpperCase()) }),
      h('small', { text: d === t ? T('today', 'σήμερα') : future ? T('ahead: plan it', 'μελλοντική: προγραμμάτισέ τη') : T('tap what you did', 'πάτα ό,τι έκανες') })));
    const list = h('ul', { class: 'cal-ed-l' });
    programs.forEach((p) => {
      const e = ents.find((x) => x.pid === p.id);
      const on = future ? !!e : !!(e && e.done);
      const btn = h('button', {
        type: 'button', class: 'cal-tog', 'aria-pressed': String(on), 'data-key': 'cal:p:' + p.id,
        onclick: () => setEntry(d, p.id, on ? null : !future),
      }, on ? (future ? T('✓ Planned', '✓ Προγραμματισμένο') : T('✓ Done', '✓ Έγινε')) : (future ? T('Plan', 'Πρόγραμμα') : T('Done?', 'Έγινε;')));
      btn.setAttribute('aria-label', `${p.name}: ${future ? T('planned', 'προγραμματισμένο') : T('done', 'έγινε')}`);
      list.appendChild(h('li', {},
        h('span', { class: 'cal-b ' + (on ? (future ? 'plan' : 'done') : e ? 'miss' : 'plan'), text: lab.get(p.id) }),
        h('span', { class: 'cal-ed-n' }, p.name, !future && e && !e.done ? h('small', { text: T('planned, not done yet', 'προγραμματισμένο, δεν έχει γίνει') }) : null),
        !future && e && !e.done ? h('button', { type: 'button', class: 'rv-link cal-rm', 'data-key': 'cal:rm:' + p.id, onclick: () => setEntry(d, p.id, null), text: T('Remove plan', 'Αφαίρεση') }) : null,
        btn));
    });
    // καταχωρήσεις προγραμμάτων που διαγράφηκαν
    ents.filter((e) => !byId.has(e.pid)).forEach((e) => list.appendChild(h('li', {},
      h('span', { class: 'cal-b gone', text: '?' }), h('span', { class: 'cal-ed-n', text: T('A deleted program', 'Πρόγραμμα που διαγράφηκε') }),
      h('button', { type: 'button', class: 'cal-tog', 'data-key': 'cal:rmx:' + e.pid, onclick: () => setEntry(d, e.pid, null), text: T('Remove', 'Αφαίρεση') }))));
    sec.appendChild(list);
    if (ents.length) sec.appendChild(h('button', { type: 'button', class: 'rv-link', 'data-key': 'cal:clear', onclick: () => clearDay(d), text: T('Clear this day', 'Καθαρισμός της μέρας') }));
    return sec;
  }

  const css = `
.cal-sum{border:1px solid var(--line);border-radius:12px;background:var(--surface-2);padding:12px;margin:12px 0}
.cal-sum-t{margin:0 0 8px;font-size:.72rem;text-transform:uppercase;letter-spacing:.09em;color:var(--ink-2);font-weight:700}
.cal-dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;margin:0;font-size:.88rem}
.cal-dl dt{color:var(--ink-2)}.cal-dl dd{margin:0;font-weight:600;font-variant-numeric:tabular-nums}
.cal-pp{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:4px;font-size:.86rem}
.cal-pp li{display:grid;grid-template-columns:auto minmax(0,1fr) auto;gap:8px;align-items:center}
.cal-pp b{font-variant-numeric:tabular-nums;font-weight:600}
.cal-brk{margin:10px 0 0;padding:8px 10px;border-left:3px solid var(--second);background:var(--surface);border-radius:6px;font-size:.84rem}
.cal-ppn{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cal-head{display:flex;align-items:center;gap:6px;margin:16px 0 8px}
.cal-month{flex:1;margin:0;font-size:1rem;text-align:center}
.cal-nav{border:1.5px solid var(--line);background:var(--surface);color:var(--ink);border-radius:8px;width:36px;height:36px;font-size:1.2rem;line-height:1;cursor:pointer}
.cal-nav:hover{border-color:var(--ink-2)}
.cal .cal-today{padding:6px 12px;font-size:.82rem}
.cal-wrap{width:100%}
.cal-grid{width:100%;border-collapse:separate;border-spacing:2px;table-layout:fixed}
.cal-sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)}
.cal-grid th{font-size:.66rem;font-weight:600;color:var(--ink-2);text-transform:uppercase;letter-spacing:.04em;padding:2px 0;text-align:center;overflow:hidden;text-overflow:clip;white-space:nowrap}
.cal-grid td{padding:0;vertical-align:top}
.cal-day{display:flex;flex-direction:column;align-items:stretch;gap:3px;width:100%;min-height:50px;padding:3px 2px;border:1.5px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);cursor:pointer;font:inherit}
.cal-day:hover{border-color:var(--ink-2)}
.cal-day.future{background:var(--surface-2)}
.cal-day.today{border-color:var(--accent)}
.cal-day.sel{box-shadow:0 0 0 2px var(--ink) inset}
.cal-n{font-size:.74rem;font-weight:600;text-align:left;padding-left:2px;font-variant-numeric:tabular-nums}
.cal-day.today .cal-n{color:var(--accent)}
.cal-bs{display:flex;flex-wrap:wrap;gap:2px;justify-content:center}
.cal-b{display:inline-flex;align-items:center;justify-content:center;min-width:17px;height:16px;padding:0 2px;border-radius:4px;font-size:.62rem;font-weight:700;line-height:1;letter-spacing:0;box-sizing:border-box}
.cal-b.done{background:var(--ink);color:var(--bg);border:1.5px solid var(--ink)}
.cal-b.plan{background:transparent;color:var(--ink);border:1.5px solid var(--ink-2)}
.cal-b.miss{background:transparent;color:var(--ink-2);border:1.5px dashed var(--accent)}
.cal-b.gone{background:var(--line);color:var(--ink-2);border:1.5px solid var(--line)}
.cal-more{font-size:.6rem;color:var(--ink-2);align-self:center}
.cal-grid .cal-wk{width:34px}
td.cal-wk{text-align:center;vertical-align:middle}
.cal-wkn{font-size:.7rem;color:var(--ink-2);font-variant-numeric:tabular-nums}
.cal-wkn.full{color:var(--ink);font-weight:700}
.cal-legend{list-style:none;margin:10px 0 0;padding:0;display:grid;gap:4px;font-size:.82rem}
.cal-legend li{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.cal-legend .cal-keys{color:var(--ink-2);margin-top:4px;gap:6px}
.cal-ed{border:1px solid var(--line);border-radius:12px;background:var(--surface-2);padding:12px;margin:14px 0}
.cal-ed-t{display:flex;flex-wrap:wrap;align-items:baseline;gap:4px 10px;margin:0 0 8px;font-size:.95rem}
.cal-ed-t small{font-size:.76rem;color:var(--ink-2);font-weight:500}
.cal-ed-l{list-style:none;margin:0;padding:0;display:grid;gap:6px}
.cal-ed-l li{display:grid;grid-template-columns:auto minmax(0,1fr) auto auto;gap:8px;align-items:center}
.cal-ed-n{font-size:.88rem;min-width:0}
.cal-ed-n small{display:block;font-size:.72rem;color:var(--accent)}
.cal-tog{border:1.5px solid var(--line);background:var(--surface);color:var(--ink);border-radius:8px;padding:6px 10px;font:inherit;font-size:.82rem;font-weight:600;cursor:pointer;white-space:nowrap}
.cal-tog:hover{border-color:var(--ink-2)}
.cal-tog[aria-pressed="true"]{background:var(--ink);color:var(--bg);border-color:var(--ink)}
.cal-rm{font-size:.76rem;padding:0}
@media (max-width:420px){.cal-ed-l li{grid-template-columns:auto minmax(0,1fr) auto}.cal-ed-l .cal-rm{grid-column:2;grid-row:2;justify-self:start}}
`;
  const style = document.createElement('style'); style.textContent = css; document.head.appendChild(style);

  // κάθε αλλαγή ξαναβαθμολογεί την αξιολόγηση
  listeners.push(() => { try { window.__mxProgram && window.__mxProgram.onPrograms && window.__mxProgram.onPrograms(); } catch (e) { /* ignore */ } });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initCloud); else initCloud();

  window.__mxCal = { stats, breaks, sig, mountTab, onChange: (f) => listeners.push(f), data: () => JSON.parse(JSON.stringify(data)) };
})();
