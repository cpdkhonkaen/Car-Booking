import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import worker from '../cloudflare/staging-bridge/worker.js';
import {officeMail} from '../cloudflare/staging-bridge/mail.mjs';
import {thaiFiscalYear} from '../cloudflare/staging-bridge/booking-years.mjs';
const d=new DatabaseSync(':memory:');
d.exec(readFileSync(process.argv[2],'utf8'));
d.exec(readFileSync('cloudflare/admin.sql','utf8'));
const DB={
  prepare(sql){
    const stmt=d.prepare(sql);let params=[];
    return {bind(...args){params=args;return this},async all(){return {results:stmt.all(...params),meta:{rows_read:1,size_after:1024}}},async first(){return stmt.get(...params)},async run(){return stmt.run(...params)}};
  },
  async batch(tasks){d.exec('BEGIN');try{const out=await Promise.all(tasks.map(q=>q.all()));d.exec('COMMIT');return out}catch(e){d.exec('ROLLBACK');throw e}}
};
const env={DB,STAGING_BRIDGE_KEY:crypto.randomUUID(),GAS_URL:'https://script.google.com/macros/s/test/exec'};
const old=crypto.randomUUID(),next=crypto.randomUUID(),basic=crypto.randomUUID();
const named=d.prepare("SELECT Email,Role,ชื่อ FROM users WHERE trim(Email)<>'' ORDER BY lower(Role),source_row").all();
assert.equal(named.length,2);
let legacyCalls=0;
globalThis.fetch=async(url,opts)=>{
  legacyCalls++;
  const body=JSON.parse(JSON.parse(opts.body).data);
  assert.equal(body.action,'verifyLogin');
  const role=body.args[0]===old?'Admin':body.args[0]===basic?'User':null;
  return Response.json({ok:true,d1:true,result:{success:!!role,user:role?{email:'',role,name:role}:null}});
};
const requestApi=async(authToken,fn,args,range)=>{
  const jobs=[];
  const r=await worker.fetch(new Request('https://test.invalid/api',{method:'POST',headers:{Origin:'https://cpdkhonkaen.github.io'},body:JSON.stringify({fn,authToken,args,range})}),env,{waitUntil(x){jobs.push(x)}});
  await Promise.all(jobs);
  const json=await r.json();
  assert.notEqual(r.status,502,fn);
  return json.ok?json.result:r.status;
};
const run=(authToken,fn,...args)=>requestApi(authToken,fn,args);
const login=pass=>run('','loginWithPassword',pass);
const a=(await login(old)).authToken,u=(await login(basic)).authToken;
for(const fn of ['adminAccounts','cloudUsage','changePassword','saveVehicle','deleteVehicle','saveDriver','updateDriverLeave','saveSystemNotifications'])assert.equal(await run(u,fn),403);
assert.equal(await run(u,'disableLegacyPasswords',basic),403);
assert.ok((await run(a,'adminAccounts')).length>=3);
assert.equal((await run(a,'changePassword','Admin|',basic,next)).success,false);
assert.equal((await run(a,'changePassword','Admin|',old,next)).success,true);
assert.equal(await run(a,'getSessionUser'),403);
assert.equal((await login(old)).success,false);
const token=(await login(next)).authToken;
assert.ok(token);
const admin=(...args)=>run(token,...args);
// Exercise deletion on disposable fiscal-year boundaries in the in-memory copy only.
{
  d.exec('DELETE FROM login_limits');
  const add=d.prepare("INSERT INTO bookings(source_row,ID,วันที่เริ่ม,วันที่สิ้นสุด,สถานะ,ชื่อผู้จอง) VALUES(?,?,?,?,?,?)");
  const serial=Date.parse('2036-10-01T00:00Z')/86400000+25569;
  assert.equal(thaiFiscalYear(Date.parse('2026-09-30T16:59:59.999Z')),2569);
  assert.equal(thaiFiscalYear(Date.parse('2026-09-30T17:00:00Z')),2570);
  const current=thaiFiscalYear();
  const start=(current-544)+'-10-01';
  add.run(8000,'BK8999',start,start,'รออนุมัติ','test');
  const locked=(await admin('bookingYears')).find(r=>r.year===current);
  assert.equal(locked.locked,true);
  assert.deepEqual(await admin('deleteBookingYear',current,String(current),next,locked.revision),
    {success:false,message:'ห้ามลบรายการจองของปีงบประมาณปัจจุบัน'});
  assert.equal(d.prepare('SELECT ID FROM bookings WHERE source_row=8000').get().ID,'BK8999');
  d.exec('DELETE FROM bookings WHERE source_row=8000');
  add.run(8001,'BK9001','2036-09-30','2036-10-02','รออนุมัติ','test');
  add.run(8002,'BK9002',serial,serial,'รออนุมัติ','test');
  add.run(8003,'BK9003','2037-10-01','2037-10-01','รออนุมัติ','test');
  add.run(8004,'BK9004','2037-09-30','2037-10-01','ไม่อนุมัติ','test');
  const preview=async()=> (await admin('bookingYears')).find(r=>r.year===2580);
  const {count,pending,revision}=await preview();
  assert.equal(count,2);
  assert.equal(pending,1);
  const args=['deleteBookingYear',2580,'2580',next,revision];
  assert.equal(await run(u,...args),403);
  assert.equal(await run(u,'bookingYears'),403);
  assert.equal((await admin('deleteBookingYear',2580,'2580',basic,revision)).success,false);
  assert.equal((await admin('deleteBookingYear',2580,'2579',next,revision)).success,false);
  env.BRIDGE_READ_ONLY='1';
  assert.equal(await admin(...args),503);
  delete env.BRIDGE_READ_ONLY;
  d.exec("UPDATE bookings SET สถานะ='ไม่อนุมัติ' WHERE ID='BK9002'");
  assert.equal((await admin(...args)).success,false);
  assert.equal((await preview()).count,2);
  args[4]=(await preview()).revision;
  assert.deepEqual(await admin(...args),{success:true,year:2580,count:2});
  assert.equal(await preview(),undefined);
  assert.deepEqual((await admin('getBookings')).filter(r=>/^BK900/.test(r.ID)).map(r=>r.ID),['BK9003','BK9001']);
  assert.equal(d.prepare("SELECT ชื่อผู้จอง FROM bookings WHERE ID='BK9004'").get().ชื่อผู้จอง,null);
  d.exec('DELETE FROM bookings WHERE source_row BETWEEN 8001 AND 8004');
}
assert.ok((await admin('cloudUsage')).requests>0);
assert.equal(await admin('saveSystemNotifications',{}),400);
assert.ok((await admin('saveSystemNotifications',{newBooking:true,cancelRequest:false,editTimeRequest:true,expiry:false,driverLeave:true})).success);
const vehicle={type:'ทดสอบ',plate:'TEST',seats:4};
const v=await admin('saveVehicle',vehicle);
assert.ok(v.id);
assert.ok((await admin('updateVehicle',v.id,{...vehicle,status:'ซ่อมบำรุง'})).success);
assert.ok((await admin('deleteVehicle',v.id)).success);
const driver={name:'Test',vehiclePlates:['TEST']};
const x=await admin('saveDriver',driver);
assert.ok(x.id);
assert.ok((await admin('updateDriverStatus',x.id,'ลา')).success);
assert.ok((await admin('updateDriverLeave',x.id,'2030-01-01..2030-01-02')).success);
assert.ok((await admin('updateDriver',x.id,driver)).success);
assert.equal(d.prepare('SELECT วันลา FROM drivers WHERE ID=?').get(x.id).วันลา,'2030-01-01..2030-01-02');
assert.ok((await admin('deleteDriver',x.id)).success);
const {fleet}=await import('../cloudflare/staging-bridge/fleet.mjs');
const b=d.prepare("SELECT b.ID,s.driver,substr(s.begins,1,10) day FROM booking_slots s JOIN bookings b USING(source_row) JOIN drivers d ON s.driver=d.ID WHERE s.begins IS NOT NULL LIMIT 1").get();
let notified=false;
await fleet(DB,'updateDriverLeave',[b.driver,b.day],async(_,rows)=>{notified=rows.some(r=>r.ID===b.ID)});
assert.ok(notified);
assert.equal(d.prepare('SELECT สถานะ FROM bookings WHERE ID=?').get(b.ID).สถานะ,'รออนุมัติ');
assert.ok((await admin('logoutSession')).success);
assert.equal(await admin('getSessionUser'),403);

