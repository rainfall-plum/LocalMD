# Visual refinement and browser authorization

## Scope and reference

Independent visual reference review of a real desktop Notion workspace: navigation, page lists, nested documents, rich text, settings and contextual menus. No proprietary source, private documents or screenshots are included. Values below are observations of one desktop viewport/appearance, not a specification for Notion.

| Reference | Observed |
|---|---|
| Text | 16px / 24px line-height |
| Page title | 40px / 48px, weight 700 |
| Sidebar labels | 14px / 21px |
| Settings category / section heading | 26px / 32px and 17px / 22px |
| Content width | approximately 720px, centered in remaining space |

LocalMD retains user-selected document width (including the 960px recommended maximum), source view, existing directory ordering, toolbar preference, keyboard commands, direct/draft saves, offline rendering and native dialog semantics. The reference improves hierarchy and visual rhythm, not the Markdown data model.

## Order of work

1. Explicit local browser authorization: existing default-browser startup stays supported; add an Edge launcher and an independent manual authorization window for any local browser that supports JavaScript and session cookies. No change to guest/remote access policy. New authorizations are explicit, short-lived and single-use; no copied session cookies or unauthenticated HTTP grant issuance.
2. Shared local visual variables, host and editor refinement, responsive settings and dialogs. Keep the editable DOM shape and scrolling/selection logic intact. Focus, disabled, warning, unsaved and read-only states remain visible.
3. Basic compile/build and isolated smoke checks before the first deployment; publish the reviewed changes and restart through the existing launcher. Then run broader visual/interaction regression. Report unsupported physical input or browser scenarios explicitly.

## Evidence and acceptance

- Base commit `91c26ef`: Windows full unit suite 1771 pass / 1 skip after verified offline PlantUML dependency staged; production build/typecheck and all six block-editor test entry points green. Official Windows service verified ready and serving corresponding built artifacts.
- Authorization candidate: 12 targeted contract/unit tests, build and typecheck passed. Native Windows authorization window and actual browser session behavior require desktop verification.
- Visual candidate: pending integration. Compare identical document fixture in WYS/IR/SV and reader, sidebar open/closed, light/dark/forced colors, narrow window and 125% zoom. Check text/click/selection/drag/drop, menus, settings opacity, keyboard focus, and source bytes; style changes must not mark a document dirty or write data. Inspect error and saving states and keep original controls accessible.
- Integrated candidate `ff1019a` (prior to the report-only update): TypeScript check, production build and diff checks passed. The editor sandbox script SHA remained `sha256-WSYBR1ki1n3lgWzyNfW3nRoyHVCC2foNiXYZOIOasDw=`; this visual change modifies CSS, not the compiled editor JS. The common CSS file supplies host and embedded editor colors and typography; the reader and editor keep user width settings.
- Editor smoke: six viewport/theme/mode combinations in real Chromium; 1440×900, paragraph 16/26, actual first H1 40/48 weight 700, body limit 960px, no horizontal overflow, page errors, external requests, document-change events or split-source mutation. Navigation smoke: 1440×900, 390×844 and deep-color touch 320×350; stable file positioning, search/keyboard and empty actions passed. Settings/search integrated smoke: 1440×900 light (1080×752 settings, 592×273 search) and 320×568 dark (304×552 settings, 300×324 search); settings categories/whole-dialog transparency, scope selection and Escape handling passed without page errors or horizontal overflow. All smoke browsers/temporary services closed.
- Pre-release checks were intentionally limited to the user's requested first-look milestone. The broad visual/editor regression and native Windows authorization acceptance are still pending. The separate screenshots were produced from a synthetic example document and are not included in source control.
