import * as store from './store.js';

const $ = id => document.getElementById(id);
const LOCALE = 'de-DE';
const fmt = (d, o) => new Intl.DateTimeFormat(LOCALE, o).format(d);
const DAY = { weekday: 'long', day: 'numeric', month: 'long' }, FULL = { ...DAY, year: 'numeric' }, HM = { hour: '2-digit', minute: '2-digit' };
const clockOf = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

/* ---------- Einstellungen (enthalten nichts Privates) ---------- */
const prefs = { lang: 'german', size: 'onnx-community/whisper-small', auto: '5', ...JSON.parse(localStorage.getItem('prefs') || '{}') };
const savePrefs = () => localStorage.setItem('prefs', JSON.stringify(prefs));
const modelReady = () => localStorage.getItem('model:' + prefs.size) === '1';

/* ---------- Zustand ---------- */
const entries = new Map();
let unlocked = false, current = null, lastActive = Date.now(), recNow = null;

/* Alle Schreibvorgänge laufen nacheinander, damit nie ein alter Stand gewinnt. */
let chain = Promise.resolve(), pendingWrites = 0;
function queue(fn) {
  pendingWrites++;
  const p = chain.then(fn);
  chain = p.catch(e => {
    console.error(e);
    fail('Speichern fehlgeschlagen. Ist der Speicher des Geräts voll?');
  }).finally(() => pendingWrites--);
  return p;
}
const save = e => queue(() => entries.has(e.id) && store.putEntry(e));
function fail(t) { $('recState').textContent = t; $('saved').textContent = t; }

