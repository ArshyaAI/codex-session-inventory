# Changelog

All notable changes to Codex Session Inventory are documented here.

## 0.2.0 — 2026-08-19

### Product clarity

- Replaced the ambiguous public/local demo language with three explicit states: Sample workspace, Local workspace, and Share-safe view.
- Added a persistent mode card that states which data source is visible and whether identifiers are sanitized.
- Added a direct local-install action to the hosted Sample workspace and removed its irrelevant privacy toggle.

### Compatibility and privacy

- Made `?share=1` the canonical Share-safe URL while preserving `?demo=1` as a one-release compatibility alias.
- Applied the canonical Share-safe route to both initial HTTP snapshots and live SSE replacements.
- Expanded the automated suite from 31 to 37 tests with mode-contract and HTTP/SSE alias coverage proving that public sample data and local sanitization remain distinct.
- Disabled session-ID and resume actions in Share-safe view because sanitized IDs cannot produce valid Codex resume commands.

### Release behavior

- Renamed primary build and preview commands to `build:sample` and `preview:sample`; the v0.1 command names remain compatibility aliases.
- Kept the operational default unchanged: local installs remain loopback-only, read-only, and unsanitized until Share-safe view is explicitly selected.

## 0.1.0 — 2026-08-18

### Product

- Added a local, read-only inventory for Codex root sessions and recorded subagent trees.
- Added discovery across titles, full IDs, cwd, model, reasoning, and roles with recorded-state and time filters.
- Added whole-tree workload metrics, a selected lineage path, a five-branch Lineage Lens, and a reconciled dynamic 80% Pareto frontier.
- Added copy-only resume commands, Markdown inventory, CSV export, keyboard flows, pagination, and responsive list/detail layouts.
- Added a public static demo with 700 synthetic contexts and a modeled 1,080-descendant tree.

### Safety and privacy

- Bound the operational server to loopback and opened SQLite read-only with `query_only` enabled.
- Excluded JSONL conversation bodies from the data path.
- Added server-side sanitization for IDs, labels, nicknames, paths, and custom role/source names.
- Disabled resume and session-ID actions in the hosted synthetic demo.
- Added strict schema validation and fail-closed behavior.

### Reliability and evidence

- Added atomic full-replacement SSE snapshots with immediate subscriber hydration.
- Added reconnect behavior that retains the last complete compatible snapshot.
- Added graph coverage for missing parents, unattached agents, closed cycles, reparenting, and deletion.
- Added 31 automated tests plus a deterministic 10,000-record performance and memory gate.
- Browser-verified desktop, tablet, mobile, CSP, keyboard, copy/export, and reconnect behavior before release.

### Known release status

- The local adapter is verified against Codex `0.147.x` state schema.
- Raw token totals include cached input and are not billing, spend, credits, or quota.
- Runtime liveness is intentionally unknown; database recency is not process state.
