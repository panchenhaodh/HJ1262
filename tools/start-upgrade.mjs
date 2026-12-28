import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as sleep} from 'node:timers/promises';
import {restore,validateSnapshot} from './lan-transfer.mjs';

const local={LAB_DOCKER:'0',LAB_LAN_TEST:'1',LAB_LAN_SINGLE:'1',LAB_LAN_IP:'192.168.42.23',LAB_PORT:'18080'};
const base='http://192.168.42.23:18080/admin/api/';
const database='/app/data/simulation.sqlite';
const timeout=30*60*1000;

function requireState(condition,reason) {
  if(!condition) throw new Error(reason);
}

// A previous successful import can be restarted without querying the old service.
// An incomplete, foreign or unreadable database must never be overwritten.
function existingDatabase(path) {
  const stat=lstatSync(path,{throwIfNoEntry:false});
  if(!stat) {
    for(const suffix of ['-shm','-journal','-wal']) {
      requireState(!lstatSync(path+suffix,{throwIfNoEntry:false}),'TRANSFER_DATABASE');
    }
    return false;
  }
  requireState(stat.isFile() && stat.size>0,'TRANSFER_DATABASE');
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    requireState(db.prepare('PRAGMA quick_check').get().quick_check==='ok','TRANSFER_DATABASE');
    const rows=db.prepare('SELECT id,revision,data,catalog FROM sequence').all();
    requireState(rows.length===1 && rows[0].id===1,'TRANSFER_DATABASE');
    db.prepare('SELECT revision,at,details FROM sequence_events LIMIT 1').get();
    const {revision,data,catalog}=rows[0];
    const snapshot={queueRevision:revision,queue:JSON.parse(data),sequences:JSON.parse(catalog),
      current:null,records:[],history:[]};
    if(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='roster'").get()) {
      const roster=db.prepare('SELECT id,revision,data FROM roster').all();
      requireState(roster.length===1 && roster[0].id===1,'TRANSFER_DATABASE');
      snapshot.roster={revision:roster[0].revision,members:JSON.parse(roster[0].data)};
    }
    for(const row of db.prepare('SELECT id,data,archived FROM experiments').iterate()) {
      const e=JSON.parse(row.data);
      requireState(row.id===e.id && (row.archived===1 || (row.archived===0 && !snapshot.current)),'TRANSFER_DATABASE');
      if(!row.archived) snapshot.current=e;
      else {
        snapshot.records.push(e);
        const {id,sample,type,phase,closedAt,sequenceId,sequenceName}=e;
        snapshot.history.push({id,sample,type,phase,closedAt,sequenceId,sequenceName,
          value:e.result?.value??null,qualifier:e.result?.qualifier??null});
      }
    }
    validateSnapshot(snapshot);
  } finally {db.close();}
  return true;
}

function refused(error) {
  if(error?.code==='ECONNREFUSED') return true;
  if(error?.cause) return refused(error.cause);
  return Array.isArray(error?.errors) && error.errors.length>0 && error.errors.every(refused);
}
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex');

// Dependency injection is for local tests. The executable entry point below fixes
// the endpoint, destination, timeout and polling interval without CLI overrides.
export async function prepareUpgrade({env,dbPath,request=fetch,wait=sleep,log=console.log,signal}) {
  for(const [key,value] of Object.entries(local)) requireState(env[key]===value,'TRANSFER_ENV');
  if(existingDatabase(dbPath)) return;
  const expected=env.LAB_TRANSFER_SHA256;
  requireState(typeof expected==='string' && /^[0-9a-f]{64}$/i.test(expected),'TRANSFER_HASH');
  const deadline=AbortSignal.timeout(timeout);
  const stop=signal?AbortSignal.any([deadline,signal]):deadline;
  async function get(path) {
    const response=await request(base+path,{method:'GET',redirect:'error',cache:'no-store',
      signal:AbortSignal.any([stop,AbortSignal.timeout(15000)])});
    requireState(response.status===200 && !response.redirected,'TRANSFER_HTTP');
    return response.json();
  }
  let verified=null,previousState,failures=0;
  for(;;) {
    stop.throwIfAborted();
    let state;
    try {state=await get('state');}
    catch(error) {
      // A failed record download, HTTP error or timeout is not proof of shutdown.
      if(!verified || !refused(error)) throw error;
      if(++failures>=3) {
        stop.throwIfAborted();
        restore(verified,dbPath);
        log('TRANSFER_RESTORED');
        return;
      }
      await wait(2000,undefined,{signal:stop});
      continue;
    }
    failures=0;
    const {current,queue,sequences,queueRevision,history}=state;
    const fields={current,queue,sequences,queueRevision,history};
    const hasRoster=Object.hasOwn(state,'roster');
    const stateHash=digest(hasRoster?{...fields,roster:state.roster}:fields);
    requireState(!verified || stateHash===previousState,'TRANSFER_CHANGED');
    requireState(Array.isArray(history),'TRANSFER_STATE');
    const records=[];
    for(const row of history) {
      requireState(typeof row?.id==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id),'TRANSFER_ID');
      records.push(await get('records/'+row.id));
    }
    const snapshot={...fields,records};
    // Preserve the exact historical hash when upgrading from a server without a roster.
    if(hasRoster) snapshot.roster=state.roster;
    requireState(digest(snapshot)===expected.toLowerCase(),'TRANSFER_CHANGED');
    if(!verified) {
      validateSnapshot(snapshot);
      verified=snapshot;
      previousState=stateHash;
      log('TRANSFER_READY');
    }
    await wait(2000,undefined,{signal:stop});
  }
}

async function main() {
  let child;
  const abort=new AbortController();
  function stop(signal) {
    abort.abort();
    if(child) child.kill(signal);
  }
  const term=()=>stop('SIGTERM'),interrupt=()=>stop('SIGINT');
  process.on('SIGTERM',term);
  process.on('SIGINT',interrupt);
  try {
    await prepareUpgrade({env:process.env,dbPath:database,signal:abort.signal});
    if(abort.signal.aborted) return;
    const env={...process.env,LAB_DB:database};
    delete env.LAB_TRANSFER_SHA256;
    child=spawn(process.execPath,['server.mjs'],{cwd:'/app',stdio:'inherit',env});
    process.exitCode=await new Promise((resolve,reject)=>{
      child.once('error',reject);
      child.once('exit',code=>resolve(code??1));
    });
  } catch(error) {
    if(!abort.signal.aborted) {
      // Never log a remote body, a sample, a digest, a path or an exception stack.
      const code=error.name==='TimeoutError'||error.cause?.name==='TimeoutError'?'TRANSFER_TIMEOUT':error.message;
      console.error(/^TRANSFER_(ENV|HASH|HTTP|CHANGED|STATE|ID|DATABASE|TIMEOUT)$/.test(code)?code:'TRANSFER_FAILED');
      process.exitCode=1;
    }
  } finally {
    process.off('SIGTERM',term);
    process.off('SIGINT',interrupt);
  }
}
if(import.meta.main) await main();
