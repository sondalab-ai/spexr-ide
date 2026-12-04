---
name: 2026-12-04-1047-ads-checks-use-sandbox-path-usr-local-bin-opt-ho
description: ads checks use sandbox.path [/usr/local/bin, /opt/homebrew/bin, /usr/bin, /bin] (2026-12-04): Node there is 22.14, below the 22.17 engines minimum, accepted by the owner for now; the only 22.17 is an asdf install under HOME, which sandbox.path cannot use. Install Node 22.17+ outside HOME and update the rule.
metadata:
  node_type: memory
  loadout_kind: decision
  scope: repo
  created: 2026-12-04
  status: active
---

# ads checks use sandbox.path [/usr/local/bin, /opt/homebrew/bin, /usr/bin, /bin] (2026-12-04): Node there is 22.14, below the 22.17 engines minimum, accepted by the owner for now; the only 22.17 is an asdf install under HOME, which sandbox.path cannot use. Install Node 22.17+ outside HOME and update the rule.

## Context

## Decision

## Alternatives considered

## Rationale
