import assert from 'node:assert/strict';
import path from 'node:path';

export default async function verify({ tmpHome, require }) {
 const load=name=>require(path.join(tmpHome,'compiled',name+'.js'));
 const {prepareSheet,recoverSheet}=load('work-sheet');
 const {runProject,projectFile}=load('work-project');
 const input={name:'test',mode:'project',calls:10,model:'gpt-6-luna',urls:['https://docs.example.org/a','https://docs.example.org/b'],roles:['비용','일정'],instruction:'비용과 일정 검토'};
 for(const override of [{roles:['한 개']},{roles:['','b']},{urls:[input.urls[0],input.urls[0]]},{model:undefined},...['http://one.example','https://localhost','https://127.0.0.1','https://example.org/%64elete','https://a:p@example.org/'].map(url=>({urls:[url,input.urls[1]]}))]){
   assert.throws(()=>prepareSheet({...input,...override}));
 }
 const reads=[],rows=[];
 const read=async url=>{ reads.push(url);return {url,text:'원문 '+url.slice(-1)} };
 const source={note:'조사',ids:[1]};
 const draft={body:'비교 결론 [1] [2]',table:[['이름','합계'],['가, "나"',' =1+2']]};
 const pass={ok:true,checks:[{item:'계산',proof:'결론'}]};
 const generate=async (system,prompt)=>{
  const x=JSON.parse(prompt);rows.push(x);
  return JSON.stringify(x.role?source:x.report?pass:draft)
 };
 const run=async(s,g=generate,r=read,stop=()=>false)=>runProject(s,()=>{},r,g,stop);
 const s=prepareSheet({...input,calls:3});
 await run(s);
 assert.equal(s.used,3);assert.deepEqual(s.draft,draft);assert(!s.report);
 assert.throws(()=>projectFile(s,'md'));assert.equal(reads.length,2);
 const restored=JSON.parse(JSON.stringify(s));restored.running=true;recoverSheet(restored);restored.calls++;
 await run(restored);
 assert.equal(restored.used,4);assert.deepEqual(restored.report,draft);assert(!restored.draft);
 assert.equal(reads.length,2);assert.equal(rows.filter(x=>x.role).length,2);
 assert.equal(projectFile(restored,'csv'),'\ufeff"이름","합계"\r\n"가, ""나""","\' =1+2"\r\n');
 assert.ok(projectFile(restored,'md').includes(input.urls[1]));assert.throws(()=>projectFile(restored,'html'));
 await assert.rejects(run(restored));
 const bad=prepareSheet(input);
 await run(bad,async()=>JSON.stringify({...source,ids:[2]}));
 assert(!bad.report&&bad.rows.every(r=>r.status==='review'));assert.equal(bad.used,4);
 const partial=prepareSheet(input);
 await run(partial,generate,url=>url===input.urls[1]?null:read(url));
 assert.equal(partial.used,1);assert(!partial.report);
 reads.length=0;
 await run(partial);assert.deepEqual(reads,[input.urls[1]]);assert(partial.report);
 const invalid=prepareSheet(input);
 await run(invalid,async (sys,msg)=>JSON.parse(msg).role?generate(sys,msg):JSON.stringify({...draft,body:'[3]'}));
 assert(!invalid.report&&!invalid.draft);
 const forged=prepareSheet(input);
 await run(forged,async(sys,msg)=>JSON.parse(msg).report?JSON.stringify({ok:true,checks:[{item:'A',proof:'거짓 근거'}]}):generate(sys,msg));
 assert(!forged.report&&forged.draft);
 const corrected=prepareSheet(input);let reviews=0;
 await run(corrected,async(sys,msg)=>{
 const x=JSON.parse(msg);
 if(x.report&&reviews++===0)return JSON.stringify({ok:false,reason:'다시 계산'});
 if(!x.role&&!x.report&&reviews>0)assert.equal(x.correction,'다시 계산');
 return generate(sys,msg)
 });
 assert.equal(corrected.used,6);assert(corrected.report);
 let stopped=false;
 const paused=prepareSheet(input);
 await run(paused,async(sys,msg)=>{stopped=true;return generate(sys,msg)},read,()=>stopped);
 assert(!paused.running&&!paused.report&&paused.rows.every(r=>r.status==='pending'));
 const crash=prepareSheet(input);crash.running=true;crash.rows[0].status='running';
 recoverSheet(crash);assert.equal(crash.rows[0].status,'pending');
 console.log('PASS project source checks, encrypted-record shape, resume, limits, selective retry, refusal, review and CSV escaping');
}
