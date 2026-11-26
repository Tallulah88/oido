import { EXERCISES, TONICS } from './exercises.js';
import { noteName, pcName, pc, median } from './theory.js';
import { recordAnswer, recordExposure, trialKind, evidenceSummary, itemHistory, learningContext, pickItem, masteryStatus, setLevel, todayKey, streak } from './progress.js';
import { dueItems, practiceScope, practiceItems, practicePlan, practiceAdvice } from './practice.js';
import { scoreSVG } from './notation.js';
import { SampleEngine, PianoteqEngine, LiveEngine, MidiOutEngine } from './audio.js';
import { Midi } from './midi.js';
import { Keyboard, computerKeyToMidi } from './keyboard.js';
import { DEFAULTS } from './model.js';
import { BLOCKS, ENGINES, GAIN_DB, MAX_PROFILES, normalizeProfile, matchPort, browserOutput, describe, formatDb } from './audio-profile.js';
import { ProgressStore } from './store.js';

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => `${Math.round(x * 100)} %`;
const escapeHtml = (text) => String(text).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
/** What the user sees for an item: raw hits for the first few answers, then recent (last 10) accuracy. */
const itemShown = (st) => {
  if (!st?.n) return { text: 'nuevo', acc: 0 };
  const last = (st.independentHist ?? []).slice(-10);
  if (!last.length) return { text: 'sin datos independientes', acc: 0 };
  const acc = last.reduce((a, b) => a + b, 0) / last.length;
  return { text: last.length < 4 ? `${last.reduce((a, b) => a + b, 0)}/${last.length}` : pct(acc), acc };
};

// ───────────────────────── persistence ─────────────────────────
const notice = (id, message) => { const el = $(id); el.textContent = message; el.classList.toggle('hidden', !message); };
const store = new ProgressStore((message) => notice('#save-notice', message));
const S = () => store.data.settings;
/** The active audio output profile (model.js guarantees at least one and a valid id). */
const active = () => S().profiles.find((p) => p.id === S().profile) ?? S().profiles[0];
/** Replace a stored profile by id; false when it no longer exists (deleted or reloaded meanwhile). */
const setProfile = (p) => { const list = S().profiles, i = list.findIndex((x) => x.id === p.id); if (i < 0) return false; list[i] = normalizeProfile(p, p.id); return true; };

// ───────────────────────── sound ─────────────────────────
const RETRY_MS = [2000, 5000, 10000, 30000];
const sound = {
  pianoteq: new PianoteqEngine((e) => {
    if (sound.busy) return;
    notice('#sound-notice', `Se interrumpió Pianoteq (${e.message}). Recuperando el sonido…`);
    recoverSound();
  }),
  direct: new LiveEngine((e) => {
    if (sound.busy || sound.current !== sound.direct) return;
    sound.fail(e.message);
    notice('#sound-notice', `Se interrumpió Pianoteq en vivo (${e.message}). Recuperando el sonido…`);
    recoverSound();
  }),
  samples: null,
  samplesLoading: null,
  instrument: null, // MIDI-out engine: a MIDI instrument's own sound
  current: null,
  name: '',
  profileId: '', // the profile the current engine was chosen for
  problem: '', // why the chosen output could not be used (shown under the pill)
  failure: '', failures: 0, retryAt: 0, retryTimer: null,
  degraded: false, // the low-latency engine is wanted and installed but is not the one sounding
  nativePorts: [],
  irs: [], // available speaker corrections [{url, name, builtin}]
  async loadIrs() {
    try {
      const r = await fetch('/api/ir', { signal: AbortSignal.timeout(4000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.irs = await r.json();
    } catch (e) { notice('#sound-notice', `No se pudieron consultar las correcciones (${e.message}).`); }
    return this.irs;
  },
  loadSamples() {
    if (!this.samplesLoading) {
      this.samples ??= new SampleEngine(undefined, (e) => {
        notice('#sound-notice', e.message);
        recoverSound();
      });
      this.samples.gainDb = active().gainDb;
      this.samples.loaded = this.samples.buffers.size;
      this.samplesLoading = this.samples.load([...Array(49)].map((_, i) => 36 + i), () => updatePills()).catch((e) => {
        this.samplesLoading = null; notice('#sound-notice', `No se pudo cargar el sonido: ${e.message}`); throw e;
      });
    }
    return this.samplesLoading;
  },
  outputs: [],
  /** Browser audio outputs with labels (labels need a media permission already granted in the app's browser profile). */
  async listOutputs(ask = false) {
    let devs = await navigator.mediaDevices.enumerateDevices();
    if (ask && !devs.some((d) => d.kind === 'audiooutput' && d.label)) {
      try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); } catch {}
      devs = await navigator.mediaDevices.enumerateDevices();
    }
    this.outputs = devs.filter((d) => d.kind === 'audiooutput' && d.label && !['default', 'communications'].includes(d.deviceId));
    return this.outputs;
  },
  browserDevice(p = active()) { return browserOutput(this.outputs, p); },
  choose(options = {}) {
    clearTimeout(gainTimer);
    const revision = this.choiceRevision = (this.choiceRevision ?? 0) + 1;
    const valid = () => revision === this.choiceRevision;
    const previous = this.choosing ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      if (!valid()) return;
      this.busy = true;
      try { await this._choose(options, valid); }
      catch (e) { if (valid()) this.problem = e.message; throw e; }
      finally { this.busy = false; }
    });
    this.choosing = next;
    return next;
  },
  async select(engine, name, profileId = active().id) {
    if (this.current !== engine || this.name !== name || this.profileId !== profileId) {
      this.playGeneration = (this.playGeneration ?? 0) + 1;
      if (this.samples && this.current === this.samples) this.samples.pre.gain.value = 0;
      await this.current?.stopAll(true);
    }
    this.current = engine; this.name = name; this.profileId = profileId;
  },
  /** A failed low-latency attempt waits 2, 5, 10 and then 30 s before the next automatic try. */
  fail(message) {
    this.failure = message;
    const wait = RETRY_MS[Math.min(this.failures, RETRY_MS.length - 1)];
    this.failures++;
    this.retryAt = Date.now() + wait;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.retryDue(), wait);
  },
  succeeded() { this.failure = ''; this.failures = 0; this.retryAt = 0; clearTimeout(this.retryTimer); },
  retryNow() { this.retryAt = 0; clearTimeout(this.retryTimer); },
  /** Never swaps the engine in the middle of a question: an active session picks it up before its next question. */
  retryDue() {
    if (trainer.active || this.switching) { this.routeDirty = true; return; }
    recoverSound();
  },
  /** Whether a better engine may be ready now (checked between questions). */
  upgradeDue() {
    const p = active();
    if (p.engine === 'midi' || this.current === this.direct) return false;
    if (p.engine === 'live' && this.failures) return Date.now() >= this.retryAt;
    return p.engine === 'standalone' && this.current !== this.pianoteq && this.pianoteq.ready;
  },
  /** Host-side MIDI input for a profile: the host reads the instrument directly, without the browser relay. */
  routing(p = active()) {
    const web = midi.inputs[0]?.name;
    if (web) {
      const port = matchPort(web, this.direct.info.midiPorts);
      this.nativePorts = port ? [port] : [];
    }
    return { inputs: p.monitor ? this.nativePorts : [], ignoreCC: S().pedalControls ? [66, 67] : [] };
  },
  routingKey(p) { return JSON.stringify(this.routing(p)); },
  async startLive(p, detect, valid) {
    if (Date.now() < this.retryAt) return false;
    await this.direct.refresh();
    if (this.direct.info.available === false) return false;
    try {
      if (p.correction && !p.device) throw new Error('Elige un dispositivo explícito antes de aplicar una corrección');
      if (detect || !p.device) {
        const found = await this.direct.detect(midi.hints, p);
        if (!valid()) return false;
        this.detection = { ...found, profileId: p.id };
        if (!found.best) throw new Error(found.results.length ? 'ninguna salida funcionó sin cortes; elige otra en Ajustes' : 'no encuentro una salida adecuada; elígela en Ajustes');
        const { api, device, block, exclusive, rate } = found.best;
        p = normalizeProfile({ ...active(), api, device, block, exclusive, rate: rate ?? p.rate }, p.id);
        if (!setProfile(p)) return false;
        store.save();
        await this.direct.refresh();
      }
      if (!valid()) return false;
      await this.direct.configure({ profile: p, midi: this.routing(p) });
      if (!valid()) { await this.direct.deactivate(); return false; }
      // The slider may have changed while configure was in flight. Its persisted value wins.
      while (valid() && active().gainDb !== p.gainDb) {
        p = { ...p, gainDb: active().gainDb };
        const result = await this.direct.setGain(p.gainDb);
        if (!result.applied) throw new Error('La configuración cambió antes de aplicar su ganancia');
      }
      if (!valid()) { await this.direct.deactivate(); return false; }
      this.succeeded();
      await this.select(this.direct, p.name, p.id);
      return true;
    } catch (error) {
      this.fail(error.message);
      return false;
    }
  },
  liveProblem() {
    const seconds = Math.max(1, Math.round((this.retryAt - Date.now()) / 1000));
    const strict = S().strictLatency;
    return `Pianoteq en vivo no disponible (${this.failure}). ${strict
      ? 'Modo de baja latencia: lo que tocas no se monitoriza con un motor más lento; los ejercicios suenan con muestras.'
      : 'Suena con muestras, con más latencia.'} Reintento automático en ${seconds} s; pulsa el indicador de sonido para reintentar ya.`;
  },
  async _choose({ detect = false } = {}, valid = () => true) {
    let p = { ...active() };
    this.problem = this.routeNotice || ''; this.routeNotice = ''; this.degraded = false;
    await this.select(null, '', p.id);
    if (!valid()) return;
    if (p.engine === 'midi') {
      await this.direct.deactivate();
      await this.pianoteq.deactivate();
      const out = midi.findOutput(S().midiIn || undefined);
      if (out) {
        if (this.instrument?.output !== out) this.instrument = new MidiOutEngine(out);
        await this.select(this.instrument, p.name, p.id); return;
      }
      throw new Error('El instrumento MIDI no está conectado; no se cambiará a otra salida automáticamente.');
    }
    if (p.engine === 'live') {
      if (await this.startLive(p, detect, valid)) return;
      if (!valid()) return;
      p = { ...active() };
      if (this.direct.info.available !== false) { this.degraded = true; this.problem = this.liveProblem(); }
    }
    await this.direct.deactivate();
    if (!valid()) return;
    if (p.engine === 'standalone') {
      await this.pianoteq.refresh();
      if (!this.pianoteq.ready) await this.pianoteq.activate().catch(() => {});
      if (!valid()) return;
      if (this.pianoteq.ready) { await this.select(this.pianoteq, 'Pianoteq', p.id); return; }
      this.problem = 'Pianoteq como aplicación no está disponible; se intentan muestras con la salida y ganancia del perfil.';
    } else await this.pianoteq.deactivate();
    if (!valid()) return;
    // Never use a default/brand-matched endpoint in place of an explicitly selected output.
    let sink = null;
    await this.listOutputs(false);
    if (p.device) {
      sink = this.browserDevice(p);
      if (!sink) throw new Error(`No puedo identificar «${p.device}» de forma inequívoca en el navegador. Elige su salida WASAPI exacta para usar muestras; no se enviará sonido a otra salida.`);
    }
    if (p.correction && !sink) throw new Error('La corrección requiere una salida explícita; no se aplicará a la salida predeterminada de Windows.');
    await this.loadSamples();
    if (!valid()) return;
    await this.samples.configureOutput({ deviceId: sink?.deviceId ?? '', correction: p.correction, gainDb: active().gainDb });
    if (!valid()) { this.samples.pre.gain.value = 0; return; }
    this.samples.gainDb = active().gainDb;
    if (this.samples.synthetic && !this.problem) this.problem = 'No hay muestras de Pianoteq instaladas: suena un piano sintético básico. Consulta el README para obtener un sonido realista.';
    await this.select(this.samples, this.samples.synthetic ? 'Sonido básico' : p.engine === 'samples' ? p.name : 'Muestras', p.id);
  },
  async play(events) {
    if (this.busy || this.switching) return { endsIn: 0, cancelled: true };
    if (!this.current) throw new Error('No hay un motor de sonido preparado');
    const generation = this.playGeneration = (this.playGeneration ?? 0) + 1;
    const engine = this.current;
    await engine.stopAll(false);
    if (generation !== this.playGeneration || engine !== this.current) return { endsIn: 0, cancelled: true };
    return engine.play(events);
  },
  async stop() {
    this.playGeneration = (this.playGeneration ?? 0) + 1;
    try { await this.current?.stopAll(); }
    catch (e) { notice('#sound-notice', `No se pudo detener el motor: ${e.message}`); }
  },
  /** A note from the on-screen/computer keyboard (the real piano makes its own sound). */
  screen(n, down) {
    if (this.busy || this.switching) return;
    try { this.current?.live([down ? 0x9f : 0x8f, n, down ? 97 : 0]); }
    catch (e) { notice('#sound-notice', `No se pudo tocar por la salida seleccionada: ${e.message}`); }
  },
  /** Monitoring: what is played on the piano also sounds through the app's engine. */
  live(bytes) {
    if (this.busy || this.switching) return;
    if (!active().monitor || this.current === this.instrument || !this.current?.live) return;
    if (S().pedalControls && (bytes[0] & 0xf0) === 0xb0 && [66, 67].includes(bytes[1])) return;
    if (this.current === this.direct && this.direct.nativeMidi) return; // the host already reads the instrument
    if (this.degraded && S().strictLatency) return;
    try { this.current.live(bytes); } catch (e) { notice('#sound-notice', `Monitorización interrumpida: ${e.message}`); }
  },
};

