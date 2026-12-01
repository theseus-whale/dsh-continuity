import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {
  rankCitationRelatedCandidates,
  relatedCitationState,
  resolveCitationRelatedWindow,
} from '../src/citation/related.mjs';
import { createMemoryRelatedTool } from '../src/fullseed/memory-related-tool.mjs';

const reference = (turnId, seq) => ({ turnId, seqStart: seq, seqEnd: seq + 1 });
const unit = (unitId, text, references) => ({ unitId, text, references });

function conversation(count = 7) {
  const events = [];
  for (let index = 1; index <= count; index += 1) {
    const userSeq = index * 2 - 1;
    events.push({
      seq: userSeq,
      type: 'user/message',
      data: { message: { source: { kind: 'user' }, content: [{ type: 'text', text: `第${index}轮讨论 主题${index}` }] } },
    });
    events.push({
      seq: userSeq + 1,
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text: `第${index}轮原文回答 标记${index}` }] } },
    });
  }
  return events;
}

function citationState() {
  return {
    checkpoint: 15,
    folds: [{
      foldId: 'visible-fold',
      checkpoint: 15,
      availableCutoff: 14,
      units: [
        unit('u-anchor', '锚点摘要', [reference('turn-000009', 9)]),
        unit('u-other', '其他轮结论不得进入查询', [reference('turn-000001', 1)]),
        unit('u-multi', '跨轮锚点结论', [reference('turn-000003', 5), reference('turn-000009', 9)]),
      ],
    }, {
      foldId: 'future-fold',
      checkpoint: 99,
      availableCutoff: 99,
      units: [unit('u-future', '未来结论不可见', [reference('turn-000009', 9)])],
    }],
  };
}

const fakeEmbedder = async (text, kind) => {
  if (kind === 'document') {
    if (text.includes('主题3') || text.includes('主题7')) return [0.2, 0.8];
    return [0.9, 0.1];
  }
  return text.includes('锚点摘要') ? [0, 1] : [1, 0];
};

test('citation related uses symmetric raw-turn window, RRF order, and chronological nav', async () => {
  const documentCalls = [];
  const result = await relatedCitationState({
    state: citationState(),
    sessionId: 's1',
    events: conversation(),
    cutoff: 14,
    turnId: 'turn-000009',
    before: 2,
    after: 2,
    embedder: async (text, kind) => {
      if (kind === 'document') documentCalls.push(text);
      return fakeEmbedder(text, kind);
    },
  });
  assert.equal(result.anchor.turnId, 'turn-000009');
  assert.deepEqual(result.nav.prev, { turnId: 'turn-000007', seqStart: 7, seqEnd: 8 });
  assert.deepEqual(result.nav.next, { turnId: 'turn-000011', seqStart: 11, seqEnd: 12 });
  assert.equal(result.window.candidateCount, 4);
  assert.equal(documentCalls.length, 4, 'each candidate raw turn is embedded exactly once');
  assert.equal(new Set(documentCalls).size, 4);
  assert.ok(!documentCalls.some(text => text.includes('第5轮')), 'anchor is excluded');
  assert.deepEqual(result.conclusionQuery.unitIds, ['u-anchor', 'u-multi']);
  assert.deepEqual(result.ranking.queryChannels, ['raw', 'conclusion']);
  assert.equal(result.candidates.length, 3);
  assert.ok(result.candidates.every(candidate => candidate.kind === 'raw-turn'));
  assert.ok(result.candidates.every((candidate, index, rows) => index === 0 || rows[index - 1].rrf >= candidate.rrf));
  assert.equal(result.selected.kind, 'raw-turn');
  assert.match(result.selected.text, /原文回答/);
  assert.ok(!JSON.stringify(result.candidates).includes('锚点摘要'), 'conclusions are not returned as candidates');
  assert.ok(!JSON.stringify(result.candidates).includes('未来结论'), 'future units are invisible');
});

test('citation related degrades to raw-only when no conclusion references the anchor', async () => {
  const state = citationState();
  state.folds = [state.folds[0]];
  state.folds[0].units = [unit('u-other', '只引用第一轮', [reference('turn-000001', 1)])];
  const result = await relatedCitationState({
    state,
    sessionId: 's1',
    events: conversation(),
    cutoff: 14,
    seq: 10,
    before: 1,
    after: 1,
    embedder: fakeEmbedder,
  });
  assert.equal(result.conclusionQuery.unitCount, 0);
  assert.equal(result.conclusionQuery.role, 'unavailable-raw-only');
  assert.deepEqual(result.ranking.queryChannels, ['raw']);
  assert.ok(result.candidates.every(candidate => candidate.channels.conclusionBm25 === undefined));
});

