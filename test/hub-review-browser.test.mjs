import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';
import { createHubTransport } from '../src/hub-transport.mjs';

const lifecycle = await readFile('web/hub-lifecycle.js', 'utf8');
const app = await readFile('web/hub-app.mjs', 'utf8');
const css = await readFile('web/hub.css', 'utf8');
const diffCss = await readFile('web/diff.css', 'utf8');
const bundle = (await build({ entryPoints: ['web/diff-app.mjs'], bundle: true, write: false, format: 'iife', platform: 'browser', define: { LAVISH_HUB_LANGUAGES: '[]' } })).outputFiles[0].text;
const patch = name => `diff --git a/${name} b/${name}\n--- a/${name}\n+++ b/${name}\n@@ -5 +5 @@\n-old\n+new\n`;
const fullRange = '--from fork_point(trunk() | @) --to @';

async function fixture(t, { opaque = false, rangeHandler, documents = [], openCommits = true, manyFiles = false, sessionTitle = '' } = {}) {
  const commits = Array.from({ length: 24 }, (_, i) => ({ changeId: String.fromCharCode(97 + i).repeat(32), commitId: i.toString(16).padStart(40, '0'), description: i === 1 ? 'Subject without body' : `Subject ${i}\n\nBody ${i}`, isWorkingCopy: i === 0 }));
  const snapshot = { operationId: 'f'.repeat(128), version: 'v1', base: 'a'.repeat(40), head: 'b'.repeat(40), baseDisplay: 'fork_point(trunk() | @)', headDisplay: '@', commits, patch: manyFiles ? Array.from({ length: 60 }, (_, i) => patch(`file-${String(i).padStart(2, '0')}.txt`)).join('') : patch('a.txt') + patch('b.txt') };
  const calls = [], saves = [], expansions = [];
  let conflict = false;
  const transport = await createHubTransport({
    status: () => ({ available: true, selected: 'diff', title: sessionTitle }), documents: () => ({ documents }), snapshot: () => structuredClone(snapshot), navigate: () => ({}),
    diffRange: request => { calls.push(request); return rangeHandler ? rangeHandler(request) : { patch: patch('a.txt') + patch('c.txt'), version: 'range-version', rangeKey: JSON.stringify(request) }; },
    describe: request => { saves.push(request); return conflict ? { status: 'conflict', reason: 'stale', current: [{ description: 'External' }] } : { status: 'saved', current: { commitId: request.commitId, description: request.description } }; },
    diffFiles: request => { expansions.push(request); return { oldFile: { name: 'a.txt', contents: 'one\ntwo\nthree\nfour\nold\n' }, newFile: { name: 'a.txt', contents: 'one\ntwo\nthree\nfour\nnew\n' } }; },
  });
  t.after(() => transport.close());
  const browser = await chromium.launch({ executablePath: process.env.LAVISH_HUB_CHROMIUM || chromium.executablePath(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1200, height: 800 } });
  page.setDefaultTimeout(5000);
  const config = JSON.stringify({ url: transport.url, capability: transport.capability, workspace: 'test', sessionTitle });
  const mockFetch = opaque ? `globalThis.fetch=async (_,init) => { const operation=JSON.parse(init.body).operation; const result=operation==='status' ? {available:true,selected:'diff'} : operation==='documents' ? {documents:[]} : operation==='snapshot' ? ${JSON.stringify(snapshot)} : {}; return {ok:true,json:async()=>({result})}; };` : '';
  const html = `<style>${css} @scope (.hub-diff) { ${diffCss} }</style><div id="app"></div><script>globalThis.hubConfig=${config}; globalThis.lavishPreview=true; globalThis.queued=[]; globalThis.lavish={queuePromptAcknowledged:async (...args)=>{queued.push(args);return {status:'accepted'}},releaseQueueRequest:()=>{}}; ${mockFetch}</script><script>${bundle.replaceAll('</script', '<\\/script')}</script><script>${lifecycle}</script><script type="module">${app}</script>`;
  if (opaque) {
    await page.route('http://hub.test/**', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.setContent('<iframe sandbox="allow-scripts" src="http://hub.test/hub.html" style="width:1200px;height:800px"></iframe>');
  } else await page.setContent(html);
  const view = opaque ? page.frameLocator('iframe') : page;
  await view.locator('.review-range-text').waitFor();
  if (openCommits) { await view.locator('#btn-commits-toggle').click(); await view.locator('.rail-row').first().waitFor(); }
  return { page, view, commits, snapshot, calls, saves, expansions, setConflict: value => { conflict = value; } };
}

test('unified sidebar toggle, indicators, docs popover and split', { timeout: 30000 }, async t => {
  const documents = [{ id: 'guide', title: 'Guide', version: 'v1', viewedVersion: '', source: 'guide.md' }];
  const { page } = await fixture(t, { documents, openCommits: false, sessionTitle: 'Unified sidebar session title' });
  const toggle = page.locator('.hub-sidebar-toggle'), sidebar = page.locator('.hub-sidebar');
  assert.equal((await sidebar.boundingBox()).width, 290);
  assert.ok((await page.locator('.hub-identity').boundingBox()).height > 28);
  assert.equal(await page.locator('#commits-body').isVisible(), false);
  const before = await toggle.boundingBox(), box = await sidebar.boundingBox();
  assert.equal(before.x - box.x, 5); assert.equal(before.y - box.y, 6);
  await toggle.click();
  const after = await toggle.boundingBox(); assert.equal(after.x, before.x); assert.equal(after.y, before.y);
  assert.equal((await sidebar.boundingBox()).width, 38);
  assert.equal(await page.locator('.collapsed-dot.is-unread').isVisible(), true);
  await page.locator('.collapsed-dot.is-unread').click();
  assert.equal(await page.locator('#hub-docs-panel').isVisible(), true);
  assert.equal(await page.locator('#hub-docs-panel').evaluate(node => node.classList.contains('is-pinned')), true);
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.docs-toggle')), true);
  await page.locator('.docs-toggle').click();
  const sectionY = (await page.locator('.commits-section').boundingBox()).y;
  await page.locator('.hub-sidebar-toggle').hover(); await page.locator('.docs-toggle').hover(); await page.locator('#hub-docs-panel').waitFor();
  assert.equal((await page.locator('.commits-section').boundingBox()).y, sectionY);
  await page.locator('.docs-toggle').click();
  await page.locator('#hub-docs-panel button[data-hub-id="guide"]').focus();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#hub-docs-panel').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('.docs-toggle')), true);
  await page.locator('#btn-commits-toggle').click();
  const divider = page.locator('.split-divider'); assert.equal(await divider.isVisible(), true);
  const width = (await sidebar.boundingBox()).width, size = Number(await divider.getAttribute('aria-valuenow'));
  const stackMax = await page.locator('.diff-sidebar-stack').evaluate(node => Math.max(110, Math.round(node.getBoundingClientRect().height - 120)));
  assert.equal(Number(await divider.getAttribute('aria-valuemax')), stackMax);
  await divider.focus(); await page.keyboard.press('ArrowDown');
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), size + 24);
  assert.equal((await sidebar.boundingBox()).width, width);
  const dividerBox = await divider.boundingBox();
  await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + dividerBox.height / 2);
  await page.mouse.down(); await page.mouse.move(dividerBox.x + dividerBox.width / 2, dividerBox.y + 40); await page.mouse.up();
  assert.ok(Number(await divider.getAttribute('aria-valuenow')) > size + 24);
  assert.equal((await sidebar.boundingBox()).width, width);
  await divider.dblclick(); assert.equal(Number(await divider.getAttribute('aria-valuenow')), 220);
  await page.setViewportSize({ width: 1200, height: 380 });
  await page.waitForFunction(() => Number(document.querySelector('.split-divider')?.getAttribute('aria-valuenow')) < 220);
  const shortMax = Number(await divider.getAttribute('aria-valuemax'));
  assert.ok(shortMax < 220);
  assert.equal(Number(await divider.getAttribute('aria-valuenow')), shortMax);
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.waitForFunction(() => Number(document.querySelector('.split-divider')?.getAttribute('aria-valuenow')) === 220);
  await page.locator('.rail-pick').first().click(); await toggle.click();
  assert.equal(await page.locator('.collapsed-dot.is-filtered').isVisible(), true);
  await page.locator('.collapsed-dot.is-filtered').click(); assert.equal(await page.locator('#commits-body').isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelector('#btn-commits-toggle')), true);
  await page.keyboard.press('Control+\\'); assert.equal((await sidebar.boundingBox()).width, 38);
});

