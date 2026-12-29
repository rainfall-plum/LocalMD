# Block dragging: continuous handles, insertion targets and rich-source fidelity

Baseline: deployed GitHub main `d7dc23c91f35caca0300b16dd84dc1a0a60ccd08`.
Reported behavior: a user cannot naturally move the mouse from a block to its drag
handle, and many drops in real documents are refused.

## Reproduction and causes

- WYS and IR in real Chromium: block x=130.5, handle x=106.5 with width=22;
  moving through the 2px intervening gap hides the handle. A direct automation
  jump to the handle center previously passed, so it did not cover human mouse paths.
- Dropping into the middle of a 10.39px paragraph gap produces no change.
- A document containing Alpha, Bravo, a GFM table, Charlie: moving Alpha down
  fails in WYS/IR despite the table being unaffected; SV succeeds. The rich
  projection previously rejected all moves whenever table/compound-fold
  formatting provenance existed.

## Implementation

- Continuous virtual gutter for the active block; re-hit-test after scrolling
  and resizing, support narrow viewports without obscuring text. Resolve
  inter-block whitespace to the nearest insertion boundary on the editing
  surface only, preserving the final authoritative drop index proof.
- Keep the existing single block transaction and native history step. For
  proven moves with rich formatting, construct and verify a new table/fold
  provenance layout from the candidate and compare the complete restored
  Markdown to the exact planned text. Reassociate layout with native history
  identity, not a guessed block number. A move whose source cannot be verified
  remains safely refused. Other commands retain their previous protection.
- Do not loosen editing authority, protected-block rules, heading target proof,
  source revision or document generation checks.

## Initial verification

Two independent agents reproduced the old behavior, used separate builds and
actual Chromium input. Geometry: WYS/IR at 320, 430 and 1230px, real stepped
pointer movement (including long paragraphs), gap/first/last insertion,
scrolling, multi-selection and lease loss. Rich moves: 14 cases across WYS/IR/SV,
including unrelated paragraphs, moving tables with different source spacing,
mixed table/fold/code/image and exact undo/redo, and two intentionally refused
ambiguous duplicate-table cases. New browser scripts are part of test:block-editor.

Post-deployment Windows-specific regression follows the initial validated release.
