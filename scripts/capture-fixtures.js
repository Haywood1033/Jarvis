// scripts/capture-fixtures.js — runs each sibling app's real route handlers over that app's own
// synthetic test world and saves the JSON they return to tests/fixtures/. Jarvis's adapters are
// tested against these, so a change to an app's response shape shows up as a failing test here.
//   node scripts/capture-fixtures.js /path/to/folder-holding-the-app-repos
// Needs no network: every app's tests/fixtures.js mocks its data sources.
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(process.argv[2] || path.join(__dirname, '..', '..'));
const OUT = path.join(__dirname, '..', 'tests', 'fixtures');

function call(handler, { query = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    let code = 200;
    const res = { setHeader() {}, status(c) { code = c; return this; }, json(b) { resolve({ code, body: b }); }, end() { resolve({ code }); } };
    Promise.resolve(handler({ method: body ? 'POST' : 'GET', query, body }, res)).catch(reject);
  });
}

function freezeClock(iso) {
  const real = Date.now, off = Date.parse(iso) - real();
  Date.now = () => real() + off;
  return () => { Date.now = real; };
}

// app: repo folder, now: the synthetic world's clock, routes: [file, request, fixture name]
const APPS = [
  { repo: 'Nhlprob', now: '2026-11-03T15:00:00Z', env: { NHL_MEMORY_DAYS: '400' }, routes: [['plays', { body: { book: '' } }, 'nhl-plays'], ['grades', {}, 'nhl-grades']] },
  { repo: 'ufcprob', now: '2026-10-24T15:00:00Z', routes: [['plays', { body: { book: '' } }, 'ufc-plays'], ['grades', {}, 'ufc-grades']] },
  { repo: 'nascarprob', now: '2026-10-24T15:00:00Z', routes: [['plays', { body: { book: '' } }, 'nascar-plays'], ['grades', {}, 'nascar-grades']] },
  { repo: 'golfprob', now: null, fixtureArg: () => ({ start: new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 2, 4)).toISOString() }), routes: [['plays', { body: {} }, 'golf-plays'], ['grades', {}, 'golf-grades']] },
  { repo: 'CFBprob', now: null, routes: [['slate', {}, 'cfb-slate'], ['accuracy', {}, 'cfb-accuracy']] },
];

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  for (const app of APPS) {
    const dir = path.join(ROOT, app.repo);
    if (!fs.existsSync(dir)) { console.log(`skip ${app.repo}: not at ${dir}`); continue; }
    Object.assign(process.env, app.env || {});
    const unfreeze = app.now ? freezeClock(app.now) : () => {};
    const { installMockFetch } = require(path.join(dir, 'tests', 'fixtures.js'));
    const world = installMockFetch(app.fixtureArg ? app.fixtureArg() : (app.now ? { now: app.now } : undefined));
    try {
      for (const [file, req, name] of app.routes) {
        const { code, body } = await call(require(path.join(dir, 'api', `${file}.js`)), req);
        fs.writeFileSync(path.join(OUT, `${name}.json`), JSON.stringify(body, null, 1));
        console.log(`${name}: HTTP ${code}, ${JSON.stringify(body).length} bytes`);
      }
    } catch (e) { console.log(`${app.repo} failed: ${e.stack}`); }
    finally { (world && world.restore) ? world.restore() : typeof world === 'function' && world(); unfreeze(); }
  }
})();