/* ---------- Sperre ---------- */
// step: 'enter' (öffnen), 'new' und 'again' (Code festlegen), 'old' (Passwort aus der alten Version)
let step = '', digits = '', first = '', oldPw = '', checking = false;
async function start() {
  if (!window.isSecureContext || !crypto.subtle) return gateNote('Die App braucht eine sichere Adresse (https), sonst funktionieren Mikrofon und Verschlüsselung nicht.');
  if (!await onlyTab()) return gateNote('Das Tagebuch ist schon in einem anderen Fenster offen. Schließe es dort und lade diese Seite neu.');
  const kind = await store.open();
  setStep({ pin: 'enter', password: 'old' }[kind] || 'new');
  $('gate').hidden = false;
  if (step === 'old') $('pw').focus();
}
function setStep(s, error = '') {
  step = s; digits = '';
  $('gateTitle').textContent = s === 'enter' ? 'Tagebuch' : s === 'again' ? 'Noch einmal' : s === 'old' ? 'Neu: Code' : 'Dein Code';
  $('gateText').textContent = {
    enter: 'Gib deinen Code ein.',
    new: 'Wähle 6 Ziffern. Niemand kann den Code zurücksetzen: Ohne ihn sind die Einträge verloren.',
    again: 'Gib denselben Code zur Bestätigung ein.',
    old: 'Ab jetzt öffnest du dein Tagebuch mit einem sechsstelligen Code. Gib dafür ein letztes Mal dein Passwort ein.',
  }[s];
  $('gateForm').hidden = s !== 'old'; $('pin').hidden = s === 'old';
  $('pinErr').textContent = error;
  drawDots(); if (s === 'enter') waitTick();
}
function drawDots() {
  [...$('dots').children].forEach((d, i) => d.classList.toggle('full', i < digits.length));
  $('dots').setAttribute('aria-label', digits.length + ' von 6 Ziffern');
}
function gateNote(t) { $('gate').hidden = false; $('gateText').textContent = t; }
function onlyTab() {
  if (!navigator.locks) return true;
  // Kurz warten: Beim Neuladen gibt die alte Seite die Sperre erst verzögert frei.
  return new Promise(ok => navigator.locks.request('tagebuch', { signal: AbortSignal.timeout(1500) }, () => { ok(true); return new Promise(() => { }); }).catch(() => ok(false)));
}
/* Nach 5 falschen Codes wächst die Wartezeit: 30 s, 1 min, 2 min … höchstens 1 Stunde. */
const tries = () => JSON.parse(localStorage.getItem('tries') || '{"n":0,"until":0}');
const waitLeft = () => Math.min(3600, Math.ceil((tries().until - Date.now()) / 1000));
function countTry() {
  const n = tries().n + 1;
  localStorage.setItem('tries', JSON.stringify({ n, until: n < 5 ? 0 : Date.now() + Math.min(3600, 30 * 2 ** (n - 5)) * 1000 }));
}
let waiting = 0;
function waitTick() {
  clearTimeout(waiting);
  const left = waitLeft(), blocked = left > 0;
  for (const b of $('keys').querySelectorAll('button')) b.disabled = blocked;
  if (blocked) { $('pinErr').textContent = `Zu viele falsche Versuche. Warte noch ${clockOf(left)}.`; waiting = setTimeout(waitTick, 500); }
  else if ($('pinErr').textContent.startsWith('Zu viele')) $('pinErr').textContent = '';
}
function press(k) {
  if (checking || step === 'old' || !step || (step === 'enter' && waitLeft() > 0)) return;
  if (k === 'del') digits = digits.slice(0, -1);
  else if (digits.length < 6) { if (!digits) $('pinErr').textContent = ''; digits += k; }
  drawDots();
  if (digits.length === 6) { checking = true; setTimeout(() => codeDone().finally(() => checking = false), 60); }
}
$('keys').onclick = e => { const k = e.target.closest('button')?.dataset.k; if (k) press(k); };
addEventListener('keydown', e => {
  if ($('gate').hidden || step === 'old' || e.ctrlKey || e.metaKey) return;
  if (/^[0-9]$/.test(e.key)) press(e.key); else if (e.key === 'Backspace') press('del');
});
const weak = c => /^(.)\1*$/.test(c) || '01234567890'.includes(c) || '09876543210'.includes(c);
async function codeDone() {
  const code = digits;
  if (step === 'new') {
    if (weak(code)) return setStep('new', 'Der Code ist zu leicht zu erraten. Nimm einen anderen.');
    first = code; return setStep('again');
  }
  if (step === 'again' && code !== first) { first = ''; return setStep('new', 'Die Codes waren verschieden. Fang noch einmal an.'); }
  try {
    if (step === 'enter') {
      countTry(); // vor der Prüfung zählen, damit Neuladen nichts bringt
      try { await store.unlock(code); }
      catch (e) { if (e.name !== 'OperationError') throw e; return setStep('enter', 'Der Code stimmt nicht.'); }
    } else if (oldPw) { await store.changeCode(oldPw, code); await store.unlock(code); }
    else { await store.create(code); navigator.storage?.persist?.(); }
    localStorage.removeItem('tries');
    first = oldPw = digits = ''; step = '';
    await enter();
  } catch (e) { console.error(e); $('pinErr').textContent = 'Das Tagebuch ließ sich nicht öffnen: ' + e.message; }
}
$('gateForm').onsubmit = async ev => {
  ev.preventDefault();
  $('gateBtn').disabled = true; $('gateErr').textContent = '';
  const pw = $('pw').value;
  try { await store.unlock(pw); oldPw = pw; $('pw').value = ''; $('pw').blur(); setStep('new'); }
  catch (e) { $('gateErr').textContent = e.name === 'OperationError' ? 'Das Passwort stimmt nicht.' : 'Das Tagebuch ließ sich nicht öffnen: ' + e.message; $('pw').select(); }
  $('gateBtn').disabled = false;
};
async function enter() {
  for (const e of await store.loadEntries()) entries.set(e.id, e);
  // Aufnahmen, die durch Absturz oder Schließen unterbrochen wurden, retten.
  for (const e of [...entries.values()]) if (e.status === 'recording') {
    if (await store.getAudio(e.id, e.mime)) { e.status = 'pending'; save(e); }
    else { entries.delete(e.id); queue(() => store.removeEntry(e.id)); }
  }
  unlocked = true; lastActive = Date.now();
  $('gate').hidden = true; $('app').hidden = false;
  tick(); goDay(today); work();
}
/* Neu laden löscht Schlüssel und Texte zuverlässig aus dem Arbeitsspeicher. */
async function lock() {
  if (!unlocked) return;
  if (recNow) await stopRec();
  commitText();
  unlocked = false;
  document.body.style.visibility = 'hidden';
  await chain;
  location.reload();
}
$('lockBtn').onclick = lock;
function checkIdle() {
  if (!unlocked) return;
  if (recNow || !$('eAudio').paused || (document.hidden && busy)) { lastActive = Date.now(); return; }
  if (Date.now() - lastActive > prefs.auto * 60000) lock();
}
setInterval(checkIdle, 5000);
for (const t of ['pointerdown', 'keydown', 'scroll']) addEventListener(t, () => { checkIdle(); lastActive = Date.now(); }, { capture: true, passive: true });
document.addEventListener('visibilitychange', () => { if (document.hidden) commitText(); else { checkIdle(); keepAwake(); } });
addEventListener('pagehide', commitText);
addEventListener('beforeunload', e => { if (recNow || pendingWrites) e.preventDefault(); });

