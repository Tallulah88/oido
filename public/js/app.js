import { EXERCISES, TONICS } from './exercises.js';
import { noteName, pcName, pc, median } from './theory.js';
import { emptyExerciseState, recordAnswer, pickItem, masteryStatus, setLevel, itemAccuracy, todayKey, streak } from './progress.js';
import { SampleEngine, PianoteqEngine, MidiOutEngine } from './audio.js';
import { Midi } from './midi.js';
import { Keyboard, computerKeyToMidi } from './keyboard.js';
import { DEFAULTS } from './model.js';
import { ProgressStore } from './store.js';

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => `${Math.round(x * 100)} %`;
/** What the user sees for an item: raw hits for the first few answers, then recent (last 10) accuracy. */
const itemShown = (st) => {
  if (!st?.n) return { text: 'nuevo', acc: 0 };
  const last = st.hist.slice(-10); const acc = last.reduce((a, b) => a + b, 0) / last.length;
  return { text: last.length < 4 ? `${last.reduce((a, b) => a + b, 0)}/${last.length}` : pct(acc), acc };
};

// ───────────────────────── persistence ─────────────────────────
const notice = (id, message) => { const el = $(id); el.textContent = message; el.classList.toggle('hidden', !message); };
const store = new ProgressStore((message) => notice('#save-notice', message));
const S = () => store.data.settings;

