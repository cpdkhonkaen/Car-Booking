// Restore an operator-supplied D1 export in memory only. Never print personal data.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { rangeSql,badgeSql } from '../cloudflare/staging-bridge/api.mjs';
const file=readFileSync(process.argv[2]);
const db=new DatabaseSync(':memory:');
db.exec(file.toString('utf8'));
assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check,'ok');
const counts=()=>['bookings','vehicles','drivers'].map(t=>db.prepare('SELECT count(*) AS n FROM '+t).get().n);
const before=counts();
assert.ok(before[0]>0 && before[1]>0 && before[2]>0,'Check empty tables');
db.exec(readFileSync(new URL('../cloudflare/booking.sql',import.meta.url),'utf8'));
assert.deepEqual(counts(),before);
db.prepare(rangeSql).all('2026-12-01','2027-01-01');
db.prepare(badgeSql).get();
const dates=db.prepare(`SELECT count(*) AS n FROM bookings WHERE coalesce(ID,'')<>'' AND
  (coalesce((CASE WHEN typeof(วันที่เริ่ม) IN ('integer','real') THEN date(วันที่เริ่ม+2415018.5) ELSE date(วันที่เริ่ม) END),'') NOT BETWEEN '1900-01-01' AND '2200-12-31' OR
   coalesce((CASE WHEN typeof(วันที่สิ้นสุด) IN ('integer','real') THEN date(วันที่สิ้นสุด+2415018.5) ELSE date(วันที่สิ้นสุด) END),'') NOT BETWEEN '1900-01-01' AND '2200-12-31' OR
   (CASE WHEN typeof(วันที่สิ้นสุด) IN ('integer','real') THEN date(วันที่สิ้นสุด+2415018.5) ELSE date(วันที่สิ้นสุด) END) < (CASE WHEN typeof(วันที่เริ่ม) IN ('integer','real') THEN date(วันที่เริ่ม+2415018.5) ELSE date(วันที่เริ่ม) END))`).get().n;
const invalid=db.prepare("SELECT count(*) AS n FROM booking_slots WHERE begins IS NULL OR ends IS NULL OR begins>=ends OR coalesce(plate,'')=''").get().n;
const conflicts=db.prepare(`SELECT count(*) AS n FROM booking_slots a JOIN booking_slots b
  ON a.source_row<b.source_row AND (a.plate=b.plate OR (a.driver<>'' AND a.driver=b.driver))
  AND a.begins<b.ends AND a.ends>b.begins`).get().n;
console.log({sha256:createHash('sha256').update(file).digest('hex'),counts:before,dates,invalid,conflicts});
assert.equal(dates+invalid+conflicts,0,'Review legacy records before rollout');
db.close();
