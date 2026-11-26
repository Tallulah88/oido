/** Validate the decoded PCM/float payload, not just a RIFF-looking header. */
export function validateIr(buf) {
  if (buf.length < 44 || buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WAVE' ||
      buf.readUInt32LE(4) + 8 !== buf.length) throw new Error('WAV truncado o inválido');
  let format, data;
  for (let at = 12; at + 8 <= buf.length;) {
    const size = buf.readUInt32LE(at + 4), end = at + 8 + size;
    if (end > buf.length) throw new Error('Bloque WAV truncado');
    const name = buf.toString('ascii', at, at + 4);
    if (name === 'fmt ') format = buf.subarray(at + 8, end);
    if (name === 'data') data = buf.subarray(at + 8, end);
    at = end + (size & 1);
  }
  if (!format || format.length < 16 || !data?.length) throw new Error('WAV sin formato o muestras');
  let kind = format.readUInt16LE(0);
  if (kind === 0xfffe && format.length >= 40) kind = format.readUInt16LE(24);
  const channels = format.readUInt16LE(2), rate = format.readUInt32LE(4), align = format.readUInt16LE(12), bits = format.readUInt16LE(14);
  if (![1, 3].includes(kind) || ![1, 2].includes(channels) || rate < 8000 || rate > 192000 ||
      ![16, 24, 32].includes(bits) || align !== channels * bits / 8 || data.length % align ||
      (kind === 3 && bits !== 32)) throw new Error('Formato IR no admitido: usa WAV PCM o float de 32 bits, mono o estéreo');
  const duration = data.length / align / rate;
  if (duration > 10) throw new Error('La respuesta al impulso supera 10 segundos');
  if (kind === 3) for (let i = 0; i < data.length; i += 4) if (!Number.isFinite(data.readFloatLE(i))) throw new Error('La respuesta al impulso contiene valores no finitos');
  return { channels, rate, duration };
}