// ───────────────────────── MIDI ─────────────────────────
const midi = new Midi();
let kb;

function updatePills() {
  const pm = $('#pill-midi'); const ps = $('#pill-sound');
  const m = midi.status;
  pm.className = 'pill ' + (m === 'connected' ? 'ok' : m === 'nodevice' ? 'warn' : 'bad');
  pm.querySelector('span').textContent = m === 'connected' ? midi.deviceName || 'Piano conectado'
    : m === 'nodevice' ? 'Piano no detectado' : m === 'denied' ? 'MIDI bloqueado' : m === 'unsupported' ? 'Sin Web MIDI' : '…';
  const help = $('#midi-help');
  if (m === 'connected') help.classList.add('hidden');
  else {
    help.classList.remove('hidden');
    help.innerHTML = m === 'nodevice'
      ? '<b>No encuentro el piano.</b> Enciéndelo (muchos pianos digitales se apagan solos tras un rato sin uso) y comprueba el cable USB; se detecta automáticamente. Mientras tanto puedes responder con el ratón sobre el teclado de la pantalla o con el teclado del ordenador (filas <kbd>Z</kbd>…<kbd>M</kbd> y <kbd>Q</kbd>…<kbd>U</kbd>).'
      : m === 'denied' ? '<b>El navegador no tiene permiso para usar MIDI.</b> Pulsa el icono del candado junto a la dirección y permite "Dispositivos MIDI"; después recarga.'
      : m === 'init' ? '<b>MIDI pendiente de autorización.</b> Si el navegador lo solicita, permite el piano. Mientras tanto puedes usar el teclado de la pantalla.'
      : '<b>Este navegador no soporta Web MIDI.</b> Usa Microsoft Edge o Google Chrome.';
  }
  let txt = sound.name || 'Preparando sonido…', cls = 'ok', title = 'Sonido';
  const profile = active();
  if (!sound.current) cls = 'warn';
  else if (sound.current === sound.pianoteq) txt = `Pianoteq (aplicación) · ${sound.pianoteq.info.bufferMs ? `búfer ${sound.pianoteq.info.bufferMs} ms` : 'latencia de su ajuste de audio'}`;
  else if (sound.current === sound.direct) {
    const e = sound.direct.info.info?.effective ?? {};
    const api = e.api === 'asio' ? 'ASIO' : e.exclusive ? 'WASAPI excl.' : 'WASAPI';
    const ms = Number.isFinite(e.reportedOutputLatencyMs) ? ` · ${e.reportedOutputLatencyMs.toFixed(1).replace('.', ',')} ms` : '';
    txt = `En vivo · ${api}${e.block ? ` ${e.block}` : ''}${ms}${e.correction ? ' · corregido' : ''}`;
    title = `${profile.name}: Pianoteq en vivo → ${e.device} (${api}, ${e.rate} Hz, búfer ${e.block || 'automático'}). Latencia de salida declarada por el controlador: ${e.reportedOutputLatencyMs?.toFixed(1)} ms; no es una medición acústica. Corrección: ${e.correction ? irLabel(profile.correction) : 'ninguna'}. Ganancia: ${formatDb(profile.gainDb)}. Entrada MIDI ${sound.direct.nativeMidi ? 'leída directamente por el motor' : 'reenviada por el navegador'}.`;
  } else if (sound.current === sound.samples) {
    const s = sound.samples;
    if (!s.ready) txt = `Cargando sonido ${s.loaded}/${s.total || 88}`;
    else if (s.synthetic) { txt = 'Sonido básico'; cls = 'warn'; }
    else txt = `Muestras${s.correction ? ' · corregido' : ''}`;
    title = `${profile.name}: muestras en el navegador → ${sound.browserDevice(profile)?.label || 'salida predeterminada'}. Corrección: ${s.correction ? irLabel(s.correction) : 'ninguna'}. Ganancia: ${formatDb(profile.gainDb)}.`;
  } else if (sound.current === sound.instrument) { txt = 'Sonido del instrumento (MIDI)'; title = `${profile.name}: las notas suenan con el propio instrumento MIDI.`; }
  if (sound.problem) { cls = sound.degraded && S().strictLatency ? 'bad' : 'warn'; title = `${sound.problem}`; }
  notice('#sound-notice', sound.problem);
  ps.className = `pill ${cls}`;
  ps.querySelector('span').textContent = txt;
  ps.title = title;
  renderProfileSwitch();
}
/** Quick output switch in the header: only worth the space when there is more than one profile. */
function renderProfileSwitch() {
  const sel = $('#out-profile'), list = S().profiles;
  sel.classList.toggle('hidden', list.length < 2);
  const html = list.map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)}</option>`).join('');
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
  sel.value = S().profile;
}
const irLabel = (url) => (sound.irs.find((i) => i.url === url)?.name ?? decodeURIComponent(url.split('/').pop()).replace(/\.wav$/i, '')).replace(/ \(.*\)$/, '');

// ───────────────────────── navigation ─────────────────────────
function show(id) {
  if (id !== 'settings') endPianoCheck();
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  $(`#${id}`).scrollTop = 0;
  if (id === 'home') renderHome();
  if (id === 'stats') renderStats();
  if (id === 'settings') renderSettings();
}
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { if (trainer.active) trainer.finish(); show(b.dataset.go); }));

// ───────────────────────── home ─────────────────────────
function renderHome() {
  const d = store.data; const today = d.daily[todayKey()];
  const st = streak(d.daily);
  $('#today-line').textContent = today
    ? `Hoy: ${today.n} preguntas · ${pct(today.ok / today.n)} de acierto${st > 1 ? ` · racha de ${st} días 🔥` : ''}`
    : st ? `Racha de ${st} días. ¡Unos minutos hoy para mantenerla!` : 'Unos minutos al día dan más resultado que una sesión larga a la semana.';
  const sys = S().notation;
  const blocks = practicePlan(d);
  $('#practice-plan').innerHTML = `<div><h2>Tu práctica de hoy</h2><p>${blocks.map((b) => `${EXERCISES[b.id].title} · ${b.count}`).join(' → ')}</p>
    <p class="small muted">${blocks.map((b) => b.reason).join(' · ')}. Puedes elegir cualquier ejercicio por separado.</p></div>
    <button class="primary" id="btn-plan">Empezar práctica · pedal central</button>`;
  $('#btn-plan').onclick = () => trainer.startPlan();
  $('#cards').innerHTML = Object.values(EXERCISES).map((ex, i) => {
    const es = d.exercises[ex.id]; const items = practiceItems(ex, S(), es.level);
    const scope = practiceScope(ex.id, S(), es.level);
    const ms = masteryStatus(es, items, scope);
    const all = ex.levels.at(-1).items;
    const chips = all.length > 15 ? items : all;
    return `<div class="card">
      <span class="tag">${i === 0 ? 'Recomendado para empezar' : ex.id === 'absolute' ? 'Memoria de notas · opcional' : ex.id === 'reading' ? 'Lectura y teclado' : ex.id === 'rhythm' ? 'Pulso y ejecución' : 'Oído y teclado'}</span>
      <h2>${ex.title}</h2>
      <p>${ex.subtitle}</p>
      ${ex.id === 'reading' ? `<label class="card-option">Clave <select data-practice-setting="readingClef">${[['treble', 'Sol'], ['bass', 'Fa'], ['mixed', 'Ambas']].map(([v, label]) => `<option value="${v}" ${S().readingClef === v ? 'selected' : ''}>${label}</option>`).join('')}</select></label>` : ''}
      ${ex.id === 'rhythm' ? `<label class="card-option">Modelo <select data-practice-setting="rhythmMode"><option value="ear" ${S().rhythmMode === 'ear' ? 'selected' : ''}>Escuchar</option><option value="read" ${S().rhythmMode === 'read' ? 'selected' : ''}>Leer</option></select></label>` : ''}
      <div class="chips">${[...chips].sort((a, b) => a - b).map((it) => `<span class="chip ${items.includes(it) ? '' : 'locked'}">${ex.itemLabel(it, sys)}</span>`).join('')}</div>
      <div class="meta"><span>Nivel ${es.level + 1} de ${ex.levels.length}: ${ex.levelLabel(es.level, sys)}</span><span>${es.total ? pct(es.correct / es.total) + ' global' : 'Sin empezar'}</span></div>
      <div class="bar" title="Dominio del nivel actual"><div style="width:${Math.round(ms.progress * 100)}%"></div></div>
      <p class="small">${dueItems(es, items, scope).length} elementos para repasar en este contexto · ${ms.answered}/${ms.needed} sin ayuda</p>
      <div class="actions"><button class="primary" data-start="${ex.id}">${es.total ? 'Continuar' : 'Empezar'}</button>
      <button data-learn="${ex.id}">Aprender / recordar</button>
      ${ex.id === 'functional' && es.total ? '<button id="btn-transfer">Probar otra tonalidad</button>' : ''}</div>
    </div>`;
  }).join('');
  document.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => trainer.start(b.dataset.start)));
  document.querySelectorAll('[data-learn]').forEach((b) => b.addEventListener('click', () => trainer.start(b.dataset.learn, { teach: true })));
  document.querySelectorAll('[data-practice-setting]').forEach((el) => el.onchange = () => {
    const key = el.dataset.practiceSetting;
    S()[key] = el.value; store.save(); renderHome();
    $(`[data-practice-setting="${key}"]`).focus({ preventScroll: true });
  });
  const transfer = $('#btn-transfer');
  if (transfer) transfer.onclick = () => trainer.start('functional', { transfer: true, limit: 6 });
}

