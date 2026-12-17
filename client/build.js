const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild-wasm');
const postcss = require('postcss');
const tailwindcss = require('tailwindcss');

async function build() {
  const clientDir = __dirname;
  const distDir = path.join(clientDir, 'dist');
  const assetsDir = path.join(distDir, 'assets');

  fs.rmSync(distDir, { recursive: true, force: true });
  fs.mkdirSync(assetsDir, { recursive: true });

  // 1. Bundle React JSX via esbuild-wasm (100% pure JS/WASM, no native .node/.exe)
  await esbuild.build({
    entryPoints: [path.join(clientDir, 'src', 'main.jsx')],
    bundle: true,
    minify: true,
    sourcemap: false,
    platform: 'browser',
    target: ['es2020'],
    jsx: 'automatic',
    outfile: path.join(assetsDir, 'app.js'),
  });

  // 2. Compile Tailwind CSS v3 via pure-JS PostCSS
  const cssInputPath = path.join(clientDir, 'src', 'index.css');
  const cssInput = fs.readFileSync(cssInputPath, 'utf8');
  const tailwindConfig = require('./tailwind.config.js');
  const cssResult = await postcss([tailwindcss(tailwindConfig)]).process(cssInput, {
    from: cssInputPath,
    to: path.join(assetsDir, 'app.css'),
  });
  fs.writeFileSync(path.join(assetsDir, 'app.css'), cssResult.css, 'utf8');

  // 3. Emit production index.html
  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>AV Advertising — Automatic Pricing & Billing Engine</title>
    <link rel="stylesheet" href="/assets/app.css" />
  </head>
  <body class="bg-slate-50 text-slate-900 antialiased">
    <div id="root"></div>
    <script src="/assets/app.js"></script>
  </body>
</html>
`;
  fs.writeFileSync(path.join(distDir, 'index.html'), html, 'utf8');
  console.log('[Build] Frontend built successfully into client/dist');
}

build()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('[Build] Failed:', err);
    process.exit(1);
  });
