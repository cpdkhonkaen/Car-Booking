import {createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Worker} from 'node:worker_threads';
import {runInNewContext} from 'node:vm';
import worker from '../cloudflare/staging-bridge/worker.js';

const dir=mkdtempSync(join(tmpdir(),'booking-'));
const file=join(dir,'test.db');
const db=new DatabaseSync(file);
db.exec(`CREATE TABLE bookings(source_row INTEGER PRIMARY KEY, ID, ทะเบียนรถ, วันที่เริ่ม, วันที่สิ้นสุด, เวลาออก, เวลากลับ, สถานะ, คนขับ, เหตุผลขอแก้ไขวันเวลา);
CREATE TABLE drivers(source_row INTEGER PRIMARY KEY, ID);
CREATE TABLE vehicles(source_row INTEGER PRIMARY KEY, ID);`);
db.exec(readFileSync('cloudflare/booking.sql','utf8'));
const insert=db.prepare('INSERT INTO bookings VALUES (?,?,?,?,?,?,?,?,?,?)');
const pending='รออนุมัติ',approved='อนุมัติแล้ว';
for(const id of [2,3]) insert.run(id,id,'A','2026-12-01','2026-12-02','20:00','10:00',pending,'D','');
const gate=new Int32Array(new SharedArrayBuffer(4));
const attempts=[2,3].map(id=>new Promise((resolve,reject)=>{
  const w=new Worker(`
    const {workerData:{file,gate,id},parentPort}=require('node:worker_threads');
    const db=new (require('node:sqlite').DatabaseSync)(file);
    db.exec('PRAGMA busy_timeout=3000');
    const q=db.prepare("UPDATE bookings SET สถานะ='อนุมัติแล้ว' WHERE source_row=?");
    if(Atomics.add(gate,0,1)===0)Atomics.wait(gate,0,1,3000);else Atomics.notify(gate,0);
    try {q.run(id);parentPort.postMessage('ok')} catch(e){parentPort.postMessage(e.message)}
    db.close();
  `,{eval:true,workerData:{file,id,gate}});
  w.once('message',resolve);w.once('error',reject);
}));
assert.deepEqual((await Promise.all(attempts)).sort(),['booking conflict','ok']);
const serial=Date.parse('2026-12-02')/86400000+25569;
for(const [plate,driver] of [['A','E'],['B','D']]){
  assert.throws(()=>insert.run(4,4,plate,serial,serial,0.25,0.5,approved,driver,''),/conflict/);
}
insert.run(4,4,'A',serial,serial,10/24,0.5,approved,'D','');
assert.throws(()=>db.exec("UPDATE bookings SET เวลาออก='09:59' WHERE source_row=4"),/conflict/);
insert.run(5,5,'B','2027-02-01','2027-02-02','09:00','11:00',pending,'E','');
const origin='https://cpdkhonkaen.github.io';
db.exec("CREATE TABLE app_config(key TEXT PRIMARY KEY,value TEXT)");
let count=0;
const env={GAS_URL:'https://script.google.com/macros/s/test/exec',STAGING_BRIDGE_KEY:crypto.randomUUID(),DB:{
  prepare(sql){
    count++;
    const stmt=db.prepare(sql);
    let args=[];
    return {bind(...values){args=values;return this},all:()=>({results:stmt.all(...args)}),first:()=>stmt.get()};
  }
}};
globalThis.fetch=async (url,options)=>{
  const {data,sig}=JSON.parse(options.body);
  assert.equal(createHmac('sha256',env.STAGING_BRIDGE_KEY).update('booking-v1:'+data).digest('base64'),sig);
  const body=JSON.parse(data);
  return Response.json(body.authToken==='valid'?{ok:true,d1:true,result:{success:true,user:{role:'User'}}}:{ok:false});
};
const send=(body,site=origin,method='POST',path='/api')=>worker.fetch(new Request('https://test.invalid'+path,{
  method,headers:{Origin:site},body:method==='POST'?JSON.stringify(body):undefined
}),env);
assert.equal((await send({},origin,'OPTIONS')).headers.get('access-control-allow-origin'),origin);
assert.equal((await send({},origin+'.example')).status,403);
assert.equal((await send({},origin,'POST','/query')).status,401);
assert.equal((await send({fn:'getBookings'})).status,401);
assert.equal((await send({fn:'getBookings',authToken:'bad'})).status,403);
assert.equal((await send({fn:'scheduledExpiry',authToken:'valid'})).status,400);
assert.equal((await send({fn:'getInitialData',range:{from:'2026-01-01',to:'2027-01-01'}})).status,400);
assert.equal(count,1);
const range={from:'2026-12-02',to:'2026-12-03'};
const response=await send({fn:'getSessionUser',range,authToken:'valid'});
const {result:{initial}}=await response.json();
assert.equal(initial.bookings.length,3);
assert.equal(initial.bookings[0].เวลาออก,'10:00');
assert.equal(initial.badge.actions,2);
assert.equal(initial.bookings[0].source_row,undefined);
assert.equal(count,6);
assert.equal((await send({fn:'editBookingBooker',authToken:'valid',args:['BK1',{role:'Admin'}]})).status,403);
{
  const test = new DatabaseSync(':memory:');
  test.exec(`CREATE TABLE bookings(source_row INTEGER, ID TEXT, ชื่อผู้จอง TEXT, ตำแหน่ง TEXT, กลุ่มงาน TEXT, สถานะ TEXT, "Calendar Event ID" TEXT);
    INSERT INTO bookings VALUES(2,'BK1','เดิม','ก','ข','อนุมัติแล้ว','event1'),(3,'BK2','เดิม','ก','ข','รออนุมัติ','')`);
  const lookup = id => test.prepare('SELECT * FROM bookings WHERE ID=?').get(id);
  let description,backup;
  const gas = {
    SHEET_BOOKINGS:'Bookings', STATUS_APPROVED:'อนุมัติแล้ว', _withScriptLock_:fn=>fn(),
    _findRowById_:(_,id)=>({rowIndex:lookup(id).source_row,obj:lookup(id)}),
    _d1Write_:([{sql,params}])=>assert.equal(test.prepare(sql).run(...params).changes,1),
    _bookingCalendar_:()=>({getEventById:id=>id==='event1' && {setDescription:v=>description=v}}),
    _bookingEventDescription_:b=>b.ชื่อผู้จอง, _backupBookingAfterApproval_:id=>backup=id
  };
  runInNewContext(readFileSync('apps-script/system-settings.gs','utf8'),gas);
  const edit = gas._editBookingBooker_;
  const before = lookup('BK1');
  const changes = {ชื่อผู้จอง:'ใหม่',ตำแหน่ง:'ค',กลุ่มงาน:'ง'};
  assert.equal(edit('BK1',{...changes,ตำแหน่ง:'   '},before).success,false);
  assert.equal(edit('BK1',{...changes,สถานะ:'ยกเลิกการจอง'},before).success,true);
  assert.deepEqual({...lookup('BK1')},{...before,...changes});
  assert.equal(description,'ใหม่');
  assert.equal(backup,'BK1');
  assert.equal(edit('BK1',changes,before).success,false);
  assert.equal(lookup('BK2').ชื่อผู้จอง,'เดิม');
  assert.equal(edit('BK2',changes,lookup('BK2')).success,true);
  assert.equal(lookup('BK2').สถานะ,'รออนุมัติ');
  assert.equal(backup,'BK1');
  test.close();
}
db.close();
rmSync(file);rmSync(dir,{recursive:true});
const html=readFileSync('index.html','utf8');
for(const m of html.matchAll(/<script(?: [^>]*)?>([\s\S]*?)<\/script>/g))new Function(m[1]);
let calls=0;
const context={APP:{authToken:'valid',dataCacheGeneration:0},BOOKING_API:'https://test.invalid',AbortSignal,
  pendingReads:new Map(),DATA_MUTATION_FUNCTIONS:new Set(),handleAuthSessionFailure(){},
  fetch:async (url,opts)=>{calls++;assert.equal(opts.method,'POST');assert.equal(url,context.BOOKING_API);return Response.json({ok:true,result:[]})}};
