// board-style.ts — the one stylesheet of `odin board`'s HTML page, as approved in the
// "Action Inbox" mockup: `--odin-*` variables over the T3 theme's own (`--foreground`,
// `--card`, ...) with plain fallbacks, `color-scheme: light dark` with light values,
// the Brief's rail, hairline expandable rows, technical drawers, the progress bar, a
// collapsed Finished group and a phone layout under 520px. No value of the board is
// ever placed in it.

export const BOARD_CSS = `
  :root {
    color-scheme: light dark;
    --odin-fg: var(--foreground, #ededef);
    --odin-fg-muted: var(--muted-foreground, #8a8f98);
    --odin-fg-subtle: color-mix(in srgb, var(--odin-fg-muted) 72%, transparent);
    --odin-surface: var(--card, rgba(255, 255, 255, 0.03));
    --odin-surface-hover: var(--secondary, rgba(255, 255, 255, 0.045));
    --odin-border: var(--border, rgba(255, 255, 255, 0.09));
    --odin-border-subtle: color-mix(in srgb, var(--odin-border) 58%, transparent);
    --odin-sans: var(--font-sans, -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", system-ui, sans-serif);
    --odin-mono: var(--font-mono, ui-monospace, "SFMono-Regular", "JetBrains Mono", Menlo, Consolas, monospace);
    --odin-done: var(--success, #46a758);
    --odin-review: var(--info, #5e6ad2);
    --odin-doing: var(--warning, #e5a00d);
    --odin-blocked: var(--destructive, #e5484d);
    --odin-todo: var(--odin-fg-muted);
  }
  @media (prefers-color-scheme: light) {
    :root {
      --odin-fg: var(--foreground, #17171a);
      --odin-fg-muted: var(--muted-foreground, #646873);
      --odin-surface: var(--card, rgba(15, 23, 42, 0.025));
      --odin-surface-hover: var(--secondary, rgba(15, 23, 42, 0.045));
      --odin-border: var(--border, rgba(15, 23, 42, 0.1));
    }
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    color: var(--odin-fg); font-family: var(--odin-sans);
    font-size: 13.5px; line-height: 1.5; -webkit-font-smoothing: antialiased;
  }
  a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
  .board { width: 100%; display: flex; flex-direction: column; gap: 22px; }

  /* Header + the three-sentence Brief */
  .top {
    display: flex; flex-direction: column; gap: 12px;
    padding-bottom: 14px; border-bottom: 1px solid var(--odin-border);
  }
  .head {
    display: flex; align-items: baseline; justify-content: space-between;
    gap: 12px; flex-wrap: wrap;
  }
  .head h1 { margin: 0; font-size: 17px; font-weight: 600; letter-spacing: -0.02em; }
  .head-hint { font-size: 12px; color: var(--odin-fg-subtle); }
  .brief {
    margin: 0; padding: 2px 0 2px 12px;
    border-left: 2px solid var(--odin-doing);
    font-size: 14px; line-height: 1.55; color: var(--odin-fg);
  }
  .brief.is-calm { border-left-color: var(--odin-border); }
  .brief.is-done { border-left-color: var(--odin-done); }
  .brief strong { font-weight: 600; }

  /* Sections */
  .section { display: flex; flex-direction: column; }
  .section-head {
    display: flex; align-items: baseline; justify-content: space-between;
    gap: 10px; padding-bottom: 8px; border-bottom: 1px solid var(--odin-border);
  }
  .section-title {
    font-size: 11px; font-weight: 600; letter-spacing: 0.05em;
    text-transform: uppercase; color: var(--odin-fg-muted);
  }
  .section-title.is-action { color: var(--odin-doing); }
  .section-title.is-err { color: var(--odin-blocked); }
  .section-meta { font-size: 12px; color: var(--odin-fg-muted); font-variant-numeric: tabular-nums; }

  .needs-rail { border-left: 2px solid var(--odin-doing); }
  .headsup-rail { border-left: 2px solid var(--odin-blocked); }
  .calm-line {
    margin: 0; padding: 11px 6px; font-size: 13.5px; color: var(--odin-fg-muted);
    border-bottom: 1px solid var(--odin-border);
  }

  /* Expandable rows */
  details.item { border-bottom: 1px solid var(--odin-border-subtle); }
  details.item:last-child { border-bottom-color: var(--odin-border); }
  details.item > summary {
    list-style: none; cursor: pointer; display: flex; align-items: center;
    justify-content: space-between; gap: 12px; padding: 9px 6px; min-height: 38px;
  }
  .needs-rail details.item > summary,
  .headsup-rail details.item > summary { padding-left: 12px; }
  details.item > summary::-webkit-details-marker { display: none; }
  details.item > summary:hover { background: var(--odin-surface-hover); }
  .item-left { display: flex; align-items: flex-start; gap: 10px; min-width: 0; flex: 1 1 auto; }
  .item-right {
    display: flex; align-items: center; gap: 8px; flex-shrink: 0;
    font-size: 12px; color: var(--odin-fg-muted); white-space: nowrap;
  }
  .ring { width: 14px; height: 14px; margin-top: 3px; flex-shrink: 0; display: block; }
  .dot { width: 7px; height: 7px; border-radius: 50%; margin-top: 7px; flex-shrink: 0; display: block; }
  .chev { width: 10px; height: 10px; color: var(--odin-fg-subtle); transition: transform 120ms ease; flex-shrink: 0; }
  details[open] > summary .chev { transform: rotate(90deg); }
  .sentence { color: var(--odin-fg); min-width: 0; }
  .sentence strong { font-weight: 550; }
  .sub { color: var(--odin-fg-muted); }
  .mono { font-family: var(--odin-mono); font-size: 11.5px; font-variant-numeric: tabular-nums; }
  .warn { color: var(--odin-doing); }
  .err { color: var(--odin-blocked); }
  .review { color: var(--odin-review); }
  .ok { color: var(--odin-done); }

  /* Technical drawers */
  .drawer {
    margin: 0; padding: 8px 10px 10px 30px; background: var(--odin-surface);
    border-top: 1px solid var(--odin-border-subtle);
    display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; font-size: 12px;
  }
  .needs-rail .drawer, .headsup-rail .drawer { padding-left: 36px; }
  .drawer dt { color: var(--odin-fg-muted); font-family: var(--odin-mono); font-size: 11px; }
  .drawer dd { margin: 0; color: var(--odin-fg); min-width: 0; overflow-wrap: anywhere; }
  .drawer dd.warn { color: var(--odin-doing); }
  .drawer dd.err { color: var(--odin-blocked); }
  .agent-drawer {
    padding: 8px 10px 10px 24px; background: var(--odin-surface);
    border-top: 1px solid var(--odin-border-subtle);
    display: flex; flex-direction: column; gap: 8px;
  }
  .agent-drawer .drawer { padding: 0; background: transparent; border-top: none; }
  .commits {
    margin: 0; padding: 6px 0 0 0; list-style: none;
    border-top: 1px solid var(--odin-border-subtle);
    display: flex; flex-direction: column; gap: 3px;
  }
  .commits li { display: flex; align-items: baseline; gap: 8px; font-size: 12px; min-width: 0; }
  .c-sha { font-family: var(--odin-mono); font-size: 11px; color: var(--odin-fg-muted); flex-shrink: 0; }
  .c-msg { color: var(--odin-fg); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1 1 auto; }

  /* Progress & the Left sub-bar */
  .progress-wrap {
    padding: 12px 0 10px 0; display: flex; flex-direction: column; gap: 8px;
    border-bottom: 1px solid var(--odin-border-subtle);
  }
  .progress-copy {
    display: flex; align-items: baseline; justify-content: space-between;
    gap: 10px; flex-wrap: wrap; font-size: 13px;
  }
  .progress-copy strong { font-weight: 600; }
  .bar {
    width: 100%; height: 4px; border-radius: 99px; background: var(--odin-border);
    display: flex; overflow: hidden; gap: 1px;
  }
  .bar span { display: block; height: 100%; }
  .sub-bar {
    display: flex; align-items: baseline; justify-content: space-between;
    gap: 10px; flex-wrap: wrap; padding: 8px 6px 6px 6px;
    font-size: 11.5px; color: var(--odin-fg-muted);
    border-bottom: 1px solid var(--odin-border-subtle);
  }
  .sub-bar-label { font-weight: 600; color: var(--odin-fg-muted); }

  /* The collapsed Finished group */
  details.done-group { border-bottom: 1px solid var(--odin-border); }
  details.done-group > summary {
    list-style: none; cursor: pointer; display: flex; align-items: center;
    justify-content: space-between; gap: 8px; padding: 9px 6px;
    font-size: 12.5px; color: var(--odin-fg-muted); user-select: none;
  }
  details.done-group > summary::-webkit-details-marker { display: none; }
  details.done-group > summary:hover { background: var(--odin-surface-hover); }
  .group-left { display: flex; align-items: center; gap: 8px; }
  details.done-group details.item > summary { padding-left: 22px; }
  details.done-group details.item:last-child { border-bottom: none; }
  details.done-group .sentence { color: var(--odin-fg-muted); }

  .foot {
    display: flex; align-items: center; justify-content: space-between;
    gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--odin-fg-subtle);
  }
  @media (max-width: 520px) {
    details.item > summary { flex-wrap: wrap; align-items: flex-start; }
    .item-right { width: 100%; padding-left: 24px; white-space: normal; }
    .drawer, .needs-rail .drawer, .headsup-rail .drawer, .agent-drawer { padding-left: 14px; }
  }
`;
