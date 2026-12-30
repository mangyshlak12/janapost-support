const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createPanelServer } = require('../server.cjs');
const { remoteLogistics } = require('../logistics.cjs');

const credentials = { warehouseId: ' jp0101 ', jpId: ' jp123 ', password: 'local-test-only' };
function success(service, jpID = 'JP123') {
  return { status: 200, data: { status: 0, data: {
    jpID, accessToken: service + '-access', refreshToken: service + '-refresh'
  } } };
}
const denied = { status: 403, data: { status: -1, message: 'Denied' } };

async function panel(t, requestLogisticsUpstream) {
  const payments = [];
  const server = createPanelServer({
    requestLogisticsUpstream,
    requestUpstream: async (route, body) => {
      payments.push({ route, body });
      return { status: 200, data: { result_code: 0, data: { access_token: 'payment-token' } } };
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const cookies = new Map();
  async function send(path, body) {
    const response = await fetch(base + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Origin: base, 'Content-Type': 'application/json', Cookie: [...cookies.values()].join('; ') },
      body: JSON.stringify(body)
    });
    const cookie = response.headers.get('set-cookie')?.split(';')[0];
    if (cookie) cookies.set(cookie.split('=')[0], cookie);
    return { ...await response.json(), http: response.status };
  }
  return { send, payments, cookies };
}

test('one login sends the correct identity to both APIs and logout leaves JanaPay active', async t => {
  const calls = [];
  const { send, payments } = await panel(t, async (service, route, body) => {
    calls.push({ service, route, body });
    return success(service);
  });
  await send('login', { username: 'pay-user', password: 'pay-only' });
  const result = await send('logistics/login', credentials);
  assert.equal(result.http, 200);
  assert.deepEqual(calls, [
    { service: 'warehouse', route: '/public/auth/login', body: { jpId: 'JP123', password: 'local-test-only',
      system: 'warehouse', subSystem: 'warehouse_worker', subSystemId: 'JP0101' } },
    { service: 'china', route: '/public/auth/login', body: { jpId: 'JP123', password: 'local-test-only',
      system: 'china_logistics', subSystem: 'any', subSystemId: 'any' } }
  ]);
  const connected = { authenticated: true, jpid: 'JP123' };
  assert.deepEqual(result.data, { warehouse: { ...connected, warehouseId: 'JP0101' }, china: connected,
    branch: { authenticated: false, jpid: '' } });
  assert.deepEqual((await send('logistics/session')).data, result.data);
  assert.doesNotMatch(JSON.stringify(result), /local-test-only|-access|-refresh/);
  await send('logistics/logout', {});
  const state = (await send('logistics/session')).data;
  assert.equal(state.china.authenticated, false);
  assert.equal(state.warehouse.authenticated, false);
  assert.equal((await send('session')).username, 'pay-user');
  assert.deepEqual(payments, [{ route: '/admin/auth/login', body: { username: 'pay-user', password: 'pay-only' } }]);
});

test('China outage keeps Warehouse usable and retry only authenticates the missing service', async t => {
  const calls = [];
  let unavailable = true;
  const { send } = await panel(t, async (service, route, body, token) => {
    calls.push([service, route, token]);
    if (service === 'china' && unavailable) throw new Error('offline');
    if (route === '/admin/order/get/id') return { status: 200, data: { status: 0, data: { id: body.id, createTime: 1700000000000 } } };
    return success(service);
  });
  const first = await send('logistics/login', credentials);
  assert.equal(first.http, 200);
  assert.equal(first.data.china.authenticated, false);
  assert.equal(first.data.warehouse.authenticated, true);
  assert.equal((await send('logistics/lookup', { identifier: 'OID1', inputType: 'oid' })).data.oid, 'OID1');
  unavailable = false;
  const retry = await send('logistics/login', { jpId: credentials.jpId, password: credentials.password });
  assert.equal(retry.data.china.authenticated, true);
  assert.equal(retry.data.warehouse.warehouseId, 'JP0101');
  assert.deepEqual(calls.slice(2), [
    ['warehouse', '/admin/order/get/id', 'warehouse-access'], ['china', '/public/auth/login', undefined]
  ]);
});

test('China alone cannot perform a Warehouse lookup or inherit another account', async t => {
  const { send } = await panel(t, async (service, route, body) =>
    (body.jpId === 'JP123') === (service === 'china') ? success(service, body.jpId) : denied);
  const first = await send('logistics/login', credentials);
  assert.equal(first.http, 200);
  assert.equal(first.data.china.authenticated, true);
  assert.equal(first.data.warehouse.authenticated, false);
  assert.equal((await send('logistics/lookup', { identifier: 'OID1', inputType: 'oid' })).http, 401);
  const second = await send('logistics/login', { ...credentials, jpId: 'JP456' });
  assert.equal(second.data.warehouse.jpid, 'JP456');
  assert.equal(second.data.china.authenticated, false);
});

test('rejected or malformed credentials create no local session', async t => {
  let calls = 0;
  const { send, cookies } = await panel(t, async () => { calls++; return denied; });
  assert.equal((await send('logistics/login', { ...credentials, password: '' })).http, 400);
  assert.equal(calls, 0);
  assert.equal((await send('logistics/login', credentials)).http, 403);
  assert.equal(cookies.size, 0);
});

test('China login goes to its own gateway prefix', async t => {
  let target;
  t.mock.method(global, 'fetch', async url => {
    target = url;
    return Response.json(denied.data, { status: 403 });
  });
  await remoteLogistics('china', '/public/auth/login', {});
  assert.equal(target, 'https://admin-api.janapost.kz/china_logistics/public/auth/login');
});

test('the warehouse picker receives only public IDs and names before login', async t => {
  const calls = [];
  const { send } = await panel(t, async (...args) => {
    calls.push(args);
    return { status: 200, data: { status: 0, data: { rows: [
      { id: 'JP0101', name: 'Астана', managerJpid: 'PRIVATE', address: 'PRIVATE' }
    ] } } };
  });
  const list = await send('logistics/warehouses', {});
  assert.equal(list.http, 200);
  assert.deepEqual(list.data, [{ id: 'JP0101', name: 'Астана' }]);
  assert.deepEqual(calls, [['warehouse', '/public/warehouse/list', {}]]);
});

test('invalid or omitted warehouse stops both logins before credentials leave the panel', async t => {
  let calls = 0;
  const { send } = await panel(t, async service => { calls++; return success(service); });
  for (const warehouseId of [undefined, ' ', 'any', 'JP/02', ['JP02']]) {
    const result = await send('logistics/login', { ...credentials, warehouseId });
    assert.equal(result.http, 400);
  }
  assert.equal(calls, 0);
});

test('retry can correct the warehouse without a second China login', async t => {
  const scopes = [];
  const { send } = await panel(t, async (service, route, body) => {
    scopes.push([service, body.subSystemId]);
    return body.subSystemId === 'JP0101' ? denied : success(service);
  });
  const first = await send('logistics/login', credentials);
  assert.equal(first.data.warehouse.authenticated, false);
  assert.equal(first.data.china.authenticated, true);
  const retry = await send('logistics/login', { ...credentials, warehouseId: 'JPKG' });
  assert.equal(retry.data.warehouse.warehouseId, 'JPKG');
  assert.equal(retry.data.china.authenticated, true);
  assert.deepEqual(scopes, [['warehouse', 'JP0101'], ['china', 'any'], ['warehouse', 'JPKG']]);
});

async function pushPanel(t, onPush) {
  const pushes = [];
  const { send } = await panel(t, async (service, route, body, token) => {
    if (route === '/public/auth/login') return success(service);
    if (route === '/admin/order/get/id' || route === '/admin/order/get') {
      return { status: 200, data: { status: 0, data: {
        id: body.id || 'BG-2', mailNo: 'JPP2', createTime: body.id === 'BG-1' ? 1700000000111 : 1700000000222
      } } };
    }
    if (route === '/public/auth/refresh' && service === 'china') return success('fresh');
    pushes.push({ service, route, body, token });
    return onPush ? onPush(pushes.length) : { status: 200, data: { status: 0 } };
  });
  await send('logistics/login', credentials);
  const lookup = async (identifier, inputType = 'oid') => (await send('logistics/lookup', { identifier, inputType })).data.previewId;
  const push = previewId => send('logistics/push', { previewId, confirm: true });
  return { send, lookup, push, pushes };
}

test('only confirmed, server-verified OIDs and individual createTimes go to China with the fixed Track Push JPID', async t => {
  const { send, lookup, push, pushes } = await pushPanel(t);
  const preview = await send('logistics/lookup', { inputType: 'oid', identifier: 'BG-1' });
  assert.equal(preview.data.customJPID, 'SJP227065');
  const first = preview.data.previewId;
  assert.equal((await send('logistics/push', { previewId: first, confirm: true, customJPID: 'JP123' })).http, 400);
  const second = await lookup('JPP2', 'track');
  assert.equal((await send('logistics/push', { previewId: first })).http, 400);
  assert.equal((await push('unknown')).http, 409);
  assert.equal((await send('logistics/push', { previewId: first, confirm: true, customTime: 1, oids: ['other'] })).http, 400);
  assert.equal(pushes.length, 0);
  assert.equal((await push(first)).http, 200);
  assert.equal((await push(second)).http, 200);
  assert.equal((await push(first)).http, 409);
  assert.equal((await push(await lookup('BG-2'))).http, 409);
  const expected = {
    service: 'china', route: '/admin/any/order/track/push', token: 'china-access',
    body: { trackCodes: '', statusIDList: ['ARRIVAL_SORT_CENTRE'], isFile: 2, isCustom: 1,
      customTime: 1700000000111, customJPID: 'SJP227065', oids: ['BG-1'],
      filter: { tracecode: '', cbatch: '', bbatch: '', mbatch: '', kmbatch: '', mailNos: [] } }
  };
  assert.deepEqual(pushes, [expected, { ...expected, body: { ...expected.body, customTime: 1700000000222, oids: ['BG-2'] } }]);
});

test('an uncertain push is never automatically retried, even after a new lookup', async t => {
  const { lookup, push, pushes } = await pushPanel(t, () => { throw new Error('timeout'); });
  const result = await push(await lookup('BG-1'));
  assert.equal(result.http, 502);
  assert.equal(result.uncertain, true);
  assert.equal((await push(await lookup('BG-1'))).http, 409);
  assert.equal(pushes.length, 1);
});

test('concurrent requests for the same order only dispatch once', async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { lookup, push, pushes } = await pushPanel(t, async () => {
    await gate;
    return { status: 200, data: { status: 0 } };
  });
  const a = await lookup('BG-2'), b = await lookup('JPP2', 'track');
  const pending = [push(a), push(b)];
  setTimeout(release, 60);
  const replies = await Promise.all(pending);
  assert.deepEqual(replies.map(r => r.http).sort(), [200,409]);
  assert.equal(pushes.length, 1);
});

