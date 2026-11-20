import assert from 'node:assert/strict';
import {test} from 'node:test';
import {WorkflowInputV1Serde, type WorkflowInputV1} from '@research-assistant/workbench-backend-sdk/analysis-workflow/wire';
import {sameRule} from '../../src/runtime-plugins/literature-trace/service/analysis-workflow/review/acceptance.mts';

const wire = (value: WorkflowInputV1) => WorkflowInputV1Serde.decode(WorkflowInputV1Serde.encode(value));
function matches(left: WorkflowInputV1, right: WorkflowInputV1, expected: boolean): void {
  const a = wire(left), b = wire(right), before = structuredClone([a, b]);
  assert.equal(sameRule(a, b), expected); assert.equal(sameRule(b, a), expected);
  assert.deepEqual([a, b], before);
}

// Workbench c54f796 acceptance.rs::same_rule matches both enum variants, then the original ordinal/key.
test('candidate rules share a slot while different top-level stages never alias', () => {
  const candidate: WorkflowInputV1 = {kind: 'candidate', input: {kind: 'decode', content: '{}', evidenceKeys: []}};
  matches(candidate, {kind: 'candidate', input: {kind: 'decode', content: 'changed', evidenceKeys: ['other']}}, true);
  matches(candidate, {kind: 'paperConceptReview', input: {kind: 'inspection', inspected: true}}, false);
  matches({kind: 'portraitPaper', paperId: 'one'}, {kind: 'portraitPaper', paperId: 'one'}, false);
});

test('paper and suggestion review retain their exact nested rule discriminants', () => {
  matches({kind: 'paperConceptReview', input: {kind: 'inspection', inspected: true}},
    {kind: 'paperConceptReview', input: {kind: 'inspection', inspected: false}}, true);
  matches({kind: 'paperConceptReview', input: {kind: 'inspection', inspected: true}},
    {kind: 'paperConceptReview', input: {kind: 'paper', paperIds: []}}, false);
  matches({kind: 'suggestionReview', input: {kind: 'terminal', hasTerminalDecision: true}},
    {kind: 'suggestionReview', input: {kind: 'terminal', hasTerminalDecision: false}}, true);
  const knowledge = (ordinal: bigint): WorkflowInputV1 => ({kind: 'suggestionReview', input: {
    kind: 'knowledge', ordinal, input: {kind: 'foundationScope', invalidId: false, uniquePapers: 0n},
  }});
  matches(knowledge(9007199254740993n), knowledge(9007199254740993n), true);
  matches(knowledge(9007199254740993n), knowledge(9007199254740994n), false);
});

test('reading-unit validation slots preserve the exact original ordinal', () => {
  const reading = (ordinal: bigint, title: string): WorkflowInputV1 => ({kind: 'candidateReview', input: {
    kind: 'readingUnitValidation', ordinal, draft: {projectId: null, paperId: 'synthetic', unitKind: 'paragraph',
      title, body: 'body', provenanceKind: 'human', epistemicRole: 'observation', anchorIds: [], candidateId: 'candidate', candidateRevision: 1n},
  }});
  matches(reading(1n, 'one'), reading(1n, 'changed'), true);
  matches(reading(1n, 'one'), reading(2n, 'one'), false);
  matches(reading(1n, 'one'), {kind: 'candidateReview', input: {kind: 'inspection', inspected: true}}, false);
});

test('derived validation delegates to the original inner rule identity and retains ordinary review slots', () => {
  const provenance = (value: string): WorkflowInputV1 => ({kind: 'candidateReview', input: {
    kind: 'derivedValidation', input: {kind: 'provenance', provenanceKind: value},
  }});
  matches(provenance('human'), provenance('changed'), true);
  matches(provenance('human'), {kind: 'candidateReview', input: {kind: 'inspection', inspected: true}}, false);
  matches({kind: 'candidateReview', input: {kind: 'inspection', inspected: true}},
    {kind: 'candidateReview', input: {kind: 'inspection', inspected: false}}, true);
  matches({kind: 'candidateReview', input: {kind: 'inspection', inspected: true}},
    {kind: 'candidateReview', input: {kind: 'projectMembership', contains: true}}, false);
});
