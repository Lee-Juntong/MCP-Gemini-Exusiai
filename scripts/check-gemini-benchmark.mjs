// Run only after reviewing both generated files. This executes the submitted code.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const folder = path.resolve(process.argv[2]);
const { truncate } = await import(pathToFileURL(path.join(folder, 'gemini-output.mjs')));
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
execFileSync(process.execPath, ['--test', 'gemini-output.test.mjs'], { cwd: folder, stdio: 'inherit' });
