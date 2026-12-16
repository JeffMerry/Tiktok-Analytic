import fs from 'fs';
import path from 'path';
import {spawn} from 'child_process';
import {randomBytes} from 'crypto';
import dotenv from 'dotenv';
import {applyMigrations} from '../services/migrations';
import {resolveStagePaths,validateStageState} from './stagingPaths';
import {openVerifiedStage,type VerifiedStage} from './stagingContext';
import {createBudgetedClient} from './liveRequestBudget';
import {runLiveTikTokSmoke} from './liveSmoke';

/** Return only a newly owned, non-symlink disposable directory under this repository. */
export function ownedLiveDirectory(root:string,runId:string,nonce:string) {
 if(!/^live-tiktok-[a-z0-9-]{1,60}$/.test(runId))throw new Error('Invalid disposable run ID');
 const paths=resolveStagePaths(root,runId);
 const parent=fs.realpathSync(path.join(root,'.local','staging-runs'));
 if(fs.lstatSync(paths.runRoot).isSymbolicLink()||fs.realpathSync(paths.runRoot).toLowerCase()!==path.join(parent,runId).toLowerCase())throw new Error('Disposable path escaped its parent');
 const owner=JSON.parse(fs.readFileSync(path.join(paths.runRoot,'live-smoke-owner.json'),'utf8'));
 if(owner.nonce!==nonce||owner.runId!==runId)throw new Error('Disposable ownership marker mismatch');
 if(fs.existsSync(paths.stateFile))validateStageState(JSON.parse(fs.readFileSync(paths.stateFile,'utf8')),paths,runId);
 return paths.runRoot;
}

function child(executable:string,args:string[],cwd:string,env:NodeJS.ProcessEnv):Promise<number> {
 return new Promise((resolve,reject)=>{
  const process=spawn(executable,args,{cwd,env,windowsHide:true,stdio:['ignore','pipe','pipe']});
  // PostgreSQL diagnostics can contain payloads; do not retain or forward child output.
  process.stdout.resume();process.stderr.resume();process.once('error',reject);process.once('close',code=>resolve(code??1));
 });
}

export async function runDisposableLiveSmoke(root=path.resolve(__dirname,'../../..')) {
 dotenv.config({path:path.join(root,'backend','.env'),quiet:true});
 if(process.env.ALLOW_TIKTOK_LIVE_SMOKE!=='1')throw new Error('Explicit live smoke opt-in is required');
 if(process.env.RAPIDAPI_HOST!=='tiktok-scraper7.p.rapidapi.com'||!process.env.RAPIDAPI_KEY)throw new Error('Expected provider credentials are not configured');
 const nonce=randomBytes(12).toString('hex'),runId='live-tiktok-'+Date.now()+'-'+randomBytes(3).toString('hex');
 const paths=resolveStagePaths(root,runId),reportRoot=path.join(root,'.local','live-smoke');
 fs.mkdirSync(reportRoot,{recursive:true});fs.mkdirSync(path.dirname(paths.runRoot),{recursive:true});
 const ledger=path.join(reportRoot,'initial-v2-live-smoke-budget.json');
 if(fs.existsSync(ledger))throw new Error('This live experiment ledger already exists; refusing another automatic run');
 const reportFile=path.join(reportRoot,runId+'-report.json');
 const env={...process.env,STAGING_RUN_ID:runId,STAGING_PORT:'55437',SYNC_SCHEDULER_MODE:'off'};
 const tsx=path.join(root,'backend','node_modules','tsx','dist','cli.mjs');
 const staging=path.join(root,'backend','src','staging.ts');
 const invoke=(action:string)=>child(process.execPath,[tsx,staging,action],root,env);
 let created=false,control:VerifiedStage|undefined,worker:VerifiedStage|undefined,budget:ReturnType<typeof createBudgetedClient>|undefined;
 let phase='prepare';
 const report:Record<string,any>={runId,startedAt:new Date().toISOString(),status:'failed',maxHttpRequests:3,schedulerMode:'off',productionDatabaseWrites:0,rawResponseFiles:0};
 try {
  fs.mkdirSync(paths.runRoot);created=true;
  fs.writeFileSync(path.join(paths.runRoot,'live-smoke-owner.json'),JSON.stringify({nonce,runId}));
  fs.copyFileSync(path.join(root,'.local','staging-runs','multiplatform-20261215-verified','staging-postgres','rehearsal-backup.json'),paths.backupPointer);
  if(await invoke('prepare')!==0)throw new Error('Disposable prepare failed');
  phase='guard';control=await openVerifiedStage(root,{runId});worker=await openVerifiedStage(root,{runId});
  if(JSON.stringify(control.identity)!==JSON.stringify(worker.identity))throw new Error('Worker identity mismatch');
  report.localPort=control.identity.port;report.seedBackupSha256=control.identity.backupSha256;
  phase='migration';report.applied=await applyMigrations(control.query);
  phase='live-sync';budget=createBudgetedClient({stateFile:ledger,limit:3,host:process.env.RAPIDAPI_HOST,username:'jjayallday',apiKey:process.env.RAPIDAPI_KEY});
  Object.assign(report,await runLiveTikTokSmoke(control.query,worker,budget));
 } catch(error) {
  report.status='failed';report.failurePhase=phase;
  const code=(error as {code?:unknown})?.code;
  report.failureCode=typeof code==='string'&&/^[A-Z0-9_]{1,40}$/.test(code)?code:'SMOKE_FAILED';
 } finally {
  if(budget)report.requests=budget.report();
  await worker?.close().catch(()=>{});await control?.close().catch(()=>{});
  report.cleanup={completed:false,liveClusterRetained:created};
  if(created) {
   try {
    const target=ownedLiveDirectory(root,runId,nonce);
    let stopped=!fs.existsSync(paths.stateFile);
    if(!stopped) {
     stopped=await invoke('stop')===0;
     if(!stopped) {
      const state=validateStageState(JSON.parse(fs.readFileSync(paths.stateFile,'utf8')),paths,runId);
      stopped=await child(path.join(process.env.POSTGRES_BIN??'C:/Program Files/PostgreSQL/18/bin','pg_ctl.exe'),['-D',state.data,'status'],root,env)===3;
     }
    }
    if(!stopped)throw new Error('Owned cluster is still running');
    // Absolute path, parent realpath, marker and state were verified before this recursive deletion.
    fs.rmSync(target,{recursive:true,force:true});
    report.cleanup={completed:true,liveClusterRetained:false};
   } catch {report.status='failed';report.cleanup={completed:false,liveClusterRetained:true,reason:'Owned disposable cluster cleanup needs attention'};}
  }
  report.completedAt=new Date().toISOString();fs.writeFileSync(reportFile,JSON.stringify(report,null,2));
 }
 return {report,reportFile};
}

if(require.main===module)runDisposableLiveSmoke().then(({report,reportFile})=>{
 console.log(JSON.stringify({...report,reportFile}));if(report.status!=='passed')process.exitCode=1;
}).catch(()=>{console.error('Live smoke preflight rejected; check explicit opt-in, provider configuration and the experiment request ledger');process.exitCode=1;});