// ───────────────────────── sound ─────────────────────────
const sound = {
  pianoteq: new PianoteqEngine((e) => {
    notice('#sound-notice', `Se interrumpió Pianoteq (${e.message}). Recuperando el sonido…`);
    recoverSound();
  }),
  samples: null,
  samplesLoading: null,
  clavinova: null,
  current: null,
  name: '',
  problem: '', // why the chosen output could not be used (shown in the pill)
  irs: [], // available speaker corrections [{url, name, builtin}]
  async loadIrs() {
    try {
      const r = await fetch('/api/ir'); if (!r.ok) throw new Error(`HTTP ${r.status}`);
      this.irs = await r.json();
    } catch (e) { notice('#sound-notice', `No se pudieron consultar las correcciones (${e.message}).`); }
    return this.irs;
  },
  loadSamples() {
    if (!this.samplesLoading) {
      this.samples ??= new SampleEngine();
      this.samples.volume = S().volume;
      this.samples.loaded = this.samples.buffers.size;
      this.samplesLoading = this.samples.load([...Array(49)].map((_, i) => 36 + i), () => updatePills()).catch((e) => {
        this.samplesLoading = null; notice('#sound-notice', `No se pudo cargar el sonido: ${e.message}`); throw e;
      });
    }
    return this.samplesLoading;
  },
  outputs: [],
  /** Audio outputs with labels. Labels need the microphone permission (granted in the app's Edge profile). */
  async listOutputs(ask = false) {
    let devs = await navigator.mediaDevices.enumerateDevices();
    if (ask && !devs.some((d) => d.kind === 'audiooutput' && d.label)) {
      try { (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((t) => t.stop()); } catch {}
      devs = await navigator.mediaDevices.enumerateDevices();
    }
    this.outputs = devs.filter((d) => d.kind === 'audiooutput' && d.label && !['default', 'communications'].includes(d.deviceId));
    return this.outputs;
  },
  /** The piano's audio output: the one chosen by name, else the first one that looks like the Clavinova. */
  pianoDevice() {
    const s = S();
    return this.outputs.find((o) => s.pianoOut && o.label === s.pianoOut) ?? this.outputs.find((o) => /clavinova|yamaha/i.test(o.label));
  },
  choose() {
    const previous = this.choosing ?? Promise.resolve();
    const next = previous.catch(() => {}).then(() => this._choose());
    this.choosing = next;
    return next;
  },
  async _choose() {
    const s = S();
    this.problem = '';
    if (s.output === 'piano-internal') {
      const out = midi.findOutput();
      if (out) { this.clavinova = new MidiOutEngine(out); this.current = this.clavinova; this.name = 'Clavinova'; return; }
      this.problem = 'El Clavinova no está conectado por MIDI: suena por el PC hasta que lo enciendas.';
    }
    if (s.output === 'piano') {
      await this.listOutputs(false).catch((e) => { this.problem = `No se pudieron consultar las salidas (${e.message}).`; });
      const dev = this.pianoDevice();
      if (dev) {
        await this.loadSamples();
        try {
          await this.samples.setSink(dev.deviceId);
          try { await this.samples.setCorrection(s.correction); } catch (e) { this.problem = `No se pudo cargar la corrección (${e.message}); suena sin corregir.`; await this.samples.setCorrection(''); }
          this.current = this.samples; this.name = 'Clavinova'; return;
        } catch (e) { this.problem = `No se pudo usar la salida "${dev.label}" (${e.name}).`; }
      } else this.problem = 'No encuentro la salida de audio del Clavinova (¿está apagado o deshabilitado en Windows?). Suena por el PC mientras tanto.';
    }
    // PC / headphones: default Windows output, never the piano's room correction
    if (this.samples) { await this.samples.setSink(''); await this.samples.setCorrection(''); }
    if (s.engine !== 'samples') {
      await this.pianoteq.refresh();
      if (this.pianoteq.ready) { this.current = this.pianoteq; this.name = 'Pianoteq'; return; }
    }
    await this.loadSamples();
    this.current = this.samples; this.name = 'Muestras';
  },
  /** Effective output right now: 'pc' | 'piano' | 'piano-internal'. */
  get where() { return this.current === this.clavinova ? 'piano-internal' : this.name === 'Clavinova' ? 'piano' : 'pc'; },
  async play(events) {
    if (!this.current) throw new Error('No hay un motor de sonido preparado');
    const generation = this.playGeneration = (this.playGeneration ?? 0) + 1;
    const engine = this.current;
    await engine.stopAll(false);
    if (generation !== this.playGeneration || engine !== this.current) return { endsIn: 0, cancelled: true };
    return engine.play(events);
  },
  stop() {
    this.playGeneration = (this.playGeneration ?? 0) + 1;
    return Promise.resolve(this.current?.stopAll()).catch((e) => notice('#sound-notice', `No se pudo detener el motor: ${e.message}`));
  },
  /** A note from the on-screen/computer keyboard (the real piano makes its own sound). */
  tap(n) { this.current?.play([{ t: 0, notes: [n], dur: 0.9, vel: 0.9 }]).catch?.((e) => notice('#sound-notice', e.message)); },
  /** Monitoring: what is played on the piano also sounds through the app's engine. */
  live(bytes) {
    const on = this.where === 'piano' ? S().monitorPiano : this.where === 'pc' && S().monitor;
    if (S().pedalControls && (bytes[0] & 0xf0) === 0xb0 && [66, 67].includes(bytes[1])) return;
    if (on && this.current?.live) {
      try { this.current.live(bytes); } catch (e) { notice('#sound-notice', `Monitorización interrumpida: ${e.message}`); }
    }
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
      ? '<b>No encuentro el piano.</b> Enciende el Clavinova (se apaga solo tras un rato sin uso) y comprueba el cable USB; se detecta automáticamente. Mientras tanto puedes responder con el ratón sobre el teclado de la pantalla o con el teclado del ordenador (filas <kbd>Z</kbd>…<kbd>M</kbd> y <kbd>Q</kbd>…<kbd>U</kbd>).'
      : m === 'denied' ? '<b>El navegador no tiene permiso para usar MIDI.</b> Pulsa el icono del candado junto a la dirección y permite "Dispositivos MIDI"; después recarga.'
      : m === 'init' ? '<b>MIDI pendiente de autorización.</b> Si el navegador lo solicita, permite el piano. Mientras tanto puedes usar el teclado de la pantalla.'
      : '<b>Este navegador no soporta Web MIDI.</b> Usa Microsoft Edge o Google Chrome.';
  }
  let txt = sound.name || 'Preparando sonido…', cls = 'ok';
  if (!sound.current) cls = 'warn';
  else if (sound.current === sound.pianoteq) txt = `Pianoteq · SK-EX${sound.pianoteq.info.bufferMs ? ` · búfer ${sound.pianoteq.info.bufferMs} ms` : ''}`;
  else if (sound.current === sound.samples) {
    const s = sound.samples;
    if (!s.ready) txt = `Cargando sonido ${s.loaded}/${s.total || 88}`;
    else if (sound.where === 'piano') txt = `SK-EX · ${s.correction ? 'corrección: ' + irLabel(s.correction) : 'sin corrección'}`;
    else { txt = 'Muestras SK-EX'; cls = S().engine === 'samples' ? 'ok' : 'warn'; }
  } else if (sound.current === sound.clavinova) txt = 'Sonido propio del Clavinova';
  if (sound.problem) cls = 'warn';
  notice('#sound-notice', sound.problem || (sound.current === sound.samples && S().engine !== 'samples' && sound.where === 'pc'
    ? `Pianoteq no disponible: ${sound.pianoteq.info.reason || sound.pianoteq.state}. Ahora suenan muestras; se reintentará automáticamente.` : ''));
  ps.className = `pill ${cls}`;
  ps.querySelector('span').textContent = txt;
  ps.title = sound.problem || (sound.current === sound.samples && sound.where === 'pc' && S().engine !== 'samples'
    ? `Pianoteq no disponible: ${sound.pianoteq.info.reason || sound.pianoteq.state}. Haz clic para reintentar.` : 'Sonido');
  document.querySelectorAll('#out-switch [data-output]').forEach((b) => {
    const on = b.dataset.output === (S().output === 'pc' ? 'pc' : 'piano');
    b.classList.toggle('on', on); b.setAttribute('aria-checked', on);
  });
}
const irLabel = (url) => (sound.irs.find((i) => i.url === url)?.name ?? decodeURIComponent(url.split('/').pop()).replace(/\.wav$/i, '')).replace(/ \(.*\)$/, '');

// ───────────────────────── navigation ─────────────────────────
function show(id) {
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
  $('#cards').innerHTML = Object.values(EXERCISES).map((ex, i) => {
    const es = d.exercises[ex.id]; const items = ex.levels[es.level].items;
    const ms = masteryStatus(es, items);
    const all = ex.levels.at(-1).items;
    return `<div class="card">
      <span class="tag">${i === 0 ? 'Recomendado para empezar' : ex.id === 'absolute' ? 'Memoria de notas · opcional' : 'Oído y teclado'}</span>
      <h2>${ex.title}</h2>
      <p>${ex.subtitle}</p>
      <div class="chips">${[...all].sort((a, b) => a - b).map((it) => `<span class="chip ${items.includes(it) ? '' : 'locked'}">${ex.itemLabel(it, sys)}</span>`).join('')}</div>
      <div class="meta"><span>Nivel ${es.level + 1} de ${ex.levels.length}: ${ex.levelLabel(es.level, sys)}</span><span>${es.total ? pct(es.correct / es.total) + ' global' : 'Sin empezar'}</span></div>
      <div class="bar" title="Dominio del nivel actual"><div style="width:${Math.round(ms.progress * 100)}%"></div></div>
      <p class="small">${items.filter((it) => es.items[it]?.due && es.items[it].due <= Date.now()).length} elementos programados para repasar · ${ms.answered}/${ms.needed} respuestas sin ayuda</p>
      <button class="primary" data-start="${ex.id}">${es.total ? 'Continuar' : 'Empezar'}</button>
    </div>`;
  }).join('');
  document.querySelectorAll('[data-start]').forEach((b) => b.addEventListener('click', () => trainer.start(b.dataset.start)));
}

// ───────────────────────── trainer ─────────────────────────
const trainer = {
  active: false,
  ex: null, es: null, session: null, q: null,
  phase: 'idle', // playing | answering | resolving | confirm | overlay | idle
  token: 0,

  get items() { return this.ex.levels[this.es.level].items; },

  async start(id) {
    if (this.active) this.finish();
    const tok = ++this.token;
    this.chordNotes?.clear(); this.chordLocked = false;
    this.q = null; this.session = null;
    this.active = true; this.phase = 'playing';
    try { await sound.choose(); } catch (e) { if (tok === this.token) { this.active = false; notice('#sound-notice', e.message); } return; }
    if (tok !== this.token) return;
    updatePills();
    this.ex = EXERCISES[id]; this.es = store.data.exercises[id];
    this.es.introduced ??= [];
    this.session = { started: Date.now(), n: 0, ok: 0, answers: [], lastItems: [], rts: [], levelStart: this.es.level };
    const session = this.session;
    this.active = true;
    show('practice');
    $('#p-title').textContent = this.ex.title;
    $('#btn-pause').textContent = 'Pausa · P';
    $('#btn-context').classList.toggle('hidden', !this.ex.hasContext);
    kb.clearMarks();
    this.renderHead();
    const fresh = this.items.filter((it) => !this.es.introduced.includes(it));
    if (fresh.length) await this.introduce(fresh, this.es.total === 0);
    if (this.active && this.session === session) this.next();
  },

  logSession() {
    const s = this.session;
    if (s?.n && !s.logged) {
      store.data.sessions.push({ ex: this.ex.id, date: new Date().toISOString(), n: s.n, ok: s.ok, sec: Math.round((Date.now() - s.started) / 1000), level: s.levelStart, endLevel: this.es.level });
      if (store.data.sessions.length > 500) store.data.sessions.shift();
      s.logged = true;
    }
  },
  finish() {
    if (!this.active) return;
    this.active = false; this.token++; this.phase = 'idle';
    clearTimeout(this.chordTimer); clearTimeout(this.pedalTimer); this.chordNotes?.clear();
    this._overlayDone?.(false); this._overlayDone = null;
    sound.stop(); $('#overlay').classList.add('hidden');
    this.logSession();
    store.save(true);
  },

  renderHead() {
    const sys = S().notation; const s = this.session;
    $('#p-level').textContent = `· Nivel ${this.es.level + 1}: ${this.ex.levelLabel(this.es.level, sys)}`;
    $('#p-count').textContent = `${s.n} / ${S().sessionLength}`;
    $('#p-acc').textContent = s.n ? `${pct(s.ok / s.n)} acierto` : '';
    $('#p-session-bar').style.width = `${Math.min(100, (100 * s.n) / S().sessionLength)}%`;
    const ms = masteryStatus(this.es, this.items);
    $('#p-level-bar').style.width = `${Math.round(ms.progress * 100)}%`;
    $('#p-items').innerHTML = [...this.items].sort((a, b) => a - b).map((it) =>
      `<div class="item" data-item="${it}">${this.ex.itemLabel(it, sys)}<small>${itemShown(this.es.items[it]).text}</small></div>`).join('');
  },

  flashItem(item, cls) {
    const el = document.querySelector(`.item[data-item="${item}"]`);
    if (el) { el.classList.add(cls); setTimeout(() => el.classList.remove(cls), 900); }
  },

  setPrompt(text) { $('#p-prompt').textContent = text; },
  setFeedback(text, cls = '') {
    const f = $('#p-feedback'); f.textContent = text; f.className = `feedback ${cls}`;
    if (text) { void f.offsetWidth; f.classList.add('pop'); }
  },

  /** Play events and resolve when they finish (or if the question was superseded). */
  async play(events, tok = this.token) {
    if (tok !== this.token || !this.active) return false;
    const { endsIn } = await sound.play(events);
    await sleep(endsIn * 1000);
    return tok === this.token;
  },

  async next() {
    if (!this.active) return;
    const tok = ++this.token;
    this.chordNotes?.clear(); this.chordLocked = false;
    if (sound.current === sound.samples && sound.pianoteq.ready && !argsNoRetry()) {
      try { await sound.choose(); updatePills(); }
      catch (e) { if (tok === this.token) { notice('#sound-notice', e.message); this.phase = 'paused'; } return; }
      if (tok !== this.token || !this.active) return;
    }
    if (this.session.n >= S().sessionLength && !this.session.extended) return this.summary();
    kb.clearMarks(); this.setFeedback('');
    const ex = this.ex; const s = this.session;
    const ctx = { settings: S(), session: s, rand: Math.random, items: this.items, pick: (items) => pickItem(this.es, items, Math.random, s.lastItems) };
    const q = ex.newQuestion(ctx);
    this.q = { ...q, attempts: 0, recorded: false };
    s.lastItems.push(q.item); if (s.lastItems.length > 5) s.lastItems.shift();
    $('#p-context').textContent = ex.contextText(q, S().notation);
    const withContext = ex.hasContext && (S().contextMode === 'always' || q.keyChanged || s.n === 0);
    let { events, targetAt } = ex.questionScript(q, { withContext });
    if (ex.washScript && S().wash && s.n > 0) {
      const w = ex.washScript(Math.random);
      events = [...w, ...events.map((e) => ({ ...e, t: e.t + 1.0 }))]; targetAt += 1.0;
    }
    this.phase = 'playing';
    this.setPrompt(withContext ? 'Escucha la cadencia…' : 'Escucha…');
    let playback;
    try { playback = await sound.play(events); }
    catch (e) { if (tok === this.token) { notice('#sound-notice', `No se pudo reproducir la pregunta: ${e.message}`); this.phase = 'paused'; } return; }
    await sleep((targetAt + (playback.targetLead ?? 0)) * 1000 + (sound.current.outputLatency ?? 0) * 1000);
    if (tok !== this.token) return;
    this.q.t0 = performance.now();
    this.phase = 'answering';
    this.setPrompt(ex.prompt ?? (ex.hasContext ? '¿Qué grado es? Tócalo en el piano' : S().exactOctave ? 'Toca la nota en su octava exacta' : '¿Qué nota es? Tócala en el piano'));
  },

  /** Replay just the target (or with the cadence). */
  repeat(withContext = false) {
    if (!this.active || !this.q || !['answering', 'confirm'].includes(this.phase)) return;
    this.q.assisted = true;
    const { events } = this.ex.questionScript(this.q, { withContext: withContext && this.ex.hasContext });
    if (withContext) {
      // keep answering enabled; the answer clock is not reset (honest reaction times)
      sound.play(events).catch((e) => notice('#sound-notice', e.message));
    } else sound.play([{ t: 0, notes: this.q.targets ?? [this.q.target], dur: 1.6, vel: 1 }]).catch((e) => notice('#sound-notice', e.message));
  },

  record(ok, answer) {
    if (this.q.recorded) return;
    this.q.recorded = true;
    const rt = performance.now() - this.q.t0;
    recordAnswer(this.es, { item: this.q.item, answer, ok, rtMs: ok ? rt : NaN, assisted: !!this.q.assisted });
    const s = this.session; s.n++; if (ok) { s.ok++; if (!this.q.assisted) s.rts.push(rt); }
    s.answers.push({ item: this.q.item, ok, answer, rt });
    const day = (store.data.daily[todayKey()] ??= { n: 0, ok: 0 });
    day.n++; if (ok) day.ok++;
    store.save();
    this.renderHead();
  },

  async onNote(n) {
    if (!this.active) return;
    if (this.ex?.inputMode === 'chord') {
      if (!['answering', 'confirm'].includes(this.phase)) return;
      this.chordNotes ??= new Set();
      this.chordNotes.add(n);
      clearTimeout(this.chordTimer);
      if (this.chordNotes.size >= 3 && !this.chordLocked) {
        const tok = this.token;
        this.chordTimer = setTimeout(() => {
          if (tok !== this.token || this.chordNotes.size < 3) return;
          this.chordLocked = true;
          this.answer([...this.chordNotes]);
        }, 160);
      }
      return;
    }
    return this.answer(n);
  },
  onRelease(n) {
    this.chordNotes?.delete(n);
    if (!this.chordNotes?.size) this.chordLocked = false;
  },
  async answer(n) {
    if (!this.active) return;
    const q = this.q; const ex = this.ex; const sys = S().notation;
    const notes = Array.isArray(n) ? n : [n];
    if (this.phase === 'confirm') {
      if (ex.evaluate(q, n).ok) { kb.clearMarks(); notes.forEach((note) => kb.mark(note, 'ok')); this.phase = 'resolving'; await this.afterCorrect(); }
      return;
    }
    if (this.phase !== 'answering') return;
    const r = ex.evaluate(q, n);
    kb.clearMarks();
    if (r.ok) {
      this.record(true, r.answer);
      this.phase = 'resolving';
      notes.forEach((note) => kb.mark(note, 'ok', ex.itemLabel(r.answer, sys)));
      const first = q.attempts === 0;
      this.setFeedback(`${first ? '✓ ' : ''}${ex.describe(q, sys)}`, 'ok');
      this.setPrompt(first ? pick(['¡Correcto!', '¡Bien!', '¡Exacto!', '¡Eso es!']) : 'Ahora sí');
      this.flashItem(q.item, 'flash-ok');
      await this.afterCorrect();
    } else {
      this.record(false, r.answer);
      q.attempts++;
      notes.forEach((note) => kb.mark(note, 'bad', ex.itemLabel(r.answer, sys)));
      this.flashItem(r.answer, 'flash-bad');
      this.setFeedback(`✗ ${ex.answerText(q, n, sys)}`, 'bad');
      if (q.attempts >= 3) return this.reveal();
      this.setPrompt('No es esa. Escucha otra vez y prueba de nuevo');
      const tok = this.token;
      await sleep(450);
      if (tok === this.token && this.phase === 'answering') sound.play([{ t: 0, notes: q.targets ?? [q.target], dur: 1.4, vel: 1 }]).catch((e) => notice('#sound-notice', e.message));
    }
  },

  async reveal() {
    if (!this.active || !['answering'].includes(this.phase)) return;
    const q = this.q; const ex = this.ex; const sys = S().notation;
    this.record(false, undefined);
    this.phase = 'confirm';
    kb.clearMarks(); (q.targets ?? [q.target]).forEach((n) => kb.mark(n, 'target', ex.itemLabel(q.item, sys)));
    this.setFeedback(`Era ${ex.describe(q, sys)}`, 'reveal');
    this.setPrompt('Tócala tú para fijarla (o pulsa Enter para seguir)');
    this.flashItem(q.item, 'flash-ok');
    const tok = this.token;
    sound.play([{ t: 0, notes: q.targets ?? [q.target], dur: 1.4, vel: 1 }]).catch((e) => notice('#sound-notice', e.message));
    await sleep(1500);
    if (tok === this.token && this.phase === 'confirm') sound.play([{ t: 0, notes: q.targets ?? [q.target], dur: 1.4, vel: 1 }]).catch((e) => notice('#sound-notice', e.message));
  },

  async afterCorrect() {
    const tok = this.token;
    const res = this.ex.resolutionScript(this.q);
    await sleep(250);
    if (tok !== this.token || !this.active) return;
    if (res.length) { if (!(await this.play(res, tok))) return; }
    await sleep(res.length ? 350 : 700);
    if (tok !== this.token) return;
    if (await this.checkLevelUp()) return;
    if (S().autoNext) this.next();
    else { this.phase = 'idle'; this.setPrompt('Pulsa Enter para la siguiente'); }
  },

  async checkLevelUp() {
    const ms = masteryStatus(this.es, this.items);
    if (!ms.mastered || this.es.level >= this.ex.levels.length - 1) return false;
    setLevel(this.es, this.es.level + 1);
    store.save(true);
    const fresh = this.items.filter((it) => !this.es.introduced.includes(it));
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
      this.phase = 'overlay';
      const title = levelUp ? '¡Nivel superado!' : firstTime ? 'Vamos a empezar' : 'Nueva nota';
      const body = ex.introText ?? (ex.hasContext
        ? `Escucha cómo suena el grado <b>${ex.itemLabel(it, sys)}</b> en la tonalidad, y hacia dónde tiende a resolver.`
        : `Escucha la nota <b>${ex.itemLabel(it, sys)}</b> en varias octavas. Fíjate en su "color", no en lo aguda o grave que suena.`);
      overlay(`<h2>${title}</h2>${levelUp ? '<p>Añadimos:</p>' : ''}<div class="big">${ex.itemLabel(it, sys)}</div><p>${body}</p><p><button class="primary" id="ov-go">Continuar <kbd>Enter</kbd></button> <button id="ov-replay">↻ Otra vez</button></p>`);
      const playIntro = () => { sound.play(ex.introScript(it, { settings: S() })).catch((e) => notice('#sound-notice', e.message)); };
      playIntro();
      $('#ov-replay').onclick = playIntro;
      await new Promise((resolve) => { this._overlayDone = resolve; $('#ov-go').onclick = resolve; });
      this._overlayDone = null;
      if (tok !== this.token || !this.active) return;
      sound.stop();
      if (!this.es.introduced.includes(it)) this.es.introduced.push(it);
    }
    $('#overlay').classList.add('hidden');
    store.save();
  },

  summary() {
    this.logSession(); store.save(true); sound.stop();
    this.phase = 'idle';
    const s = this.session; const sys = S().notation; const ex = this.ex;
    const per = {};
    for (const a of s.answers) { const p = (per[a.item] ??= { n: 0, ok: 0 }); p.n++; if (a.ok) p.ok++; }
    const worst = Object.entries(per).filter(([, p]) => p.ok < p.n).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).slice(0, 3);
    const mt = median(s.rts);
    overlay(`<h2>Sesión completada</h2>
      <div class="kpis"><div class="kpi"><b>${s.n}</b><span>preguntas</span></div><div class="kpi"><b>${pct(s.ok / s.n)}</b><span>acierto</span></div><div class="kpi"><b>${Number.isFinite(mt) ? (mt / 1000).toFixed(1) + ' s' : '–'}</b><span>mediana de respuesta</span></div></div>
      ${this.es.level > s.levelStart ? `<p>Has subido ${this.es.level - s.levelStart} nivel(es). 🎉</p>` : ''}
      ${worst.length ? `<p class="muted">A repasar: ${worst.map(([it]) => `<b>${ex.itemLabel(+it, sys)}</b>`).join(', ')}</p>` : '<p class="muted">¡Sin fallos!</p>'}
      <p><button class="primary" id="ov-more">Otras ${S().sessionLength} <kbd>Enter</kbd></button> <button id="ov-end">Terminar</button></p>`);
    this.phase = 'overlay';
    const more = () => { if (!this.active || this.phase !== 'overlay') return; this._overlayDone = null; s.logged = false; s.n = 0; s.ok = 0; s.answers = []; s.rts = []; s.started = Date.now(); s.levelStart = this.es.level; $('#overlay').classList.add('hidden'); this.renderHead(); this.next(); };
    this._overlayDone = more;
    $('#ov-more').onclick = more;
    $('#ov-end').onclick = () => { this.finish(); show('home'); };
  },
  pause() {
    if (!this.active || !this.q || this.phase === 'overlay') return;
    if (this.phase === 'paused') return this.resumeQuestion();
    this.resumePhase = this.phase === 'confirm' ? 'confirm' : 'answering';
    this.token++; this.phase = 'paused'; clearTimeout(this.chordTimer); clearTimeout(this.pedalTimer); this.chordNotes?.clear();
    sound.stop(); this.setPrompt('En pausa · pedal central o P para continuar');
    $('#btn-pause').textContent = 'Continuar · P';
  },
  async resumeQuestion() {
    const q = this.q; if (!q || !this.active) return;
    const tok = ++this.token;
    this.phase = 'playing'; q.assisted = true;
    try { await sound.choose(); await this.play(this.ex.questionScript(q, { withContext: this.ex.hasContext }).events, tok); }
    catch (e) { if (tok === this.token) { this.phase = 'paused'; notice('#sound-notice', e.message); } return; }
    if (tok !== this.token || !this.active) return;
    this.phase = this.resumePhase ?? (q.attempts >= 3 ? 'confirm' : 'answering');
    this.setPrompt(this.ex.prompt ?? 'Toca la respuesta en el piano');
    $('#btn-pause').textContent = 'Pausa · P';
  },
};

