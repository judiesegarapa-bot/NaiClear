// Create a single double-clickable HTML file from the same sources as Pages.
// No runtime dependencies, HTTP server or network request for application code.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { resolve } from 'node:path';

const source = async name => (await readFile(new URL('./docs/' + name, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
const digest = text => "'sha256-" + createHash('sha256').update(text).digest('base64') + "'";
const svg = async name => 'data:image/svg+xml;base64,' + Buffer.from(await source(name)).toString('base64');

// These files have flat named imports and no default exports. Check each
// dependency in order and fail the build if a new import is missing.
async function bundle(files) {
  const seen = new Set(), parts = [];
  for (const file of files) {
    let js = await source(file);
    js = js.replace(/^import \{ (.+?) \} from ['"]\.\/(.+?\.js)(?:\?[^'"]+)?['"];$/gm, (_, names, dep) => {
      if (!seen.has(dep)) throw new Error('Missing module ' + dep);
      return names.split(', ').map(name => {
        const [local, alias] = name.split(' as ');
        return alias ? 'const ' + alias + ' = ' + local + ';' : '';
      }).join('\n');
    });
    parts.push(js.replace(/^export (?=(?:async )?(?:class|function) )/gm, ''));
    seen.add(file);
  }
  return '"use strict";\n' + parts.join('\n');
}

const worker = await bundle(['crc.js', 'resolution.js', 'literals.js', 'png.js', 'zip.js', 'worker.js']);
const app = await bundle(['batch.js', 'app.js']);
const main = 'const codecURL = URL.createObjectURL(new Blob([' +
  JSON.stringify(worker).replaceAll('<', '\\u003c') + '],{type:"text/javascript"}));\n' +
  app.replace(/new URL\("\.\/worker\.js[^"]*", import\.meta\.url\), \{ type: "module" \}/g, 'codecURL');
if (!main.includes('new Worker(codecURL)') || main.includes('import.meta') || main.includes('</script>'))
  throw new Error('Could not embed the offline worker');
const css = await source('style.css');
const html = (await source('index.html'))
  .replaceAll('./logo.svg', await svg('logo.svg'))
  .replaceAll('./pictures.svg', await svg('pictures.svg'))
  .replace(/<link rel="stylesheet"[^>]*>/, () => '<style>' + css + '</style>')
  .replace(/<script type="module"[^>]*><\/script>/, () => '<script type="module">' + main + '</script>')
  .replace("script-src 'self'; style-src 'self'; worker-src 'self'; img-src 'self' blob:",
    'script-src ' + digest(main) + '; style-src ' + digest(css) + '; worker-src blob:; img-src data:');
// A changed template must not silently produce a file that needs a web server.
if (!html.includes('<script type="module">' + main + '</script>') ||
    !html.includes('<style>' + css + '</style>') ||
    !html.includes('script-src ' + digest(main) + '; style-src ' + digest(css)) ||
    /(?:src|href)="\.\//.test(html))
  throw new Error('The offline HTML template still has local dependencies or lacks its inline resources');
const target = resolve(process.argv[2] || 'NaiClear.html');
await writeFile(target, html, { flag: 'wx' });
console.log(target);
