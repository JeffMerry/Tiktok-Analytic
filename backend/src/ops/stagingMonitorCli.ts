import {readFileSync} from 'node:fs';

/** One local probe, no loop or service installation. Output only the bounded monitor contract. */
export async function probeStagingMonitor(env:NodeJS.ProcessEnv=process.env,transport:typeof fetch=fetch){
  const url=env.STAGING_MONITOR_URL??'http://127.0.0.1:5002/api/staging/monitoring';
  if(!/^http:\/\/(127\.0\.0\.1|\[::1\]):50(?:0[1-9]|[1-9][0-9])\/api\/staging\/monitoring$/.test(url))throw Error('MONITOR_LOCAL_URL_REQUIRED');
  const token=env.STAGING_MONITOR_TOKEN_FILE?readFileSync(env.STAGING_MONITOR_TOKEN_FILE,'utf8').trim():env.STAGING_API_TOKEN;
  if(!token||token.length<32||/\s/.test(token))throw Error('MONITOR_TOKEN_REQUIRED');
  const response=await transport(url,{headers:{Authorization:`Bearer ${token}`,Accept:'application/json'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(15000)});
  if(response.redirected||![200,503].includes(response.status)||response.headers.get('content-type')?.split(';')[0]!=='application/json')throw Error('MONITOR_RESPONSE_UNAVAILABLE');
  if(!response.body)throw Error('MONITOR_RESPONSE_UNAVAILABLE');
  const reader=response.body.getReader();let raw='',size=0;const decoder=new TextDecoder();
  try{while(true){const next=await reader.read();if(next.done)break;size+=next.value.byteLength;if(size>32768)throw Error('MONITOR_RESPONSE_TOO_LARGE');raw+=decoder.decode(next.value,{stream:true});}raw+=decoder.decode();}finally{await reader.cancel();}
  const data=JSON.parse(raw);
  if(data.schemaVersion!==1||data.scope!=='verified-local-staging'||!['maintenance','warning','critical'].includes(data.severity))throw Error('MONITOR_RESPONSE_INVALID');
  if(data.code==='MONITOR_UNAVAILABLE')return {schemaVersion:1,scope:data.scope,severity:'critical',code:'MONITOR_UNAVAILABLE'};
  const checked=Date.parse(data.checkedAt),until=Date.parse(data.validUntil),now=Date.now();
  if(!Number.isFinite(checked)||!Number.isFinite(until)||until<=now||checked>now+5000||until-checked!==60000||!Array.isArray(data.signals))throw Error('MONITOR_RESPONSE_EXPIRED');
  return data;
}
if(require.main===module){
  void probeStagingMonitor().then(report=>{console.log(JSON.stringify(report,null,2));process.exitCode=report.severity==='critical'?3:report.severity==='warning'?2:0;}).catch(()=>{console.error('Staging monitoring probe unavailable; check local service, token and target.');process.exitCode=4;});
}
