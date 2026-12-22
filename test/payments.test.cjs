const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPanelServer } = require('../server.cjs');
test('login, protected list, JPID filter, single check, refresh, local origin', async () => {
  const calls=[];
  let expired=false;
  const server=createPanelServer({requestUpstream:async(route,body,token)=>{
    calls.push({route,body,token});
    if(route.endsWith('/login')) return {status:200,data:{result_code:0,data:{access_token:'access-1',refresh_token:'refresh-1',username:'test-user'}}};
    if(route.endsWith('/refresh_token')) return {status:200,data:{result_code:0,data:{access_token:'access-2'}}};
    if(route.endsWith('/list')) return {status:200,data:{result_code:0,data:{rows:[{jpid:body.filter.jpid,paymentCode:'00042',paymentStatus:'UNPAID',amountKZT:52.75}],recordcount:1}}};
    if(route.endsWith('/check_freedom_kz')) { if(!expired){expired=true;return {status:401,data:{result_code:401}};} return {status:200,data:{result_code:0,result_msg:'Success'}}; }
    throw new Error('Unexpected route');
  }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+server.address().port;
  let cookie='';
  const post=(route,body,origin=base)=>fetch(base+route,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
  try{
    assert.equal((await fetch(base)).status,200);
    assert.equal((await post('/api/payments',{jpid:'JP123'})).status,401);
    assert.equal((await post('/api/login',{username:'x',password:'x'},'https://untrusted.example')).status,403);
    const login=await post('/api/login',{username:'test-user',password:'dummy-password'});
    cookie=login.headers.get('set-cookie').split(';')[0];
    const loginData=await login.json(); assert.equal(loginData.username,'test-user'); assert.equal(loginData.access_token,undefined);
    const listed=await (await post('/api/payments',{jpid:'jp123',paymentStatus:'UNPAID',sourceType:'kaspi'})).json();
    assert.equal(listed.data.rows[0].paymentCode,'00042');
    const listCall=calls.find(call=>call.route.endsWith('/list'));
    assert.deepEqual(listCall.body.filter,{sourceType:'freedom_kz',jpid:'JP123',paymentStatus:'UNPAID'});
    const checked=await (await post('/api/check',{paymentCode:'00042'})).json(); assert.equal(checked.result_code,0);
    assert.equal(calls.filter(call=>call.route.endsWith('/refresh_token')).length,1);
    const checks=calls.filter(call=>call.route.endsWith('/check_freedom_kz'));
    assert.equal(checks.length,2); assert.deepEqual(checks[1].body,{paymentCode:'00042'}); assert.equal(checks[1].token,'access-2');
    assert.equal((await post('/api/check',{paymentCode:'one\ntwo'})).status,400);
    await post('/api/logout',{});
    assert.equal((await (await fetch(base+'/api/session',{headers:{Cookie:cookie}})).json()).authenticated,false);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
test('only one payment check runs at a time',async()=>{
  let release;const pending=new Promise(resolve=>release=resolve);let reached;const started=new Promise(resolve=>reached=resolve);
  const server=createPanelServer({requestUpstream:async(route)=>{
    if(route.endsWith('/login'))return{status:200,data:{result_code:0,data:{access_token:'a',refresh_token:'r',username:'u'}}};
    reached();await pending;return{status:200,data:{result_code:0}};
  }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
  const login=await fetch(base+'/api/login',{method:'POST',headers:{Origin:base,'Content-Type':'application/json'},body:JSON.stringify({username:'u',password:'p'})});
  const cookie=login.headers.get('set-cookie').split(';')[0];
  const send=()=>fetch(base+'/api/check',{method:'POST',headers:{Origin:base,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify({paymentCode:'123'})});
  try{const first=send();await started;assert.equal((await send()).status,409);release();assert.equal((await first).status,200);}finally{release();await new Promise(resolve=>server.close(resolve));}
});