test('empty Docs, narrow flow, commit actions and range copy', { timeout: 30000 }, async t => {
  const { page } = await fixture(t, { openCommits: false });
  assert.equal(await page.locator('.docs-trigger-wrap').isVisible(), false);
  assert.equal(await page.locator('#hub-docs-panel').isVisible(), false);
  assert.equal(await page.locator('.commits-section .section-summary').textContent(), 'All 24');
  await page.locator('#btn-commits-toggle').click();
  const row = page.locator('.rail-row').first(), action = row.locator('.commit-edit');
  await page.locator('.hub-sidebar-toggle').hover();
  assert.equal(await action.evaluate(node => getComputedStyle(node).opacity), '0');
  await row.hover();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.rail-row .commit-edit')).opacity === '1');
  await page.locator('.hub-sidebar-toggle').hover(); await action.focus();
  await page.waitForFunction(() => getComputedStyle(document.querySelector('.rail-row .commit-edit')).opacity === '1');
  await action.click();
  const editor = page.locator('.commit-editor-drawer textarea');
  const initialHeight = (await editor.boundingBox()).height;
  await editor.fill(Array.from({ length: 12 }, (_, i) => `Line ${i}`).join('\n'));
  assert.ok((await editor.boundingBox()).height > initialHeight);
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async text => { globalThis.copied = text; } } }));
  const copy = page.locator('.range-copy-btn'); await copy.click();
  assert.equal(await copy.textContent(), 'Copied'); assert.equal(await copy.getAttribute('aria-label'), 'Copied revset');
  assert.equal(await page.evaluate(() => globalThis.copied), fullRange);
  await row.locator('.rail-pick').click();
  assert.equal(await copy.textContent(), 'Copy'); assert.equal(await copy.getAttribute('aria-label'), 'Copy revset');
  await page.waitForFunction(() => document.querySelector('.review-range-status').textContent === '');
  await page.locator('.file-tree').waitFor();
  await page.setViewportSize({ width: 480, height: 900 });
  assert.equal(await page.locator('.split-divider').isVisible(), false);
  assert.equal(await page.locator('.pane-resizer').isVisible(), false);
  for (const selector of ['.commit-rail-scroll', '.file-tree']) {
    assert.deepEqual(await page.locator(selector).evaluate(node => [getComputedStyle(node).overflowY, getComputedStyle(node).flexGrow]), ['visible', '0']);
  }
  assert.ok((await page.locator('.files-section').boundingBox()).y >= (await page.locator('.commits-section').boundingBox()).y);
  assert.equal(await action.evaluate(node => getComputedStyle(node).opacity), '1');
});

