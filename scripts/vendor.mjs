// 把 node_modules 里的 xterm 产物复制到 public/vendor，前端无需打包器、无需 CDN。
import { mkdir, copyFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const nm = path.join(root, 'node_modules');
const out = path.join(root, 'public', 'vendor');

const files = [
  ['@xterm/xterm/lib/xterm.mjs', 'xterm.mjs'],
  ['@xterm/xterm/css/xterm.css', 'xterm.css'],
  ['@xterm/addon-fit/lib/addon-fit.mjs', 'addon-fit.mjs'],
];

await mkdir(out, { recursive: true });
for (const [src, dst] of files) {
  await copyFile(path.join(nm, src), path.join(out, dst));
  console.log(`copied ${src} -> public/vendor/${dst}`);
}