// Use disposable passwords and test turning off legacy auth only after all named accounts are ready.
d.exec('DELETE FROM login_limits');
const sharedToken=(await login(next)).authToken;
assert.equal((await run(sharedToken,'disableLegacyPasswords',next)).success,false);
const ids=[...named.map(row=>row.Role+'|'+row.Email.toLowerCase().trim()),'User|'];
const passwords=ids.map((_,i)=>String(i)+crypto.randomUUID().slice(0,4));
assert.equal((await run(sharedToken,'changePassword',ids[0],next,'abcd')).success,false);
for(const [i,id] of ids.entries()){
  assert.ok((await run(sharedToken,'changePassword',id,next,passwords[i])).success);
}
const namedAdmin=(await login(passwords[0])).authToken;
assert.ok((await run(namedAdmin,'adminAccounts')).every(row=>row.canDisableLegacy));
assert.equal((await run(namedAdmin,'disableLegacyPasswords',next)).success,false);
assert.ok((await run(namedAdmin,'disableLegacyPasswords',passwords[0])).success);
const beforeLegacyCalls=legacyCalls;
assert.equal(await run(sharedToken,'getSessionUser'),403);
assert.equal((await login(next)).success,false);
assert.equal((await login(basic)).success,false);
assert.equal((await run(namedAdmin,'adminAccounts')).length,3);
assert.equal(legacyCalls,beforeLegacyCalls);