test('explicit China token expiry refreshes it and business failure is never reported as success', async t => {
  const { lookup, push, pushes } = await pushPanel(t, n => n === 1
    ? { status: 401, data: { status: -401 } } : { status: 200, data: { status: -2, message: 'Rejected' } });
  const reply = await push(await lookup('BG-1'));
  assert.equal(reply.http, 422);
  assert.deepEqual(pushes.map(p => p.token), ['china-access','fresh-access']);
});

test('combined login uses the Branch Manager scope and only reads opDelivery.timeStamp for OID or mailNo', async t => {
  const calls = [];
  const { send } = await panel(t, async (service, route, body, token) => {
    calls.push({service, route, body, token});
    if (route === '/public/auth/login') return success(service);
    return {status:200,data:{status:0,data:{
      id:'BG-1',mailNo:'JP991',status:'DELIVERED',createTime:1700000000111,clientInfo:{jpID:'PRIVATE'},
      opDelivery:{timeStamp:1700000000222, stationCode:'JP01', jpId:'PRIVATE'}
    }}};
  });
  const login = await send('logistics/login', {...credentials, includeBranch:true});
  assert.equal(login.data.branch?.authenticated, true);
  assert.deepEqual(calls[2], {service:'branch',route:'/public/auth/login',token:undefined,body:{
    jpId:'JP123',password:'local-test-only',system:'branch_service',subSystem:'branch_service_manager',subSystemId:'any'
  }});
  for (const identifier of ['BG-1','JP991']) {
    const reply = await send('logistics/delivery', {identifier});
    assert.equal(reply.http,200);
    assert.deepEqual(reply.data,{oid:'BG-1',mailNo:'JP991',branchStatus:'DELIVERED',timeStamp:1700000000222,stationCode:'JP01'});
    assert.deepEqual(calls.at(-1),{service:'branch',route:'/manager/order/get',body:{traceCode:identifier},token:'branch-access'});
  }
  assert.equal(calls.length,5);
  assert.equal((await send('logistics/push',{previewId:'BG-1',confirm:true})).http,409);
});

