import { parseToken, spelled } from './score.js';

const durations = { m: 'Máxima', l: 'Longa', d: 'Cuadrada', w: 'Redonda', h: 'Blanca', q: 'Negra', e: 'Corchea',
  s: 'Semicorchea', t: 'Fusa', u: 'Semifusa', v: '128ª', a: '256ª', b: '512ª', c: '1024ª' };
const tokens = (text) => text.trim().match(/\[[^\]]*\]\S*|\S+/g) ?? [];
const figure = /^(\[[^\]]+\]|[A-G](?:#|b|x)?-?\d|r)([mldwhqestuvabc])([23]?)(\.?)(.*)$/;
const pitch = /^([A-G])(#|b|x)?(-?\d)(~?)$/;
const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const label = (match) => `${durations[match[2]]}${match[3] === '2' ? ' de dosillo' : match[3] === '3' ? ' de tresillo' : ''}${match[4] ? ' con puntillo' : ''}`;
const figureMarks = /(?:!(up|down)?)?(?:@([gmp])([A-G](?:#|b|x)?-?\d))?(?:%(staccato|tenuto|accent))?$/;

export function correctionToken(source, { pitches, duration, tuplet = '', dotted, rest = false, marks }) {
  const old = figure.exec(source);
  const head = rest ? 'r' : pitches.length === 1 ? pitches[0] : `[${pitches.join(' ')}]`;
  // Signs attached to the old figure may not apply after replacing it with a rest.
  let tail = old && (old[1] === 'r') === rest ? old[5] : '';
  if (marks && !rest) {
    tail = tail.replace(figureMarks, '');
    if (marks.arpeggio) tail += `!${marks.arpeggio === 'plain' ? '' : marks.arpeggio}`;
    if (marks.ornament) tail += `@${marks.ornament}${marks.auxiliary}`;
    if (marks.articulation) tail += `%${marks.articulation}`;
  }
  const result = `${head}${duration}${tuplet}${dotted ? '.' : ''}${tail}`;
  parseToken(result);
  return result;
}

export function moveFigureToRest(source, index, destination) {
  const entries = (text) => {
    let beat = 0;
    return tokens(text).flatMap((token, index) => {
      if (token.startsWith('{')) return [];
      const event = parseToken(token);
      const entry = { index, beat, token, event };
      beat += event.dur;
      return [entry];
    });
  };
  const entry = entries(source).find((item) => item.index === index);
  if (!entry || entry.event.rest) return null;
  const rest = entries(destination).find(({ beat, event }) => event.rest && !event.fermata &&
    Math.abs(beat - entry.beat) < 1e-8 && Math.abs(event.dur - entry.event.dur) < 1e-8);
  if (!rest) return null;
  const from = tokens(source), to = tokens(destination);
  const [, , duration, tuplet, dotted] = figure.exec(entry.token);
  from[entry.index] = `r${duration}${tuplet}${dotted}`;
  to[rest.index] = entry.token;
  return [from.join(' '), to.join(' ')];
}

export function mountCorrection(root, fields, commit, reportError) {
  if (!fields.length) return { reset() {}, select() {} };
  root.innerHTML = `<fieldset class="import-figure-editor"><legend>Figuras del compás</legend>
    <div class="import-actions"><label>Voz <select aria-label="Voz" data-voice-choice></select></label>
    <label>Figura <select aria-label="Figura" data-figure-choice></select></label></div>
    <div data-figure-detail></div>
    <div class="import-actions">
    <button type="button" data-figure-apply>Aplicar figura</button>
    <button type="button" data-figure-insert>Insertar después</button>
    <button type="button" data-figure-remove>Quitar figura</button>
    <button type="button" data-figure-move hidden>Mover a la otra voz</button>
    <button type="button" data-figure-undo>Deshacer</button>
    <button type="button" data-figure-redo>Rehacer</button></div>
    <p class="small muted" data-figure-total aria-live="polite"></p></fieldset>`;
  const q = (name) => root.querySelector(`[data-${name}]`);
  const voice = q('voice-choice'), selected = q('figure-choice'), detail = q('figure-detail');
  for (const { label: name } of fields) voice.add(new Option(name, name));
  const past = [], future = [];
  const field = () => fields[voice.selectedIndex].input;
  const snapshot = () => fields.map(({ input }) => input.value);
  const itemList = () => tokens(field().value).flatMap((token, index) => {
    const match = figure.exec(token);
    return match ? [{ match, index, token }] : [];
  });
  function controls(member) {
    const item = itemList()[selected.selectedIndex];
    const match = item?.match ?? figure.exec('rq');
    const rest = match[1] === 'r';
    const notes = rest ? ['C4'] : match[1].replace(/^\[|\]$/g, '').split(/\s+/);
    const marksOpen = q('marks')?.open;
    detail.innerHTML = `<div class="import-actions"><label>Tipo <select data-kind><option value="note">Nota o acorde</option><option value="rest">Silencio</option></select></label>
      <label>Duración <select aria-label="Duración" data-duration>${Object.entries(durations).map(([value, text]) => `<option value="${value}">${text}</option>`).join('')}</select></label>
      <label><input type="checkbox" data-dotted> Puntillo</label><label>Grupo rítmico <select data-tuplet>
        <option value="">Normal</option><option value="2">Dosillo (2 en 3)</option><option value="3">Tresillo (3 en 2)</option>
      </select></label></div>
      <div data-pitches><div data-pitch-rows></div><div class="import-actions"><button type="button" data-add-pitch>Añadir nota al acorde</button>
      <button type="button" data-figure-midi aria-pressed="false">Tomar altura del piano MIDI</button><span class="small muted" data-midi-status aria-live="polite"></span></div></div>
      <details data-marks ${marksOpen ? 'open' : ''}><summary>Articulación, arpegio y adorno</summary>
        <div class="import-actions"><label>Articulación <select aria-label="Articulación" data-articulation><option value="">Ninguna</option>
          <option value="staccato">Staccato</option><option value="tenuto">Tenuto</option><option value="accent">Acento</option></select></label>
        <label data-arpeggio-field>Arpegio <select aria-label="Arpegio" data-arpeggio><option value="">Ninguno</option><option value="plain">Sin dirección</option>
          <option value="up">Ascendente</option><option value="down">Descendente</option></select></label>
        <label data-ornament-field>Adorno <select aria-label="Adorno" data-ornament><option value="">Ninguno</option><option value="m">Mordente inferior</option>
          <option value="p">Mordente superior</option><option value="g">Apoyatura</option></select></label>
        <div data-auxiliary-field><div class="import-actions"><label>Nota auxiliar <select aria-label="Nota auxiliar" data-auxiliary-step>
          ${['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'].map((name, i) => `<option value="${'CDEFGAB'[i]}">${name}</option>`).join('')}</select></label>
        <label>Alteración auxiliar <select aria-label="Alteración auxiliar" data-auxiliary-alter><option value="">Natural</option><option value="#">Sostenido</option>
          <option value="b">Bemol</option><option value="x">Doble sostenido</option></select></label>
        <label>Octava auxiliar <select aria-label="Octava auxiliar" data-auxiliary-octave>${Array.from({ length: 9 }, (_, i) => `<option>${i}</option>`).join('')}</select></label></div></div></div>
      </details>`;
    const kind = q('kind'), rows = q('pitch-rows');
    let midiRow;
    function addPitch(value) {
      const parsed = pitch.exec(value);
      if (!parsed) return;
      const row = document.createElement('div');
      row.className = 'import-actions';
      row.innerHTML = `<label>Nota <select aria-label="Nota">${['Do', 'Re', 'Mi', 'Fa', 'Sol', 'La', 'Si'].map((name, i) => `<option value="${'CDEFGAB'[i]}">${name}</option>`).join('')}</select></label>
        <label>Alteración <select>${[['', 'Natural'], ['#', 'Sostenido'], ['b', 'Bemol'], ['x', 'Doble sostenido']].map(([k,v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
        <label>Octava <select>${Array.from({length: 9}, (_, i) => `<option>${i}</option>`).join('')}</select></label>
        <button type="button">Quitar nota</button>`;
      row.querySelectorAll('select').forEach((s, i) => { s.value = parsed[i + 1] ?? ''; });
      row.dataset.tie = parsed[4];
      row.querySelector('button').onclick = () => {
        row.remove();
        if (midiRow === row) midiRow = null;
        q('add-pitch').focus();
        updateRows();
      };
      rows.append(row);
      return row;
    }
    function updateRows() {
      for (const row of rows.children) row.querySelector('button').disabled = rows.children.length === 1;
      q('add-pitch').disabled = rows.children.length >= 10;
      const chord = rows.children.length > 1;
      q('figure-midi').disabled = midiRow === null;
      q('arpeggio-field').hidden = !chord;
      q('ornament-field').hidden = chord;
      q('auxiliary-field').hidden = chord || !q('ornament').value;
    }
    const suffix = figureMarks.exec(match[5]);
    q('articulation').value = suffix[4] ?? '';
    q('arpeggio').value = suffix[0].startsWith('!') ? suffix[1] || 'plain' : '';
    q('ornament').value = suffix[2] ?? '';
    const auxiliary = pitch.exec(suffix[3] ?? `C${pitch.exec(notes[0])?.[3] ?? 4}`);
    for (const [i, key] of ['step', 'alter', 'octave'].entries()) q(`auxiliary-${key}`).value = auxiliary?.[i + 1] ?? '';
    q('ornament').onchange = updateRows;
    const pitchRows = notes.map(addPitch);
    if (member) {
      const matches = notes.flatMap((value, index) => {
        const [, step, accidental, octave] = pitch.exec(value) ?? [];
        const alter = ({ '#': 1, b: -1, x: 2 })[accidental] ?? 0;
        return step === member.step && Number(octave) === Number(member.octave) &&
          alter === Number(member.alter ?? 0) ? [pitchRows[index]] : [];
      });
      midiRow = matches.length === 1 ? matches[0] : null;
    } else midiRow = rows.firstElementChild;
    updateRows();
    q('add-pitch').onclick = () => { addPitch('C4'); updateRows(); rows.lastElementChild.querySelector('select').focus(); };
    const midi = q('figure-midi'), midiStatus = q('midi-status');
    const idle = () => { midi.setAttribute('aria-pressed', 'false'); midiStatus.textContent = ''; };
    midi.onclick = () => {
      if (midi.getAttribute('aria-pressed') === 'true') idle();
      else {
        midi.focus();
        midi.setAttribute('aria-pressed', 'true');
        const position = Array.from(rows.children).indexOf(midiRow);
        midiStatus.textContent = rows.children.length > 1
          ? `Toca una tecla para proponer la altura de la nota ${position + 1} del acorde.`
          : 'Toca una tecla para proponer la altura.';
      }
    };
    midi.onblur = () => { if (midi.getAttribute('aria-pressed') === 'true') idle(); };
    midi.addEventListener('correction-midi', ({ detail: note }) => {
      if (!midiRow || !Number.isInteger(note) || note < 21 || note > 108) return;
      const name = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'][note % 12];
      const [step, alter, octave] = midiRow.querySelectorAll('select');
      step.value = name[0];
      alter.value = name.slice(1);
      octave.value = Math.floor(note / 12) - 1;
      idle();
      midiStatus.textContent = 'Altura propuesta. Comprueba la alteración antes de aplicar.';
    });
    kind.value = rest ? 'rest' : 'note';
    kind.onchange = () => {
      q('pitches').hidden = kind.value === 'rest';
      q('marks').hidden = kind.value === 'rest';
    };
    kind.onchange();
    q('duration').value = match[2];
    q('dotted').checked = !!match[4];
    q('tuplet').value = match[3];
    const syncDot = () => {
      const duplet = q('tuplet').value === '2';
      if (duplet) q('dotted').checked = false;
      q('dotted').disabled = duplet;
    };
    q('tuplet').onchange = syncDot;
    syncDot();
    q('figure-remove').disabled = !item;
    q('figure-apply').disabled = !item;
    q('figure-undo').disabled = !past.length;
    q('figure-redo').disabled = !future.length;
    const transfer = q('figure-move');
    transfer.hidden = true;
    transfer.onclick = null;
    const index = voice.selectedIndex;
    const staff = fields[index].staff;
    const other = staff && fields.findIndex((field, i) => i !== index && field.staff === staff);
    if (item && other >= 0) {
      let moved;
      try { moved = moveFigureToRest(field().value, item.index, fields[other].input.value); }
      catch { return midiRow; } // A malformed voice has no reliable onset for a transfer.
      if (moved) {
        transfer.hidden = false;
        transfer.onclick = () => {
          record();
          field().value = moved[0];
          fields[other].input.value = moved[1];
          refresh();
          selected.focus();
          commit();
        };
      }
    }
    return midiRow;
  }
  function refresh(index = selected.selectedIndex, member) {
    let beat = 0, readable = true;
    selected.replaceChildren();
    for (const { match, token } of itemList()) {
      let text = match[1], duration = 0;
      try {
        const event = parseToken(token);
        text = event.rest ? 'Silencio' : event.notes.map((n) => `${spelled(n)}${n.octave}`).join(' + ');
        duration = event.dur;
      } catch { readable = false; }
      selected.add(new Option(`${Number((beat + 1).toFixed(2))} · ${text} · ${label(match)}`));
      beat += duration;
    }
    readable &&= itemList().length === tokens(field().value).filter((token) => !token.startsWith('{')).length;
    selected.selectedIndex = Math.min(Math.max(0, index), selected.length - 1);
    selected.disabled = !selected.length;
    q('figure-total').textContent = readable ? `Duración de la voz: ${Number(beat.toFixed(3))} negras.` : 'La voz contiene una figura que Oído no admite.';
    return controls(member);
  }
  function change(mode) {
    const list = tokens(field().value), index = selected.selectedIndex, item = itemList()[index];
    try {
      if (mode === 'remove') list.splice(item.index, 1);
      else {
        const pitches = [...q('pitch-rows').children].map((row) => [...row.querySelectorAll('select')].map((s) => s.value).join('') +
          (mode === 'apply' && q('pitch-rows').children.length > 1 ? row.dataset.tie : ''));
        const next = correctionToken(mode === 'apply' ? item.token : '', { pitches, duration: q('duration').value,
          tuplet: q('tuplet').value, dotted: q('dotted').checked, rest: q('kind').value === 'rest',
          marks: { articulation: q('articulation').value, arpeggio: pitches.length > 1 ? q('arpeggio').value : '',
            ornament: pitches.length === 1 ? q('ornament').value : '',
            auxiliary: ['step', 'alter', 'octave'].map((key) => q(`auxiliary-${key}`).value).join('') } });
        list.splice(item ? item.index + (mode === 'insert' ? 1 : 0) : list.length, mode === 'apply' ? 1 : 0, next);
      }
    } catch (error) { reportError(error.message); return; }
    record();
    field().value = list.join(' ');
    refresh(index + (mode === 'insert' ? 1 : 0));
    commit();
  }
  function record() {
    past.push(snapshot());
    future.length = 0;
    if (past.length > 50) past.shift();
  }
  function restore(from, to) {
    to.push(snapshot());
    from.pop().forEach((text, i) => { fields[i].input.value = text; });
    refresh();
    commit();
  }
  q('figure-apply').onclick = () => change('apply');
  q('figure-insert').onclick = () => change('insert');
  q('figure-remove').onclick = () => change('remove');
  q('figure-undo').onclick = () => restore(past, future);
  q('figure-redo').onclick = () => restore(future, past);
  voice.onchange = () => refresh(0);
  selected.onchange = () => controls();
  for (const { input } of fields) input.addEventListener('input', () => refresh());
  refresh();
  function select(staff, index, member) {
    voice.selectedIndex = staff;
    const row = refresh(index, member);
    if (member && !row) return false;
    (member ? row.querySelector('select') : selected).focus();
    return true;
  }
  function appendPosition(staff, onset, token, limit) {
    if (!fields[staff] || !Number.isFinite(onset) || !Number.isFinite(limit) || !figure.test(token)) return null;
    const list = tokens(fields[staff].input.value);
    let length = 0, next, count = 0;
    try {
      next = parseToken(token);
      for (const item of list) {
        if (/^\{(?:treble|bass)\}$/.test(item)) continue;
        length += parseToken(item).dur;
        count++;
      }
    } catch { return null; }
    return Math.abs(length - onset) < 1e-8 && length + next.dur <= limit + 1e-8 ? { list, count } : null;
  }
  return {
    reset() { past.length = 0; future.length = 0; refresh(0); },
    select,
    canAppendAt(staff, onset, token, limit) {
      return Boolean(appendPosition(staff, onset, token, limit));
    },
    appendAt(staff, onset, token, limit) {
      const at = appendPosition(staff, onset, token, limit);
      if (!at) return false;
      record();
      fields[staff].input.value = [...at.list, token].join(' ');
      select(staff, at.count);
      commit();
      return true;
    },
    selectAt(staff, onset, matches) {
      if (!fields[staff] || !Number.isFinite(onset)) return false;
      let beat = 0, index = 0;
      for (const token of tokens(fields[staff].input.value)) {
        if (/^\{(?:treble|bass)\}$/.test(token)) continue;
        if (!figure.test(token)) return false;
        let event;
        try { event = parseToken(token); }
        catch { return false; }
        if (Math.abs(beat - onset) < 1e-8 && matches(event)) {
          select(staff, index);
          return true;
        }
        if (beat > onset) return false;
        beat += event.dur;
        index++;
      }
      return false;
    },
  };
}