test('raw query remains stronger than the auxiliary conclusion query', async () => {
  const { ranked } = await rankCitationRelatedCandidates({
    anchor: { turnId: 'anchor', seqStart: 0, seqEnd: 0, text: 'ANCHOR' },
    candidates: [
      { turnId: 'raw', seqStart: 1, seqEnd: 1, text: 'RAW', ordinalGap: 1, direction: 'next' },
      { turnId: 'abstract', seqStart: 2, seqEnd: 2, text: 'ABSTRACT', ordinalGap: 2, direction: 'next' },
    ],
    conclusions: [{ unitId: 'u1', text: 'SUMMARY' }],
    embedder: async (text, kind) => {
      if (kind === 'query') return text === 'SUMMARY' ? [0, 1] : [1, 0];
      return text === 'RAW' ? [1, 0] : [0, 1];
    },
  });
  assert.equal(ranked[0].turnId, 'raw');
  assert.ok(ranked[0].rrf > ranked[1].rrf);
  assert.equal(ranked[0].channels.rawCosine.rank, 1);
  assert.equal(ranked[0].channels.conclusionCosine.rank, 2);
});

test('window boundaries and validation are explicit', () => {
  const turns = Array.from({ length: 5 }, (_, index) => ({
    turnId: `turn-${index + 1}`,
    seqStart: index + 1,
    seqEnd: index + 1,
    text: String(index + 1),
  }));
  const first = resolveCitationRelatedWindow(turns, { turnId: 'turn-1', before: 2, after: 1 });
  assert.equal(first.nav.prev, null);
  assert.deepEqual(first.candidates.map(turn => turn.turnId), ['turn-2']);
  const last = resolveCitationRelatedWindow(turns, { seq: 5, before: 1, after: 2 });
  assert.equal(last.nav.next, null);
  assert.deepEqual(last.candidates.map(turn => turn.turnId), ['turn-4']);
  assert.throws(() => resolveCitationRelatedWindow(turns, { turnId: 'turn-1', before: 0, after: 0 }), /cannot both be zero/);
  assert.throws(() => resolveCitationRelatedWindow(turns, { turnId: 'turn-1', before: -1, after: 1 }), /before/);
  assert.throws(() => resolveCitationRelatedWindow(turns, { turnId: 'turn-1', before: 21, after: 1 }), /before/);
  assert.throws(() => resolveCitationRelatedWindow(turns, { turnId: 'turn-1', seq: 1 }), /exactly one/);
  assert.throws(() => resolveCitationRelatedWindow(turns, { seq: 0 }), /positive integer/);
});

test('future raw events are excluded by the visible cutoff', async () => {
  const result = await relatedCitationState({
    state: citationState(),
    sessionId: 's1',
    events: conversation(),
    cutoff: 12,
    turnId: 'turn-000009',
    before: 0,
    after: 2,
    embedder: fakeEmbedder,
  });
  assert.equal(result.candidateCount, 1);
  assert.equal(result.selected.turnId, 'turn-000011');
  assert.equal(result.nav.next.turnId, 'turn-000011');
});

test('tool uses citation result without touching legacy root', async () => {
  let legacyReads = 0;
  const expected = { status: 'ok', mode: 'citation-raw-turn-rrf', candidates: [] };
  const tool = createMemoryRelatedTool({
    citation: async () => expected,
    resolveRoot: () => { legacyReads += 1; return null; },
  });
  const output = JSON.parse(await tool.execute({ turnId: 'turn-000009', before: 2, after: 2 }, { agent: { session: { id: 's1' } } }));
  assert.deepEqual(output, expected);
  assert.equal(legacyReads, 0);
});

test('tool falls back only when citation is absent', async () => {
  const tool = createMemoryRelatedTool({
    citation: async () => null,
    resolveRoot: () => path.resolve('.test-temp', 'related-no-active-index'),
  });
  const output = JSON.parse(await tool.execute({ turnId: 'turn-000009', window: 2 }, { agent: { session: { id: 's1' } } }));
  assert.equal(output.reason, 'active-index-not-found');
});

test('citation errors never silently fall back to legacy summaries', async () => {
  let legacyReads = 0;
  const tool = createMemoryRelatedTool({
    citation: async () => { throw new Error('citation broken'); },
    resolveRoot: () => { legacyReads += 1; return null; },
  });
  await assert.rejects(
    tool.execute({ turnId: 'turn-000009', before: 1, after: 1 }, { agent: { session: { id: 's1' } } }),
    /citation broken/,
  );
  assert.equal(legacyReads, 0);
});
