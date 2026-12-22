/**
 * DUAA Michigan website — Google Sheets backend.
 *
 * The website reads News, Events, Gallery, Board and Members from this spreadsheet,
 * and the membership form writes new applications into the Applications tab.
 * Board members edit everything from duaami.com/admin; they sign in with a code emailed to
 * an address listed in the Admins tab, so they never need to open this spreadsheet.
 *
 * One-time setup (do this while signed in to the association's Google account):
 *   1. Create a new Google Sheet named "DUAA Michigan Website".
 *   2. Extensions → Apps Script. Replace everything in Code.gs with this file and click Save.
 *   3. Choose the `setup` function in the toolbar and click Run. Approve the permissions.
 *   4. Deploy → New deployment → type "Web app".
 *        Execute as: Me      Who has access: Anyone
 *      Click Deploy and copy the Web app URL (it ends in /exec).
 *   5. Paste that URL into `content_api` in the website's _data/settings.yml.
 *   6. In the Admins tab, add the email address and name of each board member who may edit the site.
 *
 * After changing this code later, use Deploy → Manage deployments → Edit → Version: New version,
 * so the website keeps the same URL.
 */

const CONFIG = {
  TIMEZONE: 'America/Detroit',
  CACHE_SECONDS: 600,
  // Comma-separated addresses that receive new membership applications.
  // Leave empty to send them to the account that owns this script.
  NOTIFY_EMAILS: '',
  PHOTOS_FOLDER_NAME: 'DUAA Website Photos',
  MAX_ADMINS: 8,
  SESSION_DAYS: 30,
};

const TABS = {
  news: {
    name: 'News',
    headers: ['Title', 'Date', 'Summary', 'Article', 'Image', 'Hidden'],
    widths: [280, 100, 320, 480, 260, 70],
    required: ['Title', 'Date'],
  },
  events: {
    name: 'Events',
    headers: ['Title', 'Date', 'End date', 'Time', 'Location', 'Summary', 'Details', 'Image', 'RSVP link', 'Hidden'],
    widths: [240, 100, 100, 150, 220, 300, 400, 220, 220, 70],
    required: ['Title', 'Date'],
  },
  gallery: {
    name: 'Gallery',
    headers: ['Album', 'Date', 'Description', 'Drive folder link', 'Hidden'],
    widths: [240, 100, 320, 380, 70],
    required: ['Album'],
  },
  board: {
    name: 'Board',
    headers: ['Name', 'Position', 'Photo', 'Department', 'Session', 'Profession', 'Bio'],
    widths: [220, 180, 260, 180, 110, 180, 320],
    required: ['Name'],
  },
  members: {
    name: 'Members',
    headers: ['Name', 'Department', 'Session', 'Hall', 'City', 'Profession', 'Photo', 'Hidden'],
    widths: [220, 180, 110, 200, 140, 200, 240, 70],
    required: ['Name'],
  },
  applications: {
    name: 'Applications',
    headers: ['Submitted', 'Status', 'Paid', 'Name', 'Email', 'Phone', 'City', 'Profession', 'Department',
      'Session', 'Degree', 'Hall', 'Message', 'List in directory'],
    widths: [150, 100, 60, 200, 220, 130, 130, 180, 180, 100, 120, 180, 300, 120],
    key: 'Name',
  },
  admins: {
    name: 'Admins',
    headers: ['Email', 'Name'],
    widths: [280, 220],
  },
};

const ADMIN_TABS = ['news', 'events', 'gallery', 'board', 'members', 'applications'];
const SESSION_PREFIX = 'session:';

const CHECKBOX_COLUMNS = ['Hidden', 'Paid', 'List in directory'];
const DATE_COLUMNS = ['Date', 'End date'];
const STATUS_OPTIONS = ['New', 'Approved', 'Declined'];

// ---------------------------------------------------------------------------
// Web app endpoints

function doGet() {
  return jsonOutput_(getContentJson_());
}

function doPost(e) {
  const p = (e && e.parameter) || {};
  return jsonOutput_(JSON.stringify(p.action ? handleAdmin_(p) : submitApplication_(p)));
}

function submitApplication_(p) {
  if (p._gotcha) return { ok: true };

  const required = ['name', 'email', 'city', 'department', 'session', 'degree'];
  const missing = required.filter((key) => !String(p[key] || '').trim());
  if (missing.length) return { ok: false, error: 'Missing: ' + missing.join(', ') };

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getSheet_(TABS.applications);
    sheet.appendRow([
      new Date(), 'New', false,
      safeCell_(p.name), safeCell_(p.email), safeCell_(p.phone), safeCell_(p.city),
      safeCell_(p.profession), safeCell_(p.department), safeCell_(p.session), safeCell_(p.degree),
      safeCell_(p.hall), safeCell_(p.message), p.list_in_directory === 'yes',
    ]);
    applyCheckboxes_(sheet, TABS.applications.headers, sheet.getLastRow());
  } finally {
    lock.releaseLock();
  }

  notifyNewApplication_(p);
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Spreadsheet menu and triggers

