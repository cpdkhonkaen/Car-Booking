import {createHmac} from 'node:crypto';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { createContext, runInContext } from 'node:vm';
import { gunzipSync, gzipSync } from 'node:zlib';

const [script, snapshot] = process.argv.slice(2);
if (!script) throw new Error('Pass the staging build and optional private SQL snapshot');
const database = new DatabaseSync(':memory:');
if (snapshot) database.exec(readFileSync(snapshot, 'utf8'));
const props = new Map([
  ['CAR_BOOKING_DATA_BACKEND', 'D1'],
  ['CAR_BOOKING_D1_ACCOUNT', 'a'.repeat(32)],
  ['CAR_BOOKING_D1_DATABASE', '00000000-0000-0000-0000-000000000000'],
  ['CAR_BOOKING_D1_READ_TOKEN', 'mock-read'],
  ['CAR_BOOKING_D1_WRITE_TOKEN', 'mock-write'],
  ['CAR_BOOKING_BACKUP_SPREADSHEET_ID', 'mock-private-backup-destination'],
  ['STAGING_LINE_CHANNEL_ACCESS_TOKEN', 'mock-line-token'],
  ['STAGING_LINE_ADMIN_TARGET_ID', 'mock-line-recipient']
]);
const state = {
  calendarReads: 0,
  lineCalls: 0,
  backups: [],
  d1Batches: [],
  cache: new Map(),
  userProperties: {
    getProperty: key => props.get(key) ?? null,
    setProperty: (key, value) => props.set(key, value)
  }
};
for (const role of ['Admin', 'User']) {
  props.set('AUTH_SESSION_' + role, JSON.stringify({ user: { role }, expiresAt: Date.now() + 60000 }));
}
const context = createContext({
  PropertiesService: { getScriptProperties: () => state.userProperties },
  ContentService: {
    MimeType: { JSON: 'application/json' },
    createTextOutput: value => ({ setMimeType: () => JSON.parse(value) })
  },
  CalendarApp: { getCalendarById: () => { state.calendarReads++; return {}; } },
  CacheService: { getScriptCache: () => ({
    get: key => state.cache.get(key) ?? null,
    put: (key, value) => state.cache.set(key, value),
    remove: key => state.cache.delete(key),
    removeAll: keys => keys.forEach(key => state.cache.delete(key))
  }) },
  Logger: { log() {} },
  Sheets: {
    Spreadsheets: {
      get: id => { assert.equal(id, 'mock-private-backup-destination'); return { sheets: [] }; },
      batchUpdate: (payload, id) => {
        assert.equal(id, 'mock-private-backup-destination');
        state.backups.push(payload);
      }
    }
  },
  Utilities: {
    getUuid: randomUUID,
    newBlob: value => ({ getBytes: () => Buffer.from(value, 'utf8'), getDataAsString: () => Buffer.from(value).toString('utf8') }),
    gzip: blob => ({ getBytes: () => gzipSync(blob.getBytes()) }),
    ungzip: blob => ({ getDataAsString: () => gunzipSync(blob.getBytes()).toString('utf8') }),
    base64Encode: bytes => Buffer.from(bytes).toString('base64'),
    base64Decode: text => Buffer.from(text, 'base64'),
    formatDate: (date, timeZone, format) => {
      const iso = date.toISOString();
      return format === 'yyyy-MM-dd HH:mm' ? iso.slice(0, 16).replace('T', ' ') : iso.slice(0, 10);
    }
  },
  UrlFetchApp: {
    fetch(url, request) {
      if (url.startsWith('https://api.line.me/')) {
        assert.equal(url, 'https://api.line.me/v2/bot/message/push');
        assert.equal(request.headers.Authorization, 'Bearer mock-line-token');
        const body = JSON.parse(request.payload);
        assert.equal(body.to, 'mock-line-recipient');
        assert.equal(body.messages[0].type, 'text');
        assert.match(body.messages[0].text, /TEST-LINE/);
        state.lineCalls++;
        return { getResponseCode: () => 200 };
      }
      assert.match(url, /^https:\/\/api\.cloudflare\.com\//);
      const payload = JSON.parse(request.payload);
      const queries = payload.batch || [payload];
      state.d1Batches.push(queries.length);
      const result = queries.map(({ sql, params = [] }) => {
        const statement = database.prepare(sql);
        if (/^(PRAGMA|SELECT) /.test(sql)) {
          assert.equal(request.headers.Authorization, 'Bearer mock-read');
          return { success: true, results: statement.all(...params) };
        }
        assert.equal(request.headers.Authorization, 'Bearer mock-write');
        return { success: true, meta: { changes: statement.run(...params).changes } };
      });
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ success: true, result }) };
    }
  }
});
runInContext(readFileSync(script, 'utf8'), context);
const exec = expression => runInContext(expression, context);
if (!snapshot) {
  for (const table of ['Bookings','Drivers','Vehicles']) {
    const fields = exec('SCHEMAS.'+table).map(key=>'"'+key+'"');
    database.exec('CREATE TABLE '+table+' (source_row INTEGER PRIMARY KEY,'+fields.join(',')+')');
    database.exec("INSERT INTO "+table+" (source_row,ID) VALUES (2,'T1')");
  }
  database.exec("UPDATE bookings SET \"Calendar Event ID\"='test'");
}
const gatewayKey = randomUUID();
props.set('CAR_BOOKING_D1_STAGING_BRIDGE_KEY',gatewayKey);
context.Utilities.Charset={UTF_8:'UTF-8'};
context.Utilities.computeHmacSha256Signature=(data,key)=>createHmac('sha256',key).update(data).digest();
const post = request => {
  const data=JSON.stringify({ts:Date.now(),args:[request.notifications],...request});
  const sig=createHmac('sha256',request.gatewayKey??gatewayKey).update('booking-v1:'+data).digest('base64');
  return exec('doPost({postData:{contents:' + JSON.stringify(JSON.stringify({data,sig})) + '}})');
};
assert.equal(post({action:'getSessionUser',authToken:'Admin',gatewayKey:''}).ok,false);
assert.equal(post({action:'getSessionUser',authToken:'User'}).result.user.role,'User');
assert.equal(post({action:'constructor',authToken:'User'}).ok,false);
for (const action of exec('Object.keys(_adminApiFunctions_())')) {
  assert.match(post({action,authToken:'User'}).error,/ไม่มีสิทธิ์/);
}

