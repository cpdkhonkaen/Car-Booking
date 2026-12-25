import {auth,config,accountLabels} from './accounts.mjs';
import {fleet,fleetAction} from './fleet.mjs';
import {usage} from './usage.mjs';
import {notifyAdmins,pushSettings} from './push.mjs';
import {bookingYears,deleteBookingYear} from './booking-years.mjs';
const origin = 'https://cpdkhonkaen.github.io';
const rememberedSessionName = '__Host-car-booking-session';
const sessionTokenPattern = /^cb3\.[a-f0-9-]{72}$/;
function rememberedCookie(token='',maxAge=0) {
  return `${rememberedSessionName}=${token}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=None; Partitioned`;
}
function rememberedToken(request) {
  for(const cookie of (request.headers.get('Cookie')||'').split(';')){
    const prefix=rememberedSessionName+'=';
    const pair=cookie.trim();
    if(pair.startsWith(prefix)){
      const token=pair.slice(prefix.length);
      if(sessionTokenPattern.test(token))return token;
    }
  }
  return '';
}
const reads = new Set(['getInitialData','getBookings','getDrivers','getVehicles']);
const accountWrites = new Set(['changePassword','disableLegacyPasswords','createBookingAccount','deleteBookingAccount']);
const guestMethods = new Set(['getInitialData','getSessionUser','logoutSession']);
const methods = new Set([...reads,'getSessionUser','loginWithPassword','logoutSession','cloudUsage','adminAccounts',
  ...accountWrites,'bookingPush','checkBookingPush','bookingYears','deleteBookingYear',
  'requestCancelBooking','requestEditBookingDateTime','saveBooking','printVehiclePermissionForm',
  'approveBooking','rejectBooking','changeBookingStatus','toggleVehicleRequestSentStatus','editBookingBooker',
  'applyEditBookingDateTimeRequest','clearEditBookingDateTimeRequest','assignDriver',
  'saveVehicle','updateVehicle','deleteVehicle','saveDriver','updateDriver','deleteDriver',
  'updateDriverLeave','updateDriverStatus','readSystemSettings','saveSystemNotifications']);

const bookingOverlap = `(CASE WHEN typeof(วันที่สิ้นสุด) IN ('integer','real') THEN date(วันที่สิ้นสุด+2415018.5) ELSE date(วันที่สิ้นสุด) END)>=?
 AND (CASE WHEN typeof(วันที่เริ่ม) IN ('integer','real') THEN date(วันที่เริ่ม+2415018.5) ELSE date(วันที่เริ่ม) END)<?`;
export const rangeSql = `SELECT * FROM bookings INDEXED BY booking_window WHERE ${bookingOverlap} ORDER BY source_row DESC`;
const guestRangeSql = `SELECT วันที่เริ่ม,วันที่สิ้นสุด,เวลาออก,เวลากลับ,สถานะ
  FROM bookings INDEXED BY booking_window WHERE ${bookingOverlap} AND สถานะ='อนุมัติแล้ว' ORDER BY source_row DESC`;
export const badgeSql = `SELECT
 count(*) FILTER (WHERE สถานะ='รออนุมัติ') +
 count(*) FILTER (WHERE สถานะ NOT IN ('ยกเลิกการจอง','ไม่อนุมัติ') AND trim(เหตุผลขอแก้ไขวันเวลา)<>'') AS actions,
 count(*) FILTER (WHERE สถานะ='อนุมัติแล้ว' AND coalesce(คนขับ,'')='') AS unassigned
 FROM bookings`;