function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('DUAA Website')
    .addItem('Publish changes now', 'publishNow')
    .addItem('Add selected application to Members', 'approveSelectedApplication')
    .addSeparator()
    .addItem('Open photos folder', 'showPhotosFolder')
    .addToUi();
}

function onEdit() {
  CacheService.getScriptCache().remove('content');
}

function publishNow() {
  CacheService.getScriptCache().remove('content');
  SpreadsheetApp.getActive().toast('The website will show your changes the next time a page is loaded.', 'Published');
}

function approveSelectedApplication() {
  const ui = SpreadsheetApp.getUi();
  const sheet = SpreadsheetApp.getActiveSheet();
  if (sheet.getName() !== TABS.applications.name) {
    ui.alert('Open the Applications tab and click a cell in the applicant\'s row first.');
    return;
  }
  const row = sheet.getActiveRange().getRow();
  if (row < 2) {
    ui.alert('Click a cell in the applicant\'s row (not the header) first.');
    return;
  }
  const headers = TABS.applications.headers;
  const values = sheet.getRange(row, 1, 1, headers.length).getValues()[0];
  const app = {};
  headers.forEach((h, i) => { app[h] = values[i]; });
  if (!app.Name) {
    ui.alert('That row has no applicant name.');
    return;
  }
  if (app.Paid !== true) {
    ui.alert('Tick the "Paid" box for ' + app.Name + ' first. Members appear on the website only after they have paid.');
    return;
  }

  const listed = app['List in directory'] === true;
  if (!listed) {
    const answer = ui.alert(
      app.Name + ' did not ask to be listed in the public directory.',
      'Add them to Members as hidden (not shown on the website)?',
      ui.ButtonSet.YES_NO);
    if (answer !== ui.Button.YES) return;
  }

  addApplicationToMembers_(row, app);
  SpreadsheetApp.getActive().toast(app.Name + ' was added to Members.', 'Approved');
}

// Applicants who did not opt in to the public directory are added as hidden members.
function addApplicationToMembers_(row, app) {
  const listed = app['List in directory'] === true;
  const members = getSheet_(TABS.members);
  members.appendRow([app.Name, app.Department, app.Session, app.Hall, app.City, app.Profession, '', !listed]);
  applyCheckboxes_(members, TABS.members.headers, members.getLastRow());
  getSheet_(TABS.applications).getRange(row, TABS.applications.headers.indexOf('Status') + 1).setValue('Approved');
  CacheService.getScriptCache().remove('content');
  return listed;
}

function showPhotosFolder() {
  const folder = getPhotosFolder_();
  const html = HtmlService.createHtmlOutput(
    '<p style="font-family:sans-serif">Upload website photos here:</p>' +
    '<p style="font-family:sans-serif"><a href="' + folder.getUrl() + '" target="_blank">' +
    CONFIG.PHOTOS_FOLDER_NAME + '</a></p>')
    .setWidth(360).setHeight(120);
  SpreadsheetApp.getUi().showModalDialog(html, 'Photos folder');
}

// ---------------------------------------------------------------------------
// Content for the website

function getContentJson_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('content');
  if (cached) return cached;
  const json = JSON.stringify(buildContent_());
  if (json.length < 100000) cache.put('content', json, CONFIG.CACHE_SECONDS);
  return json;
}

