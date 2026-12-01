let activeRuntime = null;

export function setCitationShadowRuntime(runtime) {
  activeRuntime = runtime ?? null;
  return activeRuntime;
}

export function getCitationShadowRuntime() { return activeRuntime; }

export async function citationRecall(args) {
  if (!activeRuntime) return null;
  return activeRuntime.recall(args);
}

export async function citationRelated(args) {
  if (!activeRuntime || typeof activeRuntime.related !== 'function') return null;
  return activeRuntime.related(args);
}

export async function citationCueBeforeAnswer(args) {
  if (!activeRuntime) return null;
  return activeRuntime.recordCue(args);
}

export async function citationCorrection(args) {
  if (!activeRuntime || typeof activeRuntime.correct !== 'function') return null;
  return activeRuntime.correct(args);
}

export async function citationForget(args) {
  if (!activeRuntime || typeof activeRuntime.forget !== 'function') return null;
  return activeRuntime.forget(args);
}

export async function citationRestore(args) {
  if (!activeRuntime || typeof activeRuntime.restore !== 'function') return null;
  return activeRuntime.restore(args);
}