d.exec('DELETE FROM login_limits');
const guestPassword=crypto.randomUUID(),newUserPassword=crypto.randomUUID();
const create=(role,name,password,current=passwords[0])=>run(namedAdmin,'createBookingAccount',role,name,password,current);
assert.equal((await create('Admin','Unexpected Admin',guestPassword)).success,false);
assert.equal((await create('Guest','Guest fixture',guestPassword,basic)).success,false);
assert.ok((await create('Guest','Guest fixture',guestPassword)).success);
assert.equal((await create('User','Duplicate fixture',guestPassword)).success,false);
assert.ok((await create('User','User fixture',newUserPassword)).success);
const afterCreate=await run(namedAdmin,'adminAccounts');
const guest=afterCreate.find(x=>x.role==='Guest');
assert.ok(guest?.removable);
assert.equal(afterCreate.find(x=>x.id===ids[0]).removable,false);
const guestLogin=await requestApi('','loginWithPassword',[guestPassword],{from:'2026-12-01',to:'2027-01-01'});
assert.equal(guestLogin.user.role,'Guest');
assert.ok(Math.abs(guestLogin.expiresAt-Date.now()-12*3600000)<5000);
assert.equal(await run(guestLogin.authToken,'bookingPush','key'),403);
assert.ok(guestLogin.initial.bookings.length>0);
assert.equal(guestLogin.initial.drivers.length,0);
assert.equal(guestLogin.initial.vehicles.length,0);
for(const row of guestLogin.initial.bookings){
  assert.equal(row.สถานะ,'อนุมัติแล้ว');
  assert.deepEqual(Object.keys(row).sort(),['วันที่เริ่ม','วันที่สิ้นสุด','เวลาออก','เวลากลับ','สถานะ'].sort());
}
for(const fn of ['getBookings','getDrivers','getVehicles','saveBooking','requestCancelBooking','printVehiclePermissionForm','adminAccounts','cloudUsage','createBookingAccount','deleteBookingAccount','changePassword']){
  assert.equal(await run(guestLogin.authToken,fn),403,fn);
}
assert.equal((await login(newUserPassword)).user.role,'User');
assert.equal((await run(namedAdmin,'deleteBookingAccount',ids[0],passwords[0])).success,false);
assert.equal((await run(namedAdmin,'deleteBookingAccount',guest.id,basic)).success,false);
assert.ok((await run(namedAdmin,'deleteBookingAccount',guest.id,passwords[0])).success);
assert.equal(await run(guestLogin.authToken,'getSessionUser'),403);
assert.equal((await login(guestPassword)).success,false);
assert.equal(legacyCalls,beforeLegacyCalls);