// ───────────────────────── trainer ─────────────────────────
const trainer = {
  active: false,
  ex: null, es: null, session: null, q: null,
  phase: 'idle', // playing | answering | resolving | confirm | overlay | idle
  token: 0,

  get items() { return this.session?.reviewItems ?? practiceItems(this.ex, this.settings, this.es.level); },
  get settings() { return this.session?.settings ?? S(); },
  get scope() { return practiceScope(this.ex.id, this.settings, this.es.level); },
  get limit() { return this.session?.limit ?? S().sessionLength; },
  get taughtItems() {
    const base = this.scope.replace(/\|level:\d+$/, '');
    return [...new Set(Object.entries(this.es.contexts ?? {}).filter(([scope]) => scope.replace(/\|level:\d+$/, '') === base).flatMap(([, ctx]) => ctx.introduced))];
  },

  clearTake() {
    clearTimeout(this.rhythmTimer); this.rhythmTimer = null;
    if (this.q) { this.q.responseTimes = []; this.q.takeDeadline = null; }
  },
  closeLesson() {
    for (const n of this.lessonHeld ?? []) midi.simulate('noteoff', { note: n });
    this.lessonHeld?.clear(); this.lessonKb = null; this.lesson = null;
    this.lessonNotes = new Set();
  },
  interruptLesson() {
    if (!this.lesson) return;
    clearTimeout(this.rhythmTimer); this.rhythmTimer = null;
    this.lessonPlay++;
    this.lessonNotes.clear();
    Object.assign(this.lesson, { readyAt: Infinity, responseNotes: [], responseTimes: [], takeDeadline: null });
    $('#ov-check').textContent = 'Se interrumpió el modelo. Pulsa «Otra vez» antes de probar.';
  },

  feedRhythm(q, time, done) {
    if (!Number.isFinite(time) || time < q.readyAt || time > performance.now() + 100) return;
    const times = (q.responseTimes ??= []);
    if (times.length && time <= times.at(-1)) return;
    const tok = this.token;
    const finish = () => {
      clearTimeout(this.rhythmTimer); this.rhythmTimer = null;
      if (tok !== this.token || !this.active) return;
      if (Date.now() > q.takeExpiresAt) {
        q.responseTimes = []; q.takeDeadline = null;
        if (q === this.q) this.pause('Se interrumpió el compás.');
        else $('#ov-check').textContent = 'Se interrumpió el compás. Pulsa «Otra vez» antes de probar.';
        return;
      }
      const result = [...times]; q.responseTimes = []; q.takeDeadline = null;
      done(result);
    };
    if (q.takeDeadline && time >= q.takeDeadline) return finish();
    if (times.length >= 32) return;
    times.push(time);
    if (times.length === 1) {
      q.takeDeadline = time + 4.4 * q.beatMs;
      q.takeExpiresAt = Date.now() + 4.4 * q.beatMs + 1500;
      this.rhythmTimer = setTimeout(finish, Math.max(0, q.takeDeadline - performance.now()));
    }
    if (q === this.q) this.renderSequence();
  },

  startPlan() {
    notice('#home-plan-note', '');
    const plan = { blocks: practicePlan(store.data), index: 0, n: 0, ok: 0 };
    const b = plan.blocks[0];
    return this.start(b.id, { plan, review: b.review, limit: b.count });
  },

  async start(id, options = {}) {
    if (this.active) this.finish();
    const tok = ++this.token;
    this.clearTake(); this.closeLesson();
    this.resumePhase = 'answering';
    this.chordNotes?.clear(); this.chordLocked = false;
    this.q = null; this.session = null;
    this.active = true; this.phase = 'playing';
    try {
      if (['reading', 'rhythm'].includes(id)) {
        const fonts = await document.fonts.load('64px OidoMusic');
        if (!fonts.length) throw new Error('No se pudo cargar la fuente musical local. Reabre Oído o comprueba public\\fonts\\Bravura.otf.');
      }
      await sound.choose();
    } catch (e) { if (tok === this.token) { this.active = false; notice('#sound-notice', e.message); } return; }
    if (tok !== this.token) return;
    updatePills();
    this.ex = EXERCISES[id]; this.es = store.data.exercises[id];
    $('#practice').classList.toggle('musical-practice', ['reading', 'rhythm'].includes(id));
    this.es.introduced ??= [];
    this.plan = options.plan ?? null;
    const settings = { ...S(), ...(options.transfer ? { keyMode: 'random', keyChangeEvery: 1 } : {}) };
    const scope = practiceScope(id, settings, this.es.level);
    const known = options.review ? dueItems(this.es, practiceItems(this.ex, settings, this.es.level), scope) : [];
    if (options.review && !known.length) {
      this.finish(); show('home');
      notice('#home-plan-note', 'El repaso pendiente cambió. Vuelve a iniciar tu práctica para actualizar los bloques.');
      return;
    }
    this.session = { started: Date.now(), n: 0, ok: 0, independentN: 0, independentOk: 0, answers: [], lastItems: [],
      rts: [], levelStart: this.es.level, settings, limit: options.limit ?? S().sessionLength,
      mode: options.transfer ? 'transfer' : options.review ? 'review' : 'practice',
      ...(options.review && known.length ? { reviewItems: known } : {}) };
    this.session.scopeStart = this.scope;
    const session = this.session;
    this.active = true;
    show('practice');
    $('#p-title').textContent = this.ex.title;
    $('#btn-pause').textContent = 'Pausa · P';
    $('#btn-context').classList.toggle('hidden', !this.ex.hasContext);
    $('#p-sequence').classList.toggle('hidden', !['sequence', 'rhythm'].includes(this.ex.inputMode));
    $('#p-item-panel').open = !['reading', 'rhythm'].includes(id);
    $('#btn-repeat').firstChild.textContent = this.ex.id === 'reading' ? '♫ Pista sonora '
      : this.ex.inputMode === 'rhythm' ? this.settings.rhythmMode === 'read' ? '↻ Repetir entrada ' : '↻ Repetir modelo '
        : this.ex.inputMode === 'sequence' ? '↻ Repetir frase '
      : this.ex.inputMode === 'chord' ? '↻ Repetir acorde ' : id === 'intervals' ? '↻ Repetir intervalo ' : '↻ Repetir nota ';
    kb.clearMarks();
    this.renderHead();
    const fresh = options.teach ? this.items : this.items.filter((it) => !this.taughtItems.includes(it));
    if (fresh.length && session.mode === 'practice') await this.introduce(fresh, this.es.total === 0);
    if (this.active && this.session === session) this.next();
  },

  logSession() {
    const s = this.session;
    if (s?.n && !s.logged) {
      store.data.sessions.push({ ex: this.ex.id, date: new Date().toISOString(), n: s.n, ok: s.ok, sec: Math.round((Date.now() - s.started) / 1000),
        level: s.levelStart, endLevel: this.es.level, independentN: s.independentN, independentOk: s.independentOk, scope: s.scopeStart, mode: s.mode });
      if (this.plan) { this.plan.n += s.n; this.plan.ok += s.ok; }
      if (store.data.sessions.length > 500) store.data.sessions.shift();
      s.logged = true;
    }
  },
  finish() {
    if (!this.active) return;
    this.active = false; this.token++; this.phase = 'idle';
    this.plan = null;
    this.clearTake(); this.closeLesson();
    clearTimeout(this.chordTimer); clearTimeout(this.pedalTimer); this.chordNotes?.clear();
    this._overlayDone?.(false); this._overlayDone = null;
    sound.stop(); $('#overlay').classList.add('hidden');
    this.logSession();
    store.save(true);
  },

  renderHead() {
    const sys = S().notation; const s = this.session;
    $('#p-level').textContent = `· Nivel ${this.es.level + 1}: ${this.ex.levelLabel(this.es.level, sys)}`;
    $('#p-count').textContent = `${this.plan ? `Bloque ${this.plan.index + 1}/${this.plan.blocks.length} · ` : ''}${s.n} / ${this.limit}`;
    $('#p-acc').textContent = s.n ? `${pct(s.ok / s.n)} acierto` : '';
    $('#p-session-bar').style.width = `${Math.min(100, (100 * s.n) / this.limit)}%`;
    const ms = masteryStatus(this.es, this.items, this.scope);
    $('#p-level-bar').style.width = `${Math.round(ms.progress * 100)}%`;
    $('#p-items').innerHTML = [...this.items].sort((a, b) => a - b).map((it) =>
      `<div class="item" data-item="${it}">${this.ex.itemLabel(it, sys)}<small>${itemShown(itemHistory(this.es, it, this.scope)).text}</small></div>`).join('');
  },

  flashItem(item, cls) {
    const el = document.querySelector(`.item[data-item="${item}"]`);
    if (el) { el.classList.add(cls); setTimeout(() => el.classList.remove(cls), 900); }
  },

  setPrompt(text) { $('#p-prompt').textContent = text; },
  setFeedback(text, cls = '') {
    const f = $('#p-feedback'); f.textContent = text; f.className = `feedback ${cls}${['sequence', 'rhythm'].includes(this.ex?.inputMode) ? ' sequence-feedback' : ''}`;
    if (text) { void f.offsetWidth; f.classList.add('pop'); }
  },

  /** Play events and resolve when they finish (or if the question was superseded). */
  async play(events, tok = this.token, endAt = 0, targetAt = null) {
    if (tok !== this.token || !this.active) return false;
    if (!events.length) return true;
    const engine = sound.current;
    const { endsIn, targetLead = 0, cancelled } = await sound.play(events);
    if (cancelled || tok !== this.token) return false;
    const wait = targetAt === null ? Math.max(endsIn, endAt + targetLead) : targetAt + targetLead;
    await sleep((wait + (engine.outputLatency ?? 0)) * 1000);
    return tok === this.token && this.active;
  },
  playbackFailed(tok, error, phase = this.resumePhase) {
    if (tok !== this.token || !this.active) return;
    this.resumePhase = phase;
    this.phase = 'paused';
    $('#btn-pause').textContent = 'Continuar · P';
    this.setPrompt('Sonido interrumpido · pedal central o P para reintentar');
    notice('#sound-notice', `No se pudo reproducir: ${error.message}`);
  },
  ready(q, phase = 'answering') {
    q.readyAt = performance.now();
    this.phase = phase;
    this.setPrompt(phase === 'confirm' ? this.confirmPrompt()
      : q.prompt ?? this.ex.prompt ?? (this.ex.hasContext ? '¿Qué grado es? Tócalo en el piano' : this.settings.exactOctave ? 'Toca la nota en su octava exacta' : '¿Qué nota es? Tócala en el piano'));
    if (document.hidden) this.pause('La ventana dejó de estar visible.');
  },
  confirmPrompt() {
    return this.ex.inputMode === 'rhythm' ? 'Cuenta y reproduce el patrón (o Enter para seguir)'
      : this.ex.inputMode === 'sequence' ? 'Reproduce toda la frase (o Enter para seguir)' : 'Toca la respuesta para fijarla (o Enter para seguir)';
  },

  async next() {
    if (!this.active || !this.session) return;
    const tok = ++this.token;
    this.clearTake();
    this.phase = 'playing';
    this.resumePhase = 'next';
    this.chordNotes?.clear(); this.chordLocked = false;
    if (sound.routeDirty || (sound.current !== sound.direct && sound.upgradeDue())) {
      sound.routeDirty = false;
      try { await sound.choose(); updatePills(); }
      catch (e) { this.playbackFailed(tok, e, 'next'); return; }
      if (tok !== this.token || !this.active) return;
    }
    if (this.session.n >= this.limit && !this.session.extended) return this.summary();
    this.resumePhase = 'answering';
    kb.clearMarks(); this.setFeedback('');
    const ex = this.ex; const s = this.session;
    const ctx = { state: this.es, settings: this.settings, session: s, rand: Math.random, items: this.items,
      pick: (items) => pickItem(this.es, items, Math.random, s.lastItems, Date.now(), this.scope) };
    const q = ex.newQuestion(ctx);
    const variant = String(q.variant ?? q.tonic ?? q.anchor ?? q.root ?? q.target);
    this.q = { ...q, attempts: 0, recorded: false, responseNotes: [], variant,
      kind: trialKind(this.es, q.item, this.scope, variant), source: null };
    this.renderSequence();
    this.renderScore();
    s.lastItems.push(q.item); if (s.lastItems.length > 5) s.lastItems.shift();
    $('#p-context').textContent = ex.contextText(q, S().notation);
    const withContext = ex.hasContext && (this.settings.contextMode === 'always' || q.keyChanged || s.n === 0);
    let { events, targetAt, endAt = 0, responseAt = endAt } = ex.questionScript(q, { withContext });
    if (ex.washScript && S().wash && s.n > 0) {
      const w = ex.washScript(Math.random);
      events = [...w, ...events.map((e) => ({ ...e, t: e.t + 1.0 }))]; targetAt += 1.0;
    }
    this.phase = 'playing';
    this.setPrompt(q.visualOnly && ex.id === 'rhythm' ? 'Escucha los cuatro pulsos de entrada…' : ex.visualOnly ? ex.prompt : withContext ? 'Escucha la cadencia…' : 'Escucha…');
    recordExposure(this.es, q.item, this.scope); store.save();
    try { if (!(await this.play(events, tok, responseAt, ex.listenWhole ? null : targetAt))) return; }
    catch (e) { this.playbackFailed(tok, e); return; }
    this.ready(this.q);
    this.q.t0 = this.q.readyAt;
  },

  /** Replay just the target (or with the cadence). */
  repeat(withContext = false) {
    if (!this.active || !this.q || !['answering', 'confirm'].includes(this.phase)) return;
    const q = this.q, ex = this.ex, phase = this.phase, tok = ++this.token;
    q.assisted = true;
    recordExposure(this.es, q.item, this.scope); store.save();
    const context = withContext && ex.hasContext;
    const whole = ex.listenWhole || ex.visualOnly || (phase === 'confirm' && !!ex.correctionScript);
    const script = (phase === 'confirm' || ex.visualOnly) && ex.correctionScript ? ex.correctionScript(q)
      : whole || context || ex.inputMode === 'chord' || (phase === 'answering' && ex.id === 'intervals') ? ex.questionScript(q, { withContext: context })
      : { events: [{ t: 0, notes: [q.target], dur: 1.6, vel: 1 }], targetAt: 0 };
    this.resumePhase = phase;
    this.clearTake(); q.responseNotes = []; this.renderSequence();
    clearTimeout(this.chordTimer); this.chordNotes?.clear(); this.chordLocked = false;
    this.phase = 'playing';
    this.play(script.events, tok, script.responseAt ?? script.endAt, whole ? null : script.targetAt)
      .then((played) => { if (played) this.ready(q, phase); })
      .catch((e) => this.playbackFailed(tok, e, phase));
  },

  record(ok, answer, errorPosition = null, timing = null) {
    if (this.q.recorded) return;
    this.q.recorded = true;
    const rt = performance.now() - this.q.t0;
    recordAnswer(this.es, { item: this.q.item, answer, ok, rtMs: ok ? rt : NaN, assisted: !!this.q.assisted,
      scope: this.scope, variant: this.q.variant, kind: this.q.kind, source: this.q.source ?? 'unknown', errorPosition, timing });
    const s = this.session; s.n++; if (ok) { s.ok++; if (!this.q.assisted) s.rts.push(rt); }
    if (!this.q.assisted) { s.independentN++; if (ok) s.independentOk++; }
    s.answers.push({ item: this.q.item, ok, answer, rt });
    const day = (store.data.daily[todayKey()] ??= { n: 0, ok: 0 });
    day.n++; if (ok) day.ok++;
    store.save();
    this.renderHead();
  },

  renderSequence() {
    if (!this.q) return;
    if (this.ex.inputMode === 'rhythm') {
      const n = this.q.responseTimes?.length ?? 0;
      $('#p-sequence').textContent = n ? `${n} ataques · termina el compás, también sus huecos` : 'Una tecla cada vez · se cuentan los ataques, no las notas';
      return;
    }
    if (this.ex.inputMode !== 'sequence') return;
    const done = this.q.responseNotes.length;
    $('#p-sequence').textContent = `${'● '.repeat(done)}${'○ '.repeat(this.q.targets.length - done)} · ${done}/${this.q.targets.length}`;
  },
  renderScore(labels = false) {
    const visible = this.ex.id === 'reading' || (this.ex.id === 'rhythm' && (this.q.visualOnly || this.q.showScore));
    $('#p-score').classList.toggle('hidden', !visible);
    $('#p-score').innerHTML = visible ? scoreSVG(this.q, { labels, sys: S().notation }) : '';
  },
  async onNote(n, source = 'unknown', time = performance.now()) {
    if (!this.active) return;
    if (this.q && time < this.q.readyAt) return;
    if (this.q && ['answering', 'confirm'].includes(this.phase)) this.q.source = this.q.source === null || this.q.source === source ? source : 'unknown';
    if (this.ex?.inputMode === 'rhythm') {
      if (!['answering', 'confirm'].includes(this.phase)) return;
      this.feedRhythm(this.q, time, (times) => this.answer(times)); return;
    }
    if (this.ex?.inputMode === 'sequence') {
      if (!['answering', 'confirm'].includes(this.phase)) return;
      this.q.responseNotes.push(n); this.renderSequence();
      if (this.q.responseNotes.length < this.q.targets.length) return;
      const notes = this.q.responseNotes; this.q.responseNotes = [];
      return this.answer(notes);
    }
    if (this.ex?.inputMode === 'chord') {
      if (!['answering', 'confirm'].includes(this.phase)) return;
      this.chordNotes ??= new Set();
      this.chordNotes.add(n);
      clearTimeout(this.chordTimer);
      const enough = () => new Set([...this.chordNotes].map(pc)).size >= this.q.targets.length;
      if (enough() && !this.chordLocked) {
        const tok = this.token;
        this.chordTimer = setTimeout(() => {
          if (tok !== this.token || !enough()) return;
          this.chordLocked = true;
          this.answer([...this.chordNotes]);
        }, 160);
      }
      return;
    }
    return this.answer(n);
  },
  onRelease(n) {
    this.lessonNotes?.delete(n);
    this.chordNotes?.delete(n);
    if (!this.chordNotes?.size) this.chordLocked = false;
  },
  async answer(n) {
    if (!this.active) return;
    const q = this.q; const ex = this.ex; const sys = S().notation;
    const notes = ex.inputMode === 'rhythm' ? [] : Array.isArray(n) ? n : [n];
    if (this.phase === 'confirm') {
      if (ex.evaluate(q, n).ok) { kb.clearMarks(); notes.forEach((note) => kb.mark(note, 'ok')); this.phase = 'resolving'; await this.afterCorrect(); }
      return;
    }
    if (this.phase !== 'answering') return;
    const r = ex.evaluate(q, n);
    kb.clearMarks();
    if (r.ok) {
      this.record(true, r.answer, null, r.timing);
      this.phase = 'resolving';
      notes.forEach((note) => kb.mark(note, 'ok', Array.isArray(n) ? noteName(note, sys, true) : ex.itemLabel(r.answer, sys)));
      const first = q.attempts === 0;
      this.setFeedback(`${first ? '✓ ' : ''}${ex.describe(q, sys)}${r.timing ? ' · patrón de ataques correcto' : ''}`, 'ok');
      this.setPrompt(first ? pick(['¡Correcto!', '¡Bien!', '¡Exacto!', '¡Eso es!']) : 'Ahora sí');
      this.flashItem(q.item, 'flash-ok');
      await this.afterCorrect();
    } else {
      this.record(false, r.answer, r.errorPosition, r.timing);
      q.attempts++;
      notes.forEach((note) => kb.mark(note, 'bad', Array.isArray(n) ? noteName(note, sys, true) : ex.itemLabel(r.answer, sys)));
      this.flashItem(r.answer, 'flash-bad');
      this.setFeedback(`✗ ${ex.answerText(q, n, sys)}`, 'bad');
      if (q.attempts >= 3) return this.reveal();
      this.setPrompt(ex.visualOnly ? 'Revisa la posición y la octava'
        : 'Revisa el modelo y prueba de nuevo');
      const tok = this.token;
      this.phase = 'playing';
      await sleep(450);
      if (tok !== this.token || !this.active) return;
      try {
        if (ex.visualOnly) {
          this.phase = 'answering'; q.responseNotes = []; this.renderSequence(); return;
        }
        if (ex.listenWhole || ex.correctionScript || ex.id === 'intervals') {
          const script = ex.questionScript(q);
          if (!(await this.play(script.events, tok, script.responseAt ?? script.endAt, ex.listenWhole ? null : script.targetAt))) return;
          this.renderSequence();
        } else if (!(await this.play([{ t: 0, notes: q.targets ?? [q.target], dur: 1.4, vel: 1 }], tok, 0, 0))) return;
        if (tok === this.token) this.ready(q);
      } catch (e) { this.playbackFailed(tok, e); }
    }
  },

  async reveal() {
    if (!this.active || !['answering'].includes(this.phase)) return;
    const q = this.q; const ex = this.ex; const sys = S().notation;
    this.record(false, undefined);
    this.clearTake();
    this.phase = 'confirm';
    kb.clearMarks(); (q.targets ?? [q.target]).forEach((n) => kb.mark(n, 'target', q.targets ? noteName(n, sys, true) : ex.itemLabel(q.item, sys)));
    this.setFeedback(`Era ${ex.describe(q, sys)}`, 'reveal');
    q.showScore = true; this.renderScore(true);
    q.responseNotes = []; this.renderSequence();
    this.setPrompt(this.confirmPrompt());
    this.flashItem(q.item, 'flash-ok');
    const tok = this.token;
    if (['sequence', 'rhythm'].includes(ex.inputMode)) {
      this.phase = 'playing'; this.resumePhase = 'confirm';
      const script = ex.correctionScript?.(q) ?? ex.questionScript(q);
      try { if (await this.play(script.events, tok, script.endAt)) this.ready(q, 'confirm'); }
      catch (e) { this.playbackFailed(tok, e, 'confirm'); }
      return;
    }
    this.resumePhase = 'confirm';
    try {
      const model = [{ t: 0, notes: q.targets ?? [q.target], dur: 1.4, vel: 1 }];
      if (await this.play(model, tok, 1.5) && this.phase === 'confirm') await this.play(model, tok);
    } catch (e) { if (this.phase === 'confirm') this.playbackFailed(tok, e, 'confirm'); }
  },

  async afterCorrect() {
    this.clearTake();
    const tok = this.token;
    const res = this.ex.resolutionScript(this.q);
    await sleep(250);
    if (tok !== this.token || !this.active) return;
    if (res.length) {
      try { if (!(await this.play(res, tok))) return; }
      catch (e) { this.playbackFailed(tok, e, 'resolving'); return; }
    }
    await sleep(res.length ? 350 : 700);
    if (tok !== this.token) return;
    if (await this.checkLevelUp()) return;
    if (S().autoNext) this.next();
    else { this.phase = 'idle'; this.setPrompt('Pulsa Enter para la siguiente'); }
  },

  async checkLevelUp() {
    if (this.session.mode !== 'practice' || this.plan) return false;
    const ms = masteryStatus(this.es, this.items, this.scope);
    if (!ms.mastered || this.es.level >= this.ex.levels.length - 1) return false;
    setLevel(this.es, this.es.level + 1);
    store.save(true);
    const fresh = this.items.filter((it) => !this.taughtItems.includes(it));
    const session = this.session;
    this.renderHead();
    await this.introduce(fresh, false, true);
    if (this.active && this.session === session) this.next();
    return true;
  },

  /** Present new items before practising them: name + sound (+ resolution in context). */
  async introduce(items, firstTime, levelUp = false) {
    const sys = S().notation; const ex = this.ex;
    for (const it of items) {
      const tok = ++this.token;
      this.clearTake(); this.closeLesson();
      this.phase = 'overlay';
      const title = levelUp ? '¡Nivel superado!' : firstTime ? 'Vamos a empezar' : 'Nueva nota';
      const body = ex.introText ?? (ex.hasContext
        ? `Escucha cómo suena el grado <b>${ex.itemLabel(it, sys)}</b> en la tonalidad, y hacia dónde tiende a resolver.`
        : `Escucha la nota <b>${ex.itemLabel(it, sys)}</b> en varias octavas. Fíjate en su "color", no en lo aguda o grave que suena.`);
      const lesson = ex.lessonQuestion?.(it, this.settings);
      this.lesson = lesson ? { ...lesson, responseNotes: [], responseTimes: [], readyAt: Infinity } : null;
      overlay(`<h2>${title}</h2>${levelUp ? '<p>Añadimos:</p>' : ''}<div class="big">${ex.itemLabel(it, sys)}</div>
        ${lesson ? ['reading', 'rhythm'].includes(ex.id) ? `<div class="notation">${scoreSVG(lesson, { labels: true, sys })}</div>`
          : `<p>${lesson.targets.map((n) => noteName(n, sys, true)).join(' · ')}</p>` : ''}
        <p>${lesson ? ex.lessonText(lesson, sys) : body}</p>
        ${lesson ? '<div id="ov-kb" class="lesson-keyboard"></div>' : ''}
        ${lesson ? '<p id="ov-check" role="status">Escucha el modelo y después prueba en el piano. No puntúa.</p>' : ''}
        <p><button class="primary" id="ov-go">Continuar <kbd>Enter</kbd></button> <button id="ov-replay">↻ Otra vez</button></p>`);
      kb.clearMarks();
      if (lesson && ex.id === 'reading') lesson.targets.forEach((n) => kb.mark(n, 'target', noteName(n, sys, true)));
      if (lesson) {
        const pressed = this.lessonHeld = new Set();
        this.lessonKb = new Keyboard($('#ov-kb'), { low: Math.min(...lesson.targets) - 5, high: Math.max(...lesson.targets) + 7,
          onPress: (n) => { if (!pressed.has(n)) { pressed.add(n); midi.simulate('noteon', { note: n, vel: 85 }); } },
          onRelease: (n) => { if (pressed.delete(n)) midi.simulate('noteoff', { note: n }); } });
        if (ex.id !== 'rhythm') lesson.targets.forEach((n) => this.lessonKb.mark(n, 'target', noteName(n, sys, true)));
      }
      const playIntro = async () => {
        const generation = this.lessonPlay = (this.lessonPlay ?? 0) + 1;
        clearTimeout(this.rhythmTimer); this.rhythmTimer = null;
        if (this.lesson) {
          this.lessonNotes.clear();
          this.lesson.responseNotes = []; this.lesson.responseTimes = []; this.lesson.takeDeadline = null;
          this.lesson.readyAt = Infinity;
        }
        recordExposure(this.es, it, this.scope);
        const script = lesson && ex.correctionScript ? ex.correctionScript(lesson) : { events: ex.introScript(it, { settings: this.settings, state: this.es }) };
        try {
          const played = await this.play(script.events, tok, script.endAt);
          if (played && this.lesson && tok === this.token && generation === this.lessonPlay) { this.lesson.readyAt = performance.now(); $('#ov-check').textContent = 'Ahora tú. Puedes continuar sin probar si ya lo conoces.'; }
        } catch (e) {
          if (tok !== this.token || generation !== this.lessonPlay) return;
          notice('#sound-notice', e.message);
          if (this.lesson) $('#ov-check').textContent = 'No se pudo reproducir el modelo. Pulsa «Otra vez» para reintentar.';
        }
      };
      playIntro();
      $('#ov-replay').onclick = playIntro;
      await new Promise((resolve) => {
        const done = () => { if (this._overlayDone === done) this._overlayDone = null; resolve(); };
        this._overlayDone = done; $('#ov-go').onclick = done;
      });
      if (tok !== this.token || !this.active) return;
      clearTimeout(this.rhythmTimer); this.rhythmTimer = null; this.closeLesson();
      sound.stop();
      if (!this.es.introduced.includes(it)) this.es.introduced.push(it);
      const ctx = learningContext(this.es, this.scope);
      if (!ctx.introduced.includes(it)) ctx.introduced.push(it);
    }
    $('#overlay').classList.add('hidden');
    store.save();
  },

  onLessonNote(n, time) {
    const q = this.lesson;
    if (!q || this.phase !== 'overlay' || time < q.readyAt) return;
    const check = (answer) => {
      const r = this.ex.evaluate(q, answer);
      $('#ov-check').textContent = r.ok ? '✓ Bien. Has conectado el modelo y tu interpretación. Esta presentación no puntúa.'
        : this.ex.answerText(q, answer, S().notation);
    };
    if (this.ex.inputMode === 'rhythm') this.feedRhythm(q, time, check);
    else if (this.ex.inputMode === 'chord') {
      this.lessonNotes.add(n);
      if (new Set([...this.lessonNotes].map(pc)).size >= q.targets.length) check([...this.lessonNotes]);
    }
    else { q.responseNotes.push(n); if (q.responseNotes.length === q.targets.length) { check(q.responseNotes); q.responseNotes = []; } }
  },
  summary() {
    this.logSession(); store.save(true); sound.stop();
    this.phase = 'idle';
    const s = this.session; const sys = S().notation; const ex = this.ex;
    const per = {};
    for (const a of s.answers) { const p = (per[a.item] ??= { n: 0, ok: 0 }); p.n++; if (a.ok) p.ok++; }
    const worst = Object.entries(per).filter(([, p]) => p.ok < p.n).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).slice(0, 3);
    const mt = median(s.rts);
    const canAdvance = this.plan && s.mode === 'practice' && this.es.level < ex.levels.length - 1
      && masteryStatus(this.es, this.items, this.scope).mastered;
    const plan = this.plan, nextBlock = plan?.blocks[plan.index + 1];
    const heading = plan ? nextBlock ? 'Bloque completado' : 'Práctica completada' : 'Sesión completada';
    overlay(`<h2>${heading}</h2>
      <div class="kpis"><div class="kpi"><b>${s.n}</b><span>preguntas</span></div><div class="kpi"><b>${pct(s.ok / s.n)}</b><span>acierto</span></div>${ex.id === 'rhythm' ? '' : `<div class="kpi"><b>${Number.isFinite(mt) ? (mt / 1000).toFixed(1) + ' s' : '–'}</b><span>mediana de respuesta</span></div>`}</div>
      ${this.es.level > s.levelStart ? `<p>Has subido ${this.es.level - s.levelStart} nivel(es). 🎉</p>` : ''}
      ${worst.length ? `<p class="muted">A repasar: ${worst.map(([it]) => `<b>${ex.itemLabel(+it, sys)}</b>`).join(', ')}</p>` : '<p class="muted">¡Sin fallos!</p>'}
      <p class="small muted">${s.independentN} respuestas sin ayuda${s.independentN ? ` · ${pct(s.independentOk / s.independentN)}` : ''}. ${practiceAdvice(this.es, this.scope)}</p>
      ${canAdvance ? '<p class="small">Ya cumples el criterio de preparación. Practica este ejercicio por separado para subir de nivel.</p>' : ''}
      ${plan && !nextBlock ? `<p>${plan.n} preguntas en ${plan.blocks.length} bloques. El porcentaje inmediato no demuestra retención.</p>` : ''}
      <p><button class="primary" id="ov-more">${nextBlock ? `Siguiente: ${EXERCISES[nextBlock.id].title}` : plan ? 'Volver al inicio' : `Otras ${this.limit}`} <kbd>Enter</kbd></button> <button id="ov-end">Terminar</button></p>`);
    this.phase = 'overlay';
    const more = () => {
      if (!this.active || this.phase !== 'overlay') return;
      this._overlayDone = null;
      if (plan) {
        if (!nextBlock) { this.finish(); show('home'); return; }
        plan.index++;
        this.start(nextBlock.id, { plan, review: nextBlock.review, limit: nextBlock.count }); return;
      }
      s.logged = false; s.n = 0; s.ok = 0; s.independentN = 0; s.independentOk = 0; s.answers = []; s.rts = [];
      s.started = Date.now(); s.levelStart = this.es.level; $('#overlay').classList.add('hidden'); this.renderHead(); this.next();
    };
    this._overlayDone = more;
    $('#ov-more').onclick = more;
    $('#ov-end').onclick = () => { this.finish(); show('home'); };
  },
  pause(reason = '') {
    if (!this.active || !this.q || this.phase === 'overlay') return;
    if (this.phase === 'paused') return reason ? undefined : this.resumeQuestion();
    this.resumePhase = this.phase === 'playing' ? this.resumePhase : this.phase;
    this.q.responseNotes = [];
    this.clearTake();
    this.renderSequence();
    this.token++; this.phase = 'paused'; clearTimeout(this.chordTimer); clearTimeout(this.pedalTimer); this.chordNotes?.clear();
    this.chordLocked = false;
    sound.stop(); this.setPrompt(`${reason ? reason + ' ' : ''}En pausa · pedal central o P para continuar`);
    $('#btn-pause').textContent = 'Continuar · P';
  },
  async resumeQuestion() {
    const q = this.q; if (!this.active || this.phase !== 'paused') return;
    const tok = ++this.token;
    const phase = this.resumePhase;
    this.phase = 'playing';
    if (phase === 'next' || phase === 'resolving' || phase === 'idle') {
      try { await sound.choose(); }
      catch (e) { this.playbackFailed(tok, e, phase); return; }
      if (tok !== this.token || !this.active) return;
      $('#btn-pause').textContent = 'Pausa · P';
      if (phase === 'next') return this.next();
      if (phase === 'resolving') { this.phase = 'resolving'; return this.afterCorrect(); }
      this.phase = 'idle'; this.setPrompt('Pulsa Enter para la siguiente'); return;
    }
    q.assisted = true;
    recordExposure(this.es, q.item, this.scope); store.save();
    try {
      await sound.choose();
      if (tok !== this.token || !this.active) return;
      const confirmation = phase === 'confirm';
      const script = confirmation ? this.ex.correctionScript?.(q) ?? this.ex.questionScript(q, { withContext: this.ex.hasContext }) : this.ex.questionScript(q, { withContext: this.ex.hasContext });
      if (!(await this.play(script.events, tok, script.responseAt ?? script.endAt, confirmation || this.ex.listenWhole ? null : script.targetAt))) return;
    }
    catch (e) { this.playbackFailed(tok, e, phase); return; }
    if (tok !== this.token || !this.active) return;
    $('#btn-pause').textContent = 'Pausa · P';
    this.ready(q, phase);
    q.t0 ??= q.readyAt;
  },
};

