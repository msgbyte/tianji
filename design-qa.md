# Workspace redesign QA

Status: **passed for the implemented frontend scope** on November 12, 2026.
This is not a claim of pixel identity, complete production integration, or parity
with every simulated feature in the standalone prototype.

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
Users/Identify property filtering remains a standalone prototype feature.

## Capture conditions

- Actual app: local Vite at `http://127.0.0.1:14140`, headless Chrome through
  Playwright; [reproducible verifier](docs/prototypes/verify-app-redesign.mjs).
- Viewports: 1440 × 1000 desktop, 800 × 1000 tablet, 390 × 844 mobile; DPR 1,
  `en-US`, light theme plus representative dark captures.
- Authentication and tRPC responses are fixtures. External HTTP is blocked and
  WebSockets are closed. No production data or live workspace mutation was used.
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
- `pnpm build`: passed, including tracker, server, client, and GeoIP download.
  Existing dependency, large-chunk, and lottie warnings remain.
- Client component suite: 49 files / 210 tests passed; one file / one test skipped.
- Browser verifier: 22 routes at three viewport widths, 66 visits passed. No
  document or main-content horizontal overflow, error boundaries, uncaught page
  errors, or missing fixture responses were reported.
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
- The hour-label regression passes for midnight, noon, and evening. The full date
  test file still fails its pre-existing timezone snapshot on this runtime due
  to `utc` and `America/Coyhaique`; no snapshot was updated.

Console output is not warning-free: React's legacy lifecycle warning, existing
Feed archive nested-button markup, an existing Monitor provider key warning, and
Ant Design form warnings remain. Aborted requests during navigation also appear
in tRPC development logs. These are distinct from the verifier's empty uncaught
page-error list. The Feed archive markup exists in HEAD and was not changed.

## Limits

The root `pnpm test --run` cannot start because its `vitest` binary is unavailable;
the client component suite was run directly. Live backend/database integration,
production data, Insights content, every detail/editor workflow, and a full
accessibility audit were not validated. A previous independent review covered
the earlier redesign, not the latest navigation correction.

New source strings may appear in English until the separately managed locale
catalogs are updated. No locale JSON, backend endpoint, or database schema was
changed. No commit, push, or deployment was performed.
