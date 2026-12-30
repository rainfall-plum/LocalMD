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

## Post-deployment test and second repair

First release: `2dbda6e960b923c8839c6eae0a4de1adf288847e`, deployed to Windows
with 44 verified build files. Windows Chrome 159 verified 24 geometry scenarios
and 14 structural move scenarios, plus rich multi-step edits/undo/redo.

New findings from the additional Windows scenarios:
- Narrow, wrapped toolbars could be covered by a scrolled long-block grip.
  Fix: use the actual visible editor/rows rectangle instead of a fixed y
  coordinate, and hide an insertion marker outside its viewport.
- Fully proved standalone folds were unnecessarily treated as barriers to
  all moves. Distinguish whole movable folds from the existing broader
  protected flag; leave delete, conversion, duplicate, managed TOC, preamble,
  unknown/ambiguous anchors and other protected content untouched.
- A reconstructed table after undo/redo could lose its direct DOM witness
  as a drop target. Reuse the table restoration proof and require full
  document byte equality before recognizing that target.
- Release gate counts the new test entrypoints explicitly, preserving the
  original sequence and checksums.

Actual candidate Chromium results: 6 geometry viewport/mode combinations, and
12 fold cases including source-exact movement, history-reconstructed table
target, nested fold, opened/closed fold, SV and deliberate anchor refusal.

## Follow-up: recovery, title numbering and sibling list items

The 052e0d5 build reproduced a rejected heading drag followed by a rejected
ordinary paragraph drag in both rich modes when the source included extra ATX
spacing, optional closing hashes or an unrelated irregular blank-line gap.
The failed drag itself did not universally lock later gestures: an intentional
same-title anchor refusal was followed by a successful ordinary move.

- Reclaim cancelled/stale native drag state on the next trusted mouse gesture;
  finish every drop in a finally block. Enlarge only the editing-surface
  virtual gutter and endpoint tolerances. Sampling has to prove the current
  element even when a native input flush invalidates the old hover.
- Preserve untouched formatting through the existing exact, bounded
  source-alias/native-history mechanism. Both projected endpoints must have
  the same complete AST, equivalent ATX marker spelling and whitespace-only
  inter-root differences. The conversion preference still controls this
  exception. Unsupported projections, managed content and permissions remain
  guarded. The ordinary scoped blank-gap normalization still works.
- An ordinary numbered ATX heading series (same parent and level, consecutive
  from 1 with identical punctuation) now renumbers affected siblings on
  a successful move. Retain authored IDs; assign the old natural ID as an
  explicit stable anchor if it did not have an ID. Refuse reordering if a
  known anchor would silently retarget or a referenced alias would disappear.
  An ambiguous series, arbitrary title, date, other numeric prefix, or
  heading under a different parent is not inferred to be automatic numbering.
- Rich editors expose a sibling-list-item drag handle on the item itself.
  The one-transaction planner moves a whole source subtree within its own
  parent list, retains checkbox state and nested content, updates numerical
  prefixes and transfers the authored nested ordered-list style annotation
  to the new first item. A normal root-block handle/toolbar still moves the
  entire list. Unknown source mappings, cross-parent drops, embedded headings
  that could retarget outline links, unproved fence/HTML spans and ambiguous
  projection remain guarded rather than applying a partial edit. The split
  source editor's root-block operations remain available; it has no rich
  item handle.
- Tests: in pinned Chromium, the old 6 viewport/mode geometry combinations
  and 18 new cases (4 recovery, 4 list and 1 numbering case per rich mode)
  passed, including real stepped pointer moves, exact source preservation and
  native undo/redo. Existing blank-gap (7), fold (12) and rich-structure (14)
  browser cases passed, including deliberate refusals. The focused planner
  suites passed 59 tests. Native Windows and integrated host verification
  are the release owner's next independent step.

Further browser checks confirmed that a duplicate-text numbered title series
(e.g. 9. 日志 and 10. 日志) cannot safely change its legacy text aliases:
both rich modes refuse the operation and preserve the original IDs and text.
WYS actual modifier-click on both original anchors still reveals the original
targets. Moving ordered siblings 9/10 that both own nested children succeeds
in each rich mode, adjusts the child prefix width and undoes byte-exactly;
a fenced item remains safely refused with original code intact.

Compact all-same numerical marker spelling (e.g. every item authored as
`1.` or `5.`) was another confirmed projection obstacle. A follow-up proof
compares the complete ordered item ancestry and AST, identical content and
marker delimiter, and identical starting ordinal. When the rich serializer
chooses consecutive ordinals, the source alias retains the original spelling.
Unrelated paragraph movement is also permitted without rewriting the list.
Six additional real-browser groups (two starts and unrelated paragraph
movement in each rich mode) passed native undo/redo; 60 focused unit tests pass.