test('a Branch-only login needs no warehouse and never substitutes creation or tracking times for missing delivery', async t => {
  const {send} = await panel(t, async (service,route,body) => {
    if (route === '/public/auth/login') return success(service);
    return {status:200,data:{status:0,data:{
      id:body.traceCode === 'WRONG' ? 'OTHER' : body.traceCode,
      status:'ARRIVAL_SHELF',mailNo:'JP990',createTime:1700000000111,
      opDelivery:body.traceCode==='NONE' ? null : {timeStamp:body.traceCode==='FUTURE' ? 9999999999999 : 1700000000222}
    }}};
  });
  const query = identifier => send('logistics/delivery',{identifier});
  assert.equal((await query('BG-1')).http,401);
  const login = await send('logistics/login',{jpId:'JP123',password:'dummy',service:'branch'});
  assert.equal(login.http,200);
  assert.equal(login.data.warehouse.authenticated,false);
  assert.equal((await query('NONE')).http,422);
  assert.equal((await query('FUTURE')).http,422);
  assert.equal((await query('WRONG')).http,422);
  assert.equal((await query('BG-1')).data.branchStatus,'ARRIVAL_SHELF');
  assert.equal((await query('bad code')).http,400);
});

test('retry only the missing Branch session, then refresh its token without touching Warehouse or China', async t => {
  const services = [];
  let deniedOnce = true;
  const {send} = await panel(t,async (service,route,body,token) => {
    services.push(service);
    if (route==='/public/auth/login') {
      if (service==='branch' && deniedOnce) {deniedOnce=false;return denied;}
      return success(service);
    }
    if (route==='/public/auth/refresh') return success('new');
    if (token!=='new-access') return {status:401,data:{status:-401}};
    return {status:200,data:{status:0,data:{id:'BG-3',opDelivery:{timeStamp:'1700000000333'}}}};
  });
  const first=await send('logistics/login',{...credentials,includeBranch:true});
  assert.equal(first.data.branch?.authenticated,false);
  const retry=await send('logistics/login',{jpId:'JP123',password:'dummy',service:'branch'});
  assert.equal(retry.data.warehouse.authenticated,true);
  assert.equal(retry.data.china.authenticated,true);
  assert.equal((await send('logistics/delivery',{identifier:'BG-3'})).data.timeStamp,1700000000333);
  assert.deepEqual(services,['warehouse','china','branch','branch','branch','branch','branch']);
});