function overlay(html) { $('#overlay-card').innerHTML = html; $('#overlay').classList.remove('hidden'); }
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

// ───────────────────────── inputs ─────────────────────────
function noteOn(n, source) {
  kb.down(n);
  if (source === 'screen') sound.tap(n);
  if (trainer.phase === 'overlay') return;
  trainer.onNote(n);
}
function noteOff(n) { kb.up(n); trainer.onRelease(n); }

midi.addEventListener('noteon', (e) => noteOn(e.detail.note, e.detail.source));
midi.addEventListener('noteoff', (e) => noteOff(e.detail.note));
midi.addEventListener('raw', (e) => sound.live(e.detail.data));
midi.addEventListener('pedal', (e) => {
  // The damper (CC64) is ignored on purpose: pianists press it out of habit while answering.
  const { cc, down } = e.detail; if (!S().pedalControls || cc === 64) return;
  if (cc === 67 && down) trainer.repeat(false);
  if (cc !== 66) return;
  clearTimeout(trainer.pedalTimer);
  if (down) {
    trainer.pedalLong = false;
    if (!trainer.active) {
      trainer.pedalLong = true;
      if ($('#home').classList.contains('active')) trainer.start(store.data.sessions.at(-1)?.ex ?? 'functional');
    } else if (trainer.phase === 'overlay') { trainer.pedalLong = true; trainer._overlayDone?.(); }
    else if (trainer.phase === 'paused' || trainer.phase === 'idle') { trainer.pedalLong = true; trainer.phase === 'paused' ? trainer.resumeQuestion() : trainer.next(); }
    else {
      const tok = trainer.token;
      trainer.pedalTimer = setTimeout(() => { if (tok !== trainer.token) return; trainer.pedalLong = true; trainer.reveal(); }, 800);
    }
  } else if (!trainer.pedalLong) trainer.repeat(true);
});
midi.addEventListener('status', updatePills);
midi.addEventListener('disconnect', () => { sound.stop(); if (trainer.active && trainer.phase !== 'paused') trainer.pause(); });

