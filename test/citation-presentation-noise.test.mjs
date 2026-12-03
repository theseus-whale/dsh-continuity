import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CITATION_MATCH_LIST_LIMIT, buildCitationPresentation } from '../src/citation/presentation.mjs';
import { decideCitationCue } from '../src/citation/cue.mjs';
import { formatCitationRecall } from '../src/citation/query.mjs';
import { createMemoryRecallTool } from '../src/turn-ping/memory-recall-tool.mjs';

// 5.1.15: a Fact hit carries its own raw references, and the ranked-candidate list is printed only
// by memory_recall({ showMatches: true }). Since 5.1.20 one Topic is one hit: a band slot that shows
// a Topic the result already shows is merged into that hit instead of being written again.
const ref = (seq, turnId = `turn-${String(seq).padStart(6, '0')}`) => ({ seqStart: seq, seqEnd: seq + 2, turnId });
const fact = (id, score, seq, overrides = {}) => ({
  unitId: id, score, cosine: score, bm25: score, references: [ref(seq)], text: `${id} 的结论。`, displayText: `${id} 的结论。`, ...overrides,
});
const sharedTopic = { topicKey: 'tk-shared', text: 'Activity: 共用主题。\nCurrent: 现状。\nNext: 无。' };
const otherTopic = { topicKey: 'tk-other', text: 'Activity: 另一主题。' };
const facts = () => [
  fact('best', 0.95, 100, { topic: sharedTopic }),
  fact('second', 0.94, 50, { topic: otherTopic }),
  fact('early', 0.93, 1, { topic: sharedTopic }),
  fact('late', 0.92, 200),
  fact('hidden', 0.7, 300, { topic: otherTopic }),
];
const factRecall = (root, rows = facts()) => ({ status: 'ok', matchKind: 'fact', shadowRoot: root, candidates: rows.slice(0, 5), rankedCandidates: rows });
const root = path.resolve('.test-temp', 'presentation-noise');
fs.rmSync(root, { recursive: true, force: true });

test('Fact hits carry their own raw references; no ranked list and no blind candidates by default', () => {
  const text = buildCitationPresentation(factRecall(root), { root }).text;
  assert.doesNotMatch(text, /TOP 5|候选排名/);
  assert.match(text, /best 的结论。 \[seq 100-102｜turn-000100\]/);
  assert.match(text, /late 的结论。 \[seq 200-202｜turn-000200\]/);
  // The fifth candidate is not displayed, so it is not offered as a blind coordinate either.
  assert.doesNotMatch(text, /hidden/);
  assert.doesNotMatch(text, /300-302/);
});

test('a Topic shared by several candidates is one hit: the band slot that repeats it is merged, no pointer line', () => {
  const text = buildCitationPresentation(factRecall(root), { root }).text;
  assert.equal(text.split('Activity: 共用主题。').length - 1, 1);
  assert.equal(text.split('[Topic]').length - 1, 2);
  assert.match(text, /\[Fact Match 1\]\nTopicKey: tk-shared\n\[Topic\]\nActivity: 共用主题。\nCurrent: 现状。\nNext: 无。\nbest 的结论。 \[seq 100-102｜turn-000100\]/);
  // `early` shares the best hit's Topic: until 5.1.19 the band listed it with a pointer line.
  assert.doesNotMatch(text, /early 的结论|不重复/);
  // A hit without Topic text keeps only what it has.
  assert.match(text, /\[Fact Match 3\]\nlate 的结论。 \[seq 200-202｜turn-000200\]$/);
});

test('hits without a TopicKey but with the same Topic text are deduplicated too', () => {
  const rows = [fact('a', 0.95, 10, { topicKey: 'x', topicHeader: 'Activity: 同一段主题。' }), fact('b', 0.94, 5, { topicKey: 'y', topicHeader: 'Activity: 同一段主题。' })];
  const text = buildCitationPresentation(factRecall(root, rows), { root }).text;
  assert.equal(text.split('Activity: 同一段主题。').length - 1, 1);
  assert.match(text, /\[Fact Match 2\]\nTopic 同 Fact Match 1，不重复。\nb 的结论。/);
  // The Topic header already inside the display text is not repeated.
  const inline = buildCitationPresentation(factRecall(root, [fact('c', 0.95, 1, { topicHeader: 'Activity: 内嵌。', displayText: 'Activity: 内嵌。 c 的结论。' })]), { root }).text;
  assert.equal(inline.split('Activity: 内嵌。').length - 1, 1);
});

