import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { createRawIndex, rawIndexRecord } from '../src/turn-ping/raw-index.mjs';
import { installRawIndexHost } from '../src/turn-ping/raw-index-host.mjs';

const sessionId = 'long';
const event = (seq, text) => ({ seq, type: 'assistant/message', data: { content: text } });
const line = e => JSON.stringify(rawIndexRecord(sessionId, e));
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'continuity-raw-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const open = () => createRawIndex({ home, sessionId });
  const { file } = open();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return { open, file };
}

test('streamed v1 JSONL preserves full UTF-8 text, CRLF, duplicate records and an unterminated last row', t => {
  const { open, file } = fixture(t);
  const long = event(9, '鲸🐳'.repeat(46000) + '\n"定位片段"');
  const row = event(2, '定位片段');
  fs.writeFileSync(file, [line(long), '', line(row), line(row)].join('\r\n'));
  const read = fs.readFileSync;
  t.mock.method(fs, 'readFileSync', (name, ...rest) => {
    assert.notEqual(name, file, 'a full-size synchronous index read regressed');
    return read(name, ...rest);
  });
  const index = open();
  assert.equal(index.status().records, 2);
  assert.equal(index.status().lastSeq, 9);
  const hits = index.search('定位片段');
  assert.deepEqual(hits.map(hit => hit.seq), [2, 9]);
  assert.match(hits[1].excerpt, /"定位片段"/);
  assert.equal(hits[1].rawTextSha256, rawIndexRecord(sessionId, long).rawTextSha256);
  assert.deepEqual(index.search('定位片段', { beforeSeq: 9 }).map(hit => hit.seq), [2]);
  assert.equal(index.ingest(event(12, '定位片段')).indexed, true);
  assert.deepEqual(open().search('定位片段').map(hit => hit.seq), [2, 9, 12]);
});

test('reconciliation hashes each canonical event once, preserves filtering, cutoff and score order', t => {
  const { open } = fixture(t);
  const index = open();
  let reads = 0;
  const events = Array.from({ length: 64 }, (_, seq) => ({
    seq, type: 'assistant/message', data: { get content() { reads += 1; return seq < 32 ? 'partial' : 'partial exact'; } },
  })).reverse();
  events.push({ seq: 65, type: 'tool/result', data: { content: '[记忆共振] partial exact' } });
  events.push({ seq: 66, type: 'user/message', data: { content: 'partial exact', source: { kind: 'runtime' } } });
  const first = index.reconcile(events);
  assert.equal(first.added, 64);
  assert.equal(first.duplicates, 0);
  assert.deepEqual(first.missingSeqs, []);
  assert.equal(reads, 64);
  const second = open().reconcile(events);
  assert.equal(reads, 128);
  assert.equal(second.duplicates, 64);
  assert.equal(second.added, 0);
  assert.deepEqual(index.search('partial exact', { beforeSeq: 34 }).map(hit => hit.seq), [32, 33, 0, 1]);
  assert.equal(index.search('partial', { limit: 99 }).length, 20);
  assert.throws(() => index.ingest(event(1, 'changed')), /canonical event changed at seq 1/);
  assert.throws(() => index.reconcile([event(1, 'changed')]), /canonical event changed at seq 1/);
});

test('corrupt JSONL or hash conflicts rebuild atomically, conflicting canonical rows leave original intact', async t => {
  const { open, file } = fixture(t);
  const events = [event(8, 'answer'), event(1, 'question')];
  for (const corrupt of ['{', line(events[0]).replace('answer', 'tampered'),
    line(events[0]) + '\n' + line(event(8, 'changed'))]) {
    fs.writeFileSync(file, corrupt);
    const index = open();
    assert.throws(() => index.status(), /raw index:/);
    assert.throws(() => index.reconcile([...events, event(8, 'changed')]), /conflicting raw events/);
    assert.equal(fs.readFileSync(file, 'utf8'), corrupt);
    const repaired = await index.reconcileAsync(events);
    assert.equal(repaired.rebuilt, true);
    assert.equal(repaired.duplicates, 2);
    assert.equal(repaired.added, 0);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['events.jsonl']);
    assert.equal(fs.readFileSync(file, 'utf8'), line(events[1]) + '\n' + line(events[0]) + '\n');
    assert.equal(open().status().records, 2);
  }
});

