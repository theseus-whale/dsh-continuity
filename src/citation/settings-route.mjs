import fs from 'node:fs';
import {
  applyCitationThresholdsLive,
  citationThresholds,
  updateCitationThresholdsFile,
  validateCitationThresholdPatch,
} from './settings.mjs';

async function readJsonBody(req) {
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > 16_000) throw new Error('memory settings: request body too large');
  }
  return raw.trim() === '' ? {} : JSON.parse(raw);
}

function send(res, status, payload, head = false) {
  const text = JSON.stringify(payload, null, 2);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'content-length': Buffer.byteLength(text),
  });
  if (head) res.end();
  else res.end(text);
}

/**
 * Restricted threshold editor. It cannot enable injection, change providers,
 * rebuild memory, or write any configuration field outside the three values.
 */
export function createCitationSettingsHandler({ file = null, getLiveConfig = () => null }) {
  let writeQueue = Promise.resolve();

  const snapshot = () => {
    const live = getLiveConfig();
    const saved = file && fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null;
    const effective = live?.citationShadow ? citationThresholds(live.citationShadow) : citationThresholds(saved?.citationShadow ?? {});
    return {
      ok: true,
      writable: Boolean(file),
      values: effective,
      savedValues: citationThresholds(saved?.citationShadow ?? live?.citationShadow ?? {}),
      calibrationStatus: live?.citationShadow?.calibration?.status ?? saved?.citationShadow?.calibration?.status ?? 'un-calibrated',
      liveMounted: Boolean(live?.citationShadow),
      ...(file ? {} : { error: 'local-config-unavailable' }),
    };
  };

  const update = async req => {
    const body = await readJsonBody(req);
    const patch = validateCitationThresholdPatch(body);
    if (!file) {
      const error = new Error('memory settings: local config unavailable');
      error.statusCode = 409;
      throw error;
    }
    const saved = updateCitationThresholdsFile(file, patch);
    const liveApplied = applyCitationThresholdsLive(getLiveConfig(), saved.values);
    return {
      ok: true,
      writable: true,
      values: saved.values,
      savedValues: saved.values,
      calibrationStatus: getLiveConfig()?.citationShadow?.calibration?.status ?? saved.config.citationShadow?.calibration?.status ?? 'un-calibrated',
      liveMounted: Boolean(getLiveConfig()?.citationShadow),
      liveApplied,
    };
  };

  return async (req, res) => {
    if (!['GET', 'HEAD', 'POST'].includes(req.method)) {
      res.writeHead(405, { allow: 'GET, HEAD, POST' });
      res.end();
      return;
    }
    try {
      if (req.method !== 'POST') {
        send(res, 200, snapshot(), req.method === 'HEAD');
        return;
      }
      const work = writeQueue.then(() => update(req), () => update(req));
      writeQueue = work.catch(() => {});
      const payload = await work;
      send(res, 200, payload);
    } catch (error) {
      send(res, Number(error?.statusCode) || 400, { ok: false, error: String(error?.message ?? error) });
    }
  };
}
