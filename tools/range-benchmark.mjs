import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const db = new DatabaseSync(':memory:');
const snapshot = process.argv.indexOf('--snapshot');
if(snapshot>=0) db.exec(readFileSync(process.argv[snapshot+1],'utf8'));
else
db.exec(`CREATE TABLE bookings(source_row INTEGER PRIMARY KEY, ID, ทะเบียนรถ, วันที่เริ่ม, วันที่สิ้นสุด, เวลาออก, เวลากลับ, สถานะ, คนขับ, เหตุผลขอแก้ไขวันเวลา, วัตถุประสงค์);
WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
INSERT INTO bookings SELECT i+1, i, 'V'||i, date('2024-01-01','+'||(i%1095)||' days'), date('2024-01-02','+'||(i%1095)||' days'), '08:00','10:00','อนุมัติแล้ว','D'||i,'','เดินทางไปราชการ' FROM n;`);
function measure(sql,params=[],extra=''){
  const q=db.prepare(sql), badge=extra && db.prepare(extra);
  const times=[];
  let rows,body;
  for(let i=0;i<33;i++){
    const start=performance.now();
    rows=q.all(...params);
    body=JSON.stringify({bookings:rows,badge:badge?badge.get():undefined});
    if(i>=3)times.push(performance.now()-start);
  }
  times.sort((a,b)=>a-b);
  console.log({rows:rows.length,bytes:Buffer.byteLength(body),median:times[14],p95:times[28]});
  return rows;
}
const all=measure('SELECT * FROM bookings ORDER BY source_row');
if(process.argv.includes('--before'))process.exit();
const {rangeSql,badgeSql}=await import('../cloudflare/staging-bridge/api.mjs');
db.exec(readFileSync('cloudflare/booking.sql','utf8'));
const bounds=['2026-11-29','2027-01-10'];
console.log(db.prepare('EXPLAIN QUERY PLAN '+rangeSql).all(...bounds));
const iso=value=>typeof value==='number'?new Date((value-25569)*86400000).toISOString().slice(0,10):value.slice(0,10);
const actual=measure(rangeSql,bounds,badgeSql);
const expected=all.filter(r=>iso(r.วันที่สิ้นสุด)>=bounds[0] && iso(r.วันที่เริ่ม)<bounds[1]).reverse();
assert.ok(actual.length===expected.length && actual.every((r,i)=>r.source_row===expected[i].source_row),'Range mismatch');
