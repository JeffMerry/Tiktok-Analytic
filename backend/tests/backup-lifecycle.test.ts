import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {createHash} from 'node:crypto';
import {verifyBackupForRestore,disposeExpiredBackup} from '../src/ops/backupLifecycle';
test('backup lifetime blocks expired restore and removes only the matching approved archive',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'backup-life-unit-')),dir=path.join(root,'.local/backups');fs.mkdirSync(dir,{recursive:true});
 const file=path.join(dir,'unit.dump');fs.writeFileSync(file,'unit-only-archive');
 const record={archive:'.local/backups/unit.dump',sha256:createHash('sha256').update(fs.readFileSync(file)).digest('hex'),createdAt:'2026-12-18T00:00:00Z',expiresAt:'2026-12-18T01:00:00Z',reviewer:'Unit only'};
 try{
  assert.equal(verifyBackupForRestore(root,record,new Date('2026-12-18T00:30:00Z')),file);
  assert.throws(()=>disposeExpiredBackup(root,record,new Date('2026-12-18T00:30:00Z')),/NOT_EXPIRED/);
  assert.throws(()=>verifyBackupForRestore(root,record,new Date('2026-12-18T01:00:00Z')),/EXPIRED/);
  assert.throws(()=>disposeExpiredBackup(root,{...record,archive:'../outside'},new Date('2026-12-18T02:00:00Z')),/PATH_REJECTED/);
  assert.throws(()=>disposeExpiredBackup(root,{...record,sha256:'a'.repeat(64)},new Date('2026-12-18T02:00:00Z')),/DIGEST/);
  assert.throws(()=>verifyBackupForRestore(root,{...record,createdAt:'2026-02-30T00:00:00Z'},new Date('2026-12-18T00:30:00Z')),/LIFETIME/);
  assert.equal(fs.existsSync(file),true);assert.equal(disposeExpiredBackup(root,record,new Date('2026-12-18T02:00:00Z')).disposed,true);assert.equal(fs.existsSync(file),false);
  fs.rmdirSync(dir);fs.mkdirSync(path.join(root,'outside'));fs.writeFileSync(path.join(root,'outside/unit.dump'),'unit-only-archive');
  fs.symlinkSync(path.join(root,'outside'),dir,process.platform==='win32'?'junction':'dir');
  assert.throws(()=>verifyBackupForRestore(root,record,new Date('2026-12-18T00:30:00Z')),/PATH_REJECTED/);
  assert.equal(fs.readFileSync(path.join(root,'outside/unit.dump'),'utf8'),'unit-only-archive');
 }finally{
  if(fs.existsSync(dir)&&fs.lstatSync(dir).isSymbolicLink())fs.unlinkSync(dir);
  else{if(fs.existsSync(file))fs.unlinkSync(file);if(fs.existsSync(dir))fs.rmdirSync(dir);}
  if(fs.existsSync(path.join(root,'outside/unit.dump')))fs.unlinkSync(path.join(root,'outside/unit.dump'));
  if(fs.existsSync(path.join(root,'outside')))fs.rmdirSync(path.join(root,'outside'));
  fs.rmdirSync(path.dirname(dir));fs.rmdirSync(root);
 }
});
