import path from 'path';
import fs from 'fs';
import { applyMigrations } from '../services/migrations';
import { openVerifiedStage } from './stagingContext';
import { resolveStagePaths } from './stagingPaths';
import { importLegacyTikTok } from './importTikTok';
import { legacyFingerprints, verifyLegacyTikTok } from './verifyTikTok';

const stagingPolicyVersion = 'local-staging-parity-v1';

export async function runCli(args: string[], root = path.resolve(__dirname, '../../..'), open = openVerifiedStage) {
  const [command, option] = args;
  const allowedOption = command==='stage-import' && ['--dry-run','--simulate-crash-before-checkpoint'].includes(option);
  if (!['status','stage-migrate','stage-import','stage-verify','stage-cutover-rehearsal','stage-runtime-cutover-rehearsal','stage-serving-rehearsal'].includes(command) || args.length>2 || (option && !allowedOption)) throw new Error('Usage: multiplatform status|stage-migrate|stage-import [--dry-run|--simulate-crash-before-checkpoint]|stage-verify|stage-cutover-rehearsal|stage-runtime-cutover-rehearsal|stage-serving-rehearsal');
  const stage = await open(root);
  try {
    const paths = resolveStagePaths(root,process.env.STAGING_RUN_ID);
    const save = (name: string, value: unknown) => fs.writeFileSync(path.join(paths.stageRoot,name),JSON.stringify(value,null,2));
    const sourceInstance = 'backup:'+stage.identity.backupSha256;
    if (command==='stage-migrate') {
      const before = await legacyFingerprints(stage.query);
      const applied = await applyMigrations(stage.query);
      const after = await legacyFingerprints(stage.query);
      if (JSON.stringify(before)!==JSON.stringify(after)) throw new Error('Legacy fingerprint changed during migration');
      // This profile grants local copy verification only. It is not a provider-rights decision for production.
      await stage.query(`INSERT INTO analytics_v2.source_policy_versions
        (provider,access_basis,policy_version,allowed_operations,effective_at,reviewed_at,reference)
        VALUES('tiktok_rapidapi','legacy_backup',$1,'["import","verify"]',now(),now(),
          'Local frozen backup parity rehearsal only; production source retention/access review remains required')
        ON CONFLICT(provider,access_basis,policy_version) DO NOTHING`,[stagingPolicyVersion]);
      save('multiplatform-migration-report.json',{...stage.identity,applied,legacyUnchanged:true,before,after});
      const baseline = path.join(paths.stageRoot,'multiplatform-legacy-baseline.json');
      if (!fs.existsSync(baseline)) save('multiplatform-legacy-baseline.json',before);
      console.log(JSON.stringify({...stage.identity,applied,legacyUnchanged:true}));
      return {applied};
    }
    if (command==='stage-import') {
      const policy = await stage.query(`SELECT id FROM analytics_v2.source_policy_versions WHERE provider='tiktok_rapidapi' AND access_basis='legacy_backup' AND policy_version=$1`,[stagingPolicyVersion]);
      if (!policy.rows.length) throw new Error('Run stage-migrate first');
      const before = await legacyFingerprints(stage.query);
      let fault = option==='--simulate-crash-before-checkpoint';
      const query: typeof stage.query = async (sql,params) => {
        if (fault && sql.startsWith('UPDATE analytics_v2.import_batches SET high_water')) { fault=false; throw new Error('Simulated checkpoint failure'); }
        return stage.query(sql,params);
      };
      const result = await importLegacyTikTok(query,{sourceInstance,backupSha256:stage.identity.backupSha256,policyVersionId:policy.rows[0].id,dryRun:option==='--dry-run'});
      const after = await legacyFingerprints(stage.query);
      if (JSON.stringify(before)!==JSON.stringify(after)) throw new Error('Legacy fingerprint changed during import');
      const report = {...stage.identity,sourceInstance,dryRun:option==='--dry-run',...result,legacyUnchanged:true};
      save(option==='--dry-run'?'multiplatform-dry-run-report.json':'multiplatform-import-report.json',report);
      console.log(JSON.stringify({dryRun:report.dryRun,migrated:report.migrated,unchanged:report.unchanged,rejected:report.rejected,legacyUnchanged:true}));
      if (result.rejected.length) process.exitCode=1;
      return report;
    }
    if (command==='stage-verify') {
      const baseline = JSON.parse(fs.readFileSync(path.join(paths.stageRoot,'multiplatform-legacy-baseline.json'),'utf8'));
      const report = await verifyLegacyTikTok(stage.query,sourceInstance);
      if (JSON.stringify(baseline)!==JSON.stringify(await legacyFingerprints(stage.query))) {
        report.mismatches.push({entity:'public',legacyId:sourceInstance,fields:['legacy_fingerprint_changed']}); report.passed=false;
      }
      save('multiplatform-verification-report.json',{...stage.identity,...report,legacyUnchanged:!report.mismatches.some(m=>m.entity==='public')});
      console.log(JSON.stringify(report));
      if (!report.passed) process.exitCode=1;
      return report;
    }
    if (command==='stage-cutover-rehearsal') {
      const gate = JSON.parse(fs.readFileSync(path.join(paths.stageRoot,'multiplatform-verification-report.json'),'utf8'));
      if (gate.passed!==true || gate.database!==stage.identity.database || gate.backupSha256!==stage.identity.backupSha256) throw new Error('Staging parity gate has not passed');
      const {runCutoverRehearsal} = await import('./cutover');
      const report = await runCutoverRehearsal(stage.query);
      save('multiplatform-cutover-report.json',{...stage.identity,...report,fixtureOnly:true});
      console.log(JSON.stringify(report));
      return report;
    }
    if(command==='stage-runtime-cutover-rehearsal') {
      const worker=await open(root);
      try {
        if(JSON.stringify(worker.identity)!==JSON.stringify(stage.identity)) throw new Error('Worker and control stages must match');
        const {runRuntimeCutoverRehearsal}=await import('./runtimeRehearsal');
        const result=await runRuntimeCutoverRehearsal(stage.query,worker);
        const report={...stage.identity,...result,verifiedAt:new Date().toISOString(),provider:'synthetic'};
        save('runtime-cutover-report.json',report);console.log(JSON.stringify(report));return report;
      } finally {await worker.close();}
    }
    if(command==='stage-serving-rehearsal') {
      const {runServingRehearsal}=await import('../ops/servingRehearsal');
      const report=await runServingRehearsal(stage,root);
      save('serving-reader-report.json',report);console.log(JSON.stringify(report));return report;
    }
    const verificationFile = path.join(paths.stageRoot,'multiplatform-verification-report.json');
    const previous = fs.existsSync(verificationFile) ? JSON.parse(fs.readFileSync(verificationFile,'utf8')) : null;
    const runtimeFile=path.join(paths.stageRoot,'runtime-cutover-report.json');
    const runtimeReport=fs.existsSync(runtimeFile)?JSON.parse(fs.readFileSync(runtimeFile,'utf8')):null;
    const report = { ...stage.identity, ...(previous||runtimeReport ? {capabilities:{
      ...(previous?{tiktokStagingParity:{passed:previous.passed===true && previous.database===stage.identity.database && previous.backupSha256===stage.identity.backupSha256 && !fs.existsSync(path.join(paths.stageRoot,'multiplatform-cutover-report.json')),verifiedAt:previous.verifiedAt}}:{}),
      ...(runtimeReport?{tiktokStagingRuntimeCutover:{passed:runtimeReport.status==='passed'&&runtimeReport.database===stage.identity.database&&runtimeReport.backupSha256===stage.identity.backupSha256,verifiedAt:runtimeReport.verifiedAt}}:{}),
      productionWriter:'legacy', youtubeEnabled:false,
    }} : {}) };
    console.log(JSON.stringify(report));
    return report;
  } finally { await stage.close(); }
}

if (require.main === module) runCli(process.argv.slice(2)).catch(() => {
  console.error('Multiplatform command failed; verify command and local staging artifacts');
  process.exitCode = 1;
});
