# Codex Session Inventory

**Find local Codex sessions. Inspect their delegation trees. Explain raw token workload.**

[Explore the sample workspace](https://codex-session-inventory.vercel.app) · [Read the design contract](DESIGN.md) · [Security model](SECURITY.md)

![Codex Session Inventory showing a synthetic 1,080-descendant tree](docs/dashboard-overview.png)

Codex already records useful session metadata in `~/.codex/state_5.sqlite`. This tool turns that local state into a fast, read-only inventory of roots, subagents, models, reasoning levels, and raw-token concentration.

It was built after one real recorded tree reached **1,080 linked descendants**. The hosted sample reproduces that scale with a fully synthetic fixture: 700 contexts, 1,780 records, and a verified 95-thread 80% frontier. It cannot access your machine or your Codex history.

| View | Data | Purpose |
|---|---|---|
| **Sample workspace** | Synthetic fixture only | Safely explore the product on the hosted site |
| **Local workspace** | Read-only metadata from your Mac | Inspect your own recorded Codex sessions |
| **Share-safe view** | Server-sanitized local metadata | Share a screen or export without private identifiers |

## Run locally

Requires Node.js 22.18 or newer and no third-party runtime dependencies.

```bash
git clone https://github.com/ArshyaAI/codex-session-inventory.git
cd codex-session-inventory
npm start
```

Open <http://127.0.0.1:4317>. Use another port with `npm start -- --port 4320`.

On macOS, `./bin/codex-dashboard` starts the server when needed and opens it. You can optionally add your own shell alias to that script.

Local installs open in **Local workspace** by default and never upload metadata. For screen sharing, open <http://127.0.0.1:4317/?share=1> or select **Open share-safe view**. Sanitization happens on the server before browser serialization. It replaces IDs, labels, nicknames, agent paths, working directories, and custom role/source names while preserving hierarchy, timestamps, raw-token totals, models, reasoning levels, and standard roles. The v0.1 `?demo=1` URL remains a compatibility alias and is immediately canonicalized to `?share=1`.

## What it does

- Searches every compatible root and subagent record by title, full ID, cwd, model, reasoning, and role.
- Applies time, model, recorded-state, reasoning, and role filters with AND semantics.
- Keeps whole-tree metrics stable when only a descendant matches discovery filters.
- Shows the selected lineage path and a five-branch Lineage Lens with selected-path pinning.
- Calculates a true dynamic 80% Pareto frontier and reconciles every group to the whole tree.
- Mounts at most 100 context rows per page for large histories.
- Copies `codex resume <ID>` only in Local workspace; it never executes the command. Sanitized and hosted views disable the action because their IDs are not resumable.
- Copies a compact Markdown inventory and downloads a record-level CSV.
- Retains the last complete compatible snapshot during temporary read failure and replaces it atomically after reconnection.

![Pareto drilldown for the synthetic 1,080-descendant tree](docs/dashboard-pareto.png)

## Truth boundaries

This is deliberately not a process monitor, cost dashboard, quota meter, recovery tool, or session controller.

- Database recency is not runtime liveness.
- `archived` is recorded state, not process state.
- `tokens_used` includes cached input. It is workload—not credits, spend, billing, or quota.
- Markdown omits IDs. Local-workspace CSV includes local IDs and metadata; switch to Share-safe view before sharing it.
- The hosted sample is synthetic and disables resume/ID actions.

## Security model

- Binds only to `127.0.0.1`.
- Reads metadata only; never opens JSONL conversation bodies.
- Opens SQLite with `readOnly: true`, `PRAGMA query_only = ON`, and a short busy timeout.
- Reads thread and edge tables inside one transaction and emits complete replacement snapshots.
- Uses `PRAGMA data_version` to avoid rebuilding unchanged state.
- Fails closed on schema mismatch instead of guessing.
- Never persists search text or selected IDs in the URL.

The adapter currently targets the verified Codex `0.147.x` `threads` and `thread_spawn_edges` schema.

## Keyboard and responsive behavior

- `/` focuses search.
- Arrow keys and Enter navigate descendant-match lists.
- `R` copies the selected resume command only inside the selected-tree region.
- At 768–1199 px the Lineage Lens becomes a dismissible drawer.
- Below 768 px inventory and detail become an intentional list/detail flow.

## Validate

```bash
npm run check
```

The gate includes syntax, graph semantics, privacy, view-mode routing, SQLite schema, HTTP/SSE replacement and reconnect tests, a deterministic 10,000-record performance budget, and the static sample-workspace build. Current suite: **37 tests**.

```bash
npm run perf       # standalone 10k benchmark
npm run build:sample # synthetic static site
npm run preview:sample
```

## Troubleshooting

- **Database missing or unreadable:** run Codex once and verify `~/.codex/state_5.sqlite` exists for the current user.
- **Read locked / database unavailable:** leave the page open; the last complete snapshot remains visible while the server retries.
- **Unsupported schema:** update the adapter and schema tests for the installed Codex version. Do not bypass the guard.
- **Clipboard denied:** use the selectable manual-copy fallback.

MIT licensed. Contributions are welcome, especially reproducible fixtures for new Codex state-schema versions.
