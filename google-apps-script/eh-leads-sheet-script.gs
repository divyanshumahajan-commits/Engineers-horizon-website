// Engineers Horizon — website forms → Google Sheet "EH Website Leads"
//   Site-visit enquiries  → first tab (Website Leads)
//   Channel partner forms → "Channel Partners" tab (made automatically on the first entry)
//   Referral forms        → "Referrals" tab (made automatically on the first entry)
//   Job applications      → "Job Applications" tab; each CV is saved in the Google Drive
//                           folder "EH Website — CVs" and attached to HR's email alert

const SHEET_ID = '1PEfL3XawIEVv4eD_ibjHkYKBjAykVkKKubmo_5P48i8';
const SHEET_URL = 'https://docs.google.com/spreadsheets/d/' + SHEET_ID + '/edit';

// Who gets an email alert for every new website entry (add or remove addresses here)
const NOTIFY = [
  'vinit.kavade@engineershorizon.com',
  'divyanshu.mahajan@engineershorizon.com',
  'media@engineershorizon.com'
];

// Who gets an email for every job application from the Careers page
const HR_NOTIFY = [
  'hr@engineershorizon.com'
];
const CV_FOLDER = 'EH Website — CVs';
const CV_MAX_BYTES = 5 * 1024 * 1024;

