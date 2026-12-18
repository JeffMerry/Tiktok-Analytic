import type {DatabaseQuery} from '../config/db';
const names=['channels','videos','channel_daily_stats','video_stats'] as const;
const quote=(v:string)=>'"'+v.replace(/"/g,'""')+'"';
/** Acquire table + sequence DDL locks. Existing heads must be aligned; repair requires separate global maintenance. */
export async function guardLegacySequences(query:DatabaseQuery){
 await query("SET LOCAL lock_timeout='10s'");
 await query('LOCK TABLE public.channels,public.videos,public.channel_daily_stats,public.video_stats IN EXCLUSIVE MODE');
 for(const table of names){
  const qualified=String((await query('SELECT pg_get_serial_sequence($1,\'id\') AS name',['public.'+table])).rows[0]?.name??'');
  if(!/^public\.[a-z_]+$/.test(qualified))throw Error('LEGACY_SEQUENCE_UNSUPPORTED');
  const name=qualified.split('.')[1],sql='"public".'+quote(name);
  const sequence=(await query('SELECT increment_by::text,cache_size::text,max_value::text,cycle FROM pg_sequences WHERE schemaname=$1 AND sequencename=$2',['public',name])).rows[0];
  if(!sequence||sequence.increment_by!=='1'||sequence.cycle||!/^\d+$/.test(sequence.cache_size))throw Error('LEGACY_SEQUENCE_UNSUPPORTED');
  await query(`ALTER SEQUENCE ${sql} CACHE ${sequence.cache_size}`);
  const state=(await query(`SELECT last_value::text,is_called FROM ${sql}`)).rows[0];
  const next=BigInt(state.last_value)+(state.is_called?1n:0n);
  const needed=BigInt((await query(`SELECT COALESCE(max(id),0)::text AS id FROM public.${table}`)).rows[0].id)+1n;
  if(needed>BigInt(sequence.max_value))throw Error('LEGACY_SEQUENCE_CAPACITY');
  if(needed>next)throw Error('LEGACY_SEQUENCE_REQUIRES_MAINTENANCE');
 }
}
