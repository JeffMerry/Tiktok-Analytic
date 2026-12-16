import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {execFileSync} from 'node:child_process';
const tools=require('../../.github/scripts/verify-release-manifest.cjs');
const {buildRelease}=require('../../.github/scripts/build-release.cjs');
const {activateRelease,extractArchive}=require('../../.github/scripts/activate-release.cjs');
const sha='a'.repeat(40),oldSha='b'.repeat(40);
function fixture(){
 const temp=fs.mkdtempSync(path.join(os.tmpdir(),'release-guard-test-')),source=path.join(temp,'source'),root=path.join(temp,'deploy'),out=path.join(temp,'out');
 for(const dir of ['backend/dist','backend/supabase/migrations','.github/scripts'])fs.mkdirSync(path.join(source,dir),{recursive:true});
 fs.writeFileSync(path.join(source,'backend/dist/app.js'),'// fixture only');fs.writeFileSync(path.join(source,'backend/dist/productionPreflight.js'),'// fixture only');
 fs.writeFileSync(path.join(source,'backend/package.json'),'{}');fs.writeFileSync(path.join(source,'backend/package-lock.json'),'{}');fs.writeFileSync(path.join(source,'backend/ecosystem.config.cjs'),'module.exports={};');
 fs.writeFileSync(path.join(source,'backend/supabase/migrations/20261213000000_fixture.sql'),'CREATE TABLE unit(id integer);');
 for(const name of ['verify-release-manifest.cjs','activate-release.cjs'])fs.copyFileSync(path.resolve(__dirname,'../../.github/scripts',name),path.join(source,'.github/scripts',name));
 const built=buildRelease(source,out,sha,{verifyGit:false}),manifest=JSON.parse(fs.readFileSync(built.manifest,'utf8'));
 for(const dir of ['runtime','archives','releases'])fs.mkdirSync(path.join(root,dir),{recursive:true});
 const environmentFile=path.join(root,'runtime','.env');fs.writeFileSync(environmentFile,'UNIT_TEST_ONLY=true\n');
 const previous=path.join(root,'releases',oldSha);fs.mkdirSync(previous);extractArchive(built.archive,previous,manifest);
 const oldManifest={...manifest,sha:oldSha};fs.writeFileSync(path.join(previous,'release-manifest.json'),JSON.stringify(oldManifest));fs.copyFileSync(built.archive,path.join(root,'archives',oldSha+'.tar.gz'));
 fs.symlinkSync(previous,path.join(root,'current'),process.platform==='win32'?'junction':'dir');
 const approvalFile=path.join(temp,'approval.json');
 const approval={...manifest,status:'operator-approved',environment:'production',mode:'legacy',reviewer:'Unit test only',approvedAt:new Date(Date.now()-60000).toISOString(),expiresAt:new Date(Date.now()+600000).toISOString(),environmentSha256:tools.hashFile(environmentFile)};
 fs.writeFileSync(approvalFile,JSON.stringify(approval));
 const calls:{command:string;args:string[]}[]=[];
 const options={root,archive:built.archive,manifest:built.manifest,approval:approvalFile,sha,publicApiUrl:'https://api.unit.com/api',frontendOrigin:'https://ui.unit.com',run:async(command:string,args:string[])=>{calls.push({command,args});},healthCheck:async()=>{}};
 return {temp,source,root,out,built,manifest,approval,approvalFile,previous,calls,options,close:()=>{if(fs.realpathSync(path.dirname(temp))!==fs.realpathSync(os.tmpdir())||!path.basename(temp).startsWith('release-guard-test-'))throw Error('Unsafe test cleanup');fs.rmSync(temp,{recursive:true,force:true});}};
}
test('manifest mismatch and altered archive fail with a nonzero standalone verifier',()=>{
 const f=fixture();try{
  for(const override of [{sha:'c'.repeat(40)},{artifactSha256:'d'.repeat(64)},{migrations:[{...f.manifest.migrations[0],checksum:'d'.repeat(64)}]}])assert.throws(()=>tools.verifyReleaseManifest(f.manifest,{...f.manifest,...override}));
  const good=execFileSync(process.execPath,[path.resolve(__dirname,'../../.github/scripts/verify-release-manifest.cjs'),f.approvalFile,f.built.manifest,f.built.archive],{encoding:'utf8'});assert.equal(JSON.parse(good).verified,true);
  fs.appendFileSync(f.built.archive,'tampered');assert.throws(()=>execFileSync(process.execPath,[path.resolve(__dirname,'../../.github/scripts/verify-release-manifest.cjs'),f.approvalFile,f.built.manifest,f.built.archive],{stdio:'pipe'}));
 }finally{f.close();}
});
test('preflight failure leaves current pointer and previous artifact intact with no PM2 call',async()=>{
 const f=fixture();try{
  await assert.rejects(activateRelease({...f.options,run:async(command:string,args:string[])=>{f.calls.push({command,args});if(command===process.execPath)throw Error('PREFLIGHT_REJECTED');}}),/PREFLIGHT_REJECTED/);
  assert.equal(fs.realpathSync(path.join(f.root,'current')),f.previous);assert.equal(f.calls.some(call=>call.command==='pm2'),false);assert.equal(fs.existsSync(path.join(f.root,'releases',sha)),false);assert.equal(fs.existsSync(path.join(f.root,'archives',oldSha+'.tar.gz')),true);
 }finally{f.close();}
});
test('wrong SHA, expired approval or wrong runtime environment never invoke install or restart',async()=>{
 for(const change of ['sha','expired','environment']){const f=fixture();try{
  const options={...f.options};if(change==='sha')options.sha='d'.repeat(40);
  if(change==='expired'){f.approval.expiresAt=new Date(Date.now()-1).toISOString();fs.writeFileSync(f.approvalFile,JSON.stringify(f.approval));}
  if(change==='environment')fs.appendFileSync(path.join(f.root,'runtime','.env'),'changed=true');
  await assert.rejects(activateRelease(options));assert.deepEqual(f.calls,[]);assert.equal(fs.realpathSync(path.join(f.root,'current')),f.previous);
 }finally{f.close();}}
});
test('valid artifact activates only after verification and retains previous payload and archive',async()=>{
 const f=fixture();try{
  const report=await activateRelease(f.options);assert.equal(report.activated,true);
  assert.equal(fs.realpathSync(path.join(f.root,'current')),path.join(f.root,'releases',sha));assert.equal(fs.realpathSync(path.join(f.root,'previous')),f.previous);
  assert.equal(f.calls[0].command,'npm');assert.equal(f.calls[1].command,process.execPath);assert.equal(f.calls[2].command,'pm2');
  assert.equal(fs.existsSync(path.join(f.root,'archives',sha+'.tar.gz')),true);assert.equal(fs.existsSync(path.join(f.root,'archives',oldSha+'.tar.gz')),true);
  assert.throws(()=>buildRelease(f.source,f.out,sha,{verifyGit:false}),/ALREADY_EXISTS/);
 }finally{f.close();}
});
test('failed post-restart health restores previous process and pointer without deleting either artifact',async()=>{
 const f=fixture();try{
  await assert.rejects(activateRelease({...f.options,healthCheck:async(releaseSha:string)=>{if(releaseSha===sha)throw Error('UNIT_HEALTH_FAILED');}}),/UNIT_HEALTH_FAILED/);
  assert.equal(fs.realpathSync(path.join(f.root,'current')),f.previous);
  const pm2=f.calls.filter(call=>call.command==='pm2'&&call.args[0]==='startOrRestart');assert.equal(pm2.length,2);assert.ok(pm2[1].args[1].startsWith(f.previous));
  assert.ok(fs.existsSync(path.join(f.root,'archives',oldSha+'.tar.gz')));assert.ok(fs.existsSync(path.join(f.root,'archives',sha+'.tar.gz')));
 }finally{f.close();}
});
test('unexpected archive entries and payload digests fail before process execution',async()=>{
 const f=fixture();try{
  f.manifest.files[0].sha256='e'.repeat(64);fs.writeFileSync(f.built.manifest,JSON.stringify(f.manifest));
  await assert.rejects(activateRelease(f.options),/RELEASE_FILES_MISMATCH/);assert.deepEqual(f.calls,[]);
  fs.writeFileSync(path.join(f.source,'unexpected.env'),'unit');
  execFileSync('tar',['-czf',f.built.archive,'-C',f.source,'unexpected.env']);
  f.manifest.artifactSha256=tools.hashFile(f.built.archive);fs.writeFileSync(f.built.manifest,JSON.stringify(f.manifest));f.approval.artifactSha256=f.manifest.artifactSha256;fs.writeFileSync(f.approvalFile,JSON.stringify(f.approval));
  await assert.rejects(activateRelease(f.options),/UNSAFE_ARCHIVE_ENTRY/);assert.deepEqual(f.calls,[]);
 }finally{f.close();}
});


test('payload changes during preflight and local deployment locks stop before PM2',async()=>{
 const f=fixture();try{
  await assert.rejects(activateRelease({...f.options,run:async(command:string,args:string[],options:{cwd:string})=>{
   f.calls.push({command,args});if(command===process.execPath)fs.appendFileSync(path.join(options.cwd,'dist/app.js'),'tampered');
  }}),/RELEASE_FILES_MISMATCH/);
  assert.equal(f.calls.some(call=>call.command==='pm2'),false);assert.equal(fs.realpathSync(path.join(f.root,'current')),f.previous);
  fs.writeFileSync(path.join(f.root,'.deploy.lock'),'unit-test-owner');f.calls.length=0;
  await assert.rejects(activateRelease(f.options),/DEPLOYMENT_ALREADY_RUNNING/);assert.deepEqual(f.calls,[]);
 }finally{f.close();}
});

test('rollback health failure is reported explicitly and preserves previous pointer',async()=>{
 const f=fixture();try{
  await assert.rejects(activateRelease({...f.options,healthCheck:async()=>{throw Error('UNHEALTHY');}}),/RELEASE_ROLLBACK_FAILED/);
  assert.equal(fs.realpathSync(path.join(f.root,'current')),f.previous);
 }finally{f.close();}
});
