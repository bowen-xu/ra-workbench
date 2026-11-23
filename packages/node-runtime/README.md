# Shared Node file-lock runtime

Core and the Docling daemon consume `@research-assistant/node-runtime/file-lock`.
The package owns the same physical lock functions and worker formerly located in
Core. It imports neither service. The former Core entry forwards these exports.

Run `pnpm build:node-runtime` from Workbench before consuming the package. Its
public entry and worker are emitted JavaScript; a packaged consumer does not
execute TypeScript from `node_modules` or build a native wrapper.

The caller owns the returned `FileHandle`. Closing it releases its lock. A
cancelled acquisition rejects its caller promptly while this owner retains the
descriptor and pending worker until they settle, then closes an abandoned result
once. `drainFileLocks()` is explicit; a Store close does not implicitly drain
unrelated operations. Nonblocking acquisition and unlock retain synchronous
syscall/errno capture. Blocking acquisition uses a bounded owned worker.

The inherited implementation targets Darwin/Linux libc flock. Current physical
verification is Darwin arm64; Linux execution and Windows LockFileEx remain
separate migration gates. This move does not claim new platform support.

`@research-assistant/node-runtime/cpu-worker` owns the explicit Node worker
boundary for serializable CPU producers. Tasks identify a module export and a
structured-clone input; started work is retained after caller cancellation,
and `drainCpuWorkers()`/`closeCpuWorkers()`/`CpuWorker.close()` wait for the
actual producer before release. Arbitrary closures are not silently treated as
worker tasks. Worker result envelopes are validated before dispatch; malformed
failure messages fail closed and still allow the started worker to drain.
