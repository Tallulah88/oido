import { setTimeout as delay } from 'node:timers/promises';
import { candidates, matchingOutputs } from '../public/js/audio-profile.js';

const failure = (code, message) => Object.assign(new Error(message), {code});

export function verifyRoute(snapshot, config, id, {clock = false} = {}) {
  const info = snapshot?.info, effective = info?.effective;
  if (!id || snapshot?.state !== 'ready' || snapshot.configurationId !== id ||
      !info?.configured || !info.active || info.callbackError) throw failure('inactive','No hay confirmación actual del motor');
  if (effective?.api !== config.api || effective.device !== config.device || effective.rate !== config.rate ||
      effective.exclusive !== config.exclusive || effective.correction !== !!config.irPath) {
    throw failure('route_changed','La salida efectiva difiere de la solicitada');
  }
  if (info.callbackClockPacingOk === false) throw failure('clock_bad','Reloj de audio irregular');
  if (!clock) return info;
  if (info.callbackClockPacingOk !== true || !Number.isFinite(info.callbackClockRatio) ||
      Math.abs(info.callbackClockRatio - 1) >= 0.03 || !(info.wallSeconds >= 5)) {
    throw failure('clock_unknown','Reloj sin comprobar');
  }
  if (!(Number.isFinite(effective.reportedOutputLatencyMs) && effective.reportedOutputLatencyMs >= 0) ||
      !Number.isSafeInteger(info.callbacks) || info.callbacks < 2 || !info.muted) {
    throw failure('probe_unknown','Faltan datos de la prueba en silencio');
  }
  if (info.reportedOutputUnderflows !== 0 || info.processingExceededBlockBudget !== 0 || info.ceilingClippedSamples !== 0) {
    throw failure('overruns','Cortes o incidencias durante la prueba');
  }
  return info;
}

/** Called inside the lease owner's route queue. A probe only proposes a route, never commits it. */
export async function probeOutput({host, requested, configure, correctionRate, current, signal, wait = delay}) {
  const previous = host.info?.active && host.configKey ? JSON.parse(host.configKey) : null;
  const report = {results:[],best:null,restored:null,cancelled:false};
  const cancelled = () => signal?.aborted || !current();
  await host.refreshDevices();
  const matches = matchingOutputs(host.devices ?? [], requested);
  const routes = candidates(host.devices ?? [], requested);
  if (!routes.length) {
    report.matches = matches.length;
    report.code = matches.length > 1 ? 'device_ambiguous' : !matches.length ? 'device_missing' : 'rate_unsupported';
    report.stale = !!previous;
    report.error = matches.length > 1 ? 'Salida ambigua en la lista' : !matches.length ? 'Salida ausente en la lista'
      : 'Frecuencia del mezclador no compatible';
    return report;
  }
  if (cancelled()) return {...report,cancelled:true};
  let changed = false;
  try {
    for (const route of routes) {
      if (cancelled()) break;
      const result = {...route, opened:false, ok:false};
      report.results.push(result);
      try {
        const config = configure({...requested,...route}, host.devices);
        // Never reuse a playing stream or leave a MIDI producer connected to a probe.
        if (!changed && previous) await host.deactivate();
        changed = true;
        const snapshot = await host.configure(config), id = snapshot.configurationId;
        verifyRoute(snapshot,config,id);
        result.opened = true;
        if (cancelled()) break;
        await wait(5600, undefined, {signal});
        if (cancelled()) break;
        const first = verifyRoute(await host.status(),config,id,{clock:true});
        await wait(1000, undefined, {signal});
        if (cancelled()) break;
        const second = verifyRoute(await host.status(),config,id,{clock:true});
        const expected = second.wallSeconds - first.wallSeconds;
        const rendered = second.renderedAudioSeconds - first.renderedAudioSeconds;
        if (second.callbacks <= first.callbacks || !(expected > 0) || !(Math.abs(rendered/expected - 1) < 0.1)) {
          throw failure('clock_bad','El reloj no avanza de forma regular');
        }
        result.reportedLatencyMs = Math.round(second.effective.reportedOutputLatencyMs * 10) / 10;
        result.ok = true;
      } catch (error) {
        result.code = error.code; result.error = error.message;
        if (cancelled() || error.code === 'close_failed') break;
      } finally {
        if (changed) await host.deactivate();
      }
    }
  } finally {
    if (previous && changed && current()) {
      try {
        const restored = await host.configure(previous);
        verifyRoute(restored, previous, restored.configurationId);
        report.restored = true;
      } catch {
        report.restored = false;
        report.error = 'No se pudo recuperar la salida anterior. Pulsa Activar sonido.';
        await host.deactivate();
      }
    }
  }
  report.cancelled = cancelled();
  if (!report.cancelled && report.restored !== false) {
    const rank = (r) => Number(!!correctionRate && r.rate !== correctionRate);
    report.best = report.results.filter((r) => r.ok).sort((a,b) => rank(a)-rank(b) ||
      a.reportedLatencyMs - b.reportedLatencyMs || Number(b.rate === requested.rate) - Number(a.rate === requested.rate))[0] ?? null;
  }
  return report;
}
