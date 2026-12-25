const enc=new TextEncoder();
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
export const digest=s=>crypto.subtle.digest('SHA-256',enc.encode(s)).then(hex);
const keyOf=u=>u.role+'|'+(u.accountId||String(u.email||'').trim().toLowerCase());
const failed={success:false,message:'รหัสผ่านไม่ถูกต้อง'};
const legacyRole=u=>['Admin','User'].includes(u?.role);
const nonAdminRoles=new Set(['User','Guest']);
const valid=u=>legacyRole(u)||u?.role==='Guest';
const managed=u=>nonAdminRoles.has(u.role)&&typeof u.accountId==='string'&&u.accountId.startsWith('cb-');
const activeEntries=(entries,legacyIds)=>Array.isArray(legacyIds)
  ?entries.filter(({user})=>managed(user)||legacyIds.includes(keyOf(user)))
  :entries;
function validPassword(password) {
  if(typeof password!=='string'||password!==password.trim())return false;
  const length=[...password].length;
  return length>=5&&length<=128;
}
async function keyed(env,text){
  const key=await crypto.subtle.importKey('raw',enc.encode(env.STAGING_BRIDGE_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  return hex(await crypto.subtle.sign('HMAC',key,enc.encode('account-v1:'+text)));
}
async function verifier(env,password,salt){
  const material=await crypto.subtle.importKey('raw',enc.encode(await keyed(env,'password:'+password)),'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',salt:enc.encode(salt),iterations:100000,hash:'SHA-256'},material,256));
}
function equal(a,b){
  let d=a.length^b.length;
  for(let i=0;i<a.length;i++)d|=a.charCodeAt(i)^b.charCodeAt(i);
  return d===0;
}
export async function config(db){
  return Object.fromEntries((await db.prepare('SELECT key,value FROM app_config').all()).results.map(x=>[x.key,JSON.parse(x.value)]));
}
export async function accounts(db,user){
  const all=[{name:'ผู้ดูแลระบบ',email:'',role:'Admin'},{name:'ผู้ใช้งาน',email:'',role:'User'},user];
  const rows=await db.prepare('SELECT Email,Role,ชื่อ FROM users').all();
  for(const r of rows.results)if(r.Email)all.push({name:r.ชื่อ||r.Email,email:r.Email,role:String(r.Role).toLowerCase()==='admin'?'Admin':'User'});
  return Array.from(new Map(all.map(u=>[keyOf(u),u])).values());
}
function designatedAccounts(users) {
  const admins=users.filter(u=>u.role==='Admin'&&u.email);
  const usersWithEmail=users.filter(u=>u.role==='User'&&u.email);
  return [...admins,...(usersWithEmail.length?usersWithEmail:users.filter(u=>u.role==='User'))];
}
function accountsReady(users, entries) {
  return users.length === 3 && users.filter(u => u.role === 'Admin').length === 2 &&
    users.every(u => entries.some(e => keyOf(e.user) === keyOf(u)));
}
export function currentProfile(cfg,row){
  if(!row)return;
  const profile=JSON.parse(row.profile);
  const active=activeEntries(cfg.credentials||[],cfg.cloudPasswordsOnly);
  const entry=active.find(e=>keyOf(e.user)===keyOf(profile));
  if((!Array.isArray(cfg.cloudPasswordsOnly)||entry)&&(entry?.version||'')===row.version)return profile;
}
export async function auth(env,request,cfg,legacy,fn,args,token){
  const db=env.DB, now=Date.now(), savedEntries=cfg.credentials||[];
  const enabledIds=cfg.cloudPasswordsOnly;
  const cloudOnly=Array.isArray(enabledIds);
  const entries=activeEntries(savedEntries,enabledIds);
  const call=async(action,args=[],authToken)=>legacy(env,{action,args,authToken});
  const lookup=u=>entries.find(e=>keyOf(e.user)===keyOf(u));
  const limit=async()=>{
    const bucket=await keyed(env,'limit:'+request.headers.get('CF-Connecting-IP')+':'+Math.floor(now/300000));
    const row=await db.prepare('INSERT INTO login_limits VALUES (?,1,?) ON CONFLICT(bucket) DO UPDATE SET attempts=attempts+1 WHERE attempts<15 RETURNING attempts').bind(bucket,now+300000).first();
    if(!row)throw new RangeError('กรุณารอ 5 นาทีแล้วลองอีกครั้ง');
  };
  async function check(value,legacyOnly=false){
    if(typeof value!=='string'||!value.trim()||value.length>256)return;
    const password=value.trim();
    if(entries.length&&!legacyOnly){
      const tag=await keyed(env,'lookup:'+password);
      const entry=entries.find(e=>equal(e.tag,tag));
      if(entry)return equal(entry.hash,await verifier(env,password,entry.version))?entry.user:null;
    }
    if(cloudOnly) return;
    const p=await call('verifyLogin',[password]);
    if(!p.ok||!p.d1)throw Error();
    if(!p.result?.success||!legacyRole(p.result.user))return;
    if(legacyOnly||!lookup(p.result.user))return p.result.user;
  }
  if(fn==='loginWithPassword'){
    await limit();
    const user=await check(args[0]);
    if(!user)return {result:failed};
    const authToken='cb3.'+crypto.randomUUID()+crypto.randomUUID();
    const expiresAt=now+(legacyRole(user)?30*86400000:12*3600000);
    await db.prepare('INSERT INTO app_sessions VALUES(?,?,?,?)').bind(await digest(authToken),JSON.stringify(user),expiresAt,lookup(user)?.version||'').run();
    return {result:{success:true,user,authToken,expiresAt,apiVersion:'2026-07-12-auth-v2'}};
  }
  let user;
  if(token.startsWith('cb3.')){
    const hash=await digest(token);
    if(fn==='logoutSession'){
      await db.prepare('DELETE FROM app_sessions WHERE digest=?').bind(hash).run();
      return {result:{success:true}};
    }
    const row=await db.prepare('SELECT profile,version FROM app_sessions WHERE digest=? AND expires>?').bind(hash,now).first();
    user=currentProfile(cfg,row);
  }else{
    if (cloudOnly) return fn === 'logoutSession' ? {result:{success:true}} : {};
    const p=await call(fn==='logoutSession'?fn:'getSessionUser',[],token);
    if(fn==='logoutSession')return {result:{success:true}};
    if(p.ok&&p.d1&&p.result?.success&&legacyRole(p.result.user)&&!lookup(p.result.user))user=p.result.user;
  }
  if(!valid(user))return {};
  const bad=message=>({result:{success:false,message}});
  const currentAdmin=async password=>{
    await limit();
    const verified=await check(password);
    return verified && keyOf(verified)===keyOf(user);
  };
  if(fn==='deleteBookingYear'&&user.role==='Admin'){
    if(!await currentAdmin(args[2]))return bad('รหัสผ่าน Admin ไม่ถูกต้อง');
    return {user,confirmedAdmin:true};
  }
  const replaceCredentials=async updated=>db.prepare(
    "UPDATE app_config SET value=? WHERE key='credentials' AND value=? AND EXISTS (SELECT 1 FROM app_config WHERE key='cloudPasswordsOnly') RETURNING key"
  ).bind(JSON.stringify(updated),JSON.stringify(savedEntries)).first();
  if(user.role==='Admin'&&fn==='createBookingAccount'){
    if(!cloudOnly)return bad('เปิดใช้รหัส Cloudflare สำหรับบัญชีเดิมก่อน');
    const [role,displayName,password,current]=args;
    const name=typeof displayName==='string'?displayName.trim():'';
    if(!nonAdminRoles.has(role)||!name||[...name].length>80||/[\x00-\x1f\x7f]/.test(name))
      return bad('ระบุชื่อบัญชีและเลือกสิทธิ์ User หรือ Guest');
    if(!validPassword(password))return bad('ใช้รหัส 5–128 ตัวอักษร ไม่มีช่องว่างหัวท้าย');
    if(!await currentAdmin(current))return bad('รหัสผู้ดูแลปัจจุบันไม่ถูกต้อง');
    const tag=await keyed(env,'lookup:'+password);
    if(savedEntries.some(entry=>equal(entry.tag,tag)))return bad('รหัสนี้มีบัญชีใช้อยู่แล้ว กรุณาเลือกรหัสอื่น');
    const version=crypto.randomUUID();
    const newUser={accountId:'cb-'+crypto.randomUUID(),name,role,email:''};
    const hash=await verifier(env,password,version);
    const row=await replaceCredentials([...savedEntries,{user:newUser,version,tag,hash}]);
    return row?{result:{success:true}}:bad('ข้อมูลเปลี่ยนแปลง กรุณาโหลดใหม่');
  }
  if(user.role==='Admin'&&fn==='deleteBookingAccount'){
    const [id,current]=args;
    const entry=entries.find(e=>keyOf(e.user)===id);
    if(!cloudOnly||!entry||!nonAdminRoles.has(entry.user.role))return bad('ลบได้เฉพาะบัญชี User และ Guest');
    if(!await currentAdmin(current))return bad('รหัสผู้ดูแลปัจจุบันไม่ถูกต้อง');
    const row=await replaceCredentials(savedEntries.filter(e=>keyOf(e.user)!==id));
    return row?{result:{success:true}}:bad('ข้อมูลเปลี่ยนแปลง กรุณาโหลดใหม่');
  }
  if(fn==='disableLegacyPasswords'&&user.role==='Admin'){
    if(cloudOnly)return {result:{success:true}};
    await limit();
    const selected=designatedAccounts(await accounts(db,user));
    if(!user.email||!accountsReady(selected,entries))
      return bad('ตั้งรหัสบน Cloudflare ให้ครบทั้ง 3 บัญชี แล้วเข้าสู่ระบบด้วยบัญชี Admin รายชื่อก่อน');
    const who=await check(args[0]);
    if(!who||keyOf(who)!==keyOf(user))return bad('รหัสผู้ดูแลปัจจุบันไม่ถูกต้อง');
    const row=await db.prepare(`INSERT OR IGNORE INTO app_config (key,value)
      SELECT 'cloudPasswordsOnly',? WHERE EXISTS
        (SELECT 1 FROM app_config WHERE key='credentials' AND value=?) RETURNING key`)
      .bind(JSON.stringify(selected.map(keyOf)),JSON.stringify(entries)).first();
    return row?{result:{success:true}}:bad('ข้อมูลเปลี่ยนแปลง กรุณาโหลดใหม่');
  }
  if(fn==='changePassword'&&user.role==='Admin'){
    await limit();
    const [id,current,next]=args;
    const target=entries.find(e=>keyOf(e.user)===id)?.user ||
      (!cloudOnly?(await accounts(db,user)).find(u=>keyOf(u)===id):undefined);
    if(!target||!validPassword(next))
      return bad('ใช้รหัส 5–128 ตัวอักษร ไม่มีช่องว่างหัวท้าย');
    const who=await check(current);
    if(!who||keyOf(who)!==keyOf(user))return bad('รหัสผู้ดูแลปัจจุบันไม่ถูกต้อง');
    const tag=await keyed(env,'lookup:'+next);
    if(entries.some(e=>equal(e.tag,tag))||await check(next,true))return bad('กรุณาเลือกรหัสอื่น');
    const version=crypto.randomUUID(),hash=await verifier(env,next,version);
    const value=JSON.stringify([...savedEntries.filter(e=>keyOf(e.user)!==id),{user:target,version,tag,hash}]);
    const row=await db.prepare("INSERT INTO app_config VALUES('credentials',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value WHERE value=? AND EXISTS (SELECT 1 FROM app_config WHERE key='cloudPasswordsOnly')=? RETURNING key")
      .bind(value,JSON.stringify(savedEntries),Number(cloudOnly)).first();
    return row?{result:{success:true,self:id===keyOf(user)}}:bad('ข้อมูลเปลี่ยนแปลง กรุณาโหลดใหม่');
  }
  return {user};
}
export async function accountLabels(db,user,cfg){
  const users=await accounts(db,user);
  const enabledIds=cfg.cloudPasswordsOnly;
  const cloudOnly=Array.isArray(enabledIds);
  const designated=designatedAccounts(users);
  const canDisableLegacy=!cloudOnly && !!user.email && accountsReady(designated,cfg.credentials||[]);
  const entries=activeEntries(cfg.credentials||[],enabledIds);
  const profiles=cloudOnly?entries.map(e=>e.user):users;
  return profiles.map(u=>({id:keyOf(u),name:u.name,role:u.role,email:u.email,
    designated:cloudOnly||designated.some(d=>keyOf(d)===keyOf(u)),
    removable:cloudOnly&&nonAdminRoles.has(u.role),
    managed:entries.some(e=>keyOf(e.user)===keyOf(u)),self:keyOf(u)===keyOf(user),cloudOnly,canDisableLegacy}));
}
