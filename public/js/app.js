import { EXERCISES, TONICS } from './exercises.js';
import { noteName, pcName, pc, median } from './theory.js';
import { emptyExerciseState, recordAnswer, pickItem, masteryStatus, setLevel, itemAccuracy, todayKey, streak } from './progress.js';
import { SampleEngine, PianoteqEngine, MidiOutEngine } from './audio.js';
import { Midi } from './midi.js';
import { Keyboard, computerKeyToMidi } from './keyboard.js';

const $ = (s) => document.querySelector(s);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => `${Math.round(x * 100)} %`;
/** What the user sees for an item: raw hits for the first few answers, then recent (last 10) accuracy. */
const itemShown = (st) => {
  if (!st?.n) return { text: 'nuevo', acc: 0 };
  const last = st.hist.slice(-10); const acc = last.reduce((a, b) => a + b, 0) / last.length;
  return { text: last.length < 4 ? `${last.reduce((a, b) => a + b, 0)}/${last.length}` : pct(acc), acc };
};

const DEFAULTS = {
  output: 'pc', engine: 'auto', volume: 0.8, notation: 'es',
  keyMode: 'fixed', fixedKey: 'C', keyChangeEvery: 8, contextMode: 'always',
  range: 'narrow', sessionLength: 30, wash: false, autoNext: true,
  pianoOut: '', correction: 'ir/clp825-bass-boost.wav', monitor: true, monitorPiano: false,
};
/** Settings written by older versions → current shape. */
function migrateSettings(s) {
  if (s.engine === 'clavinova') { s.output = 'piano-internal'; s.engine = 'auto'; }
  if (s.engine === 'pianoteq') s.engine = 'auto';
  if ('sink' in s) {
    if (s.sink && /clavinova/i.test(s.sinkLabel ?? '')) s.output = 'piano';
    else if (!s.correction) s.correction = DEFAULTS.correction; // '' was the old default (= headphones), not a choice for the piano
    delete s.sink; delete s.sinkLabel;
  }
  return s;
}

// ───────────────────────── persistence ─────────────────────────
const store = {
  data: null,
  async load() {
    let d = null;
    try { d = await (await fetch('/api/progress')).json(); } catch {}
    if (!d) { try { d = JSON.parse(localStorage.getItem('oido-progress')); } catch {} }
    d ??= {};
    d.version = 1;
    d.settings = migrateSettings({ ...DEFAULTS, ...(d.settings ?? {}) });
    d.exercises ??= {};
    for (const id of Object.keys(EXERCISES)) d.exercises[id] = { ...emptyExerciseState(), ...(d.exercises[id] ?? {}) };
    d.daily ??= {};
    d.sessions ??= [];
    this.data = d;
  },
  _t: null,
  save(now = false) {
    clearTimeout(this._t);
    const go = () => {
      const json = JSON.stringify(this.data);
      localStorage.setItem('oido-progress', json);
      fetch('/api/progress', { method: 'PUT', body: json, keepalive: true }).catch(() => {});
    };
    now ? go() : (this._t = setTimeout(go, 800));
  },
};
const S = () => store.data.settings;

