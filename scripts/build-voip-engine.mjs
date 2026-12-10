import { existsSync, lstatSync, mkdirSync, rmSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');
const engineDir = join(rootDir, 'vendor', 'voip-engine');
const args = new Set(process.argv.slice(2));
const linkOnly = args.has('--link-only');

function ensureRootPackageLink() {
  const rootNodeModules = join(rootDir, 'node_modules');
  const linkPath = join(rootNodeModules, 'voip-engine');
  if (existsSync(join(linkPath, 'package.json'))) {
    return;
  }

  mkdirSync(rootNodeModules, { recursive: true });
  try {
    lstatSync(linkPath);
    rmSync(linkPath, { recursive: true, force: true });
  } catch {
    // Link path does not exist yet.
  }

  const target =
    process.platform === 'win32' ? engineDir : '../vendor/voip-engine';
  symlinkSync(
    target,
    linkPath,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  console.log('[build-voip-engine] Linked node_modules/voip-engine -> vendor/voip-engine');
}

function runTsc(tsconfigName) {
  const tscBin = join(
    rootDir,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'tsc.cmd' : 'tsc',
  );
  if (!existsSync(tscBin)) {
    throw new Error(
      `[build-voip-engine] Missing root TypeScript compiler at ${tscBin}. Run npm install first.`,
    );
  }

  const result = spawnSync(tscBin, ['-p', join(engineDir, tsconfigName)], {
    stdio: 'inherit',
    cwd: engineDir,
    shell: process.platform === 'win32',
  });

  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

ensureRootPackageLink();

if (!linkOnly) {
  runTsc('tsconfig.json');
  runTsc('tsconfig.worker.json');

  const expectedOutputs = [
    join(engineDir, 'dist', 'index.mjs'),
    join(engineDir, 'dist', 'index.d.mts'),
    join(engineDir, 'dist', 'worker-bootstrap.mjs'),
    join(engineDir, 'assets', 'wasm', 'whatsapp.wasm'),
  ];

  for (const file of expectedOutputs) {
    if (!existsSync(file)) {
      throw new Error(
        `[build-voip-engine] Build completed but missing expected file: ${file}`,
      );
    }
  }
}