test('sidebar file filter survives range changes and toolbar tracks viewed files', { timeout: 30000 }, async t => {
  const { page } = await fixture(t);
  const filter = page.getByRole('textbox', { name: 'Filter files' });
  await page.locator('.file-link[data-path="a.txt"]').waitFor();
  await filter.fill('a.txt');
  assert.equal(await page.locator('.file-link').count(), 1);
  await page.locator('.file-link[data-path="a.txt"]').click();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.locator('.file-viewed-btn[data-path="a.txt"]').click();
  assert.equal(await page.locator('.page-header .progress-fill').evaluate(node => node.style.width), '50%');
  await page.locator('.rail-pick').first().click();
  await page.waitForFunction(() => document.querySelector('.review-range-status').textContent === '');
  assert.equal(await filter.inputValue(), 'a.txt');
  assert.equal(await page.locator('.file-link').count(), 1);
  assert.equal(await page.locator('.sidebar-stats').count(), 0);
  await filter.press('Escape'); assert.equal(await filter.inputValue(), '');
});

test('viewport scroll pauses tree auto-scroll while the pointer is in the sidebar', { timeout: 30000 }, async t => {
  const { page } = await fixture(t, { openCommits: false, manyFiles: true });
  const tree = page.locator('.file-tree'), viewport = page.locator('.hub-diff .viewport');
  await page.locator('.file-link[data-path="file-59.txt"]').waitFor();
  await tree.hover();
  await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => Number(document.querySelector('.file-link[aria-current]')?.dataset.index) > 30);
  assert.equal(await tree.evaluate(node => node.scrollTop), 0);
  await viewport.hover();
  await viewport.evaluate(node => { node.scrollTop = 0; });
  await page.waitForFunction(() => document.querySelector('.file-link[data-path="file-00.txt"]')?.hasAttribute('aria-current'));
  await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
  await page.waitForFunction(() => document.querySelector('.file-tree').scrollTop > 0);
});

