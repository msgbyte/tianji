# Workspace redesign QA

Feature-parity audits: November 15 and November 16, 2026, comparing the current
redesign with `d11d87b1` (the branch HEAD before the uncommitted redesign). Eight
classes of omissions or regressions were repaired. The audit covers existing application
behavior; it does not treat simulated prototype features as shipped features.

## Repaired regressions

| Area                 | Regression                                                                                                                                           | Repair and evidence                                                                                                                                                                                                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Website analytics    | Referrer rankings retained bars and counts but omitted numeric percentages.                                                                          | Restored percentages, including a zero-total guard; component tests cover both table and ranking formats.                                                                                                                      |
| AI Router            | Moving enabled/disabled state out of searchable tags removed status search.                                                                          | Restored tags; browser checks search by status in the collection and resource picker. Existing fuzzy matching remains.                                                                                                         |
| Shared controls      | Workspace CSS removed the box shadows used by keyboard focus rings.                                                                                  | Reset only the decorative shadow; browser checks buttons, inputs, selects, and textareas in both themes.                                                                                                                       |
| Development AI panel | The new mobile layout covered tablet widths that previously used a desktop layout with the AI panel.                                                 | Mount the existing panel in the mobile layout; browser checks opening and closing at 800px and 390px with fixture messages. Production's development-only guard remains.                                                       |
| Collapsed navigation | Tooltips omitted resource counts.                                                                                                                    | Restored the count beside the module title; browser assertion checks Website and its count.                                                                                                                                    |
| Fullscreen editor    | The shared dialog height cap reduced the fullscreen Worker editor by 32px.                                                                           | Override the cap in FullscreenModal; browser geometry checks cover both themes.                                                                                                                                                |
| Artifacts            | Collection integration and current-resource metadata were missing from the new layout. Query-bearing links also failed resource-title matching.      | Added the collection page, retained compact picker/search/paging/Install Skill, supplied permission-gated current metadata, and normalized resource paths. Component and browser regressions cover navigation and permissions. |
| Form scrolling       | Taller headers exposed forms that could not scroll to their submit action. Shortlink create/edit and Feed create were reproduced at reduced heights. | Reused ScrollArea in those three routes and the same unsafe wrappers in Application, Website, and Telemetry create routes. Real wheel input and button hit-testing cover 21 forms at three viewport sizes.                     |

## Existing-feature coverage

| Area                    | Checked behavior                                                                                                                                                                                                        |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Navigation and account  | Stable module entries, Alpha/development/Worker gates, active and nested routes, collapse persistence, counts, search shortcut, workspace selection/creation, Settings/Profile, theme and account actions.              |
| Resource collections    | Resource title and selection, search, row/link navigation, empty and filtered states, create/edit entrypoints, write-permission gates, Worker modules and back paths.                                                   |
| Website and Application | Date ranges, refresh, sharing/settings permissions, analytics queries/charts, resource switching, users, Identify property types, paging, details, loading and error paths.                                             |
| Monitor and AI Gateway  | Status filters, metrics, timelines, queries, tabs, logs, and existing configuration controls.                                                                                                                           |
| Artifacts               | Collection/search/paging/retry, current title, workspace-bearing links, preview/source/download, Install Skill, denied workspace access, and existing detail permission checks.                                         |
| Shared layout           | Desktop/tablet/mobile navigation and resource selection, Settings sidebar, keyboard focus, dialog bounds, fullscreen editor, and dark theme.                                                                            |
| Secondary routes        | 24 create/configuration/editor routes at desktop, mobile, and reduced heights; submit reachability for 21 forms; Shortlink create/update payloads, post-save navigation, Back links, and readOnly/write/admin controls. |
| HTML editor             | Real Monaco text input, save payload, live preview, split/tab switching, mobile Save bounds, and the Back link, using a local mutation fixture.                                                                         |

Source review covers the connected callers, permissions, and existing data paths.
The browser checks below exercise representative flows with fixtures; this table
does not imply every backend operation or editor was exercised end to end.

## Reference and acceptance scope

The source is [the selected prototype](docs/prototypes/tianji-redesign.jsx), its
[styles](docs/prototypes/tianji-redesign.css), and the `redesign-*.png` references.
The real application now uses its spacing, compact typography, metric strips,
chart panels, restrained colors, and resource-table treatment.

The latest user correction takes precedence over the original header: resource
selection occupies the top-left position, the current resource name appears in
the trigger, and an unselected collection provides guidance. Desktop resources
use an anchored dropdown; mobile and tablet use a drawer. Both use compact lists.
Settings retain a permanent second sidebar on desktop, giving three columns.
Workspace switching, Settings, and account actions share one footer entry.
The sidebar and topbar have the same background; the content panel has its own
surface, thin top/left borders, and a 12px upper-left corner.

