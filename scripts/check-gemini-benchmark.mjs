import fs from 'node:fs';
import path from 'node:path';
import { verify } from './gemini-verify.mjs';

if (!process.argv[2]) throw new Error('Expected a benchmark directory');
const files = ['gemini-output.mjs', 'gemini-output.test.mjs'].map(name => {
  const file = path.resolve(process.argv[2], name);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16000) throw new Error('Invalid fixture');
  return { name, bytes: fs.readFileSync(file) };
});
const reference = fs.readFileSync(new URL('./gemini-reference.mjs', import.meta.url), 'utf8');
console.log(await verify(files, { tests: true, reference }));