function overlay(html) {
  $('#overlay-card').innerHTML = html; $('#overlay').classList.remove('hidden');
  $('#overlay-card button')?.focus({ preventScroll: true });
}
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// ───────────────────────── inputs ─────────────────────────
const visibleVoices = new Map();
function noteOn(n, source, time = performance.now(), voice = source) {
  if (!visibleVoices.has(n)) visibleVoices.set(n, new Set());
  visibleVoices.get(n).add(voice);
  kb.down(n);
  trainer.lessonKb?.down(n);
  if (source === 'screen') sound.screen(n, true);
  if (trainer.phase === 'overlay') { trainer.onLessonNote(n, time); return; }
  trainer.onNote(n, source, time);
}
function noteOff(n, source, voice = source) {
  if (source === 'screen') sound.screen(n, false);
  const voices = visibleVoices.get(n);
  voices?.delete(voice);
  if (voices?.size) return;
  visibleVoices.delete(n);
  kb.up(n); trainer.lessonKb?.up(n); trainer.onRelease(n);
}

midi.addEventListener('noteon', (e) => noteOn(e.detail.note, e.detail.source, e.detail.time, e.detail.voice));
midi.addEventListener('noteoff', (e) => noteOff(e.detail.note, e.detail.source, e.detail.voice));
midi.addEventListener('raw', (e) => sound.live(e.detail.data));
midi.addEventListener('pedal', (e) => {
  // The damper (CC64) is ignored on purpose: pianists press it out of habit while answering.
  const { cc, down } = e.detail; if (!S().pedalControls || cc === 64) return;
  if (cc === 67 && down) trainer.repeat(false);
  if (cc !== 66) return;
  clearTimeout(trainer.pedalTimer);
  if (down) {
    trainer.pedalToken = trainer.token;
    trainer.pedalLong = false;
    if (!trainer.active) {
      trainer.pedalLong = true;
      if ($('#home').classList.contains('active')) trainer.startPlan();
    } else if (trainer.phase === 'overlay') { trainer.pedalLong = true; trainer._overlayDone?.(); }
    else if (trainer.phase === 'paused' || trainer.phase === 'idle') { trainer.pedalLong = true; trainer.phase === 'paused' ? trainer.resumeQuestion() : trainer.next(); }
    else {
      const tok = trainer.token;
      trainer.pedalTimer = setTimeout(() => { if (tok !== trainer.token) return; trainer.pedalLong = true; trainer.reveal(); }, 800);
    }
  } else if (!trainer.pedalLong && trainer.pedalToken === trainer.token) trainer.repeat(true);
});
midi.addEventListener('status', updatePills);
midi.addEventListener('disconnect', () => {
  if (trainer.active && trainer.q && !['overlay', 'paused'].includes(trainer.phase)) trainer.pause('Se desconectó el piano.');
  else { trainer.interruptLesson(); sound.stop(); }
});

