import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import MarkdownIt from 'markdown-it';
import shiki from '@shikijs/markdown-it';
import { composeHubHtml } from '../src/hub-html.mjs';
import { accessibleCodeBlocks } from '../src/markdown-accessibility.mjs';
import { hubDashboard } from '../vendor/lavish/src/hub-dashboard.js';
import { palette, syntaxTheme, themeCss } from '../src/orangebox.mjs';

test('published HTML defaults to Orangebox without overriding authored styles or themes', async t => {
  const browser = await chromium.launch({ executablePath: process.env.LAVISH_HUB_CHROMIUM || chromium.executablePath(), headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage();
  async function check(input) {
    await page.setContent(composeHubHtml(input, 'http://example.test/file.html', '<nav>Navigation</nav>'));
    return page.evaluate(() => ({ theme: document.documentElement.dataset.theme, background: getComputedStyle(document.body).backgroundColor, color: getComputedStyle(document.body).color }));
  }
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme });
    assert.deepEqual(await check('<html><head></head><body>Plain</body></html>'), { theme: 'orangebox', background: 'rgb(38, 33, 32)', color: 'rgb(235, 225, 205)' });
  }
  assert.deepEqual(await check('<html><head><style>body { background: white; color: black }</style></head><body>Authored</body></html>'), { theme: 'orangebox', background: 'rgb(255, 255, 255)', color: 'rgb(0, 0, 0)' });
  assert.deepEqual(await check('<html data-theme="custom"><head><style>body { background: pink; color: black }</style></head><body>Custom</body></html>'), { theme: 'custom', background: 'rgb(255, 192, 203)', color: 'rgb(0, 0, 0)' });
  assert.equal((await check('<p>Fragment</p>')).theme, 'orangebox');
});

test('Markdown uses the shared Shiki theme and palette tokens', async () => {
  const md = new MarkdownIt({ html: true, linkify: true });
  md.use(await shiki({ theme: syntaxTheme, fallbackLanguage: 'text' })).use(accessibleCodeBlocks);
  const result = md.render('```js\nconst ok = true, n = 42; // hello\n```');
  assert.match(result, /#F3A762/i);
  assert.match(result, /#B3AFE0/i);
  assert.match(result, /#D9A5BF/i);
  assert.match(result, /#AFA18D/i);
  assert.match(result, /font-style:italic/i);
  assert.match(themeCss, /--ob-recessed: #171412/);
  assert.match(themeCss, /--color-base-300: var\(--ob-recessed\)/);
  assert.match(themeCss, /--color-secondary: var\(--ob-purple\)/);
  assert.match(themeCss, /--color-neutral: var\(--ob-overlay\)/);
  assert.equal(palette.border, '#463c36');
});

test('vendored /hubs dashboard tokens stay in sync with Orangebox palette', () => {
  const matches = [...hubDashboard.matchAll(/--ob-([a-z-]+):\s*(#[0-9a-f]{6})/gi)];
  assert.ok(matches.length > 0, 'expected --ob-* tokens in hubDashboard');
  for (const [, name, value] of matches) {
    assert.equal(value.toLowerCase(), palette[name]?.toLowerCase(), `hub-dashboard --ob-${name} drifted from palette`);
  }
});
