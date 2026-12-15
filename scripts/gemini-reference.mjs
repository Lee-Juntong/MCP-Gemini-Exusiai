import assert from 'node:assert/strict';
import { truncate } from './gemini-output.mjs';
function prefix(text, max) {
  let result = '';
  for (const point of text) {
    if (result.length + point.length > max) break;
    result += point;
  }
  return result;
}
let checks = 0;
for (const text of ['', 'a', 'abcd', '🌱😀a文', 'a𝄞文🌱\n'.repeat(12)]) {
  for (const marker of [undefined, '', '...', '🌱', '😀😀', 'a😀b']) {
    const suffix = marker ?? '…';
    for (let n = 0; n <= text.length + 1; n++) {
      const expected = text.length <= n ? text : suffix.length > n
        ? prefix(suffix, n) : prefix(text, n - suffix.length) + suffix;
      assert.equal(truncate(text, n, marker), expected);
      checks++;
    }
  }
}
console.log(checks, 'reference checks passed');
