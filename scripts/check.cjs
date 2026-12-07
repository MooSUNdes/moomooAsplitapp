const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const failures = [];
const assets = new Set();
const scriptFiles = new Set(['sw.js', 'festive.js']);
const inlineScripts = [];
const handlers = [];
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const fail = message => failures.push(message);
const decode = value => value.replace(/&(?:#(\d+)|#x([\da-f]+)|(amp|quot|apos|lt|gt));/gi,
  (match, decimal, hex, named) => decimal || hex
    ? String.fromCodePoint(parseInt(decimal || hex, decimal ? 10 : 16))
    : ({ amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' })[named.toLowerCase()]);

function attributes(text) {
  const values = Object.create(null);
  const pattern = /(?:^|\s)([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const match of text.matchAll(pattern)) values[match[1].toLowerCase()] = decode(match[2] ?? match[3] ?? match[4] ?? '');
  return values;
}

function localAsset(reference, source = 'index.html') {
  const value = reference.trim();
  if (!value || value.startsWith('#') || value.startsWith('//') || /^[a-z][a-z\d+.-]*:/i.test(value)) return null;
  let pathname;
  try { pathname = decodeURIComponent(value.split(/[?#]/, 1)[0]); }
  catch { fail(`${source}: invalid asset URL ${reference}`); return null; }
  const resolved = pathname.startsWith('/')
    ? path.resolve(root, '.' + pathname)
    : path.resolve(root, path.dirname(source), pathname);
  const relative = path.relative(root, resolved);
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    fail(`${source}: asset escapes project directory: ${reference}`);
    return null;
  }
  let file = resolved;
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    fail(`${source}: missing local asset ${reference}`);
    return null;
  }
  const name = path.relative(root, file);
  assets.add(name);
  return name;
}

function cssAssets(css, source) {
  for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)/gi)) {
    localAsset(match[1] ?? match[2] ?? match[3], source);
  }
}

// Read actual static markup only. JS template strings and SVG data URLs inside
// style blocks are not live HTML elements and must not produce duplicate IDs.
let markup = html.replace(/<!--[\s\S]*?-->/g, '');
markup = markup.replace(/<script\b((?:"[^"]*"|'[^']*'|[^'">])*)>([\s\S]*?)<\/script\s*>/gi,
  (full, attrText, source) => {
    const attrs = attributes(attrText);
    const type = (attrs.type || '').trim().toLowerCase();
    if (!attrs.src && (!type || type === 'module' || /^(?:text|application)\/(?:java|ecma)script$/.test(type))) {
      inlineScripts.push({ source, module: type === 'module' });
    }
    return `<script ${attrText}></script>`;
  });
markup = markup.replace(/<style\b[^>]*>([\s\S]*?)<\/style\s*>/gi, (full, css) => {
  cssAssets(css, 'index.html');
  return '';
});
const ids = new Set();
for (const tag of markup.matchAll(/<([a-z][\w:-]*)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
  const name = tag[1].toLowerCase(), attrs = attributes(tag[2]);
  if (attrs.id) {
    if (ids.has(attrs.id)) fail(`index.html: duplicate static id "${attrs.id}"`);
    ids.add(attrs.id);
  }
  if (['script', 'img', 'source', 'video', 'audio', 'iframe', 'input'].includes(name) && attrs.src) {
    const asset = localAsset(attrs.src);
    if (name === 'script' && asset) scriptFiles.add(asset);
  }
  if (name === 'link' && attrs.href) localAsset(attrs.href);
  if (attrs.poster) localAsset(attrs.poster);
  if (attrs.style) cssAssets(attrs.style, 'index.html');
  for (const [key, source] of Object.entries(attrs)) if (/^on[a-z]+$/.test(key)) handlers.push({ label: `${name}.${key}`, source });
}

for (const file of [...assets].filter(file => /\.css$/i.test(file))) cssAssets(fs.readFileSync(path.join(root, file), 'utf8'), file);
const serviceWorker = fs.readFileSync(path.join(root, 'sw.js'), 'utf8');
const core = serviceWorker.match(/\bconst\s+CORE_ASSETS\s*=\s*(\[[\s\S]*?\])\s*;/);
if (!core) fail('sw.js: cannot locate the static CORE_ASSETS list');
else {
  try {
    const list = vm.runInNewContext(`(${core[1]})`, {}, { timeout: 1000 });
    if (!Array.isArray(list) || list.some(item => typeof item !== 'string')) throw new Error('expected an array of asset paths');
    for (const item of list) localAsset(item, 'sw.js');
  } catch (error) { fail(`sw.js: invalid CORE_ASSETS: ${error.message}`); }
}
if (!inlineScripts.some(script => script.module)) fail('index.html: no application module found');

// node --check parses the complete module (including bindings and startup),
// without resolving CDN imports or executing any application code.
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'splitapp-check-'));
const created = [];
try {
  for (const [index, script] of inlineScripts.entries()) {
    const file = path.join(temp, `inline-${index + 1}.${script.module ? 'mjs' : 'cjs'}`);
    fs.writeFileSync(file, script.source); created.push(file);
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    if (result.error || result.status !== 0) fail(`index.html script ${index + 1}: ${result.error?.message || result.stderr || result.stdout}`);
  }
  for (const file of scriptFiles) {
    const result = spawnSync(process.execPath, ['--check', path.join(root, file)], { encoding: 'utf8' });
    if (result.error || result.status !== 0) fail(`${file}: ${result.error?.message || result.stderr || result.stdout}`);
  }
  for (const handler of handlers) {
    try { new vm.Script(`(function(event){\n${handler.source}\n})`, { filename: `index.html:${handler.label}` }); }
    catch (error) { fail(`${handler.label}: ${error.message}`); }
  }
} finally {
  for (const file of created) fs.unlinkSync(file);
  fs.rmdirSync(temp);
}

if (failures.length) {
  console.error(failures.map(message => `FAIL ${message}`).join('\n'));
  process.exit(1);
}
console.log(`Static checks passed: ${ids.size} IDs, ${assets.size} local assets, ${inlineScripts.length + scriptFiles.size} scripts, ${handlers.length} inline handlers.`);
if (process.argv.includes('--static-only')) process.exit(0);

function discoverTests(directory) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(directory, entry.name);
    return entry.isDirectory() ? discoverTests(file) : /\.test\.[cm]?js$/.test(entry.name) ? [file] : [];
  });
}
const tests = discoverTests(path.join(root, 'tests')).sort();
if (!tests.length) throw new Error('No regression tests found');
console.log(`Running ${tests.length} regression test files with ${process.version}. No package installation or Firebase connection is needed.`);
const result = spawnSync(process.execPath, ['--test', ...tests], { cwd: root, stdio: 'inherit' });
if (result.error) console.error(result.error.message);
process.exit(result.error ? 1 : result.status ?? 1);
