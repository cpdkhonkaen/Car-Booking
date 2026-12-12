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
