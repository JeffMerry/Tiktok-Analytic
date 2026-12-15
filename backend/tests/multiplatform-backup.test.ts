import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inventory, verifyInventory, purgeExpiredRestoredData } from '../src/multiplatform/backup';
import { createFixture } from './helpers/multiplatformFixture';
import { importLegacyTikTok } from '../src/multiplatform/importTikTok';

test('inventory covers both schemas, disambiguates names and supports legacy manifests', async () => {
  const f = await createFixture();
  try {
    await f.query('CREATE TABLE analytics_v2.channels(id integer); INSERT INTO analytics_v2.channels VALUES(99); CREATE SCHEMA ignored; CREATE TABLE ignored.channels(id integer)');
    const data = await inventory(f.query);
    assert.equal(data.tables.find(t=>t.name==='public.channels')?.rows,1);
    assert.equal(data.tables.find(t=>t.name==='analytics_v2.channels')?.rows,1);
    assert.equal(data.tables.some(t=>t.name.startsWith('ignored.')),false);
    const legacy = {tables:data.tables.filter(t=>t.name.startsWith('public.')).map(t=>({...t,name:t.name.slice(7)}))};
    verifyInventory(legacy,data);
    assert.throws(()=>verifyInventory(legacy,data,true),/Unexpected restored table/);
    assert.throws(()=>verifyInventory({tables:[{...data.tables.find(t=>t.name==='public.channels')!,rows:9}]},data));
    assert.ok(data.tables.some(t=>t.name==='public.app_schema_migrations'));
  } finally { await f.pg.close(); }
});
test('restored SQL snapshot retains ledger/FKs; retention removes observation mappings and scrubs metadata safely', async () => {
  const f = await createFixture();
  try {
    await f.query(`INSERT INTO analytics_v2.source_policy_versions(id,provider,access_basis,policy_version,allowed_operations,retention_days,effective_at,reviewed_at,reference) VALUES('20000000-0000-4000-8000-000000000001','tiktok_rapidapi','legacy_backup','retained','["import","verify"]',30,'2026-01-01','2026-01-01','fixture')`);
    f.policyVersionId='20000000-0000-4000-8000-000000000001';
    await importLegacyTikTok(f.query,{sourceInstance:f.sourceInstance,backupSha256:f.backupSha256,policyVersionId:f.policyVersionId,dryRun:false});
    await f.query(`UPDATE analytics_v2.platform_accounts SET lookup_locator='manual-locator',external_account_id='cached-api-id',identity_status='verified';
      UPDATE analytics_v2.publication_observations SET expires_at='2030-01-01';
      INSERT INTO analytics_v2.content_groups(id,workspace_id,creator_id,name,notes)
        SELECT '30000000-0000-4000-8000-000000000001',workspace_id,creator_id,'Manual group','Team notes' FROM analytics_v2.platform_accounts LIMIT 1;
      INSERT INTO analytics_v2.content_group_items(workspace_id,creator_id,content_group_id,publication_id,matched_by)
        SELECT workspace_id,creator_id,'30000000-0000-4000-8000-000000000001',id,'operator' FROM analytics_v2.publications;`);
    const before = await inventory(f.query);
    const dumped = await f.pg.dumpDataDir();
    const { PGlite } = await import('@electric-sql/pglite');
    const restored = new PGlite({loadDataDir:dumped});
    const query = (async (sql:string,params?:unknown[])=> params ? restored.query(sql,params) : (await restored.exec(sql)).at(-1) ?? {rows:[]}) as typeof f.query;
    try {
      verifyInventory(before,await inventory(query),true);
      await assert.rejects(query("INSERT INTO analytics_v2.workspace_members(workspace_id,auth_issuer,auth_subject,role) VALUES('00000000-0000-4000-8000-000000000000','a','b','viewer')"));
      await purgeExpiredRestoredData(query,new Date('2027-12-01'));
      assert.equal((await query('SELECT count(*)::int n FROM analytics_v2.account_observations')).rows[0].n,0);
      assert.equal((await query('SELECT count(*)::int n FROM analytics_v2.publication_observations')).rows[0].n,0);
      assert.equal((await query("SELECT count(*)::int n FROM analytics_v2.legacy_mappings WHERE entity IN ('video_stats','channel_daily_stats')")).rows[0].n,0);
      assert.equal((await query('SELECT count(*)::int n FROM analytics_v2.publications')).rows[0].n,0);
      assert.equal((await query('SELECT count(*)::int n FROM analytics_v2.content_group_items')).rows[0].n,0);
      assert.equal((await query('SELECT notes FROM analytics_v2.content_groups')).rows[0].notes,'Team notes');
      assert.equal((await query("SELECT count(*)::int n FROM analytics_v2.legacy_mappings WHERE entity='videos'")).rows[0].n,0);
      const account = (await query('SELECT external_account_id,current_handle,identity_status,lookup_locator FROM analytics_v2.platform_accounts')).rows[0];
      assert.equal(account.external_account_id,null);
      assert.equal(account.current_handle,null);
      assert.equal(account.identity_status,'handle_only');
      assert.equal(account.lookup_locator,'manual-locator');
      verifyInventory({tables:before.tables.filter(t=>t.name.startsWith('public.'))},await inventory(query));
    } finally { await restored.close(); }
  } finally { await f.pg.close(); }
});
