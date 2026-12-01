import test, { before, after, afterEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { siblingSidebarScript, renderSiblingNavigation } from '../src/hub-html.mjs';
import { themeCss } from '../src/orangebox.mjs';
import { inspectGeometry, scanDocument } from '../scripts/visual/checks.mjs';

const hubLifecycle = await readFile(new URL('../web/hub-lifecycle.js', import.meta.url), 'utf8');
test('sibling navigation requires the lifecycle script', () => {
  assert.throws(() => renderSiblingNavigation({ destinations: [], doc: {} }), /hubLifecycle is required/);
});
function shippedSidebarScript(extraConfig = {}) {
  return siblingSidebarScript(JSON.stringify({ url: 'http://lavish.test/hub-proxy/test', capability: 'c'.repeat(64), id: 'doc', ...extraConfig }));
}

async function eventually(check, timeout) {
  const deadline = Date.now() + timeout;
  while (true) {
    try { return await check(); } catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 25)); }
  }
}

async function sidebarPage(browser, { hidden = false, identity = false } = {}) {
  const page = await browser.newPage();
  // A real origin keeps the sidebar's relative hrefs resolvable.
  await page.route('http://lavish.test/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>blank</title>' }));
  await page.goto('http://lavish.test/published.html');
  const script = shippedSidebarScript(identity ? { repoName: 'repo', sessionTitle: 'Original' } : {});
  const header = identity ? '<div class="hub-identity"><div class="hub-session-title">Original</div><div class="hub-repo-name">repo</div></div>' : '';
  const sidebar = `<div id="lavish-hub-sidebar" data-lavish-action><button class="sidebar-toggle"></button><div class="sidebar-resizer"></div>${header}<nav aria-label="Hub navigation"><div class="nav-primary"><a href="hub.html" data-hub-id="doc">Document</a></div><details class="nav-older" hidden><summary>Older (<span class="nav-older-count">0</span>)</summary><div class="nav-older-list"></div></details></nav><div role="status" aria-live="polite"></div></div>`;
  // The stub counts status polls, parks one while __hold is set, answers with an
  // error while __fail is set, and never answers while __hang is set. The page
  // itself never leaves the document view. Like a real fetch, a parked or hung
  // request rejects when its signal aborts.
  const stub = `<script>globalThis.__hidden = ${hidden}; Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => globalThis.__hidden ? 'hidden' : 'visible' }); globalThis.confirmDraftNavigation = async () => true; globalThis.__status = 0; globalThis.__title = ${identity ? "'Original'" : "undefined"}; globalThis.lavish = { setDocumentMeta: value => { globalThis.__metaTitle = value.title; } }; globalThis.__hold = false; globalThis.__hang = false; globalThis.__fail = false; globalThis.__failNavigate = false; globalThis.__aborted = 0; globalThis.__parked = []; globalThis.__release = () => { globalThis.__hold = false; for (const resolve of globalThis.__parked.splice(0)) resolve(); }; const aborted = signal => new Promise((resolve, reject) => { const rejectAborted = () => { globalThis.__aborted++; reject(Object.assign(new Error('aborted'), { name: 'AbortError' })); }; if (signal?.aborted) return rejectAborted(); signal?.addEventListener('abort', rejectAborted, { once: true }); }); globalThis.fetch = async (_url, options) => { const { operation } = JSON.parse(options.body); if (operation === 'navigate' && globalThis.__failNavigate) return { ok: false, status: 500, json: async () => ({}) }; if (operation === 'navigate' && globalThis.__hangNavigate) { globalThis.__hangNavigate = false; await aborted(options.signal); } if (operation === 'status') { globalThis.__status++; if (globalThis.__fail) { globalThis.__fail = false; return { ok: false, status: 500, json: async () => ({}) }; } if (globalThis.__hold) await new Promise(resolve => globalThis.__parked.push(resolve)); if (globalThis.__hang) await aborted(options.signal); } const result = operation === 'status' ? { available: true, selected: 'doc', title: globalThis.__title } : operation === 'documents' ? { documents: [{ id: 'doc', title: 'Document', source: 'doc.md' }] } : {}; return { ok: true, json: async () => ({ result }) }; };</script>`;
  await page.setContent(`${sidebar}${stub}<script>${hubLifecycle}</script><script>${script}</script>`);
  return page;
}

const statusCalls = page => page.evaluate(() => globalThis.__status);
const setHidden = (page, hidden) => page.evaluate(value => { globalThis.__hidden = value; document.dispatchEvent(new Event('visibilitychange')); }, hidden);
let browser;
before(async () => { browser = await chromium.launch({ executablePath: process.env.LAVISH_HUB_CHROMIUM || chromium.executablePath(), headless: true }); });
afterEach(async () => { await Promise.all(browser.contexts().map(context => context.close())); });
after(async () => { await browser.close(); });

