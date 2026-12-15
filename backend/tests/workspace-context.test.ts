import { test } from 'node:test';
import assert from 'node:assert/strict';
import { requireWorkspaceContext } from '../src/multiplatform/workspaceContext';
const workspace = '11111111-1111-4111-8111-111111111111';
const token = 'x'.repeat(40);
function invoke(env: NodeJS.ProcessEnv, fields: any = {}) {
  const req: any = { headers: { authorization: 'Bearer '+token }, params: {}, query: {}, ...fields };
  let status = 200, passed = false;
  const res: any = { locals: {}, setHeader() {}, status(value: number) {status=value;return this;}, json() {} };
  requireWorkspaceContext(env)(req,res,()=>{passed=true;});
  return { status, passed, context: res.locals.workspaceContext };
}
test('operator context is server-selected and request local', () => {
  const env = { SYNC_API_TOKEN:token, DEFAULT_WORKSPACE_ID:workspace };
  assert.deepEqual(invoke(env).context, {workspaceId:workspace,role:'operator'});
  assert.equal(invoke(env,{ query:{ workspace_id:'another' } }).status,403);
  assert.equal(invoke(env).passed,true);
  for (const fields of [{headers:{authorization:'Bearer wrong'}},{headers:{} }]) assert.equal(invoke(env,fields).status,401);
  assert.equal(invoke({DEFAULT_WORKSPACE_ID:workspace}).status,503);
  assert.equal(invoke({SYNC_API_TOKEN:token}).status,503);
  assert.equal(invoke(env,{body:{workspace_id:'another'}}).status,403);
  assert.equal(invoke(env,{params:{workspaceId:'another'}}).status,403);
  assert.equal(invoke(env,{headers:{authorization:'Bearer '+token,'x-workspace-id':'another'}}).status,403);
});