The existing API determines available statistics and table columns. Website
analytics explicitly belong to the selected website. Monitor summary counts
describe active/paused configuration, without inventing a degradation state.
The existing typed, single-property Users/Identify equality filter remains
available. The prototype's multi-condition extension and cross-resource
aggregate analytics are not existing production features and were not added.

## Capture conditions

- Actual app: local Vite at `http://127.0.0.1:14140`, headless Chrome through
  Playwright; [reproducible verifier](docs/prototypes/verify-app-redesign.mjs).
- Viewports: 1440 × 1000 desktop, 800 × 1000 tablet, 390 × 844 mobile; DPR 1,
  `en-US`, light theme plus representative dark captures.
- The second audit adds 1440 × 900, 390 × 740, and 800 × 600 for secondary
  routes, including actual wheel scrolling to form submit buttons. Hit-testing
  both ends of each button detects clipping that Playwright's automatic
  click-time scrolling could otherwise hide.
- Authentication and tRPC responses are fixtures. External HTTP is blocked except
  for the editor's versioned Monaco static assets; application and Vite hot-reload
  WebSockets are closed in the test context. No
  production data or live workspace mutation was used. Test initialization runs
  only in the top-level document, preserving the artifact iframe's sandbox.
- The original reference uses different sample counts and date ranges. Comparisons
  assess the layout and visual hierarchy, not equality of fictional data.

## Visual review

| Surface             | Evidence and result                                                                                                                                                                                                                                                                                                                             |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Typography          | Compact page headings, muted descriptions, tabular metrics, and table hierarchy reviewed in the [desktop comparison](docs/prototypes/qa-website-comparison.png) and [toolbar crop](docs/prototypes/qa-website-toolbar-metrics.png).                                                                                                             |
| Layout and spacing  | 216px sidebar, 56px header, divided metrics, chart/referrer columns, and responsive stacking reviewed in the [desktop](docs/prototypes/qa-website-comparison.png), [mobile](docs/prototypes/qa-mobile-comparison.png), and [Monitor](docs/prototypes/qa-monitor-comparison.png) comparisons. Production analytics controls add a row on mobile. |
| Colors and surfaces | Subdued borders, dark backgrounds, teal chart emphasis, and status contrast reviewed in the [dark comparison](docs/prototypes/qa-dark-comparison.png) and [chart/table crop](docs/prototypes/qa-dark-chart-table.png).                                                                                                                          |
| Assets and icons    | Existing Tianji logo and Lucide line icons are reused for navigation and new resource controls. Existing Radix and other module icons remain; this is not an all-Lucide migration.                                                                                                                                                              |
| Content and states  | New English UI copy is translated through `t()`. [Populated guidance](docs/prototypes/app-feed-1440.png), [empty creation guidance](docs/prototypes/app-telemetry-1440.png), and [selected Feed detail](docs/prototypes/app-feed-channel-0-dark.png) were reviewed. Locale JSON files are unchanged.                                            |

The `qa-*-comparison.png` composites above document an earlier shell iteration
and remain evidence for page-body typography, charts, and tables. The current
shell is shown in the fresh `app-*.png` captures below:

- [Shared light chrome and independent content panel](docs/prototypes/app-website-overview-1440.png)
- [Desktop resource dropdown](docs/prototypes/app-resource-picker-1440.png)
- [Merged footer menu](docs/prototypes/app-account-expanded.png) and [collapsed sidebar](docs/prototypes/app-account-collapsed.png)
- [Mobile account menu](docs/prototypes/app-account-mobile.png)
- [Dark Settings with three columns](docs/prototypes/app-settings-shell-dark.png) and [dark account menu](docs/prototypes/app-account-dark.png)

Earlier iterations corrected content width, metric dividers, chart fill/height,
mobile toolbars, and Monitor status styling. The current resource selector also
keeps Monitor page filters independent of the compact resource list.

Additional evidence: [mobile selected resource](docs/prototypes/app-feed-channel-0-390.png),
[mobile navigation](docs/prototypes/app-mobile-navigation.png),
[AI Gateway analytics](docs/prototypes/app-gateway-analytics-1440.png), and
[dark mobile dialog](docs/prototypes/app-api-key-dialog-dark-390.png).

## Verification results

- `pnpm check:type`: passed across the workspace.
- Final `pnpm build`: tracker, server, and client compilation passed; the GeoIP
  download failed with a network timeout. The separate `pnpm build:geo` retry
  downloaded the database and exited successfully, completing all build stages.
  An earlier complete build also passed. Existing dependency, large-chunk, and
  lottie warnings remain.
