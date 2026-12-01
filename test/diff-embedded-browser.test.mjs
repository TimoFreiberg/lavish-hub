import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const bundle = (await build({ entryPoints: ['web/diff-app.mjs'], bundle: true, write: false, format: 'iife', platform: 'browser', define: { LAVISH_HUB_LANGUAGES: '[]' } })).outputFiles[0].text;
const css = await readFile('web/diff.css', 'utf8');
const browser = await chromium.launch({ executablePath: process.env.LAVISH_HUB_CHROMIUM || chromium.executablePath(), headless: true });
after(() => browser.close());

async function newPage(t, options) {
  const context = await browser.newContext(options);
  t.after(() => context.close());
  return context.newPage();
}

const patch = name => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -5 +5 @@\n-old\n+new\n`;
const tallPatch = (name, lines = 30) => {
  const body = Array.from({ length: lines }, (_, i) => `+line ${i + 1}`).join('\n');
  return `diff --git a/${name} b/${name}\nnew file mode 100644\n--- /dev/null\n+++ b/${name}\n@@ -0,0 +1,${lines} @@\n${body}\n`;
};

test('embedded diff preserves explicit expansion across ranges and updates its summary', { timeout: 30000 }, async t => {
  const page = await newPage(t);
  await page.setContent(`<style>${css}</style><div id="app" style="height:600px"></div><script>globalThis.hubConfig = {}; globalThis.lavishPreview = true;</script><script>${bundle.replaceAll('</script', '<\\/script')}</script>`);
  await page.evaluate(() => {
    globalThis.calls = [];
    globalThis.diff = mountLavishDiff(document.querySelector('#app'), { embedded: true, hideSidebar: true, collapsedByDefault: true, loadDiffFiles: async (...args) => {
      calls.push(args);
      return { oldFile: { name: 'a.txt', contents: 'one\ntwo\nthree\nfour\nold\n' }, newFile: { name: 'a.txt', contents: 'one\ntwo\nthree\nfour\nnew\n' } };
    } });
    globalThis.show = (patch, rangeKey) => diff.update({ root: '/workspace', operationId: 'op', snapshotVersion: 'v', revision: 'rev', range: 'base..head', rangeKey, patch });
  });
  await page.evaluate(({ a, b }) => show(a + b, 'first'), { a: patch('a.txt'), b: patch('b.txt') });
  assert.equal(await page.locator('.layout .sidebar').count(), 0);
  await page.getByText('0/2 viewed').waitFor();
  await page.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  assert.equal((await page.locator('.file-header[data-file="a.txt"]').boundingBox()).height, 44);
  await page.locator('.file-header[data-file="a.txt"] .path').click();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.evaluate(() => {
    const path = document.querySelector('.file-header[data-file="a.txt"] .path');
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(path);
    selection.removeAllRanges();
    selection.addRange(range);
    path.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    selection.removeAllRanges();
  });
  assert.equal(await page.getByRole('button', { name: 'Collapse a.txt' }).count(), 1);
  await page.locator('.file-header[data-file="a.txt"] input').check();
  await page.getByText('1/2 viewed').waitFor();
  await page.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  // Manually expanding a viewed file supersedes pre-viewed collapse state on un-view.
  await page.getByRole('button', { name: 'Expand a.txt' }).click();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.locator('.file-header[data-file="a.txt"] input').uncheck();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.locator('.file-header[data-file="a.txt"] input').check();
  await page.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  await page.evaluate(({ a, c }) => show(a + c, 'second'), { a: patch('a.txt'), c: patch('c.txt') });
  await page.getByRole('button', { name: 'Expand a.txt' }).click();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.getByRole('button', { name: 'Expand c.txt' }).waitFor();
  assert.deepEqual(await page.evaluate(() => diff.revealTarget({ file: 'c.txt' })), { ok: true });
  await page.getByRole('button', { name: 'Collapse c.txt' }).waitFor();
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await page.getByRole('button', { name: 'Expand all' }).click();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.evaluate(a => show(a, 'third'), patch('a.txt'));
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const reveal = await page.evaluate(() => diff.revealTarget({ file: 'a.txt', line: '2' }));
  assert.deepEqual(await page.evaluate(() => calls), [['op', 0, 'v', 'third']]);
  assert.deepEqual(reveal, { ok: true });
  await page.evaluate(a => show(a, 'fourth'), patch('a.txt'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(() => diff.revealTarget({ file: 'a.txt', line: '2' })), { ok: true });
  assert.deepEqual(await page.evaluate(() => calls.at(-1)), ['op', 0, 'v', 'fourth']);
  await page.locator('[data-gutter] [data-line-type="change-addition"]').first().hover();
  await page.getByRole('button', { name: 'Add comment' }).click();
  await page.getByPlaceholder('Write a comment').fill('Keep this draft');
  await page.evaluate(a => show(a, 'fifth'), patch('a.txt'));
  await page.getByText('Finish or cancel your comment first.').waitFor();
  assert.equal(await page.getByPlaceholder('Write a comment').inputValue(), 'Keep this draft');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(() => diff.revealTarget({ file: 'a.txt', line: '2' })), { ok: true });
  assert.deepEqual(await page.evaluate(() => calls.at(-1)), ['op', 0, 'v', 'fifth']);
  await page.evaluate(a => show(a, 'third'), patch('a.txt'));
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await page.evaluate(() => diff.revealTarget({ file: 'a.txt', line: '2' })), { ok: true });
  assert.deepEqual(await page.evaluate(() => calls.at(-1)), ['op', 0, 'v', 'third']);
});

test('file tree slot filters and tracks viewed files and range-scoped updates', { timeout: 30000 }, async t => {
  const page = await newPage(t);
  await page.setContent(`<style>${css}</style><div id="slot" style="height:300px;overflow:auto"></div><div id="app" style="height:600px"></div><script>globalThis.hubConfig = {}; globalThis.lavishPreview = true;</script><script>${bundle.replaceAll('</script', '<\\/script')}</script>`);
  await page.evaluate(() => {
    globalThis.changes = []; globalThis.focusCalls = 0;
    globalThis.diff = mountLavishDiff(document.querySelector('#app'), { embedded: true, hideSidebar: true, sidebarSlot: document.querySelector('#slot'), onFilesChange: info => changes.push(info), onFocusFilter: () => focusCalls++ });
    globalThis.show = (patch, scope) => diff.update({ root: '/workspace', revision: 'rev', range: 'base..head', rangeScope: scope, patch });
  });
  const a = patch('src/deep/a.txt').replace('--- a/', 'index 1111111..2222222 100644\n--- a/'), b = patch('src/deep/b.txt');
  await page.evaluate(({ a, b }) => show(a + b, 'one'), { a, b });
  assert.equal(await page.locator('#slot .dir-row').innerText(), 'src/deep');
  assert.equal(await page.locator('#slot .sidebar-stats').count(), 0);
  assert.equal(await page.locator('#slot .file-link .file-viewed-btn').count(), 0);
  assert.equal(await page.locator('.page-header > .progress-bar .progress-fill').evaluate(el => el.style.width), '0%');
  await page.keyboard.press('/');
  assert.equal(await page.locator('.file-filter').evaluate(el => el === document.activeElement), true);
  assert.equal(await page.evaluate(() => focusCalls), 1);
  await page.evaluate(() => { globalThis.savedFilter = document.querySelector('.file-filter'); });
  await page.locator('.file-filter').fill('a.txt');
  assert.equal(await page.evaluate(() => savedFilter === document.querySelector('.file-filter') && document.activeElement === savedFilter), true);
  assert.equal(await page.locator('#slot .file-row').count(), 1);
  assert.deepEqual(await page.evaluate(() => changes.at(-1)), { total: 2, filtered: 1, filtering: true, viewed: 0 });
  await page.locator('.file-filter').press('Escape');
  assert.equal(await page.locator('.file-filter').inputValue(), '');
  await page.locator('#slot .file-viewed-btn').first().click();
  assert.equal(await page.locator('.page-header .progress-fill').evaluate(el => el.style.width), '50%');
  await page.evaluate(({ a, b }) => show(a.replace('2222222', '3333333').replace('+new', '+changed') + b, 'one'), { a, b });
  assert.equal(await page.locator('#slot .status-updated').count(), 1);
  await page.evaluate(({ a, b }) => show(a.replace('2222222', '3333333').replace('+new', '+changed') + b, 'two'), { a, b });
  assert.equal(await page.locator('#slot .status-updated').count(), 0);
  // Keyboard focus moves to the next viewed button or .file-tree when Unviewed hides the focused row.
  await page.locator('.filter-unviewed-btn').click();
  await page.locator('#slot .file-viewed-btn[data-path="src/deep/a.txt"]').focus();
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset?.path), 'src/deep/b.txt');
  await page.keyboard.press('Enter');
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#slot .file-tree')), true);
  await page.getByText('All 2 files viewed ✓').waitFor();
  assert.equal(await page.locator('.page-header .progress-fill').evaluate(el => el.style.width), '100%');
  await page.getByText('All files viewed', { exact: true }).waitFor();
  await page.evaluate(({ a, b }) => show(a.replace('2222222', '3333333').replace('+new', '+changed') + b, 'two'), { a, b });
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#slot .file-tree')), true);
  await page.locator('.filter-unviewed-btn').click();
  assert.equal(await page.locator('#slot .dir-row.is-viewed').count(), 1);
  const theme = await newPage(t);
  await theme.setContent(`<html data-theme="light"><style>@scope (.hub-diff) { ${css} }</style><div class="hub-diff"><span class="summary-complete">done</span><span class="file-badge status-updated">Updated</span></div></html>`);
  assert.equal(await theme.locator('.summary-complete').evaluate(el => getComputedStyle(el).color), 'rgb(20, 108, 46)');
  assert.equal(await theme.locator('.status-updated').evaluate(el => getComputedStyle(el).color), 'rgb(9, 105, 218)');
});

test('standalone tree and keyboard viewed navigation remain usable', { timeout: 30000 }, async t => {
  const page = await newPage(t, { reducedMotion: 'reduce' });
  await page.setContent(`<style>${css}</style><div id="app" style="height:400px"></div><script>globalThis.hubConfig = {}; globalThis.lavishPreview = true;</script><script>${bundle.replaceAll('</script', '<\\/script')}</script>`);
  await page.evaluate(patch => {
    mountLavishDiff(document.querySelector('#app'));
    lavishViewData({ root: '/workspace', revision: 'rev', range: 'base..head', patch });
  }, tallPatch('a.txt') + tallPatch('b.txt') + tallPatch('c.txt'));
  assert.equal(await page.locator('.sidebar .file-tree').getAttribute('aria-label'), 'Changed files tree');
  assert.equal(await page.locator('.sidebar-stats').count(), 1);
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  // Pre-mark b.txt viewed so v from a.txt skips b.txt and scrolls viewport to c.txt.
  await page.locator('.file-viewed-btn[data-path="b.txt"]').click();
  await page.locator('.file-link[data-path="a.txt"]').click();
  await page.locator('.file-link[data-path="a.txt"]').evaluate(el => el.blur());
  const beforeScroll = await page.locator('.viewport').evaluate(el => el.scrollTop);
  await page.keyboard.press('v');
  await page.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.file-link[aria-current]')?.dataset.path === 'c.txt');
  assert.ok(await page.locator('.viewport').evaluate(el => el.scrollTop) > beforeScroll);
  await page.locator('.file-link[data-path="a.txt"]').click();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.locator('.file-link[data-path="a.txt"]').evaluate(el => el.blur());
  await page.keyboard.press('v');
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  assert.equal(await page.locator('.file-link[aria-current]').getAttribute('data-path'), 'a.txt');
});

test('tree retains scroll on refresh and does not auto-scroll while hovered', { timeout: 30000 }, async t => {
  const page = await newPage(t);
  await page.setContent(`<style>${css} #slot {display:flex;flex-direction:column;height:180px}</style><div id="slot"></div><div id="app" style="height:400px"></div><script>globalThis.hubConfig = {}; globalThis.lavishPreview = true;</script><script>${bundle.replaceAll('</script', '<\\/script')}</script>`);
  const changes = Array.from({ length: 30 }, (_, i) => patch(`dir/file-${String(i).padStart(2, '0')}.txt`)).join('');
  await page.evaluate(({ longPatch, shortPatch }) => {
    globalThis.diff = mountLavishDiff(document.querySelector('#app'), { embedded: true, hideSidebar: true, sidebarSlot: document.querySelector('#slot') });
    globalThis.show = (rangeKey, rangeScope = 'long', p = longPatch) => diff.update({ root: '/workspace', revision: 'rev', range: 'base..head', rangeKey, rangeScope, patch: p });
    globalThis.shortPatch = shortPatch;
    show('one', 'long');
  }, { longPatch: changes, shortPatch: patch('dir/file-00.txt') });
  await page.locator('.file-link').first().waitFor();
  await page.locator('.file-tree').evaluate(el => { el.scrollTop = 120; });
  const top = await page.locator('.file-tree').evaluate(el => el.scrollTop);
  assert.ok(top > 0);
  await page.evaluate(() => show('two', 'long'));
  assert.equal(await page.locator('.file-tree').evaluate(el => el.scrollTop), top);
  // Long -> short -> long range switch preserves the long range's scroll offset.
  await page.evaluate(() => show('short', 'short', shortPatch));
  assert.equal(await page.locator('.file-tree').evaluate(el => el.scrollTop), 0);
  await page.evaluate(() => show('three', 'long'));
  assert.equal(await page.locator('.file-tree').evaluate(el => el.scrollTop), top);
  await page.locator('#slot').hover();
  await page.locator('.viewport').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await page.waitForFunction(() => document.querySelector('.file-link[aria-current]')?.dataset.path !== 'dir/file-00.txt');
  assert.equal(await page.locator('.file-tree').evaluate(el => el.scrollTop), top);
});

