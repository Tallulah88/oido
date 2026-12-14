// Keep the Enter key, the visible recommendation and the piano pedal on the same action.
// Choosing an action neither changes the score nor writes to the student's settings.
export function songActions(report, actions) {
  const { repeat, listen, home, slower, faster, section, timed, bar, link, plan } = actions;
  const passed = report.ok && !report.advisory && !report.unscored;
  const local = report.kind === 'bar' || !report.kind;
  const targetsLink = link && (report.passage.recurring ||
    (local && (report.focusBar == null || report.passage.arrival.bar === report.focusBar)));
  const advance = passed && !plan ? [section, faster, timed].filter(Boolean) : [];
  const choices = new Set();
  const offer = (...buttons) => buttons.forEach(b => { if (b) choices.add(b); });
  if (plan) {
    // Time was reserved for a whole take. Local repairs remain optional in a timed plan.
    offer(plan,link,bar,repeat,listen);
  } else {
    if (!report.unscored) {
      if (report.kind === 'slower' && slower) offer(slower);
      else if (targetsLink) offer(link);
      else if (local && bar) offer(bar);
      else if (report.kind === 'tempo') offer(repeat);
    }
    offer(...advance,repeat,link,bar,report.advisory && section,!passed && slower,listen,home);
  }
  const [first, ...others] = choices;
  const primary = { ...first, primary:true };
  if (first === link || first === bar) primary.repair = first === link ? 'el enlace' : 'el compás';
  if (!report.unscored && !report.advisory) {
    if (first === plan) {
      primary.advice = link ? 'Puedes ensayar el enlace antes de seguir con el plan.'
        : bar ? 'Puedes repasar el compás señalado antes de seguir con el plan.'
        : passed ? 'Toma completada. Puedes cerrar este bloque del plan.' : report.action;
    } else if (first === section) {
      primary.advice = 'Conserva el pulso al pasar de una sección a la siguiente.';
    } else if (first === faster) {
      primary.advice = 'Prueba el siguiente tempo. Si se pierde el pulso, vuelve al anterior.';
    } else if (first === timed) {
      primary.advice = 'Prueba la misma música con ritmo, sin pararte a corregir.';
    } else if (first === repeat && passed && report.kind === 'next') {
      primary.advice = 'Si repites, elige antes qué voz quieres destacar o dónde respira la frase.';
    }
  }
  return [primary,...others.map(b=>({...b,primary:false}))];
}

// A wrong note is easier to inspect without a ticking clock. Silence and duration
// exercises retain their own rhythm. Never infer a pitch mistake from an extra key alone.
export function freeSongBar(report, bar) {
  return report.kind === 'bar' && report.problems.some(p => p.bar === bar &&
    (p.kind === 'pitch' || p.kind === 'missed'));
}