async function updatePage(browser, controls = '<label>Draft <input id="draft" value="initial"></label>', { noNavigationApi = false, extraDestinations = [] } = {}) {
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  await page.route('http://lavish.test/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>Reloaded</title>' }));
  await page.goto('http://lavish.test/published.html');
  const config = JSON.stringify({ url: 'http://lavish.test/hub-proxy/test', capability: 'c'.repeat(64), id: 'doc', version: 'v1', workspaceName: 'workspace', repoName: 'repo' });
  const navigation = renderSiblingNavigation({ destinations: [{ id: 'doc', title: 'Document', href: 'published.html' }, ...extraDestinations], doc: { id: 'doc' }, identity: {}, repoName: 'repo', workspaceName: 'workspace', reviewedScope: '', confirmNavigation: 'globalThis.confirmDraftNavigation = async () => true;', hubLifecycle, navConfig: config });
  const stub = `<script>${noNavigationApi ? "Object.defineProperty(window, 'navigation', { value: undefined });" : ''}globalThis.__doc={id:'doc',title:'Document',source:'doc.html',sibling:'published.html',version:'v1'};globalThis.__selected='doc';globalThis.__revision=1;globalThis.__polls=0;globalThis.fetch=async (_url,options)=>({ok:true,json:async()=>({result:JSON.parse(options.body).operation==='status'?(globalThis.__polls++,{selected:globalThis.__selected,selectionRevision:globalThis.__revision}):JSON.parse(options.body).operation==='documents'?{documents:[globalThis.__doc,...(globalThis.__extra||[])]}:{}})});</script>`;
  await page.setContent(`<!doctype html><html lang="en" data-theme="orangebox"><head><title>Document</title><style>${themeCss}</style></head><body>${stub}${navigation}<main>${controls}</main></body></html>`);
  return page;
}
const advance = (page, update = {}) => page.evaluate(update => { Object.assign(globalThis.__doc, { version: 'v2', ...update }); document.dispatchEvent(new Event('visibilitychange')); }, update);

test('sibling_sidebar_collapse_and_resize', { timeout: 30000 }, async () => {
  const page = await updatePage(browser);
  const markup = await page.content();
  await page.route(url => url.pathname === '/published.html', route => route.fulfill({ status: 200, contentType: 'text/html', body: markup }));
  const sidebar = page.locator('#lavish-hub-sidebar');
  const toggle = page.locator('.sidebar-toggle');
  assert.equal(await sidebar.evaluate(el => el.getBoundingClientRect().width), 290);
  const expandedBox = await toggle.boundingBox();
  assert.deepEqual({ x: expandedBox.x, y: expandedBox.y, width: expandedBox.width, height: expandedBox.height }, { x: 5, y: 6, width: 28, height: 28 });
  await toggle.click();
  const collapsedBox = await toggle.boundingBox();
  assert.deepEqual(collapsedBox, expandedBox);
  assert.equal(await sidebar.locator('.hub-identity').isVisible(), false);
  assert.equal(await sidebar.locator('.collapsed-dot.is-unread').isVisible(), false);
  await page.keyboard.press('Meta+\\');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true');
  await page.keyboard.press('Control+\\');
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(await sidebar.evaluate(el => el.getBoundingClientRect().width), 38);
  assert.equal(await sidebar.locator('nav').isVisible(), false);
  assert.equal((await page.evaluate(inspectGeometry)).controls.length, 0);
  await page.reload();
  assert.equal(await page.locator('.sidebar-toggle').getAttribute('aria-expanded'), 'false');
  await page.locator('.sidebar-toggle').click();
  const handle = page.locator('.sidebar-resizer');
  const box = await handle.boundingBox();
  assert.equal(await page.evaluate(({ x, y }) => document.elementFromPoint(x + 2, y + 100)?.className, box), 'sidebar-resizer');
  await page.mouse.move(box.x + 2, box.y + 100); await page.mouse.down();
  assert.equal(await handle.evaluate(el => el.classList.contains('dragging')), true);
  assert.equal(await handle.evaluate(el => el.hasPointerCapture(1)), true);
  await page.mouse.move(340, box.y + 100);
  assert.equal(await page.evaluate(() => document.documentElement.style.getPropertyValue('--lavish-hub-sidebar-width')), '340px');
  await page.mouse.up();
  assert.equal(await sidebar.evaluate(el => el.getBoundingClientRect().width), 340);
  assert.equal(await page.evaluate(() => localStorage.getItem('lavish-hub-sidebar-width')), '340');
  await page.reload();
  assert.equal(await sidebar.evaluate(el => el.getBoundingClientRect().width), 340);
  await page.setViewportSize({ width: 480, height: 800 });
  assert.equal(await sidebar.evaluate(el => el.getBoundingClientRect().width), 216);
  const geometry = await page.evaluate(inspectGeometry);
  assert.equal(geometry.horizontalOverflow, false); assert.deepEqual(geometry.controls, []);
  await page.addInitScript(() => Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('opaque origin'); } }));
  await page.reload();
  await page.locator('.sidebar-toggle').click();
  assert.equal(await page.locator('.sidebar-toggle').getAttribute('aria-expanded'), 'false');
  await page.locator('.sidebar-toggle').click();
  assert.equal(await page.locator('.sidebar-toggle').getAttribute('aria-expanded'), 'true');
});

