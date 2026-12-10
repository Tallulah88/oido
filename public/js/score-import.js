import { compilePiece, pieceSVG, KEYS, keyName, DYNAMICS, EXTRA_METERS } from './score.js';
import { pieceQuestionScript, barExtract } from './piece-session.js';
import { songPiece, validateSong } from './songs.js';
import { mountCorrection } from './score-correction.js';

const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const prefix = '/api/score-import/';
const engineNames = { audiveris: 'Audiveris', copisteria: 'Copisteria', homr: 'HOMR' };
const meterValue = (value) => value.endsWith('/4') ? Number(value.split('/')[0]) : value || null;
const voiceFields = [
  ['rh', 'Pentagrama superior · voz de práctica 1'], ['rh2', 'Pentagrama superior · voz de práctica 2'],
  ['lh', 'Pentagrama inferior · voz de práctica 1'], ['lh2', 'Pentagrama inferior · voz de práctica 2'],
];
const figures = { maxima: 'máxima', long: 'longa', breve: 'cuadrada', whole: 'redonda', half: 'blanca',
  quarter: 'negra', eighth: 'corchea', '16th': 'semicorchea', '32nd': 'fusa', '64th': 'semifusa',
  '128th': '128ª', '256th': '256ª', '512th': '512ª', '1024th': '1024ª' };
const figureLabel = (note) => `${figures[note.type] ?? note.type ?? 'Figura'}${note.dots ? ` con ${note.dots > 1 ? `${note.dots} puntillos` : 'puntillo'}` : ''}`;
const restSymbols = { maxima: 0xe4e0, long: 0xe4e1, breve: 0xe4e2, whole: 0xe4e3, half: 0xe4e4,
  quarter: 0xe4e5, eighth: 0xe4e6, '16th': 0xe4e7, '32nd': 0xe4e8, '64th': 0xe4e9,
  '128th': 0xe4ea, '256th': 0xe4eb, '512th': 0xe4ec, '1024th': 0xe4ed };
function previewMidi(step, octave, alter) {
  if (octave == null || octave === '') return NaN;
  return (Number(octave) + 1) * 12 + { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }[step] + Number(alter ?? 0);
}
function previewEvents(notes, bpm) {
  const seconds = 60 / bpm;
  const events = [];
  const linked = new Map();
  let omitted = 0;
  for (const note of [...notes].sort((a, b) => a.onset - b.onset)) {
    if (note.rest) continue;
    const midi = previewMidi(note.step, note.octave, note.alter);
    if (note.rhythm_only || note.grace || !Number.isInteger(midi) || midi < 21 || midi > 108 ||
        !Number.isFinite(note.onset) || !Number.isFinite(note.duration) ||
        note.onset < 0 || note.duration <= 0 || note.onset + note.duration > 32) {
      omitted++;
      continue;
    }
    const previous = linked.get(note.tie_previous?.id);
    const event = previous?.notes[0] === midi ? previous
      : { t: .05 + note.onset * seconds, dur: 0, notes: [midi] };
    event.dur += note.duration * seconds;
    if (event !== previous) events.push(event);
    if (note.id && note.tie_next) linked.set(note.id, event);
  }
  return { events: events.sort((a, b) => a.t - b.t), omitted };
}
function writtenPitch(note) {
  if (note.rhythm_only) return 'Figura rítmica';
  return note.rest ? 'Silencio' : `${note.step ?? '?'}${({'-2': '♭♭', '-1': '♭', 1: '♯', 2: '𝄪'})[note.alter] ?? ''}${note.octave ?? ''}`;
}
function midiPitchName(pitch) {
  const names = ['Do', 'Do♯', 'Re', 'Mi♭', 'Mi', 'Fa', 'Fa♯', 'Sol', 'La♭', 'La', 'Si♭', 'Si'];
  return Number.isInteger(pitch) && pitch >= 0 && pitch <= 127
    ? `${names[pitch % 12]}${Math.floor(pitch / 12) - 1}` : 'altura no disponible';
}
const canSelectProvisional = (note, editRests) => !note.rhythm_only && (note.step || (editRests && note.rest));
function draftStaff(notes, highlighted, editRests) {
  const axis = notes.every((note) => Number.isFinite(note.onset));
  const onsets = axis ? [...new Set(notes.map((note) => note.onset))].sort((a, b) => a - b) : notes.map((_, i) => i);
  const width = Math.max(340, 68 + onsets.length * 27);
  const staffs = [70, 156];
  const lines = staffs.flatMap((base) => [0, 1, 2, 3, 4].map((i) =>
    `<line x1="30" x2="${width - 8}" y1="${base - 8 * i}" y2="${base - 8 * i}"/>`)).join('');
  const marks = notes.map((note, i) => {
    if (note.superseded) return '';
    const bottom = staffs[note.staff === '2' ? 1 : 0];
    const diatonic = 'CDEFGAB'.indexOf(note.step);
    const steps = note.rest || diatonic < 0 ? 4 : Number(note.octave) * 7 + diatonic - (note.staff === '2' ? 18 : 30);
    const offset = Math.max(-12, Math.min(15, steps));
    const x = 55 + (axis ? onsets.indexOf(note.onset) : i) * 27;
    const y = bottom - offset * 4;
    const ledger = (offset > 8 ? [10, 12, 14].filter((p) => p <= offset) : [-2, -4, -6, -8, -10, -12].filter((p) => p >= offset))
      .map((p) => `<line x1="${x - 9}" x2="${x + 9}" y1="${bottom - 4 * p}" y2="${bottom - 4 * p}"/>`).join('');
    const pitch = escape(writtenPitch(note));
    const blank = ['maxima', 'long', 'breve', 'half', 'whole'].includes(note.type);
    const flagLevel = restSymbols[note.type] >= 0xe4e6 ? restSymbols[note.type] - 0xe4e5 : 0;
    return `<g ${canSelectProvisional(note, editRests) ? `role="button" tabindex="0" data-fragment-note="${i}" aria-pressed="false"` : ''}
      class="${highlighted.has(i) ? 'draft-issue' : ''}" aria-label="${pitch} · voz ${escape(note.voice)}">
      <title>${pitch} · ${escape(figureLabel(note))} · voz ${escape(note.voice)}</title>
      ${ledger}${note.rest ? `<text class="draft-rest-symbol" x="${x - 4}" y="${y}" font-family="OidoMusic" font-size="32">${restSymbols[note.type] ? String.fromCodePoint(restSymbols[note.type]) : '?'}</text>` :
        `<ellipse cx="${x}" cy="${y}" rx="5.5" ry="3.6" ${blank ? 'class="draft-open"' : ''}/>
        ${!['whole', 'breve'].includes(note.type) ? `<line x1="${x + 5}" x2="${x + 5}" y1="${y}" y2="${y - 22}"/>` : ''}
        ${flagLevel ? `<text x="${x + 5}" y="${y - 22}" font-family="OidoMusic" font-size="32">${String.fromCodePoint(0xe240 + 2 * (flagLevel - 1))}</text>` : ''}`}
      ${Array.from({ length: note.dots ?? 0 }, (_, dot) => `<circle cx="${x + 11 + 5 * dot}" cy="${y - 3}" r="1.7" fill="currentColor"/>`).join('')}
      ${highlighted.has(i) ? `<text x="${x}" y="${y + 14}" text-anchor="middle">${pitch}</text>` : ''}
      <rect x="${x - 10}" y="${y - 9}" width="20" height="19" class="draft-hit"/></g>`;
  }).join('');
  return `<div class="import-staff-scroll"><svg viewBox="0 0 ${width} 219" width="${width}" height="219"
    aria-label="Vista de las figuras reconocidas"><g class="draft-lines">${lines}</g>${marks}</svg></div>`;
}
const importStage = { input: 'Archivo de entrada', preparation: 'Preparación del PDF', recognition: 'Reconocimiento o exportación',
  musicxml: 'Lectura del MusicXML', model: 'Validación en Oído' };
const namedKeys = Object.keys(KEYS).map((key) => `<option value="${key}">${escape(keyName(key))}</option>`).join('');
const keyOptions = '<option value="">Detectar</option>' + namedKeys;

// Several MusicXML parts can be one piano performance (one part per hand); the choice is a '+'-joined id list.
function partPicker(report, job) {
  const parts = report.source_parts ?? report.parts ?? [];
  if (parts.length < 2) return '';
  const selected = new Set(String(job.options.part ?? report.part_selection?.parts?.join('+') ?? '').split('+').filter(Boolean));
  const proposal = report.part_proposal;
  if (!selected.size && proposal?.decision === 'combine') proposal.parts.forEach((id) => selected.add(id));
  const evidence = proposal?.evidence?.length ? `<ul class="small muted">${proposal.evidence.map((e) => `<li>${escape(e)}</li>`).join('')}</ul>` : '';
  const note = proposal?.decision === 'combine'
    ? `<p class="small">Estas partes parecen las dos manos de una misma pieza de piano. ${evidence}</p>`
    : proposal?.decision === 'independent' ? '<p class="small">Estas partes parecen instrumentos independientes; no se combinan automáticamente.</p>' : '';
  return `<fieldset data-part-picker><legend>Partes de piano</legend>${note}
    ${parts.map((p) => `<label><input type="checkbox" data-part-choice value="${escape(p.id)}"${selected.has(p.id) ? ' checked' : ''}>
      ${escape(p.id)}${p.name ? ` · ${escape(p.name)}` : ''} · ${escape(p.measures)} ${p.measures === 1 ? 'compás' : 'compases'}${p.clefs?.length ? ` · claves ${escape(p.clefs.join('/'))}` : ''}</label>`).join('')}
    <p class="small muted">Marca dos partes para combinarlas: la primera será el pentagrama superior y la segunda el inferior. Se conservan voces, silencios, ligaduras y dinámicas.</p></fieldset>`;
}
function pickedParts(pane, report) {
  let ids = [...pane.querySelectorAll('[data-part-choice]:checked')].map((box) => box.value);
  const order = report.part_proposal?.parts ?? [];
  if (ids.length === 2 && order.length === 2 && order.every((id) => ids.includes(id))) ids = [...order];
  if (ids.length === 2 && pane.querySelector('[data-part-swap]:checked')) ids.reverse();
  return ids.join('+');
}
const meterOptions = (min) => [...Array.from({ length: 8 - min }, (_, i) => `${i + min}/4`), ...EXTRA_METERS]
  .map((time) => `<option>${time}</option>`).join('');