/* ---------- Kalender ---------- */
const dayOf = t => { const d = new Date(t); d.setHours(0, 0, 0, 0); return d; };
const shift = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const same = (a, b) => a.toDateString() === b.toDateString();
const wide = matchMedia('(min-width:900px)');
let today = dayOf(Date.now()), day = today, shown = new Date(today.getFullYear(), today.getMonth(), 1), month = false, minute = '';
function goDay(d, scroll = true) {
  day = dayOf(d > today ? today : d);
  shown = new Date(day.getFullYear(), day.getMonth(), 1);
  $('q').value = '';
  render();
  if (scroll) toHour();
}
/* Zur aktuellen Uhrzeit (heute) oder zum ersten Eintrag des Tages blättern. */
function toHour() {
  const el = $('entries').querySelector(same(day, today) ? '.hour.now' : '.item');
  if (el) el.scrollIntoView({ block: 'center' }); else $('page').scrollTop = 0;
}
function renderCal() {
  $('dayName').textContent = fmt(day, { weekday: 'long' });
  $('dayDate').textContent = fmt(day, { day: 'numeric', month: 'long', year: 'numeric' });
  $('nextBtn').disabled = $('todayBtn').disabled = same(day, today);
  $('monthName').textContent = fmt(shown, { month: 'long', year: 'numeric' });
  $('nextMonth').disabled = shown.getFullYear() === today.getFullYear() && shown.getMonth() === today.getMonth();
  const full = month || wide.matches, has = new Set([...entries.values()].map(e => new Date(e.created).toDateString()));
  const from = full ? shown : day, first = shift(from, -((from.getDay() + 6) % 7));
  const count = full ? Math.ceil(((shown.getDay() + 6) % 7 + new Date(shown.getFullYear(), shown.getMonth() + 1, 0).getDate()) / 7) * 7 : 7;
  $('cal').replaceChildren(...['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map(t => Object.assign(document.createElement('span'), { textContent: t })),
    ...Array.from({ length: count }, (_, i) => {
      const d = shift(first, i);
      if (full && d.getMonth() !== shown.getMonth()) return document.createElement('i');
      const b = document.createElement('button'), filled = has.has(d.toDateString());
      b.textContent = d.getDate(); b.disabled = d > today;
      b.setAttribute('aria-label', fmt(d, FULL) + (filled ? ', mit Einträgen' : ''));
      b.classList.toggle('has', filled); b.classList.toggle('now', same(d, today));
      if (same(d, day)) b.setAttribute('aria-current', 'date');
      b.onclick = () => { setMonth(false); goDay(d); };
      return b;
    }));
}
function setMonth(v) { month = v; $('top').classList.toggle('month', v); $('calBtn').setAttribute('aria-expanded', v); }
$('calBtn').onclick = () => { setMonth(!month); renderCal(); };
$('prevMonth').onclick = () => { shown = new Date(shown.getFullYear(), shown.getMonth() - 1, 1); renderCal(); };
$('nextMonth').onclick = () => { shown = new Date(shown.getFullYear(), shown.getMonth() + 1, 1); renderCal(); };
$('prevBtn').onclick = () => goDay(shift(day, -1));
$('nextBtn').onclick = () => goDay(shift(day, 1));
$('todayBtn').onclick = () => goDay(today);
wide.onchange = () => unlocked && renderCal();
/* Seite wischen */
let sx = 0, sy = 0;
$('page').addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
$('page').addEventListener('touchend', e => {
  const x = e.changedTouches[0].clientX - sx, y = e.changedTouches[0].clientY - sy;
  if (Math.abs(x) > 70 && Math.abs(x) > 2 * Math.abs(y) && !$('q').value) goDay(shift(day, x > 0 ? -1 : 1));
}, { passive: true });

function tick() {
  if (!unlocked) return;
  const m = fmt(Date.now(), HM), t = dayOf(Date.now());
  if (m === minute) return;
  minute = m;
  const follow = same(day, today) && !same(t, today); // Mitternacht: neue Seite aufschlagen
  today = t;
  if (follow) goDay(t); else render();
}
setInterval(tick, 1000);

/* ---------- Aufnahme ---------- */
let awake;
async function keepAwake() { if (recNow) try { awake = await navigator.wakeLock?.request('screen'); } catch { } }
let starting = false;
async function startRec() {
  if (starting || recNow) return;
  starting = true;
  try {
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } }); }
    catch (e) {
      fail(e.name === 'NotAllowedError' ? 'Mikrofon ist nicht erlaubt. Bitte in den Browser-Einstellungen freigeben.' : e.name === 'NotFoundError' ? 'Kein Mikrofon gefunden.' : 'Das Mikrofon ließ sich nicht starten.');
      return;
    }
    const mime = ['audio/webm;codecs=opus', 'audio/mp4', 'audio/ogg;codecs=opus'].find(m => MediaRecorder.isTypeSupported(m)) || '';
    const mr = new MediaRecorder(stream, { ...(mime && { mimeType: mime }), audioBitsPerSecond: 64000 });
    const e = { id: crypto.randomUUID(), created: Date.now(), text: '', status: 'recording', dur: 0, mime: mr.mimeType || mime };
    const ctx = new AudioContext(), an = ctx.createAnalyser();
    an.fftSize = 1024; ctx.createMediaStreamSource(stream).connect(an);
    const r = recNow = { e, mr, stream, ctx, an, n: 0, ms: 0, since: performance.now(), levels: [] };
    entries.set(e.id, e); save(e);
    // Alle 3 Sekunden wird das Aufgenommene verschlüsselt gesichert.
    mr.ondataavailable = ({ data }) => { if (data.size) { const n = r.n++; queue(async () => store.putAudio(e.id, n, new Uint8Array(await data.arrayBuffer()))); } };
    r.done = new Promise(ok => mr.onstop = ok);
    mr.onerror = () => stopRec();
    stream.getAudioTracks()[0].onended = () => stopRec(); // z. B. eingehender Anruf
    mr.start(3000);
    $('rec').classList.add('on'); $('pauseBtn').hidden = false; $('writeBtn').hidden = true;
    $('mic').setAttribute('aria-label', 'Aufnahme beenden');
    goDay(today); keepAwake(); loopWave();
  } finally { starting = false; }
}
const recSecs = r => (r.ms + (r.since ? performance.now() - r.since : 0)) / 1000;
async function stopRec() {
  const r = recNow;
  if (!r || r.stopping) return r?.stopping;
  return r.stopping = (async () => {
    r.e.dur = Math.round(recSecs(r));
    if (r.mr.state !== 'inactive') r.mr.stop();
    await r.done;
    r.stream.getTracks().forEach(t => t.stop()); r.ctx.close(); awake?.release?.().catch(() => { }); awake = null;
    recNow = null;
    r.e.status = 'pending'; save(r.e);
    $('rec').classList.remove('on'); $('pauseBtn').hidden = true; $('writeBtn').hidden = false;
    setPause(false);
    $('mic').setAttribute('aria-label', 'Aufnahme starten');
    $('recState').textContent = 'Gespeichert';
    goDay(r.e.created); work();
  })();
}
function setPause(p) {
  $('pauseBtn').setAttribute('aria-label', p ? 'Weiter aufnehmen' : 'Pause');
  $('pauseBtn').querySelector('path').setAttribute('d', p ? 'M9 6l9 6-9 6z' : 'M9 6v12M15 6v12');
}
$('pauseBtn').onclick = () => {
  const r = recNow; if (!r || r.stopping) return;
  if (r.mr.state === 'recording') { r.mr.pause(); r.ms += performance.now() - r.since; r.since = 0; setPause(true); }
  else { r.mr.resume(); r.since = performance.now(); setPause(false); }
};
$('mic').onclick = () => recNow ? stopRec() : startRec();

