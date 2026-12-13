import {digest} from './accounts.mjs';
const enc=new TextEncoder();
const hex=b=>Array.from(new Uint8Array(b),v=>v.toString(16).padStart(2,'0')).join('');
const message=id=>enc.encode('mail-v1:'+id);
export async function officeMail(request,env,path){
  const reject=()=>new Response(null,{status:403});
  try{
    const key=await crypto.subtle.importKey('raw',enc.encode(env.STAGING_BRIDGE_KEY),{name:'HMAC',hash:'SHA-256'},false,['sign','verify']);
    const raw=await request.text();
    if(path==='/mail/claim'){
      if(!/^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(raw))return reject();
      const [id,sig]=raw.split('.');
      if(!await crypto.subtle.verify('HMAC',key,Uint8Array.from(sig.match(/../g),x=>parseInt(x,16)),message(id)))return reject();
      const job=await env.DB.prepare('DELETE FROM mail_jobs WHERE digest=? AND expires>? RETURNING message').bind(await digest(raw),Date.now()).first();
      return job?new Response(job.message,{headers:{'Cache-Control':'no-store','Content-Type':'application/json'}}):reject();
    }
    if(raw.length>64000||!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(env.MAIL_URL))return reject();
    const job=JSON.parse(raw);
    if(job.probe!==true&&(!/^[^@,;\s]+@[^@,;\s]+$/.test(job.to)||!job.body||!job.subject))return reject();
    const id=hex(crypto.getRandomValues(new Uint8Array(32)));
    const mailTicket=id+'.'+hex(await crypto.subtle.sign('HMAC',key,message(id)));
    const hash=await digest(mailTicket);
    await env.DB.prepare('INSERT INTO mail_jobs VALUES(?,?,?)').bind(hash,raw,Date.now()+120000).run();
    try{
      const r=await fetch(env.MAIL_URL,{method:'POST',body:JSON.stringify({mailTicket}),redirect:'manual'});
      const url=new URL(r.headers.get('location'));
      if(url.origin!=='https://script.googleusercontent.com')throw Error();
      const response=await fetch(url.href,{redirect:'manual'});
      if(!(await response.json()).ok)throw Error();
      return Response.json({ok:true});
    }finally{await env.DB.prepare('DELETE FROM mail_jobs WHERE digest=?').bind(hash).run()}
  }catch{return new Response(null,{status:502})}
}
