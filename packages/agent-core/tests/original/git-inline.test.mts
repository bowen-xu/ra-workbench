// Original agent-core/src/git.rs inline tests at c54f796; source transfer only.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {decodeJsonValue, encodeJsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {GitError, GitSha, GitWorktreeSerde, canonicalizeRemoteUrl, parseLogRecords, parseStatusPorcelainV2, parseWorktreePorcelain} from '../../src/git.mts';
test('parses_branch_and_staged_unstaged_entries', () => {
  const raw = Buffer.from('# branch.head main\x001 .M N... 100644 100644 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 main.tex\x00? sections/new.tex\x00');
  const [branch, entries] = parseStatusPorcelainV2(raw);
  assert.equal(branch, 'main'); assert.equal(entries[0]?.kind, 'modified');
  assert.ok(!entries[0]?.staged && entries[0]?.unstaged); assert.equal(entries[1]?.kind, 'untracked');
});
test('rejects_unsafe_paths_and_normalizes_remote', () => {
  const raw = Buffer.from('? ../escape\0');
  assert.throws(() => parseStatusPorcelainV2(raw), cause => cause instanceof GitError && cause.code === 'Invalid');
  assert.equal(canonicalizeRemoteUrl('git@github.com:OpenAI/Codex.git'), 'github.com/openai/codex');
  assert.equal(canonicalizeRemoteUrl('https://github.com/OpenAI/Codex/'), 'github.com/openai/codex');
});
test('consumes_porcelain_rename_source_after_the_destination', () => {
  const raw = Buffer.from('2 R. N... 100644 100644 100644 1111111111111111111111111111111111111111 2222222222222222222222222222222222222222 R100 new name.tex\x00old name.tex\x00');
  const [, entries] = parseStatusPorcelainV2(raw);
  assert.equal(entries[0]?.kind, 'renamed'); assert.equal(entries[0]?.path, 'new name.tex'); assert.equal(entries[0]?.original_path, 'old name.tex');
});
test('parses_worktree_records_and_ignores_diagnostic_reasons', () => {
  const text = 'worktree /tmp/main\nHEAD 1111111111111111111111111111111111111111\nbranch refs/heads/main\n\nworktree /tmp/agent\nHEAD 2222222222222222222222222222222222222222\ndetached\nlocked by agent\nprunable stale\n';
  const worktrees = parseWorktreePorcelain(text);
  assert.equal(worktrees.length, 2); assert.equal(worktrees[0]?.branch, 'main'); assert.ok(worktrees[1]?.locked && worktrees[1]?.prunable);
});
test('parses_bounded_commit_log_records', () => {
  const raw = Buffer.from('1111111111111111111111111111111111111111\x001700000000\x00initial commit\x00');
  const commits = parseLogRecords(raw); assert.equal(commits[0]?.subject, 'initial commit'); assert.equal(commits[0]?.timestamp_unix_seconds, 1_700_000_000n);
});
test('public_worktree_serde_preserves_git_sha_identity_through_json_wire', () => {
  const value = {path: '/tmp/worktree', head: new GitSha('A'.repeat(40)), branch: 'main', bare: false, locked: true, prunable: false};
  const json = decodeJsonValue(GitWorktreeSerde.encode(value));
  assert.equal(typeof json, 'object'); assert.equal((json as Record<string, unknown>).head, 'a'.repeat(40));
  const decoded = GitWorktreeSerde.decode(encodeJsonValue(json));
  assert.ok(decoded.head instanceof GitSha); assert.equal(decoded.head.asStr(), 'a'.repeat(40)); assert.equal(decoded.locked, true);
});