async function deliveryPanel(t, combined = false) {
  const pushes = [];
  const {send} = await panel(t, async (service, route, body, token) => {
    if (route === '/public/auth/login') return success(service);
    if (service === 'branch' && route === '/manager/order/get') {
      const code = body.traceCode;
      const id = code === 'JP2' ? 'BG-2' : code;
      return {status:200,data:{status:0,data:{
        id, mailNo:id === 'BG-2' ? 'JP2' : 'JP1',
        status:code === 'WAIT' ? 'ARRIVAL_SHELF' : 'DELIVERED',
        historyList:{trackList:code === 'DONE' ? [{status:'DELIVERED'}] : []},
        createTime:1700000000000,
        opDelivery:{timeStamp: id === 'BG-1' ? 1700000000111 : 1700000000222, jpId:'ANOTHER'}
      }}};
    }
    if (service === 'warehouse' && route === '/admin/order/get/id') {
      return {status:200,data:{status:0,data:{id:body.id,createTime:1700000000000}}};
    }
    pushes.push({service,route,body,token});
    return {status:200,data:{status:0}};
  });
  const login = await send('logistics/login', combined ? {...credentials,includeBranch:true} :
    {service:'delivery',jpId:'JP123',password:'local-test-only'});
  assert.equal(login.http,200);
  assert.equal(login.data.branch.authenticated,true);
  assert.equal(login.data.china.authenticated,true);
  assert.equal(login.data.warehouse.authenticated,combined);
  const lookup = async identifier => (await send('logistics/delivery',{identifier,preparePush:true})).data;
  const push = previewId => send('logistics/delivery-push',{previewId,confirm:true});
  return {send,lookup,push,pushes};
}