test('rc.4 observer opens share one snapshot, yield to the event loop and preserve concurrent appends', async t => {
  const { open } = fixture(t);
  const index = open();
  const listeners = new Map();
  const ctx = { on(name, listener) { listeners.set(name, listener); return () => listeners.delete(name); } };
  const host = installRawIndexHost({ ctx, config: { enabled: true, sessionIds: [sessionId] }, indexFor: () => index });
  const events = Array.from({ length: 4096 }, (_, i) => event(i, '长会话'.repeat(80)));
  open().reconcile(events);
  let reads = 0;
  const session = {
    id: sessionId,
    readEvents() { reads++; return Promise.resolve(Object.freeze(events)); },
    snapshotEvents() { throw new Error('rc.4 readEvents should be preferred'); },
  };
  const payload = { agent: { session } };
  let yielded = false;
  setImmediate(() => { yielded = true; });
  const created = listeners.get('session/created')(session);
  const announced = listeners.get('agent/created')(payload);
  const appended = listeners.get('session/event')(session, event(5000, 'concurrent append'));
  const preStep = () => listeners.get('agent/pre-step')(payload, () => 'decision');
  const firstStep = preStep();
  assert.equal((await created).duplicates, events.length);
  assert.equal(yielded, true);
  assert.equal(await announced, undefined);
  assert.equal((await appended).indexed, true);
  assert.equal(await firstStep, 'decision');
  assert.equal(await preStep(), 'decision');
  assert.equal(reads, 1);
  assert.equal(index.status().records, events.length + 1);
  assert.equal(open().search('concurrent append')[0].seq, 5000);
  listeners.get('session/disposed')(session);
  const restored = { id: sessionId, snapshotEvents: () => [event(5001, 'restored')] };
  const firstRestore = listeners.get('session/created')(restored);
  listeners.get('session/disposed')(restored);
  const reopened = { id: sessionId, snapshotEvents: () => [event(5002, 'restored twice')] };
  const nextRestore = listeners.get('session/created')(reopened);
  assert.equal((await firstRestore).added, 1);
  assert.equal((await nextRestore).added, 1);
  assert.equal(index.status().lastSeq, 5002);
  assert.deepEqual(host.errors, []);
  host.dispose();
  assert.equal(listeners.size, 0);
});

test('panel warmup joins a concurrent open and reports corrupt rows until a canonical repair', async t => {
  const { open, file } = fixture(t);
  const events = Array.from({ length: 2000 }, (_, i) => event(i, 'history ' + i));
  open().reconcile(events);
  const index = open();
  let reads = 0;
  const original = fs.openSync;
  t.mock.method(fs, 'openSync', (name, flags, ...rest) => {
    if (name === file && flags === 'r') reads++;
    return original(name, flags, ...rest);
  });
  assert.equal(index.statusForPanel().loading, true);
  assert.equal(index.statusForPanel().loading, true);
  assert.equal(reads, 0);
  const shared = index.reconcileAsync(events);
  assert.equal((await shared).duplicates, events.length);
  assert.equal(index.statusForPanel().loading, false);
  assert.equal(index.statusForPanel().records, events.length);
  assert.equal(index.statusForPanel().error, null);
  assert.equal(reads, 1);
  fs.writeFileSync(file, 'invalid JSON');
  const broken = open();
  assert.equal(broken.statusForPanel().loading, true);
  await tick();
  assert.match(broken.statusForPanel().error, /corrupt JSONL/);
  assert.equal(broken.statusForPanel().loading, false);
  assert.equal((await broken.reconcileAsync(events)).rebuilt, true);
  assert.equal(broken.statusForPanel().records, events.length);
  assert.equal(broken.statusForPanel().error, null);
  fs.writeFileSync(file, 'invalid JSON');
  const cold = open();
  assert.equal(cold.statusForPanel().loading, true);
  assert.equal(cold.reconcile(events.slice(0, 1)).rebuilt, true);
  assert.equal(cold.statusForPanel().error, null);
});

test('immutable live data avoids a disk search while mutable and detached rows fall back to verified JSONL', async t => {
  const { open, file } = fixture(t);
  const frozen = Object.freeze({
    seq: 7, type: 'assistant/message',
    data: Object.freeze({ message: Object.freeze({ content: Object.freeze([Object.freeze({ text: 'unique beacon' })]) }) }),
  });
  const index = open();
  const pending = index.reconcileAsync([frozen]);
  assert.equal(index.status().records, 1);
  assert.equal((await pending).added, 1);
  const read = t.mock.method(fs, 'readSync');
  assert.equal(index.search('unique beacon')[0].seq, 7);
  assert.equal(read.mock.callCount(), 0);
  const mutable = event(8, 'unique beacon');
  index.ingest(mutable);
  mutable.data.content = 'unexpected edit';
  assert.deepEqual(index.search('unique beacon').map(row => row.seq), [7, 8]);
  assert.ok(read.mock.callCount() > 0);
  assert.equal(index.search('unexpected edit').length, 0);
  fs.appendFileSync(file, 'corrupt');
  assert.throws(() => index.search('beacon'), /corrupt JSONL/);
});
