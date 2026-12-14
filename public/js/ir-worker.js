import { parseWav } from './ir-analysis.js';
import { resampleIr } from './ir-resample.js';

self.onmessage = ({data:{bytes,rate}}) => {
  try {
    const ir = resampleIr(parseWav(bytes), rate);
    self.postMessage(ir, ir.channels.map(c => c.buffer));
  } catch (error) { self.postMessage({error:error.message}); }
};