function buildContent_() {
  const news = readTab_(TABS.news)
    .filter((r) => r.Title && r.Hidden !== true)
    .map((r) => ({
      id: slug_(r.Date, r.Title),
      title: text_(r.Title),
      date: date_(r.Date),
      summary: text_(r.Summary),
      body: text_(r.Article),
      image: image_(r.Image),
    }))
    .sort((a, b) => b.date.localeCompare(a.date));

  const events = readTab_(TABS.events)
    .filter((r) => r.Title && r.Date && r.Hidden !== true)
    .map((r) => ({
      id: slug_(r.Date, r.Title),
      title: text_(r.Title),
      date: date_(r.Date),
      endDate: date_(r['End date']),
      time: text_(r.Time),
      location: text_(r.Location),
      summary: text_(r.Summary),
      body: text_(r.Details),
      image: image_(r.Image),
      rsvp: text_(r['RSVP link']),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const gallery = readTab_(TABS.gallery)
    .filter((r) => r.Album && r.Hidden !== true)
    .map((r) => ({
      title: text_(r.Album),
      date: date_(r.Date),
      description: text_(r.Description),
      photos: folderPhotos_(r['Drive folder link']),
    }))
    .filter((album) => album.photos.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date));

  const board = readTab_(TABS.board)
    .filter((r) => r.Name)
    .map((r) => ({
      name: text_(r.Name),
      role: text_(r.Position),
      photo: image_(r.Photo),
      department: text_(r.Department),
      session: text_(r.Session),
      profession: text_(r.Profession),
      bio: text_(r.Bio),
    }));

  const members = readTab_(TABS.members)
    .filter((r) => r.Name && r.Hidden !== true)
    .map((r) => ({
      name: text_(r.Name),
      department: text_(r.Department),
      session: text_(r.Session),
      hall: text_(r.Hall),
      city: text_(r.City),
      profession: text_(r.Profession),
      photo: image_(r.Photo),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));

  return { news, events, gallery, board, members };
}

function folderPhotos_(link) {
  return folderImages_(link).map((f) => ({
    src: driveImageUrl_(f.id, 1600),
    thumb: driveImageUrl_(f.id, 600),
    caption: f.caption,
  }));
}

function folderImages_(link) {
  const id = driveId_(link);
  if (!id) return [];
  try {
    const images = [];
    const files = DriveApp.getFolderById(id).getFiles();
    while (files.hasNext()) {
      const file = files.next();
      if (!/^image\//.test(file.getMimeType())) continue;
      images.push({ id: file.getId(), name: file.getName(), caption: file.getDescription() || '' });
    }
    return images.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  } catch (err) {
    console.warn('Could not read gallery folder ' + link + ': ' + err);
    return [];
  }
}

// ---------------------------------------------------------------------------
// Admin page (duaami.com/admin)
//
// Board members sign in by typing an email address listed in the Admins tab; a 6-digit code is
// emailed to them, and entering it returns a session token that the admin page sends with every
// request. Requests are form-encoded POSTs because Apps Script cannot answer CORS preflights.

function handleAdmin_(p) {
  try {
    if (p.action === 'request_code') return requestCode_(p.email);
    if (p.action === 'verify_code') return verifyCode_(p.email, p.code);

    const admin = requireSession_(p.token);
    switch (p.action) {
      case 'load': return { ok: true, admin: admin, rows: adminRowsAll_() };
      case 'sign_out':
        PropertiesService.getScriptProperties().deleteProperty(SESSION_PREFIX + p.token);
        return { ok: true };
      case 'save': return withLock_(() => adminSave_(p));
      case 'delete': return withLock_(() => adminDelete_(p));
      case 'move': return withLock_(() => adminMove_(p));
      case 'approve': return withLock_(() => adminApprove_(p));
      case 'upload': return withLock_(() => adminUpload_(p));
      case 'delete_photo': return withLock_(() => adminDeletePhoto_(p));
      default: throw userError_('Unknown request.');
    }
  } catch (err) {
    if (err && err.userMessage) {
      return { ok: false, error: err.userMessage, signedOut: !!err.signedOut, stale: !!err.stale };
    }
    console.error(err && err.stack ? err.stack : err);
    return { ok: false, error: 'Something went wrong on the server. Please try again. (' + err + ')' };
  }
}

function userError_(message, flags) {
  const err = new Error(message);
  err.userMessage = message;
  Object.assign(err, flags || {});
  return err;
}

function withLock_(fn) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    const result = fn();
    CacheService.getScriptCache().remove('content');
    return result;
  } finally {
    lock.releaseLock();
  }
}

function normEmail_(value) {
  return String(value || '').trim().toLowerCase();
}

function findAdmin_(email) {
  if (!email) return null;
  const admin = readTab_(TABS.admins)
    .filter((r) => normEmail_(r.Email))
    .slice(0, CONFIG.MAX_ADMINS)
    .filter((r) => normEmail_(r.Email) === email)[0];
  return admin ? { email: email, name: text_(admin.Name) || email } : null;
}

function requestCode_(rawEmail) {
  const email = normEmail_(rawEmail);
  if (!email) throw userError_('Please type your email address.');
  if (!findAdmin_(email)) {
    throw userError_('That email address is not on the list of website editors. ' +
      'Please check the spelling, or ask the website owner to add you.');
  }
  const cache = CacheService.getScriptCache();
  if (cache.get('code-wait:' + email)) {
    throw userError_('We just emailed you a code. Please check your inbox (and spam folder). ' +
      'You can ask for a new code in one minute.');
  }
  const count = Number(cache.get('code-count:' + email) || 0);
  if (count >= 10) throw userError_('Too many codes were requested. Please try again in a few hours.');

  const code = String(Math.floor(100000 + Math.random() * 900000));
  cache.put('code:' + email, JSON.stringify({ code: code, tries: 0 }), 15 * 60);
  cache.put('code-wait:' + email, '1', 60);
  cache.put('code-count:' + email, String(count + 1), 6 * 60 * 60);

  MailApp.sendEmail({
    to: email,
    subject: 'Your DUAA Michigan website code: ' + code,
    body: 'Your code to sign in to the DUAA Michigan website editor is:\n\n' +
      '    ' + code + '\n\n' +
      'Type this code on the sign-in page. It works for 15 minutes.\n\n' +
      'If you did not try to sign in, you can ignore this email.',
  });
  return { ok: true };
}

function verifyCode_(rawEmail, rawCode) {
  const email = normEmail_(rawEmail);
  const cache = CacheService.getScriptCache();
  const key = 'code:' + email;
  const saved = cache.get(key);
  if (!saved) throw userError_('This code has expired. Please ask for a new code.');

  const entry = JSON.parse(saved);
  if (String(rawCode || '').replace(/\D/g, '') !== entry.code) {
    entry.tries += 1;
    if (entry.tries >= 5) {
      cache.remove(key);
      throw userError_('The code was typed incorrectly too many times. Please ask for a new code.');
    }
    cache.put(key, JSON.stringify(entry), 15 * 60);
    throw userError_('That code is not correct. Please check the email and try again.');
  }
  cache.remove(key);

  const admin = findAdmin_(email);
  if (!admin) throw userError_('That email address is not on the list of website editors.');
  const token = (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, '');
  const props = PropertiesService.getScriptProperties();
  pruneSessions_(props);
  props.setProperty(SESSION_PREFIX + token, JSON.stringify({
    email: email,
    expires: Date.now() + CONFIG.SESSION_DAYS * 24 * 60 * 60 * 1000,
  }));
  return { ok: true, token: token, admin: admin };
}

function pruneSessions_(props) {
  const all = props.getProperties();
  Object.keys(all).forEach((k) => {
    if (k.indexOf(SESSION_PREFIX) !== 0) return;
    try {
      if (JSON.parse(all[k]).expires > Date.now()) return;
    } catch (err) { /* unreadable entry; remove it */ }
    props.deleteProperty(k);
  });
}

function requireSession_(token) {
  const signedOut = { signedOut: true };
  if (!/^[a-f0-9]{64}$/.test(String(token || ''))) throw userError_('Please sign in.', signedOut);
  const props = PropertiesService.getScriptProperties();
  const raw = props.getProperty(SESSION_PREFIX + token);
  const session = raw ? JSON.parse(raw) : null;
  if (!session || session.expires < Date.now()) {
    if (raw) props.deleteProperty(SESSION_PREFIX + token);
    throw userError_('Please sign in again.', signedOut);
  }
  const admin = findAdmin_(session.email);
  if (!admin) {
    props.deleteProperty(SESSION_PREFIX + token);
    throw userError_('Your editor access has been removed. Please contact the website owner.', signedOut);
  }
  return admin;
}

function adminTab_(name) {
  if (ADMIN_TABS.indexOf(name) === -1) throw userError_('Unknown section.');
  return TABS[name];
}

function adminValue_(header, value) {
  if (isDate_(value)) {
    return Utilities.formatDate(value, CONFIG.TIMEZONE, header === 'Submitted' ? 'yyyy-MM-dd HH:mm' : 'yyyy-MM-dd');
  }
  if (value === true || value === false) return value;
  return text_(value);
}

function keyOf_(tab, record) {
  return text_(record[tab.key || tab.headers[0]]);
}

// Rows are addressed by sheet row number plus the row's name/title, so an edit made after someone
// else deleted or reordered rows is refused instead of changing the wrong row.
function adminRows_(name) {
  const tab = TABS[name];
  const sheet = getSheet_(tab);
  const last = sheet.getLastRow();
  if (last < 2) return [];
  const rows = sheet.getRange(2, 1, last - 1, tab.headers.length).getValues()
    .map((values, i) => {
      const record = { _row: i + 2 };
      tab.headers.forEach((h, j) => { record[h] = adminValue_(h, values[j]); });
      return record;
    })
    .filter((record) => keyOf_(tab, record));
  if (name === 'gallery') {
    rows.forEach((album) => {
      album._photos = folderImages_(album['Drive folder link'])
        .map((f) => ({ id: f.id, thumb: driveImageUrl_(f.id, 400) }));
    });
  }
  return rows;
}

function adminRowsAll_() {
  const rows = {};
  ADMIN_TABS.forEach((name) => { rows[name] = adminRows_(name); });
  return rows;
}

function getRow_(tab, rowParam, key) {
  const sheet = getSheet_(tab);
  const row = parseInt(rowParam, 10);
  const stale = userError_('Someone else changed this list at the same moment. ' +
    'The latest version has been loaded — please try again.', { stale: true });
  if (!(row >= 2 && row <= sheet.getLastRow())) throw stale;
  const values = sheet.getRange(row, 1, 1, tab.headers.length).getValues()[0];
  const record = {};
  tab.headers.forEach((h, i) => { record[h] = values[i]; });
  if (keyOf_(tab, record) !== String(key || '').trim()) throw stale;
  return { sheet: sheet, row: row, values: values, record: record };
}

function cellValue_(header, value) {
  if (DATE_COLUMNS.indexOf(header) !== -1) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
    return m ? new Date(+m[1], +m[2] - 1, +m[3], 12) : '';
  }
  if (CHECKBOX_COLUMNS.indexOf(header) !== -1) return value === true || value === 'true';
  if (header === 'Status') return STATUS_OPTIONS.indexOf(value) !== -1 ? value : 'New';
  return safeCell_(value, 40000);
}

function adminSave_(p) {
  const tab = adminTab_(p.tab);
  let data;
  try {
    data = JSON.parse(p.data || '{}');
  } catch (err) {
    throw userError_('The changes could not be read. Please try again.');
  }
  const editable = p.tab === 'applications' ? ['Status', 'Paid'] : tab.headers;
  let target = null;
  let values;
  if (p.row) {
    target = getRow_(tab, p.row, p.key);
    values = target.values.slice();
  } else {
    if (p.tab === 'applications') throw userError_('Applications can only come from the membership form.');
    values = tab.headers.map((h) => (CHECKBOX_COLUMNS.indexOf(h) !== -1 ? false : ''));
  }
  tab.headers.forEach((h, i) => {
    if (editable.indexOf(h) !== -1 && Object.prototype.hasOwnProperty.call(data, h)) {
      values[i] = cellValue_(h, data[h]);
    }
  });
  (tab.required || []).forEach((h) => {
    if (values[tab.headers.indexOf(h)] === '') throw userError_('Please fill in "' + h + '".');
  });

  if (p.tab === 'gallery') {
    const linkIndex = tab.headers.indexOf('Drive folder link');
    if (!driveId_(values[linkIndex])) {
      values[linkIndex] = getPhotosFolder_().createFolder(text_(values[0])).getUrl();
    }
  }

  let row;
  if (target) {
    row = target.row;
    target.sheet.getRange(row, 1, 1, values.length).setValues([values]);
  } else {
    const sheet = getSheet_(tab);
    sheet.appendRow(values);
    row = sheet.getLastRow();
    applyCheckboxes_(sheet, tab.headers, row);
  }
  const rows = {};
  rows[p.tab] = adminRows_(p.tab);
  return { ok: true, row: row, rows: rows };
}

function adminDelete_(p) {
  const tab = adminTab_(p.tab);
  const target = getRow_(tab, p.row, p.key);
  target.sheet.deleteRow(target.row);
  const rows = {};
  rows[p.tab] = adminRows_(p.tab);
  return { ok: true, rows: rows };
}

function adminMove_(p) {
  const tab = adminTab_(p.tab);
  const target = getRow_(tab, p.row, p.key);
  const other = target.row + (p.direction === 'up' ? -1 : 1);
  if (other >= 2 && other <= target.sheet.getLastRow()) {
    const width = tab.headers.length;
    const otherValues = target.sheet.getRange(other, 1, 1, width).getValues()[0];
    target.sheet.getRange(other, 1, 1, width).setValues([target.values]);
    target.sheet.getRange(target.row, 1, 1, width).setValues([otherValues]);
  }
  const rows = {};
  rows[p.tab] = adminRows_(p.tab);
  return { ok: true, rows: rows };
}

function adminApprove_(p) {
  const target = getRow_(TABS.applications, p.row, p.key);
  if (target.record.Paid !== true) {
    throw userError_('Please tick "Membership fee has been paid" before approving. ' +
      'Members appear on the website only after they have paid.');
  }
  const listed = addApplicationToMembers_(target.row, target.record);
  return {
    ok: true,
    listed: listed,
    rows: { applications: adminRows_('applications'), members: adminRows_('members') },
  };
}

function adminUpload_(p) {
  const mime = String(p.mimetype || '');
  if (!/^image\/(jpeg|png|gif|webp)$/.test(mime)) throw userError_('Please choose a photo (JPG or PNG).');
  let bytes;
  try {
    bytes = Utilities.base64Decode(String(p.data || ''));
  } catch (err) {
    throw userError_('The photo could not be read. Please try a different photo.');
  }
  if (!bytes.length) throw userError_('The photo could not be read. Please try a different photo.');
  if (bytes.length > 15 * 1024 * 1024) throw userError_('That photo is too large. Please choose a smaller one.');

  let folder = getPhotosFolder_();
  if (p.album_row) {
    const album = getRow_(TABS.gallery, p.album_row, p.album_key);
    folder = DriveApp.getFolderById(driveId_(album.record['Drive folder link']));
  }
  const name = String(p.filename || 'photo').replace(/[^\w. -]+/g, '_').slice(0, 100) || 'photo';
  const file = folder.createFile(Utilities.newBlob(bytes, mime, name));
  try {
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (err) {
    console.warn('Could not make photo public: ' + err);
  }
  const result = {
    ok: true,
    photo: {
      id: file.getId(),
      link: 'https://drive.google.com/file/d/' + file.getId() + '/view',
      thumb: driveImageUrl_(file.getId(), 600),
    },
  };
  if (p.album_row) result.rows = { gallery: adminRows_('gallery') };
  return result;
}

function adminDeletePhoto_(p) {
  const album = getRow_(TABS.gallery, p.album_row, p.album_key);
  const folderId = driveId_(album.record['Drive folder link']);
  const file = DriveApp.getFileById(String(p.file_id || ''));
  let inAlbum = false;
  const parents = file.getParents();
  while (parents.hasNext()) {
    if (parents.next().getId() === folderId) inAlbum = true;
  }
  if (!inAlbum) throw userError_('That photo is not in this album.');
  file.setTrashed(true);
  return { ok: true, rows: { gallery: adminRows_('gallery') } };
}

// ---------------------------------------------------------------------------
// Setup

function setup() {
  const ss = SpreadsheetApp.getActive();
  ss.setSpreadsheetTimeZone(CONFIG.TIMEZONE);

  createStartHereTab_(ss);
  Object.keys(TABS).forEach((key) => {
    const tab = TABS[key];
    const sheet = getSheet_(tab);
    formatTab_(sheet, tab);
    trimEmptyRows_(sheet, tab);
    const seed = key === 'admins' ? [[Session.getEffectiveUser().getEmail(), 'Website owner']] : SEED[key];
    if (sheet.getLastRow() < 2 && seed) {
      sheet.getRange(2, 1, seed.length, tab.headers.length).setValues(seed);
      applyCheckboxes_(sheet, tab.headers, sheet.getLastRow());
    }
  });

  const defaultSheet = ss.getSheetByName('Sheet1');
  if (defaultSheet && defaultSheet.getLastRow() === 0) ss.deleteSheet(defaultSheet);
  ss.setActiveSheet(ss.getSheetByName('Start here'));

  getPhotosFolder_();
  CacheService.getScriptCache().remove('content');
  ss.toast('Setup complete. Next: Deploy → New deployment → Web app.', 'DUAA Website');
}

function formatTab_(sheet, tab) {
  const cols = tab.headers.length;
  sheet.getRange(1, 1, 1, cols).setValues([tab.headers])
    .setFontWeight('bold').setBackground('#1c2b80').setFontColor('#ffffff');
  sheet.setFrozenRows(1);
  tab.widths.forEach((w, i) => sheet.setColumnWidth(i + 1, w));
  sheet.getRange(2, 1, sheet.getMaxRows() - 1, cols).setVerticalAlignment('top').setWrap(true);

  tab.headers.forEach((h, i) => {
    const column = sheet.getRange(2, i + 1, sheet.getMaxRows() - 1, 1);
    if (DATE_COLUMNS.indexOf(h) !== -1) {
      column.setNumberFormat('mmm d, yyyy')
        .setDataValidation(SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).build());
    }
    if (h === 'Submitted') column.setNumberFormat('mmm d, yyyy h:mm am/pm');
    if (h === 'Status') {
      column.setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(STATUS_OPTIONS, true).build());
    }
  });

  const existing = sheet.getProtections(SpreadsheetApp.ProtectionType.RANGE)
    .filter((p) => p.getDescription() === 'Column headers');
  if (!existing.length) {
    sheet.getRange(1, 1, 1, cols).protect().setDescription('Column headers').setWarningOnly(true);
  }
}

