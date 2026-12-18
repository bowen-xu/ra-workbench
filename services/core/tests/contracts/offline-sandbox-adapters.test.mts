import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  BubblewrapSandboxAdapter,
  FailClosedSandboxAdapter,
  ProcessError,
  SeatbeltSandboxAdapter,
  offlineSandboxAdapterForPlatform,
  type ProcessSpec,
} from '../../src/agent/process.mts';

test('Seatbelt, Bubblewrap, and Windows fail-closed offline sandbox adapters enforce isolation and never degrade to unsandboxed execution', async t => {
  const rawBase = await mkdtemp(join(tmpdir(), 'offline-sandbox-adapters-'));
  const base = await realpath(rawBase);
  t.after(async () => {
    await rm(base, { recursive: true, force: true });
  });

  const work = join(base, 'work');
  const readOnly = join(base, 'readonly');
  const protectedPath = join(base, 'protected-secret');
  await mkdir(work, { recursive: true });
  await mkdir(readOnly, { recursive: true });

  const spec: ProcessSpec = {
    program: '/bin/sh',
    arguments: ['-c', 'echo ok'],
    directory: work,
    environment: new Map([
      ['PATH', '/usr/bin:/bin'],
      ['TERM', 'xterm-256color'],
    ]),
  };

  // 1. macOS Seatbelt adapter (available vs missing)
  const seatbeltOk = new SeatbeltSandboxAdapter({
    probeExecutable: async () => '/usr/bin/sandbox-exec',
    verifyDirectoryDescriptor: false,
  });
  const macCap = await seatbeltOk.probeCapability();
  assert.equal(macCap.available, true);
  if (macCap.available) {
    assert.equal(macCap.mechanism, 'seatbelt');
  }
  const macPrepared = await seatbeltOk.prepareOfflineCommand(spec, {
    work,
    readOnly: [readOnly],
    protected: [protectedPath],
    allowSystemMetadata: false,
  });
  assert.equal(macPrepared.program, '/usr/bin/sandbox-exec');
  assert.equal(macPrepared.environment.get('HOME'), work);
  assert.equal(macPrepared.environment.get('TMPDIR'), work);
  assert.ok(macPrepared.arguments.includes(`WORK=${work}`));
  assert.ok(macPrepared.arguments.includes(`READ_0=${readOnly}`));
  assert.ok(macPrepared.arguments.includes(`PROTECTED_0=${protectedPath}`));

  // Rejects overlapping protected path or disallowed environment variables
  await assert.rejects(
    seatbeltOk.prepareOfflineCommand(spec, {
      work,
      readOnly: [readOnly],
      protected: [join(work, 'inside-work')],
      allowSystemMetadata: false,
    }),
    err => err instanceof ProcessError && err.kind === 'Invalid',
  );
  await assert.rejects(
    seatbeltOk.prepareOfflineCommand(
      { ...spec, environment: new Map([['OPENAI_API_KEY', 'secret']]) },
      { work, readOnly: [], protected: [protectedPath], allowSystemMetadata: false },
    ),
    err => err instanceof ProcessError && err.kind === 'Invalid',
  );

  // 2. Linux Bubblewrap adapter (available vs missing fail-closed)
  const bwrapOk = new BubblewrapSandboxAdapter({
    probeExecutable: async () => '/usr/bin/bwrap',
    verifyDirectoryDescriptor: false,
  });
  const linuxCap = await bwrapOk.probeCapability();
  assert.deepEqual(linuxCap, {
    available: true,
    platform: 'linux',
    mechanism: 'bubblewrap',
    binaryPath: '/usr/bin/bwrap',
  });
  const linuxPrepared = await bwrapOk.prepareOfflineCommand(spec, {
    work,
    readOnly: [readOnly],
    protected: [protectedPath],
    allowSystemMetadata: false,
  });
  assert.equal(linuxPrepared.program, '/usr/bin/bwrap');
  assert.ok(linuxPrepared.arguments.includes('--unshare-net'));
  assert.ok(linuxPrepared.arguments.includes('--die-with-parent'));
  assert.equal(linuxPrepared.environment.get('HOME'), work);

  const linuxBounded = await bwrapOk.prepareOfflineBoundedProcess({
    program: '/usr/bin/pdflatex',
    args: ['main.tex'],
    cwd: work,
  });
  assert.equal(linuxBounded.program, '/usr/bin/bwrap');
  assert.ok(linuxBounded.args.includes('--unshare-net'));

  const bwrapMissing = new BubblewrapSandboxAdapter({
    probeExecutable: async () => null,
    verifyDirectoryDescriptor: false,
  });
  const linuxMissingCap = await bwrapMissing.probeCapability();
  assert.equal(linuxMissingCap.available, false);
  if (!linuxMissingCap.available) {
    assert.equal(linuxMissingCap.reasonCode, 'linux_bwrap_missing');
  }
  await assert.rejects(
    bwrapMissing.prepareOfflineCommand(spec, {
      work,
      readOnly: [],
      protected: [protectedPath],
      allowSystemMetadata: false,
    }),
    err => err instanceof ProcessError && err.kind === 'Unsupported',
  );
  await assert.rejects(
    bwrapMissing.prepareOfflineBoundedProcess({ program: 'git', args: ['status'], cwd: work }),
    (err: unknown) =>
      err instanceof Error &&
      'reasonCode' in err &&
      (err as { reasonCode?: string }).reasonCode === 'linux_bwrap_missing',
  );

  // 3. Windows / unsupported platform adapter (fail-closed)
  const winAdapter = offlineSandboxAdapterForPlatform('win32');
  assert.ok(winAdapter instanceof FailClosedSandboxAdapter);
  const winCap = await winAdapter.probeCapability();
  assert.equal(winCap.available, false);
  if (!winCap.available) {
    assert.equal(winCap.reasonCode, 'platform_offline_sandbox_unavailable');
  }
  await assert.rejects(
    winAdapter.prepareOfflineCommand(spec, {
      work,
      readOnly: [],
      protected: [protectedPath],
      allowSystemMetadata: false,
    }),
    err => err instanceof ProcessError && err.kind === 'Unsupported',
  );
  await assert.rejects(
    winAdapter.prepareOfflineBoundedProcess({ program: 'cmd', args: ['/c', 'dir'], cwd: work }),
    (err: unknown) =>
      err instanceof Error &&
      'reasonCode' in err &&
      (err as { reasonCode?: string }).reasonCode === 'platform_offline_sandbox_unavailable',
  );
});
