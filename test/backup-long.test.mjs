import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import zlib from 'node:zlib';
import { maybeBackupSession, scheduleSessionBackup, verifySessionFile } from '../src/backup.mjs';

const start = Date.UTC(2026, 11, 25, 12);
const frame = text => zlib.zstdCompressSync(text, { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } });

function fixture(t) {
  const root = path.resolve('.test-temp');
  fs.mkdirSync(root, { recursive: true });
  const home = fs.mkdtempSync(path.join(root, 'backup-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = path.join(home, '.dsh', 'sessions', 'project', 'session-abc');
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, 'session.v4.jsonl.zstd');
  const state = path.join(home, '.dsh', 'continuity', 'backup-state.json');
  return { options: { home, sid: 'session-abc', now: start }, src, state };
}

test('large archives copy and fully verify on a worker, one at a time per home', async t => {
  const { options, src, state } = fixture(t);
  const data = randomBytes(1024 * 1024 + 1);
  const block = frame(data);
  for (let i = 0; i < 21; i++) fs.appendFileSync(src, block);
  const text = '长会话\n';
  fs.appendFileSync(src, frame(text));
  const copy = t.mock.method(fs, 'copyFileSync');
  const decode = t.mock.method(zlib, 'zstdDecompressSync');
  const pending = scheduleSessionBackup(options);
  const concurrent = await scheduleSessionBackup(options);
  assert.equal(concurrent.reason, 'in-progress');
  const { backup, check } = await pending;
  assert.equal(copy.mock.callCount(), 0);
  assert.equal(decode.mock.callCount(), 0);
  assert.equal(fs.statSync(backup).size, fs.statSync(src).size);
  assert.deepEqual(check, {
    ok: true, bytes: fs.statSync(src).size, frames: 22, decodedFrames: 22,
    textBytes: 21 * data.length + Buffer.byteLength(text),
  });
  assert.deepEqual(JSON.parse(fs.readFileSync(state, 'utf8')), { lastAt: start, lastFile: backup, check });
  assert.equal((await scheduleSessionBackup({ ...options, now: start + 3599999 })).reason, 'too-soon');
});

test('frame boundaries handle embedded magic, exact 16 KiB output and checksum errors', t => {
  const { src } = fixture(t);
  const embedded = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const first = frame(embedded);
  assert.ok(first.indexOf(embedded, 4) > 0);
  const second = frame(Buffer.alloc(16384));
  fs.writeFileSync(src, Buffer.concat([first, second, first]));
  assert.deepEqual(verifySessionFile(src), {
    ok: true, bytes: fs.statSync(src).size, frames: 3, decodedFrames: 3, textBytes: 16392,
  });
  second[second.length - 1] ^= 1;
  fs.writeFileSync(src, Buffer.concat([first, second, first]));
  assert.equal(verifySessionFile(src).reason, 'decode-failed');
  fs.writeFileSync(src, Buffer.concat([first, Buffer.from('not a frame')]));
  assert.equal(verifySessionFile(src).reason, 'invalid-frame');
  fs.writeFileSync(src, '');
  assert.equal(verifySessionFile(src).reason, 'no-frame');
});

test('a torn append cannot rotate out a good archive or another session', t => {
  const { options, src, state } = fixture(t);
  const event = frame('完整帧');
  fs.writeFileSync(src, event);
  const first = maybeBackupSession(options);
  const sibling = path.join(path.dirname(first.backup), 'session-other.jsonl.zstd');
  fs.writeFileSync(sibling, 'other');
  const at = delta => ({ ...options, now: start + delta, intervalMs: 1000 });
  assert.equal(maybeBackupSession(at(999)).reason, 'too-soon');
  const second = maybeBackupSession(at(1000));
  fs.appendFileSync(src, event.subarray(0, -1));
  const torn = maybeBackupSession(at(2000));
  assert.equal(torn.check.ok, false);
  assert.equal(torn.check.reason, 'incomplete-frame');
  assert.equal(torn.check.decodedFrames, 1);
  assert.deepEqual(torn.removed, []);
  assert.equal(fs.existsSync(first.backup), true);
  assert.match(torn.backup, /\.partial$/);
  assert.equal(JSON.parse(fs.readFileSync(state, 'utf8')).check.ok, false);
  fs.appendFileSync(src, event.subarray(-1));
  const third = maybeBackupSession({ ...at(3000), force: true });
  assert.equal(third.check.ok, true);
  assert.equal(fs.existsSync(first.backup), false);
  assert.equal(fs.existsSync(second.backup), true);
  assert.equal(fs.readFileSync(sibling, 'utf8'), 'other');
});

test('missing files skip and a worker failure releases its slot', async t => {
  const { options, src, state } = fixture(t);
  assert.equal((await scheduleSessionBackup(options)).reason, 'no-session-file');
  fs.writeFileSync(src, frame('ok'));
  const blocked = path.join(options.home, '.dsh', 'archives');
  fs.writeFileSync(blocked, 'file');
  await assert.rejects(scheduleSessionBackup(options), /EEXIST|ENOTDIR/);
  assert.equal(fs.existsSync(state), false);
  fs.unlinkSync(blocked);
  assert.equal((await scheduleSessionBackup(options)).check.ok, true);
});
