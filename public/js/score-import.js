import { compilePiece, pieceSVG, KEYS, keyName, DYNAMICS, EXTRA_METERS } from './score.js';
import { pieceQuestionScript, barExtract } from './piece-session.js';
import { songPiece, validateSong } from './songs.js';
import { mountCorrection } from './score-correction.js';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const prefix = '/api/score-import/';
const engineNames = { audiveris: 'Audiveris', copisteria: 'Copisteria', homr: 'HOMR' };
const meterValue = (value) => value.endsWith('/4') ? Number(value.split('/')[0]) : value || null;
const voiceFields = [['rh', 'Mano derecha'], ['rh2', 'Derecha, segunda voz'], ['lh', 'Mano izquierda'], ['lh2', 'Izquierda, segunda voz']];
const figures = { whole: 'redonda', half: 'blanca', quarter: 'negra', eighth: 'corchea', '16th': 'semicorchea', '32nd': 'fusa' };
const importStage = { input: 'Archivo de entrada', preparation: 'Preparación del PDF', recognition: 'Reconocimiento o exportación',
  musicxml: 'Lectura del MusicXML', model: 'Validación en Oído' };
const namedKeys = Object.keys(KEYS).map((key) => `<option value="${key}">${escape(keyName(key))}</option>`).join('');
const keyOptions = '<option value="">Detectar</option>' + namedKeys;
const meterOptions = (min) => [...Array.from({ length: 8 - min }, (_, i) => `${i + min}/4`), ...EXTRA_METERS]
  .map((time) => `<option>${time}</option>`).join('');