const held = new Set();
window.addEventListener('keydown', (e) => {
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
window.addEventListener('pagehide', () => { trainer.finish(); store.cache(); sound.stop(); });

$('#btn-exit').onclick = () => { trainer.finish(); show('home'); };
$('#btn-repeat').onclick = () => trainer.repeat(false);
$('#btn-context').onclick = () => trainer.repeat(true);
$('#btn-pause').onclick = () => trainer.pause();
$('#btn-panic').onclick = () => { sound.stop(); if (trainer.active && trainer.phase !== 'paused') trainer.pause(); };
$('#btn-reveal').onclick = () => (trainer.phase === 'confirm' ? (trainer.phase = 'resolving', trainer.afterCorrect()) : trainer.reveal());
$('#pill-sound').onclick = async () => { if (sound.where === 'pc' && sound.current !== sound.pianoteq && S().engine !== 'samples') { await sound.pianoteq.retry(); setTimeout(async () => { await sound.choose(); updatePills(); }, 4000); } };

// ───────────────────────── stats ─────────────────────────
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
    const es = d.exercises[ex.id]; const active = ex.levels[es.level].items;
    const all = [...ex.levels.at(-1).items].sort((a, b) => a - b);
    const recentSessions = d.sessions.filter((s) => s.ex === ex.id && s.n > 0).slice(-6);
    html += `<h3>${ex.title} — nivel ${es.level + 1}/${ex.levels.length}</h3>`;
    if (recentSessions.length) html += `<p class="muted small">Sesiones recientes. Compara sesiones del mismo nivel: una dificultad nueva puede bajar el acierto sin indicar pérdida de aprendizaje.</p>
      <table class="session-history"><thead><tr><th>Fecha</th><th>Nivel</th><th>Preguntas</th><th>Acierto inicial*</th></tr></thead><tbody>${recentSessions.map((s) =>
        `<tr><td>${new Date(s.date).toLocaleDateString('es-ES')}</td><td>${s.level + 1}${s.endLevel > s.level ? '–' + (s.endLevel + 1) : ''}</td><td>${s.n}</td><td>${pct(s.ok / s.n)}</td></tr>`).join('')}</tbody></table><p class="muted small">* Incluye preguntas con ayuda. El dominio del nivel usa solo respuestas sin ayuda.</p>`;
    html += '<div class="rows">' + all.map((it) => {
      const st = es.items[it]; const sh = itemShown(st);
      const rt = median(st?.rt ?? []);
      return `<div class="row ${active.includes(it) ? '' : 'locked'}"><b>${ex.itemLabel(it, sys)}</b><div class="bar"><div style="width:${sh.acc * 100}%"></div></div><span class="muted small">${st?.n ? `${sh.text} · ${Number.isFinite(rt) ? (rt / 1000).toFixed(1) + ' s' : '–'} · ${st.n}×` : '—'}</span></div>`;
    }).join('') + '</div>';
    const conf = Object.entries(es.confusions).sort((a, b) => b[1] - a[1]).slice(0, 8);
    if (conf.length) html += `<p class="muted small">Confusiones más frecuentes (sonaba → respondiste):</p><div class="confusions">${conf.map(([k, v]) => { const [a, b] = k.split('>').map(Number); return `<span class="chip">${ex.itemLabel(a, sys)} → ${ex.itemLabel(b, sys)} ×${v}</span>`; }).join('')}</div>`;
  }
  $('#stats-body').innerHTML = html;
}