const held = new Set();
window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && trainer.phase === 'overlay') {
    const controls = [...$('#overlay-card').querySelectorAll('button:not(:disabled), [tabindex="0"]')];
    const index = controls.indexOf(document.activeElement);
    if (index < 0 || (e.shiftKey && index === 0) || (!e.shiftKey && index === controls.length - 1)) {
      e.preventDefault(); controls[e.shiftKey ? controls.length - 1 : 0]?.focus(); return;
    }
  }
  if (e.target.closest('input,select,textarea')) return;
  const onPractice = $('#practice').classList.contains('active');
  if (e.key === 'Escape') { if (trainer.active) { trainer.finish(); show('home'); } return; }
  if (!onPractice) return;
  if (e.key.toLowerCase() === 'p' && !e.repeat) { e.preventDefault(); trainer.pause(); return; }
  if (e.target.closest('button') && (e.key === 'Enter' || e.code === 'Space')) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    if (e.repeat) return;
    if (trainer.phase === 'overlay') trainer._overlayDone?.();
    else if (trainer.phase === 'confirm') { trainer.phase = 'resolving'; trainer.afterCorrect(); }
    else if (trainer.phase === 'idle') trainer.next();
    else trainer.reveal();
    return;
  }
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) trainer.repeat(e.shiftKey); return; }
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
  const n = computerKeyToMidi(e.key);
  if (n != null && !held.has(n)) { held.add(n); midi.simulate('noteon', { note: n, vel: 90 }); }
});
window.addEventListener('keyup', (e) => { const n = computerKeyToMidi(e.key); if (n != null && held.delete(n)) midi.simulate('noteoff', { note: n }); });
window.addEventListener('blur', () => { for (const n of held) midi.simulate('noteoff', { note: n }); held.clear(); });
document.addEventListener('visibilitychange', () => {
  if (!document.hidden || !trainer.active) return;
  if (trainer.lesson) { trainer.interruptLesson(); sound.stop(); }
  else trainer.pause('La ventana dejó de estar visible.');
});
window.addEventListener('pagehide', () => {
  trainer.finish();
  if (store.pending || store.inFlight) store.cache();
  sound.stop();
});

$('#btn-exit').onclick = () => { trainer.finish(); show('home'); };
$('#btn-repeat').onclick = () => trainer.repeat(false);
$('#btn-context').onclick = () => trainer.repeat(true);
$('#btn-pause').onclick = () => trainer.pause();
$('#btn-panic').onclick = () => { sound.stop(); if (trainer.active && trainer.phase !== 'paused') trainer.pause(); };
$('#btn-reveal').onclick = () => (trainer.phase === 'confirm' ? (trainer.phase = 'resolving', trainer.afterCorrect()) : trainer.reveal());
$('#pill-sound').onclick = async () => {
  const p = active();
  if (p.engine === 'midi') { await applySound(); return; }
  if (p.engine === 'live') { sound.retryNow(); await applySound(); }
  else if (p.engine === 'standalone' && sound.current !== sound.pianoteq) { await sound.pianoteq.retry(); setTimeout(async () => { await sound.choose(); updatePills(); }, 4000); }
};