/* Pegelverlauf */
const cv = $('wave');
function bars(levels) {
  const w = cv.clientWidth, h = cv.clientHeight, d = devicePixelRatio || 1;
  if (!w) return;
  cv.width = w * d; cv.height = h * d;
  const c = cv.getContext('2d'); c.scale(d, d); c.fillStyle = getComputedStyle(cv).color;
  const n = Math.floor(w / 8);
  for (let i = 0; i < n; i++) {
    const v = levels[levels.length - n + i] || 0, b = Math.max(4, v * h);
    c.beginPath(); c.roundRect(i * 8 + 2, (h - b) / 2, 4, b, 2); c.fill();
  }
}
let lastBar = 0;
function loopWave(t = 0) {
  const r = recNow; if (!r) return;
  requestAnimationFrame(loopWave);
  if (t - lastBar < 60 || r.stopping) return;
  lastBar = t;
  if (r.since) {
    const a = new Float32Array(r.an.fftSize); r.an.getFloatTimeDomainData(a);
    r.levels.push(Math.min(1, Math.sqrt(a.reduce((s, x) => s + x * x, 0) / a.length) * 5));
    if (r.levels.length > 600) r.levels.splice(0, 300);
  }
  bars(r.levels);
  $('recState').textContent = `${r.since ? 'Aufnahme' : 'Pause'} ${clockOf(recSecs(r))}`;
}

