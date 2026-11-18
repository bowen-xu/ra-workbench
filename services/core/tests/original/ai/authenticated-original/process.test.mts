/** Original ignored process_smoke.rs; empty disposable profile, no ambient login. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, stat, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AgentChatGptAuthentication, AuthenticationError} from '../../../../src/agent/authentication/index.mts';
import {REQUEST_TIMEOUT} from '../../../../src/ai/codex-app-server.mts';
import {object} from '../provider-original/fixture.mts';
import {bridgeForProfile} from './fixture.mts';
test('bundled_auth_bridge_accepts_protocol_and_requires_its_own_login', {skip: 'requires the prepared bundled Codex runtime; uses a disposable empty profile'}, async () => {
  const directory = await mkdtemp(join(tmpdir(), 'empty-auth-original-')); try {
    const bridge = bridgeForProfile(join(directory, 'codex'), directory); assert.ok((await stat(bridge.codexPath)).isFile(), 'prepare the bundled runtime first');
    const authentication = new AgentChatGptAuthentication(bridge); let failure: unknown; try {await authentication.acquire();} catch (error) {failure = error;}
    const held = await bridge.process.acquire(), initialized = held.value.initialized; held.release(); let emptyAccount = false;
    if (initialized) {try {const status = object(await bridge.request('getAuthStatus', {includeToken: false, refreshToken: false}, REQUEST_TIMEOUT)); emptyAccount = status.authMethod === null && status.authToken === null && status.requiresOpenaiAuth === true;} catch {}}
    const requests = bridge.nextId; await bridge.stop(); assert.ok(initialized, 'bundled app-server initialization did not complete');
    assert.ok(failure instanceof AuthenticationError && failure.kind === 'Unsupported', 'empty application profile must require managed login');
    assert.equal(requests, 4n, 'only initialize and two getAuthStatus reads are expected'); assert.ok(emptyAccount, 'ambient credentials must not become the application account');
    {const lock = await bridge.process.acquire(); try {assert.ok(!lock.value.initialized && lock.value.child === null && lock.value.stdin === null);} finally {lock.release();}}
    let restarted: unknown; try {await authentication.acquire();} catch (error) {restarted = error;}
    const lock = await bridge.process.acquire(), replacementInitialized = lock.value.initialized; lock.release(); await bridge.stop();
    assert.ok(replacementInitialized, 'replacement process must finish initialization'); assert.ok(restarted instanceof AuthenticationError && restarted.kind === 'Unsupported');
  } finally {await rm(directory, {recursive: true, force: true});}
});
