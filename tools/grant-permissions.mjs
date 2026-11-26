// Pre-grants, in the app's dedicated Edge profile, the permissions Oído needs for http://localhost:8765:
//  - midi / midi_sysex: reading the piano (Chromium requires the sysex grant for any Web MIDI access)
//  - media_stream_mic: only so that audio *output* device names are visible (to find the Clavinova's speakers);
//    the app never records.
// Must run while that Edge profile is closed (Edge rewrites Preferences on exit). Usage: node grant-permissions.mjs <Preferences>
import fs from 'node:fs';
import path from 'node:path';

const file = process.argv[2];
let prefs = {};
try { prefs = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
const ex = (((prefs.profile ??= {}).content_settings ??= {}).exceptions ??= {});
let changed = false;
for (const kind of ['midi', 'midi_sysex', 'media_stream_mic']) {
  const site = (ex[kind] ??= {});
  const key = 'http://localhost:8765,*';
  if (site[key]?.setting !== 1) { site[key] = { ...(site[key] ?? {}), setting: 1 }; changed = true; }
}
if (changed) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(prefs));
}
console.log(changed ? 'permissions granted' : 'permissions already present');
