function _officeMail_(message) {
  const prefix = 'CAR_BOOKING_D1_PRODUCTION_BRIDGE_';
  const url = SCRIPT_PROPERTIES.getProperty(prefix+'URL');
  if (CAR_BOOKING_DEPLOYMENT !== 'production' || url !== 'https://car-booking-production-bridge.cpd-khonkaen-car-booking.workers.dev/query') return MailApp.sendEmail(message);
  const response = UrlFetchApp.fetch(url.replace('/query','/mail'),{method:'post',followRedirects:false,muteHttpExceptions:true,headers:{Authorization:'Bearer '+SCRIPT_PROPERTIES.getProperty(prefix+'KEY')},payload:JSON.stringify(message)});
  if (response.getResponseCode() === 404) return MailApp.sendEmail(message);
  if (response.getResponseCode() !== 200) throw Error('Office mail unavailable');
}

const SYSTEM_SETTINGS_PROPERTY = 'CAR_BOOKING_SYSTEM_SETTINGS_V1';
const SYSTEM_LINE_OPTIONS = ['newBooking', 'cancelRequest', 'editTimeRequest', 'expiry', 'driverLeave'];

function _systemLineSettings_() {
  const raw = SCRIPT_PROPERTIES.getProperty(SYSTEM_SETTINGS_PROPERTY);
  const saved = raw ? JSON.parse(raw) : {};
  return SYSTEM_LINE_OPTIONS.reduce((result, key) => {
    result[key] = saved[key] !== false;
    return result;
  }, {});
}

function _systemLineEnabled_(key) {
  return _systemLineSettings_()[key] !== false;
}

