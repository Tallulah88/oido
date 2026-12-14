import { instanceFetch } from './instance.js';
// Oído — «Importar canciones (JSON)»: the main way to add songs. Files transcribed by an external AI (or written by hand)
// are validated by the server with the same code the app runs, compared with the library (identical, new version or
// another arrangement), previewed and heard before anything is written, and installed in one undoable step.
import { parseSongText, auditSong } from './song-audit.js';
import { pieceSVG, compilePiece, unfoldPiece, hasForm } from './score.js';
import { songPiece } from './songs.js';
import { pieceQuestionScript } from './piece-session.js';

const API = '/api/song-library/';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const isJson = (f) => /\.json$/i.test(f.name);
const utf8 = (text) => new TextEncoder().encode(text).length;
const chosenOption = (item) => item.check?.options?.find((o) => (o.action === 'update' ? `update:${o.target}` : o.action) === item.choice);
const RELATION = { editorial: 'Misma música y autoría con otro título', identical: 'Ya está en la biblioteca, idéntica', version: 'Otra versión de', arrangement: 'Mismo título, otro arreglo:' };

export function bindSongImport({ sound, installed, practice, onPreview }) {
  const dialog = document.querySelector('#song-import');
  const $ = (name) => dialog.querySelector(`[data-song-import-${name}]`);
  let items = [], seq = 0, audio = 0, playing = null, busy = false, lastUndo = null;
  let request = null;
  const say = (text) => { $('message').textContent = text; };
  const act = (fn) => (event) => Promise.resolve().then(() => fn(event)).catch((e) => say(e.message));

  async function api(op, body) {
    const text = JSON.stringify(body);
    if (utf8(text) > 16_000_000) throw new Error('El lote supera 16 MB al enviarlo. Divídelo en grupos más pequeños.');
    const res = await instanceFetch(API + op, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: text },undefined,true);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error ?? `Error ${res.status}`);
    return data;
  }

  async function add(files, pasted) {
    if (busy) return;
    const list = [...files];
    if (list.some((f) => !isJson(f))) {
      say('Solo se importan canciones JSON de Oído. Vuelve a seleccionar únicamente los archivos .json.');
      return;
    }
    const selected = items.length + list.length + (pasted?.trim() ? 1 : 0);
    if (!selected || selected > 60) { say('Elige entre 1 y 60 archivos JSON por lote.'); return; }
    if (list.some((f) => f.size > 524288)) { say('Un archivo supera los 512 KiB. Revisa su tamaño antes de añadirlo.'); return; }
    busy = true; render();
    try {
      const fresh = [];
      for (const f of list) {
        const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await f.arrayBuffer());
        fresh.push({ key: ++seq, name: f.name, text });
      }
      if (pasted?.trim()) fresh.push({ key: ++seq, name: `Texto pegado ${seq}.json`, text: pasted });
      const batch = [...items, ...fresh];
      say('Comprobando partituras…');
      const { files: checked } = await api('check', { files: batch.map(({ name, text }) => ({ name, text })) });
      const seen = new Map();
      batch.forEach((item, i) => {
        const key = item.text.trim();
        item.twin = seen.get(key);
        seen.set(key, item.name);
        const previous = chosenOption(item);
        item.check = checked[i];
        const p = item.check.proposal;
        if (item.choice === 'skip' || (previous && previous.ticket === chosenOption(item)?.ticket)) return;
        item.choice = item.twin || !p || previous ? 'skip' : p.action === 'update' ? `update:${p.target}` : p.action;
      });
      items = batch;
      say('');
    } finally { busy = false; render(); }
  }

  const ready = () => items.filter((x) => x.check?.ok && x.choice && x.choice !== 'skip');
  function actionOptions(item) {
    const c = item.check, opts = [];
    for (const m of c.matches ?? []) {
      if (m.relation === 'identical' || !c.options.some((o) => o.action === 'update' && o.target === m.file)) continue;
      opts.push([`update:${m.file}`, `Sustituir «${m.title}» (${m.file}) · conserva su progreso`]);
    }
    const identical = c.matches?.some((m) => m.relation === 'identical');
    if (c.options.some((o) => o.action === 'new')) opts.unshift(['new', identical || c.matches?.length ? 'Añadir como canción aparte' : 'Añadir a la biblioteca']);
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
    const selected = chosenOption(item);
    const notes = [...(selected?.notes ?? []), ...(selected?.compatibility?.notes ?? [])];
    const compat = notes.length ? `<ul class="small">${notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '';
    const state = choice === 'skip' ? 'skip' : 'ok';
    return `<li class="song-import-item" data-state="${state}" data-key="${item.key}">
      <div class="song-import-head"><span class="badge ${state === 'ok' ? 'ok' : ''}">${state === 'ok' ? (choice.startsWith('update:') ? 'Actualización' : 'Lista') : 'Se omite'}</span>
        <b>${esc(s.title)}</b>${credit ? `<span class="muted">${esc(credit)}</span>` : ''}
        <span class="small muted">${esc(item.name)}</span>
        <button type="button" class="link" data-remove="${item.key}">Quitar</button></div>
      <p class="small">${esc(`${s.key} · ${s.time} · ♩ = ${s.bpm}${s.defaultTempo ? ' (de práctica)' : ''} · ${s.bars} compases${s.playedBars !== s.bars ? ` (${s.playedBars} al tocar las repeticiones)` : ''} · ${s.attacks} ataques · ${s.hands.join(' y ')} · ${s.seconds < 60 ? `${Number(s.seconds.toFixed(1))} s` : `${String(s.minutes).replace('.', ',')} min`} · formato ${s.format}`)}</p>
      ${c.features.length ? `<ul class="chips song-import-chips">${c.features.map((f) => `<li class="chip">${esc(f)}</li>`).join('')}</ul>` : ''}
      ${warnings(c.warnings)}
      ${relation ? `<p class="small song-import-relation">${relation}</p>` : ''}
      <div class="song-import-row">
        <label>Qué hacer <select data-choice="${item.key}">${actionOptions(item).map(([v, t]) => `<option value="${esc(v)}" ${v === choice ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
        <button type="button" data-preview="${item.key}" aria-expanded="${!!item.open}">${item.open ? 'Ocultar partitura' : 'Ver partitura'}</button>
        <button type="button" data-play="${item.key}">${playing === item.key ? '■ Parar' : '▶ Escuchar'}</button>
      </div>${compat}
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
    onPreview?.(item.check.revision);
    say(`Escuchando «${item.check.summary.title}»${hasForm(compiled(item)) ? ' con sus repeticiones' : ''} (♩ = ${c.tempo.bpm}).`);
    setTimeout(() => { if (token === audio) { playing = null; say(''); render(); } }, result.endsIn * 1000);
  }
  const stopAudio = () => { if (playing !== null) { playing = null; ++audio; void sound.stop(); } };

  function selectionProblem() {
    const chosen=ready(), targets=new Set();
    let copies=0;
    for (const item of chosen) {
      const o=chosenOption(item);
      if (!o) return 'Vuelve a revisar la selección.';
      const key=o.target.toUpperCase();
      if (targets.has(key)) return 'Dos versiones sustituyen el mismo archivo. Elige una u opta por añadir una copia.';
      targets.add(key);
      if (o.action==='new') copies++;
    }
    const available=chosen[0]?.check.available;
    return copies>available ? `Quedan ${available} plazas en la biblioteca. Reduce el número de copias.` : '';
  }

  function render() {
    const list = $('list');
    $('intro').hidden = items.length > 0;
    list.innerHTML = items.map(card).join('');
    const n = ready().length, bad = items.filter((x) => x.check && !x.check.ok).length;
    const skipped = items.filter((x) => x.check?.ok && x.choice === 'skip').length;
    $('count').textContent = items.length ? [`${n} para importar`, bad && `${bad} con errores`, skipped && `${skipped} omitidas`].filter(Boolean).join(' · ') : '';
    const conflict=selectionProblem();
    if (conflict) $('count').textContent+=' · '+conflict;
    $('install').disabled = busy || !n || !!conflict;
    for (const control of list.querySelectorAll('button, select')) control.disabled = busy;
    $('install').textContent = n > 1 ? `Importar ${n} canciones` : 'Importar canción';
    $('footer').hidden = !items.length;
  }

  async function install() {

    if (busy) return;
    stopAudio();
    const chosen = ready();
    if (!chosen.length || selectionProblem()) return;
    busy = true; render();
    say('Importando…');
    try {
      const payload = chosen.map((x) => {
        const option = chosenOption(x);
        if (!option) throw new Error('Vuelve a revisar la selección antes de importar.');
        const { action, target, ticket } = option;
        return { name: x.name, text: x.text, action, target, ticket };
      });
      const key = payload.map((x) => x.ticket).join('.');
      if (request?.key !== key) request = { key, id: crypto.randomUUID() };
      const done = await api('install', { items: payload, requestId: request.id });
      request = null;
      lastUndo = done.undo;
      const songs = await installed();
      showResults(done, chosen, songs);
      if ($('history').open) await showHistory();
    } finally { busy = false; if (items.length) render(); }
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


  async function get(op) {
    const response = await instanceFetch(API + op);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error ?? 'No se pudo consultar la biblioteca.');
    return data;
  }

  async function showHistory(page = 0) {
    const box = $('log');
    box.textContent = 'Consultando el historial…';
    const [operations, excluded, moves] = await Promise.all([get('history'), get('excluded?page=' + page),
      get('links').catch(()=>({error:true,links:[]}))]);
    const links=moves.error?'<p>No se pudo comprobar si hay archivos trasladados.</p>':moves.links.length?
      `<h3>Archivos trasladados</h3><p>El contenido coincide byte a byte. Asocia sólo si has cambiado el nombre del archivo y quieres recuperar el historial anterior. La partitura y las tomas se conservan intactas.</p>
        <ul>${moves.links.map(m=>`<li>${esc(m.oldFile)} → ${esc(m.file)} · de n.º ${m.from} a n.º ${m.to}
        <button type="button" data-associate="${esc(m.ticket)}">${m.action==='detach'?'Deshacer asociación':'Recuperar historial'}</button></li>`).join('')}</ul>`:'';
    const rows = operations.history.map((o) => {
      const state = o.protected ? 'Legada con adjuntos. Conserva los originales y revisa las copias del JSON por separado.'
        : o.undone ? 'Deshecha' : o.pending ? 'Quedan cambios sin resolver.' : o.canUndo ? 'Aplicada' : 'Sin aplicar';
      const names = o.files.map((s) => esc(s.file) +
        (['conflict','undo-conflict'].includes(s.state) ? ' (conflicto)' : s.state === 'skipped' ? ' (omitida)' : s.state === 'reverted' ? ' (retirada)' : '')).join(', ');
      return `<li>${esc(new Date(o.at).toLocaleString('es'))} · ${names}<br>${state}
        ${o.canUndo ? `<button type="button" data-reverse="${esc(o.id)}">${o.pending ? 'Reintentar deshacer' : 'Deshacer lote'}</button>` : ''}</li>`;
    });
    box.innerHTML = links+(excluded.total ? `<p>Hay ${excluded.total} archivos fuera del límite de 300. Revisa las copias antes de reorganizarlos.</p>
      <p>${excluded.files.map(esc).join(', ')}</p>
      ${page ? `<button type="button" data-excluded="${page - 1}">Anteriores</button>` : ''}
      ${(page + 1) * 40 < excluded.total ? `<button type="button" data-excluded="${page + 1}">Siguientes</button>` : ''}` : '') +
      (rows.length ? `<ol>${rows.join('')}</ol>` : '<p>Sin importaciones registradas.</p>');
  }
  $('history').addEventListener('toggle', act(async () => {
    if ($('history').open) await showHistory();
  }));

  async function reverse(id, fromHistory) {
    if (busy || !id) return;
    if (fromHistory && !confirm('Se desharán los cambios de este lote que sigan intactos. Se conservará una copia. ¿Continuar?')) return;
    busy = true;
    try {
      const r = await api('undo', { id });
      if (lastUndo?.id === id && !r.retry) lastUndo = null;
      await installed();
      if ($('history').open) await showHistory();
      if (items.length) {
        say(r.report.join(' ') + ' Vuelve a revisar la selección antes de importarla.');
        return;
      }
      $('intro').hidden = true;
      $('list').innerHTML = `<li class="song-import-done"><h3>${r.ok ? 'Importación deshecha' : 'Operación pendiente'}</h3>
        <ul>${r.report.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>
        <p class="small muted">Copias en <code>data/${esc(r.keptIn)}</code>.</p>
        <div class="song-import-row">${r.retry ? `<button type="button" data-reverse="${esc(id)}">Reintentar deshacer</button>` : ''}
        <button type="button" data-more>Importar más</button></div></li>`;
      say('');
    } finally { busy = false; }
  }
  dialog.addEventListener('click', act(async (event) => {
    const t = event.target.closest('button');
    if (!t || busy) return;
    const item = (attr) => items.find((x) => String(x.key) === t.dataset[attr]);
    if (t.dataset.remove) { if (playing === Number(t.dataset.remove)) stopAudio(); items = items.filter((x) => String(x.key) !== t.dataset.remove); render(); }
    else if (t.dataset.preview) {
      const x = item('preview'); x.open = !x.open; render();
      if (x.open && dialog.querySelector(`[data-svg="${x.key}"] svg`)) onPreview?.(x.check.revision);
    }
    else if (t.dataset.play) await play(item('play'));
    else if (t.hasAttribute('data-undo')) await reverse(lastUndo?.id, false);
    else if (t.dataset.associate) {
      if (!confirm(t.closest('li').textContent.trim()+'\n¿Cambiar sólo la asociación en el catálogo? Se conservan las partituras y las tomas.')) return;
      stopAudio(); busy=true; render();
      try {
        const result=await api('links',{ticket:t.dataset.associate});
        await installed();
        await showHistory();
        if (items.length) for (const x of items) x.choice='skip';
        say((result.action==='detach'?'Asociación deshecha.':'Historial asociado.')+
          (items.length?' Vuelve a revisar la selección antes de importar.':''));
      } finally {busy=false;render();}
    }
    else if (t.dataset.reverse) await reverse(t.dataset.reverse, true);
    else if (t.hasAttribute('data-excluded')) await showHistory(Number(t.dataset.excluded));
    else if (t.hasAttribute('data-more')) { items = []; render(); $('pick').focus(); }
    else if (t.dataset.practice) { dialog.close(); practice(Number(t.dataset.practice)); }
  }));
  dialog.addEventListener('change', act(async (event) => {
    const t = event.target;
    if (t.dataset.choice) { items.find((x) => String(x.key) === t.dataset.choice).choice = t.value; render(); }
    else if (t.matches('[data-song-import-files]')) { try { await add(t.files); } finally { t.value = ''; } }
  }));
  $('paste-add').onclick = act(async () => {
    const text = $('paste').value, count = items.length;
    if (!text.trim()) return;
    await add([], text);
    if (items.length > count) { $('paste').value = ''; $('paste-box').open = false; }
  });
  $('pick').onclick = () => $('files').click();
  $('install').onclick = act(install);
  $('close').onclick = () => { if (!busy) dialog.close(); };
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  dialog.addEventListener('close', () => { stopAudio(); $('history').open = false; say(''); });
  const zone = $('drop');
  for (const type of ['dragenter', 'dragover']) zone.addEventListener(type, (e) => { e.preventDefault(); zone.classList.add('over'); });
  for (const type of ['dragleave', 'drop']) zone.addEventListener(type, () => zone.classList.remove('over'));
  dialog.addEventListener('dragover', (e) => e.preventDefault());
  dialog.addEventListener('drop', act(async (e) => { e.preventDefault(); zone.classList.remove('over'); await add(e.dataTransfer.files); }));

  /** Open the dialog, optionally with files already chosen (dropped on the home screen). */
  async function open(files) {
    if (!dialog.open) {
      if (busy) return;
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
    if (!files.length) return;
    e.preventDefault();
    await open(files);
  }));
  return { open };
}