function display(row) {
  const result = {};
  for (let [key,value] of Object.entries(row)) {
    if (key==='source_row') continue;
    if (key.includes('เบอร์โทร')) value=String(value||'').trim().replace(/^(\d{9})$/,'0$1');
    if (typeof value==='number') {
      if (/^(เวลาออก|เวลากลับ)(ใหม่)?$/.test(key)) {
        const minutes=Math.round(((value%1+1)%1)*1440);
        value=[Math.floor(minutes/60)%24,minutes%60].map(n=>String(n).padStart(2,'0')).join(':');
      } else if (/^วัน(?:ที่|หมดอายุ)/.test(key) && value>0) {
        const iso=new Date(Math.round((value-25569)*86400000)).toISOString();
        value=/^(วันที่จอง|วันที่ขอยกเลิก|วันที่ขอแก้ไขวันเวลา)$/.test(key)
          ? iso.slice(0,16).replace('T',' ') : iso.slice(0,10);
      }
    }
    result[key]=value??'';
  }
  return result;
}
function validRange(range) {
  return [range?.from,range?.to].every(d=>typeof d==='string' && /^\d{4}-\d\d-\d\d$/.test(d)
    && Number.isFinite(Date.parse(d)) && new Date(d).toISOString().startsWith(d))
    && range.from<range.to && Date.parse(range.to)-Date.parse(range.from)<=62*86400000;
}
async function data(db,fn,range) {
  const rows=async q=>(await q.all()).results.map(display).filter(r=>Object.values(r).some(v=>v!==''));
  const vehicles=()=>rows(db.prepare('SELECT * FROM vehicles ORDER BY source_row'));
  const drivers=()=>rows(db.prepare('SELECT * FROM drivers ORDER BY source_row'));
  if(fn==='getVehicles')return vehicles();
  if(fn==='getDrivers')return drivers();
  const bookings=()=>rows(range?db.prepare(rangeSql).bind(range.from,range.to)
    :db.prepare("SELECT * FROM bookings WHERE สถานะ IS NOT '__reserved_id__' ORDER BY source_row DESC"));
  if(fn==='getBookings')return bookings();
  const initial=fn==='getInitialData';
  const [v,d,b,badge]=await Promise.all([initial?vehicles():undefined,initial?drivers():undefined,bookings(),db.prepare(badgeSql).first()]);
  return {vehicles:v,drivers:d,bookings:b,badge,range};
}
async function guestCalendar(db,range) {
  const {results}=await db.prepare(guestRangeSql).bind(range.from,range.to).all();
  const date=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}(?:$|[T ])/.test(value)?value.slice(0,10):'';
  const time=value=>typeof value==='string'&&/^\d{1,2}:\d{2}(?::\d{2})?$/.test(value)?value.split(':').slice(0,2).join(':'):'';
  const bookings=results.map(display).map(row=>({
    วันที่เริ่ม:date(row.วันที่เริ่ม),วันที่สิ้นสุด:date(row.วันที่สิ้นสุด),
    เวลาออก:time(row.เวลาออก),เวลากลับ:time(row.เวลากลับ),สถานะ:'อนุมัติแล้ว'
  })).filter(row=>row.วันที่เริ่ม&&row.เวลาออก);
  return {vehicles:[],drivers:[],bookings,badge:{actions:0,unassigned:0},range};
}
export async function legacy(env,body) {
  if(!env.STAGING_BRIDGE_KEY || env.STAGING_BRIDGE_KEY.length<32 ||
    !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(env.GAS_URL))throw Error('configuration');
  const data=JSON.stringify({...body,ts:Date.now(),nonce:crypto.randomUUID()});
  const enc=new TextEncoder();
  const key=await crypto.subtle.importKey('raw',enc.encode(env.STAGING_BRIDGE_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const sig=btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.sign('HMAC',key,enc.encode('booking-v1:'+data)))));
  const response=await fetch(env.GAS_URL,{method:'POST',redirect:'manual',headers:{'Content-Type':'text/plain;charset=UTF-8'},
    body:JSON.stringify({data,sig})});
  if(response.status===302 || response.status===303){
    const url=new URL(response.headers.get('location'),env.GAS_URL);
    if(url.origin!=='https://script.googleusercontent.com')throw Error('redirect');
    const output=await fetch(url.href,{redirect:'manual'});
    if(output.ok && output.headers.get('content-type')?.includes('json'))return output.json();
    throw Error('output-'+output.status);
  }
  if(!response.ok || !response.headers.get('content-type')?.includes('json'))throw Error('upstream-'+response.status);
  return response.json();
}
export async function api(request,env,ctx){
  if(request.headers.get('Origin')!==origin)return new Response(null,{status:403});
  const headers={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Credentials':'true','Access-Control-Allow-Methods':'POST',
    'Access-Control-Allow-Headers':'Content-Type','Access-Control-Max-Age':'600','Vary':'Origin','Cache-Control':'no-store'};
  const reply=(body,status=200,cookie)=>Response.json(body,{
    headers:cookie?{...headers,'Set-Cookie':cookie}:headers,status
  });
  if(request.method==='OPTIONS')return new Response(null,{headers,status:204});
  if(request.method!=='POST')return reply({ok:false},405);
  try{
    const raw=await request.text();
    if(raw.length>64000)return reply({ok:false},413);
    const {fn:action,args=[],authToken:suppliedToken,range}=JSON.parse(raw);
    const resume=action==='resumeSession';
    const fn=resume?'getSessionUser':action;
    if(!methods.has(fn)||!Array.isArray(args)||args.length>8 ||
        (range!==undefined&&!validRange(range)) || (fn==='getInitialData'&&!range))return reply({ok:false},400);
    const authToken=resume||fn==='checkBookingPush'?rememberedToken(request):suppliedToken;
    if(fn!=='loginWithPassword' && (!authToken||typeof authToken!=='string')){
      if(resume)return reply({ok:false,error:'เบราว์เซอร์ไม่มีเซสชันที่จดจำไว้'},401,rememberedCookie());
      return reply({ok:false},401);
    }
    const read=reads.has(fn);
    if(env.BRIDGE_READ_ONLY==='1'&&accountWrites.has(fn))return reply({ok:false,error:'ระบบปิดปรับปรุง'},503);
    const cfg=await config(env.DB);
    const session=await auth(env,request,cfg,legacy,fn,args,authToken);
    const user=session.user;
    if(!session.result&&!user)return reply({ok:false,error:'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่'},403,resume?rememberedCookie():undefined);
    if(user?.role==='Guest'&&!guestMethods.has(fn))return reply({ok:false,error:'Guest ดูปฏิทินการจองได้อย่างเดียว'},403);
    const admin=user?.role==='Admin';
    const signed=body=>legacy(env,{...body,cloudUser:user,options:cfg.notifications});
    if(!session.result&&!read&&fn!=='getSessionUser'){
      if(!admin&&!['requestCancelBooking','requestEditBookingDateTime','saveBooking','printVehiclePermissionForm'].includes(fn))
        return reply({ok:false,error:'ไม่มีสิทธิ์ใช้งาน'},403);
      if(fn==='cloudUsage')return reply({ok:true,result:await usage(env.DB)});
      if(fn==='adminAccounts')return reply({ok:true,result:await accountLabels(env.DB,user,cfg)});
      if(fn==='readSystemSettings'&&cfg.notifications&&cfg.integrations){
        if(ctx)ctx.waitUntil(syncSettings(env,signed));
        return reply({ok:true,result:{...cfg.integrations,notifications:cfg.notifications}});
      }
      if(fn==='readSystemSettings')return reply({ok:true,result:await syncSettings(env,signed)});
      if(env.BRIDGE_READ_ONLY==='1'&&fn!=='readSystemSettings')return reply({ok:false,error:'ระบบปิดปรับปรุง'},503);
      if(fn==='bookingYears')return reply({ok:true,result:await bookingYears(env.DB)});
      if(fn==='deleteBookingYear'){
        if(!admin||!session.confirmedAdmin)return reply({ok:false,error:'ไม่มีสิทธิ์ใช้งาน'},403);
        return reply({ok:true,result:await deleteBookingYear(env.DB,args[0],args[1],args[3])});
      }
      if(fn==='bookingPush'||fn==='checkBookingPush'){
        if(!admin||authToken!==rememberedToken(request))return reply({ok:false,error:'กรุณาอนุญาตคุกกี้และล็อกอินเป็น Admin บนอุปกรณ์นี้'},403);
        const result=fn==='checkBookingPush'
          ?await pushSettings(env,authToken,'status',args[0])
          :await pushSettings(env,authToken,args[0],args[1]);
        return reply({ok:true,result});
      }
      if(fleetAction(fn)){
        const result=await fleet(env.DB,fn,args,async(driver,rows,periods)=>{
          const task=signed({action:'leaveEffects',driver,bookings:rows.map(display),periods}).then(r=>{if(!r.ok)throw Error('Calendar')});
          if(ctx)ctx.waitUntil(task);else await task;
        });
        return reply({ok:true,result});
      }
      if(fn==='saveSystemNotifications'){
        const options=args[0],keys=['newBooking','cancelRequest','editTimeRequest','expiry','driverLeave'];
        if(!options||Object.keys(options).length!==keys.length||keys.some(k=>typeof options[k]!=='boolean'))
          return reply({ok:false,error:'การตั้งค่าไม่ครบ'},400);
        await env.DB.prepare("INSERT OR REPLACE INTO app_config VALUES('notifications',?)").bind(JSON.stringify(options)).run();
        return reply({ok:true,result:{notifications:options,success:true}});
      }
    }
    const payload=session.result||read||fn==='getSessionUser'
      ?{ok:true,d1:true,result:session.result||{success:true,user,apiVersion:'2026-07-12-auth-v2'}}
      :await signed({action:fn,args});
    if(!payload.ok)return reply({ok:false,error:payload.error||payload.message},403);
    if(fn==='saveBooking'&&payload.result?.success===true&&payload.result.bookingId){
      const task=notifyAdmins(env).catch(()=>console.warn('Booking push failed'));
      if(ctx)ctx.waitUntil(task);else await task;
    }
    if(resume)payload.result.authToken=authToken;
    let cookie;
    if(fn==='logoutSession')cookie=rememberedCookie();
    if(fn==='loginWithPassword'&&payload.result?.success){
      const old=rememberedToken(request);
      if(old&&env.BOOKING_VAPID)await pushSettings(env,old,'disable');
      const {authToken,expiresAt}=payload.result;
      cookie=args[1]===true&&sessionTokenPattern.test(authToken)&&Number.isFinite(expiresAt)
        ?rememberedCookie(authToken,Math.max(0,Math.floor((expiresAt-Date.now())/1000)))
        :rememberedCookie();
    }
    if(read || (range && ['loginWithPassword','getSessionUser'].includes(fn) && payload.result?.success)){
      const session=payload.result;
      if(!session?.success || !['Admin','User','Guest'].includes(session.user?.role)||payload.d1!==true)
        return reply({ok:false,error:'ระบบยังไม่พร้อมอ่าน D1'},503);
      const result=session.user.role==='Guest'
        ?await guestCalendar(env.DB,range)
        :await data(env.DB,read && fn==='getInitialData'?'calendar':read?fn:'getInitialData',range);
      return reply({ok:true,result:read?result:{...session,initial:result}},200,cookie);
    }
    return reply({ok:true,result:payload.result??payload},200,cookie);
  }catch(error){
    if(error instanceof RangeError&&error.message.startsWith('กรุณารอ'))return reply({ok:false,error:error.message},429);
    return reply({ok:false,error:'ติดต่อระบบจองรถไม่ได้ กรุณาตรวจสอบสถานะก่อนทำรายการอีกครั้ง'},502);
  }
}

async function syncSettings(env,signed){
  const p=await signed({action:'readSystemSettings',args:[]});
  if(!p.ok||!p.notifications)throw Error('settings');
  const status={lineConfigured:!!p.lineConfigured,calendarAccessible:!!p.calendarAccessible};
  await env.DB.batch([
    env.DB.prepare("INSERT OR IGNORE INTO app_config VALUES('notifications',?)").bind(JSON.stringify(p.notifications)),
    env.DB.prepare("INSERT INTO app_config VALUES('integrations',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value<>excluded.value").bind(JSON.stringify(status))
  ]);
  return {...status,notifications:p.notifications};
}
