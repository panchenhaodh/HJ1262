const {chromium}=require('playwright');
require('node:fs').mkdirSync('tmp',{recursive:true});
const assert=require('node:assert/strict');
(async()=>{
const {start}=await import('../server.mjs');
const app=await start({port:0,dbPath:':memory:'});
let browser;
try{
 browser=await chromium.launch({executablePath:process.env.CHROME_PATH,headless:true});
 const ctx=await browser.newContext({viewport:{width:1440,height:960},locale:'zh-CN'});
 ctx.setDefaultTimeout(4500);
 const issues=[];
 ctx.on('page',page=>{
   page.on('pageerror',e=>{console.log('JS error',e);issues.push(e.message);});
   page.on('console',e=>{if(e.type()==='error') console.log('console',e.text());});
 });
 const page=await ctx.newPage();
 await page.goto(app.urls[0]);
 const newSequence=page.locator('[data-op=newSequence]').first();
 await newSequence.waitFor();
 assert.equal(await page.locator('[data-sequence]').count(),0);
 assert.equal(await page.locator('nav [href="#home"]').isVisible(),false);
 await page.screenshot({path:'tmp/home.png',fullPage:true});
 const sim=await ctx.newPage();
 await sim.goto(app.urls[0]+'/#stations');
 await sim.waitForSelector('iframe');
 const sequenceName='臭气测定联调';
 await newSequence.click();
 await page.fill('#qform [name=sequenceName]',sequenceName);
 await page.locator('#qform [type=submit]').click();
 await page.waitForURL(/#queue\/[^/]+$/);
 const sequenceURL=page.url();
 await page.locator('.qempty [data-op=add]').click();
 await page.fill('#qform [name=sample]','HJ-DEMO-001');
 await page.locator('#qform [type=submit]').click();
 const startSample=async sample=>{
   await page.locator('.strip [data-op=start]').click();
   await page.waitForURL('**/#home');
   await page.locator('.work').waitFor();
   assert.equal(await page.locator('h1').textContent(),sample);
   await page.waitForSelector('button[data-do=open]');
 };
 await startSample('HJ-DEMO-001');
 await page.screenshot({path:'tmp/ready.png',fullPage:true});
 const open=async()=>{
   await page.locator('button[data-do=open]').click();
   await page.locator('dialog[open] button[type=submit]').click();
 };
 const worker=await ctx.newPage();
 await worker.setViewportSize({width:390,height:844});
 await worker.goto(app.urls[1]);
 await worker.locator('#statusTitle').filter({hasText:'等待下一组气袋'}).waitFor();
 await worker.screenshot({path:'tmp/idle.png',fullPage:true});
 const frames=Array.from({length:6},(_,i)=>sim.frameLocator('iframe').nth(i));
 async function vote(f,a,b){
   await f.locator('label:has([value="'+a+'"])').click();
   if(b) await f.locator('label:has([value="'+b+'"])').click();
   await f.locator('#submit').click();
   await f.locator('#send').click();
   await f.locator('#standby').waitFor({state:'visible'});
 }
 for (let i=0;i<3;i++){
   await page.bringToFront();
   await open();
   await sim.bringToFront();
   await frames[5].locator('#answer').waitFor({state:'visible'});
   if(!i){
     await worker.locator('#answer').waitFor();
     await worker.screenshot({path:'tmp/phone.png',fullPage:true});
     await sim.screenshot({path:'tmp/sim.png',fullPage:true});
   }
   for (let j=0;j<6;j++){
     await vote(frames[j],['A','B','C'][j%3],'guess');
     if(i===0&&j===2) await page.screenshot({path:'tmp/open.png',fullPage:true});
   }
   console.log('round',i+1);
 }
 await page.bringToFront();
 await page.waitForSelector('button[data-do=archive]');
 await page.screenshot({path:'tmp/end.png',fullPage:true});
 assert.match(await page.locator('.progress .big').innerText(),/<10/);
 await page.locator('button[data-do=archive]').click();
 await page.locator('dialog[open] button[type=submit]').click();
 await page.waitForURL(sequenceURL);
 await page.locator('#qlist tr:has-text("HJ-DEMO-001") a[href^="#record/"]').click();
 await page.waitForSelector('details[open]');
 console.log('archive record opened');
 await page.locator('a[href="#checks"]').click();
 await page.locator('.cases').first().waitFor();
 await page.screenshot({path:'tmp/checks.png',fullPage:true});
 await page.locator('nav [href="#queue"]').click();
 await page.locator('[data-sequence]').filter({hasText:sequenceName}).locator('a[data-view]').click();
 await page.waitForURL(sequenceURL);
 await page.locator('[data-op=add]').first().click();
 await page.fill('#qform [name=sample]','HJ-DEMO-002');
 await page.selectOption('#qform [name=type]','source');
 await page.selectOption('#qform [name=initial]','30');
 await page.locator('#qform [type=submit]').click();
 await startSample('HJ-DEMO-002');
 await open();
 await sim.bringToFront();
 await frames[0].locator('#answer').waitFor();
 assert.equal(await frames[0].locator('#certainty').isVisible(),false);
 await frames[0].locator('#issue').click();
 await frames[0].locator('#reason').selectOption({index:1});
 await frames[0].locator('#send').click();
 await page.locator('button[data-do=replace]').click();
 await page.fill('#reason','更换新组');
 await page.locator('dialog[open] button[type=submit]').click();
 await vote(frames[0],'A',null);
 await page.locator('button[data-do=stop]').click();
 await page.fill('#reason','模拟结束');
 await page.locator('dialog[open] button[type=submit]').click();
 await page.waitForSelector('button[data-do=archive]');
 console.log('source ok');
 assert.equal(issues.length,0);console.log('UI OK');
} finally{await browser?.close();await app.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
