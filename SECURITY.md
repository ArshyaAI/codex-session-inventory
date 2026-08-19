# Security and privacy

Codex Session Inventory is designed for local metadata inspection.

- The operational server binds to `127.0.0.1` and opens Codex's SQLite state database read-only with `PRAGMA query_only = ON`.
- It does not read JSONL conversation bodies.
- Local workspace can reveal local titles, IDs, paths, models, and workload metadata. Do not expose the local port or share its unsanitized exports publicly.
- Share-safe view sanitizes IDs, labels, nicknames, paths, and custom role/source names before browser serialization.
- The hosted Sample workspace contains a deterministic synthetic fixture and cannot access a visitor's local Codex state.
- Resume actions only copy a command in Local workspace. Share-safe view and the hosted Sample workspace disable them because their identifiers are synthetic.

Please report security issues privately through GitHub's security-advisory flow instead of opening a public issue with sensitive reproduction data.