test('full_viewport_diff_layout', { timeout: 30000 }, async t => {
  const { page } = await fixture(t);
  assert.equal(await page.locator('#app.is-diff-view').count(), 1);
  assert.equal(await page.getByRole('button', { name: 'Diff', exact: true }).getAttribute('aria-current'), 'page');
  assert.equal(await page.locator('.commit-rail,.rail-resizer').count(), 0);
  assert.equal(await page.evaluate(() => document.querySelector('#app').getBoundingClientRect().height === innerHeight && document.documentElement.scrollWidth <= innerWidth), true);
  await page.setViewportSize({ width: 480, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.locator('.commit-rail-scroll').evaluate(node => getComputedStyle(node).overflowY), 'visible');
});

test('commit_rail_order_and_clean_rows', { timeout: 30000 }, async t => {
  const { page, commits } = await fixture(t);
  const rows = page.locator('.rail-row');
  assert.deepEqual(await rows.evaluateAll(nodes => nodes.map(node => node.dataset.changeId)), commits.map(commit => commit.changeId));
  assert.equal(await rows.first().locator('.rail-sub').textContent(), commits[0].changeId.slice(0, 12));
  assert.doesNotMatch(await rows.nth(1).locator('.rail-sub').textContent(), /@/);
  assert.equal(await page.locator('.commit-stat,.stat-add,.stat-remove').count(), 0);
  assert.equal(await page.locator('.rail-row').count(), 24);
});

test('commit_body_peek_chevron_and_hover_title', { timeout: 30000 }, async t => {
  const { page, commits } = await fixture(t);
  const row = page.locator('.rail-row').first();
  assert.equal(await row.locator('.rail-subj').getAttribute('title'), commits[0].description);
  assert.equal(await page.locator('.rail-row').nth(1).locator('.body-peek-btn').isVisible(), false);
  await row.locator('.body-peek-btn').click();
  assert.equal(await row.locator('.rail-body-preview').textContent(), 'Body 0');
  assert.equal(await page.locator('.review-range-text').textContent(), fullRange);
  await row.locator('.body-peek-btn').click();
  assert.equal(await row.locator('.rail-body-preview').isVisible(), false);
});

test('sidebar_and_rail_collapse_resize_and_opaque_fallback', { timeout: 30000 }, async t => {
  const { page, view } = await fixture(t, { opaque: true });
  await view.locator('.hub-sidebar-toggle').click();
  assert.equal(await view.locator('#navigation').isVisible(), false);
  await view.locator('.hub-sidebar-toggle').click();
  await view.locator('#btn-commits-toggle').click();
  assert.equal(await view.locator('.commit-rail-scroll').isVisible(), false);
  await view.locator('#btn-commits-toggle').click();
  const before = (await view.locator('.hub-sidebar').boundingBox()).width;
  const box = await view.locator('.pane-resizer').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + 20); await page.mouse.down(); await page.mouse.move(box.x + 80, box.y + 20); await page.mouse.up();
  assert.ok((await view.locator('.hub-sidebar').boundingBox()).width > before);
  await view.locator('.pane-resizer').dblclick();
  assert.equal((await view.locator('.hub-sidebar').boundingBox()).width, 290);
  await view.locator('.hub-sidebar-toggle').click();
  await view.locator('.hub-sidebar-toggle').click();
  assert.equal((await view.locator('.hub-sidebar').boundingBox()).width, 290);
  assert.equal(await view.locator('.commit-rail-scroll').isVisible(), true);
});

