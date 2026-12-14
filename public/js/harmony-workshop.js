// A controlled comparison in two steps. The changed note must be heard before
// the chord names appear. These are coached trials and never feed mastery.
import { pc } from './theory.js';
import { TONICS, progressions, tonalName, tonicName } from './exercises.js';

const keys = ['C', 'G', 'F', 'D', 'B♭', 'A', 'E♭', 'E', 'A♭', 'B', 'D♭', 'F♯'];
const ordinals = ['A', 'B'];

export function contrastPair(round = 0, reverse = false) {
  const key = keys[round % keys.length], tonic = TONICS[key], shift = tonic - 60;
  const inner = (round + Math.floor(round / keys.length)) % 2 === 0;
  const voice = inner ? 1 : 2;
  const examples = (reverse ? [14, 5] : [5, 14]).map((code) => {
    const q = progressions.build(tonic, code, [0, code, 24, 7, 0], key);
    const changed = code === 5 ? 0 : 2;
    const i = inner ? [55,60,64] : [64,67,72];
    const second = inner ? [57,60 + changed,65] : [65,69,72 + changed];
    const v = inner ? [55,59,62] : [62,67,71];
    const bass = [48,41,43,43,48];
    q.chords = [i, second, i, v, i].map((upper,j) => ({
      bass:bass[j] + shift, upper:upper.map((n) => n + shift),
    }));
    q.targets = q.chords.map((c) => c.bass);
    q.target = q.targets[0];
    return q;
  });
  const targets = examples.map((q) => q.chords[1].upper[voice]);
  return { key, tonic, examples, voice, targets,
    matchesPitch: (note) => pc(note) === pc(targets[1]),
    matchesChord: (code) => code === examples[1].item };
}

export function contrastScript(pair, index, mode = 'phrase') {
  const q = pair.examples[index];
  if (mode === 'voice') return [{ t:0, notes:[pair.targets[index]], dur:0.92, vel:0.75 }];
  const chords = mode === 'short' ? [q.chords[1]] : q.chords;
  return chords.map((c,i) => ({ t:i*0.8, notes:[c.bass,...c.upper], dur:i === chords.length-1 ? 1.05 : 0.74, vel:0.65 }));
}

export function workshopView(pair, sys) {
  return `<h2>Mismo bajo, otro acorde</h2>
    <p class="muted small">${tonicName(pair.key,sys)} mayor · Taller sin puntuación</p>
    <p>Compara el segundo acorde de A y B. El bajo se mantiene. Fíjate en ${pair.voice === 1 ? 'una voz interior' : 'la voz superior'}.</p>
    <div class="contrast-actions">
      <button id="ov-replay">Otra vez A y B</button><button id="contrast-short">Solo el segundo acorde</button>
    </div>
    <p id="ov-check" role="status" aria-live="polite"></p>
    <div id="ov-kb" class="lesson-keyboard"></div>
    <div id="contrast-names" class="contrast-actions hidden">
      <button data-chord="5">IV · mayor</button><button data-chord="14">ii⁶ · menor en primera inversión</button>
    </div>
    <div id="contrast-why" class="hidden"></div>
    <div class="contrast-actions">
      <button id="contrast-hint">Oír la voz sola</button>
      <button id="contrast-next" class="primary hidden">Otra tonalidad</button>
      <button id="contrast-stop">Volver a Inicio</button>
    </div>`;
}

// DOM and short-lived controls stay out of the exercise and the durable progress schema.
// play() belongs to the trainer, so Esc, focus loss and device changes cancel both parts.
export function runContrast({ pair, sys, lesson, root, play, cancel, current, keyboard, next, stop }) {
  const find = (selector) => root.querySelector(selector);
  const name = (n) => tonalName(pair.key,pair.tonic,n,sys);
  const [a,b] = pair.targets.map(name);
  const label = (q) => progressions.itemLabel(q.item);
  const [first,second] = pair.examples;
  const say = (text) => { find('#ov-check').textContent = text; };
  const names = find('#contrast-names'), why = find('#contrast-why'), more = find('#contrast-next');
  let generation = 0, phase = 'note';
  const ask = () => {
    if (phase === 'note') say('Toca en cualquier octava la nota que cambia, tal como suena en B.');
    else if (phase === 'chord') say(`Has tocado ${b}. ¿Qué acorde sonó en B?`);
    else say(`A · ${a} en ${label(first)}. B · ${b} en ${label(second)}.`);
  };
  const lock = (busy) => {
    lesson.readyAt = busy || phase !== 'note' ? Infinity : performance.now();
    for (const button of names.querySelectorAll('button')) button.disabled = busy || phase !== 'chord';
  };
  const listen = async (mode) => {
    const id = ++generation;
    cancel(); lock(true);
    try {
      for (const [j, letter] of ordinals.entries()) {
        say(`Escucha ${letter} · ${mode === 'voice' ? 'voz sola' : mode === 'short' ? 'segundo acorde' : 'frase completa'}`);
        if (!await play(contrastScript(pair, j, mode), pair.examples[j]) || id !== generation || !current()) return;
      }
      lock(false); ask();
    } catch (e) {
      if (current() && id === generation) say(`Se interrumpió el sonido. Pulsa «Otra vez A y B». ${e.message}`);
    }
  };
  lesson.interrupt = () => { generation++; lock(true); };
  lesson.check = ([note]) => {
    if (phase !== 'note' || !Number.isFinite(lesson.readyAt)) return;
    if (!pair.matchesPitch(note)) {
      say(pc(note) === pc(pair.targets[0]) ? 'Esa es la voz de A. Busca adónde se mueve en B.'
        : 'Busca la voz que se mueve. Prueba a escucharla sola y canta su segundo sonido.');
      return;
    }
    phase = 'chord'; lock(false); ask();
    keyboard.mark(pair.targets[1], 'ok', b);
    names.classList.remove('hidden');
    names.querySelector('button').focus();
  };
  for (const button of names.querySelectorAll('button')) button.onclick = () => {
    if (!current() || phase !== 'chord' || button.disabled) return;
    const right = pair.matchesChord(+button.dataset.chord);
    phase = 'done'; lock(false); names.classList.add('hidden');
    say(`${right ? 'Sí.' : 'Ese era el acorde de A.'} En B sonó ${label(second)}.`);
    const same = name(pair.tonic+5), sixth = name(pair.tonic+9);
    const chord = (n) => [same,sixth,n].join(' · ');
    why.innerHTML = `<p><b>A · ${label(first)}</b> (${chord(a)})<br><b>B · ${label(second)}</b> (${chord(b)})</p>
      <p>${same} está en el bajo en ambos. Es la fundamental de IV y la tercera de ii⁶. Ambos preparan la dominante.</p>
      <p class="small">Mantén ${same} y ${sixth} al piano. Canta y después toca ${a} y ${b} por turnos. Escucha cómo cambia el acorde.</p>`;
    why.classList.remove('hidden'); more.classList.remove('hidden'); more.focus();
  };
  find('#ov-replay').onclick = () => listen('phrase');
  find('#contrast-short').onclick = () => listen('short');
  find('#contrast-hint').onclick = () => listen('voice');
  more.onclick = next;
  find('#contrast-stop').onclick = stop;
  return listen('phrase');
}