// Checkbox validation fills every cell it covers with FALSE, which moves getLastRow() and makes
// appendRow() write below them, so it is only applied to rows that hold data.
function applyCheckboxes_(sheet, headers, lastRow) {
  if (lastRow < 2) return;
  const rule = SpreadsheetApp.newDataValidation().requireCheckbox().build();
  headers.forEach((h, i) => {
    if (CHECKBOX_COLUMNS.indexOf(h) === -1) return;
    sheet.getRange(2, i + 1, lastRow - 1, 1).setDataValidation(rule);
  });
}

// Clears rows below the last real entry, such as unticked checkboxes left by earlier setups.
function trimEmptyRows_(sheet, tab) {
  const last = sheet.getLastRow();
  if (last < 2) return;
  const values = sheet.getRange(2, 1, last - 1, tab.headers.length).getValues();
  let keep = 0;
  values.forEach((row, i) => {
    const hasData = row.some((v, j) =>
      CHECKBOX_COLUMNS.indexOf(tab.headers[j]) === -1 && v !== '' && v !== null);
    if (hasData) keep = i + 1;
  });
  if (keep < values.length) {
    sheet.getRange(keep + 2, 1, values.length - keep, tab.headers.length).clearContent().clearDataValidations();
  }
}

function createStartHereTab_(ss) {
  let sheet = ss.getSheetByName('Start here');
  if (sheet) return;
  sheet = ss.insertSheet('Start here', 0);
  const lines = [
    ['DUAA Michigan website — how to edit'],
    [''],
    ['EASIEST WAY: go to duaami.com/admin, type your email address, and enter the code that is emailed to you. Everything below can be done there with simple forms.'],
    ['ADMINS — the email addresses (up to 8) allowed to sign in at duaami.com/admin. Delete a row to remove someone\'s access.'],
    [''],
    ['Everything on duaami.com comes from the tabs in this spreadsheet. Changes appear on the website within about 10 minutes.'],
    ['If a change does not show up, use the menu DUAA Website → Publish changes now, then refresh the website.'],
    [''],
    ['NEWS — one row per article. Newest dates appear first. Leave a blank line between paragraphs in the Article cell (Ctrl/Cmd + Enter for a new line). For a link write [link text](https://address), and for bold text write **bold text**.'],
    ['EVENTS — one row per event. Events move from "Upcoming" to "Past" automatically after their date.'],
    ['GALLERY — one row per album. Create a folder inside "DUAA Website Photos" on Google Drive, upload photos to it, and paste the folder link into "Drive folder link". Every photo in the folder appears on the website. To add a caption, open the photo in Drive → File information → Details → Description.'],
    ['BOARD — one row per board member, in the order they should appear.'],
    ['MEMBERS — the public members directory. Tick "Hidden" to remove someone from the website without deleting them.'],
    ['APPLICATIONS — new membership applications from the website arrive here (private, never shown on the website). To approve one, click a cell in that row, then use DUAA Website → Add selected application to Members.'],
    [''],
    ['PHOTOS for news, events and board members: upload the photo to the "DUAA Website Photos" Drive folder, right-click it → Share → Copy link, and paste the link into the Image or Photo column.'],
    ['HIDING instead of deleting: tick the "Hidden" box on a row to take it off the website while keeping it here.'],
    ['Please do not rename, reorder or delete the column headers (the blue row) or the tab names.'],
  ];
  sheet.getRange(1, 1, lines.length, 1).setValues(lines).setWrap(true).setVerticalAlignment('top');
  sheet.setColumnWidth(1, 900);
  sheet.getRange(1, 1).setFontSize(16).setFontWeight('bold').setFontColor('#1c2b80');
}

