// Public entry regression for original shared accounting/hooks constructors after Rust module -> ESM translation.
import assert from 'node:assert/strict';
import test from 'node:test';
import {accounting,compaction_hooks} from '@research-assistant/agent-core/context';
import * as accountingEntry from '@research-assistant/agent-core/context/accounting';
import * as hooksEntry from '@research-assistant/agent-core/context/compaction-hooks';
test('public context accounting entries retain the one estimator constructor',()=>{
 assert.equal(accounting.ContextTokenEstimator,accountingEntry.ContextTokenEstimator);
 assert.equal(accounting.ServerObservedEstimator,accountingEntry.ServerObservedEstimator);
 assert.equal(accounting.PrefillScopedEstimator,accountingEntry.PrefillScopedEstimator);
 assert.equal(Object.getPrototypeOf(accounting.ServerObservedEstimator.prototype),accounting.ContextTokenEstimator.prototype);
 assert.equal(Object.getPrototypeOf(accounting.PrefillScopedEstimator.prototype),accounting.ContextTokenEstimator.prototype);
 const plain=new accounting.Utf8JsonTokenEstimator(),observed=new accounting.ServerObservedEstimator(plain),prefill=new accounting.PrefillScopedEstimator(plain);
 assert.ok(observed instanceof accountingEntry.ContextTokenEstimator);assert.ok(prefill instanceof accountingEntry.ContextTokenEstimator);
 assert.equal(observed.estimate([],[]),plain.estimate([],[]));assert.equal(prefill.estimate([],[]),plain.estimate([],[]));
});
test('public context hook entries retain the one hook constructor and original empty-handler outcome',async()=>{
 assert.equal(compaction_hooks.CompactionHooks,hooksEntry.CompactionHooks);assert.equal(compaction_hooks.ConcurrentCompactionHooks,hooksEntry.ConcurrentCompactionHooks);
 assert.equal(Object.getPrototypeOf(compaction_hooks.ConcurrentCompactionHooks.prototype),compaction_hooks.CompactionHooks.prototype);
 const notifications:compaction_hooks.CompactionHookNotification[]=[],hooks=new compaction_hooks.ConcurrentCompactionHooks([],{notify(_id,_request,event){notifications.push(event);}});
 assert.ok(hooks instanceof hooksEntry.CompactionHooks);
 const result=await hooks.runWithContext({operation_id:'73c2cc81-c807-43d6-8aa2-ad285ebd61f4',conversation_id:'73c2cc81-c807-43d6-8aa2-ad285ebd61f4',turn_id:'73c2cc81-c807-43d6-8aa2-ad285ebd61f4',phase:'manual',model:{providerId:'test',modelId:'text',revision:null},stage:'preCompact'});
 assert.deepEqual(result,{outcome:'continue',additional_contexts:[]});assert.deepEqual(notifications,[]);
});