- Client component suite: 58 files / 266 tests passed; one file / one test skipped
  (`components/artifact/preview.browser.spec.tsx`). Command:
  `pnpm --filter @tianji/client exec vitest run --config vitest.component.config.ts`.
- Browser verifier: passed with exit code 0, covering 22 main routes and
  24 secondary routes, each at three viewport sizes, totaling 138 visits.
  Horizontal-overflow checks cover the document on all routes and the
  main-content container on the main routes. No overflow, error boundaries,
  uncaught page errors, or missing fixture responses were reported
  (`MISSING []`, `ERRORS []`). Command:
  `node docs/prototypes/verify-app-redesign.mjs` (requires local Vite at port 14140;
  override with `TIANJI_PREVIEW_URL`).
- Resource selection: top-left placement and anchored desktop dropdown; current
  title; current-item and different-item closing; keyboard focus and tab order;
  bounded scrolling for 40 resources; nested-route matching; no false match
  between resources whose IDs share a prefix. Geometry is measured after the
  dropdown's entrance animation finishes.
- Workspace menu: available in desktop footer, collapsed sidebar, and mobile
  navigation. Checks cover current-workspace selection, mocked switching and
  creation, initial dialog focus and return focus, and the shared creation dialog
  in the standalone workspace switcher. Mobile Settings/Profile actions close
  navigation even when the selected route is already current, and navigation
  remains clickable afterward. The account dropdown is nonmodal so closing it
  together with the mobile navigation does not leave a page-wide pointer lock.
- Shell: equal sidebar/topbar backgrounds, distinct content surface, panel border
  and corner radius, and permanent desktop Settings navigation are asserted.
- Guidance: populated collection instructions; empty creation action routes to
  the existing form; read-only users receive permission guidance and no create
  action; an empty Monitor filter does not masquerade as an empty collection.
- Existing interactions: collapse persistence, module/resource navigation,
  resource search, search shortcut, quick-search routing, Gateway tabs, Monitor
  timeline, required credential fields, dialog cancellation, and viewport bounds.
- Remembered resource navigation: desktop and mobile module links restore the
  selected resource, while All applications and Back still reach collections.
  A full document reload at the Application root reaches the overview and keeps
  the saved module destination. Component tests also cover workspace separation
  and remembering a resource root rather than a nested configuration page.
  Successful complete lists clear deleted selections; partial, loading, and
  failed lists preserve them. An explicit missing-resource response also clears
  only that resource. The test fixture uses full list items so type checking
  covers the real resource-list contract.
- Added parity checks: searchable AI Router status; collapsed navigation counts;
  focus rings in both themes; fullscreen Worker editor height; Artifacts
  collection/detail navigation, sandboxed preview, source and HTML download,
  nested Skill dialogs, denied workspace access without a detail request; and
  the development AI panel at tablet/mobile widths without a live AI request.
- Second-audit checks: 24 secondary routes, including create/edit forms,
  warehouse connections, Feed playground, and the HTML editor. Shortlink checks
  validate create/update inputs, the locked short code during editing, enabled
  state, navigation after saving, Back links, and three permission levels. HTML
  editor checks change text through Monaco, assert the save request and preview,
  switch layouts, and verify the mobile Save action remains within the viewport.
- The hour-label regression passes for midnight, noon, and evening. The full date
  test file still fails its pre-existing timezone snapshot on this runtime due
  to `utc` and `America/Coyhaique`; no snapshot was updated. The additional client
  unit run has 47 passing tests and this one failure across eight files.

Console output is not warning-free: React's legacy lifecycle warning, existing
Feed archive nested-button markup, an existing Monitor provider key warning, and
Ant Design form warnings remain. The existing fullscreen editor also lacks a
Radix DialogTitle, and the Page form emits a nested-markup warning. Aborted
requests during navigation also appear
in tRPC development logs. These are distinct from the verifier's empty uncaught
page-error list. The Feed archive markup exists in HEAD and was not changed.

## Limits

The root `pnpm test --run` cannot start because its `vitest` binary is unavailable;
the client suites were run directly. Live backend/database integration,
production data, live AI requests, Worker execution, Insights content, every
detail/editor workflow, and a full accessibility audit were not validated.
Three source reviews covered analytics, navigation/shared layout, and resource
flows against HEAD; the browser checks validate the final fixes listed above.

New source strings may appear in English until the separately managed locale
catalogs are updated. No locale JSON, backend endpoint, or database schema was
changed. No commit, push, or deployment was performed.
