import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';

const RETRYABLE_RENAME_ERRORS = new Set(['EPERM', 'EBUSY']);
const RENAME_ATTEMPTS = 5;
const pause = new Int32Array(new SharedArrayBuffer(4));

/** Windows may briefly hold a destination open while another reader closes it. */
export function renameReplacingSync(temp, file) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.renameSync(temp, file);
      return;
    } catch (error) {
      if (!RETRYABLE_RENAME_ERRORS.has(error?.code) || attempt >= RENAME_ATTEMPTS) throw error;
      Atomics.wait(pause, 0, 0, 10 * attempt);
    }
  }
}

/** Write and durably replace one small local artifact without exposing partial JSON. */
export function atomicWriteFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, data);
    renameReplacingSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function atomicWriteJson(file, value) {
  atomicWriteFile(file, `${JSON.stringify(value, null, 2)}\n`);
}
