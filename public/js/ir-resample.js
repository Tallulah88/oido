// FIR coefficients are discrete filter weights, not a time series of audio samples.
// Keep H(f) at the same physical frequency. Endpoints are padded with silence, never wrapped.
export const IR_ALGORITHM = 'fir-kaiser-1';
const rates = [44100, 48000, 88200, 96000, 176400, 192000];
export function irLatency(source, target) {
  if (source === target) return 0;
  if (!rates.includes(source) || !rates.includes(target)) return null;
  return 32 * Math.ceil(target / 48000);
}

function i0(x) {
  let sum = 1, term = 1;
  for (let k = 1; k < 40; k++) {
    term *= (x / (2*k)) ** 2;
    sum += term;
    if (term < 1e-16 * sum) break;
  }
  return sum;
}
const denominator = i0(8.6);
const gcd = (a,b) => b ? gcd(b,a%b) : a;

function phases(source, target, delay) {
  const cutoff = Math.min(source,target), divisor = gcd(source,target);
  const radius = Math.ceil(delay*source/target), bank = [];
  for (let remainder=0; remainder<target; remainder+=divisor) {
    const weights = new Float64Array(2*radius+1);
    for (let k=-radius; k<=radius; k++) {
      const numerator = remainder - k*target;
      if (Math.abs(numerator) > delay*source) continue;
      const x = Math.PI * numerator * cutoff / (target*source);
      const u = numerator / (delay*source);
      const window = i0(8.6 * Math.sqrt(1-u*u)) / denominator;
      weights[k+radius] = (cutoff/target) * (x ? Math.sin(x)/x : 1) * window;
    }
    bank.push(weights);
  }
  return {bank,radius,divisor};
}

export function resampleIr({rate:source, channels},target) {
  const delay = irLatency(source,target);
  if (delay === null) throw new Error(`Conversión de ${source} a ${target} Hz sin validar. Elige un filtro a ${target} Hz o quita la corrección.`);
  const n = channels[0]?.length;
  if (!n || n > 10 * source || channels.length > 2 || channels.some(x => x.length !== n || !x.every(Number.isFinite))) {
    throw new Error('Corrección inválida o demasiado larga');
  }
  const facts = {rate:target,sourceRate:source,addedLatencyFrames:delay,algorithm:IR_ALGORITHM};
  if (!delay) return {...facts, channels};
  const {bank, radius, divisor} = phases(source,target,delay);
  const length = Math.ceil((n-1)*target/source)+1+2*delay;
  const output = channels.map((input) => {
    const result = new Float32Array(length);
    for (let frame=0; frame<length; frame++) {
      const tick = (frame-delay)*source;
      const base = Math.floor(tick/target);
      const weights = bank[(tick - base*target)/divisor];
      const first = Math.max(0,base-radius), last = Math.min(n-1,base+radius);
      let value = 0;
      for (let k=first; k<=last; k++) value += input[k] * weights[k-base+radius];
      result[frame] = value;
      if (!Number.isFinite(result[frame])) throw new Error('La corrección excede el intervalo de amplitud');
    }
    return result;
  });
  return {...facts, channels:output};
}
