/** All five original codex_app_server.rs pure authentication-boundary tests. */
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {authUrlAllowed, authRpcMethodAllowed, hasManagedCredential, accountStatusFromProbes} from '../../../../src/ai/codex-app-server.mts';
import {AiError} from '../../../../src/ai/error.mts';

test('login_url_requires_an_openai_https_host', () => {
  assert.equal(authUrlAllowed('https://auth.openai.com/authorize?opaque=1'), true);
  assert.equal(authUrlAllowed('https://chatgpt.com/auth'), true);
  assert.equal(authUrlAllowed('http://openai.com/auth'), false);
  assert.equal(authUrlAllowed('https://openai.com.evil.test/auth'), false);
  assert.equal(authUrlAllowed('https://user:pass@openai.com/auth'), false);
});
test('app_server_rpc_boundary_only_allows_authentication_methods', () => {
  for (const method of ['initialize', 'account/read', 'account/login/start', 'account/login/cancel', 'account/logout', 'getAuthStatus']) assert.equal(authRpcMethodAllowed(method), true, method);
  for (const method of ['turn/start', 'turn/steer', 'thread/start', 'model/list', 'mcp/call']) assert.equal(authRpcMethodAllowed(method), false, method);
});
test('account_status_requires_a_managed_token_not_only_a_remembered_account', () => {
  assert.equal(hasManagedCredential({authMethod: 'chatgpt', requiresOpenaiAuth: true, authToken: 'opaque-token'}), true);
  assert.equal(hasManagedCredential({authMethod: 'chatgpt', requiresOpenaiAuth: true, authToken: null}), false);
  assert.equal(hasManagedCredential({authMethod: 'api-key', requiresOpenaiAuth: true, authToken: 'opaque-token'}), false);
});
test('empty_account_probe_keeps_runtime_available_when_auth_bridge_responds', () => {
  // Preserve the ORIGINAL failed account Result, not a null-success surrogate.
  const status = accountStatusFromProbes({ok: false, error: new AiError('Provider', 'authentication')}, {
    authMethod: null, authToken: null, requiresOpenaiAuth: true,
  });
  assert.equal(status.runtimeAvailable, true); assert.equal(status.configured, false); assert.equal(status.email, null);
});
test('account_status_fails_when_both_runtime_probes_are_unavailable', () => {
  assert.throws(() => accountStatusFromProbes({ok: false, error: new AiError('TemporaryUnavailable')}, null));
});