test('collapsed sibling sidebar tracks unread documents and excludes pending reload', { timeout: 30000 }, async () => {
  const page = await updatePage(browser, undefined, { extraDestinations: [{ id: 'other', title: 'Other', href: 'other.html', unseen: true }] });
  const dot = page.locator('.collapsed-dot.is-unread');
  assert.equal(await dot.isVisible(), false);
  await page.locator('.sidebar-toggle').click();
  assert.equal(await dot.isVisible(), true);
  assert.match(await dot.getAttribute('aria-label'), /^1 unread document/);
  await dot.click();
  assert.equal(await page.locator('.sidebar-toggle').getAttribute('aria-expanded'), 'true');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.sidebar-toggle')), true);
  await page.locator('#draft').fill('unsaved');
  await page.locator('.sidebar-toggle').click();
  await page.evaluate(() => {
    globalThis.__doc.version = 'v2';
    globalThis.__extra = [{ id: 'other', title: 'Other', source: 'other.md', version: 'v1', viewedVersion: 'v0' }, { id: 'older', title: 'Older', source: 'older.md', version: 'v1', viewedVersion: 'v0', collapsed: true }];
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.waitForFunction(() => document.querySelector('.nav-reload') && document.querySelector('.collapsed-dot.is-unread')?.getAttribute('aria-label')?.startsWith('2 unread'));
  assert.equal(await dot.isVisible(), true);
  await page.evaluate(() => { globalThis.__extra.forEach(item => { item.viewedVersion = item.version; }); document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForFunction(() => document.querySelector('.collapsed-dot.is-unread')?.hidden);
  assert.equal(await dot.isVisible(), false);
});

test('sibling sidebar renders Older and restores without losing authored input', { timeout: 30000 }, async () => {
  const page = await browser.newPage();
  await page.route('http://lavish.test/**', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>blank</title>' }));
  await page.goto('http://lavish.test/published.html');
  const doc = { id: 'doc', title: 'Document', href: 'published.html', source: 'doc.html', sibling: 'published.html', version: 'v1', viewedVersion: 'v1', collapsed: true };
  const config = JSON.stringify({ url: 'http://lavish.test/action', capability: 'c', id: 'doc', version: 'v1', repoName: 'repo' });
  const navigation = renderSiblingNavigation({ destinations: [doc], doc, identity: {}, repoName: 'repo', workspaceName: 'workspace', reviewedScope: '', confirmNavigation: '', hubLifecycle, navConfig: config });
  const stub = `<script>globalThis.__doc=${JSON.stringify(doc)};globalThis.fetch=async (_url,options)=>{const body=JSON.parse(options.body);if(body.operation==='setDocumentCollapsed'){if(globalThis.__failCollapse){__failCollapse=false;return {ok:false,status:500,json:async()=>({error:'Try again'})}} __doc.collapsed=body.collapsed;}return {ok:true,json:async()=>({result:body.operation==='documents'?{documents:[{...__doc}]}:body.operation==='status'?{selected:'doc'}:true})}}</script>`;
  await page.setContent(`<!doctype html><html lang="en" data-theme="orangebox"><head><title>Document</title><style>${themeCss}</style></head><body>${stub}${navigation}<main><label>Draft <input id="draft"></label></main></body></html>`);
  assert.equal(await page.locator('.nav-older').getAttribute('open'), '');
  assert.equal(await page.getByRole('button', { name: 'Restore Document' }).isVisible(), true);
  const result = await scanDocument(page), geometry = await page.evaluate(inspectGeometry);
  assert.deepEqual(result.accessibility, []); assert.equal(geometry.horizontalOverflow, false);
  assert.deepEqual(geometry.clippedText, []); assert.deepEqual(geometry.narrowText, []); assert.deepEqual(geometry.controls, []);
  await page.locator('#draft').fill('unsaved');
  await page.evaluate(() => { globalThis.__failCollapse = true; });
  await page.getByRole('button', { name: 'Restore Document' }).click();
  const feedback = page.locator('#lavish-hub-sidebar [role=status]');
  await page.waitForFunction(() => document.querySelector('#lavish-hub-sidebar [role=status]')?.hasAttribute('data-error'));
  assert.match(await feedback.textContent(), /Try again/);
  await page.getByRole('button', { name: 'Restore Document' }).click();
  assert.equal(await feedback.getAttribute('data-error'), null);
  assert.equal(await feedback.textContent(), '');
  assert.equal(await page.locator('#draft').inputValue(), 'unsaved');
  assert.equal(await page.locator('.nav-older').isVisible(), false);
  assert.equal(await page.locator('.nav-older').getAttribute('open'), null);
  await page.getByRole('button', { name: 'Hide Document' }).click();
  assert.equal(await page.locator('.nav-older').getAttribute('open'), '');
  assert.equal(await page.locator('#draft').inputValue(), 'unsaved');
});

test('sibling polling keeps an active primary document in place until hidden', { timeout: 30000 }, async () => {
  const page = await updatePage(browser);
  await page.waitForFunction(() => globalThis.__polls > 0 && document.querySelector('[data-hub-id="doc"]')?.closest('.nav-primary'));
  assert.equal(await page.locator('.nav-older').getAttribute('open'), null);
  const polls = await page.evaluate(() => globalThis.__polls);
  await page.evaluate(() => { globalThis.__doc.collapsed = true; document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForFunction(previous => globalThis.__polls > previous, polls);
  assert.equal(await page.locator('.nav-primary a[data-hub-id="doc"]').count(), 1);
  assert.equal(await page.locator('.nav-older').getAttribute('open'), null);
  await page.getByRole('button', { name: 'Hide Document' }).click();
  const details = page.locator('.nav-older');
  await page.waitForFunction(() => document.querySelector('.nav-older[open] [data-hub-id="doc"]'));
  assert.equal(await details.getAttribute('open'), '');
  await details.locator('summary').click();
  await page.evaluate(() => { globalThis.__extra = [{ id: 'other', title: 'Other', source: 'other.md', version: 'v1', viewedVersion: 'v1', collapsed: false }]; document.dispatchEvent(new Event('visibilitychange')); });
  const toggle = page.getByRole('button', { name: 'Hide Other' });
  await toggle.waitFor(); await toggle.focus();
  await page.evaluate(() => { globalThis.__extra[0].collapsed = true; document.dispatchEvent(new Event('visibilitychange')); });
  await page.waitForFunction(() => document.querySelector('.nav-older [aria-label="Restore Other"]'));
  assert.equal(await details.locator('summary').evaluate(el => document.activeElement === el), true);
  assert.equal(await details.getAttribute('open'), null);
});

test('published HTML deep links validate views and guard authored edits', { timeout: 30000 }, async () => {
  const page = await updatePage(browser, '<label>Draft <input id="draft" value="initial"></label><a id="unknown" href="?view=missing">unknown</a><a id="target" href="?view=diff&file=a.txt&line=3">target</a><a id="external" href="https://example.com/">external</a>');
  assert.equal(await page.locator('#target').getAttribute('data-lavish-action'), '');
  assert.equal(await page.locator('#external').getAttribute('data-lavish-action'), null);
  await page.locator('#draft').fill('unsaved');
  await page.evaluate(() => { globalThis.__confirmCount = 0; globalThis.confirmDraftNavigation = async () => { globalThis.__confirmCount++; return false; }; });
  await page.locator('#unknown').click();
  assert.equal(await page.locator('#lavish-hub-sidebar [role=status]').textContent(), 'Unknown view "missing".');
  assert.equal(await page.evaluate(() => __confirmCount), 0);
  await page.locator('#target').click();
  await page.waitForFunction(() => __confirmCount === 1);
  assert.equal(await page.locator('#draft').inputValue(), 'unsaved');
  await page.evaluate(() => { globalThis.confirmDraftNavigation = async () => true; });
  const navigation = page.waitForEvent('framenavigated');
  await page.locator('#target').click(); await navigation;
  const url = new URL(page.url());
  assert.equal(url.pathname, '/hub.html');
  assert.equal(url.searchParams.get('__lavish_hub_view'), 'diff');
  assert.equal(url.searchParams.get('__lavish_hub_file'), 'a.txt');
  assert.equal(url.searchParams.get('__lavish_hub_line'), '3');
});

test('published HTML sidebar auto-reloads when clean and version advances', { timeout: 30000 }, async t => {
  const page = await updatePage(browser);
  const navigation = page.waitForEvent('framenavigated'); await advance(page); await navigation;
  assert.equal(page.url(), 'http://lavish.test/published.html?view=doc'); assert.equal(await page.title(), 'Reloaded');
});

test('published HTML sidebar navigates when republished sibling path or type changes', { timeout: 30000 }, async t => {
  for (const [update, destination] of [[{ sibling: 'replacement.html' }, 'replacement.html'], [{ source: 'doc.md' }, 'hub.html']]) {
    const page = await updatePage(browser); const navigation = page.waitForEvent('framenavigated'); await advance(page, update); await navigation;
    assert.equal(page.url(), 'http://lavish.test/' + destination + (destination === 'hub.html' ? '?__lavish_hub_view=doc' : '')); await page.close();
  }
});

test('published HTML sidebar shows flashing green reload button instead of reloading when dirty', { timeout: 30000 }, async t => {
  const page = await updatePage(browser); await page.locator('#draft').fill('unsaved'); await advance(page);
  const button = page.getByRole('button', { name: 'Reload updated document' }); await button.waitFor();
  assert.equal(await page.locator('#draft').inputValue(), 'unsaved');
  assert.equal(await page.locator('.nav-row[data-current] > a + button.nav-reload').count(), 1);
  assert.equal(await page.locator('a .nav-reload, a[aria-current] .nav-badge-new').count(), 0);
  const row = page.locator('.nav-row[data-current]');
  assert.equal(await row.evaluate(el => el.classList.contains('nav-updated-flash')), true);
  await page.waitForFunction(() => !document.querySelector('.nav-row[data-current]').classList.contains('nav-updated-flash'));
  await advance(page, { version: 'v3' });
  await page.waitForFunction(() => document.querySelector('.nav-row[data-current]').classList.contains('nav-updated-flash'));
  const result = await scanDocument(page); const geometry = await page.evaluate(inspectGeometry);
  assert.deepEqual(result.accessibility, []); assert.equal(geometry.horizontalOverflow, false);
  assert.deepEqual(geometry.clippedText, []); assert.deepEqual(geometry.narrowText, []); assert.deepEqual(geometry.controls, []);
  assert.equal(await button.evaluate(el => { const probe = document.createElement('span'); probe.style.color = 'var(--ob-green)'; el.append(probe); const matches = getComputedStyle(el).backgroundColor === getComputedStyle(probe).color; probe.remove(); return matches; }), true);
  await page.evaluate(() => { globalThis.confirmDraftNavigation = () => { throw new Error('unexpected confirmation'); }; });
  const navigation = page.waitForEvent('framenavigated'); await button.click(); await navigation;
  assert.equal(await page.title(), 'Reloaded');
});

test('published HTML sidebar triggers deferred reload when authored edits return to clean state', { timeout: 60000 }, async t => {
  const choosePlain = async (page, key) => {
    await page.locator('#control').evaluate(el => { el.size = 2; });
    await page.locator('#control').focus(); await page.keyboard.press(key);
    await page.locator('#control').evaluate(el => el.removeAttribute('size'));
  };
  const cases = [
    ['<input id="control" aria-label="control" value="initial">', async p => p.locator('#control').fill('changed'), async p => p.locator('#control').fill('initial')],
    ['<textarea id="control" aria-label="control">initial</textarea>', async p => p.locator('#control').fill('changed'), async p => p.locator('#control').fill('initial')],
    ['<select id="control" aria-label="control" size="2"><option selected value="a">A</option><option value="b">B</option></select>', async p => { await p.locator('#control').focus(); await p.keyboard.press('ArrowDown'); }, async p => { await p.locator('#control').focus(); await p.keyboard.press('ArrowUp'); }],
    ['<select id="control" aria-label="control"><option value="a">A</option><option value="b">B</option></select>', async p => choosePlain(p, 'ArrowDown'), async p => choosePlain(p, 'ArrowUp')],
    ['<form><select id="control" aria-label="control"><option value="a">A</option><option value="b">B</option></select><button type="reset">Reset</button></form>', async p => choosePlain(p, 'ArrowDown'), async p => p.getByRole('button', { name: 'Reset' }).click()],
    ['<input id="control" type="checkbox" aria-label="control">', async p => p.locator('#control').click(), async p => p.locator('#control').click()],
    ['<input id="a" type="radio" name="a[0]" checked aria-label="A"><input id="b" type="radio" name="a[0]" aria-label="B">', async p => p.locator('#b').click(), async p => p.locator('#a').click()],
    ['<form id="f"><input id="a" type="radio" name="group" checked aria-label="A"></form><input id="b" type="radio" name="group" form="f" aria-label="B">', async p => p.locator('#b').click(), async p => p.locator('#a').click()],
    ['<div id="control" contenteditable="true">initial</div>', async p => p.locator('#control').fill('changed'), async p => p.locator('#control').fill('initial')],
    ['<form><input id="control" aria-label="control" value="initial"><button type="reset">Reset</button></form>', async p => p.locator('#control').fill('changed'), async p => p.getByRole('button', { name: 'Reset' }).click()],
  ];
  for (const [controls, edit, revert] of cases) {
    const page = await updatePage(browser, controls); await edit(page);
    if (controls.startsWith('<select id="control"') && !controls.includes('size=')) assert.equal(await page.locator('#control').inputValue(), 'b');
    await advance(page);
    try { await page.getByRole('button', { name: 'Reload updated document' }).waitFor({ timeout: 4000 }); }
    catch (error) { throw new Error(`No pending update for ${controls}`, { cause: error }); }
    const navigation = page.waitForEvent('framenavigated'); await revert(page); await navigation;
    assert.equal(await page.title(), 'Reloaded'); await page.close();
  }
});

test('published HTML sidebar tracks formatting and removed controls', { timeout: 30000 }, async () => {
  const page = await updatePage(browser, '<div id="editable" contenteditable="true">initial</div>');
  await page.locator('#editable').focus(); await page.keyboard.press('ControlOrMeta+A'); await page.keyboard.press('ControlOrMeta+B');
  assert.equal(await page.locator('#editable').textContent(), 'initial');
  assert.notEqual(await page.locator('#editable').innerHTML(), 'initial');
  await advance(page); await page.getByRole('button', { name: 'Reload updated document' }).waitFor();
  assert.equal(await page.title(), 'repo');
  await page.evaluate(() => document.querySelector('#editable').remove());
  const navigation = page.waitForEvent('framenavigated');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await navigation;
  assert.equal(await page.title(), 'Reloaded');
});

describe('published HTML sidebar navigation guards and update behavior', () => {
test('published HTML stays put on remote selection and shows toast while keeping in-place updates for current doc', { timeout: 30000 }, async t => {
  const page = await updatePage(browser);
  await page.waitForFunction(() => globalThis.__polls >= 1);
  assert.equal(await page.title(), 'repo');
  await page.locator('#draft').fill('unsaved');
  await page.evaluate(() => { globalThis.__selected = 'tasks'; globalThis.__revision++; document.dispatchEvent(new Event('visibilitychange')); });
  const toast = page.locator('#lavish-hub-toast');
  await toast.getByText('Selected: Tasks').waitFor();
  assert.equal(page.url(), 'http://lavish.test/published.html?view=doc');
  assert.equal(await page.locator('#draft').inputValue(), 'unsaved');
  await toast.getByRole('button', { name: 'Dismiss notification' }).click();
  assert.equal(await toast.isVisible(), false);
  await advance(page);
  await page.getByRole('button', { name: 'Reload updated document' }).waitFor();
  assert.equal(await page.locator('#draft').inputValue(), 'unsaved');
  const navigation = page.waitForEvent('framenavigated');
  await page.locator('#draft').fill('initial');
  await navigation;
  assert.equal(await page.title(), 'Reloaded');
});

test('published HTML toast auto-dismisses and Open navigates to the selected view', { timeout: 30000 }, async () => {
  const page = await updatePage(browser);
  await page.waitForFunction(() => globalThis.__polls >= 1);
  const toast = page.locator('#lavish-hub-toast');
  await page.evaluate(() => { globalThis.__selected = 'tasks'; globalThis.__revision++; document.dispatchEvent(new Event('visibilitychange')); });
  await toast.getByText('Selected: Tasks').waitFor();
  await toast.waitFor({ state: 'hidden', timeout: 8000 });
  await page.evaluate(() => { globalThis.__selected = 'diff'; globalThis.__revision++; document.dispatchEvent(new Event('visibilitychange')); });
  await toast.getByText('Selected: Diff').waitFor();
  const navigation = page.waitForEvent('framenavigated');
  await toast.getByRole('button', { name: 'Open' }).click();
  await navigation;
  assert.match(page.url(), /hub\.html\?__lavish_hub_view=diff/);
});

test('published HTML sidebar defers reload while navigation is in flight or failed', { timeout: 30000 }, async t => {
  const page = await updatePage(browser); await page.locator('#draft').fill('unsaved'); await advance(page);
  await page.getByRole('button', { name: 'Reload updated document' }).waitFor();
  await page.evaluate(() => {
    const original = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      if (JSON.parse(options.body).operation !== 'navigate') return original(url, options);
      await new Promise(resolve => { globalThis.__finishNavigation = resolve; });
      return { ok: false, status: 500, json: async () => ({}) };
    };
  });
  await page.getByRole('link', { name: 'Document' }).click();
  await page.waitForFunction(() => typeof globalThis.__finishNavigation === 'function');
  await page.locator('#draft').fill('initial');
  assert.equal(await page.title(), 'repo');
  await page.evaluate(() => globalThis.__finishNavigation());
  await page.getByText('Could not open Document. Select it again to retry.').waitFor();
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(200); assert.equal(await page.title(), 'repo');
});

test('published HTML queues URL changes during departure and replays them if it stays', { timeout: 30000 }, async () => {
  const page = await browser.newPage();
  const script = shippedSidebarScript();
  const content = `<base href="http://lavish.test/"><div id="lavish-hub-sidebar"><button class="sidebar-toggle"></button><div class="sidebar-resizer"></div><nav><div class="nav-primary"><a href="hub.html" data-hub-id="tasks">Tasks</a></div><details class="nav-older" hidden><summary>Older (<span class="nav-older-count">0</span>)</summary><div class="nav-older-list"></div></details></nav><div role="status"></div></div><div id="lavish-hub-toast" hidden></div><script>globalThis.updates=[]; globalThis.navigations=[]; globalThis.lavish={syncUrl: update => updates.push(update), navigateFrame: () => { window.dispatchEvent(new CustomEvent('lavish:urlChange', { detail: { view: 'doc', hash: '#back' } })); globalThis.leavingEventDelivered=true; }}; globalThis.fetch=async (_url, options) => { const {operation,id}=JSON.parse(options.body); if(operation==='navigate') navigations.push(id); return {ok:true,json:async()=>({result:operation==='status'?{selected:'doc'}:operation==='documents'?{documents:[]}: {}})}; };</script><script>${hubLifecycle}</script><script>${script}</script>`;
  await page.route('http://lavish.test/**', route => route.fulfill({ contentType: 'text/html', body: route.request().url().endsWith('/published.html') ? content : '<iframe id="published-frame" src="/published.html"></iframe>' }));
  await page.goto('http://lavish.test/');
  const frame = page.frameLocator('#published-frame');
  await frame.getByRole('link', { name: 'Tasks' }).click();
  await page.waitForFunction(() => document.querySelector('#published-frame').contentWindow.leavingEventDelivered === true);
  assert.deepEqual(await frame.locator('nav').evaluate(() => globalThis.updates.at(-1)), { view: 'tasks', hash: '', mode: 'push' });
  assert.deepEqual(await frame.locator('nav').evaluate(() => globalThis.navigations), ['tasks']);
  await page.waitForFunction(() => document.querySelector('#published-frame').contentWindow.updates.at(-1)?.hash === '#back');
  assert.deepEqual(await frame.locator('nav').evaluate(() => globalThis.updates.at(-1)), { view: 'doc', hash: '#back', mode: 'replace' });
  assert.deepEqual(await frame.locator('nav').evaluate(() => globalThis.navigations), ['tasks']);
});

test('published HTML sidebar guards updates when navigation may still be in progress', { timeout: 30000 }, async () => {
  const page = await updatePage(browser, undefined, { noNavigationApi: true });
  await page.route(url => url.pathname === '/hub.html', route => route.abort('aborted'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.getByRole('link', { name: 'Tasks' }).click();
  await page.getByText('Navigation may still be in progress; select a destination to continue').waitFor();
  await advance(page); await page.getByRole('button', { name: 'Reload updated document' }).waitFor();
  assert.equal(await page.title(), 'repo');
  await page.locator('#draft').fill('unsaved'); await page.locator('#draft').fill('initial');
  await page.waitForTimeout(300); assert.equal(await page.title(), 'repo');
  await advance(page, { version: 'v3' });
  await page.waitForTimeout(300); assert.equal(await page.title(), 'repo');
});

test('published HTML sidebar waits for recent Lavish input before auto-reload', { timeout: 30000 }, async () => {
  const page = await updatePage(browser, '<div data-lavish-ui><input id="note"></div>');
  await page.locator('#note').fill('annotation');
  const navigation = page.waitForEvent('framenavigated'); await advance(page);
  await page.getByRole('button', { name: 'Reload updated document' }).waitFor();
  assert.equal(await page.title(), 'repo');
  await navigation; assert.equal(await page.title(), 'Reloaded');
});

test('published HTML sidebar ignores Lavish controls and honors reduced motion', { timeout: 30000 }, async t => {
  const page = await updatePage(browser, '<div data-lavish-ui><label>Note <input id="note"></label></div><label>Draft <input id="draft" value="initial"></label>');
  await page.emulateMedia({ reducedMotion: 'reduce' }); await page.locator('#note').fill('annotation');
  await page.locator('#draft').fill('unsaved'); await advance(page);
  const button = page.getByRole('button', { name: 'Reload updated document' }); await button.waitFor();
  assert.equal(await page.locator('.nav-row[data-current]').evaluate(el => getComputedStyle(el).animationName), 'none');
  const navigation = page.waitForEvent('framenavigated'); await page.locator('#draft').fill('initial'); await navigation;
  assert.equal(await page.title(), 'Reloaded');
});

});

test('published HTML sidebar updates session title and tab title on status poll', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser, { identity: true });
  assert.equal(await page.locator('.hub-repo-name').textContent(), 'repo');
  assert.equal(await page.locator('.hub-session-title').textContent(), 'Original');
  assert.equal(await page.title(), 'Original');
  await page.evaluate(() => { globalThis.__title = 'Updated'; });
  await page.waitForFunction(() => document.querySelector('.hub-session-title').textContent === 'Updated');
  assert.equal(await page.title(), 'Updated');
  assert.equal(await page.evaluate(() => globalThis.__metaTitle), 'Updated');
  await page.evaluate(() => { globalThis.__title = ''; });
  await page.waitForFunction(() => document.title === 'repo');
  assert.equal(await page.locator('.hub-session-title').isVisible(), false);
});

test('published page sidebar stops polling while the tab is hidden', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser);
  await eventually(async () => assert.ok(await statusCalls(page) >= 1), 5000);
  await setHidden(page, true);
  const hidden = await statusCalls(page);
  await page.waitForTimeout(2500);
  assert.equal(await statusCalls(page), hidden);
  await setHidden(page, false);
  // Catch-up runs at once instead of on the next two-second tick.
  await eventually(async () => assert.ok(await statusCalls(page) > hidden), 1200);
  assert.equal(await page.getByRole('link', { name: 'Document' }).getAttribute('aria-current'), 'page');
});

test('published page sidebar catches up at once when a poll is in flight', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser);
  await eventually(async () => assert.ok(await statusCalls(page) >= 1), 5000);
  await page.evaluate(() => { globalThis.__hold = true; });
  // The next poll parks in flight, so visibility returns mid-poll.
  await eventually(async () => assert.ok(await statusCalls(page) >= 2), 4000);
  await setHidden(page, true);
  await setHidden(page, false);
  await page.evaluate(() => globalThis.__release());
  // The catch-up follows the parked poll straight away instead of the next tick.
  await eventually(async () => assert.ok(await statusCalls(page) >= 3), 900);
});

test('published page sidebar recovers when a status poll never answers', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser);
  await eventually(async () => assert.ok(await statusCalls(page) >= 1), 5000);
  await page.evaluate(() => { globalThis.__hang = true; });
  await eventually(async () => assert.ok(await statusCalls(page) >= 2), 4000);
  const hung = await statusCalls(page);
  // The bounded read gives up on its own, so the sidebar asks again instead of
  // staying busy for as long as the request goes unanswered.
  await eventually(async () => assert.ok(await statusCalls(page) >= hung + 1), 20000);
  assert.ok(await page.evaluate(() => globalThis.__aborted) >= 1);
  assert.equal(await page.getByRole('link', { name: 'Document' }).getAttribute('aria-current'), 'page');
});

