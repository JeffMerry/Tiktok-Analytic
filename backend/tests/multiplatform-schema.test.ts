import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { applyMigrations } from '../src/services/migrations';
import type { DatabaseQuery } from '../src/config/db';
const adapter = (pg: PGlite) => (async (sql: string, params?: unknown[]) => params ? pg.query(sql, params) : (await pg.exec(sql)).at(-1) ?? { rows: [] }) as DatabaseQuery;
test('foundation installs all tenant tables and migration replay is empty', async () => {
 const pg = new PGlite();
 try {
  await applyMigrations(adapter(pg));
  for (const name of ['workspaces','workspace_members','creators','platform_accounts','publications','content_groups','content_group_items','account_observations','publication_observations','ingestion_runs','account_sync_state','source_policy_versions','legacy_mappings','import_batches','writer_ownership']) {
   assert.equal((await pg.query<{name:string}>(`SELECT to_regclass('analytics_v2.${name}')::text AS name`)).rows[0].name, `analytics_v2.${name}`);
  }
  assert.deepEqual(await applyMigrations(adapter(pg)), []);
 } finally { await pg.close(); }
});

test('tenant, creator, run and metric constraints are enforced by PostgreSQL', async () => {
 const pg=new PGlite();
 const q=async(sql:string,args:unknown[]=[])=>pg.query<any>(sql,args);
 const id=async(sql:string,args:unknown[]=[])=>String((await q(sql,args)).rows[0].id);
 try {
 await applyMigrations(adapter(pg));
 const w=await id("INSERT INTO analytics_v2.workspaces(name) VALUES('A') RETURNING id");
 const w2=await id("INSERT INTO analytics_v2.workspaces(name) VALUES('B') RETURNING id");
 const creator=(workspace:string)=>id("INSERT INTO analytics_v2.creators(workspace_id,display_name) VALUES($1,'creator') RETURNING id",[workspace]);
 const c=await creator(w), c2=await creator(w), c3=await creator(w2);
 const policy=await id("INSERT INTO analytics_v2.source_policy_versions(provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference) VALUES('fixture','legacy','v1','[]',now(),now(),'fixture:approved') RETURNING id");
 await assert.rejects(q('UPDATE analytics_v2.source_policy_versions SET retention_days=100 WHERE id=$1',[policy]),/immutable/);
 await assert.rejects(q('DELETE FROM analytics_v2.source_policy_versions WHERE id=$1',[policy]),/immutable/);
 const account=(workspace:string,creator:string,platform='tiktok',handle='a')=>id("INSERT INTO analytics_v2.platform_accounts(workspace_id,creator_id,platform,current_handle,identity_status) VALUES($1,$2,$3,$4,'handle_only') RETURNING id",[workspace,creator,platform,handle]);
 const a=await account(w,c), a2=await account(w,c2,'tiktok','b'), a3=await account(w2,c3), ay=await account(w,c,'youtube');
 await assert.rejects(account(w,c3)); await assert.rejects(account(w,c));
 const pub=(workspace:string,creator:string,account:string,platform='tiktok',external='same')=>id("INSERT INTO analytics_v2.publications(workspace_id,creator_id,account_id,platform,external_publication_id,source_provider,access_basis,policy_version) VALUES($1,$2,$3,$4,$5,'fixture','legacy',$6) RETURNING id",[workspace,creator,account,platform,external,policy]);
 const p=await pub(w,c,a); await pub(w,c,ay,'youtube');
 await assert.rejects(pub(w,c,a)); await assert.rejects(pub(w,c,a3,'tiktok','other')); await assert.rejects(pub(w,c2,a,'tiktok','other')); await assert.rejects(pub(w,c,a,'youtube','other'));
 const g=await id("INSERT INTO analytics_v2.content_groups(workspace_id,creator_id,name) VALUES($1,$2,'group') RETURNING id",[w,c2]);
 await assert.rejects(q("INSERT INTO analytics_v2.content_group_items(workspace_id,creator_id,content_group_id,publication_id,matched_by) VALUES($1,$2,$3,$4,'fixture')",[w,c2,g,p]));
 const run=(account:string,mode:string)=>id("INSERT INTO analytics_v2.ingestion_runs(workspace_id,account_id,provider,source,mode,policy_version,access_basis) VALUES($1,$2,'fixture','test',$3,$4,'legacy') RETURNING id",[w,account,mode,policy]);
 const r=await run(a,'legacy_import'), r2=await run(a2,'legacy_import'), r3=await run(a,'sync');
 const statuses={views_count:'legacy_unknown',likes_count:'legacy_unknown',comments_count:'legacy_unknown',shares_count:'legacy_unknown',saves_count:'legacy_unknown'};
 const obs=(run:string,mode:string,key:string,value:string|null,status:object=statuses)=>id("INSERT INTO analytics_v2.publication_observations(workspace_id,account_id,publication_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,observation_time_basis,source_provider,access_basis,policy_version,views_count,metric_status) VALUES($1,$2,$3,$4,$5,$6,now(),now(),'legacy','fixture','legacy',$7,$8,$9) RETURNING id",[w,a,p,run,mode,key,policy,value,JSON.stringify(status)]);
 const nullableObservation=await obs(r,'legacy_import','null',null);
 const publicationDefinitions={views_count:'v1',likes_count:'v1',comments_count:'v1',shares_count:'v1',saves_count:'v1'};
 await assert.rejects(q('UPDATE analytics_v2.publication_observations SET metric_definitions=$1 WHERE id=$2',[JSON.stringify({...publicationDefinitions,unknown_count:'v1'}),nullableObservation]));
 await assert.rejects(q('UPDATE analytics_v2.publication_observations SET metric_definitions=$1 WHERE id=$2',[JSON.stringify({...publicationDefinitions,views_count:'v2'}),nullableObservation]));
 await assert.rejects(q("UPDATE analytics_v2.publication_observations SET metric_definitions='{}' WHERE id=$1",[nullableObservation]));
 assert.deepEqual((await q('SELECT metric_definitions FROM analytics_v2.publication_observations WHERE id=$1',[nullableObservation])).rows[0].metric_definitions,publicationDefinitions);
 const large=await obs(r,'legacy_import','large','9007199254740993');
 assert.equal((await q('SELECT views_count::text AS value FROM analytics_v2.publication_observations WHERE id=$1',[large])).rows[0].value,'9007199254740993');
 await assert.rejects(obs(r,'legacy_import','null',null)); await assert.rejects(obs(r2,'legacy_import','bad-run',null)); await assert.rejects(obs(r3,'legacy_import','forged-mode',null)); await assert.rejects(obs(r3,'sync','live-unknown',null)); await assert.rejects(obs(r,'legacy_import','negative','-1')); await assert.rejects(obs(r,'legacy_import','no-status',null,{}));
 await assert.rejects(obs(r,'legacy_import','null-exact',null,{...statuses,views_count:'exact'}));
 await assert.rejects(obs(r,'legacy_import','hidden-value','0',{...statuses,views_count:'hidden'}));
 await obs(r3,'sync','live','0',{views_count:'exact',likes_count:'not_returned',comments_count:'unsupported',shares_count:'hidden',saves_count:'not_returned'});
 await assert.rejects(q("INSERT INTO analytics_v2.account_sync_state(workspace_id,account_id,provider,active_run_id) VALUES($1,$2,'fixture',$3)",[w,a,r2]));
 const mapping=()=>q("INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint) VALUES($1,'restore','videos','1',$2,'hash')",[w,p]);
 await mapping(); await assert.rejects(mapping());
 await assert.rejects(q("INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint) VALUES($1,'restore','videos','cross',$2,'hash')",[w2,p]));
 await assert.rejects(q("INSERT INTO analytics_v2.legacy_mappings(workspace_id,source_instance,entity,legacy_id,target_id,source_fingerprint) VALUES($1,'restore','videos','alias',$2,'hash')",[w,p]));
 const astat={audience_count:'legacy_unknown',views_count:'legacy_unknown',likes_count:'legacy_unknown',publications_count:'legacy_unknown'};
 await q("INSERT INTO analytics_v2.account_observations(workspace_id,account_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,observation_time_basis,source_provider,access_basis,policy_version,audience_kind,metric_status) VALUES($1,$2,$3,'legacy_import','daily',now(),now(),'legacy','fixture','legacy',$4,'followers',$5)",[w,a,r,policy,JSON.stringify(astat)]);
 await assert.rejects(q("INSERT INTO analytics_v2.account_observations(workspace_id,account_id,ingestion_run_id,run_mode,observation_key,observed_at,fetched_at,observation_time_basis,source_provider,access_basis,policy_version,audience_kind,metric_status) VALUES($1,$2,$3,'legacy_import','cross',now(),now(),'legacy','fixture','legacy',$4,'followers',$5)",[w,a,r2,policy,JSON.stringify(astat)]));
 const accountDefinitions={audience_count:'v1',views_count:'v1',likes_count:'v1',publications_count:'v1'};
 assert.deepEqual((await q('SELECT metric_definitions FROM analytics_v2.account_observations WHERE account_id=$1',[a])).rows[0].metric_definitions,accountDefinitions);
 await assert.rejects(q('UPDATE analytics_v2.account_observations SET metric_definitions=$1 WHERE account_id=$2',[JSON.stringify({...accountDefinitions,audience_count:'v9'}),a]));
 await q("INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'legacy')",[w,a]);
 await assert.rejects(q("INSERT INTO analytics_v2.writer_ownership(workspace_id,account_id,writer) VALUES($1,$2,'v2')",[w,a]));
 } finally {await pg.close();}
});
