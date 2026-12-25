import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { hashJsonStringBody } from '../src/citation/json-hash.mjs';
import { prepareCitationFoldPlans, identifyCitationPlan, materializeCitationPlan, prepareCitationRequest } from '../src/citation/fold.mjs';
import { generateTopicCitationSummary } from '../src/citation/topic-steps.mjs';
import { alignUnitsToRawTurnsV2 } from '../src/citation/alignment-v2.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const tricky = 'x'.repeat(16383) + '🐋\n"\\\u0000\u001f\ud800A\udc00' + '测'.repeat(19000);
test('streamed JSON preserves controls, non-BMP characters at a boundary and unpaired surrogates', () => {
  for (const text of [tricky, '', '\ud800'.repeat(16384) + '🐋', 'x'.repeat(32768)]) {
    const stream = createHash('sha256').update('"');
    hashJsonStringBody(stream, text);
    assert.equal(stream.update('"').digest('hex'), hash(JSON.stringify(text)));
  }
});

test('cache-only, segmented and public views agree including retries and split raw turns', async () => {
  const events = [
    {seq:0,type:'user/message',data:{source:{kind:'user'},content:'测试'}},
    {seq:1,type:'tool/result',data:{text:tricky}},
    {seq:2,type:'compaction/summary',data:{from:0,to:1,compactionId:'1'}},
  ];
  const [raw] = (await prepareCitationFoldPlans({sessionId:'sid',events})).plans;
  const publicPlan = materializeCitationPlan(raw);
  const segmented = prepareCitationRequest(raw);
  assert.equal(identifyCitationPlan(raw).sourceViewSha256,hash(publicPlan.sourceView));
  assert.equal(segmented.sourceParts.join(''),publicPlan.sourceView);
  assert.equal(segmented.sourceViewSha256,hash(publicPlan.sourceView));
  assert.deepEqual(segmented.turnDocs,publicPlan.turnDocs);
  const run = async plan => {
    const calls = [];
    const answers = ['[Facts]\n测试。','[Facts]\n[Fact 1]测试。',
      '[Topic 1]\nName: 测试\nExtends: new\nFacts: Fact 1',
      '[Topic 1]\nActivity: 测试。\nCurrent: 完成。\nNext: 无。'];
    const result = await generateTopicCitationSummary({
      ...plan, embedder:async()=>[1,0],
      provider:async({prompt,chunk})=>{calls.push({prompt,chunk});return {text:answers.shift()};}
    });
    const inputs = calls.map((item,i)=>({stage:result.attempts[i].stage,...item}));
    assert.equal(calls.length,4);
    assert.equal(result.stageHostInputSha256,hash(JSON.stringify(inputs)));
    assert.equal(result.projection.rawSha256,hash(JSON.stringify(plan.turnDocs)));
    assert.equal(result.projection.rawViewSha256,result.projection.rawSha256);
    return {result,calls};
  };
  assert.deepEqual(await run(segmented),await run(publicPlan));
});

test('alignment keeps the best segment score across documents and queries', async () => {
  const docs = ['x'.repeat(1800)+'apple','banana'].map((text,i)=>({text,seqStart:i,seqEnd:i,turnId:'t'+i}));
  const embedded=[];
  const aligned = await alignUnitsToRawTurnsV2({
    turnDocs:docs,units:[{text:'apple'},{text:'banana'}],
    embedder:async (text,mode)=>{
      if(mode==='document') embedded.push(text);
      return text==='apple'?[1,0]:text==='banana'?[0,1]:[-1,0];
    }
  });
  assert.equal(embedded.length,3);
  assert.deepEqual(aligned.map(x=>x.reference.turnId),['t0','t1']);
  assert.deepEqual(aligned.map(x=>x.candidates[0].cosine),[1,1]);
});