const result = exec('_getRowsBatch_(["Bookings", "Vehicles", "Drivers"])');
assert.deepEqual(state.d1Batches, [6]);
for (const [sheet, table] of Object.entries({ Bookings: 'bookings', Vehicles: 'vehicles', Drivers: 'drivers' })) {
  assert.equal(result[sheet].length, database.prepare('SELECT COUNT(*) AS count FROM ' + table).get().count);
}
assert.deepEqual(exec('_getRowsBatch_(["Bookings", "Vehicles", "Drivers"])'), result);
assert.deepEqual(state.d1Batches, [6]);
const largeText = 'ข้อมูลทดสอบ'.repeat(10000);
context.largeText = largeText;
exec('_safeCachePut_("D1_TEST", { text: largeText }, 120)');
assert.match(state.cache.get('D1_TEST'), /^gzip:/);
assert.equal(exec('_safeCacheGet_("D1_TEST").text'), largeText);
state.cache.set('D1_TEST', '{"text":"previous cache format"}');
assert.equal(exec('_safeCacheGet_("D1_TEST").text'), 'previous cache format');
state.cache.set('D1_TEST', 'gzip:broken');
assert.equal(exec('_safeCacheGet_("D1_TEST")'), null);
const firstBooking = database.prepare('SELECT ID, "Calendar Event ID" AS eventId FROM bookings WHERE COALESCE("Calendar Event ID", \'\') <> \'\' LIMIT 1').get();
assert.equal(exec('_findRowById_("Bookings", ' + JSON.stringify(firstBooking.ID) + ').obj["Calendar Event ID"]'), firstBooking.eventId);
const firstVehicle = database.prepare('SELECT source_row FROM vehicles ORDER BY source_row LIMIT 1').get().source_row;
const previousCacheKey = exec('_rowsCacheKey_("Vehicles")');
exec('_sheetsValuesUpdate_("Vehicles", "D' + firstVehicle + '", [[17]])');
assert.equal(database.prepare('SELECT "จำนวนที่นั่ง" AS seats FROM vehicles WHERE source_row=?').get(firstVehicle).seats, 17);
assert.notEqual(exec('_rowsCacheKey_("Vehicles")'), previousCacheKey);
assert.equal(exec('_getRowsBatch_(["Vehicles"]).Vehicles[0]["จำนวนที่นั่ง"]'), 17);
exec('_appendObject_("Vehicles", {ID:"V-MOCK", "ทะเบียนรถ":"Mock plates"})');
assert.equal(exec('_findRowById_("Vehicles", "V-MOCK").obj["ทะเบียนรถ"]'), 'Mock plates');
exec('_deleteSheetRow_("Vehicles", ' + firstVehicle + ')');
assert.ok(exec('_findRowById_("Vehicles", "V-MOCK")'));
const mockRow = exec('_findRowById_("Vehicles", "V-MOCK").rowIndex');
exec('_sheetsValuesBatchUpdate_([{ range:"\'Vehicles\'!D' + mockRow + '", values:[[15]] }])');
assert.equal(exec('_findRowById_("Vehicles", "V-MOCK").obj["จำนวนที่นั่ง"]'), 15);