runInNewContext(html.slice(html.indexOf('function gasCall('),html.indexOf('/* ===',html.indexOf('function gasCall('))),context);
await Promise.all(Array.from({length:10},()=>context.gasCall('getBookings')));
assert.equal(calls,1);
assert.equal(context.pendingReads.size,0);
let clock=0,calendarReads=0;
const calendarContext={
  Date:{now:()=>clock},calendarCache:new Map(),displayBadge(){},
  async gasCall(fn,range){assert.equal(fn,'getInitialData');calendarReads++;return {range,bookings:[],badge:{}}}
};
runInNewContext(html.slice(html.indexOf('function cacheCalendar('),html.indexOf('function acceptSessionData(')),calendarContext);
const december={from:'2026-11-29',to:'2027-01-10'};
const november={from:'2026-11-01',to:'2026-12-13'};
await calendarContext.loadCalendarRange(december);
await calendarContext.loadCalendarRange(november);
clock=14*60*1000;
await calendarContext.loadCalendarRange(december);
await calendarContext.loadCalendarRange({from:'2026-12-06',to:'2026-12-13'});
assert.equal(calendarReads,2);
clock=15*60*1000;
await calendarContext.loadCalendarRange(december);
assert.equal(calendarReads,3);

const newStorage=()=>{
  const storage=new Map();
  return {
    getItem:key=>storage.get(key)??null,
    setItem:(key,value)=>storage.set(key,value),
    removeItem:key=>storage.delete(key)
  };
};
let restores=0,shownLogin=0,initialLoaded=false;
const restoreContext={
  localStorage:newStorage(),sessionStorage:newStorage(),APP:{},
  CLIENT_API_VERSION:'expected',document:{getElementById:()=>({textContent:''})},
  showLoginScreen(){shownLogin++},
  acceptSessionData(){initialLoaded=true},
  async gasCall(action){
    assert.equal(action,'resumeSession');
    restores++;
    return {success:true,user:{role:'User'},authToken:'synthetic-tab-session',initial:{},apiVersion:'expected'};
  }
};
runInNewContext(html.slice(html.indexOf('const REMEMBER_DEVICE_KEY'),html.indexOf('function clearStoredAuthSession('))+
  html.slice(html.indexOf('async function loadCurrentUser('),html.indexOf('function applyCurrentUser(')),restoreContext);
