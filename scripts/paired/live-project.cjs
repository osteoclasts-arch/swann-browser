// Uses the same isolated Electron profile and subscribed model as live-work.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
module.exports=async ({app,win,run,model})=>{
 const cases=require('./projects.json'),id=process.env.SWANN_PROJECT_CASE;
 assert(Object.hasOwn(cases,id));
 const {name,instruction,sources}=cases[id];
 assert(['gpt-6-luna','gpt-6.1-terra'].includes(model));
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'project-'+id+'-'));
 console.log('Evidence',dir);
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 const q=s=>'document.querySelector('+JSON.stringify(s)+')';
 const wait=async s=>{
 for(let i=0;i<180;i++){if(await run('!!'+q(s)))return;await delay(120)}
 throw Error('Missing '+s+' '+await run("document.body.innerText.slice(-350)"))};
 const click=async s=>{await wait(s);await run(q(s)+'.click()');await delay(140)};
 const value=async (s,v)=>{await wait(s);await run(`{const el=${q(s)}; Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,${JSON.stringify(v)});el.dispatchEvent(new Event(el.tagName==='SELECT'?'change':'input',{bubbles:true}))}`);await delay(80)};
 await click('.firstSkip:enabled');await wait('.tab-pill.active');await click('.sw-task');
 await click('.site-agent-modes [aria-label="에이전트 모드"] button:last-child');
 await click('.work-account button:nth-of-type(2)');
 await value('.work-model select:enabled',model);
 assert.equal(await run("localStorage.getItem('swann.work.model')"),model);
 await click('.project-entry');
 await value('[aria-label="묶음 이름"]',name);
 await value('[aria-label="할 일"]',instruction);
 await value('[aria-label="웹 주소 목록"]',sources.map(a=>a[0]).join('\n'));
 for(const [i,a] of sources.entries())await value('[aria-label="자료 '+(i+1)+' 담당"]',a[1]);
 const visits=[];
 app.on('web-contents-created',(_,wc)=>wc.on('did-navigate',(_,url,status)=>{if(url.startsWith('https:'))visits.push([url,status,wc.isAudioMuted()])}));
 const get=()=>run("window.emergent.web.sheet({op:'list'}).then(x=>x[0])");
 const shot=async n=>fs.writeFileSync(path.join(dir,n+'.png'),(await win.webContents.capturePage()).toPNG());
 await click('.work-sheets > button:last-child:enabled');
 const sheet=await get();assert.equal(sheet.mode,'project');assert.equal(sheet.model,model);assert.equal(sheet.instruction,instruction);
 assert.deepEqual(sheet.rows.map(r=>[r.url,r.role]),sources);assert.equal(sheet.used,0);
 await shot('plan');
 const start=performance.now();
 await click('.work-sheets details[open] button:enabled');
 let state='',x;
 for(let i=0;i<720;i++){
   x=await get();const key=[x.used,x.reason,...x.rows.map(r=>r.status)].join(' ');
   if(key!==state){console.log(key);state=key}
   if(!x.running)break;
   await delay(500);
 }
 const seconds=Math.round(performance.now()-start)/1000;
 fs.writeFileSync(path.join(dir,'result.json'),JSON.stringify({id,seconds,visits,sheet:x},null,2));
 await delay(1600);await shot('finish');
 assert(x.report,x.reason);
 assert(visits.length>=sources.length&&visits.every(v=>v[2]));
 // Redirect only the native file chooser into the temporary evidence directory.
 require('electron').dialog.showSaveDialog=async opts=>({canceled:false,filePath:path.join(dir,path.basename(opts.defaultPath))});
 for(const [i,suffix] of ['md','csv'].entries()){
  await click('.project-report button:nth-of-type('+(i+1)+'):enabled');
  const output=fs.readFileSync(path.join(dir,name.replace(/[^a-zA-Z가-힣0-9_-]+/g,'_')+'.'+suffix),'utf8');
  assert(output.includes(suffix==='md'?x.rows[0].source:x.report.table[0][0]));
 }
 console.log('PASS',seconds,x.used);
};
