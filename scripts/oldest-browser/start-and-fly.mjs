/**
 * Starts the built app in WebKit 15.4, the engine of the oldest Safari that the app names
 * (services/browserSupport.ts), and flies the starter design once. Exits 1 when the app does
 * not start, throws while it loads, or shows no apogee.
 *
 * Why: v0.259 to v0.268 passed every other gate and did not start in Safari 15.4 to 16.3,
 * because no gate opened a browser and no person opened an old one.
 *
 * The browser comes with Playwright 1.20.2. In CI the job runs in that version's own container
 * image (.github/workflows/deploy.yml, job oldest-browser). By hand, from this folder:
 *   npm install --prefix . --no-save --no-package-lock --before=2022-04-02 playwright-core@1.20.2
 *   node node_modules/playwright-core/cli.js install webkit
 *   node start-and-fly.mjs ../../packages/app/dist
 * Node 16 runs this file in the container, so it uses nothing newer.
 */
import { createServer } from 'node:http';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve } from 'node:path';
import { webkit } from 'playwright-core';

const dist = resolve(process.argv[2] ?? '../../packages/app/dist');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.jpg': 'image/jpeg',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8', '.xml': 'application/xml',
};

/** The site's own headers, so that its Content-Security-Policy applies here as well. */
const headers = readFileSync(join(dist, '_headers'), 'utf8').split(/\r?\n/).filter(line => /^\s+\S+:/.test(line))
  .map(line => [line.slice(0, line.indexOf(':')).trim(), line.slice(line.indexOf(':') + 1).trim()]);

const server = createServer((request, response) => {
  let file = normalize(join(dist, decodeURIComponent(new URL(request.url, 'http://localhost').pathname)));
  if (!file.startsWith(dist)) { response.writeHead(403); response.end(); return; }
  if (existsSync(file) && statSync(file).isDirectory()) file = join(file, 'index.html');
  if (!existsSync(file)) { response.writeHead(404); response.end(); return; }
  for (const [name, value] of headers) response.setHeader(name, value);
  response.setHeader('Content-Type', TYPES[extname(file)] ?? 'application/octet-stream');
  response.writeHead(200);
  response.end(readFileSync(file));
});

function check(ok, text) {
  if (!ok) throw new Error(text);
  console.log(`ok   ${text}`);
}

/**
 * Asks the page until the answer is not null. Not page.waitForFunction: this Playwright runs that
 * through eval, which the site's Content-Security-Policy refuses.
 */
async function until(page, question, seconds) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) {
    const answer = await page.evaluate(question);
    if (answer !== null) return answer;
    await page.waitForTimeout(250);
  }
  return null;
}

async function run() {
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const browser = await webkit.launch();
  try {
    check(browser.version() === '15.4', `the browser is WebKit 15.4 (it says ${browser.version()})`);
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 } })).newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(String(error).slice(0, 300)));
    await page.goto(`http://localhost:${server.address().port}/`, { waitUntil: 'load' });
    // Either the app has drawn its Launch button, or index.html shows why it did not start.
    const state = await until(page, () => {
      const box = document.querySelector('[data-startup-failure]');
      if (box) return box.innerText.replace(/\s+/g, ' ').slice(0, 400);
      return [...document.querySelectorAll('button')].some(button => /launch/i.test(button.innerText)) ? 'started' : null;
    }, 60) ?? 'no Launch button after 60 s';
    check(state === 'started' && errors.length === 0, `the app starts${state === 'started' ? '' : `: ${state}`}${errors.length ? ` (${errors.join(' | ')})` : ''}`);
    // The button waits for the simulation core to load; a first visit may show a tour on top.
    const clicked = await until(page, () => {
      const buttons = [...document.querySelectorAll('button')];
      const tour = buttons.find(b => /skip|close tour/i.test(`${b.innerText} ${b.getAttribute('aria-label') || ''}`));
      if (tour) tour.click();
      const launch = buttons.find(b => /launch/i.test(b.innerText) && !/lug|site/i.test(b.innerText) && !b.disabled);
      if (!launch) return null;
      const name = launch.innerText.replace(/\s+/g, ' ').trim();
      launch.click();
      return name;
    }, 60);
    check(clicked !== null, `a Launch button can be pressed (${clicked})`);
    const apogee = await until(page, () => {
      const match = /apogee\s+(\d[\d.,]*)/i.exec(document.body.innerText.replace(/\s+/g, ' '));
      return match ? match[1] : null;
    }, 60);
    check(apogee !== null && Number(apogee.replace(/,/g, '')) > 0, `the flight ends with an apogee (${apogee})`);
    check(errors.length === 0, `nothing was thrown${errors.length ? `: ${errors.join(' | ')}` : ''}`);
  } finally {
    await browser.close();
  }
}

run().then(() => { server.close(); process.exit(0); }, error => {
  console.error(`FAIL ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
