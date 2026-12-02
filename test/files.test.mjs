// Guards against forgetting a file in one of the three places that list the app files:
// the service worker (offline cache), the server (what it may serve) and the Dockerfile (what is copied).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { createServer } from '../server/app.js';

const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

test('every app file is cached by the service worker, served by the server and copied into the image', async () => {
  const sw = read('sw.js');
  const list = /const ASSETS = \[([\s\S]*?)\];/.exec(sw)[1];
  const assets = [...list.matchAll(/'\.\/([^']*)'/g)].map((m) => m[1]).filter(Boolean);
  assert.ok(assets.includes('supervisor.js') && assets.includes('ui.js') && assets.includes('app.js'));

  const dockerfile = read('Dockerfile');
  const s = await createServer({ dbPath: ':memory:', serveStatic: true });
  const port = await s.listen(0, '127.0.0.1');
  try {
    for (const f of assets) {
      assert.ok(existsSync(new URL(`../${f}`, import.meta.url)), `${f} exists`);
      assert.equal((await fetch(`http://127.0.0.1:${port}/${f}`)).status, 200, `server serves /${f}`);
      assert.ok(dockerfile.includes(f), `Dockerfile copies ${f}`);
    }
  } finally { await s.close(); }
});

test('every local import in the app files is listed, so the app works offline', () => {
  const sw = read('sw.js');
  for (const file of ['app.js', 'core.js', 'api.js', 'ui.js', 'supervisor.js', 'config.js']) {
    for (const m of read(file).matchAll(/from '\.\/([^']+)'/g)) {
      assert.ok(sw.includes(`'./${m[1]}'`), `${file} imports ./${m[1]}, which sw.js must cache`);
    }
  }
});

test('the page is not drawn under the system bars (Android Chrome leaves an empty strip at the bottom)', () => {
  assert.ok(!/viewport-fit\s*=\s*cover/.test(read('index.html')), 'index.html must not use viewport-fit=cover (empty white strip at the bottom)');
});

test('the version is the same in config.js, package.json, the service worker cache name and PROJECT.md', () => {
  const v = /APP_VERSION = '([^']+)'/.exec(read('config.js'))[1];
  assert.equal(JSON.parse(read('package.json')).version, v);
  assert.ok(read('sw.js').includes(`'logbook-v${v}'`), 'bump CACHE in sw.js together with APP_VERSION');
  assert.ok(read('PROJECT.md').includes(`Version **${v}**`), 'update the "Version **x.y.z**" line in section 2 of PROJECT.md together with APP_VERSION');
});

test('no class names that ad blockers hide (they did hide "adv-text" on the live site)', () => {
  const css = read('style.css');
  const names = new Set([...css.matchAll(/\.([a-zA-Z][\w-]*)/g)].map((m) => m[1]));
  const adLike = [...names].filter((n) => /^(ad|ads|adv|advert|sponsor|promo)(-|$)/i.test(n));
  assert.deepEqual(adLike, [], 'rename these classes in style.css and the scripts');
});

test('the service worker fills a new cache with fresh files, never with copies from the browser cache', () => {
  assert.match(read('sw.js'), /cache: 'reload'/, 'otherwise a new version can be stored with old files mixed in');
});

test('a pop-up fades in as one piece: the dark layer, the pop-up and its arrows together', () => {
  const css = read('style.css');
  assert.match(css, /#overlay\.open, \.layer \{ animation: sheet-in/, 'the whole overlay fades, not only the pop-up');
  assert.doesNotMatch(/\n\.sheet \{[^}]*\}/.exec(css)[0], /animation/, 'the pop-up has no fade of its own: on an iPad that looked like two steps');
  assert.match(css, /\n\.scroll-hint \{[^}]*\}/);
  assert.doesNotMatch(/\n\.scroll-hint \{[^}]*\}/.exec(css)[0], /animation/, 'an arrow only fades (.fade) when it comes later, not with the pop-up');
});

test('no grey line above Cancel and Save in a pop-up', () => {
  assert.doesNotMatch(/\n\.sheet-foot \{[^}]*\}/.exec(read('style.css'))[0], /border/, 'the fade under the arrow already shows where the content ends');
});

test('every button has the same corners as Cancel: no pill-shaped buttons', () => {
  const css = read('style.css');
  for (const cls of ['btn', 'change', 'chip', 'row-btn', 't-act', 'choice', 'filter']) {
    const rule = new RegExp(`\\n\\.${cls} \\{[^}]*\\}`).exec(css);
    assert.ok(rule, `.${cls} has a rule`);
    assert.match(rule[0], /border-radius: var\(--radius\)/, `.${cls} uses --radius like Cancel`);
  }
  assert.doesNotMatch(css, /\.choices\.scale \.choice \{[^}]*border-radius/, 'the Apgar buttons keep the corners of the other choices');
});

