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
const legacyPasswordInfo=document.getElementById('legacy-password-info');
const disableLegacyButton=document.getElementById('disable-legacy-passwords');
const accountForm=document.getElementById('booking-account-form');
const accountStatus=document.getElementById('booking-account-status');
const accountList=document.getElementById('booking-account-list');
const accountCreate=document.getElementById('booking-account-create');
let accountLoad=0;

function renderBookingAccounts(users){
  accountCreate.hidden=!users.some(u=>u.cloudOnly);
  accountList.replaceChildren();
  for(const user of users.filter(u=>u.designated)){
    const row=document.createElement('li');
    const label=document.createElement('div');
    const name=document.createElement('strong');
    const description=document.createElement('small');
    name.textContent=user.name;
    description.textContent=[user.role,user.email,user.self?'บัญชีของคุณ':''].filter(Boolean).join(' · ');
    label.append(name,description);
    row.append(label);
    if(user.removable){
      const button=document.createElement('button');
      button.type='button';
      button.className='btn btn-sm btn-outline-danger';
      button.textContent='ลบบัญชี';
      button.setAttribute('aria-label','ลบบัญชี '+user.name);
      button.addEventListener('click',()=>deleteBookingAccount(user,button));
      row.append(button);
    }
    accountList.append(row);
  }
}

async function loadAccounts(){
  const token=APP.authToken;
  const request=++accountLoad;
  passwordForm.hidden=true;
  legacyPasswordInfo.hidden=true;
  disableLegacyButton.hidden=true;
  passwordForm.reset();
  passwordStatus.textContent='กำลังโหลดบัญชี…';
  accountStatus.textContent='กำลังโหลดบัญชี…';
  try{
    const users=await gasCall('adminAccounts');
    if(token!==APP.authToken||request!==accountLoad)return;
    renderBookingAccounts(users);
    accountStatus.textContent='';
    const sel=passwordForm.elements.account;
    sel.replaceChildren(new Option('เลือกบัญชี',''));
    for(const u of users.filter(user=>user.designated??(user.email||user.role==='User')))sel.add(new Option(
      [u.role,u.name,u.email,u.managed?'Cloudflare':'ระบบเดิม',u.self?'บัญชีของคุณ':''].filter(Boolean).join(' · '),u.id));
    disableLegacyButton.hidden=!users.some(u=>u.canDisableLegacy);
    legacyPasswordInfo.textContent=users.some(u=>u.cloudOnly)
      ?'รหัสของบัญชีทั้งหมดในรายการจัดการผ่าน Cloudflare'
      :disableLegacyButton.hidden
        ?'เมื่อตั้งรหัสให้ครบทั้ง 3 บัญชี ให้เข้าสู่ระบบด้วยบัญชี Admin รายชื่อเพื่อปิดรหัสระบบเดิม'
        :'บัญชีทั้งสามตั้งรหัสแล้ว สามารถปิดรหัสระบบเดิมและรหัส Admin ส่วนกลางได้';
    legacyPasswordInfo.hidden=false;
    passwordStatus.textContent='';
    passwordForm.hidden=false;
  }catch(e){
    if(token!==APP.authToken||request!==accountLoad)return;
    accountCreate.hidden=true;
    accountList.replaceChildren();
    accountStatus.textContent=passwordStatus.textContent=e.message;
  }
}

accountForm.addEventListener('submit',async event=>{
  event.preventDefault();
  if(APP.currentUser?.role!=='Admin'||accountCreate.hidden)return;
  const token=APP.authToken;
  const {role,displayName,password,repeat,current}=accountForm.elements;
  if(password.value!==repeat.value){
    accountStatus.textContent='รหัสผ่านทั้งสองช่องไม่ตรงกัน';
    return;
  }
  const button=accountForm.querySelector('button[type="submit"]');
  button.disabled=true;
  accountStatus.textContent='กำลังสร้างบัญชี…';
  try{
    const result=await gasCall('createBookingAccount',role.value,displayName.value,password.value,current.value);
    if(!result.success)throw Error(result.message);
    accountForm.reset();
    accountCreate.open=false;
    await loadAccounts();
    if(token===APP.authToken)accountStatus.textContent='สร้างบัญชีแล้ว';
  }catch(error){
    if(token===APP.authToken)accountStatus.textContent=error.message;
  }finally{
    password.value=repeat.value=current.value='';
    button.disabled=false;
  }
});