// ───────────────────────── settings ─────────────────────────
function renderSettings() {
  const f = $('#settings-form'); const s = S();
  $('#sel-fixedKey').innerHTML = Object.entries(TONICS).map(([k, t]) => `<option value="${k}">${pcName(t, s.notation)} mayor</option>`).join('');
  f.dataset.output = s.output;
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
  const auto = sound.outputs.find((o) => /clavinova|yamaha/i.test(o.label));
  const outs = sound.outputs.map((o) => o.label);
  if (s.pianoOut && !outs.includes(s.pianoOut)) outs.push(s.pianoOut);
  $('#sel-sink').innerHTML = `<option value="">Automática${auto ? ` (${esc(auto.label)})` : ' (no encontrada)'}</option>` + outs.map((l) => `<option value="${esc(l)}">${esc(l)}</option>`).join('');
  $('#sel-ir').innerHTML = '<option value="">Ninguna</option>' + sound.irs.map((i) => `<option value="${esc(i.url)}">${esc(i.name)}</option>`).join('');
  $('#btn-ir-del').disabled = !sound.irs.find((i) => i.url === s.correction && !i.builtin);
  $('#sink-info').innerHTML = sound.where === 'piano' && !sound.problem
    ? 'Las preguntas suenan con el mismo SK-EX renderizado por Pianoteq, enviado a los altavoces del piano y corregido con tu medición de REW. Puedes añadir otras correcciones (archivo WAV de respuesta al impulso, como los que exporta REW).'
    : !sound.outputs.length
      ? 'Pulsa "Buscar" para ver las salidas de audio.'
      : auto ? (sound.problem || '')
      : 'No aparece la salida del Clavinova. Comprueba que está encendido. Si sigue sin salir, Windows la tiene deshabilitada: <i>Configuración → Sistema → Sonido → Todos los dispositivos de sonido → Line (Clavinova)</i> → "Permitir", y pulsa "Buscar". (Si Cantabile está usando el ASIO del Yamaha, ciérralo antes.)';
  for (const el of f.elements) { if (!el.name) continue; if (el.type === 'checkbox') el.checked = !!s[el.name]; else el.value = s[el.name]; }
  const pi = sound.pianoteq.info;
  $('#engine-info').textContent = pi.state === 'ready'
    ? `Pianoteq activo: ${pi.preset} → ${pi.device} (búfer ${pi.bufferMs} ms).`
    : `Pianoteq no disponible: ${pi.reason || pi.state || 'desconocido'}.`;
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
  if (el.name === 'volume' && sound.samples) sound.samples.volume = s.volume;
  if (el.name === 'notation') renderSettings();
  if (['output', 'engine', 'pianoOut', 'correction'].includes(el.name)) await applySound();
  store.save();
});
async function applySound() {
  const revision = sound.switchRevision = (sound.switchRevision ?? 0) + 1;
  sound.switching = true;
  const practising = trainer.active && trainer.q && trainer.phase !== 'overlay';
  if (practising && trainer.phase !== 'paused') trainer.pause();
  await sound.stop();
  try { await sound.choose(); }
  catch (e) {
    if (revision === sound.switchRevision) sound.switching = false;
    notice('#sound-notice', `No se pudo preparar la salida: ${e.message}`); return false;
  }
  if (revision !== sound.switchRevision) return false;
  sound.switching = false;
  updatePills();
  if ($('#settings').classList.contains('active')) renderSettings();
  return true;
}
document.querySelectorAll('#out-switch [data-output]').forEach((b) => b.onclick = async () => {
  if (S().output === b.dataset.output) return;
  S().output = b.dataset.output; store.save();
  if (!(await applySound()) || trainer.active) return;
  // short audible confirmation of where the sound now comes from
  sound.play([{ t: 0, notes: [60, 64, 67], dur: 0.8, vel: 0.6 }]).catch((e) => notice('#sound-notice', e.message));
});
$('#btn-sinks').onclick = async () => { await sound.listOutputs(true); await applySound(); };
$('#btn-ir-add').onclick = () => $('#file-ir').click();
$('#file-ir').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const info = $('#sink-info');
  try {
    if (file.size > 50e6) throw new Error('el archivo supera 50 MB');
    const data = await file.arrayBuffer();
    // validate it really is a usable impulse response before keeping it
    const ir = await new OfflineAudioContext(2, 1, 44100).decodeAudioData(data.slice(0)).catch(() => { throw new Error('no es un archivo de audio WAV válido'); });
    if (ir.duration > 10) throw new Error('dura más de 10 s; no parece una respuesta al impulso');
    const r = await fetch(`/api/ir?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: data });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error);
    sound.irs = j.list; S().correction = j.url; store.save();
    await applySound();
  } catch (err) { info.textContent = `No se pudo añadir "${file.name}": ${err.message}`; }
};
$('#btn-ir-del').onclick = async () => {
  const ir = sound.irs.find((i) => i.url === S().correction && !i.builtin);
  if (!ir || !confirm(`¿Quitar la corrección "${ir.name}"?`)) return;
  try {
    const r = await fetch(`/api/ir?name=${encodeURIComponent(ir.name)}`, { method: 'DELETE' });
    const j = await r.json(); if (!r.ok) throw new Error(j.error);
    sound.irs = j; S().correction = DEFAULTS.correction; store.save();
    await applySound();
  } catch (e) { $('#sink-info').textContent = `No se pudo quitar la corrección: ${e.message}`; }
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
  kb = new Keyboard($('#kb'), { low: 36, high: 96, onPress: (n) => midi.simulate('noteon', { note: n, vel: 90 }), onRelease: (n) => midi.simulate('noteoff', { note: n }) });
  midi.init().then(updatePills);
  await sound.loadIrs();
  show('home');
  try { await sound.choose(); } catch (e) { notice('#sound-notice', e.message); }
  if (sound.current !== sound.samples) setTimeout(() => sound.loadSamples().catch((e) => console.warn('Fallback unavailable', e.message)), 3000);
  updatePills();
  // the Clavinova (and its audio output) appears/disappears when it is switched on/off
  const recheck = async () => {
    if (recovering) return;
    const old = sound.current;
    await sound.pianoteq.refresh();
    if (old === sound.pianoteq && !sound.pianoteq.ready) return recoverSound();
    if (!argsNoRetry() && sound.pianoteq.state === 'unavailable') await sound.pianoteq.retry().catch((e) => notice('#sound-notice', `Reintento fallido: ${e.message}`));
    if (trainer.active && trainer.phase !== 'paused') return;
    await recoverSound();
  };
  navigator.mediaDevices.addEventListener?.('devicechange', () => setTimeout(recheck, 500));
  midi.addEventListener('status', () => { if (S().output === 'piano-internal') recheck(); });
  // Pianoteq may still be starting: re-check a few times
  for (let i = 0; i < 20 && sound.pianoteq.state === 'starting'; i++) { await sleep(1000); if (!trainer.active) { await sound.choose(); updatePills(); } }
  setInterval(() => {
    fetch('/api/heartbeat').then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); store.flush(); })
      .catch((e) => notice('#save-notice', `Servidor desconectado (${e.message}). El progreso sigue en la copia local.`));
  }, 10000);
  setInterval(() => { if (S().engine !== 'samples' || S().output !== 'pc') recheck(); }, 15000);
}
const argsNoRetry = () => S().engine === 'samples' || S().output !== 'pc';
$('#btn-diagnostics').onclick = async () => {
  try {
    const r = await fetch('/api/diagnostics'); if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = await r.json();
    $('#diagnostics').textContent = JSON.stringify({ ...j, midi: midi.status, effectiveOutput: sound.where, audioContext: sound.samples?.ctx.state, browserLatencyEstimateMs: sound.samples ? Math.round(sound.samples.outputLatency * 1000) : null, progress: store.status || 'Guardado' }, null, 2);
  } catch (e) { $('#diagnostics').textContent = `Diagnóstico no disponible: ${e.message}`; }
};
window.oido = { trainer, midi, sound, store, show }; // debugging & automated tests
window.addEventListener('unhandledrejection', (e) => notice('#sound-notice', `Error inesperado: ${e.reason?.message || e.reason}. Pausa y vuelve a iniciar el ejercicio.`));
boot().catch((e) => notice('#sound-notice', `No se pudo iniciar Oído: ${e.message}`));
