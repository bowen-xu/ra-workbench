// Original structured_hbs_fixture/tests.rs source; no execution in source pass.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {packageArgument} from '../../../../src/app/literature-catalog-check/structured-hbs-fixture.mts';
test('fixed_mode_rejects_extra_or_arbitrary_write_arguments',()=>{
  const flag='--structured-hbs-fixture';assert.equal(packageArgument(['/controlled/package',flag]),'/controlled/package');
  for(const invalid of [['/controlled/package',flag,'/arbitrary/store'],['/controlled/package',flag,'--body=arbitrary text'],['/controlled/package',flag,'--sql=delete from anything'],['/controlled/package',flag,'--unknown-command'],['/controlled/package','--structured-hbs-fixture={"body":"arbitrary"}'],[flag]])assert.throws(()=>packageArgument(invalid),`must reject before any store or service: ${JSON.stringify(invalid)}`);
  for(const unchanged of [['/controlled/package'],['/controlled/package','--save'],['/controlled/package','--attachments']])assert.equal(packageArgument(unchanged),null);
});
