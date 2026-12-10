// Oído — «Importar canciones (JSON)»: the main way to add songs. Files transcribed by an external AI (or written by hand)
// are validated by the server with the same code the app runs, compared with the library (identical, new version or
// another arrangement), previewed and heard before anything is written, and installed in one undoable step.
import { parseSongText, auditSong } from './song-audit.js';
import { pieceSVG, compilePiece, unfoldPiece, hasForm } from './score.js';
import { songPiece } from './songs.js';
import { pieceQuestionScript } from './piece-session.js';

const API = '/api/song-library/';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const stem = (name) => String(name).replace(/\.[^.]+$/, '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  .replace(/(?:^|[-_ ])(?:oido|informe|report|transcripcion|original|partitura)(?=$|[-_ ])/g, ' ').replace(/[^a-z0-9]+/g, '');
const isJson = (f) => /\.json$/i.test(f.name), isPdf = (f) => /\.pdf$/i.test(f.name), isReport = (f) => /\.(md|txt|html)$/i.test(f.name);
const RELATION = { identical: 'Ya está en la biblioteca, idéntica', version: 'Otra versión de', arrangement: 'Mismo título, otro arreglo:' };

export function bindSongImport({ sound, installed, practice }) {
  const dialog = document.querySelector('#song-import');
  const $ = (name) => dialog.querySelector(`[data-song-import-${name}]`);
  let items = [], seq = 0, audio = 0, playing = null, busy = false, lastUndo = null;
  const say = (text) => { $('message').textContent = text; };
  const act = (fn) => (event) => Promise.resolve().then(() => fn(event)).catch((e) => say(e.message));

  async function api(op, body) {
    const res = await fetch(API + op, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
    return data;
  }
  async function upload(file, kind) {
    const res = await fetch(`${API}upload?kind=${kind}&name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
    return data.token;
  }

  /** Add files (JSON songs, and PDFs or reports that go with them) and check the new songs with the server. */
  async function add(files, pasted) {
    const list = [...files];
    const fresh = [];
    for (const f of list.filter(isJson)) {
      const text = await f.text();
      fresh.push({ key: ++seq, name: f.name, text });
    }
    if (pasted?.trim()) fresh.push({ key: ++seq, name: `Texto pegado ${seq}.json`, text: pasted });
    for (const item of fresh) {
      const twin = items.find((x) => x.text.trim() === item.text.trim());
      if (twin) item.twin = twin.name;
    }
    items.push(...fresh);
    const loose = list.filter((f) => isPdf(f) || isReport(f));
    if (!fresh.length && !loose.length) { say('Elige archivos .json (y, si quieres, el PDF original o el informe de la IA).'); return; }
    if (fresh.length) {
      say(`Comprobando ${fresh.length === 1 ? 'el archivo' : `${fresh.length} archivos`}…`);
      render();
      const { files: checked } = await api('check', { files: fresh.map(({ name, text }) => ({ name, text })) });
      fresh.forEach((item, i) => {
        item.check = checked[i];
        const p = item.check.proposal;
        item.choice = item.twin ? 'skip' : !p ? 'skip' : p.action === 'update' ? `update:${p.target}` : p.action;
      });
    }
    await pair(loose, fresh.length ? fresh : items);
    say('');
    render();
  }
  /** An original PDF or an AI report dropped with the songs goes to the song with the same name (or the only one). */
  async function pair(loose, candidates) {
    const ok = candidates.filter((x) => x.check?.ok);
    for (const f of loose) {
      const s = stem(f.name);
      const target = ok.find((x) => s && (stem(x.name).startsWith(s) || s.startsWith(stem(x.name)) || stem(x.check.summary.title ?? '') === s))
        ?? (ok.length === 1 ? ok[0] : null);
      if (!target) { say(`No sé a qué canción pertenece «${f.name}»: adjúntalo en su tarjeta.`); continue; }
      await attachFile(target, f, isPdf(f) && !/informe|report/i.test(f.name) ? 'pdf' : 'report');
    }
  }
  async function attachFile(item, file, kind) {
    item.assets ??= {};
    item.uploading = kind;
    render();
    try {
      const token = await upload(file, kind);
      if (kind === 'pdf') Object.assign(item.assets, { pdf: token, pdfName: file.name });
      else Object.assign(item.assets, { report: token, reportName: file.name });
    } finally { item.uploading = null; render(); }
  }

  const ready = () => items.filter((x) => x.check?.ok && x.choice && x.choice !== 'skip');
  function actionOptions(item) {
    const c = item.check, opts = [];
    for (const m of c.matches ?? []) {
      if (m.relation === 'identical') continue;
      opts.push([`update:${m.file}`, `Sustituir «${m.title}» (${m.file}) · conserva su progreso`]);
    }
    const identical = c.matches?.some((m) => m.relation === 'identical');
    opts.unshift(['new', identical || c.matches?.length ? 'Añadir como canción aparte' : 'Añadir a la biblioteca']);
    opts.push(['skip', 'No importar']);
    return opts;
  }
  function card(item) {
    const c = item.check;
    if (!c) return `<li class="song-import-item" data-state="checking"><div class="song-import-head"><span class="badge">Comprobando…</span><b>${esc(item.name)}</b></div></li>`;
    if (!c.ok) {
      const where = [c.error.bar !== undefined && `compás ${c.error.bar}`, c.error.field && `campo «${c.error.field}»`,
        c.error.line && `línea ${c.error.line}, columna ${c.error.column}`].filter(Boolean).join(' · ');
      return `<li class="song-import-item" data-state="error"><div class="song-import-head"><span class="badge bad">No válida</span><b>${esc(item.name)}</b>
        <button type="button" class="link" data-remove="${item.key}">Quitar</button></div>
        <p class="song-import-error" role="alert">${esc(c.error.message)}${where ? `<br><small>Ubicación: ${esc(where)}</small>` : ''}</p>
        ${warnings(c.warnings)}
        <p class="small muted">Corrige el archivo (o pide a la IA que lo corrija citando este mensaje) y vuelve a soltarlo aquí.</p></li>`;
    }
    const s = c.summary;
    const relation = item.twin ? `Repetida en este lote (igual que «${esc(item.twin)}»).`
      : (c.matches ?? []).map((m) => `${RELATION[m.relation]} «${esc(m.title)}»${m.arranger ? ` (arr. ${esc(m.arranger)})` : ''} · ${esc(m.file)}`).join('<br>');
    const credit = [s.composer, s.arranger && `arr. ${s.arranger}`].filter(Boolean).join(' · ');
    const choice = item.choice ?? 'new';
    const compat = choice.startsWith('update:') && c.compatibility?.notes?.length ? `<ul class="small">${c.compatibility.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
    const state = choice === 'skip' ? 'skip' : 'ok';
    const assets = item.assets ?? {};
    return `<li class="song-import-item" data-state="${state}" data-key="${item.key}">
      <div class="song-import-head"><span class="badge ${state === 'ok' ? 'ok' : ''}">${state === 'ok' ? (choice.startsWith('update:') ? 'Actualización' : 'Lista') : 'Se omite'}</span>
        <b>${esc(s.title)}</b>${credit ? `<span class="muted">${esc(credit)}</span>` : ''}
        <span class="small muted">${esc(item.name)}</span>
        <button type="button" class="link" data-remove="${item.key}">Quitar</button></div>
      <p class="small">${esc(`${s.key} · ${s.time} · ♩ = ${s.bpm} · ${s.bars} compases${s.playedBars !== s.bars ? ` (${s.playedBars} al tocar las repeticiones)` : ''} · ${s.attacks} ataques · ${s.hands.join(' y ')} · ~${String(s.minutes).replace('.', ',')} min · formato ${s.format}`)}</p>
      ${c.features.length ? `<ul class="chips song-import-chips">${c.features.map((f) => `<li class="chip">${esc(f)}</li>`).join('')}</ul>` : ''}
      ${warnings(c.warnings)}
      ${relation ? `<p class="small song-import-relation">${relation}</p>` : ''}
      <div class="song-import-row">
        <label>Qué hacer <select data-choice="${item.key}">${actionOptions(item).map(([v, t]) => `<option value="${esc(v)}" ${v === choice ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
        <button type="button" data-preview="${item.key}" aria-expanded="${!!item.open}">${item.open ? 'Ocultar partitura' : 'Ver partitura'}</button>
        <button type="button" data-play="${item.key}">${playing === item.key ? '■ Parar' : '▶ Escuchar'}</button>
      </div>${compat}
      <details class="song-import-assets"${assets.pdf || assets.report ? ' open' : ''}><summary>PDF original e informe de la IA (opcional)${assets.pdf || assets.report ? ' · adjuntos' : ''}</summary>
        <div class="song-import-row">
          <label>PDF original <input type="file" accept=".pdf" data-asset="pdf" data-for="${item.key}"></label>
          <label>Páginas <input data-pages="${item.key}" value="${esc(assets.pages ?? '')}" placeholder="Ej.: 3-5" inputmode="numeric" size="8"></label>
          <label>Informe de transcripción <input type="file" accept=".md,.txt,.html,.pdf,.json" data-asset="report" data-for="${item.key}"></label>
        </div>
        <p class="small muted">${item.uploading ? 'Subiendo…' : [assets.pdfName && `PDF: ${esc(assets.pdfName)}`, assets.reportName && `Informe: ${esc(assets.reportName)}`].filter(Boolean).join(' · ') || 'Se guardan junto a la canción para consultarlos al practicar. No se reconoce nada: el PDF es solo de referencia.'}</p>
      </details>
      ${item.open ? `<div class="notation song-import-preview" data-svg="${item.key}">${preview(item)}</div>` : ''}
    </li>`;
  }
  function warnings(list = []) {
    if (!list.length) return '';
    const row = (w) => `<li data-level="${w.level}">${w.level === 'info' ? 'ℹ' : '⚠'} ${w.bar !== undefined ? `Compás ${w.bar}: ` : ''}${esc(w.message)}</li>`;
    const main = list.filter((w) => w.level !== 'info'), info = list.filter((w) => w.level === 'info');
    return `${main.length ? `<ul class="song-import-warnings">${main.map(row).join('')}</ul>` : ''}${info.length
      ? `<details class="small"><summary>${info.length} ${info.length === 1 ? 'observación' : 'observaciones'} para revisar</summary><ul class="song-import-warnings">${info.map(row).join('')}</ul></details>` : ''}`;
  }
  function compiled(item, unfold) {
    item.cache ??= {};
    if (!item.cache.c) {
      const p = parseSongText(item.text), r = auditSong(p.raw);
      if (!r.ok) throw new Error(r.error.message);
      item.cache.song = r.song; item.cache.c = r.compiled;
    }
    if (unfold && hasForm(item.cache.c)) return (item.cache.x ??= compilePiece(unfoldPiece(songPiece(item.cache.song), item.cache.c)));
    return item.cache.c;
  }
  function preview(item) {
    try {
      const c = compiled(item);
      return pieceSVG(c, { width: 940, maxBars: 4, title: item.check.summary.title });
    } catch (e) { return `<p class="song-import-error">${esc(e.message)}</p>`; }
  }

  async function play(item) {
    const token = ++audio;
    if (playing === item.key) { playing = null; await sound.stop(); render(); return; }
    if (playing !== null) await sound.stop();
    const c = compiled(item, true);
    const { events } = pieceQuestionScript({ compiled: c, bpm: c.tempo.bpm, song: true, mode: 'tempo' }, { model: true });
    playing = item.key;
    render();
    const result = await sound.play(events);
    if (token !== audio) return;
    if (result.cancelled) { playing = null; render(); throw new Error('El motor de sonido está ocupado.'); }
    say(`Escuchando «${item.check.summary.title}»${hasForm(compiled(item)) ? ' con sus repeticiones' : ''} (♩ = ${c.tempo.bpm}).`);
    setTimeout(() => { if (token === audio) { playing = null; say(''); render(); } }, result.endsIn * 1000);
  }
  const stopAudio = () => { if (playing !== null) { playing = null; ++audio; void sound.stop(); } };

  function render() {
    const list = $('list');
    $('intro').hidden = items.length > 0;
    list.innerHTML = items.map(card).join('');
    const n = ready().length, bad = items.filter((x) => x.check && !x.check.ok).length;
    const skipped = items.filter((x) => x.check?.ok && x.choice === 'skip').length;
    $('count').textContent = items.length ? [`${n} para importar`, bad && `${bad} con errores`, skipped && `${skipped} omitidas`].filter(Boolean).join(' · ') : '';
    $('install').disabled = busy || !n || items.some((x) => x.uploading);
    $('install').textContent = n > 1 ? `Importar ${n} canciones` : 'Importar canción';
    $('footer').hidden = !items.length;
  }

  async function install() {
    stopAudio();
    const chosen = ready();
    busy = true; render();
    say(`Importando ${chosen.length === 1 ? '1 canción' : `${chosen.length} canciones`}…`);
    try {
      const payload = chosen.map((x) => {
        const [action, target] = x.choice.split(/:(.*)/s);
        const assets = x.assets && (x.assets.pdf || x.assets.report || x.assets.pages) ? x.assets : undefined;
        return { name: x.name, text: x.text, action, ...(target ? { target } : {}), ...(assets ? { assets } : {}) };
      });
      const done = await api('install', { items: payload });
      lastUndo = done.undo;
      const songs = await installed();
      showResults(done, chosen, songs);
    } finally { busy = false; }
  }
  function showResults(done, chosen, songs) {
    const ok = done.results.filter((r) => r.ok);
    const rows = done.results.map((r, i) => {
      const song = r.ok ? songs.find((s) => s.file === r.file) : null;
      return `<li data-state="${r.ok ? 'ok' : 'error'}">${r.ok ? '✔' : '✖'} <b>${esc(chosen[i].check.summary.title)}</b> · ${r.ok ? (r.action === 'update' ? 'actualizada (se conserva el progreso)' : 'añadida') : esc(r.error)}
        ${(r.notes ?? []).map((n) => `<br><small>${esc(n)}</small>`).join('')}
        ${song ? ` <button type="button" class="primary" data-practice="${song.id}">Practicar</button>` : ''}</li>`;
    }).join('');
    items = [];
    $('intro').hidden = true;
    $('footer').hidden = true;
    $('list').innerHTML = `<li class="song-import-done"><h3>${ok.length ? `${ok.length === 1 ? 'Canción importada' : `${ok.length} canciones importadas`}` : 'No se ha importado nada'}</h3>
      <ul>${rows}</ul>
      <p class="small muted">Recuerda: que un archivo sea válido no garantiza que sea fiel a la partitura. Escúchala y compárala con el original antes de memorizarla.</p>
      <div class="song-import-row">${lastUndo ? '<button type="button" data-undo>Deshacer esta importación</button>' : ''}<button type="button" data-more>Importar más</button></div></li>`;
    say(ok.length ? 'Listo: ya están en la biblioteca, sin reiniciar Oído.' : '');
  }

  dialog.addEventListener('click', act(async (event) => {
    const t = event.target.closest('button');
    if (!t) return;
    const item = (attr) => items.find((x) => String(x.key) === t.dataset[attr]);
    if (t.dataset.remove) { if (playing === Number(t.dataset.remove)) stopAudio(); items = items.filter((x) => String(x.key) !== t.dataset.remove); render(); }
    else if (t.dataset.preview) { const x = item('preview'); x.open = !x.open; render(); }
    else if (t.dataset.play) await play(item('play'));
    else if (t.hasAttribute('data-undo')) {
      const r = await api('undo', { id: lastUndo.id });
      lastUndo = null;
      await installed();
      $('list').innerHTML = `<li class="song-import-done"><h3>Importación deshecha</h3><ul>${r.report.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        <p class="small muted">Lo retirado se guarda en <code>data/${esc(r.keptIn)}</code>.</p><div class="song-import-row"><button type="button" data-more>Importar más</button></div></li>`;
      say('');
    } else if (t.hasAttribute('data-more')) { items = []; render(); $('pick').focus(); }
    else if (t.dataset.practice) { dialog.close(); practice(Number(t.dataset.practice)); }
  }));
  dialog.addEventListener('change', act(async (event) => {
    const t = event.target;
    if (t.dataset.choice) { items.find((x) => String(x.key) === t.dataset.choice).choice = t.value; render(); }
    else if (t.dataset.asset && t.files?.[0]) await attachFile(items.find((x) => String(x.key) === t.dataset.for), t.files[0], t.dataset.asset);
    else if (t.matches('[data-song-import-files]')) { await add(t.files); t.value = ''; }
  }));
  dialog.addEventListener('input', (event) => {
    const t = event.target;
    if (!t.dataset.pages) return;
    const x = items.find((i) => String(i.key) === t.dataset.pages);
    (x.assets ??= {}).pages = t.value.trim();
    t.setCustomValidity(!t.value.trim() || /^\d{1,4}(-\d{1,4})?(,\s*\d{1,4}(-\d{1,4})?)*$/.test(t.value.trim()) ? '' : 'Usa por ejemplo 3 o 20-22');
    $('install').disabled = busy || !ready().length || !!dialog.querySelector('[data-pages]:invalid');
  });
  $('paste-add').onclick = act(async () => { const text = $('paste').value; if (!text.trim()) return; $('paste').value = ''; $('paste-box').open = false; await add([], text); });
  $('pick').onclick = () => $('files').click();
  $('install').onclick = act(install);
  $('close').onclick = () => dialog.close();
  $('omr').onclick = () => { dialog.close(); document.querySelector('[data-score-import]')?.click(); };
  dialog.addEventListener('close', () => { stopAudio(); say(''); });
  const zone = $('drop');
  for (const type of ['dragenter', 'dragover']) zone.addEventListener(type, (e) => { e.preventDefault(); zone.classList.add('over'); });
  for (const type of ['dragleave', 'drop']) zone.addEventListener(type, () => zone.classList.remove('over'));
  dialog.addEventListener('dragover', (e) => e.preventDefault());
  dialog.addEventListener('drop', act(async (e) => { e.preventDefault(); zone.classList.remove('over'); await add(e.dataTransfer.files); }));

  /** Open the dialog, optionally with files already chosen (dropped on the home screen). */
  async function open(files) {
    if (!dialog.open) {
      if (!items.length) { $('list').innerHTML = ''; say(''); }
      render();
      dialog.showModal();
    }
    if (files?.length) await add(files);
  }
  document.addEventListener('click', act(async (event) => { if (event.target.closest('[data-song-import]') && !dialog.open) await open(); }));
  // JSON files dropped anywhere on the home screen open the import with them.
  document.addEventListener('dragover', (e) => { if (!dialog.open && document.querySelector('#home.active') && [...(e.dataTransfer?.items ?? [])].some((i) => i.kind === 'file')) e.preventDefault(); });
  document.addEventListener('drop', act(async (e) => {
    if (dialog.open || !document.querySelector('#home.active')) return;
    const files = [...(e.dataTransfer?.files ?? [])];
    if (!files.some(isJson)) return;
    e.preventDefault();
    await open(files);
  }));
  return { open };
}
