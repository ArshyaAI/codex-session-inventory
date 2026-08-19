# Codex Session Inventory — Product and Design Contract

## Product boundary

**Promise:** Find the sessions Codex recorded locally. Inspect their delegation trees. Explain raw token workload.

Every visible statement must remain inside the evidence available from Codex's local SQLite metadata:

- `updated_at` means database recency, never “running now”.
- `archived` is recorded state, never process state.
- `tokens_used` is raw cumulative workload including cached input, never price, credits, billing, or quota.
- Parent/child edges are recorded lineage. Missing parents and closed cycles are surfaced instead of repaired cosmetically.
- Resume is copy-only. The dashboard never launches or mutates a Codex session.

## Information hierarchy

1. **Trust strip** — loopback/read-only state, stream condition, schema condition, snapshot timestamp.
2. **Discovery** — search and high-value filters.
3. **Evidence strip** — matching contexts, selected-tree descendants, dynamic 80% frontier, explicit liveness/lineage boundaries.
4. **Inventory** — one row per matching recorded context, with current descendant matches inside that row.
5. **Selected tree** — exact selected record, breadcrumb or explicit unavailable-lineage state, actions, metrics, Pareto table.
6. **Lineage Lens** — top five direct branches, selected branch pinned, remaining direct and nested rollups.

The selected record may stay visible after filters change, marked “No longer matches filters”. Inventory rows and row-level resume actions must always target a current match, not that stale detail selection.

## Graph semantics

- A natural root owns one recorded context.
- A missing-parent record becomes one `missing-parent` context.
- An unattached agent-like record becomes one `unattached` context.
- A closed cycle is anchored once at the lexical-minimum ID and shown as one `Lineage unavailable` context.
- Every compatible record is searchable and counted exactly once.
- Context metrics always describe the whole recorded tree, even when filters match only descendants.
- Selection survives atomic snapshot replacement by exact ID; deletion clears it and is announced.

## Workload semantics

The Pareto frontier is the first token-ranked prefix whose cumulative share reaches at least 80% of the selected context total.

- Ranks 1–5 render individually.
- If the frontier extends beyond rank 5, ranks 6–frontier are grouped as the middle.
- Ranks after the frontier are grouped as the tail.
- Top + middle + tail must reconcile exactly to record count and raw-token total.
- Cumulative percentages must be monotonic.
- A zero-total context has no fake frontier.
- If reconciliation fails, the visualization is suppressed rather than shown approximately.

## Visual system

Dense, industrial, evidence-first, and mono. No decorative dashboards, gradients, glass, shadows, or fake live telemetry.

| Token | Value | Use |
|---|---|---|
| Background | `#071016` | page |
| Surface | `#0B171F` | primary panels |
| Strong surface | `#101D25` | controls and hierarchy |
| Border | `#29404D` | structural dividers |
| Text | `#E7EDF0` | primary content |
| Muted | `#A8B5BD` | secondary evidence |
| Lime | `#A8E63A` | healthy/local/current selection |
| Amber | `#F5AD3D` | reconnecting/partial evidence |
| Red | `#FF727A` | terminal failure |
| Blue | `#6BBDF7` | sample and informational state |
| Focus | `#D7FF83` | keyboard focus |

The only bar encoding is a native `<progress>` element with an adjacent rounded percentage. The percentage text is authoritative; the progress element is hidden from assistive technology to avoid duplicate values.

## Responsive contract

- **≥1200 px:** inventory/selected workspace and persistent Lineage Lens can coexist.
- **768–1199 px:** Lineage Lens is a modal-like drawer with scrim, Escape dismissal, and focus return.
- **<768 px:** deliberate list/detail flow; entering detail hides inventory and exposes Back to matching contexts.
- **≥320 px:** no horizontal page overflow.
- At most 100 inventory context rows are mounted at once.

## Accessibility contract

- All controls are native buttons, inputs, selects, details, or links.
- Focus is visible with the dedicated focus token.
- `/` focuses search without stealing typing from an editable field.
- Descendant match lists expose keyboard navigation and current selection.
- `R` is scoped to the selected region only.
- Drawer open/close state is reflected by `aria-expanded`; focus returns to the opener.
- Snapshot replacement, deletion, reconnect, copy failure, and export outcomes are announced through a polite live region.
- Color never carries the only meaning; trust states and warnings include text.

## Privacy contract

Local workspace is private local evidence and may expose local metadata. Share-safe view sanitizes on the server before serialization:

- stable synthetic IDs preserve graph identity without exposing real IDs;
- labels, nicknames, agent paths, and cwd values are replaced;
- unknown/custom role and source names become `custom`/`unknown`;
- models, reasoning levels, standard roles, timestamps, state, hierarchy, and raw-token totals remain useful;
- JSONL bodies are never opened;
- search values and selected IDs are never written to the URL.
- session-ID and resume actions are disabled because sanitized IDs are not valid Codex identifiers.

Any new field must be treated as private by default until a share-safe sanitization test proves the intended representation.

The hosted Sample workspace is a separate deployment state, not a privacy toggle. It loads a deterministic synthetic fixture, exposes no local-data endpoint, disables ID/resume actions, and always states that it cannot access the visitor's computer.

## Runtime contract

- Node.js 22.18+, built-in modules only.
- Loopback bind only.
- Read-only SQLite with strict schema affinity/nullability/primary-key checks.
- Threads and edges read in one explicit transaction.
- Full immutable replacement payloads over SSE; no client-side delta reconstruction.
- Every SSE subscriber immediately receives the current complete replacement, closing the initial-fetch/subscription race.
- Temporary read failure retains the last complete compatible snapshot; schema incompatibility is terminal and actions are disabled.
