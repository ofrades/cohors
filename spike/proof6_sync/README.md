# Two offline copies and one approval

From this repository root, with the pinned toolchain and package cache, Bash, jq and local Tailscale running, use

```bash
export BLOOD_TOOLCHAIN=local PATH="$PWD/.toolchain/blood-0.0.25:$PATH"
cd spike/proof6_sync
mkdir -p build
blood --frozen test && blood --frozen check && blood --frozen lint &&
  blood --frozen build -o build/proof6 && ./run.sh
```

The schema test applies the [package 01 DDL](../../docs/blood/packages/01-schema.sql) twice on a memory filesystem, checking that number collisions survive and a second accepted answer violates a constraint.

The harness starts two single-threaded Blood services. Each owns one private WAL file under a fresh build directory. Commands and peer pulls use ephemeral loopback TCP ports. Only the two services touch the database files. No background sync runs in this fixture, so withholding pulls isolates the peers. Each pull requests the other origin's contiguous suffix. The harness compares the full sorted operation logs, projected keys, active versions, gate winner and integrity results, independent of physical page layout.

| Experiment | Assertion |
|---|---|
| Common seed, then independent creates and comments | Both HOM-40s acquire stable suffixes. Both comments still point to the seed. |
| Fixed item I, run R and synthetic head abc | A alone checks the head and commits the winning request ID and receipt. B only records pending intent. Stale input loses. In separate runs a local answer wins and a remote answer wins. |
| Kill A after inserting a received row inside a transaction | Wait for the barrier, send SIGKILL, wait for exit, reopen. Exact pre-pull snapshot survives. Retry converges and subsequent pulls are empty. |
| B offline while A makes 31 daily edits | Simulated day numbers only. B jumps from day 9000 to −90. Its delete supersedes its earlier edit, while A's concurrent edit remains visible. A restore observing both wins even at −91. All history remains. Another simultaneous edit exposes both title values. |
| Read-only LocalAPI probe | Look up this host's own tail IP via the Unix socket and compare both returned IDs with local status. Only a pass/fail message leaves the process. |

This is a trusted synthetic fixture. It has a single gate and title field, small unpaged messages and a manual reconnect trigger. It does not test real Git, another machine, remote admission, hostile traffic, automatic retries, retention over elapsed time, blobs or the Worker. Never expose the fixture as a service.