// ───────────────────────── sound ─────────────────────────
const sound = {
  pianoteq: new PianoteqEngine(),
  samples: null,
  samplesLoading: null,
  clavinova: null,
  current: null,
  name: '',
  problem: '', // why the chosen output could not be used (shown in the pill)
  irs: [], // available speaker corrections [{url, name, builtin}]
  async loadIrs() { try { this.irs = await (await fetch('/api/ir')).json(); } catch {} return this.irs; },
  loadSamples() {
    if (!this.samplesLoading) {
      this.samples = new SampleEngine();
      this.samples.volume = S().volume;
      this.samplesLoading = this.samples.load([...Array(49)].map((_, i) => 36 + i), () => updatePills());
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
  async choose() {
    const s = S();
    this.problem = '';
    if (s.output === 'piano-internal') {
      const out = midi.findOutput();
      if (out) { this.clavinova = new MidiOutEngine(out); this.current = this.clavinova; this.name = 'Clavinova'; return; }
      this.problem = 'El Clavinova no está conectado por MIDI: suena por el PC hasta que lo enciendas.';
    }
    if (s.output === 'piano') {
      await this.listOutputs(!this._asked).catch(() => {}); this._asked = true;
      const dev = this.pianoDevice();
      if (dev) {
        this.loadSamples();
        try {
          await this.samples.setSink(dev.deviceId);
          try { await this.samples.setCorrection(s.correction); } catch (e) { this.problem = `No se pudo cargar la corrección (${e.message}); suena sin corregir.`; await this.samples.setCorrection(''); }
          this.current = this.samples; this.name = 'Clavinova'; return;
        } catch (e) { this.problem = `No se pudo usar la salida "${dev.label}" (${e.name}).`; }
      } else this.problem = 'No encuentro la salida de audio del Clavinova (¿está apagado o deshabilitado en Windows?). Suena por el PC mientras tanto.';
    }
    // PC / headphones: default Windows output, never the piano's room correction
    if (this.samples) { await this.samples.setSink('').catch(() => {}); await this.samples.setCorrection('').catch(() => {}); }
    if (s.engine !== 'samples') {
      await this.pianoteq.refresh();
      if (this.pianoteq.ready) { this.current = this.pianoteq; this.name = 'Pianoteq'; return; }
    }
    this.loadSamples();
    this.current = this.samples; this.name = 'Muestras';
  },
  /** Effective output right now: 'pc' | 'piano' | 'piano-internal'. */
  get where() { return this.current === this.clavinova ? 'piano-internal' : this.name === 'Clavinova' ? 'piano' : 'pc'; },
  play(events) { this.current.stopAll(); return this.current.play(events); },
  stop() { this.current?.stopAll(); },
  /** A note from the on-screen/computer keyboard (the real piano makes its own sound). */
  tap(n) { this.current.play([{ t: 0, notes: [n], dur: 0.9, vel: 0.9 }]); },
  /** Monitoring: what is played on the piano also sounds through the app's engine. */
  live(bytes) {
    const on = this.where === 'piano' ? S().monitorPiano : this.where === 'pc' && S().monitor;
    if (on && this.current?.live) this.current.live(bytes);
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
      : '<b>Este navegador no soporta Web MIDI.</b> Usa Microsoft Edge o Google Chrome.';
  }
  let txt = sound.name || 'Preparando sonido…', cls = 'ok';
  if (!sound.current) cls = 'warn';
  else if (sound.current === sound.pianoteq) txt = `Pianoteq · SK-EX${sound.pianoteq.info.bufferMs ? ` · ${sound.pianoteq.info.bufferMs} ms` : ''}`;
  else if (sound.current === sound.samples) {
    const s = sound.samples;
    if (!s.ready) txt = `Cargando sonido ${s.loaded}/${s.total || 88}`;
    else if (sound.where === 'piano') txt = `SK-EX · ${s.correction ? 'corrección: ' + irLabel(s.correction) : 'sin corrección'}`;
    else { txt = 'Muestras SK-EX'; cls = S().engine === 'samples' ? 'ok' : 'warn'; }
  } else if (sound.current === sound.clavinova) txt = 'Sonido propio del Clavinova';
  if (sound.problem) cls = 'warn';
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
      <span class="tag">${i === 0 ? 'Recomendado para empezar' : 'Desafío'}</span>
      <h2>${ex.title}</h2>
      <p>${ex.subtitle}</p>
      <div class="chips">${[...all].sort((a, b) => a - b).map((it) => `<span class="chip ${items.includes(it) ? '' : 'locked'}">${ex.itemLabel(it, sys)}</span>`).join('')}</div>
      <div class="meta"><span>Nivel ${es.level + 1} de ${ex.levels.length}: ${ex.levelLabel(es.level, sys)}</span><span>${es.total ? pct(es.correct / es.total) + ' global' : 'Sin empezar'}</span></div>
      <div class="bar" title="Dominio del nivel actual"><div style="width:${Math.round(ms.progress * 100)}%"></div></div>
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
    await sound.choose(); updatePills();
    this.ex = EXERCISES[id]; this.es = store.data.exercises[id];
    this.es.introduced ??= [];
    this.session = { started: Date.now(), n: 0, ok: 0, answers: [], lastItems: [], rts: [], levelStart: this.es.level };
    this.active = true;
    show('practice');
    $('#p-title').textContent = this.ex.title;
    $('#btn-context').classList.toggle('hidden', !this.ex.hasContext);
    kb.clearMarks();
    this.renderHead();
    const fresh = this.items.filter((it) => !this.es.introduced.includes(it));
    if (fresh.length) await this.introduce(fresh, this.es.total === 0);
    this.next();
  },

  finish() {
    if (!this.active) return;
    this.active = false; this.token++;
    sound.stop(); $('#overlay').classList.add('hidden');
    const s = this.session;
    if (s.n) {
      store.data.sessions.push({ ex: this.ex.id, date: new Date().toISOString(), n: s.n, ok: s.ok, sec: Math.round((Date.now() - s.started) / 1000), level: this.es.level });
      if (store.data.sessions.length > 500) store.data.sessions.shift();
    }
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
    const { endsIn } = sound.play(events);
    await sleep(endsIn * 1000);
    return tok === this.token;
  },

  async next() {
    if (!this.active) return;
    const tok = ++this.token;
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
    sound.play(events);
    await sleep(targetAt * 1000 + (sound.current.outputLatency ?? 0) * 1000);
    if (tok !== this.token) return;
    this.q.t0 = performance.now();
    this.phase = 'answering';
    this.setPrompt(ex.hasContext ? '¿Qué grado es? Tócalo en el piano' : '¿Qué nota es? Tócala en el piano');
  },

  /** Replay just the target (or with the cadence). */
  repeat(withContext = false) {
    if (!this.active || !this.q || !['answering', 'confirm'].includes(this.phase)) return;
    const { events } = this.ex.questionScript(this.q, { withContext: withContext && this.ex.hasContext });
    if (withContext) {
      // keep answering enabled; the answer clock is not reset (honest reaction times)
      sound.play(events);
    } else sound.play([{ t: 0, notes: [this.q.target], dur: 1.6, vel: 1 }]);
  },

  record(ok, answer) {
    if (this.q.recorded) return;
    this.q.recorded = true;
    const rt = performance.now() - this.q.t0;
    recordAnswer(this.es, { item: this.q.item, answer, ok, rtMs: ok ? rt : NaN });
    const s = this.session; s.n++; if (ok) { s.ok++; s.rts.push(rt); }
    s.answers.push({ item: this.q.item, ok, answer, rt });
    const day = (store.data.daily[todayKey()] ??= { n: 0, ok: 0 });
    day.n++; if (ok) day.ok++;
    store.save();
    this.renderHead();
  },

  async onNote(n) {
    if (!this.active) return;
    const q = this.q; const ex = this.ex; const sys = S().notation;
    if (this.phase === 'confirm') {
      if (ex.evaluate(q, n).ok) { kb.clearMarks(); kb.mark(n, 'ok'); this.phase = 'resolving'; await this.afterCorrect(); }
      return;
    }
    if (this.phase !== 'answering') return;
    const r = ex.evaluate(q, n);
    kb.clearMarks();
    if (r.ok) {
      this.record(true, r.answer);
      this.phase = 'resolving';
      kb.mark(n, 'ok', ex.itemLabel(r.answer, sys));
      const first = q.attempts === 0;
      this.setFeedback(`${first ? '✓ ' : ''}${ex.describe(q, sys)}`, 'ok');
      this.setPrompt(first ? pick(['¡Correcto!', '¡Bien!', '¡Exacto!', '¡Eso es!']) : 'Ahora sí');
      this.flashItem(q.item, 'flash-ok');
      await this.afterCorrect();
    } else {
      this.record(false, r.answer);
      q.attempts++;
      kb.mark(n, 'bad', ex.itemLabel(r.answer, sys));
      this.flashItem(r.answer, 'flash-bad');
      this.setFeedback(`✗ ${ex.answerText(q, n, sys)}`, 'bad');
      if (q.attempts >= 3) return this.reveal();
      this.setPrompt('No es esa. Escucha otra vez y prueba de nuevo');
      const tok = this.token;
      await sleep(450);
      if (tok === this.token && this.phase === 'answering') sound.play([{ t: 0, notes: [q.target], dur: 1.4, vel: 1 }]);
    }
  },

  async reveal() {
    if (!this.active || !['answering'].includes(this.phase)) return;
    const q = this.q; const ex = this.ex; const sys = S().notation;
    this.record(false, undefined);
    this.phase = 'confirm';
    kb.clearMarks(); kb.mark(q.target, 'target', ex.itemLabel(q.item, sys));
    this.setFeedback(`Era ${ex.describe(q, sys)}`, 'reveal');
    this.setPrompt('Tócala tú para fijarla (o pulsa Enter para seguir)');
    this.flashItem(q.item, 'flash-ok');
    const tok = this.token;
    sound.play([{ t: 0, notes: [q.target], dur: 1.4, vel: 1 }]);
    await sleep(1500);
    if (tok === this.token && this.phase === 'confirm') sound.play([{ t: 0, notes: [q.target], dur: 1.4, vel: 1 }]);
  },

  async afterCorrect() {
    const tok = this.token;
    const res = this.ex.resolutionScript(this.q);
    await sleep(250);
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
    this.renderHead();
    await this.introduce(fresh, false, true);
    this.next();
    return true;
  },

  /** Present new items before practising them: name + sound (+ resolution in context). */
  async introduce(items, firstTime, levelUp = false) {
    const sys = S().notation; const ex = this.ex;
    for (const it of items) {
      const tok = ++this.token;
      this.phase = 'overlay';
      const title = levelUp ? '¡Nivel superado!' : firstTime ? 'Vamos a empezar' : 'Nueva nota';
      const body = ex.hasContext
        ? `Escucha cómo suena el grado <b>${ex.itemLabel(it, sys)}</b> en la tonalidad, y hacia dónde tiende a resolver.`
        : `Escucha la nota <b>${ex.itemLabel(it, sys)}</b> en varias octavas. Fíjate en su "color", no en lo aguda o grave que suena.`;
      overlay(`<h2>${title}</h2>${levelUp ? '<p>Añadimos:</p>' : ''}<div class="big">${ex.itemLabel(it, sys)}</div><p>${body}</p><p><button class="primary" id="ov-go">Continuar <kbd>Enter</kbd></button> <button id="ov-replay">↻ Otra vez</button></p>`);
      const playIntro = () => { sound.play(ex.introScript(it, { settings: S() })); };
      playIntro();
      $('#ov-replay').onclick = playIntro;
      await new Promise((resolve) => { this._overlayDone = resolve; $('#ov-go').onclick = resolve; });
      sound.stop();
      if (!this.es.introduced.includes(it)) this.es.introduced.push(it);
      if (tok !== this.token && !this.active) return;
    }
    $('#overlay').classList.add('hidden');
    store.save();
  },

  summary() {
    this.phase = 'idle';
    const s = this.session; const sys = S().notation; const ex = this.ex;
    const per = {};
    for (const a of s.answers) { const p = (per[a.item] ??= { n: 0, ok: 0 }); p.n++; if (a.ok) p.ok++; }
    const worst = Object.entries(per).filter(([, p]) => p.ok < p.n).sort((a, b) => a[1].ok / a[1].n - b[1].ok / b[1].n).slice(0, 3);
    const mt = median(s.rts);
    overlay(`<h2>Sesión completada</h2>
      <div class="kpis"><div class="kpi"><b>${s.n}</b><span>preguntas</span></div><div class="kpi"><b>${pct(s.ok / s.n)}</b><span>acierto</span></div><div class="kpi"><b>${Number.isFinite(mt) ? (mt / 1000).toFixed(1) + ' s' : '–'}</b><span>tiempo medio</span></div></div>
      ${this.es.level > s.levelStart ? `<p>Has subido ${this.es.level - s.levelStart} nivel(es). 🎉</p>` : ''}
      ${worst.length ? `<p class="muted">A repasar: ${worst.map(([it]) => `<b>${ex.itemLabel(+it, sys)}</b>`).join(', ')}</p>` : '<p class="muted">¡Sin fallos!</p>'}
      <p><button class="primary" id="ov-more">Otras ${S().sessionLength} <kbd>Enter</kbd></button> <button id="ov-end">Terminar</button></p>`);
    this.phase = 'overlay';
    const more = () => { s.extended = false; S().sessionLength; s.n = 0; s.ok = 0; s.answers = []; s.rts = []; s.started = Date.now(); $('#overlay').classList.add('hidden'); this.renderHead(); this.next(); };
    this._overlayDone = more;
    $('#ov-more').onclick = more;
    $('#ov-end').onclick = () => { this.finish(); show('home'); };
    this.finish(); this.active = true; // session logged; keep screen alive for "more"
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
function noteOff(n) { kb.up(n); }

midi.addEventListener('noteon', (e) => noteOn(e.detail.note, e.detail.source));
midi.addEventListener('noteoff', (e) => noteOff(e.detail.note));
midi.addEventListener('raw', (e) => sound.live(e.detail.data));
midi.addEventListener('pedal', (e) => {
  // The damper (CC64) is ignored on purpose: pianists press it out of habit while answering.
  const { cc, down } = e.detail; if (!down || !trainer.active || cc === 64) return;
  if (trainer.phase === 'overlay') return;
  if (cc === 67) trainer.repeat(false);
  else if (cc === 66) trainer.repeat(true);
});
midi.addEventListener('status', () => { updatePills(); if (S().engine === 'clavinova' && !trainer.active) sound.choose().then(updatePills); });

const held = new Set();
window.addEventListener('keydown', (e) => {
  if (e.target.closest('input,select,textarea')) return;
  const onPractice = $('#practice').classList.contains('active');
  if (e.key === 'Escape') { if (trainer.active) { trainer.finish(); show('home'); } return; }
  if (!onPractice) return;
  if (e.key === 'Enter') {
    e.preventDefault();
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
window.addEventListener('keyup', (e) => { const n = computerKeyToMidi(e.key); if (n != null) { held.delete(n); midi.simulate('noteoff', { note: n }); } });

$('#btn-exit').onclick = () => { trainer.finish(); show('home'); };
$('#btn-repeat').onclick = () => trainer.repeat(false);
$('#btn-context').onclick = () => trainer.repeat(true);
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
    html += `<h3>${ex.title} — nivel ${es.level + 1}/${ex.levels.length}</h3><div class="rows">` + all.map((it) => {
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
  s[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'number' || el.type === 'range' ? +el.value : el.value;
  if (el.name === 'volume' && sound.samples) sound.samples.volume = s.volume;
  if (el.name === 'notation') renderSettings();
  if (['output', 'engine', 'pianoOut', 'correction'].includes(el.name)) await applySound();
  store.save();
});
async function applySound() {
  sound.stop();
  await sound.choose(); updatePills();
  if ($('#settings').classList.contains('active')) renderSettings();
}
document.querySelectorAll('#out-switch [data-output]').forEach((b) => b.onclick = async () => {
  if (S().output === b.dataset.output) return;
  S().output = b.dataset.output; store.save();
  await applySound();
  // short audible confirmation of where the sound now comes from
  sound.play([{ t: 0, notes: [60, 64, 67], dur: 0.8, vel: 0.6 }]);
});
$('#btn-sinks').onclick = async () => { await sound.listOutputs(true); await applySound(); };
$('#btn-ir-add').onclick = () => $('#file-ir').click();
$('#file-ir').onchange = async (e) => {
  const file = e.target.files[0]; e.target.value = '';
  if (!file) return;
  const info = $('#sink-info');
  try {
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
  sound.irs = await (await fetch(`/api/ir?name=${encodeURIComponent(ir.name)}`, { method: 'DELETE' })).json();
  S().correction = DEFAULTS.correction; store.save();
  await applySound();
};
$('#btn-export').onclick = () => {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([JSON.stringify(store.data, null, 1)], { type: 'application/json' }));
  a.download = `oido-progreso-${todayKey()}.json`; a.click();
};

// ───────────────────────── boot ─────────────────────────
async function boot() {
  await store.load();
  kb = new Keyboard($('#kb'), { low: 36, high: 96, onPress: (n) => midi.simulate('noteon', { note: n, vel: 90 }), onRelease: (n) => midi.simulate('noteoff', { note: n }) });
  midi.init().then(updatePills);
  await sound.loadIrs();
  await sound.choose();
  if (sound.current !== sound.samples) setTimeout(() => sound.loadSamples(), 3000); // warm fallback in background
  updatePills();
  show('home');
  // the Clavinova (and its audio output) appears/disappears when it is switched on/off
  const recheck = async () => { if (!trainer.active) { const was = [sound.current, sound.problem].join(); await sound.choose(); if (was !== [sound.current, sound.problem].join()) updatePills(); } };
  navigator.mediaDevices.addEventListener?.('devicechange', () => setTimeout(recheck, 500));
  midi.addEventListener('status', () => { if (S().output === 'piano-internal') recheck(); });
  // Pianoteq may still be starting: re-check a few times
  for (let i = 0; i < 20 && sound.pianoteq.state === 'starting'; i++) { await sleep(1000); if (!trainer.active) { await sound.choose(); updatePills(); } }
  setInterval(() => fetch('/api/heartbeat').catch(() => {}), 20000);
  setInterval(() => { if (S().engine !== 'samples' || S().output !== 'pc') recheck(); }, 15000);
}
window.oido = { trainer, midi, sound, store, show }; // debugging & automated tests
boot();
