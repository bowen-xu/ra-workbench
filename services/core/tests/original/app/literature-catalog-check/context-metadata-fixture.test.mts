// Original context_metadata_fixture/tests.rs; source transferred, not executed.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {argument} from '../../../../src/app/literature-catalog-check/context-metadata-fixture.mts';
test('fixed_fresh_arguments_require_exact_key_and_never_accept_an_existing_store',()=>{
  const key='a'.repeat(64),flag='--context-metadata-fixture',request=argument(['package-root',flag,key]);
  assert.ok(request);assert.equal(request.packageKey,key);
  for(const invalid of [['package-root',flag],['package-root',flag,'A'.repeat(64)],['package-root',flag,key,'existing-store'],['package-root',`${flag}=existing-store`,key]])assert.throws(()=>argument(invalid));
  assert.equal(argument(['package-root','--metadata']),null);
});
