import {test} from 'node:test';import assert from 'node:assert/strict';import {createFixture} from './helpers/multiplatformFixture';import {guardLegacySequences} from '../src/ops/legacySequences';
test('a misaligned shared sequence is held for maintenance without reset or public data changes',async()=>{
 const f=await createFixture();try{
  const before=(await f.query('SELECT last_value::text,is_called FROM public.videos_id_seq')).rows;
  await f.query('BEGIN');await assert.rejects(guardLegacySequences(f.query),/REQUIRES_MAINTENANCE/);await f.query('ROLLBACK');
  assert.deepEqual((await f.query('SELECT last_value::text,is_called FROM public.videos_id_seq')).rows,before);
  assert.equal((await f.query('SELECT count(*)::int n FROM public.videos')).rows[0].n,3);
 }finally{await f.pg.close();}
});
