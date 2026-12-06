## Snapshot of 2026-12-05-agent-portal-sign-in_history.md

# Agent portal sign-in: history

## Round 2 (6 December 2026), fixing gate round 1

- Finding 1 (last protected tab never dropped): root cause was three gaps. The extension sent no inventory when no web
  tab remained; the native host could only carry the open-tab list on the last attached tab; the tab store treated an
  empty list as "prune nothing". Fix: the extension reads the open-tab list even with no tabs and, when the list is
  read and empty, sends `tab_inventory` with `tabs: []`, `openTabs: []`. The native host turns that into one
  `browser.extension_attach_tab` RPC with payload `{ emptyInventory: true }` (none is sent if the list is absent, so a
  failed read drops nothing). Local RPC server and the remote relay bridge accept that payload (new
  `BrowserEmptyTabInventoryRequestSchema`, union in the relay schema) and call the new
  `BrowserGatewayService.reconcileEmptyTabInventory`, which calls the store with empty lists. The store now prunes
  every attachment of that node and Chrome profile outside the 5 s grace window; another profile is untouched.
  Bundle hash row for 0.2.63 updated to 57939ea596c4.
- Tests added: store (empty inventory removes protected last tab, other profile kept, grace kept), native host (empty
  inventory RPC; missing list sends nothing), local RPC server, relay bridge, service wiring, extension harness
  (empty list sent; failed query sends nothing).
- Finding 2: wrote 2026-12-05-agent-portal-sign-in_livetest.md with seven deferred checks (five stage checks, the
  unattended evening run, the one-week measurement).
