import { assess } from './assessment.js';

self.onmessage = ({ data: { snapshot, token } }) => {
  try { self.postMessage({ token, result: assess(snapshot) }); }
  catch (error) { self.postMessage({ token, error: error.message }); }
};
