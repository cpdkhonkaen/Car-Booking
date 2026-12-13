const systemSettingsForm = document.getElementById('system-settings-form');
const systemSettingsStatus = document.getElementById('system-settings-status');
const systemIntegrations = document.getElementById('system-integrations');
const systemNotificationFields = [...systemSettingsForm.querySelectorAll('input[type="checkbox"]')];
let systemSettingsRequest = 0;

async function requestSystemSettings(action, token, extra) {
  if (token !== APP.authToken) throw Error('กรุณาเข้าสู่ระบบใหม่');
  return gasCall(action, extra?.notifications);
}

async function loadSystemSettings() {
  loadAccounts();
  const token = APP.authToken;
  const request = ++systemSettingsRequest;
  systemSettingsForm.hidden = true;
  systemIntegrations.hidden = true;
  systemSettingsStatus.textContent = 'กำลังโหลดการตั้งค่า…';
  try {
    const result = await requestSystemSettings('readSystemSettings', token);
    if (request !== systemSettingsRequest || token !== APP.authToken) return;
    systemNotificationFields.forEach(field => { field.checked = result.notifications[field.name]; });
    const calendar = result.calendarAccessible ? 'เข้าถึงได้' : 'ยังเข้าถึงไม่ได้';
    const line = result.lineConfigured ? 'ตั้งค่าแล้ว' : 'ยังไม่ได้ตั้งค่า';
    systemIntegrations.textContent = `Google Calendar ${calendar} · LINE ${line}`;
    systemIntegrations.hidden = false;
    systemSettingsForm.hidden = false;
    systemSettingsStatus.textContent = '';
  } catch (error) {
    if (request === systemSettingsRequest && token === APP.authToken) {
      systemSettingsStatus.textContent = error.message;
    }
  }
}

systemSettingsForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (APP.currentUser?.role !== 'Admin' || systemSettingsForm.hidden) return;
  const token = APP.authToken;
  const request = systemSettingsRequest;
  const fields = systemSettingsForm.querySelector('fieldset');
  const button = systemSettingsForm.querySelector('button');
  const notifications = Object.fromEntries(systemNotificationFields.map(field => [field.name, field.checked]));
  fields.disabled = button.disabled = true;
  systemSettingsStatus.textContent = 'กำลังบันทึก…';
  try {
    await requestSystemSettings('saveSystemNotifications', token, { notifications });
    if (request === systemSettingsRequest && token === APP.authToken) {
      systemSettingsStatus.textContent = 'บันทึกการตั้งค่าแล้ว';
    }
  } catch (error) {
    if (request === systemSettingsRequest && token === APP.authToken) {
      systemSettingsStatus.textContent = error.message;
    }
  } finally {
    fields.disabled = button.disabled = false;
  }
});

const passwordForm=document.getElementById('cloud-password');
const passwordStatus=document.getElementById('password-status');
async function loadAccounts(){
  const token=APP.authToken;
  passwordForm.hidden=true;
  passwordForm.reset();
  passwordStatus.textContent='กำลังโหลดบัญชี…';
  try{
    const users=await gasCall('adminAccounts');
    if(token!==APP.authToken)return;
    const sel=passwordForm.elements.account;
    sel.replaceChildren(new Option('เลือกบัญชี',''));
    for(const u of users)sel.add(new Option(
      [u.role,u.name,u.email||'รหัสส่วนกลาง',u.managed?'Cloudflare':'ระบบเดิม',u.self?'บัญชีของคุณ':''].filter(Boolean).join(' · '),u.id));
    passwordStatus.textContent='';
    passwordForm.hidden=false;
  }catch(e){if(token===APP.authToken)passwordStatus.textContent=e.message}
}
passwordForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const token=APP.authToken;
  if(APP.currentUser?.role!=='Admin')return;
  const {account,current,next,repeat}=passwordForm.elements;
  if(next.value!==repeat.value){passwordStatus.textContent='รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน';return}
  const button=passwordForm.querySelector('button');
  button.disabled=true;
  passwordStatus.textContent='กำลังบันทึก…';
  try{
    const result=await gasCall('changePassword',account.value,current.value,next.value);
    if(!result.success)throw Error(result.message);
    if(result.self){
      clearStoredAuthSession();
      showLoginScreen();
      document.getElementById('login-error').textContent='เปลี่ยนรหัสผ่านแล้ว กรุณาเข้าสู่ระบบด้วยรหัสใหม่';
    }else{
      await loadAccounts();
      passwordStatus.textContent='เปลี่ยนรหัสผ่านแล้ว';
    }
  }catch(e){if(token===APP.authToken)passwordStatus.textContent=e.message}
  finally{current.value=next.value=repeat.value='';button.disabled=false}
});
async function loadCloudUsage(){
  const refresh=document.getElementById('usage-refresh'), info=document.getElementById('usage-info');
  if(refresh.disabled||APP.currentUser?.role!=='Admin')return;
  const cards=document.getElementById('usage-cards'),stamp=document.getElementById('usage-time');
  const time=ms=>new Date(ms).toLocaleString('th-TH',{timeZone:'Asia/Bangkok',dateStyle:'medium',timeStyle:'short'});
  refresh.disabled=true;
  info.textContent='กำลังตรวจโควตา…';
  try{
    const r=await gasCall('cloudUsage');
    let high=false;
    cards.replaceChildren();
    for(const [label,used,max,icon] of [
      ['คำขอ Worker วันนี้',r.requests,100000,'activity'],['แถวที่ D1 อ่านวันนี้',r.reads,5000000,'database'],
      ['แถวที่ D1 เขียนวันนี้',r.writes,100000,'database'],['พื้นที่ฐานข้อมูลนี้',r.bytes==null?null:r.bytes/1e6,500,'database']]){
      const mb=max===500,known=Number.isFinite(used),pct=known?100*used/max:0;
      const fmt=n=>mb?n.toFixed(2)+' MB':n.toLocaleString('en-US');
      const box=document.createElement('article');
      box.className='card';
      const [fill,ink,tint]=pct>=95?['#df3342','#9e1826','#ffe6e9']:pct>=80?['#df9200','#794100','#fff1ca']:['#00b68b','#006452','#e6fbf4'];
      box.style.cssText=`--fill:${fill};--ink:${ink};--tint:${tint}`;
      high ||= pct>=80;
      box.innerHTML=`<header><i class="bi bi-${icon}"></i><div><b>${label}</b><small>ลิมิตฟรีต่อ${mb?'ฐานข้อมูล':'วัน'}</small></div>
        <em>${known?pct.toFixed(2)+'%':'—'}</em></header><p class="my-3"><strong>${known?fmt(used):'—'}</strong> / ${fmt(max)}</p>
        <div class="meter"><div style="width:${Math.min(pct,100)}%"></div></div>`;
      cards.append(box);
    }
    stamp.textContent=time(r.now);
    info.textContent=(high?'⚠ ใช้โควตาถึง 80% แล้ว โปรดตรวจยอดรวมทันที · ':'')+
      'ยอดรายวันเป็นค่าประมาณจากคำขอที่ใช้ D1 ผ่าน Worker ระบบจองรถเท่านั้น'+(r.started?' เริ่มนับเมื่อ '+time(r.started):' ยังไม่มียอดที่บันทึก')+' โควตาใช้ร่วมกันทั้งบัญชี';
  }catch(e){info.textContent='อัปเดตไม่ได้ · '+e.message}
  finally{refresh.disabled=false}
}