/* ---------- Transkription ---------- */
let worker, reply, loadedModel = '', busy = false, active = null, modelError = '', loadPct = null;
function ask(msg, transfer = []) {
  return new Promise((ok, no) => {
    if (!worker) {
      worker = new Worker('worker.js', { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (data.type === 'progress') { loadPct = data.loaded / data.total * 100; showModel(); }
        else if (data.type === 'error') reply?.no(new Error(data.message));
        else reply?.ok(data);
      };
      worker.onerror = e => { reply?.no(new Error(e.message || 'Worker')); dropWorker(); };
    }
    reply = { ok, no };
    worker.postMessage(msg, transfer);
  });
}
function dropWorker() { worker?.terminate(); worker = null; loadedModel = ''; }
async function loadModel() {
  if (loadedModel === prefs.size) return;
  dropWorker();
  const m = prefs.size;
  await ask({ type: 'load', model: m });
  loadedModel = m; localStorage.setItem('model:' + m, '1'); loadPct = null;
}
async function toPcm(blob) {
  const ctx = new OfflineAudioContext(1, 1, 16000);         // dekodiert und rechnet auf 16 kHz um
  const buf = await ctx.decodeAudioData(await blob.arrayBuffer());
  const out = new Float32Array(buf.length);
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < out.length; i++) out[i] += d[i] / buf.numberOfChannels; }
  return out;
}
/* Whisper erfindet bei Stille Text, deshalb werden stille Aufnahmen übersprungen. */
function silent(pcm) {
  for (let i = 0; i < pcm.length; i += 1600) {
    let s = 0; const end = Math.min(pcm.length, i + 1600);
    for (let j = i; j < end; j++) s += pcm[j] * pcm[j];
    if (Math.sqrt(s / (end - i)) > 0.004) return false;
  }
  return true;
}
const next = () => [...entries.values()].filter(e => e.status === 'pending').sort((a, b) => a.created - b.created)[0];
async function work(download = false) {
  if (busy || !unlocked) return;
  if (!modelReady() && !download) return showModel();
  if (!download && !next()) return showModel();
  busy = true; modelError = '';
  try {
    if (loadedModel !== prefs.size) { loadPct = modelReady() ? null : 0; showModel(); await loadModel(); showModel(); }
    let e;
    while (unlocked && (e = next())) {
      if (loadedModel !== prefs.size) await loadModel();
      active = e.id; render(); showState();
      let text = '', status = 'done';
      try {
        const blob = await store.getAudio(e.id, e.mime);
        const pcm = await toPcm(blob);
        if (!e.dur) e.dur = Math.round(pcm.length / 16000);
        if (!silent(pcm)) text = (await ask({ type: 'run', pcm, language: prefs.lang }, [pcm.buffer])).text;
        if (!text) status = 'silent';
      } catch (err) { console.error(err); status = 'failed'; dropWorker(); }
      active = null;
      if (!entries.has(e.id)) continue;
      e.status = status;
      if (text) e.text = e.text.trim() && !e.replace ? e.text.trimEnd() + '\n\n' + text : text;
      delete e.replace;
      save(e); render();
      if (current === e) { $('eText').value = e.text; showState(); }
    }
  } catch (err) {
    console.error(err);
    dropWorker(); loadPct = null;
    modelError = navigator.onLine ? 'Die Spracherkennung ließ sich nicht laden. Versuch es noch einmal.' : 'Du bist offline. Für das einmalige Laden der Spracherkennung brauchst du Internet.';
    localStorage.removeItem('model:' + prefs.size);
  } finally { busy = false; active = null; showModel(); render(); }
}
function showModel() {
  const box = $('model'), loading = busy && loadPct !== null;
  box.hidden = modelReady() && !modelError;
  $('modelText').textContent = loading ? `Spracherkennung wird geladen: ${Math.round(loadPct)} %`
    : modelError || `Lade einmalig die Spracherkennung (ca. ${prefs.size.endsWith('small') ? 250 : 80} MB). Danach wird alles auf diesem Gerät transkribiert, auch ohne Internet. Aufnehmen kannst du schon jetzt.`;
  $('modelBar').hidden = !loading; $('modelBar').value = loadPct || 0;
  $('modelBtn').hidden = busy;
}
$('modelBtn').onclick = () => work(true);

