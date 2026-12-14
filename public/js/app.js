import { bindInstance, documentInstance, instanceFetch, verifyInstance } from './instance.js';
import { materialKeys, prepareCheck, expose, closeCheck, HELP, recoverySummary } from './learning-evidence.js';
import { TieObservation, tiedOnset } from './tie-observation.js';
import { rhythmEvidence } from './rhythm-evidence.js';
import { contrastPair, workshopView, runContrast } from './harmony-workshop.js';
import { EXERCISES, TONICS, tonicName } from './exercises.js';
import { noteName, pc, median } from './theory.js';
import { itemResults, recordAnswer, recordExposure, evidenceSummary, pieceLearning, performanceLabel, performanceSummary, itemHistory, learningContext, pickItem, masteryStatus, setLevel, markMastered, recommendLevel, placementRecommendation, todayKey, streak } from './progress.js';
import { hasForm, pieceSVG, pieceScript, tieChains, keyName, barNo, barLabel, heldBeat, spelled, tempoUnit } from './score.js';
import { StudyFollower, CAPTURE_LIMIT, ALIGNMENT_LIMIT } from './performance.js';
import { workshopCard, attachWorkshopCards, workshopHistory, workshopView as shortWorkshopView, runWorkshop } from './workshop.js';
import { makeWorkshop } from './workshop-task.js';
import { taskFor, openWorkshop } from './workshop-catalog.js';
import { attachStudyGuide } from './study-guide.js';
import { LineInput } from './line-input.js';
import { assessmentSnapshot, assessAsync, observationLimit } from './assessment.js';
import { bookmark, resolveContinuation } from './continuation.js';
import { observePassage, passageExercise, linkOutcome } from './passages.js';
import { songActions, freeSongBar } from './song-actions.js';
import { attackLocation, PRACTICE_TEMPOS, lowerTempo, tempoText, pieceQuestionScript, hasListeningVariation, barExtract, statusMap, pieceFeedback, studyFeedback, expectedNames, silenceWait, songTiming, tieProgressEvents, STUDY_PASS } from './piece-session.js';
import { interpretationControls, interpretationPrompt } from './interpretation.js';
import { APPLY_STEPS } from './apply.js';
import { songPracticeLabel, registerLibrary, songById, songMaterial, songHistory, SONG_LEVELS, SONG_TEMPOS, allSongs, currentSong } from './songs.js';
import { songTransport, sameModeKeys, keyInterval, keyBySemitones } from './transpose.js';
import { remainingEvents, validateEvents } from './midi-events.js';
import { effectiveStart,entryReference } from './playback-clock.js';
import { planView } from './plan-view.js';
import { comparablePath, placementBasis, dueItems, practiceScope, masteryScope, practiceItems, remainingPlan, practiceAdvice, activity, activeSeconds } from './practice.js';
import { scoreSVG } from './notation.js';
import { AudioClient } from './audio-client.js';
import { SampleEngine, PianoteqEngine, LiveEngine, MidiOutEngine } from './audio.js';
import { Midi } from './midi.js';
import { Keyboard, computerKeyToMidi } from './keyboard.js';
import { DEFAULTS } from './model.js';
import { BLOCKS, ENGINES, GAIN_DB, MAX_PROFILES, RATES, normalizeProfile, candidates, matchingOutputs, matchPort, browserOutput, describe, formatDb, preferredRate } from './audio-profile.js';
import { irLatency } from './ir-resample.js';
import { parseWav, analyzeIr, irWarnings } from './ir-analysis.js';
import { ProgressStore } from './store.js';
import { bindProgressRestore, bindDraftReview } from './progress-restore.js';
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
const audioClient = new AudioClient(() => relinquish('La ventana perdió el control de la salida. Pulsa Activar sonido para volver.'));
const manualAudioHold = () => { try { return sessionStorage.getItem('oido-audio-paused') === '1'; } catch { return false; } };
const sound = {
  held:manualAudioHold(), releasing:false,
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
      const r = await instanceFetch('/api/ir', { signal: AbortSignal.timeout(4000) }); if (!r.ok) throw new Error(`HTTP ${r.status}`);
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
      const engine = this.samples;
      this.samplesLoading = engine.load([...Array(49)].map((_, i) => 36 + i), () => updatePills()).catch((e) => {
        if (engine !== this.samples) throw e;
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
    if (this.held || this.detecting) return Promise.resolve();
    clearTimeout(gainTimer);
    const revision = this.choiceRevision = (this.choiceRevision ?? 0) + 1;
    const valid = () => revision === this.choiceRevision;
    const previous = this.choosing ?? Promise.resolve();
    const next = previous.catch(() => {}).then(async () => {
      if (!valid()) return;
      this.busy = true;
      try { await this._choose(options, valid); }
      catch (e) {
        if (valid()) {
          this.problem = e.message;
          if (e.code === 'audio_busy' || e.code === 'audio_expired') {
            this.held = true; clearTimeout(this.retryTimer);
          }
        }
        throw e;
      } finally {
        try {
          if (valid() && audioClient.key && this.current !== this.direct && this.current !== this.pianoteq) {
            await audioClient.release();
          }
        } finally { this.busy = false; }
      }
    });
    this.choosing = next;
    return next;
  },
  async select(engine, name, profileId = active().id) {
    if (this.current !== engine || this.name !== name || this.profileId !== profileId) {
      this.playGeneration = (this.playGeneration ?? 0) + 1;
      if (this.samples && this.current === this.samples) {
        this.samples.pre.gain.value = 0;
        await this.samples.suspend();
      }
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
    const port = web && matchPort(web, this.direct.info.midiPorts);
    this.nativePorts = port ? [web] : [];
    return { inputs: p.monitor ? this.nativePorts : [], ignoreCC: S().pedalControls ? [66, 67] : [],
      ...(S().midiChannel ? {channel:S().midiChannel} : {}) };
  },
  routingKey(p) { return JSON.stringify(this.routing(p)); },
  async startLive(p, valid) {
    if (Date.now() < this.retryAt) return false;
    await this.direct.refresh();
    if (this.direct.info.available === false || !valid()) return false;
    await audioClient.acquire();
    if (!valid()) return false;
    try {
      if (p.correction && !p.device) throw new Error('Elige un dispositivo explícito antes de aplicar una corrección');
      if (!p.device) {
        // A new profile can play on the unique Windows shared default without silently pinning it.
        const devices = this.direct.info.devices ?? (await this.direct.devices()).devices ?? [];
        const [route] = candidates(devices,p);
        if (!route) throw new Error('No hay una salida WASAPI predeterminada inequívoca y compatible. Elige una salida en Ajustes.');
        p = normalizeProfile({...p,...route},p.id);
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
      this.workingProfile = {...active()};
      await this.select(this.direct, p.name, p.id);
      return true;
    } catch (error) {
      if (!valid() || ['audio_busy','audio_expired'].includes(error.code)) throw error;
      if (error.facts?.previousPreserved && this.workingProfile && this.direct.info.info?.active) {
        const previous = S().profiles.find((item) => item.id === this.workingProfile.id);
        if (previous) {
          if (previous.id === p.id) setProfile({...this.workingProfile,name:p.name});
          S().profile = previous.id; store.save(); this.succeeded();
          this.problem = error.message + '. Sigue activa la salida anterior. Libérala para actualizar la lista.';
          await this.select(this.direct, previous.name, previous.id);
          return true;
        }
      }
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
  async _choose(_options = {}, valid = () => true) {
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
      if (await this.startLive(p, valid)) return;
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
      await audioClient.acquire();
      if (!valid()) return;
      await this.pianoteq.refresh();
      if (!valid()) return;
      await this.pianoteq.activate(S().pianoteqPreset).catch((e) => {
        if (['audio_busy','audio_expired'].includes(e.code)) throw e;
      });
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
  async stop(all = true) {
    this.playGeneration = (this.playGeneration ?? 0) + 1;
    try { await this.current?.stopAll(all); }
    catch (e) { notice('#sound-notice', `No se pudo detener el motor: ${e.message}`); }
  },
  async pausePlayback() {
    const engine = this.current;
    if (engine && engine === this.samples) {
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
    try { this.current?.live([down ? 0x9f : 0x8f, n, down ? 97 : 0], 'screen'); }
    catch (e) { notice('#sound-notice', `No se pudo tocar por la salida seleccionada: ${e.message}`); }
  },
  /** Monitoring: what is played on the piano also sounds through the app's engine. */
  live(bytes) {
    if (this.busy || this.switching || !active().monitor || this.current === this.instrument || !this.current?.live) return;
    if (this.current === this.direct && this.direct.nativeMidi) return;
    const type = bytes[0] & 0xf0;
    if (S().pedalControls && type === 0xb0 && [66, 67].includes(bytes[1])) return;
    if (trainer.phase === 'paused') {
      const release = type === 0x80 || (type === 0x90 && bytes[2] === 0);
      const controller = type === 0xb0 && ([120,121,123].includes(bytes[1]) || [64,66,67].includes(bytes[1]) && bytes[2]<64);
      if (!release && !controller) return;
    }
    if (this.degraded && S().strictLatency) return;
    try { this.current.live(bytes); } catch (e) { notice('#sound-notice', `Monitorización interrumpida: ${e.message}`); }
  },
};

sound.pianoteq.client = sound.direct.client = audioClient;

/** Stop our generators and release only this document's native route. Page teardown cannot depend on await. */
async function relinquish(message = '', leaving = false) {
  sound.held = true; sound.releasing = true;
  sound.choiceRevision = (sound.choiceRevision ?? 0) + 1;
  sound.switchRevision = (sound.switchRevision ?? 0) + 1;
  sound.switching = false;
  clearTimeout(gainTimer); clearTimeout(sound.retryTimer);
  if (!leaving && trainer.active && !['paused','overlay'].includes(trainer.phase)) trainer.pause();
  const old = sound.current, samples = sound.samples;
  sound.current = sound.samples = sound.instrument = sound.samplesLoading = null;
  sound.name = ''; sound.profileId = ''; sound.routeDirty = false;
  sound.playGeneration = (sound.playGeneration ?? 0) + 1;
  const jobs = [audioClient.release(leaving)];
  if (samples) {
    samples.pre.gain.value = 0;
    samples.stopAll(true);
    jobs.push(samples.ctx.close());
  }
  if (old instanceof MidiOutEngine) {
    try { old.stopAll(true); } catch { message = 'No se pudo confirmar la parada MIDI.'; }
    jobs.push(old.output.close?.());
  }
  for (const engine of [sound.direct, sound.pianoteq]) {
    engine._pending = []; engine._pianoKeys?.clear(); engine._pianoPedals?.clear();
    engine.state = 'off'; engine.info = {...engine.info, state:'off', configurationId:null, info:null};
  }
  const results = await Promise.allSettled(jobs);
  sound.releasing = false;
  if (leaving || !sound.held) return;
  sound.problem = results.some((x) => x.status === 'rejected')
    ? 'Cierre de la salida sin confirmar. Comprueba el estado en Diagnóstico.' : message;
  updatePills(); renderSoundSettings();
}
async function activateSound() {
  if (sound.releasing) return;
  try { sessionStorage.removeItem('oido-audio-paused'); } catch {}
  sound.held = false; sound.retryNow();
  await applySound();
}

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
  $('#midi-permission').classList.toggle('hidden', m !== 'denied');
  if (m === 'connected' || m === 'denied') help.classList.add('hidden');
  else {
    help.classList.remove('hidden');
    help.innerHTML = m === 'nodevice' && midi.issue === 'missing'
      ? '<b>El piano seleccionado está desconectado.</b> Reconéctalo o elige otro instrumento en Ajustes.'
      : m === 'nodevice' && midi.issue === 'ambiguous'
      ? '<b>Hay varias entradas posibles.</b> Elige tu instrumento en Ajustes. Si sus nombres coinciden, desconecta las demás entradas.'
      : m === 'nodevice'
      ? '<b>No encuentro el piano.</b> Enciéndelo (muchos pianos digitales se apagan solos tras un rato sin uso) y comprueba el cable USB; se detecta automáticamente. Mientras tanto puedes responder con el ratón sobre el teclado de la pantalla o con el teclado del ordenador (filas <kbd>Z</kbd>…<kbd>M</kbd> y <kbd>Q</kbd>…<kbd>U</kbd>).'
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
  if (sound.held) {
    txt = sound.releasing ? 'Liberando salida…' : 'Activar sonido';
    cls = 'warn'; title = sound.problem || 'Salida liberada. Pulsa para activar el sonido.';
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
function releaseVirtualKeys() {
  kb?.releaseAll();
  trainer.lessonKb?.releaseAll();
}

function show(id) {
  releaseVirtualKeys();
  if (id !== 'settings') { endPianoCheck(); if (irUi.bypass) setCorrectionBypass(false); }
  document.querySelectorAll('.screen').forEach((s) => s.classList.toggle('active', s.id === id));
  $(`#${id}`).scrollTop = 0;
  if (id === 'home') renderHome();
  else visiblePreview=null;
  if (id === 'stats') renderStats();
  if (id === 'settings') renderSettings();
}
document.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { if (trainer.active) trainer.finish(); show(b.dataset.go); }));

// ───────────────────────── home ─────────────────────────
const tempoOptions = (value, min, max) => [...new Set([...PRACTICE_TEMPOS.filter((t) => t >= min && t <= max), value])].sort((a, b) => a - b)
  .map((t) => `<option value="${t}" ${t === value ? 'selected' : ''}>${t} pulsos/min</option>`).join('');

// ───────────────────────── songs (card controls + local library) ─────────────────────────
const songLibrary = { errors: [], dir: '' };
async function loadSongLibrary() {
  try {
    const r = await instanceFetch('/api/songs', { signal: AbortSignal.timeout(6000) });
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
function songRecord(es, material) {
  const h = songHistory(es.trials ?? [], material);
  if (!h.total) return 'Todavía sin tocar';
  return [h.attempts ? `Esta selección · ${h.attempts} ${h.attempts === 1 ? 'intento' : 'intentos'} · ${h.independent} sin ayuda · ${h.passed} ${h.passed === 1 ? 'superado' : 'superados'} sin ayuda`
    : 'Sin intentos comparables en esta selección',
    h.best ? `Obra completa · mejor tempo objetivo superado sin ayuda: ${h.best} ${tempoUnit(material.compiled)}` : '',
    h.historical ? `${h.historical} con criterios anteriores` : ''].filter(Boolean).join(' · ');
}
let songPreviewOpen = false, previewWork=Promise.resolve(), visiblePreview=null;
// Seeing the score on Home also breaks the exposure-free gap, including an immediate
// start while Web Crypto is still digesting the preview. Never create an answer for this.
function noteSongPreview(material) {
  const data=store.data;
  if (!data || material.song.unverified) return;
  const at=Date.now(), session=crypto.randomUUID();
  previewWork=previewWork.then(async()=>{
    const keys=await materialKeys('songs',{song:true,material},'songs|preview');
    if (data!==store.data) return;
    expose(data.ledger,{...keys,session},material.song.id,'songs|preview',at,{lesson:true});
    store.save();
    if ($('#home').classList.contains('active')) planPanel.draw();
  }).catch(()=>{
    notice('#home-plan-note','No se pudo registrar la consulta de la partitura.');
  });
}
function songSetup(es) {
  syncSongLevel();
  const s = S(), song = currentSong(s);
  const material = songMaterial(song, s);
  const { hands, sections, section, compiled, model, click, accomp, playback, transport, outside } = material;
  const chains = tieChains(model);
  const hasTies = chains.length > 0;
  const hasOptionalTie = chains.some((chain) => chain.segments.some((segment) => segment.optional));
  const hasEditorialParentheses = model.staves.some((staff) => staff.events.some((event) =>
    event.notes.some((note) => note.parenthetical)));
  const tieHelp = hasTies
    ? ` · Si tocas una ligadura, ataca una vez al inicio y mantén la tecla sin repetirla. El contorno marca el recorrido escrito. El color informa de la tecla y del pedal cuando se pudo asociar la pulsación. El pedal no sustituye la tecla y la duración no se puntúa.${hasOptionalTie ? ' ( ) marca un ataque opcional; en una cadena solo puede omitirse el inicio.' : ''}${hasEditorialParentheses ? ' (( )) es editorial: la nota sigue siendo obligatoria.' : ''}`
    : '';
  const opt = (v, text, sel) => `<option value="${escapeHtml(String(v))}" ${sel ? 'selected' : ''}>${escapeHtml(text)}</option>`;
  const select = (key, label, options, attrs = '', value = s[key]) => `<label class="card-option">${label} <select data-practice-setting="${key}"${attrs}>${options.map(([v, text]) => opt(v, text, String(value) === String(v))).join('')}</select></label>`;
  const groups = SONG_LEVELS.map((name, level) => {
    const list = allSongs().filter((x) => x.level === level).sort((a, b) => Number(!a.builtin) - Number(!b.builtin) || a.id - b.id);
    return list.length ? `<optgroup label="${level + 1}. ${escapeHtml(name)}">${list.map((x) => opt(x.id, `${x.title}${x.builtin ? '' : ' · biblioteca'}`, x.id === song.id)).join('')}</optgroup>` : '';
  }).join('');
  const controls = [`<label class="card-option song-pick">Canción <select data-song aria-label="Canción">${groups}</select></label>`,
    select('songMode', 'Modalidad', [['study', 'A mi ritmo (espera cada nota)'], ['tempo', 'Con ritmo']])];
  if (s.songMode === 'tempo') controls.push(select('songTempo', 'Tempo', SONG_TEMPOS.map((p) => [p, `${p} % · ${tempoText(compiled, compiled.tempo.bpm * p / 100)}${p === 100 ? ' (recomendado)' : ''}`]), ' data-number'));
  const byStaff = song.practiceGrouping === 'staff';
  if (hands.length === 2) controls.push(byStaff
    ? select('songHand', 'Pentagramas', [['both', 'Ambos'], ['right', 'Superior'], ['left', 'Inferior']])
    : select('songHand', 'Manos', [['both', 'Las dos'], ['right', 'Derecha'], ['left', 'Izquierda']]));
  if (sections.length > 1 || material.selectionUnavailable) {
    const options = sections.map((x) => [x.id, x.name]);
    if (material.selectionUnavailable) options.unshift(['', 'Vuelve a elegir una sección']);
    controls.push(select('songSection', 'Sección', options, '', material.selectionUnavailable ? '' : section.id));
  }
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
  return `<div class="card-setup">${controls.join('')}</div>
    ${material.selectionUnavailable ? '<p class="song-range-warning small" role="alert">La sección anterior no está disponible para esta parte y recorrido. Elige otra para empezar.</p>' : ''}
    ${transportControls}
    <p class="small muted">${modeHelp}${compiled.restartedTies ? ' Vuelve a pulsar la entrada que venía ligada desde el compás anterior.' : ''}${tieHelp}</p>
    <p class="small muted level-detail">${escapeHtml(`${keyName(transport.key)} · ${song.time[0]}/${song.time[1]} · ${song.bars - (song.pickup ? 1 : 0)} compases${song.pickup ? ' y anacrusa' : ''}${credit ? ` · ${credit}` : ''}`)}<br>
    <b>${escapeHtml(songRecord(es, material))}</b>${song.notes ? `<br>${escapeHtml(song.notes)}` : ''}</p>${errors}
    <details class="song-preview" ${songPreviewOpen ? 'open' : ''}><summary>Ver partitura${transport.active ? ' transportada' : ''}</summary>
      <div class="notation">${songPreviewOpen ? pieceSVG(model, { width: 920, maxBars: 4, sys: s.notation }) : ''}</div></details>
    <div class="song-library-actions">
      <button type="button" data-song-import title="Archivos JSON de Oído, por ejemplo transcritos por una IA. También puedes soltarlos sobre esta pantalla.">Importar canciones (JSON)</button>
      <a class="button" href="/api/ai-kit" download title="Especificación, validador, prompt y ejemplos para pedir a una IA la transcripción de un PDF">Kit de transcripción para IA</a>
    </div>`;
}
bindSongImport({ sound,
  onPreview:revision=>{
    if (revision) for(const song of allSongs()) if(song.revision===revision) noteSongPreview(songMaterial(song,{}));
  },
  installed: async () => { await loadSongLibrary(); renderHome(); return allSongs(); },
  practice: (id) => {
    if (!songById(id)) return;
    S().song = id; S().songSection = 'all'; S().songTranspose = 0; S().songTransposeKey = ''; syncSongLevel(); store.save(true); renderHome();
    $('#card-songs')?.scrollIntoView({ block: 'center' });
    $('[data-song]')?.focus({ preventScroll: true });
  } });

/** Setup controls that belong to one exercise: level (with evidence marks), mode and tempo, right where you choose. */
function cardSetup(ex, es, sys) {
  if (ex.id === 'songs') return songSetup(es);
  const prepared = new Set(es.prepared ?? []);
  const path = comparablePath(es,ex.id,S());
  const reco = path.masteredLevels.length || path.placement ? recommendLevel(path, ex.levels.length) : null;
  const piece = !!ex.levels[es.level].piece;
  const s = S();
  const level = `<label class="card-option">Nivel <select data-level="${ex.id}" aria-label="Nivel de ${escapeHtml(ex.title)}">${ex.levels.map((l, i) =>
    `<option value="${i}" ${i === es.level ? 'selected' : ''}>${i + 1}. ${escapeHtml(ex.levelLabel(i, sys))}${prepared.has(masteryScope(ex.id, s, i)) ? ' · preparado' : i === reco && i !== es.level ? ' · recomendado' : ''}</option>`).join('')}</select></label>`;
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
  const why = prepared.has(masteryScope(ex.id,s,es.level)) ? 'Ya cumpliste el criterio en estas condiciones. Puedes repasar sin avanzar automáticamente.'
    : reco > es.level ? `Puedes probar el nivel ${reco + 1}${path.placement?.level===reco?' según tu prueba de nivel':''}.`
    : ex.id === 'reading' && piece && s.readingMode === 'study' ? 'El estudio prepara la pieza; el nivel se supera leyendo a tempo.' : '';
  return `<div class="card-setup">${level}${extra.join('')}</div>
    <p class="small muted level-detail">${escapeHtml(ex.levelDetail?.(es.level, sys) ?? '')}${why ? ` ${why}` : ''}</p>`;
}

function renderPedalTips() {
  document.querySelectorAll('[data-pedal-tip]').forEach(el => { el.hidden = !S().pedalControls; });
}

const planPanel=planView($('#practice-plan'),()=>store.data,()=>midi.status==='connected',
  scope=>trainer.start('songs',{expectedScope:scope}),escapeHtml);

function renderHome() {
  renderPedalTips();
  const d=store.data, date=todayKey(), today=d.daily[date];
  const workshops=(d.workshops?.rows??[]).filter(r=>r.trace.day===date).length;
  const activity=[];
  if (today?.n) {
    activity.push(today.n+(today.n===1?' respuesta en ejercicios':' respuestas en ejercicios'));
    if (today.independentN) activity.push(`${today.independentOk}/${today.independentN} correctas sin ayuda`);
    else if (today.independentN===0) activity.push('práctica con ayuda');
  }
  if (workshops) activity.push(workshops+(workshops===1?' respuesta en talleres':' respuestas en talleres'));
  $('#today-line').textContent=activity.length ? 'Hoy · '+activity.join(' · ') :
    'Elige cuánto tiempo tienes y qué quieres practicar. Puedes cambiar la propuesta antes de empezar.';
  const sys = S().notation;
  const resume = resolveContinuation(d.continuation, EXERCISES);
  $('#hero-actions').innerHTML = `<button class="primary big-action" id="btn-plan">▶ Empezar la práctica de hoy</button>
    <button class="big-action" id="btn-open-songs">Ir a Canciones</button>
    ${resume?.label ? `<button class="big-action" id="btn-resume">↺ Retomar ${escapeHtml(resume.label)}</button>` : ''}`;
  planPanel.draw();
  notice('#home-plan-note',resume?.error ?? '');
  $('#btn-plan').onclick = () => trainer.startPlan();
  $('#btn-open-songs').onclick = () => {
    $('#card-songs').scrollIntoView({block:'start'});
    $('[data-song]')?.focus({preventScroll:true});
  };
  if (resume?.label) $('#btn-resume').onclick = () => trainer.start(resume.ex,{continuation:d.continuation});
  $('#cards').innerHTML = Object.values(EXERCISES).map((ex, i) => {
    const es = d.exercises[ex.id]; const items = practiceItems(ex, S(), es.level);
    const scope = practiceScope(ex.id, S(), es.level);
    const piece = !!ex.levels[es.level].piece;
    const ms = masteryStatus(es, items, masteryScope(ex.id, S(), es.level), ex.masteryRule?.(es.level));
    const gap = ms.features.find((g) => !g.ready);
    const all = ex.allItems;
    const chips = all.length > 15 ? items : all;
    const due = piece ? 0 : dueItems(es, items, scope).length;
    const hasPieces = ex.levels.some((l) => l.piece) && ex.id !== 'apply' && ex.id !== 'songs';
    const meta = ex.id === 'songs' ? `${allSongs().length} canciones en la biblioteca`
      : ms.answered ? `${ms.answered}/${ms.needed} ${piece ? 'piezas' : 'respuestas'} sin ayuda en este nivel` : 'Nivel sin practicar';
    return `<div class="card" id="card-${ex.id}">
      <span class="tag">${i === 0 ? 'Recomendado para empezar' : ex.id === 'absolute' ? 'Memoria de notas · opcional' : ex.id === 'reading' ? 'Lectura a primera vista' : ex.id === 'rhythm' ? 'Pulso y ritmo' : ex.id === 'apply' ? 'Piezas · une las habilidades' : ex.id === 'songs' ? 'Repertorio · canciones populares' : ex.id === 'progressions' ? 'Armonía · bajo y voces' : 'Oído y teclado'}</span>
      <h2>${ex.title}</h2>
      <p>${ex.subtitle}</p>
      ${cardSetup(ex, es, sys)}
      ${piece ? '' : `<div class="chips">${[...chips].sort((a, b) => a - b).map((it) => `<span class="chip ${items.includes(it) ? '' : 'locked'}">${ex.itemLabel(it, sys)}</span>`).join('')}</div>`}
      <div class="meta"><span>${meta}</span><span>${es.total ? `${pct(es.correct / es.total)} global` : 'Sin empezar'}</span></div>
      ${ex.id === 'songs' ? '' : `<div class="bar" title="Preparación del nivel actual" role="progressbar" aria-label="Preparación del nivel de ${escapeHtml(ex.title)}" aria-valuenow="${Math.round(ms.progress * 100)}" aria-valuemin="0" aria-valuemax="100"><div style="width:${Math.round(ms.progress * 100)}%"></div></div>`}
      ${gap && ms.answered ? `<p class="small">${gap.label} · ${gap.successes} de 3 frases logradas en las últimas cuatro evaluables · ${Math.min(2,gap.patterns)} de 2 patrones distintos</p>` : ''}
      ${due ? `<p class="small">${due} elementos para repasar en este contexto</p>` : ''}
      <div class="actions"><button class="primary" data-start="${ex.id}">${es.total ? 'Continuar' : 'Empezar'}</button>
      <button data-learn="${ex.id}">${ex.id === 'songs' ? 'Cómo funciona' : piece ? 'Ver la introducción' : 'Aprender / recordar'}</button>
      ${hasPieces ? `<button data-placement="${ex.id}" title="${ex.id==='rhythm'?'Una frase por nivel avanzado al tempo elegido':'Una pieza por nivel avanzado a tempo libre'}. Se detiene en el primer intento que no alcance el criterio.">Prueba de nivel</button>` : ''}
      ${ex.id === 'progressions' ? '<button id="btn-contrast">Mismo bajo, otro acorde</button>' : ''}
      ${ex.id === 'functional' && es.total ? '<button id="btn-transfer">Probar otra tonalidad</button>' : ''}</div>
      ${workshopCard(ex.id)}
    </div>`;
  }).join('');
  attachWorkshopCards($('#cards'),d,(id,workshop) => trainer.start(id,{workshop}));
  $('#btn-contrast')?.addEventListener('click', () => trainer.start('progressions', { contrast:true }));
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
  $('[data-start="songs"]').disabled = songModel.selectionUnavailable || songModel.outside.length > 0;
  $('[data-learn="songs"]').disabled = songModel.selectionUnavailable || songModel.outside.length > 0;
  const previewKey=practiceScope('songs',S(),store.data.exercises.songs.level);
  const observePreview=()=>{
    if (songPreviewOpen && visiblePreview!==previewKey) {
      visiblePreview=previewKey;
      noteSongPreview(songModel);
    }
    if (!songPreviewOpen) visiblePreview=null;
  };
  if (songPreviewOpen) observePreview();
  $('.song-preview').ontoggle = (event) => {
    if (!event.target.isConnected || !$('#home').classList.contains('active')) return;
    songPreviewOpen = event.target.open;
    if (songPreviewOpen && !event.target.querySelector('svg')) {
      event.target.querySelector('.notation').innerHTML = pieceSVG(songModel.model, { width: 920, maxBars: 4, sys: S().notation });
    }
    observePreview();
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
  heldNotes: new Set(), line: new LineInput(),

  get level() { return this.session?.placement?.level ?? this.session?.reviewLevel ?? this.session?.resumeLevel ?? this.es.level; },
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
    this.line.cancel();
    if (this.q) this.q.firstResponseAt = undefined;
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
    const now=performance.now();
    const start=playback.presentation=effectiveStart(playback,now);
    const elapsed=start ? (now-start.at)/1000 :
      playback.engine===sound.samples && Number.isFinite(playback.startAt)
        ? playback.engine.ctx.currentTime-playback.startAt-playback.latency
        : (now-playback.startPerf)/1000;
    // A clock estimate changing quality must not make the cursor jump backwards.
    return playback.lastElapsed=Math.max(playback.lastElapsed??0,playback.segmentOffset+Math.max(0,elapsed));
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
    playback.reference=result.reference;
    playback.stamp=playback.presentation=null;
    playback.lastElapsed=playback.segmentOffset;
    playback.sampleRate = result.sampleRate;
    playback.latency = playback.engine?.outputLatency ?? 0;
    playback.startPerf = performance.now() + ((result.targetLead ?? 0) + playback.latency) * 1000;
    playback.segmentReady = true;
    playback.transport = 'scheduled';
    if (!playback.paused) {
      playback.onScheduled?.(() => this.playbackElapsed(playback), this.token, playback);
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
    this.lesson?.close?.();
    this.line.cancel();
    this.lessonKb?.releaseAll();
    this.lessonKb = null; this.lesson = null;
    this.lessonNotes = new Set();
  },
  interruptLesson() {
    if (!this.lesson) return;
    this.line.cancel();
    clearTimeout(this.rhythmTimer); this.rhythmTimer = null;
    this.lessonPlay = (this.lessonPlay ?? 0) + 1;
    this.lesson.interrupt?.();
    this.lessonNotes.clear();
    Object.assign(this.lesson, { readyAt: Infinity, responseNotes: [], responseTimes: [], takeDeadline: null });
    if (this.lesson.input) return;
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
    const {blocks,total}=planPanel.prepare();
    if (!blocks.length) return notice('#home-plan-note','Elige otra duración o actividad.');
    return this.startPlanBlock({blocks,total,index:0,n:0,ok:0,spent:0});
  },

  startPlanBlock(plan) {
    const b = plan.blocks[plan.index];
    return this.start(b.id, {plan,review:b.review,reviewLevel:b.level,reviewItem:b.item,focus:b.focus,
      expectedScope:b.scope,workshop:b.workshop,example:b.example,limit:b.count});
  },
  planElapsed() {
    return activeSeconds(this.session.timer,performance.now());
  },
  advancePlan() {
    const plan=this.plan;
    if (!this.active || !plan) return;
    const elapsed=this.planElapsed(), remaining=remainingPlan(plan,elapsed);
    if (!remaining.length) { this.finish(); show('home'); return; }
    plan.spent+=elapsed;
    plan.blocks.splice(plan.index+1,Infinity,...remaining);
    plan.index++;
    this.startPlanBlock(plan);
  },

  async start(id, options = {}) {
    if (this.active) this.finish();
    else { this.cancelPlayback(); this.audioPause = null; }
    const resume = resolveContinuation(options.continuation,EXERCISES);
    if (options.continuation && resume?.ex !== id) {
      notice('#home-plan-note',resume?.error ?? 'El ejercicio anterior ya no está disponible.');
      return;
    }
    const tok = ++this.token;
    this.clearTake(); this.closeLesson();
    this.resumePhase = 'answering';
    this.chordNotes?.clear(); this.chordLocked = false;
    this.q = null; this.session = null;
    this.active = true; this.phase = 'playing';
    try {
      if (id === 'songs') {
        const selection = resume?.settings ?? S();
        const selected = songMaterial(resume ? songById(selection.song) : currentSong(selection), selection);
        if (selected.selectionUnavailable) throw new Error('Elige otra sección antes de empezar.');
        if (selected.outside.length) throw new Error('El transporte deja notas fuera del piano. Reduce los semitonos, elige otra sección o restaura la tonalidad original.');
      }
      if (['reading', 'rhythm', 'apply', 'songs'].includes(id)) {
        const fonts = await document.fonts.load('64px OidoMusic');
        if (!fonts.length) throw new Error('No se pudo cargar la fuente musical local. Reabre Oído o comprueba public\\fonts\\Bravura.otf.');
      }
      await sound.choose();
    } catch (e) { if (tok === this.token) { this.active = false; notice('#sound-notice', e.message); } return; }
    if (tok !== this.token) return;
    updatePills();
    if (id === 'songs' && !resume) syncSongLevel();
    if (resume && resolveContinuation(options.continuation, EXERCISES)?.ex !== id) {
      this.active = false;
      notice('#home-plan-note','Ha cambiado el catálogo. Vuelve a elegir el arreglo.');
      return;
    }
    this.ex = EXERCISES[id]; this.es = store.data.exercises[id];
    $('#practice').classList.toggle('musical-practice', ['reading', 'rhythm', 'apply', 'songs'].includes(id));
    this.es.introduced ??= [];
    this.plan = options.plan ?? null;
    const settings = { ...S(), ...resume?.settings, ...(options.transfer ? { keyMode: 'random', keyChangeEvery: 1 } : {}),
      ...(options.placement ? { readingMode: 'study' } : {}) };
    const level = resume?.level ?? (options.review ? options.reviewLevel ?? this.es.level : this.es.level);
    const scope = practiceScope(id, settings, level);
    if (options.expectedScope && options.expectedScope!==scope) {
      this.finish(); show('home');
      notice('#home-plan-note','Han cambiado las condiciones. Revisa la propuesta antes de empezar.');
      return;
    }
    const known = options.review && this.ex.levels[level] && level <= this.es.level && (!options.reviewScope || scope === options.reviewScope)
      ? dueItems(this.es, practiceItems(this.ex, settings, level), scope).filter(item=>options.reviewItem===undefined || item===options.reviewItem) : [];
    if (options.review && !known.length) {
      this.finish(); show('home');
      notice('#home-plan-note', 'El repaso pendiente cambió. Vuelve a iniciar tu práctica para actualizar los bloques.');
      return;
    }
    const pieceLimit = this.ex.levels[level].piece && id !== 'songs' ? Math.min(6, S().sessionLength) : S().sessionLength;
    const limit = options.limit ?? pieceLimit;
    this.session = { id: crypto.randomUUID(), timer:{since:performance.now(),elapsed:0}, started: Date.now(),
      ...(options.focus!==undefined && practiceItems(this.ex,settings,level).includes(options.focus) && {focus:options.focus}), skipped: 0, n: 0, ok: 0, independentN: 0, independentOk: 0, answers: [], lastItems: [],
      rts: [], levelStart: level, settings, limit: options.review ? Math.min(limit, known.length) : limit,
      mode: options.placement ? 'placement' : options.transfer ? 'transfer' : options.review ? 'review' : 'practice',
      ...(options.placement ? { placement: { level: Math.max(0, this.ex.levels.findIndex((l) => l.piece)), results: [] } } : {}),
      ...(resume ? {resumeLevel:level} : {}),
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
    const workshop = options.workshop ?? resume?.workshop;
    if (taskFor(workshop,id)) return this.shortWorkshop(workshop,!!options.example);
    if (id === 'progressions' && options.contrast) return this.harmonyWorkshop(0);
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
    const phrasing = this.q?.song && hasListeningVariation(this.take?.model ?? this.q.material?.model);
    $('#btn-literal').classList.toggle('hidden', !phrasing);
    const m = this.q?.song && this.q.material;
    $('#btn-required').classList.toggle('hidden', !m);
    $('#btn-form').classList.toggle('hidden', !m || m.playback.unfold || !hasForm(this.take?.model ?? m.model));
    $('#btn-repeat').firstChild.textContent = phrasing ? '♫ Oír con fraseo ' : m ? '♫ Oír modelo completo ' : this.pieceLevel ? (this.q?.apply && this.q.step < 2 ? '↻ Oír el motivo ' : '♫ Escuchar modelo ')
      : id === 'reading' ? '♫ Pista sonora '
      : this.ex.inputMode === 'rhythm' ? this.settings.rhythmMode === 'read' ? '↻ Repetir entrada ' : '↻ Repetir modelo '
        : id === 'progressions' ? '↻ Repetir acordes ' : this.ex.inputMode === 'sequence' ? '↻ Repetir frase '
      : this.ex.inputMode === 'chord' ? '↻ Repetir acorde ' : id === 'intervals' ? '↻ Repetir intervalo ' : '↻ Repetir nota ';
    $('#btn-reveal').firstChild.textContent = this.pieceLevel ? (this.take ? '✓ Terminar ' : '→ Seguir ') : '? No lo sé ';
  },

  logSession() {
    const s = this.session;
    if (s?.n && !s.logged) {
      store.data.sessions.push({ ex: this.ex.id, date: new Date().toISOString(), n: s.n, ok: s.ok, sec: Math.round((Date.now() - s.started) / 1000), activeSec:this.planElapsed(),
        level: s.levelStart, endLevel: this.level, independentN: s.independentN, independentOk: s.independentOk, scope: s.scopeStart, mode: s.mode });
      if (this.plan) { this.plan.n += s.n; this.plan.ok += s.ok; }
      if (store.data.sessions.length > 500) store.data.sessions.shift();
      s.logged = true;
    }
  },
  finish() {
    if (!this.active) return;
    if (this.q?.song && !this.q.recorded && this.take?.scored && this.take.startedPlaying) {
      this.rememberTask(true);
    }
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
    $('#p-acc').textContent = s.n ? `${s.n ? pct(s.ok / s.n) : '—'} ${this.pieceLevel ? 'superadas' : 'acierto'}` : '';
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
    this.setPrompt(`Sonido interrumpido · ${S().pedalControls ? 'pedal central o ' : ''}P para reintentar`);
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
    if (!this.active || !S().pauseOnFocusLoss) return;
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
    if (this.session.n + this.session.skipped >= this.limit && !this.session.extended) return this.summary();
    this.resumePhase = 'answering';
    this.endPiece();
    kb.clearMarks(); this.setFeedback('');
    const ex = this.ex; const s = this.session;
    const items = s.mode === 'review' ? this.items.filter((item) => !s.answers.some((answer) => answer.item === item))
      : s.focus!==undefined && !((s.n+s.skipped)%3) ? [s.focus] : this.items;
    if (!items.length) return this.summary();
    const ctx = { ledger:store.data.ledger, state: this.level !== this.es.level ? { ...this.es, level: this.level } : this.es, settings: this.settings, session: s, rand: Math.random, items,
      scope: this.scope, now: Date.now(),
      pick: (items) => pickItem(this.es, items, Math.random, s.lastItems, Date.now(), this.scope) };
    const q = ex.newQuestion(ctx);
    const variant = String(q.variant ?? q.tonic ?? q.anchor ?? q.root ?? q.target);
    const withContext = ex.hasContext && (this.settings.contextMode === 'always' || q.keyChanged || s.n === 0);
    const scope = this.scope;
    const keys = await materialKeys(ex.id, { ...q, variant }, scope, withContext);
    if (q.song) await previewWork;
    if (tok !== this.token || !this.active || s !== this.session) return;
    const {linkSpaced,...trace} = prepareCheck({ ledger:store.data.ledger, state:this.es, keys, item:q.item, scope, session:s.id,
      id:crypto.randomUUID(), mode:q.apply ? 'prepared' : s.mode,
      lessonAt:itemHistory(this.es,q.item,scope)?.lessonAt, reviewDue:itemHistory(this.es,q.item,scope)?.reviewDue,
      canVary:!!q.piece && ['reading','rhythm'].includes(ex.id) && q.mode === 'tempo' });
    this.q = { ...q, attempts:0, recorded:false, responseNotes:[], variant, trace, linkSpaced,
      kind:trace.kind, delayed:trace.kind === 'delayed', source:null };
    if (q.piece) { s.lastItems.push(q.item); if (s.lastItems.length > 5) s.lastItems.shift(); return this.beginPiece(tok); }
    $('#p-sequence').classList.toggle('hidden', !['sequence', 'rhythm'].includes(ex.inputMode));
    this.renderSequence();
    this.renderScore();
    s.lastItems.push(q.item); if (s.lastItems.length > 5) s.lastItems.shift();
    $('#p-context').textContent = ex.contextText(q, S().notation);
    let { events, targetAt, endAt = 0, responseAt = endAt } = ex.questionScript(q, { withContext });
    if (ex.washScript && this.settings.wash && s.n > 0) {
      const w = ex.washScript(Math.random);
      events = [...w, ...events.map((e) => ({ ...e, t: e.t + 1.0 }))]; targetAt += 1.0;
    }
    this.phase = 'playing';
    this.setPrompt(q.visualOnly && ex.id === 'rhythm' ? 'Escucha los cuatro pulsos de entrada…' : ex.visualOnly ? ex.prompt : withContext ? 'Escucha la cadencia…' : 'Escucha…');
    this.present();
    try { if (!(await this.play(events, tok, responseAt, ex.listenWhole ? null : targetAt))) return; }
    catch (e) { this.playbackFailed(tok, e); return; }
    this.ready(this.q);
    this.q.t0 = this.q.readyAt;
  },

  // A later demonstration cannot change what was observed on the first attempt.
  markHelp(reason = 'replay') {
    if (!this.q || this.q.recorded || this.session?.placement) return;
    this.q.assisted = true;
    if (this.q.trace) this.q.trace.help |= HELP[reason];
  },
  present() {
    const q = this.q;
    if (!q || q.material?.song?.unverified) return;
    expose(store.data.ledger, q.trace, q.item, this.scope);
    if (!this.session.placement) {
      const items = this.ex.id === 'progressions' ? q.degrees.map((d) => d + (q.minor ? 100 : 0)) : [q.item];
      for (const item of new Set(items)) recordExposure(this.es, item, this.scope);
    }
    store.save();
  },

  /** Replay just the target (or with the cadence). */
  repeat(withContext = false) {
    if (this.phase==='overlay' && this.lesson?.replay) return this.lesson.replay();
    if (this.q?.piece && this.active) return this.q.apply && this.q.step < 2 ? this.replayPattern() : this.listenModel();
    if (!this.active || !this.q || !['answering', 'confirm'].includes(this.phase)) return;
    const q = this.q, ex = this.ex, phase = this.phase, tok = ++this.token;
    this.markHelp();
    this.present();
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

  rememberTask(interrupted = false) {
    if (!this.session || this.session.placement) return;
    const entry = bookmark(this.ex.id,this.level,this.settings,this.q.material,interrupted);
    if (entry) store.data.continuation = entry;
  },

  record(ok, answer, errorPosition = null, timing = null, score = null, bass = null) {
    if (this.q.recorded) return;
    if (this.take?.scored && !$('#p-reader').hidden && $('#p-reader').open) this.markHelp('guide');
    this.q.recorded = true;
    this.rememberTask();
    const rt = Math.max(0, (this.q.firstResponseAt ?? performance.now()) - this.q.t0);
    const assisted = !!this.q.assisted;
    const trace = this.q.trace;
    closeCheck(store.data.ledger,trace,assisted ? 'help' : ok ? 'ok' : 'error');
    recordAnswer(this.es, { item: this.q.item, answer, ok, rtMs: ok && !this.q.piece ? rt : NaN, assisted,
      scope: this.scope, variant: this.q.variant, kind: this.q.kind, trace, source: this.q.source ?? 'unknown', level: this.level, errorPosition, timing, score, bass });
    const s = this.session; s.n++; if (ok) { s.ok++; if (!assisted && !this.q.piece) s.rts.push(rt); }
    if (!assisted) { s.independentN++; if (ok) s.independentOk++; }
    s.answers.push({ item: this.q.item, ok, answer, rt, assisted, ...(bass && {bass}), ...(score ? { score } : {}) });
    const day = (store.data.daily[todayKey()] ??= { n: 0, ok: 0 });
    day.n++; if (ok) day.ok++;
    if (day.n === 1 || day.independentN !== undefined) {
      day.independentN = (day.independentN ?? 0) + Number(!assisted);
      day.independentOk = (day.independentOk ?? 0) + Number(ok && !assisted);
    }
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
    if (!['answering','confirm'].includes(this.phase)) return;
    this.lineAttack(this.q, n, time);
  },
  lineAttack(q, n, time, lessonCheck = null) {
    const token = this.token, phase = this.phase;
    this.line.press(n, time, (group) => {
      if (this.token !== token || !this.active || this.phase !== phase || (lessonCheck ? this.lesson : this.q) !== q) return;
      if (group.ambiguous) {
        q.responseNotes = []; q.firstResponseAt = undefined;
        const message = 'No pude distinguir el orden. Toca una nota cada vez y empieza de nuevo. No se ha puntuado.';
        if (lessonCheck) $('#ov-check').textContent = message;
        else { this.setFeedback(message); this.renderSequence(); }
        return;
      }
      q.firstResponseAt ??= group.time;
      if (!lessonCheck && this.ex.inputMode !== 'sequence') { this.answer(group.note); return; }
      q.responseNotes.push(group.note);
      if (!lessonCheck) this.renderSequence();
      if (q.responseNotes.length < q.targets.length) return;
      const notes = q.responseNotes;
      q.responseNotes = [];
      if (lessonCheck) lessonCheck(notes); else this.answer(notes);
    });
  },
  onRelease(n) {
    this.line.release(n);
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
      this.record(true, r.answer, null, r.timing, null, r.bass);
      this.phase = 'resolving';
      notes.forEach((note) => kb.mark(note, 'ok', Array.isArray(n) ? ex.pitchName?.(q, note, sys) ?? noteName(note, sys, true) : ex.itemLabel(r.answer, sys)));
      const first = q.attempts === 0;
      this.setFeedback(`${first ? '✓ ' : ''}${ex.describe(q, sys)}${r.timing ? ' · patrón de ataques correcto' : ''}`, 'ok');
      this.setPrompt(first ? pick(['¡Correcto!', '¡Bien!', '¡Exacto!', '¡Eso es!']) : 'Ahora sí');
      this.flashItem(q.item, 'flash-ok');
      await this.afterCorrect();
    } else {
      this.record(false, r.answer, r.errorPosition >= 0 ? r.errorPosition : null, r.timing, null, r.bass);
      q.attempts++;
      if (!r.bass) notes.forEach((note) => kb.mark(note, 'bad', Array.isArray(n) ? ex.pitchName?.(q, note, sys) ?? noteName(note, sys, true) : ex.id === 'functional' ? '' : ex.itemLabel(r.answer, sys)));
      if (r.bass) {
        for (const [code, result] of itemResults(r)) if (!result) this.flashItem(code, 'flash-bad');
      } else this.flashItem(r.answer, 'flash-bad');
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
    this.markHelp('solution');
    // No answer was given. Save coverage without fabricating a mistake or changing an already observed first decision.
    if (!q.recorded) {
      this.session.skipped++;
      this.session.answers.push({ item:q.item, skipped:true, assisted:true });
      q.recorded = true;
      closeCheck(store.data.ledger,q.trace,'help');
    }
    this.present();
    this.clearTake();
    this.phase = 'confirm';
    kb.clearMarks(); (q.targets ?? [q.target]).forEach((n) => kb.mark(n, 'target', q.targets ? ex.pitchName?.(q, n, sys) ?? noteName(n, sys, true) : ex.itemLabel(q.item, sys)));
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
    if (this.session.mode !== 'practice' || this.plan || this.ex.manualLevels || this.session.resumeLevel !== undefined) return false;
    // A level chosen again after mastering it is deliberate review: never move the player on by itself.
    const scope = masteryScope(this.ex.id, this.settings, this.es.level);
    if (this.es.prepared?.includes(scope) || this.scope !== scope || this.q?.assisted) return false;
    const ms = masteryStatus(this.es, this.items, scope, this.ex.masteryRule?.(this.es.level));
    if (!ms.mastered) return false;
    markMastered(this.es, this.es.level, scope);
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
      const title = levelUp ? 'Preparado para el siguiente nivel en estas condiciones' : firstTime ? 'Vamos a empezar' : 'Nueva nota';
      const body = ex.introTextFor?.(it, this.settings, sys) ?? ex.introText ?? (ex.hasContext
        ? `Escucha cómo suena el grado <b>${ex.itemLabel(it, sys)}</b> en la tonalidad, y hacia dónde tiende a resolver.`
        : `Escucha la nota <b>${ex.itemLabel(it, sys)}</b> en varias octavas. Fíjate en su "color", no en lo aguda o grave que suena.`);
      const lesson = ex.lessonQuestion?.(it, this.settings);
      const lessonKey = lesson ? await materialKeys(ex.id, { ...lesson, item:it, variant:String(lesson.variant ?? lesson.tonic ??
        lesson.anchor ?? lesson.root ?? lesson.target) }, this.scope) : null;
      if (tok !== this.token || !this.active) return;
      this.lesson = lesson ? { ...lesson, responseNotes: [], responseTimes: [], readyAt: Infinity } : null;
      overlay(`<h2>${title}</h2>${levelUp ? '<p>Añadimos:</p>' : ''}<div class="big">${ex.itemLabel(it, sys)}</div>
        ${lesson ? ['reading', 'rhythm'].includes(ex.id) ? `<div class="notation">${scoreSVG(lesson, { labels: true, sys })}</div>`
          : `<p>${lesson.targets.map((n) => ex.pitchName?.(lesson, n, sys) ?? noteName(n, sys, true)).join(' · ')}</p>` : ''}
        <p>${lesson ? ex.lessonText(lesson, sys) : body}</p>
        ${lesson ? '<div id="ov-kb" class="lesson-keyboard"></div>' : ''}
        ${lesson ? '<p id="ov-check" role="status">Escucha el modelo y después prueba en el piano. No puntúa.</p>' : ''}
        <p><button class="primary" id="ov-go">Continuar <kbd>Enter</kbd></button> <button id="ov-replay">↻ Otra vez</button></p>`);
      kb.clearMarks();
      if (lesson && ex.id === 'reading') lesson.targets.forEach((n) => kb.mark(n, 'target', noteName(n, sys, true)));
      if (lesson) {
        this.openLessonKeyboard(Math.min(...lesson.targets) - 5, Math.max(...lesson.targets) + 7);
        if (ex.id !== 'rhythm') lesson.targets.forEach((n) => this.lessonKb.mark(n, 'target', ex.pitchName?.(lesson, n, sys) ?? noteName(n, sys, true)));
      }
      const playIntro = async () => {
        this.line.cancel();
        const generation = this.lessonPlay = (this.lessonPlay ?? 0) + 1;
        clearTimeout(this.rhythmTimer); this.rhythmTimer = null;
        if (this.lesson) {
          this.lessonNotes.clear();
          this.lesson.responseNotes = []; this.lesson.responseTimes = []; this.lesson.takeDeadline = null;
          this.lesson.readyAt = Infinity;
        }
        if (lessonKey) expose(store.data.ledger,{...lessonKey,session:this.session.id},it,this.scope,Date.now(),{lesson:true});
        recordExposure(this.es, it, this.scope,Date.now(),{lesson:true});
        store.save();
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

  openLessonKeyboard(low, high) {
    this.lessonKb?.releaseAll();
    this.lessonKb = new Keyboard($('#ov-kb'), { low, high,
      onPress: (n) => midi.simulate('noteon', { note: n, vel:85 }),
      onRelease: (n) => midi.simulate('noteoff', { note: n }) });
  },

  async shortWorkshop(task,example=false,returnToApply=false) {
    this.cancelPlayback(); this.closeLesson(); this.phase='overlay';
    this._overlayDone=null;
    const tok=++this.token, session=this.session, data=store.data;
    const lesson=this.lesson={readyAt:Infinity};
    const current=()=>this.active && tok===this.token && this.lesson===lesson;
    const stop=()=>{
      if (!current()) return;
      if (returnToApply && this.q?.apply) {
        this._overlayDone=null;
        this.closeLesson(); this.cancelPlayback(); sound.stop();
        $('#overlay').classList.add('hidden');
        this.phase='idle'; this.focusReport();
        return;
      }
      const ex=this.ex.id;
      this.finish(); show('home');
      const button=document.querySelector(`[data-workshop="${ex}"]`);
      if (button) { button.closest('details').open=true; button.focus(); }
    };
    try {
      const q=await makeWorkshop(task,data,this.settings,session.id,{example});
      if (!current()) return;
      openWorkshop(data,q); store.save();
      overlay(shortWorkshopView(q));
      if (returnToApply) $('#ws-stop').textContent='Volver a la pieza';
      if (!q.pair) this.openLessonKeyboard(36,84);
      const next=()=>{ if (current()) this.shortWorkshop(task,false,returnToApply); };
      const advance=this.plan && !returnToApply ? ()=>{ if (current()) this.advancePlan(); } : null;
      if (advance && !this.plan.blocks[this.plan.index+1]) $('#ws-continue').textContent='Terminar el plan';
      runWorkshop({q,root:$('#overlay-card'),lesson,data,line:this.line,current,next,stop,advance,
        onActivity:running=>activity(session.timer,running,performance.now()),
        cancel:()=>{ this.cancelPlayback(); sound.stop(); },
        save:()=>store.save(),
        play:async (events,endAt,entryAt)=>{
          let elapsed,source;
          const played=await this.play(events,tok,endAt,null,(clock,_token,playback)=>{elapsed=clock;source=playback;});
          return played ? {elapsed,entry:entryReference(source,entryAt)} : null;
        },
        onRecord:()=>{
          if (returnToApply) return;
          const entry=bookmark(this.ex.id,this.level,this.settings);
          if (entry) data.continuation={...entry,workshop:task};
        },
      });
      this._overlayDone=()=>{ if (current()) lesson.proceed(); };
    } catch (e) {
      if (!current()) return;
      stop();
      notice('#home-plan-note','No se pudo preparar el taller. '+e.message);
    }
  },

  harmonyWorkshop(round) {
    this.cancelPlayback(); this.closeLesson(); this.phase = 'overlay';
    const tok = this.token, pair = contrastPair(round, Math.random() < 0.5), sys = S().notation;
    const lesson = this.lesson = { targets:[pair.targets[1]], readyAt:Infinity, responseNotes:[] };
    const current = () => tok === this.token && this.active && this.lesson === lesson;
    overlay(workshopView(pair,sys));
    // Keep a fixed keyboard range. No highlight or moving edge should give the answer away.
    this.openLessonKeyboard(48,84);
    let playId = 0;
    return runContrast({ pair, sys, lesson, root:$('#overlay-card'), current, keyboard:this.lessonKb,
      cancel:() => { this.line.cancel(); this.cancelPlayback(); playId++; },
      play:async (events, q) => {
        const generation = playId, interrupt = this.lessonPlay;
        const keys = await materialKeys(this.ex.id,q,this.scope);
        if (!current() || generation !== playId || interrupt !== this.lessonPlay) return false;
        expose(store.data.ledger,{...keys,session:this.session.id},q.item,this.scope,Date.now(),{lesson:true});
        store.save();
        return this.play(events,tok);
      },
      next:() => { if (current()) this.harmonyWorkshop(round + 1); },
      stop:() => { if (current()) { this.finish(); show('home'); $('#btn-contrast')?.focus(); } },
    });
  },

  onLessonNote(n, time, source) {
    const q = this.lesson;
    if (!q || this.phase !== 'overlay' || time < q.readyAt) return;
    if (q.input) { q.input(n,time,source); return; }
    if (q.check) { this.lineAttack(q,n,time,q.check); return; }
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
    else this.lineAttack(q, n, time, check);
  },
  // ───────────── Pieces: multi-bar reading, rhythm phrases and the musical-application path ─────────────

  endPiece() {
    this.reader?.connect(null);
    this.stopAssessment();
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
    const block=q.song && this.plan?.blocks[this.plan.index];
    const target=block?.link ?? block?.recall;
    if (target && (target.key !== q.trace.material+':'+q.trace.contract || !c.perf[target.index])) {
      this.finish(); show('home');
      notice('#home-plan-note','Ha cambiado el pasaje. Elige otra vez el fragmento.');
      return;
    }
    if (block?.recall && !this.session.checkedLink) {
      this.session.checkedLink=true;
      if (q.linkSpaced) q.linkCheck=block.recall;
    }
    this.present();
    q.mainSpec = { compiled: c, mode: q.mode, bpm: q.bpm, wildcard: !!q.wildcard, visualOnly: !!q.visualOnly, scored: true,
      purpose: q.apply ? 'both' : 'piece', hideScore: !!q.wildcard && !q.visualOnly,
      ...(q.song ? { song: true, click: !!q.click, accomp: q.accomp ?? null, guide: q.mode === 'study' && this.settings.songGuide } : {}) };
    const time = (c.time ?? [c.barBeats, 4]).join('/');
    q.context = q.song ? ex.contextText(q) : [q.apply ? ex.contextText(q) : ex.id === 'rhythm' ? `${time} · ${c.bars} compases · ${q.visualOnly ? 'leer' : 'de oído'}${q.visualOnly && q.focus ? ' · ' + q.focus : ''}` : `${keyName(c.key)} · ${time} · ${c.bars} compases`,
      q.apply ? '' : q.mode === 'study' ? 'tempo libre' : `${q.bpm} pulsos/min`, q.delayed ? 'comprobación diferida' : ''].filter(Boolean).join(' · ');
    const link=block?.link;
    if (q.song && link && !this.session.linkOpened) {
      this.session.linkOpened=true;
      const exercise=passageExercise(c,link);
      if (!exercise) {
        this.finish(); show('home');
        notice('#home-plan-note','Ha cambiado el pasaje. Elige otra vez el fragmento.');
        return;
      }
      // A local rehearsal invalidates the cold whole-take check, even if the answer is played later.
      this.markHelp('guide');
      closeCheck(store.data.ledger,q.trace,'help');
      return this.practiceLink(exercise);
    }
    if (q.apply) return this.applyStep(0, tok);
    return this.runTake(this.makeTake(q.mainSpec), tok);
  },

  makeTake(spec) {
    const t = { ...spec, spec, played: [], statuses: {}, barMarks: {}, done: false, readyAt: Infinity };
    if (t.song) {
      const lower = SONG_TEMPOS[SONG_TEMPOS.indexOf(this.q.material.tempo)-1];
      if (lower && t.purpose !== 'bar') t.slowerBpm = t.compiled.tempo.bpm * lower/100;
      t.tieChains = tieChains(t.compiled);
      t.tieStates = new Map();
      t.observation = new TieObservation(t.tieChains);
      t.reattackedTieRefs = new Set();
      if (t.mode === 'tempo') {
        t.timing = songTiming(t.compiled, t.click || t.accomp);
        const tieNotes = pieceScript(t.compiled, t.bpm, { trackScore: true });
        t.tieTimeline = tieProgressEvents(tieNotes);
        t.tieWindows = tieNotes.flatMap((event) => (event.tieProgress?.segments ?? []).map((segment, index) => ({
          ...segment, index: segment.index ?? index, chain: segment.chain ?? event.tieProgress.chain, midi: event.notes[0],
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
    if (!hidden && !t?.done && t?.scored && (t.guide || t.labels)) this.markHelp('guide');
    box.innerHTML = hidden ? '' : this.scoreMarkup(t?.compiled ?? q.compiled, t, {
      trackBars: !!t?.timing?.followClock && !t.done, statuses: t?.statuses, barMarks: t?.barMarks,
    });
    this.reader ??= attachStudyGuide(box,() => this.markHelp('guide'),() => S().notation, take => {
      if (this.take === take && !this.demonstration) {
        this.renderPiece();
        this.reader.update(take);
      }
    });
    this.reader.connect(hidden ? null : t);
    if (q.song && t && !hidden) {
      t.eventNodes = Array.from({ length: t.compiled.perf.length }, () => []);
      for (const el of box.querySelectorAll('[data-ev]')) t.eventNodes[Number(el.dataset.ev)].push(el);
      for (const [ref, state] of t.tieStates ?? []) this.setTieClass(ref, state, t.observation.positions.get(ref));
      this.scrollToBar(t.done ? Number(Object.keys(t.barMarks)[0] ?? 0) : t.compiled.perf[t.follower?.i ?? 0]?.bar ?? 0, true);
    }
  },

  setTieClass(ref, state, position = '', origin = 'input') {
    const el = document.querySelector(`#p-score [data-note-ref="${ref}"]`);
    if (!el) return;
    el.dataset.tiePosition = position;
    el.dataset.tieOrigin = origin;
    for (const name of ['pending', 'sounding', 'complete', 'released', 'pedal', 'reattack', 'neutral']) el.classList.remove(`tie-${name}`);
    el.classList.add(`tie-${state}`);
  },
  tieState(t, ref, state) {
    if (!t?.tieStates) return;
    if (t.reattackedTieRefs.has(ref)) state = 'reattack';
    t.tieStates.set(ref, state);
    this.setTieClass(ref, state, t.observation.positions.get(ref));
  },
  updateFreeTiePosition(t, beat) {
    t.tiePositionBeat = beat;
    for (const chain of t.tieChains ?? []) {
      if (!t.observation.held.has(chain.id) && !t.observation.positions.has(chain.id)) continue;
      for (const segment of chain.segments) {
        const end = segment.beat + segment.dur;
        const position = end <= beat + 1e-9 ? 'past' : segment.beat <= beat + 1e-9 ? 'active' : 'future';
        this.tieState(t, segment.ref, t.observation.advance(segment.ref, position));
      }
    }
  },
  startFreeTie(t, attackIndex, midi, optional) {
    if (!t.tieChains?.length) return;
    const attack = optional ?? t.compiled.perf[attackIndex];
    if (!attack) return;
    t.tiePositionBeat = Math.max(attack.beat, t.tiePositionBeat ?? -Infinity);
    const refs = optional ? [...(attack.refs ?? []), ...(attack.optionalBeforeRefs ?? [])] : attack.refs;
    for (const [staffIndex, eventIndex] of refs) {
      const event = t.compiled.staves[staffIndex].events[eventIndex];
      for (const [noteIndex, note] of event.notes.entries()) {
        if (note.midi !== midi || !note.tieOut || note.tieIn) continue;
        const id = `${staffIndex}:${event.index}:${noteIndex}`;
        t.observation.start(id);
      }
    }
    this.updateFreeTiePosition(t, t.tiePositionBeat);
  },
  updateTimedTieProgress(t, elapsed) {
    if (!t.tieTimeline) return;
    t.tieCursor ??= 0;
    while (t.tieCursor < t.tieTimeline.length && t.tieTimeline[t.tieCursor].at <= elapsed + 1e-6) {
      const transition = t.tieTimeline[t.tieCursor++];
      const position = transition.state === 'complete' ? 'past' : 'active';
      this.tieState(t, transition.ref, t.observation.advance(transition.ref, position));
    }
  },
  refreshTimedTieProgress(t) {
    for (const [ref,position] of t.observation.positions) {
      if (position === 'active') this.tieState(t, ref, t.observation.state(ref));
    }
  },
  tieReattack(t, midi, time) {
    if (!t.tieChains?.length) return null;
    const follower = t.mode === 'study' ? t.follower : t.tieVisualFollower;
    const expected = follower?.current;
    if (expected?.notes.includes(midi)) return null;
    if (follower?.canOmit(midi)) return null;
    if (t.mode === 'study' || t.tieVisualFollower) {
      const beat = t.tiePositionBeat;
      if (!Number.isFinite(beat)) return null;
      for (const chain of t.tieChains) {
        if (chain.midi !== midi || !t.observation.held.has(chain.id) || chain.endBeat <= beat + 1e-9) continue;
        const segment = chain.segments.find((part) => part.beat <= beat + 1e-9 && part.beat + part.dur > beat + 1e-9);
        if (segment) return segment;
      }
      return null;
    }
    if (!t.timing?.followClock || !Number.isFinite(t.entryTime)) return null;
    const elapsed = Math.max(0, (time - t.entryTime) / 1000);
    const beat = t.timing.pace.toWritten(elapsed * t.bpm / 60);
    const { starts, independent } = tiedOnset(t, midi, beat);
    if (independent) return null;
    if (starts.length) {
      for (const chain of starts) t.observation.start(chain.id);
      this.updateTimedTieProgress(t, elapsed);
      this.refreshTimedTieProgress(t);
      return null;
    }
    const active = t.tieWindows.filter((s) => s.midi === midi && t.observation.held.has(s.chain)
      && s.start <= elapsed + 1e-6 && s.end > elapsed + 1e-6);
    return active.length === 1 ? active[0] : null;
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
    if (!t?.song || !t.tieChains?.length || t.done) return;
    t.observation.release(midi, this.damperDown);
    this.pedalTieState();
  },
  pedalTieState() {
    const t = this.take;
    if (!t?.song || t.done || !t.tieChains.length) return;
    if (!this.damperDown) t.observation.liftPedal();
    if (t.mode === 'study' || t.tieVisualFollower) this.updateFreeTiePosition(t, t.tiePositionBeat ?? -Infinity);
    if (t.timing?.followClock && Number.isFinite(t.entryTime)) {
      const elapsed = Math.max(0, (performance.now() - t.entryTime) / 1000);
      this.updateTimedTieProgress(t, elapsed);
      this.refreshTimedTieProgress(t);
    }
  },
  onDamper(down) {
    this.damperDown = !!down;
    this.pedalTieState();
  },

  scoreMarkup(compiled, take, options) {
    const width = take?.guide ? Math.max(440, Math.min(1080, $('#p-score').clientWidth || 920)) : 920;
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
    this.stopAssessment();
    const q = this.q;
    if (q.recorded) this.present();
    if (take.scored) q.source=null; // An earlier hand, bar or rehearsal uses its own input.
    clearTimeout(this.silenceTimer);
    this.silenceDeadline = null;
    this.take = take; this.reportNext = null;
    $('#practice').scrollTop = 0;
    $('#p-report').classList.add('hidden'); $('#p-choices').classList.add('hidden');
    $('#p-context').textContent = take.context ?? q.context;
    this.resumePhase = 'answering';
    this.renderPiece(); this.setControlLabels(); kb.clearMarks(); this.setFeedback('');
    if (take.guide) this.fitSongKeyboard(take.compiled.perf.flatMap((e) => e.notes));
    this.phase = 'playing';
    if (take.mode === 'tempo') {
      const expected = take.compiled.perf.reduce((n, e) => n + e.notes.length, 0);
      if (expected > CAPTURE_LIMIT) return this.finishTake('La sección requiere demasiadas pulsaciones. Elige un fragmento más corto.');
      if (take.compiled.perf.length ** 2 > ALIGNMENT_LIMIT) {
        this.setFeedback('En una sección larga, si faltan o sobran notas quizá no sea posible puntuar toda la toma. Puedes acortar la sección.');
      }
    }
    const script = pieceQuestionScript(take, { subdivide: !!take.subdivide });
    let sourceClock;
    if (script.events.length) {
      this.setPrompt(take.visualOnly ? 'Escucha la entrada y prepárate…' : 'Escucha…');
      // With a click or the other hand going on under the take, answering starts at the downbeat, not when the sound ends.
      try { if (!(await this.play(script.events, tok, script.responseAt, script.entryAt !== undefined ? script.responseAt : null,
        (_elapsed,_token,playback)=>{sourceClock=playback;}))) return; }
      catch (e) { this.playbackFailed(tok, e, 'answering'); return; }
    }
    if (tok !== this.token || !this.active || this.take !== take) return;
    take.readyAt = q.readyAt = performance.now();
    if (take.song && take.mode === 'tempo') {
      take.entryClock=entryReference(sourceClock,script.entryAt);
      // A software fallback can follow the score yet must not diagnose the player's phase.
      take.entryTime=take.entryClock?.at ?? take.readyAt+(script.entryAt-script.responseAt)*1000;
      if (!take.timing.manualFinish) {
        const delay = Math.max(0,take.entryTime-take.readyAt+(take.timing.endBeat+1.5)*60000/take.bpm);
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
    if (!this.take.guide) {
      this.setFeedback(attack.freeEnding.needed === 1 ? 'Cierre libre · elige una de las notas indicadas' : 'Cierre libre · toca el acorde en cualquier disposición');
      return;
    }
    const notes = expectedNames(this.take.compiled, attack, S().notation).join('-');
    this.setFeedback(attack.freeEnding.needed === 1 ? `Cierre libre: elige una nota de ${notes}` : `Cierre libre: toca ${notes} en cualquier disposición`);
  },

  showSongKeys(wrong) {
    const t = this.take, f = t?.follower, attack = f?.current;
    if (!t?.guide || this.phase !== 'answering') return;
    this.reader?.update(t);
    if (t.scored && attack) this.markHelp('guide');
    kb.clearMarks();
    if (attack && !attack.freeEnding) {
      const names = new Map();
      for (const [staff, index] of attack.refs) for (const note of t.compiled.staves[staff].events[index].notes) {
        if (!note.tieIn && attack.notes.includes(note.midi)) names.set(note.midi, spelled(note, S().notation));
      }
      for (const [midi, name] of names) if (!f.got.has(midi)) kb.mark(midi, 'target', name);
    }
    if (wrong !== undefined) kb.mark(wrong, 'bad');
  },

  feedTake(n, time) {
    const t = this.take, sys = S().notation;
    if (t.done) return;
    t.startedPlaying = true;
    if (t.mode !== 'study') {
      if (t.played.length >= CAPTURE_LIMIT) return this.finishTake('Se alcanzó el límite de pulsaciones. Prueba un fragmento más corto.');
      t.played.push({ t: time, midi: n });
      const reattack = this.tieReattack(t, n, time);
      if (reattack) this.markTieReattack(t, reattack);
      else if (t.tieHint) { this.setFeedback(''); t.tieHint = false; }
      if (t.tieVisualFollower && !reattack) {
        const progress = t.tieVisualFollower.press(n);
        if (progress.type === 'advance' || progress.type === 'done' || progress.type === 'partial') this.startFreeTie(t, progress.i, n, progress.optional);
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
    if (!r.ornament && ['partial', 'advance', 'done'].includes(r.type)) this.startFreeTie(t, r.i, n, r.optional);
    kb.clearMarks();
    if (r.type === 'wrong') {
      if (!t.guide) this.markAttack(t, r.i, 'wrong');
      kb.mark(n, 'wrong');
      // The aid fades in only when needed: the written name appears after a second miss on the same attack.
      if (r.errors >= 2) {
        if (t.scored) this.markHelp('hint');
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

  stopAssessment() {
    this.assessment?.abort();
    this.assessment = null;
    $('#btn-cancel-assessment').classList.add('hidden');
    for (const id of ['repeat','reveal','literal','pause','form','required']) $('#btn-' + id).disabled = false;
  },

  unscoredTake(t, reason) {
    closeCheck(store.data.ledger,this.q?.trace,'interrupted');
    this.markHelp('interruption');
    store.save();
    this.phase = this.resumePhase = 'idle';
    this.stopAssessment();
    this.setFeedback('');
    this.showReport({ advisory:true, ok:false, scores:[], shown:[], tempo:'Sin calificación. Tu progreso no cambia.',
      action:reason, focusBar:null }, t);
    $('#p-report h3').textContent = 'Toma sin calificar';
  },

  async finishTake(technicalIssue) {
    const t = this.take, q = this.q, sys = S().notation;
    if (!t || t.done || !this.active) return;
    clearTimeout(this.silenceTimer); clearInterval(this.followTimer);
    this.silenceDeadline = null;
    t.done = true;
    const token = ++this.token;
    kb.clearMarks(); this.setFeedback('');
    let measured;
    if (sound.current === sound.direct && sound.direct.nativeMidi) {
      this.phase = 'assessing';
      const status = await sound.direct.refresh();
      if (!this.active || this.take !== t || token !== this.token) return;
      if (!status.info?.active) t.inputLost = 'No se pudo confirmar la continuidad de la salida.';
    }
    if (t.inputLost) {
      this.cancelPlayback();
      sound.stop(false);
      return this.unscoredTake(t, t.inputLost);
    }
    if (t.mode !== 'study') {
      this.phase = 'assessing';
      const job = this.assessment = new AbortController();
      const alive = () => this.active && token === this.token && this.take === t && this.assessment === job && !job.signal.aborted;
      this.setPrompt('Revisando la toma…');
      for (const id of ['repeat','reveal','literal','pause','form','required']) $('#btn-' + id).disabled = true;
      $('#btn-cancel-assessment').classList.remove('hidden');
      try {
        this.cancelPlayback();
        if (t.accomp || t.click) await sound.stop(false);
        if (!alive()) return;
        if (technicalIssue) return this.unscoredTake(t, technicalIssue);
        measured = await assessAsync(assessmentSnapshot(t), { signal:job.signal, token });
      } catch (e) {
        if (alive()) this.unscoredTake(t, e.message);
        return;
      }
      if (!alive()) return;
      this.stopAssessment();
      if (t.inputLost) return this.unscoredTake(t, t.inputLost);
    }
    this.phase = this.resumePhase = 'idle';
    const limited=observationLimit(t,q.source) || (t.scored && q.closedUnscored ? 'Esto es un ensayo. Inicia una toma nueva para evaluar la interpretación.' : '');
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
      const r = measured;
      const fb = pieceFeedback(r, t, sys);
      t.statuses = statusMap(r);
      if (fb.advisory) for (const e of r.events) if (t.statuses[e.i] === 'timing') delete t.statuses[e.i];
      if (fb.focusBar !== null && !r.pass) t.barMarks = { [fb.focusBar]: 'focus' };
      ok = r.pass;
      rep = { ok, ...fb };
      if (t.song && !limited && !this.session.placement) {
        const observation = observePassage(store.data,q,t,r);
        if (q.linkCheck && t.scored && !q.recorded && !rep.advisory) {
          const outcome = linkOutcome(store.data,q);
          const arrival = t.compiled.perf[q.linkCheck.index];
          const message = {
            clear:'La entrada salió sin incidencias al volver otro día, sin ensayo previo.',
            error:'La entrada volvió a costar. Prueba primero el apoyo anterior y después la llegada.',
            help:'Has usado ayuda. Queda por comprobar esta entrada otro día.',
            unknown:'Esta vez no hubo información suficiente para comprobar la entrada.',
          }[outcome];
          if (message) rep.featureDetails.push(`Enlace en ${attackLocation(t.compiled,arrival.bar,arrival.inBar)} · ${message}`);
        }
        if (observation?.incomplete) {
          rep.featureDetails.push('Hay demasiadas incidencias para comparar los enlaces de esta toma.');
        } else if (observation) {
          const drill = passageExercise(t.compiled,observation);
          if (drill) {
            rep.passage = {...drill,recurring:observation.recurring};
            const {arrival:e} = drill;
            const label = attackLocation(t.compiled,e.bar,e.inBar);
            if (observation.recurring) {
              const reason = {pitch:'cambio de notas',miss:'omisión',pause:'pausa',time:'desajuste de ritmo'}[observation.code];
              rep.featureDetails.push(`Entrada en ${label} · ${reason} en ${observation.count} de ${observation.opportunities} intentos comparables, en ${observation.sessions} sesiones.`);
            }
          }
        }
      }
      score = { mode: this.session.placement ? 'placement' : 'tempo', pitch: r.pitchScore, rhythm: r.rhythmScore, continuity: r.continuity,
        measurement:1, requestedBpm:t.bpm, playedBpm:r.bpmPlayed, tempoRatio:r.tempoRatio,
        tempo: r.tempoRatio, bpm: t.bpm, pass: r.pass, delayed: !!q.delayed, stops: r.stops, extras: r.extras.length, missed: r.missed,
        attacks: t.compiled.perf.length, worstBar: r.worstBar };
      if (this.ex.id === 'rhythm' && t.wildcard && !rep.advisory && !this.session.placement) {
        const skill = rhythmEvidence(t.compiled, r, t.purpose === 'bar' ? undefined : q.item);
        score.features = skill.summary;
        rep.featureDetails = skill.details;
        if (skill.first) {
          rep.skillIssue = true;
          rep.kind = 'bar';
          rep.focusBar = skill.first.bar;
          rep.action = skill.action;
          t.barMarks = { [rep.focusBar]: 'focus' };
        }
      }
    }
    this.renderPiece();
    if (limited) {
      // The report remains useful. No item error, record, level, placement or unassisted check.
      if (!q.recorded && !q.closedUnscored) {
        closeCheck(store.data.ledger,q.trace,'interrupted');
        q.closedUnscored=true;
        if (!this.session.placement) {
          this.session.skipped++;
          if (this.session.mode==='review') this.session.answers.push({item:q.item,skipped:true});
        }
        this.rememberTask();
        store.save();
      }
      rep.advisory=true;
      rep.unscored=true;
      rep.action=limited;
      rep.tempo='Ensayo sin calificar · '+rep.tempo;
      if (t.interrupted) rep.scores=rep.scores.filter(s=>s.label!=='Continuidad');
      if (!t.startedPlaying && !t.played.length) {
        rep.scores=[];rep.shown=[];rep.problems=[];rep.more=0;rep.focusBar=null;
        rep.featureDetails=[];rep.kind=null;
        rep.tempo='Ensayo sin calificar.';
      }
      this.showReport(rep,t);
      return;
    }
    if (t.scored && this.session.placement) {
      closeCheck(store.data.ledger,q.trace,'placement');
      return this.placementStep(ok, rep);
    }
    if (t.scored && q.recorded) {
      rep.rehearsal=true;
      rep.tempo='Ensayo sin nuevo registro · '+rep.tempo;
    } else if (t.scored && q.material?.song?.unverified) {
      rep.unscored=true;
      rep.tempo += ' · Práctica sin registrar. Revisa el índice de arreglos.';
    } else if (t.scored && !rep.advisory && !q.closedUnscored) {
      score.evidence = 1;
      if (q.song && t.mode === 'tempo') Object.assign(score, { click: !!t.click, accomp: !!t.accomp });
      this.record(ok, q.item, null, null, score);
    }
    if (t.purpose === 'bridge') {
      rep.action = ok ? 'Vuelve al pasaje original y comprueba el enlace dentro de la frase.'
        : 'Repite el enlace con su apoyo anterior. Después prueba la llegada en el pasaje original.';
      rep.tempo = 'Ensayo sin registrar · ' + rep.tempo;
    }
    this.showReport(rep, t);
  },

  /** The correction panel: separate scores, located problems, one concrete next step, and the actions to take it. */
  showReport(rep, t) {
    const q = this.q, el = $('#p-report'), esc = escapeHtml;
    const v = (x) => (x === null || x === undefined ? '–' : `${Math.round(x * 100)} %`);
    const buttons = this.reportButtons(rep,t).sort((a,b) => Number(!!b.primary) - Number(!!a.primary));
    const primary = buttons[0];
    const advice = primary?.advice ?? rep.action;
    const passedTitle = primary?.repair ? `✓ Superada · revisa ${primary.repair}` : '✓ Superada';
    const title = rep.unscored ? 'Ensayo sin calificar' : rep.rehearsal ? 'Ensayo · se conserva la primera toma'
      : rep.advisory ? 'Revisión de la toma' : !t.scored ? (t.purpose === 'bridge' ? 'Ensayo del enlace' : t.purpose === 'bar' ? `Compás ${barLabel(t.compiled, 0)}` : APPLY_STEPS[q.step]?.label ?? 'Práctica')
      : rep.ok ? (rep.skillIssue ? '✓ Frase seguida · revisa el detalle' : passedTitle) : 'Todavía no';
    const details = rep.scores.length || rep.shown.length;
    el.innerHTML = `<h3 tabindex="-1">${esc(title)}${t.scored && q.apply ? ' · interpretación preparada' : ''}${t.scored && !rep.rehearsal && !rep.unscored && q.assisted ? ' <span class="muted small">· con ayuda</span>' : ''}</h3>
      ${advice ? `<p class="next-action" id="next-action">${esc(advice)}</p>` : ''}
      <div class="report-actions">${buttons.map((b, i) => `<button type="button" data-i="${i}"${b.primary ? ' class="primary"' : ''}>${esc(b.label)}${b.primary ? ' <kbd>Enter</kbd>' : ''}</button>`).join('')}</div>
      <p class="small muted">${esc(rep.tempo)}</p>
      ${(rep.featureDetails ?? []).map((s) => `<p class="small">${esc(s)}</p>`).join('')}
      ${details ? `<details class="report-detail"${innerWidth >= 800 && innerHeight >= 640 ? ' open' : ''}>
        <summary>Medidas y observaciones</summary>
        <div class="report-kpis">${rep.scores.map((s) => `<div class="kpi"><b>${v(s.value)}</b><span>${esc(s.label)}</span></div>`).join('')}</div>
        ${rep.shown.length ? `<ul class="problems">${rep.shown.map((p) => `<li>${esc(p.text)}</li>`).join('')}${rep.more ? `<li class="muted">y ${rep.more} más</li>` : ''}</ul>` : ''}
      </details>` : ''}`;
    el.classList.remove('hidden');
    el.querySelectorAll('button').forEach((b) => { b.onclick = () => { if (this.phase === 'idle') buttons[+b.dataset.i].fn(); }; });
    interpretationControls(el,q,t,store.data,()=>store.save(),()=>{
      if (this.phase==='idle' && this.q===q) this.shortWorkshop('moveRhythm',true,true);
    });
    this.reportNext = buttons.find((b) => b.primary)?.fn ?? null;
    this.setPrompt('');
    this.setControlLabels();
    // Placement and Application may replace the heading or actions synchronously.
    queueMicrotask(() => this.focusReport(el));
  },

  focusReport(el = $('#p-report')) {
    if (!this.active || this.phase !== 'idle' || !el.getClientRects().length) return;
    const heading = el.querySelector('h3'), primary = el.querySelector('button.primary');
    if (!heading || !primary) return;
    primary.id ||= 'report-primary';
    primary.setAttribute('aria-keyshortcuts','Enter');
    heading.setAttribute('aria-describedby', (el.querySelector('#next-action') ? 'next-action ' : '') + primary.id);
    // Focusing a button would let Space accidentally advance instead of replaying the model.
    heading.focus({preventScroll:true});
    const screen = $('#practice'), frame = screen.getBoundingClientRect(), start = heading.getBoundingClientRect();
    const bottom = primary.getBoundingClientRect().bottom + 12;
    if (bottom > frame.bottom || start.top < frame.top + 10) {
      screen.scrollTop += Math.min(start.top - frame.top - 10, bottom - frame.bottom);
    }
    if (primary.getBoundingClientRect().bottom > frame.bottom) {
      primary.focus({preventScroll:true});
      primary.scrollIntoView({block:'nearest'});
    }
  },

  reportButtons(rep, t) {
    const q = this.q, bar = rep.focusBar;
    if (rep.unscored && this.session.placement) return [
      {label:'Otra pieza de este nivel',primary:true,fn:()=>this.next()},
      {label:'Salir de la prueba',fn:()=>{this.finish(); show('home');}},
    ];
    const ending=this.plan && this.session.n + this.session.skipped>=this.limit;
    const next = { label: ending?'Terminar el bloque':'Siguiente pieza', fn: () => this.pieceNext() };
    const again = { label: 'Repetir', fn: () => this.runTake(this.retake(t)) };
    const listen = { label: '♫ Escuchar', fn: () => this.listenModel() };
    const freeBar = q.song && t.mode === 'tempo' && bar != null && freeSongBar(rep,bar);
    const practise = bar !== null && bar !== undefined && (t.compiled.bars > 1 || freeBar)
      && barExtract(t.compiled, bar, bar, { restartTies: !!t.song }).perf.length
      ? { label: barNo(t.compiled, bar) === 0 ? 'Practicar anacrusa' : `Practicar compás ${barLabel(t.compiled, bar)}`, fn: () => this.practiceBar(bar,freeBar),
          ...(freeBar && !rep.advisory && !rep.unscored && {advice:`Repasa las notas del compás ${barLabel(t.compiled,bar)} a tu ritmo. Después vuelve al pasaje entero.`}) } : null;
    const ready = rep.ok && !rep.skillIssue;
    let list;
    if (t.purpose === 'bridge') {
      list = [
        {label:'Repetir enlace',fn:again.fn,primary:!ready},
        {label:'Volver al pasaje original',fn:() => this.returnToSong(),primary:ready},listen,
      ];
    } else if (t.purpose === 'bar' || t.purpose === 'slow') {
      list = [{ label: 'Otra vez', fn: () => this.runTake(this.retake(t)), primary: !ready },
        { label: q.song ? 'Volver a la canción' : 'Volver a la pieza', fn: () => q.song ? this.returnToSong() : this.runTake(this.makeTake(q.mainSpec)), primary: ready }, listen,
        ...(q.song ? [] : [next])];
    } else if (q.song) list = this.songButtons(rep, t, { practise, again, listen });
    else if (t.purpose === 'right' || t.purpose === 'left') {
      list = [{ label: 'Repetir esta mano', fn: () => this.runTake(this.retake(t)) },
        { label: t.purpose === 'right' ? 'Mano izquierda' : 'Las dos manos', fn: () => this.applyStep(q.step + 1), primary: true },
        ...(t.purpose==='right' ? [{label:'Pasar al conjunto',fn:()=>this.applyStep(4)}] : [])];
    } else {
      list = [...(practise ? [{ ...practise, primary: !ready }] : []), listen, again,
        ...(t.purpose === 'both' && !rep.ok ? [{ label: 'Manos separadas', fn: () => this.applyStep(2) }] : []),
        { ...next, label: ending ? next.label : q.apply ? 'Siguiente pieza' : 'Siguiente', primary: !practise || ready }];
    }
    if (q.song && this.plan && t.purpose==='bridge' && this.plan.blocks[this.plan.index].link) {
      // Returning to context is part of the task. The option to leave the block stays accessible.
      list.push(this.planSongButton());
    }
    if (!q.song && rep.kind === 'slower' && lowerTempo(t.bpm)) {
      const bpm = lowerTempo(t.bpm);
      for (const b of list) b.primary = false;
      list.unshift({ label: `Ensayar a ${tempoText(t.compiled,bpm)}`, primary: true,
        fn: () => this.runTake(this.makeTake({ ...t.spec, bpm, scored: false, purpose:'slow',
          context: `Ensayo · ${tempoText(t.compiled,bpm)} · no puntúa` })) });
    }
    return list;
  },

  async pieceNext() {
    if (await this.checkLevelUp()) return;
    this.next();
  },

  planSongButton() {
    const ending=!remainingPlan(this.plan,this.planElapsed()).length;
    return {label:ending?'Terminar el plan':'Continuar el plan',fn:()=>this.advancePlan()};
  },

  songButtons(rep, t, { practise, again, listen }) {
    const m = this.q.material;
    const change = (patch) => {
      if (this.session.resumeLevel === undefined) { Object.assign(S(),patch); store.save(true); }
      Object.assign(this.session.settings,patch);
      this.next();
    };
    const tempoIdx = SONG_TEMPOS.indexOf(m.tempo);
    const slower = m.mode === 'tempo' && tempoIdx > 0 ? { label: `Más despacio (${SONG_TEMPOS[tempoIdx - 1]} %)`, fn: () => change({ songTempo: SONG_TEMPOS[tempoIdx - 1] }) } : null;
    const faster = m.mode === 'tempo' && m.tempo < 100 ? { label: `Subir tempo (${SONG_TEMPOS[tempoIdx + 1]} %)`, fn: () => change({ songTempo: SONG_TEMPOS[tempoIdx + 1] }) } : null;
    const secIdx = m.sections.indexOf(m.section);
    const nextSection = m.section.id !== 'all' ? m.sections[secIdx + 1] ?? m.sections[0] : null;
    const toSection = nextSection ? { label: nextSection.id === 'all' ? 'Toda la canción' : `Siguiente: ${nextSection.name}`, fn: () => change({ songSection: nextSection.id }) } : null;
    const withRhythm = m.mode === 'study' && rep.ok ? { label: 'Probar con ritmo', fn: () => change({ songMode: 'tempo' }) } : null;
    const home = { label: 'Elegir otra canción', fn: () => { this.finish(); show('home'); $('#card-songs')?.scrollIntoView({ block: 'center' }); } };
    const repeat = { ...again, label: 'Repetir', fn: () => this.next() };
    const drill = rep.passage;
    const link = drill ? {
      label:`Ensayar enlace · compás ${barLabel(t.compiled,drill.arrival.bar)}`,
      advice:`${drill.drill} Después vuelve al pasaje entero.`,
      fn: () => this.practiceLink(drill),
    } : null;
    return songActions(rep, {
      repeat:this.plan ? again : repeat,listen,home,slower,faster,section:toSection,timed:withRhythm,
      bar:practise,link,plan:this.plan ? this.planSongButton() : null,
    });
  },

  returnToSong() {
    // The local loop is never a second grade. Returning starts a distinct whole-context observation.
    if (!this.q.recorded && !this.session.linkOpened) return this.runTake(this.makeTake(this.q.mainSpec));
    // After an assigned link, make a distinct immediate observation of the original passage.
    // The full take starts now, not at the moment the drill was offered.
    this.session.limit = Math.max(this.limit,this.session.n + this.session.skipped + 1);
    return this.next();
  },

  practiceLink({from,to,arrival,rhythm,drill}) {
    const main = this.q.mainSpec;
    const compiled = barExtract(main.compiled,from,to,{restartTies:true});
    const bpm = compiled.tempo.bpm * Math.max(50,this.q.material.tempo-10)/100;
    const label = attackLocation(main.compiled,arrival.bar,arrival.inBar);
    const prompt = rhythm ? 'Una tecla por ataque · sigue el clic y pulsa Enter al terminar' : drill;
    return this.runTake(this.makeTake({...main, compiled, model:compiled, mode:rhythm ? 'tempo':'study',
      click:rhythm, bpm, wildcard:rhythm, scored:false, guide:false, purpose:'bridge', accomp:null, subdivide:rhythm,
      hideScore:false, visualOnly:true, context:`Ensayo del enlace · ${label} · ${rhythm ? tempoText(compiled,bpm) : 'a tu ritmo'} · sin registrar`,
      prompt}));
  },

  practiceBar(bar,free = false) {
    const main = this.take?.spec ?? this.q.mainSpec, src = this.q.mainSpec.compiled;
    const cut = (piece) => barExtract(piece, bar, bar, { restartTies: !!main.song });
    const compiled = cut(src);
    if (!compiled.perf.length) return;
    const localBpm = src.tempo ? main.bpm * compiled.tempo.bpm / src.tempo.bpm : main.bpm;
    const lower = main.song ? SONG_TEMPOS[SONG_TEMPOS.indexOf(this.q.material.tempo)-1] : null;
    const mode = free ? 'study' : main.mode;
    const bpm = mode === 'study' ? localBpm : main.song ? (lower ? compiled.tempo.bpm * lower/100 : localBpm)
      : lowerTempo(localBpm) ?? localBpm;
    this.runTake(this.makeTake({ ...main, compiled, mode, bpm, scored: false, purpose: 'bar', subdivide: true, hideScore: false,
      ...(main.song ? { accomp: !free && main.accomp ? cut(main.accomp) : null, model: cut(this.q.material.model) } : {}),
      ...(free ? {click:false,guide:false} : {}),
      context: `Compás ${barLabel(src, bar)} · ${mode === 'study' ? 'tempo libre' : `${tempoText(compiled,bpm)}${bpm < localBpm ? ', más despacio' : ''}`} · no puntúa`,
      prompt: mode === 'study' ? 'Mira el compás entero antes de tocar' : 'Cuenta la subdivisión en voz alta y toca el compás' }));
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
        this.setTieClass(transition.ref, transition.state, transition.state === 'complete' ? 'past' : 'active', 'model');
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
  async listenModel(literal = false, { requiredOnly = false, followForm = false } = {}) {
    const q = this.q; if (!this.active || !q?.mainSpec || !['answering', 'idle'].includes(this.phase)) return;
    const src = this.take ?? this.makeTake(q.mainSpec), fromIdle = this.phase === 'idle';
    if (src.scored) this.markHelp('model');
    this.present();
    const tok = ++this.token;
    clearTimeout(this.silenceTimer);
    this.phase = 'playing';
    if (src.hideScore) { $('#p-score').classList.remove('hidden'); $('#p-score').innerHTML = pieceSVG(src.compiled, { width: 920, maxBars: 4, sys: S().notation }); }
    const songModel = q.song && (requiredOnly ? src.compiled : src.model ?? q.material.model);
    const route = q.song && (q.material.playback.unfold || followForm ? 'con repeticiones' : 'una pasada por compás');
    this.setPrompt(requiredOnly ? `Solo lo que se pide · ${songPracticeLabel(q.material.song,q.material.hand)} · ${route}`
      : followForm ? 'Modelo con repeticiones y saltos…'
      : literal ? 'Escucha el tempo escrito…' : hasListeningVariation(songModel) ? 'Escucha un ejemplo de fraseo…' : 'Escucha el modelo…');
    try {
      const script = pieceQuestionScript({ ...src, mode: 'tempo', ...(songModel ? { compiled: songModel, accomp: null } : {}) },
        { model: true, literal, requiredOnly, followForm, subdivide: !!src.subdivide });
      if (!script.events.length) throw new Error('Esta partitura no contiene notas reproducibles');
      const show = script.demonstration ? (elapsed, playbackToken) => this.demonstrate(songModel, script.demonstration, elapsed, src, playbackToken) : undefined;
      if (!(await this.play(script.events, tok, script.endAt, null, show))) return;
    }
    catch (e) { this.playbackFailed(tok, e, fromIdle ? 'idle' : 'answering'); return; }
    finally { if (tok === this.token) this.stopDemonstration(); }
    if (fromIdle) { this.phase = 'idle'; this.setPrompt(''); this.focusReport(); return; }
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
    $('#practice').scrollTop = 0;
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
        `<button type="button" class="choice" data-position="${i}" aria-label="Opción ${i + 1}"><span class="choice-n">${i + 1}</span><span class="notation">${pieceSVG(m.options[k].compiled, { width: 360, maxBars: 1, sys })}</span></button>`).join('')}</div>`;
      ch.classList.remove('hidden');
      ch.querySelectorAll('.choice').forEach((b,i) => { b.onclick = () => this.applyChoice(m.options[q.order[i]],b); });
      ch.querySelector('.choice')?.focus();
      this.phase = 'choosing'; this.resumePhase = 'choosing';
      this.setPrompt('Elige con el ratón, o con Tab y Enter · ↻ para oírlo otra vez');
      return;
    }
    const hand = step === 2 ? m.right : step === 3 ? m.left : null;
    if (hand) return this.runTake(this.makeTake({ compiled: hand, mode: 'study', bpm: Math.round(m.p.bpm * 0.75), wildcard: false, visualOnly: true,
      scored: false, purpose: step === 2 ? 'right' : 'left', context, prompt: `${step === 2 ? 'Mano derecha' : 'Mano izquierda'} a tu ritmo: el cursor espera cada nota` }), tok);
    return this.runTake(this.makeTake({ ...q.mainSpec, context, prompt:interpretationPrompt(q.goal) }), tok);
  },

  applyChoice(option, button) {
    if (this.phase !== 'choosing') return;
    if (option === this.q.material.target) return this.applyStep(2);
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
    const path=comparablePath(this.es,ex.id,this.settings);
    const { level: reco, passed } = placementRecommendation(path, ex.levels.length, first, pl.results);
    this.es.placement = { level:reco, at:Date.now(), basis:placementBasis(ex.id,this.settings), passed,
      results: pl.results.map((r) => ({ level:r.level, pass:!!r.ok, value:r.scores[0]?.value ?? null })) };
    store.save(true);
    this.phase = 'overlay';
    overlay(`<h2>Prueba de nivel terminada</h2>
      <p>${passed.length ? `Lectura limpia en ${passed.map((l) => `nivel ${l + 1}`).join(', ')}.` : reco < first ? 'La primera pieza todavía no sale limpia: conviene seguir la progresión desde donde la dejaste.' : ex.id==='rhythm' ? 'Prueba a bajar el tempo y cuenta las subdivisiones antes de volver a intentarlo.' : 'Ensaya la primera pieza a tempo libre antes de subir.'}</p>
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
    const song = ex.id === 'songs';
    const keys = await materialKeys(ex.id,{piece:true,compiled:intro.compiled,wildcard:ex.id === 'rhythm',
      ...(song && {song:true,material:songMaterial(currentSong(this.settings),this.settings)})},this.scope);
    if (tok !== this.token || !this.active) return;
    const present = () => {
      expose(store.data.ledger,{...keys,session:this.session.id},this.items[0],this.scope,Date.now(),{lesson:true});
      store.save();
    };
    present();
    this.phase = 'overlay';
    overlay(`<h2>${levelUp ? 'Preparado para el siguiente nivel en estas condiciones' : 'Antes de empezar'}</h2>
      <p><b>Nivel ${level + 1} · ${escapeHtml(ex.levelLabel(level, sys))}</b></p>
      <p>${intro.text}</p>
      <div class="notation piece-example">${pieceSVG(intro.compiled, { width: 920, maxBars: 4, labels: ex.id === 'reading', sys })}</div>
      <p><button class="primary" id="ov-go">Empezar <kbd>Enter</kbd></button> <button id="ov-replay">♫ Escuchar el ejemplo</button></p>`);
    const bpm = intro.bpm ?? (ex.id === 'rhythm' ? this.settings.rhythmBpm : ex.id === 'reading' ? this.settings.readingBpm : 66);
    $('#ov-replay').onclick = async () => {
      present();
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
    activity(this.session.timer,false,performance.now());
    this.cancelPlayback(); this.logSession(); store.save(true); sound.stop();
    this.phase = 'idle';
    const s = this.session; const sys = S().notation; const ex = this.ex;
    const per = {};
    for (const a of s.answers) if (!a.skipped) {
      for (const [code, result] of itemResults(a)) {
        const p = (per[code] ??= { n: 0, ok: 0 });
        p.n++; p.ok += result;
      }
    }
    const worst = Object.entries(per).filter(([, p]) => p.ok < p.n).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).slice(0, 3);
    const mt = median(s.rts);
    const canAdvance = this.plan && s.mode === 'practice' && this.es.level < ex.levels.length - 1
      && masteryStatus(this.es, this.items, masteryScope(ex.id, this.settings, this.es.level), ex.masteryRule?.(this.es.level)).mastered;
    const scored = s.answers.filter((a) => a.score);
    const avg = (k) => { const xs = scored.map((a) => a.score[k]).filter(Number.isFinite); return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null; };
    const pieceKpis = scored.length ? ['pitch', 'rhythm', 'continuity', 'firstTry'].map((k) => [k, avg(k)]).filter(([, x]) => x !== null)
      .map(([k, x]) => `<div class="kpi"><b>${pct(x)}</b><span>${{ pitch: 'alturas', rhythm: 'ritmo', continuity: 'continuidad', firstTry: 'a la primera' }[k]}</span></div>`).join('') : '';
    const plan = this.plan, nextBlock = plan && remainingPlan(plan,this.planElapsed())[0];
    const heading = plan ? nextBlock ? 'Bloque completado' : 'Práctica completada' : 'Sesión completada';
    overlay(`<h2>${heading}</h2>
      <div class="kpis"><div class="kpi"><b>${s.n}</b><span>${scored.length ? 'piezas' : 'preguntas'}</span></div><div class="kpi"><b>${s.n ? pct(s.ok / s.n) : '—'}</b><span>${scored.length ? 'superadas' : 'acierto'}</span></div>${scored.length ? pieceKpis : ex.id === 'rhythm' ? '' : `<div class="kpi"><b>${Number.isFinite(mt) ? (mt / 1000).toFixed(1) + ' s' : '–'}</b><span>mediana de respuesta</span></div>`}</div>
      ${this.level > s.levelStart ? `<p>Has subido ${this.level - s.levelStart} nivel(es). 🎉</p>` : ''}
      ${worst.length ? `<p class="muted">${ex.id === 'progressions' ? 'Repasa el bajo de' : 'A repasar'} ${worst.map(([it]) => `<b>${ex.itemLabel(+it, sys)}</b>`).join(', ')}</p>` : s.ok < s.n || !s.n ? '' : '<p class="muted">Todas las respuestas registradas fueron correctas.</p>'}
      <p class="small muted">${s.skipped ? `${s.skipped} sin calificación · ` : ''}${s.independentN} respuestas sin ayuda${s.independentN ? ` · ${pct(s.independentOk / s.independentN)}` : ''}. ${practiceAdvice(this.es, this.scope)}</p>
      ${canAdvance ? '<p class="small">Ya cumples el criterio de preparación. Practica este ejercicio por separado para subir de nivel.</p>' : ''}
      ${plan && !nextBlock ? `<p>${plan.n} respuestas de ejercicio en ${plan.index+1} bloques, aparte de los talleres. El porcentaje inmediato no demuestra retención.</p>` : ''}
      <p><button class="primary" id="ov-more">${nextBlock ? `Siguiente: ${escapeHtml(nextBlock.title)}` : plan ? 'Volver al inicio' : `Otras ${this.limit}`} <kbd>Enter</kbd></button> <button id="ov-end">Terminar</button></p>`);
    this.phase = 'overlay';
    const more = () => {
      if (!this.active || this.phase !== 'overlay') return;
      this._overlayDone = null;
      if (plan) return this.advancePlan();
      s.timer={since:performance.now(),elapsed:0};
      s.logged = false; s.skipped = 0; s.id = crypto.randomUUID(); s.n = 0; s.ok = 0; s.independentN = 0; s.independentOk = 0; s.answers = []; s.rts = [];
      s.started = Date.now(); s.levelStart = this.es.level; s.scopeStart = this.scope; $('#overlay').classList.add('hidden'); this.renderHead(); this.next();
    };
    this._overlayDone = more;
    $('#ov-more').onclick = more;
    $('#ov-end').onclick = () => { this.finish(); show('home'); };
  },
  pause(reason = '') {
    if (this.phase === 'assessing') return;
    if (!this.active || !this.q || this.phase === 'overlay') return;
    if (this.phase === 'paused') return reason ? undefined : this.resumeQuestion();
    this.resumePhase = this.phase === 'playing' ? this.resumePhase : this.phase;
    this.pausedPhase = this.phase;
    this.pausedPrompt = $('#p-prompt').textContent;
    if (this.take?.played?.length) this.take.interrupted = true;
    if (this.take) this.take.entryClock=null;
    this.pausedAt = performance.now();
    activity(this.session.timer,false,this.pausedAt);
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
    this.phase = 'paused'; clearTimeout(this.chordTimer); clearTimeout(this.pedalTimer); this.pedalLong = true; this.chordNotes?.clear();
    if (this.take?.guide) kb.clearMarks();
    this.chordLocked = false;
    this.setPrompt(`${reason ? reason + ' ' : ''}En pausa · ${S().pedalControls ? 'pedal central o ' : ''}P para continuar`);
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
        this.refreshTimedTieProgress(t);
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
      this.markHelp('interruption');
      this.present();
    }
    if (paused?.mode === 'suspended' && paused.clock === 'frame' && paused.engine === playback.engine) {
      const resumed = await sound.resumePlayback(paused);
      if (generation !== playback.pauseGeneration || !playback.paused || playback.cancelled || !this.active) return;
      playback.segmentOffset = playback.offset;
      playback.startFrame = resumed.acceptedAtAudioFrame;
      playback.reference=resumed.reference;
      playback.lastElapsed=playback.segmentOffset;
      playback.presentation=null;
      playback.sampleRate = resumed.rate ?? playback.sampleRate;
      playback.startPerf = performance.now() + playback.latency * 1000;
      playback.paused = false;
      this.phase = this.pausedPhase ?? 'playing';
      playback.onScheduled?.(() => this.playbackElapsed(playback), this.token, playback);
      this.armPlayback(playback);
    } else if (paused?.mode === 'suspended' && paused.engine === playback.engine) {
      if (Number.isFinite(playback.startAt)) {
        const elapsed = playback.segmentOffset + Math.max(0, playback.engine.ctx.currentTime - playback.startAt - playback.latency);
        playback.offset = elapsed;
        playback.segmentOffset = elapsed;
        playback.startAt = playback.engine.ctx.currentTime;
      }
      playback.stamp=playback.presentation=null;
      playback.lastElapsed=playback.segmentOffset;
      await sound.resumePlayback(paused);
      if (generation !== playback.pauseGeneration || !playback.paused || playback.cancelled || !this.active) return;
      playback.paused = false;
      this.phase = this.pausedPhase ?? 'playing';
      playback.onScheduled?.(() => this.playbackElapsed(playback), this.token, playback);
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
    if (this.phase === 'assessing') { sound.stop(); return; }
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
    activity(this.session.timer,true,performance.now());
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
    this.markHelp('interruption');
    this.present();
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
  if (trainer.phase === 'overlay') { trainer.onLessonNote(n, time, source); return; }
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
  if (e.detail.reset) { clearTimeout(trainer.pedalTimer); trainer.pedalLong = true; return; }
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
midi.addEventListener('status', () => {
  updatePills();
  if (store.data && $('#home').classList.contains('active')) planPanel.draw();
});
function inputLost(reason) {
  if (trainer.take && trainer.phase !== 'idle') trainer.take.inputLost = reason + ' Repite la toma al reconectar el piano.';
  if (trainer.active && trainer.q && !['overlay','paused','assessing','idle'].includes(trainer.phase)) {
    trainer.pause(reason);
  } else if (trainer.phase === 'overlay') {
    trainer.interruptLesson(); trainer.cancelPlayback(); sound.stop(false);
  }
}
sound.direct.onInputLoss = (reason) => {
  if (sound.current !== sound.direct) return;
  inputLost(reason);
  notice('#sound-notice',reason + ' Comprueba el piano antes de continuar.');
};
midi.addEventListener('disconnect', () => {
  clearTimeout(trainer.pedalTimer); trainer.pedalLong = true;
  sound.current?.releaseInput?.();
  trainer.damperDown = false;
  trainer.take?.observation?.clear();
  trainer.pedalTieState();
  inputLost('Se desconectó el piano.');
});

// Physical code survives Shift and changes of keyboard layout between attack and release.
const computerOwner = e => 'computer:' + e.code;
window.addEventListener('keydown', (e) => {
  if (e.key === 'Tab' && trainer.phase === 'overlay') {
    const controls = [...$('#overlay-card').querySelectorAll('button:not(:disabled),select:not(:disabled),[tabindex="0"]')].filter(el=>el.getClientRects().length);
    const index = controls.indexOf(document.activeElement);
    if (index < 0 || (e.shiftKey && index === 0) || (!e.shiftKey && index === controls.length - 1)) {
      e.preventDefault(); controls[e.shiftKey ? controls.length - 1 : 0]?.focus(); return;
    }
  }
  if (e.defaultPrevented || e.target.closest?.('input,select,textarea,[contenteditable]')) return;
  const onPractice = $('#practice').classList.contains('active');
  if (e.key === 'Escape') { if (trainer.active) { trainer.finish(); show('home'); } return; }
  if (!onPractice) return;
  if (e.key.toLowerCase() === 'p' && !e.repeat) { e.preventDefault(); trainer.pause(); return; }
  if (e.target.closest?.('button,summary,a[href]') && (e.key === 'Enter' || e.code === 'Space')) {
    if (e.repeat && e.key === 'Enter') e.preventDefault();
    return;
  }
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
  if (n != null) (trainer.lessonKb ?? kb)?.press(computerOwner(e),n);
});
window.addEventListener('keyup', (e) => {
  kb?.release(computerOwner(e));
  trainer.lessonKb?.release(computerOwner(e));
});
window.addEventListener('blur', () => {
  releaseVirtualKeys();
  trainer.focusLost();
});
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { releaseVirtualKeys(); trainer.focusLost(); }
});
window.addEventListener('pagehide', () => {
  releaseVirtualKeys();
  trainer.finish();
  if (store.pending || store.inFlight) store.cache();
  void relinquish('', true);
});
window.addEventListener('pageshow', (event) => {
  if (!event.persisted || !store.data || !kb) return;
  if (!manualAudioHold()) {
    sound.held = false; sound.retryNow();
    recoverSound();
  } else updatePills();
});
$('#btn-release-audio').onclick = async () => {
  if (sound.held) return activateSound();
  try { sessionStorage.setItem('oido-audio-paused', '1'); } catch {}
  const release = relinquish();
  renderSoundSettings(); updatePills();
  await release;
};

$('#btn-exit').onclick = () => { trainer.finish(); show('home'); };
$('#btn-repeat').onclick = () => trainer.repeat(false);
$('#btn-literal').onclick = () => trainer.listenModel(true);
$('#btn-required').onclick = () => trainer.listenModel(true, {requiredOnly:true});
$('#btn-form').onclick = () => trainer.listenModel(false, {followForm:true});
$('#btn-cancel-assessment').onclick = () => {
  if (trainer.phase === 'assessing') trainer.unscoredTake(trainer.take, 'Corrección cancelada. Puedes repetir la toma.');
};
$('#btn-context').onclick = () => trainer.repeat(true);
$('#btn-pause').onclick = () => trainer.pause();
$('#btn-panic').onclick = () => trainer.panic();
$('#btn-reveal').onclick = () => (trainer.phase === 'confirm' ? (trainer.phase = 'resolving', trainer.afterCorrect()) : trainer.reveal());
$('#pill-sound').onclick = activateSound;

// ───────────────────────── stats ─────────────────────────
function scopeLabel(scope, sys) {
  const [id, a, b, c, d, e, f] = scope.split('|');
  if (id === 'songs') {
    const parts = scope.split('|');
    const label = {both:'las dos manos',right:'mano derecha',left:'mano izquierda'}[b] ?? 'mano sin identificar';
    const take = a === 'tempo' && Number(c)>0 ? `${c} negras/min · ${d==='1'?'con':'sin'} clic · ${e==='1'?'con':'sin'} acompañamiento`
      : a === 'study' ? 'estudio' : 'tempo';
    const offset=a==='tempo'?6:3;
    const cut=parts[offset], span=/^(\d+)-(\d+)$/.exec(cut);
    const section=cut==='all'?'obra completa':span?`posiciones ${Number(span[1])+1}–${Number(span[2])+1} del recorrido`:'fragmento';
    const modern=parts.length===offset+7;
    const form=modern && parts[offset+1]==='1' ? 'con repeticiones' : '';
    const optional=modern && parts[offset+2]==='1' ? 'opcionales exigidas' : '';
    const revision=modern && /^r1-[a-f0-9]{64}$/.test(parts[offset+5]) ? 'edición '+parts[offset+5].slice(3,10) : '';
    const shift = parts.find((p) => p.startsWith('transpose:'))?.split(':');
    return [label,take,section,form,optional,shift ? `${shift[1]} semitonos` : '',revision].filter(Boolean).join(' · ');
  }
  const range = (v) => v === 'wide' ? 'registro amplio' : 'registro corto';
  const octave = (v) => v === 'true' ? 'octava exacta' : 'cualquier octava';
  const clef = { treble: 'clave de sol', bass: 'clave de fa', mixed: 'claves alternadas' };
  if (id === 'functional' && (a === 'random' || Object.hasOwn(TONICS, b)) && f) {
    const key = a === 'random' ? `tonalidad variable cada ${c === '1' ? 'pregunta' : `${c} preguntas`}` : `${tonicName(b, sys)} mayor`;
    return `${key} · ${d === 'always' ? 'cadencia siempre' : 'cadencia al cambiar'} · ${range(e)} · ${octave(f)}`;
  }
  if (id === 'progressions' && (a === 'random' || Object.hasOwn(TONICS, b)) && d) {
    const key = a === 'random' ? `tonalidad variable cada ${c === '1' ? 'pregunta' : `${c} preguntas`}` : `tónica ${tonicName(b, sys)}`;
    return `${key} · ${d === 'always' ? 'cadencia siempre' : 'cadencia al cambiar'}`;
  }
  if (id === 'intervals') return { ascending: 'ascendentes', descending: 'descendentes', harmonic: 'simultáneos' }[a] || scope;
  if (id === 'chords' && b) return `${a === 'mixed' ? 'inversiones variadas' : 'posición fundamental'} · ${b === 'true' ? 'mismo bajo' : 'bajo libre'}`;
  if (id === 'apply') return 'Interpretación preparada a dos manos';
  if (id === 'melodies' && /^[0-2]$/.test(a)) return `frases de ${Number(a) + 3} notas`;
  if (id === 'reading') {
    const staff = a === 'grand' ? 'doble pentagrama' : Object.hasOwn(clef,a) ? clef[a] : null;
    return staff ? staff + (b === 'tempo' ? ` · ${c} pulsos/min` : b === 'study' ? ' · estudio' : '') : scope;
  }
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
  const workshops=workshopHistory(d,statsFilter==='all'?null:statsFilter,escapeHtml);
  const workshopExercises=new Set((d.workshops?.rows??[]).map(r=>taskFor(r.task)?.ex));
  if (statsFilter !== 'all' && !EXERCISES[statsFilter]) statsFilter = 'all';
  let html = `<div class="stats-head"><h2>Progreso</h2><label>Ver <select id="stats-filter">
    <option value="all">Resumen</option>${Object.values(EXERCISES).map((ex) => `<option value="${ex.id}" ${statsFilter === ex.id ? 'selected' : ''}>${ex.title}${d.exercises[ex.id].total ? '' : workshopExercises.has(ex.id)?' · talleres':' · sin práctica'}</option>`).join('')}</select></label></div>`;
  if (statsFilter === 'all') {
    const metric = (label, value) => `<td role="cell"><span class="compact-label" aria-hidden="true">${label}</span>${value}</td>`;
    const answers = practised.reduce((total, ex) => total + d.exercises[ex.id].total, 0);
    if (answers) html += `<div class="kpis"><div class="kpi"><b>${answers}</b><span>respuestas en ejercicios</span></div>
      <div class="kpi"><b>${streak(d.daily)}</b><span>días de racha</span></div>
      <div class="kpi"><b>${Object.values(d.daily).filter(v=>v.n>0).length}</b><span>días de ejercicios</span></div></div>
      <h3>Ejercicios en las últimas 3 semanas</h3>
      <div class="days">${days.map(([k, v]) => `<div class="${v?.n ? '' : 'empty'}" style="height:${v?.n ? (100 * v.n) / maxN : 2}%" title="${k}: ${v?.n ? `${v.n} respuestas, ${pct(v.ok / v.n)}` : 'sin práctica'}"></div>`).join('')}</div>`;
    html += practised.length ? `<table class="session-history stats-summary" role="table" aria-label="Progreso por ejercicio"><thead role="rowgroup"><tr role="row"><th role="columnheader">Ejercicio</th><th role="columnheader">Nivel</th><th role="columnheader">Superados en el historial</th><th role="columnheader">Sin ayuda (este nivel)</th><th role="columnheader">Última práctica</th></tr></thead><tbody role="rowgroup">${practised.map((ex) => {
      const es = d.exercises[ex.id], ev = evidenceSummary(es, practiceScope(ex.id, S(), es.level));
      const last = [...d.sessions].reverse().find((s) => s.ex === ex.id);
      return `<tr role="row"><td role="cell"><button type="button" class="link" data-stats="${ex.id}">${ex.title}</button></td>
        ${metric('Nivel', `${es.level + 1}/${ex.levels.length}`)}
        ${metric('Niveles superados en el historial', (es.masteredLevels ?? []).map((l) => l + 1).join(', ') || '—')}
        ${metric('Sin ayuda en este nivel', ev.independent.n ? `${pct(ev.independent.ok / ev.independent.n)} · ${ev.independent.n}` : '—')}
        ${metric('Última práctica', last ? new Date(last.date).toLocaleDateString('es-ES') : '—')}</tr>`;
    }).join('')}</tbody></table><p class="muted small">Elige un ejercicio para ver el detalle por elemento, los errores frecuentes y la comparación entre primera lectura, repaso diferido y piezas nuevas.</p>`
      : workshops ? '' : '<p class="muted">Aún no hay práctica registrada. Empieza desde Inicio para ver tu evolución.</p>';
    $('#stats-body').innerHTML = html+workshops;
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
    const recovery = recoverySummary(d.ledger,es.trials,scope);
    html += workshops;
    if (!es.total && workshops) {
      $('#stats-body').innerHTML=html+'<p class="small muted">Cuando practiques el ejercicio de nivel aparecerán aquí sus resultados.</p>';
      bindStats(); return;
    }
    html += `<h3>${ex.title} — nivel ${es.level + 1}/${ex.levels.length}</h3>`;
    const evidenceText = (v) => v.n ? `${v.ok}/${v.n} · ${v.days} día(s)` : 'Sin comprobaciones';
    html += `<div class="kpis"><div class="kpi"><b>${evidence.independent.n ? pct(evidence.independent.ok / evidence.independent.n) : '—'}</b><span>sin ayuda · ${evidence.independent.n} preguntas</span></div>
      <div class="kpi"><b>${evidenceText(evidence.delayed)}</b><span>tras ≥20 h sin exposición registrada</span></div>
      <div class="kpi"><b>${evidenceText(evidence.transfer)}</b><span>variantes nuevas en el registro conservado</span></div></div>
      <p class="muted small"><b>Contexto actual:</b> ${escapeHtml(scopeLabel(scope, sys))}. ${practiceAdvice(es, scope)} Hasta 500 respuestas conservadas por ejercicio. El historial general (${es.total} preguntas) no se mezcla con estas recomendaciones. Una variante nueva no demuestra por sí sola transferencia a una obra real.</p>`;
    if (recovery.opportunities) html += `<p>Recuperación en las últimas comprobaciones · ${recovery.correct} aciertos entre ${recovery.responses} respuestas sin ayuda. Se ofrecieron ${recovery.opportunities} oportunidades.</p>`;
    const historical = es.trials.filter((t) => t.legacy).length;
    if (historical) html += `<p class="muted small">${historical} respuestas anteriores al registro de ayudas y exposiciones. Se conservan en el historial.</p>`;
    if (recentSessions.length) html += `<p class="muted small">Sesiones recientes. Compara sesiones del mismo nivel: una dificultad nueva puede bajar el acierto sin indicar pérdida de aprendizaje.</p>
      <table class="session-history"><thead><tr><th>Fecha</th><th>Nivel / contexto</th><th>Preguntas</th><th>Sin ayuda</th></tr></thead><tbody>${recentSessions.map((s) =>
        `<tr><td>${new Date(s.date).toLocaleDateString('es-ES')}</td><td>${s.level + 1}${s.endLevel > s.level ? '–' + (s.endLevel + 1) : ''}<small class="session-scope">${escapeHtml(scopeLabel(s.scope, sys))}</small></td><td>${s.n}</td><td>${s.independentN ? `${pct(s.independentOk / s.independentN)} · ${s.independentN}` : 'Sin desglose'}</td></tr>`).join('')}</tbody></table><p class="muted small">El historial anterior no permite reconstruir de forma fiable la ayuda ni el contexto. No se inventan esos datos.</p>`;
    if (ex.id === 'progressions') html += '<p class="small">Cada fila mide el bajo al sonar ese acorde. Si se repite en la frase cuenta una sola vez. Las posiciones dudosas se excluyen. La identificación del acorde se practica por separado.</p>';
    if (!ex.levels[es.level]?.piece) html += '<div class="rows">' + all.map((it) => {
      const st = itemHistory(es, it, scope); const sh = itemShown(st);
      const rt = ex.id === 'rhythm' ? NaN : median(st?.rt ?? []);
      return `<div class="row ${active.includes(it) ? '' : 'locked'}"><b>${ex.itemLabel(it, sys)}</b><div class="bar"><div style="width:${sh.acc * 100}%"></div></div><span class="muted small">${st?.n ? `${sh.text}${Number.isFinite(rt) ? ` · ${(rt / 1000).toFixed(1)} s` : ''} · ${st.independentN ?? 0} sin ayuda` : '—'}</span></div>`;
    }).join('') + '</div>';
    if (['melodies', 'reading', 'progressions'].includes(ex.id)) {
      const positions = {};
      for (const t of es.trials ?? []) if (!t.legacy && !t.assisted && !t.ok && t.scope === practiceScope(ex.id, S(), es.level) && t.errorPosition != null) {
        positions[t.errorPosition + 1] = (positions[t.errorPosition + 1] ?? 0) + 1;
      }
      if (Object.keys(positions).length) html += `<p class="muted small">Primer error de las frases en este nivel: ${Object.entries(positions)
        .sort((a, b) => b[1] - a[1]).map(([position, n]) => `${ex.id === 'progressions' ? 'acorde' : 'nota'} ${position} ×${n}`).join(' · ')}. Practica las distancias de ese punto, no solo la frase completa.</p>`;
    }
    if (ex.id === 'rhythm') {
      const timed = es.trials.filter((t) => t.scope === scope && !t.legacy && !t.assisted && t.timing);
      const counts = ['count', 'tempo', 'spacing'].map((issue) => [issue, timed.filter((t) => t.timing.issue === issue).length]);
      if (timed.length) html += `<p class="muted small">Dificultades en ataques sin ayuda: ${counts.map(([issue, n]) => `${{ count: 'cantidad', tempo: 'tempo', spacing: 'subdivisión' }[issue]} ×${n}`).join(' · ')}. Son tiempos de recepción de eventos, no mediciones acústicas. No se evalúan duración de tecla ni pedal.</p>`;
    }
    const conf = Object.entries(es.confusions).sort((a, b) => b[1] - a[1]).slice(0, 8);
    if (conf.length && ex.id !== 'progressions') html += `<p class="muted small">Historial general de confusiones, entre todos los contextos (no se usa para recomendar):</p><div class="confusions">${conf.map(([k, v]) => { const [a, b] = k.split('>').map(Number); return `<span class="chip">${ex.itemLabel(a, sys)} → ${ex.itemLabel(b, sys)} ×${v}</span>`; }).join('')}</div>`;
    html += pieceStats(ex, es, sys);
  }
  $('#stats-body').innerHTML = html;
  bindStats();
}

function bindStats() {
  for (const button of document.querySelectorAll('#stats-body [data-revisit]')) button.onclick=()=>{
    const workshop=button.dataset.revisit, task=taskFor(workshop);
    if (task) trainer.start(task.ex,{workshop});
  };
  $('#stats-filter').onchange = (e) => { statsFilter = e.target.value; renderStats(); $('#stats-filter').focus({ preventScroll: true }); };
  document.querySelectorAll('[data-stats]').forEach((b) => b.onclick = () => { statsFilter = b.dataset.stats; renderStats(); $('#stats-filter').focus({ preventScroll: true }); });
}

/** Piece levels: separate scores and the learning comparison (first day · delayed re-test · new pieces on later days). */
function pieceStats(ex, es, sys) {
  const levels = ex.levels.map((l, i) => (l.piece ? i : -1)).filter((i) => i >= 0);
  const v = (x) => (x === null || x === undefined ? '—' : pct(x));
  const rows = [];
  for (const level of levels) for (const mode of ['tempo', 'study']) {
    const groups = new Set(es.trials.filter((r) => !r.assisted && !r.legacy && r.score?.mode === mode && r.level === level).map((r) => r.scope));
    for (const scope of groups) {
      const r = pieceLearning(es,level,mode,scope); if (!r) continue;
      const label = ex.id === 'songs' ? escapeHtml((songById(es.trials.find((t) => t.scope === scope)?.item)?.title ?? 'Arreglo anterior') + ' · ' + scopeLabel(scope,sys))
        : escapeHtml(scopeLabel(scope,sys));
      const goal = mode === 'study' ? 'Estudio' : 'A tempo';
      rows.push(`<tr><td>${level + 1}. ${escapeHtml(ex.levelLabel(level,sys))}<small class="session-scope">${label}</small></td>
        <td>${goal} · ${performanceLabel(r.practice)}</td><td>${performanceLabel(r.initial)}</td>
        <td>${performanceLabel(r.delayed)}</td><td>${performanceLabel(r.transfer)}</td></tr>`);
    }
  }
  if (!rows.length) return '';
  const scope = practiceScope(ex.id,S(),es.level);
  const recent = performanceSummary(es.trials.filter((t) => t.scope === scope && t.score?.mode === 'tempo' && !t.legacy && !t.assisted).slice(-10));
  const kpis = [['pitch','alturas'],['rhythm','ritmo'],['continuity','continuidad']].filter(([k]) => recent[k].n);
  return `<h3>Piezas</h3>
    ${kpis.length ? `<div class="kpis">${kpis.map(([k,label]) => `<div class="kpi"><b>${v(recent[k].mean)}</b><span>${label} · ${recent[k].n} tomas recientes</span></div>`).join('')}</div>` : ''}
    <table class="session-history"><thead><tr><th>Nivel y contexto</th><th>Tomas sin ayuda</th><th>Primer día</th><th>Repaso diferido</th><th>Patrones nuevos</th></tr></thead><tbody>${rows.join('')}</tbody></table>
    <p class="muted small">El repaso diferido requiere un acierto previo y otra sesión y fecha tras al menos 20 horas sin exposición registrada. Los patrones nuevos de lectura y ritmo se comparan por contenido. Una canción repetida o una pieza preparada no demuestran transferencia.</p>`;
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
  if (p.engine === 'live' && p.api === 'asio') lines.push('ASIO · La convivencia con otras aplicaciones depende del controlador.');
  const d = sound.detection;
  if (d?.profileId === p.id && d.cancelled) lines.push('Prueba cancelada. El perfil se conserva.');
  else if (d?.profileId === p.id && d.error) lines.push(esc(d.error) + (d.stale ? '. Libera la salida antes de actualizar la lista.' : ''));
  if (d?.profileId === p.id && !d.cancelled && d.results?.length) {
    lines.push(`<b>Última detección:</b> ${d.results.map((r) => `${esc(describe({ ...r, engine: 'live' }))}${Number.isFinite(r.rate) ? ` a ${r.rate} Hz` : ''} · ${r.ok ? `reloj comprobado · ${ms(r.reportedLatencyMs)} declarados` : `${r.opened ? 'abre, sin verificar' : 'no verificada'} (${esc(r.error)})`}`).join(' · ')}.`);
  }
  return lines.map((l) => `<span>${l}</span>`).join('<br>');
}
function renderSoundSettings() {
  const s = S(); const p = active();
  $('#btn-release-audio').textContent = sound.held ? 'Activar sonido' : 'Liberar salida';
  $('#btn-release-audio').disabled = sound.releasing;
  $('#audio-release-status').textContent = sound.releasing ? 'Liberando…' : sound.held
    ? sound.problem || 'Salida liberada. Puedes seguir consultando la partitura.' : 'Deja libre el dispositivo sin salir de Oído.';
  const esc = escapeHtml;
  const ins = [...new Set([...midi.available, s.midiIn].filter(Boolean))];
  $('#sel-midi').innerHTML = `<option value="">Automático${midi.inputs[0] && !s.midiIn ? ` (${esc(midi.inputs[0].name)})` : ''}</option>`
    + ins.map((n) => `<option value="${esc(n)}">${esc(n)}${midi.available.includes(n) ? '' : ' (desconectado)'}</option>`).join('');
  $('#sel-midi').value = s.midiIn;
  $('#sel-midi-channel').innerHTML = '<option value="0">Todos</option>' +
    Array.from({length:16},(_,i) => `<option value="${i+1}">${i+1}</option>`).join('');
  $('#sel-midi-channel').value = String(s.midiChannel);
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
  $('#sel-route').innerHTML = `<option value="">${p.engine === 'live' ? 'Predeterminada · WASAPI compartido' : 'Salida predeterminada de Windows'}</option>` + routes.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('');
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
  $('#btn-detect').disabled = !live || sound.held || (!sound.detecting && sound.switching);
  $('#btn-detect').textContent = sound.detecting ? 'Cancelar prueba' : 'Detectar';
  $('#btn-rescan-audio').classList.toggle('hidden', !(live && sound.held));
  $('#btn-rescan-audio').disabled = sound.releasing;
  const d = sound.detection;
  const suggested = !sound.detecting && d?.profileId === p.id && !d.cancelled && d.best && !d.decided && !sound.held;
  $('#probe-result').classList.toggle('hidden', !suggested);
  if (suggested) {
    $('#probe-proposal').textContent = `Propuesta para este perfil · ${describe(d.best)} · ${d.best.rate} Hz · ${d.best.block || 'búfer automático'}. El perfil sigue intacto.`;
  }
  for (const id of ['#sel-block', '#sel-rate']) $(id).disabled = !live || sound.detecting;
  if (live && p.api === 'wasapi') $('#sel-block').disabled = true; // Windows chooses the WASAPI period
  if (live && p.api === 'wasapi' && !p.exclusive) $('#sel-rate').disabled = true; // the Windows mixer rate is used
  $('#rng-gain').disabled = standalone || p.engine === 'midi' || sound.detecting || sound.switching;
  $('#rng-gain').title = standalone || p.engine === 'midi' ? 'Este motor usa su propio volumen' : 'Ganancia digital tras la corrección. 0 dB deja el instrumento tal cual; súbela solo si te falta volumen y no aparecen recortes.';
  $('#sel-ir').disabled = $('#btn-ir-add').disabled = standalone || p.engine === 'midi' || !p.device;
  for (const id of ['#sel-profile','#sel-engine','#txt-profile-name','#chk-monitor','#sel-midi','#sel-midi-channel']) {
    $(id).disabled = !!sound.detecting;
  }
  if (sound.detecting) for (const id of ['#sel-ir','#btn-profile-new','#btn-profile-dup','#btn-profile-del','#btn-ir-add','#btn-ir-del']) {
    $(id).disabled = true;
  }
  $('#profile-info').innerHTML = sound.detecting ? 'Prueba en silencio de la salida elegida. Comprobando el reloj y los cortes…' : profileInfo(p);
  renderIrAnalysis(p);
  renderPresetRow(p);
}

// Correction analysis and A/B comparison. The analysis reads the stored WAV as is (its own sample rate, no resampling).
const irUi = { cache: new Map(), loading: new Set(), errors: new Map(), bypass: false, busy: false, note: '' };
async function irInfo(url, fresh = false) {
  if (!fresh && irUi.cache.has(url)) return irUi.cache.get(url);
  const r = await fetch(url, { cache:'no-store', signal: AbortSignal.timeout(10000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const a = analyzeIr(parseWav(await r.arrayBuffer()));
  irUi.cache.set(url, a);
  return a;
}
async function checkCorrection(p) {
  if (!p.correction || !['live','samples'].includes(p.engine)) return true;
  try {
    const source = (await irInfo(p.correction,true)).rate;
    const target = p.engine === 'samples' ? sound.samples?.ctx.sampleRate :
      p.api === 'wasapi' && !p.exclusive ? preferredRate(sound.direct.info.devices ?? [], p) : p.rate;
    if (target && irLatency(source,target) === null) throw new Error(`Conversión de ${source} a ${target} Hz sin validar. Elige una corrección nativa.`);
    return true;
  } catch (error) {
    renderSoundSettings();
    notice('#sound-notice', error.message + ' Se conserva el perfil anterior.');
    return false;
  }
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
  renderPedalTips();
  const f = $('#settings-form'); const s = S();
  window.oidoSetTheme?.(s.theme);
  $('#sel-fixedKey').innerHTML = Object.keys(TONICS).map((k) => `<option value="${k}">${tonicName(k, s.notation)} mayor</option>`).join('');
  renderSoundSettings();
  for (const el of f.elements) { if (!el.name) continue; if (el.type === 'checkbox') el.checked = !!s[el.name]; else el.value = s[el.name]; }
}
$('#settings-form').addEventListener('change', async (e) => {
  const el = e.target; const s = S();
  if (!el.name || !Object.hasOwn(DEFAULTS, el.name)) return;
  if (!el.checkValidity()) { el.reportValidity(); notice('#save-notice', 'Ese ajuste no es válido. Corrige el valor para guardarlo.'); return; }
  s[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' || el.name === 'midiChannel' ? +el.value : el.value;
  store.save();
  if (el.name === 'pedalControls') renderPedalTips();
  if (el.name === 'notation') renderSettings();
  if (el.name === 'theme') window.oidoSetTheme?.(s.theme);
  if (['midiIn','midiChannel'].includes(el.name)) midi.prefer(s.midiIn,s.midiChannel);
  if (['midiIn','midiChannel','pedalControls'].includes(el.name)) { sound.retryNow(); await applySound(); }
  else if (el.name === 'strictLatency') { updatePills(); renderSoundSettings(); }
});
/** Gain only: applied in place (a one-block ramp in the host, the gain node in the browser), never by reopening audio. */
let gainTimer;
function applyGain(db) {
  $('#gain-value').textContent = formatDb(db);
  if (sound.switching || sound.busy) return;
  if (sound.samples && sound.current === sound.samples) sound.samples.gainDb = db;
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
    if (sound.profileId === p.id) {
      if (sound.workingProfile?.id === p.id) sound.workingProfile.gainDb = active().gainDb;
      applyGain(active().gainDb);
    }
    renderSoundSettings(); return;
  }
  if (key === 'route') {
    const [kind, ...rest] = e.target.value.split('::'); const device = rest.join('::');
    Object.assign(p, device ? { api: kind === 'asio' ? 'asio' : 'wasapi', exclusive: kind === 'wasapi-ex', device } : { api: '', device: '', exclusive: false });
    if (p.engine === 'live' && sound.current === sound.direct && sound.direct.info.devices) {
      const matches = matchingOutputs(sound.direct.info.devices,p);
      if (matches.length !== 1) {
        renderSoundSettings();
        notice('#sound-notice', (matches.length ? 'Salida ambigua' : 'Salida ausente') +
          ' en la lista actual. Se conserva la salida anterior. Libérala antes de actualizar la lista.');
        return;
      }
    }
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
  if (['rate','route','correction','engine'].includes(key) && !(await checkCorrection(p))) return;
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
$('#btn-rescan-audio').onclick = async () => {
  const button = $('#btn-rescan-audio');
  button.disabled = true;
  try {
    const list = await sound.direct.devices();
    sound.direct.info = {...sound.direct.info, ...list};
    renderSoundSettings();
    $('#audio-release-status').textContent = list.stale ? 'La lista sigue en uso. Libera la otra ventana antes de actualizar.'
      : 'Lista actualizada. Elige una salida y pulsa Activar sonido.';
  } catch (e) { $('#audio-release-status').textContent = e.message; }
  finally { button.disabled = false; }
};
$('#btn-detect').onclick = async () => {
  if (sound.detecting) {
    sound.cancelProbe = true;
    if (audioClient.key) await audioClient.post('cancel',audioClient.key).catch(() => {});
    return;
  }
  if (sound.held || sound.switching || sound.busy || active().engine !== 'live') return;
  const profile = {...active()}, previous = sound.current;
  sound.detecting = sound.switching = true; sound.cancelProbe = false;
  sound.detection = null;
  clearTimeout(sound.retryTimer);
  renderSoundSettings();
  try {
    if (trainer.active && !['paused','overlay'].includes(trainer.phase)) trainer.pause();
    await (trainer.playback?.pausePromise ?? trainer.audioPausePromise);
    await sound.stop();
    if (sound.held || sound.cancelProbe) return;
    if (!audioClient.key) await audioClient.acquire();
    if (sound.held || sound.cancelProbe) return;
    const found = await sound.direct.detect(profile);
    if (sound.held) return;
    sound.detection = {...found, profileId:profile.id, cancelled:sound.cancelProbe || found.cancelled};
    if (previous === sound.direct) {
      if (found.restored === false || !sound.direct.info.info?.active) {
        await relinquish('No se pudo recuperar la salida anterior. Pulsa Activar sonido.');
        return;
      }
      irUi.bypass = !!sound.direct.info.info.correctionBypassed;
    }
  } catch (error) {
    if (!sound.held) {
      if (previous === sound.direct) await relinquish('No se pudo comprobar la salida anterior. Pulsa Activar sonido.');
      else sound.problem = error.message;
    }
  } finally {
    if (previous !== sound.direct && audioClient.key) {
      try { await audioClient.release(); } catch { sound.problem = 'Cierre de la prueba sin confirmar.'; }
    }
    sound.detecting = sound.switching = false;
    updatePills(); renderSoundSettings();
  }
};
$('#btn-probe-ignore').onclick = () => {
  if (sound.detection) sound.detection.decided = true;
  renderSoundSettings();
};
$('#btn-probe-accept').onclick = async () => {
  const d = sound.detection, p = active();
  if (sound.held || sound.switching || !d?.best || d.profileId !== p.id || d.decided || d.cancelled) return;
  const {api,device,block,exclusive,rate} = d.best;
  if (p.device ? p.api !== api || p.device !== device || p.exclusive !== exclusive : api !== 'wasapi' || exclusive) {
    sound.detection = null; renderSoundSettings(); return;
  }
  d.decided = true;
  setProfile({...p,api,device,block,exclusive,rate}); store.save(); sound.retryNow();
  await applySound();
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
    const r = await instanceFetch(`/api/ir?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: data },undefined,true);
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
    if (!(await checkCorrection(next))) return;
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
    const r = await instanceFetch(`/api/ir?file=${ir.url.split('/')[1]}`, { method: 'DELETE' },undefined,true);
    const j = await r.json(); if (!r.ok) throw new Error(j.error);
    sound.irs = j;
    irUi.cache.delete(ir.url); irUi.errors.delete(ir.url);
    for (const p of S().profiles) if (p.correction === ir.url) setProfile({ ...p, correction: '' });
    store.save();
    await applySound();
  } catch (e) { $('#profile-info').textContent = `No se pudo quitar la corrección: ${e.message}`; }
};
function exportProgress() { downloadHistory(JSON.stringify(store.data), 'progreso'); }
function downloadHistory(text, label) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = `oido-${label}-${todayKey()}.json`; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
$('#btn-export').onclick = exportProgress;
$('#btn-export-draft').onclick = () => downloadHistory(store.invalidCache ?? JSON.stringify(store.savedDraft), 'copia-navegador');
bindProgressRestore(store, () => {
  if ($('#recovery-panel')) location.reload();
  else renderSettings();
},downloadHistory);

// Never enter the practice or audio flow with a placeholder history.
function showRecovery() {
  $('header').classList.add('hidden');
  const panel = document.createElement('section');
  panel.className = 'panel'; panel.id = 'recovery-panel';
  const restore = store.blocked === 'damaged';
  panel.innerHTML = `<h1>Tu progreso está protegido</h1>
    <p>${escapeHtml(store.status)}</p><p>No se guardarán cambios. Revisa <code>data\\backups</code> y conserva el original.</p>
    <p>${restore ? 'Puedes elegir un archivo de progreso y comprobar su resumen antes de confirmar.' : 'Vuelve a abrir la versión compatible de Oído.'}</p>`;
  if (restore) {
    $('#restore-description').textContent = 'Se conservará el original si existe. Como no se ha podido leer, tendrás que revisar los ajustes de sonido y MIDI tras restaurar.';
    panel.append($('#btn-restore'), $('#restore-file'), $('#restore-status'), $('#restore-review'));
  }
  panel.append($('#btn-export-draft'),$('#legacy-draft'));
  $('main').replaceChildren(panel);
}
bindDraftReview(store,downloadHistory,async () => {
  renderSettings();
  try { await applySound(); }
  catch (e) { notice('#sound-notice','Historial cargado. Comprueba el sonido. '+e.message); }
});

// ───────────────────────── boot ─────────────────────────
let recovering = false, recoverAgain = false;
/** A request that arrives during a recovery (e.g. the audio endpoint appearing while a failed attempt was in flight) runs right after it. */
async function recoverSound() {
  if (!store.data || sound.held || sound.detecting) return;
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
  const instance = documentInstance(document);
  await verifyInstance(instance);
  bindInstance(instance);
  await store.load(instance);
  $('#btn-export-draft').hidden = store.invalidCache == null && !store.savedDraft;
  if (store.legacyText != null) {
    $('#legacy-draft').hidden = false;
    $('#legacy-export').onclick = () => downloadHistory(store.legacy ? JSON.stringify(store.legacy.data) : store.legacyText,'borrador-anterior');
    try {
      store.legacyCandidate();
      $('#legacy-review').hidden = false;
      $('#legacy-status').textContent = `${Object.values(store.legacy.data.exercises).reduce((n,e) => n + e.total,0)} respuestas · revisión ${store.revision}. Comprueba que pertenecen a esta copia.`;
      $('#legacy-notice').classList.remove('hidden');
    } catch {
      $('#legacy-status').textContent = 'No se ha podido confirmar la revisión. Puedes conservar y exportar el original.';
      if (!store.blocked) notice('#legacy-notice','Hay un borrador anterior sin identificar. Puedes exportarlo en Ajustes.');
    }
  }
  if (store.blocked) {
    showRecovery();
    setInterval(() => fetch('/api/heartbeat', { signal: AbortSignal.timeout(4000) }).catch(() => {}), 10000);
    return;
  }
  await loadSongLibrary();
  window.oidoSetTheme?.(S().theme);
  let heartbeatActive = false;
  const heartbeat = async () => {
    if (heartbeatActive) return;
    heartbeatActive = true;
    try {
      await verifyInstance();
      store.reconnected();
      store.flush();
    } catch (e) { store.disconnected(e); }
    finally { heartbeatActive = false; }
  };
  setInterval(heartbeat, 10000);
  window.addEventListener('online', heartbeat);
  kb = new Keyboard($('#kb'), { low: 36, high: 96, onPress: (n) => midi.simulate('noteon', { note: n, vel: 90 }), onRelease: (n) => midi.simulate('noteoff', { note: n }) });
  midi.prefer(S().midiIn,S().midiChannel);
  $('#retry-midi').onclick = async ({currentTarget:button}) => {
    if (button.disabled || midi.status !== 'denied') return;
    button.disabled = true;
    const message = $('#retry-midi-status');
    message.textContent = 'Comprobando el acceso…';
    try {
      await verifyInstance();
      await midi.init();
      message.textContent = midi.status === 'denied' ? 'El acceso a MIDI sigue bloqueado.' : '';
    } catch (e) {
      message.textContent = e.message;
    } finally { button.disabled = false; }
  };
  midi.init().then(updatePills);
  await sound.loadIrs();
  show('home');
  try { await sound.choose(); } catch (e) { notice('#sound-notice', e.message); }
  updatePills();
  // Pianos and audio interfaces appear/disappear when they are switched on/off.
  const recheck = async () => {
    if (sound.held || recovering || sound.switching || sound.busy) return;
    const old = sound.current;
    if (old === sound.direct) {
      await sound.direct.refresh();
      if (old !== sound.current || sound.held || sound.switching || sound.busy) return;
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
  let stats;
  const engine=sound.current, name=sound.name, profile=active(), stream=sound.direct.info?.configurationId;
  if (live) {
    try {
      const r = await instanceFetch('/api/live/status', { signal: AbortSignal.timeout(4000) });
      const snapshot=r.ok ? await r.json() : null;
      if (snapshot?.configurationId===stream && stream && snapshot.info?.active) stats=snapshot.info;
    } catch {}
  }
  if (engine!==sound.current || profile!==active() || live && stream!==sound.direct.info?.configurationId) {
    $('#check-latency').textContent='La salida cambió. Prueba de nuevo en el perfil actual.'; return;
  }
  const route = effective ? `${name} · ${effective.device}` : name;
  const midiToDacMs=stats?.timings?.midiToDacMs?.median ?? null;
  S().latencyChecks = [...S().latencyChecks, { at: new Date().toISOString(), verdict, output: active().name, route, midiToDacMs }].slice(-10);
  store.save();
  const summary=(label,row)=>row?.count ? ` ${label} · ${row.count} observaciones. Mediana ${ms(row.median)}, p95 ${ms(row.p95)}, p99 ${ms(row.p99)}, máximo ${ms(row.max)}.`:'';
  const digital=stats?.timings?.midiQueueMs?.count
    ? ' Ventana reciente de esta salida.'+summary('Espera MIDI',stats.timings.midiQueueMs)+
        (midiToDacMs!==null ? summary('Desde la recepción hasta la salida estimada del bloque',stats.timings.midiToDacMs)
          :' No hay hora de presentación fiable del controlador.')+
        ` Errores de reloj ${Object.values(stats.clockErrors??{}).reduce((a,b)=>a+b,0)} · cortes notificados ${stats.reportedOutputUnderflows??'—'}.`+
        ' La estimación deja fuera USB, instrumento, filtro, conversión y recorrido acústico.'
    : live ? ' Sin medida digital de este perfil. Comprueba la lectura MIDI directa del motor en «Oír lo que toco».' : '';
  const advice = verdict === 'immediate' ? ''
    : !live ? ` Ahora suena con ${sound.name}, que tiene más latencia que Pianoteq en vivo; revisa el aviso de sonido.`
    : ' Prueba «Detectar» en el perfil de esta salida, un búfer menor o el modo de baja latencia del panel de tu controlador.';
  $('#check-latency').textContent = `Anotado (${route}).${digital}${advice}`;
});
$('#btn-diagnostics').onclick = async () => {
  try {
    const r = await instanceFetch('/api/diagnostics'); if (!r.ok) throw new Error(`HTTP ${r.status}`);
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
boot().catch((e) => {
  $('header').classList.add('hidden');
  const panel = document.createElement('section');
  panel.className = 'panel'; panel.id = 'startup-error';
  panel.innerHTML = '<h1>No se pudo iniciar Oído</h1><p></p><button>Comprobar de nuevo</button>';
  panel.querySelector('p').textContent = e.message;
  panel.querySelector('button').onclick = () => location.reload();
  $('main').replaceChildren(panel);
});
