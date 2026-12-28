# Package 01a. Replication and conflict handling

Wave 1 after 01, parallel with 02 and 03. Budget 90 minutes. Own only `cohors/libs/replica/`. Read [SYNC](../SYNC.md), [DDL](01-schema.sql), the Blood skill, and [proof 6](../../../spike/proof6_sync/README.md). Depend only on core and store. Use synthetic data. No live services.

## Service interface

| Operation on the service's borrowed Store | Contract |
|---|---|
| `record(mutation, observed, actor, request_id)` | Validate actor, immutable IDs and authority. Return a previous result for the same request ID and bytes. Reject ID reuse with other bytes. Under BEGIN IMMEDIATE allocate the local next counter, encode and sign the mutation, apply it and commit. Return ID and changed entities only after commit. |
| `frontier()`, `missing(remote, limits)` | Return applied counters by origin and indexed pages of exact signed envelopes including relayed history. Send dependencies first. Return at most 128 operations or 512 KiB per page. Reject oversized single events before local commit. Blobs travel separately. |
| `ingest(page, membership)` | Decode bounded input, verify origin, signature, membership revision, owner/epoch and causal references. Apply ready changes through the same reducer as local writes. Wake waiting changes when their dependencies arrive. Return committed counters and changed entities. |
| `conflicts()`, `resolve(id, field, heads, choice)` | Show every alternative and its author. Require exactly the versions the user reviewed. Refresh on stale sets. Resolution is a new change observing those versions. |
| `pending_blobs()`, `accept_chunk(digest, offset, bytes)` | Stage in private data directory, enforce limits and offsets, resume from verified file length, check size and SHA-256, sync and rename. Link only when parent exists. Never use peer filenames as paths. |

## Rules

1. Each installation generates a random 128-bit origin and local Ed25519 key. Pin the public key in membership. Sign a versioned, length-prefixed binary encoding of every log column except signature, including cluster ID, sorted vector entries and exact payload bytes. Verify with Blood std.crypto before decoding payloads. Treat this as unaudited defense in depth over Tailscale. Never replay raw SQL, shell commands, credentials or private originals.
2. Require the previous origin counter and all dependencies. Depth is one plus the greatest dependency depth, zero for the empty base. Detect malformed vectors, overflow, forks, unknown schema and incompatible authority. Hold missing ranges durably, reject oversized input, quarantine conflicting identities and show the reason. No skipping gaps. Exact duplicates have zero effects. Origin counters and projection, heads, effect intents and log commit together. Never echo remote mutations as new local ones.
3. For each changed field discard only heads covered by the incoming observed vector. Keep concurrent values. Reject ordinary writes to unresolved fields, including guarded status transitions. For stale forms use explicit observed field IDs and reject unseen replacements locally. Display a stable ID-ordered preview. For set membership key by both member IDs. Keep comments immutable, read receipts additive and citations bound to IDs. Numeric aliases become permanently ambiguous on collision, including tombstoned entities.
4. Edits also write a live lifecycle version. Concurrent live versions mean live, concurrent delete and live mean hidden with a recoverable conflict. Ordinary edits cannot revive a known tombstone. Restore and confirm-delete require all lifecycle heads. Preserve descendant history and flag concurrent child writes. Detect conflicting hierarchy cycles before traversal. Never cascade physical deletes or garbage-collect history in v1.
5. Apply owner-only facts (run state, accepted or rejected answer, delivery, assignment) only from their pinned authority. Keep pending intents distinct. Supply 04 and 05 transaction hooks for validation and derived rows. Validate guards against causal inputs, never arrival order. Pin assignments through signed desktop changes. A client may propose work, never choose a new executor by editing a task field. Only the local executor schedules effects. Rebuilding projections, bootstrapping a peer and restoring backups cannot dispatch old work.
6. On restore start in recovery mode with a new origin. Reconcile signed history with survivors before writing. Retire the old identity and fence its credentials. Never reuse its counters, approval authority or outbox. Surface divergent or unavailable history for recovery.

## Gate

From `cohors` run `../scripts/blood.sh test libs/replica`, then check and lint. Compare canonical projections on two and three synthetic stores under permuted delivery, relay, repeated pages, a missing counter, same-ID different bytes, one month offline, backward clocks, simultaneous edits and resolution racing a third edit. Cover all rows of SYNC §1 including attachment before comment, corrupt/resumed blob, concurrent delete/edit and qualified citations. Inject a crash between each write and cursor advance. Rebuild and compare, including zero duplicate effects.