test('DELIVERED uses each verified opDelivery time and fixed SJP227065, never caller-supplied details', async t => {
  const {send,lookup,push,pushes}=await deliveryPanel(t);
  const first=await lookup('BG-1'), second=await lookup('JP2');
  assert.equal(first.customJPID,'SJP227065');
  assert.equal((await send('logistics/delivery-push',{previewId:first.previewId})).http,400);
  assert.equal((await send('logistics/delivery-push',{previewId:first.previewId,confirm:true,customJPID:'OTHER',customTime:1})).http,400);
  assert.equal(pushes.length,0);
  assert.equal((await push(first.previewId)).data.accepted,true);
  assert.equal((await push(second.previewId)).data.accepted,true);
  assert.equal((await push(first.previewId)).http,409);
  assert.equal((await lookup('BG-2')).previousPush,'accepted');
  assert.equal(pushes.length,2);
  for (const [i, request] of pushes.entries()) {
    assert.equal(request.service,'china');
    assert.equal(request.token,'china-access');
    assert.equal(request.route,'/admin/any/order/track/push');
    assert.deepEqual(request.body,{
      trackCodes:'',statusIDList:['DELIVERED'],isFile:2,isCustom:1,customJPID:'SJP227065',
      oids:[i === 0 ? 'BG-1' : 'BG-2'],customTime:i === 0 ? 1700000000111 : 1700000000222,
      filter:{tracecode:'',cbatch:'',bbatch:'',mbatch:'',kmbatch:'',mailNos:[]}
    });
  }
});

test('skip non-delivered or already tracked items and isolate sorting and delivery confirmations', async t => {
  const {send,lookup,push,pushes}=await deliveryPanel(t,true);
  assert.equal((await lookup('WAIT')).previewId,undefined);
  assert.equal((await lookup('DONE')).previewId,undefined);
  const sort = (await send('logistics/lookup',{identifier:'BG-1',inputType:'oid'})).data;
  const delivery = await lookup('BG-1');
  const sortPush = previewId => send('logistics/push',{previewId,confirm:true});
  assert.equal((await push(sort.previewId)).http,409);
  assert.equal((await sortPush(delivery.previewId)).http,409);
  assert.equal(pushes.length,0);
  assert.equal((await sortPush(sort.previewId)).http,200);
  assert.equal((await push(delivery.previewId)).http,200);
  assert.deepEqual(pushes.map(p=>p.body.statusIDList),[['ARRIVAL_SORT_CENTRE'],['DELIVERED']]);
});

