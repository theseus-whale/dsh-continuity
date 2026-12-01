/** Shared tokenizer for BM25. */
export function tokenize(text) {
  const raw = String(text ?? '').toLowerCase();
  const tokens = raw.match(/[a-z0-9_]+/g) ?? [];
  // Never join unrelated Chinese segments across whitespace, digits or punctuation.
  for (const match of raw.matchAll(/[\u4e00-\u9fff]+/g)) {
    const chars = [...match[0]];
    if (chars.length === 1) tokens.push(chars[0]);
    for (let index = 0; index + 1 < chars.length; index += 1) tokens.push(chars[index] + chars[index + 1]);
  }
  // Treat an unknown quantity and a concrete quantity as the same lexical feature.
  const quantity = String.raw`(?:\d+(?:\.\d+)?|多少|几)`;
  for (const match of raw.matchAll(new RegExp(`第\\s*${quantity}\\s*([\\u4e00-\\u9fff])`, 'g'))) {
    tokens.push(`第#${match[1]}`);
  }
  for (const match of raw.matchAll(new RegExp(`${quantity}\\s*([\\u4e00-\\u9fff])`, 'g'))) {
    tokens.push(`#${match[1]}`);
  }
  return tokens;
}
