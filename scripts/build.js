const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const rootDir = path.resolve(__dirname, '..');
const clientDir = path.join(rootDir, 'client');
const clientEsbuildPath = path.join(clientDir, 'node_modules', 'esbuild-wasm');
const npmCmd = process.platform === 'win32' ? 'npm.cmd' : 'npm';

if (!fs.existsSync(clientEsbuildPath)) {
  console.log('[Build] Installing client dependencies...');
  execFileSync(npmCmd, ['--prefix', clientDir, 'install', '--no-audit', '--no-fund'], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
}

console.log('[Build] Building client bundle...');
execFileSync(process.execPath, [path.join(clientDir, 'build.js')], {
  stdio: 'inherit',
});

const expectedFiles = [
  path.join(clientDir, 'dist', 'index.html'),
  path.join(clientDir, 'dist', 'assets', 'app.js'),
  path.join(clientDir, 'dist', 'assets', 'app.css'),
];

for (const filePath of expectedFiles) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Build verification failed: missing ${filePath}`);
  }
}

console.log('[Build] Verified client/dist output.');
