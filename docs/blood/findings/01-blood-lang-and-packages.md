# 01 — Blood Language, Toolchain, `std/`, and `pkg/` Investigation (HOM-39)

> **Scope & version skew note (important):**
> - **Target asked:** Blood `0.0.25` (release notes at `/home/ofrades/.cache/checkouts-cohors/blood/releases/v0.0.25.md:1-48`).
> - **Checkout inspected:** `/home/ofrades/.cache/checkouts-cohors/blood` is grafted `dev` at commit `23839b8` (post-`v0.0.25`, includes `releases/pending/v0.0.26.md:1-31` and `releases/migrations/to-0.0.26.blood`).
> - **Installed CLI in this environment:** `blood 0.0.19 (#5e13f0cd, store vintage #c0ae8ad1)` — **older** than `v0.0.25` and incompatible with `OLDEST_CHECKOUT_PIN = 0.0.23` (`releases/v0.0.23.md:19`).
> - Where `dev`/`v0.0.26` differs from `v0.0.25`, both are called out explicitly below. All paths below are relative to `/home/ofrades/.cache/checkouts-cohors/blood/` unless absolute.

---

## 1. Language & Toolchain Essentials (v0.0.25)

### 1.1 Project, Workspace, Module Layout & External Consumption

| Concept | Details | Ref |
|---|---|---|
| `workspace.blood` | `Workspace { members: ["std", "compiler", "pkg/**", "apps/*"] }`. `pkg/*` matches one level, `pkg/**` recursively. Supports optional `grants`, `toolchain`, `default` (no effect yet). | `workspace.blood:1-5`, `docs/guide/packages.md:36-41` |
| `package.blood` | Only `name` is required (`<=128` ASCII letters/digits/`_`/`-`/`.`). Key fields: `entry`, `deps`, `test_deps`, `caps`, `test_caps`, `grants` (standalone only; workspace grants go in `workspace.blood`), `ffi`, `version`, `src`, `batches`, `unloaded`, `toolchain` (standalone), `windows`. | `package.blood:1-7`, `docs/guide/packages.md:22-33` |
| Module / namespace | No `import` statements. `namespace a.b` applies until the next `namespace` or EOF. Public items use qualified paths (`p.thing`); `@prelude` items (`Vec`, `Box`, `Option`, `Result`, `Map`, `Set`, `Ordering`, `NotFound`, `Eq`, `Copy`, `Storable`, `Shared`, `Mutex`, `Atomic`) resolve bare. | `skills/blood/references/language.md:7-13`, `docs/guide/language.md:3` |
| Visibility | Write `pub` on exported items/fields and `priv` on hidden items/fields. Bare items still resolve as public today, pending a planned flip (`flip-visibility` is reserved and disabled). `priv` free fns are callable by bare name from sibling files in the same `(pkg, ns)`; `priv fn Type.method` is file-local only. | `AGENTS.md:12`, `skills/blood/references/language.md:35-62`, `docs/guide/upgrading.md:57-58` |
| External `pkg/*` consumption | No central registry. `blood pkg add <name>` adds `Dep { name: "<name>", source: .Blood }`, which locks to `refs/tags/vX.Y.Z` of the compiler version (`@ref`/`--tag`/`--branch`/`--rev` refused on `.Blood`). Between releases, pin `.Git { url: "https://github.com/anomalyco/blood.git", rev: "<40-hex>", path: "pkg/<name>" }`. Fetched deps go into `~/.cache/blood/v1/pkgs` (not copied into checkout) and are locked by `package.lock`. | `docs/guide/packages.md:25,45-64,83`, `docs/blood-defaults.md:112-122` |
| Capabilities & `grants` | Fetched packages start with **zero** capabilities and **no FFI**. Direct deps need `Dep { caps: [...] }` (and `allow_ffi: true`, `allow_callbacks: [...]`). Transitive deps needing caps/FFI require root `Grant { via: ["direct", "transitive"], caps: [...], allow_ffi: true }` (one `Grant` per target). `allow_ffi: true` is **trusted native code**, not a sandbox. | `docs/guide/packages.md:26-30`, `docs/blood-defaults.md:101-125`, `.github/SECURITY.md:32` |
| Toolchain pinning | `toolchain: "0.0.25"` in `workspace.blood` or standalone `package.blood`. `blood toolchain use/install/default/list`. `BLOOD_TOOLCHAIN=X.Y.Z` or `local` overrides. Minimum pin is `0.0.23` in v0.0.23–v0.0.25 (`0.0.26` in pending `v0.0.26`). | `docs/guide/packages.md:66-78`, `releases/v0.0.23.md:19`, `releases/pending/v0.0.26.md:23` |
| Cache location (v0.0.23+) | Moved out of `<repo>/.blood/` to `~/.cache/blood/v1/ws/<key>/f36/` (`BLOOD_CACHE_DIR`; `BLOOD_CACHE_MAX_GB` default 10 GiB). `blood` ships a prebuilt `std-store` (`BLOOD_STD_STORE=0` disables). | `README.md:66`, `releases/v0.0.23.md:18`, `docs/blood-defaults.md:144-147` |

### 1.2 CLI Workflow & Compile Flags