const FORMS = {
  enquiry: {
    label: 'Site visit enquiry', nameKey: 'full_name', extraKey: 'project',
    tab: null, // null = first tab
    headers: ['Received At', 'Full Name', 'Phone', 'Email', 'Project', 'Budget', 'Preferred Visit Date', 'Contact Methods', 'Source Page', 'UTM Source', 'UTM Medium', 'UTM Campaign'],
    fields: ['full_name', 'phone', 'email', 'project', 'budget', 'preferred_visit_date', 'contact_methods', 'source_page', 'utm_source', 'utm_medium', 'utm_campaign'],
    required: ['full_name', 'phone']
  },
  partner: {
    label: 'Channel partner registration', nameKey: 'contact_name', extraKey: 'firm_name',
    tab: 'Channel Partners',
    headers: ['Received At', 'Firm Name', 'Contact Name', 'Phone', 'Email', 'RERA Agent No.', 'Area', 'Experience', 'Source Page'],
    fields: ['firm_name', 'contact_name', 'phone', 'email', 'rera_agent_no', 'area', 'experience', 'source_page'],
    required: ['contact_name', 'phone']
  },
  referral: {
    label: 'Referral', nameKey: 'friend_name', extraKey: 'friend_project',
    tab: 'Referrals',
    headers: ['Received At', 'Referrer Name', 'Referrer Phone', 'Referrer Project', 'Referrer Flat', 'Friend Name', 'Friend Phone', 'Friend Project', 'Source Page'],
    fields: ['referrer_name', 'referrer_phone', 'referrer_project', 'referrer_flat', 'friend_name', 'friend_phone', 'friend_project', 'source_page'],
    required: ['referrer_name', 'friend_phone']
  },
  career: {
    label: 'Job application', nameKey: 'full_name', extraKey: 'role',
    tab: 'Job Applications', notify: HR_NOTIFY, maxLen: 1500, cv: true,
    headers: ['Received At', 'Full Name', 'Mobile', 'Email', 'Current Location', 'Department', 'Role Applied For', 'Current Company',
      'Total Experience', 'Relevant Experience', 'Current Fixed CTC', 'Expected CTC', 'Notice Period', 'CV',
      'Why should we consider you?', 'Unique skills / value', 'Proud achievement', 'LinkedIn / Portfolio', 'Source Page'],
    fields: ['full_name', 'phone', 'email', 'current_location', 'department', 'role', 'current_company',
      'total_experience', 'relevant_experience', 'current_ctc', 'expected_ctc', 'notice_period', 'cv_link',
      'why_you', 'unique_value', 'achievement', 'linkedin', 'source_page'],
    required: ['full_name', 'phone', 'email', 'current_location', 'department', 'role', 'total_experience',
      'relevant_experience', 'current_ctc', 'expected_ctc', 'notice_period', 'cv_data']
  }
};

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000); // two entries at the same second won't overwrite each other
  try {
    const d = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const cfg = FORMS[d.form] || FORMS.enquiry;
    if (cfg.required.some(k => !d[k])) return reply({ ok: false, error: 'missing required fields' });

    // A cell starting with = + - @ would be read as a formula; the ' keeps it as plain text (phone numbers start with +)
    const safe = v => {
      const s = v == null ? '' : String(Array.isArray(v) ? v.join(', ') : v).slice(0, cfg.maxLen || 300);
      return /^[=+\-@]/.test(s) ? "'" + s : s;
    };

    const book = SpreadsheetApp.openById(SHEET_ID);
    let sheet = cfg.tab ? book.getSheetByName(cfg.tab) : book.getSheets()[0];
    if (!sheet) {
      sheet = book.insertSheet(cfg.tab);
      sheet.appendRow(cfg.headers);
      sheet.setFrozenRows(1);
      sheet.getRange(1, 1, 1, cfg.headers.length).setFontWeight('bold');
    }
    const when = Utilities.formatDate(new Date(), 'Asia/Kolkata', 'dd-MM-yyyy HH:mm');

    // Job applications: save the CV in Drive first, so its link goes into the sheet row
    let cvBlob = null;
    if (cfg.cv) {
      cvBlob = saveCv(d, when);
      if (!cvBlob) return reply({ ok: false, error: 'CV missing, too large or not a PDF/Word file' });
    }

    sheet.appendRow([when].concat(cfg.fields.map(k => safe(d[k]))));

    // Email alert — if it fails (e.g. daily email limit), the row is still saved
    try { notify(cfg, d, when, cvBlob); } catch (mailErr) { console.error('Email alert failed: ' + mailErr); }
    return reply({ ok: true });
  } catch (err) {
    return reply({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}

// Saves the uploaded CV to the "EH Website — CVs" Drive folder (made on first use).
// The file can be opened by anyone in the company Google account who has the link; HR also gets it as an attachment.
function saveCv(d, when) {
  if (!/\.(pdf|docx?)$/i.test(String(d.cv_name || ''))) return null;
  const bytes = Utilities.base64Decode(String(d.cv_data || ''));
  if (!bytes.length || bytes.length > CV_MAX_BYTES) return null;
  const clean = v => String(v || '').replace(/[\\/:*?"<>|\r\n]+/g, ' ').trim().slice(0, 60);
  const ext = String(d.cv_name).match(/\.(pdf|docx?)$/i)[0].toLowerCase();
  const name = clean(d.full_name) + ' - ' + clean(d.role) + ' - CV ' + when.replace(':', '.') + ext;
  const blob = Utilities.newBlob(bytes, String(d.cv_type || 'application/octet-stream'), name);
  const folders = DriveApp.getFoldersByName(CV_FOLDER);
  const folder = folders.hasNext() ? folders.next() : DriveApp.createFolder(CV_FOLDER);
  const file = folder.createFile(blob);
  d.cv_link = file.getUrl();
  delete d.cv_data; // keep the big file data out of the sheet and the email table
  return blob;
}

// Run this once from the editor (select "setupCareers" → Run) after pasting the new script:
// it asks for Google Drive permission and creates the "Job Applications" tab and the CV folder.
function setupCareers() {
  const cfg = FORMS.career;
  const book = SpreadsheetApp.openById(SHEET_ID);
  if (!book.getSheetByName(cfg.tab)) {
    const sheet = book.insertSheet(cfg.tab);
    sheet.appendRow(cfg.headers);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, cfg.headers.length).setFontWeight('bold');
  }
  if (!DriveApp.getFoldersByName(CV_FOLDER).hasNext()) DriveApp.createFolder(CV_FOLDER);
  return 'Careers set up: tab "' + cfg.tab + '" and Drive folder "' + CV_FOLDER + '" are ready.';
}

function notify(cfg, d, when, attachment) {
  const esc = v => String(v == null || v === '' ? '—' : (Array.isArray(v) ? v.join(', ') : v))
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const plain = v => String(v == null ? '' : v).replace(/[\r\n]+/g, ' ').slice(0, 80);

  const rows = cfg.fields.map((k, i) =>
    '<tr><td style="padding:6px 14px 6px 0;color:#6B5546;white-space:nowrap;">' + cfg.headers[i + 1] + '</td>' +
    '<td style="padding:6px 0;color:#3A2A20;font-weight:600;">' + esc(d[k]) + '</td></tr>').join('');

  const html =
    '<div style="font-family:Arial,sans-serif;font-size:14px;color:#3A2A20;">' +
    '<p style="margin:0 0 4px;font-size:12px;letter-spacing:.1em;color:#A8643F;">NEW ' + cfg.label.toUpperCase() + ' · ' + when + '</p>' +
    '<p style="margin:0 0 14px;">A new entry just came in from the Engineers Horizon website.</p>' +
    '<table style="border-collapse:collapse;">' + rows + '</table>' +
    '<p style="margin:18px 0 0;"><a href="' + SHEET_URL + '" style="color:#A8643F;">Open the EH Website Leads sheet →</a></p></div>';

  const subject = 'New ' + cfg.label + ': ' + plain(d[cfg.nameKey]) + (d[cfg.extraKey] ? ' · ' + plain(d[cfg.extraKey]) : '');
  const options = { htmlBody: html, name: 'EH Website' };
  if (attachment) options.attachments = [attachment];
  if (d.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(d.email)) options.replyTo = String(d.email); // hitting Reply emails the lead

  MailApp.sendEmail((cfg.notify || NOTIFY).join(','), subject, 'New ' + cfg.label + ' at ' + when + '. Open the sheet: ' + SHEET_URL, options);
}

// Opening the web-app link in a browser shows this, so you can check it's live
function doGet() {
  return reply({ ok: true, message: 'EH leads endpoint is running' });
}

function reply(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