test('commit_rail_preserves_scroll_and_dom_on_selection_and_edit', { timeout: 30000 }, async t => {
  const { page } = await fixture(t);
  const scroll = page.locator('.commit-rail-scroll');
  await scroll.evaluate(node => { node.scrollTop = node.scrollHeight; globalThis.savedScroll = node; globalThis.savedRow = node.lastElementChild; globalThis.savedTop = node.scrollTop; });
  const last = page.locator('.rail-row').last();
  await last.locator('.rail-pick').click();
  await last.locator('.body-peek-btn').click();
  await last.locator('.commit-edit').click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await page.evaluate(() => savedScroll === document.querySelector('.commit-rail-scroll') && savedRow === savedScroll.lastElementChild && savedScroll.scrollTop === savedTop), true);
  const id = await last.getAttribute('data-change-id');
  await page.locator('#btn-commits-toggle').click();
  await page.evaluate(changeId => { const link = document.createElement('a'); link.href = `?view=diff&change=${changeId}`; link.textContent = 'Open commit'; document.querySelector('.review-range-bar').append(link); }, id.slice(0, 12));
  await page.getByText('Open commit').click();
  await page.locator('.rail-row.deep-link-highlight').waitFor();
  assert.equal(await scroll.isVisible(), true);
  assert.equal(await page.locator('.review-range-text').textContent(), fullRange);
});

test('range_selection_click_shift_click_reset_and_cli_syntax', { timeout: 30000 }, async t => {
  const { page, commits, calls, snapshot } = await fixture(t);
  const rows = page.locator('.rail-row');
  assert.equal(await page.locator('.review-range-text').textContent(), fullRange);
  assert.equal(await page.locator('.review-range-text').evaluate(node => getComputedStyle(node).userSelect), 'text');
  await rows.nth(3).locator('.rail-pick').click();
  await page.waitForFunction(() => document.querySelector('.review-range-status').textContent === '');
  assert.equal(await page.locator('.review-range-text').textContent(), `-r ${commits[3].changeId.slice(0, 12)}`);
  assert.equal(calls.at(-1).rev, commits[3].commitId);
  await rows.nth(6).locator('.rail-pick').click({ modifiers: ['Shift'] });
  await page.waitForFunction(() => document.querySelector('.review-range-status').textContent === '');
  assert.equal(await page.locator('.review-range-text').textContent(), `--from ${commits[7].changeId.slice(0, 12)} --to ${commits[3].changeId.slice(0, 12)}`);
  assert.equal(calls.at(-1).from, commits[7].commitId);
  assert.equal(calls.at(-1).to, commits[3].commitId);
  await page.getByRole('button', { name: 'All', exact: true }).click();
  assert.equal(await page.locator('.review-range-text').textContent(), fullRange);
  await rows.last().locator('.rail-pick').click();
  await rows.last().locator('.rail-pick').click();
  assert.equal(await page.locator('.review-range-text').textContent(), `--from ${snapshot.baseDisplay} --to ${snapshot.headDisplay}`);
});

test('codeview_collapsed_default_header_click_expand_all_and_preserve_expanded', { timeout: 30000 }, async t => {
  const { page } = await fixture(t);
  assert.equal(await page.locator('.hub-diff .file-tree').count(), 0);
  await page.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  assert.equal((await page.locator('.file-header[data-file="a.txt"]').boundingBox()).height, 44);
  await page.locator('.file-header[data-file="a.txt"] .path').click();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.locator('.rail-row').first().locator('.rail-pick').click();
  await page.getByRole('button', { name: 'Expand c.txt' }).waitFor();
  await page.getByRole('button', { name: 'Collapse a.txt' }).waitFor();
  await page.getByRole('button', { name: 'Collapse all' }).click();
  await page.getByRole('button', { name: 'Expand a.txt' }).waitFor();
  await page.getByRole('button', { name: 'Expand all' }).click();
  await page.getByRole('button', { name: 'Collapse c.txt' }).waitFor();
});

