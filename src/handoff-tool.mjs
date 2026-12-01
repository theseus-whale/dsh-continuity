import { join } from 'node:path';
import { assetMarker } from './assets.mjs';
import { handoffText, writeHandoff } from './handoff.mjs';
import { continuityToolDescription, withToolHelp } from './tool-help.mjs';

const HELP = `把 PTC 子任务的结果登记为父会话可见产物，并保留决策、未完成项和来源 seq。
参数：action=help 返回本说明；正常登记时 childSessionId、runId、summary 必填；decisions、open、artifacts 等可选。`;

const PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    childSessionId: { type: 'string', description: 'Child/PTC session id.' },
    runId: { type: 'string', description: 'PTC workflow run id.' },
    summary: { type: 'string', description: 'Bounded task result for the parent; do not truncate decisions.' },
    status: { type: 'string', description: 'Optional status, default ok.' },
    decisions: { type: 'array', items: { type: 'string' }, description: 'Why the child chose this result.' },
    open: { type: 'array', items: { type: 'string' }, description: 'Unfinished work.' },
    artifacts: { type: 'array', items: { type: 'string' }, description: 'Relative artifact paths.' },
    sourceSeqs: { type: 'array', items: { type: 'integer' }, description: 'Child event seqs worth retrieving.' },
    confidence: { type: 'string', enum: ['high', 'medium', 'low'] },
  },
  required: ['childSessionId', 'runId', 'summary'],
};

function defaultHome() {
  return join(process.env.USERPROFILE ?? process.env.HOME ?? '', '.dsh', 'continuity');
}

export function createHandoffTool({ home = defaultHome() } = {}) {
  return {
    name: 'ptc_handoff',
    help: HELP,
    description: continuityToolDescription(HELP),
    parameters: withToolHelp(PARAMETERS),
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: String(value ?? '') }],
    },
    timeoutMs: 20_000,
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const input = args !== null && typeof args === 'object' ? args : {};
      if (input.action === 'help') return HELP;
      const parentSessionId = exec?.agent?.session?.id ?? exec?.agent?.id;
      if (parentSessionId === undefined || parentSessionId === null) {
        throw new Error('ptc_handoff: no current parent session id');
      }
      const result = await writeHandoff({ home, parentSessionId: String(parentSessionId), envelope: input });
      return [
        handoffText(result.envelope),
        assetMarker(result.written.row, 'child'),
      ].join('\n');
    },
  };
}
