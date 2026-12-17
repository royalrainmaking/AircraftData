/**
 * AircraftStatus — ช่องทางบันทึกสมุดประวัติ (เครื่องยนต์ / ใบพัด / อากาศยาน) ลง Google Sheet
 * ติดตั้งในไฟล์ "สมุดประวัติเครื่องยนต์ ใบพัด อากาศยาน" (แยกจากรายงานสถานะประจำวัน) แล้ว Deploy เป็น Web App
 *   Execute as: Me   ·   Who has access: Anyone
 * นำ URL ที่ได้ไปใส่ใน CONFIG.writeUrl ของเว็บ
 *
 * เว็บส่งคำสั่ง 3 แบบ: append (เพิ่มบรรทัด), edit (แก้ไข เก็บค่าเดิมไว้), void (ยกเลิกรายการ ไม่ลบ)
 * ไม่มีการลบแถวใด ๆ ในสมุดประวัติ · ทะเบียนอากาศยาน/เครื่องยนต์/ใบพัด เพิ่ม แก้ ลบได้ (เก็บค่าเดิมในแท็บประวัติแก้ไขทะเบียน)
 */
const SHEET = 'สมุดประวัติ';
const HEAD_ROW = 3;            // แถวหัวตาราง
const NCOL = 23;               // A..W
const USERS = 'ผู้บันทึก';     // แท็บรายชื่อผู้มีสิทธิ์: A=ชื่อ, B=PIN, C=สถานะ (ใช้งาน/ระงับ)
const FOLDER = 'AircraftStatus ไฟล์แนบสมุดประวัติ';