test('the beginning of a 1992-order batch stays available when confirming the final rows', async t => {
  const {lookup,push,pushes}=await deliveryPanel(t);
  const first=await lookup('BG-1');
  for (let i=2; i<1992; i++) await lookup('BG-'+i);
  const last=await lookup('BG-1992');
  assert.equal(pushes.length,0);
  assert.equal((await push(first.previewId)).http,200);
  assert.equal((await push(last.previewId)).http,200);
  assert.deepEqual(pushes.map(p=>p.body.oids),[['BG-1'],['BG-1992']]);
});

test('offline panel uses the shared login, validates input, and resolves each station server-side', async t => {
  const calls = [];
  const { send } = await panel(t, async (service, route, payload, token) => {
    if (route === '/public/auth/login') return success(service);
    calls.push([service, route, payload, token]);
    const data = service === 'warehouse' ? { mailNo: 'TEST1', targetInfo: { stationCode: 'JP02' } } : null;
    return { status: 200, data: { status: 0, data } };
  });
  const sendOrder = body => send('logistics/offline', body);
  const order = { mailNo: 'test1', confirm: true };
  assert.equal((await sendOrder(order)).http, 401);
  await send('logistics/login', credentials);
  assert.equal((await sendOrder(order)).http, 401);
  await send('logistics/login', { ...credentials, service: 'branch' });
  for (const bad of [{ mailNo: 'test1' }, { ...order, stationCode: 'JP88' }, { ...order, mailNo: 'X Y' }]) {
    assert.equal((await sendOrder(bad)).http, 400);
  }
  assert.deepEqual((await sendOrder(order)).data, { mailNo: 'TEST1', stationCode: 'JP02', skipped: false });
  assert.equal((await sendOrder({ ...order, mailNo: 'TEST1' })).data.skipped, true);
  assert.deepEqual(calls, [
    ['branch', '/worker/order/shelf/recommend', { mailno: 'TEST1', shelfType: 'shelf' }, 'branch-access'],
    ['warehouse', '/admin/order/get', { mailNo: 'TEST1' }, 'warehouse-access'],
    ['branch', '/manager/order/undelivered', { type: 'TEXT', mailNo: 'TEST1', opStationCode: 'JP02' }, 'branch-access']
  ]);
});

test('offline refreshes only the expired Branch token on an explicit token error', async t => {
  const calls = [];
  const { send } = await panel(t, async (service, route, payload, token) => {
    if (route === '/public/auth/login') return success(service);
    calls.push([service, route, token]);
    if (route === '/public/auth/refresh') return success('renewed');
    if (token === 'branch-access') return { status: 200, data: { status: -2, message: 'The token is expired' } };
    return { status: 200, data: { status: 0, data: { mailNo: 'TEST2', targetInfo: { stationCode: 'JP33' } } } };
  });
  await send('logistics/login', { ...credentials, includeBranch: true });
  assert.equal((await send('logistics/offline', { mailNo: 'TEST2', confirm: true })).http, 200);
  assert.deepEqual(calls.map(c => c[2]), ['branch-access','branch-access','renewed-access','warehouse-access','renewed-access']);
});

test('offline wire format is one text/plain multipart field with no filename', async t => {
  const payload = { type: 'TEXT', mailNo: 'TEST3', opStationCode: 'JP03' };
  t.mock.method(global, 'fetch', async (url, options) => {
    assert.equal(url, 'https://admin-api.janapost.kz/branch_service/manager/order/undelivered');
    assert.equal(options.headers.Authorization, 'Bearer branch-access');
    const request = new Request(url, options);
    assert.match(options.body, /Content-Type: text\/plain\r\n/);
    const form = await request.formData();
    assert.deepEqual([...form], [['undeliveredOrder', JSON.stringify(payload)]]);
    return Response.json({ status: 0 });
  });
  await remoteLogistics('branch', '/manager/order/undelivered', payload, 'branch-access');
});
