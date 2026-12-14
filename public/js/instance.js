// Independent of the native score and progress versions. Paths never leave Node.
export const CONTRACT = 5;
const id = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const identityKey = info => info?.version === CONTRACT && id(info.copy) && id(info.data) && id(info.build)
  ? [CONTRACT,info.copy,info.data,info.build].join('.') : '';

export function documentInstance(doc) {
  const meta = doc?.querySelector('meta[name="oido-instance"]');
  const [version,copy,data,build] = (meta?.content ?? '').split('.');
  const info = {version:Number(version),copy,data,build};
  if (!identityKey(info) || identityKey(info) !== meta.content) throw new Error('Esta página necesita el servidor actualizado de Oído. Cierra la ventana y abre el lanzador de la copia correcta.');
  return info;
}

export function matchInstance(expected,remote) {
  if (!identityKey(expected) || remote?.app !== 'oido' || remote.version !== CONTRACT ||
      !identityKey(remote) || typeof remote.boot !== 'string' || !/^[0-9a-f-]{36}$/.test(remote.boot)) {
    throw new Error('Versión del servidor incompatible. Vuelve a abrir Oído desde la misma copia.');
  }
  if (expected.data !== remote.data || expected.copy !== remote.copy) throw new Error('El puerto pertenece a otra instalación o carpeta de datos. Se ha detenido la escritura.');
  if (remote.stale !== false || expected.build !== remote.build) throw new Error('El código de Oído ha cambiado. Exporta cualquier trabajo pendiente y reinicia esta copia.');
  return remote;
}

let page = null;
export function bindInstance(info) {
  if (!identityKey(info) || page && identityKey(info) !== identityKey(page)) throw new Error('La identidad de esta ventana ha cambiado.');
  page = Object.freeze({...info});
}

export async function verifyInstance(expected = page) {
  const r = await fetch('/api/heartbeat',{cache:'no-store',signal:AbortSignal.timeout(4000)});
  if (!r.ok) throw new Error('No se pudo confirmar la copia de Oído (HTTP ' + r.status + ').');
  return matchInstance(expected,await r.json());
}

// The check just before progress/file writes also protects against a server predating this
// protocol. The new server rechecks the supplied identity when receiving the request.
export async function instanceFetch(url, options = {}, expected = page, check = false) {
  if (!expected) {
    if (typeof document !== 'undefined') throw new Error('Falta verificar esta ventana de Oído.');
    return fetch(url,options); // Pure Node clients without a browser or local storage namespace.
  }
  if (check) await verifyInstance(expected);
  const headers = new Headers(options.headers);
  headers.set('X-Oido-Instance',identityKey(expected));
  const result = await fetch(url,{...options,headers});
  if (result.status === 412) throw new Error('La instancia ha cambiado. Se conserva el borrador. Reabre la copia de Oído correspondiente.');
  return result;
}
