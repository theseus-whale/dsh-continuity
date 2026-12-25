// Stream the inside of a JSON string. Keep each valid surrogate pair
// together and let JSON.stringify escape lone surrogates and controls.
export function hashJsonStringBody(hash, chunk) {
  for (let start = 0; start < chunk.length;) {
    let end = Math.min(start + 16384, chunk.length);
    if (end < chunk.length && /[\uD800-\uDBFF]/.test(chunk[end - 1])) end--;
    hash.update(JSON.stringify(chunk.slice(start, end)).slice(1, -1));
    start = end;
  }
}