// ───────────────────────── stats ─────────────────────────
function scopeLabel(scope, sys) {
  const [id, a, b, c, d, e, f] = scope.split('|');
  const range = (v) => v === 'wide' ? 'registro amplio' : 'registro corto';
  const octave = (v) => v === 'true' ? 'octava exacta' : 'cualquier octava';
  const clef = { treble: 'clave de sol', bass: 'clave de fa', mixed: 'claves alternadas' };
  if (id === 'functional' && (a === 'random' || Object.hasOwn(TONICS, b)) && f) {
    const key = a === 'random' ? `tonalidad variable cada ${c === '1' ? 'pregunta' : `${c} preguntas`}` : `${pcName(TONICS[b], sys)} mayor`;
    return `${key} · ${d === 'always' ? 'cadencia siempre' : 'cadencia al cambiar'} · ${range(e)} · ${octave(f)}`;
  }
  if (id === 'intervals') return { ascending: 'ascendentes', descending: 'descendentes', harmonic: 'simultáneos' }[a] || scope;
  if (id === 'chords' && b) return `${a === 'mixed' ? 'inversiones variadas' : 'posición fundamental'} · ${b === 'true' ? 'mismo bajo' : 'bajo libre'}`;
  if (id === 'melodies' && /^[0-2]$/.test(a)) return `frases de ${Number(a) + 3} notas`;
  if (id === 'reading') return Object.hasOwn(clef, a) ? clef[a] : scope;
  if (id === 'rhythm' && /^\d+$/.test(b)) return `${a === 'read' ? 'lectura' : 'imitación'} · ${b} pulsos/min`;
  if (id === 'absolute' && c) return `${range(a)} · ${octave(b)} · transición ${c === 'true' ? 'con' : 'sin'} notas de enlace`;
  return scope || 'Historial anterior · sin contexto';
}

function renderStats() {
  const d = store.data; const sys = S().notation;
  const days = [];
  for (let i = 20; i >= 0; i--) { const x = new Date(); x.setDate(x.getDate() - i); days.push([todayKey(x), d.daily[todayKey(x)]]); }
  const maxN = Math.max(10, ...days.map(([, v]) => v?.n ?? 0));
  let html = `<h2>Estadísticas</h2>
    <div class="kpis"><div class="kpi"><b>${Object.values(d.daily).reduce((a, v) => a + v.n, 0)}</b><span>preguntas en total</span></div>
    <div class="kpi"><b>${streak(d.daily)}</b><span>días de racha</span></div>
    <div class="kpi"><b>${Object.keys(d.daily).length}</b><span>días de práctica</span></div></div>
    <h3>Últimas 3 semanas</h3>
    <div class="days">${days.map(([k, v]) => `<div class="${v ? '' : 'empty'}" style="height:${v ? (100 * v.n) / maxN : 2}%" title="${k}: ${v ? `${v.n} preguntas, ${pct(v.ok / v.n)}` : 'sin práctica'}"></div>`).join('')}</div>`;
  for (const ex of Object.values(EXERCISES)) {
    const es = d.exercises[ex.id]; const active = practiceItems(ex, S(), es.level);
    const scope = practiceScope(ex.id, S(), es.level);
    const all = [...ex.levels.at(-1).items].sort((a, b) => a - b);
    const recentSessions = d.sessions.filter((s) => s.ex === ex.id && s.n > 0).slice(-6);
    const evidence = evidenceSummary(es, scope);
    html += `<h3>${ex.title} — nivel ${es.level + 1}/${ex.levels.length}</h3>`;
    const evidenceText = (v) => v.n ? `${v.ok}/${v.n} · ${v.days} día(s)` : 'Sin comprobaciones';
    html += `<div class="kpis"><div class="kpi"><b>${evidence.independent.n ? pct(evidence.independent.ok / evidence.independent.n) : '—'}</b><span>sin ayuda · ${evidence.independent.n} preguntas</span></div>
      <div class="kpi"><b>${evidenceText(evidence.delayed)}</b><span>tras ≥20 h sin exposición registrada</span></div>
      <div class="kpi"><b>${evidenceText(evidence.transfer)}</b><span>variantes nuevas en el registro conservado</span></div></div>
      <p class="muted small"><b>Contexto actual:</b> ${escapeHtml(scopeLabel(scope, sys))}. ${practiceAdvice(es, scope)} Hasta 500 respuestas conservadas por ejercicio. El historial general (${es.total} preguntas) no se mezcla con estas recomendaciones. Una variante nueva no demuestra por sí sola transferencia a una obra real.</p>`;
    if (recentSessions.length) html += `<p class="muted small">Sesiones recientes. Compara sesiones del mismo nivel: una dificultad nueva puede bajar el acierto sin indicar pérdida de aprendizaje.</p>
      <table class="session-history"><thead><tr><th>Fecha</th><th>Nivel / contexto</th><th>Preguntas</th><th>Sin ayuda</th></tr></thead><tbody>${recentSessions.map((s) =>
        `<tr><td>${new Date(s.date).toLocaleDateString('es-ES')}</td><td>${s.level + 1}${s.endLevel > s.level ? '–' + (s.endLevel + 1) : ''}<small class="session-scope">${escapeHtml(scopeLabel(s.scope, sys))}</small></td><td>${s.n}</td><td>${s.independentN ? `${pct(s.independentOk / s.independentN)} · ${s.independentN}` : 'Sin desglose'}</td></tr>`).join('')}</tbody></table><p class="muted small">El historial anterior no permite reconstruir de forma fiable la ayuda ni el contexto. No se inventan esos datos.</p>`;
    html += '<div class="rows">' + all.map((it) => {
      const st = itemHistory(es, it, scope); const sh = itemShown(st);
      const rt = ex.id === 'rhythm' ? NaN : median(st?.rt ?? []);
      return `<div class="row ${active.includes(it) ? '' : 'locked'}"><b>${ex.itemLabel(it, sys)}</b><div class="bar"><div style="width:${sh.acc * 100}%"></div></div><span class="muted small">${st?.n ? `${sh.text}${Number.isFinite(rt) ? ` · ${(rt / 1000).toFixed(1)} s` : ''} · ${st.independentN ?? 0} sin ayuda` : '—'}</span></div>`;
    }).join('') + '</div>';
    if (['melodies', 'reading'].includes(ex.id)) {
      const positions = {};
      for (const t of es.trials ?? []) if (!t.assisted && !t.ok && t.scope === practiceScope(ex.id, S(), es.level) && t.errorPosition != null) {
        positions[t.errorPosition + 1] = (positions[t.errorPosition + 1] ?? 0) + 1;
      }
      if (Object.keys(positions).length) html += `<p class="muted small">Primer error de las frases en este nivel: ${Object.entries(positions)
        .sort((a, b) => b[1] - a[1]).map(([position, n]) => `nota ${position} ×${n}`).join(' · ')}. Practica las distancias de ese punto, no solo la frase completa.</p>`;
    }
    if (ex.id === 'rhythm') {
      const timed = es.trials.filter((t) => t.scope === scope && !t.assisted && t.timing);
      const counts = ['count', 'tempo', 'spacing'].map((issue) => [issue, timed.filter((t) => t.timing.issue === issue).length]);
      if (timed.length) html += `<p class="muted small">Dificultades en ataques sin ayuda: ${counts.map(([issue, n]) => `${{ count: 'cantidad', tempo: 'tempo', spacing: 'subdivisión' }[issue]} ×${n}`).join(' · ')}. Son tiempos de recepción de eventos, no mediciones acústicas. No se evalúan duración de tecla ni pedal.</p>`;
    }
    const conf = Object.entries(es.confusions).sort((a, b) => b[1] - a[1]).slice(0, 8);
    if (conf.length) html += `<p class="muted small">Historial general de confusiones, entre todos los contextos (no se usa para recomendar):</p><div class="confusions">${conf.map(([k, v]) => { const [a, b] = k.split('>').map(Number); return `<span class="chip">${ex.itemLabel(a, sys)} → ${ex.itemLabel(b, sys)} ×${v}</span>`; }).join('')}</div>`;
  }
  $('#stats-body').innerHTML = html;
}