function getPhotosFolder_() {
  const props = PropertiesService.getScriptProperties();
  const savedId = props.getProperty('PHOTOS_FOLDER_ID');
  if (savedId) {
    try { return DriveApp.getFolderById(savedId); } catch (err) { /* folder was deleted; create a new one */ }
  }
  const folder = DriveApp.createFolder(CONFIG.PHOTOS_FOLDER_NAME);
  try {
    folder.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
  } catch (err) {
    console.warn('Could not make the photos folder public: ' + err);
  }
  props.setProperty('PHOTOS_FOLDER_ID', folder.getId());
  return folder;
}

const SEED = {
  news: [
    [
      'New Executive Council Formed: Professor Dr. Ahsan Habib Elected President',
      new Date(2026, 10, 2, 12),
      'The Dhaka University Alumni Association of Michigan has formed a new five-member executive council, unanimously electing economist and educator Professor Dr. Ahsan Habib as president.',
      'Originally reported by Sulayman Al Mahmud for [Asia Post](https://www.asia-post.com/probash/apwm38i7qs4q) (in Bangla). Photo: Asia Post.\n\n' +
        'The Dhaka University Alumni Association of Michigan has formed a new five-member executive council, unanimously electing economist and educator **Professor Dr. Ahsan Habib**, a former administrator at Adrian College, as president.\n\n' +
        'President: Professor Dr. Ahsan Habib\nVice President: Iqbal Faiz Sapon\nGeneral Secretary: Saria Sadiq\nJoint General Secretary: Mohammad Matin\nTreasurer: Faisal Ahmed\n\n' +
        'Members thanked the previous term\'s chief convener, Aziz Chowdhury, and conveners Syed Reza and Iqbal Faiz for their contributions to the association.\n\n' +
        'A total of 17 members were present at the meeting: Dr. Hafizuddin, Dr. Marufa Rahman, Professor Dr. Ahsan Habib, Professor Nazmul Islam, Aziz Chowdhury, Syed Reza, MD. Zubairul Chowdhury Khokon, Professor Mohammad Tamizur Rahman, Dr. Syed Ashraf, Dr. MD Musharraf Hossain, Dr. Shah Alam Bhuiyan, Professor Dr. Messer Ali, Iqbal Faiz Sapon (Histologist), Mohammad Matin (Pharmacist), Dr. Mohammad Muktadir Talukder, Saria Sadiq (Biochemist) and Faisal Ahmed.',
      'https://duaami.com/assets/images/2026-11-executive-council.jpg',
      false,
    ],
    [
      'Welcome to DUAA Michigan',
      new Date(2026, 10, 10, 12),
      'The Dhaka University Alumni Association of Michigan launches its new website — a home for University of Dhaka graduates across the state.',
      'We are delighted to launch the new home of the Dhaka University Alumni Association of Michigan on the web.\n\n' +
        'This site will be the place to find upcoming chapter events, announcements, our board, and the members directory. If you are a graduate of the University of Dhaka living in Michigan, we would love for you to [become a member](https://duaami.com/membership/).\n\n' +
        'More updates are coming soon. Stay tuned!',
      '',
      false,
    ],
  ],
  board: [
    ['Professor Dr. Ahsan Habib', 'President', '', '', '', 'Economist and educator', 'Former administrator at Adrian College, Michigan.'],
    ['Iqbal Faiz Sapon', 'Vice President', '', '', '', 'Histologist', ''],
    ['Saria Sadiq', 'General Secretary', '', '', '', 'Biochemist', ''],
    ['Mohammad Matin', 'Joint General Secretary', '', '', '', 'Pharmacist', ''],
    ['Faisal Ahmed', 'Treasurer', '', '', '', '', ''],
  ],
};

