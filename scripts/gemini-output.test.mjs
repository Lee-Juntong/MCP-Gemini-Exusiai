import assert from 'node:assert/strict';
import test from 'node:test';
import { truncate } from './gemini-output.mjs';

test('retains fitting strings and handles small limits', () => {
  assert.equal(truncate('', 0), '');
  assert.equal(truncate('abc', 0), '');
  assert.equal(truncate('abc', 1), '…');
  assert.equal(truncate('abc', 2), 'a…');
  assert.equal(truncate('abc', 3), 'abc');
  assert.equal(truncate('abc', 4), 'abc');
});

test('uses the longest complete prefix around a surrogate pair', () => {
  assert.equal(truncate('a😀bc', 3), 'a…');
  assert.equal(truncate('a😀bc', 4), 'a😀…');
  assert.equal(truncate('😀😀', 2), '…');
  assert.equal(truncate('😀', 2), '😀');
});

test('matches a code point reference for every cut across a mixed string', () => {
  const text = 'a𝄞文🌱\n'.repeat(12);
  for (let limit = 0; limit <= text.length + 1; limit++) {
    let prefix = '';
    for (const point of text) {
      if (prefix.length + point.length >= limit) break;
      prefix += point;
    }
    const expected = limit >= text.length ? text : limit ? prefix + '…' : '';
    assert.equal(truncate(text, limit), expected);
  }
});