// ───────────────────────── settings ─────────────────────────
const routeValue = (p) => (p.device ? `${p.api === 'asio' ? 'asio' : p.exclusive ? 'wasapi-ex' : 'wasapi'}::${p.device}` : '');
const ms = (v) => (Number.isFinite(v) ? `${v.toFixed(1).replace('.', ',')} ms` : '—');
const dbfs = (peak) => (peak > 0 ? `${(20 * Math.log10(peak)).toFixed(1).replace('.', ',')} dBFS` : '—');
const ENGINE_LABELS = { live: 'Pianoteq en vivo (menor latencia)', standalone: 'Pianoteq como aplicación (su propio ajuste de audio)', samples: 'Muestras en el navegador (no necesita Pianoteq)', midi: 'Instrumento MIDI (su propio sonido)' };
function profileInfo(p) {
  const esc = escapeHtml;
  const lines = [];
  const status = sound.direct.info;
  const here = sound.profileId === p.id;
  if (p.engine === 'live' && status.available === false) {
    lines.push(`El motor en vivo no está instalado o no puede arrancar (${esc(status.reason || 'desconocido')}). Consulta <code>tools/live-README.md</code>. Solo se usarán muestras si se puede respetar la misma salida; en otro caso se avisa sin enviar sonido a otro dispositivo.`);
  }
  if (p.engine === 'live' && sound.current === sound.direct && here) {
    const info = status.info ?? {}, e = info.effective ?? {}, m = info.midiInput ?? {};
    const req = status.requested;
    lines.push(`<b>Solicitado:</b> ${esc(describe(p))} · búfer ${p.block || 'automático'} · ${p.rate} Hz${req && req.rate !== p.rate ? ` (se usa ${req.rate} Hz, la frecuencia del mezclador de Windows)` : ''}.`);
    lines.push(`<b>Efectivo:</b> ${e.api === 'asio' ? 'ASIO' : e.exclusive ? 'WASAPI exclusivo' : 'WASAPI compartido'} · ${esc(e.device ?? '?')} · búfer ${e.block || 'automático'}${e.blockMs ? ` (${ms(e.blockMs)})` : ''} · ${e.rate} Hz · latencia de salida declarada por el controlador ${ms(e.reportedOutputLatencyMs)} · corrección ${e.correction ? esc(irLabel(p.correction)) : 'ninguna'} · ganancia ${formatDb(p.gainDb)}.`);
    lines.push(m.native ? `<b>MIDI:</b> ${m.open?.length ? `el motor lee directamente ${esc(m.open.join(', '))}` : `esperando ${esc((m.missing ?? []).join(', ') || 'el instrumento')}`}${Object.keys(m.dropped ?? {}).length ? ` · ignorados: ${esc(Object.entries(m.dropped).map(([k, v]) => `${k} ${v}`).join(', '))}` : ''}.`
      : '<b>MIDI:</b> reenviado por el navegador (activa «Oír lo que toco» para que el motor lea el instrumento directamente, con menos latencia).');
    if (info.outputSamplePeak > 0) {
      lines.push(`<b>Nivel:</b> pico de salida ${dbfs(info.outputSamplePeak)}${info.ceilingClippedSamples ? ` · <b>${info.ceilingClippedSamples} muestras recortadas</b>: baja la ganancia unos decibelios si lo oyes áspero en los fortísimos` : ' · sin recortes'}.`);
    }
    if (e.api === 'asio') lines.push('Algunos controladores ASIO fijan su latencia en su propio panel de control (por ejemplo, un modo «estable»): si la latencia declarada no cambia con el búfer, ajústalo allí.');
  } else if (p.engine === 'live' && sound.degraded && here) lines.push(esc(sound.problem));
  if (p.engine === 'standalone') {
    const pi = sound.pianoteq.info;
    lines.push(pi.state === 'ready' ? `Pianoteq activo: ${esc(pi.preset)} → ${esc(pi.device)} (búfer ${pi.bufferMs} ms). Su volumen y su salida se ajustan en la propia aplicación.` : `Pianoteq no disponible: ${esc(pi.reason || pi.state || 'desconocido')}.`);
    if (p.correction) lines.push('La corrección y la ganancia del perfil se conservan para otros motores, pero no se aplican al Pianoteq independiente.');
  }
  if (p.engine === 'samples') {
    const dev = sound.browserDevice(p);
    lines.push(p.device ? `Muestras enviadas a ${esc(dev?.label ?? `«${p.device}» (no encontrada: ¿está encendida o deshabilitada en Windows?)`)}. La latencia la decide el navegador.`
      : 'Muestras por la salida predeterminada de Windows. La latencia la decide el navegador.');
  }
  if (p.engine === 'midi') lines.push(`Las notas de los ejercicios se envían a ${esc(midi.findOutput(S().midiIn || undefined)?.name ?? 'la salida MIDI del instrumento (no conectada ahora)')} y suenan con su propio sonido y volumen.`);
  const d = sound.detection;
  if (d?.profileId === p.id && d.results?.length) {
    lines.push(`<b>Última detección:</b> ${d.results.map((r) => `${esc(describe({ ...r, engine: 'live' }))}: ${r.ok ? ms(r.reportedLatencyMs) : `no válida (${esc(r.error)})`}`).join(' · ')}.`);
  }
  return lines.map((l) => `<span>${l}</span>`).join('<br>');
}
function renderSoundSettings() {
  const s = S(); const p = active();
  const esc = escapeHtml;
  const ins = [...new Set([...midi.available, s.midiIn].filter(Boolean))];
  $('#sel-midi').innerHTML = `<option value="">Automático${midi.inputs[0] && !s.midiIn ? ` (${esc(midi.inputs[0].name)})` : ''}</option>`
    + ins.map((n) => `<option value="${esc(n)}">${esc(n)}${midi.available.includes(n) ? '' : ' (desconectado)'}</option>`).join('');
  $('#sel-midi').value = s.midiIn;
  $('#sel-profile').innerHTML = s.profiles.map((x) => `<option value="${esc(x.id)}">${esc(x.name)}</option>`).join('');
  $('#sel-profile').value = p.id;
  $('#btn-profile-new').disabled = $('#btn-profile-dup').disabled = s.profiles.length >= MAX_PROFILES;
  $('#btn-profile-del').disabled = s.profiles.length < 2;
  if (document.activeElement !== $('#txt-profile-name')) $('#txt-profile-name').value = p.name;
  $('#audio-profile').dataset.engine = p.engine;
  $('#sel-engine').innerHTML = ENGINES.map((e) => `<option value="${e}">${ENGINE_LABELS[e]}</option>`).join('');
  $('#sel-engine').value = p.engine;
  const routes = [];
  for (const d of (p.engine === 'samples' ? [] : sound.direct.info.devices ?? [])) {
    if (d.api === 'asio') routes.push([`asio::${d.name}`, `ASIO · ${d.name}`]);
    else if (d.api === 'wasapi') {
      routes.push([`wasapi-ex::${d.name}`, `WASAPI exclusivo · ${d.name}`]);
      routes.push([`wasapi::${d.name}`, `WASAPI compartido · ${d.name}${d.isDefault ? ' (predeterminada)' : ''}`]);
    }
  }
  if (p.engine === 'samples') for (const o of sound.outputs) {
    const value = `wasapi::${o.label}`;
    if (!routes.some(([v]) => v === value)) routes.push([value, `Navegador · ${o.label}`]);
  }
  const current = routeValue(p.engine === 'samples' && p.api === 'wasapi' ? { ...p, exclusive: false } : p);
  if (current && !routes.some(([v]) => v === current)) routes.unshift([current, `${describe(p)} (no disponible ahora)`]);
  $('#sel-route').innerHTML = `<option value="">${p.engine === 'live' ? 'Automática (detectar)' : 'Salida predeterminada de Windows'}</option>` + routes.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
  $('#sel-route').value = current;
  $('#sel-block').innerHTML = BLOCKS.map((b) => `<option value="${b}">${b ? `${b} muestras (${ms(b / p.rate * 1000)})` : 'Automático (el del controlador)'}</option>`).join('');
  $('#sel-block').value = String(p.block);
  $('#sel-rate').value = String(p.rate);
  $('#sel-ir').innerHTML = '<option value="">Ninguna</option>' + sound.irs.map((i) => `<option value="${esc(i.url)}">${esc(i.name)}</option>`).join('');
  $('#sel-ir').value = p.correction;
  $('#btn-ir-del').disabled = !sound.irs.find((i) => i.url === p.correction && !i.builtin);
  Object.assign($('#rng-gain'), { min: String(GAIN_DB.min), max: String(GAIN_DB.max), step: String(GAIN_DB.step), value: String(p.gainDb) });
  $('#gain-value').textContent = formatDb(p.gainDb);
  $('#chk-monitor').checked = p.monitor;
  const live = p.engine === 'live', standalone = p.engine === 'standalone';
  $('#sel-route').disabled = standalone || p.engine === 'midi' || sound.detecting;
  $('#btn-detect').disabled = !live || sound.detecting;
  for (const id of ['#sel-block', '#sel-rate']) $(id).disabled = !live || sound.detecting;
  if (live && p.api === 'wasapi') $('#sel-block').disabled = true; // Windows chooses the WASAPI period
  if (live && p.api === 'wasapi' && !p.exclusive) $('#sel-rate').disabled = true; // the Windows mixer rate is used
  $('#rng-gain').disabled = standalone || p.engine === 'midi' || sound.detecting || sound.switching;
  $('#rng-gain').title = standalone || p.engine === 'midi' ? 'Este motor usa su propio volumen' : 'Ganancia digital tras la corrección. 0 dB deja el instrumento tal cual; súbela solo si te falta volumen y no aparecen recortes.';
  $('#sel-ir').disabled = $('#btn-ir-add').disabled = standalone || p.engine === 'midi' || !p.device;
  $('#profile-info').innerHTML = sound.detecting ? 'Probando en silencio cada controlador plausible…' : profileInfo(p);
}
function renderSettings() {
  const f = $('#settings-form'); const s = S();
  $('#sel-fixedKey').innerHTML = Object.entries(TONICS).map(([k, t]) => `<option value="${k}">${pcName(t, s.notation)} mayor</option>`).join('');
  renderSoundSettings();
  for (const el of f.elements) { if (!el.name) continue; if (el.type === 'checkbox') el.checked = !!s[el.name]; else el.value = s[el.name]; }
  $('#level-pickers').innerHTML = Object.values(EXERCISES).map((ex) => {
    const es = store.data.exercises[ex.id];
    return `<div class="level-row"><span>${ex.title}</span><select data-level="${ex.id}">${ex.levels.map((_, i) => `<option value="${i}" ${i === es.level ? 'selected' : ''}>Nivel ${i + 1}: ${ex.levelLabel(i, s.notation)}</option>`).join('')}</select></div>`;
  }).join('');
  document.querySelectorAll('[data-level]').forEach((sel) => sel.onchange = () => { setLevel(store.data.exercises[sel.dataset.level], +sel.value); store.save(); });
}
$('#settings-form').addEventListener('change', async (e) => {
  const el = e.target; const s = S();
  if (!el.name || !Object.hasOwn(DEFAULTS, el.name)) return;
  if (!el.checkValidity()) { el.reportValidity(); notice('#save-notice', 'Ese ajuste no es válido. Corrige el valor para guardarlo.'); return; }
  s[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? +el.value : el.value;
  store.save();
  if (el.name === 'notation') renderSettings();
  if (el.name === 'midiIn') midi.prefer(s.midiIn);
  if (['midiIn', 'pedalControls'].includes(el.name)) { sound.retryNow(); await applySound(); }
  else if (el.name === 'strictLatency') { updatePills(); renderSoundSettings(); }
});
/** Gain only: applied in place (a one-block ramp in the host, the gain node in the browser), never by reopening audio. */
let gainTimer;
function applyGain(db) {
  $('#gain-value').textContent = formatDb(db);
  if (sound.switching || sound.busy) return;
  if (sound.current === sound.samples) sound.samples.gainDb = db;
  else if (sound.current === sound.direct) {
    clearTimeout(gainTimer);
    const id = active().id, revision = sound.choiceRevision;
    gainTimer = setTimeout(() => {
      if (sound.switching || sound.busy || active().id !== id || sound.profileId !== id || revision !== sound.choiceRevision) return;
      sound.direct.setGain(db).then((result) => {
        if (!result.applied && active().id === id && revision === sound.choiceRevision) notice('#sound-notice', 'La salida cambió; la ganancia guardada se aplicará al preparar el perfil.');
      }).catch((e) => notice('#sound-notice', `No se pudo cambiar la ganancia: ${e.message}`));
    }, 60);
  }
}
$('#rng-gain').addEventListener('input', (e) => { if (sound.profileId === active().id) applyGain(+e.target.value); else $('#gain-value').textContent = formatDb(+e.target.value); });
$('#audio-profile').addEventListener('change', async (e) => {
  const key = e.target.dataset.prof; if (!key) return;
  const p = { ...active() };
  if (key === 'name') {
    if (!e.target.value.trim()) { e.target.value = p.name; return; }
    p.name = e.target.value;
    setProfile(p); store.save(); updatePills(); renderSoundSettings(); return;
  }
  if (key === 'gainDb') {
    p.gainDb = +e.target.value;
    setProfile(p); store.save();
    if (sound.profileId === p.id) applyGain(active().gainDb);
    renderSoundSettings(); return;
  }
  if (key === 'route') {
    const [kind, ...rest] = e.target.value.split('::'); const device = rest.join('::');
    Object.assign(p, device ? { api: kind === 'asio' ? 'asio' : 'wasapi', exclusive: kind === 'wasapi-ex', device } : { api: '', device: '', exclusive: false });
    if (p.device !== active().device || p.api !== active().api) {
      sound.routeNotice = 'Al cambiar de dispositivo/controlador se retira la corrección y se empieza a −12 dB o menos. Revisa la corrección y el volumen de esta salida.';
      p.correction = '';
      p.gainDb = Math.min(p.gainDb, -12);
    }
    if (kind === 'asio' && !p.block) p.block = 64;
    if (kind.startsWith('wasapi')) p.block = 0;
  } else if (['block', 'rate'].includes(key)) p[key] = +e.target.value;
  else if (key === 'monitor') p.monitor = e.target.checked;
  else p[key] = e.target.value;
  setProfile(p);
  store.save();
  sound.retryNow();
  await applySound();
  renderSoundSettings();
});
/** Switch silently; the explicit audio check is the only automatic test phrase. */
async function switchProfile(id) {
  if (!S().profiles.some((p) => p.id === id) || S().profile === id) return;
  S().profile = id; store.save();
  sound.retryNow();
  await applySound();
}
$('#sel-profile').addEventListener('change', (e) => switchProfile(e.target.value));
$('#out-profile').addEventListener('change', (e) => switchProfile(e.target.value));
function newProfileId() {
  for (let i = 1; ; i++) { const id = `perfil-${i}`; if (!S().profiles.some((p) => p.id === id)) return id; }
}
async function addProfile(base) {
  if (S().profiles.length >= MAX_PROFILES) return;
  const id = newProfileId();
  const names = new Set(S().profiles.map((p) => p.name));
  let name = base ? `${base.name} (copia)` : 'Nueva salida';
  for (let i = 2; names.has(name); i++) name = base ? `${base.name} (copia ${i})` : `Nueva salida ${i}`;
  S().profiles.push(normalizeProfile(base ? { ...base, id, name } : { id, name, gainDb: -12 }, id));
  await switchProfile(id);
  renderSoundSettings();
  $('#txt-profile-name').focus(); $('#txt-profile-name').select();
}
$('#btn-profile-new').onclick = () => addProfile(null);
$('#btn-profile-dup').onclick = () => addProfile(active());
$('#btn-profile-del').onclick = async () => {
  const p = active(); const list = S().profiles;
  if (list.length < 2 || !confirm(`¿Eliminar el perfil «${p.name}»? Las correcciones acústicas no se borran.`)) return;
  const i = list.indexOf(p);
  list.splice(i, 1);
  S().profile = list[Math.min(i, list.length - 1)].id;
  store.save();
  sound.retryNow();
  await applySound();
  renderSoundSettings();
};
$('#btn-detect').onclick = async () => {
  sound.detecting = true; renderSoundSettings();
  sound.retryNow();
  try { await applySound({ detect: true }); } finally { sound.detecting = false; renderSoundSettings(); }
};
async function applySound(options = {}) {
  const revision = sound.switchRevision = (sound.switchRevision ?? 0) + 1;
  sound.choiceRevision = (sound.choiceRevision ?? 0) + 1;
  clearTimeout(gainTimer);
  sound.switching = true;
  renderSoundSettings();
  const practising = trainer.active && trainer.q && trainer.phase !== 'overlay';
  if (practising && trainer.phase !== 'paused') trainer.pause();
  await sound.stop();
  if (revision !== sound.switchRevision) return false;
  try { await sound.choose(options); }
  catch (e) {
    if (revision !== sound.switchRevision) return false;
    sound.switching = false;
    sound.problem = `No se pudo preparar la salida: ${e.message}`;
    updatePills(); renderSoundSettings();
    notice('#sound-notice', `No se pudo preparar la salida: ${e.message}`); return false;
  }
  if (revision !== sound.switchRevision) return false;
  sound.switching = false;
  updatePills();
  if ($('#settings').classList.contains('active')) renderSettings();
  return true;
}
$('#btn-ir-add').onclick = () => $('#file-ir').click();
$('#file-ir').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const target = { ...active() };
  try {
    if (!target.device) throw new Error('elige una salida explícita antes de añadir su corrección');
    if (file.size > 50e6) throw new Error('el archivo supera 50 MB');
    const data = await file.arrayBuffer();
    // validate it really is a usable impulse response before keeping it
    const ir = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(data.slice(0)).catch(() => { throw new Error('no es un archivo de audio WAV válido'); });
    if (ir.duration > 10) throw new Error('dura más de 10 s; no parece una respuesta al impulso');
    const r = await fetch(`/api/ir?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: data });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    sound.irs = j.list;
    const p = S().profiles.find((x) => x.id === target.id);
    if (!p || p.api !== target.api || p.device !== target.device) {
      renderSoundSettings();
      throw new Error('la salida del perfil cambió durante la carga. El archivo se guardó, pero debes seleccionarlo explícitamente para la salida adecuada');
    }
    setProfile({ ...p, correction: j.url }); store.save();
    await applySound();
  } catch (err) { $('#profile-info').textContent = `No se pudo añadir "${file.name}": ${err.message}`; }
};
$('#btn-ir-del').onclick = async () => {
  const ir = sound.irs.find((i) => i.url === active().correction && !i.builtin);
  if (!ir) return;
  const users = S().profiles.filter((p) => p.correction === ir.url).map((p) => `«${p.name}»`);
  if (!confirm(`¿Quitar la corrección "${ir.name}"? Dejará de aplicarse en ${users.join(', ')}.`)) return;
  try {
    const r = await fetch(`/api/ir?name=${encodeURIComponent(ir.name)}`, { method: 'DELETE' });
    const j = await r.json(); if (!r.ok) throw new Error(j.error);
    sound.irs = j;
    for (const p of S().profiles) if (p.correction === ir.url) setProfile({ ...p, correction: '' });
    store.save();
    await applySound();
  } catch (e) { $('#profile-info').textContent = `No se pudo quitar la corrección: ${e.message}`; }
};
function exportProgress() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(store.data, null, 1)], { type: 'application/json' }));
  a.download = `oido-progreso-${todayKey()}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#btn-export').onclick = exportProgress;
$('#btn-load-server').onclick = async () => {
  if (!confirm('Se descargará una copia de este progreso y después se cargará el archivo del servidor. No se fusionan los dos historiales. ¿Continuar?')) return;
  const button = $('#btn-load-server'); button.disabled = true;
  exportProgress();
  try { await store.loadServer(); await applySound(); renderSettings(); }
  catch (e) { notice('#save-notice', `No se pudo cargar el archivo. La copia local sigue protegida: ${e.message}`); }
  finally { button.disabled = false; }
};

// ───────────────────────── boot ─────────────────────────
let recovering = false;
async function recoverSound() {
  if (recovering || !store.data) return;
  recovering = true;
  try {
    if (trainer.active && trainer.phase !== 'overlay' && trainer.phase !== 'paused') trainer.pause();
    await sound.choose(); updatePills();
  } catch (e) { notice('#sound-notice', `No hay sonido disponible: ${e.message}`); }
  finally { recovering = false; }
}
async function boot() {
  await store.load();
  let heartbeatActive = false;
  const heartbeat = async () => {
    if (heartbeatActive) return;
    heartbeatActive = true;
    try {
      const response = await fetch('/api/heartbeat', { signal: AbortSignal.timeout(4000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      store.reconnected();
      store.flush();
    } catch (e) { store.disconnected(e); }
    finally { heartbeatActive = false; }
  };
  setInterval(heartbeat, 10000);
  window.addEventListener('online', heartbeat);
  kb = new Keyboard($('#kb'), { low: 36, high: 96, onPress: (n) => midi.simulate('noteon', { note: n, vel: 90 }), onRelease: (n) => midi.simulate('noteoff', { note: n }) });
  midi.prefer(S().midiIn);
  midi.init().then(updatePills);
  await sound.loadIrs();
  show('home');
  try { await sound.choose(); } catch (e) { notice('#sound-notice', e.message); }
  if (sound.current !== sound.samples) setTimeout(() => sound.loadSamples().catch((e) => console.warn('Fallback unavailable', e.message)), 3000);
  updatePills();
  // Pianos and audio interfaces appear/disappear when they are switched on/off.
  const recheck = async () => {
    if (recovering || sound.switching || sound.busy) return;
    const old = sound.current;
    if (old === sound.direct) {
      await sound.direct.refresh();
      if (!sound.direct.ready || !sound.direct.info.info?.active) { sound.fail(sound.direct.info.reason || 'salida interrumpida'); return recoverSound(); }
      return;
    }
    if (old === sound.pianoteq || active().engine === 'standalone') {
      await sound.pianoteq.refresh();
      if (old === sound.pianoteq && !sound.pianoteq.ready) return recoverSound();
    }
    if (trainer.active) { if (sound.upgradeDue()) sound.routeDirty = true; return; }
    if (sound.upgradeDue()) await recoverSound();
  };
  navigator.mediaDevices.addEventListener?.('devicechange', () => setTimeout(() => {
    sound.retryNow();
    if (trainer.active) sound.routeDirty = true; else recoverSound();
  }, 500));
  let routeKey = '';
  midi.addEventListener('status', () => {
    // An instrument switched on may bring its audio output, or allow the host to read it directly.
    const key = `${midi.status}|${midi.inputs[0]?.name ?? ''}`;
    if (key === routeKey) return;
    routeKey = key;
    if (midi.status !== 'connected' && active().engine !== 'midi') return;
    sound.retryNow();
    if (trainer.active) sound.routeDirty = true; else if (!sound.busy) recoverSound();
  });
  setInterval(recheck, 5000);
}
let pianoCheck;
function renderPianoCheck() {
  if (!pianoCheck) return;
  const pedal = (cc) => pianoCheck.completed.has(cc) ? '✓' : 'pendiente';
  const status = $('#check-midi');
  const text = `${midi.deviceName || 'Piano no detectado'} · notas pulsadas y soltadas: ${pianoCheck.pairs}/3 · derecho ${pedal(64)} · central ${pedal(66)} · izquierdo ${pedal(67)}`;
  if (status.textContent !== text) status.textContent = text;
}
function endPianoCheck() {
  pianoCheck = null;
  $('#check-midi').textContent = '';
  $('#check-audio').textContent = '';
}
$('#piano-check').addEventListener('toggle', (e) => { if (!e.currentTarget.open) endPianoCheck(); });
$('#btn-check-midi').onclick = () => {
  pianoCheck = { held: new Set(), pairs: 0, pressing: new Set(), completed: new Set() };
  renderPianoCheck();
};
midi.addEventListener('status', renderPianoCheck);
midi.addEventListener('disconnect', () => { pianoCheck?.held.clear(); pianoCheck?.pressing.clear(); renderPianoCheck(); });
midi.addEventListener('raw', ({ detail: { data, input, source } }) => {
  if (!pianoCheck || source !== 'midi') return;
  const [status, key, value] = data, type = status & 0xf0;
  const voice = `${input}:${status & 15}:${key}`;
  if (type === 0x90 && value > 0) pianoCheck.held.add(voice);
  else if (type === 0x80 || type === 0x90) {
    if (pianoCheck.held.delete(voice)) pianoCheck.pairs = Math.min(3, pianoCheck.pairs + 1);
  } else if (type === 0xb0 && [64, 66, 67].includes(key)) {
    if (value >= 64) pianoCheck.pressing.add(voice);
    else if (pianoCheck.pressing.delete(voice)) pianoCheck.completed.add(key);
  }
  renderPianoCheck();
});
$('#btn-check-audio').onclick = async (e) => {
  const button = e.currentTarget, status = $('#check-audio');
  button.disabled = true;
  const visible = () => $('#settings').classList.contains('active') && $('#piano-check').open;
  status.textContent = 'Preparando la salida…';
  try {
    const prepared = await applySound();
    if (!visible()) return;
    if (!prepared) { status.textContent = 'No se pudo preparar la salida. Comprueba el aviso de sonido y vuelve a probar.'; return; }
    const route = sound.current === sound.direct ? `${sound.name} (${sound.direct.info.info?.effective?.device ?? 'motor en vivo'})`
      : sound.current === sound.pianoteq ? sound.pianoteq.info.device || 'Pianoteq'
      : sound.current === sound.instrument ? `${sound.instrument.output?.name || 'el instrumento'} por MIDI`
      : sound.browserDevice()?.label || 'la salida predeterminada de Windows';
    const result = await sound.play([{ t: 0, notes: [60], dur: 0.6, vel: 0.38 }]);
    if (visible()) status.textContent = result.cancelled ? 'La nota de prueba se canceló.'
      : `Nota enviada a ${route}. Confirma dónde la oyes; esto no mide el sonido acústico.`;
  } catch (e) { if (visible()) status.textContent = `No se pudo enviar la nota: ${e.message}`; }
  finally { button.disabled = false; }
};
/** The player's ear is the only judge of playing latency here; the host adds the digital part it can actually time. */
$('#latency-verdict').addEventListener('click', async (e) => {
  const verdict = e.target.closest('button[data-verdict]')?.dataset.verdict;
  if (!verdict) return;
  const live = sound.current === sound.direct, effective = live ? sound.direct.info.info?.effective : null;
  let midiToDacMs = null;
  if (live) {
    try {
      const r = await fetch('/api/live/status', { signal: AbortSignal.timeout(4000) });
      if (r.ok) midiToDacMs = (await r.json()).info?.timings?.midiToDacMs?.median ?? null;
    } catch {}
  }
  const route = effective ? `${sound.name} · ${effective.device}` : sound.name;
  S().latencyChecks = [...S().latencyChecks, { at: new Date().toISOString(), verdict, output: active().name, route, midiToDacMs }].slice(-10);
  store.save();
  const digital = midiToDacMs !== null
    ? ` Parte digital medida en el ordenador: ${ms(midiToDacMs)} (espera del motor + latencia declarada por el controlador; no incluye la entrada USB-MIDI, la conversión ni el aire).`
    : live ? ' Para medir la parte digital, deja que el motor lea el piano directamente («Oír lo que toco» con el piano conectado).' : '';
  const advice = verdict === 'immediate' ? ''
    : !live ? ` Ahora suena con ${sound.name}, que tiene más latencia que Pianoteq en vivo; revisa el aviso de sonido.`
    : ' Prueba «Detectar» en el perfil de esta salida, un búfer menor o el modo de baja latencia del panel de tu controlador.';
  $('#check-latency').textContent = `Anotado (${route}).${digital}${advice}`;
});
$('#btn-diagnostics').onclick = async () => {
  try {
    const r = await fetch('/api/diagnostics'); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    const live = sound.current === sound.direct ? sound.direct.info.info ?? {} : null;
    $('#diagnostics').textContent = JSON.stringify({ ...j, midi: midi.status, physicalMidi: midi.diagnostics,
      sound: { engine: sound.name, activeProfile: active(), soundingProfile: sound.profileId, profiles: S().profiles.length,
        effective: live?.effective ?? null,
        levels: live ? { outputPeakDbfs: dbfs(live.outputSamplePeak), instrumentPeakDbfs: dbfs(live.instrumentSamplePeak), clippedSamples: live.ceilingClippedSamples ?? 0 } : null,
        degraded: sound.degraded, problem: sound.problem || null, strictLatency: S().strictLatency, preferredMidiIn: S().midiIn || null, latencyChecks: S().latencyChecks },
      audioContext: sound.samples?.ctx.state, browserSamplesLatencyEstimateMs: sound.samples ? Math.round(sound.samples.outputLatency * 1000) : null, progress: store.status || 'Guardado' }, null, 2);
  } catch (e) { $('#diagnostics').textContent = `Diagnóstico no disponible: ${e.message}`; }
};
window.oido = { trainer, midi, sound, store, show }; // debugging & automated tests
window.addEventListener('unhandledrejection', (e) => notice('#sound-notice', `Error inesperado: ${e.reason?.message || e.reason}. Pausa y vuelve a iniciar el ejercicio.`));
boot().catch((e) => notice('#sound-notice', `No se pudo iniciar Oído: ${e.message}`));
