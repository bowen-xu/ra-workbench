import assert from 'node:assert/strict';
import {chmod, mkdtemp, mkdir, readFile, rm, writeFile, appendFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {test} from 'node:test';
import {prepareDoclingRuntime} from './prepare-docling-runtime.mts';

test('reuses an unchanged daemon and rebuilds after a source change', async t => {
  if (process.platform === 'win32') { t.skip('fake shell cargo fixture is POSIX-only'); return; }
  const root = await mkdtemp(path.join(tmpdir(), 'research-assistant-docling-cache-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  await mkdir(path.join(root, 'apps/desktop/docling-daemon/src'), {recursive: true});
  await mkdir(path.join(root, 'packages/docling-runtime/src'), {recursive: true});
  await mkdir(path.join(root, 'fake-bin'), {recursive: true});
  await writeFile(path.join(root, 'apps/desktop/docling-daemon/Cargo.toml'), '[package]\n');
  await writeFile(path.join(root, 'packages/docling-runtime/Cargo.toml'), '[package]\n');
  const source = path.join(root, 'apps/desktop/docling-daemon/src/main.rs');
  await writeFile(source, 'fn main() {}\n');
  await writeFile(path.join(root, 'packages/docling-runtime/src/lib.rs'), 'pub fn runtime() {}\n');
  const cargoCount = path.join(root, 'cargo-count');
  const cargo = path.join(root, 'fake-bin/cargo');
  await writeFile(cargo, `#!/bin/sh
count=0
if [ -f "$PWD/cargo-count" ]; then count=$(cat "$PWD/cargo-count"); fi
printf '%s\\n' $((count + 1)) > "$PWD/cargo-count"
mkdir -p "$PWD/apps/desktop/docling-daemon/target/release"
cat > "$PWD/apps/desktop/docling-daemon/target/release/research-docling-daemon" <<'DAEMON'
#!/bin/sh
printf 'research-docling-daemon 2.45.7 fp32 protocol=2 parser=123 service=456\\n'
DAEMON
chmod +x "$PWD/apps/desktop/docling-daemon/target/release/research-docling-daemon"
`);
  await chmod(cargo, 0o755);
  const originalPath = process.env.PATH;
  process.env.PATH = path.join(root, 'fake-bin') + path.delimiter + (originalPath ?? '');
  try {
    const destination = path.join(root, 'out/research-docling-daemon');
    await prepareDoclingRuntime({root, destination});
    await prepareDoclingRuntime({root, destination});
    assert.equal((await readFile(cargoCount, 'utf8')).trim(), '1');
    await appendFile(source, 'fn changed() {}\n');
    await prepareDoclingRuntime({root, destination});
    assert.equal((await readFile(cargoCount, 'utf8')).trim(), '2');
  } finally {
    process.env.PATH = originalPath;
  }
});
