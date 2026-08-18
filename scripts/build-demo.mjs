import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createPublicDemoSnapshot } from '../lib/public-demo-fixture.mjs';

const sourceDir = new URL('../public/', import.meta.url);
const distDir = new URL('../dist/', import.meta.url);

await rm(distDir, { recursive: true, force: true });
await mkdir(distDir, { recursive: true });

for (const fileName of ['app.js', 'core.mjs', 'styles.css']) {
  await copyFile(new URL(fileName, sourceDir), new URL(fileName, distDir));
}

const localIndex = await readFile(new URL('index.html', sourceDir), 'utf8');
const staticIndex = localIndex
  .replace('name="codex-session-mode" content="local"', 'name="codex-session-mode" content="static-demo"')
  .replace(
    '</head>',
    '    <meta property="og:type" content="website" />\n'
      + '    <meta property="og:title" content="Codex Session Inventory" />\n'
      + '    <meta property="og:description" content="Find local Codex sessions, inspect delegation trees, and explain raw token workload." />\n'
      + '    <meta property="og:image" content="https://codex-session-inventory.vercel.app/og.png" />\n'
      + '    <meta property="og:image:width" content="1200" />\n'
      + '    <meta property="og:image:height" content="630" />\n'
      + '    <meta property="og:image:alt" content="Codex Session Inventory card showing a delegation tree and an 80 percent workload frontier." />\n'
      + '    <meta name="twitter:card" content="summary_large_image" />\n'
      + '    <meta name="twitter:title" content="Codex Session Inventory" />\n'
      + '    <meta name="twitter:description" content="A local, read-only session and subagent inventory for Codex." />\n'
      + '    <meta name="twitter:image" content="https://codex-session-inventory.vercel.app/og.png" />\n'
      + '    <meta name="twitter:image:alt" content="Codex Session Inventory card showing a delegation tree and an 80 percent workload frontier." />\n'
      + '</head>',
  );
await writeFile(new URL('index.html', distDir), staticIndex);
await writeFile(
  new URL('demo-snapshot.json', distDir),
  `${JSON.stringify(createPublicDemoSnapshot())}\n`,
);
await writeFile(new URL('robots.txt', distDir), 'User-agent: *\nAllow: /\n');

try {
  await copyFile(new URL('og.png', sourceDir), new URL('og.png', distDir));
} catch {
  // Social artwork is optional until a validated project asset exists.
}

console.log('Public synthetic demo built in dist/.');