const clefOptions = '<option value="treble">Clave de sol</option><option value="bass">Clave de fa</option>';
function warningList(warnings) {
  const groups = new Map();
  for (const { message, measure } of warnings) {
    if (!groups.has(message)) groups.set(message, new Set());
    if (measure != null) groups.get(message).add(measure);
  }
  return [...groups].map(([message, measures]) => `<li>${escape(message)}${measures.size
    ? ` <span class="muted">· Compases:</span> ${[...measures].map((measure) =>
      `<button type="button" data-review-issue="${escape(measure)}" aria-label="Ir al compás ${escape(measure)}">${escape(measure)}</button>`
    ).join(' ')}` : ''}</li>`).join('');
}
async function api(path, method = 'GET', body) {
  const file = body instanceof Blob;
  const response = await fetch(prefix + path, { method, ...(body !== undefined && {
    headers: { 'Content-Type': file ? 'application/octet-stream' : 'application/json' },
    body: file ? body : JSON.stringify(body),
  }) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function pageSelection(text, max) {
  const pages = new Set();
  for (const part of text.trim().split(/[\s,]+/)) {
    if (!part) continue;
    const match = /^([1-9]\d*)(?:-([1-9]\d*))?$/.exec(part);
    const first = Number(match?.[1]), last = Number(match?.[2] ?? match?.[1]);
    if (!match || first > last || last > max || last - first >= 50) throw new Error('Revisa el rango de páginas (hasta 50 por pieza).');
    for (let n = first; n <= last; n++) pages.add(n);
    if (pages.size > 50) throw new Error('Selecciona hasta 50 páginas por pieza.');
  }
  return [...pages];
}

export function bindScoreImport({ sound, midi, installed }) {
  const dialog = document.querySelector('#score-import');
  const $ = (name) => dialog.querySelector(`[data-import-${name}]`);
  const message = (text) => { $('message').textContent = text; };
  let sources = [], jobs = [], selected, page = 1, timer, audio = 0, openingReview = false, stopReviewClock;
  let jobRefresh = Promise.resolve(), refreshPending = 0, loadingManifest = false, initializing = false;
  const syncStart = () => { $('start').disabled = initializing || loadingManifest || !jobs.some((j) => j.status === 'guardada'); };
  let recording = false;
  const active = (row) => ['en cola', 'convirtiendo', 'cancelando'].includes(row.status);
  const reviewable = (row) => ['revisar', 'error'].includes(row.status);
  const status = { guardada: 'Guardada', 'en cola': 'En cola', convirtiendo: 'Convirtiendo', cancelando: 'Cancelando',
    cancelada: 'Cancelada', error: 'Error bloqueante', revisar: 'Pendiente de revisión musical', instalada: 'En la biblioteca' };
  const act = (fn) => (event) => Promise.resolve().then(() => fn(event)).catch((e) => message(e.message));
  const stopAudio = () => { if (recording) { recording = false; ++audio; void sound.stop(); } };
  midi.addEventListener('noteon', ({ detail }) => {
    const target = document.activeElement;
    if (dialog.open && detail.source === 'midi' && dialog.contains(target) &&
        target.matches('[data-figure-midi][aria-pressed="true"]')) {
      target.dispatchEvent(new CustomEvent('correction-midi', { detail: detail.note }));
    }
  });

  function setImage(container, id, number) {
    const img = document.createElement('img');
    img.alt = `Página ${number} del PDF original`;
    img.src = `${prefix}sources/${id}/page?n=${number}`;
    img.addEventListener('error', () => {
      if (container.contains(img)) container.textContent = 'No se pudo mostrar la página. Prueba seleccionándola de nuevo.';
    });
    container.replaceChildren(img);
    return img;
  }
  function showPage() {
    if (!selected?.pages) return;
    page = Math.max(1, Math.min(selected.pages, page || 1));
    $('page').max = selected.pages;
    $('page').value = page;
    $('prev').disabled = page <= 1;
    $('next').disabled = page >= selected.pages;
    setImage($('image'), selected.id, page);
    markPage();
  }
  function markPage() {
    try { $('page-check').checked = pageSelection($('pages').value, selected.pages).includes(page); }
    catch { $('page-check').checked = false; }
  }
  function choose(id) {
    selected = sources.find((item) => item.id === id);
    $('pdf').hidden = !selected?.pages;
    const references = sources.filter((source) => source.pages);
    $('reference-pdf').hidden = !selected || !!selected.pages || !references.length;
    $('reference-source').innerHTML = '<option value="">Sin PDF adjunto</option>' +
      references.map((source) => `<option value="${source.id}">${escape(source.name)}</option>`).join('');
    $('reference-pages').value = '';
    $('reference-pages').disabled = true;
    $('save').disabled = !selected;
    $('pages').value = selected?.pages === 1 ? '1' : '';
    if (selected) $('add').elements.title.value = selected.name.replace(/\.[^.]+$/, '').slice(0, 80);
    page = 1;
    showPage();
  }
  async function refreshSources(preferred = selected?.id) {
    sources = await api('sources');
    $('source').innerHTML = '<option value="">Elige un archivo</option>' + sources.map((s) =>
      `<option value="${s.id}">${escape(s.name)}${s.pages ? ` · ${s.pages} páginas` : ''}</option>`).join('');
    $('source').value = preferred || sources[0]?.id || '';
    choose($('source').value);
  }
  function refreshJobs() {
    refreshPending++;
    const refresh = jobRefresh.then(async () => {
      const next = await api('jobs');
      if (JSON.stringify(jobs) === JSON.stringify(next) && $('progress-text').textContent) return;
      jobs = next;
      const focus = document.activeElement;
      const focused = focus?.closest('[data-job]')?.dataset;
      const finished = jobs.filter((j) => !active(j) && j.status !== 'guardada').length;
      $('progress').max = jobs.length || 1;
      $('progress').value = finished;
      $('progress-text').textContent = jobs.length ? `${finished} de ${jobs.length} procesadas` : 'Todavía no hay piezas.';
      syncStart();
      $('retry-failed').hidden = !jobs.some((j) => j.status === 'error' && !j.compare);
      $('recognize').hidden = !jobs.some((j) => j.pdf && !j.compare && !active(j) && j.status !== 'instalada');
      $('recognize').disabled = $('confirm-restart').disabled = jobs.some(active);
      $('jobs').innerHTML = jobs.map((j) => `<li><div><strong>${escape(j.title)}</strong>
          <span class="small muted">${escape(j.file)}${j.selected.length ? ` · Pág. ${j.selected.join(', ')}` : j.pdf ? ' · PDF completo' : ''}${j.archivedReview ? ' · Revisión anterior conservada' : j.reanalysis ? ' · Nueva revisión' : ''}</span></div>
          ${j.compare ? `<p class="small muted">Comparación · ${engineNames[j.compare.engine]} · ${escape(j.compare.group.slice(0, 6))}
            ${j.compare.recognitionSeconds != null ? ` · ${escape(j.compare.recognitionSeconds)} s de reconocimiento · ${escape(j.compare.warnings)} avisos` : ''}
            · ${escape(j.compare.activeSeconds)} s de revisión activa · ${escape(j.compare.corrections)} guardados con cambios</p>` : ''}
          <div class="import-actions"><span class="small">${status[j.status]}</span>
          ${!j.compare && !active(j) && /\.pdf$/i.test(j.file) ? `<button data-job="${j.id}" data-action="compare">Comparar motores</button>` : ''}
          ${j.status === 'convirtiendo' ? '<progress aria-label="Conversión en curso"></progress>' : ''}
          ${reviewable(j) ? `<button data-job="${j.id}" data-action="review">${j.status === 'error' ? 'Ver error' : 'Revisar'}</button>` : ''}
          ${['en cola', 'convirtiendo'].includes(j.status) ? `<button data-job="${j.id}" data-action="cancel">Cancelar</button>` : ''}
          ${j.status === 'cancelada' ? `<button data-job="${j.id}" data-action="start">Reintentar</button>` : ''}</div></li>`).join('');
      if (focused) $('jobs').querySelector(`[data-job="${focused.job}"][data-action="${focused.action}"]`)?.focus();
    }).finally(() => { refreshPending--; });
    jobRefresh = refresh.catch(() => {});
    return refresh;
  }
  async function loadManifest(name, automatic = false) {
    if (loadingManifest) return;
    loadingManifest = true;
    $('load').disabled = true;
    syncStart();
    try {
      const { added, existing } = await api('manifests/load', 'POST', { name });
      await refreshJobs();
      if (added) message(`${added} ${added === 1 ? 'pieza añadida' : 'piezas añadidas'}. Pulsa «Convertir lote» cuando quieras empezar.`);
      else if (existing && !automatic) message('Las piezas de este lote ya están en la lista. No se han duplicado.');
    } finally {
      loadingManifest = false;
      $('load').disabled = !$('manifest').value;
      syncStart();
    }
  }
  async function refreshManifests() {
    const { names, preferred } = await api('manifests');
    $('manifest').replaceChildren(...(names.length ? names : ['']).map((name) => new Option(name || 'No hay lotes locales', name)));
    if (preferred) $('manifest').value = preferred;
    $('load').disabled = !names.length;
    return preferred;
  }
  function setup() {
    stopReviewClock?.();
    stopAudio();
    $('setup').hidden = false;
    $('review').hidden = true;
    $('review').replaceChildren();
  }
  async function openReview(job) {
    if (openingReview) return;
    openingReview = true;
    try { await renderReview(job); } finally { openingReview = false; }
  }
  async function renderReview(job) {
    const { report, draft, pages, referencePdf, canReuse, savedRepair, savedPartial, pendingFigures } = await api(`jobs/${job.id}/review`);
    const repair = !draft && report.repair;
    if (!dialog.open) return;
    stopReviewClock?.();
    const count = draft ? validateSong(draft).bars : 0;
    const firstBar = draft?.pickup ? 0 : 1;
    const barOptions = Array.from({ length: count }, (_, n) => `<option value="${n}">${firstBar + n}</option>`).join('');
    const exportsList = (exports) => exports?.length > 1 ? `<ul>${exports.map((item) =>
      `<li>${escape(item.file)} · ${item.pages?.length ? `páginas ${item.pages.map(escape).join(', ')}` : 'páginas sin confirmar'}</li>`
    ).join('')}</ul>` : '';
    $('setup').hidden = true;
    const pane = $('review');
    pane.hidden = false;
    pane.innerHTML = `<div class="import-header"><h3>${escape(job.title)}</h3><button type="button" data-review-back>Volver al lote</button></div>
      ${job.compare ? `<p class="small muted">${engineNames[job.compare.engine]} · Comparación experimental. Se mide el tiempo con esta revisión en primer plano; la pausa por inactividad empieza tras 60 s.</p>` : ''}
      <p>${draft ? '<strong>Pendiente de revisión musical.</strong> Comprueba alturas, duraciones, manos y repeticiones. La validación no confirma la fidelidad.' : `<strong>Error bloqueante:</strong> ${escape(report.error || job.error)}`}</p>
      ${!draft && importStage[report.stage] ? `<p class="small muted">Etapa: ${importStage[report.stage]}</p>` : ''}
      ${report.failed_pages?.length ? `<p>Páginas del PDF sin sistemas detectados: ${report.failed_pages.map(escape).join(', ')}.</p>` : ''}
      ${report.contrast_pages?.length ? `<p>Contraste ajustado en las páginas ${report.contrast_pages.map(escape).join(', ')}. La vista del PDF sigue mostrando el original.</p>` : ''}
      ${report.preview_error ? `<p>${escape(report.preview_error)}</p>` : ''}
      ${report.reused_musicxml ? '<p class="small muted">Se reutilizó el MusicXML del intento anterior.</p>' : ''}
      ${!report.strategies?.length ? exportsList(report.exports) : ''}
      ${report.strategies?.length > 1 ? `<details><summary>Comparar ${report.strategies.length} estrategias de reconocimiento</summary>
        <p class="small">Se priorizan los borradores que se pueden revisar y las lecturas que conservan más compases sin perder páginas. La selección no certifica la fidelidad al original.</p>
        <ul>${report.strategies.map((s) => `<li><strong>${escape(({ vector: 'PDF original', contrast: 'Contraste',
          gray: 'Escala de grises', binary: 'Binarización', grouping: 'Agrupación de pentagramas', vector250: 'PDF original' })[s.mode] ?? s.mode)} · ${escape(s.dpi)} ppp${s.mode === report.selected_strategy ? ' · Seleccionada' : ''}</strong>:
          ${s.musicxml ? `${escape(s.structure.bars)} compases, ${escape(s.structure.notes)} notas, ${escape(s.structure.rests)} silencios, ${escape(s.structure.broken)} compases con anomalías estructurales` : s.exports?.length ? 'Solo exportó fragmentos, conservados por separado' : 'No produjo un MusicXML aprovechable'}.
          ${s.failed_pages.length ? ` Páginas sin sistemas: ${s.failed_pages.map(escape).join(', ')}.` : ''}
          ${s.transcription_failed_pages?.length ? ` Fallo al transcribir las páginas ${s.transcription_failed_pages.map(escape).join(', ')}.` : ''}
          ${s.musicxml && s.valid ? ' Borrador válido, falta cotejo.' : s.musicxml ? ' Lectura parcial, no instalable.' : ''}
          ${Number.isFinite(s.elapsed_seconds) ? ` ${escape(s.elapsed_seconds)} s.` : ''}${exportsList(s.exports)}</li>`).join('')}</ul></details>` : exportsList(report.strategies?.[0]?.exports)}
      ${report.warnings?.length ? `<details ${draft ? '' : 'open'}><summary>${report.warnings.length} avisos de reconocimiento o compatibilidad</summary><ul>${warningList(report.warnings)}</ul></details>` : ''}
      <div class="import-grid import-compare">
        <section class="import-pane"><h4>Original</h4>${referencePdf ? `<p class="small muted">${escape(referencePdf.name)} · PDF adjunto para cotejar</p>` : ''}${pages.length ?
          `<div class="import-actions"><label>Página del PDF <select data-review-page>${pages.map((n) => `<option>${n}</option>`).join('')}</select></label>
            <label>Zoom <select data-review-zoom><option value="100">100 %</option><option value="150">150 %</option><option value="200">200 %</option><option value="300">300 %</option></select></label>
            <button type="button" data-review-crop aria-pressed="false">Seleccionar zona</button>
            <button type="button" data-review-header>Ver parte superior</button>
            <button type="button" data-review-full hidden>Ver página completa</button></div>
            <p class="small muted" data-review-crop-status aria-live="polite"></p>
            <div class="import-pdf-scroll" data-review-image></div>
            ${report.source_regions?.length ? `<details><summary>Zonas que Copisteria reinterpretó</summary>
              <p class="small muted">Son cambios respecto al detector, no errores confirmados ni una lista exhaustiva.</p>
              <label>Zona detectada <select aria-label="Zona detectada" data-review-region><option value="">Elige una zona</option>
                ${report.source_regions.map((region, i) => `<option value="${i}">Página ${escape(region.page)} · símbolo ${i + 1}</option>`).join('')}</select></label>
              <button type="button" data-review-region-open>Ampliar zona detectada</button></details>` : ''}` :
          `<p class="small muted">${escape(job.file)} · ${job.pdf ? 'PDF sin vista disponible' : 'MusicXML'}</p><div data-review-original></div>`}</section>
        <section class="import-pane"><h4>Resultado en Oído</h4>${draft ?
          `<div class="import-actions"><label>Desde el compás <select data-review-bar>${barOptions}</select></label>
            <button type="button" data-review-play>Escuchar fragmento</button><button type="button" data-review-stop>Detener</button></div>
            <div class="notation import-score" data-review-score></div>` :
          `<p>La conversión no se puede instalar. ${canReuse ? 'Puedes ajustar la cabecera sin repetir el reconocimiento.' : 'Comprueba el archivo original y las páginas elegidas.'}</p>
          ${report.measures?.length ? `<label>Compás reconocido <select data-review-partial>${report.measures.map((m, i) =>
            `<option value="${i}">${escape(m.source)}${i === report.blocked_measure ? ' · error' :
              i > report.blocked_measure ? ' · no validado' : ''}</option>`).join('')}</select></label>` : ''}
          <div data-review-partial-notes></div>`}</section>
      </div>
      ${draft ? `<form data-review-form>
        <div data-correction></div>
        <details><summary>Corregir título, tempo, notas o silencios</summary>
          <p class="small muted">Corrige el compás seleccionado sin tocar los demás. C4 es do central: C4q es una negra, C4h una blanca, C4e una corchea y rq un silencio de negra. Deja un espacio entre figuras.</p>
          <div class="import-fields">${[['title','Título'], ['composer','Compositor'], ['arranger','Arreglista'], ['bpm','Tempo (BPM)']].map(([key, label]) => `<label>${label}<input name="${key}" value="${escape(draft[key])}" ${key === 'bpm' ? 'type="number" min="30" max="260"' : ''}></label>`).join('')}
            <label>Indicación de tempo inicial <input name="openingTempoText" maxlength="48" value="${escape(draft.openingTempoText)}" placeholder="p. ej. Allegro"></label>
            <label>Armadura inicial <select name="key">${keyOptions}</select></label></div>
          <div class="import-fields">${voiceFields.filter(([key]) => draft[key]).map(([key, label]) =>
            `<label>${label}<textarea data-voice="${key}" rows="2"></textarea></label>`).join('')}</div>
        </details>
        <details data-review-structure>
          <summary>Claves, compases, armaduras y repeticiones</summary>
          <div class="import-actions">
            <label>Compás inicial <select aria-label="Compás inicial" data-initial-meter>${meterOptions(2)}</select></label>
            ${draft.rh ? `<label>Clave inicial derecha <select aria-label="Clave inicial derecha" data-clef="rh">${clefOptions}</select></label>` : ''}
            ${draft.lh ? `<label>Clave inicial izquierda <select aria-label="Clave inicial izquierda" data-clef="lh">${clefOptions}</select></label>` : ''}
          </div>
          <p class="small muted">Un cambio de armadura o de compás se aplica desde el comienzo del compás indicado. Cambiar una clave no cambia las alturas.</p>
          <div data-structure-changes></div>
          ${count > 1 ? '<button type="button" data-change-add>Añadir cambio de armadura o compás</button>' : ''}
          <p class="small muted">Las repeticiones simples no admiten casillas de primera y segunda vez ni saltos.</p>
          <div data-structure-repeats></div>
          <button type="button" data-repeat-add>Añadir repetición simple</button>
        </details>
        <details>
          <summary>Corregir dinámicas</summary>
          <p class="small muted">Las marcas afectan al volumen del modelo, no a la puntuación. La posición se cuenta en negras desde 1; en una anacrusa, usa su posición dentro del compás completo.</p>
          <div data-dynamic-list></div>
          <button type="button" data-dynamic-add>Añadir dinámica</button>
        </details>
        <details>
          <summary>Corregir ligaduras de fraseo</summary>
          <p class="small muted">Elige dos notas de la misma mano y voz. La posición se cuenta en negras desde 1, como en las dinámicas. Estas ligaduras se dibujan, pero no unen la duración de las notas.</p>
          <div data-slur-list></div>
          <button type="button" data-slur-add>Añadir ligadura</button>
        </details>
        <details>
          <summary>Corregir reguladores</summary>
          <p class="small muted">Las posiciones se cuentan en negras desde 1. Puedes terminar en la barra del compás. El modelo solo gradúa la intensidad si hay dinámicas coherentes en ambos extremos.</p>
          <div data-wedge-list></div>
          <button type="button" data-wedge-add>Añadir regulador</button>
        </details>
        <div class="import-actions"><button type="button" data-review-update>Comprobar cambios</button>
          <button type="button" data-review-save>Guardar borrador</button></div>
        <label><input type="checkbox" name="approved" required> He cotejado esta versión y quiero usarla para practicar.</label>
        <button type="submit" class="primary">Añadir a la biblioteca</button>
      </form>${canReuse && !job.compare ? `<details>
        <summary>Volver a interpretar el MusicXML</summary>
        <p class="small muted">Crea otro borrador con el importador actual, sin volver a ejecutar Audiveris. Este borrador y sus correcciones no cambian. Guarda primero cualquier edición abierta que quieras conservar.</p>
        <button type="button" data-review-reanalyze>Crear otra revisión</button>
      </details>` : ''}` : `${repair ? `<form data-review-repair>
        <details><summary>Corregir compás ${escape(repair.label)}</summary>
          <p>El compás debe sumar <strong>${escape(repair.beats)} negras en cada voz</strong>. Las figuras de partida vienen del reconocimiento, no de una lectura verificada. Corrige lo que veas en el original; no añadas un silencio para cuadrar si no está escrito.</p>
          ${repair.overlap ? '<p>Las voces con figuras solapadas se dejan vacías en el editor. Sigue viendo todas las figuras detectadas en el detalle del compás. Reconstruye esas voces cotejando el PDF.</p>' : ''}
          <div data-correction></div>
          <details><summary>Editar voces como texto</summary>
          <p class="small muted">C4 es do central. C4q es una negra, C4h una blanca, C4e una corchea y rq un silencio de negra. Usa espacios entre figuras y corchetes para un acorde: [C4 E4 G4]q. Un punto indica puntillo.</p>
          <div class="import-fields">${Object.entries(savedRepair ?? repair.voices).map(([key, value]) => {
            const [staff, voice] = key.split(':');
            return `<label>${staff === '1' ? 'Mano derecha' : 'Mano izquierda'} · Voz ${escape(voice)}
              <textarea name="${escape(key)}" rows="2" maxlength="2000" required>${escape(value)}</textarea></label>`;
          }).join('')}</div></details>
          <label><input type="checkbox" data-repair-confirm required> He cotejado todas las voces de este compás con el original.</label>
          <button type="submit">Guardar corrección del compás</button>
        </details></form>` : ''}
        ${report.partial_candidate ? `<form data-review-partial-form>
          <details><summary>Confirmar compás parcial ${escape(report.partial_candidate.label)}</summary>
            <p>Todas las voces reconocidas terminan a las ${escape(report.partial_candidate.beats)} negras en vez de ${escape(report.partial_candidate.nominal)}. Confirma solo si el original también tiene un compás parcial; si falta alguna figura, corrige las notas.</p>
            <label><input type="checkbox" data-partial-confirm required> He comprobado que esa es la duración escrita en el original.</label>
            <button type="submit">Guardar compás parcial</button>${savedPartial ? ' · Confirmación guardada' : ''}
          </details></form>` : ''}
        ${Object.keys(job.options.repairs ?? {}).length || Object.keys(job.options.partials ?? {}).length ? '<p class="small">Hay correcciones guardadas para el reconocimiento actual. <button type="button" data-review-discard>Descartar correcciones de compás</button></p>' : ''}
        <form data-review-retry><div class="import-fields">
        <label>Parte de piano ${report.parts?.length > 1 ? `<select name="part" required><option value="">Elige la parte del original</option>
          ${report.parts.map((p) => `<option value="${escape(p.id)}"${p.id === job.options.part ? ' selected' : ''}>${escape(p.id)}${p.name ? ` · ${escape(p.name)}` : ''} · ${escape(p.measures)} ${p.measures === 1 ? 'compás' : 'compases'}</option>`).join('')}</select>` :
          `<input name="part" value="${escape(job.options.part)}" placeholder="P1">`}</label>
        <label>Compás inicial <select name="meter">${$('add').elements.meter.innerHTML}</select></label>
        <label>Armadura inicial <select name="key">${keyOptions}</select></label>
        <label>Anacrusa confirmada (en negras) <input name="pickup" type="number" min=".25" max="6.75" step=".25" value="${escape(job.options.pickup)}"></label>
        <label>Tempo original (negras/min) <input name="tempo" type="number" min="30" max="260" value="${escape(job.options.tempo)}"></label>
        ${report.homr_header_candidates ? `<label><input name="homrHeader" type="checkbox"> He comprobado en el PDF que ${report.homr_header_candidates === 1 ?
          'la cabecera vacía detectada no es un compás' : `las ${escape(report.homr_header_candidates)} cabeceras vacías detectadas no son compases`}</label>` : ''}
        ${!referencePdf && !job.compare && pages.length ? `<label>Reconocimiento de PDF <select name="dpi"><option value="">Automático (volver a leer el PDF)</option>
          ${canReuse ? `<option value="reuse"${savedPartial || savedRepair || report.parts?.length > 1 ? ' selected' : ''}>Reinterpretar la última lectura si sigue vigente</option>` : ''}
          ${canReuse ? '<option value="300">Reconocer de nuevo (300 ppp)</option>' : ''}<option value="250">Reconocer de nuevo (250 ppp)</option><option value="400">Reconocer de nuevo (400 ppp)</option>
          <option value="contrast">Ajustar contraste (${report.failed_pages?.length ? 'solo páginas con fallos' : 'páginas seleccionadas'})</option></select></label>` : ''}
        </div><button type="submit">Reintentar conversión</button></form>`}`;
    const q = (selector) => pane.querySelector(selector);
    if (job.compare) {
      let lastActivity = performance.now(), lastTick = lastActivity, seconds = 0, saving = false;
      const activity = () => { lastActivity = performance.now(); };
      const flush = async () => {
        if (saving || seconds < 1) return;
        const delta = Math.min(15, Math.floor(seconds));
        seconds -= delta;
        saving = true;
        try {
          await api(`jobs/${job.id}/review-time`, 'POST', { attempt: job.folder, seconds: delta });
        } catch (error) {
          if (dialog.open) message(`No se registró el intervalo de revisión: ${error.message}`);
        } finally { saving = false; }
      };
      function tick() {
        const now = performance.now();
        if (!document.hidden && document.hasFocus() && dialog.open) {
          seconds += Math.max(0, Math.min(now, lastActivity + 60000) - Math.max(lastTick, now - 1500)) / 1000;
        }
        lastTick = now;
      }
      const clock = setInterval(() => { tick(); if (seconds >= 10) void flush(); }, 1000);
      pane.addEventListener('pointerdown', activity);
      pane.addEventListener('keydown', activity);
      pane.addEventListener('wheel', activity);
      stopReviewClock = () => {
        clearInterval(clock);
        tick();
        void flush();
        pane.removeEventListener('pointerdown', activity);
        pane.removeEventListener('keydown', activity);
        pane.removeEventListener('wheel', activity);
        stopReviewClock = null;
      };
    }
    q('[data-review-back]').onclick = () => { setup(); message(''); $('start').focus(); };
    q('[data-review-back]').focus();
    const original = q('[data-review-page]');
    if (original) {
      const image = q('[data-review-image]'), zoom = q('[data-review-zoom]');
      const crop = q('[data-review-crop]'), header = q('[data-review-header]'), full = q('[data-review-full]');
      const status = q('[data-review-crop-status]');
      let pageImage, selection, drag;
      function arm(active) {
        crop.setAttribute('aria-pressed', String(active));
        image.classList.toggle('import-crop-selecting', active);
        if (!active) {
          drag = null;
          selection?.remove();
        }
      }
      function update() {
        arm(false);
        full.hidden = true;
        crop.hidden = false;
        zoom.disabled = false;
        status.textContent = '';
        pageImage = setImage(image, referencePdf?.id ?? job.source, original.value);
        pageImage.draggable = false;
        image.scrollTo(0, 0);
      }
      function focus(left, top, width, height) {
        if (!pageImage.naturalWidth || !image.contains(pageImage)) {
          status.textContent = 'Espera a que cargue la página antes de ampliar una zona.';
          return;
        }
        arm(false);
        const view = document.createElement('div');
        view.className = 'import-pdf-crop';
        view.style.aspectRatio = `${pageImage.naturalWidth * width} / ${pageImage.naturalHeight * height}`;
        view.style.setProperty('--crop-image-width', `${100 / width}%`);
        view.style.setProperty('--crop-image-left', `${-left * 100}%`);
        view.style.setProperty('--crop-image-top', `${-top * 100}%`);
        image.replaceChildren(view);
        view.append(pageImage);
        image.scrollTo(0, 0);
        crop.hidden = true;
        full.hidden = false;
        zoom.disabled = true;
        status.textContent = 'Zona ampliada del PDF original. Usa Ver página completa para salir.';
      }
      crop.onclick = () => {
        const active = crop.getAttribute('aria-pressed') !== 'true';
        arm(active);
        status.textContent = active ? 'Arrastra sobre el PDF para delimitar la zona.' : '';
      };
      crop.onkeydown = (event) => {
        if (event.key !== 'Escape' || crop.getAttribute('aria-pressed') !== 'true') return;
        event.preventDefault();
        arm(false);
        status.textContent = '';
      };
      header.onclick = () => focus(0, 0, 1, .35);
      full.onclick = () => { update(); crop.focus(); };
      const showRegion = q('[data-review-region-open]');
      if (showRegion) showRegion.onclick = () => {
        const value = q('[data-review-region]').value;
        const region = value !== '' && report.source_regions[Number(value)];
        if (!region || !pages.includes(region.page)) {
          status.textContent = 'Elige una zona detectada.';
          return;
        }
        if (Number(original.value) !== region.page) {
          original.value = region.page;
          update();
        }
        const img = pageImage;
        if (img.naturalWidth) focus(...region.box);
        else img.addEventListener('load', () => { if (pageImage === img) focus(...region.box); }, { once: true });
      };
      function normalized(event) {
        const { left, top, width, height } = pageImage.getBoundingClientRect();
        const bound = (value) => Math.max(0, Math.min(1, value));
        return [bound((event.clientX - left) / width), bound((event.clientY - top) / height)];
      }
      image.onpointerdown = (event) => {
        if (!image.classList.contains('import-crop-selecting') || event.target !== pageImage || !event.isPrimary || event.button !== 0) return;
        event.preventDefault();
        const point = normalized(event);
        drag = { point, pointer: event.pointerId };
        selection = document.createElement('div');
        selection.className = 'import-crop-outline';
        image.append(selection);
        image.setPointerCapture(event.pointerId);
      };
      const region = (event) => {
        const [x, y] = normalized(event), [sx, sy] = drag.point;
        return [Math.min(x, sx), Math.min(y, sy), Math.abs(x - sx), Math.abs(y - sy)];
      };
      image.onpointermove = (event) => {
        if (drag?.pointer !== event.pointerId) return;
        const [left, top, width, height] = region(event);
        selection.style.left = `${pageImage.offsetLeft + left * pageImage.offsetWidth}px`;
        selection.style.top = `${pageImage.offsetTop + top * pageImage.offsetHeight}px`;
        selection.style.width = `${width * pageImage.offsetWidth}px`;
        selection.style.height = `${height * pageImage.offsetHeight}px`;
      };
      image.onpointerup = (event) => {
        if (drag?.pointer !== event.pointerId) return;
        const bounds = region(event);
        arm(false);
        if (bounds[2] < .05 || bounds[3] < .025) {
          status.textContent = 'La selección es demasiado pequeña. Pulsa Seleccionar zona y vuelve a arrastrar.';
          return;
        }
        focus(...bounds);
        full.focus();
      };
      image.onpointercancel = () => { arm(false); status.textContent = ''; };
      zoom.onchange = () => image.style.setProperty('--import-zoom', `${Number(zoom.value)}%`);
      original.onchange = update;
      if (pages.includes(report.failed_pages?.[0])) original.value = report.failed_pages[0];
      update();
    }
    function showOriginal(index) {
      const target = draft ? q('[data-review-original]') : q('[data-review-partial-notes]');
      if (!target) return;
      const measure = draft ? report.measures?.find((m) => m.oido === firstBar + index) : report.measures?.[index];
      if (!measure?.notes) { target.textContent = 'No hay detalle musical disponible de este compás.'; return; }
      target.innerHTML = `<p>Compás ${escape(measure.source)} del archivo</p><ul class="import-original-notes">${measure.notes.map((n) => {
        const pitch = n.rest ? 'Silencio' : `${n.step ?? '?'}${({ '1': '♯', '-1': '♭', '2': '𝄪', '-2': '𝄫' })[n.alter] ?? ''}${n.octave ?? ''}`;
        return `<li>${escape(pitch)} · ${escape(figures[n.type] ?? n.type ?? 'sin figura explícita')}${n.dots ? ' con puntillo' : ''}${n.ratio ? ` · grupo ${escape(n.ratio.join(':'))}` : ''}${n.grace ? ' · adorno' : ''}${n.chord ? ' · acorde' : ''} · Pent. ${escape(n.staff)}, voz ${escape(n.voice)}</li>`;
      }).join('')}</ul>${measure.notes_truncated ? '<p class="muted small">La lista del compás está abreviada.</p>' : ''}`;
    }
    function followPage(measure) {
      if (original && !referencePdf && pages.includes(measure?.page) && Number(original.value) !== measure.page) {
        original.value = measure.page;
        original.onchange();
      }
    }
    for (const button of pane.querySelectorAll('[data-review-issue]')) {
      const found = (report.measures ?? []).flatMap((measure, index) =>
        String(measure.source) === button.dataset.reviewIssue ? [{ measure, index }] : []);
      const destination = draft ? q('[data-review-bar]') : q('[data-review-partial]');
      const { measure, index } = found[0] ?? {};
      const value = draft ? measure?.oido - firstBar : index;
      if (found.length !== 1 || !destination || ![...destination.options].some((option) => Number(option.value) === value)) {
        button.replaceWith(document.createTextNode(button.dataset.reviewIssue));
        continue;
      }
      button.onclick = () => {
        destination.value = value;
        destination.onchange();
        destination.focus();
      };
    }
    if (!draft) {
      const selected = q('[data-review-partial]');
      if (selected) {
        selected.value = report.blocked_measure ?? Math.max(0, report.measures.length - 1);
        selected.onchange = () => {
          const index = Number(selected.value);
          followPage(report.measures[index]);
          showOriginal(index);
        };
        selected.onchange();
      }
      const meter = q('[data-review-retry]').elements.meter;
      meter.value = Number.isInteger(job.options.meter) ? `${job.options.meter}/4` : job.options.meter ?? '';
      q('[data-review-retry]').elements.key.value = job.options.key ?? '';
      const correction = q('[data-review-repair]');
      let unsavedRepair = false;
      const partialForm = q('[data-review-partial-form]');
      if (partialForm) partialForm.onsubmit = (e) => {
        e.preventDefault();
        return act(async () => {
          if (unsavedRepair) throw new Error('Hay una edición de figuras sin guardar. Vuelve a abrir la revisión si quieres descartarla.');
          await api(`jobs/${job.id}/save-partial`, 'POST', {
            attempt: job.folder, index: report.partial_candidate.index, confirmed: q('[data-partial-confirm]').checked,
          });
          await refreshJobs();
          await renderReview(jobs.find((row) => row.id === job.id));
          message('Compás parcial confirmado. Reintenta para comprobar toda la partitura.');
        })();
      };
      if (correction) {
        const markEdited = () => {
          unsavedRepair = true;
          q('[data-repair-confirm]').checked = false;
        };
        const inputs = [...correction.querySelectorAll('textarea')];
        mountCorrection(q('[data-correction]'), inputs.map((input) => ({
          input, label: input.labels[0].textContent.trim(), hand: input.name.slice(0, 2),
        })), markEdited, message);
        for (const input of inputs) input.addEventListener('input', markEdited);
        correction.onsubmit = (event) => {
          event.preventDefault();
          void act(async () => {
            await api(`jobs/${job.id}/save-repair`, 'POST', { attempt: job.folder, index: repair.index,
              confirmed: q('[data-repair-confirm]').checked, voices: Object.fromEntries(new FormData(correction)) });
            unsavedRepair = false;
            await refreshJobs();
            message('Corrección guardada. Reintenta para comprobar toda la partitura.');
          })();
        };
      }
      const discard = q('[data-review-discard]');
      if (discard) discard.onclick = act(async () => {
        await api(`jobs/${job.id}/discard-repair`, 'POST', { attempt: job.folder });
        await refreshJobs();
        const latest = jobs.find((row) => row.id === job.id);
        await renderReview(latest);
        message('Correcciones de compás descartadas. El archivo original no ha cambiado.');
      });
      q('[data-review-retry]').onsubmit = act(async (event) => {
        if (unsavedRepair) throw new Error('Guarda la corrección del compás antes de reintentar.');
        const form = event.target, values = new FormData(form);
        await api(`jobs/${job.id}/start`, 'POST', { part: values.get('part'), meter: meterValue(values.get('meter')),
          key: values.get('key') || null, pickup: Number(values.get('pickup')) || null,
          tempo: Number(values.get('tempo')) || null, dpi: Number(values.get('dpi')) || null,
          contrast: values.get('dpi') === 'contrast', reuse: values.get('dpi') === 'reuse', homrHeader: values.has('homrHeader') });
        setup();
        await refreshJobs();
      });
      // Prevent submission before the asynchronous handler starts.
      q('[data-review-retry]').addEventListener('submit', (e) => e.preventDefault());
      return;
    }
    const form = q('[data-review-form]');
    const reanalyze = q('[data-review-reanalyze]');
    if (reanalyze) reanalyze.onclick = act(async () => {
      if (reanalyze.disabled) return;
      await saveQueue;
      if (JSON.stringify(changes()) !== savedChanges) throw new Error('Guarda los cambios del borrador antes de crear otra revisión.');
      reanalyze.disabled = true;
      try {
        await api(`jobs/${job.id}/reanalyze`, 'POST', { attempt: job.folder });
        setup();
        await refreshJobs();
        message('Nueva revisión en cola. El borrador anterior no ha cambiado.');
      } finally { reanalyze.disabled = false; }
    });
    form.elements.key.value = draft.key;
    const fields = [...form.querySelectorAll('[data-voice]')];
    const voices = Object.fromEntries(fields.map(({ dataset: { voice } }) => [voice, draft[voice].trim().replace(/\|\s*$/, '').split('|').map((bar) => bar.trim())]));
    const bar = q('[data-review-bar]');
    let current = 0;
    const meter = (value) => value.split('/').map(Number);
    const initialMeter = q('[data-initial-meter]');
    initialMeter.value = draft.time.join('/');
    const clefs = [...form.querySelectorAll('[data-clef]')];
    for (const select of clefs) select.value = draft[`${select.dataset.clef}Clef`] ?? (select.dataset.clef === 'rh' ? 'treble' : 'bass');
    const structureChanges = q('[data-structure-changes]'), structureRepeats = q('[data-structure-repeats]');
    const changeAdd = q('[data-change-add]'), repeatAdd = q('[data-repeat-add]');
    const numberField = (label, name, val, min = firstBar) =>
      `<label>${label} <input type="number" min="${min}" max="${firstBar + count - 1}" value="${val}" aria-label="${label}" data-${name}></label>`;
    function addStructureRow(container, add, label, fields) {
      const row = document.createElement('fieldset');
      row.className = 'import-actions import-mark';
      row.innerHTML = `<legend>${label}</legend>${fields}<button type="button">Quitar ${label.toLowerCase()}</button>`;
      row.querySelector('button').onclick = () => {
        row.remove();
        form.elements.approved.checked = false;
        add?.focus();
      };
      container.append(row);
      return row;
    }
    function addStructureChange(mark) {
      const row = addStructureRow(structureChanges, changeAdd, 'Cambio de armadura o compás',
        `${numberField('Desde el compás', 'change-bar', mark.bar, firstBar + 1)}
        <label>Armadura <select aria-label="Armadura del cambio" data-change-key><option value="">Sin cambio</option>${namedKeys}</select></label>
        <label>Compás <select aria-label="Métrica del cambio" data-change-meter><option value="">Sin cambio</option>${meterOptions(1)}</select></label>`);
      row.querySelector('[data-change-key]').value = mark.key ?? '';
      row.querySelector('[data-change-meter]').value = mark.time?.join('/') ?? '';
      return row;
    }
    function addRepeat(mark) {
      const row = addStructureRow(structureRepeats, repeatAdd, 'Repetición',
        `${numberField('Compás inicial de la repetición', 'repeat-from', mark.from)}
        ${numberField('Compás final de la repetición', 'repeat-to', mark.to)}
        <label>Pasadas <select aria-label="Pasadas" data-repeat-times><option>2</option><option>3</option><option>4</option></select></label>
        <label><input type="checkbox" data-repeat-start> Mostrar barra de apertura</label>`);
      row.querySelector('[data-repeat-times]').value = mark.times;
      row.querySelector('[data-repeat-start]').checked = mark.explicitStart;
      return row;
    }
    for (const mark of draft.changes ?? []) addStructureChange(mark);
    for (const mark of draft.repeats ?? []) addRepeat(mark);
    if (changeAdd) changeAdd.onclick = act(() => {
      if (structureChanges.children.length >= 100) throw new Error('Se admiten hasta 100 cambios de armadura o compás.');
      addStructureChange({ bar: firstBar + Math.max(1, current) }).querySelector('input').focus();
      form.elements.approved.checked = false;
    });
    repeatAdd.onclick = act(() => {
      if (structureRepeats.children.length >= 100) throw new Error('Se admiten hasta 100 tramos de repetición.');
      const from = firstBar + current;
      addRepeat({ from, to: from, times: 2, explicitStart: true }).querySelector('input').focus();
      form.elements.approved.checked = false;
    });
    const dynamicList = q('[data-dynamic-list]');
    function addDynamic(mark) {
      const row = document.createElement('div');
      row.className = 'import-actions import-mark';
      row.innerHTML = `<label>Compás <input data-dynamic-bar type="number" min="${firstBar}" max="${firstBar + count - 1}" value="${escape(mark.bar)}"></label>
        <label>Posición <input data-dynamic-beat type="number" min="1" step="any" value="${escape(mark.beat)}"></label>
        <label>Dinámica <select data-dynamic-kind>${Object.keys(DYNAMICS).map((kind) => `<option>${kind}</option>`).join('')}</select></label>
        <label>Aplicar a <select data-dynamic-hand><option value="">Ambas manos</option><option value="right">Derecha</option><option value="left">Izquierda</option></select></label>
        <button type="button">Quitar</button>`;
      row.querySelector('[data-dynamic-kind]').value = mark.kind;
      row.querySelector('[data-dynamic-hand]').value = mark.hand ?? '';
      row.querySelector('button').onclick = () => { row.remove(); form.elements.approved.checked = false; q('[data-dynamic-add]').focus(); };
      dynamicList.append(row);
      return row;
    }
    for (const mark of draft.dynamics ?? []) addDynamic(mark);
    q('[data-dynamic-add]').onclick = act(() => {
      if (dynamicList.children.length >= 300) throw new Error('Se admiten hasta 300 dinámicas.');
      const beat = !current && draft.pickup ? 1 + draft.time[0] * 4 / draft.time[1] - draft.pickup : 1;
      form.elements.approved.checked = false;
      addDynamic({ bar: current + firstBar, beat, kind: 'mf' }).querySelector('input').focus();
    });
    const slurList = q('[data-slur-list]');
    const pointFields = (kind, mark, end, label) => `<label>Compás ${label} <input type="number" min="${firstBar}" max="${firstBar + count - 1}" data-${kind}-${end}-bar value="${escape(mark[end].bar)}"></label>
      <label>Posición ${label} <input type="number" min="1" step="any" data-${kind}-${end}-beat value="${escape(mark[end].beat)}"></label>`;
    function addSlur(mark) {
      const row = document.createElement('fieldset');
      row.className = 'import-actions import-mark';
      row.innerHTML = `<legend>Ligadura de fraseo</legend>${pointFields('slur', mark, 'start', 'inicial')}${pointFields('slur', mark, 'end', 'final')}
        <label>Mano <select data-slur-hand><option value="right">Derecha</option><option value="left">Izquierda</option></select></label>
        <label>Voz <select data-slur-voice><option>1</option><option>2</option></select></label>
        <label>Arco <select data-slur-side><option value="">Automático</option><option value="above">Arriba</option><option value="below">Abajo</option></select></label>
        <button type="button">Quitar ligadura</button>`;
      for (const field of ['hand', 'voice', 'side']) row.querySelector(`[data-slur-${field}]`).value = mark[field] ?? '';
      row.querySelector('button').onclick = () => { row.remove(); form.elements.approved.checked = false; q('[data-slur-add]').focus(); };
      slurList.append(row);
      return row;
    }
    for (const mark of draft.slurs ?? []) addSlur(mark);
    q('[data-slur-add]').onclick = act(() => {
      if (slurList.children.length >= 1000) throw new Error('Se admiten hasta 1000 ligaduras de fraseo.');
      const compiled = compilePiece(songPiece(validateSong({ ...draft, ...changes(), slurs: [] })));
      for (const staff of compiled.staves) {
        const anchors = staff.events.filter((e) => !e.rest && e.bar >= current).slice(0, 2);
        if (anchors.length !== 2 || anchors[0].bar !== current) continue;
        const point = (e) => ({ bar: e.bar + firstBar, beat: e.inBar + 1 });
        addSlur({ hand: staff.hand, voice: staff.layer ?? 1, start: point(anchors[0]), end: point(anchors[1]) }).querySelector('input').focus();
        form.elements.approved.checked = false;
        return;
      }
      throw new Error('Elige un compás desde el que se puedan enlazar al menos dos notas de la misma voz.');
    });
    const wedgeList = q('[data-wedge-list]');
    function addWedge(mark) {
      const row = document.createElement('fieldset');
      row.className = 'import-actions import-mark';
      row.innerHTML = `<legend>Regulador</legend>${pointFields('wedge', mark, 'start', 'inicial')}${pointFields('wedge', mark, 'end', 'final')}
        <label>Tipo <select data-wedge-kind><option value="crescendo">Crescendo</option><option value="diminuendo">Diminuendo</option></select></label>
        <label>Mano <select data-wedge-hand><option value="">Ambas</option><option value="right">Derecha</option><option value="left">Izquierda</option></select></label>
        <label><input type="checkbox" data-wedge-niente> Desde o hasta el silencio</label>
        <button type="button">Quitar regulador</button>`;
      row.querySelector('[data-wedge-kind]').value = mark.kind;
      row.querySelector('[data-wedge-hand]').value = mark.hand ?? '';
      row.querySelector('[data-wedge-niente]').checked = !!mark.niente;
      row.querySelector('button').onclick = () => { row.remove(); form.elements.approved.checked = false; q('[data-wedge-add]').focus(); };
      wedgeList.append(row);
      return row;
    }
    for (const mark of draft.wedges ?? []) addWedge(mark);
    q('[data-wedge-add]').onclick = act(() => {
      if (wedgeList.children.length >= 500) throw new Error('Se admiten hasta 500 reguladores.');
      const c = compilePiece(songPiece(validateSong({ ...draft, ...changes(), wedges: [] })));
      const bar = current + firstBar, len = c.barLens[current];
      const start = { bar, beat: 1 + (current === 0 && c.pickup ? len - c.pickup : 0) };
      addWedge({ start, end: { bar, beat: len + 1 }, kind: 'crescendo' }).querySelector('input').focus();
      form.elements.approved.checked = false;
    });
    const readBar = () => {
      for (const f of fields) {
        if (f.value.includes('|')) throw new Error('Edita solo el compás seleccionado, sin barras verticales.');
        voices[f.dataset.voice][current] = f.value.trim();
      }
    };
    const showBar = () => { for (const f of fields) f.value = voices[f.dataset.voice][current]; };
    showBar();
    const changes = () => {
      readBar();
      const { approved, ...values } = Object.fromEntries(new FormData(form));
      const fieldNumber = (row, name) => row.querySelector(`[data-${name}]`).valueAsNumber;
      const structure = [...structureChanges.children].map((row) => {
        const key = row.querySelector('[data-change-key]').value;
        const time = row.querySelector('[data-change-meter]').value;
        return { bar: fieldNumber(row, 'change-bar'), ...(key && { key }), ...(time && { time: meter(time) }) };
      }).sort((a, b) => a.bar - b.bar);
      if (new Set(structure.map(({ bar }) => bar)).size !== structure.length) throw new Error('Reúne los cambios de cada compás en una sola fila.');
      const repeats = [...structureRepeats.children].map((row) => ({
        from: fieldNumber(row, 'repeat-from'), to: fieldNumber(row, 'repeat-to'),
        times: Number(row.querySelector('[data-repeat-times]').value),
        explicitStart: row.querySelector('[data-repeat-start]').checked,
      })).sort((a, b) => a.from - b.from);
      const dynamics = [...dynamicList.children].map((row) => {
        const field = (name) => row.querySelector(`[data-dynamic-${name}]`).value;
        return { bar: field('bar') === '' ? null : Number(field('bar')), beat: field('beat') === '' ? 0 : Number(field('beat')),
          kind: field('kind'), ...(field('hand') && { hand: field('hand') }) };
      });
      const span = (row, kind, properties) => {
        const field = (name) => row.querySelector(`[data-${kind}-${name}]`).value;
        const point = (key) => ({ bar: field(`${key}-bar`) === '' ? null : Number(field(`${key}-bar`)), beat: Number(field(`${key}-beat`)) });
        return { start: point('start'), end: point('end'), ...(field('hand') && { hand: field('hand') }), ...properties(field) };
      };
      const slurs = [...slurList.children].map((row) => span(row, 'slur', (get) => ({
        voice: Number(get('voice')), ...(get('side') && { side: get('side') }) })));
      const wedges = [...wedgeList.children].map((row) => span(row, 'wedge', (get) => ({
        kind: get('kind'), ...(row.querySelector('[data-wedge-niente]').checked && { niente: true }) })));
      return { ...values, bpm: Number(values.bpm), time: meter(initialMeter.value), changes: structure, repeats, dynamics, slurs, wedges,
        ...Object.fromEntries(clefs.map((select) => [`${select.dataset.clef}Clef`, select.value])),
        ...Object.fromEntries(Object.entries(voices).map(([key, bars]) => [key, bars.join(' | ')])) };
    };
    let savedChanges = JSON.stringify(changes());
    let figuresPending = Boolean(pendingFigures);
    let saveQueue = Promise.resolve();
    function queueSave(write) {
      const request = saveQueue.then(write);
      saveQueue = request.catch(() => {});
      return request;
    }
    function persistEdits(edits) {
      const content = JSON.stringify(edits);
      return queueSave(async () => {
        if (content !== savedChanges || figuresPending) {
          await api(`jobs/${job.id}/save`, 'POST', { attempt: job.folder, edits });
          savedChanges = content;
          figuresPending = false;
        }
      });
    }
    let editableFragment;
    const editor = mountCorrection(q('[data-correction]'), fields.map((input) => ({
      input, label: voiceFields.find(([key]) => key === input.dataset.voice)[1], hand: input.dataset.voice.slice(0, 2),
    })), () => {
      stopAudio();
      form.elements.approved.checked = false;
      let edits;
      try {
        edits = changes();
      } catch (error) {
        message(error.message);
        return;
      }
      const notify = (text) => {
        if (pane.contains(form) && JSON.stringify(changes()) === JSON.stringify(edits)) message(text);
      };
      try {
        updateScore();
      } catch (error) {
        const pending = { attempt: job.folder, bar: current,
          voices: Object.fromEntries(Object.keys(voices).map((key) => [key, edits[key]])) };
        message(`${error.message} · Guardando las figuras en curso…`);
        void queueSave(async () => {
          await api(`jobs/${job.id}/save-figures`, 'POST', pending);
          figuresPending = true;
        }).then(() => notify(`${error.message} · Figuras en curso guardadas. La partitura muestra la última versión válida.`))
          .catch((failure) => { if (pane.contains(form)) message(`No se guardaron las figuras: ${failure.message}`); });
        return;
      }
      message('Guardando el borrador…');
      void persistEdits(edits).then(() => notify('Borrador guardado automáticamente. Falta el cotejo musical.'))
        .catch((error) => { if (pane.contains(form)) message(`No se guardó el borrador: ${error.message}`); });
    }, message);
    function updateScore() {
      editableFragment = null;
      showOriginal(current);
      followPage(report.measures?.find((m) => m.oido === firstBar + current));
      const song = validateSong({ ...draft, ...changes() });
      const compiled = compilePiece(songPiece(song));
      const cut = barExtract(compiled, current, Math.min(current + 3, compiled.bars - 1), { restartTies: true });
      q('[data-review-score]').innerHTML = pieceSVG(cut, { width: 660, maxBars: 2, editEvents: true });
      editableFragment = cut;
      return cut;
    }
    q('[data-review-score]').onclick = act((event) => {
      const group = event.target.closest('[data-figure-staff]');
      if (!group) return;
      if (!editableFragment) throw new Error('Corrige primero la edición en curso o deshaz el cambio.');
      const staff = Number(group.dataset.figureStaff);
      const events = editableFragment.staves[staff].events;
      const figure = events[Number(group.dataset.figureIndex)];
      if (figure.bar) {
        stopAudio();
        readBar();
        current += figure.bar;
        bar.value = current;
        showBar();
        editor.reset();
        updateScore();
      }
      editor.select(staff, events.filter((entry) => entry.bar === figure.bar && entry.index < figure.index).length);
    });
    bar.onchange = act(() => {
      try { readBar(); } catch (error) { bar.value = current; throw error; }
      stopAudio();
      current = Number(bar.value);
      showBar();
      editor.reset();
      message('');
      updateScore();
    });
    form.oninput = (event) => { if (event.target !== form.elements.approved) form.elements.approved.checked = false; };
    q('[data-review-update]').onclick = act(() => { updateScore(); message('Cambios válidos. Falta el cotejo musical.'); });
    q('[data-review-save]').onclick = act(async () => {
      updateScore();
      await persistEdits(changes());
      message('Borrador guardado. No se ha añadido a la biblioteca.');
    });
    q('[data-review-play]').onclick = act(async () => {
      const sample = updateScore();
      const { events } = pieceQuestionScript({ compiled: sample, bpm: sample.tempo.bpm, song: true, mode: 'tempo' }, { model: true });
      const token = ++audio;
      recording = true;
      const result = await sound.play(events);
      if (token !== audio) return;
      if (result.cancelled) { recording = false; throw new Error('El motor de sonido está ocupado.'); }
      message(sample.repeats?.length ? 'Escuchando hasta cuatro compases escritos, con las repeticiones completas del fragmento.'
        : 'Escuchando hasta cuatro compases.');
      setTimeout(() => { if (token === audio) { recording = false; message(''); } }, result.endsIn * 1000);
    });
    q('[data-review-stop]').onclick = () => { stopAudio(); message(''); };
    form.onsubmit = (event) => {
      event.preventDefault();
      void act(async () => {
        updateScore();
        await saveQueue;
        await api(`jobs/${job.id}/install`, 'POST', { attempt: job.folder, approved: form.elements.approved.checked, edits: changes() });
        setup();
        await refreshJobs();
        await installed(job.id);
        message('Añadida a la biblioteca. Ya puedes practicarla.');
        $('start').focus();
      })();
    };
    if (pendingFigures) {
      current = pendingFigures.bar;
      bar.value = current;
      showBar();
      updateScore();
      for (const key of Object.keys(voices)) voices[key] = pendingFigures.voices[key].split('|').map((value) => value.trim());
      showBar();
      editor.reset();
      editableFragment = null;
      message('Figuras en curso recuperadas. La partitura muestra la última versión válida hasta que termines de corregirlas.');
    } else updateScore();
  }

  document.addEventListener('click', act(async (event) => {
    if (!event.target.closest('[data-score-import]') || dialog.open) return;
    setup();
    message('');
    initializing = true;
    syncStart();
    dialog.showModal();
    clearInterval(timer);
    try {
      await Promise.all([refreshSources(), refreshJobs()]);
      const preferred = await refreshManifests();
      if (dialog.open && preferred) await loadManifest(preferred, true);
    } finally {
      initializing = false;
      syncStart();
      if (dialog.open) {
        clearInterval(timer);
        timer = setInterval(act(() => refreshPending ? undefined : refreshJobs()), 1000);
      }
    }
  }));
  $('manifest').onchange = () => { $('load').disabled = loadingManifest || !$('manifest').value; };
  $('load').onclick = act(() => loadManifest($('manifest').value));
  $('close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    clearInterval(timer);
    setup();
    message('');
    document.querySelector('[data-score-import]')?.focus();
  });
  $('source').onchange = () => choose($('source').value);
  $('prev').onclick = () => { page--; showPage(); };
  $('next').onclick = () => { page++; showPage(); };
  $('page').onchange = () => { page = Number($('page').value); showPage(); };
  $('pages').oninput = markPage;
  $('page-check').onchange = act(() => {
    const pages = new Set(pageSelection($('pages').value, selected.pages));
    if ($('page-check').checked) pages.add(page); else pages.delete(page);
    if (pages.size > 50) { $('page-check').checked = false; throw new Error('Selecciona hasta 50 páginas por pieza.'); }
    $('pages').value = [...pages].sort((a, b) => a - b).join(', ');
  });
  $('files').onchange = act(async () => {
    const files = [...$('files').files];
    $('files').value = '';
    let first;
    const errors = [];
    for (const file of files) {
      message(`Abriendo ${file.name}…`);
      try { const source = await api(`sources?name=${encodeURIComponent(file.name)}`, 'POST', file); first ??= source.id; }
      catch (e) { errors.push(`${file.name}: ${e.message}`); }
    }
    await refreshSources(first);
    message(errors.join(' · '));
  });
  $('reference-source').onchange = () => {
    const pdf = sources.find((source) => source.id === $('reference-source').value);
    $('reference-pages').disabled = !pdf;
    $('reference-pages').value = pdf?.pages === 1 ? '1' : '';
  };
  $('add').onsubmit = (event) => {
    event.preventDefault();
    void act(async () => {
      if (!selected) return;
      const fields = Object.fromEntries(new FormData($('add')));
      const pages = selected.pages ? pageSelection($('pages').value, selected.pages) : [];
      const pdf = !selected.pages && sources.find((source) => source.id === $('reference-source').value);
      const referencePdf = pdf && { id: pdf.id, pages: pageSelection($('reference-pages').value, pdf.pages) };
      await api('jobs', 'POST', { ...fields, source: selected.id, pages, ...(referencePdf && { referencePdf }),
        meter: meterValue(fields.meter), tempo: Number(fields.tempo) || null });
      await refreshJobs();
      message('Pieza guardada. Puedes elegir otras páginas del mismo documento.');
    })();
  };
  $('start').onclick = act(async () => { await api('jobs/batch/start', 'POST', {}); await refreshJobs(); });
  $('retry-failed').onclick = act(async () => { await api('jobs/batch/retry-failed', 'POST', {}); await refreshJobs(); });
  $('recognize').onclick = () => {
    $('restart').hidden = false;
    $('restart').open = true;
    $('confirm-restart').focus();
  };
  $('confirm-restart').onclick = act(async () => {
    $('confirm-restart').disabled = true;
    try {
      await api('jobs/batch/recognize', 'POST', {});
      $('restart').hidden = true;
      message('Reconocimiento desde cero en cola.');
      await refreshJobs();
    } finally { $('confirm-restart').disabled = jobs.some(active); }
  });
  $('jobs').onclick = act(async (event) => {
    const button = event.target.closest('[data-job]');
    if (!button) return;
    const { job: id, action } = button.dataset;
    message('');
    if (action === 'review') await openReview(jobs.find((j) => j.id === id));
    else if (action === 'compare') {
      const engines = await api('engines');
      const missing = Object.keys(engineNames).filter((engine) => !engines[engine]).map((engine) => engineNames[engine]);
      if (missing.length) throw new Error(`No se inició la comparación: faltan motores locales (${missing.join(', ')}).`);
      await api(`jobs/${id}/compare`, 'POST', {});
      await refreshJobs();
      message('Comparación en cola: Audiveris, Copisteria y HOMR se guardarán por separado.');
    }
    else { await api(`jobs/${id}/${action}`, 'POST', {}); await refreshJobs(); }
  });
}
