export const palette = {
  bg: '#262120', surface: '#1e1a18', recessed: '#171412', raised: '#312b28', overlay: '#3c3530',
  border: '#463c36', 'border-strong': '#7a6b5f', fg: '#ebe1cd', muted: '#afa18d',
  red: '#f2707f', orange: '#f3a762', yellow: '#ecc977', green: '#b8c47a', cyan: '#8ec9cc', purple: '#b3afe0', pink: '#d9a5bf',
  'diff-add': '#a8dcc0', 'diff-del': '#f28270', 'on-accent': '#1e1a18',
};

export const themeCss = `:root { ${Object.entries(palette).map(([name, value]) => `--ob-${name}: ${value};`).join(' ')} --ob-hover: color-mix(in srgb, var(--ob-fg) 7%, transparent); --ob-radius-sm: 5px; --ob-radius-md: 8px; }
[data-theme="orangebox"] { color-scheme: dark; scrollbar-color: var(--ob-border) transparent; --color-base-100: var(--ob-bg); --color-base-200: var(--ob-surface); --color-base-300: var(--ob-recessed); --color-base-content: var(--ob-fg); --color-primary: var(--ob-orange); --color-primary-content: var(--ob-on-accent); --color-secondary: var(--ob-purple); --color-secondary-content: var(--ob-on-accent); --color-accent: var(--ob-pink); --color-accent-content: var(--ob-on-accent); --color-neutral: var(--ob-overlay); --color-neutral-content: var(--ob-fg); --color-info: var(--ob-cyan); --color-info-content: var(--ob-on-accent); --color-success: var(--ob-green); --color-success-content: var(--ob-on-accent); --color-warning: var(--ob-yellow); --color-warning-content: var(--ob-on-accent); --color-error: var(--ob-red); --color-error-content: var(--ob-on-accent); --radius-box: var(--ob-radius-md); --radius-field: var(--ob-radius-sm); --radius-selector: var(--ob-radius-sm); }
[data-theme="orangebox"] ::selection { background: color-mix(in srgb, var(--ob-orange) 30%, var(--ob-bg)); color: var(--ob-fg); }`;

export const diffThemeCss = `:host {
  --diffs-addition-color-override: ${palette['diff-add']};
  --diffs-deletion-color-override: ${palette['diff-del']};
  --diffs-modified-color-override: ${palette.orange};
  --diffs-bg-addition-override: #233129;
  --diffs-bg-deletion-override: #392320;
  --diffs-bg-addition-emphasis-override: #284030;
  --diffs-bg-deletion-emphasis-override: #542c27;
  --diffs-bg-addition-number-override: #27382e;
  --diffs-bg-deletion-number-override: #422623;
  --diffs-bg-context-override: ${palette.bg};
  --diffs-bg-context-gutter-override: ${palette.bg};
  --diffs-bg-separator-override: color-mix(in srgb, ${palette.raised} 72%, ${palette.bg});
  --diffs-bg-buffer-override: color-mix(in srgb, ${palette.surface} 85%, ${palette.bg});
  --diffs-bg-hover-override: color-mix(in srgb, ${palette.raised} 55%, ${palette.bg});
  --diffs-bg-selection-override: color-mix(in srgb, ${palette.orange} 22%, ${palette.bg});
  --diffs-bg-selection-number-override: color-mix(in srgb, ${palette.orange} 22%, ${palette.bg});
  --diffs-bg-search-match-override: color-mix(in srgb, ${palette.yellow} 30%, ${palette.bg});
  --diffs-bg-search-match-current-override: ${palette.orange};
  --diffs-fg-search-match-current-override: ${palette['on-accent']};
  --diffs-fg-number-override: #9c8f7d;
  --diffs-fg-number-addition-override: ${palette.muted};
  --diffs-fg-number-deletion-override: ${palette.muted};
}`;

export const syntaxTheme = {
  name: 'orangebox', type: 'dark', colors: { 'editor.background': palette.bg, 'editor.foreground': palette.fg },
  tokenColors: [
    { scope: ['keyword', 'storage'], settings: { foreground: palette.orange } },
    { scope: ['entity.name.function', 'support.function', 'variable.function'], settings: { foreground: palette.yellow } },
    { scope: ['string'], settings: { foreground: palette.green } },
    { scope: ['constant.numeric'], settings: { foreground: palette.pink } },
    { scope: ['constant.language', 'support.constant'], settings: { foreground: palette.purple } },
    { scope: ['entity.name.type', 'entity.name.class', 'support.type', 'support.class', 'storage.type.class', 'storage.type.interface'], settings: { foreground: palette.cyan } },
    { scope: ['entity.name.tag', 'support.type.property-name'], settings: { foreground: palette.cyan } },
    { scope: ['entity.other.attribute-name'], settings: { foreground: palette.pink } },
    { scope: ['comment'], settings: { foreground: palette.muted, fontStyle: 'italic' } },
    { scope: ['punctuation', 'keyword.operator'], settings: { foreground: '#c9bea9' } },
    { scope: ['variable'], settings: { foreground: palette.fg } },
  ],
};