| Task | Command | Notes / Ref |
|---|---|---|
| Scaffold | `blood new [PATH] [--name PKG] [--lib \| --workspace]` | Creates project + `package.blood` (`skills/blood/SKILL.md:133`). |
| Bind / typecheck | `blood load DIR` / `blood check [PATH\|SYM...]` | Incremental; `--all-errors`, `--read-only-store`, `--frozen` (`--locked` + `--offline` in v0.0.24+) (`skills/blood/SKILL.md:134-141`, `releases/v0.0.24.md:36`). |
| Test | `blood test [TARGET...] [-k TEXT] [--all-reaching] [--list] [--dev \| --release] [--engine vm\|native] [--seed N \| --seeds N \| --fuzz N\|Ns \| --replay TOKEN] [--tag A,B] [--skip-tag A] [--timeout SEC] [--show-output]` | Defaults to `--dev` (`-O0`). Exits `2` on zero matches. `>500` reaching tests needs `--all-reaching`. `--asan`/`--tsan`/`--ubsan` (`--ubsan` checks C/Obj-C only). (`skills/blood/SKILL.md:129,137`, `docs/guide/testing.md:35-49`). |
| Build | `blood build [ENTRY] [-o OUT] [--dev] [--emit exe\|dylib\|cdylib\|staticlib\|ir] [--emit-header H] [--target TRIPLE]` | Optimizes by default (release); `--dev` disables optimization. Checked arithmetic stays **on** in both dev and release (`skills/blood/SKILL.md:138`, `skills/blood/references/language.md:394-398`). |
| Run | `blood run [--dev \| --release] [--symbols] [--target TRIPLE] [ENTRY \| FILE.blood] [-- ARGS...]` | Defaults to `--dev` (`-O0`). `pub fn main() -> u8` returns exit status; `std.os.args()[0]` is the **first argument**, not `argv[0]` (`skills/blood/SKILL.md:29-30,138`). |
| Lint / inspect | `blood lint [--fix [--dry-run]] [--dead]`, `blood map [PATH\|GLOB] [--sig] [--docs]`, `blood show [--sig\|--docs\|--callers] SYM` | `--json` on `lint` emits `schema_version: 1` + `findings` in v0.0.24+ (`releases/v0.0.24.md:37`, `docs/guide/upgrading.md:78-86`). |
| Packages / upgrades | `blood pkg add\|remove\|update\|lock\|fetch\|why\|info`, `blood rewrite --to X.Y.Z [--from A.B.C] [--apply]` | `blood rewrite` is Linux/macOS live-FS only (`docs/guide/upgrading.md:39-46`). |
| Platform requirements | Linux x86-64: glibc 2.27+, Clang 16+, defaults to `x86-64-v3` (AVX2/Haswell/Zen+). Set `BLOOD_CPU=generic` for older CPUs. Linux arm64: `armv8.2-a`+dotprod+LSE. Windows x64: experimental. | `README.md:54-62`, `docs/blood-defaults.md:54-79`, `docs/targets.md:9-20` |

### 1.3 Core Syntax & Semantics Gotchas (for Models New to Blood)

| Area | Rule / Gotcha | Avoid (Wrong / Retired) | Ref |
|---|---|---|---|
| Effects & layers | `fn f(x: T) -> U needs { S } fails { E }` (`-> U` before `needs`/`fails`). `provide { std.sys.Clock.Fixed } { ... }` wires layers; `std.sys.Host` is roots-only (`main`/tests) and excludes `std.os.Libc` and `std.tasks.*`. Helpers providing host services must also declare them in `needs` (`service_wiring`). | `needs`/`fails` before `-> U`; expecting `Host` to cover `Libc` or `PoolTasks` | `skills/blood/SKILL.md:33`, `skills/blood/references/language.md:246-259`, `docs/guide/effects.md:3-25` |
| Error handling | Typed `fails { E }` rows (`E` must satisfy `Discard`). `?` propagates (`Result`/`Option` when return type matches, else `fails`). `??` defaults. `try { ... } catch { E { .. } => v }`. Uncaught `main` failures print only `blood failure: <Type>` (v0.0.23+) and exit 1; traps exit 101 and **skip `defer`**. | `catch { _ => () }` (warns `SilentCatch`); expecting `defer` on traps | `docs/guide/effects.md:27-66`, `releases/v0.0.23.md:22`, `docs/guide/traps.md:17` |
| Ownership & mutability | Zero-RC, no lifetime annotations, no `unsafe` in user `.blood`. `let x = 0` is mutable by default. Params are read borrows unless `mut`/`move`; call sites repeat `mut x`/`move x` (dot-call receiver `mut` is auto). `@derive(Copy)` copies bitwise; `linear` consumes once; others are affine (move or `.clone()`). | `let mut`; `copy struct`; `@derive(Clone)` or `impl std.Clone` (refused); `f(mut g()?)` (non-place `mut` refused) | `skills/blood/references/language.md:116-143,316-326`, `docs/guide/ownership.md:12-21`, `releases/v0.0.23.md:26` |
| Views vs owners | `str` is 24B (<=23B inline SSO, heap above 23B). `s[a..b]` with `: view str` borrows zero-alloc; without `: view str` synthesis may allocate an owned `str`. `v.get(i)` and `m.get(k)` **clone**; use `v.get_view(i)` / `m.get_view(k)` (`Option<view T>`). `b.to_str()?` already owns. | `s.len` (use `s.len()`); `v.get(i)` when borrowing; `s + t` (use `s.push(t)` or `"$s$t"`); `"$u.age"` (use `"${u.age}"`) | `skills/blood/references/traps.md:130-185`, `skills/blood/references/language.md:348-365`, `docs/blood-defaults.md:33-34` |
| Collections & HashDoS | `Vec<T>`, `Map<K, V>`, `Set<T>` are prelude (no `std.collections`). `Map`/`Set`/`std.OrderedMap` are **unseeded** (deterministic, comptime-safe, **vulnerable to HashDoS**). Use `std.SecureMap<K, V>` (SipHash-1-3, `needs { std.sys.Random }`) for untrusted keys. No `Vec.first()`/`last()`/`iter()` or `Map.iter()`. | `std.Map` on untrusted HTTP/JSON keys; `for x in m` (use `m.for_each`) | `docs/blood-defaults.md:19-28`, `skills/blood/references/traps.md:116-120,257-263` |
| Enums & patterns | Single-field named variants take positional slot 0: `.Some(x)`, `.None`, `.Ok(x)`, `.Err(e)`. Bare `Some(x)`/`None` refused in expressions (`unbound_name`). `if x is .Some(v)`, `let .Some(v) = x else { return }`. Guards must be pure/read-only. | `Option.Some { value: x }`; positional `..` (`Pt(a, ..)` refused); range patterns | `skills/blood/SKILL.md:31,34`, `skills/blood/references/language.md:175-184,218-221`, `skills/blood/references/traps.md:254-256` |
| Closures & traits | Canonical syntax (v0.0.17+): `{ x => x.ok }`, `A -> B`, `retry() { ... }`. Stored `fn(T) -> R` **cannot capture, `needs`, or `fails`**. No `dyn` trait objects, no associated types, no generic trait methods, no blanket `impl<T> Trait for T`, no arithmetic operator overloading, no `as` casts (use `x.to_u64()`, which **never traps** and wraps; floats saturate with NaN -> `0`). | `\|x\| ...` (legacy); storing capturing closures; `x as u64` | `skills/blood/references/language.md:269-310,331-334,400-415`, `docs/guide/traps.md:20,40-44` |
| Comments & syntax | `//` and `///` only (`/* */` refused). No trailing `;` needed. One stmt/line. `region`, `recur`, `test` are keywords (`r#region`, `r#test`). Char literals `'a'`/`'\n'` take slot integer type (no `b'x'`). `b"AB"` is `[u8; 2]`. | `/* */`; `b'x'`; `u64::MAX` (use `std.u64.MAX`) | `skills/blood/SKILL.md:35-38,119`, `skills/blood/references/traps.md:37-38` |
| Loops & arithmetic | `loop (i: u64 = 0) { ... continue(i + 1) }`. No guaranteed tail-call elimination. `+ - *`, unary `-`, shifts, `/`, `%` are **checked** even in release (`@overflow(wrap)` opts out of `+ - *` and unary `-` and masks shift counts; `/ 0` and `MIN / -1` still trap). | `recur(...)`; unbounded mutual recursion | `skills/blood/references/language.md:203-216,392-398`, `skills/blood/references/traps.md:104-106` |
| FFI & C interop | `extern service`, `@export`, `@c_fn`, `std.os.Libc` require `ffi: Ffi { symbols: [...] }` in `package.blood`. Buffers free after **last use**, not block end — keep C-held ptrs alive with `defer keep(v)`. `std.Unsafe` is restricted to `std`, compiler, and local `ffi` packages (fetched deps cannot use `std.Unsafe` even with `allow_ffi: true`). | Assuming `Vec`/`str` stays live for C after last Blood use | `docs/guide/ffi.md:1-38`, `.github/SECURITY.md:30` |