/* ---------- Liste ---------- */
const label = e => active === e.id ? 'Wird transkribiert …' : { pending: 'Wartet auf Transkription', failed: 'Transkription fehlgeschlagen', silent: 'Keine Sprache erkannt' }[e.status] || '';
function render() {
  if (!unlocked) return;
  const q = $('q').value.trim().toLocaleLowerCase(LOCALE), box = $('entries');
  const all = [...entries.values()].filter(e => e.status !== 'recording').sort((a, b) => a.created - b.created);
  const add = (p, tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; p.append(n); return n; };
  const card = (p, e) => {
    const b = add(p, 'button', 'item');
    add(b, 'time', '', fmt(e.created, HM));
    add(b, 'span', '', e.text.trim() || (label(e) || 'Leerer Eintrag'));
    const info = [e.dur ? 'Aufnahme ' + clockOf(e.dur) : '', e.text.trim() ? label(e) : ''].filter(Boolean).join(', ');
    if (info) add(b, 'small', '', info);
    b.onclick = () => openEntry(e);
  };
  renderCal();
  box.replaceChildren();
  if (q) { // Suche über alle Tage, neueste zuerst
    const hits = all.filter(e => (e.text + ' ' + fmt(e.created, FULL)).toLocaleLowerCase(LOCALE).includes(q)).reverse();
    if (!hits.length) { const p = add(box, 'p', 'empty'); add(p, 'b', '', 'Nichts gefunden'); p.append('Versuch ein anderes Wort oder ein Datum.'); }
    let last = '';
    for (const e of hits) { const t = fmt(e.created, FULL); if (t !== last) add(box, 'h2', 'day', last = t); card(box, e); }
    return;
  }
  const mine = all.filter(e => same(new Date(e.created), day)), isToday = same(day, today), nowH = new Date().getHours();
  const hours = [6, ...mine.map(e => new Date(e.created).getHours()), ...(isToday ? [nowH] : [])];
  for (let h = Math.min(...hours); h < 24; h++) {
    const row = add(box, 'div', 'hour');
    add(row, 'time', '', String(h).padStart(2, '0') + ':00');
    const col = add(row, 'div');
    for (const e of mine) if (new Date(e.created).getHours() === h) card(col, e);
    if (isToday && h === nowH) { row.classList.add('now'); add(col, 'p', 'nowline', fmt(Date.now(), HM)); }
  }
}
$('q').oninput = render;

