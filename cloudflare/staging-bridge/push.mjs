import {config,currentProfile,digest} from './accounts.mjs';

function pushOrigin(endpoint){
  if(typeof endpoint!=='string'||endpoint.length>2048)return;
  let url;
  try{url=new URL(endpoint)}catch{return}
  if(url.protocol!=='https:'||url.username||url.password||url.port||url.hash||url.pathname==='/')return;
  if(['fcm.googleapis.com','updates.push.services.mozilla.com','web.push.apple.com'].includes(url.hostname)
    ||url.hostname.endsWith('.notify.windows.com')||url.hostname.endsWith('.push.apple.com'))return url.origin;
}

export async function pushSettings(env,token,action,endpoint){
  if(!env.BOOKING_VAPID||!token.startsWith('cb3.'))return {available:false};
  const hash=await digest(token);
  if(action==='disable'){
    await env.DB.prepare('DELETE FROM admin_push WHERE session_digest=?').bind(hash).run();
    return {success:true};
  }
  if(action==='key')return {publicKey:JSON.parse(env.BOOKING_VAPID).publicKey};
  if(!pushOrigin(endpoint))return {enabled:false};
  if(action==='enable'){
    await env.DB.prepare('INSERT OR REPLACE INTO admin_push(endpoint,session_digest) VALUES(?,?)').bind(endpoint,hash).run();
    return {enabled:true};
  }
  const row=await env.DB.prepare('SELECT 1 AS enabled FROM admin_push WHERE endpoint=? AND session_digest=?').bind(endpoint,hash).first();
  return {enabled:!!row};
}

const encode=s=>new TextEncoder().encode(s);
const base64=bytes=>btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
const part=obj=>base64(encode(JSON.stringify(obj)));
async function authorization(origin,key,publicKey){
  const header=part({typ:'JWT',alg:'ES256'});
  const claims=part({aud:origin,exp:Math.floor(Date.now()/1000)+3600,sub:'https://cpdkhonkaen.github.io/Car-Booking/'});
  const input=header+'.'+claims;
  const sig=await crypto.subtle.sign({name:'ECDSA',hash:'SHA-256'},key,encode(input));
  return 'vapid t='+input+'.'+base64(new Uint8Array(sig))+', k='+publicKey;
}

// Empty Web Push signal. No booking details leave the app.
export async function notifyAdmins(env){
  if(!env.BOOKING_VAPID)return;
  const cfg=await config(env.DB);
  const {results}=await env.DB.prepare(
    'SELECT endpoint,session_digest,profile,version FROM admin_push JOIN app_sessions ON digest=session_digest WHERE expires>?'
  ).bind(Date.now()).all();
  if(!results.length)return;
  const {privateKey,publicKey}=JSON.parse(env.BOOKING_VAPID);
  const key=await crypto.subtle.importKey('jwk',privateKey,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
  for(const row of results){
    const origin=pushOrigin(row.endpoint);
    if(!origin||currentProfile(cfg,row)?.role!=='Admin')continue;
    try{
      const response=await fetch(row.endpoint,{method:'POST',redirect:'error',signal:AbortSignal.timeout(6000),
        headers:{Authorization:await authorization(origin,key,publicKey),TTL:'60',Urgency:'high'},body:new Uint8Array(0)});
      if([404,410].includes(response.status)){
        await env.DB.prepare('DELETE FROM admin_push WHERE endpoint=? AND session_digest=?').bind(row.endpoint,row.session_digest).run();
      }else if(!response.ok)console.warn('Booking push rejected',response.status);
    }catch{console.warn('Booking push unavailable')}
  }
}
