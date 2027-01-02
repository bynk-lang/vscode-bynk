// The diagram engine's stylesheet (model-diagrams track §4.5, goal G2).
//
// Every colour is a `var(--vscode-*)` custom property, read live by the
// browser: a theme switch, high contrast included, restyles the diagram with no
// redraw. Nothing is baked into the SVG.

/** The drawing's own rules, static: what an export inlines (`export.ts`). */
export const DIAGRAM_CSS = `
.bynk-diagram { font-size: 12px; overflow: visible; }
.bynk-diagram text { fill: var(--vscode-editor-foreground); }
.bynk-diagram .bynk-name { font-size: 13px; font-weight: 600; }
.bynk-diagram .bynk-stereotype,
.bynk-diagram .bynk-note-text,
.bynk-diagram .bynk-guard,
.bynk-diagram .bynk-frag-op { font-size: 11px; }
.bynk-diagram .bynk-stereotype { fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-frag-op { font-weight: 600; }

.bynk-diagram .bynk-head-box {
  fill: var(--vscode-editor-inactiveSelectionBackground);
  stroke: var(--vscode-panel-border, var(--vscode-editor-foreground));
}
.bynk-diagram .bynk-head--entry .bynk-head-box { stroke: var(--vscode-editor-foreground); stroke-width: 1.5; }
.bynk-diagram .bynk-figure { fill: none; stroke: var(--vscode-editor-foreground); stroke-width: 1.5; }
.bynk-diagram .bynk-lifeline-line { stroke: var(--vscode-panel-border, var(--vscode-editor-foreground)); stroke-dasharray: 4 4; }
.bynk-diagram .bynk-activation {
  fill: var(--vscode-editor-background);
  stroke: var(--vscode-editor-foreground);
}

.bynk-diagram .bynk-msg-line { fill: none; stroke: var(--vscode-editor-foreground); stroke-width: 1.2; }
.bynk-diagram .bynk-msg--reply .bynk-msg-line { stroke-dasharray: 5 4; }
.bynk-diagram .bynk-head-filled { fill: var(--vscode-editor-foreground); }
.bynk-diagram .bynk-head-open { fill: none; stroke: var(--vscode-editor-foreground); stroke-width: 1.2; }
.bynk-diagram .bynk-hit { fill: none; stroke: transparent; stroke-width: 12; }
.bynk-diagram .bynk-found-dot { fill: var(--vscode-editor-foreground); }
.bynk-diagram .bynk-ref-glyph { font-size: 12px; font-weight: 600; fill: var(--vscode-textLink-foreground); }
.bynk-diagram .bynk-ref-hit { fill: transparent; }
.bynk-diagram .bynk-frag--break .bynk-frag-box { stroke-dasharray: 6 3; }

.bynk-diagram .bynk-snode-box {
  fill: var(--vscode-editor-inactiveSelectionBackground);
  stroke: var(--vscode-panel-border, var(--vscode-editor-foreground));
}
.bynk-diagram .bynk-snode--open > .bynk-snode-box { fill: var(--vscode-editor-background); }
.bynk-diagram .bynk-snode--service > .bynk-snode-box,
.bynk-diagram .bynk-snode--agent > .bynk-snode-box,
.bynk-diagram .bynk-snode--capability > .bynk-snode-box,
.bynk-diagram .bynk-snode--provider > .bynk-snode-box { fill: var(--vscode-textCodeBlock-background, var(--vscode-editor-background)); }
.bynk-diagram .bynk-snode--adapter > .bynk-snode-box { stroke-dasharray: 5 3; }
.bynk-diagram .bynk-snode--record > .bynk-snode-box,
.bynk-diagram .bynk-snode--sum > .bynk-snode-box,
.bynk-diagram .bynk-snode--refined > .bynk-snode-box,
.bynk-diagram .bynk-snode--alias > .bynk-snode-box,
.bynk-diagram .bynk-snode--opaque > .bynk-snode-box,
.bynk-diagram .bynk-snode--type > .bynk-snode-box { fill: var(--vscode-textCodeBlock-background, var(--vscode-editor-background)); }
.bynk-diagram .bynk-snode--alias > .bynk-snode-box { stroke-dasharray: 5 3; }
.bynk-diagram .bynk-snode--opaque > .bynk-snode-box { stroke-dasharray: 2 3; }
.bynk-diagram .bynk-marked > .bynk-snode-box { stroke-width: 2.5; }
.bynk-diagram .bynk-boundary-glyph { fill: none; stroke: var(--vscode-descriptionForeground); stroke-width: 1.2; stroke-linecap: round; stroke-linejoin: round; }
.bynk-diagram .bynk-boundary-glyph--locked rect { fill: var(--vscode-editor-background); }
.bynk-diagram .bynk-sedge--has .bynk-sedge-line { stroke: var(--vscode-editor-foreground); }
.bynk-diagram .bynk-snode--platform > .bynk-snode-box { fill: none; stroke-dasharray: 3 3; }
.bynk-diagram .bynk-snode--platform text { fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-snode--event > .bynk-snode-box { stroke: var(--vscode-charts-purple, var(--vscode-editor-foreground)); }
.bynk-diagram .bynk-component-icon { fill: none; stroke: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-detail { font-size: 11px; fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-boundary { fill: none; stroke: var(--vscode-descriptionForeground); stroke-dasharray: 8 4; }
.bynk-diagram .bynk-boundary-label { font-size: 11px; font-style: italic; fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-sedge-line { fill: none; stroke: var(--vscode-editor-foreground); stroke-width: 1.2; }
.bynk-diagram .bynk-sedge--consumes .bynk-sedge-line,
.bynk-diagram .bynk-sedge--wires .bynk-sedge-line { stroke-dasharray: 6 4; }
.bynk-diagram .bynk-sedge--wires .bynk-sedge-line { stroke: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-sedge--emits .bynk-sedge-line,
.bynk-diagram .bynk-sedge--subscribes .bynk-sedge-line { stroke: var(--vscode-charts-purple, var(--vscode-editor-foreground)); stroke-dasharray: 2 3; }
.bynk-diagram .bynk-sedge-label { font-size: 11px; }
.bynk-diagram .bynk-sedge-label-box { fill: var(--vscode-editor-background); opacity: 0.85; }
.bynk-diagram .bynk-muted > .bynk-snode-box { fill: none; stroke: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-muted text { fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-muted .bynk-ref-glyph { fill: var(--vscode-textLink-foreground); }
.bynk-diagram .bynk-compartment-rule { stroke: var(--vscode-panel-border, var(--vscode-descriptionForeground)); stroke-width: 1; }
.bynk-diagram .bynk-item-text { font-size: 11px; }
.bynk-diagram .bynk-item--attribute .bynk-item-text { fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-port-box { fill: var(--vscode-editor-background); stroke: var(--vscode-editor-foreground); stroke-width: 1.2; }
.bynk-diagram .bynk-port-stem, .bynk-diagram .bynk-port-socket { fill: none; stroke: var(--vscode-editor-foreground); stroke-width: 1.2; }
.bynk-diagram .bynk-port-ball { fill: var(--vscode-editor-background); stroke: var(--vscode-editor-foreground); stroke-width: 1.2; }
.bynk-diagram .bynk-port-label { font-size: 11px; }
.bynk-diagram .bynk-sedge--delegates .bynk-sedge-line { stroke: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-sedge--invokes .bynk-sedge-line { stroke-dasharray: 6 4; }
.bynk-diagram .bynk-sedge--assembly .bynk-sedge-line { stroke: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-initial { fill: var(--vscode-editor-foreground); }
.bynk-diagram .bynk-snode--state > .bynk-snode-box { fill: var(--vscode-editor-inactiveSelectionBackground, var(--vscode-editor-background)); }
.bynk-diagram .bynk-snode--computed > .bynk-snode-box { fill: none; stroke-dasharray: 4 3; }
.bynk-diagram .bynk-snode--note > .bynk-snode-box { fill: var(--vscode-editor-background); stroke: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-dimmed { opacity: 0.45; }
.bynk-diagram .bynk-dimmed > .bynk-snode-box { stroke-dasharray: 4 3; }
.bynk-diagram .bynk-flag-known .bynk-sedge-line { stroke: var(--vscode-errorForeground, #f14c4c); stroke-width: 2; }
.bynk-diagram .bynk-flag-possible .bynk-sedge-line { stroke: var(--vscode-editorWarning-foreground, #cca700); stroke-width: 2; stroke-dasharray: 5 3; }
.bynk-diagram .bynk-flag-known .bynk-sedge-label { fill: var(--vscode-errorForeground, #f14c4c); }
.bynk-diagram .bynk-flag-possible .bynk-sedge-label { fill: var(--vscode-editorWarning-foreground, #cca700); }
.bynk-diagram .bynk-diff-added > .bynk-snode-box,
.bynk-diagram .bynk-diff-added .bynk-sedge-line { stroke: var(--vscode-gitDecoration-addedResourceForeground, #81b88b); stroke-width: 3; }
.bynk-diagram .bynk-diff-changed > .bynk-snode-box,
.bynk-diagram .bynk-diff-changed .bynk-sedge-line { stroke: var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d); stroke-width: 3; }
.bynk-diagram .bynk-diff-removed { opacity: 0.6; }
.bynk-diagram .bynk-diff-removed > .bynk-snode-box,
.bynk-diagram .bynk-diff-removed .bynk-sedge-line { stroke: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39); stroke-width: 2; stroke-dasharray: 4 3; }
.bynk-diagram .bynk-diff-added .bynk-msg-line, .bynk-diagram .bynk-diff-added .bynk-note-box { stroke: var(--vscode-gitDecoration-addedResourceForeground, #81b88b); stroke-width: 2.5; }
.bynk-diagram .bynk-diff-added .bynk-label, .bynk-diagram .bynk-guard.bynk-diff-added { fill: var(--vscode-gitDecoration-addedResourceForeground, #81b88b); }
.bynk-diagram .bynk-diff-changed .bynk-msg-line, .bynk-diagram .bynk-diff-changed .bynk-note-box { stroke: var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d); stroke-width: 2.5; }
.bynk-diagram .bynk-diff-changed .bynk-label, .bynk-diagram .bynk-guard.bynk-diff-changed { fill: var(--vscode-gitDecoration-modifiedResourceForeground, #e2c08d); }
.bynk-diagram .bynk-diff-removed .bynk-msg-line, .bynk-diagram .bynk-diff-removed .bynk-note-box { stroke: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39); stroke-width: 2.5; }
.bynk-diagram .bynk-diff-removed .bynk-label, .bynk-diagram .bynk-guard.bynk-diff-removed { fill: var(--vscode-gitDecoration-deletedResourceForeground, #c74e39); }
.bynk-cov-bar { margin: 0.4em 0; font-size: 0.95em; }
.bynk-cov-bar .bynk-cov-count { color: var(--vscode-descriptionForeground); }
.bynk-cov-bar p { margin: 0.2em 0; color: var(--vscode-descriptionForeground); font-size: 0.9em; }
.bynk-cov-bar p.bynk-cov-stale { color: var(--vscode-editorWarning-foreground, #cca700); }
.bynk-cov-uncovered-entry { color: var(--vscode-editorWarning-foreground, #cca700); font-style: italic; }
/* #144: test coverage. Untested is dashed and amber; tested is solid green;
   partly tested is dotted green. The words are on the accessible names. */
.bynk-diagram .bynk-cov-uncovered > .bynk-snode-box,
.bynk-diagram .bynk-cov-uncovered .bynk-sedge-line,
.bynk-diagram .bynk-cov-uncovered .bynk-msg-line { stroke: var(--vscode-editorWarning-foreground, #cca700); stroke-width: 2; stroke-dasharray: 5 3; }
.bynk-diagram .bynk-cov-covered > .bynk-snode-box,
.bynk-diagram .bynk-cov-covered .bynk-sedge-line,
.bynk-diagram .bynk-cov-covered .bynk-msg-line { stroke: var(--vscode-testing-iconPassed, #73c991); stroke-width: 2; }
.bynk-diagram .bynk-cov-partial > .bynk-snode-box,
.bynk-diagram .bynk-cov-partial .bynk-sedge-line,
.bynk-diagram .bynk-cov-partial .bynk-msg-line { stroke: var(--vscode-testing-iconPassed, #73c991); stroke-width: 2; stroke-dasharray: 2 3; }
.bynk-diagram .bynk-cov-uncovered .bynk-label,
.bynk-diagram .bynk-cov-uncovered .bynk-sedge-label,
.bynk-diagram .bynk-guard.bynk-cov-uncovered { fill: var(--vscode-editorWarning-foreground, #cca700); font-style: italic; }
.bynk-diagram .bynk-guard.bynk-cov-covered, .bynk-diagram .bynk-guard.bynk-cov-partial { fill: var(--vscode-testing-iconPassed, #73c991); }
.bynk-diagram .bynk-cycle > .bynk-snode-box,
.bynk-diagram .bynk-cycle .bynk-sedge-line { stroke: var(--vscode-editorWarning-foreground, #cca700); stroke-width: 2; }

.bynk-diagram .bynk-note-box {
  fill: var(--vscode-textCodeBlock-background, var(--vscode-editor-background));
  stroke: var(--vscode-panel-border, var(--vscode-editor-foreground));
}
.bynk-diagram .bynk-note--state .bynk-note-box { stroke: var(--vscode-charts-purple, var(--vscode-editor-foreground)); }
.bynk-diagram .bynk-note--collapsed .bynk-note-box,
.bynk-diagram .bynk-note--empty .bynk-note-box { stroke-dasharray: 3 3; }
.bynk-diagram .bynk-note--collapsed .bynk-note-text,
.bynk-diagram .bynk-note--empty .bynk-note-text { fill: var(--vscode-descriptionForeground); }

.bynk-diagram .bynk-frag-box { fill: none; stroke: var(--vscode-editor-foreground); stroke-opacity: 0.7; }
.bynk-diagram .bynk-frag-sep { stroke: var(--vscode-editor-foreground); stroke-opacity: 0.7; stroke-dasharray: 5 4; }
.bynk-diagram .bynk-frag-tab-box {
  fill: var(--vscode-editor-inactiveSelectionBackground);
  stroke: var(--vscode-editor-foreground);
  stroke-opacity: 0.7;
}
.bynk-diagram .bynk-guard { fill: var(--vscode-descriptionForeground); }

.bynk-diagram .bynk-frag-summary { font-size: 11px; font-style: italic; fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-fold-hit { fill: transparent; }
.bynk-diagram .bynk-fold-glyph { fill: var(--vscode-editor-foreground); }
.bynk-diagram .bynk-frag--folded .bynk-frag-box { stroke-dasharray: 2 3; }

/* #218: the request timing diagram. Failing is red and pending amber, as on the
   sequence overlay; the longest chain is outlined; words are on the accessible
   names, so colour is never the only signal. */
.bynk-diagram .bynk-taxis-rule, .bynk-diagram .bynk-ttick { stroke: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-taxis-title, .bynk-diagram .bynk-ttick-label, .bynk-diagram .bynk-tfooter { font-size: 11px; fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-tfooter { font-style: italic; }
.bynk-diagram .bynk-tgrid-line { stroke: var(--vscode-panel-border, var(--vscode-descriptionForeground)); stroke-opacity: 0.5; stroke-dasharray: 2 4; }
.bynk-diagram .bynk-theading { font-size: 12px; font-weight: 600; }
.bynk-diagram .bynk-theading--fault { fill: var(--vscode-errorForeground, #f14c4c); }
.bynk-diagram .bynk-trow-line { stroke-opacity: 0.5; }
.bynk-diagram .bynk-trow-detail { font-size: 10px; }
.bynk-diagram .bynk-thit { fill: transparent; }
.bynk-diagram .bynk-tbar-box { fill: var(--vscode-charts-blue, var(--vscode-textLink-foreground)); fill-opacity: 0.55; stroke: var(--vscode-charts-blue, var(--vscode-textLink-foreground)); stroke-width: 1; }
.bynk-diagram .bynk-tbar--request .bynk-tbar-box { fill: var(--vscode-editor-inactiveSelectionBackground); fill-opacity: 1; stroke: var(--vscode-editor-foreground); stroke-opacity: 0.7; }
.bynk-diagram .bynk-tbar--call .bynk-tbar-box { fill: var(--vscode-charts-purple, var(--vscode-textLink-foreground)); stroke: var(--vscode-charts-purple, var(--vscode-textLink-foreground)); }
.bynk-diagram .bynk-tbar--agent .bynk-tbar-box { fill: var(--vscode-charts-green, var(--vscode-testing-iconPassed, #388a34)); stroke: var(--vscode-charts-green, var(--vscode-testing-iconPassed, #388a34)); }
.bynk-diagram .bynk-tbar--fault .bynk-tbar-box { fill: var(--vscode-errorForeground, #f14c4c); fill-opacity: 0.75; stroke: var(--vscode-errorForeground, #f14c4c); }
.bynk-diagram .bynk-tbar--pending .bynk-tbar-box { fill: var(--vscode-editorWarning-foreground, #cca700); fill-opacity: 0.6; stroke: var(--vscode-editorWarning-foreground, #cca700); stroke-dasharray: 4 2; }
.bynk-diagram .bynk-tbar--critical .bynk-tbar-box { stroke: var(--vscode-editor-foreground); stroke-width: 2.5; }
.bynk-diagram .bynk-tbar--only .bynk-tbar-box { stroke-dasharray: 3 2; fill-opacity: 0.3; }
.bynk-diagram .bynk-tbar-label { font-size: 11px; }
.bynk-diagram .bynk-tbar-label--inside { fill: var(--vscode-editor-foreground); }
.bynk-diagram .bynk-tdelta { font-size: 11px; font-weight: 600; }
.bynk-diagram .bynk-tdelta--slower { fill: var(--vscode-editorWarning-foreground, #cca700); }
.bynk-diagram .bynk-tdelta--faster { fill: var(--vscode-testing-iconPassed, #73c991); }

body.vscode-high-contrast .bynk-diagram .bynk-head-box,
body.vscode-high-contrast .bynk-diagram .bynk-note-box,
body.vscode-high-contrast .bynk-diagram .bynk-frag-box { stroke: var(--vscode-contrastBorder); }


/* #265: the deployment diagram. A new Worker has a dashed border and a "+" in
   its text, so the action is never colour alone. */
.bynk-diagram .bynk-dnode-box { fill: var(--vscode-editor-background); stroke: var(--vscode-editor-foreground); stroke-width: 1.5; }
.bynk-diagram .bynk-dnode--new > .bynk-dnode-box { stroke-dasharray: 6 3; }
.bynk-diagram .bynk-dcontext-box { fill: var(--vscode-editor-inactiveSelectionBackground); stroke: var(--vscode-panel-border, var(--vscode-editor-foreground)); }
.bynk-diagram .bynk-dchip-box { fill: var(--vscode-textCodeBlock-background, var(--vscode-editor-background)); stroke: var(--vscode-panel-border, var(--vscode-editor-foreground)); }
.bynk-diagram .bynk-dtrigger-box { fill: none; stroke: var(--vscode-charts-purple, var(--vscode-editor-foreground)); }
.bynk-diagram .bynk-dchip--secret > .bynk-dchip-box { stroke-dasharray: 3 2; }
.bynk-diagram .bynk-dchip--other > .bynk-dchip-box { stroke-dasharray: 1 2; }
.bynk-diagram .bynk-dchip--r2 > .bynk-dchip-box { stroke: var(--vscode-charts-orange, var(--vscode-editor-foreground)); stroke-width: 1.5; }
.bynk-diagram .bynk-dchip--d1 > .bynk-dchip-box { stroke: var(--vscode-charts-blue, var(--vscode-editor-foreground)); stroke-width: 1.5; stroke-dasharray: 5 2; }
.bynk-diagram .bynk-dghost--r2 > .bynk-dghost-box { stroke: var(--vscode-charts-orange, var(--vscode-editor-foreground)); }
.bynk-diagram .bynk-dghost--d1 > .bynk-dghost-box { stroke: var(--vscode-charts-blue, var(--vscode-editor-foreground)); }
.bynk-diagram .bynk-dchip--recreate > .bynk-dchip-box { fill: color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 18%, var(--vscode-editor-background)); stroke: var(--vscode-editorWarning-foreground, #cca700); stroke-width: 2; }
.bynk-diagram .bynk-dcontext-text,
.bynk-diagram .bynk-dchip-text { font-size: 11px; }
.bynk-diagram .bynk-dsection { font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; fill: var(--vscode-descriptionForeground); }
.bynk-diagram .bynk-dnote { font-size: 11px; font-style: italic; fill: var(--vscode-editorWarning-foreground, var(--vscode-descriptionForeground)); }
.bynk-diagram .bynk-dbadge-dot { fill: var(--vscode-badge-background); }
.bynk-diagram .bynk-dbadge-text { font-size: 11px; font-weight: 600; fill: var(--vscode-badge-foreground); }
.bynk-diagram .bynk-dedge-line { fill: none; stroke: var(--vscode-editor-foreground); stroke-width: 1.2; }
.bynk-diagram .bynk-dedge--queue .bynk-dedge-line { stroke-dasharray: 6 4; }
.bynk-diagram .bynk-dedge-label-bg { fill: var(--vscode-editor-background); }
/* #266: drift is a tint on the Worker's box plus its glyph and words; the plan's
   action is the border (dashed = new). A refusal outlines the Worker in the error
   colour and says "refused". Orphans are faded dashed ghosts with no edge. */
.bynk-diagram .bynk-ddrift--in-sync > .bynk-dnode-box { fill: color-mix(in srgb, var(--vscode-testing-iconPassed, #73c991) 12%, var(--vscode-editor-background)); }
.bynk-diagram .bynk-ddrift--compatible > .bynk-dnode-box,
.bynk-diagram .bynk-ddrift--added > .bynk-dnode-box { fill: color-mix(in srgb, var(--vscode-editorInfo-foreground, #3794ff) 14%, var(--vscode-editor-background)); }
.bynk-diagram .bynk-ddrift--changed > .bynk-dnode-box,
.bynk-diagram .bynk-ddrift--removed > .bynk-dnode-box { fill: color-mix(in srgb, var(--vscode-editorWarning-foreground, #cca700) 16%, var(--vscode-editor-background)); }
.bynk-diagram .bynk-ddrift--breaking > .bynk-dnode-box { fill: color-mix(in srgb, var(--vscode-editorError-foreground, #f14c4c) 16%, var(--vscode-editor-background)); }
.bynk-diagram .bynk-ddrift--not-deployed > .bynk-dnode-box,
.bynk-diagram .bynk-ddrift--unknown > .bynk-dnode-box { fill: var(--vscode-editor-inactiveSelectionBackground); }
.bynk-diagram .bynk-dnode--refused > .bynk-dnode-box { stroke: var(--vscode-editorError-foreground, #f14c4c); stroke-width: 3; }
.bynk-diagram .bynk-dsize-text--near { fill: var(--vscode-editorWarning-foreground, #cca700); font-weight: 600; }
.bynk-diagram .bynk-dsize-text--over { fill: var(--vscode-editorError-foreground, #f14c4c); font-weight: 600; }
.bynk-diagram .bynk-dversions-text { font-style: italic; }
.bynk-diagram .bynk-drefused-text { fill: var(--vscode-editorError-foreground, #f14c4c); font-weight: 600; }
.bynk-diagram .bynk-dnode--skeleton > .bynk-dnode-box { stroke-dasharray: 2 3; }
.bynk-diagram .bynk-dghost { opacity: 0.6; }
.bynk-diagram .bynk-dghost-box { fill: none; stroke: var(--vscode-editor-foreground); stroke-dasharray: 6 3; }
body.vscode-high-contrast .bynk-diagram .bynk-ddrift--in-sync > .bynk-dnode-box,
body.vscode-high-contrast .bynk-diagram .bynk-ddrift--compatible > .bynk-dnode-box,
body.vscode-high-contrast .bynk-diagram .bynk-ddrift--added > .bynk-dnode-box,
body.vscode-high-contrast .bynk-diagram .bynk-ddrift--changed > .bynk-dnode-box,
body.vscode-high-contrast .bynk-diagram .bynk-ddrift--removed > .bynk-dnode-box,
body.vscode-high-contrast .bynk-diagram .bynk-ddrift--breaking > .bynk-dnode-box { fill: var(--vscode-editor-background); }

`;

