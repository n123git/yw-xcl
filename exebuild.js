import { build } from 'esbuild';
import { inject } from 'postject';
import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, readFile, rm, writeFile, chmod } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { basename, join } from 'node:path';
import { tmpdir } from 'node:os';

const root = fileURLToPath(new URL('./', import.meta.url));
const tmp = join(tmpdir(), 'yw-xcl-build');
const out = join(root, 'dist');
const isWin = process.platform === 'win32';
const exe = join(out, isWin ? 'yw-xcl.exe' : 'yw-xcl');

await rm(tmp, { recursive: true, force: true });
await mkdir(tmp, { recursive: true });
await mkdir(out, { recursive: true });

const bundle = join(tmp, 'cli.cjs');
await build({
  entryPoints: [join(root, 'src/cli.ts')],
  outfile: bundle,
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  legalComments: 'none',
});

await writeFile(bundle, (await readFile(bundle, 'utf8')).replace(/^#!.*\n/, '')); // no shebangs for us

// make the sea blob
const config = join(tmp, 'sea-config.json');
const blob = join(tmp, 'sea-prep.blob');
await writeFile(config, JSON.stringify({
  main: bundle,
  output: blob,
  disableExperimentalSEAWarning: true,
}));
execFileSync(process.execPath, ['--experimental-sea-config', config], { stdio: 'inherit' });

// copy node binary & inject
const NODE_SEA_FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';
await copyFile(process.execPath, exe);
if (!isWin) await chmod(exe, 0o755); // deadass the first time I've used octals in god knows how long

await inject(exe, 'NODE_SEA_BLOB', await readFile(blob), {sentinelFuse: NODE_SEA_FUSE, ...(process.platform === 'darwin' ? { machoSegmentName: 'NODE_SEA' } : {}),});

const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
const rebased = JSON.parse(JSON.stringify({ bin: pkg.bin, exports: pkg.exports }).replaceAll(`${basename(out)}/`, ''));
const { name, version, description, type, engines } = pkg;
await writeFile(join(out, 'package.json'), JSON.stringify({ name, version, description, type, engines, ...rebased }, null, 2) + '\n');
await Promise.all(['README.md', 'LICENSE.md', 'package-lock.json'].map(f => copyFile(join(root, f), join(out, f))));

await rm(tmp, { recursive: true, force: true });
console.log(`Built ${exe}`);
