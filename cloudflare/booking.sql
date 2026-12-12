-- Apply only after verifying the backup and checking legacy date formats.
CREATE INDEX IF NOT EXISTS booking_window ON bookings((CASE WHEN typeof(วันที่สิ้นสุด) IN ('integer','real') THEN date(วันที่สิ้นสุด+2415018.5) ELSE date(วันที่สิ้นสุด) END), (CASE WHEN typeof(วันที่เริ่ม) IN ('integer','real') THEN date(วันที่เริ่ม+2415018.5) ELSE date(วันที่เริ่ม) END));
CREATE INDEX IF NOT EXISTS booking_plate ON bookings(trim(ทะเบียนรถ),สถานะ);
CREATE INDEX IF NOT EXISTS booking_driver ON bookings(trim(คนขับ),สถานะ);
CREATE INDEX IF NOT EXISTS booking_badge ON bookings(สถานะ,คนขับ,เหตุผลขอแก้ไขวันเวลา);

CREATE VIEW IF NOT EXISTS booking_slots AS
SELECT source_row, trim(ทะเบียนรถ) AS plate, trim(คนขับ) AS driver,
 (CASE WHEN typeof(วันที่เริ่ม) IN ('integer','real') THEN date(วันที่เริ่ม+2415018.5) ELSE date(วันที่เริ่ม) END) || ' ' || (CASE WHEN typeof(เวลาออก) IN ('integer','real') THEN printf('%02d:%02d',cast(round(เวลาออก*1440)/60 as integer)%24,cast(round(เวลาออก*1440) as integer)%60) ELSE strftime('%H:%M',trim(เวลาออก)) END) AS begins,
 (CASE WHEN typeof(วันที่สิ้นสุด) IN ('integer','real') THEN date(วันที่สิ้นสุด+2415018.5) ELSE date(วันที่สิ้นสุด) END) || ' ' || (CASE WHEN typeof(เวลากลับ) IN ('integer','real') THEN printf('%02d:%02d',cast(round(เวลากลับ*1440)/60 as integer)%24,cast(round(เวลากลับ*1440) as integer)%60) ELSE strftime('%H:%M',trim(เวลากลับ)) END) AS ends
FROM bookings WHERE สถานะ='อนุมัติแล้ว';

CREATE TRIGGER IF NOT EXISTS guard_booking_insert
AFTER INSERT ON bookings WHEN NEW.สถานะ='อนุมัติแล้ว'
BEGIN
  SELECT RAISE(ABORT,'invalid booking interval') FROM booking_slots n
    WHERE n.source_row=NEW.source_row AND
    (coalesce(n.plate,'')='' OR n.begins IS NULL OR n.ends IS NULL OR n.ends<=n.begins);
  SELECT RAISE(ABORT,'booking conflict') FROM booking_slots n JOIN booking_slots b ON b.plate=n.plate
    WHERE n.source_row=NEW.source_row AND n.plate<>'' AND b.source_row<>n.source_row
    AND (b.begins IS NULL OR b.ends IS NULL OR (b.begins<n.ends AND b.ends>n.begins));
  SELECT RAISE(ABORT,'booking conflict') FROM booking_slots n JOIN booking_slots b ON b.driver=n.driver
    WHERE n.source_row=NEW.source_row AND n.driver<>'' AND b.source_row<>n.source_row
    AND (b.begins IS NULL OR b.ends IS NULL OR (b.begins<n.ends AND b.ends>n.begins));
END;
CREATE TRIGGER IF NOT EXISTS guard_booking_update
AFTER UPDATE OF สถานะ,ทะเบียนรถ,คนขับ,วันที่เริ่ม,วันที่สิ้นสุด,เวลาออก,เวลากลับ ON bookings WHEN NEW.สถานะ='อนุมัติแล้ว'
BEGIN
  SELECT RAISE(ABORT,'invalid booking interval') FROM booking_slots n
    WHERE n.source_row=NEW.source_row AND
    (coalesce(n.plate,'')='' OR n.begins IS NULL OR n.ends IS NULL OR n.ends<=n.begins);
  SELECT RAISE(ABORT,'booking conflict') FROM booking_slots n JOIN booking_slots b ON b.plate=n.plate
    WHERE n.source_row=NEW.source_row AND n.plate<>'' AND b.source_row<>n.source_row
    AND (b.begins IS NULL OR b.ends IS NULL OR (b.begins<n.ends AND b.ends>n.begins));
  SELECT RAISE(ABORT,'booking conflict') FROM booking_slots n JOIN booking_slots b ON b.driver=n.driver
    WHERE n.source_row=NEW.source_row AND n.driver<>'' AND b.source_row<>n.source_row
    AND (b.begins IS NULL OR b.ends IS NULL OR (b.begins<n.ends AND b.ends>n.begins));
END;