async function deleteBookingAccount(user,button){
  if(APP.currentUser?.role!=='Admin')return;
  const token=APP.authToken;
  const approval=await Swal.fire({
    title:'ลบบัญชีผู้ใช้',
    text:`บัญชี ${user.name} จะหมดสิทธิ์เข้าใช้งานทันที ประวัติการจองยังอยู่`,
    input:'password',inputLabel:'รหัสผ่าน Admin ปัจจุบันของคุณ',
    inputAttributes:{autocomplete:'current-password'},inputValidator:value=>value?'':'กรุณากรอกรหัส Admin',
    showCancelButton:true,confirmButtonText:'ลบบัญชี',cancelButtonText:'ยกเลิก'
  });
  if(!approval.isConfirmed||token!==APP.authToken)return;
  button.disabled=true;
  try{
    const result=await gasCall('deleteBookingAccount',user.id,approval.value);
    if(!result.success)throw Error(result.message);
    await loadAccounts();
    if(token===APP.authToken)accountStatus.textContent='ลบบัญชีแล้ว';
  }catch(error){
    if(token===APP.authToken)accountStatus.textContent=error.message;
  }finally{
    button.disabled=false;
  }
}
passwordForm.addEventListener('submit',async event=>{
  event.preventDefault();
  const token=APP.authToken;
  if(APP.currentUser?.role!=='Admin')return;
  const {account,current,next,repeat}=passwordForm.elements;
  if(next.value!==repeat.value){passwordStatus.textContent='รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน';return}
  if([...next.value].length<5||[...next.value].length>128){
    passwordStatus.textContent='ใช้รหัสผ่านใหม่ 5–128 ตัวอักษร';
    return;
  }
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
disableLegacyButton.addEventListener('click',async ()=>{
  if(APP.currentUser?.role!=='Admin'||disableLegacyButton.hidden)return;
  const token=APP.authToken;
  const result=await Swal.fire({
    title:'ใช้เฉพาะ 3 บัญชีบน Cloudflare',
    text:'รหัสระบบเดิมและรหัส Admin ส่วนกลางจะใช้ไม่ได้ ยืนยันด้วยรหัส Admin ปัจจุบันของคุณ',
    input:'password',inputAttributes:{autocomplete:'current-password'},inputValidator:value=>value?'':'กรุณากรอกรหัส Admin',
    showCancelButton:true,confirmButtonText:'ปิดรหัสระบบเดิม',cancelButtonText:'ยกเลิก'
  });
  if(!result.isConfirmed||token!==APP.authToken)return;
  disableLegacyButton.disabled=true;
  try{
    const saved=await gasCall('disableLegacyPasswords',result.value);
    if(!saved.success)throw Error(saved.message);
    await loadAccounts();
    if(token===APP.authToken)passwordStatus.textContent='เปิดใช้รหัส Cloudflare เท่านั้นแล้ว';
  }catch(e){if(token===APP.authToken)passwordStatus.textContent=e.message}
  finally{disableLegacyButton.disabled=false}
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

async function reviewBookingYear(button) {
  if (APP.currentUser?.role !== 'Admin' || button.disabled) return;
  const token = APP.authToken;
  const active = () => APP.currentPage === 'system-settings' && token === APP.authToken && APP.currentUser?.role === 'Admin';
  button.disabled = true;
  try {
    const years = await gasCall('bookingYears');
    if (!active()) return;
    if (!years.length) return Swal.fire({icon:'info', title:'ไม่มีรายการจองให้ลบ'});
    const locked = years.find(row => row.locked);
    const available = years.filter(row => row.locked === false);
    const notice = locked
      ? `ปีงบประมาณ ${locked.year} เป็นปีปัจจุบัน ลบไม่ได้ (${locked.count} รายการ)`
      : 'ไม่สามารถลบปีงบประมาณปัจจุบันได้';
    if (!available.length) return Swal.fire({icon:'info', title:'ไม่มีปีที่ลบได้', text:notice});
    const period = year => `1 ต.ค. ${year - 1} – 30 ก.ย. ${year}`;
    const choice = await Swal.fire({
      title:'เลือกปีงบประมาณ', input:'select', inputPlaceholder:'เลือกปีงบประมาณ',
      text:notice,
      inputOptions:new Map(available.map(row => [String(row.year), `ปี ${row.year} · ${row.count} รายการ`])),
      inputValidator:value => value ? undefined : 'กรุณาเลือกปีงบประมาณ',
      showCancelButton:true, cancelButtonText:'ยกเลิก', confirmButtonText:'ตรวจสอบรายการ'
    });
    if (!choice.isConfirmed || !active()) return;
    const item = available.find(row => String(row.year) === choice.value);
    if (!item) return;
    const {year,count,approved,pending,revision} = item;
    const result = await Swal.fire({
      titleText:`ลบรายการจองปีงบประมาณ ${year}?`,
      html:`<div class="text-start">
        <p>วันเริ่มใช้รถ ${period(year)}</p>
        <p><strong>ทั้งหมด ${count} รายการ</strong><br>อนุมัติแล้ว ${approved} · รออนุมัติ ${pending} · อื่น ๆ ${count-approved-pending}</p>
        ${item.future ? '<p class="alert alert-warning">ปีงบประมาณนี้ยังไม่เริ่ม การลบจะรวมถึงรายการที่จองล่วงหน้าไว้ด้วย</p>' : ''}
        <p class="text-danger fw-bold">เมื่อลบแล้วจะกู้คืนจากหน้าเว็บไม่ได้</p>
        <label for="delete-year-confirm">พิมพ์ ${year} เพื่อยืนยันปีงบประมาณ</label>
        <input class="form-control mb-3" id="delete-year-confirm" autocomplete="off" maxlength="4" inputmode="numeric">
        <label for="delete-year-password">รหัสผ่าน Admin ของคุณ</label>
        <input class="form-control" type="password" id="delete-year-password" autocomplete="off">
      </div>`,
      showCancelButton:true, focusConfirm:false, focusCancel:true,
      cancelButtonText:'ยกเลิก', confirmButtonText:`ลบ ${count} รายการ`, confirmButtonColor:'#b91c1c',
      showLoaderOnConfirm:true, allowEscapeKey:()=>!Swal.isLoading(), allowOutsideClick:()=>!Swal.isLoading(),
      preConfirm:async()=>{
        if (!active()) return false;
        const typed = document.getElementById('delete-year-confirm').value;
        const field = document.getElementById('delete-year-password');
        if (typed !== String(year) || !field.value) {
          Swal.showValidationMessage('กรุณาพิมพ์ปีงบประมาณให้ตรงและกรอกรหัสผ่าน Admin');
          return false;
        }
        const password = field.value;
        field.value = '';
        const saved = await gasCall('deleteBookingYear',year,typed,password,revision);
        if (!saved?.success) {
          Swal.showValidationMessage(escapeAttr(saved?.message || 'ลบไม่สำเร็จ'));
          return false;
        }
        return saved;
      }
    });
    if (!result.isConfirmed || !active()) return;
    APP.allBookings = [];
    await Swal.fire({icon:'success',title:'ลบรายการจองแล้ว',text:`ปีงบประมาณ ${year} จำนวน ${result.value.count} รายการ`});
    await loadBookings(null,true);
  } catch (err) {
    if (active()) Swal.fire({icon:'error',title:'กรุณาตรวจสอบข้อมูลอีกครั้ง',text:err.message});
  } finally {
    button.disabled = false;
  }
}
