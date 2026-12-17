// Builds the self-contained release archives: harness + the official Node.js runtime (with npm/npx), so users need
// neither Node, git nor node_modules. Run in CI (.github/workflows/release.yml) or by hand:
//   node scripts/package.mjs --all --out dist            all targets
//   node scripts/package.mjs --target darwin-arm64       one target (darwin|linux|win - arm64|x64)
// Needs: node 22.18+, tar, and unzip/zip for the win target. Output: dist/harness-<target>.tar.gz|.zip,
// dist/harness-app.tar.gz (only the app files, used by the self-updater), dist/version.txt, dist/SHA256SUMS.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { build } from 'esbuild';

const NODE_VERSION = '24.14.0'; // the Node.js shipped to users; bump together with engines
const TARGETS = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64', 'win-x64'];
const root = resolve(import.meta.dirname, '..');
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1] ?? true; };
const out = resolve(arg('out') || join(root, 'dist'));
const version = String(arg('version') || JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version).replace(/^v/, '');
const targets = arg('all') ? TARGETS : [arg('target')].filter(Boolean);
if (!targets.length || targets.some((t) => !TARGETS.includes(t))) { console.error(`usage: package.mjs --all | --target <${TARGETS.join('|')}> [--out dir] [--version x.y.z]`); process.exit(2); }

const sh = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'inherit', 'inherit'] });
const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');
const work = join(out, '.work');
rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
mkdirSync(join(out, '.cache'), { recursive: true });

// 1. the app: one JavaScript file with every dependency inside it, plus the data files it reads
const app = join(work, 'app');
await build({
  entryPoints: [join(root, 'src/main.ts')], outfile: join(app, 'src/main.mjs'), bundle: true, platform: 'node', format: 'esm', target: 'node22',
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" }, logLevel: 'warning',
});
for (const item of ['skills', 'mcp.json', 'LICENSE', 'README.md', '.env.example', 'package.json']) cpSync(join(root, item), join(app, item), { recursive: true });
writeFileSync(join(app, 'bundle.json'), JSON.stringify({ version }));
const pkg = JSON.parse(readFileSync(join(app, 'package.json'), 'utf8'));
writeFileSync(join(app, 'package.json'), JSON.stringify({ ...pkg, version }, null, 2)); // harness --version reads this
rmSync(join(app, 'skills/.DS_Store'), { force: true });
console.log(`app bundled (${version})`);

// 2. app-only archive for the self-updater (same files, no Node)
sh('tar', ['-czf', join(out, 'harness-app.tar.gz'), '-C', app, '.']);

// 3. per target: app + the official Node.js runtime
async function nodeFor(target) {
  const [os, arch] = target.split('-');
  const name = `node-v${NODE_VERSION}-${os}-${arch}`;
  const file = os === 'win' ? `${name}.zip` : `${name}.tar.gz`;
  const dest = join(out, '.cache', file);
  const base = `https://nodejs.org/dist/v${NODE_VERSION}`;
  if (!existsSync(dest)) {
    const res = await fetch(`${base}/${file}`);
    if (!res.ok) throw new Error(`could not download ${base}/${file}: HTTP ${res.status}`);
    writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
  }
  const sums = await (await fetch(`${base}/SHASUMS256.txt`)).text();
  const want = sums.split('\n').find((l) => l.endsWith(` ${file}`))?.split(/\s+/)[0];
  if (!want || want !== sha(dest)) { rmSync(dest, { force: true }); throw new Error(`checksum mismatch for ${file}`); }
  return { dest, name, os };
}

for (const target of targets) {
  const { dest, name, os } = await nodeFor(target);
  const stage = join(work, target);
  const bundle = join(stage, 'harness');
  mkdirSync(stage, { recursive: true });
  cpSync(app, bundle, { recursive: true });
  if (os === 'win') sh('unzip', ['-q', dest, '-d', stage]); else sh('tar', ['-xzf', dest, '-C', stage]);
  renameSync(join(stage, name), join(bundle, 'node'));
  // keep node, npm and npx; drop headers, docs and corepack
  for (const junk of ['include', 'share', 'CHANGELOG.md', 'README.md', 'lib/node_modules/corepack', 'node_modules/corepack', 'bin/corepack', 'corepack', 'corepack.cmd']) rmSync(join(bundle, 'node', junk), { recursive: true, force: true });
  writeFileSync(join(bundle, 'bundle.json'), JSON.stringify({ version, target, node: NODE_VERSION }));
  const archive = join(out, os === 'win' ? `harness-${target}.zip` : `harness-${target}.tar.gz`);
  rmSync(archive, { force: true });
  if (os === 'win') sh('zip', ['-qr', archive, 'harness'], stage); else sh('tar', ['-czf', archive, '-C', stage, 'harness']);
  console.log(`${archive} (${(readdirSync(bundle).length)} entries)`);
}

writeFileSync(join(out, 'version.txt'), `${version}\n`);
const files = readdirSync(out).filter((f) => /^harness-.*\.(tar\.gz|zip)$/.test(f)).sort();
writeFileSync(join(out, 'SHA256SUMS'), `${files.map((f) => `${sha(join(out, f))}  ${f}`).join('\n')}\n`);
rmSync(work, { recursive: true, force: true });
console.log(`done: ${files.join(', ')}`);
