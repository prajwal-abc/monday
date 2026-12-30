// Copies the few browser libraries the pages use into public/vendor. Runs before every build.
import fs from 'node:fs';
const font = '@fontsource-variable/hanken-grotesk/files/hanken-grotesk-latin';
const files = {
  'preact.js': 'preact/dist/preact.mjs',
  'hooks.js': 'preact/hooks/dist/hooks.mjs',
  'htm.js': 'htm/dist/htm.module.js',
  'font.woff2': `${font}-wght-normal.woff2`,
  'font-ext.woff2': `${font}-ext-wght-normal.woff2`,
};
const at = (p) => new URL(p, import.meta.url);
fs.mkdirSync(at('../public/vendor/'), { recursive: true });
for (const [name, from] of Object.entries(files)) {
  let body = fs.readFileSync(at(`../node_modules/${from}`));
  // Browsers can't resolve a bare "preact" import, so point it at the copied file.
  if (name === 'hooks.js') body = body.toString().replace(/from\s*(["'])preact\1/g, 'from"/vendor/preact.js"');
  fs.writeFileSync(at(`../public/vendor/${name}`), body);
}
