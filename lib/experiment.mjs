import {randomUUID, randomInt} from 'node:crypto';
import {ambientLevel, ambientResult, nextDilution, sourceResult, threshold, summarize} from './calculation.mjs';

export const types = {ambient:'环境空气', fugitive:'无组织排放监控点空气', source:'固定污染源废气'};
export const initialValues = type => type === 'source'
  ? [10,30,100,300,1000,3000,10000,30000,100000] : [10,100,1000,10000,100000];
const clock = () => new Date().toISOString();
const seats = n => Array.from({length:n},(_,i)=>i+1);
const two = i => String(i).padStart(2,'0');
export function check(valid, message, status = 400) {
  if (!valid) throw Object.assign(new Error(message), {status});
}
function field(value, max, message) {
  check(typeof value==='string' && value.trim().length>0 && value.trim().length<=max && !/[\x00-\x1F]/.test(value),message);
  return value.trim();
}
function makeTask(seat, e) {
  const used = new Set([...e.steps.flatMap(s=>s.tasks), ...e.tasks, ...e.replaced].map(t=>t.blind));
  check(used.size<2400,'该场气袋组号已用尽，请终止并复核',409);
  let blind;
  do { blind = 'ABCDEFGHJKLMNPQRSTUVWXYZ'[randomInt(24)]+two(randomInt(100)); } while(used.has(blind));
  return {seat, taskId:randomUUID(), blind, key:'ABC'[randomInt(3)], choice:null, confidence:null,
    submittedAt:null, correct:null, issue:null};
}
function prepare(e, active) {
  if (!Number.isSafeInteger(e.dilution) || e.dilution<10) {
    e.result={status:'review',reason:'稀释倍数超出模拟范围，需人工复核。'};
    e.phase='review'; return;
  }
  e.phase='ready';
  e.openedAt=null;
  e.tasks=[];
  for (const seat of active) e.tasks.push(makeTask(seat,e));
}
export function sampleInfo(input) {
  check(input && typeof input==='object','样品信息不完整');
  const sample = field(input.sample,64,'样品编号应为 1～64 个字符');
  const {type,initial}=input;
  check(typeof type==='string' && Object.hasOwn(types,type),'请选择样品类型');
  check(initialValues(type).includes(initial),'初始倍数不在该类型梯度内');
  const count = input.count ?? (type==='source'?4:6);
  check(type==='source' ? [4,5,6].includes(count): count===6,'请检查本次参试人数');
  const k=input.k??1;
  check(Number.isFinite(k) && k>=1 && k<=1000000 && (type==='source' || k===1),'预稀释倍数不正确');
  const point=input.point?field(input.point,120,'请核对采样点位，最多 120 个字符'):'';
  const sampledAt=input.sampledAt||'';
  check(typeof sampledAt==='string' && (!sampledAt || (/^\d{4}-\d\d-\d\dT/.test(sampledAt) && Number.isFinite(Date.parse(sampledAt)))),'采样时间格式错误');
  return {sample,type,initial,k,count,point,sampledAt:sampledAt?new Date(sampledAt).toISOString():''};
}
export function create(input) {
  const info=sampleInfo(input);
  const {initial,count}=info;
  const e={id:randomUUID(),...info,phase:'ready',run:1,round:1,dilution:initial,
    steps:[],levels:[],groups:[],stats:[],replaced:[],tasks:[],thresholds:Array(count).fill(null),
    result:null,createdAt:clock(),openedAt:null,closedAt:null,revision:1,log:[],confirmations:{},method:'HJ 1262—2022 · 模拟 v1'};
  prepare(e,seats(count));
  return e;
}
function finish(e,result) {
  e.result=result;
  e.phase=result.status==='done'?'finished':'review';
  e.closedAt=clock();
}
function advance(e) {
  const {run,round,dilution,openedAt,tasks}=e;
  e.steps.push({run,round,dilution,openedAt,tasks,completedAt:clock()});
  if(e.type!=='source') {
    if(round<3) {
      e.round++;
    } else {
      const level=ambientLevel(e.steps.slice(-3).flatMap(s=>s.tasks));
      e.levels.push({dilution,...level});
      const result=ambientResult(e.levels);
      if(result.status!=='continue') return finish(e,result);
      e.round=1;
      e.dilution=nextDilution(e.type,dilution);
    }
    return prepare(e,seats(e.count));
  }
  // A panelist contributes one threshold per run. The last previous level was correct
  // for every still-active participant, irrespective of the order of submissions.
  const previous=e.steps.at(-2);
  const live=[];
  for (const t of tasks) {
    if(t.correct) live.push(t.seat);
    else if(previous?.run===run) e.thresholds[t.seat-1]=threshold(previous.dilution,dilution);
  }
  if(tasks.some(t=>!t.correct) && previous?.run!==run)
    return finish(e,{status:'review',reason:'首级已有嗅辨员选错，缺少上一正确倍数，无法计算该人员阈值。请复核初始稀释倍数。'});
  if(live.length) {
    e.dilution=nextDilution(e.type,dilution);
    return prepare(e,live);
  }
  e.groups.push([...e.thresholds]);
  e.stats.push(summarize(e.thresholds));
  const result=sourceResult(e.groups,e.k);
  if(!['repeat','supplement'].includes(result.status)) return finish(e,result);
  e.result=result;
  e.run++;
  e.thresholds=Array(e.count).fill(null);
  e.dilution=e.initial;
  prepare(e,seats(e.count));
}
const ended=e=>['finished','review','stopped'].includes(e.phase);
const shanghaiDay=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
function recordInfo(e) {
  const info={project:'',temperature:'',humidity:'',...e.recordInfo};
  info.date ||= shanghaiDay.format(new Date(e.createdAt));
  // Use the name captured at the start of this sample. Never rewrite a signed or archived original.
  if(e.sequenceName && !e.archivedAt && !Object.keys(e.confirmations??{}).length) info.project=e.sequenceName;
  return info;
}
function personalRecord(e,seat) {
  // The final completed step and e.tasks can refer to the same votes, including after SQLite reload.
  const seen=new Set(),entries=[];
  for(const t of [...e.steps.flatMap(s=>s.tasks),...e.tasks]) {
    if(t.seat!==seat || !t.submittedAt || !t.choice || seen.has(t.taskId)) continue;
    seen.add(t.taskId);
    entries.push({blind:t.blind,choice:t.choice,confidence:t.confidence??null,submittedAt:t.submittedAt});
  }
  if(!entries.length) return null;
  const {project,date}=recordInfo(e);
  const signed=e.confirmations?.[seat];
  const confirmation=signed?{name:signed.name,code:signed.code,at:signed.at}:null;
  if(signed?.memberId)confirmation.memberId=signed.memberId;
  return {id:e.id,seat,phase:e.phase,project,date,entries,confirmation};
}
export function recordText(value,max,message,optional=false) {
  check(typeof value==='string' && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value),message);
  const text=value.trim();
  check((optional||text.length>0) && text.length<=max,message);
  return text;
}
function reading(value,min,max,label) {
  const message=label+'应为 '+min+'～'+max+' 的数值，最多两位小数，也可留空';
  const text=recordText(value,16,message,true);
  check(!text || (/^-?\d+(?:\.\d{1,2})?$/.test(text) && Number(text)>=min && Number(text)<=max),message);
  return text;
}
function updateRecordInfo(e,body) {
  check(ended(e) && body.id===e.id && body.revision===e.revision,'请在当前实验结束后核对记录版本',409);
  const previous=recordInfo(e);
  const project=body.project===undefined?previous.project:recordText(body.project,80,'项目名称最多 80 个字符',true);
  check(!e.sequenceName || project===previous.project,'项目名称取自样品序列，请刷新后核对',409);
  const date=recordText(body.date,10,'日期格式应为 YYYY-MM-DD',true)||shanghaiDay.format(new Date(e.createdAt));
  check(/^\d{4}-\d{2}-\d{2}$/.test(date) && !date.startsWith('0000') &&
    Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0,10)===date,'请填写有效的日期');
  const temperature=reading(body.temperature,-50,80,'温度');
  const humidity=reading(body.humidity,0,100,'相对湿度');
  check(e.type==='source'||(!temperature&&!humidity),'仅固定污染源废气记录可填写温湿度');
  check(!Object.keys(e.confirmations??{}).length || (project===previous.project && date===previous.date),
    '已有嗅辨员确认，项目和日期已锁定',409);
  e.recordInfo={project,date,temperature,humidity};
  return '保存记录信息';
}
export const codeKey=value=>value.normalize('NFKC').toUpperCase();
function confirmRecord(e,body,seat,at) {
  check(ended(e) && body.id===e.id,'请核对当前已结束的实验',409);
  check(Number.isInteger(seat) && seat>=1 && seat<=e.count,'此工位未参试',403);
  const own=personalRecord(e,seat);
  check(own,'本工位没有已提交的嗅辨记录',409);
  check((!e.sequenceName || (body.project!==undefined && body.date!==undefined)) &&
    (body.project===undefined||body.project===own.project) && (body.date===undefined||body.date===own.date),
    '项目或日期已更新，请重新核对',409);
  const name=recordText(body.name,20,'请填写姓名，限 1～20 个字符');
  const code=recordText(body.code,12,'请填写嗅辨员代号，限 1～12 个字符');
  if(own.confirmation) {
    check(own.confirmation.name===name && own.confirmation.code===code &&
      own.confirmation.memberId===body.memberId,'已确认的嗅辨记录不能改签',409);
    return null; // A retry after a lost response must not create a new revision.
  }
  e.confirmations??={};
  check(!Object.values(e.confirmations).some(c=>codeKey(c.code)===codeKey(code) ||
    (body.memberId && c.memberId===body.memberId)),'该嗅辨员已在其他工位确认，请核对',409);
  e.recordInfo=recordInfo(e);
  e.confirmations[seat]={name,code,at};
  if(body.memberId)e.confirmations[seat].memberId=body.memberId;
  return '确认本人嗅辨记录';
}
export function operate(e, action, body, seat) {
  check(e,'当前没有实验',409);
  check(!e.archivedAt,'实验已经归档',409);
  const at=clock();
  let detail='';
  if(action==='confirm') {
    detail=confirmRecord(e,body,seat,at);
    if(detail===null) return null;
  } else if(seat) {
    check(['issue','vote'].includes(action),'当前工位无此权限',403);
    const task=e.tasks.find(t=>t.seat===seat);
    check(task && task.taskId===body.taskId,'任务已更新，请同步当前气袋组',409);
    check(e.phase==='open' && !task.choice,'本次不在作答状态',409);
    if(action==='issue') {
      detail=field(body.reason,160,'请填写异常原因');
      task.issue={at,reason:detail};
      e.phase='paused';
    } else {
      const {choice,confidence=null}=body;
      check(['A','B','C'].includes(choice),'请选择 A、B 或 C');
      check(e.type==='source' ? confidence===null : ['sure','guess'].includes(confidence),'请核对自信度选项');
      Object.assign(task,{choice,confidence,correct:choice===task.key,submittedAt:at});
      if(e.tasks.every(t=>t.choice)) advance(e);
    }
  } else {
    check(body.id===undefined || body.id===e.id,'实验已切换，请刷新',409);
    check(body.revision===undefined || body.revision===e.revision,'实验状态已变化，请刷新后重试',409);
    switch(action) {
      case 'recordInfo':
        detail=updateRecordInfo(e,body);
        break;
      case 'open':
        check(e.phase==='ready','当前无法开始作答',409);
        e.openedAt=at;
        e.phase='open';
        break;
      case 'key': {
        check(e.phase==='ready','发题后禁止更改注入袋号',409);
        const task=e.tasks.find(t=>t.seat===body.seat);
        check(task && ['A','B','C'].includes(body.key),'请核对工位和袋号');
        detail=two(task.seat)+' 号工位 '+task.key+' → '+body.key;
        task.key=body.key;
        break;
      }
      case 'replace': {
        check(e.phase==='paused','无待处理异常',409);
        const i=e.tasks.findIndex(t=>t.seat===body.seat && t.issue);
        check(i>=0,'未找到该异常工位');
        detail=field(body.reason,160,'请填写处置说明');
        const old=e.tasks[i];
        const fresh=makeTask(old.seat,e);
        // Keep the confirmed key. The replacement set goes to the same seat only.
        fresh.key=old.key;
        e.replaced.push({...old,run:e.run,round:e.round,dilution:e.dilution,at,detail,replacement:fresh.blind});
        e.tasks[i]=fresh;
        e.phase='open';
        break;
      }
      case 'stop':
        check(['ready','open','paused'].includes(e.phase),'当前实验已经结束',409);
        detail=field(body.reason,160,'请填写终止原因');
        e.phase='stopped';
        e.closedAt=at;
        e.result={status:'stopped',reason:detail};
        break;
      case 'archive':
        check(ended(e),'实验尚未结束',409);
        e.recordInfo=recordInfo(e);
        e.archivedAt=at;
        break;
      default: check(false,'无此操作',404);
    }
  }
  if(ended(e)) {
    e.recordInfo??=recordInfo(e);
    e.confirmations??={};
  }
  e.revision++;
  return detail;
}
export function priorVote(e,seat,taskId) {
  if (!taskId || !e) return null;
  const match=t=>t.seat===seat && t.taskId===taskId && t.submittedAt;
  return e.tasks.find(match) ?? e.steps.flatMap(s=>s.tasks).find(match);
}
function time(s) {return new Date(s).toLocaleTimeString('zh-CN',{hour12:false,timeZone:'Asia/Shanghai'});}
export function panel(e,seat,previous=null) {
  const p={seat,name:'嗅辨员 '+two(seat),status:'idle',taskId:null,blind:null,needsConfidence:false,receipt:null};
  if(!e||e.archivedAt) return p;
  if(seat>e.count) return {...p,status:'excluded'};
  if(ended(e)) {
    const personal=personalRecord(e,seat);
    if(personal) {
      p.personal=personal;
      p.receipt=time(personal.entries.at(-1).submittedAt);
    }
    return {...p,status:'finished'};
  }
  if(previous) return {...p,status:'submitted',taskId:previous.taskId,blind:previous.blind,receipt:time(previous.submittedAt)};
  const last=e.steps.flatMap(s=>s.tasks).findLast(t=>t.seat===seat);
  if(last?.submittedAt) p.receipt=time(last.submittedAt);
  const t=e.tasks.find(t=>t.seat===seat);
  if(!t || e.phase==='ready') return {...p,status:'waiting'};
  return {...p,taskId:t.taskId,blind:t.blind,needsConfidence:e.type!=='source',
    status:t.issue?'issue':t.choice?'submitted':e.phase==='paused'?'paused':'open',
    receipt:t.submittedAt?time(t.submittedAt):null};
}