// ---------------------------------------------------------------------------
// Helpers

function getSheet_(tab) {
  const ss = SpreadsheetApp.getActive();
  return ss.getSheetByName(tab.name) || ss.insertSheet(tab.name);
}

function readTab_(tab) {
  const sheet = SpreadsheetApp.getActive().getSheetByName(tab.name);
  if (!sheet || sheet.getLastRow() < 2) return [];
  const values = sheet.getRange(1, 1, sheet.getLastRow(), tab.headers.length).getValues();
  const headers = values.shift().map((h) => String(h).trim());
  return values.map((row) => {
    const record = {};
    headers.forEach((h, i) => { record[h] = row[i]; });
    return record;
  });
}

function text_(value) {
  if (value === null || value === undefined) return '';
  if (isDate_(value)) return date_(value);
  return String(value).trim();
}

function date_(value) {
  if (isDate_(value) && !isNaN(value)) return Utilities.formatDate(value, CONFIG.TIMEZONE, 'yyyy-MM-dd');
  return text_(value);
}

function isDate_(value) {
  return Object.prototype.toString.call(value) === '[object Date]';
}

function slug_(date, title) {
  const s = (date_(date) + '-' + text_(title)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (s.length <= 60) return s;
  const cut = s.slice(0, 61);
  return cut.slice(0, cut.lastIndexOf('-'));
}

function driveId_(link) {
  const s = text_(link);
  const match = s.match(/\/(?:d|folders)\/([\w-]{20,})/) || s.match(/[?&]id=([\w-]{20,})/);
  return match ? match[1] : '';
}

function driveImageUrl_(id, width) {
  return 'https://lh3.googleusercontent.com/d/' + id + '=w' + width;
}

function image_(value) {
  const s = text_(value);
  if (!s) return '';
  if (/(drive|docs)\.google\.com/.test(s)) {
    const id = driveId_(s);
    return id ? driveImageUrl_(id, 1600) : '';
  }
  return s;
}

function safeCell_(value, maxLength) {
  const s = String(value || '').trim().slice(0, maxLength || 2000);
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function jsonOutput_(json) {
  return ContentService.createTextOutput(json).setMimeType(ContentService.MimeType.JSON);
}

function notifyNewApplication_(p) {
  try {
    const to = CONFIG.NOTIFY_EMAILS || Session.getEffectiveUser().getEmail();
    if (!to) return;
    const lines = [
      'A new membership application was submitted on duaami.com.',
      '',
      'Name: ' + (p.name || ''),
      'Email: ' + (p.email || ''),
      'Phone: ' + (p.phone || ''),
      'City: ' + (p.city || ''),
      'Profession: ' + (p.profession || ''),
      'Department: ' + (p.department || ''),
      'Session: ' + (p.session || ''),
      'Degree: ' + (p.degree || ''),
      'Hall: ' + (p.hall || ''),
      'List in directory: ' + (p.list_in_directory === 'yes' ? 'Yes' : 'No'),
      '',
      'Message: ' + (p.message || ''),
      '',
      'Review it in the Applications tab: ' + SpreadsheetApp.getActive().getUrl(),
    ];
    const message = {
      to: to,
      subject: 'New DUAA Michigan membership application: ' + (p.name || ''),
      body: lines.join('\n'),
    };
    if (p.email) message.replyTo = p.email;
    MailApp.sendEmail(message);
  } catch (err) {
    console.warn('Could not send notification email: ' + err);
  }
}
