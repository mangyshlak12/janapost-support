const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPanelServer } = require('../server.cjs');
test('warehouse login, exact OID and track lookup, createTime, refresh, no track push', async () => {
  const calls=[];let once=false;
  const stamp=1796634000000;
  const server=createPanelServer({requestLogisticsUpstream:async(service,route,body,token)=>{
    calls.push({service,route,body,token});assert.equal(service,'warehouse');
    if(route==='/public/auth/login')return{status:200,data:{status:0,data:{accessToken:'warehouse-access',refreshToken:'warehouse-refresh',jpID:'JPTEST'}}};
    if(route==='/public/auth/refresh')return{status:200,data:{status:0,data:{accessToken:'warehouse-new-access'}}};
    if(!once){once=true;return{status:401,data:{status:-401}};}
    if(body.id==='MISSING-TIME')return{status:200,data:{status:0,data:{id:body.id}}};
    if(body.id==='MISMATCH')return{status:200,data:{status:0,data:{id:'WRONG',createTime:stamp}}};
    return{status:200,data:{status:0,data:{id:body.id||'BG-TEST',mailNo:body.mailNo||'JPP123',createTime:stamp,status:'SORTED'}}};
  }});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const base='http://127.0.0.1:'+server.address().port;
  let cookie='';const post=(route,body)=>fetch(base+'/api/logistics/'+route,{method:'POST',headers:{Origin:base,'Content-Type':'application/json',Cookie:cookie},body:JSON.stringify(body)});
  try{
    assert.equal((await fetch(base+'/track-push')).status,200);
    assert.equal((await post('lookup',{identifier:'BG-TEST',inputType:'oid'})).status,401);
    const login=await post('login',{service:'warehouse',warehouseId:'JP02',jpId:'jptest',password:'dummy'});
    cookie=login.headers.get('set-cookie').split(';')[0];const auth=await login.json();
    assert.equal(auth.data.warehouse.authenticated,true);assert.equal(JSON.stringify(auth).includes('warehouse-access'),false);
    assert.deepEqual(calls[0].body,{jpId:'JPTEST',password:'dummy',system:'warehouse',subSystem:'warehouse_worker',subSystemId:'JP02'});
    const found=await(await post('lookup',{identifier:'BG-TEST',inputType:'oid'})).json();
    assert.equal(found.data.createTime,stamp);assert.equal(found.data.oid,'BG-TEST');
    assert.equal(calls.filter(call=>call.route==='/public/auth/refresh').length,1);
    assert.equal(calls.find(call=>call.route==='/public/auth/refresh').body.subSystemId,'JP02');
    const lookup=calls.filter(call=>call.route==='/admin/order/get/id').at(-1);assert.deepEqual(lookup.body,{id:'BG-TEST'});assert.equal(lookup.token,'warehouse-new-access');
    const tracked=await(await post('lookup',{identifier:'JPP999',inputType:'track'})).json();assert.equal(tracked.data.mailNo,'JPP999');assert.equal(tracked.data.oid,'BG-TEST');
    assert.equal((await post('lookup',{identifier:'MISSING-TIME',inputType:'oid'})).status,422);
    assert.equal((await post('lookup',{identifier:'MISMATCH',inputType:'oid'})).status,422);
    const before=calls.length;assert.equal((await post('push',{previewId:found.data.previewId,confirm:true})).status,401);assert.equal(calls.length,before);
    assert.equal((await post('login',{service:'china',jpId:'JPTEST',password:'dummy'})).status,400);
    await post('logout',{});assert.equal((await post('lookup',{identifier:'BG-TEST',inputType:'oid'})).status,401);
    assert.equal(calls.some(call=>call.route.includes('track/push')),false);
  }finally{await new Promise(resolve=>server.close(resolve));}
});