/** The drawing's interactive rules: pointer, hover, focus and the cursor's
 *  current element. Not exported: they mean nothing in a static file. */
const INTERACTIVE_CSS = `
.bynk-diagram .bynk-fold:hover .bynk-fold-glyph { fill: var(--vscode-focusBorder); }
.bynk-diagram .bynk-fold { cursor: pointer; }
.bynk-diagram [data-bynk-focusable] { cursor: pointer; outline: none; }
.bynk-diagram [data-bynk-focusable]:hover > .bynk-snode-box,
.bynk-diagram [data-bynk-focusable]:hover .bynk-sedge-line,
.bynk-diagram [data-bynk-focusable]:hover .bynk-msg-line,
.bynk-diagram [data-bynk-focusable]:hover .bynk-head-box,
.bynk-diagram [data-bynk-focusable]:hover .bynk-note-box,
.bynk-diagram [data-bynk-focusable]:hover .bynk-frag-tab-box,
.bynk-diagram [data-bynk-focusable]:hover > .bynk-port-box { stroke: var(--vscode-focusBorder); }
.bynk-diagram [data-bynk-focusable]:hover > text,
.bynk-diagram text[data-bynk-focusable]:hover { fill: var(--vscode-textLink-foreground); }
.bynk-diagram [data-bynk-focusable]:hover > .bynk-dcontext-box,
.bynk-diagram [data-bynk-focusable]:hover > .bynk-dchip-box,
.bynk-diagram [data-bynk-focusable]:hover > .bynk-dtrigger-box,
.bynk-diagram [data-bynk-focusable]:focus-visible > .bynk-dcontext-box,
.bynk-diagram [data-bynk-focusable]:focus-visible > .bynk-dchip-box,
.bynk-diagram [data-bynk-focusable]:focus-visible > .bynk-dtrigger-box { stroke: var(--vscode-focusBorder); stroke-width: 2; }
.bynk-diagram [data-bynk-focusable]:focus-visible > .bynk-snode-box,
.bynk-diagram [data-bynk-focusable]:focus-visible .bynk-sedge-line,
.bynk-diagram [data-bynk-focusable]:focus-visible .bynk-msg-line,
.bynk-diagram [data-bynk-focusable]:focus-visible .bynk-head-box,
.bynk-diagram [data-bynk-focusable]:focus-visible .bynk-note-box,
.bynk-diagram [data-bynk-focusable]:focus-visible .bynk-frag-tab-box,
.bynk-diagram [data-bynk-focusable]:focus-visible > .bynk-port-box { stroke: var(--vscode-focusBorder); stroke-width: 2; }
.bynk-diagram [data-bynk-focusable]:focus-visible > text,
.bynk-diagram text[data-bynk-focusable]:focus-visible { fill: var(--vscode-textLink-activeForeground, var(--vscode-focusBorder)); text-decoration: underline; }

.bynk-diagram [data-bynk-focusable]:hover .bynk-tbar-box,
.bynk-diagram [data-bynk-focusable]:focus-visible .bynk-tbar-box { stroke: var(--vscode-focusBorder); stroke-width: 2.5; }
.bynk-diagram .bynk-trace-miss { opacity: 0.3; }
.bynk-diagram .bynk-trace-hit .bynk-msg-line { stroke: var(--vscode-charts-green, var(--vscode-testing-iconPassed, #388a34)); stroke-width: 2.5; }
.bynk-diagram .bynk-trace-pending .bynk-msg-line { stroke: var(--vscode-editorWarning-foreground, #cca700); stroke-width: 2.5; stroke-dasharray: 5 3; }
.bynk-diagram .bynk-trace-fault .bynk-msg-line { stroke: var(--vscode-errorForeground, #f14c4c); stroke-width: 2.5; }
.bynk-diagram .bynk-trace-fault .bynk-label { fill: var(--vscode-errorForeground, #f14c4c); }
.bynk-diagram .bynk-trace-ms { fill: var(--vscode-descriptionForeground); font-size: 0.9em; }
.bynk-diagram .bynk-current .bynk-msg-line,
.bynk-diagram .bynk-current .bynk-note-box,
.bynk-diagram .bynk-current.bynk-frag-tab .bynk-frag-tab-box,
.bynk-diagram .bynk-current .bynk-head-box,
.bynk-diagram .bynk-current.bynk-snode > .bynk-snode-box,
.bynk-diagram .bynk-current.bynk-sedge .bynk-sedge-line { stroke: var(--vscode-editorCursor-foreground, var(--vscode-focusBorder)); stroke-width: 2.5; }
.bynk-diagram .bynk-current.bynk-snode--state > .bynk-snode-box { fill: var(--vscode-editor-selectionBackground, var(--vscode-list-activeSelectionBackground)); }
.bynk-diagram .bynk-current > text,
.bynk-diagram text.bynk-current { font-weight: 600; }
`;