test('showMatches appends the ranked list with scores, references, an excerpt, and marks displayed hits', () => {
  const hitsOnly = buildCitationPresentation(factRecall(root), { root }).text;
  const withList = buildCitationPresentation(factRecall(root), { root, showMatches: true }).text;
  assert.ok(withList.startsWith(hitsOnly));
  const list = withList.slice(hitsOnly.length);
  assert.match(list, /\n\n候选排名（最多 10 条，Fact 与 Topic 同一顺位，T＝Topic、F＝Fact；\* 为已展示；/);
  assert.match(list, /^1\. \*F score=0\.9500｜cosine=0\.9500｜bm25=0\.9500｜100-102\/turn-000100｜best 的结论。$/m);
  // Ranked third but merged into the first hit: no star. The third hit is the fourth candidate.
  assert.match(list, /^3\.  F score=0\.9300｜cosine=0\.9300｜bm25=0\.9300｜1-3\/turn-000001｜early 的结论。$/m);
  assert.match(list, /^4\. \*F score=0\.9200｜cosine=0\.9200｜bm25=0\.9200｜200-202\/turn-000200｜late 的结论。$/m);
  // Ranked but not displayed: no star, yet now readable instead of a blind coordinate.
  assert.match(list, /^5\.  F score=0\.7000｜cosine=0\.7000｜bm25=0\.7000｜300-302\/turn-000300｜hidden 的结论。$/m);
  assert.equal(CITATION_MATCH_LIST_LIMIT, 10);
  const many = Array.from({ length: 12 }, (_, index) => fact(`f${index}`, 0.95 - index * 0.01, 400 + index));
  const listed = buildCitationPresentation(factRecall(root, many), { root, showMatches: true }).text;
  assert.equal(listed.slice(listed.indexOf('候选排名')).split('\n').length - 1, 10);
  // A non-boolean value never turns the list on.
  assert.doesNotMatch(buildCitationPresentation(factRecall(root), { root, showMatches: 'yes' }).text, /候选排名/);
});

test('Topic recall with showMatches lists ranked topics', () => {
  const topics = [
    { topicKey: 't-a', score: 0.9, cosine: 0.9, bm25: 0.5, text: '主题甲。', foldFrom: 10, foldTo: 20, members: [fact('fa', 0.9, 10, { topicKey: 't-a' })] },
    { topicKey: 't-b', score: 0.6, cosine: 0.6, bm25: 0.2, text: '主题乙。', foldFrom: 1, foldTo: 5, members: [fact('fb', 0.6, 1, { topicKey: 't-b' })] },
    { topicKey: 't-c', score: 0.5, cosine: 0.5, bm25: 0.1, text: '主题丙。', foldFrom: 30, foldTo: 40, members: [fact('fc', 0.5, 30, { topicKey: 't-c' })] },
  ];
  const recall = { status: 'ok', matchKind: 'topic', shadowRoot: root, topicCandidates: topics, rankedTopicCandidates: topics };
  const plain = buildCitationPresentation(recall, { root }).text;
  assert.doesNotMatch(plain, /候选排名/);
  const listed = buildCitationPresentation(recall, { root, showMatches: true }).text;
  // t-b is the band-earliest slot and therefore displayed; t-c is ranked but outside the band.
  assert.match(listed, /^1\. \*T score=0\.9000｜cosine=0\.9000｜bm25=0\.5000｜主题甲。$/m);
  assert.match(listed, /^2\. \*T score=0\.6000｜cosine=0\.6000｜bm25=0\.2000｜主题乙。$/m);
  assert.match(listed, /^3\.  T score=0\.5000｜cosine=0\.5000｜bm25=0\.1000｜主题丙。$/m);
});

test('the automatic cue carries references but never the ranked list', () => {
  const cue = decideCitationCue({ recall: factRecall(root), enabled: false });
  assert.match(cue.candidate.text, /\[Fact Match 1\]/);
  assert.match(cue.candidate.text, /best 的结论。 \[seq 100-102｜turn-000100\]/);
  assert.doesNotMatch(cue.candidate.text, /TOP 5|候选排名|hidden/);
  assert.deepEqual(cue.candidate.references, [ref(100)]);
});

test('formatCitationRecall forwards showMatches and the tool exposes it while citationExpand stays legacy', async () => {
  const recall = factRecall(root);
  assert.doesNotMatch(formatCitationRecall(recall, { elapsedMs: 1 }), /候选排名/);
  assert.match(formatCitationRecall(recall, { elapsedMs: 1, showMatches: true }), /候选排名/);

  const tool = createMemoryRecallTool();
  const operation = tool.parameters.oneOf[1];
  assert.equal(operation.properties.showMatches.type, 'boolean');
  assert.equal(operation.additionalProperties, false);
  assert.match(operation.properties.citationExpand.description, /Legacy input kept for compatibility/);
  assert.match(tool.help, /showMatches=true/);
  assert.match(tool.help, /citationExpand 是旧参数/);
  assert.match(tool.help, /默认将 cosine 与 BM25 加权融合/);
  assert.doesNotMatch(tool.help, /等权融合|TOP 5/);

  let seen = null;
  const wired = createMemoryRecallTool({
    citation: async args => { seen = args; return 'text'; },
    resolveSessionQuery: () => ({ readSession: async () => ({ events: [{ seq: 1 }], surface: { nodes: [1] } }) }),
  });
  await wired.execute({ query: 'q', showMatches: true }, { agent: { session: { id: 's1' } } });
  assert.equal(seen.showMatches, true);
  await wired.execute({ query: 'q' }, { agent: { session: { id: 's1' } } });
  assert.equal(seen.showMatches, false);
});