assert.equal(exec('_sendLineAdminNewBooking_("TEST-LINE", {startDate:"2030-01-10"}, "")').success, true);
assert.equal(state.lineCalls, 1);
assert.equal(post({ action: 'readSystemSettings', authToken: 'User' }).ok, false);
assert.equal(post({ action: 'readSystemSettings', authToken: 'Admin' }).calendarAccessible, true);
assert.equal(post({ action: 'saveSystemNotifications', authToken: 'Admin', notifications: {} }).ok, false);
const options = { newBooking: false, cancelRequest: false, editTimeRequest: false, expiry: false, driverLeave: false };
assert.equal(post({ action: 'saveSystemNotifications', authToken: 'User', notifications: options }).ok, false);
assert.equal(post({ action: 'saveSystemNotifications', authToken: 'Admin', notifications: options }).ok, true);
assert.equal(exec('_sendLineAdminNewBooking_("mock")').skipped, true);
assert.equal(exec('_sendLineAdminCancelRequest_({})').skipped, true);
assert.equal(exec('_sendLineAdminEditTimeRequest_({})').skipped, true);
assert.equal(exec('_notifyAdminExpiryAlerts_({})').sent, false);
assert.equal(state.lineCalls, 1);
assert.equal(state.calendarReads, 1);
assert.equal(exec('_sheetBackupCell_("=1+1").userEnteredValue.stringValue'), '=1+1');
assert.throws(() => exec('_sheetBackupPlan_([{properties:{title:"D1_Bookings",sheetId:1}}], [{name:"D1_Bookings",values:[["ID"]]}])'));
const backup = exec('_backupD1ToSheet_()');
assert.equal(backup.counts.D1_Bookings, result.Bookings.length);
assert.equal(backup.counts.D1_Drivers, result.Drivers.length);
assert.equal(state.backups.length, 1);
const backupNames = state.backups[0].requests.flatMap(request => request.addSheet ? [request.addSheet.properties.title] : []);
assert.equal(backupNames.join(','), 'D1_Bookings,D1_Vehicles,D1_Drivers,D1_Backup_Status');
assert.equal(state.backups[0].requests.filter(request => request.updateCells).length, 4);