const clefOptions = '<option value="treble">Clave de sol</option><option value="bass">Clave de fa</option>';
function warningList(warnings) {
  return warnings.map(({ message, measure, index }) => `<li>${escape(message)}${Number.isInteger(index)
    ? ` <button type="button" data-review-issue="${index}">Ir al compás ${index + 1}</button>`
    : measure != null ? ` · Compás del archivo: ${escape(measure)}` : ''}</li>`).join('');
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
  let sources = [], jobs = [], selected, page = 1, timer, audio = 0, openingReview = false, stopReviewClock, comparisonParent, pendingNote;
  let jobRefresh = Promise.resolve(), repairSave = Promise.resolve(), refreshPending = 0, loadingManifest = false, initializing = false;
  const syncStart = () => { $('start').disabled = initializing || loadingManifest || !jobs.some((j) => j.status === 'guardada'); };
  let recording = false;
  const active = (row) => ['en cola', 'convirtiendo', 'cancelando'].includes(row.status);
  const reviewable = (row) => ['revisar', 'error'].includes(row.status);
  const status = { guardada: 'Guardada', 'en cola': 'En cola', convirtiendo: 'Convirtiendo', cancelando: 'Cancelando',
    cancelada: 'Cancelada', error: 'Necesita correcciones', revisar: 'Pendiente de revisión musical', instalada: 'En la biblioteca' };
  const act = (fn) => (event) => Promise.resolve().then(() => fn(event)).catch((e) => message(e.message));
  const isMidiSource = (source) => source.kind === 'midi' || /\.(?:mid|midi)$/i.test(source.name);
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
    const references = sources.filter((source) => source.kind === 'pdf' || (source.pages && !isMidiSource(source)));
    $('reference-pdf').hidden = !selected || !!selected.pages || !references.length;
    $('reference-source').innerHTML = '<option value="">Sin PDF adjunto</option>' +
      references.map((source) => `<option value="${source.id}">${escape(source.name)}</option>`).join('');
    $('reference-pages').value = '';
    $('reference-pages').disabled = true;
    const midiSources = sources.filter(isMidiSource);
    $('midi-source').replaceChildren(new Option('Sin MIDI asociado', ''),
      ...midiSources.map((source) => new Option(source.name, source.id)));
    $('midi-source').disabled = !selected?.pages;
    $('save').disabled = !selected;
    $('pages').value = selected?.pages === 1 ? '1' : '';
    if (selected) $('add').elements.title.value = selected.name.replace(/\.[^.]+$/, '').slice(0, 80);
    page = 1;
    showPage();
  }
  async function refreshSources(preferred = selected?.id) {
    sources = await api('sources');
    $('source').innerHTML = '<option value="">Elige un archivo</option>' + sources.filter((s) => !isMidiSource(s)).map((s) =>
      `<option value="${s.id}">${escape(s.name)}${s.pages ? ` · ${s.pages} páginas` : ''}</option>`).join('');
    $('source').value = preferred || sources.find((s) => !isMidiSource(s))?.id || '';
    choose($('source').value);
  }
  function refreshJobs(force = false) {
    refreshPending++;
    const refresh = jobRefresh.then(async () => {
      const next = await api('jobs');
      if (!force && JSON.stringify(jobs) === JSON.stringify(next) && $('progress-text').textContent) return;
      jobs = next;
      const focus = document.activeElement;
      const focused = focus?.closest('[data-job]')?.dataset;
      const main = jobs.filter((j) => !j.compare && !j.archivedReview && !j.reanalysis);
      const finished = main.filter((j) => !active(j) && j.status !== 'guardada').length;
      $('progress').max = main.length || 1;
      $('progress').value = finished;
      $('progress-text').textContent = main.length ? `${finished} de ${main.length} procesadas` : 'Todavía no hay piezas.';
      const pending = main.filter((j) => j.status === 'revisar').length;
      const needsWork = main.filter((j) => j.status === 'error').length;
      $('progress-detail').textContent = [
        pending && `${pending} ${pending === 1 ? 'lista para cotejar' : 'listas para cotejar'}`,
        needsWork && `${needsWork} ${needsWork === 1 ? 'requiere corrección' : 'requieren corrección'}`,
      ].filter(Boolean).join(' · ');
      syncStart();
      $('retry-failed').hidden = !jobs.some((j) => j.status === 'error' && !j.compare);
      $('recognize').hidden = !jobs.some((j) => j.pdf && !j.compare && !active(j) && j.status !== 'instalada');
      $('recognize').disabled = $('confirm-restart').disabled = jobs.some(active);
      const parent = jobs.find((j) => j.id === comparisonParent);
      dialog.classList.toggle('import-comparison-open', !!parent);
      const rows = parent ? jobs.filter((j) => j.compare && (j.compare.parent === parent.id ||
        (!j.compare.parent && j.source === parent.source && JSON.stringify(j.selected) === JSON.stringify(parent.selected)))) : jobs.filter((j) => !j.compare);
      const visible = rows.filter((j) => !j.compare?.hidden);
      $('jobs').innerHTML = (parent ? `<li><div><strong>Comparaciones de ${escape(parent.title)}</strong>
        <p class="small muted">Cada motor conserva su propia lectura y sus correcciones.</p></div><div class="import-actions">
        <button data-job="${parent.id}" data-action="comparison-back">Volver al lote</button>
        <button data-job="${parent.id}" data-action="new-comparison" ${visible.some(active) ? 'disabled' : ''}>Iniciar otra comparación</button></div></li>` : '') +
        visible.map((j) => `<li><div><strong>${escape(j.title)}</strong>
            <span class="small muted">${escape(j.file)}${j.selected.length ? ` · Pág. ${j.selected.join(', ')}` : j.pdf ? ' · PDF completo' : ''}${j.midiSource ? ` · MIDI: ${escape(j.midiSource.name)}` : ''}${j.archivedReview ? ' · Revisión anterior conservada' : j.reanalysis ? ' · Nueva revisión' : ''}</span></div>
          ${j.compare ? `<p class="small muted">Comparación · ${engineNames[j.compare.engine]} · ${escape(j.compare.group.slice(0, 6))}
            ${j.compare.recognitionSeconds != null ? ` · ${escape(j.compare.recognitionSeconds)} s de reconocimiento · ${escape(j.compare.warnings)} avisos` : ''}
            ${j.compare.interpretationSeconds != null ? ` · ${escape(j.compare.interpretationSeconds)} s de interpretación` : ''}
            · ${escape(j.compare.activeSeconds)} s de revisión activa · ${escape(j.compare.corrections)} guardados con cambios</p>` : ''}
          <div class="import-actions"><span class="small">${status[j.status]}</span>
          ${!j.compare && !active(j) && /\.pdf$/i.test(j.file) ? `<button data-job="${j.id}" data-action="compare">Comparar motores</button>` : ''}
          ${j.status === 'convirtiendo' ? '<progress aria-label="Conversión en curso"></progress>' : ''}
          ${reviewable(j) ? `<button data-job="${j.id}" data-action="review">${j.status === 'error' ? 'Ver error' : 'Revisar'}</button>` : ''}
          ${['en cola', 'convirtiendo'].includes(j.status) ? `<button data-job="${j.id}" data-action="cancel">Cancelar</button>` : ''}
          ${j.status === 'cancelada' ? `<button data-job="${j.id}" data-action="start">Reintentar</button>` : ''}
          ${j.compare && !active(j) ? `<button data-job="${j.id}" data-action="hide-experiment">Archivar resultado</button>` : ''}</div></li>`).join('') +
        (parent && rows.some((j) => j.compare.hidden) ? `<li><details><summary>Resultados archivados</summary>${rows.filter((j) => j.compare.hidden).map((j) =>
          `<p>${engineNames[j.compare.engine]} · ${escape(j.compare.group.slice(0, 6))} <button data-job="${j.id}" data-action="restore-experiment">Restaurar resultado</button></p>`).join('')}</details></li>` : '');
      if (focused) $('jobs').querySelector(`[data-job="${focused.job}"][data-action="${focused.action}"]`)?.focus();
      if (pendingNote && dialog.open && !$('review').hidden) {
        const updated = jobs.find((row) => row.id === pendingNote.id && row.folder !== pendingNote.folder && !active(row));
        if (updated) {
          pendingNote = null;
          if (reviewable(updated)) await renderReview(updated);
          else setup();
          message(updated.status === 'revisar' ? 'Altura guardada. El borrador está listo para el cotejo final.' :
            updated.status === 'error' ? 'Altura guardada. Puedes continuar con las incidencias pendientes.' : 'Comprobación cancelada.');
        }
      }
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
    pendingNote = null;
    dialog.classList.remove('import-review-open');
    stopAudio();
    $('setup').hidden = false;
    $('review').hidden = true;
    $('review').replaceChildren();
  }
  async function openReview(job, selectedBar = 0) {
    if (openingReview) return;
    openingReview = true;
    try { await renderReview(job, selectedBar); } finally { openingReview = false; }
  }
  const reviewViews = new Map();
  const quarterNames = { 4: 'redonda', 3: 'blanca con puntillo', 2: 'blanca', 1.5: 'negra con puntillo', 1: 'negra',
    .75: 'corchea con puntillo', .5: 'corchea', .25: 'semicorchea', .125: 'fusa',
    .0625: 'semifusa', .03125: '128ª', .015625: '256ª', .0078125: '512ª', .00390625: '1024ª',
    8: 'cuadrada', 16: 'longa', 32: 'máxima' };
  const fraction = (text) => { const [n, d = 1] = String(text).split('/').map(Number); return n / d; };
  const readingLines = (events, marked) => events.map((e, i) => ({ e, marked: marked.includes(i), at: fraction(e.onset) }))
    .sort((a, b) => a.at - b.at || String(a.e.pitch).localeCompare(String(b.e.pitch)))
    .map(({ e, marked: flag, at }) => {
      const length = fraction(e.dur);
      const name = quarterNames[length] ?? `${escape(e.dur)} negras`;
      return `<li${flag ? ' class="import-diff"' : ''}>tiempo ${at + 1} · ${e.rest ? 'silencio' : escape(e.pitch)} · ${name}</li>`;
    }).join('');
  async function renderReview(job, selectedBar) {
    await repairSave;
    const { report, draft, pages, referencePdf, canReuse, savedRepair, savedPartial, pendingFigures, pendingRepair, changedSourceBars,
      incidents = [], deferredIncidents = [], crosscheckDecisions = {}, canPatchPitch, verifiedBars = [], sourceMarks = [], figureHistory } =
      await api(`jobs/${job.id}/review`);
    const repair = !draft && report.repair;
    if (!dialog.open) return;
    stopReviewClock?.();
    const count = draft ? validateSong(draft).bars : 0;
    const firstBar = draft?.pickup ? 0 : 1;
    const barOptions = Array.from({ length: count }, (_, n) => `<option value="${n}">${firstBar + n}</option>`).join('');
    const measures = report.measures ?? [];
    const positionOf = (index) => {
      const measure = measures[index];
      if (!measure || (draft && !Number.isInteger(measure.oido))) return null;
      const position = draft ? measure.oido - firstBar : index;
      return Number.isInteger(position) && position >= 0 && position < (draft ? count : measures.length) ? position : null;
    };
    const seen = new Set();
    const reviewIssues = incidents.filter(({ index, event, message }) => {
      if (positionOf(index) === null) return false;
      const key = JSON.stringify([index, event, message]);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    const exportsList = (exports) => exports?.length > 1 ? `<ul>${exports.map((item) =>
      `<li>${escape(item.file)} · ${item.pages?.length ? `páginas ${item.pages.map(escape).join(', ')}` : 'páginas sin confirmar'}</li>`
    ).join('')}</ul>` : '';
    const midiCheck = report.midi_verification;
    const midiSummary = midiCheck ? `<p class="small muted"><strong>Verificación MIDI · ${escape(job.midiSource?.name || 'archivo asociado')}:</strong>
      ${midiCheck.status === 'aligned'
        ? `alineación disponible en ${Number(midiCheck.matched_groups) || 0} grupos de ataque (${Math.round((Number(midiCheck.pitch_overlap) || 0) * 100)} % de solapamiento indicativo), ${midiCheck.units?.length || 0} compases discrepantes. El solapamiento no es una métrica de precisión. El MIDI aporta evidencia de interpretación, no determina por sí solo duraciones escritas; coteja que sea el mismo arreglo.`
        : `sin comparación concluyente: ${escape(midiCheck.reason || 'alineación insuficiente')}. No se han aplicado cambios.`}</p>` : '';
    $('setup').hidden = true;
    const pane = $('review');
    pane.hidden = false;
    dialog.classList.add('import-review-open');
    pane.innerHTML = `<div class="import-header import-review-header"><h3>${escape(job.title)}</h3><div class="import-actions">
      ${job.noteHistory && !job.edits && !job.figureEdits?.length && !job.pendingFigures ? `
        <button type="button" data-note-history="undo" ${job.noteHistory.cursor ? '' : 'disabled'}>Deshacer altura</button>
        <button type="button" data-note-history="redo" ${job.noteHistory.cursor < job.noteHistory.entries.length ? '' : 'disabled'}>Rehacer altura</button>` : ''}
      <button type="button" data-measure-history="undo" hidden>Deshacer cambio de compás</button>
      <button type="button" data-measure-history="redo" hidden>Rehacer cambio de compás</button>
      <button type="button" data-review-back>Volver al lote</button></div></div>
      ${job.compare ? `<p class="small muted">${engineNames[job.compare.engine]} · Comparación experimental. Se mide el tiempo con esta revisión en primer plano; la pausa por inactividad empieza tras 60 s.</p>` : ''}
      <p>${draft ? '<strong>Pendiente de revisión musical.</strong> Comprueba alturas, duraciones, manos y repeticiones. La validación no confirma la fidelidad.' : `<strong>No apta para practicar todavía.</strong> ${escape(report.error || job.error)}`}</p>
      ${!draft && report.rhythm_policy_candidate ? `<div class="import-actions">
        <p class="small">Si el original solo indica ritmo, puedes conservar esos tiempos sin tocar teclas. Se omiten en práctica únicamente las figuras sin altura que identifica esta exportación; el documento no cambia.</p>
        <button type="button" data-rhythm-policy="omit">Conservar el tiempo sin tocar teclas</button></div>` : ''}
      ${job.options.omit_unpitched_rhythm && job.status !== 'instalada' ? `<div class="import-actions">
        <p class="small">Adaptación de práctica: figuras rítmicas sin altura omitidas.</p>
        <button type="button" data-rhythm-policy="without-omission">Crear otra revisión sin omitirlas</button></div>` : ''}
      ${!draft && importStage[report.stage] ? `<p class="small muted">Etapa: ${importStage[report.stage]}</p>` : ''}
      ${report.failed_pages?.length ? `<p>Páginas del PDF sin sistemas detectados: ${report.failed_pages.map(escape).join(', ')}.</p>` : ''}
      ${report.contrast_pages?.length ? `<p>Contraste ajustado en las páginas ${report.contrast_pages.map(escape).join(', ')}. La vista del PDF sigue mostrando el original.</p>` : ''}
      ${midiSummary}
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
      ${report.warnings?.length ? `<details><summary>${report.warnings.length} avisos de reconocimiento o compatibilidad</summary><ul>${warningList(report.warnings)}</ul></details>` : ''}
      ${reviewIssues.length ? `<div class="import-actions" role="group" aria-label="Navegación de incidencias">
        <button type="button" data-review-prev-issue>Anterior</button><button type="button" data-review-next-issue>Siguiente incidencia</button>
        <button type="button" data-review-focus-issue hidden>Ver esta figura</button>
        <button type="button" data-review-related-issue hidden>Siguiente del mismo tipo</button>
        <button type="button" data-review-defer-issue>Posponer esta</button><button type="button" data-review-restore-issues hidden>Recuperar pospuestas</button>
        <p class="small" data-review-issue-status aria-live="polite"></p>
        <div class="import-discrepancy" data-review-crosscheck hidden></div>
        <button type="button" data-review-proposal hidden></button></div>` : ''}
      <div class="import-grid import-compare">
        <section class="import-pane"><h4>Original</h4>${referencePdf ? `<p class="small muted">${escape(referencePdf.name)} · PDF adjunto para cotejar</p>` : ''}${pages.length ?
          `<div class="import-actions"><label>Página del PDF <select data-review-page>${pages.map((n) => `<option>${n}</option>`).join('')}</select></label>
            <label>Zoom <select data-review-zoom><option value="100">100 %</option><option value="150">150 %</option><option value="200">200 %</option><option value="300">300 %</option></select></label>
            <button type="button" data-review-crop aria-pressed="false">Seleccionar zona</button>
            <button type="button" data-review-header>Ver parte superior</button>
            ${job.status === 'instalada' ? '' : '<button type="button" data-review-find-tempo>Buscar tempo inicial</button>'}
            <button type="button" data-review-system hidden>Ver sistema</button>
            <button type="button" data-review-full hidden>Ver página completa</button></div>
            ${job.status === 'instalada' ? '' : `<div class="import-actions" role="group" aria-label="Figura omitida">
              <button type="button" data-mark-source aria-pressed="false">Señalar figura omitida</button>
              <button type="button" data-edit-source-mark hidden>Corregir en el compás</button>
              <button type="button" data-clear-source-mark hidden>Quitar marca</button></div>`}
            <p class="small muted" data-review-crop-status aria-live="polite"></p>
            <p class="small muted" data-review-tempo-status aria-live="polite"></p>
            <button type="button" data-review-use-tempo hidden></button>
            <div class="import-actions" role="group" aria-label="Figura del metrónomo" data-review-tempo-units hidden></div>
            <button type="button" data-review-use-tempo-word hidden></button>
            <div class="import-pdf-scroll" data-review-image></div>
            ${report.source_regions?.length ? `<details><summary>Zonas que Copisteria reinterpretó</summary>
              <p class="small muted">Son cambios respecto al detector, no errores confirmados ni una lista exhaustiva.</p>
              <label>Zona detectada <select aria-label="Zona detectada" data-review-region><option value="">Elige una zona</option>
                ${report.source_regions.map((region, i) => `<option value="${i}">Página ${escape(region.page)} · símbolo ${i + 1}</option>`).join('')}</select></label>
              <button type="button" data-review-region-open>Ampliar zona detectada</button></details>` : ''}` :
          `<p class="small muted">${escape(job.file)} · ${job.pdf ? 'PDF sin vista disponible' : 'MusicXML'}</p><div data-review-original></div>`}</section>
        <section class="import-pane" data-review-result><h4>Resultado en Oído</h4>
          ${report.engraving_available ? `<div class="import-actions">
            <strong class="small" data-review-view role="status"></strong>
            <button type="button" data-review-document-toggle aria-expanded="false" aria-controls="import-document-preview">Ver documento musical</button>
          </div>` : ''}
          ${draft ?
          `<div class="import-actions"><label>Compás <select data-review-bar>${barOptions}</select></label>
            <button type="button" data-review-next-bar>Siguiente compás</button>
            <button type="button" data-review-verify-bar>Confirmar cotejo del compás</button>
            <button type="button" data-review-play>Escuchar fragmento</button><button type="button" data-review-stop>Detener</button></div>
            <p class="small muted" data-review-coverage aria-live="polite"></p>
            <div class="notation import-score" data-review-score></div><div data-correction></div>
            <div class="import-actions" data-figure-history-controls hidden>
              <button type="button" data-figure-history="undo">Deshacer edición de figuras</button>
              <button type="button" data-figure-history="redo">Rehacer edición de figuras</button>
            </div>` :
          `<p>La conversión no se puede instalar. ${canReuse ? 'Puedes ajustar la cabecera sin repetir el reconocimiento.' : 'Comprueba el archivo original y las páginas elegidas.'}</p>
          ${report.measures?.length ? `<label>Compás reconocido <select data-review-partial>${report.measures.map((m, i) =>
            `<option value="${i}">${m.oido ?? i + 1}${m.page ? ` · página ${escape(m.page)}, compás ${escape(m.source)} del archivo` : ''}${i === report.blocked_measure ? ' · error' :
              i > report.blocked_measure ? ' · no validado' : ''}</option>`).join('')}</select></label>` : ''}
          <div class="import-actions"><button type="button" data-review-draft-play>Escuchar compás reconocido</button>
            <button type="button" data-review-draft-stop>Detener</button></div>
          <div data-review-fragment></div><div data-review-note-editor></div><div data-review-bar-actions></div>
          <div data-review-partial-notes></div>`}
          ${report.engraving_available ? `<div id="import-document-preview" data-review-document hidden>
            <p class="small muted" data-review-document-status role="status"></p>
            <div class="import-pdf-scroll" data-review-document-image></div>
          </div>` : ''}</section>
      </div>
      ${draft ? `<form data-review-form>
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
          <p class="small muted">Para dos pasadas, puedes indicar casillas contiguas de primera y segunda vez. El final de la repetición es la última barra de la primera casilla. No se admiten saltos complejos.</p>
          <div data-structure-repeats></div>
          <button type="button" data-repeat-add>Añadir repetición</button>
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
         <button type="button" data-review-save>Guardar borrador</button>
         <p class="small" data-review-save-status role="status"></p></div>
        <label><input type="checkbox" name="approved" required> He cotejado esta versión y quiero usarla para practicar.</label>
        <button type="submit" class="primary">Añadir a la biblioteca</button>
      </form>${canReuse && !job.compare ? `<details>
        <summary>Volver a interpretar el MusicXML</summary>
        <p class="small muted">Crea otro borrador sin volver a reconocer el PDF. Se trasladan las correcciones vinculadas al MusicXML si siguen siendo compatibles. Esta revisión conserva todos sus cambios.</p>
        <button type="button" data-review-reanalyze>Crear otra revisión</button>
      </details>` : ''}
      ${(report.source_parts?.length > 1) && canReuse && !job.compare ? `<details data-part-review><summary>${report.part_selection?.parts?.length > 1 ? `Partes combinadas: ${escape(report.part_selection.parts.join(' + '))}` : 'Partes de la partitura'}</summary>${partPicker(report, job)}<p class="small muted">Cambiar las partes crea otra revisión con el reconocimiento ya existente; esta revisión conserva todos sus cambios.</p><button type="button" data-review-parts>Crear revisión con estas partes</button></details>` : ''}` : `${repair ? `<form data-review-repair>
        <button type="button" data-repair-toggle aria-expanded="false" aria-controls="import-repair-editor">Corregir compás ${escape(repair.label)}</button>
        <div id="import-repair-editor" data-repair-fields hidden>
          <p>El compás debe sumar <strong>${escape(repair.beats)} negras en cada voz</strong>. Las figuras de partida vienen del reconocimiento, no de una lectura verificada. Corrige lo que veas en el original; no añadas un silencio para cuadrar si no está escrito.</p>
          ${repair.overlap ? '<p>En las voces con figuras solapadas se conservan las figuras consecutivas del inicio, hasta el primer conflicto o hueco. El detalle del compás muestra también las figuras restantes; compáralas con el PDF antes de recuperarlas en el editor.</p>' : ''}
          ${repair.partialVoices ? '<p>Aquí solo se editan las voces solapadas. Las demás figuras y sus ligaduras se conservan.</p>' : ''}
          <div data-correction></div>
          <details><summary>Editar voces como texto</summary>
          <p class="small muted">C4 es do central. C4q es una negra, C4h una blanca, C4e una corchea y rq un silencio de negra. Usa espacios entre figuras y corchetes para un acorde: [C4 E4 G4]q. Un punto indica puntillo.</p>
          <div class="import-fields">${Object.entries(pendingRepair ?? savedRepair ?? repair.voices).map(([key, value]) => {
            const [staff, voice] = [key.slice(0, 1), key.slice(2)];
            return `<label>Pentagrama ${staff === '1' ? 'superior' : 'inferior'} · Voz ${escape(voice)}
              <textarea name="${escape(key)}" rows="2" maxlength="2000" required>${escape(value)}</textarea></label>`;
          }).join('')}</div></details>
          <p class="small muted" data-repair-draft-status aria-live="polite">${pendingRepair ? 'Borrador recuperado. Aún no está aplicado.' : ''}</p>
          <label><input type="checkbox" data-repair-confirm required> He cotejado todas las voces de este compás con el original.</label>
          <div class="import-actions"><button type="submit">Guardar corrección del compás</button>
            <button type="button" data-discard-repair-draft ${pendingRepair ? '' : 'hidden'}>Descartar borrador del compás</button></div>
        </div></form>` : ''}
        ${report.partial_candidate ? `<form data-review-partial-form>
          <details><summary>Confirmar compás parcial ${escape(report.partial_candidate.label)}</summary>
            <p>Todas las voces reconocidas terminan a las ${escape(report.partial_candidate.beats)} negras en vez de ${escape(report.partial_candidate.nominal)}. Confirma solo si el original también tiene un compás parcial; si falta alguna figura, corrige las notas.</p>
            <label><input type="checkbox" data-partial-confirm required> He comprobado que esa es la duración escrita en el original.</label>
            <button type="submit">Guardar compás parcial</button>${savedPartial ? ' · Confirmación guardada' : ''}
          </details></form>` : ''}
        ${Object.keys(job.options.repairs ?? {}).length || Object.keys(job.options.partials ?? {}).length ? '<p class="small">Hay correcciones guardadas para el reconocimiento actual. <button type="button" data-review-discard>Descartar correcciones de compás</button></p>' : ''}
        <form data-review-retry><div class="import-fields">
        ${(report.source_parts ?? report.parts)?.length > 1 ? partPicker(report, job) : `<label>Parte de piano <input name="part" value="${escape(job.options.part)}" placeholder="P1"></label>`}
        <label>Compás inicial <select name="meter">${$('add').elements.meter.innerHTML}</select></label>
        <label>Armadura inicial <select name="key">${keyOptions}</select></label>
        <label>Anacrusa confirmada (en negras) <input name="pickup" type="number" min=".25" max="6.75" step=".25" value="${escape(job.options.pickup)}"></label>
        <label>Tempo original (negras/min) <input name="tempo" type="number" min="30" max="260" value="${escape(job.options.tempo)}"></label>
        ${report.homr_header_candidates ? `<label><input name="homrHeader" type="checkbox"> He comprobado en el PDF que ${report.homr_header_candidates === 1 ?
          'la cabecera vacía detectada no es un compás' : `las ${escape(report.homr_header_candidates)} cabeceras vacías detectadas no son compases`}</label>` : ''}
        ${!referencePdf && !job.compare && pages.length ? `<label>Reconocimiento de PDF <select name="dpi"><option value="">Volver a leer con Copisteria</option>
          ${canReuse ? `<option value="reuse"${savedPartial || savedRepair || report.parts?.length > 1 ? ' selected' : ''}>Reinterpretar la última lectura si sigue vigente</option>` : ''}
          ${canReuse ? '<option value="300">Audiveris experimental (300 ppp)</option>' : ''}<option value="250">Audiveris experimental (250 ppp)</option><option value="400">Audiveris experimental (400 ppp)</option>
          <option value="contrast">Audiveris experimental: ajustar contraste (${report.failed_pages?.length ? 'solo páginas con fallos' : 'páginas seleccionadas'})</option></select></label>` : ''}
        </div><button type="submit">Reintentar conversión</button></form>`}`;
    const q = (selector) => pane.querySelector(selector);
    async function recheckSource(action, payload) {
      const noteId = action === 'save-note' && report.review_document
        ? report.measures?.[payload.index]?.notes?.[payload.event]?.id : undefined;
      await api(`jobs/${job.id}/${action}`, 'POST', { attempt: job.folder, noteId, ...payload });
      if (!dialog.open || pane.hidden) return;
      pendingNote = { id: job.id, folder: job.folder };
      message('Cambio guardado. Oído está comprobando el borrador sin volver a leer el PDF.');
      await refreshJobs(true);
    }
    for (const button of pane.querySelectorAll('[data-rhythm-policy]')) button.onclick = act(async () => {
      if (button.disabled || pendingNote) return;
      button.disabled = true;
      try {
        const choice = button.dataset.rhythmPolicy;
        if (choice === 'omit') await recheckSource('rhythm-policy', { choice });
        else {
          await api(`jobs/${job.id}/rhythm-policy`, 'POST', { attempt: job.folder, choice });
          setup();
          await refreshJobs(true);
          message('Nueva revisión en cola. El borrador con la adaptación se conserva.');
        }
      } finally { button.disabled = false; }
    });
    for (const button of pane.querySelectorAll('[data-note-history]')) button.onclick = act(async () => {
      if (pendingNote || button.disabled) return;
      button.disabled = true;
      try { await recheckSource('note-history', { direction: button.dataset.noteHistory }); }
      finally { button.disabled = false; }
    });
    const measureControls = [...pane.querySelectorAll('[data-measure-history]')];
    let checkingMeasure = false, unsavedRepair = !!pendingRepair;
    function syncMeasureHistory(current) {
      const history = current?.measureHistory, source = report.review_document;
      for (const button of measureControls) {
        const entry = history?.entries[history.cursor - (button.dataset.measureHistory === 'undo' ? 1 : 0)];
        const target = entry?.after.target;
        button.hidden = !source || !history || current.status === 'instalada' ||
          !!(current.edits || current.figureEdits?.length || current.pendingFigures);
        button.disabled = checkingMeasure || unsavedRepair || !target || target.sha256 !== source?.sha256 || target.part !== source?.part;
        button.title = unsavedRepair ? 'Aplica o descarta primero el borrador de figuras.' : '';
      }
    }
    syncMeasureHistory(job);
    for (const button of measureControls) button.onclick = act(async () => {
      if (pendingNote || checkingMeasure || button.disabled) return;
      checkingMeasure = true;
      syncMeasureHistory(jobs.find((row) => row.id === job.id));
      try {
        await repairSave;
        await recheckSource('measure-history', { direction: button.dataset.measureHistory });
      } finally {
        checkingMeasure = false;
        syncMeasureHistory(jobs.find((row) => row.id === job.id));
      }
    });
    const right = q('[data-review-result]');
    for (const selector of ['[data-review-repair]', '[data-review-partial-form]']) {
      const controls = q(selector);
      if (controls) right.insertBefore(controls, q('[data-review-partial-notes]'));
    }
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
    let locateSourceNote = () => false;
    let locateMeasure = () => {};
    if (original) {
      const image = q('[data-review-image]'), zoom = q('[data-review-zoom]');
      const crop = q('[data-review-crop]'), header = q('[data-review-header]'), full = q('[data-review-full]');
      const system = q('[data-review-system]');
      const status = q('[data-review-crop-status]');
      const markButton = q('[data-mark-source]'), editMark = q('[data-edit-source-mark]'), clearMark = q('[data-clear-source-mark]');
      const marks = new Map(sourceMarks.map((mark) => [mark.index, mark]));
      const measureChoice = q(draft ? '[data-review-bar]' : '[data-review-partial]');
      const sourceIndex = (index) => draft ? measures.findIndex((measure) => measure.oido === firstBar + index) : index;
      const selectedIndex = () => {
        const n = Number(measureChoice?.value);
        return sourceIndex(n);
      };
      const canEdit = (index) => !!draft || repair?.index === index;
      let pageImage, selection, drag, zoomRequest = 0, noteCrop = false, unlinked = false;
      let context, cursor, cursorMark, savingMark = false, viewBox = [0, 0, 1, 1];
      const systemBounds = new Map();
      const sourceBoxes = report.source_note_boxes?.[report.preview_part] ?? [];
      for (const row of sourceBoxes) {
        for (const { page, system, box } of Object.values(row)) {
          if (!Number.isInteger(system) || system < 1 || box?.length !== 4) continue;
          const key = `${page}:${system}`;
          const [top, bottom] = systemBounds.get(key) ?? [1, 0];
          systemBounds.set(key, [Math.min(top, box[1]), Math.max(bottom, box[1] + box[3])]);
        }
      }
      function arm(active) {
        crop.setAttribute('aria-pressed', String(active));
        image.classList.toggle('import-crop-selecting', active);
        if (!active) {
          drag = null;
          selection?.remove();
        }
      }
      function stopMarking() {
        cursor = null;
        cursorMark?.remove();
        image.removeAttribute('tabindex');
        image.removeAttribute('aria-label');
        image.removeAttribute('role');
        image.classList.remove('import-marking');
        markButton?.setAttribute('aria-pressed', 'false');
      }
      function showMarkControls(index) {
        if (!markButton) return;
        const mark = marks.get(index);
        markButton.textContent = mark ? 'Mover marca' : 'Señalar figura omitida';
        markButton.disabled = savingMark || !measures[index]?.id;
        editMark.hidden = !mark || !canEdit(index);
        clearMark.hidden = !mark;
        clearMark.disabled = savingMark;
      }
      function update() {
        zoomRequest++;
        noteCrop = false;
        unlinked = false;
        context = null;
        arm(false);
        stopMarking();
        viewBox = [0, 0, 1, 1];
        system.hidden = true;
        full.hidden = true;
        crop.hidden = false;
        zoom.disabled = false;
        status.textContent = '';
        pageImage = setImage(image, referencePdf?.id ?? job.source, original.value);
        pageImage.draggable = false;
        image.scrollTo(0, 0);
        showMarkControls(selectedIndex());
      }
      function focus(left, top, width, height, highlight, kind) {
        if (!pageImage.naturalWidth || !image.contains(pageImage)) {
          status.textContent = 'Espera a que cargue la página antes de ampliar una zona.';
          return;
        }
        zoomRequest++;
        noteCrop = !!kind;
        if (!kind) context = null;
        system.hidden = !context;
        system.textContent = kind === 'system' ? 'Volver al detalle' : 'Ver sistema';
        unlinked = false;
        arm(false);
        stopMarking();
        viewBox = [left, top, width, height];
        const view = document.createElement('div');
        view.className = 'import-pdf-crop';
        view.style.aspectRatio = `${pageImage.naturalWidth * width} / ${pageImage.naturalHeight * height}`;
        view.style.setProperty('--crop-image-width', `${100 / width}%`);
        view.style.setProperty('--crop-image-left', `${-left * 100}%`);
        view.style.setProperty('--crop-image-top', `${-top * 100}%`);
        image.replaceChildren(view);
        view.append(pageImage);
        if (highlight?.length === 4) {
          const mark = document.createElement('div');
          mark.className = kind === 'mark' ? 'import-source-mark' : 'import-region-highlight';
          const dimensions = kind === 'mark' ? ['left', 'top'] : ['left', 'top', 'width', 'height'];
          dimensions.forEach((name, i) => { mark.style[name] = `${highlight[i] * 100}%`; });
          view.append(mark);
        }
        image.scrollTo(0, 0);
        crop.hidden = true;
        full.hidden = false;
        zoom.disabled = true;
        status.textContent = kind === 'note' ? 'Símbolo detectado en el PDF original.'
          : kind === 'mark' ? 'Figura señalada por ti. La marca no añade música ni confirma la omisión.'
            : kind === 'measure' ? 'Zona de las figuras vinculadas a este compás.'
            : kind === 'system' ? 'Sistema del PDF original, desde el margen izquierdo.'
              : 'Zona ampliada del PDF original. Usa Ver página completa para salir.';
      }
      crop.onclick = () => {
        stopMarking();
        const active = crop.getAttribute('aria-pressed') !== 'true';
        if (active) zoomRequest++;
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
      const findTempo = q('[data-review-find-tempo]'), useTempo = q('[data-review-use-tempo]');
      const tempoStatus = q('[data-review-tempo-status]'), tempoUnits = q('[data-review-tempo-units]');
      const useTempoWord = q('[data-review-use-tempo-word]');
      const prepareField = (selector, value, done) => {
        const input = q(selector);
        const details = input.closest('details');
        if (details) details.open = true;
        input.value = value;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.focus();
        tempoStatus.textContent = done;
      };
      const prepareTempo = (bpm) => prepareField(draft ? '[data-review-form] [name="bpm"]' : '[data-review-retry] [name="tempo"]',
        bpm, 'Tempo preparado. Guarda el borrador o reinterpreta la lectura para aplicarlo.');
      if (findTempo) findTempo.onclick = act(async () => {
        const firstPage = pages[0];
        findTempo.disabled = true;
        useTempo.hidden = true;
        tempoUnits.hidden = true;
        tempoUnits.replaceChildren();
        useTempoWord.hidden = true;
        tempoStatus.textContent = 'Buscando una indicación metronómica en la cabecera…';
        showRegionOnPage({ page: firstPage, box: [0, 0, 1, .35] });
        try {
          const result = await api(`sources/${referencePdf?.id ?? job.source}/header-tempo?n=${firstPage}`);
          if (result.word && draft && q('[data-review-form] [name="openingTempoText"]')) {
            useTempoWord.textContent = `Usar «${result.word}» como indicación tras cotejar`;
            useTempoWord.hidden = false;
            useTempoWord.onclick = () => prepareField('[data-review-form] [name="openingTempoText"]', result.word,
              'Indicación preparada. Guarda el borrador para aplicarla.');
          }
          if (result.status === 'ocr') {
            const [x, y, w, h] = result.box;
            const pad = .04;
            const left = Math.max(0, x - pad), top = Math.max(0, y - pad);
            const width = Math.min(1 - left, w + 2 * pad), height = Math.min(1 - top, h + 2 * pad);
            showRegionOnPage({ page: firstPage, box: [left, top, width, height],
              highlight: [(x - left) / width, (y - top) / height, w / width, h / height] }, 'note');
            const units = [['Negra', 1], ['Negra con puntillo', 1.5], ['Blanca', 2], ['Corchea', .5]]
              .map(([name, factor]) => [name, result.rate * factor])
              .filter(([, bpm]) => Number.isInteger(bpm) && bpm >= 30 && bpm <= 260);
            if (result.dotted_hint) units.sort(([a], [b]) => (b === 'Negra con puntillo') - (a === 'Negra con puntillo'));
            tempoStatus.textContent = `Cabecera escaneada: se lee «= ${result.rate}», pero no la figura. Mira la zona señalada y elige la figura que aparece.`;
            for (const [name, bpm] of units) {
              const button = document.createElement('button');
              button.type = 'button';
              button.textContent = `${name} = ${result.rate} → ${bpm} BPM`;
              button.onclick = () => prepareTempo(bpm);
              tempoUnits.append(button);
            }
            tempoUnits.hidden = !units.length;
            return;
          }
          if (result.status !== 'candidate') {
            tempoStatus.textContent = result.status === 'ambiguous' ? 'Se encontraron varias indicaciones. Coteja la cabecera y elige el tempo.'
              : result.status === 'unsupported' ? 'La indicación no se puede convertir con seguridad. Coteja la cabecera.'
                : 'No se encontró una indicación metronómica legible en la cabecera. Cotéjala en la imagen.';
            return;
          }
          tempoStatus.textContent = `Cabecera: ${result.unit}${result.dotted ? ' con puntillo' : ''} = ${result.rate}. Comprueba la figura y el número antes de usarla.`;
          useTempo.textContent = `Usar ${result.bpm} BPM tras cotejar`;
          useTempo.hidden = false;
          useTempo.onclick = () => prepareTempo(result.bpm);
        } finally { findTempo.disabled = false; }
      });
      full.onclick = () => { update(); crop.focus(); };
      system.onclick = () => {
        if (!context) return;
        context.expanded = !context.expanded;
        if (context.expanded) {
          focus(0, context.top, 1, context.bottom - context.top, context.highlight, 'system');
        } else {
          const { region, kind } = context;
          focus(...region.box, region.highlight, kind);
        }
      };
      function showRegionOnPage(region, kind) {
        if (Number(original.value) !== region.page) {
          original.value = region.page;
          update();
        }
        const img = pageImage, request = ++zoomRequest;
        const zoomRegion = () => {
          if (pageImage !== img || request !== zoomRequest) return;
          const bounds = kind && systemBounds.get(`${region.page}:${region.system}`);
          context = null;
          if (bounds) {
            const [left, y, width, height] = region.box;
            const top = Math.max(0, Math.min(y, bounds[0] - .035));
            const bottom = Math.min(1, Math.max(y + height, bounds[1] + .035));
            const [dx, dy, w, h] = region.highlight ?? [0, 0, 1, 1];
            const highlight = [left + dx * width, (y + dy * height - top) / (bottom - top),
              w * width, h * height / (bottom - top)];
            context = { region, kind, top, bottom, highlight };
          }
          focus(...region.box, region.highlight, kind);
        };
        if (img.naturalWidth) zoomRegion();
        else img.addEventListener('load', zoomRegion, { once: true });
      }
      locateMeasure = (index) => {
        showMarkControls(index);
        const mark = marks.get(index);
        if (mark) {
          const [x, y] = mark.point;
          const left = Math.max(0, Math.min(.58, x - .21)), top = Math.max(0, Math.min(.84, y - .08));
          showRegionOnPage({ page: mark.page, box: [left, top, .42, .16],
            highlight: [(x - left) / .42, (y - top) / .16, 0, 0] }, 'mark');
          return;
        }
        const page = measures[index]?.page;
        const regions = Object.values(sourceBoxes[index] ?? {})
          .filter((region) => region.page === page);
        if (referencePdf || !pages.includes(page) || !regions.length || new Set(regions.map((r) => r.system)).size !== 1) {
          zoomRequest++;
          if (noteCrop) update();
          status.textContent = 'No hay una zona fiable para este compás; coteja la página del PDF.';
          unlinked = true;
          return;
        }
        const left = Math.min(...regions.map(({ box }) => box[0]));
        const top = Math.max(0, Math.min(...regions.map(({ box }) => box[1])) - .035);
        const right = Math.max(...regions.map(({ box }) => box[0] + box[2]));
        const bottom = Math.min(1, Math.max(...regions.map(({ box }) => box[1] + box[3])) + .035);
        showRegionOnPage({ page, system: regions[0].system, box: [left, top, right - left, bottom - top] }, 'measure');
      };
      locateSourceNote = (index, event, selected = event != null) => {
        if (!selected && marks.has(index)) { locateMeasure(index); return true; }
        const measure = report.measures?.[index];
        const region = Number.isInteger(event) ? sourceBoxes[index]?.[event] : undefined;
        if (referencePdf || !region || measure?.page !== region.page || !pages.includes(region.page)) {
          zoomRequest++;
          if (noteCrop) update();
          if (selected || unlinked) status.textContent = selected
            ? 'No hay una posición fiable para esta figura. Se muestra el PDF sin señalarla.' : '';
          unlinked = selected;
          return false;
        }
        showRegionOnPage(region, 'note');
        return true;
      };
      const showRegion = q('[data-review-region-open]');
      if (showRegion) showRegion.onclick = () => {
        const value = q('[data-review-region]').value;
        const region = value !== '' && report.source_regions[Number(value)];
        if (!region || !pages.includes(region.page)) {
          status.textContent = 'Elige una zona detectada.';
          return;
        }
        showRegionOnPage(region);
      };
      function normalized(event) {
        const { left, top, width, height } = pageImage.getBoundingClientRect();
        const bound = (value) => Math.max(0, Math.min(1, value));
        return [bound((event.clientX - left) / width), bound((event.clientY - top) / height)];
      }
      if (markButton) {
        function moveCursor(x, y) {
          cursor = [x, y].map((value) => Math.min(1, Math.max(0, value)));
          const bounds = cursorMark.parentElement;
          const cropped = bounds !== image;
          cursorMark.style.left = `${(cropped ? 0 : pageImage.offsetLeft) + cursor[0] * (cropped ? bounds.clientWidth : pageImage.offsetWidth)}px`;
          cursorMark.style.top = `${(cropped ? 0 : pageImage.offsetTop) + cursor[1] * (cropped ? bounds.clientHeight : pageImage.offsetHeight)}px`;
        }
        const saveMark = act(async (point) => {
          if (savingMark) return;
          const index = selectedIndex(), page = Number(original.value);
          savingMark = true;
          stopMarking();
          showMarkControls(index);
          try {
            await api(`jobs/${job.id}/mark-source`, 'POST', { attempt: job.folder, index, page, point });
            if (point) marks.set(index, { page, point });
            else marks.delete(index);
            if (selectedIndex() === index) {
              if (!point) update();
              locateMeasure(index);
              (point && canEdit(index) ? editMark : markButton).focus();
            }
          } finally {
            savingMark = false;
            showMarkControls(selectedIndex());
            if (selectedIndex() === index && (!point || !canEdit(index))) markButton.focus();
          }
        });
        markButton.onclick = () => {
          if (cursor) { stopMarking(); status.textContent = ''; return; }
          const index = selectedIndex();
          if (!referencePdf && measures[index]?.page !== Number(original.value)) {
            status.textContent = 'Abre la página original del compás seleccionado antes de señalar la figura.';
            return;
          }
          if (!pageImage.naturalWidth) { status.textContent = 'Espera a que cargue la página.'; return; }
          zoomRequest++;
          arm(false);
          markButton.setAttribute('aria-pressed', 'true');
          image.classList.add('import-marking');
          image.tabIndex = 0;
          image.setAttribute('role', 'group');
          image.setAttribute('aria-label', 'Posición de la figura en el PDF original');
          cursorMark = document.createElement('span');
          cursorMark.className = 'import-source-mark';
          cursorMark.setAttribute('aria-hidden', 'true');
          const layer = pageImage.closest('.import-pdf-crop');
          (layer ?? image).append(cursorMark);
          const viewport = image.getBoundingClientRect(), photo = pageImage.getBoundingClientRect();
          const center = (start, end, limitStart, limitEnd) =>
            (Math.max(start, limitStart) + Math.min(end, limitEnd)) / 2;
          moveCursor(layer ? .5 : (center(photo.left, photo.right, viewport.left, viewport.right) - photo.left) / photo.width,
            layer ? .5 : (center(photo.top, photo.bottom, viewport.top, viewport.bottom) - photo.top) / photo.height);
          image.focus();
          status.textContent = `Compás ${measures[index].oido ?? index + 1}: pulsa la figura, o usa las flechas y Entrar.`;
        };
        image.onclick = (event) => {
          if (cursor && event.target === pageImage) void saveMark(normalized(event));
        };
        image.onkeydown = (event) => {
          if (!cursor) return;
          const [left, top, width, height] = viewBox;
          const vectors = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
          if (event.key === 'Escape') {
            stopMarking();
            markButton.focus();
            status.textContent = '';
          } else if (event.key === 'Enter') void saveMark([left + cursor[0] * width, top + cursor[1] * height]);
          else if (Object.hasOwn(vectors, event.key)) {
            const [dx, dy] = vectors[event.key], step = event.shiftKey ? .002 : .02;
            moveCursor(cursor[0] + dx * step, cursor[1] + dy * step);
            cursorMark.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          } else return;
          event.preventDefault();
        };
        clearMark.onclick = () => saveMark(null);
        editMark.onclick = () => {
          locateMeasure(selectedIndex());
          const toggle = q('[data-repair-toggle]');
          if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click();
          const voice = q('[data-correction] [data-voice-choice]');
          voice?.focus();
          status.textContent = 'Coteja la voz y la posición. Si falta una nota de acorde, añádela al acorde; si falta una figura, ajusta el ritmo antes de guardar.';
        };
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
    let syncIssueNavigation = () => {};
    let canConfirmProposal = () => true;
    function setupIssueNavigation(jump, selectedPosition) {
      if (!reviewIssues.length) return;
      const previous = q('[data-review-prev-issue]'), next = q('[data-review-next-issue]');
      const defer = q('[data-review-defer-issue]'), restore = q('[data-review-restore-issues]');
      const status = q('[data-review-issue-status]');
      const proposal = q('[data-review-proposal]');
      const focusIssue = q('[data-review-focus-issue]'), relatedIssue = q('[data-review-related-issue]');
      const saved = new Set(deferredIncidents);
      const box = q('[data-review-crosscheck]');
      const deferred = new Set(reviewIssues.flatMap(({ id }, index) => saved.has(id) ? [index] : []));
      let currentIssue = reviewIssues.findIndex(({ index }, i) => !deferred.has(i) && positionOf(index) === selectedPosition);
      let saving = false;
      const active = () => reviewIssues.map((_, i) => i).filter((i) => !deferred.has(i));
      const relatedTo = (issue) => issue?.cause ? active().filter((i) => reviewIssues[i].cause === issue.cause) : [];
      function renderDiscrepancy(issue) {
        const unit = issue?.crosscheck;
        const midiUnit = issue?.cause === 'midi' ? issue.midi : null;
        const tempoEvidence = issue?.cause === 'tempo' ? issue.tempo : null, zone = issue?.cause === 'cobertura' ? issue.coverage : null;
        box.hidden = !unit && !midiUnit && !tempoEvidence && !zone;
        if (zone) {
          box.innerHTML = `<p class="small"><strong>Zona sin segunda lectura.</strong> ${escape(issue.message)}</p>
            <p class="small muted">No es una discrepancia: HOMR no aporta datos aquí, así que estos compases no están cotejados entre motores${report.midi_verification?.status === 'aligned' ? ' y el MIDI tampoco los confirma' : ''}. Revísalos como en una importación con un solo lector.</p>`;
          return;
        }
        if (tempoEvidence) {
          const slow = tempoEvidence.midi?.slowdowns?.length
            ? ` El MIDI incluye ${tempoEvidence.midi.slowdowns.length} ralentizaciones breves (probables calderones) que no se tratan como cambios de tempo.` : '';
          box.innerHTML = `<p class="small"><strong>Tempo.</strong> ${escape(issue.message)}</p>
            <p>Escrito: ${tempoEvidence.written ? `${Math.round(tempoEvidence.written)} BPM` : 'no reconocido'} · Interpretado en el MIDI: ${tempoEvidence.proposal} BPM · Práctica actual: ${Math.round(tempoEvidence.practice)} BPM</p>
            <p class="small muted">El tempo del MIDI es el de esa interpretación, no necesariamente el marcado. Cotéjalo con la cabecera del PDF.${escape(slow)}</p>
            <div class="import-actions"><button type="button" data-use-midi-tempo>Usar ${tempoEvidence.proposal} BPM tras cotejar</button></div>`;
          box.querySelector('[data-use-midi-tempo]').onclick = () => prepareTempo(tempoEvidence.proposal);
          return;
        }        if (midiUnit) {
          const listed = (notes) => notes?.length
            ? notes.map((note) => `${escape(midiPitchName(note.pitch))}${Number.isInteger(note.staff) ? ` · pentagrama ${note.staff}` : ''}`).join(', ')
            : 'ninguna';
          const mismatches = [...(midiUnit.missing || []).map((pitch) => `falta en MIDI: ${escape(midiPitchName(pitch))}`),
            ...(midiUnit.extra || []).map((pitch) => `extra en MIDI: ${escape(midiPitchName(pitch))}`)];
          box.innerHTML = `<p class="small"><strong>Compás ${escape(measures[issue.index].oido ?? issue.index + 1)} · cotejo con MIDI.</strong> ${escape(issue.message)}</p>
            <p>MusicXML: ${listed(midiUnit.score)}<br>MIDI: ${listed(midiUnit.midi)}</p>
            <p>${mismatches.length ? mismatches.join(' · ') : 'Diferencia localizada en el orden o agrupación de ataques.'}</p>
            <p class="small muted">${midiUnit.timing_suspected
              ? 'La discrepancia podría deberse a tempo, rubato, arpegio, repetición u ornamentación.'
              : 'No se infieren duraciones escritas desde el MIDI. Verifica que ambas fuentes sean del mismo arreglo antes de aceptar una altura propuesta.'}
            ${issue.proposal ? ' La propuesta solo cambia una nota y puede deshacerse desde el historial.' : ''}</p>`;
          return;
        }
        if (!unit) return;
        const first = readingLines(unit.primary, unit.differences[0]), second = readingLines(unit.secondary, unit.differences[1]);
        const hand = unit.staff === 1 ? 'superior (normalmente mano derecha)' : 'inferior (normalmente mano izquierda)';
        box.innerHTML = `<p class="small"><strong>Compás ${escape(measures[issue.index].oido ?? issue.index + 1)} · pentagrama ${hand}.</strong>
          ${escape(issue.message)} Compara con el original; lo resaltado es lo que no coincide.</p>
          <div class="import-grid"><div><h5>Copisteria</h5><ol>${first || '<li>Sin figuras</li>'}</ol></div>
          <div><h5>HOMR</h5><ol>${second || '<li>Sin figuras</li>'}</ol></div></div>
          <div class="import-actions"><button type="button" data-cc-primary>Es correcto lo de Copisteria</button>
          ${unit.patches?.length && !referencePdf && canPatchPitch ?
            `<button type="button" data-cc-homr>Corregir ${unit.patches.length} ${unit.patches.length === 1 ? 'altura' : 'alturas'} con HOMR, conservando la notación</button>` : ''}
          <span class="small muted">${unit.patches?.length ?
            'Solo cambiará la altura de las notas naturales alineadas con el mismo ataque y duración; articulaciones, ligaduras, digitaciones, adornos y expresiones reconocidos se conservan.' :
            'La diferencia no admite una corrección automática localizada segura. Coteja el compás y corrígelo con el editor. «Posponer» la deja para después.'}</span></div>`;
        const resolve = (fn) => act(async () => {
          if (saving) return;
          saving = true;
          update();
          try { await fn(); } finally { saving = false; }
        });
        box.querySelector('[data-cc-primary]').onclick = resolve(async () => {
          await api(`jobs/${job.id}/crosscheck-decision`, 'POST',
            { attempt: job.folder, bar: unit.bar, staff: unit.staff, decision: 'primary' });
          const done = currentIssue;
          deferred.add(done);
          currentIssue = -1;
          update();
          const pending = active(), after = pending.find((i) => i > done) ?? pending[0];
          if (after !== undefined) showIssue(after);
        });
        const adopt = box.querySelector('[data-cc-homr]');
        if (adopt) adopt.onclick = resolve(() => recheckSource('adopt-reading', { bar: unit.bar, staff: unit.staff, confirmed: true }));
      }
      function update() {
        const pending = active(), issue = reviewIssues[currentIssue];
        renderDiscrepancy(issue);
        previous.disabled = next.disabled = pending.length === 0;
        defer.disabled = saving || !issue;
        focusIssue.hidden = !Number.isInteger(issue?.event);
        focusIssue.textContent = ['transfer', 'unlink'].includes(issue?.sourceFix) ? 'Ver nota y ligadura'
          : issue?.sourceFix === 'rest' ? 'Ver silencios superpuestos' : 'Ver esta figura';
        const related = relatedTo(issue);
        relatedIssue.hidden = related.length < 2;
        proposal.hidden = !issue?.proposal || !canPatchPitch || (!!referencePdf && issue?.cause !== 'midi');
        if (!proposal.hidden) proposal.textContent = issue?.cause === 'midi'
          ? `Aplicar propuesta MIDI: ${writtenPitch(issue.proposal)}` : `Confirmar ${writtenPitch(issue.proposal)} tras cotejar`;
        restore.hidden = !deferred.size;
        restore.disabled = saving;
        if (!issue) {
          status.textContent = pending.length ? `${pending.length} incidencias localizables. Pulsa Siguiente incidencia para empezar.`
            : 'Todas las incidencias están pospuestas. Los avisos y validaciones siguen vigentes.';
          return;
        }
        const measure = measures[issue.index], page = measure.page ? ` · página ${measure.page}` : '';
        const pitch = measure.notes?.[issue.event];
        status.textContent = `${pending.indexOf(currentIssue) + 1} de ${pending.length} · ${issue.kind} · Compás ${measure.oido ?? issue.index + 1}${page}: ${pitch ? `${writtenPitch(pitch)} · ` : ''}${issue.message}${related.length > 1 ? ` (${related.length} incidencias del mismo tipo)` : ''}`;
      }
      function showIssue(i) {
        jump(reviewIssues[i]);
        currentIssue = i;
        update();
      }
      function move(direction) {
        const pending = active(), at = pending.indexOf(currentIssue);
        if (!pending.length) return;
        const i = at < 0 ? (direction > 0 ? 0 : pending.length - 1) : (at + direction + pending.length) % pending.length;
        showIssue(pending[i]);
      }
      previous.onclick = act(() => move(-1));
      next.onclick = act(() => move(1));
      focusIssue.onclick = act(() => { if (!focusIssue.hidden) showIssue(currentIssue); });
      relatedIssue.onclick = act(() => {
        const related = relatedTo(reviewIssues[currentIssue]);
        if (related.length > 1) showIssue(related[(related.indexOf(currentIssue) + 1) % related.length]);
      });
      proposal.onclick = act(async () => {
        const issue = reviewIssues[currentIssue];
        if (!issue?.proposal || proposal.hidden || pendingNote || proposal.disabled) return;
        if (!canConfirmProposal()) throw new Error('Hay cambios sin guardar. Usa el editor de figuras para conservarlos.');
        proposal.disabled = true;
        try { await recheckSource('save-note', { index: issue.index, event: issue.event, ...issue.proposal }); }
        finally { proposal.disabled = false; }
      });
      defer.onclick = act(async () => {
        if (currentIssue < 0 || saving) return;
        const postponed = currentIssue;
        saving = true;
        update();
        try {
          await api(`jobs/${job.id}/defer-incident`, 'POST', { attempt: job.folder, incident: reviewIssues[postponed].id });
        } finally {
          saving = false;
          update();
        }
        deferred.add(postponed);
        currentIssue = -1;
        update();
        const pending = active(), after = pending.find((i) => i > postponed) ?? pending[0];
        if (after !== undefined) showIssue(after);
        else restore.focus();
      });
      restore.onclick = act(async () => {
        if (saving) return;
        saving = true;
        update();
        try { await api(`jobs/${job.id}/restore-incidents`, 'POST', { attempt: job.folder }); }
        finally { saving = false; update(); }
        deferred.clear();
        update();
        next.focus();
      });
      syncIssueNavigation = (position) => {
        if (currentIssue >= 0 && positionOf(reviewIssues[currentIssue].index) !== position) {
          currentIssue = -1;
          update();
        }
      };
      update();
    }
    for (const button of pane.querySelectorAll('[data-review-issue]')) {
      const destination = draft ? q('[data-review-bar]') : q('[data-review-partial]');
      const index = Number(button.dataset.reviewIssue);
      const measure = report.measures?.[index];
      const value = draft ? measure?.oido - firstBar : index;
      if (!measure || !destination || ![...destination.options].some((option) => Number(option.value) === value)) {
        button.remove();
        continue;
      }
      button.onclick = () => {
        destination.value = value;
        destination.onchange();
        destination.focus();
      };
    }
    const documentToggle = q('[data-review-document-toggle]');
    const documentPane = q('[data-review-document]');
    const documentStatus = q('[data-review-document-status]');
    const documentImage = q('[data-review-document-image]');
    const engravingFallback = q(draft ? '[data-review-score]' : '[data-review-fragment]');
    let documentRequest = 0;
    let activeDocumentMeasure, documentSelection;
    const showDocument = () => renderDocument(activeDocumentMeasure(), documentSelection);
    function setDocumentVisible(visible) {
      documentPane.hidden = !visible;
      documentToggle.setAttribute('aria-expanded', String(visible));
      documentToggle.textContent = visible ? `Ver ${draft ? 'partitura de práctica' : 'lectura provisional'}` : 'Ver documento musical';
      q('[data-review-view]').textContent = visible ? 'Documento musical · Verovio'
        : draft ? 'Partitura de práctica' : 'Lectura provisional';
      // Keep the list of editable figures available in blocked reviews.
      if (draft) engravingFallback.hidden = visible;
      else {
        const provisional = q('[data-review-provisional-score]');
        if (provisional) provisional.hidden = visible;
      }
    }
    if (documentToggle) {
      engravingFallback.before(documentPane);
      setDocumentVisible(reviewViews.get(job.id) ?? job.pdf);
      documentToggle.onclick = () => {
        setDocumentVisible(documentPane.hidden);
        reviewViews.set(job.id, !documentPane.hidden);
        if (documentPane.hidden) {
          documentRequest++;
          documentImage.replaceChildren();
        } else void showDocument();
      };
    }
    if (!draft) {
      const selected = q('[data-review-partial]');
      const fragment = q('[data-review-fragment]'), editor = q('[data-review-note-editor]');
      const correction = q('[data-review-repair]');
      const partialForm = q('[data-review-partial-form]');
      const play = q('[data-review-draft-play]'), stop = q('[data-review-draft-stop]');
      const barActions = q('[data-review-bar-actions]');
      const issues = report.issues ?? [];
      const repairToggle = q('[data-repair-toggle]'), repairFields = q('[data-repair-fields]');
      let repairEditor;
      if (correction) barActions.append(correction);
      if (partialForm) barActions.append(partialForm);
      function showRepair(open) {
        repairFields.hidden = !open;
        repairToggle.setAttribute('aria-expanded', String(open));
      }
      if (repairToggle) repairToggle.onclick = () => showRepair(repairFields.hidden);
      const bpm = Number(job.options.tempo) || 80;
      play.onclick = act(async () => {
        const measure = report.measures?.[Number(selected?.value)];
        const { events, omitted } = previewEvents(measure?.rhythm_only ? [] : measure?.notes ?? [], bpm);
        if (!events.length) throw new Error('No hay notas con altura y duración reproducibles en este compás.');
        stopAudio();
        const token = ++audio;
        recording = true;
        const result = await sound.play(events);
        if (token !== audio) return;
        if (result.cancelled) { recording = false; throw new Error('El motor de sonido está ocupado.'); }
        const missing = omitted ? ` · ${omitted} ${omitted === 1 ? 'figura no reproducible' : 'figuras no reproducibles'}` : '';
        const truncated = measure?.notes_truncated ? ' · vista abreviada' : '';
        message(`Escuchando lectura provisional a ${bpm} BPM${missing}${truncated}.`);
        setTimeout(() => { if (token === audio) { recording = false; message(''); } }, result.endsIn * 1000);
      });
      stop.onclick = () => { stopAudio(); message(''); };
      function editNote(index, event, linked = locateSourceNote(index, event)) {
        const note = report.measures[index]?.notes?.[event];
        if (!note?.step || note.rhythm_only || report.measures[index]?.rhythm_only) return;
        const altered = ['Doble bemol', 'Bemol', 'Natural', 'Sostenido', 'Doble sostenido'];
        editor.innerHTML = `<form>
          <p class="small muted">${linked ? 'Se señala la caja del detector vinculada al reconocimiento, no una altura confirmada.'
            : original ? 'No hay una posición fiable para esta nota en el PDF. Se muestra la página correspondiente.'
              : 'No hay un PDF original abierto para este compás.'}</p>
          <div class="import-actions"><label>Nota <select name="step" aria-label="Nota">${'CDEFGAB'.split('').map((step, i) =>
            `<option value="${step}">${['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'][i]}</option>`).join('')}</select></label>
          <label>Alteración <select name="alter" aria-label="Alteración">${altered.map((text, i) => `<option value="${i - 2}">${text}</option>`).join('')}</select></label>
          <label>Octava <input name="octave" type="number" min="0" max="8" required></label></div>
          <div class="import-actions"><button type="button" data-preview-pitch>Escuchar nota</button>
          <button type="button" data-figure-midi aria-pressed="false">Tomar altura del piano MIDI</button>
          <button type="submit" class="primary">Guardar altura</button></div>
          </form>`;
        const form = editor.querySelector('form');
        form.elements.step.value = note.step;
        form.elements.alter.value = note.alter ?? '0';
        form.elements.octave.value = note.octave;
        const capture = form.querySelector('[data-figure-midi]');
        capture.onclick = () => capture.setAttribute('aria-pressed', String(capture.getAttribute('aria-pressed') !== 'true'));
        capture.addEventListener('correction-midi', ({ detail }) => {
          const step = ['C', 'C', 'D', 'D', 'E', 'F', 'F', 'G', 'G', 'A', 'A', 'B'][detail % 12];
          form.elements.step.value = step;
          form.elements.alter.value = [1, 3, 6, 8, 10].includes(detail % 12) ? '1' : '0';
          form.elements.octave.value = Math.floor(detail / 12) - 1;
          capture.setAttribute('aria-pressed', 'false');
        });
        form.querySelector('[data-preview-pitch]').onclick = act(async () => {
          const midi = previewMidi(form.elements.step.value, form.elements.octave.value, form.elements.alter.value);
          if (!Number.isInteger(midi) || midi < 21 || midi > 108) throw new Error('Elige una altura dentro del teclado para escucharla.');
          stopAudio();
          recording = true;
          await sound.play([{ t: .05, dur: .45, notes: [midi] }]);
        });
        if (!report.musicxml) form.querySelector('[type="submit"]').disabled = true;
        form.onsubmit = (eventObject) => {
          eventObject.preventDefault();
          void act(async () => {
            const values = new FormData(form);
            const submit = form.querySelector('[type="submit"]');
            if (pendingNote || submit.disabled) return;
            submit.disabled = true;
            try {
              await recheckSource('save-note', { index, event,
                step: values.get('step'), octave: Number(values.get('octave')), alter: Number(values.get('alter')) });
            } finally { submit.disabled = false; }
          })();
        };
        selectMark(event);
      }
      function selectMark(event) {
        for (const button of fragment.querySelectorAll('[data-fragment-note]')) {
          button.setAttribute('aria-pressed', String(Number(button.dataset.fragmentNote) === event));
        }
      }
      function selectFigure(index, event) {
        const note = report.measures[index]?.notes?.[event];
        if (!note || note.rhythm_only) return;
        const linked = locateSourceNote(index, event);
        const interrupted = index === report.blocked_measure && report.interrupted_ties?.[event];
        const destination = measures[index + 1]?.notes?.findIndex(({ id }) =>
          id === (interrupted?.destination ?? note.delayed_tie_stop));
        const bindTieAnchors = () => {
          for (const anchor of editor.querySelectorAll('[data-tie-anchor]')) anchor.onclick = () => {
            const end = anchor.dataset.tieAnchor === 'end', bar = end ? index + 1 : index;
            followPage(measures[bar]);
            if (!locateSourceNote(bar, end ? destination : event)) locateMeasure(bar);
          };
        };
        const tieAnchors = !original || !(destination >= 0) ? ''
          : !referencePdf && [measures[index], measures[index + 1]].every((bar) => pages.includes(bar?.page))
            ? `<div class="import-actions">
              <button type="button" data-tie-anchor="start">Ver inicio en el PDF</button>
              <button type="button" data-tie-anchor="end">Ver ${interrupted ? '' : 'posible '}destino en el PDF</button></div>`
            : `<p>El PDF no está vinculado por compás. Busca el inicio y el destino en los compases
              ${escape(measures[index].source)} y ${escape(measures[index + 1].source)} con el selector de páginas.</p>`;
        if (interrupted) {
          editor.innerHTML = `<p>El MusicXML enlaza esta nota con otra del compás ${index + 2}, pero hay un silencio entre ellas.
            Quita la ligadura solo si en el original las notas se tocan por separado. No se cambiarán el silencio ni las duraciones.</p>
            ${tieAnchors}
            <div class="import-actions"><button type="button" data-edit-tie-pitch>Editar altura</button>
              <button type="button" data-unlink-tie ${pendingRepair ? 'disabled' : ''}>Quitar ligadura tras cotejar</button></div>`;
          bindTieAnchors();
          editor.querySelector('[data-edit-tie-pitch]').onclick = () => editNote(index, event, linked);
          const submit = editor.querySelector('[data-unlink-tie]');
          submit.onclick = act(async () => {
            if (submit.disabled || pendingNote) return;
            submit.disabled = true;
            try { await recheckSource('save-repair', { index, unlinkTie: event, confirmed: true }); }
            finally { submit.disabled = false; }
          });
          selectMark(event);
          return;
        }
        if (repairEditor && index === repair.index && !note.grace) {
          const transfer = repair.tiedTransfers?.[event];
          const overlap = repair.overlappingRests?.[event];
          if ((transfer || overlap) && !unsavedRepair) {
            const other = report.measures[index].notes.find((item) => item.id === (transfer?.previous ?? overlap.covering));
            editor.innerHTML = transfer ? `<p>La nota se solapa en su voz y coincide en altura con la figura anterior de la voz ${escape(transfer.voice)}.
              Comprueba en el original que las dos notas están ligadas: la segunda no debe volver a sonar.
              ${transfer.rest ? 'Se sustituirá el silencio invisible que ocupa ese intervalo.' : ''}</p>
              <button type="button" data-confirm-source-fix>Confirmar traslado y ligadura</button>
              ${other && original ? '<button type="button" data-show-source-anchor>Localizar primera nota</button>' : ''}
              <button type="button" data-edit-transfer-pitch>Corregir altura en su lugar</button>`
              : `<p>El silencio más corto empieza junto a otro de la misma voz y queda dentro de él.
              Quita el silencio corto solo si en el original aparece el largo.</p>
              <button type="button" data-confirm-source-fix>Quitar el silencio superpuesto</button>`;
            const submit = editor.querySelector('[data-confirm-source-fix]');
            submit.onclick = act(async () => {
              if (submit.disabled || pendingNote) return;
              submit.disabled = true;
              try {
                await repairSave;
                if (unsavedRepair) throw new Error('Aplica o descarta primero el borrador en curso.');
                await recheckSource('save-repair', { index, [transfer ? 'transfer' : 'removeRest']: event, confirmed: true });
              } finally { submit.disabled = false; }
            });
            const start = editor.querySelector('[data-show-source-anchor]');
            if (start) start.onclick = () => locateSourceNote(index, other.index);
            const pitch = editor.querySelector('[data-edit-transfer-pitch]');
            if (pitch) pitch.onclick = () => editNote(index, event, linked);
            selectMark(event);
            return;
          }
          const voice = [...correction.querySelectorAll('textarea')].findIndex((input) => input.name === `${note.staff}:${note.voice}`);
          const midi = previewMidi(note.step, note.octave, note.alter);
          const wasOpen = !repairFields.hidden;
          showRepair(true);
          const found = repairEditor.selectAt(voice, note.onset, (item) =>
            Math.abs(item.dur - note.duration) < 1e-8 &&
            (note.rest ? item.rest : item.notes.some((pitch) => pitch.midi === midi)));
          if (found) {
            editor.innerHTML = tieAnchors;
            bindTieAnchors();
            selectMark(event);
            return;
          }
          const token = repair.figures?.[event];
          if (token && repairEditor.canAppendAt(voice, note.onset, token, repair.beats)) {
            editor.innerHTML = `<p class="small muted">Esta figura aún no está en la voz corregida.</p>
              <button type="button" data-restore-figure>Recuperar ${token.startsWith('[') ? 'el acorde' : note.rest ? 'el silencio' : 'la nota'} en esta voz</button>`;
            editor.querySelector('[data-restore-figure]').onclick = () => {
              if (!repairEditor.appendAt(voice, note.onset, token, repair.beats)) {
                message('La voz ha cambiado y la figura ya no encaja en su posición original.');
                return;
              }
              editor.replaceChildren();
            };
            selectMark(event);
            return;
          }
          if (note.rest) {
            message('No hay una figura equivalente en esa voz del borrador. Selecciona la figura desde los controles del compás.');
            return;
          }
          showRepair(wasOpen);
        }
        editNote(index, event, linked);
        if (tieAnchors) {
          editor.insertAdjacentHTML('afterbegin', tieAnchors);
          bindTieAnchors();
        }
      }
      function showFragment(index) {
        const notes = report.measures[index]?.notes ?? [];
        const editRests = index === repair?.index;
        editor.replaceChildren();
        fragment.innerHTML = notes.length ? `<p class="small muted">${editRests ?
          'Selecciona una figura para editarla o recuperarla en su voz.' : 'Selecciona una nota para corregir su altura.'}</p>
          <div data-review-provisional-score ${documentPane && !documentPane.hidden ? 'hidden' : ''}>${draftStaff(notes, new Set(issues.filter((issue) => issue.index === index).map((issue) => issue.event)), editRests)}</div>
          <div class="import-fragment" aria-label="Figuras detectadas">${notes.map((note, i) => {
            if (note.superseded) return '';
            const marked = issues.some((issue) => issue.index === index && issue.event === i);
            return `<button type="button" data-fragment-note="${i}" data-problem="${marked}" aria-pressed="false"
              ${canSelectProvisional(note, editRests) ? '' : 'disabled'}><strong>${escape(writtenPitch(note))}</strong><small>${escape(figureLabel(note))} · ${escape(note.staff)}:${escape(note.voice)}</small></button>`;
          }).join('')}</div>` : '<p>No hay figuras reconocidas en este compás.</p>';
        fragment.onclick = (event) => {
          const button = event.target.closest('[data-fragment-note]');
          if (button) selectFigure(index, Number(button.dataset.fragmentNote));
        };
        fragment.onkeydown = (event) => {
          if (!['Enter', ' '].includes(event.key) || !event.target.matches('svg [data-fragment-note]')) return;
          event.preventDefault();
          selectFigure(index, Number(event.target.dataset.fragmentNote));
        };
        const issue = issues.find((item) => item.index === index);
        if (issue) editNote(index, issue.event);
        else {
          const ties = Object.keys(index === report.blocked_measure ? report.interrupted_ties ?? {} : {});
          if (ties.length === 1) selectFigure(index, Number(ties[0]));
          else locateMeasure(index);
        }
      }
      activeDocumentMeasure = () => measures[Number(selected?.value)] ?? { index: 0 };
      documentSelection = (measure, source) => {
        const note = measure.notes?.[source];
        if (!note || note.superseded || !canSelectProvisional(note, measure.index === repair?.index)) return null;
        return () => selectFigure(measure.index, source);
      };
      if (selected) {
        selected.value = report.blocked_measure ?? Math.max(0, report.measures.length - 1);
        selected.onchange = () => {
          stopAudio();
          const index = Number(selected.value);
          syncIssueNavigation(index);
          followPage(report.measures[index]);
          showOriginal(index);
          showFragment(index);
          if (documentPane && !documentPane.hidden) void showDocument();
          if (correction) correction.hidden = index !== repair.index;
          if (partialForm) partialForm.hidden = index !== report.partial_candidate.index;
          play.disabled = report.measures[index]?.rhythm_only || !previewEvents(report.measures[index]?.notes ?? [], bpm).events.length;
        };
        selected.onchange();
      } else {
        play.disabled = true;
        if (documentPane && !documentPane.hidden) void showDocument();
      }
      if (selected) setupIssueNavigation(({ index, event }) => {
        selected.value = index;
        selected.onchange();
        if (Number.isInteger(event)) selectFigure(index, event);
      }, Number(selected.value));
      const meter = q('[data-review-retry]').elements.meter;
      meter.value = Number.isInteger(job.options.meter) ? `${job.options.meter}/4` : job.options.meter ?? '';
      q('[data-review-retry]').elements.key.value = job.options.key ?? '';
      if (partialForm) partialForm.onsubmit = (e) => {
        e.preventDefault();
        return act(async () => {
          if (unsavedRepair) throw new Error('Aplica o descarta el borrador de figuras antes de confirmar un compás parcial.');
          await api(`jobs/${job.id}/save-partial`, 'POST', {
            attempt: job.folder, index: report.partial_candidate.index, confirmed: q('[data-partial-confirm]').checked,
          });
          await refreshJobs();
          await renderReview(jobs.find((row) => row.id === job.id));
          message('Compás parcial confirmado. Reintenta para comprobar toda la partitura.');
        })();
      };
      if (correction) {
        const draftStatus = q('[data-repair-draft-status]'), discardDraft = q('[data-discard-repair-draft]');
        const inputs = [...correction.querySelectorAll('textarea')];
        const repairData = () => ({ attempt: job.folder, index: repair.index,
          voices: Object.fromEntries(inputs.map(({ name, value }) => [name, value])) });
        let revision = 0;
        const markEdited = () => {
          unsavedRepair = true;
          syncMeasureHistory(jobs.find((row) => row.id === job.id));
          q('[data-repair-confirm]').checked = false;
          discardDraft.hidden = false;
          draftStatus.textContent = 'Guardando borrador…';
          const version = ++revision;
          const data = repairData();
          repairSave = repairSave.then(async () => {
            if (version !== revision) return;
            await api(`jobs/${job.id}/save-repair-draft`, 'POST', data);
            if (version === revision) draftStatus.textContent = 'Borrador guardado. Aún no está aplicado.';
          }).catch((error) => {
            if (version === revision) draftStatus.textContent = `No se pudo guardar el borrador: ${error.message}`;
          });
        };
        repairEditor = mountCorrection(q('[data-correction]'), inputs.map((input) => ({
          input, label: input.labels[0].textContent.trim(), staff: input.name.slice(0, 1),
        })), markEdited, message);
        for (const input of inputs) input.addEventListener('input', markEdited);
        const writeRepair = async (action, data, finish) => {
          if (correction.inert) return;
          correction.inert = true;
          try {
            await repairSave;
            await api(`jobs/${job.id}/${action}`, 'POST', data);
            await finish();
          } finally { correction.inert = false; }
        };
        correction.onsubmit = (event) => {
          event.preventDefault();
          void act(() => writeRepair('save-repair', { ...repairData(), confirmed: q('[data-repair-confirm]').checked }, async () => {
            unsavedRepair = false;
            discardDraft.hidden = true;
            draftStatus.textContent = '';
            await refreshJobs();
            syncMeasureHistory(jobs.find((row) => row.id === job.id));
            message('Corrección guardada. Reintenta para comprobar toda la partitura.');
          }))();
        };
        discardDraft.onclick = act(() => writeRepair('discard-repair-draft', { attempt: job.folder }, () => renderReview(job)));
      }
      const discard = q('[data-review-discard]');
      if (discard) discard.onclick = act(async () => {
        await repairSave;
        await api(`jobs/${job.id}/discard-repair`, 'POST', { attempt: job.folder });
        await refreshJobs();
        const latest = jobs.find((row) => row.id === job.id);
        await renderReview(latest);
        message('Correcciones de compás descartadas. El archivo original no ha cambiado.');
      });
      q('[data-review-retry]').onsubmit = act(async (event) => {
        if (unsavedRepair) throw new Error('Aplica o descarta el borrador de figuras antes de reintentar.');
        const form = event.target, values = new FormData(form);
        if ((report.source_parts ?? report.parts)?.length > 1 && !pickedParts(form, report)) throw new Error('Elige la parte o las dos partes de piano del original.');
        await api(`jobs/${job.id}/start`, 'POST', { part: (report.source_parts ?? report.parts)?.length > 1 ? pickedParts(form, report) : values.get('part'), meter: meterValue(values.get('meter')),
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
    const partsButton = q('[data-review-parts]');
    if (partsButton) partsButton.onclick = act(async () => {
      if (partsButton.disabled) return;
      await saveQueue;
      if (JSON.stringify(changes()) !== savedChanges) throw new Error('Guarda los cambios del borrador antes de cambiar las partes.');
      const part = pickedParts(q('[data-part-review]'), report);
      if (!part) throw new Error('Elige la parte o las dos partes de piano.');
      partsButton.disabled = true;
      try {
        await api(`jobs/${job.id}/reanalyze`, 'POST', { attempt: job.folder, part });
        setup();
        await refreshJobs();
        message('Nueva revisión en cola con las partes elegidas. El borrador anterior no ha cambiado.');
      } finally { partsButton.disabled = false; }
    });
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
    const openedVoices = Object.fromEntries(Object.entries(voices).map(([key, bars]) => [key, [...bars]]));
    const bar = q('[data-review-bar]');
    let current = Math.min(selectedBar ?? 0, count - 1);
    bar.value = current;
    const coverage = new Set(verifiedBars);
    const verifyBar = q('[data-review-verify-bar]'), nextBar = q('[data-review-next-bar]');
    function showCoverage() {
      const verified = coverage.has(current);
      verifyBar.textContent = verified ? 'Quitar confirmación del compás' : 'Confirmar cotejo del compás';
      nextBar.disabled = current === count - 1;
      q('[data-review-coverage]').textContent = `${coverage.size} de ${count} compases cotejados · ${verified ? 'Compás confirmado' : 'Pendiente de cotejo'}`;
    }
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
        ${numberField('Inicio de primera casilla (opcional)', 'repeat-first-ending', mark.firstEnding ?? '')}
        ${numberField('Fin de segunda casilla (opcional)', 'repeat-second-ending', mark.secondEndingEnd ?? '')}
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
        ...(row.querySelector('[data-repeat-first-ending]').value !== '' && { firstEnding: fieldNumber(row, 'repeat-first-ending') }),
        ...(row.querySelector('[data-repeat-second-ending]').value !== '' && { secondEndingEnd: fieldNumber(row, 'repeat-second-ending') }),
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
    canConfirmProposal = () => JSON.stringify(changes()) === savedChanges;
    let figuresPending = Boolean(pendingFigures);
    let saveQueue = Promise.resolve();
    let history = figureHistory, changingHistory = false;
    const historyControls = q('[data-figure-history-controls]');
    const historyButtons = [...historyControls.querySelectorAll('[data-figure-history]')];
    function showFigureHistory() {
      historyControls.hidden = !history?.revision;
      for (const button of historyButtons) {
        button.disabled = figuresPending || changingHistory || !history?.[button.dataset.figureHistory];
        button.title = figuresPending ? 'Termina primero las figuras en curso.' : '';
      }
    }
    showFigureHistory();
    for (const button of historyButtons) button.onclick = act(async () => {
      if (button.disabled) return;
      changingHistory = true;
      showFigureHistory();
      const direction = button.dataset.figureHistory;
      try {
        await saveQueue;
        if (figuresPending || JSON.stringify(changes()) !== savedChanges) {
          throw new Error('Guarda o termina las figuras en curso antes de usar el historial.');
        }
        pane.inert = true;
        try {
          await api(`jobs/${job.id}/figure-history`, 'POST', { attempt: job.folder, revision: history.revision, direction });
          if (!pane.contains(form) || !dialog.open) return;
          await openReview(job, current);
        } finally { pane.inert = false; }
        const focus = pane.querySelector(`[data-figure-history="${direction === 'undo' ? 'redo' : 'undo'}"]`);
        focus?.focus();
        message(direction === 'undo' ? 'Edición de figuras deshecha.' : 'Edición de figuras rehecha.');
      } finally {
        changingHistory = false;
        showFigureHistory();
      }
    });
    function queueSave(write) {
      const request = saveQueue.then(write);
      saveQueue = request.catch(() => {});
      return request;
    }
    function persistEdits(edits) {
      const content = JSON.stringify(edits);
      return queueSave(async () => {
        if (content !== savedChanges || figuresPending) {
          const { verifiedBars, figureHistory } = await api(`jobs/${job.id}/save`, 'POST', { attempt: job.folder, edits });
          savedChanges = content;
          figuresPending = false;
          history = figureHistory;
          showFigureHistory();
          coverage.clear();
          for (const bar of verifiedBars) coverage.add(bar);
          showCoverage();
          if (documentPane && !documentPane.hidden && pane.contains(form)) void showDocument();
        }
      });
    }
    let editableFragment;
    const editor = mountCorrection(q('[data-correction]'), fields.map((input) => ({
      input, label: voiceFields.find(([key]) => key === input.dataset.voice)[1], staff: input.dataset.voice.slice(0, 2),
    })), () => {
      stopAudio();
      locateSourceNote(current);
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
          showFigureHistory();
          coverage.clear();
          showCoverage();
        }).then(() => notify(`${error.message} · Figuras en curso guardadas. La partitura muestra la última versión válida.`))
          .catch((failure) => { if (pane.contains(form)) message(`No se guardaron las figuras: ${failure.message}`); });
        return;
      }
      message('Guardando el borrador…');
      void persistEdits(edits).then(() => notify('Borrador guardado automáticamente. Falta el cotejo musical.'))
        .catch((error) => { if (pane.contains(form)) message(`No se guardó el borrador: ${error.message}`); });
    }, message);
    activeDocumentMeasure = () => measures.find((m) => m.oido === firstBar + current) ?? {};
    documentSelection = (measure, source) => {
      if (!findPracticeFigure(measure, source)) return null;
      return () => {
        const match = findPracticeFigure(measure, source);
        if (!match || !editor.select(match.staff, match.ordinal, match.member)) {
          documentStatus.textContent = 'La figura ya no coincide con el editor. Revisa la partitura de práctica.';
          return false;
        }
        if (!locateSourceNote(measure.index, source, true)) locateMeasure(measure.index);
        return true;
      };
    };
    async function renderDocument(measure, selectFigure) {
      const request = ++documentRequest;
      const isCurrent = () => request === documentRequest && dialog.open &&
        pane.contains(documentPane) && !documentPane.hidden;
      documentImage.replaceChildren();
      documentStatus.textContent = 'Grabando el MusicXML guardado…';
      try {
        if (!Number.isInteger(measure?.index)) throw new Error('Este compás no tiene un vínculo con el MusicXML.');
        const params = new URLSearchParams({ attempt: job.folder, measure: measure.index });
        const result = await api(`jobs/${job.id}/engraving?${params}`);
        if (!isCurrent()) return;
        const blob = URL.createObjectURL(new Blob([result.svg], { type: 'image/svg+xml' }));
        const img = document.createElement('img');
        img.alt = `Página ${result.page} del MusicXML guardado`;
        const boxes = result.hitboxes.map(({ box }) => box);
        img.addEventListener('load', () => {
          URL.revokeObjectURL(blob);
          if (!isCurrent() || !boxes.length) return;
          const top = Math.min(...boxes.map(([, y]) => y));
          const bottom = Math.max(...boxes.map(([, y, , h]) => y + h));
          const height = img.getBoundingClientRect().height;
          documentImage.scrollTop = Math.min(top * height, (top + bottom) * height / 2 - documentImage.clientHeight / 2);
        }, { once: true });
        img.addEventListener('error', () => {
          URL.revokeObjectURL(blob);
          if (isCurrent()) documentStatus.textContent = 'No se pudo mostrar el grabado. Usa la otra vista para continuar.';
        }, { once: true });
        documentStatus.textContent = result.unmaterializedMeasures.length || result.hasProjectionEdits
          ? 'El documento no incorpora todos los ajustes de práctica o las correcciones en curso.'
          : result.warnings ? 'El grabador comunicó incidencias. Coteja este documento con el original.'
            : 'MusicXML guardado. Las figuras vinculadas se pueden seleccionar.';
        if (!result.located) documentStatus.textContent += ' No se pudo ubicar el compás: se muestra la primera página.';
        const sheet = document.createElement('div');
        sheet.className = 'import-document-sheet';
        const overlapChoices = document.createElement('div');
        overlapChoices.className = 'import-actions';
        const hits = result.hitboxes.flatMap(({ id, box }) => {
          const source = measure.notes?.findIndex((note) => note.id === id);
          const select = selectFigure(measure, source);
          if (!select) return [];
          const note = measure.notes[source];
          const label = `${note.rest ? 'Silencio' : writtenPitch(note)} · pentagrama ${note.staff}, voz ${note.voice}`;
          return [{ id, box, label, select }];
        });
        function selectHit(hit) {
          if (hit.select() !== false) documentStatus.textContent = `Seleccionada: ${hit.label}.`;
        }
        for (const hit of hits) {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'import-document-hit';
          button.dataset.figureId = hit.id;
          button.setAttribute('aria-label', hit.label);
          button.title = hit.label;
          const [x, y, w, h] = hit.box;
          Object.assign(button.style, { left: `${100 * x}%`, top: `${100 * y}%`, width: `${100 * w}%`, height: `${100 * h}%` });
          button.onclick = (event) => {
            overlapChoices.replaceChildren();
            const rect = sheet.getBoundingClientRect();
            const px = (event.clientX - rect.left) / rect.width, py = (event.clientY - rect.top) / rect.height;
            const candidates = event.detail ? hits.filter(({ box: [l, t, bw, bh] }) =>
              px >= l && px <= l + bw && py >= t && py <= t + bh) : [];
            if (candidates.length < 2) return selectHit(hit);
            documentStatus.textContent = 'Hay varias figuras en este punto. Elige cuál quieres editar.';
            for (const candidate of candidates) {
              const choice = document.createElement('button');
              choice.type = 'button';
              choice.textContent = candidate.label;
              choice.onclick = () => { overlapChoices.replaceChildren(); selectHit(candidate); };
              overlapChoices.append(choice);
            }
            overlapChoices.firstElementChild.focus();
          };
          sheet.append(button);
        }
        img.src = blob;
        sheet.prepend(img);
        documentImage.replaceChildren(sheet, overlapChoices);
      } catch (error) {
        if (isCurrent()) documentStatus.textContent = error.message;
      }
    }
    function findPracticeFigure(measure, source) {
      if (!Number.isInteger(source) || source < 0) return null;
      const matches = fields.flatMap(({ dataset: { voice } }, staff) => {
        if (changedSourceBars?.[voice]?.includes(current) || voices[voice][current] !== openedVoices[voice][current]) return [];
        return (measure.figure_sources?.[voice] ?? []).flatMap((identity, ordinal) => {
          if (identity === source) return [{ staff, ordinal }];
          if (Array.isArray(identity) && identity.includes(source)) {
            const member = measure.notes?.[source];
            if (member?.step && !member.rest) return [{ staff, ordinal, member }];
          }
          return [];
        });
      });
      return matches.length === 1 ? matches[0] : null;
    }
    function updateScore() {
      editableFragment = null;
      showOriginal(current);
      followPage(report.measures?.find((m) => m.oido === firstBar + current));
      const song = validateSong({ ...draft, ...changes() });
      const compiled = compilePiece(songPiece(song));
      const cut = barExtract(compiled, current, Math.min(current + 3, compiled.bars - 1), { restartTies: true });
      const notation = barExtract(compiled, current, current, { restartTies: true });
      q('[data-review-score]').innerHTML = pieceSVG(notation, { width: 640, maxBars: 1, editEvents: true });
      editableFragment = notation;
      if (documentPane && !documentPane.hidden) void showDocument();
      return cut;
    }
    q('[data-review-score]').onclick = act((event) => {
      const group = event.target.closest('[data-figure-staff]');
      if (!group) return;
      if (!editableFragment) throw new Error('Corrige primero la edición en curso o deshaz el cambio.');
      const staff = Number(group.dataset.figureStaff);
      const events = editableFragment.staves[staff].events;
      const figure = events[Number(group.dataset.figureIndex)];
      const ordinal = events.filter((entry) => entry.bar === figure.bar && entry.index < figure.index).length;
      if (figure.bar) {
        stopAudio();
        readBar();
        current += figure.bar;
        bar.value = current;
        syncIssueNavigation(current);
        showBar();
        editor.reset();
        updateScore();
      }
      editor.select(staff, ordinal);
      const key = fields[staff].dataset.voice;
      const measure = report.measures?.find((m) => m.oido === firstBar + current);
      const source = !changedSourceBars?.[key]?.includes(current) && voices[key][current] === openedVoices[key][current]
        ? measure?.figure_sources?.[key]?.[ordinal] : null;
      if (Number.isInteger(measure?.index)) locateSourceNote(measure.index, source, true);
    });
    bar.onchange = act(() => {
      try { readBar(); } catch (error) { bar.value = current; throw error; }
      stopAudio();
      current = Number(bar.value);
      syncIssueNavigation(current);
      showBar();
      editor.reset();
      message('');
      updateScore();
      locateMeasure(activeDocumentMeasure().index);
      showCoverage();
    });
    nextBar.onclick = () => { bar.value = current + 1; bar.onchange(); };
    verifyBar.onclick = act(async () => {
      if (verifyBar.disabled) return;
      verifyBar.disabled = true;
      try {
        await saveQueue;
        if (figuresPending || JSON.stringify(changes()) !== savedChanges) {
          throw new Error('Guarda las correcciones válidas antes de confirmar el compás.');
        }
        const index = current, verified = !coverage.has(index);
        await api(`jobs/${job.id}/verify-bar`, 'POST', { attempt: job.folder, bar: index, verified });
        if (verified) coverage.add(index);
        else coverage.delete(index);
        showCoverage();
      } finally { verifyBar.disabled = false; }
    });
    const checkChanges = q('[data-review-update]'), saveDraft = q('[data-review-save]');
    const saveStatus = q('[data-review-save-status]');
    let formRevision = 0;
    function showSaveStatus(state, text) {
      saveStatus.dataset.state = state;
      saveStatus.textContent = text;
      if (pane.contains(form)) message(text);
    }
    form.oninput = (event) => {
      if (event.target.matches('[data-voice]')) locateSourceNote(activeDocumentMeasure().index);
      if (event.target !== form.elements.approved) {
        form.elements.approved.checked = false;
        formRevision++;
        saveStatus.textContent = '';
      }
    };
    checkChanges.onclick = () => {
      try {
        updateScore();
        showSaveStatus('valid', 'Cambios válidos. Falta el cotejo musical.');
      } catch (error) {
        showSaveStatus('error', error.message);
      }
    };
    saveDraft.onclick = async () => {
      if (saveDraft.disabled) return;
      saveDraft.disabled = checkChanges.disabled = true;
      const revision = formRevision;
      try {
        updateScore();
        showSaveStatus('saving', 'Guardando borrador…');
        await persistEdits(changes());
        showSaveStatus('saved', formRevision === revision ? 'Borrador guardado. No se ha añadido a la biblioteca.'
          : 'Borrador guardado. Hay cambios más recientes sin guardar.');
      } catch (error) {
        showSaveStatus('error', `No se pudo guardar el borrador: ${error.message}`);
      } finally {
        saveDraft.disabled = checkChanges.disabled = false;
      }
    };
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
    locateMeasure(activeDocumentMeasure().index);
    showCoverage();
    setupIssueNavigation(({ index, event }) => {
      readBar();
      stopAudio();
      current = positionOf(index);
      bar.value = current;
      showBar();
      editor.reset();
      message('');
      updateScore();
      if (Number.isInteger(event)) {
        const match = findPracticeFigure(report.measures[index], event);
        if (match) editor.select(match.staff, match.ordinal, match.member);
        if (!locateSourceNote(index, event)) locateMeasure(index);
      } else locateMeasure(index);
      showCoverage();
    }, current);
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
      await Promise.all([refreshSources(), refreshJobs(true)]);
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
    comparisonParent = undefined;
    dialog.classList.remove('import-comparison-open');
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
  $('midi-files').onchange = act(async () => {
    const files = [...$('midi-files').files];
    $('midi-files').value = '';
    let first;
    const errors = [];
    for (const file of files) {
      message(`Abriendo MIDI ${file.name}…`);
      try { const source = await api(`sources?name=${encodeURIComponent(file.name)}`, 'POST', file); first ??= source.id; }
      catch (e) { errors.push(`${file.name}: ${e.message}`); }
    }
    await refreshSources();
    if (first) $('midi-source').value = first;
    message(errors.join(' · ') || (first ? 'MIDI validado y asociado al PDF seleccionado.' : ''));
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
        ...(fields.midiSource && { midiSource: fields.midiSource }),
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
    else if (action === 'comparison-back') {
      comparisonParent = undefined;
      await refreshJobs(true);
    }
    else if (action === 'restore-experiment' || action === 'hide-experiment') {
      await api(`jobs/${id}/hide-experiment`, 'POST', { hidden: action === 'hide-experiment' });
      await refreshJobs(true);
    }
    else if (action === 'compare' || action === 'new-comparison') {
      const engines = await api('engines');
      const missing = Object.keys(engineNames).filter((engine) => !engines[engine]).map((engine) => engineNames[engine]);
      if (missing.length) throw new Error(`No se inició la comparación: faltan motores locales (${missing.join(', ')}).`);
      comparisonParent = id;
      const current = jobs.find((job) => job.id === id);
      const exists = jobs.some((job) => job.compare && (job.compare.parent === id ||
        (!job.compare.parent && job.source === current.source && JSON.stringify(job.selected) === JSON.stringify(current.selected))));
      if (!exists || action === 'new-comparison') await api(`jobs/${id}/compare`, 'POST', { newRun: action === 'new-comparison' });
      await refreshJobs(true);
    }
    else { await api(`jobs/${id}/${action}`, 'POST', {}); await refreshJobs(); }
  });
}
