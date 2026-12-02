const fs=require('fs'),vm=require('vm'),assert=require('assert');
const code=[...fs.readFileSync(__dirname+'/check.html','utf8').matchAll(/<script>([\s\S]*?)<\/script>/g)][1][1];
function setup(mode,path='/login',hash=''){
 const els={},timers=new Map();let id=0,nav=null,reloads=0,requests=0;
 const c={document:{getElementById:k=>els[k]??={}},AbortController,setTimeout:(fn,ms)=>{timers.set(++id,{fn,ms});return id},clearTimeout:i=>timers.delete(i),history:{replaceState:(a,b,p)=>nav=p},location:{hash,reload:()=>reloads++},fetch:async(url,opts)=>{
  requests++;assert.equal(url,'/_gate/verify');assert.equal(opts.credentials,'same-origin');
  if(mode==='timeout')return new Promise((resolve,reject)=>opts.signal.addEventListener('abort',()=>{const e=new Error();e.name='AbortError';reject(e)}));
  if(mode==='network')throw Error('offline');
  return {ok:mode!=='reject',json:async()=>{if(mode==='html')throw SyntaxError();return {ok:mode==='success'}}};
 }};
 vm.createContext(c);vm.runInContext(code.replace('const next=TARGET','const next='+JSON.stringify(path)),c);
 return {c,els,timers,fire:ms=>{const t=[...timers].find(([i,v])=>v.ms===ms);assert(t);timers.delete(t[0]);t[1].fn()},state:()=>({nav,reloads,requests})};
}
(async()=>{
 for(const [path,hash] of [['/login','#ignored'],['/long-link?key=x','#preserved']]){
  const t=setup('success',path,hash);await t.c.verified('synthetic');await t.c.verified('duplicate');
  assert.equal(t.state().reloads,0);assert.equal(t.els.status.textContent,'验证完成，即将进入网站');assert.equal(t.state().requests,1);
  assert(![...t.timers.values()].some(v=>v.ms===20000));t.fire(100);assert.equal(t.state().reloads,1);assert.equal(t.state().nav,path+(path.startsWith('/long-link')?hash:''));
 }
 for(const mode of ['reject','html','false','network']){const t=setup(mode);await t.c.verified('synthetic');assert.equal(t.state().reloads,0);assert.equal(t.els.retry.hidden,false);assert(![...t.timers.values()].some(v=>v.ms===100||v.ms===20000));}
 const t=setup('timeout');const pending=t.c.verified('synthetic');t.fire(10000);assert.equal(t.els.retry.hidden,true);t.fire(20000);await pending;assert.equal(t.els.retry.hidden,false);assert(t.els.hint.textContent.includes('超时'));assert.equal(t.state().reloads,0);
 console.log('7 cases passed: 100ms delay, duplicate callback, long-link fragment, HTTP rejection, invalid JSON, negative result, network failure and timeout covered');
})().catch(e=>{console.error(e);process.exitCode=1});
