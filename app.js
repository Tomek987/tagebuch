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
let setup = false;
async function start() {
  if (!window.isSecureContext || !crypto.subtle) return gateNote('Die App braucht eine sichere Adresse (https), sonst funktionieren Mikrofon und Verschlüsselung nicht.');
  if (!await onlyTab()) return gateNote('Das Tagebuch ist schon in einem anderen Fenster offen. Schließe es dort und lade diese Seite neu.');
  setup = !await store.open();
  $('gateTitle').textContent = setup ? 'Dein Tagebuch' : 'Tagebuch';
  $('gateText').textContent = setup
    ? 'Lege ein Passwort mit mindestens 8 Zeichen fest. Es verschlüsselt alle Einträge. Niemand kann es zurücksetzen: Ohne Passwort sind die Einträge verloren.'
    : 'Gib dein Passwort ein.';
  $('pw2Row').hidden = !setup; $('pw2').required = setup;
  $('pw').autocomplete = setup ? 'new-password' : 'current-password';
  $('gateBtn').textContent = setup ? 'Tagebuch anlegen' : 'Öffnen';
  $('gate').hidden = false;
  $('pw').focus();
}
function gateNote(t) {
  $('gate').hidden = false; $('gateText').textContent = t;
  for (const el of $('gateForm').querySelectorAll('label,input,button')) el.hidden = true;
}
function onlyTab() {
  if (!navigator.locks) return true;
  // Kurz warten: Beim Neuladen gibt die alte Seite die Sperre erst verzögert frei.
  return new Promise(ok => navigator.locks.request('tagebuch', { signal: AbortSignal.timeout(1500) }, () => { ok(true); return new Promise(() => { }); }).catch(() => ok(false)));
}
$('gateForm').onsubmit = async ev => {
  ev.preventDefault();
  const pw = $('pw').value, err = t => { $('gateErr').textContent = t; };
  if (setup && pw.length < 8) return err('Mindestens 8 Zeichen, bitte.');
  if (setup && pw !== $('pw2').value) return err('Die Passwörter sind verschieden.');
  $('gateBtn').disabled = true; err('');
  try {
    if (setup) { await store.create(pw); navigator.storage?.persist?.(); }
    else await store.unlock(pw);
  } catch (e) {
    err(e.name === 'OperationError' ? 'Das Passwort stimmt nicht.' : 'Das Tagebuch ließ sich nicht öffnen: ' + e.message);
    $('gateBtn').disabled = false; $('pw').select();
    return;
  }
  $('pw').value = $('pw2').value = '';
  try { await enter(); } catch (e) { console.error(e); err('Die Einträge ließen sich nicht lesen: ' + e.message); }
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
function confirmBox(title, text, ok, withPw = false) {
  $('askTitle').textContent = title; $('askText').textContent = text; $('askOk').textContent = ok;
  $('askPwRow').hidden = !withPw; $('askPw').value = '';
  const d = $('ask'); d.returnValue = ''; d.showModal();
  return new Promise(r => d.addEventListener('close', () => { const pw = $('askPw').value; $('askPw').value = ''; r(d.returnValue === 'ok' && (withPw ? pw : true)); }, { once: true }));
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
  try { await chain; download(await store.exportBackup(), `tagebuch-${stamp()}.tagebuch`); msg('Sicherung erstellt. Zum Öffnen brauchst du dein jetziges Passwort.'); }
  catch (e) { console.error(e); msg('Die Sicherung ließ sich nicht erstellen.'); }
};
$('impBtn').onclick = () => $('impFile').click();
$('impFile').onchange = async () => {
  const f = $('impFile').files[0]; $('impFile').value = '';
  if (!f) return;
  const pw = await confirmBox('Sicherung einspielen', 'Fehlende Einträge werden ergänzt, vorhandene bleiben unverändert.', 'Einspielen', true);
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
  if ($('new1').value !== $('new2').value) return msg('Die neuen Passwörter sind verschieden.');
  try { await store.changePassword($('old').value, $('new1').value); ev.target.reset(); msg('Passwort geändert. Alte Sicherungen brauchen weiterhin das alte Passwort.'); }
  catch (e) { msg(e.name === 'OperationError' ? 'Das jetzige Passwort stimmt nicht.' : 'Das Passwort ließ sich nicht ändern.'); }
};

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.error);
start();
