const DESCRIPTION_PREFIX = '[dsh-continuity] ';

/**
 * Keep the tool-facing description and the panel/help text on the same source.
 * The prefix also lets the panel identify this package's actually registered
 * tools when a Host schema omits custom fields such as `help`.
 */
export function continuityToolDescription(help) {
  const text = String(help ?? '').trim();
  if (!text) throw new Error('tool help: non-empty help text required');
  return `${DESCRIPTION_PREFIX}${text}`;
}

/** Recover package-owned help from an observed Host schema without a name list. */
export function observedToolHelp(tool) {
  if (typeof tool?.help === 'string' && tool.help.trim()) return tool.help;
  const description = String(tool?.description ?? '');
  return description.startsWith(DESCRIPTION_PREFIX)
    ? description.slice(DESCRIPTION_PREFIX.length)
    : null;
}

const HELP_ACTION = {
  type: 'string',
  const: 'help',
  description: 'Return this tool\'s usage without reading session state or calling a provider.',
};

/**
 * Add action="help" using only the Host-enforced JSON Schema subset.
 * Every oneOf branch is a complete object schema: the help branch accepts no
 * operation fields, while operation branches do not declare action="help".
 * Thus help mixed with operation arguments matches zero branches, and exactly
 * one branch accepts each valid call. Root-level type/properties beside oneOf
 * are deliberately avoided because the Host rejects that combination.
 */
export function withToolHelp(parameters, operationAlternatives = null) {
  const { required = [], ...base } = parameters;
  if (base.type !== 'object') throw new Error('tool help: object parameters required');
  if (Object.hasOwn(base.properties ?? {}, 'action')) {
    throw new Error('tool help: operation schema must not predeclare action');
  }
  const operations = operationAlternatives ?? [{ required }];
  return {
    oneOf: [
      {
        type: 'object',
        additionalProperties: false,
        properties: { action: HELP_ACTION },
        required: ['action'],
      },
      ...operations.map(operation => ({
        ...base,
        ...operation,
        properties: { ...(base.properties ?? {}) },
        required: [...(operation.required ?? [])],
      })),
    ],
  };
}