/* ---------- Eintrag ---------- */
let url = '', typing = 0;
async function openEntry(e) {
  current = e;
  $('eDate').textContent = fmt(e.created, FULL);
  $('eTime').textContent = fmt(e.created, HM) + ' Uhr';
  $('eText').value = e.text; $('saved').textContent = '';
  $('eAudio').hidden = true; showState();
  $('entry').showModal();
  if (!e.mime) return $('eText').focus();
  const b = await store.getAudio(e.id, e.mime);
  if (b && current === e) { url = URL.createObjectURL(b); $('eAudio').src = url; $('eAudio').hidden = false; }
}
function showState() {
  if (!current) return;
  $('eState').textContent = label(current);
  $('redoBtn').hidden = !current.mime || current.status === 'pending';
}
$('eText').oninput = () => {
  current.text = $('eText').value; delete current.replace;
  $('saved').textContent = 'Speichert …';
  clearTimeout(typing); typing = setTimeout(commitText, 400);
};
function commitText() {
  if (!typing || !current) return;
  clearTimeout(typing); typing = 0;
  save(current).then(() => { if (!typing) $('saved').textContent = 'Gespeichert'; }, () => { });
}
$('entry').onclose = () => {
  commitText();
  const e = current; current = null;
  $('eAudio').pause(); $('eAudio').removeAttribute('src'); URL.revokeObjectURL(url); url = ''; $('eText').value = '';
  if (e && !e.mime && !e.text.trim() && entries.delete(e.id)) queue(() => store.removeEntry(e.id)); // leer geschriebener Eintrag
  render();
};
$('backBtn').onclick = () => $('entry').close();
$('writeBtn').onclick = () => {
  const e = { id: crypto.randomUUID(), created: Date.now(), text: '', status: 'done', dur: 0, mime: '' };
  entries.set(e.id, e); goDay(today); openEntry(e);
};
$('delBtn').onclick = async () => {
  const e = current;
  if (!await confirmBox('Eintrag löschen?', 'Text und Aufnahme werden endgültig gelöscht.', 'Löschen')) return;
  clearTimeout(typing); typing = 0;
  entries.delete(e.id); queue(() => store.removeEntry(e.id)).catch(() => { });
  current = null; $('entry').close();
};
$('redoBtn').onclick = async () => {
  const e = current;
  if (e.text.trim() && !await confirmBox('Neu transkribieren?', 'Der jetzige Text wird durch das neue Ergebnis ersetzt.', 'Ersetzen')) return;
  e.status = 'pending'; e.replace = true; save(e); showState(); work();
};