test('viewed collapse state persists across reload and works on an opaque origin', { timeout: 30000 }, async t => {
  const html = `<style>${css}</style><div id="app" style="height:600px"></div><script>globalThis.hubConfig = {};</script><script>${bundle.replaceAll('</script', '<\\/script')}</script>`;
  const page = await newPage(t);
  await page.route('http://diff.test/', route => route.fulfill({ status: 200, contentType: 'text/html', body: html }));
  const mount = async () => page.evaluate(patch => {
    globalThis.diff = mountLavishDiff(document.querySelector('#app'), { embedded: true });
    diff.update({ root: '/workspace', revision: 'rev', range: 'base..head', patch });
  }, patch('a.txt'));
  await page.goto('http://diff.test/'); await mount();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.locator('.file-header input').check();
  await page.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  await page.reload(); await mount();
  await page.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  await page.locator('.file-header input').uncheck();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  const opaque = await newPage(t);
  await opaque.setContent(html);
  await opaque.evaluate(patch => {
    globalThis.diff = mountLavishDiff(document.querySelector('#app'), { embedded: true });
    diff.update({ root: '/workspace', revision: 'rev', range: 'base..head', patch });
  }, patch('a.txt'));
  await opaque.locator('.file-header input').check();
  await opaque.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  await opaque.locator('.file-header input').uncheck();
  await opaque.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await opaque.getByText('Viewed resets on reload').waitFor();
});