// Remembered sessions retain the existing server expiry and accept cookies only for resuming.
d.exec('DELETE FROM login_limits');
const sessionRequest=(fn,args=[],authToken='',cookie='',origin='https://cpdkhonkaen.github.io')=>
  worker.fetch(new Request('https://test.invalid/api',{
    method:'POST',headers:{Origin:origin,Cookie:cookie},body:JSON.stringify({fn,args,authToken})
  }),env);
const optedIn=await sessionRequest('loginWithPassword',[passwords[0],true]);
assert.equal(optedIn.status,200);
const setCookie=optedIn.headers.get('Set-Cookie');
assert.match(setCookie,/^__Host-car-booking-session=cb3\.[a-f0-9-]+;/);
assert.match(setCookie,/Max-Age=(2592000|259199[0-9]); Secure; HttpOnly; SameSite=None; Partitioned/);
assert.equal(optedIn.headers.get('Access-Control-Allow-Credentials'),'true');
const remembered=setCookie.split(';')[0];
const rememberedAuth=(await optedIn.json()).result.authToken;
assert.equal((await sessionRequest('resumeSession',[],rememberedAuth)).status,401);
assert.equal((await sessionRequest('resumeSession',[],'',remembered,'https://other.example')).status,403);
assert.equal((await sessionRequest('adminAccounts',[],'',remembered)).status,401);
const resumed=await sessionRequest('resumeSession',[],'',remembered);
assert.equal(resumed.status,200);
assert.equal(resumed.headers.get('Set-Cookie'),null);
assert.equal((await resumed.json()).result.authToken,rememberedAuth);
const testKeys=await crypto.subtle.generateKey({name:'ECDSA',namedCurve:'P-256'},true,['sign','verify']);
env.BOOKING_VAPID=JSON.stringify({
  privateKey:await crypto.subtle.exportKey('jwk',testKeys.privateKey),
  publicKey:Buffer.from(await crypto.subtle.exportKey('raw',testKeys.publicKey)).toString('base64url')
});
const ep='https://fcm.googleapis.com/fcm/send/mock';
const push=async(action,endpoint=ep)=> (await (await sessionRequest('bookingPush',[action,endpoint],rememberedAuth,remembered)).json()).result;
assert.equal((await sessionRequest('bookingPush',['enable',ep],rememberedAuth)).status,403);
assert.equal((await push('enable','https://example.org/not-a-push-service')).enabled,false);
assert.equal((await push('enable')).enabled,true);
assert.equal((await (await sessionRequest('checkBookingPush',[ep],'',remembered)).json()).result.enabled,true);
assert.equal((await sessionRequest('checkBookingPush',[ep])).status,401);
const userSession=await sessionRequest('loginWithPassword',[newUserPassword,true]);
const userCookie=userSession.headers.get('Set-Cookie').split(';')[0];
const userLogin=(await userSession.json()).result;
assert.ok(Math.abs(userLogin.expiresAt-Date.now()-30*86400000)<5000);
assert.equal((await sessionRequest('bookingPush',['enable',ep],userLogin.authToken,userCookie)).status,403);
assert.equal((await sessionRequest('checkBookingPush',[ep],'',userCookie)).status,403);
let pushes=0,saved=false;
globalThis.fetch=async(url,opts)=>{
  if(url===env.GAS_URL)return Response.json({ok:true,result:{success:saved,bookingId:'TEST'}});
  assert.equal(url,ep);
  const [head,claims,sig]=opts.headers.Authorization.split(',')[0].slice(8).split('.');
  assert.equal(JSON.parse(Buffer.from(claims,'base64url')).aud,new URL(ep).origin);
  assert.ok(await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},testKeys.publicKey,Buffer.from(sig,'base64url'),Buffer.from(head+'.'+claims)));
  assert.equal(opts.body.byteLength,0);
  pushes++;
  return new Response(null,{status:201});
};
const book=()=>run(userLogin.authToken,'saveBooking',{});
await book();assert.equal(pushes,0);
saved=true;
await book();assert.equal(pushes,1);
await push('disable');await book();assert.equal(pushes,1);
await push('enable');
await sessionRequest('loginWithPassword',[newUserPassword,true],'',remembered);
await book();assert.equal(pushes,1);
await push('enable');
const restoreExpiry=d.prepare('SELECT expires FROM app_sessions WHERE digest=(SELECT session_digest FROM admin_push)').get().expires;
d.exec('UPDATE app_sessions SET expires=0 WHERE digest IN (SELECT session_digest FROM admin_push)');
await book();assert.equal(pushes,1);
assert.equal((await sessionRequest('checkBookingPush',[ep],'',remembered)).status,403);
d.prepare('UPDATE app_sessions SET expires=? WHERE digest IN (SELECT session_digest FROM admin_push)').run(restoreExpiry);
const logout=await sessionRequest('logoutSession',[],rememberedAuth,remembered);
await book();assert.equal(pushes,1);
assert.equal(d.prepare('SELECT count(*) n FROM admin_push').get().n,0);
assert.match(logout.headers.get('Set-Cookie'),/Max-Age=0/);
assert.equal((await sessionRequest('resumeSession',[],'',remembered)).status,403);
const tabOnly=await sessionRequest('loginWithPassword',[passwords[2],false]);
assert.match(tabOnly.headers.get('Set-Cookie'),/Max-Age=0/);
const expires=await sessionRequest('loginWithPassword',[passwords[2],true]);
const cookieToExpire=expires.headers.get('Set-Cookie').split(';')[0];
const {digest}=await import('../cloudflare/staging-bridge/accounts.mjs');
d.prepare('UPDATE app_sessions SET expires=? WHERE digest=?').run(0,await digest((await expires.json()).result.authToken));
assert.equal((await sessionRequest('resumeSession',[],'',cookieToExpire)).status,403);

env.MAIL_URL=env.GAS_URL;
let checks=0;
globalThis.fetch=async(url,opts)=>{
  if(url===env.MAIL_URL){
    const ticket=JSON.parse(opts.body).mailTicket;
    const claim=body=>officeMail(new Request('https://test.invalid',{method:'POST',body}),env,'/mail/claim');
    assert.equal((await claim(ticket+'0')).status,403);
    assert.ok((await (await claim(ticket)).json()).probe);
    assert.equal((await claim(ticket)).status,403);
    checks++;
    return Response.redirect('https://script.googleusercontent.com/mock');
  }
  return Response.json({ok:true});
};
assert.equal((await officeMail(new Request('https://test.invalid',{method:'POST',body:'{"probe":true}'}),env,'/mail')).status,200);
assert.equal(checks,1);
console.log('Admin isolation, password rotation, revocation, usage, notifications, fleet CRUD, leave conflicts and single-use mail passed');