test('commit_editor_drawer_auto_narrow_restore_manual_override_and_conflict', { timeout: 30000 }, async t => {
  const { page, commits, saves, setConflict } = await fixture(t);
  const rows = page.locator('.rail-row');
  await rows.nth(1).locator('.rail-pick').click();
  const prior = await page.locator('.review-range-text').textContent();
  await rows.nth(2).locator('.commit-edit').click();
  assert.equal(await page.locator('.review-range-text').textContent(), `-r ${commits[2].changeId.slice(0, 12)}`);
  const editor = page.getByRole('textbox', { name: `Description ${commits[2].changeId.slice(0, 12)}` });
  const drawer = page.locator('.commit-editor-drawer');
  assert.equal(await drawer.getByRole('button').count(), 2);
  assert.equal(await drawer.getByRole('button', { name: /close/i }).count(), 0);
  assert.equal(await drawer.locator('p:not(.save-error)').count(), 0);
  const scrollBefore = await page.locator('.commit-rail-scroll').evaluate(node => node.scrollTop);
  await editor.fill('draft'); await editor.press('Escape');
  assert.equal(await rows.nth(2).locator('.commit-edit').evaluate(node => document.activeElement === node), true);
  assert.equal(await page.locator('.commit-rail-scroll').evaluate(node => node.scrollTop), scrollBefore);
  assert.equal(await page.locator('.review-range-text').textContent(), prior);
  await rows.nth(2).locator('.commit-edit').click();
  await page.getByRole('button', { name: 'All', exact: true }).click();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  assert.equal(await page.locator('.review-range-text').textContent(), fullRange);
  await rows.nth(2).locator('.commit-edit').click();
  await editor.fill('conflicting draft'); setConflict(true);
  await page.getByRole('button', { name: 'Save description' }).click();
  await page.getByRole('alert').filter({ hasText: 'Conflict: stale' }).waitFor();
  assert.equal(await editor.inputValue(), 'conflicting draft');
  assert.equal(saves.at(-1).description, 'conflicting draft');
  setConflict(false); await page.getByRole('button', { name: 'Save description' }).click();
  await page.locator('.commit-editor-drawer').waitFor({ state: 'hidden' });
  assert.equal(await page.locator('.review-range-text').textContent(), fullRange);
});

test('narrowed comment and expansion use the pinned range', { timeout: 30000 }, async t => {
  const { page, commits, expansions } = await fixture(t);
  await page.locator('.rail-row').nth(3).locator('.rail-pick').click();
  await page.getByRole('button', { name: 'Expand c.txt' }).waitFor();
  await page.getByRole('button', { name: 'Expand a.txt' }).click();
  await page.locator('[data-gutter] [data-line-type="change-addition"]').first().hover();
  await page.getByRole('button', { name: 'Add comment' }).click();
  await page.getByPlaceholder('Write a comment').fill('Pinned comment');
  await page.getByRole('button', { name: 'Queue comment' }).click();
  const [prompt, options] = await page.evaluate(() => queued[0]);
  assert.equal(options.target.revision, commits[3].commitId);
  assert.ok(prompt.includes(`Revision range: ${commits[3].commitId}\n`));
  await page.locator('.rail-row').nth(6).locator('.rail-pick').click({ modifiers: ['Shift'] });
  await page.waitForFunction(() => document.querySelector('.review-range-status').textContent === '');
  await page.locator('[data-expand-button]').first().click();
  await page.getByText('four', { exact: true }).first().waitFor();
  assert.deepEqual(JSON.parse(expansions.at(-1).rangeKey), { operation: 'diffRange', operationId: 'f'.repeat(128), from: commits[7].commitId, to: commits[3].commitId });
  assert.equal(expansions.at(-1).version, 'range-version');
});

test('refresh retries a failed range at the same operation', { timeout: 30000 }, async t => {
  let attempts = 0;
  const { page } = await fixture(t, { rangeHandler: () => { if (++attempts === 1) throw new Error('range failed'); return { patch: patch('retry.txt'), version: 'retry', rangeKey: 'retry' }; } });
  await page.locator('.rail-row').nth(3).locator('.rail-pick').click();
  await page.getByText('range failed').waitFor();
  await page.locator('#refresh').click();
  await page.getByRole('button', { name: 'Expand retry.txt' }).waitFor();
  assert.equal(attempts, 2);
});

