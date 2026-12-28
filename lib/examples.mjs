import {ambientLevel,ambientResult,threshold,sourceResult,summarize} from './calculation.mjs';

// HJ 1262—2022 Appendix E, separate from the working experiment and its audit history.
export function examples(){
  const marks=['○△○△○××○×','○○×○○○××○','×○○×△○×△×','△×○○×○×△○','○○△○△△○××','○○△×△○××○'];
  const levels=[10,100,1000].map((dilution,i)=>{
    const answers=marks.flatMap(row=>[...row.slice(3*i,3*i+3)].map(m=>({correct:m!=='×',confidence:m==='△'?'guess':'sure'})));
    return {dilution,...ambientLevel(answers)};
  });
  const pairs=[[[1000,3000],[3000,10000],[300,1000],[1000,3000]],
    [[300,1000],[300,1000],[1000,3000],[300,1000]]];
  const groups=pairs.map(g=>g.map(pair=>threshold(...pair)));
  return [{type:'ambient',marks,levels,result:ambientResult(levels),expected:109},
    {type:'source',k:1,groups,stats:groups.map(summarize),result:sourceResult(groups),expected:1122}];
}
