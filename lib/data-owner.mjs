import fs from 'node:fs';
import { canonical } from './instance.mjs';
import net from 'node:net';
import { createHash } from 'node:crypto';

// Local Windows data roots only. A server owns this pipe for its entire lifetime, including shutdown.
// No commands are accepted. Windows releases the last handle also after an abrupt process exit.
export async function acquireDataOwner(dir, {create = true} = {}) {
  if (create) fs.mkdirSync(dir, { recursive: true });
  if (process.platform !== 'win32') return null; // Non-Windows test runs use independent temporary roots.
  const key = canonical(dir);
  const id = createHash('sha256').update(key).digest('hex');
  const pipe = net.createServer((socket) => socket.destroy());
  await new Promise((resolve, reject) => {
    const fail = (error) => reject(error.code === 'EADDRINUSE'
      ? Object.assign(new Error('Ya hay otra instancia de Oído usando esta carpeta de datos.'), { code: 'DATA_BUSY' }) : error);
    pipe.once('error', fail);
    pipe.listen({ path: '\\\\.\\pipe\\OidoData-' + id, exclusive: true }, () => {
      pipe.off('error', fail);
      resolve();
    });
  });
  return pipe;
}