test('published page sidebar abandons an obsolete read poll when navigation pauses it', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser);
  await eventually(async () => assert.ok(await statusCalls(page) >= 1), 5000);
  // A failed navigation action keeps the page in place while still pausing it.
  await page.evaluate(() => { globalThis.__hang = true; globalThis.__failNavigate = true; });
  await eventually(async () => assert.ok(await statusCalls(page) >= 2), 4000);
  const hung = await statusCalls(page);
  assert.equal(await page.evaluate(() => globalThis.__aborted), 0);
  await page.getByRole('link', { name: 'Document' }).click();
  // The pause cancels the read whose answer the page would discard anyway.
  await eventually(async () => assert.equal(await page.evaluate(() => globalThis.__aborted), 1), 4000);
  await page.getByText('Could not open Document. Select it again to retry.').waitFor();
  // The cancelled read released the poll, so the resumed sidebar asks again.
  await eventually(async () => assert.ok(await statusCalls(page) > hung), 6000);
});

test('published page sidebar gives up on a navigation that is never answered', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser);
  await eventually(async () => assert.ok(await statusCalls(page) >= 1), 5000);
  await page.evaluate(() => { globalThis.__hangNavigate = true; });
  await page.getByRole('link', { name: 'Document' }).click();
  // Without its own bound the sidebar would stay busy, and ignore every later
  // selection, for as long as the lost request goes unanswered.
  await page.getByText('Could not open Document. Select it again to retry.').waitFor({ timeout: 20000 });
  assert.equal(await page.evaluate(() => globalThis.__aborted), 1);
  assert.equal(await page.locator('nav').getAttribute('aria-busy'), null);
});