---

## 2. Standard Library (`std/`) & Bundled Packages (`pkg/`) Inventory

### 2.1 Cohors-Critical Capabilities

| Area | Path(s) | Caps / FFI | Maturity | Key APIs | Gaps / Caveats |
|---|---|---|---|---|---|
| **HTTP server** | `pkg/http` (`pkg/http/server/app_service.blood`, `pkg/http/server/server.blood`) | `Clock, Fs, Net, Process, Random, Scheduler` (pure Blood + `html`, `schedule`, `tls`, `tls.io`) | Solid / actively developed | HTTP/1.1 & HTTP/2 (`H2Socket`, `accept_tls`), `@derive(http.Api)` / `@derive(http.Route)` codegen, `http.App` layer + `RouterBuilder`, `http.serve(port)` (defaults to `127.0.0.1` / `LOOPBACK`, `server.blood:63`, `app_service.blood:845`), `serve_with` / `serve_on_signals`, `BoundServer.bind`/`bind_unix`, query helpers (`http.query_text`, `parse_query_pairs`, `query_struct`), `ClientHeaders.get`/`get_bytes`, forms, cookies, `sse_writer` (`text/event-stream` + Datastar frames), WebSocket, Linux `io_uring` `Exchange` servers, OpenAPI generation, `http.Call.Loopback` in-memory tests. | **Unaudited TLS/crypto** (WebSocket handshakes use `std.crypto` even without TLS, `pkg/http/README.md:6`). **Any runtime trap in a handler kills the whole server process (exit 101, skips `defer`/drain)** (`pkg/http/README.md:166`). No `h2c` Upgrade, no CONNECT tunnel, no transparent decompression (`pkg/http/README.md:201`). Head default 8 KiB / 32 headers (`pkg/http/README.md:174`). |
| **HTTP client** | `pkg/http` (`pkg/http/client/`), `pkg/http/tls/`, `pkg/http/h3/` (early) | Same (`http.tls` omits FFI; `http.h3` uses `quic` FFI) | Solid (H1/H2); `http.h3` early | `http.Client.Host`, `ClientFetch` (single-hop), `Client.Reactor` (pooling + streaming), `Client.Stub` (test double), `ClientTimeout` (`connect_ms`, `headers_ms`, `idle_ms`, `total_ms`), `execute_with_redirects`, `execute_with_retry`, `HttpStream` (streaming bodies + WHATWG SSE + `CancelToken`), `WsConn.connect`. Default denies cleartext `http://` and private IPs unless `allow_http: true` / `allow_private_ips: true`. | **Unaudited TLS 1.3** (`pkg/tls/README.md:3-5`). `ClientFetch` is single-hop, no pooling (`pkg/http/README.md:61`). H2 client dialer is IPv4-only; sync `HostLookup` outside deadline (`pkg/http/README.md:184`). TLS 1.3 only (no TLS 1.2, no OCSP/CRL revocation, no resumption/0-RTT, no client certs) (`pkg/tls/README.md:41-42`). |
| **TLS** | `pkg/tls`, `pkg/tls/io`, `pkg/tls/openssl` (early, dev/v0.0.26) | `pkg/tls`: `Fs` (for `TlsRoots` only); `tls.io`: `Fs, Net`; `tls.openssl`: `Fs, Random, ffi` | **UNAUDITED / Pre-alpha** | Sans-I/O TLS 1.3 + X.509 path validation (`TlsHandshake`, `Session`, `TrustStore.system`, `ServerIdentity.from_pem`). | **Do not use in production** (`.github/SECURITY.md:41-52`, `pkg/tls/README.md:3-5`). `x509-limbo` has 21 `false_accept` xfails (`pkg/tls/README.md:160-163`). Only `http.HttpStream` can swap TLS layers (`http.Tls`); `ClientFetch`, `Client.Reactor`, `H2Socket`, `accept_tls`, `pg` call `pkg/tls` directly (`pkg/tls/README.md:107-110`). `tls.openssl` exists in `dev`/`v0.0.26` (`pkg/README.md:57`). |
| **JSON & JSONL** | `std/json.blood`, `std/json/{cursor,dom,emit,encode,framer,parse,patch,schema,value,writer}.blood` | Pure (`caps: []`) | Mature (in `std`) | Strict RFC 8259. `@derive(std.Json)` (`encode<T>`, `decode<T>`, `rename_all`, `default`, `flatten`, `omit_empty`, `deny_unknown_fields`). `std.json.Value` DOM (`get_view`/`at_view` borrow; `get`/`at` clone). Zero-copy `Cursor` pull parser. **`std.json.Framer`** (`framer.blood:1-120`): incremental streaming framer for arbitrary chunks, concatenated JSON, and **NDJSON/JSONL** (`ValueSpan.Chunk` zero-copy or bounded `ValueSpan.Buffered`). `Writer` for streaming emit, `format_pretty*`, JSON Patch, schema helpers. | No built-in typed JSONL-file wrapper, but `std.io.FdLineReader` + `std.json.decode<T>` or `std.json.Framer` covers it cleanly. Watch `Value.get`/`at` silent-clone trap (`skills/blood/references/traps.md:159-167`). In `v0.0.26`, `json.Pull` rejects fused tails (`releases/pending/v0.0.26.md:24`). |
| **SQLite (`bsqlite` + `sql`)** | `pkg/bsqlite`, `pkg/bsqlite/cabi`, `pkg/sql`, `pkg/sql/sqlite` | `Clock, Fs, Stdio` (pure Blood; zero FFI unless `bsqlite.cabi`) | Surprisingly capable, still pre-alpha | **100% pure-Blood SQLite 3 engine** (`pkg/bsqlite/README.md:3`). Real `.db` files + WAL writer + rollback journal reader, `BEGIN/COMMIT/ROLLBACK`, savepoints (up to 64), `RETURNING`, upserts, triggers, views, FKs, `ALTER TABLE`, `VACUUM`, `json_each`/`json_tree`, **FTS5** (content-bearing, contentless, external-content; `[porter] [unicode61]`). `sql.sqlite` adds `sql.Db` trait, `@derive(sql.Row)`/`@derive(sql.Table)`, `sql"..."` bound interpolation, `sql.migrate` with checksums, pooled WAL readers + serialized writer, LRU stmt cache. | **No** `WITH RECURSIVE`, `RIGHT`/`FULL`/`NATURAL` joins, `ATTACH`/`DETACH`, `ANALYZE`, `EXPLAIN`, `REGEXP`, custom collations, `json_group_array`/`json_group_object`/`jsonb_*`, UTF-16 (`pkg/bsqlite/README.md:45`). **WAL frame limit: 262,144 frames** (~1 GiB at 4 KiB pages) before checkpoint (`pkg/bsqlite/README.md:57`). `sql.sqlite.Open` defaults to `synchronous = NORMAL` (power-loss can lose recent commits; run `PRAGMA synchronous = FULL` to flush) (`pkg/sql/README.md:201`). **Fixed zero hash key** by default (HashDoS risk on untrusted data; use `*_with_key`) (`pkg/bsqlite/README.md:39`, `pkg/sql/README.md:202`). `PRAGMA foreign_keys` defaults OFF in raw `bsqlite` (ON in `sql.sqlite`). Stopped clock (2026-12-15) in raw `bsqlite` unless `set_clock_wall_ns` called (`pkg/bsqlite/README.md:24-34`). |
| **JSON-RPC 2.0** | `pkg/jsonrpc` | Pure (`caps: []`, `deps: []`) | `early` | Transport-independent, zero-alloc borrowed views (`RequestView`, `ResponseView`, `IdView`), owned envelopes, strict RFC 8259 + JSON-RPC 2.0 (`-32700` vs `-32600`, duplicate envelope keys, batches), `Server<H>` + `ResultWriter`, `Client` + `BatchBuilder`. | Sync, sans-I/O only — caller owns framing (`Content-Length`, newline, HTTP, WS), async scheduling, cancellation, timeouts. Numeric `Id` restricted to `i64` (`pkg/jsonrpc/README.md:70-76`). |
| **MCP** | `pkg/mcp`, `pkg/mcp/stdio` | `mcp`: pure (`caps: []`); `mcp.stdio`: `Stdio` | `early` | Sans-I/O `mcp.Session` (no hidden callbacks; yields `mcp.Event` to caller loop). Supports `2025-06-18`, `2025-11-25`, and `2026-07-28`. Tools (`inputSchema`, `outputSchema`, `structuredContent`), resources, templates, prompts, pagination, cancellation, progress, logging, `*/list_changed`. `mcp.stdio.Runner` handles bounded newline framing + `BrokenPipe` without `SIGPIPE` (`pkg/mcp/README.md:14-79`). | **No HTTP/SSE MCP transport** bundled (only `mcp.stdio`). Out of scope for `2026-07-28`: `subscriptions/listen`, `input_required`, `tasks`, non-object `structuredContent`/`outputSchema` (`pkg/mcp/README.md:56-58`). Schema validation checks top-level `"type":"object"` only (`pkg/mcp/README.md:64-65`). |
| **CLI parsing** | `std/cli/` | Pure (`caps: []`) | Mature (in `std`) | `@derive(cli.Command)` on structs (options/flags/positionals) and enums (subcommands), `cli.RawOperand`, `std.path.OsPath`, `cli.parse_bytes`, help/usage/completions generation (`std/cli/lib.blood:1-25`). | Composes via `Option<T>`, `Vec<T>`, `(A, B)`. Note `std.os.args()[0]` is first arg, not program name (`skills/blood/SKILL.md:30`). |
| **Env vars & stdio** | `std/sys/host.blood`, `std/sys/env.blood`, `std/io/lib.blood` | `Env`, `Stdio` (in `Host`) | Mature (in `std`) | `std.sys.Env.{var, var_bytes, vars_bytes, arg, arg0_bytes, arg_bytes, hostname}`, `Env.Snapshot`, `Env.Test`/`TestControl`. `Stdio.{read_in, read_all_bytes, write_out, write_out_no_sigpipe, eprintln}`, `StdinLineReader`, `StdoutWriter`. | `EnvSys` (`getenv`) is not `shareable`; prefer `Env.Snapshot` across threads (`std/sys/host.blood:41-44`). `Env.var` returns `None` on non-UTF-8 (`std/sys/host.blood:10-12`). |
| **Filesystem, atomic write & locking** | `std/sys/fs.blood`, `std/sys/fs/lock.blood`, `std/io/lib.blood`, `std/path.blood` | `Fs` (in `Host`) | Mature (in `std`) | `read`, `read_text`, `read_into`, `write`, `write_text`, **`Fs.write_atomic`** (exclusive temp + rename, no `fsync`), **`Fs.write_durable`** (temp + `write_all` + `sync` + close + rename + `sync_dir_os`), `std.os.save_atomic` (preserves `0777` mode), `Fs.mmap_ro_*`, `std.os.remove_all`. **Locking:** `Fs.lock_path`, `Fs.try_lock_path`, `Fs.lock_path_within` (sibling sentinel `<dir>/.<leaf>.lock` with `flock` `Shared`/`Exclusive`, linear `Fs.Lock`, `std/sys/fs/lock.blood:1-210`). Streaming `std.io.FdLineReader` (`std/io/lib.blood:216-360`). | `Fs.write_atomic` omits `fsync` (`fs.blood:1451-1456`); use `write_durable` or `save_atomic` for power-loss durability. Sentinel locking is cooperative and adds 6 bytes to leaf name (`lock.blood:39-44`). |
| **Child processes** | `std/sys.blood`, `std/sys/process.blood`, `std/sys/process/spawn.blood`, `std/sys/process/capture.blood` | `Process` (in `Host`) | Mature (in `std`) | `std.sys.command(prog)`, `arg`, `timeout`, `Process.run_status`/`run`, `run_bytes(cmd, limit)` (bounded capture + kill on overflow), `run_batch`/`run_argvs` (process-group kill on timeout), `spawn_io` (streaming stdin/stdout/stderr, doesn't wait), `ReadPipeChild`, `Process.kill(pid, sig)`, `Process.pid()`, `Process.self_path()`, `ignore_sigpipe()`. Uses `posix_spawn` on POSIX. | `run_batch` / `spawn_io` check `allows_native_spawn()` (only `SystemProcess`, cannot be spoofed by custom layers, `std/sys.blood:528-538`). |
| **Signals & timers** | `std/sys/signals.blood`, `std/sys/timer_heap.blood`, `std/sys/poll.blood` | `Signals`, `Poll`, `Clock` (in `Host`) | Mature (in `std`) | `Signals.open([.Int, .Term, .Hup, .Quit, .Usr1, .Usr2])` (`signalfd` on Linux, `kqueue EVFILT_SIGNAL` on Darwin; refcounted table + `WatchedSpawn` cleanup). `TimerHeap` (4-ary min-heap, `O(1)` peek, no `timerfd` overhead) integrates with `Poll.wait_timers`. `Poller` (`epoll_pwait2`/fallback on Linux, `kqueue` on Darwin, `Waker` via `eventfd`/`EVFILT_USER`). | On Linux, open `SignalWatcher` **before** spawning worker threads so `sigprocmask` blocks watched signals on workers (`signals.blood:53-56`). |
| **Concurrency** | `std/tasks.blood`, `std/sync/`, `std/sys/thread.blood`, `std/sys/uring.blood` | `Tasks` (`PoolTasks` **not** in `Host`), `Threads` (`Cap.Scheduler`, **not** in `Host`) | Solid; VM vs native differences | Structured concurrency: `scope`, `scope(max_concurrency = N)`, `fork` (linear `Task<T, E>`), `all`, `race`, `race_ok`, `with_timeout`, `CancelToken`/`CancelSource`, `par_map`, `par_for`, `par_for_chunks_mut`. Sync: `Atomic<T>`, `Mutex<T>`, `Shared<T>` (linear atomic-RC), `Channel<T>`/`Sink<T>` (MPMC), `WaitFlag`, `Semaphore`, `Latch`, `Barrier`, `SingleFlight`. Dedicated OS threads: `std.sys.Thread.spawn` (requires zero-capture entry + stateless `shareable` services, `thread.blood:9-15`). Linux `io_uring` (`Uring.open` falls back to `None` -> `Poll` if blocked by seccomp/kernel, `uring.blood:6-9`). | **No `async`/`await` syntax** — uses structured scoped tasks + OS thread pool (`PoolTasks`) + readiness polling (`Poll`/`Uring`). `Tasks.Deterministic` simulates virtual time/sleeps only on `--engine vm`, **not** native (`docs/guide/concurrency.md:5-7`). `Semaphore.acquire`/`Latch.wait`/`Barrier.wait` ignore scope cancellation (`docs/guide/concurrency.md:14`). |
| **Linux / OS interop** | `std/os/`, `std/sys/unix.blood`, `pkg/watch`, `pkg/walk`, `pkg/pty` | `std.os.Libc` (needs `ffi: Ffi {}`, **not** in `Host`), `std.sys.Unix` (in `Host`) | Good for POSIX/sockets; **no D-Bus** | `std.sys.Unix.Live`: `listen`, `listen_with_mode` (atomic umask-free mode), `connect`, `accept`, `pair`, `pair_nonblocking`, `peer` (uid/gid/Linux PID via `SO_PEERCRED`). Raw `std.os.{Fd, DirFd, Errno, mmap_ro, ktls}`, `std.ffi.{CStr, Ptr, MutPtr}`, `extern service` C FFI, `@derive(abi.C)`. `pkg/walk` (`.gitignore`-aware), `pkg/watch` (inotify/FSEvents), `pkg/pty` (PTY). | **No `libdbus` / `sd-bus` package** in `std/` or `pkg/`. The only D-Bus usage in the repo is optional AT-SPI accessibility C code in `pkg/ui/linux/a11y_linux.c:1-15` (`optional=dbus-1` in `pkg/ui/package.blood:46`, and `UI_CAP_A11Y` is gated off). **No Wayland protocol package** for apps — Wayland lives only as C shell glue in `pkg/ui/linux/`. |
| **Logging & observability** | `pkg/log`, `pkg/metrics` (early), `pkg/otel*` (early) | `pkg/log`: `Clock, Env, Fs, Stdio` | `log` solid; `metrics`/`otel` early | `std.Log` service; `pkg/log` provides `Ring`, `Stderr`, **`File` (append-mode JSONL sink with rotation)**, `Filter`, `With`, `SpanTracker` (`pkg/log/README.md:9-15`). | `otel.http` replaces `log.otlp` in pending `v0.0.26` (`releases/pending/v0.0.26.md:26`). |
| **Config & data** | `pkg/config`, `pkg/toml`, `pkg/yaml` (early), `pkg/csv`, `pkg/md`, `pkg/regex`, `pkg/kv`, `pkg/cache` (early), `pkg/schedule`, `pkg/ratelimit` (early), `pkg/pool`, `std.compress` | Mostly pure (`config`: `Env, Fs`; `kv`: `Fs`; `schedule`: `Clock`) | Mixed (see `early` tags) | dotenv+TOML (`config`), comment-preserving TOML (`toml`), Markdown (`md`), regex, embedded KV (`kv`), retry/backoff/5-field cron (`schedule`), gzip/deflate/zstd (`std.compress`). | `kv` SST v4 breaks v3 in pending `v0.0.26` (`releases/pending/v0.0.26.md:22`). `pkg/config` TOML arrays changed in v0.0.24 (`releases/v0.0.24.md:39`). |
| **Testing** | Built-in `test`, `std/test.blood`, `std/test/`, `std/sim/`, `pkg/verify` | Inferred in tests; `TempDir` needs `Env, Fs` | Strong | Inline `test "..." { ... }` and `*_tests.blood`. Seeded `(seed: u64)` & shrinking tape `(seed: u64, mut t: std.Tape)` property tests. `std.sys.MemFs`, `Clock.{Fixed,Test}`, `Env.Test`, `Stdio.Capture`, `std.sim.NetEnv`, `std.r#test.TempDir`, `http.Client.Stub`, `http.Call.Loopback`, `tui.TestApp`, `ui.FakeShell`. `pkg/verify` adds model checking (`explore`, `liveness`, `conform`, `linearizable`). | Zero matches exits `2`. `dbg(expr)` fails `dbg_in_external` in external deps (`skills/blood/references/language.md:90`). `str.clear()` demotes `Pure` tests to uncacheable `HostEffectful` (`skills/blood/references/traps.md:224-228`). Fibers/tapes/`--fuzz`/`--trace` require `--engine vm` (`docs/guide/testing.md:40`). |
| **UI / GPU / TUI** | `pkg/ui`, `pkg/ui/app`, `pkg/ui/web`, `pkg/gpu`, `pkg/tui`, `pkg/terminal`, `pkg/vt` | `ui`: `ffi` (`wgpu-native` v29, Wayland/XCB/xkb/FreeType/HarfBuzz/Fontconfig on Linux); `gpu`: pure (`caps: []`); `tui`: `Env, ffi` (no C sources, via `terminal`); `ui.web`: pure (`caps: []`) | Active, Linux gaps remain | `ui`: retained GPU GUI (`draw`/`on`/`Cmds`, `ui.kit` widgets, `FakeShell` headless tests). `gpu`: pure-Blood WebGPU-style primitives (`RowLayout`, `LeaseTracker`, `FrameRing`, `CacheKey`, `Gpu.Sim`, `@budget(max_heap_allocs: 0)`). `tui`: whole-cell integer retained-frame TUI over `terminal` (`VList`, `kit/`, `TestApp`). `ui.web`: zero-import 12-plane WASM frame snapshot + JS host modules. | **Linux `ui` needs Clang 19+, Vulkan, `wgpu-native` v29** (reserves 128+64 MiB GPU memory by default unless patched!), and Wayland/XCB/font dev headers (`pkg/ui/README.md:70-101`). On Linux: **no screen reader, no Wayland IME, no horizontal scrolling, no antialiased triangle edges** (`pkg/ui/README.md:273`). `ui.desktop` returns `Unsupported` on Linux (`pkg/ui/README.md:247`). |

### 2.2 Separate `blood-web` Repo Check

Source: `/home/ofrades/.cache/checkouts-cohors/blood-web/README.md:1-116`.

- **Status:** Explicitly warns *"experimental and very early — do not rely on it. It may change entirely or be removed without notice."* (`blood-web/README.md:3-4`).
- **Architecture:** Blood-only web framework (`pkg/web` `caps: []`, `pkg/web_build`, ~3,300 LOC dependency-free JS in `js/`). Zero-import freestanding `wasm32` islands hydrating SSR HTML across 3 tiers (Tier 0: 0 B JS/WASM; Tier 1: `blood-dom.min.js` ~10.5 KB br; Tier 2: islands, ~40–74 KB br WASM with ~25 KB br floor).
- **Shipped:** Static site builder (`web_build.Site`), build-time SSR + in-place hydration, lazy triggers (`.Load`/`.Idle`/`.Visible`/`.Interact`/`.Manual`), cross-island `broadcast`, Canvas 2D / WebGL2 / Web Audio / `AudioWorklet` command buffers, Cloudflare Worker adapter, pure SPA (`bw_mount`).
- **Not built / early:** `stream_chunk`/`Cell` holes, `LiveSession` (server-driven UI over SSE), and basic `Router` are early helpers with unit tests only. **No `web.serve` / HTTP host, no dev server, no hot reload, no resumability, no route derive** (`blood-web/README.md:30-35`). Built against `blood 0.0.23` (`blood-web/README.md:49`).

---

## 3. Honest Risks, Pre-Alpha Caveats & Breaking-Change Patterns

### 3.1 Explicit Pre-Alpha / Unaudited / Missing Items

1. **Zero backward compatibility before 1.0** (`README.md:19`, `AGENTS.md:32`): syntax, internal APIs, stdlib, packages, CLI flags, cache formats, and binary headers break routinely between minor `0.0.x` releases.
2. **Known ownership-checker gaps:** `.github/SECURITY.md:31` explicitly warns *"the ownership checker is early pre-alpha and still accepts some unsafe programs."*
3. **Unaudited crypto & TLS:** `std.crypto`, BLAKE3 in `std.hash`, `pkg/bls`, `pkg/jwt`, `pkg/kzg`, `pkg/merkle`, `pkg/secp256k1`, `pkg/tls`, `pkg/tls/io`, `pkg/http/tls` are unaudited — do not use in production. Recommendation from Blood itself: terminate TLS in front of Blood (Caddy, nginx, HAProxy, Cloudflare) or link OpenSSL (`.github/SECURITY.md:41-52`). Note also: `arm64` has no dynamic constant-time tests, `--dev` has none, and Argon2 has none (`.github/SECURITY.md:47-50`).
4. **No HTTP server trap isolation:** a runtime trap (`bounds_check`, `integer_overflow`, `utf8_boundary`, `assertion_failed`) in an `http` handler terminates the entire process with exit code `101`, skipping `defer` and graceful drain (`pkg/http/README.md:166`).
5. **No `libdbus`/`sd-bus`, no Wayland client API, no `async`/`await`, no `dyn` trait objects:** Linux desktop/system integrations beyond Unix sockets, `inotify`, PTYs, and `posix_spawn` require writing custom C wrappers + `extern service` + `ffi: Ffi { ... }`.
6. **HashDoS defaults:** `std.Map`/`Set`/`OrderedMap` (`docs/blood-defaults.md:19-28`), `bsqlite` (`pkg/bsqlite/README.md:39`), and `sql.sqlite` (`pkg/sql/README.md:202`) default to unseeded/zero hash keys.
7. **Package maturity:** packages labeled `(early)` include `jsonrpc`, `mcp`, `mcp.stdio`, `yaml`, `cbor`, `msgpack`, `html`, `cache`, `ratelimit`, `metrics`, `otel*`, `git`, `redis`, `http.h3`, `quic`, `tls.openssl`, `crypto*` (`pkg/README.md:3-141`).
8. **Environment gap:** this host currently has `blood 0.0.19` installed, while the target is `0.0.25` and the reference checkout is `dev`/`v0.0.26`. Building/testing against `0.0.25` requires installing `0.0.25` (e.g. `blood update` or `blood toolchain install 0.0.25`).

### 3.2 Breaking-Change Patterns Observed (`v0.0.23` → `v0.0.24` → `v0.0.25` → pending `v0.0.26`)

| Release | Notable Breaking / High-Churn Patterns | Ref |
|---|---|---|
| `v0.0.23` | Cache moved from `.blood/` to `~/.cache/blood/v1/ws/...`; `OLDEST_CHECKOUT_PIN` raised `0.0.20` -> `0.0.23`; `http.SafeHtml`/`HtmlBuf` moved to `pkg/html`; non-place `mut` args rejected (`invalid_inout_argument`); uncaught `main` prints type name only; `CACHE_FORMAT` 34 -> 36. | `releases/v0.0.23.md:18-30` |
| `v0.0.24` | 135 migration rules (57 `.Rename`, 78 `.Note`); breaking exhaustive enum additions (`std.sys.IoKind.NotPermitted`, `http.RequestError.PrivateAddress`, `ui.InputAction`, etc.); `--frozen` redefined; `blood lint --json` schema changed; stricter ownership on borrowed handles/slices; `http.Pool`/`FetchRequest` removed; `CACHE_FORMAT` 36 -> 37; introduced loop-body `view_escapes` regression (#8021). | `releases/v0.0.24.md:10-42` |
| `v0.0.25` | Pure patch release cut from `v0.0.24` fixing #8021 (`view_escapes`), cold-check perf, `test_caps` for `test_deps` derives, ThinLTO cold trap globals, and batched layout queries. No new breaking changes. | `releases/v0.0.25.md:3-15` |
| `v0.0.26` (pending in checkout) | **Silent pattern-match semantic break (#7118):** `{ CONST }` in patterns now binds a local instead of matching a const/variant! Drops `blood daemon`, `bytes.Writer` (`Vec<u8>`), `walk.Raw*`, `otel` moved to `otel.http`; rejects undeclared pkg refs (#8925); `sql.sqlite` missing schema becomes `Usage`; `CACHE_FORMAT` 37 -> **43**; `OLDEST_CHECKOUT_PIN` -> `0.0.26`. | `releases/pending/v0.0.26.md:19-28` |

**Takeaway for Cohors:** Expect real upgrade work on nearly every minor `0.0.x` bump (though `blood rewrite --to` automates part of it on Linux/macOS). Pin `toolchain: "0.0.25"` and `package.lock` strictly, and do not track `dev` loosely.

---

## 4. Verified Code Snippets (Blood 0.0.25 / `dev` Std & Pkg Patterns)

### 4.1 Reading a file line-by-line (bounded streaming)

Pattern verified against `std/io/lib.blood:216-336` and `std/io_tests.blood:124-159`:

```blood
fn read_lines(path: str) -> Vec<str>
    needs { std.sys.Fs }
    fails { std.sys.IoError, std.Malformed, std.io.TooLong } {
    let fd: std.os.Fd = std.sys.Fs.open(path, std.sys.OpenHow.Read)?
    let r: std.io.FdLineReader = std.io.FdLineReader.new(move fd, path, std.io.Options.default())
    defer std.io.FdLineReader.close_quiet(move r)
    let out: Vec<str> = []
    loop {
        match r.next_line()? {
            .Some(line) => { out.push(line); continue }
            .None => break,
        }
    }
    out
}
```

### 4.2 Parsing JSON (typed `@derive(std.Json)` & streaming NDJSON/JSONL)

Typed codec verified against `skills/blood/SKILL.md:78-80`, `std/json.blood:1140-1215`, `pkg/http/README.md:19-25`:

```blood
@derive(std.Json, Eq, Show)
struct Item { id: u64, name: str }

fn parse_item(raw: str) -> Item fails { std.json.Bad } {
    std.json.decode<Item>(raw)
}
```

Incremental chunked / NDJSON framing verified against `std/json/framer_tests.blood:11-31`:

```blood
let f: std.json.Framer = std.json.Framer.with_options(std.json.FramerOptions {})
match f.feed(chunk) {
    .Value { span, consumed } => {
        let bytes: [u8] = f.value(chunk, span) // zero-copy [u8] slice
        let text: str = std.bytes.to_str(bytes)?
        // advance slice by `consumed`
    }
    .NeedMore => (), // read next chunk, then call f.finish() at EOF
    .Invalid { at, reason } => (),
    .Eof => (),
}
```

### 4.3 Starting an HTTP server on `127.0.0.1`

Verified against `pkg/http/README.md:145-162` and `pkg/http/server/app_service.blood:845` (`http.serve` defaults to `LOOPBACK` = `127.0.0.1`, `pkg/http/server/server.blood:63`):

```blood
layer App.Hello: http.App {
    fn routes(mut b: http.RouterBuilder) fails { http.RouteConflict } {
        b.add(.Get, "/health", 0)?
        b.add(.Get, "/hello/{name}", 1)?
    }

    fn handle(mut req: http.Request) -> http.Response {
        if http.unmatched_response(req) is .Some(answer) { return answer }
        match req.route_id {
            1 => http.Response.text(200, "hello ${req.param(0) ?? "you"}\n")
            _ => http.Response.text(200, "ok\n")
        }
    }
}

pub fn main() -> u8 {
    provide { std.sys.Host, App.Hello } {
        try {
            http.serve(4680)?
            0
        } catch {
            std.sys.IoError { path, kind } => {
                std.sys.Stdio.eprintln("io error ($path): $kind")
                1
            }
            e => {
                std.sys.Stdio.eprintln("route error: $e")
                1
            }
        }
    }
}
```

*(For clean `SIGINT`/`SIGTERM` shutdown, use `http.listen(port)?` + `std.sys.Signals.open([.Int, .Term])?` + `http.serve_on_signals(...)`, per `pkg/http/README.md:136-143`.)*

### 4.4 Spawning a subprocess (bounded capture) & declaring C FFI

Subprocess verified against `std/sys/process_tests.blood:9-13,44-50` and `std/sys/process/spawn.blood:70-85`:

```blood
fn run_echo(msg: str) -> str needs { std.sys.Process } fails { std.sys.IoError } {
    let cmd = std.sys.command("/bin/echo")
    std.sys.arg(mut cmd, msg)
    let out: std.sys.BytesOutput = std.sys.run_bytes(cmd, 64 * 1024)?
    std.bytes.Bytes.from_vec(move out.stdout).to_str() ?? ""
}
```

*(Use `std.sys.run_batch` for timeout/process-group reaping or `std.sys.spawn_io` for streaming pipes; `std/sys/process.blood:992`, `std/sys/process/capture.blood:412`.)*

C FFI import verified against `docs/guide/ffi.md:1-15`:

```blood
// In package.blood: ffi: Ffi { symbols: ["c_symbol"] }
extern service MyLib {
    fn op(buf: [u8]) -> i32 fails { std.os.Errno } = "c_symbol"
}
```

### 4.5 Writing a `blood test` (with `MemFs` & `http.Call.Loopback`)

Verified against `README.md:77-86,193-197` and `docs/guide/testing.md:5-14`:

```blood
test "read page size from MemFs" {
    provide { std.sys.MemFs } {
        std.sys.write_text("page_size.txt", "50\n")?
        let text = std.sys.Fs.read_text("page_size.txt")?
        assert std.num.parse_u64(text.trim())? == 50
    }
}

test "property test with shrinking tape" (seed: u64, mut random: std.Tape) {
    let n = random.pick(1000)
    assert n < 1000
}
```
