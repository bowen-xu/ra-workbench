// What the first model request of a session carries, for the kinds of saved submission
// Core starts by itself. Recorded before the three start flows were merged into one flow
// parameterised by the kind of submission (plan 5.18, third step): the instructions and
// the tools must not change, and a tool a selected package declares must reach each kind.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import type {JsonValue} from '@research-assistant/workbench-backend-sdk/json-wire';
import {GENERAL, NOTES} from '../../src/agent/host-instructions.mts';
import {context, digest, fixture, names, note, ownWorkspace, TOOL, type Carried} from './session-start-fixture.mts';

/** Recorded on 2026-12-04 at Core `cefa447a`, before the merge. A digest of the tools
 * covers every definition the model is offered; the names are listed beside it to name
 * what moved when one of the two differs. */
const RECORDED = {
  note: {
    system: ['b1f217bc99112db61e58d80cff4ecb23c5736126a6a89b7ad232fcd74e2fb004'],
    tools: 'db32d9afc0cd531b31cb2977f98a4649c9481c9ef6ae96a72b7a9be5b1c18557',
    names: ['research_list_sources', 'research_propose_note_rewrite', 'research_read_source', 'research_search_sources', 'research_spawn_subtask', TOOL],
  },
  context: {
    system: ['d306019cd5ad9d5e32f3f9ac07d4970b94e7bcfb30df6e4e3e7897f08bcce366'],
    tools: 'ba8756ec333d555f0876a74a0deea7a6cd226501d95c33ccedbf2f267f729225',
    names: ['research_find_sources', 'research_list_sources', 'research_read_source', 'research_search_sources', TOOL],
  },
};
/** The same for both kinds: one system message and two user messages, the frozen model. */
const REQUEST = {
  messages: 3, model: {providerId: 'deepseek', modelId: 'deepseek-v4-pro', revision: null}, maxOutputTokens: 4096, parallelToolCalls: false, reasoningEffort: null,
};

function check(first: Carried, kind: keyof typeof RECORDED, instructions: string): void {
  const recorded = RECORDED[kind];
  // The instructions are the kind's own, and everything assembled after them is as recorded.
  assert.deepEqual(first.system.map(digest), recorded.system, 'the system message changed');
  assert.ok(first.system[0]!.startsWith(instructions), 'the instructions are not those of the kind');
  assert.deepEqual(names(first.tools), recorded.names, 'the tools changed');
  assert.equal(digest(first.tools as unknown as JsonValue), recorded.tools, 'a tool definition changed');
  assert.deepEqual({messages: first.messages, model: first.model, maxOutputTokens: first.maxOutputTokens, parallelToolCalls: first.parallelToolCalls, reasoningEffort: first.reasoningEffort}, REQUEST);
  // The tool of the selected package is offered under the package's name.
  assert.ok(names(first.tools).includes(TOOL));
}

test('a note session starts with its own instructions, its tools, the source tools and the tools of the selected packages', async t => {
  check(await note(await fixture(t, true)), 'note', NOTES);
});

test('a context session starts with the general instructions, the source tools and the tools of the selected packages', async t => {
  check(await context(await fixture(t, true)), 'context', GENERAL);
});

test('a kind that composes the host tools itself is completed by the same tail over the hook workspace it brings', async t => {
  const [registered, own] = await ownWorkspace(t), offered = names(registered.tools);
  // What every kind shares reached the turn: the source tools and the tool of the selected package.
  assert.ok(offered.includes(TOOL) && offered.includes('research_read_source'), `the shared tools are missing: ${JSON.stringify(offered)}`);
  assert.deepEqual(own.system.map(digest), registered.system.map(digest), 'the system message changed');
  assert.deepEqual(names(own.tools), offered, `the tools changed: ${JSON.stringify(names(own.tools))}`);
  assert.equal(digest(own.tools as unknown as JsonValue), digest(registered.tools as unknown as JsonValue), 'a tool definition changed');
});
