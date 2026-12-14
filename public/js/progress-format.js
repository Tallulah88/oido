// Lossless v7 storage only. Normal exercises and the HTTP read API keep their usual object form.
// Never reorder these columns in version 1. Unknown records fall back to their full JSON object.
const columns = {
  trial:['item','ok','rt','assisted','scope','variant','kind','at','source','errorPosition','level','score','timing','trace','historicalKind','legacy','bass'],
  score:['mode','pass','pitch','rhythm','continuity','firstTry','bpm','tempo','requestedBpm','playedBpm','tempoRatio',
    'delayed','stops','extras','missed','attacks','worstBar','click','accomp','evidence','features','measurement'],
  timing:['count','expected','tempoRatio','maxBeatError','issue','basis'],
  trace:['rule','id','at','day','session','material','family','contract','kind','n','help','reviewDue','gap'],
};
const nested = new Set(['score','timing','trace']);
const compactAt = 2200000;
const record = (v) => v && typeof v === 'object' && !Array.isArray(v);
const invalid = () => Object.assign(new Error('Historial compacto incompleto o de otra versión. Se conserva sin modificar.'),
  {code:'INVALID_ENCODING',status:400});

function encode(row, kind) {
  const keys = columns[kind];
  if (!record(row) || Object.keys(row).some((key) => !keys.includes(key))) return row;
  const values = [0];
  for (const [i,key] of keys.entries()) {
    if (!Object.hasOwn(row,key) || row[key] === undefined) continue;
    values[0] |= 1<<i;
    values.push(kind==='trial' && nested.has(key) && record(row[key]) ? encode(row[key],key) : row[key]);
  }
  return values;
}

function decode(row,kind) {
  if (record(row)) return row;
  const keys = columns[kind];
  if (!Array.isArray(row) || !Number.isInteger(row[0]) || row[0]<0 || row[0]>=2**keys.length) throw invalid();
  const out = {};
  let offset = 1;
  for (const [i,key] of keys.entries()) {
    if (!(row[0] & (1<<i))) continue;
    const value = row[offset++];
    if (value === undefined) throw invalid();
    out[key] = kind==='trial' && nested.has(key) && value !== null ? decode(value,key) : value;
  }
  if (offset!==row.length || kind==='trial' && (!Number.isInteger(out.item) || ![0,1].includes(out.ok))) throw invalid();
  return out;
}

function mapTrials(data, fn) {
  if (!record(data.exercises)) throw invalid();
  const exercises = Object.fromEntries(Object.entries(data.exercises).map(([id,e]) => {
    if (!record(e)) throw invalid();
    const out = {...e};
    for (const name of ['recent','trials']) if (Object.hasOwn(e,name)) {
      if (!Array.isArray(e[name]) || e[name].length > 500) throw invalid();
      out[name] = e[name].map((r) => fn(r,'trial'));
    }
    return [id,out];
  }));
  return {...data,exercises};
}

export function unpackProgress(raw) {
  if (!record(raw) || !Object.hasOwn(raw,'encoding')) return raw;
  if (raw.encoding !== 'rows-1' || raw.version !== 7) throw invalid();
  const {encoding,...data} = raw;
  return mapTrials(data,decode);
}

export function progressText(data) {
  const simple = JSON.stringify(data);
  // At most three UTF-8 bytes per UTF-16 code unit. Skip the byte allocation for small documents.
  if (data.version!==7 || data.encoding || simple.length < compactAt/3 ||
      simple.length < compactAt && new TextEncoder().encode(simple).length < compactAt) return simple;
  const compact = JSON.stringify({...mapTrials(data,encode),encoding:'rows-1'});
  return compact.length < simple.length ? compact : simple;
}
