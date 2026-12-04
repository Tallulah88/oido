// Pianoteq standalone preset selection, verified through its JSON-RPC API.
// getParameters cannot tell presets apart (identical values across instruments), so the effective preset is the one
// getInfo reports by name, bank and unmodified state after loadPreset.

export const DEFAULT_PRESET = Object.freeze({ name: 'Shigeru Kawai SK-EX Warm', bank: '' });
const same = (a, b) => a?.name === b?.name && (a?.bank ?? '') === (b?.bank ?? '');

export function validPreset(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.name !== 'string' || !raw.name || raw.name.length > 200) return null;
  const bank = raw.bank === undefined || raw.bank === null ? '' : raw.bank;
  if (typeof bank !== 'string' || bank.length > 200) return null;
  return { name: raw.name, bank };
}

/** The licensed catalogue, without file paths or authors (they may contain user names). */
export async function presetCatalog(rpc) {
  const list = await rpc('getListOfPresets');
  if (!Array.isArray(list)) throw new Error('Pianoteq no devolvió el catálogo de presets');
  return list.map((p) => ({ name: String(p.name ?? ''), bank: String(p.bank ?? ''), instrument: String(p.instr ?? ''),
    licensed: p.license_status === 'ok' })).filter((p) => p.name);
}

export async function currentPreset(rpc) {
  const info = (await rpc('getInfo'))?.[0] ?? {};
  const p = info.current_preset ?? {};
  return { name: p.name ?? '', bank: p.bank ?? '', instrument: p.instrument ?? '', modified: !!info.modified };
}

/** Load a preset and confirm it is the effective, unmodified one. Returns the effective preset or null. */
export async function loadVerified(rpc, want) {
  let now = await currentPreset(rpc);
  if (!same(now, want) || now.modified) {
    try { await rpc('loadPreset', [want.name, want.bank ?? '', 'full']); } catch { return null; }
    now = await currentPreset(rpc);
  }
  return same(now, want) && !now.modified ? now : null;
}

/**
 * Apply the wanted preset, or recover: first the previous preset, then the default Warm. A non-default preset must be
 * licensed (demo presets silence some notes, which would make scored exercises wrong).
 * Returns { effective, note } and throws only when not even the default can be verified.
 */
export async function applyPreset(rpc, want, previous = null, catalog = null, fallback = DEFAULT_PRESET) {
  const tried = [];
  let note = '';
  for (const candidate of [want, previous, fallback]) {
    if (!candidate || tried.some((t) => same(t, candidate))) continue;
    tried.push(candidate);
    if (!same(candidate, fallback)) {
      const list = catalog ?? (catalog = await presetCatalog(rpc).catch(() => []));
      const entry = list.find((p) => same(p, candidate));
      if (!entry || !entry.licensed) {
        if (!note) note = `«${candidate.name}» ${entry ? 'no tiene licencia (sonaría con notas silenciadas)' : 'no está en esta instalación de Pianoteq'}`;
        continue;
      }
    }
    const effective = await loadVerified(rpc, candidate);
    if (effective) {
      if (!same(candidate, want) && !note) note = `No se pudo verificar «${want.name}»`;
      return { effective, note: note ? `${note}; suena ${effective.name}.` : '' };
    }
    if (!note) note = `No se pudo verificar «${candidate.name}»`;
  }
  throw new Error(`No se pudo verificar el preset ${fallback.name} original`);
}
