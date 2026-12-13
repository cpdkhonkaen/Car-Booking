const allowed = new Set(['saveVehicle','updateVehicle','deleteVehicle','saveDriver','updateDriver',
  'deleteDriver','updateDriverLeave','updateDriverStatus']);
export const fleetAction = fn=>allowed.has(fn);
const fail=message=>({success:false,message});
const dateOK=s=>/^\d{4}-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&new Date(s).toISOString().startsWith(s);
const clean=s=>String(s??'').trim();
function ranges(value){
  const result=[];
  for(const line of clean(value).split(/[,\n]+/).map(clean).filter(Boolean)){
    const [start,end=start,extra]=line.split('..');
    if(extra!==undefined||!dateOK(start)||!dateOK(end)||end<start)return null;
    result.push({start,end});
  }
  return result;
}
export async function fleet(db,fn,args,notify){
  if(!allowed.has(fn))throw Error();
  const driver=fn.includes('Driver'), table=driver?'drivers':'vehicles', create=fn.startsWith('save');
  const id=args[0], input=args[create?0:1];
  if(!create && (typeof id!=='string'||!(/^[DV]\d+$/.test(id))))return fail('รหัสไม่ถูกต้อง');
  if(fn.startsWith('delete')){
    const match=driver?'trim(คนขับ)=drivers.ID':'trim(ทะเบียนรถ)=trim(vehicles.ทะเบียนรถ)';
    const row=await db.prepare(`DELETE FROM ${table} WHERE ID=? AND NOT EXISTS
      (SELECT 1 FROM bookings WHERE ${match} AND สถานะ NOT IN ('ไม่อนุมัติ','ยกเลิกการจอง')
      ${driver?'':"AND (CASE WHEN typeof(วันที่สิ้นสุด) IN ('real','integer') THEN date(วันที่สิ้นสุด+2415018.5) ELSE date(วันที่สิ้นสุด) END)>=date('now','+7 hours')"}) RETURNING ID`).bind(id).first();
    return row?{success:true}:fail('ไม่พบข้อมูลหรือมีการจองที่ยังใช้งานอยู่');
  }
  let fields={}, leave;
  if(fn==='updateDriverStatus')fields.สถานะ=input;
  else if(fn==='updateDriverLeave')leave=input;
  else{
    if(!input||typeof input!=='object'||Array.isArray(input))return fail('ข้อมูลไม่ครบ');
    const x=input;
    if(driver){
      fields={ชื่อ:clean(x.name),เบอร์โทร:clean(x.phone),เลขใบขับขี่:clean(x.lic),ประเภทใบขับขี่:clean(x.lictype)||'ท.2',
        วันหมดอายุใบขับขี่:clean(x.licexp),หมายเหตุ:clean(x.note),รถที่ดูแล:clean(x.vehiclePlates).split(/[,，\n]/).map(clean).filter(Boolean).join(', '),รูปคนขับ:clean(x.imageUrl)};
      if(!fields.ชื่อ)return fail('กรุณาระบุชื่อคนขับ');
      if(create)fields.สถานะ=x.status||'ว่างงาน';
      leave=x.leaveDates??(create?'':undefined);
    }else{
      fields={ประเภทรถ:clean(x.type),ทะเบียนรถ:clean(x.plate),จำนวนที่นั่ง:Number(x.seats),สถานะรถ:x.status||'พร้อมใช้งาน',รูปรถ:clean(x.imageUrl),วันหมดอายุป้ายภาษี:clean(x.taxExpiry)};
      if(!fields.ทะเบียนรถ||!Number.isSafeInteger(fields.จำนวนที่นั่ง)||fields.จำนวนที่นั่ง<1||
        !['พร้อมใช้งาน','ซ่อมบำรุง'].includes(fields.สถานะรถ))return fail('ตรวจสอบทะเบียน จำนวนที่นั่ง และสถานะรถ');
    }
    if(x.imageUrl&&!/^https?:\/\//i.test(x.imageUrl))return fail('กรุณาใช้ลิงก์รูปภาพ http หรือ https');
    if(Object.values(fields).some(v=>String(v).length>2048||/[<>]/.test(v)))return fail('รูปแบบข้อมูลไม่ถูกต้อง');
  }
  if('สถานะ' in fields&&!['ว่างงาน','ลา'].includes(fields.สถานะ))return fail('สถานะไม่ถูกต้อง');
  const periods=ranges(leave);
  if(!periods||fn==='updateDriverLeave'&&typeof leave!=='string')return fail('รูปแบบวันลาไม่ถูกต้อง');
  if(leave!==undefined)fields.วันลา=periods.map(p=>p.start===p.end?p.start:p.start+'..'+p.end).join('\n');
  const cols=Object.keys(fields),values=Object.values(fields);
  if(create){
    const [,insert]=await db.batch([
      db.prepare('UPDATE fleet_sequence SET number=number+1 WHERE kind=?').bind(table),
      db.prepare(`INSERT INTO ${table}(source_row,ID,${cols}) SELECT (SELECT coalesce(max(source_row),1)+1 FROM ${table}),
        printf('${driver?'D':'V'}%03d',number),${cols.map(()=>'?')} FROM fleet_sequence WHERE kind=? RETURNING ID`).bind(...values,table)]);
    return {success:true,id:insert.results[0].ID};
  }
  const update=db.prepare(`UPDATE ${table} SET ${cols.map(c=>c+'=?')} WHERE ID=? RETURNING ID`).bind(...values,id);
  const tasks=[];
  if(periods.length){
    const filter=`source_row IN (SELECT b.source_row FROM bookings b JOIN booking_slots s ON b.source_row=s.source_row
      JOIN drivers d ON d.ID=? AND (b.คนขับ=d.ID OR b.ชื่อคนขับ=d.ชื่อ)
      WHERE EXISTS(SELECT 1 FROM json_each(?) j WHERE substr(s.begins,1,10)<=json_extract(j.value,'$.end')
      AND substr(s.ends,1,10)>=json_extract(j.value,'$.start')))`;
    const params=[id,JSON.stringify(periods)];
    tasks.push(db.prepare('SELECT ID,ชื่อ FROM drivers WHERE ID=?').bind(id),
      db.prepare(`SELECT ID,ชื่อผู้จอง,วันที่เริ่ม,วันที่สิ้นสุด,เวลาออก,เวลากลับ,สถานที่,"Calendar Event ID" FROM bookings WHERE ${filter}`).bind(...params),
      db.prepare(`UPDATE bookings SET สถานะ='รออนุมัติ',"Calendar Event ID"='',หมายเหตุคนขับ='คนขับมีวันลาทับกับวันที่จอง กรุณาตรวจสอบและอนุมัติใหม่' WHERE ${filter}`).bind(...params));
  }
  const result=await db.batch([...tasks,update]);
  if(!result.at(-1).results.length)return fail('ไม่พบรายการ');
  const affected=result[1]?.results||[];
  if(affected.length)await notify(result[0].results[0],affected,periods);
  return {success:true,affectedBookings:affected.length,affectedBookingIds:affected.map(b=>b.ID),
    message:affected.length?'คืนสถานะเป็นรออนุมัติ '+affected.length+' รายการ เนื่องจากทับวันลา':'บันทึกข้อมูลแล้ว'};
}