test('stale range response cannot replace the newer selection', { timeout: 30000 }, async t => {
  let release;
  const { page, calls } = await fixture(t, { rangeHandler: request => request.rev.endsWith('3') ? new Promise(resolve => { release = () => resolve({ patch: patch('stale.txt'), version: 'old', rangeKey: 'old' }); }) : { patch: patch('fresh.txt'), version: 'new', rangeKey: 'new' } });
  t.after(() => release?.());
  await page.locator('.rail-row').nth(3).locator('.rail-pick').click();
  await page.waitForFunction(() => document.querySelector('.review-range-status').textContent === 'Loading diff…');
  await page.locator('.rail-row').nth(4).locator('.rail-pick').click();
  await page.getByRole('button', { name: 'Expand fresh.txt' }).waitFor();
  assert.equal(calls.length, 2);
  release();
  await page.waitForTimeout(300);
  assert.equal(await page.getByRole('button', { name: 'Expand stale.txt' }).count(), 0);
  assert.equal(await page.getByRole('button', { name: 'Expand fresh.txt' }).count(), 1);
});

test('polling preserves a range until an endpoint disappears', { timeout: 30000 }, async t => {
  const { page, snapshot, commits } = await fixture(t);
  await page.locator('.rail-row').nth(3).locator('.rail-pick').click();
  await page.locator('.rail-row').nth(6).locator('.rail-pick').click({ modifiers: ['Shift'] });
  const label = await page.locator('.review-range-text').textContent();
  snapshot.version = 'v2';
  await page.waitForFunction(() => document.querySelectorAll('.rail-row').length === 24);
  await page.locator('#refresh').click();
  await page.waitForFunction(() => document.querySelector('.review-range-status').textContent === '');
  assert.equal(await page.locator('.review-range-text').textContent(), label);
  snapshot.commits = snapshot.commits.filter(commit => commit.changeId !== commits[6].changeId);
  snapshot.version = 'v3';
  await page.waitForFunction(() => document.querySelectorAll('.rail-row').length === 23, null, { timeout: 7000 });
  assert.equal(await page.locator('.review-range-text').textContent(), fullRange);
});

test('change links scroll a distant rail row into view', { timeout: 30000 }, async t => {
  const { page, commits } = await fixture(t);
  await page.evaluate(changeId => { const link = document.createElement('a'); link.href = `?view=diff&change=${changeId}`; link.textContent = 'Go to distant commit'; document.querySelector('.review-range-bar').append(link); }, commits[22].changeId);
  const scroll = page.locator('.commit-rail-scroll');
  assert.equal(await scroll.evaluate(node => node.scrollTop), 0);
  await page.getByText('Go to distant commit').click();
  await page.locator('.rail-row.deep-link-highlight').waitFor();
  assert.ok(await scroll.evaluate(node => node.scrollTop) > 0);
  assert.equal(await page.locator('.rail-row').nth(22).evaluate(row => { const a = row.getBoundingClientRect(), b = row.parentElement.getBoundingClientRect(); return a.top >= b.top && a.bottom <= b.bottom; }), true);
});

test('an invalid initial view falls back to diff', { timeout: 30000 }, async t => {
  const browser = await chromium.launch({ executablePath: process.env.LAVISH_HUB_CHROMIUM || chromium.executablePath(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  const results = { status: { available: true, selected: 'tasks' }, documents: { documents: [] }, snapshot: { base: 'a'.repeat(40), head: 'b'.repeat(40), commits: [], patch: '' } };
  const html = `<div id="app"></div><script>globalThis.hubConfig={url:'http://unused.test',workspace:'test'}; const results=${JSON.stringify(results)}; globalThis.fetch=async (_,init) => ({ok:true,json:async () => ({result:results[JSON.parse(init.body).operation] || {}})}); globalThis.mountLavishDiff = () => ({ hide() {}, update() {}, hasUnsavedDraft() { return false; } });</script><script>${lifecycle}</script><script type="module">${app}</script>`;
  await page.route('http://hub.test/**', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.setContent('<iframe sandbox="allow-scripts" src="http://hub.test/hub.html?view=unknown"></iframe>');
  const frame = page.frameLocator('iframe');
  await frame.locator('.review-range-text').waitFor({ timeout: 5000 });
  assert.equal(await frame.locator('.deep-link-notice').textContent(), 'Unknown view "unknown".');
  assert.equal(await frame.getByRole('button', { name: 'Diff', exact: true }).getAttribute('aria-current'), 'page');
});