const approvalSteps = [];
const approvalHeaders = ['ID', 'สถานะ', 'คนขับ', 'ชื่อคนขับ', 'ทะเบียนรถ', 'Calendar Event ID'];
const approvalRow = ['B-APPROVAL', 'รออนุมัติ', '', '', '', ''];
let backupRows = [approvalHeaders, approvalRow.slice(), ['B-OTHER', 'รออนุมัติ']];
let backupWriteFails = false;
let bookingCommitted = false;
context.LockService = { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) };
context.ScriptApp = { getProjectTriggers: () => [{
  getHandlerFunction:()=> 'notifyAdminExpiryAlerts', getUniqueId:()=> 'test'
}] };
props.set('EXPIRY_CRON_DAY', exec('Utilities.formatDate(new Date(), TIMEZONE, "yyyyMMdd")'));
assert.equal(exec('notifyAdminExpiryAlerts({triggerUid:"test"})').skipped,true);
assert.equal(post({action:'scheduledExpiry'}).ok,false);
exec('_sendEmail_ = () => true');
const makeBooking = startDate => post({action:'saveBooking',authToken:'User',args:[{
  startDate, endDate:startDate, startTime:'08:00', endTime:'12:00', role:'Admin', bookerName:'test'
}]}).result;
assert.equal(makeBooking('2001-01-01').success,false);
const saved=makeBooking('2030-12-20');
assert.equal(saved.success,true,saved.message);
assert.equal(database.prepare('SELECT สถานะ FROM bookings WHERE ID=?').get(saved.bookingId).สถานะ,'รออนุมัติ');
const printForm=id=>post({action:'printVehiclePermissionForm',authToken:'User',args:[id]}).result;
assert.equal(printForm(saved.bookingId).success,false);
context.console = { error: () => approvalSteps.push('logged backup failure') };
context.Sheets.Spreadsheets.get = () => ({ sheets: [{
  properties: { title: 'D1_Bookings', sheetId: 1000, gridProperties: { rowCount: backupRows.length } },
  developerMetadata: [{ metadataKey: 'car_booking_d1_backup_v1', metadataValue: 'D1_Bookings' }]
}] });
context.Sheets.Spreadsheets.Values = { get: () => ({ values: backupRows }) };
context.Sheets.Spreadsheets.batchUpdate = (body, id) => {
  assert.equal(id, 'mock-private-backup-destination');
  assert.equal(bookingCommitted, true);
  if (backupWriteFails) throw new Error('simulated Sheets failure');
  const update = body.requests.at(-1).updateCells;
  assert.equal(update.start.sheetId, 1000);
  backupRows[update.start.rowIndex] = update.rows[0].values.map(cell => cell.userEnteredValue?.stringValue ?? '');
  approvalSteps.push('backup');
};
context.approvalHeaders = approvalHeaders;
context.approvalRow = approvalRow;
context.approvalSteps = approvalSteps;
context.noteBookingCommitted = () => { bookingCommitted = true; };
exec(`
  _findRowById_ = function(sheet) {
    if (sheet === SHEET_DRIVERS) return { obj: { 'ชื่อ': 'Test Driver', 'รถที่ดูแล': 'TEST-PLATE' } };
    return { headers: approvalHeaders, row: approvalRow, obj: _rowToObject_(approvalHeaders, approvalRow) };
  };
  _findVehicleByPlate_ = () => ({ obj: {} });
  checkAvailability = checkDriverAvailability = () => ({ available: true });
  _createOrUpdateBookingCalendarEvent_ = () => 'TEST-EVENT';
  _setRowValues_ = (booking, updates) => {
    approvalHeaders.forEach((header, index) => {
      if (Object.prototype.hasOwnProperty.call(updates, header)) approvalRow[index] = updates[header];
    });
    noteBookingCommitted();
    approvalSteps.push('D1');
  };
  _sendEmail_ = () => approvalSteps.push('email');
`);
const approve = '_invokePublicApi_("approveBooking", ["B-APPROVAL", { vehiclePlate:"TEST-PLATE", driverId:"TEST-DRIVER" }], "Admin")';
assert.equal(exec(approve.replace('"TEST-PLATE"', '""')).success, false);
assert.deepEqual(approvalSteps, []);
assert.equal(exec(approve).bookingBackupSynced, true);
assert.deepEqual(approvalSteps, ['D1', 'backup', 'email']);
assert.deepEqual(backupRows[1], ['B-APPROVAL', 'อนุมัติแล้ว', 'TEST-DRIVER', 'Test Driver', 'TEST-PLATE', 'TEST-EVENT']);
assert.deepEqual(backupRows[2], ['B-OTHER', 'รออนุมัติ']);
assert.equal(exec('_syncApprovedBookingBackup_("B-APPROVAL")'), false);
assert.deepEqual(approvalSteps, ['D1', 'backup', 'email']);
backupRows = [approvalHeaders, backupRows[2]];
assert.equal(exec('_syncApprovedBookingBackup_("B-APPROVAL")'), true);
assert.equal(backupRows[2][0], 'B-APPROVAL');
backupWriteFails = true;
backupRows = [approvalHeaders];
const approvedWithBackupFailure = exec(approve);
assert.equal(approvedWithBackupFailure.success, true);
assert.equal(approvedWithBackupFailure.bookingBackupSynced, false);
assert.deepEqual(approvalSteps.slice(-3), ['D1', 'logged backup failure', 'email']);
exec(`_createVehiclePermissionFormDownload_ = booking=>({
  bookingId:booking.ID,fileName:'test.pdf',mimeType:'application/pdf',pdfBase64:'JVBERi0='
})`);
assert.equal(printForm('B-APPROVAL').mimeType,'application/pdf');
database.close();
console.log('D1 storage, Calendar IDs, POST permissions, LINE switches, hourly backup and immediate approval backup passed locally.');
