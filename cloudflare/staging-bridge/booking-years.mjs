import {digest} from './accounts.mjs';

export function thaiFiscalYear(now=Date.now()){
  const bangkok=new Date(now+7*3600000);
  return bangkok.getUTCFullYear()+543+(bangkok.getUTCMonth()>=9?1:0);
}

// D1 contains both spreadsheet serials and ISO dates. Use the same conversion as the calendar.
const yearSql = `strftime('%Y',CASE WHEN typeof(วันที่เริ่ม) IN ('integer','real')
  THEN date(วันที่เริ่ม+2415018.5) ELSE date(วันที่เริ่ม) END,'start of month','+3 months')`;
const ordered = `SELECT source_row,ID,สถานะ,${yearSql} AS yr FROM bookings ORDER BY source_row`;

async function snapshot(db){
  const {results}=await db.prepare(ordered).all();
  const years=new Map();
  let highest=null;
  for(const row of results){
    if(/^BK\d+$/.test(row.ID)&&(!highest||Number(row.ID.slice(2))>Number(highest.ID.slice(2))))highest=row;
    if(!row.yr)continue;
    const year=Number(row.yr)+543;
    if(!years.has(year))years.set(year,[]);
    years.get(year).push(row);
  }
  return {years,highest};
}
const fingerprint=rows=>digest(JSON.stringify(rows));
export async function bookingYears(db){
  const {years}=await snapshot(db);
  const current=thaiFiscalYear();
  return Promise.all([...years.keys()].sort((a,b)=>b-a).map(async year=>{
    const rows=years.get(year);
    return {year,locked:year===current,future:year>current,count:rows.length,approved:rows.filter(r=>r.สถานะ==='อนุมัติแล้ว').length,
      pending:rows.filter(r=>r.สถานะ==='รออนุมัติ').length,revision:await fingerprint(rows)};
  }));
}

export async function deleteBookingYear(db,year,confirmation,revision){
  if(!Number.isSafeInteger(year)||year<2543||year>2643||confirmation!==String(year))
    return {success:false,message:'กรุณาพิมพ์ปีงบประมาณให้ตรงกับปีที่เลือก'};
  if(year===thaiFiscalYear())
    return {success:false,message:'ห้ามลบรายการจองของปีงบประมาณปัจจุบัน'};
  const changed={success:false,message:'รายการจองเปลี่ยนไป กรุณาตรวจสอบจำนวนรายการอีกครั้ง'};
  const {years,highest}=await snapshot(db);
  const rows=years.get(year);
  if(!rows?.length||await fingerprint(rows)!==revision)return changed;
  // Freeze the exact preview in a single statement, including concurrent changes to the year or status.
  const expected=JSON.stringify(rows.map(r=>[r.source_row,r.ID,r.สถานะ]));
  const remove=db.prepare(`WITH target AS MATERIALIZED (SELECT * FROM (${ordered}) WHERE yr=?)
    DELETE FROM bookings WHERE source_row IN (SELECT source_row FROM target)
    AND ? <> strftime('%Y','now','+7 hours','start of month','+3 months')
    AND (SELECT json_group_array(json_array(source_row,ID,สถานะ)) FROM
      (SELECT * FROM target ORDER BY source_row))=? RETURNING source_row`)
    .bind(String(year-543),String(year-543),expected);
  const batch=[remove];
  // Apps Script allocates max(BK number)+1. Retain only the counter, never the deleted booking fields.
  if(highest&&rows.includes(highest)){
    batch.push(db.prepare(`INSERT INTO bookings(source_row,ID,สถานะ)
      SELECT ?,?,'__reserved_id__' WHERE changes()>0 AND NOT EXISTS(SELECT 1 FROM bookings WHERE source_row=? OR ID=?)`)
      .bind(highest.source_row,highest.ID,highest.source_row,highest.ID));
  }
  const [removed]=await db.batch(batch);
  return removed.results.length?{success:true,count:removed.results.length,year}:changed;
}
