import {randomUUID} from 'node:crypto';
import {check,codeKey,recordText} from './experiment.mjs';

function identity(input) {
  const name=recordText(input?.name,20,'请填写嗅辨员姓名，限 1～20 个字符');
  const code=recordText(input?.code,12,'请填写固定个人代号，限 1～12 个字符');
  return {name,code};
}

function changedMembers(members,body) {
  const next=members.slice();
  if(body.op==='add'){
    check(Array.isArray(body.members) && body.members.length>0 && body.members.length<=500,
      '每次请添加 1～500 位嗅辨员');
    for(const input of body.members)next.push({id:randomUUID(),...identity(input),active:true});
  }else{
    check(body.op==='edit'||body.op==='status','未知的嗅辨员管理操作');
    const index=next.findIndex(m=>m.id===body.id);
    check(index!==-1,'找不到该嗅辨员，请刷新名单',409);
    const before=next[index];
    if(body.op==='edit')next[index]={...before,...identity(body)};
    else {
      check(typeof body.active==='boolean','启用状态无效');
      next[index]={...before,active:body.active};
    }
  }
  const used=new Set();
  for(const m of next){
    const key=codeKey(m.code);
    check(!used.has(key),'个人代号「'+m.code+'」重复，请核对名单中的启用和停用人员',409);
    used.add(key);
  }
  return next;
}

export function openRoster(db) {
  db.exec("CREATE TABLE IF NOT EXISTS roster(id INTEGER PRIMARY KEY CHECK(id=1),revision INTEGER NOT NULL,data TEXT NOT NULL);"+
    "INSERT OR IGNORE INTO roster(id,revision,data) VALUES (1,0,'[]')");
  const row=db.prepare('SELECT revision,data FROM roster WHERE id=1').get();
  let state={revision:row.revision,members:JSON.parse(row.data)};
  const save=db.prepare('UPDATE roster SET revision=revision+1,data=? WHERE id=1 AND revision=?');
  const conflict='嗅辨员名单已更新，请重新核对';
  return {
    get state(){return state;},
    update(body){
      check(body.revision===state.revision,conflict,409);
      const members=changedMembers(state.members,body);
      // One conditional SQLite write commits the entire batch or no rows at all.
      check(save.run(JSON.stringify(members),state.revision).changes===1,conflict,409);
      state={revision:state.revision+1,members};
    },
    choices(e){
      const used=Object.values(e.confirmations??{});
      return state.members.filter(m=>m.active && !used.some(c=>c.memberId===m.id ||
        codeKey(c.code)===codeKey(m.code))).map(({id,name,code})=>({id,name,code}));
    },
    bind(e,seat,body){
      check(e && body.id===e.id,'实验已切换，请重新核对',409);
      const signed=e.confirmations?.[seat];
      // A lost acknowledgement can be retried even after this member was disabled.
      if(signed){
        check(signed.memberId===body.memberId && signed.name===body.name && signed.code===body.code,
          '已确认的嗅辨记录不能改签',409);
        return body;
      }
      const member=state.members.find(m=>m.id===body.memberId);
      check(member?.active,'请从最新的嗅辨员名单选择本人姓名',409);
      check(member.name===body.name && member.code===body.code,'姓名或个人代号已变更，请重新选择并核对',409);
      return {...body,memberId:member.id,name:member.name,code:member.code};
    }
  };
}