function doGet() { return out({ ok: true, service: 'AircraftStatus logbook', sheet: SHEET }); }

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const p = JSON.parse(e.postData.contents);
    const who = auth(p);
    if (p.action === 'heliImport') return out(heliImport(p, who));
    if (/^reg(Add|Edit|Delete)$/.test(p.action)) return out(regWrite(p, who));
    if (/^comp(Add|Edit|Delete)$/.test(p.action)) return out(compWrite(p, who));
    const sh = SpreadsheetApp.getActive().getSheetByName(SHEET);
    if (!sh) throw new Error('ไม่พบแท็บ ' + SHEET);
    if (p.action === 'append') return out(append(sh, p, who));
    if (p.action === 'edit') return out(edit(sh, p, who));
    if (p.action === 'void') return out(voidRow(sh, p, who));
    throw new Error('ไม่รู้จักคำสั่ง ' + p.action);
  } catch (err) {
    return out({ ok: false, error: String(err && err.message || err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

function auth(p) {
  const sh = SpreadsheetApp.getActive().getSheetByName(USERS);
  const name = String(p.user || '').trim();
  if (!name) throw new Error('ยังไม่ระบุชื่อผู้บันทึก');
  if (!sh || sh.getLastRow() < 2) return name;                 // ยังไม่ได้ตั้งรายชื่อ: รับทุกชื่อ
  const rows = sh.getRange(2, 1, sh.getLastRow() - 1, 3).getDisplayValues();
  const ok = rows.find(r => r[0].trim() === name && r[1].trim() === String(p.pin || '').trim() && r[2].trim() !== 'ระงับ');
  if (!ok) throw new Error('ชื่อหรือ PIN ไม่ตรงกับแท็บ "' + USERS + '"');
  return name;
}

function now_() { return Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/yyyy HH:mm'); }

function nextId_(sh) {
  const n = sh.getLastRow() - HEAD_ROW; if (n < 1) return 1;
  const ids = sh.getRange(HEAD_ROW + 1, 18, n, 1).getDisplayValues().map(r => +String(r[0]).replace(/\D/g, '') || 0);
  return Math.max(0, ...ids) + 1;
}

function folder_() {
  const it = DriveApp.getFoldersByName(FOLDER);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER);
}

function append(sh, p, who) {
  const rows = p.rows || []; if (!rows.length) throw new Error('ไม่มีบรรทัดให้บันทึก');
  let link = '';
  if (p.files && p.files.length) {
    const f = p.files[0];
    const file = folder_().createFile(Utilities.newBlob(Utilities.base64Decode(f.b64), f.mime, (rows[0][5] || 'logbook') + ' · ' + f.name));
    link = file.getUrl();
  }
  let id = nextId_(sh); const ids = [], files = [];
  const values = rows.map(r => {
    const row = r.slice(0, 17); while (row.length < 17) row.push('');
    const code = 'L' + String(id++).padStart(4, '0'); ids.push(code); files.push(link);
    return row.concat([code, link, who, now_(), 'ใช้งาน', '']);
  });
  const start = sh.getLastRow() + 1;
  const rg = sh.getRange(start, 1, values.length, NCOL);
  rg.setNumberFormat('@');                      // เก็บเป็นข้อความทุกช่อง เช่น 1017:20, 4133.1
  rg.setValues(values);
  return { ok: true, ids, files };
}

function findRow_(sh, id) {
  const n = sh.getLastRow() - HEAD_ROW; if (n < 1) return -1;
  const ids = sh.getRange(HEAD_ROW + 1, 18, n, 1).getDisplayValues();
  for (let i = 0; i < ids.length; i++) if (ids[i][0] === id) return HEAD_ROW + 1 + i;
  return -1;
}

function addHist_(sh, r, entry) {
  const c = sh.getRange(r, 23); let h = [];
  try { h = JSON.parse(c.getDisplayValue() || '[]'); } catch (x) {}
  h.push(entry); c.setNumberFormat('@').setValue(JSON.stringify(h));
}

function edit(sh, p, who) {
  const r = findRow_(sh, p.id); if (r < 0) throw new Error('ไม่พบรายการ ' + p.id);
  const old = sh.getRange(r, 1, 1, 17).getDisplayValues()[0];
  const row = (p.row || []).slice(0, 17); while (row.length < 17) row.push('');
  sh.getRange(r, 1, 1, 17).setNumberFormat('@').setValues([row]);
  addHist_(sh, r, { at: now_(), by: who, reason: p.reason || '', old: [old[0], old[8], old[9], old[10], old[11], old[14]].join(' | ') });
  return { ok: true };
}

function voidRow(sh, p, who) {
  const r = findRow_(sh, p.id); if (r < 0) throw new Error('ไม่พบรายการ ' + p.id);
  sh.getRange(r, 22).setValue('ยกเลิก');
  addHist_(sh, r, { at: now_(), by: who, reason: p.reason || '', action: 'ยกเลิก' });
  return { ok: true };
}

function out(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/** เรียกครั้งเดียวจากเมนู Run เพื่อสร้างแท็บผู้บันทึก (ถ้ายังไม่มี) และขอสิทธิ์ Drive */
function setup() {
  const ss = SpreadsheetApp.getActive();
  if (!ss.getSheetByName(USERS)) { const s = ss.insertSheet(USERS); s.getRange(1, 1, 1, 3).setValues([['ชื่อ', 'PIN', 'สถานะ']]).setFontWeight('bold'); s.setFrozenRows(1); }
  folder_();
}

/* ===== นำเข้ารายงานอายุชิ้นส่วนเฮลิคอปเตอร์ (ไฟล์ .xlsx รายเดือน) =====
 * เว็บอ่านไฟล์แล้วส่งมาเป็นแถว: rows → แท็บ "อายุชิ้นส่วน ฮ.", heads → แท็บ "ตัวนับ ฮ."
 * 1 รายงาน = ลำ + วันที่ข้อมูล ถ้านำเข้าซ้ำวันที่เดิมของลำเดิม จะแทนที่ชุดเดิม (รายงานเดือนอื่นเก็บไว้เป็นประวัติ) */
function heliImport(p, who) {
  const ss = SpreadsheetApp.getActive();
  const put = (name, cols, rows) => {
    let sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); sh.getRange(1, 1, 1, cols.length).setValues([cols]).setFontWeight('bold'); sh.setFrozenRows(1); }
    if (!rows.length) return 0;
    const keys = new Set(rows.map(r => r[1] + '|' + r[0]));          // อากาศยาน|ข้อมูล ณ วันที่
    const n = sh.getLastRow() - 1;
    if (n > 0) { const v = sh.getRange(2, 1, n, 2).getDisplayValues();
      for (let i = v.length - 1; i >= 0; i--) if (keys.has(v[i][1] + '|' + v[i][0])) sh.deleteRow(i + 2); }
    const rg = sh.getRange(sh.getLastRow() + 1, 1, rows.length, cols.length);
    rg.setNumberFormat('@'); rg.setValues(rows.map(r => { const x = r.slice(0, cols.length).map(v => v === null ? '' : String(v)); while (x.length < cols.length) x.push(''); return x; }));
    return rows.length;
  };
  const stamp = r => { const x = r.slice(); x[x.length - 2] = who; x[x.length - 1] = now_(); return x; };
  const nr = put('อายุชิ้นส่วน ฮ.', p.cols, (p.rows || []).map(stamp));
  const nh = put('ตัวนับ ฮ.', p.hcols, (p.heads || []).map(stamp));
  return { ok: true, rows: nr, heads: nh };
}

/* ===== ทะเบียนอากาศยาน: เพิ่ม / แก้ไข / ลบ จากเว็บ =====
 * แท็บ "ทะเบียนอากาศยาน" แถว 1 = หัวตาราง, คอลัมน์ A = หมายเลข (ใช้เป็นคีย์)
 * A หมายเลข · B ประเภท · C แบบ · D S/N · E วันที่เข้าประจำการ · F ที่ตั้งหลัก · G หมายเหตุ
 * H ราคาที่จัดซื้อ (บาท) · I หมายเลขครุภัณฑ์ · J เลขที่สัญญา · K ปีที่ผลิต
 * ทุกการเปลี่ยนแปลงเก็บค่าเดิมไว้ในแท็บ "ประวัติแก้ไขทะเบียน" (ลบแล้วกู้คืนจากแท็บนี้ได้) */
const REG = 'ทะเบียนอากาศยาน', REG_N = 11, REG_LOG = 'ประวัติแก้ไขทะเบียน';
function regWrite(p, who) {
  const ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(REG); if (!sh) throw new Error('ไม่พบแท็บ ' + REG);
  let lg = ss.getSheetByName(REG_LOG);
  if (!lg) { lg = ss.insertSheet(REG_LOG); lg.getRange(1, 1, 1, 6).setValues([['เวลา', 'ผู้แก้ไข', 'การกระทำ', 'หมายเลข', 'ค่าเดิม', 'ค่าใหม่']]).setFontWeight('bold'); lg.setFrozenRows(1); }
  if (sh.getMaxColumns() < REG_N) sh.insertColumnsAfter(sh.getMaxColumns(), REG_N - sh.getMaxColumns());
  const n = Math.max(0, sh.getLastRow() - 1);
  const ids = n ? sh.getRange(2, 1, n, 1).getDisplayValues().map(r => String(r[0]).trim()) : [];
  const key = String(p.id || '').trim();
  const row = (p.row || []).slice(0, REG_N).map(v => v == null ? '' : String(v).trim()); while (row.length < REG_N) row.push('');
  const log = (act, oldV, newV) => lg.appendRow([now_(), who, act, key || row[0], oldV ? JSON.stringify(oldV) : '', newV ? JSON.stringify(newV) : '']);
  if (p.action === 'regAdd') {
    if (!/^\d{3,6}$/.test(row[0])) throw new Error('หมายเลขอากาศยานต้องเป็นตัวเลข');
    if (ids.includes(row[0])) throw new Error('มีหมายเลข ' + row[0] + ' ในทะเบียนแล้ว');
    const r = sh.getLastRow() + 1; const rg = sh.getRange(r, 1, 1, REG_N); rg.setNumberFormat('@'); rg.setValues([row]);
    log('เพิ่ม', null, row); return { ok: true, row: r };
  }
  const i = ids.indexOf(key); if (i < 0) throw new Error('ไม่พบหมายเลข ' + key + ' ในทะเบียน');
  const r = i + 2, old = sh.getRange(r, 1, 1, REG_N).getDisplayValues()[0];
  if (p.action === 'regEdit') {
    if (!/^\d{3,6}$/.test(row[0])) throw new Error('หมายเลขอากาศยานต้องเป็นตัวเลข');
    if (row[0] !== key && ids.includes(row[0])) throw new Error('มีหมายเลข ' + row[0] + ' ในทะเบียนแล้ว');
    const rg = sh.getRange(r, 1, 1, REG_N); rg.setNumberFormat('@'); rg.setValues([row]);
    log('แก้ไข', old, row); return { ok: true };
  }
  sh.deleteRow(r); log('ลบ', old, null); return { ok: true };
}

/* ===== ทะเบียนเครื่องยนต์ / ใบพัด: เพิ่ม / แก้ไข / ลบ จากเว็บ =====
 * แท็บ "เครื่องยนต์" (A..N) และ "ใบพัด" (A..I) คอลัมน์ D = S/N (ใช้เป็นคีย์ เทียบแบบไม่สนช่องว่าง/ขีด)
 * เว็บส่ง cells = { เลขคอลัมน์ (0=A): ค่า } เฉพาะช่องที่ฟอร์มแก้ ช่องอื่น (อากาศยาน ตำแหน่ง TSN TSO ฯลฯ) ไม่แตะ
 * ทุกการเปลี่ยนแปลงเก็บค่าเดิมไว้ในแท็บ "ประวัติแก้ไขทะเบียน" */
function compWrite(p, who) {
  const kind = p.kind === 'prop' ? 'prop' : 'eng', name = kind === 'eng' ? 'เครื่องยนต์' : 'ใบพัด', N = kind === 'eng' ? 14 : 9;
  const ss = SpreadsheetApp.getActive(), sh = ss.getSheetByName(name); if (!sh) throw new Error('ไม่พบแท็บ ' + name);
  let lg = ss.getSheetByName(REG_LOG);
  if (!lg) { lg = ss.insertSheet(REG_LOG); lg.getRange(1, 1, 1, 6).setValues([['เวลา', 'ผู้แก้ไข', 'การกระทำ', 'หมายเลข', 'ค่าเดิม', 'ค่าใหม่']]).setFontWeight('bold'); lg.setFrozenRows(1); }
  if (sh.getMaxColumns() < N) sh.insertColumnsAfter(sh.getMaxColumns(), N - sh.getMaxColumns());
  const key = v => String(v || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const top = sh.getRange(1, 4, Math.min(5, Math.max(1, sh.getLastRow())), 1).getDisplayValues().map(r => r[0].trim());
  const head = Math.max(1, top.indexOf('S/N') + 1);                  // แถวหัวตาราง (ปกติแถว 1)
  const n = Math.max(0, sh.getLastRow() - head);
  const sns = n ? sh.getRange(head + 1, 4, n, 1).getDisplayValues().map(r => key(r[0])) : [];
  const cells = p.cells || {}; const id = String(p.id || '').trim();
  const sn = String(cells[3] == null ? id : cells[3]).trim();
  const log = (act, oldV, newV) => lg.appendRow([now_(), who, act + name, sn || id, oldV ? JSON.stringify(oldV) : '', newV ? JSON.stringify(newV) : '']);
  const put = (r, base) => { const row = base.slice(0, N); while (row.length < N) row.push('');
    Object.keys(cells).forEach(c => { const i = +c; if (i >= 2 && i < N) row[i] = cells[c] == null ? '' : String(cells[c]).trim(); });
    const rg = sh.getRange(r, 1, 1, N); rg.setNumberFormat('@'); rg.setValues([row]); return row; };
  const i = sns.indexOf(key(id));
  if (p.action === 'compAdd' || (p.action === 'compEdit' && i < 0)) {      // แก้ชิ้นที่ยังมีแค่ในไฟล์รายงานเดิม = เพิ่มเข้าทะเบียนใหม่
    if (!key(sn)) throw new Error('กรุณาระบุ S/N');
    if (sns.includes(key(sn))) throw new Error('มี S/N ' + sn + ' ในแท็บ ' + name + ' แล้ว');
    const row = put(sh.getLastRow() + 1, []); log('เพิ่ม', null, row); return { ok: true };
  }
  if (i < 0) throw new Error('S/N ' + id + ' ไม่อยู่ในแท็บ ' + name + ' ของไฟล์ข้อมูลหลัก (มีเฉพาะในไฟล์รายงานประจำวันเดิม จึงลบจากที่นี่ไม่ได้)');
  const r = head + 1 + i, old = sh.getRange(r, 1, 1, N).getDisplayValues()[0];
  if (p.action === 'compEdit') {
    if (key(sn) !== key(id) && sns.includes(key(sn))) throw new Error('มี S/N ' + sn + ' ในแท็บ ' + name + ' แล้ว');
    const row = put(r, old); log('แก้ไข', old, row); return { ok: true };
  }
  sh.deleteRow(r); log('ลบ', old, null); return { ok: true };
}
