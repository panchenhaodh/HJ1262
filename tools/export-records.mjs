// Standalone offline print copies using exactly the browser's stationery and layout.
// Usage: node tools/export-records.mjs <archive.json> <output directory> [all|result|personal]
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {runInNewContext} from 'node:vm';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../public/',import.meta.url));
const source=file=>readFileSync(resolve(root,file),'utf8');
const ctx={};
ctx.window=ctx;
for(const file of ['record-print.js','result-layout.js']) runInNewContext(source(file),ctx);
const [input,out,mode]=process.argv.slice(2);
const data=JSON.parse(readFileSync(input,'utf8').replace(/^\uFEFF/,''));
const records=Array.isArray(data)?data:(data.records??[data]);
const print=ctx.recordPrint;
const pages=print.archivePages(records,mode??'all');
mkdirSync(out,{recursive:true});
function write(tag,pages){
  if(!pages.length)return;
  const {css,sheets}=print.stationery(pages);
  const templates=new Map();
  for(const form of new Set(pages.map(p=>p.form)))templates.set(form,Buffer.from(source(form+'.svg')).toString('base64'));
  const html='<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>'+tag+'</title>'+
    '<style>'+css+'@media screen{body{background:#e8eceb}#record-paper{position:static;visibility:visible}'+
    '.original-sheet{background:white;margin:12px auto!important}}</style></head>'+
    '<body><div id="record-paper">'+sheets.replace(/src="\.\/(JL07[124])\.svg"/g,
      (_,form)=>'src="data:image/svg+xml;base64,'+templates.get(form)+'"')+'</div>'+
    '<script>('+print.fit.toString()+')(document.querySelector("#record-paper"));</script></body></html>';
  writeFileSync(resolve(out,tag+'.html'),html);
  console.log(tag,pages.length);
}
if(mode||records.length>1)write('archive-'+(mode??'all'),pages);
else for(const form of new Set(pages.map(p=>p.form)))write(form,pages.filter(p=>p.form===form));
