# Native SQLite physical connection

`NativeConnection.open(filename, {libraryPath})` binds the public SQLite C API
through the existing pinned Koffi dependency. App selects a trusted library.
On macOS its normal source composition uses the system
`/usr/lib/libsqlite3.dylib` ABI, including dyld shared-cache delivery; it does not
copy the system library into the application. No library download, installer or
project-owned native compilation is introduced. AppStore accepts the App-owned
`sqlConnectionFactory` through its physical `Connection` port. App composition
always supplies `WorkerConnection`. An explicit
`RESEARCH_ASSISTANT_SQLITE_LIBRARY` absolute path overrides the App-selected
resource; invalid paths are rejected. Other platforms currently require that
explicit trusted resource (`SQLITE_LIBRARY_RESOURCE_REQUIRED`) until their
defaults and distribution are validated. There is no fallback to a connection
that lacks the original dynamic authorizer/scalar boundary.

The connection serializes native work and retains one asynchronous transaction
lease through its nested statements. Close stops admission, waits for accepted
work, finalizes statements and backups, closes the actual database and only then
unregisters SQL callbacks. Interrupt is disabled while physical close is running.
The backup destination is private and unused between backup initialization and
finish. Errors preserve SQLite codes and original callback causes. SQL and bound
values are excluded from public messages. The only engine-text exception is an
exact match for a previously declared fixed RAISE reason, with extended code
`SQLITE_CONSTRAINT_TRIGGER` (1811) and a step/exec/reset/finalize operation.

App builds that finite public-message catalog from its verified, owned migration
sources. The extractor recognizes complete single-quoted RAISE literals and
excludes expression messages; it must not consume external SQL, database schema
or row values. An owned SQL producer may also await `declareErrorMessages` before
executing its own fixed SQL. Declarations are bounded, copied and serialized with
the connection queue. The worker and receiving Core require the same exact
catalog membership and reject malformed or mismatched diagnostic fields. Unknown
messages retain the numeric code and operation; they never become catalog entries.
The original synthetic failure fixtures separately declare their three fixed
reasons; those test reasons are not part of App's production migration catalog.

The private prepare error may additionally carry a bounded ASCII missing-column
identifier. It is extracted immediately from `sqlite3_errmsg` while the
connection is exclusively owned, and the worker validates the same finite
shape. Arbitrary engine text is discarded. The original note reader uses this
diagnostic only for the absent `document_title` projection on deployed schemas;
other missing columns, I/O failures and damaged schemas still propagate.

Existing Core scalar producers consume `storage/sql-functions.mts`. They run
unchanged on this candidate, including the application-owned note projection
runtime, journal identity and versioned text functions. Text decoding rejects
malformed UTF-8; SQLite INTEGER, REAL, BLOB and NULL retain their physical classes,
including exact Int64, zero-length blobs and embedded NUL in TEXT values.

Koffi 2.15.2 dispatches callbacks through the isolate executing the FFI call. An
attempt to install a callback address registered in another isolate did not
preserve real BEGIN counters or the READ gate. That route is not implemented.
`WorkerConnection` now keeps the connection, all FFI calls and registered callback
slots in one SQL worker. Original scalar closures stay at their Core owner and
receive typed values over a private reply port; `receiveMessageOnPort` lets the
worker await the result without moving a function pointer or serializing code.
Original callback exceptions are retained by identity at that owner. Callbacks
cannot reenter SQL. BLOB views are copied into exact-length owned arrays before
crossing threads, so a pooled Buffer never copies unrelated bytes or detaches
the caller's storage. SQL, statements, transactions, backups and final close all
use the same physical connection. Core's mutex remains the admission authority.

Finite observations install a real authorizer on that connection. Shared counts
and READ gates run inside the SQL worker. The original observation-only timeout
sets its flag and retains the configured allow decision. Callback exceptions
still fail closed. Core callers await observer installation and clearing.

Run the synthetic tests from Workbench:

```sh
pnpm check:sqlite-connection
```

This checks all Core sources and the selected tests using Core's pinned type
environment; the root Emscripten namespace is not substituted for that package's
own declaration version. It runs the native connection and Core worker suites.
They cover original scalar producers with `trusted_schema=off`, actual BEGIN/FTS
authorizer counts and rejection, rollback, binding and cursor reuse, WAL reopen,
backup cleanup, interruption and accepted work draining before close. They also
cover declared trigger reasons, dynamic-value exclusion, unknown literals and
forged worker error rejection. These
lower-level suites retain explicit per-platform fixture library selection.
The real AppStore has executed
the complete unchanged migration chain and checksums, a gated read joined before
projection disposal, and SQL/log cold reopen. The original Core entry has also
run through finite desktop ports with this explicit resource selected. Domain
checker acceptance, historical recovery matrices and other-platform delivery
remain gates. On Darwin arm64, the actual disposable Electron bundle now passes
original Core initialization, command/persistence checks, production Web facade
calls, save-gated quit and cold reopen with the override removed. The default
resource test records the actual system version/source ID; an OS update is not
treated as the same upstream SQLite build without rerunning the relevant gates.
