import { EXERCISES, TONICS } from './exercises.js';
import { noteName, pcName, pc, median } from './theory.js';
import { recordAnswer, recordExposure, trialKind, evidenceSummary, pieceLearning, itemHistory, learningContext, pickItem, masteryStatus, setLevel, markMastered, recommendLevel, placementRecommendation, todayKey, streak } from './progress.js';
import { pieceSVG, pieceScript, tieChains, keyName, barNo, barLabel, heldBeat, pacedBeat, writtenBeat, spelled, tempoUnit } from './score.js';
import { scorePerformance, StudyFollower } from './performance.js';
import { pieceQuestionScript, barExtract, statusMap, pieceFeedback, studyFeedback, expectedNames, silenceWait, songTiming, tieProgressEvents, STUDY_PASS } from './piece-session.js';
import { APPLY_STEPS } from './apply.js';
import { registerLibrary, songById, songMaterial, songHands, SONG_LEVELS, SONG_TEMPOS, allSongs, currentSong } from './songs.js';
import { songTransport, sameModeKeys, keyInterval, keyBySemitones } from './transpose.js';
import { remainingEvents, validateEvents } from './midi-events.js';
import { dueItems, practiceScope, masteryScope, practiceItems, practicePlan, practiceAdvice } from './practice.js';
import { scoreSVG } from './notation.js';
import { SampleEngine, PianoteqEngine, LiveEngine, MidiOutEngine } from './audio.js';
import { Midi } from './midi.js';
import { Keyboard, computerKeyToMidi } from './keyboard.js';
import { DEFAULTS } from './model.js';
import { BLOCKS, ENGINES, GAIN_DB, MAX_PROFILES, RATES, normalizeProfile, matchPort, browserOutput, describe, formatDb, preferredRate } from './audio-profile.js';
import { parseWav, analyzeIr, irWarnings } from './ir-analysis.js';
import { ProgressStore } from './store.js';
import { bindProgressRestore } from './progress-restore.js';
import { bindScoreImport } from './score-import.js';
import { bindSongImport } from './song-import.js';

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
  /** New hardware is new evidence: a failure right after it waits seconds, not the long-outage 30 s step. */
  hardwareChanged() { this.failures = Math.min(this.failures, 1); this.retryNow(); },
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
    irUi.bypass = false; // a (re)applied output always starts with its stored correction (host and samples reset too)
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
    if (p.engine === 'live' && p.api === 'asio') {
      const reason = this.direct.info.available === false ? 'el motor en vivo no está disponible' : this.failure || 'salida inactiva';
      throw new Error(`El controlador ASIO de «${p.device}» no pudo abrir la salida (${reason}). Pulsa «Detectar» en Ajustes para probar las frecuencias del dispositivo.`);
    }
    if (p.engine === 'standalone') {
      await this.pianoteq.refresh();
      await this.pianoteq.activate(S().pianoteqPreset).catch(() => {});
      if (!valid()) return;
      if (this.pianoteq.ready) { await this.select(this.pianoteq, 'Pianoteq', p.id); return; }
      const reason = this.pianoteq.info.reason || 'Pianoteq como aplicación no está disponible';
      this.problem = `${reason.replace(/\.$/, '')}. Se intentará usar el sonido del navegador con la salida del perfil.`;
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
    validateEvents(events);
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
  async pausePlayback() {
    const engine = this.current;
    if (engine === this.samples) {
      try { await engine.suspend(); return { mode: 'suspended', engine }; }
      catch (e) { notice('#sound-notice', `No se pudo suspender el audio: ${e.message}`); }
    }
    if (engine === this.direct) {
      try {
        const frame = await engine.pausePlayback();
        return { mode: 'suspended', clock: 'frame', engine, frame: frame.acceptedAtAudioFrame, rate: frame.rate };
      } catch (e) { notice('#sound-notice', `No se pudo pausar Pianoteq en vivo: ${e.message}. Se reconstruirá desde la posición actual.`); }
    }
    await this.stop();
    return { mode: 'stopped', engine };
  },
  async resumePlayback(paused) {
    if (!paused || paused.mode !== 'suspended') return;
    if (paused.engine !== this.current) throw new Error('El motor de sonido cambió mientras la práctica estaba en pausa.');
    if (paused.clock === 'frame' && paused.engine === this.direct) return paused.engine.resumePlayback();
    return paused.engine.resume();
  },
  /** A note from the on-screen/computer keyboard (the real piano makes its own sound). */
  screen(n, down) {
    if (this.busy || this.switching) return;
    if (trainer.phase === 'paused' && down) return;
    try { this.current?.live([down ? 0x9f : 0x8f, n, down ? 97 : 0]); }
    catch (e) { notice('#sound-notice', `No se pudo tocar por la salida seleccionada: ${e.message}`); }
  },
  /** Monitoring: what is played on the piano also sounds through the app's engine. */
  live(bytes) {
    if (this.busy || this.switching) return;
    if (trainer.phase === 'paused') {
      const type = bytes[0] & 0xf0;
      const release = type === 0x80 || (type === 0x90 && bytes[2] === 0);
      const pedal = type === 0xb0 && [64, 66, 67].includes(bytes[1]);
      if (active().monitor && this.current?.live && this.current !== this.instrument &&
          !(this.current === this.direct && this.direct.nativeMidi) && (release || pedal)) {
        this.current.live(bytes);
      }
      return;
    }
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
  if (sound.problem) {
    if (!sound.current && !sound.switching && !sound.busy) txt = 'Sonido no disponible';
    cls = !sound.current || (sound.degraded && S().strictLatency) ? 'bad' : 'warn';
    title = sound.problem;
  }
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
  if (id !== 'settings') { endPianoCheck(); if (irUi.bypass) setCorrectionBypass(false); }
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  $(`#${id}`).scrollTop = 0;
  if (id === 'home') renderHome();
  if (id === 'stats') renderStats();
  if (id === 'settings') renderSettings();
}
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { if (trainer.active) trainer.finish(); show(b.dataset.go); }));

// ───────────────────────── home ─────────────────────────
const TEMPOS = [40, 50, 60, 66, 72, 80, 90, 100, 110, 120, 140, 160];
const tempoOptions = (value, min, max) => [...new Set([...TEMPOS.filter((t) => t >= min && t <= max), value])].sort((a, b) => a - b)
  .map((t) => `<option value="${t}" ${t === value ? 'selected' : ''}>${t} pulsos/min</option>`).join('');

// ───────────────────────── songs (card controls + local library) ─────────────────────────
const songLibrary = { errors: [], dir: '' };
async function loadSongLibrary() {
  try {
    const r = await fetch('/api/songs', { signal: AbortSignal.timeout(6000) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const lib = await r.json();
    const res = registerLibrary(lib.songs ?? []);
    songLibrary.errors = [...(lib.errors ?? []), ...res.errors];
    songLibrary.dir = lib.dir ?? '';
  } catch (e) { songLibrary.errors = [{ file: '', error: `No se pudo leer la biblioteca local: ${e.message}` }]; }
}
/** The level of the songs exercise follows the chosen song (levels group the catalogue; they are not a path). */
function syncSongLevel() {
  const es = store.data.exercises.songs, song = currentSong(S());
  if (S().song !== song.id) S().song = song.id;
  if (es.level !== song.level) setLevel(es, song.level);
}
function songRecord(es, song, transport) {
  const takes = (es.trials ?? []).filter((t) => t.item === song.id && t.score &&
    (transport.active ? t.variant?.endsWith(transport.scope) : !t.variant?.includes('|transpose:')));
  const whole = takes.filter((t) => t.ok && t.score.mode === 'tempo' && t.variant.startsWith(`${songHands(song).length === 2 ? 'both' : songHands(song)[0]}|all|`));
  const best = whole.length ? Math.max(...whole.map((t) => t.score.bpm)) : 0;
  return !takes.length ? 'Todavía sin tocar'
    : `${takes.length} ${takes.length === 1 ? 'intento' : 'intentos'}${best ? ` · entera con ritmo a ${best} ${tempoUnit(song)}${best >= song.bpm ? ' ✓' : ` (recomendado ${song.bpm})`}` : ''}`;
}
let songPreviewOpen = false;
function songSetup(es) {
  syncSongLevel();
  const s = S(), song = currentSong(s);
  const { hands, sections, section, compiled, model, click, accomp, playback, transport, outside } = songMaterial(song, s);
  const chains = tieChains(model);
  const hasTies = chains.length > 0;
  const hasOptionalTie = chains.some((chain) => chain.segments.some((segment) => segment.optional));
  const hasEditorialParentheses = model.staves.some((staff) => staff.events.some((event) =>
    event.notes.some((note) => note.parenthetical)));
  const tieHelp = hasTies
    ? ` · Si tocas una ligadura, ataca una vez al inicio y mantén la tecla; las continuaciones no se reatacan. El pedal no sustituye la tecla y la duración no se puntúa.${hasOptionalTie ? ' ( ) marca un ataque opcional; en una cadena solo puede omitirse el inicio.' : ''}${hasEditorialParentheses ? ' (( )) es editorial: la nota sigue siendo obligatoria.' : ''}`
    : '';
  const opt = (v, text, sel) => `<option value="${escapeHtml(String(v))}" ${sel ? 'selected' : ''}>${escapeHtml(text)}</option>`;
  const select = (key, label, options, attrs = '', value = s[key]) => `<label class="card-option">${label} <select data-practice-setting="${key}"${attrs}>${options.map(([v, text]) => opt(v, text, String(value) === String(v))).join('')}</select></label>`;
  const groups = SONG_LEVELS.map((name, level) => {
    const list = allSongs().filter((x) => x.level === level).sort((a, b) => Number(!a.builtin) - Number(!b.builtin) || a.id - b.id);
    return list.length ? `<optgroup label="${level + 1}. ${escapeHtml(name)}">${list.map((x) => opt(x.id, `${x.title}${x.builtin ? '' : ' · biblioteca'}`, x.id === song.id)).join('')}</optgroup>` : '';
  }).join('');
  const controls = [`<label class="card-option song-pick">Canción <select data-song aria-label="Canción">${groups}</select></label>`,
    select('songMode', 'Modalidad', [['study', 'A mi ritmo (espera cada nota)'], ['tempo', 'Con ritmo']])];
  if (s.songMode === 'tempo') controls.push(select('songTempo', 'Tempo', SONG_TEMPOS.map((p) => [p, `${p} % · ${Math.round((compiled.tempo.bpm * p) / 100)} ${tempoUnit(compiled)}${p === 100 ? ' (recomendado)' : ''}`]), ' data-number'));
  const byStaff = song.practiceGrouping === 'staff';
  if (hands.length === 2) controls.push(byStaff
    ? select('songHand', 'Pentagramas', [['both', 'Ambos'], ['right', 'Superior'], ['left', 'Inferior']])
    : select('songHand', 'Manos', [['both', 'Las dos'], ['right', 'Derecha'], ['left', 'Izquierda']]));
  if (sections.length > 1) controls.push(select('songSection', 'Sección', sections.map((x) => [x.id, x.name]), '', section.id));
  if (playback.form) controls.push(select('songRepeats', 'Repeticiones', [['expand', 'Tocarlas como en la partitura'], ['written', 'Una pasada por compás']], '', playback.unfold ? 'expand' : 'written'));
  if (playback.hasOptional) controls.push(select('songOptional', 'Notas entre paréntesis', [['free', 'Opcionales (tocar u omitir)'], ['required', 'Tocarlas siempre']], '', playback.optional));
  const check = (key, label) => `<label class="card-option check"><input type="checkbox" data-practice-setting="${key}" data-bool ${s[key] ? 'checked' : ''}> ${label}</label>`;
  if (s.songMode === 'study') controls.push(check('songGuide', 'Mostrar notas y teclas'));
  else {
    controls.push(check('songClick', 'Metrónomo'));
    if (hands.length === 2 && s.songHand !== 'both') controls.push(check('songAccomp', byStaff ? 'El otro pentagrama suena' : 'La otra mano suena'));
  }
  const errors = songLibrary.errors.length ? `<details class="small song-errors"><summary>⚠ ${songLibrary.errors.length} ${songLibrary.errors.length === 1 ? 'archivo' : 'archivos'} de la biblioteca con errores</summary><ul>${songLibrary.errors.map((e) => `<li><b>${escapeHtml(e.file)}</b> ${escapeHtml(e.error)}</li>`).join('')}</ul></details>` : '';
  const credit = [song.composer, song.arranger && `arr. ${song.arranger}`, song.source].filter(Boolean).join(' · ');
  const interval = `${transport.semitones > 0 ? '+' : ''}${transport.semitones} semitonos`;
  const transportControls = `<fieldset class="song-transport"><legend>Transportar</legend>
    <label>Tonalidad <select data-song-key>${sameModeKeys(song.key).map((key) => opt(key, `${keyName(key)}${key === song.key ? ' (original)' : ''}`, key === transport.key)).join('')}</select></label>
    <label>Semitonos <input data-song-semitones type="number" min="-87" max="87" step="1" value="${transport.semitones}"></label>
    <button type="button" data-song-restore ${!transport.active ? 'disabled' : ''}>Restaurar original</button>
    <p class="small" role="status" data-song-transport-status>Original: ${keyName(song.key)} → ${keyName(transport.key)} · ${interval}.
      ${transport.active ? 'El original no se modifica. Progreso independiente; las digitaciones se conservan, pero pueden resultar incómodas.' : ''}</p>
    ${outside.length ? `<p class="small song-range-warning" role="alert">${outside.length} notas fuera del piano (La0–Do8), empezando en el compás ${barNo(model, outside[0].bar)}. No se cambian octavas ni se omiten notas. Reduce el transporte o restaura el original para escuchar y practicar esta sección.</p>` : ''}
    </fieldset>`;
  const modeHelp = s.songMode === 'study' ? (s.songGuide
    ? 'Sin reloj. La partitura muestra todos los nombres y el piano marca las teclas del siguiente ataque.'
    : 'Sin reloj. Mantén juntas las teclas de cada acorde para avanzar; los arpegios se pueden tocar nota a nota.')
    : compiled.expression?.length || compiled.holds?.length ? (click || accomp
      ? 'Con una guía sonora, la corrección y el cursor siguen su pulso, también en los calderones. Desactiva las guías para frasear sin seguir ese reloj.'
      : 'Sin guías: la corrección admite flexibilidad en los pasajes marcados y los calderones. Desplaza la partitura a mano; sigue tocando aunque falles.')
      : `La cuenta marca la entrada. Sigue tocando aunque falles; la corrección llega al final.${compiled.tempo.changes.length ? ' El porcentaje se aplica a todos los cambios de tempo.' : ''}`;
  return `<div class="card-setup">${controls.join('')}</div>${transportControls}
    <p class="small muted">${modeHelp}${tieHelp}</p>
    <p class="small muted level-detail">${escapeHtml(`${keyName(transport.key)} · ${song.time[0]}/${song.time[1]} · ${song.bars - (song.pickup ? 1 : 0)} compases${song.pickup ? ' y anacrusa' : ''}${credit ? ` · ${credit}` : ''}`)}<br>
    <b>${escapeHtml(songRecord(es, song, transport))}</b>${song.notes ? `<br>${escapeHtml(song.notes)}` : ''}</p>${originals(song, transport)}${errors}
    <details class="song-preview" ${songPreviewOpen ? 'open' : ''}><summary>Ver partitura${transport.active ? ' transportada' : ''}</summary>
      <div class="notation">${songPreviewOpen ? pieceSVG(model, { width: 920, maxBars: 4, sys: s.notation }) : ''}</div></details>
    <div class="song-library-actions">
      <button type="button" data-song-import title="Archivos JSON de Oído, por ejemplo transcritos por una IA. También puedes soltarlos sobre esta pantalla.">Importar canciones (JSON)</button>
      <a class="button" href="/api/ai-kit" download title="Especificación, validador, prompt y ejemplos para pedir a una IA la transcripción de un PDF">Kit de transcripción para IA</a>
      <button type="button" class="ghost" data-score-import title="Alternativa: importar MusicXML o reconocer un PDF automáticamente">MusicXML o reconocer PDF</button>
    </div>`;
}
/** Links to the original PDF (at its first page) and the AI report saved with a library song. */
function originals(song, transport) {
  const a = song.assets;
  if (!a?.pdf && !a?.report) return '';
  const file = encodeURIComponent(song.file), first = /^\d+/.exec(a.pages ?? '')?.[0];
  return `<p class="small song-originals">${a.pdf ? `<a href="/api/song-library/asset?file=${file}&amp;kind=pdf${first ? `#page=${first}` : ''}" target="_blank" rel="noopener">Partitura original${transport?.active ? ` · ${keyName(song.key)}, no transportada` : ''}${a.pages ? ` (págs. ${escapeHtml(a.pages)})` : ''}</a>` : ''}${a.pdf && a.report ? ' · ' : ''}${a.report ? `<a href="/api/song-library/asset?file=${file}&amp;kind=report" target="_blank" rel="noopener">Informe de transcripción</a>` : ''}</p>`;
}

bindSongImport({ sound,
  installed: async () => { await loadSongLibrary(); renderHome(); return allSongs(); },
  practice: (id) => {
    if (!songById(id)) return;
    S().song = id; S().songSection = 'all'; S().songTranspose = 0; S().songTransposeKey = ''; syncSongLevel(); store.save(true); renderHome();
    $('#card-songs')?.scrollIntoView({ block: 'center' });
    $('[data-song]')?.focus({ preventScroll: true });
  } });

bindScoreImport({ sound, midi, installed: async (id) => {
  await loadSongLibrary();
  renderHome();
  if (!allSongs().some((song) => song.file === `import-${id}.json`)) {
    throw new Error('La pieza se guardó, pero Oído no pudo cargarla. Consulta los avisos de la biblioteca.');
  }
} });

/** Setup controls that belong to one exercise: level (with evidence marks), mode and tempo, right where you choose. */
function cardSetup(ex, es, sys) {
  if (ex.id === 'songs') return songSetup(es);
  const mastered = new Set(es.masteredLevels ?? []);
  const reco = recommendLevel(es, ex.levels.length);
  const piece = !!ex.levels[es.level].piece;
  const s = S();
  const level = `<label class="card-option">Nivel <select data-level="${ex.id}" aria-label="Nivel de ${escapeHtml(ex.title)}">${ex.levels.map((l, i) =>
    `<option value="${i}" ${i === es.level ? 'selected' : ''}>${i + 1}. ${escapeHtml(ex.levelLabel(i, sys))}${mastered.has(i) ? ' ✓' : i === reco && i !== es.level ? ' · recomendado' : ''}</option>`).join('')}</select></label>`;
  const select = (key, label, options) => `<label class="card-option">${label} <select data-practice-setting="${key}">${options.map(([v, text]) =>
    `<option value="${v}" ${String(s[key]) === String(v) ? 'selected' : ''}>${text}</option>`).join('')}</select></label>`;
  const extra = [];
  if (ex.id === 'reading') {
    if (ex.levels[es.level].items.some((it) => it !== 102)) extra.push(select('readingClef', 'Clave', [['treble', 'Sol'], ['bass', 'Fa'], ['mixed', 'Ambas']]));
    if (piece) {
      extra.push(select('readingMode', 'Modalidad', [['study', 'Estudio a tempo libre'], ['tempo', 'Lectura continua a tempo']]));
      if (s.readingMode === 'tempo') extra.push(`<label class="card-option">Tempo <select data-practice-setting="readingBpm" data-number>${tempoOptions(s.readingBpm, 40, 120)}</select></label>`);
    }
  }
  if (ex.id === 'rhythm') {
    extra.push(select('rhythmMode', 'Modelo', [['ear', 'Escuchar e imitar'], ['read', 'Leer sin oír el modelo']]));
    extra.push(`<label class="card-option">Tempo <select data-practice-setting="rhythmBpm" data-number>${tempoOptions(s.rhythmBpm, 40, 160)}</select></label>`);
  }
  const why = mastered.has(es.level) ? 'Nivel ya dominado: practicarlo es repaso y no te hace avanzar solo.'
    : reco > es.level ? `Las pruebas indican que puedes ir al nivel ${reco + 1}.`
    : ex.id === 'reading' && piece && s.readingMode === 'study' ? 'El estudio prepara la pieza; el nivel se supera leyendo a tempo.' : '';
  return `<div class="card-setup">${level}${extra.join('')}</div>
    <p class="small muted level-detail">${escapeHtml(ex.levelDetail?.(es.level, sys) ?? '')}${why ? ` ${why}` : ''}</p>`;
}

function renderHome() {
  const d = store.data; const today = d.daily[todayKey()];
  const st = streak(d.daily);
  $('#today-line').textContent = today
    ? `Hoy: ${today.n} respuestas · ${pct(today.ok / today.n)} correctas${st > 1 ? ` · racha de ${st} días 🔥` : ''}`
    : st ? `Racha de ${st} días. ¡Unos minutos hoy para mantenerla!` : 'Unos minutos al día dan más resultado que una sesión larga a la semana.';
  const sys = S().notation;
  const blocks = practicePlan(d);
  const last = [...d.sessions].reverse().find((s) => EXERCISES[s.ex]);
  const resume = last ? EXERCISES[last.ex] : null;
  $('#hero-actions').innerHTML = `<button class="primary big-action" id="btn-plan">▶ Empezar la práctica de hoy</button>
    ${resume ? `<button class="big-action" id="btn-resume">↺ Retomar ${escapeHtml(resume.title)} · nivel ${d.exercises[resume.id].level + 1}</button>` : ''}`;
  $('#practice-plan').innerHTML = `<p>${blocks.map((b) => `${b.review ? 'Repaso de ' : ''}${EXERCISES[b.id].title}${b.review ? `, nivel ${b.level + 1}` : ''} · ${b.count}`).join(' → ')}</p>
    <p class="small muted">${blocks.map((b) => b.reason).join(' · ')}. El pedal central también la inicia. O elige un ejercicio abajo.</p>`;
  $('#btn-plan').onclick = () => trainer.startPlan();
  if (resume) $('#btn-resume').onclick = () => trainer.start(resume.id);
  $('#cards').innerHTML = Object.values(EXERCISES).map((ex, i) => {
    const es = d.exercises[ex.id]; const items = practiceItems(ex, S(), es.level);
    const scope = practiceScope(ex.id, S(), es.level);
    const piece = !!ex.levels[es.level].piece;
    const ms = masteryStatus(es, items, masteryScope(ex.id, S(), es.level), ex.masteryRule?.(es.level));
    const all = ex.allItems;
    const chips = all.length > 15 ? items : all;
    const due = piece ? 0 : dueItems(es, items, scope).length;
    const hasPieces = ex.levels.some((l) => l.piece) && ex.id !== 'apply' && ex.id !== 'songs';
    const meta = ex.id === 'songs' ? `${allSongs().length} canciones · ${ms.answered}/${ms.needed} interpretaciones limpias de esta`
      : ms.answered ? `${ms.answered}/${ms.needed} ${piece ? 'piezas' : 'respuestas'} sin ayuda en este nivel` : 'Nivel sin practicar';
    return `<div class="card" id="card-${ex.id}">
      <span class="tag">${i === 0 ? 'Recomendado para empezar' : ex.id === 'absolute' ? 'Memoria de notas · opcional' : ex.id === 'reading' ? 'Lectura a primera vista' : ex.id === 'rhythm' ? 'Pulso y ritmo' : ex.id === 'apply' ? 'Piezas · une las habilidades' : ex.id === 'songs' ? 'Repertorio · canciones populares' : ex.id === 'progressions' ? 'Armonía · funciones y cadencias' : 'Oído y teclado'}</span>
      <h2>${ex.title}</h2>
      <p>${ex.subtitle}</p>
      ${cardSetup(ex, es, sys)}
      ${piece ? '' : `<div class="chips">${[...chips].sort((a, b) => a - b).map((it) => `<span class="chip ${items.includes(it) ? '' : 'locked'}">${ex.itemLabel(it, sys)}</span>`).join('')}</div>`}
      <div class="meta"><span>${meta}</span><span>${es.total ? `${pct(es.correct / es.total)} global` : 'Sin empezar'}</span></div>
      <div class="bar" title="Preparación del nivel actual" role="progressbar" aria-label="Preparación del nivel de ${escapeHtml(ex.title)}" aria-valuenow="${Math.round(ms.progress * 100)}" aria-valuemin="0" aria-valuemax="100"><div style="width:${Math.round(ms.progress * 100)}%"></div></div>
      ${due ? `<p class="small">${due} elementos para repasar en este contexto</p>` : ''}
      <div class="actions"><button class="primary" data-start="${ex.id}">${es.total ? 'Continuar' : 'Empezar'}</button>
      <button data-learn="${ex.id}">${ex.id === 'songs' ? 'Cómo funciona' : piece ? 'Ver la introducción' : 'Aprender / recordar'}</button>
      ${hasPieces ? `<button data-placement="${ex.id}" title="Una pieza por nivel avanzado a tempo libre; se detiene en la primera que no salga limpia">Prueba de nivel</button>` : ''}
      ${ex.id === 'functional' && es.total ? '<button id="btn-transfer">Probar otra tonalidad</button>' : ''}</div>
    </div>`;
  }).join('');
  document.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => trainer.start(b.dataset.start)));
  document.querySelectorAll('[data-learn]').forEach((b) => b.addEventListener('click', () => trainer.start(b.dataset.learn, { teach: true })));
  document.querySelectorAll('[data-placement]').forEach((b) => b.addEventListener('click', () => trainer.start(b.dataset.placement, { placement: true })));
  document.querySelectorAll('[data-level]').forEach((el) => el.onchange = () => {
    const es = d.exercises[el.dataset.level];
    // Choosing a level only moves this exercise; skipped levels are not marked as mastered and old evidence stays.
    setLevel(es, Number(el.value)); store.save(true); renderHome();
    $(`[data-level="${el.dataset.level}"]`).focus({ preventScroll: true });
  });
  document.querySelectorAll('[data-practice-setting]').forEach((el) => el.onchange = () => {
    const key = el.dataset.practiceSetting;
    S()[key] = 'bool' in el.dataset ? el.checked : 'number' in el.dataset ? Number(el.value) : el.value; store.save(); renderHome();
    $(`[data-practice-setting="${key}"]`)?.focus({ preventScroll: true });
  });
  document.querySelectorAll('[data-song]').forEach((el) => el.onchange = () => {
    S().song = Number(el.value); S().songSection = 'all'; S().songTranspose = 0; S().songTransposeKey = ''; syncSongLevel(); store.save(true); renderHome();
    $('[data-song]')?.focus({ preventScroll: true });
  });
  const transport = (semitones, key, focus) => {
    S().songTranspose = semitones; S().songTransposeKey = key; store.save(); renderHome();
    $(focus)?.focus({ preventScroll: true });
  };
  const keySelect = $('[data-song-key]'), semitones = $('[data-song-semitones]');
  keySelect.onchange = () => transport(keyInterval(currentSong(S()).key, keySelect.value), keySelect.value, '[data-song-key]');
  semitones.onchange = () => {
    if (!semitones.checkValidity() || semitones.value === '') { semitones.reportValidity(); return; }
    const n = Number(semitones.value);
    transport(n, keyBySemitones(currentSong(S()).key, n), '[data-song-semitones]');
  };
  $('[data-song-restore]').onclick = () => transport(0, '', '[data-song-key]');
  const songModel = songMaterial(currentSong(S()), S());
  $('[data-start="songs"]').disabled = songModel.outside.length > 0;
  $('[data-learn="songs"]').disabled = songModel.outside.length > 0;
  $('.song-preview').ontoggle = (event) => {
    songPreviewOpen = event.target.open;
    if (songPreviewOpen && !event.target.querySelector('svg')) {
      event.target.querySelector('.notation').innerHTML = pieceSVG(songModel.model, { width: 920, maxBars: 4, sys: S().notation });
    }
  };
  const transfer = $('#btn-transfer');
  if (transfer) transfer.onclick = () => trainer.start('functional', { transfer: true, limit: 6 });
}

