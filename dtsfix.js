import { copyFile, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*)(['"])(\.{1,2}\/[^'"]+)\.ts\2/g;

const rewrite = text => text.replace(SPECIFIER, '$1$2$3.js$2');

const root = fileURLToPath(new URL('./dist/', import.meta.url));
let changed = 0;

const walk = async dir => {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);

    if (entry.isDirectory()) {
      await walk(path);
      continue;
    }
    if (!entry.name.endsWith('.d.ts')) continue;

    const source = await readFile(path, 'utf8');
    const output = rewrite(source);
    if (output === source) continue;

    await writeFile(path, output);
    changed++;
  }
};

await walk(root);
await copyFile(
  fileURLToPath(new URL('./src/algorithms/crc32.d.ts', import.meta.url)),
  join(root, 'algorithms/crc32.d.ts'),
);

if (changed === 0) {
  console.error('fix-dts: no declaration files needed rewriting');
  process.exitCode = 1;
}
