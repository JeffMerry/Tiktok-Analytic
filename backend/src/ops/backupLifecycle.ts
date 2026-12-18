import fs from 'node:fs';import path from 'node:path';import {createHash} from 'node:crypto';
export interface BackupLifetime {archive:string;sha256:string;createdAt:string;expiresAt:string;reviewer:string}
function archivePath(workspace:string,record:BackupLifetime){
 const normalized=record.archive.replace(/\\/g,'/');
 const stage=normalized.match(/^\.local\/staging-runs\/([A-Za-z0-9_-]{1,80})\/staging-postgres\/backups\//);
 const root=path.resolve(workspace,stage?`.local/staging-runs/${stage[1]}/staging-postgres/backups`:'.local/backups'),file=path.resolve(workspace,record.archive),relative=path.relative(root,file);
 if(!relative||relative.startsWith('..')||path.isAbsolute(relative)||!fs.lstatSync(file).isFile()||fs.lstatSync(file).isSymbolicLink())throw Error('BACKUP_PATH_REJECTED');
 const canonical=path.join(fs.realpathSync(workspace),path.relative(path.resolve(workspace),root));
 if(path.relative(canonical,fs.realpathSync(root))!=='')throw Error('BACKUP_PATH_REJECTED');
 const real=path.relative(fs.realpathSync(root),fs.realpathSync(file));
 if(!real||real.startsWith('..')||path.isAbsolute(real))throw Error('BACKUP_PATH_REJECTED');
 if(!/^[a-f0-9]{64}$/.test(record.sha256)||createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==record.sha256)throw Error('BACKUP_DIGEST_MISMATCH');
 return file;
}
function lifetime(record:BackupLifetime,now:Date){
 const created=Date.parse(record.createdAt),expires=Date.parse(record.expiresAt);
 const exact=(value:string,parsed:number)=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value)&&Number.isFinite(parsed)&&new Date(parsed).toISOString().slice(0,19)===value.slice(0,19);
 if(!Number.isFinite(now.getTime())||!exact(record.createdAt,created)||!exact(record.expiresAt,expires)||expires<=created||created>now.getTime()||typeof record.reviewer!=='string'||!record.reviewer.trim())throw Error('BACKUP_LIFETIME_REQUIRED');
 return expires;
}
export function verifyBackupForRestore(workspace:string,record:BackupLifetime,now=new Date()){
 if(lifetime(record,now)<=now.getTime())throw Error('BACKUP_EXPIRED');return archivePath(workspace,record);
}
/** Exact approved archive only, no recursive deletion. Retain the disposal receipt independently. */
export function disposeExpiredBackup(workspace:string,record:BackupLifetime,now=new Date()){
 if(lifetime(record,now)>now.getTime())throw Error('BACKUP_NOT_EXPIRED');
 const file=archivePath(workspace,record);fs.unlinkSync(file);return {disposed:true,sha256:record.sha256,disposedAt:now.toISOString()};
}
