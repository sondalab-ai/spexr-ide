---
name: ads-checks-in-spexr-need-pnpm-9-12-0-at-usr-local-bin-pnpm-i
description: ads checks in spexr need pnpm 9.12.0 at /usr/local/bin/pnpm (installed 2026-12-05): Homebrew pnpm 10 self-switches to the pinned 9.12.0 and, under ads's temp HOME in /var/folders (a symlink to /private/var), writes a dangling bin link, so setup fails with spawnSync .../9.12.0/bin/pnpm ENOENT; ads bug sondalab-ai/agentic-dev-system#420. Bump /usr/local/bin/pnpm when packageManager changes.
metadata:
  node_type: memory
  loadout_kind: memory
  scope: repo
  created: 2026-12-05
---
