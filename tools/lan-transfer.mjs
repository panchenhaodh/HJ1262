// Offline only. No server route, network client or implicit database path.
import {closeSync,fstatSync,lstatSync,openSync,unlinkSync} from 'node:fs';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {sampleInfo} from '../lib/experiment.mjs';

const ended=['finished','review','stopped'];
const object=value=>value!==null && typeof value==='object' && !Array.isArray(value);
const validId=value=>typeof value==='string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const timestamp=value=>typeof value==='string' && Number.isFinite(Date.parse(value));
function ensure(condition,message) {
  if(!condition) throw new Error(message);
}
function index(items,label) {
  ensure(Array.isArray(items),label+'列表缺失');
  const map=new Map();
  for(const item of items) {
    ensure(object(item) && validId(item.id) && !map.has(item.id),label+' ID 缺失、重复或无效');
    map.set(item.id,item);
  }
  return map;
}
function validateSample(item) {
  const normalized=sampleInfo(item);
  ensure(Object.keys(normalized).every(key=>item[key]===normalized[key]),'样品信息缺失或格式不一致');
  return normalized;
}
// This tool must also work with a pre-roster application and its original snapshot.
function validateRoster(roster) {
  ensure(object(roster) && Object.keys(roster).length===2 && Number.isSafeInteger(roster.revision)
    && roster.revision>=0 && roster.revision<Number.MAX_SAFE_INTEGER,'人员名单版本或字段无效');
  const members=index(roster.members,'嗅辨员');
  const codes=new Set();
  const validText=(value,max)=>typeof value==='string' && value.length>0 && value.length<=max &&
    value===value.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
  for(const member of members.values()) {
    ensure(Object.keys(member).length===4 && typeof member.active==='boolean' &&
      validText(member.name,20) && validText(member.code,12),'人员名单成员信息无效');
    const code=member.code.normalize('NFKC').toUpperCase();
    ensure(!codes.has(code),'人员名单中存在重复代号');
    codes.add(code);
  }
}
export function validateSnapshot(snapshot) {
  ensure(object(snapshot),'缺少状态快照');
  if(Object.hasOwn(snapshot,'roster')) validateRoster(snapshot.roster);
  const {current,records,queue,queueRevision,sequences,history}=snapshot;
  ensure(current===null||object(current),'当前实验字段缺失或无效');
  ensure(Number.isSafeInteger(queueRevision)&&queueRevision>=0&&queueRevision<Number.MAX_SAFE_INTEGER,'序列版本无效');
  const groups=index(sequences,'样品序列'),rows=index(queue,'样品行');
  const summaries=index(history,'归档摘要'),archives=index(records,'归档记录');
  ensure(summaries.size===archives.size,'归档摘要与记录数量不符');
  const names=new Set();
  for(const group of sequences) {
    ensure(typeof group.name==='string' && group.name.trim() && timestamp(group.createdAt)
      && !names.has(group.name.toUpperCase()),'序列名称重复或序列信息不完整');
    names.add(group.name.toUpperCase());
  }
  const usedRows=new Set();
  function inspect(e,archived) {
    ensure(validId(e.id) && validId(e.queueId) && !usedRows.has(e.queueId),'实验 ID 或样品行关联无效');
    usedRows.add(e.queueId);
    ensure(groups.has(e.sequenceId) && groups.get(e.sequenceId).name===e.sequenceName,'实验所属序列不一致');
    ensure(Number.isSafeInteger(e.revision) && e.revision>0 && timestamp(e.createdAt)
      && ['log','tasks','steps','replaced','levels','groups','stats','thresholds'].every(k=>Array.isArray(e[k])),
      '实验记录缺少必要字段');
    ensure(ended.includes(e.phase)?timestamp(e.closedAt)&&object(e.result):
      !archived&&['ready','open','paused'].includes(e.phase),'实验阶段或结束信息不完整');
    ensure(archived?timestamp(e.archivedAt):e.archivedAt==null,'实验归档状态与快照不一致');
    const sample=validateSample(e),row=rows.get(e.queueId);
    // clearDone removes completed queue rows but never deletes archived originals.
    if(row||!archived) {
      ensure(row && row.experimentId===e.id && row.sequenceId===e.sequenceId &&
        row.phase===(archived?e.phase:'active') && Object.keys(sample).every(k=>sample[k]===row[k]),
        '实验与样品行不匹配');
    }
  }
  if(current) {
    ensure(!archives.has(current.id),'当前实验已在归档中');
    inspect(current,false);
  }
  for(const e of records) {
    inspect(e,true);
    const summary=summaries.get(e.id);
    const expected={sample:e.sample,type:e.type,phase:e.phase,closedAt:e.closedAt,sequenceId:e.sequenceId,
      sequenceName:e.sequenceName,value:e.result.value??null,qualifier:e.result.qualifier??null};
    ensure(summary && Object.keys(expected).every(key=>summary[key]===expected[key]),'归档摘要与完整记录不一致');
  }
  const live=new Set();
  for(const row of queue) {
    ensure(groups.has(row.sequenceId),'样品行缺少对应序列');
    validateSample(row);
    if(row.phase==='pending'||row.phase==='active') {
      const sample=row.sample.toUpperCase();
      ensure(!live.has(sample),'进行中或待测样品编号重复');
      live.add(sample);
      ensure(row.phase==='pending'?row.experimentId===null:
        current && current.id===row.experimentId && current.queueId===row.id,'待测或在测样品的实验关联无效');
    } else {
      const record=archives.get(row.experimentId);
      ensure(record && record.queueId===row.id && row.phase===record.phase,'已完成样品缺少对应的归档记录');
    }
  }
  // The server reconstructs history with ORDER BY rowid DESC, independent of the
  // order in which individual archive downloads completed.
  return history.map(item=>archives.get(item.id)).reverse();
}

