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
import { RunError } from '@research-assistant/agent-core/runner';
import { buildPlanEnvironment, decodePlan } from '../../src/agent/workspace-build-tools.mts';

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

  // prepareOfflineCommand accepts TeX hardening env vars while still rejecting secrets
  const macTexPrepared = await seatbeltOk.prepareOfflineCommand(
    {
      ...spec,
      environment: new Map([
        ['PATH', '/usr/bin:/bin'],
        ['NO_COLOR', '1'],
        ['openin_any', 'p'],
        ['openout_any', 'p'],
        ['shell_escape', 'f'],
      ]),
    },
    { work, readOnly: [], protected: [protectedPath], allowSystemMetadata: false },
  );
  assert.equal(macTexPrepared.environment.get('openin_any'), 'p');
  assert.equal(macTexPrepared.environment.get('openout_any'), 'p');
  assert.equal(macTexPrepared.environment.get('shell_escape'), 'f');

  // prepareOfflineBoundedProcess enforces default-deny writes & network (never (allow default))
  const isolatedTemp = join(base, 'iso-temp');
  const extraWrite = join(base, 'extra-out');
  const extraRead = join(base, 'extra-read');
  await mkdir(isolatedTemp, { recursive: true });
  await mkdir(extraWrite, { recursive: true });
  await mkdir(extraRead, { recursive: true });
  const macBounded = await seatbeltOk.prepareOfflineBoundedProcess({
    program: '/usr/bin/git',
    args: ['status'],
    cwd: work,
    isolatedTempDir: isolatedTemp,
    writePaths: [extraWrite],
    readPaths: [extraRead],
  });
  assert.equal(macBounded.program, '/usr/bin/sandbox-exec');
  const profileIdx = macBounded.args.indexOf('-p');
  assert.ok(profileIdx >= 0);
  const boundedProfile = macBounded.args[profileIdx + 1] ?? '';
  assert.ok(boundedProfile.includes('(deny default)'), 'bounded profile must deny by default');
  assert.ok(boundedProfile.includes('(deny network*)'), 'bounded profile must deny network');
  assert.ok(!boundedProfile.includes('(allow default)'), 'bounded profile must never allow default');
  assert.ok(macBounded.args.includes(`WORK=${work}`));
  assert.ok(macBounded.args.includes(`TEMP=${isolatedTemp}`));
  assert.ok(macBounded.args.includes(`WRITE_0=${extraWrite}`));
  assert.ok(macBounded.args.includes(`READ_0=${extraRead}`));
  const sepIdx = macBounded.args.indexOf('--');
  assert.ok(sepIdx > profileIdx + 1);
  assert.equal(macBounded.args[sepIdx + 1], '/usr/bin/git');

  const macBoundedRo = await seatbeltOk.prepareOfflineBoundedProcess({
    program: '/usr/bin/git',
    args: ['--version'],
    cwd: work,
    allowCwdWrite: false,
  });
  const roProfile = macBoundedRo.args[macBoundedRo.args.indexOf('-p') + 1] ?? '';
  assert.ok(!roProfile.includes('file-write* file-map-executable (subpath (param "WORK"))'));
  assert.ok(roProfile.includes('(allow file-read* (subpath (param "WORK")))'));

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
    writePaths: [extraWrite],
  });
  assert.equal(linuxBounded.program, '/usr/bin/bwrap');
  assert.ok(linuxBounded.args.includes('--unshare-net'));
  assert.ok(linuxBounded.args.includes('--bind-try'));
  assert.ok(linuxBounded.args.includes(extraWrite));

  const linuxBoundedRo = await bwrapOk.prepareOfflineBoundedProcess({
    program: '/usr/bin/pdflatex',
    args: ['--version'],
    cwd: work,
    allowCwdWrite: false,
  });
  assert.ok(!linuxBoundedRo.args.includes('--bind'));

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

  // 4. workspace-build-tools decodePlan & buildPlanEnvironment forward allowlisted plan.env safely
  const basePlanInput = {
    rootPath: 'main.tex',
    program: '/usr/bin/true',
    arguments: ['./main.tex'],
    path: '/usr/bin:/bin',
    readOnly: [],
    outputArtifacts: [{ field: 'pdf', sourceSuffix: '.pdf', targetName: 'result.pdf', magicPrefix: '%PDF-' }],
  };
  const legacyPlan = decodePlan(basePlanInput);
  assert.deepEqual(legacyPlan.env, {});
  const legacyEnv = buildPlanEnvironment(legacyPlan);
  assert.equal(legacyEnv.get('PATH'), '/usr/bin:/bin');
  assert.equal(legacyEnv.get('NO_COLOR'), '1');

  const hardenedPlan = decodePlan({
    ...basePlanInput,
    env: { openin_any: 'p', openout_any: 'p', shell_escape: 'f', NO_COLOR: '1' },
  });
  const hardenedEnv = buildPlanEnvironment(hardenedPlan);
  assert.equal(hardenedEnv.get('openin_any'), 'p');
  assert.equal(hardenedEnv.get('openout_any'), 'p');
  assert.equal(hardenedEnv.get('shell_escape'), 'f');
  const macBuildPrepared = await seatbeltOk.prepareOfflineCommand(
    { ...spec, environment: hardenedEnv },
    { work, readOnly: [], protected: [protectedPath], allowSystemMetadata: true },
  );
  assert.equal(macBuildPrepared.environment.get('openin_any'), 'p');
  assert.equal(macBuildPrepared.environment.get('openout_any'), 'p');
  assert.equal(macBuildPrepared.environment.get('shell_escape'), 'f');

  const luaPlan = decodePlan({
    ...basePlanInput,
    env: { openin_any: 'r', openout_any: 'p', shell_escape: 'f' },
  });
  assert.equal(buildPlanEnvironment(luaPlan).get('openin_any'), 'r');

  for (const badEnv of [
    { TEXMFCNF: '/tmp/evil' },
    { OPENAI_API_KEY: 'secret' },
    { openin_any: 'a' },
    { openout_any: 'a' },
    { shell_escape: 't' },
    'not-an-object',
  ]) {
    assert.throws(
      () => decodePlan({ ...basePlanInput, env: badEnv }),
      err => err instanceof RunError && err.code === 'ToolRejected',
    );
  }
});
