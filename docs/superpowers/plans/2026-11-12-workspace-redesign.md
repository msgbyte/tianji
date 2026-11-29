# Workspace redesign implementation

The selected reference is `docs/prototypes/tianji-redesign.jsx` and its desktop,
dark, and mobile screenshots. Apply it to the existing application on the current
branch, preserving real queries, permissions, creation tools, and detail actions.

1. Replace the permanent resource pane with an anchored desktop dropdown and a
   mobile/tablet drawer; retain the permanent Settings menu on desktop. Give the
   main page the reference spacing, headings, and responsive layout.
2. Rebuild website and application analytics around divided metric strips,
   compact charts, breakdown panels, searchable resource tables, and back links.
3. Make collection routes useful landing pages with their existing real data,
   search, and creation actions. Preserve detail routes and feature gates.
4. Run component tests, type checking, build, and the headless browser checks.
   Compare screenshots with the references and record evidence in `design-qa.md`.

Prototype-only data must not become production fixtures. Any unavailable backend
capability must be reported explicitly. No commits or publication are requested.

## Navigation correction and completion

The user's latest screenshot feedback supersedes the reference's workspace
placement: resource selection belongs at the top left in a desktop dropdown,
workspace and account actions merge in the sidebar footer, and collections need
guidance when nothing is selected. Sidebar and topbar share one background; the
content is a separate bordered panel with a rounded upper-left corner. Desktop
Settings retain three columns.

- [x] Display the selected resource name in the desktop and mobile header.
- [x] Merge workspace switching, Settings, and account actions into one entry in expanded, collapsed, and mobile navigation.
- [x] Use an anchored desktop resource dropdown and a compact mobile/tablet drawer, separate from main collection tables.
- [x] Preserve permanent desktop Settings navigation and three columns.
- [x] Apply shared chrome and a distinct content panel in light and dark themes.
- [x] Add selection guidance, empty creation actions, and read-only permission guidance.
- [x] Keep empty Monitor filters distinct from an empty workspace collection.
- [x] Pass type checking, full build, 210 component tests, and 66 browser route visits.
- [x] Check mocked workspace switching/creation, dialog focus, dropdown positioning/scrolling, and mobile menu closure.
- [x] Refresh application screenshots and record scope and limitations in `design-qa.md`; label earlier comparison composites accurately.

Live backend integration and full-repository tests remain unverified. The targeted
hour-format test passes; the existing timezone-list snapshot differs from the
current runtime and remains unchanged. Prototype-only Identify filtering and
aggregate analytics are not included in the production implementation.
