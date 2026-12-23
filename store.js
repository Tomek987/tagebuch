// Verschlüsselung (AES-GCM) und Speicherung (IndexedDB).
// Ein zufälliger Datenschlüssel verschlüsselt alles; er selbst ist mit dem Code verpackt.
const enc = new TextEncoder(), dec = new TextDecoder();
const ITER = 600000;
const b64 = u => { let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

const wrapKey = async (pw, salt, iter) => crypto.subtle.deriveKey(
  { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter },
  await crypto.subtle.importKey('raw', enc.encode(pw.normalize('NFC')), 'PBKDF2', false, ['deriveKey']),
  { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
const importKey = raw => crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);

async function seal(key, bytes, label) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(label) }, key, bytes);
  const out = new Uint8Array(12 + ct.byteLength);
  out.set(iv); out.set(new Uint8Array(ct), 12);
  return out;
}
const unseal = async (key, box, label) => new Uint8Array(await crypto.subtle.decrypt(
  { name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: enc.encode(label) }, key, box.subarray(12)));

async function makeVault(pw, raw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return { iter: ITER, salt, key: await seal(await wrapKey(pw, salt, ITER), raw, 'vault') };
}
const openVault = async (v, pw) => unseal(await wrapKey(pw, v.salt, v.iter), v.key, 'vault'); // wirft bei falschem Passwort

let db, key;
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
function write(stores, fn) {
  return new Promise((ok, no) => {
    const t = db.transaction(stores, 'readwrite');
    t.oncomplete = () => ok(); t.onerror = t.onabort = () => no(t.error);
    fn(...stores.map(s => t.objectStore(s)));
  });
}
const read = store => db.transaction(store).objectStore(store);
const audioRange = id => IDBKeyRange.bound([id, 0], [id, Infinity]);

export async function open() {
  const r = indexedDB.open('tagebuch', 1);
  r.onupgradeneeded = () => ['meta', 'entries', 'audio'].forEach(s => r.result.createObjectStore(s));
  db = await req(r);
  const v = await req(read('meta').get('vault'));
  return v ? v.kind || 'password' : ''; // 'pin', 'password' (alte Version) oder leer
}
export async function create(pw) {
  const raw = crypto.getRandomValues(new Uint8Array(32));
  const v = { ...await makeVault(pw, raw), kind: 'pin' };
  await write(['meta'], m => m.add(v, 'vault'));
  key = await importKey(raw);
}
export async function unlock(pw) {
  key = await importKey(await openVault(await req(read('meta').get('vault')), pw));
}
export async function changeCode(old, neu) {
  const raw = await openVault(await req(read('meta').get('vault')), old);
  const v = { ...await makeVault(neu, raw), kind: 'pin' };
  await write(['meta'], m => m.put(v, 'vault'));
}

export async function loadEntries() {
  const [ids, boxes] = await Promise.all([req(read('entries').getAllKeys()), req(read('entries').getAll())]);
  return Promise.all(ids.map(async (id, i) => JSON.parse(dec.decode(await unseal(key, boxes[i], 'e' + id)))));
}
export async function putEntry(e) {
  const box = await seal(key, enc.encode(JSON.stringify(e)), 'e' + e.id);
  await write(['entries'], s => s.put(box, e.id));
}
export const removeEntry = id => write(['entries', 'audio'], (e, a) => { e.delete(id); a.delete(audioRange(id)); });
export async function putAudio(id, n, bytes) {
  const box = await seal(key, bytes, `a${id}/${n}`);
  await write(['audio'], s => s.put(box, [id, n]));
}
export async function getAudio(id, mime) {
  const [keys, boxes] = await Promise.all([req(read('audio').getAllKeys(audioRange(id))), req(read('audio').getAll(audioRange(id)))]);
  if (!keys.length) return null;
  return new Blob(await Promise.all(boxes.map((b, i) => unseal(key, b, `a${id}/${keys[i][1]}`))), { type: mime });
}

// Sicherung: eine Zeile JSON je Datensatz, neu verschlüsselt mit eigenem Schlüssel und eigenem Passwort.
export async function exportBackup(pw) {
  const raw = crypto.getRandomValues(new Uint8Array(32)), v = await makeVault(pw, raw), out = await importKey(raw);
  const move = async (box, label) => b64(await seal(out, await unseal(key, box, label), label));
  const parts = [JSON.stringify({ tagebuch: 1, iter: v.iter, salt: b64(v.salt), key: b64(v.key) }) + '\n'];
  const ids = await req(read('entries').getAllKeys());
  for (const id of ids) {
    const box = await req(read('entries').get(id));
    if (!box) continue;
    parts.push(JSON.stringify({ e: id, d: await move(box, 'e' + id) }) + '\n');
    for (const k of await req(read('audio').getAllKeys(audioRange(id))))
      parts.push(new Blob([JSON.stringify({ a: id, n: k[1], d: await move(await req(read('audio').get(k)), `a${id}/${k[1]}`) }) + '\n']));
  }
  return new Blob(parts, { type: 'application/octet-stream' });
}
export async function importBackup(file, pw) {
  const lines = (await file.text()).split('\n').filter(Boolean);
  let head; try { head = JSON.parse(lines[0]); } catch { }
  if (head?.tagebuch !== 1) throw new Error('Diese Datei ist keine Tagebuch-Sicherung.');
  let other;
  try { other = await importKey(await openVault({ iter: head.iter, salt: unb64(head.salt), key: unb64(head.key) }, pw)); }
  catch { throw new Error('Das Passwort passt nicht zu dieser Sicherung.'); }
  const have = new Set(await req(read('entries').getAllKeys()));
  // Tonspuren zuerst, Eintrag zuletzt: ein Abbruch hinterlässt keinen halben Eintrag.
  const found = [];
  for (const l of lines.slice(1)) {
    const r = JSON.parse(l);
    if (r.e && !have.has(r.e)) found.push(JSON.parse(dec.decode(await unseal(other, unb64(r.d), 'e' + r.e))));
    else if (r.a && !have.has(r.a)) await putAudio(r.a, r.n, await unseal(other, unb64(r.d), `a${r.a}/${r.n}`));
  }
  for (const e of found) await putEntry(e);
  return found.length;
}