/* ---------- Dialoge ---------- */
// pw: '' (nur Frage), 'given' (Passwort eingeben) oder 'new' (Passwort festlegen)
function confirmBox(title, text, ok, pw = '') {
  $('askTitle').textContent = title; $('askText').textContent = text; $('askOk').textContent = ok;
  $('askPwRow').hidden = !pw; $('askPw2Row').hidden = pw !== 'new';
  $('askPw').value = $('askPw2').value = $('askErr').textContent = '';
  $('askForm').onsubmit = e => {
    if (e.submitter?.value === '') return;
    const err = pw === 'new' && $('askPw').value.length < 8 ? 'Mindestens 8 Zeichen, bitte.'
      : pw === 'new' && $('askPw').value !== $('askPw2').value ? 'Die Passwörter sind verschieden.'
        : pw && !$('askPw').value ? 'Gib das Passwort ein.' : '';
    $('askErr').textContent = err;
    if (err) e.preventDefault();
  };
  const d = $('ask'); d.returnValue = ''; d.showModal();
  return new Promise(r => d.addEventListener('close', () => { const v = $('askPw').value; $('askPw').value = $('askPw2').value = ''; r(d.returnValue === 'ok' && (pw ? v : true)); }, { once: true }));
}
for (const k of ['lang', 'size', 'auto']) {
  $(k).value = prefs[k];
  $(k).onchange = () => { prefs[k] = $(k).value; savePrefs(); if (k === 'size') { modelError = ''; showModel(); work(); if (!modelReady()) msg('Schließe die Einstellungen und lade das neue Modell.'); } };
}
const msg = t => { $('setMsg').textContent = t; $('setMsg').scrollIntoView({ block: 'nearest' }); };
$('setBtn').onclick = () => { $('setMsg').textContent = ''; $('settings').showModal(); };
$('setClose').onclick = () => $('settings').close();
function download(blob, name) {
  const a = document.createElement('a'), u = URL.createObjectURL(blob);
  a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 60000);
}
const stamp = () => new Date().toLocaleDateString('sv-SE');
$('expBtn').onclick = async () => {
  const pw = await confirmBox('Sicherung speichern', 'Lege ein Passwort für diese Datei fest, mindestens 8 Zeichen. Du brauchst es, um die Sicherung wieder einzuspielen.', 'Speichern', 'new');
  if (!pw) return;
  msg('Wird erstellt …');
  try { await chain; download(await store.exportBackup(pw), `tagebuch-${stamp()}.tagebuch`); msg('Sicherung erstellt. Merk dir das Passwort dieser Datei.'); }
  catch (e) { console.error(e); msg('Die Sicherung ließ sich nicht erstellen.'); }
};
$('impBtn').onclick = () => $('impFile').click();
$('impFile').onchange = async () => {
  const f = $('impFile').files[0]; $('impFile').value = '';
  if (!f) return;
  const pw = await confirmBox('Sicherung einspielen', 'Fehlende Einträge werden ergänzt, vorhandene bleiben unverändert.', 'Einspielen', 'given');
  if (!pw) return;
  msg('Wird eingespielt …');
  try {
    let n; await queue(async () => { try { n = await store.importBackup(f, pw); } catch (e) { n = e; } });
    if (n instanceof Error) throw n;
    for (const e of await store.loadEntries()) if (!entries.has(e.id)) { if (e.status === 'recording') e.status = 'pending'; entries.set(e.id, e); }
    msg(n === 1 ? '1 Eintrag ergänzt.' : `${n} Einträge ergänzt.`); render(); work();
  } catch (e) { msg(e.message); }
};
$('txtBtn').onclick = async () => {
  if (!await confirmBox('Unverschlüsselt speichern?', 'Jeder mit Zugriff auf die Datei kann alle Einträge lesen.', 'Speichern')) return;
  const t = [...entries.values()].sort((a, b) => a.created - b.created).map(e => `${fmt(e.created, FULL)}, ${fmt(e.created, HM)} Uhr\n\n${e.text.trim() || '(kein Text)'}\n`).join('\n\n');
  download(new Blob([t], { type: 'text/plain;charset=utf-8' }), `tagebuch-${stamp()}.txt`);
};
$('pwForm').onsubmit = async ev => {
  ev.preventDefault();
  if ($('new1').value !== $('new2').value) return msg('Die neuen Codes sind verschieden.');
  if (weak($('new1').value)) return msg('Der neue Code ist zu leicht zu erraten.');
  try { await store.changeCode($('old').value, $('new1').value); ev.target.reset(); msg('Code geändert.'); }
  catch (e) { msg(e.name === 'OperationError' ? 'Der jetzige Code stimmt nicht.' : 'Der Code ließ sich nicht ändern.'); }
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
start();