test('published page sidebar reloads when a restarted owner rejects its access token', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser);
  await eventually(async () => assert.ok(await statusCalls(page) >= 1), 5000);
  await page.evaluate(() => { const real = globalThis.fetch; globalThis.fetch = async (url, options) => JSON.parse(options.body).operation === 'status' ? { ok: false, status: 403, json: async () => ({ error: 'Unauthorized' }) } : real(url, options); });
  await page.waitForEvent('framenavigated', { timeout: 20000 });
});

test('published page sidebar keeps polling after a failed read', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser);
  await eventually(async () => assert.ok(await statusCalls(page) >= 1), 5000);
  const before = await page.evaluate(() => { globalThis.__fail = true; return globalThis.__status; });
  await eventually(async () => assert.ok(await statusCalls(page) >= before + 2), 6000);
  assert.equal(await page.getByRole('link', { name: 'Document' }).getAttribute('aria-current'), 'page');
});

test('published page sidebar warms once while the tab starts hidden', { timeout: 30000 }, async t => {
  const page = await sidebarPage(browser, { hidden: true });
  // The first poll runs anyway, so the sidebar is populated when the page is shown.
  await eventually(async () => assert.ok(await statusCalls(page) >= 1), 5000);
  await page.waitForTimeout(2500);
  assert.equal(await statusCalls(page), 1);
  assert.equal(await page.getByRole('link', { name: 'Document' }).getAttribute('aria-current'), 'page');
});