test('every row of tabs looks like the tabs at the top: a white bar, the open tab light blue with a blue line under its word', () => {
  const css = read('style.css');
  const bar = /\n\.ctabs \{[^}]*\}/.exec(css)[0];
  assert.match(bar, /background: var\(--card\)/);
  assert.match(bar, /border-radius: var\(--radius\);/, 'round at all four corners: the blue line is under the word, away from the edge (since 0.20.33)');
  const on = /\n\.ctab\.on \{[^}]*\}/.exec(css)[0];
  assert.match(on, /background: var\(--main-light\)/);
  assert.doesNotMatch(on, /box-shadow/, 'no line along the bottom of the tab');
  assert.doesNotMatch(/\n\.tab\.on \{[^}]*\}/.exec(css)[0], /box-shadow/, 'nor at the top of the app');
  assert.match(css, /\n\.on > \.tab-word::after \{ visibility: visible; \}/, 'the blue line under the open tab\'s word');
  for (const f of ['ui.js', 'app.js', 'supervisor.js', 'administrator.js']) assert.match(read(f), /tabWord\(/, `${f}: its tabs have their word in a .tab-word`);
  assert.match(/\n\.nav \{[^}]*\}/.exec(css)[0], /position: relative/, 'the line can slide inside the tabs at the top');
  assert.match(/\n\.nav \{[^}]*\}/.exec(css)[0], /border-radius: 0 0 var\(--radius\) var\(--radius\)/, 'its bottom corners round like a card\'s');
  assert.match(/export function appShell[\s\S]*?\n\}/.exec(read('ui.js'))[0], /slideLine\(nav, /, 'the line at the top slides too, like in the other rows of tabs');
  assert.doesNotMatch(css, /\.main \.ctabs/, 'one design for the tabs on a page and in a pop-up');
  assert.doesNotMatch(/\n\.ctab \{[^}]*\}/.exec(css)[0], /background-color/, 'the background does not fade: it blinked after a tap, like a double tap');
});

test('"N cases" on Progress is small and grey, with a target and without one', () => {
  const css = read('style.css');
  assert.doesNotMatch(/\n\.ptile-total \{[^}]*\}/.exec(css)[0], /color|font-size/, 'the grey line it is on, with a target and without');
});

test('a grey note under a card heading, on the left, not on the right of it', () => {
  const row = /\n\.card-head-row \{[^}]*\}/.exec(read('style.css'))[0];
  assert.match(row, /flex-direction: column/);
  assert.match(row, /align-items: flex-start/);
});

test('"Add users" and "Standard targets" are side by side on Manage users', () => {
  assert.match(/\n\.users-head \{[^}]*\}/.exec(read('style.css'))[0], /grid-template-columns: 1fr 1fr/);
});

test('pressing a procedure on New case does not colour the line between the rows', () => {
  const css = read('style.css');
  const pressed = [...css.matchAll(/(?:^|\n)([^\n{}]*\.proc:active[^{]*)\{([^}]*)\}/g)];
  assert.ok(pressed.length, 'a pressed procedure still turns light blue');
  for (const [, , body] of pressed) assert.doesNotMatch(body, /border/, 'the line above a row is its border-top; on a touch screen it turned blue while scrolling');
});

test('"View history" is quiet like "Delete this case": no underline, no box, only the colour changes', () => {
  const css = read('style.css');
  const rule = (sel) => { const i = css.indexOf(`${sel} {`); assert.ok(i >= 0, sel); return css.slice(i, css.indexOf('}', i)); };
  assert.match(rule('\n.fu-hist-btn'), /text-decoration: none/);
  assert.match(rule('.link.fu-hist-btn:hover'), /background: none/, 'no light-blue box under the mouse');
  assert.match(rule('.link.fu-hist-btn:active'), /color: var\(--main-dark\)/);
  assert.doesNotMatch(rule('.link.fu-hist-btn:active'), /background/);
});

test('the filters at the top of History look like controls, not like the white case cards under them', () => {
  const css = read('style.css');
  const filter = /\n\.filter \{([^}]*)\}/.exec(css)[1];
  assert.match(filter, /border: var\(--outline\) solid var\(--main\)/, 'a blue outline like the other outlined buttons, not the grey line of a case card');
  assert.match(filter, /min-height: (4[4-9]|[5-9]\d)px/, 'still a big touch target');
});

test('the page does not jump sideways when a scrollbar appears', () => {
  assert.match(/\n\.shell > \.main \{[^}]*\}/.exec(read('style.css'))[0], /scrollbar-gutter: stable both-edges/,
    'the room for the scrollbar is always kept, on both sides so the page stays in the middle under the header');
});

test('on a touch screen a short page can still be dragged: .page is a little taller than the area that scrolls', () => {
  assert.match(read('style.css'), /@media \(pointer: coarse\) \{ \.shell > \.main > \.page \{ min-height: calc\(100% \+ 1px\); \} \}/,
    'without it Log and More do not move at all on a phone and the app feels frozen; only on touch, so a mouse wheel does not move a short page');
});