function populate(db,snapshot,ordered) {
  const {current,queue,sequences,queueRevision}=snapshot;
  db.exec(`PRAGMA journal_mode=MEMORY; PRAGMA synchronous=FULL;
    BEGIN IMMEDIATE;
    CREATE TABLE experiments(id TEXT PRIMARY KEY, data TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX one_active ON experiments(archived) WHERE archived=0;
    CREATE TABLE sequence(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER, data TEXT,
      catalog TEXT NOT NULL DEFAULT '[]');
    CREATE TABLE sequence_events(revision INTEGER PRIMARY KEY, at TEXT, details TEXT);`);
  const save=db.prepare('INSERT INTO experiments (id,data,archived) VALUES (?,?,?)');
  for(const record of ordered) save.run(record.id,JSON.stringify(record),1);
  if(current) save.run(current.id,JSON.stringify(current),0);
  db.prepare('INSERT INTO sequence VALUES (1,?,?,?)').run(queueRevision,JSON.stringify(queue),JSON.stringify(sequences));
  db.prepare('INSERT INTO sequence_events VALUES (?,?,?)').run(queueRevision,new Date().toISOString(),
    JSON.stringify({action:'restore',source:'snapshot',note:'从状态快照恢复，未导入原序列操作历史。'}));
  if(Object.hasOwn(snapshot,'roster')) {
    const {revision,members}=snapshot.roster;
    db.exec('CREATE TABLE roster(id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL, data TEXT NOT NULL)');
    db.prepare('INSERT INTO roster (id,revision,data) VALUES (1,?,?)').run(revision,JSON.stringify(members));
  }
  db.exec('COMMIT');
  ensure(db.prepare('PRAGMA integrity_check').get().integrity_check==='ok','恢复数据库完整性检查失败');
}

export function restore(snapshot,dbPath) {
  ensure(typeof dbPath==='string' && dbPath.trim() && dbPath!==':memory:','请明确指定新的数据库文件路径');
  const path=resolve(dbPath),ordered=validateSnapshot(snapshot);
  const stat=target=>lstatSync(target,{bigint:true,throwIfNoEntry:false});
  for(const suffix of ['-wal','-shm','-journal']) {
    ensure(!stat(path+suffix),'目标位置已有 SQLite 辅助文件，请另选新路径');
  }
  const fd=openSync(path,'wx',0o600);
  let created,complete=false;
  function sameFile() {
    const file=stat(path);
    return created && file?.isFile() && file.dev===created.dev && file.ino===created.ino;
  }
  try {
    created=fstatSync(fd,{bigint:true});
    ensure(sameFile(),'目标文件已被替换');
    const db=new DatabaseSync(path);
    try {populate(db,snapshot,ordered);}
    finally {db.close();}
    ensure(sameFile(),'目标文件已被替换');
    complete=true;
  } finally {
    closeSync(fd);
    if(!complete && sameFile()) unlinkSync(path);
  }
  return {records:ordered.length,current:snapshot.current?.id??null,queue:snapshot.queue.length,
    sequences:snapshot.sequences.length,queueRevision:snapshot.queueRevision};
}
