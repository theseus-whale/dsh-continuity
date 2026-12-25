import { createHash } from 'node:crypto';
import { eventText } from './source-view.mjs';
import { clipUtf8 } from './raw-read.mjs';
import { continuityToolDescription, withToolHelp } from '../tool-help.mjs';

const HELP = `按当前会话的 seq 闭区间读取原始对话，用来核对旧消息和精确措辞；不做模糊检索或自动扩展。
参数：action=help 返回本说明；正常读取时 fromSeq、toSeq 必填。最多 4096 UTF-8 字节，截断时缩小范围续读。`;

const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

export function createReadSeqRangeTool({ sessionQuery, resolveSessionQuery, maxBytes = 4096, allowedSessionIds = null } = {}) {
  const resolve = (exec) => {
    if (typeof resolveSessionQuery === 'function') return resolveSessionQuery(exec);
    return sessionQuery;
  };
  return {
    name: 'read_seq_range',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: withToolHelp({
      type: 'object',
      additionalProperties: false,
      properties: {
        fromSeq: { type: 'integer', description: 'Inclusive start seq.' },
        toSeq: { type: 'integer', description: 'Inclusive end seq.' },
      },
      required: ['fromSeq', 'toSeq'],
    }),
    output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: String(value ?? '') }] },
    timeoutMs: 20_000,
    isConcurrencySafe: () => true,
    async execute(args = {}, exec = {}) {
      if (args.action === 'help') return HELP;
      const service = resolve(exec);
      if (!service || typeof service.readSession !== 'function') throw new Error('read_seq_range: sessionQuery unavailable');
      const fromSeq = Number(args.fromSeq);
      const toSeq = Number(args.toSeq);
      if (!Number.isInteger(fromSeq) || !Number.isInteger(toSeq) || fromSeq > toSeq) throw new Error('read_seq_range: invalid range');
      const sessionId = exec?.agent?.session?.id;
      if (!sessionId) throw new Error('read_seq_range: no current session');
      if (Array.isArray(allowedSessionIds) && allowedSessionIds.length > 0 && !allowedSessionIds.map(String).includes(String(sessionId))) {
        throw new Error('read_seq_range: session not enabled for canary');
      }
      const session = exec.agent.session;
      let events;
      if (typeof session.readEvents === 'function' && Number.isSafeInteger(session.seq)) {
        const start = Math.max(0, fromSeq);
        const end = Math.min(session.seq, toSeq + 1);
        events = start < end ? await session.readEvents(start, end) : [];
      } else {
        const snapshot = await service.readSession(String(sessionId));
        events = (Array.isArray(snapshot?.events) ? snapshot.events : [])
          .filter(event => Number(event.seq) >= fromSeq && Number(event.seq) <= toSeq)
          .sort((a, b) => Number(a.seq) - Number(b.seq));
      }
      const selected = [];
      for (const event of events) {
        if (!['user/message', 'assistant/message', 'tool/result'].includes(event.type)) continue;
        const text = eventText(event);
        if (!text.trim()) continue;
        selected.push({ seq: Number(event.seq), type: event.type, text, recordLine: JSON.stringify(event) });
      }
      const full = selected.map((row) => `[${row.type} | seq=${row.seq}]\n${row.text}`).join('\n\n');
      const clipped = clipUtf8(full, maxBytes);
      return JSON.stringify({
        fromSeq,
        toSeq,
        seqs: selected.map((row) => row.seq),
        rawTextSha256: sha(full),
        rawRecordSha256: sha(selected.map((row) => row.recordLine).join('\n')),
        returnedSha256: sha(clipped.text),
        text: clipped.text,
        truncated: clipped.truncated,
        originalBytes: clipped.originalBytes,
        returnedBytes: clipped.bytes,
      });
    },
  };
}
