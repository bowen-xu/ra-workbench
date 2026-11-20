# Native SQLite connection candidate

`NativeConnection.open(filename, {libraryPath})` binds the public SQLite C API
through the existing pinned Koffi dependency. The caller must explicitly select
a trusted library. There is no platform-dependent production default, installer,
library download or project-owned native compilation here. AppStore continues
to use its existing driver until complete migration/recovery and delivery gates
pass.

The connection serializes native work and retains one asynchronous transaction
lease through its nested statements. Close stops admission, waits for accepted
work, finalizes statements and backups, closes the actual database and only then
unregisters SQL callbacks. Interrupt is disabled while physical close is running.
The backup destination is private and unused between backup initialization and
finish. Errors preserve SQLite codes and original callback causes without SQL or
native error text in their public messages.

Existing Core scalar producers consume `storage/sql-functions.mts`. They run
unchanged on this candidate, including the application-owned note projection
runtime, journal identity and versioned text functions. Text decoding rejects
malformed UTF-8; SQLite INTEGER, REAL, BLOB and NULL retain their physical classes,
including exact Int64, zero-length blobs and embedded NUL in TEXT values.

Koffi 2.15.2 dispatches callbacks through the isolate executing the FFI call. An
attempt to install a callback address registered in another isolate did not
preserve real BEGIN counters or the READ gate. That route is not implemented.
Callbacks and FFI calls must have the same owner. A blocking authorizer must run
inside a worker that also owns the SQL connection; never block the Core event
loop or transfer a registered pointer to another isolate. The test worker is an
isolated ownership check, not the completed Core connection-worker integration.

Run the synthetic tests from Workbench:

```sh
node --experimental-transform-types --test tests/compatibility/native-sqlite-connection.mts
```

They cover original scalar producers with `trusted_schema=off`, actual BEGIN/FTS
authorizer counts and rejection, rollback, binding and cursor reuse, WAL reopen,
backup cleanup, interruption and accepted work draining before close. The test
library path is explicit in the harness; its availability and successful probes
do not select that OS library for product delivery. Full immutable migrations,
paired journal recovery, checker integration, Electron bootstrap and portable
library resources remain acceptance gates.