function _systemSettingsResponse_(payload) {
  return ContentService.createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

function _editBookingBooker_(id, fields, previous) {
  const keys = ['ชื่อผู้จอง', 'ตำแหน่ง', 'กลุ่มงาน'];
  const values = keys.map(k => typeof fields?.[k] === 'string' ? fields[k].trim() : '');
  if (typeof id !== 'string' || !id || values.some(v => !v || v.length > 200 || /[<>\x00-\x1f]|^=/.test(v))) {
    return {success:false, message:'กรุณากรอกข้อมูลทั้ง 3 ช่องให้ถูกต้อง ช่องละไม่เกิน 200 ตัวอักษร'};
  }
  return _withScriptLock_(function() {
    const found = _findRowById_(SHEET_BOOKINGS, id);
    if (!found) return {success:false, message:'ไม่พบรายการจอง'};
    const booking = found.obj;
    if (keys.some(k => String(booking[k] ?? '') !== previous?.[k])) {
      return {success:false, message:'ข้อมูลผู้จองมีการเปลี่ยนแปลง กรุณาโหลดหน้าใหม่ก่อนแก้ไข'};
    }
    _d1Write_([{
      sql:'UPDATE bookings SET "ชื่อผู้จอง" = ?, "ตำแหน่ง" = ?, "กลุ่มงาน" = ? WHERE source_row = CAST(? AS INTEGER)',
      params:values.concat(String(found.rowIndex))
    }]);
    const saved = {};
    keys.forEach((k,i) => { saved[k] = values[i]; });
    const warnings = [];
    if (booking['สถานะ'] === STATUS_APPROVED) {
      try {
        const event = booking['Calendar Event ID'] && _bookingCalendar_().getEventById(booking['Calendar Event ID']);
        if (!event) throw Error('Missing event');
        const updated = Object.assign({}, booking, saved);
        event.setDescription(_bookingEventDescription_(updated));
      } catch (err) {
        warnings.push('ยังอัปเดต Google Calendar ไม่สำเร็จ');
      }
      if (_backupBookingAfterApproval_(id) === false) warnings.push('ระบบจะลองสำรองข้อมูลลงชีตอีกครั้งในรอบถัดไป');
    }
    return {success:true, saved, message:warnings.join(' ')};
  });
}

// Deliberately separate from the JSONP API. Session tokens and edits stay in the POST body.
function doPost(e) {
  try {
    const raw = e.postData.contents;
    if (raw.length > 140000) throw Error();
    const packet = JSON.parse(raw);
    if (CAR_BOOKING_DEPLOYMENT === 'staging' && typeof packet.mailTicket === 'string' && /^[a-f0-9]{64}\.[a-f0-9]{64}$/.test(packet.mailTicket)) {
      const reply = UrlFetchApp.fetch('https://car-booking-production-bridge.cpd-khonkaen-car-booking.workers.dev/mail/claim', {method:'post',payload:packet.mailTicket,followRedirects:false,muteHttpExceptions:true});
      if (reply.getResponseCode() !== 200) throw Error();
      const job = JSON.parse(reply.getContentText());
      if (job.probe === true) return _systemSettingsResponse_({ok:MailApp.getRemainingDailyQuota()>0});
      if (!job.to || !job.subject || !job.body || /[,;\r\n]/.test(job.to)) throw Error();
      MailApp.sendEmail({to:job.to,subject:job.subject,body:job.body,name:'ระบบจองรถราชการ สำนักงานสหกรณ์จังหวัดขอนแก่น'});
      return _systemSettingsResponse_({ok:true});
    }
    const key = SCRIPT_PROPERTIES.getProperty('CAR_BOOKING_D1_' + CAR_BOOKING_DEPLOYMENT.toUpperCase() + '_BRIDGE_KEY');
    if (!key || key.length < 32 || typeof packet.data !== 'string') throw Error();
    const sig = Utilities.base64Encode(Utilities.computeHmacSha256Signature('booking-v1:' + packet.data, key, Utilities.Charset.UTF_8));
    if (sig !== packet.sig) throw Error();
    const r = JSON.parse(packet.data);
    if (!Number.isSafeInteger(r.ts) || Math.abs(Date.now()-r.ts)>120000 || !_d1Mode_()) throw Error();
    if (r.options) _systemLineSettings_ = function(){ return r.options; };
    if (r.cloudUser || r.action === 'scheduledExpiry') d1CacheRevision = r.nonce;
    if (r.action === 'cloudHealth') return _systemSettingsResponse_({ok:true,cloud:1});
    if (r.action === 'verifyLogin') {
      const login = loginWithPassword(r.args[0]);
      if (login.success) logoutSession(login.authToken);
      return _systemSettingsResponse_({ok:true,d1:true,result:{success:login.success,user:login.user}});
    }
    if (r.cloudUser) {
      if (!['Admin','User'].includes(r.cloudUser.role)) throw Error();
      if (r.action === 'editBookingBooker') {
        if (r.cloudUser.role !== 'Admin') throw Error('ไม่มีสิทธิ์แก้ไขข้อมูลผู้จอง');
        return _systemSettingsResponse_({ok:true,d1:true,result:_editBookingBooker_(...r.args)});
      }
      if (r.action === 'leaveEffects' && r.cloudUser.role === 'Admin') {
        r.bookings.forEach(_deleteBookingCalendarEvent_);
        _notifyAdminDriverLeaveConflict_(r.driver,r.bookings,r.periods);
        return _systemSettingsResponse_({ok:true});
      }
      if (r.action === 'readSystemSettings' && r.cloudUser.role === 'Admin') {
        const line = _lineAdminConfig_();
        let calendarAccessible = false;
        try { calendarAccessible = Boolean(_bookingCalendar_()); } catch (err) {}
        return _systemSettingsResponse_({ok:true,notifications:_systemLineSettings_(),lineConfigured:Boolean(line.token && line.targetId),calendarAccessible:calendarAccessible});
      }
      const session = _createAuthSession_(r.cloudUser);
      try {
        const result = _invokePublicApi_(r.action,r.args,session.token);
        return _systemSettingsResponse_({ok:true,result:result,d1:true});
      } finally { logoutSession(session.token); }
    }
    if (r.action === 'scheduledExpiry' && CAR_BOOKING_DEPLOYMENT === 'production') {
      const result = _withScriptLock_(function(){
        const result = _notifyAdminExpiryAlerts_({force:false});
        if (result.success) SCRIPT_PROPERTIES.setProperty('EXPIRY_CRON_DAY', Utilities.formatDate(new Date(), TIMEZONE, 'yyyyMMdd'));
        return result;
      });
      return _systemSettingsResponse_({ok:!!result.success});
    }
    if (['readSystemSettings','saveSystemNotifications'].includes(r.action)) {
      return _settingsPost_({postData:{contents:JSON.stringify({action:r.action,authToken:r.authToken,notifications:r.args[0]})}});
    }
    if (!Object.prototype.hasOwnProperty.call(_publicApiMap_(),r.action)) throw Error();
    const result = _invokePublicApi_(r.action,r.args,r.authToken);
    return _systemSettingsResponse_({ok:true,result:result,d1:true});
  } catch (err) {
    return _systemSettingsResponse_({ok:false,error:/เซสชัน|ไม่มีสิทธิ์/.test(err.message)?err.message:'ดำเนินการไม่สำเร็จ'});
  }
}

function _settingsPost_(e) {
  try {
    const body = e && e.postData && e.postData.contents;
    if (typeof body !== 'string' || body.length > 4096) {
      return _systemSettingsResponse_({ ok: false, message: 'คำขอไม่ถูกต้อง' });
    }
    const request = JSON.parse(body);
    const session = request && _getAuthSession_(request.authToken);
    if (!session || session.user.role !== 'Admin') {
      return _systemSettingsResponse_({ ok: false, message: 'กรุณาเข้าสู่ระบบด้วยสิทธิ์ผู้ดูแล' });
    }
    if (request.action === 'readSystemSettings') {
      const line = _lineAdminConfig_();
      let calendarAccessible = false;
      try { calendarAccessible = Boolean(_bookingCalendar_()); } catch (error) { /* Availability only */ }
      return _systemSettingsResponse_({
        ok: true,
        notifications: _systemLineSettings_(),
        lineConfigured: Boolean(line.token && line.targetId),
        calendarAccessible: calendarAccessible
      });
    }
    if (request.action === 'saveSystemNotifications') {
      const options = request.notifications;
      if (!options || Object.keys(options).length !== SYSTEM_LINE_OPTIONS.length ||
          !SYSTEM_LINE_OPTIONS.every(key => typeof options[key] === 'boolean')) {
        return _systemSettingsResponse_({ ok: false, message: 'การตั้งค่าแจ้งเตือนไม่ครบหรือไม่ถูกต้อง' });
      }
      const clean = SYSTEM_LINE_OPTIONS.reduce((result, key) => {
        result[key] = options[key];
        return result;
      }, {});
      SCRIPT_PROPERTIES.setProperty(SYSTEM_SETTINGS_PROPERTY, JSON.stringify(clean));
      return _systemSettingsResponse_({ ok: true, notifications: clean });
    }
    return _systemSettingsResponse_({ ok: false, message: 'ไม่พบคำสั่งจัดการระบบ' });
  } catch (error) {
    return _systemSettingsResponse_({ ok: false, message: 'ระบบจัดการตั้งค่าขัดข้อง กรุณาลองใหม่' });
  }
}