/** The page around the drawing: viewport, sticky heads, minimap, toolbar. */
const PAGE_CSS = `
#root .bynk-viewport svg { max-width: none; display: block; }
.bynk-trace-bar label { display: inline-flex; align-items: center; gap: 4px; }
.bynk-trace-bar select { max-width: 32em; }
.bynk-trace-panel { margin-top: 10px; font-size: 0.9em; }
.bynk-trace-panel p { margin: 4px 0; }
.bynk-trace-fail { color: var(--vscode-errorForeground, #f14c4c); }
.bynk-trace-fault-box { margin: 4px 0 8px; padding: 4px 8px; border-left: 3px solid var(--vscode-errorForeground, #f14c4c); }
.bynk-trace-frame { font-family: var(--vscode-editor-font-family, monospace); white-space: pre-wrap; }
.bynk-trace-frame--link { cursor: pointer; color: var(--vscode-textLink-foreground); }
table.bynk-trace-steps { border-collapse: collapse; }
.bynk-trace-steps th, .bynk-trace-steps td { text-align: left; padding: 2px 10px 2px 0; vertical-align: top; }
.bynk-trace-step[tabindex] { cursor: pointer; }
.bynk-trace-step--off { opacity: 0.7; }
.bynk-trace-fault { color: var(--vscode-errorForeground, #f14c4c); }
.bynk-trace-pending { color: var(--vscode-editorWarning-foreground, #cca700); }
.bynk-trace-note { color: var(--vscode-descriptionForeground); }
.bynk-trace-slower { color: var(--vscode-editorWarning-foreground, #cca700); }
.bynk-timing-legend { margin-top: 10px; font-size: 0.9em; }
.bynk-timing-legend p { margin: 4px 0; }
.bynk-timing-note { color: var(--vscode-descriptionForeground); }
.bynk-timing-bar label { display: inline-flex; align-items: center; gap: 4px; }
.bynk-timing-bar select { max-width: 32em; }
.bynk-key { margin-right: 10px; }
.bynk-key-fault { color: var(--vscode-errorForeground, #f14c4c); }
.bynk-key-pending { color: var(--vscode-editorWarning-foreground, #cca700); }
.bynk-key-critical { font-weight: 700; }
.bynk-viewport { position: relative; overflow: auto; height: 70vh; outline: none; cursor: default; }
.bynk-viewport.bynk-viewport--inline { height: auto; }
.bynk-viewport.bynk-panning { cursor: grabbing; user-select: none; }
.bynk-sticky-head {
  position: sticky; top: 0; z-index: 1;
  background: var(--vscode-editor-background);
  border-bottom: 1px solid var(--vscode-panel-border, transparent);
}
.bynk-minimap {
  position: fixed; right: 16px; bottom: 16px; z-index: 2; width: 120px; overflow: hidden;
  max-height: 60vh; cursor: pointer; opacity: 0.85;
  background: var(--vscode-editorWidget-background, var(--vscode-editor-background));
  border: 1px solid var(--vscode-widget-border, var(--vscode-panel-border, transparent));
}
.bynk-minimap svg { display: block; pointer-events: none; }
.bynk-minimap-view {
  position: absolute; pointer-events: none;
  background: var(--vscode-scrollbarSlider-background, rgba(121, 121, 121, 0.4));
  border: 1px solid var(--vscode-focusBorder);
}

.bynk-diagram-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 6px; font-size: 0.85em; }
.bynk-diagram-actions .bynk-sep { width: 1px; align-self: stretch; background: var(--vscode-panel-border, transparent); margin: 0 2px; }
.bynk-diagram-actions .bynk-zoom-label { min-width: 3.5em; text-align: center; color: var(--vscode-descriptionForeground); }
.bynk-diagram-actions button {
  background: var(--vscode-button-secondaryBackground);
  color: var(--vscode-button-secondaryForeground);
  border: none; border-radius: 2px; padding: 2px 8px; cursor: pointer;
}
.bynk-diagram-actions button:hover { background: var(--vscode-button-secondaryHoverBackground); }
.bynk-diagram-actions select, .bynk-diagram-actions details, .bynk-diagram-actions label { font-size: inherit; }
.bynk-diagram-actions summary { cursor: pointer; }
.bynk-diagram-actions .bynk-focus-row { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.bynk-diagram-actions button[aria-pressed="true"] { background: var(--vscode-button-background); color: var(--vscode-button-foreground); }
`;

/** Add the stylesheet to `doc` once. */
export function ensureDiagramStyles(doc: Document): void {
  if (doc.getElementById("bynk-diagram-style")) return;
  const style = doc.createElement("style");
  style.id = "bynk-diagram-style";
  style.textContent = DIAGRAM_CSS + INTERACTIVE_CSS + PAGE_CSS;
  doc.head.appendChild(style);
}