// ───────────────────────── trainer ─────────────────────────
const trainer = {
  active: false,
  ex: null, es: null, session: null, q: null,
  phase: 'idle', // playing | answering | resolving | confirm | overlay | idle
  token: 0,
  playback: null,
  audioPause: null,
  damperDown: false,
  heldNotes: new Set(),

  get level() { return this.session?.placement?.level ?? this.session?.reviewLevel ?? this.es.level; },
  get pieceLevel() { return !!this.ex?.levels[this.level]?.piece; },
  get items() { return this.session?.reviewItems ?? practiceItems(this.ex, this.settings, this.level); },
  get settings() { return this.session?.settings ?? S(); },
  get scope() { return practiceScope(this.ex.id, this.settings, this.level); },
  get limit() { return this.session?.limit ?? S().sessionLength; },
  get taughtItems() {
    const base = this.scope.replace(/\|level:\d+$/, '');
    return [...new Set(Object.entries(this.es.contexts ?? {}).filter(([scope]) => scope.replace(/\|level:\d+$/, '') === base).flatMap(([, ctx]) => ctx.introduced))];
  },

  clearTake({ preserveScore = false } = {}) {
    this.stopDemonstration({ render: !preserveScore });
    clearTimeout(this.rhythmTimer); this.rhythmTimer = null;
    clearTimeout(this.silenceTimer); this.silenceTimer = null;
    this.silenceDeadline = null;
    if (this.q) { this.q.responseTimes = []; this.q.takeDeadline = null; }
  },
  cancelPlayback(playback = this.playback) {
    if (!playback || playback.cancelled) return;
    playback.cancelled = true;
    clearTimeout(playback.timer);
    if (playback.waiterPending) {
      playback.waiterPending = false;
      playback.resolveWait?.(false);
      playback.resolveWait = null;
    }
    for (const resume of playback.resumeWaiters ?? []) resume();
    playback.resumeWaiters = [];
    if (this.playback === playback) this.playback = null;
  },
  playbackElapsed(playback) {
    if (playback.paused) return playback.offset;
    const elapsed = playback.engine === sound.samples && Number.isFinite(playback.startAt)
      ? playback.engine.ctx.currentTime - playback.startAt - playback.latency
      : (performance.now() - playback.startPerf) / 1000;
    return playback.segmentOffset + Math.max(0, elapsed);
  },
  async schedulePlayback(playback, events) {
    playback.engine = sound.current;
    playback.segmentOffset = playback.offset;
    playback.segmentReady = false;
    playback.schedulePromise = events.length
      ? sound.play(events)
      : Promise.resolve({ endsIn: 0, targetLead: 0, ...(playback.engine?.ctx ? { startAt: playback.engine.ctx.currentTime } : {}) });
    const result = await playback.schedulePromise;
    if (playback.cancelled) return false;
    if (result.cancelled) { playback.transport = 'stopped'; return false; }
    playback.startAt = result.startAt;
    playback.startFrame = result.startFrame;
    playback.sampleRate = result.sampleRate;
    playback.latency = playback.engine?.outputLatency ?? 0;
    playback.startPerf = performance.now() + ((result.targetLead ?? 0) + playback.latency) * 1000;
    playback.segmentReady = true;
    playback.transport = 'scheduled';
    if (!playback.paused) {
      playback.onScheduled?.(() => this.playbackElapsed(playback), this.token);
      this.armPlayback(playback);
    }
    return true;
  },
  armPlayback(playback) {
    clearTimeout(playback.timer);
    if (playback.paused || playback.cancelled || !playback.segmentReady || this.playback !== playback) return;
    const tick = () => {
      if (playback.paused || playback.cancelled || this.playback !== playback) return;
      const elapsed = this.playbackElapsed(playback);
      if (!playback.waitResolved && elapsed + 1e-6 >= playback.waitTarget) {
        playback.waitResolved = true;
        playback.waiterPending = false;
        playback.resolveWait?.(true);
        playback.resolveWait = null;
      }
      if (elapsed + 1e-6 >= playback.duration) {
        playback.finished = true;
        if (this.playback === playback) this.playback = null;
        return;
      }
      const next = playback.waitResolved ? playback.duration : playback.waitTarget;
      playback.timer = setTimeout(tick, Math.max(10, Math.min(80, (next - elapsed) * 1000)));
    };
    tick();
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
    return this.startPlanBlock(plan);
  },

  startPlanBlock(plan) {
    const block = plan.blocks[plan.index];
    return this.start(block.id, { plan, review: block.review, reviewLevel: block.level, reviewScope: block.scope, limit: block.count });
  },

  async start(id, options = {}) {
    if (this.active) this.finish();
    else { this.cancelPlayback(); this.audioPause = null; }
    const tok = ++this.token;
    this.clearTake(); this.closeLesson();
    this.resumePhase = 'answering';
    this.chordNotes?.clear(); this.chordLocked = false;
    this.q = null; this.session = null;
    this.active = true; this.phase = 'playing';
    try {
      if (id === 'songs' && songMaterial(currentSong(S()), S()).outside.length) {
        throw new Error('El transporte deja notas fuera del piano. Reduce los semitonos, elige otra sección o restaura la tonalidad original.');
      }
      if (['reading', 'rhythm', 'apply', 'songs'].includes(id)) {
        const fonts = await document.fonts.load('64px OidoMusic');
        if (!fonts.length) throw new Error('No se pudo cargar la fuente musical local. Reabre Oído o comprueba public\\fonts\\Bravura.otf.');
      }
      await sound.choose();
    } catch (e) { if (tok === this.token) { this.active = false; notice('#sound-notice', e.message); } return; }
    if (tok !== this.token) return;
    updatePills();
    if (id === 'songs') syncSongLevel();
    this.ex = EXERCISES[id]; this.es = store.data.exercises[id];
    $('#practice').classList.toggle('musical-practice', ['reading', 'rhythm', 'apply', 'songs'].includes(id));
    this.es.introduced ??= [];
    this.plan = options.plan ?? null;
    const settings = { ...S(), ...(options.transfer ? { keyMode: 'random', keyChangeEvery: 1 } : {}),
      ...(options.placement ? { readingMode: 'study' } : {}) };
    const level = options.review ? options.reviewLevel ?? this.es.level : this.es.level;
    const scope = practiceScope(id, settings, level);
    const known = options.review && this.ex.levels[level] && level <= this.es.level && (!options.reviewScope || scope === options.reviewScope)
      ? dueItems(this.es, practiceItems(this.ex, settings, level), scope) : [];
    if (options.review && !known.length) {
      this.finish(); show('home');
      notice('#home-plan-note', 'El repaso pendiente cambió. Vuelve a iniciar tu práctica para actualizar los bloques.');
      return;
    }
    const pieceLimit = this.ex.levels[level].piece && id !== 'songs' ? Math.min(6, S().sessionLength) : S().sessionLength;
    const limit = options.limit ?? pieceLimit;
    this.session = { started: Date.now(), n: 0, ok: 0, independentN: 0, independentOk: 0, answers: [], lastItems: [],
      rts: [], levelStart: level, settings, limit: options.review ? Math.min(limit, known.length) : limit,
      mode: options.placement ? 'placement' : options.transfer ? 'transfer' : options.review ? 'review' : 'practice',
      ...(options.placement ? { placement: { level: Math.max(0, this.ex.levels.findIndex((l) => l.piece)), results: [] } } : {}),
      ...(options.review ? { reviewLevel: level, reviewItems: known } : {}) };
    this.session.scopeStart = this.scope;
    const session = this.session;
    this.active = true;
    show('practice');
    $('#p-title').textContent = this.ex.title;
    $('#btn-pause').textContent = 'Pausa · P';
    $('#btn-context').classList.toggle('hidden', !this.ex.hasContext);
    $('#p-sequence').classList.toggle('hidden', !['sequence', 'rhythm'].includes(this.ex.inputMode));
    $('#p-item-panel').open = !['reading', 'rhythm', 'apply', 'songs'].includes(id);
    this.setControlLabels();
    kb.clearMarks();
    this.renderHead();
    if (options.placement) { if (this.active && this.session === session) this.next(); return; }
    if (this.pieceLevel) {
      const seen = this.ex.introOnce ? (this.es.trials ?? []).length > 0
        : (this.es.trials ?? []).some((t) => [this.scope, masteryScope(this.ex.id, this.settings, this.level)].includes(t.scope));
      if (options.teach || !seen) await this.introducePiece(false);
      if (this.active && this.session === session) this.next();
      return;
    }
    const fresh = options.teach ? this.items : this.items.filter((it) => !this.taughtItems.includes(it));
    if (fresh.length && session.mode === 'practice') await this.introduce(fresh, this.es.total === 0);
    if (this.active && this.session === session) this.next();
  },

  setControlLabels() {
    const id = this.ex.id;
    $('#btn-repeat').firstChild.textContent = this.pieceLevel ? (this.q?.apply && this.q.step < 2 ? '↻ Oír el motivo ' : '♫ Escuchar modelo ')
      : id === 'reading' ? '♫ Pista sonora '
      : this.ex.inputMode === 'rhythm' ? this.settings.rhythmMode === 'read' ? '↻ Repetir entrada ' : '↻ Repetir modelo '
        : id === 'progressions' ? '↻ Repetir acordes ' : this.ex.inputMode === 'sequence' ? '↻ Repetir frase '
      : this.ex.inputMode === 'chord' ? '↻ Repetir acorde ' : id === 'intervals' ? '↻ Repetir intervalo ' : '↻ Repetir nota ';
    $('#btn-reveal').firstChild.textContent = this.pieceLevel ? (this.take ? '✓ Terminar ' : '→ Seguir ') : '? No lo sé ';
  },

  logSession() {
    const s = this.session;
    if (s?.n && !s.logged) {
      store.data.sessions.push({ ex: this.ex.id, date: new Date().toISOString(), n: s.n, ok: s.ok, sec: Math.round((Date.now() - s.started) / 1000),
        level: s.levelStart, endLevel: this.level, independentN: s.independentN, independentOk: s.independentOk, scope: s.scopeStart, mode: s.mode });
      if (this.plan) { this.plan.n += s.n; this.plan.ok += s.ok; }
      if (store.data.sessions.length > 500) store.data.sessions.shift();
      s.logged = true;
    }
  },
  finish() {
    if (!this.active) return;
    this.active = false; this.token++; this.phase = 'idle';
    this.cancelPlayback();
    this.audioPause = null;
    this.plan = null;
    this.clearTake(); this.closeLesson(); this.endPiece();
    clearTimeout(this.chordTimer); clearTimeout(this.pedalTimer); this.chordNotes?.clear();
    this._overlayDone?.(false); this._overlayDone = null;
    sound.stop(); $('#overlay').classList.add('hidden');
    this.logSession();
    store.save(true);
  },

  renderHead() {
    const sys = S().notation; const s = this.session;
    $('#p-level').textContent = s.placement ? `· Prueba de nivel · nivel ${this.level + 1}: ${this.ex.levelLabel(this.level, sys)}`
      : `· ${s.mode === 'review' ? 'Repaso · ' : ''}Nivel ${this.level + 1}: ${this.ex.levelLabel(this.level, sys)}`;
    $('#p-count').textContent = s.placement ? '' : `${this.plan ? `Bloque ${this.plan.index + 1}/${this.plan.blocks.length} · ` : ''}${s.n} / ${this.limit}`;
    $('#p-acc').textContent = s.n ? `${pct(s.ok / s.n)} ${this.pieceLevel ? 'superadas' : 'acierto'}` : '';
    $('#p-session-bar').style.width = `${Math.min(100, (100 * s.n) / this.limit)}%`;
    const levelItems = practiceItems(this.ex, this.settings, this.level);
    const ms = masteryStatus(this.es, levelItems, masteryScope(this.ex.id, this.settings, this.level), this.ex.masteryRule?.(this.level));
    $('#p-level-bar').style.width = `${Math.round(ms.progress * 100)}%`;
    $('#p-item-panel').classList.toggle('hidden', this.pieceLevel);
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
  async play(events, tok = this.token, endAt = 0, targetAt = null, onScheduled) {
    if (tok !== this.token || !this.active) return false;
    if (!events.length) return true;
    validateEvents(events);
    this.cancelPlayback();
    const eventEnd = Math.max(0, ...events.map((event) => event.t + event.dur));
    const duration = Math.max(eventEnd, endAt, targetAt ?? 0);
    const playback = {
      events, duration, waitTarget: targetAt === null ? duration : Math.max(0, targetAt),
      offset: 0, segmentOffset: 0, onScheduled, token: tok, waitResolved: false, waiterPending: true,
      paused: false, cancelled: false, resumeWaiters: [],
    };
    this.playback = playback;
    const reached = new Promise((resolve) => { playback.resolveWait = resolve; });
    try {
      const started = await this.schedulePlayback(playback, events);
      if (!started && !playback.paused) { this.cancelPlayback(playback); return false; }
      const completed = await reached;
      while (playback.paused && !playback.cancelled) {
        await new Promise((resolve) => playback.resumeWaiters.push(resolve));
      }
      return completed && !playback.cancelled && tok === this.token && this.active;
    } catch (error) {
      this.cancelPlayback(playback);
      await sound.stop();
      throw error;
    }
  },
  playbackFailed(tok, error, phase = this.resumePhase) {
    if (tok !== this.token || !this.active) return;
    this.cancelPlayback();
    sound.stop();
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
    if (S().pauseOnFocusLoss && document.hidden) this.focusLost();
  },
  focusLost() {
    if (!S().pauseOnFocusLoss || !this.active) return;
    if (this.lesson) { this.interruptLesson(); this.cancelPlayback(); sound.stop(); return; }
    this.pause('La ventana perdió el foco.');
  },
  confirmPrompt() {
    return this.ex.inputMode === 'rhythm' ? 'Cuenta y reproduce el patrón (o Enter para seguir)'
      : this.ex.id === 'progressions' ? 'Toca de nuevo el bajo de cada acorde (o Enter para seguir)'
      : this.ex.inputMode === 'sequence' ? 'Reproduce toda la frase (o Enter para seguir)' : 'Toca la respuesta para fijarla (o Enter para seguir)';
  },

  async next() {
    if (!this.active || !this.session) return;
    const tok = ++this.token;
    this.cancelPlayback();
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
    this.endPiece();
    kb.clearMarks(); this.setFeedback('');
    const ex = this.ex; const s = this.session;
    const items = s.mode === 'review' ? this.items.filter((item) => !s.answers.some((answer) => answer.item === item)) : this.items;
    if (!items.length) return this.summary();
    const ctx = { state: this.level !== this.es.level ? { ...this.es, level: this.level } : this.es, settings: this.settings, session: s, rand: Math.random, items,
      scope: this.scope, now: Date.now(),
      pick: (items) => pickItem(this.es, items, Math.random, s.lastItems, Date.now(), this.scope) };
    const q = ex.newQuestion(ctx);
    const variant = String(q.variant ?? q.tonic ?? q.anchor ?? q.root ?? q.target);
    this.q = { ...q, attempts: 0, recorded: false, responseNotes: [], variant,
      kind: trialKind(this.es, q.item, this.scope, variant), source: null };
    if (q.piece) { s.lastItems.push(q.item); if (s.lastItems.length > 5) s.lastItems.shift(); return this.beginPiece(tok); }
    $('#p-sequence').classList.toggle('hidden', !['sequence', 'rhythm'].includes(ex.inputMode));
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
    if (this.q?.piece && this.active) return this.q.apply && this.q.step < 2 ? this.replayPattern() : this.listenModel();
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

  record(ok, answer, errorPosition = null, timing = null, score = null) {
    if (this.q.recorded) return;
    this.q.recorded = true;
    const rt = performance.now() - this.q.t0;
    recordAnswer(this.es, { item: this.q.item, answer, ok, rtMs: ok && !this.q.piece ? rt : NaN, assisted: !!this.q.assisted,
      scope: this.scope, variant: this.q.variant, kind: this.q.kind, source: this.q.source ?? 'unknown', level: this.level, errorPosition, timing, score });
    const s = this.session; s.n++; if (ok) { s.ok++; if (!this.q.assisted && !this.q.piece) s.rts.push(rt); }
    if (!this.q.assisted) { s.independentN++; if (ok) s.independentOk++; }
    s.answers.push({ item: this.q.item, ok, answer, rt, ...(score ? { score } : {}) });
    const day = (store.data.daily[todayKey()] ??= { n: 0, ok: 0 });
    day.n++; if (ok) day.ok++;
    store.save();
    this.renderHead();
  },

  renderSequence() {
    if (!this.q || this.q.piece) return; // pieces show their own progress on the score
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
    $('#p-score').classList.toggle('hidden', !visible); $('#p-score').classList.remove('piece');
    $('#p-score').innerHTML = visible ? scoreSVG(this.q, { labels, sys: S().notation }) : '';
  },
  async onNote(n, source = 'unknown', time = performance.now()) {
    if (!this.active) return;
    if (this.phase !== 'paused') this.heldNotes.add(n);
    if (this.q && time < this.q.readyAt) return;
    if (this.q && ['answering', 'confirm'].includes(this.phase)) this.q.source = this.q.source === null || this.q.source === source ? source : 'unknown';
    if (this.q?.piece) { if (this.take && this.phase === 'answering' && time >= (this.take.readyAt ?? Infinity)) this.feedTake(n, time); return; }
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
    this.heldNotes.delete(n);
    this.lessonNotes?.delete(n);
    this.chordNotes?.delete(n);
    if (this.take?.follower?.release(n)) this.showSongKeys();
    this.take?.tieVisualFollower?.release(n);
    this.releaseTiedNote(this.take, n);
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
    if (this.q?.piece) return this.pieceEnter();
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
    if (this.session.mode !== 'practice' || this.plan || this.ex.manualLevels) return false;
    // A level chosen again after mastering it is deliberate review: never move the player on by itself.
    if (this.es.masteredLevels?.includes(this.es.level)) return false;
    const ms = masteryStatus(this.es, this.items, masteryScope(this.ex.id, this.settings, this.es.level), this.ex.masteryRule?.(this.es.level));
    if (!ms.mastered) return false;
    markMastered(this.es, this.es.level);
    if (this.es.level >= this.ex.levels.length - 1) { store.save(true); return false; }
    setLevel(this.es, this.es.level + 1);
    store.save(true);
    const session = this.session;
    this.endPiece();
    this.renderHead(); this.setControlLabels();
    if (this.pieceLevel) await this.introducePiece(true);
    else await this.introduce(this.items.filter((it) => !this.taughtItems.includes(it)), false, true);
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
      this.cancelPlayback(); sound.stop();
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
  // ───────────── Pieces: multi-bar reading, rhythm phrases and the musical-application path ─────────────

  endPiece() {
    this.stopDemonstration();
    clearTimeout(this.silenceTimer); this.silenceTimer = null; clearInterval(this.followTimer);
    if (this.take?.song && (kb.low !== 36 || kb.high !== 96)) kb.setRange(36, 96);
    this.take = null; this.reportNext = null;
    $('#p-report').classList.add('hidden'); $('#p-report').innerHTML = '';
    $('#p-choices').classList.add('hidden'); $('#p-choices').innerHTML = '';
  },

  beginPiece(tok) {
    const q = this.q, c = q.compiled, ex = this.ex;
    $('#p-sequence').classList.add('hidden');
    if (!this.session.placement) { recordExposure(this.es, q.item, this.scope); store.save(); }
    q.mainSpec = { compiled: c, mode: q.mode, bpm: q.bpm, wildcard: !!q.wildcard, visualOnly: !!q.visualOnly, scored: true,
      purpose: q.apply ? 'both' : 'piece', hideScore: !!q.wildcard && !q.visualOnly,
      ...(q.song ? { song: true, click: !!q.click, accomp: q.accomp ?? null, guide: q.mode === 'study' && S().songGuide } : {}) };
    const time = (c.time ?? [c.barBeats, 4]).join('/');
    q.context = q.song ? ex.contextText(q) : [q.apply ? ex.contextText(q) : ex.id === 'rhythm' ? `${time} · ${c.bars} compases · ${q.visualOnly ? 'leer' : 'de oído'}` : `${keyName(c.key)} · ${time} · ${c.bars} compases`,
      q.apply ? '' : q.mode === 'study' ? 'tempo libre' : `${q.bpm} pulsos/min`, q.delayed ? 'comprobación diferida' : ''].filter(Boolean).join(' · ');
    if (q.apply) return this.applyStep(0, tok);
    return this.runTake(this.makeTake(q.mainSpec), tok);
  },

  makeTake(spec) {
    const t = { ...spec, spec, played: [], statuses: {}, barMarks: {}, done: false, readyAt: Infinity };
    if (t.song) {
      t.tieChains = tieChains(t.compiled);
      t.tieStates = new Map();
      t.activeTieIds = new Set();
      t.startedTieChains = new Set();
      t.reattackedTieRefs = new Set();
      if (t.mode === 'tempo') {
        t.timing = songTiming(t.compiled, t.click || t.accomp);
        const tieNotes = pieceScript(t.compiled, t.bpm, { trackScore: true });
        t.tieTimeline = tieProgressEvents(tieNotes);
        t.tieWindows = tieNotes.flatMap((event) => (event.tieProgress?.segments ?? []).map((segment, index) => ({
          ...segment, index, chain: event.tieProgress.chain, midi: event.notes[0],
          start: event.t + segment.start, end: event.t + segment.end,
        })));
        if (!t.timing.followClock) t.tieVisualFollower = new StudyFollower(t.compiled.perf, { holdChord: true });
      }
    }
    if (t.mode === 'study') { t.follower = new StudyFollower(t.compiled.perf, { holdChord: t.song }); t.statuses[0] = 'cursor'; }
    return t;
  },
  retake(t) { return this.makeTake(t.spec); },

  renderPiece() {
    const t = this.take, q = this.q; if (!q) return;
    const hidden = !!t?.hideScore && !t.done, box = $('#p-score');
    box.classList.toggle('hidden', hidden); box.classList.add('piece');
    box.classList.toggle('song', !!q.song);
    box.innerHTML = hidden ? '' : this.scoreMarkup(t?.compiled ?? q.compiled, t, {
      trackBars: !!t?.timing?.followClock && !t.done, statuses: t?.statuses, barMarks: t?.barMarks,
    });
    if (q.song && t && !hidden) {
      t.eventNodes = Array.from({ length: t.compiled.perf.length }, () => []);
      for (const el of box.querySelectorAll('[data-ev]')) t.eventNodes[Number(el.dataset.ev)].push(el);
      for (const [ref, state] of t.tieStates ?? []) this.setTieClass(ref, state);
      this.scrollToBar(t.done ? Number(Object.keys(t.barMarks)[0] ?? 0) : t.compiled.perf[t.follower?.i ?? 0]?.bar ?? 0, true);
    }
  },

  setTieClass(ref, state) {
    const el = document.querySelector(`#p-score [data-note-ref="${ref}"]`);
    if (!el) return;
    for (const name of ['pending', 'sounding', 'complete', 'released', 'pedal', 'reattack']) el.classList.remove(`tie-${name}`);
    el.classList.add(`tie-${state}`);
  },
  tieState(t, ref, state) {
    if (!t?.tieStates) return;
    t.tieStates.set(ref, state);
    this.setTieClass(ref, state);
  },
  updateFreeTiePosition(t, beat) {
    t.tiePositionBeat = beat;
    for (const chain of t.tieChains ?? []) {
      if (!t.activeTieIds.has(chain.id)) continue;
      for (const segment of chain.segments) {
        const end = segment.beat + segment.dur;
        const keyHeld = this.heldNotes.has(chain.midi);
        const state = end <= beat + 1e-9 ? 'complete'
          : segment.beat <= beat + 1e-9
            ? t.reattackedTieRefs.has(segment.ref) ? 'reattack'
              : keyHeld ? 'sounding' : this.damperDown ? 'pedal' : 'released'
            : 'pending';
        this.tieState(t, segment.ref, state);
      }
    }
  },
  startFreeTie(t, attackIndex, midi) {
    if (!t.tieChains?.length) return;
    const attack = t.compiled.perf[attackIndex];
    if (!attack) return;
    t.tiePositionBeat = attack.beat;
    const refs = [...(attack.refs ?? []), ...(attack.optionalBeforeRefs ?? [])];
    for (const [staffIndex, eventIndex] of refs) {
      const event = t.compiled.staves[staffIndex].events[eventIndex];
      for (const [noteIndex, note] of event.notes.entries()) {
        if (note.midi !== midi || !note.tieOut || note.tieIn) continue;
        const id = `${staffIndex}:${event.index}:${noteIndex}`;
        if (t.tieChains.some((chain) => chain.id === id)) {
          t.activeTieIds.add(id);
          t.startedTieChains.add(id);
        }
      }
    }
    this.updateFreeTiePosition(t, attack.beat);
  },
  updateTimedTieProgress(t, elapsed) {
    if (!t.tieTimeline) return;
    t.tieCursor ??= 0;
    while (t.tieCursor < t.tieTimeline.length && t.tieTimeline[t.tieCursor].at <= elapsed + 1e-6) {
      const transition = t.tieTimeline[t.tieCursor++];
      if (transition.state === 'complete') {
        this.tieState(t, transition.ref, 'complete');
        t.releasedTieRefs?.delete(transition.ref);
        t.reattackedTieRefs?.delete(transition.ref);
      } else {
        const state = t.reattackedTieRefs?.has(transition.ref) ? 'reattack'
          : t.releasedTieRefs?.has(transition.ref) ? this.damperDown ? 'pedal' : 'released' : 'sounding';
        this.tieState(t, transition.ref, state);
      }
    }
  },
  refreshTimedTieProgress(t, elapsed) {
    for (const segment of t.tieWindows ?? []) {
      if (!t.releasedTieRefs?.has(segment.ref) || segment.start > elapsed + 1e-6 || segment.end <= elapsed + 1e-6) continue;
      const state = t.reattackedTieRefs?.has(segment.ref) ? 'reattack' : this.damperDown ? 'pedal' : 'released';
      this.tieState(t, segment.ref, state);
    }
  },
  tieReattack(t, midi, time) {
    if (!t.tieChains?.length) return null;
    const expected = t.mode === 'study' ? t.follower?.current : t.tieVisualFollower?.current;
    const expectedNotes = [...(expected?.notes ?? []), ...(expected?.optional ?? [])];
    if (expectedNotes.includes(midi)) return null;
    if (expected?.optionalBefore?.includes(midi)) {
      const beat = t.tiePositionBeat;
      const active = Number.isFinite(beat) && t.tieChains.some((chain) =>
        chain.midi === midi && t.activeTieIds?.has(chain.id) && chain.endBeat > beat + 1e-9);
      if (!active) return null;
    }
    if (t.mode === 'study' || t.tieVisualFollower) {
      const beat = t.tiePositionBeat;
      if (!Number.isFinite(beat)) return null;
      for (const chain of t.tieChains) {
        if (chain.midi !== midi || !t.activeTieIds.has(chain.id) || chain.endBeat <= beat + 1e-9) continue;
        const segment = chain.segments.find((part) => part.beat <= beat + 1e-9 && part.beat + part.dur > beat + 1e-9);
        if (segment) return segment;
      }
      return null;
    }
    if (!t.timing?.followClock || !Number.isFinite(t.entryTime)) return null;
    const elapsed = Math.max(0, (time - t.entryTime) / 1000);
    const segment = t.tieWindows?.find((part) => part.midi === midi && part.start <= elapsed + 1e-6 && part.end > elapsed + 1e-6);
    if (!segment) return null;
    const beat = t.timing.pace.toWritten(elapsed * t.bpm / 60);
    const [staffIndex, eventIndex] = segment.ref.split(':').map(Number);
    const sourceEvent = t.compiled.staves[staffIndex]?.events[eventIndex];
    const sourceOnset = segment.index === 0 && sourceEvent && Math.abs(sourceEvent.beat - beat) < 0.3;
    if (sourceOnset && !t.startedTieChains.has(segment.chain)) {
      t.startedTieChains.add(segment.chain);
      return null;
    }
    const independentAttack = t.compiled.perf.some((attack) => {
      if (Math.abs(attack.beat - beat) >= 0.3) return false;
      const refs = [...(attack.refs ?? []), ...(attack.optionalBeforeRefs ?? [])];
      return refs.some(([staff, event]) => (staff !== staffIndex || event !== eventIndex)
        && t.compiled.staves[staff]?.events[event]?.notes.some((note) => note.midi === midi && !note.tieIn));
    });
    if (independentAttack) {
      return null;
    }
    if (!t.startedTieChains.has(segment.chain)) return null;
    return segment;
  },
  markTieReattack(t, segment) {
    t.reattackedTieRefs ??= new Set();
    t.tieHint = true;
    t.reattackedTieRefs.add(segment.ref);
    this.tieState(t, segment.ref, 'reattack');
    t.tieReattacks ??= [];
    if (!t.tieReattacks.some((entry) => entry.ref === segment.ref && entry.bar === segment.bar)) {
      t.tieReattacks.push({ ref: segment.ref, bar: segment.bar, inBar: segment.inBar, midi: segment.midi });
    }
    this.setFeedback('Esta nota sigue ligada: mantén la tecla sin volver a atacarla.');
  },
  releaseTiedNote(t, midi) {
    if (!t?.song) return;
    if (t.mode === 'study' || t.tieVisualFollower) {
      if (t.tieChains.some((chain) => chain.midi === midi && t.activeTieIds.has(chain.id))) {
        this.updateFreeTiePosition(t, t.tiePositionBeat ?? -Infinity);
      }
    }
    if (t.timing?.followClock && Number.isFinite(t.entryTime)) {
      const elapsed = Math.max(0, (performance.now() - t.entryTime) / 1000);
      const active = t.tieWindows?.find((segment) => segment.midi === midi && segment.start <= elapsed + 1e-6 && segment.end > elapsed + 1e-6);
      if (active) {
        (t.releasedTieRefs ??= new Set()).add(active.ref);
        this.tieState(t, active.ref, t.reattackedTieRefs?.has(active.ref) ? 'reattack' : this.damperDown ? 'pedal' : 'released');
      }
    }
  },
  pedalTieState() {
    const t = this.take;
    if (!t?.song) return;
    if (t.mode === 'study' || t.tieVisualFollower) this.updateFreeTiePosition(t, t.tiePositionBeat ?? -Infinity);
    if (t.timing?.followClock && Number.isFinite(t.entryTime)) {
      const elapsed = Math.max(0, (performance.now() - t.entryTime) / 1000);
      this.updateTimedTieProgress(t, elapsed);
      this.refreshTimedTieProgress(t, elapsed);
    }
  },
  onDamper(down) {
    this.damperDown = !!down;
    this.pedalTieState();
  },

  scoreMarkup(compiled, take, options) {
    const width = take?.guide ? Math.max(440, Math.min(920, $('#p-score').clientWidth || 920)) : 920;
    return pieceSVG(compiled, { width, maxBars: width < 700 ? 2 : 4,
      labels: take?.guide ? 'guide' : !!take?.labels, sys: S().notation, ...options });
  },

  fitSongKeyboard(notes) {
    const low = Math.min(36, ...notes), high = Math.max(96, ...notes);
    if (kb.low > low || kb.high < high) kb.setRange(Math.min(kb.low, low), Math.max(kb.high, high));
  },

  markAttack(t, i, status) {
    for (const el of t.eventNodes?.[i] ?? []) {
      if (t.statuses[i]) el.classList.remove(`ev-${t.statuses[i]}`);
      el.classList.add(`ev-${status}`);
    }
    t.statuses[i] = status;
  },

  /** Long songs scroll inside the score box: the system with the bar being played stays in view. */
  scrollToBar(bar, instant = false) {
    const box = $('#p-score');
    if (box.scrollHeight <= box.clientHeight + 2) return;
    const mark = [...box.querySelectorAll('.system-mark')].find((r) => bar >= +r.dataset.from && bar <= +r.dataset.to);
    if (!mark) return;
    const top = mark.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
    const target = Math.max(0, top - box.clientHeight * 0.12);
    if (Math.abs(box.scrollTop - target) > 4) box.scrollTo({ top: target, behavior: instant || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  },

  /** At tempo the score cannot follow the keys (wrong notes are allowed): it follows the clock from the downbeat. */
  followClock(t) {
    clearInterval(this.followTimer);
    if (!t.timing?.followClock) return;
    const beat = 60 / t.bpm, c = t.compiled;
    const marks = [...$('#p-score').querySelectorAll('[data-score-bar]')];
    let last = -1, bar = 0;
    this.followTimer = setInterval(() => {
      if (this.take !== t || t.done || !this.active) { clearInterval(this.followTimer); return; }
      if (this.phase !== 'answering') return;
      const elapsedSeconds = (performance.now() - t.entryTime) / 1000;
      const elapsed = elapsedSeconds / beat;
      if (elapsed < 0) return;
      this.updateTimedTieProgress(t, elapsedSeconds);
      while (bar + 1 < c.bars && heldBeat(c, c.barStarts[bar + 1]) <= elapsed) bar++;
      if (bar !== last) {
        marks[last]?.classList.remove('bar-current');
        marks[bar]?.classList.add('bar-current');
        last = bar;
        this.scrollToBar(bar);
      }
    }, 100);
  },

  async runTake(take, tok = ++this.token) {
    const q = this.q;
    clearTimeout(this.silenceTimer);
    this.silenceDeadline = null;
    this.take = take; this.reportNext = null;
    $('#p-report').classList.add('hidden'); $('#p-choices').classList.add('hidden');
    $('#p-context').textContent = take.context ?? q.context;
    this.resumePhase = 'answering';
    this.renderPiece(); this.setControlLabels(); kb.clearMarks(); this.setFeedback('');
    if (take.guide) this.fitSongKeyboard(take.compiled.perf.flatMap((e) => e.notes));
    this.phase = 'playing';
    const script = pieceQuestionScript(take, { subdivide: !!take.subdivide });
    if (script.events.length) {
      this.setPrompt(take.visualOnly ? 'Escucha la entrada y prepárate…' : 'Escucha…');
      // With a click or the other hand going on under the take, answering starts at the downbeat, not when the sound ends.
      try { if (!(await this.play(script.events, tok, script.responseAt, script.entryAt !== undefined ? script.responseAt : null))) return; }
      catch (e) { this.playbackFailed(tok, e, 'answering'); return; }
    }
    if (tok !== this.token || !this.active || this.take !== take) return;
    take.readyAt = q.readyAt = performance.now();
    if (take.song && take.mode === 'tempo') {
      take.entryTime = take.readyAt + (script.entryAt - script.responseAt) * 1000;
      if (!take.timing.manualFinish) {
        const delay = (script.entryAt - script.responseAt + (take.timing.endBeat + 1.5) * 60 / take.bpm) * 1000;
        this.silenceDeadline = performance.now() + delay;
        this.silenceTimer = setTimeout(() => {
          if (tok === this.token && this.take === take && this.phase === 'answering') this.finishTake();
        }, delay);
      }
    }
    q.t0 ??= q.readyAt;
    this.phase = 'answering';
    this.followClock(take);
    this.showFreeEnding(take.follower?.current);
    this.showSongKeys();
    const prompt = take.prompt ?? (take.mode === 'study' ? 'A tu ritmo: toca cada nota cuando la tengas clara · Enter termina'
      : take.timing?.manualFinish ? `Al acabar, pulsa Enter${S().pedalControls ? ' o mantén el pedal central' : ''}`
        : take.song ? 'Toca a tempo sin detenerte · Enter termina la toma'
        : take.visualOnly ? 'Toca a tempo sin detenerte · se corrige solo al terminar' : 'Repite lo que has oído · se corrige solo al terminar');
    this.setPrompt(take.compiled.repeats?.length || take.compiled.jumps?.length ? `${prompt} · Sin repeticiones: una pasada por compás` : prompt);
    if (S().pauseOnFocusLoss && document.hidden) this.focusLost();
  },

  showFreeEnding(attack) {
    if (!attack?.freeEnding) return;
    const notes = expectedNames(this.take.compiled, attack, S().notation).join('-');
    this.setFeedback(attack.freeEnding.needed === 1 ? `Cierre libre: elige una nota de ${notes}` : `Cierre libre: toca ${notes} en cualquier disposición`);
  },

  showSongKeys(wrong) {
    const t = this.take, f = t?.follower, attack = f?.current;
    if (!t?.guide || this.phase !== 'answering') return;
    kb.clearMarks();
    if (attack && !attack.freeEnding) {
      const names = new Map();
      for (const [staff, index] of attack.refs) for (const note of t.compiled.staves[staff].events[index].notes) {
        if (!note.tieIn) names.set(note.midi, spelled(note, S().notation));
      }
      for (const [midi, name] of names) if (!f.got.has(midi)) kb.mark(midi, 'target', name);
    }
    if (wrong !== undefined) kb.mark(wrong, 'bad');
  },

  feedTake(n, time) {
    const t = this.take, sys = S().notation;
    if (t.done) return;
    if (t.mode !== 'study') {
      t.played.push({ t: time, midi: n }); if (t.played.length > 3000) t.played.shift();
      const reattack = this.tieReattack(t, n, time);
      if (reattack) this.markTieReattack(t, reattack);
      else if (t.tieHint) { this.setFeedback(''); t.tieHint = false; }
      if (t.tieVisualFollower && !reattack) {
        const progress = t.tieVisualFollower.press(n);
        if (progress.type === 'advance' || progress.type === 'done' || progress.type === 'partial') this.startFreeTie(t, progress.i, n);
      }
      if (!t.song) this.armSilence();
      return;
    }
    const reattack = this.tieReattack(t, n, time);
    if (reattack) {
      this.markTieReattack(t, reattack);
      this.showSongKeys();
      return;
    }
    if (t.tieHint) { this.setFeedback(''); t.tieHint = false; }
    const r = t.follower.press(n);
    if (['partial', 'advance', 'done'].includes(r.type)) this.startFreeTie(t, r.i, n);
    kb.clearMarks();
    if (r.type === 'wrong') {
      if (!t.guide) this.markAttack(t, r.i, 'wrong');
      kb.mark(n, 'wrong');
      // The aid fades in only when needed: the written name appears after a second miss on the same attack.
      if (r.errors >= 2) {
        const attack = t.compiled.perf[r.i], names = expectedNames(t.compiled, attack, sys).join('-');
        if (!attack.freeEnding) for (const [s, e] of attack.refs) for (const note of t.compiled.staves[s].events[e].notes) {
          if (!note.tieIn && attack.notes.includes(note.midi)) kb.mark(note.midi, 'target', `${spelled(note, sys)}${note.octave}`);
        }
        this.setFeedback(attack.freeEnding ? `Cierre libre: usa notas del acorde ${names}, en cualquier octava` : `Está escrito ${names}`, 'bad');
      }
    } else if (r.type === 'partial') kb.mark(n, 'ok');
    else if (r.type === 'advance' || r.type === 'done') {
      kb.mark(n, 'ok'); this.setFeedback('');
      this.markAttack(t, r.i, r.clean ? 'ok' : 'partial');
      if (r.type === 'done') return this.finishTake();
      this.markAttack(t, t.follower.i, 'cursor');
      this.showFreeEnding(t.follower.current);
      const bar = t.compiled.perf[t.follower.i].bar;
      if (t.song && bar !== t.compiled.perf[r.i].bar) this.scrollToBar(bar);
    }
    this.showSongKeys(r.type === 'wrong' ? n : undefined);
    if (!t.song) this.renderPiece();
  },

  armSilence() {
    const t = this.take; clearTimeout(this.silenceTimer);
    if (!t?.played.length) return;
    const perf = t.compiled.perf, tok = this.token;
    const delay = silenceWait(perf, t.played, t.bpm);
    this.silenceDeadline = performance.now() + delay;
    this.silenceTimer = setTimeout(() => {
      if (tok === this.token && this.take === t && this.phase === 'answering') this.finishTake();
    }, delay);
  },

  finishTake() {
    const t = this.take, q = this.q, sys = S().notation;
    if (!t || t.done || !this.active) return;
    clearTimeout(this.silenceTimer);
    this.silenceDeadline = null;
    t.done = true; this.token++;
    this.phase = 'idle'; this.resumePhase = 'idle';
    kb.clearMarks(); this.setFeedback('');
    let ok, rep, score;
    if (t.mode === 'study') {
      const f = t.follower, completed = f.done;
      const fb = studyFeedback(f, t);
      for (let i = f.i; i < t.compiled.perf.length; i++) t.statuses[i] = 'missed';
      ok = completed && fb.firstTry >= STUDY_PASS;
      t.barMarks = Object.fromEntries(fb.bars.map((b) => [b, 'focus']));
      const problems = fb.bars.map((b) => ({ text: `compás ${barLabel(t.compiled, b)}: hizo falta más de un intento` }));
      rep = { ok, scores: [{ label: 'A la primera', value: fb.firstTry }], tempo: completed ? 'Tempo libre' : 'Tempo libre · terminada antes del final',
        problems, shown: problems.slice(0, 4), more: Math.max(0, problems.length - 4), action: fb.action, focusBar: fb.bars[0] ?? null };
      score = { mode: this.session.placement ? 'placement' : 'study', firstTry: fb.firstTry, pass: ok, delayed: !!q.delayed,
        missed: t.compiled.perf.length - f.i, attacks: t.compiled.perf.length, worstBar: fb.bars[0] ?? null };
    } else {
      const c = t.compiled;
      const pace = t.timing?.pace ?? (c.tempo?.changes.length ? { toPaced: (beat) => pacedBeat(c, beat), toWritten: (beat) => writtenBeat(c, beat) } : undefined);
      const r = scorePerformance(c.perf, t.played, { bpm: t.bpm, barBeats: c.barBeats, wildcard: t.wildcard,
        pickup: c.pickup, barStarts: c.barStarts, shortExcerpt: !!t.song, pace, expression: t.timing?.expression,
        boundedHolds: !!t.timing, guided: t.timing?.guided });
      const fb = pieceFeedback(r, t, sys);
      t.statuses = statusMap(r);
      if (fb.advisory) for (const e of r.events) if (t.statuses[e.i] === 'timing') delete t.statuses[e.i];
      if (fb.focusBar !== null && !r.pass) t.barMarks = { [fb.focusBar]: 'focus' };
      ok = r.pass;
      rep = { ok, ...fb };
      score = { mode: this.session.placement ? 'placement' : 'tempo', pitch: r.pitchScore, rhythm: r.rhythmScore, continuity: r.continuity,
        tempo: r.tempoRatio, bpm: t.bpm, pass: r.pass, delayed: !!q.delayed, stops: r.stops, extras: r.extras.length, missed: r.missed,
        attacks: t.compiled.perf.length, worstBar: r.worstBar };
    }
    if (t.accomp || t.click) { this.cancelPlayback(); sound.stop(); }
    this.renderPiece();
    if (t.scored && this.session.placement) return this.placementStep(ok, rep);
    if (t.scored && !rep.advisory) this.record(ok, q.item, null, null, score);
    this.showReport(rep, t);
  },

  /** The correction panel: separate scores, located problems, one concrete next step, and the actions to take it. */
  showReport(rep, t) {
    const q = this.q, el = $('#p-report'), esc = escapeHtml;
    const v = (x) => (x === null || x === undefined ? '–' : `${Math.round(x * 100)} %`);
    const buttons = this.reportButtons(rep, t);
    const title = rep.advisory ? 'Revisión de la toma' : !t.scored ? (t.purpose === 'bar' ? `Compás ${barLabel(t.compiled, 0)}` : APPLY_STEPS[q.step]?.label ?? 'Práctica')
      : rep.ok ? '✓ Superada' : 'Todavía no';
    el.innerHTML = `<h3>${esc(title)}${t.scored && q.assisted ? ' <span class="muted small">· con ayuda</span>' : ''}</h3>
      <div class="report-kpis">${rep.scores.map((s) => `<div class="kpi"><b>${v(s.value)}</b><span>${esc(s.label)}</span></div>`).join('')}</div>
      <p class="small muted">${esc(rep.tempo)}</p>
      ${rep.shown.length ? `<ul class="problems">${rep.shown.map((p) => `<li>${esc(p.text)}</li>`).join('')}${rep.more ? `<li class="muted">y ${rep.more} más</li>` : ''}</ul>` : ''}
      ${rep.action ? `<p class="next-action"><b>Siguiente paso:</b> ${esc(rep.action)}</p>` : ''}
      <div class="report-actions">${buttons.map((b, i) => `<button type="button" data-i="${i}"${b.primary ? ' class="primary"' : ''}>${esc(b.label)}${b.primary ? ' <kbd>Enter</kbd>' : ''}</button>`).join('')}</div>`;
    el.classList.remove('hidden');
    el.querySelectorAll('button').forEach((b) => { b.onclick = () => { if (this.phase === 'idle') buttons[+b.dataset.i].fn(); }; });
    this.reportNext = buttons.find((b) => b.primary)?.fn ?? null;
    this.setPrompt('Enter o pedal central: siguiente paso');
    this.setControlLabels();
  },

  reportButtons(rep, t) {
    const q = this.q, bar = rep.focusBar;
    const next = { label: 'Siguiente pieza', fn: () => this.pieceNext() };
    const again = { label: 'Repetir', fn: () => this.runTake(this.retake(t)) };
    const listen = { label: '♫ Escuchar', fn: () => this.listenModel() };
    // Offered whenever a bar is located, so the suggested next action always has its control; it leads only on a failed take.
    const practise = bar !== null && bar !== undefined && t.compiled.bars > 1
      && barExtract(t.compiled, bar, bar, { restartTies: !!t.song }).perf.length
      ? { label: barNo(t.compiled, bar) === 0 ? 'Practicar anacrusa' : `Practicar compás ${barLabel(t.compiled, bar)}`, fn: () => this.practiceBar(bar) } : null;
    let list;
    if (t.purpose === 'bar') {
      list = [{ label: 'Otra vez', fn: () => this.runTake(this.retake(t)), primary: !rep.ok },
        { label: q.song ? 'Volver a la canción' : 'Volver a la pieza', fn: () => this.runTake(this.makeTake(q.mainSpec)), primary: rep.ok }, listen,
        ...(q.song ? [] : [next])];
    } else if (q.song) list = this.songButtons(rep, t, { practise, again, listen });
    else if (t.purpose === 'right' || t.purpose === 'left') {
      list = [{ label: 'Repetir esta mano', fn: () => this.runTake(this.retake(t)) },
        { label: t.purpose === 'right' ? 'Mano izquierda' : 'Las dos manos', fn: () => this.applyStep(q.step + 1), primary: true }];
    } else {
      list = [...(practise ? [{ ...practise, primary: !rep.ok }] : []), listen, again,
        ...(t.purpose === 'both' && !rep.ok ? [{ label: 'Manos separadas', fn: () => this.applyStep(2) }] : []),
        { ...next, label: q.apply ? 'Siguiente pieza' : 'Siguiente', primary: !practise || rep.ok }];
    }
    return list;
  },

  async pieceNext() {
    if (await this.checkLevelUp()) return;
    this.next();
  },

  /**
   * After a song take: the next step stays inside the song. Not yet: the located bar, the same again, or slower.
   * Passed: the next section, then the next tempo step, then the next way of playing it.
   */
  songButtons(rep, t, { practise, again, listen }) {
    const m = this.q.material, s = S();
    const change = (patch) => { Object.assign(s, patch); store.save(true); this.session.settings = { ...this.session.settings, ...patch }; this.next(); };
    const tempoIdx = SONG_TEMPOS.indexOf(m.tempo);
    const slower = m.mode === 'tempo' && tempoIdx > 0 ? { label: `Más despacio (${SONG_TEMPOS[tempoIdx - 1]} %)`, fn: () => change({ songTempo: SONG_TEMPOS[tempoIdx - 1] }) } : null;
    const faster = m.mode === 'tempo' && m.tempo < 100 ? { label: `Subir tempo (${SONG_TEMPOS[tempoIdx + 1]} %)`, fn: () => change({ songTempo: SONG_TEMPOS[tempoIdx + 1] }) } : null;
    const secIdx = m.sections.indexOf(m.section);
    const nextSection = m.section.id !== 'all' ? m.sections[secIdx + 1] ?? m.sections[0] : null;
    const toSection = nextSection ? { label: nextSection.id === 'all' ? 'Toda la canción' : `Siguiente: ${nextSection.name}`, fn: () => change({ songSection: nextSection.id }) } : null;
    const withRhythm = m.mode === 'study' && rep.ok ? { label: 'Probar con ritmo', fn: () => change({ songMode: 'tempo' }) } : null;
    const home = { label: 'Elegir otra canción', fn: () => { this.finish(); show('home'); $('#card-songs')?.scrollIntoView({ block: 'center' }); } };
    const repeat = { ...again, label: 'Repetir', fn: () => this.next() };
    if (rep.advisory || !rep.ok) return [...(practise ? [{ ...practise, primary: true }] : []), { ...repeat, primary: !practise },
      ...(rep.advisory && toSection ? [toSection] : []), ...(slower ? [slower] : []), listen, home];
    const lead = toSection ?? faster ?? withRhythm;
    return [...(lead ? [{ ...lead, primary: true }] : []), ...[toSection, faster, withRhythm].filter((b) => b && b !== lead),
      { ...repeat, primary: !lead }, listen, home];
  },

  practiceBar(bar) {
    const main = this.take?.spec ?? this.q.mainSpec, src = this.q.mainSpec.compiled;
    const cut = (piece) => barExtract(piece, bar, bar, { restartTies: !!main.song });
    const compiled = cut(src);
    if (!compiled.perf.length) return;
    const localBpm = src.tempo ? main.bpm * compiled.tempo.bpm / src.tempo.bpm : main.bpm;
    const bpm = main.mode === 'study' ? Math.round(localBpm) : Math.max(main.song ? 12 : 40, Math.round(localBpm * 0.8));
    this.runTake(this.makeTake({ ...main, compiled, bpm, scored: false, purpose: 'bar', subdivide: true, hideScore: false,
      ...(main.song ? { accomp: main.accomp ? cut(main.accomp) : null, model: cut(this.q.material.model) } : {}),
      context: `Compás ${barLabel(src, bar)} · ${main.mode === 'study' ? 'tempo libre' : `${bpm} pulsos/min, más despacio`} · no puntúa`,
      prompt: main.mode === 'study' ? 'Mira el compás entero antes de tocar' : 'Cuenta la subdivisión en voz alta y toca el compás' }));
  },

  stopDemonstration({ render = true } = {}) {
    const demo = this.demonstration;
    if (!demo) return;
    this.demonstration = null;
    cancelAnimationFrame(demo.frame);
    for (const midi of demo.sounding) kb.model(midi, false);
    kb.clearModelAttacks();
    if (render && this.take === demo.take && this.q === demo.question) this.renderPiece();
  },

  demonstrate(compiled, script, elapsed, take, tok) {
    const box = $('#p-score'), { notes, barTimes, barOrder } = script;
    kb.clearMarks();
    this.fitSongKeyboard(notes.flatMap((e) => e.notes));
    box.innerHTML = this.scoreMarkup(compiled, take, { trackBars: true });
    box.scrollTop = 0;
    const bars = [...box.querySelectorAll('[data-score-bar]')];
    const attacks = Array.from({ length: compiled.perf.length }, () => []);
    for (const node of box.querySelectorAll('[data-ev]')) attacks[+node.dataset.ev].push(node);
    const tieProgress = script.tieProgress ?? tieProgressEvents(notes);
    const demo = this.demonstration = { take: this.take, question: this.q, sounding: new Set(), frame: 0, tieCursor: 0 };
    const active = new Set();
    const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
    let visit = -1, bar = -1, attack = -1, shown = -1, next = 0;
    const tick = () => {
      if (this.demonstration !== demo || this.token !== tok || this.phase !== 'playing') return;
      const t = elapsed();
      while (demo.tieCursor < tieProgress.length && tieProgress[demo.tieCursor].at <= t + 1e-6) {
        const transition = tieProgress[demo.tieCursor++];
        this.setTieClass(transition.ref, transition.state);
      }
      const previousBar = bar;
      const previousVisit = visit;
      while (visit + 1 < barTimes.length && barTimes[visit + 1] <= t) visit++;
      bar = barOrder[visit] ?? visit;
      if (visit !== previousVisit) attack = -1;
      const struck = new Set();
      while (next < notes.length && notes[next].t <= t) {
        const event = notes[next++];
        if (compiled.perf[event.attack]?.bar === bar && event.t >= barTimes[visit]) attack = Math.max(attack, event.attack);
        // Do not replay old strikes when a suspended animation frame catches up.
        if (t - event.t < 0.15) for (const midi of event.notes) struck.add(midi);
        active.add(event);
      }
      const sounding = new Set();
      for (const event of active) {
        if (event.t + event.dur <= t) active.delete(event);
        else for (const midi of event.notes) sounding.add(midi);
      }
      for (const midi of demo.sounding) if (!sounding.has(midi)) kb.model(midi, false);
      for (const midi of sounding) if (!demo.sounding.has(midi)) kb.model(midi, true);
      for (const midi of struck) kb.modelAttack(midi, reducedMotion.matches);
      demo.sounding = sounding;
      if (bar !== previousBar) {
        bars[previousBar]?.classList.remove('bar-current');
        bars[bar]?.classList.add('bar-current');
        this.scrollToBar(bar);
      }
      const cursor = compiled.perf[attack]?.bar === bar ? attack : -1;
      if (cursor !== shown) {
        for (const node of attacks[shown] ?? []) node.classList.remove('ev-cursor');
        for (const node of attacks[cursor] ?? []) node.classList.add('ev-cursor');
        shown = cursor;
      }
      demo.frame = requestAnimationFrame(tick);
    };
    tick();
  },

  /** Hear the written model (count-in + piece). Before the first scored result it marks the piece as assisted. */
  async listenModel() {
    const q = this.q; if (!this.active || !q?.mainSpec || !['answering', 'idle'].includes(this.phase)) return;
    const src = this.take ?? this.makeTake(q.mainSpec), fromIdle = this.phase === 'idle';
    if (src.scored && !q.recorded && !this.session.placement) q.assisted = true;
    const tok = ++this.token;
    clearTimeout(this.silenceTimer);
    this.phase = 'playing';
    if (src.hideScore) { $('#p-score').classList.remove('hidden'); $('#p-score').innerHTML = pieceSVG(src.compiled, { width: 920, maxBars: 4, sys: S().notation }); }
    this.setPrompt(src.compiled.tempoDirections?.length ? 'Escucha un ejemplo de fraseo…' : 'Escucha el modelo…');
    const songModel = q.song && (src.model ?? q.material.model);
    try {
      const script = pieceQuestionScript({ ...src, mode: 'tempo', ...(songModel ? { compiled: songModel, accomp: null } : {}) },
        { model: true, subdivide: !!src.subdivide });
      if (!script.events.length) throw new Error('Esta partitura no contiene notas reproducibles');
      const show = script.demonstration ? (elapsed, playbackToken) => this.demonstrate(songModel, script.demonstration, elapsed, src, playbackToken) : undefined;
      if (!(await this.play(script.events, tok, script.endAt, null, show))) return;
    }
    catch (e) { this.playbackFailed(tok, e, fromIdle ? 'idle' : 'answering'); return; }
    finally { if (tok === this.token) this.stopDemonstration(); }
    if (fromIdle) { this.phase = 'idle'; this.setPrompt('Enter o pedal central: siguiente paso'); return; }
    this.runTake(this.retake(src));
  },

  /** Enter / "Terminar": end a started attempt now; with nothing played yet it plays the model instead. */
  pieceEnter() {
    if (!this.active) return;
    if (this.phase === 'idle') return this.advance();
    if (this.phase !== 'answering' || !this.take) return;
    if (this.take.mode === 'study' || this.take.played.length) return this.finishTake();
    return this.listenModel();
  },

  advance() {
    const f = this.reportNext;
    if (f) { this.reportNext = null; return f(); }
    return this.next();
  },

  async replayPattern() {
    const q = this.q; if (!q?.apply || !['idle', 'choosing'].includes(this.phase)) return;
    const phase = this.phase, tok = ++this.token;
    this.phase = 'playing';
    try { if (!(await this.play(pieceScript(q.material.pattern, q.material.p.bpm), tok))) return; }
    catch (e) { this.playbackFailed(tok, e, phase); return; }
    this.phase = phase;
  },

  /** Application path: hear → recognise → right hand → left hand → both hands at tempo (only the last step is scored). */
  async applyStep(step, tok = ++this.token) {
    const q = this.q, m = q.material, sys = S().notation;
    q.step = step;
    clearTimeout(this.silenceTimer); this.take = null; this.reportNext = null;
    $('#p-report').classList.add('hidden'); $('#p-choices').classList.add('hidden');
    this.setControlLabels(); kb.clearMarks(); this.setFeedback('');
    const context = `${this.ex.contextText(q)} · paso ${step + 1} de 5: ${APPLY_STEPS[step].label}`;
    $('#p-context').textContent = context;
    this.resumePhase = 'answering';
    if (step === 0) {
      $('#p-score').classList.add('hidden'); $('#p-score').innerHTML = '';
      this.phase = 'playing'; this.setPrompt('Escucha el motivo dos veces…');
      const beat = 60 / m.p.bpm, one = pieceScript(m.pattern, m.p.bpm), gap = (m.pattern.totalBeats + 1) * beat;
      try { if (!(await this.play([...one, ...one.map((e) => ({ ...e, t: e.t + gap }))], tok, gap + m.pattern.totalBeats * beat))) return; }
      catch (e) { this.playbackFailed(tok, e, 'answering'); return; }
      this.phase = 'idle'; this.resumePhase = 'idle';
      this.showReport({ ok: true, scores: [], tempo: 'Canta o tararea el motivo por dentro antes de buscarlo.', shown: [], problems: [], more: 0, action: '' },
        { scored: false, purpose: 'hear', spec: {}, compiled: m.pattern });
      $('#p-report h3').textContent = APPLY_STEPS[0].label;
      this.reportNext = () => this.applyStep(1);
      const actions = $('#p-report .report-actions');
      actions.innerHTML = '<button type="button" id="r-replay">↻ Otra vez</button><button type="button" class="primary" id="r-find">Buscarlo escrito <kbd>Enter</kbd></button>';
      $('#r-replay').onclick = () => this.replayPattern();
      $('#r-find').onclick = () => { if (this.phase === 'idle') this.applyStep(1); };
      return;
    }
    if (step === 1) {
      $('#p-score').classList.add('hidden');
      const ch = $('#p-choices');
      ch.innerHTML = `<p id="choice-q">¿Cuál de estos compases es el motivo que has oído?</p><div class="choice-row" role="group" aria-labelledby="choice-q">${q.order.map((k, i) =>
        `<button type="button" class="choice" data-k="${k}" aria-label="Opción ${i + 1}"><span class="choice-n">${i + 1}</span><span class="notation">${pieceSVG(m.options[k].compiled, { width: 360, maxBars: 1, sys })}</span></button>`).join('')}</div>`;
      ch.classList.remove('hidden');
      ch.querySelectorAll('.choice').forEach((b) => { b.onclick = () => this.applyChoice(+b.dataset.k, b); });
      this.phase = 'choosing'; this.resumePhase = 'choosing';
      this.setPrompt('Elige con el ratón, o con Tab y Enter · ↻ para oírlo otra vez');
      return;
    }
    const hand = step === 2 ? m.right : step === 3 ? m.left : null;
    if (hand) return this.runTake(this.makeTake({ compiled: hand, mode: 'study', bpm: Math.round(m.p.bpm * 0.75), wildcard: false, visualOnly: true,
      scored: false, purpose: step === 2 ? 'right' : 'left', context, prompt: `${step === 2 ? 'Mano derecha' : 'Mano izquierda'} a tu ritmo: el cursor espera cada nota` }), tok);
    return this.runTake(this.makeTake({ ...q.mainSpec, context }), tok);
  },

  applyChoice(k, button) {
    if (this.phase !== 'choosing') return;
    if (k === 0) { this.setFeedback('✓ Ese es el motivo. Ahora, a tocarlo por manos.', 'ok'); return this.applyStep(2); }
    button.disabled = true;
    this.setFeedback('No es ese. Fíjate en el ritmo escrito y escúchalo otra vez.', 'bad');
    this.replayPattern();
  },

  /** Short placement test: one study read per piece level from the first one, stopping at the first that is not clean. */
  placementStep(ok, rep) {
    const s = this.session, pl = s.placement, ex = this.ex, sys = S().notation;
    pl.results.push({ level: pl.level, ok, scores: rep.scores });
    const last = pl.level >= ex.levels.length - 1;
    if (ok && !last) {
      pl.level++;
      this.showReport({ ...rep, action: `Superado. Sigue con el nivel ${pl.level + 1}: ${ex.levelLabel(pl.level, sys)}.` }, { ...this.take, scored: false, purpose: 'placement' });
      $('#p-report h3').textContent = `✓ Nivel ${pl.level} superado`;
      const actions = $('#p-report .report-actions');
      actions.innerHTML = '<button type="button" class="primary" id="r-next">Siguiente nivel <kbd>Enter</kbd></button>';
      $('#r-next').onclick = () => { if (this.phase === 'idle') this.next(); };
      this.reportNext = () => this.next();
      this.renderHead();
      return;
    }
    const first = Math.max(0, ex.levels.findIndex((l) => l.piece));
    const { level: reco, passed } = placementRecommendation(this.es, ex.levels.length, first, pl.results);
    if (passed.length) this.es.placement = { level: reco, at: Date.now(), passed };
    store.save(true);
    this.phase = 'overlay';
    overlay(`<h2>Prueba de nivel terminada</h2>
      <p>${passed.length ? `Lectura limpia en ${passed.map((l) => `nivel ${l + 1}`).join(', ')}.` : reco < first ? 'La primera pieza todavía no sale limpia: conviene seguir la progresión desde donde la dejaste.' : 'La primera pieza todavía no sale limpia: practícala a tempo libre antes de subir.'}</p>
      <p>Recomendación: <b>nivel ${reco + 1} · ${escapeHtml(ex.levelLabel(reco, sys))}</b>.</p>
      <p class="small muted">Ningún nivel queda marcado como dominado por esta prueba; puedes cambiar de nivel en cualquier momento desde la ficha del ejercicio.</p>
      <p><button class="primary" id="ov-go">Empezar en el nivel ${reco + 1} <kbd>Enter</kbd></button> <button id="ov-end">Volver al inicio</button></p>`);
    const go = () => {
      if (this.phase !== 'overlay') return;
      this._overlayDone = null; $('#overlay').classList.add('hidden');
      setLevel(this.es, reco); store.save(true); this.start(ex.id);
    };
    this._overlayDone = go; $('#ov-go').onclick = go;
    $('#ov-end').onclick = () => { this.finish(); show('home'); };
  },

  async introducePiece(levelUp) {
    const ex = this.ex, sys = S().notation, level = this.level, tok = ++this.token;
    const intro = ex.pieceIntro(this.items[0], level, this.settings);
    this.phase = 'overlay';
    overlay(`<h2>${levelUp ? '¡Nivel superado!' : 'Antes de empezar'}</h2>
      <p><b>Nivel ${level + 1} · ${escapeHtml(ex.levelLabel(level, sys))}</b></p>
      <p>${intro.text}</p>
      <div class="notation piece-example">${pieceSVG(intro.compiled, { width: 920, maxBars: 4, labels: ex.id === 'reading', sys })}</div>
      <p><button class="primary" id="ov-go">Empezar <kbd>Enter</kbd></button> <button id="ov-replay">♫ Escuchar el ejemplo</button></p>`);
    const bpm = intro.bpm ?? (ex.id === 'rhythm' ? this.settings.rhythmBpm : ex.id === 'reading' ? this.settings.readingBpm : 66);
    $('#ov-replay').onclick = async () => {
      const s = pieceQuestionScript({ compiled: intro.compiled, bpm, mode: 'tempo', visualOnly: true, wildcard: ex.id === 'rhythm' }, { model: true });
      try { await this.play(s.events, tok, s.endAt); } catch (e) { notice('#sound-notice', e.message); }
    };
    await new Promise((resolve) => {
      const done = () => { if (this._overlayDone === done) this._overlayDone = null; resolve(); };
      this._overlayDone = done; $('#ov-go').onclick = done;
    });
    if (!this.active) return;
    this.cancelPlayback(); sound.stop();
    $('#overlay').classList.add('hidden');
  },

  summary() {
    this.cancelPlayback(); this.logSession(); store.save(true); sound.stop();
    this.phase = 'idle';
    const s = this.session; const sys = S().notation; const ex = this.ex;
    const per = {};
    for (const a of s.answers) { const p = (per[a.item] ??= { n: 0, ok: 0 }); p.n++; if (a.ok) p.ok++; }
    const worst = Object.entries(per).filter(([, p]) => p.ok < p.n).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).slice(0, 3);
    const mt = median(s.rts);
    const canAdvance = this.plan && s.mode === 'practice' && this.es.level < ex.levels.length - 1
      && masteryStatus(this.es, this.items, masteryScope(ex.id, this.settings, this.es.level), ex.masteryRule?.(this.es.level)).mastered;
    const scored = s.answers.filter((a) => a.score);
    const avg = (k) => { const xs = scored.map((a) => a.score[k]).filter(Number.isFinite); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
    const pieceKpis = scored.length ? ['pitch', 'rhythm', 'continuity', 'firstTry'].map((k) => [k, avg(k)]).filter(([, x]) => x !== null)
      .map(([k, x]) => `<div class="kpi"><b>${pct(x)}</b><span>${{ pitch: 'alturas', rhythm: 'ritmo', continuity: 'continuidad', firstTry: 'a la primera' }[k]}</span></div>`).join('') : '';
    const plan = this.plan, nextBlock = plan?.blocks[plan.index + 1];
    const heading = plan ? nextBlock ? 'Bloque completado' : 'Práctica completada' : 'Sesión completada';
    overlay(`<h2>${heading}</h2>
      <div class="kpis"><div class="kpi"><b>${s.n}</b><span>${scored.length ? 'piezas' : 'preguntas'}</span></div><div class="kpi"><b>${pct(s.ok / s.n)}</b><span>${scored.length ? 'superadas' : 'acierto'}</span></div>${scored.length ? pieceKpis : ex.id === 'rhythm' ? '' : `<div class="kpi"><b>${Number.isFinite(mt) ? (mt / 1000).toFixed(1) + ' s' : '–'}</b><span>mediana de respuesta</span></div>`}</div>
      ${this.level > s.levelStart ? `<p>Has subido ${this.level - s.levelStart} nivel(es). 🎉</p>` : ''}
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
        this.startPlanBlock(plan); return;
      }
      s.logged = false; s.n = 0; s.ok = 0; s.independentN = 0; s.independentOk = 0; s.answers = []; s.rts = [];
      s.started = Date.now(); s.levelStart = this.es.level; s.scopeStart = this.scope; $('#overlay').classList.add('hidden'); this.renderHead(); this.next();
    };
    this._overlayDone = more;
    $('#ov-more').onclick = more;
    $('#ov-end').onclick = () => { this.finish(); show('home'); };
  },
  pause(reason = '') {
    if (!this.active || !this.q || this.phase === 'overlay') return;
    if (this.phase === 'paused') return reason ? undefined : this.resumeQuestion();
    this.resumePhase = this.phase === 'playing' ? this.resumePhase : this.phase;
    this.pausedPhase = this.phase;
    this.pausedPrompt = $('#p-prompt').textContent;
    this.pausedAt = performance.now();
    if (this.take && Number.isFinite(this.silenceDeadline)) {
      this.take.silenceRemaining = Math.max(0, this.silenceDeadline - this.pausedAt);
    }
    this.q.responseNotes = [];
    this.take?.follower?.resetChord();
    this.clearTake({ preserveScore: true });
    clearInterval(this.followTimer); this.followTimer = null;
    this.renderSequence();
    const playback = this.playback;
    if (playback && !playback.cancelled) {
      playback.offset = this.playbackElapsed(playback);
      playback.paused = true;
      playback.pauseGeneration = (playback.pauseGeneration ?? 0) + 1;
      clearTimeout(playback.timer);
      const generation = playback.pauseGeneration;
      playback.pausePromise = sound.pausePlayback().then((paused) => {
        playback.audioPause = paused;
        if (generation === playback.pauseGeneration && paused.mode === 'suspended' &&
            paused.clock === 'frame' && playback.engine === paused.engine && Number.isInteger(playback.startFrame)) {
          const rate = paused.rate ?? playback.sampleRate;
          if (Number.isFinite(rate) && rate > 0) {
            const elapsed = playback.segmentOffset + Math.max(0, (paused.frame - playback.startFrame) / rate);
            playback.offset = elapsed;
            playback.segmentOffset = elapsed;
            playback.startFrame = paused.frame;
            playback.startPerf = performance.now();
          }
        } else if (generation === playback.pauseGeneration && paused.mode === 'suspended' &&
            paused.clock !== 'frame' && playback.engine === paused.engine && Number.isFinite(playback.startAt)) {
          const elapsed = playback.segmentOffset + Math.max(0, playback.engine.ctx.currentTime - playback.startAt - playback.latency);
          playback.offset = elapsed;
          playback.segmentOffset = elapsed;
          playback.startAt = playback.engine.ctx.currentTime;
        }
        return paused;
      });
      this.audioPausePromise = playback.pausePromise;
    } else {
      this.token++;
      this.audioPausePromise = sound.pausePlayback().then((paused) => { this.audioPause = paused; return paused; });
    }
    this.phase = 'paused'; clearTimeout(this.chordTimer); clearTimeout(this.pedalTimer); this.chordNotes?.clear();
    if (this.take?.guide) kb.clearMarks();
    this.chordLocked = false;
    this.setPrompt(`${reason ? reason + ' ' : ''}En pausa · pedal central o P para continuar`);
    $('#btn-pause').textContent = 'Continuar · P';
  },
  resumeTake(phase = 'answering') {
    const t = this.take, q = this.q, now = performance.now();
    const pausedFor = Math.max(0, now - (this.pausedAt ?? now));
    if (t) {
      if (t.mode === 'tempo') {
        t.played = t.played.map((event) => ({ ...event, t: event.t + pausedFor }));
        if (Number.isFinite(t.entryTime)) t.entryTime += pausedFor;
      }
      t.readyAt = q.readyAt = now;
      if (t.mode === 'study' || t.tieVisualFollower) this.updateFreeTiePosition(t, t.tiePositionBeat ?? -Infinity);
      if (t.timing?.followClock) {
        const elapsed = Math.max(0, (now - t.entryTime) / 1000);
        this.updateTimedTieProgress(t, elapsed);
        this.refreshTimedTieProgress(t, elapsed);
        this.followClock(t);
      }
      if (Number.isFinite(t.silenceRemaining)) {
        const remaining = t.silenceRemaining;
        delete t.silenceRemaining;
        this.silenceDeadline = now + remaining;
        const tok = this.token;
        this.silenceTimer = setTimeout(() => {
          if (tok === this.token && this.take === t && this.phase === 'answering') this.finishTake();
        }, remaining);
      }
    }
    this.phase = phase === 'confirm' ? 'confirm' : 'answering';
    this.showSongKeys();
    this.setPrompt(this.pausedPrompt || (t?.mode === 'study' ? 'A tu ritmo: toca cada nota cuando la tengas clara · Enter termina' : 'Toca a tempo sin detenerte · Enter termina la toma'));
    $('#btn-pause').textContent = 'Pausa · P';
    this.pausedAt = null;
  },
  resumeQuestionAtCursor(phase = 'answering') {
    if (this.q) this.q.readyAt = performance.now();
    this.phase = phase === 'confirm' ? 'confirm' : 'answering';
    this.setPrompt(this.pausedPrompt || this.confirmPrompt());
    $('#btn-pause').textContent = 'Pausa · P';
    this.pausedAt = null;
  },
  async resumePlayback(playback) {
    const generation = playback.pauseGeneration;
    const paused = await playback.pausePromise;
    if (generation !== playback.pauseGeneration || !playback.paused || playback.cancelled || !this.active) return;
    await playback.schedulePromise;
    if (generation !== playback.pauseGeneration || !playback.paused || playback.cancelled || !this.active) return;
    if (this.q && !this.q.piece) {
      this.q.assisted = true;
      recordExposure(this.es, this.q.item, this.scope); store.save();
    }
    if (paused?.mode === 'suspended' && paused.clock === 'frame' && paused.engine === playback.engine) {
      const resumed = await sound.resumePlayback(paused);
      if (generation !== playback.pauseGeneration || !playback.paused || playback.cancelled || !this.active) return;
      playback.segmentOffset = playback.offset;
      playback.startFrame = resumed.acceptedAtAudioFrame;
      playback.sampleRate = resumed.rate ?? playback.sampleRate;
      playback.startPerf = performance.now() + playback.latency * 1000;
      playback.paused = false;
      this.phase = this.pausedPhase ?? 'playing';
      playback.onScheduled?.(() => this.playbackElapsed(playback), this.token);
      this.armPlayback(playback);
    } else if (paused?.mode === 'suspended' && paused.engine === playback.engine) {
      if (Number.isFinite(playback.startAt)) {
        const elapsed = playback.segmentOffset + Math.max(0, playback.engine.ctx.currentTime - playback.startAt - playback.latency);
        playback.offset = elapsed;
        playback.segmentOffset = elapsed;
        playback.startAt = playback.engine.ctx.currentTime;
      }
      await sound.resumePlayback(paused);
      if (generation !== playback.pauseGeneration || !playback.paused || playback.cancelled || !this.active) return;
      playback.paused = false;
      this.phase = this.pausedPhase ?? 'playing';
      playback.onScheduled?.(() => this.playbackElapsed(playback), this.token);
      this.armPlayback(playback);
    } else {
      const remaining = remainingEvents(playback.events, playback.offset);
      playback.paused = false;
      this.phase = this.pausedPhase ?? 'playing';
      const scheduled = await this.schedulePlayback(playback, remaining);
      if (generation !== playback.pauseGeneration || playback.cancelled || !this.active) return;
      if (!scheduled && !playback.paused && !playback.cancelled) throw new Error('No se pudo reanudar la reproducción.');
    }
    if (playback.paused || playback.cancelled || !this.active) return;
    for (const resume of playback.resumeWaiters ?? []) resume();
    playback.resumeWaiters = [];
    this.audioPause = null;
    this.audioPausePromise = null;
    if (playback.waitResolved && this.pausedPhase === 'answering') {
      if (this.q?.piece) this.resumeTake('answering');
      else this.resumeQuestionAtCursor('answering');
    } else if (playback.waitResolved && this.pausedPhase === 'confirm') this.resumeQuestionAtCursor('confirm');
    else {
      this.phase = this.pausedPhase ?? 'playing';
      this.setPrompt(this.pausedPrompt || 'Escucha el modelo…');
      $('#btn-pause').textContent = 'Pausa · P';
      this.pausedAt = null;
    }
  },
  panic() {
    if (!this.active) { sound.stop(); return; }
    if (this.phase !== 'paused') { this.pause('Sonido silenciado.'); return; }
    const playback = this.playback;
    if (playback && !playback.cancelled) {
      playback.pauseGeneration = (playback.pauseGeneration ?? 0) + 1;
      playback.audioPause = { mode: 'stopped', engine: sound.current };
      playback.pausePromise = sound.stop().then(() => playback.audioPause);
      this.audioPausePromise = playback.pausePromise;
    } else {
      this.audioPausePromise = sound.stop().then(() => {
        this.audioPause = { mode: 'stopped', engine: sound.current };
        return this.audioPause;
      });
    }
  },
  async resumeQuestion() {
    const q = this.q; if (!this.active || this.phase !== 'paused') return;
    const playback = this.playback;
    if (playback?.paused) {
      try { await this.resumePlayback(playback); }
      catch (e) { this.playbackFailed(this.token, e, this.resumePhase); }
      return;
    }
    const tok = ++this.token;
    const phase = this.resumePhase;
    try {
      await this.audioPausePromise;
      await sound.resumePlayback(this.audioPause);
    } catch (e) { this.playbackFailed(tok, e, phase); return; }
    if (tok !== this.token || !this.active) return;
    this.audioPause = null;
    this.audioPausePromise = null;
    if (q.piece && this.take && this.pausedPhase === 'answering') {
      this.resumeTake('answering');
      return;
    }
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
    if (q.piece) {
      // An interruption before the take begins has no player progress to restore.
      try { await sound.choose(); }
      catch (e) { this.playbackFailed(tok, e, phase); return; }
      if (tok !== this.token || !this.active) return;
      $('#btn-pause').textContent = 'Pausa · P';
      if (q.apply && (q.step < 2 || !this.take)) return this.applyStep(q.step, tok);
      if (this.take) return this.runTake(this.retake(this.take), tok);
      return this.next();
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
  const { cc, down } = e.detail;
  if (cc === 64) { trainer.onDamper(down); return; }
  if (!S().pedalControls) return;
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
    else if (trainer.phase === 'paused' || trainer.phase === 'idle') { trainer.pedalLong = true; trainer.phase === 'paused' ? trainer.resumeQuestion() : trainer.advance(); }
    else {
      const tok = trainer.token;
      trainer.pedalTimer = setTimeout(() => { if (tok !== trainer.token) return; trainer.pedalLong = true; trainer.reveal(); }, 800);
    }
  } else if (!trainer.pedalLong && trainer.pedalToken === trainer.token) trainer.repeat(true);
});
midi.addEventListener('status', updatePills);
midi.addEventListener('disconnect', () => {
  if (trainer.active && trainer.q && !['overlay', 'paused'].includes(trainer.phase)) trainer.pause('Se desconectó el piano.');
  else { trainer.interruptLesson(); trainer.cancelPlayback(); sound.stop(); }
});

const held = new Map(); // physical key (e.code) → note, so Shift/layout changes on release can't strand a note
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
    else if (trainer.phase === 'idle') trainer.advance();
    else trainer.reveal();
    return;
  }
  if (e.code === 'Space') { e.preventDefault(); if (!e.repeat) trainer.repeat(e.shiftKey); return; }
  if (e.ctrlKey || e.altKey || e.metaKey || e.repeat) return;
  const n = computerKeyToMidi(e.key);
  if (n != null && !held.has(e.code) && ![...held.values()].includes(n)) { held.set(e.code, n); midi.simulate('noteon', { note: n, vel: 90 }); }
});
window.addEventListener('keyup', (e) => { const n = held.get(e.code); if (n != null) { held.delete(e.code); midi.simulate('noteoff', { note: n }); } });
window.addEventListener('blur', () => {
  for (const n of held.values()) midi.simulate('noteoff', { note: n });
  held.clear();
  trainer.focusLost();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) trainer.focusLost();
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
$('#btn-panic').onclick = () => trainer.panic();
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
  if (id === 'progressions' && (a === 'random' || Object.hasOwn(TONICS, b)) && d) {
    const key = a === 'random' ? `tonalidad variable cada ${c === '1' ? 'pregunta' : `${c} preguntas`}` : `tónica ${pcName(TONICS[b], sys)}`;
    return `${key} · ${d === 'always' ? 'cadencia siempre' : 'cadencia al cambiar'}`;
  }
  if (id === 'intervals') return { ascending: 'ascendentes', descending: 'descendentes', harmonic: 'simultáneos' }[a] || scope;
  if (id === 'chords' && b) return `${a === 'mixed' ? 'inversiones variadas' : 'posición fundamental'} · ${b === 'true' ? 'mismo bajo' : 'bajo libre'}`;
  if (id === 'melodies' && /^[0-2]$/.test(a)) return `frases de ${Number(a) + 3} notas`;
  if (id === 'reading') return Object.hasOwn(clef, a) ? clef[a] : scope;
  if (id === 'rhythm' && /^\d+$/.test(b)) return `${a === 'read' ? 'lectura' : 'imitación'} · ${b} pulsos/min`;
  if (id === 'absolute' && c) return `${range(a)} · ${octave(b)} · transición ${c === 'true' ? 'con' : 'sin'} notas de enlace`;
  return scope || 'Historial anterior · sin contexto';
}

let statsFilter = 'all';
function renderStats() {
  const d = store.data; const sys = S().notation;
  const days = [];
  for (let i = 20; i >= 0; i--) { const x = new Date(); x.setDate(x.getDate() - i); days.push([todayKey(x), d.daily[todayKey(x)]]); }
  const maxN = Math.max(10, ...days.map(([, v]) => v?.n ?? 0));
  const practised = Object.values(EXERCISES).filter((ex) => d.exercises[ex.id].total);
  if (statsFilter !== 'all' && !EXERCISES[statsFilter]) statsFilter = 'all';
  let html = `<div class="stats-head"><h2>Progreso</h2><label>Ver <select id="stats-filter">
    <option value="all">Resumen</option>${Object.values(EXERCISES).map((ex) => `<option value="${ex.id}" ${statsFilter === ex.id ? 'selected' : ''}>${ex.title}${d.exercises[ex.id].total ? '' : ' · sin práctica'}</option>`).join('')}</select></label></div>`;
  if (statsFilter === 'all') {
    const metric = (label, value) => `<td role="cell"><span class="compact-label" aria-hidden="true">${label}</span>${value}</td>`;
    const answers = practised.reduce((total, ex) => total + d.exercises[ex.id].total, 0);
    html += `<div class="kpis"><div class="kpi"><b>${answers}</b><span>respuestas en total</span></div>
      <div class="kpi"><b>${streak(d.daily)}</b><span>días de racha</span></div>
      <div class="kpi"><b>${Object.keys(d.daily).length}</b><span>días de práctica</span></div></div>
      <h3>Últimas 3 semanas</h3>
      <div class="days">${days.map(([k, v]) => `<div class="${v ? '' : 'empty'}" style="height:${v ? (100 * v.n) / maxN : 2}%" title="${k}: ${v ? `${v.n} respuestas, ${pct(v.ok / v.n)}` : 'sin práctica'}"></div>`).join('')}</div>`;
    html += practised.length ? `<table class="session-history stats-summary" role="table" aria-label="Progreso por ejercicio"><thead role="rowgroup"><tr role="row"><th role="columnheader">Ejercicio</th><th role="columnheader">Nivel</th><th role="columnheader">Dominados</th><th role="columnheader">Sin ayuda (este nivel)</th><th role="columnheader">Última práctica</th></tr></thead><tbody role="rowgroup">${practised.map((ex) => {
      const es = d.exercises[ex.id], ev = evidenceSummary(es, practiceScope(ex.id, S(), es.level));
      const last = [...d.sessions].reverse().find((s) => s.ex === ex.id);
      return `<tr role="row"><td role="cell"><button type="button" class="link" data-stats="${ex.id}">${ex.title}</button></td>
        ${metric('Nivel', `${es.level + 1}/${ex.levels.length}`)}
        ${metric('Dominados', (es.masteredLevels ?? []).map((l) => l + 1).join(', ') || '—')}
        ${metric('Sin ayuda en este nivel', ev.independent.n ? `${pct(ev.independent.ok / ev.independent.n)} · ${ev.independent.n}` : '—')}
        ${metric('Última práctica', last ? new Date(last.date).toLocaleDateString('es-ES') : '—')}</tr>`;
    }).join('')}</tbody></table><p class="muted small">Elige un ejercicio para ver el detalle por elemento, los errores frecuentes y la comparación entre primera lectura, repaso diferido y piezas nuevas.</p>`
      : '<p class="muted">Aún no hay práctica registrada. Empieza desde Inicio; aquí aparecerá tu evolución.</p>';
    $('#stats-body').innerHTML = html;
    bindStats();
    return;
  }
  {
    const ex = EXERCISES[statsFilter];
    const es = d.exercises[ex.id]; const active = practiceItems(ex, S(), es.level);
    const scope = practiceScope(ex.id, S(), es.level);
    const all = [...ex.allItems].sort((a, b) => a - b);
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
    if (!ex.levels[es.level]?.piece) html += '<div class="rows">' + all.map((it) => {
      const st = itemHistory(es, it, scope); const sh = itemShown(st);
      const rt = ex.id === 'rhythm' ? NaN : median(st?.rt ?? []);
      return `<div class="row ${active.includes(it) ? '' : 'locked'}"><b>${ex.itemLabel(it, sys)}</b><div class="bar"><div style="width:${sh.acc * 100}%"></div></div><span class="muted small">${st?.n ? `${sh.text}${Number.isFinite(rt) ? ` · ${(rt / 1000).toFixed(1)} s` : ''} · ${st.independentN ?? 0} sin ayuda` : '—'}</span></div>`;
    }).join('') + '</div>';
    if (['melodies', 'reading', 'progressions'].includes(ex.id)) {
      const positions = {};
      for (const t of es.trials ?? []) if (!t.assisted && !t.ok && t.scope === practiceScope(ex.id, S(), es.level) && t.errorPosition != null) {
        positions[t.errorPosition + 1] = (positions[t.errorPosition + 1] ?? 0) + 1;
      }
      if (Object.keys(positions).length) html += `<p class="muted small">Primer error de las frases en este nivel: ${Object.entries(positions)
        .sort((a, b) => b[1] - a[1]).map(([position, n]) => `${ex.id === 'progressions' ? 'acorde' : 'nota'} ${position} ×${n}`).join(' · ')}. Practica las distancias de ese punto, no solo la frase completa.</p>`;
    }
    if (ex.id === 'rhythm') {
      const timed = es.trials.filter((t) => t.scope === scope && !t.assisted && t.timing);
      const counts = ['count', 'tempo', 'spacing'].map((issue) => [issue, timed.filter((t) => t.timing.issue === issue).length]);
      if (timed.length) html += `<p class="muted small">Dificultades en ataques sin ayuda: ${counts.map(([issue, n]) => `${{ count: 'cantidad', tempo: 'tempo', spacing: 'subdivisión' }[issue]} ×${n}`).join(' · ')}. Son tiempos de recepción de eventos, no mediciones acústicas. No se evalúan duración de tecla ni pedal.</p>`;
    }
    const conf = Object.entries(es.confusions).sort((a, b) => b[1] - a[1]).slice(0, 8);
    if (conf.length) html += `<p class="muted small">Historial general de confusiones, entre todos los contextos (no se usa para recomendar):</p><div class="confusions">${conf.map(([k, v]) => { const [a, b] = k.split('>').map(Number); return `<span class="chip">${ex.itemLabel(a, sys)} → ${ex.itemLabel(b, sys)} ×${v}</span>`; }).join('')}</div>`;
    html += pieceStats(ex, es, sys);
  }
  $('#stats-body').innerHTML = html;
  bindStats();
}

function bindStats() {
  $('#stats-filter').onchange = (e) => { statsFilter = e.target.value; renderStats(); $('#stats-filter').focus({ preventScroll: true }); };
  document.querySelectorAll('[data-stats]').forEach((b) => b.onclick = () => { statsFilter = b.dataset.stats; renderStats(); $('#stats-filter').focus({ preventScroll: true }); });
}

/** Piece levels: separate scores and the learning comparison (first day · delayed re-test · new pieces on later days). */
function pieceStats(ex, es, sys) {
  const levels = ex.levels.map((l, i) => (l.piece ? i : -1)).filter((i) => i >= 0);
  const v = (x) => (x === null || x === undefined ? '—' : pct(x));
  const cell = (g) => (g.n ? `${v(g.mean)} · ${g.pass}/${g.n} superadas${g.days > 1 ? ` · ${g.days} días` : ''}` : '—');
  const rows = [];
  for (const level of levels) for (const mode of ['tempo', 'study']) {
    const r = pieceLearning(es, level, mode); if (!r) continue;
    rows.push(`<tr><td>${level + 1}. ${escapeHtml(ex.levelLabel(level, sys))}</td><td>${mode === 'study' ? 'Estudio (a la primera)' : 'A tempo (media de alturas, ritmo y continuidad)'}</td>
      <td>${cell(r.initial)}</td><td>${cell(r.delayed)}</td><td>${cell(r.transfer)}</td></tr>`);
  }
  if (!rows.length) return '';
  const recent = (es.trials ?? []).filter((t) => t.score && t.score.mode === 'tempo' && !t.assisted).slice(-10);
  const avg = (k) => (recent.length ? recent.reduce((a, t) => a + (t.score[k] ?? 0), 0) / recent.length : null);
  return `<h3>Piezas</h3>
    ${recent.length ? `<div class="kpis"><div class="kpi"><b>${v(avg('pitch'))}</b><span>alturas · últimas ${recent.length} a tempo</span></div>
      <div class="kpi"><b>${v(avg('rhythm'))}</b><span>ritmo</span></div><div class="kpi"><b>${v(avg('continuity'))}</b><span>continuidad</span></div></div>` : ''}
    <table class="session-history"><thead><tr><th>Nivel</th><th>Modalidad</th><th>Primer día</th><th>Repaso diferido</th><th>Piezas nuevas después</th></tr></thead><tbody>${rows.join('')}</tbody></table>
    <p class="muted small">«Repaso diferido» vuelve a una pieza ya tocada otro día (retención); «piezas nuevas después» son inéditas del mismo nivel (transferencia). Sin ayuda solamente. Pocas piezas no permiten conclusiones: compara cuando haya varias en cada columna.</p>`;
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
      : p.monitor && status.nativeMidiAvailable === false
        ? '<b>MIDI:</b> reenviado por el navegador, con algo más de latencia: al motor le falta <code>python-rtmidi</code> para leer el instrumento directamente. Instálalo con <code>tools\\live-env\\Scripts\\python.exe -m pip install -r tools\\live-requirements.txt</code> y reinicia Oído.'
        : p.monitor ? '<b>MIDI:</b> reenviado por el navegador (el motor no encontró el puerto MIDI del instrumento).'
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
    lines.push(`<b>Última detección:</b> ${d.results.map((r) => `${esc(describe({ ...r, engine: 'live' }))}${Number.isFinite(r.rate) ? ` a ${r.rate} Hz` : ''} · ${r.ok ? ms(r.reportedLatencyMs) : `no válida (${esc(r.error)})`}`).join(' · ')}.`);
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
  renderIrAnalysis(p);
  renderPresetRow(p);
}

// Correction analysis and A/B comparison. The analysis reads the stored WAV as is (its own sample rate, no resampling).
const irUi = { cache: new Map(), loading: new Set(), errors: new Map(), bypass: false, busy: false, note: '' };
async function irInfo(url) {
  if (irUi.cache.has(url)) return irUi.cache.get(url);
  const r = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const a = analyzeIr(parseWav(await r.arrayBuffer()));
  irUi.cache.set(url, a);
  return a;
}
/** The rate the correction will actually run at, as far as it is known now. */
function correctionRate(p) {
  if (p.engine === 'samples') return sound.samples?.ctx.sampleRate ?? null;
  if (sound.current && sound.current === sound.direct && sound.profileId === p.id) return sound.direct.info?.info?.effective?.rate ?? p.rate;
  if (p.api === 'wasapi' && !p.exclusive) return (sound.direct?.info?.devices ?? []).find((d) => d.api === 'wasapi' && d.name === p.device)?.defaultRate ?? null;
  return p.rate;
}
/** Whether the correction of this profile is sounding right now (and so can be compared A/B). */
function correctionSounding(p) {
  if (!sound.current || sound.profileId !== p.id || !p.correction) return false;
  if (sound.current === sound.direct) return !!sound.direct.info?.info?.effective?.correction;
  return sound.current === sound.samples && sound.samples.correction === p.correction;
}
const fmtDb = (db) => `${db >= 0.05 ? '+' : db <= -0.05 ? '−' : ''}${Math.abs(db).toFixed(1).replace('.', ',')}`;
function irPlot(a) {
  const W = 600, H = 190, L = 34, R = 8, T = 18, B = 20;
  const fMin = 20, fMax = a.curve.at(-1).f;
  const all = a.curve.flatMap((p) => p.db);
  const lo = Math.max(-48, Math.min(-12, Math.floor(Math.min(...all) / 6) * 6));
  const hi = Math.min(24, Math.max(6, Math.ceil(Math.max(...all) / 6) * 6));
  const x = (f) => L + (W - L - R) * Math.log(f / fMin) / Math.log(fMax / fMin);
  const y = (db) => T + (H - T - B) * (hi - Math.min(hi, Math.max(lo, db))) / (hi - lo);
  const parts = [];
  for (let db = lo; db <= hi; db += 6) {
    parts.push(`<line class="${db === 0 ? 'zero' : 'grid'}" x1="${L}" x2="${W - R}" y1="${y(db)}" y2="${y(db)}"/>`);
    parts.push(`<text class="axis" x="${L - 4}" y="${y(db) + 4}" text-anchor="end">${fmtDb(db).replace(',0', '')}</text>`);
  }
  for (const f of [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000].filter((f) => f <= fMax)) {
    parts.push(`<text class="axis" x="${x(f)}" y="${H - 5}" text-anchor="middle">${f >= 1000 ? `${f / 1000}k` : f}</text>`);
  }
  for (const n of a.notes) {
    parts.push(`<line class="note" x1="${x(n.f)}" x2="${x(n.f)}" y1="${T}" y2="${H - B}"/>`);
    parts.push(`<text class="note-label" x="${x(n.f)}" y="${T - 5}" text-anchor="middle">${escapeHtml(noteName(n.midi, S().notation, true))}</text>`);
  }
  for (let c = 0; c < a.channels; c++) {
    parts.push(`<path class="ch${c}" d="${a.curve.map((p, i) => `${i ? 'L' : 'M'}${x(p.f).toFixed(1)},${y(p.db[c]).toFixed(1)}`).join('')}"/>`);
  }
  if (a.channels === 2) parts.push(`<text class="legend0" x="${W - R}" y="${T + 12}" text-anchor="end">— izquierdo</text><text class="legend1" x="${W - R}" y="${T + 26}" text-anchor="end">- - derecho</text>`);
  return `<title id="ir-plot-title">Respuesta de la corrección: decibelios que suma o resta en cada frecuencia (Hz), con los Do marcados</title>${parts.join('')}`;
}
function renderIrAnalysis(p) {
  const box = $('#ir-analysis'), url = p.correction;
  const relevant = !!url && ['live', 'samples'].includes(p.engine);
  box.hidden = !relevant;
  if (!relevant) return;
  const a = irUi.cache.get(url);
  if (!a) {
    $('#ir-plot').innerHTML = '';
    // A failure is shown, but retried on a later render after a short pause (a server blip must not stick until reload).
    const failed = irUi.errors.get(url), retry = failed && Date.now() - failed.at > 15000;
    $('#ir-summary').textContent = failed && !retry ? `No se pudo analizar la corrección: ${failed.message}.` : 'Analizando la corrección…';
    if (!irUi.loading.has(url) && (!failed || retry)) {
      irUi.loading.add(url); irUi.errors.delete(url);
      irInfo(url).catch((e) => irUi.errors.set(url, { message: e.message, at: Date.now() }))
        .finally(() => { irUi.loading.delete(url); if (active().correction === url) renderIrAnalysis(active()); });
    }
  } else {
    $('#ir-plot').innerHTML = irPlot(a);
    const notes = a.notes.filter((n) => n.f < 1100).map((n) => {
      const [l, r = l] = n.db;
      return `${noteName(n.midi, S().notation, true)} ${Math.abs(l - r) < 1 ? fmtDb((l + r) / 2) : `${fmtDb(l)}/${fmtDb(r)}`}`;
    });
    const lines = [`<b>${(a.rate / 1000).toLocaleString('es')} kHz</b> · ${a.channels === 2 ? 'estéreo' : 'mono'} · ${a.duration.toFixed(2).replace('.', ',')} s. Cambio en la fundamental de cada Do (dB): ${notes.join(' · ')}. Máximo realce ${fmtDb(a.boost.db)} dB hacia ${Math.round(a.boost.f)} Hz; máximo corte ${fmtDb(a.cut.db)} dB hacia ${Math.round(a.cut.f)} Hz.`];
    for (const w of irWarnings(a, correctionRate(p))) lines.push(`<span class="${w.level === 'warn' ? 'warn' : ''}">Esta corrección ${escapeHtml(w.text)}.</span>`);
    if (p.monitor && p.engine === 'live') lines.push('Oído solo corrige lo que sale por esta salida: si el instrumento también suena con su propio motor (<i>Local Control</i> en On o su volumen alto), ese sonido llega sin corregir y se suma.');
    if (irUi.note) lines.push(escapeHtml(irUi.note));
    $('#ir-summary').innerHTML = lines.join('<br>');
  }
  const can = correctionSounding(p);
  if (!can && irUi.bypass) irUi.bypass = false;
  const ab = $('#btn-ir-ab');
  ab.disabled = !can || irUi.busy || sound.switching;
  ab.setAttribute('aria-pressed', String(irUi.bypass));
  ab.textContent = irUi.bypass ? 'Volver a aplicar la corrección' : 'Comparar sin corrección (A/B)';
  $('#ir-ab-state').textContent = !can ? 'Disponible cuando esta corrección esté sonando.' : irUi.bypass ? 'Ahora suena SIN corrección.' : 'Ahora suena con la corrección.';
}
/** Temporary, in place (no reopening): the stored profile never changes and leaving Ajustes restores the correction. */
async function setCorrectionBypass(bypass) {
  const p = active();
  if (irUi.busy || bypass === irUi.bypass || (bypass && !correctionSounding(p))) return;
  irUi.busy = true; renderIrAnalysis(p);
  try {
    const engine = sound.current;
    const result = engine === sound.direct ? await sound.direct.setBypass(bypass) : engine === sound.samples ? sound.samples.setBypass(bypass) : { applied: false };
    if (result.applied) irUi.bypass = bypass;
  } catch (e) { notice('#sound-notice', `No se pudo ${bypass ? 'quitar' : 'reactivar'} la corrección: ${e.message}`); }
  irUi.busy = false; renderIrAnalysis(active());
  if (irUi.bypass && !$('#settings').classList.contains('active')) setCorrectionBypass(false);
}
$('#btn-ir-ab').onclick = () => setCorrectionBypass(!irUi.bypass);
document.addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'b' || e.repeat || e.ctrlKey || e.altKey || e.metaKey || !$('#settings').classList.contains('active')) return;
  if (e.target.closest?.('input, select, textarea, [contenteditable]')) return;
  if ($('#ir-analysis').hidden || $('#btn-ir-ab').disabled) return;
  e.preventDefault(); setCorrectionBypass(!irUi.bypass);
});
/**
 * Prefer the correction's own sample rate where Oído chooses it (ASIO, WASAPI exclusive); returns the previous rate
 * if it changed, so a driver that refuses the new rate can be put back.
 */
async function alignRate(p) {
  if (p.engine !== 'live' || !p.correction || !p.device || (p.api === 'wasapi' && !p.exclusive)) return null;
  const a = await irInfo(p.correction).catch(() => null);
  if (!a || !RATES.includes(a.rate) || a.rate === p.rate) return null;
  const previous = p.rate; p.rate = a.rate;
  return previous;
}
/** After applying a profile whose rate was aligned: if the output refused it, go back to the rate that worked. */
async function settleAlignedRate(p, previous, manual = false) {
  if (previous == null) return;
  const now = active();
  if (now.id !== p.id || now.rate !== p.rate || now.correction !== p.correction) return;
  const kHz = (r) => `${(r / 1000).toLocaleString('es')} kHz`;
  if (sound.current === sound.direct && sound.profileId === p.id) {
    if (!manual) irUi.note = `Frecuencia de muestreo cambiada a ${kHz(p.rate)}, la de la corrección, para aplicarla sin remuestrear.`;
    renderSoundSettings();
    return;
  }
  setProfile({ ...now, rate: previous }); store.save();
  sound.retryNow();
  await applySound();
  if (manual) {
    if (sound.current === sound.direct) notice('#sound-notice', `El controlador de «${now.device}» no admite ${kHz(p.rate)}: se ha vuelto a ${kHz(previous)}, la última frecuencia que funcionó.`);
    renderSoundSettings();
  } else irUi.note = `La salida no admitió ${kHz(p.rate)} (la frecuencia de la corrección): se mantiene ${kHz(previous)} y la corrección se remuestrea.`;
}

// Pianoteq timbre. Only the standalone application can switch and verify presets (getInfo reports name, bank and
// unmodified state); the live engine restores a verified SK-EX Warm state and has no equivalent check.
const presetKey = (x) => JSON.stringify([x?.bank ?? '', x?.name ?? '']);
const presetUi = { catalog: null, loading: false, error: '', busy: false, note: '' };
async function loadPresetCatalog() {
  if (presetUi.loading || presetUi.catalog || !sound.pianoteq.ready) return;
  presetUi.loading = true; presetUi.error = '';
  try { presetUi.catalog = (await sound.pianoteq.presets()).presets; }
  catch (e) { presetUi.error = e.message; }
  presetUi.loading = false;
  renderPresetRow(active());
}
function renderPresetRow(p) {
  const row = $('#preset-row'), sel = $('#sel-preset'), info = $('#preset-info'), esc = escapeHtml;
  row.hidden = !['standalone', 'live'].includes(p.engine);
  if (row.hidden) return;
  const pi = sound.pianoteq.info, warm = 'Shigeru Kawai SK-EX Warm';
  if (p.engine === 'live') {
    sel.innerHTML = `<option>${warm} (estado verificado del motor en vivo)</option>`; sel.disabled = true;
    info.textContent = 'El motor en vivo usa siempre el SK-EX Warm original verificado: no hay forma fiable de confirmar otro timbre en él. Para tocar con otro preset, crea un perfil con el motor «Pianoteq como aplicación»; sonará por la salida y el volumen de esa aplicación, sin la corrección ni la ganancia de este perfil.';
    return;
  }
  const ready = sound.pianoteq.ready && sound.profileId === p.id;
  const effective = ready && pi.verified ? { name: pi.preset, bank: pi.presetBank ?? '' } : null;
  const chosen = S().pianoteqPreset ?? { name: warm, bank: '' };
  if (!ready) presetUi.error = '';
  if (ready && !presetUi.catalog && !presetUi.error) loadPresetCatalog();
  const list = presetUi.catalog ?? [];
  const groups = new Map();
  for (const x of list) { if (!groups.has(x.instrument)) groups.set(x.instrument, []); groups.get(x.instrument).push(x); }
  const opt = (x) => `<option value="${esc(presetKey(x))}">${esc(x.name)}${x.bank ? ` · ${esc(x.bank)}` : ''}${x.name === warm && !x.bank ? ' (predeterminado)' : ''}</option>`;
  const current = effective ?? chosen;
  let html = [...groups].map(([g, xs]) => `<optgroup label="${esc(g || 'Otros')}">${xs.map(opt).join('')}</optgroup>`).join('');
  if (!list.some((x) => presetKey(x) === presetKey(current))) html = opt(current) + html;
  sel.innerHTML = html; sel.value = presetKey(current);
  sel.disabled = !ready || !list.length || presetUi.busy || sound.switching;
  const lines = [];
  if (!ready) lines.push(`Se elegirá cuando Pianoteq como aplicación esté activo con este perfil. Recordado: ${esc(chosen.name)}.`);
  else {
    lines.push(`<b>Efectivo:</b> ${effective ? `${esc(effective.name)}${pi.presetInstrument ? ` (${esc(pi.presetInstrument)})` : ''}, verificado en Pianoteq` : 'sin verificar'}.`);
    lines.push(`Al cambiar, el timbre se aplica en Pianoteq como aplicación → ${esc(pi.device ?? '?')} (búfer ${esc(pi.bufferMs ?? '?')} ms), con su propio volumen; no se aplican la corrección acústica ni la ganancia del perfil. Se silencian las notas en curso.`);
    if (presetUi.loading) lines.push('Leyendo el catálogo de la instalación…');
    else if (presetUi.error) lines.push(`No se pudo leer el catálogo: ${esc(presetUi.error)}.`);
    else if (list.length) lines.push(`${list.length} presets con licencia en esta instalación (los de demostración no se ofrecen: silencian notas y falsearían la corrección).`);
  }
  if (pi.presetNote || presetUi.note) lines.push(`<b>Aviso:</b> ${esc(presetUi.note || pi.presetNote)}`);
  info.innerHTML = lines.join('<br>');
}
$('#sel-preset').addEventListener('change', async (e) => {
  let want;
  try { const [bank, name] = JSON.parse(e.target.value); want = { name, bank }; } catch { return; }
  presetUi.busy = true; presetUi.note = ''; renderPresetRow(active());
  try {
    const r = await sound.pianoteq.setPreset(want);
    if (r.verified && r.preset === want.name && (r.presetBank ?? '') === want.bank) {
      S().pianoteqPreset = want.name === 'Shigeru Kawai SK-EX Warm' && !want.bank ? null : want;
      store.save(true);
    } else presetUi.note = r.presetNote || `No se pudo cambiar a «${want.name}»; se mantiene ${r.preset}.`;
  } catch (err) { presetUi.note = `No se pudo cambiar el timbre: ${err.message}`; }
  presetUi.busy = false;
  renderPresetRow(active());
});
function renderSettings() {
  const f = $('#settings-form'); const s = S();
  window.oidoSetTheme?.(s.theme);
  $('#sel-fixedKey').innerHTML = Object.entries(TONICS).map(([k, t]) => `<option value="${k}">${pcName(t, s.notation)} mayor</option>`).join('');
  renderSoundSettings();
  for (const el of f.elements) { if (!el.name) continue; if (el.type === 'checkbox') el.checked = !!s[el.name]; else el.value = s[el.name]; }
}
$('#settings-form').addEventListener('change', async (e) => {
  const el = e.target; const s = S();
  if (!el.name || !Object.hasOwn(DEFAULTS, el.name)) return;
  if (!el.checkValidity()) { el.reportValidity(); notice('#save-notice', 'Ese ajuste no es válido. Corrige el valor para guardarlo.'); return; }
  s[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? +el.value : el.value;
  store.save();
  if (el.name === 'notation') renderSettings();
  if (el.name === 'theme') window.oidoSetTheme?.(s.theme);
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
      if (p.engine === 'live' && p.device) p.rate = preferredRate(sound.direct.info.devices ?? [], p);
    }
    if (kind === 'asio' && !p.block) p.block = 64;
    if (kind.startsWith('wasapi')) p.block = 0;
  } else if (['block', 'rate'].includes(key)) p[key] = +e.target.value;
  else if (key === 'monitor') p.monitor = e.target.checked;
  else p[key] = e.target.value;
  if (key === 'correction') irUi.note = '';
  // A rate typed by hand that the driver refuses (PortAudio -9997) goes back to the rate that was playing.
  const workingRate = key === 'rate' && p.rate !== active().rate && sound.current === sound.direct && sound.profileId === p.id ? active().rate : null;
  const previousRate = key === 'correction' ? await alignRate(p) : workingRate;
  if (['route', 'rate', 'block', 'correction', 'engine'].includes(key) && sound.detection?.profileId === p.id) sound.detection = null;
  setProfile(p);
  store.save();
  sound.retryNow();
  await applySound();
  await settleAlignedRate(p, previousRate, key === 'rate');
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
  if (practising) await (trainer.playback?.pausePromise ?? trainer.audioPausePromise);
  await sound.stop();
  if (trainer.playback?.paused) {
    trainer.playback.audioPause = { mode: 'stopped', engine: sound.current };
    trainer.playback.pausePromise = Promise.resolve(trainer.playback.audioPause);
  }
  if (trainer.audioPause) {
    trainer.audioPause = { mode: 'stopped', engine: sound.current };
    trainer.audioPausePromise = Promise.resolve(trainer.audioPause);
  }
  if (revision !== sound.switchRevision) return false;
  try { await sound.choose(options); }
  catch (e) {
    if (revision !== sound.switchRevision) return false;
    sound.switching = false;
    sound.problem = `No se pudo preparar la salida: ${e.message}`;
    updatePills(); renderSoundSettings();
    notice('#sound-notice', `No se pudo preparar la salida: ${e.message}`); return false;
  }
  if (trainer.playback?.paused) {
    trainer.playback.audioPause = { mode: 'stopped', engine: sound.current };
    trainer.playback.pausePromise = Promise.resolve(trainer.playback.audioPause);
  }
  if (trainer.audioPause) {
    trainer.audioPause = { mode: 'stopped', engine: sound.current };
    trainer.audioPausePromise = Promise.resolve(trainer.audioPause);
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
    let ir;
    try { ir = parseWav(data); } catch (err) { throw new Error(`no es un WAV utilizable (${err.message})`); }
    if (ir.channels[0].length / ir.rate > 10) throw new Error('dura más de 10 s; no parece una respuesta al impulso');
    const r = await fetch(`/api/ir?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: data });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    sound.irs = j.list;
    irUi.cache.delete(j.url); irUi.errors.delete(j.url); irUi.note = '';
    const p = S().profiles.find((x) => x.id === target.id);
    if (!p || p.api !== target.api || p.device !== target.device) {
      renderSoundSettings();
      throw new Error('la salida del perfil cambió durante la carga. El archivo se guardó, pero debes seleccionarlo explícitamente para la salida adecuada');
    }
    const next = { ...p, correction: j.url };
    const previousRate = await alignRate(next);
    setProfile(next); store.save();
    await applySound();
    await settleAlignedRate(next, previousRate);
  } catch (err) { $('#profile-info').textContent = `No se pudo añadir "${file.name}": ${err.message}`; }
};
$('#btn-ir-del').onclick = async () => {
  const ir = sound.irs.find((i) => i.url === active().correction && !i.builtin);
  if (!ir) return;
  const users = S().profiles.filter((p) => p.correction === ir.url).map((p) => `«${p.name}»`);
  if (!confirm(`¿Quitar la corrección "${ir.name}"? Dejará de aplicarse en ${users.join(', ')}.`)) return;
  try {
    // The stored file name (already URL-encoded in ir.url), not the display name, which drops ".wav".
    const r = await fetch(`/api/ir?file=${ir.url.split('/')[1]}`, { method: 'DELETE' });
    const j = await r.json(); if (!r.ok) throw new Error(j.error);
    sound.irs = j;
    irUi.cache.delete(ir.url); irUi.errors.delete(ir.url);
    for (const p of S().profiles) if (p.correction === ir.url) setProfile({ ...p, correction: '' });
    store.save();
    await applySound();
  } catch (e) { $('#profile-info').textContent = `No se pudo quitar la corrección: ${e.message}`; }
};
function exportProgress() {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(store.data)], { type: 'application/json' }));
  a.download = `oido-progreso-${todayKey()}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#btn-export').onclick = exportProgress;
bindProgressRestore(store, renderSettings);
$('#btn-load-server').onclick = async () => {
  if (!confirm('Se descargará una copia de este progreso y después se cargará el archivo del servidor. No se fusionan los dos historiales. ¿Continuar?')) return;
  const button = $('#btn-load-server'); button.disabled = true;
  exportProgress();
  try { await store.loadServer(); await applySound(); renderSettings(); }
  catch (e) { notice('#save-notice', `No se pudo cargar el archivo. La copia local sigue protegida: ${e.message}`); }
  finally { button.disabled = false; }
};

// ───────────────────────── boot ─────────────────────────
let recovering = false, recoverAgain = false;
/** A request that arrives during a recovery (e.g. the audio endpoint appearing while a failed attempt was in flight) runs right after it. */
async function recoverSound() {
  if (!store.data) return;
  if (recovering) { recoverAgain = true; return; }
  recovering = true;
  try {
    do {
      if (recoverAgain) { recoverAgain = false; sound.retryNow(); }
      try {
        if (trainer.active && trainer.phase !== 'overlay' && trainer.phase !== 'paused') trainer.pause();
        await sound.choose(); updatePills();
      } catch (e) { notice('#sound-notice', `No hay sonido disponible: ${e.message}`); }
    } while (recoverAgain);
  } finally { recovering = false; }
}
async function boot() {
  await store.load();
  await loadSongLibrary();
  window.oidoSetTheme?.(S().theme);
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
    sound.hardwareChanged();
    if (trainer.active) sound.routeDirty = true; else recoverSound();
  }, 500));
  let routeKey = '';
  midi.addEventListener('status', () => {
    // An instrument switched on may bring its audio output, or allow the host to read it directly.
    const key = `${midi.status}|${midi.inputs[0]?.name ?? ''}`;
    if (key === routeKey) return;
    routeKey = key;
    if (midi.status !== 'connected' && active().engine !== 'midi') return;
    sound.hardwareChanged();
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
