# Cohors across machines

## 1. Two writable boards

A central board would strand the laptop when the desktop sleeps. Each computer runs one Blood service, the sole opener of its own bsqlite WAL database. The board, CLI and MCP work from that copy. The phone opens either service's blood-web page. No native window. A disconnected machine can still do its own work. An action requiring another computer waits visibly for it.

| Change | Result on every copy |
|---|---|
| Local write | One transaction assigns a permanent (installation, counter) ID, appends the signed change with the observed counters and updates the view. Acknowledge after commit. Show unsynced counts until a peer confirms. |
| Both edit | Merge different fields. For one field keep every version unseen by the other writer. Show both values with machine names, use ID order for a stable preview and require explicit resolution referencing all displayed versions. Block automation on disputed inputs. Preserve history. |
| Two HOM-40s | IDs differ. Show both as HOM-40@origin:counter. Bare HOM-40 becomes ambiguous and lists both. Never reuse numbers or silently retarget links. Apply the same rule to duplicate comment numbers, project prefixes and label names. |
| Both comment | Append both, ordered by causal depth then ID. Citations, parents and unread markers use IDs. |
| Delete against edit | Tombstone, hide from active work, surface in Conflicts with the surviving edit. No cascading purge. Explicit restore or confirm deletion after seeing both. |
| Attachment first | Stage by digest, queue missing parent or bytes and show pending. Verify size and SHA-256 before atomic rename. Retry interrupted transfers. |
| Bad clock or a month away | Wall time is display metadata. No time-based winner, log pruning or tombstone expiry. Fetch missing ranges, including through another peer. Warn on clock skew and pause time-sensitive approvals and signed pulls if time is uncertain. |

Both services poll each reachable peer every two seconds and wake on writes or reconnect. Exchange membership first, then per-origin contiguous counters and bounded missing pages. Verify signatures and authority, hold gaps and unmet dependencies, commit log, projection and cursor together, then refresh SSE. Exact repeats do nothing. Quarantine differing bytes at one ID. Resume from disk after failure. [Package 01](packages/01-toolchain-core-and-bsqlite.md) defines the durable state.

## 2. One machine acts

| Work | Authority and outage |
|---|---|
| Collection, replies and triage | Desktop alone keeps the Worker key, private originals and quota. Replicate sanitized results. Queue work while down. Warn about Worker retention and report any possible coverage gap on return. |
| Workflow | One pinned machine per repository. Only it starts threads and touches its worktree. Other machines queue requests. Each task records its home and workspace, each run pins host, repo, path and branch, each thread records host and T3 ID. |
| Answer and notification | Item owner alone decides and sends one desktop nudge. For a merge this is always the run host. Chat questions belong to the asking thread's host. Notifications can wait or become obsolete. The inbox persists. |

On the laptop, an answer to a desktop item reads **Pending — waiting for desktop**. It cannot wake a run. At the desktop the first valid request to commit wins, whether entered there or queued elsewhere. Under the repository lock check the open item, expiry, task ID, run, gate generation, choice and full reviewed SHA against the actual head. Atomically claim once, append receipt, comment and delivery intent. Every screen shows the accepted choice or explicit rejection on sync. Deliver to the pinned thread or run. Recheck before pushing only that immutable SHA fast-forward. A changed head requires fresh review and approval.

No timeout takeover. Deduplicate by effect ID. Reconcile uncertain external outcomes before retry, otherwise stop and alert. A lost host or old backup cannot resume approvals. Fence the old executor and credentials before reassignment, retire old runs and issue new gates.

## 3. Who gets in

| Boundary | Rule |
|---|---|
| Transport | Bind loopback and the current Tailscale IPv4 address only. Use Tailscale encryption. Check the actual socket peer with [LocalAPI WhoIs](https://raw.githubusercontent.com/tailscale/tailscale/main/client/local/local.go). Require the rex's numeric user ID and enrolled stable node ID. Reject unknown, tagged or revoked nodes, spoofed headers and lookup failures. |
| Membership | On the desktop run `cohors peer add NODE` for an installed replica pinned to this authority, or append `--web` for a phone. Browser access permits owner decisions with session and origin checks. No replication or administration for phones. |
| Loss | `cohors peer remove NODE` signs a permanent revocation, disconnects sessions and stops new traffic as peers learn it. Offline copies cannot be recalled. Remove the device in Tailscale for network-wide isolation. |
| T3 | Environment links let agents launch and read remote threads through environment-aware tools. Installed `t3 thread start/show` expose no environment selector. The host service uses the local CLI. T3 supplies neither data replication nor approval authority. |

[Proof 6](../../spike/proof6_sync/README.md) exercises two loopback copies and a self lookup. Remote admission, automatic sync and real Git remain implementation gates. [PLAN §6](PLAN.md#6-private-collector-protocol) covers the sole internet integration.