assert.equal(await restoreContext.loadCurrentUser(),false);
assert.equal(restores,0);
assert.equal(shownLogin,1);
restoreContext.setRememberDevice(true);
assert.equal(await restoreContext.loadCurrentUser(),true);
assert.equal(restores,1);
assert.equal(initialLoaded,true);
assert.equal(restoreContext.APP.currentUser.role,'User');
assert.equal(restoreContext.sessionStorage.getItem('vehicleBookingAuthToken'),'synthetic-tab-session');
// A queued push must be checked against the current browser session at delivery.
const listeners={},messages=[];
let pushStatus=401;
const registration={
  scope:origin+'/Car-Booking/',
  pushManager:{async getSubscription(){return {endpoint:'https://fcm.googleapis.com/fcm/send/mock'}}},
  async showNotification(title,options){messages.push({title,options})}
};
runInNewContext(readFileSync('sw.js','utf8'),{
  URL,self:{registration,clients:{openWindow:async url=>url},addEventListener:(name,fn)=>{listeners[name]=fn}},
  async fetch(url,opts){
    assert.equal(opts.credentials,'include');
    assert.equal(JSON.parse(opts.body).fn,'checkBookingPush');
    return Response.json({result:{enabled:pushStatus===200}},{status:pushStatus});
  }
});
for(pushStatus of [401,403,503,200]){
  let task;
  listeners.push({waitUntil(p){task=p}});
  await task;
  assert.equal(messages.length,pushStatus===200?1:0);
}
assert.equal(messages[0].options.tag,'car-booking-new');
assert.equal(messages[0].options.actions[0].title,'ดูรายการจอง');
for(const action of ['','view-bookings']){
  let task,closed=false;
  listeners.notificationclick({action,notification:{tag:'car-booking-new',close(){closed=true}},waitUntil(p){task=p}});
  assert.equal(await task,registration.scope+'?booking-notifications=1');
  assert.equal(closed,true);
}
console.log('Concurrency, date boundaries, D1 reads, auth, CORS, inline scripts and 10:1 dedup passed.');
