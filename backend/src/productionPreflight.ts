import type {DatabaseQuery} from './config/db';
import fs from 'fs';
import path from 'path';
import {createHash} from 'crypto';
import {assessOfflineRelease} from './ops/releasePreflight';

/** Existing legacy deployment check. Dependencies are lazy so offline v2 assessment cannot connect. */
export async function productionPreflight(env:NodeJS.ProcessEnv=process.env,query?:DatabaseQuery) {
    const {validateProductionConfig}=await import('./services/productionConfig');
    const {checkSyncSchema}=await import('./checkSyncSchema');
    const config=validateProductionConfig(env);
    if(env.EXPECTED_PUBLIC_API_URL&&config.publicApiUrl!==env.EXPECTED_PUBLIC_API_URL.replace(/\/$/,''))throw new Error('Invalid PUBLIC_API_URL: server and GitHub deployment configuration differ');
    if(env.EXPECTED_FRONTEND_ORIGIN&&!config.allowedOrigins.includes(new URL(env.EXPECTED_FRONTEND_ORIGIN).origin))throw new Error('Invalid ALLOWED_ORIGINS: production frontend is missing');
    const databaseQuery=query??(await import('./config/db')).default.query;
    await checkSyncSchema(databaseQuery);
    const ledger=await databaseQuery<{version:string;checksum:string}>('SELECT version,checksum FROM app_schema_migrations');
    const directory=path.resolve(__dirname,'../supabase/migrations');
    for(const file of fs.readdirSync(directory).filter(file=>file>='20261213000000_'&&file.endsWith('.sql'))){
        const checksum=createHash('sha256').update(fs.readFileSync(path.join(directory,file),'utf8').replace(/\r\n/g,'\n')).digest('hex');
        if(!ledger.rows.some(row=>row.version===file&&row.checksum===checksum))throw new Error(`Production migration missing or changed: ${file}`);
    }
    return config;
}

export function offlineReleasePreflight(args:string[]) {
    if(args.length!==0&&(args.length!==2||args[0]!=='--record'))throw new Error('INVALID_RELEASE_ARGUMENTS');
    let record:unknown;
    if(args.length){
        const file=args[1],stat=fs.statSync(file);
        if(!stat.isFile()||stat.size>131072)throw new Error('INVALID_RELEASE_RECORD');
        const raw=fs.readFileSync(file,'utf8');
        if(Buffer.byteLength(raw,'utf8')>131072)throw new Error('INVALID_RELEASE_RECORD');
        record=JSON.parse(raw);
    }
    return assessOfflineRelease(record);
}

if(require.main===module){
    const args=process.argv.slice(2);
    if(args[0]==='--v2-release'){
        try{const report=offlineReleasePreflight(args.slice(1));console.log(JSON.stringify(report));process.exitCode=report.ready?0:1;}
        catch{console.log(JSON.stringify({scope:'offline-production-v2',ready:false,code:'INVALID_RELEASE_RECORD',productionConnectionAttempted:false}));process.exitCode=1;}
    }else if(args.length){
        console.error('Invalid preflight arguments');process.exitCode=1;
    }else{
        void import('dotenv').then(m=>m.default.config({quiet:true,path:process.env.TIKTOK_RUNTIME_ENV_FILE||'.env',override:!!process.env.TIKTOK_RUNTIME_ENV_FILE})).then(()=>productionPreflight()).then(config=>{
            console.log(JSON.stringify({ready:true,scope:'legacy-configuration',...config}));process.exit(0);
        }).catch(error=>{
            console.error(error instanceof Error&&/^(Missing |Invalid |Production migration|SYNC_API_TOKEN|External scheduling|PUBLIC_API_URL|Production rate|Sync schema)/.test(error.message)
                ? error.message:'Production preflight failed. Check connectivity and migrations.');process.exit(1);
        });
    }
}
