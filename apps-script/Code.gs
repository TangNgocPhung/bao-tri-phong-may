/**
 * Backend ghi lỗi máy tính — Google Apps Script gắn với Google Sheet.
 *
 * Cách cài:
 *  1. Mở Google Sheet → Tiện ích mở rộng → Apps Script, dán toàn bộ file này vào.
 *  2. Chạy hàm taoSheetMau() một lần (cấp quyền khi được hỏi) để tạo 2 trang tính.
 *  3. Điền tài khoản giáo viên vào trang "GiaoVien" (taiKhoan | matKhau | hoTen).
 *  4. Triển khai → Ứng dụng web: "Thực thi bằng: Tôi", "Ai có quyền truy cập: Bất kỳ ai".
 *  5. Dán URL /exec vào data/cau-hinh.js (biến API_URL).
 *
 * Mỗi lần sửa code phải Triển khai → Quản lý bản triển khai → Phiên bản mới.
 *
 * Đợt chấm trắc nghiệm đã lưu nằm trên Supabase: làm theo supabase/HUONG-DAN.md (tạo bảng, thêm
 * SUPABASE_URL và SUPABASE_SERVICE_KEY trong Script properties, chạy kiemTraSupabase để thử).
 *
 * Mật khẩu trong sheet có thể để chữ thường, hoặc dạng "sha256:<mã băm>" (tạo bằng hàm bamMatKhau).
 * Nên chỉ chia sẻ Sheet cho người quản lý vì trang "GiaoVien" chứa mật khẩu.
 */

var SHEET_GV = "GiaoVien";
var SHEET_LOI = "LoiMay";
var TT_CHUA = "Chưa xử lý";
var TT_XONG = "Đã xong";
var TOKEN_TTL = 6 * 60 * 60; // giây (mã phiên cũ trong CacheService, chỉ còn để tương thích)
var PHIEN_NGAY = 90; // đăng nhập giữ tối đa 90 ngày, hoặc đến khi giáo viên bấm Đăng xuất

// Số máy tối đa của từng phòng — phải khớp data/phong-may.js
var PHONG = { PM1: 48, PM2: 50, PM3: 50, PM4: 60, PM5: 48 };

// Giáo viên được chọn ở ô "Giáo viên ghi nhận" — phải khớp ghi-loi-may.html
var GIAO_VIEN = [
  "Bùi Thị Thanh Nhàn",
  "Đỗ Như Hảo",
  "Nguyễn Thị Kim Ngân",
  "Võ Thị Châu Tiền",
  "Cao Hoàng Thiên Ý",
  "Nguyễn Thị Kim Phụng",
  "Tăng Ngọc Phụng",
  "Nguyễn Thanh Hiền"
];

function taoSheetMau() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var gv = ss.getSheetByName(SHEET_GV) || ss.insertSheet(SHEET_GV);
  if (gv.getLastRow() === 0) {
    gv.appendRow(["taiKhoan", "matKhau", "hoTen", "vaiTro"]);
    gv.appendRow(["gv01", "doi-mat-khau", "Nguyễn Văn A", "admin"]);
  }
  var loi = ss.getSheetByName(SHEET_LOI) || ss.insertSheet(SHEET_LOI);
  if (loi.getLastRow() === 0) {
    loi.appendRow(["thoiGianGhi", "phong", "may", "loi", "ngay", "giaoVien", "taiKhoan", "id", "trangThai", "nguoiXuLy", "hinhAnh"]);
    loi.getRange("E:E").setNumberFormat("@"); // giữ ngày dạng yyyy-mm-dd
  }
  chuanHoaSheet_(loi);
}

// Chạy một lần sau khi cập nhật để tạo cột ảnh và sửa tên cũ.
function capNhatAnhMayHu() {
  taoSheetMau();
  thuMucAnh_();
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  [ [SHEET_GV, 3], [SHEET_LOI, 6] ].forEach(function (entry) {
    var sheet = ss.getSheetByName(entry[0]);
    if (sheet.getLastRow() < 2) return;
    sheet.getRange(2, entry[1], sheet.getLastRow() - 1, 1)
      .createTextFinder("Nguyễn Thị Kim Phung").matchEntireCell(true)
      .replaceAllWith("Nguyễn Thị Kim Phụng");
  });
}

function thuMucAnh_() {
  var props = PropertiesService.getScriptProperties();
  var id = props.getProperty("THU_MUC_ANH_MAY_HU");
  if (id) return DriveApp.getFolderById(id);
  var folder = DriveApp.createFolder("Ảnh máy tính bị hư - " + SpreadsheetApp.getActiveSpreadsheet().getName());
  props.setProperty("THU_MUC_ANH_MAY_HU", folder.getId());
  return folder;
}

function luuAnh_(image, phong, may) {
  if (!image) return null;
  if (image.mimeType !== "image/jpeg" || typeof image.data !== "string" ||
      !image.data || image.data.length > Math.ceil(4 * 1024 * 1024 / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(image.data)) {
    throw new Error("Ảnh phải ở định dạng JPEG, tối đa 4 MB.");
  }
  var bytes = Utilities.base64Decode(image.data);
  if (bytes.length > 4 * 1024 * 1024 || bytes.length < 3 ||
      (bytes[0] & 255) !== 255 || (bytes[1] & 255) !== 216 || (bytes[2] & 255) !== 255) {
    throw new Error("Dữ liệu ảnh không hợp lệ.");
  }
  var name = phong + "-may-" + may + "-" + Utilities.getUuid() + ".jpg";
  return thuMucAnh_().createFile(Utilities.newBlob(bytes, "image/jpeg", name));
}

// Dùng trong trình soạn thảo: bamMatKhau("abc123") rồi xem nhật ký để lấy chuỗi dán vào sheet.
function bamMatKhau(matKhau) {
  Logger.log(bam_(matKhau));
}

function doPost(e) {
  var out;
  try {
    var req = JSON.parse(e.postData.contents);
    switch (req.action) {
      case "login": out = dangNhap_(req); break;
      case "me": out = kiemTraPhien_(req); break;
      case "logout": CacheService.getScriptCache().remove("t_" + req.token); out = { ok: true }; break;
      case "submit": out = ghiLoi_(req); break;
      case "list": out = layDanhSach_(req); break;
      case "resolve": out = doiTrangThai_(req); break;
      case "delete": out = xoaLoi_(req); break;
      case "ws_load": out = taiPhienCham_(req); break;
      case "ws_save": out = luuPhienCham_(req); break;
      case "ws_image_put": out = luuAnhCham_(req); break;
      case "ws_image_get": out = docAnhCham_(req); break;
      case "ws_dot_list": out = dsDot_(req); break;
      case "ws_dot_save": out = luuDot_(req); break;
      case "ws_dot_load": out = taiDot_(req); break;
      case "ws_dot_image": out = luuAnhDot_(req); break;
      case "ws_dot_image_get": out = docAnhDot_(req); break;
      case "ws_dot_rename": out = doiTenDot_(req); break;
      case "ws_dot_delete": out = xoaDot_(req); break;
      case "ws_pub_img": out = luuAnhCongBo_(req); break;
      case "ws_publish": out = congBoDiem_(req); break;
      case "ws_unpublish": out = goCongBo_(req); break;
      case "ws_published": out = dsCongBo_(req); break;
      case "tra_cuu": out = traCuuDiem_(req); break;
      case "tra_cuu_anh": out = docAnhCongBo_(req); break;
      default: out = { ok: false, error: "Yêu cầu không hợp lệ." };
    }
  } catch (err) {
    out = { ok: false, error: "Lỗi máy chủ: " + err.message };
  }
  return ContentService.createTextOutput(JSON.stringify(out))
    .setMimeType(ContentService.MimeType.JSON);
}

function kiemTraPhien_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  return { ok: true, hoTen: user.hoTen };
}

function doGet() {
  return ContentService.createTextOutput("API ghi lỗi máy đang chạy.");
}

function bam_(text) {
  var bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
  return "sha256:" + bytes.map(function (b) {
    return ("0" + (b & 0xff).toString(16)).slice(-2);
  }).join("");
}

function dangNhap_(req) {
  var taiKhoan = String(req.taiKhoan || "").trim().toLowerCase();
  var matKhau = String(req.matKhau || "");
  var rows = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_GV).getDataRange().getValues();
  for (var i = 1; i < rows.length; i += 1) {
    var tk = String(rows[i][0]).trim().toLowerCase();
    var saved = String(rows[i][1]);
    var khop = saved.indexOf("sha256:") === 0 ? saved === bam_(matKhau) : saved === matKhau;
    if (tk && tk === taiKhoan && khop) {
      var user = {
        taiKhoan: tk,
        hoTen: String(rows[i][2] || tk).replace(/^Nguyễn Thị Kim Phung$/, "Nguyễn Thị Kim Phụng"),
        admin: String(rows[i][3] || "").trim().toLowerCase() === "admin"
      };
      return { ok: true, token: taoToken_(user), hoTen: user.hoTen };
    }
  }
  Utilities.sleep(800); // làm chậm việc dò mật khẩu
  return { ok: false, error: "Sai tài khoản hoặc mật khẩu." };
}

// Mã phiên tự chứa, có ký HMAC: không phụ thuộc CacheService (tối đa 6 giờ) nên đăng nhập giữ được nhiều ngày.
var khoaKyCache_ = null;
function khoaKy_() {
  if (khoaKyCache_) return khoaKyCache_;
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty("TOKEN_SECRET");
  if (!key) {
    key = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty("TOKEN_SECRET", key);
  }
  khoaKyCache_ = key;
  return key;
}

function kyToken_(body) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, khoaKy_()));
}

function phienBan_() {
  return PropertiesService.getScriptProperties().getProperty("TOKEN_VERSION") || "1";
}

function taoToken_(user) {
  var body = Utilities.base64EncodeWebSafe(JSON.stringify({ u: user, e: Date.now() + PHIEN_NGAY * 86400000, v: phienBan_() }), Utilities.Charset.UTF_8);
  return "s." + body + "." + kyToken_(body);
}

function docToken_(token) {
  var parts = String(token || "").split(".");
  if (parts.length !== 3 || parts[0] !== "s") return null;
  if (kyToken_(parts[1]) !== parts[2]) return null;
  var data;
  try { data = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[1])).getDataAsString("UTF-8")); } catch (err) { return null; }
  if (!data || !data.u || !(data.e > Date.now()) || String(data.v) !== phienBan_()) return null;
  return data.u;
}

// Chạy trong trình soạn thảo để buộc mọi giáo viên đăng nhập lại (ví dụ khi mất máy hoặc đổi người quản lý).
function dangXuatTatCa() {
  PropertiesService.getScriptProperties().setProperty("TOKEN_VERSION", String(Number(phienBan_()) + 1));
}

function nguoiDung_(token) {
  var user = docToken_(token);
  if (user) return user;
  var raw = token && CacheService.getScriptCache().get("t_" + token);
  return raw ? JSON.parse(raw) : null;
}

// Chặn ô bắt đầu bằng = + - @ bị Google Sheet hiểu thành công thức.
function antoan_(text) {
  text = String(text);
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function ghiLoi_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };

  var phong = String(req.phong || "");
  var may = parseInt(req.may, 10);
  var loi = String(req.loi || "").trim();
  var ngay = String(req.ngay || "");

  if (!PHONG.hasOwnProperty(phong)) return { ok: false, error: "Phòng máy không hợp lệ." };
  if (!(may >= 1 && may <= PHONG[phong])) return { ok: false, error: "Số máy không hợp lệ cho phòng này." };
  if (!loi || loi.length > 500) return { ok: false, error: "Hãy nhập lỗi (tối đa 500 ký tự)." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(ngay)) return { ok: false, error: "Ngày không hợp lệ." };
  var giaoVien = String(req.giaoVien || "");
  if (GIAO_VIEN.indexOf(giaoVien) < 0) return { ok: false, error: "Hãy chọn giáo viên ghi nhận." };

  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_LOI);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  var files = [];
  try {
    var images = req.hinhAnhs === undefined ? (req.hinhAnh ? [req.hinhAnh] : []) : req.hinhAnhs;
    if (!Array.isArray(images) || images.length > 3 || images.some(function (image) { return !image; })) {
      throw new Error("Chỉ gửi tối đa 3 ảnh cho mỗi lỗi máy.");
    }
    chuanHoaSheet_(sheet);
    images.forEach(function (image) { files.push(luuAnh_(image, phong, may)); });
    var urls = files.map(function (file) { return file.getUrl(); });
    var savedImages = urls.length > 1 ? JSON.stringify(urls) : (urls[0] || "");
    sheet.appendRow([new Date(), phong, may, antoan_(loi), ngay, giaoVien, user.taiKhoan, Utilities.getUuid(), TT_CHUA, "", savedImages]);
  } catch (err) {
    files.forEach(function (file) { try { file.setTrashed(true); } catch (cleanupError) { /* giữ lỗi gốc */ } });
    throw err;
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

// Đảm bảo có tiêu đề cột id/trangThai và mọi dòng cũ đều có id, trạng thái.
function chuanHoaSheet_(sheet) {
  var last = sheet.getLastRow();
  if (last < 1) return;
  sheet.getRange("H1:K1").setValues([["id", "trangThai", "nguoiXuLy", "hinhAnh"]]);
  if (last < 2) return;
  var range = sheet.getRange(2, 8, last - 1, 2);
  var values = range.getValues();
  var changed = false;
  values.forEach(function (row) {
    if (!row[0]) { row[0] = Utilities.getUuid(); changed = true; }
    if (!row[1]) { row[1] = TT_CHUA; changed = true; }
  });
  if (changed) range.setValues(values);
}

function timDong_(sheet, id) {
  if (!id) return null;
  var cell = sheet.getRange("H:H").createTextFinder(String(id)).matchEntireCell(true).findNext();
  return cell && cell.getRow() > 1 ? cell.getRow() : null;
}

function docAnh_(value) {
  var text = String(value || "");
  if (!text) return [];
  try {
    var urls = JSON.parse(text);
    if (Array.isArray(urls)) return urls.filter(function (url) { return typeof url === "string"; });
  } catch (err) { /* đường dẫn một ảnh từ dữ liệu cũ */ }
  return [text];
}

function layDanhSach_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_LOI);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try { chuanHoaSheet_(sheet); } finally { lock.releaseLock(); }
  var rows = sheet.getDataRange().getValues();
  var items = [];
  for (var i = rows.length - 1; i >= 1 && items.length < 500; i -= 1) {
    var ngay = rows[i][4];
    // Sheet có thể tự đổi "2026-10-11" thành ngày thật; chuẩn hóa lại về yyyy-MM-dd.
    if (ngay instanceof Date) ngay = Utilities.formatDate(ngay, Session.getScriptTimeZone(), "yyyy-MM-dd");
    items.push({
      id: rows[i][7],
      phong: rows[i][1],
      may: rows[i][2],
      loi: rows[i][3],
      ngay: String(ngay),
      giaoVien: rows[i][5],
      hinhAnh: docAnh_(rows[i][10])[0] || "",
      hinhAnhs: docAnh_(rows[i][10]),
      xong: rows[i][8] === TT_XONG,
      nguoiXong: rows[i][8] === TT_XONG ? String(rows[i][9] || "") : "",
      coQuyenXoa: user.admin || rows[i][6] === user.taiKhoan
    });
  }
  return { ok: true, items: items, supportsImages: true, maxImages: 3 };
}

function doiTrangThai_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_LOI);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var row = timDong_(sheet, req.id);
    if (!row) return { ok: false, error: "Không tìm thấy dòng lỗi này (có thể đã bị xóa)." };
    sheet.getRange(row, 9, 1, 2).setValues([req.xong ? [TT_XONG, user.hoTen] : [TT_CHUA, ""]]);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

function xoaLoi_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  var sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(SHEET_LOI);
  var lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    var row = timDong_(sheet, req.id);
    if (!row) return { ok: false, error: "Không tìm thấy dòng lỗi này (có thể đã bị xóa)." };
    if (!user.admin && sheet.getRange(row, 7).getValue() !== user.taiKhoan) {
      return { ok: false, error: "Bạn chỉ được xóa lỗi do chính tài khoản của mình ghi." };
    }
    sheet.deleteRow(row);
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

// ===== Lưu phiên chấm trắc nghiệm theo từng tài khoản (Google Drive) =====
// Mỗi giáo viên có một thư mục riêng: ws.json (đáp án, danh sách lớp, kết quả) và ảnh bài làm *.jpg.

function thuMucGocCham_() {
  var props = PropertiesService.getScriptProperties();
  var rootId = props.getProperty("THU_MUC_CHAM_BAI");
  var root;
  try { root = rootId ? DriveApp.getFolderById(rootId) : null; } catch (err) { root = null; }
  if (!root) {
    root = DriveApp.createFolder("Dữ liệu chấm trắc nghiệm - " + SpreadsheetApp.getActiveSpreadsheet().getName());
    props.setProperty("THU_MUC_CHAM_BAI", root.getId());
  }
  return root;
}

function thuMucCham_(user) {
  var root = thuMucGocCham_();
  var it = root.getFoldersByName(user.taiKhoan);
  return it.hasNext() ? it.next() : root.createFolder(user.taiKhoan);
}

function idAnhHopLe_(id) {
  return typeof id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(id);
}

function timFile_(folder, name) {
  var it = folder.getFilesByName(name);
  return it.hasNext() ? it.next() : null;
}

function taiPhienCham_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  var file = timFile_(thuMucCham_(user), "ws.json");
  return { ok: true, data: file ? file.getBlob().getDataAsString("UTF-8") : null };
}

function luuPhienCham_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  if (typeof req.data !== "string" || req.data.length > 20 * 1024 * 1024) return { ok: false, error: "Dữ liệu phiên chấm không hợp lệ." };
  var data = JSON.parse(req.data);
  var keep = {};
  (data.imageIds || []).forEach(function (id) { if (idAnhHopLe_(id)) keep[id + ".jpg"] = true; });
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var folder = thuMucCham_(user);
    var file = timFile_(folder, "ws.json");
    if (file) file.setContent(req.data); else folder.createFile("ws.json", req.data, "application/json");
    // Xóa ảnh không còn thuộc phiên (bài đã bị xóa).
    var files = folder.getFiles();
    while (files.hasNext()) {
      var f = files.next();
      var name = f.getName();
      if (/\.jpg$/.test(name) && !keep[name]) f.setTrashed(true);
    }
  } finally {
    lock.releaseLock();
  }
  return { ok: true };
}

function luuAnhCham_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  if (!idAnhHopLe_(req.id)) return { ok: false, error: "Mã ảnh không hợp lệ." };
  if (typeof req.data !== "string" || !req.data || req.data.length > Math.ceil(6 * 1024 * 1024 / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(req.data)) {
    return { ok: false, error: "Ảnh bài làm không hợp lệ hoặc quá lớn." };
  }
  var bytes = Utilities.base64Decode(req.data);
  if (bytes.length < 3 || (bytes[0] & 255) !== 255 || (bytes[1] & 255) !== 216 || (bytes[2] & 255) !== 255) {
    return { ok: false, error: "Ảnh phải là JPEG." };
  }
  var folder = thuMucCham_(user);
  var name = req.id + ".jpg";
  var old = timFile_(folder, name);
  if (old) old.setTrashed(true);
  folder.createFile(Utilities.newBlob(bytes, "image/jpeg", name));
  return { ok: true };
}

function docAnhCham_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  if (!idAnhHopLe_(req.id)) return { ok: false, error: "Mã ảnh không hợp lệ." };
  var file = timFile_(thuMucCham_(user), req.id + ".jpg");
  if (!file) return { ok: false, error: "Không tìm thấy ảnh." };
  return { ok: true, data: Utilities.base64Encode(file.getBlob().getBytes()) };
}

// ===== Đợt chấm đã lưu (Supabase) =====
// DÙNG CHUNG cho mọi giáo viên đã đăng nhập. Dữ liệu nằm trên Supabase (cài đặt: supabase/HUONG-DAN.md):
//  - bảng dot_cham: mỗi dòng một đợt (thông tin tóm tắt + record = toàn bộ dữ liệu đợt dạng JSON);
//  - kho ảnh dot-cham: ảnh bài làm <mã đợt>/<khóa ảnh>.jpg. Khóa ảnh là <mã bài> hoặc <mã bài>_<phiên bản> (khi ảnh bị xoay).
// Trình duyệt chỉ nói chuyện với Apps Script; khóa bí mật Supabase nằm trong Script properties
// (SUPABASE_URL, SUPABASE_SERVICE_KEY), không bao giờ gửi ra trình duyệt.
// Ai cũng xem, mở và lưu tiếp được; đợt ghi nhớ người lưu đầu tiên (user/owner), chỉ người đó hoặc
// quản trị viên mới được đổi tên hoặc xóa. ws_save chỉ dọn ảnh nằm trong thư mục riêng của từng giáo viên.

var BANG_DOT = "dot_cham";
var KHO_ANH_DOT = "dot-cham";
var COT_TOM_TAT = "id,title,class_name,elective_class,time_ms,paper_count,reviewed,bytes,owner,owner_name,editor_name";
var SO_ANH_CHEP_MOI_LAN = 20; // chép nhiều đợt nhỏ để mỗi yêu cầu không chạy quá lâu
var HET_PHIEN = "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.";
var CHUA_CAU_HINH = "Chưa cấu hình Supabase cho Apps Script (thêm SUPABASE_URL và SUPABASE_SERVICE_KEY trong Script properties, xem supabase/HUONG-DAN.md).";

function cauHinhSupabase_() {
  var props = PropertiesService.getScriptProperties();
  var url = String(props.getProperty("SUPABASE_URL") || "").trim().replace(/\/+$/, "");
  var key = String(props.getProperty("SUPABASE_SERVICE_KEY") || "").trim();
  if (!/^https:\/\/[^\/\s]+$/.test(url) || !key) throw new Error(CHUA_CAU_HINH);
  return { url: url, key: key };
}

// Gọi API Supabase (REST hoặc Storage). opts: json | bytes+type, headers, allow (mã lỗi được chấp nhận).
function guiSupabase_(method, duongDan, opts) {
  opts = opts || {};
  var cfg = cauHinhSupabase_();
  var headers = { apikey: cfg.key };
  // Khóa kiểu cũ (service_role) là JWT nên gửi thêm Authorization; khóa secret mới chỉ cần apikey.
  if (/^eyJ/.test(cfg.key)) headers.Authorization = "Bearer " + cfg.key;
  Object.keys(opts.headers || {}).forEach(function (name) { headers[name] = opts.headers[name]; });
  var options = { method: method, headers: headers, muteHttpExceptions: true };
  if (opts.json !== undefined) {
    options.contentType = "application/json";
    options.payload = JSON.stringify(opts.json);
  } else if (opts.bytes) {
    options.contentType = opts.type;
    options.payload = opts.bytes;
  }
  var res = UrlFetchApp.fetch(cfg.url + duongDan, options);
  var code = res.getResponseCode();
  if (code >= 200 && code < 300) return res;
  if ((opts.allow || []).indexOf(code) >= 0) return res;
  throw new Error("Supabase trả lỗi " + code + ": " + String(res.getContentText()).slice(0, 200));
}

function tomTatDot_(rec) {
  return {
    id: rec.id, title: String(rec.title || "Đợt chấm").slice(0, 200),
    className: String(rec.className || "").slice(0, 100), electiveClass: String(rec.electiveClass || "").slice(0, 100),
    time: Number(rec.time) || 0, count: rec.papers.length,
    reviewed: Number(rec.reviewed) || 0, bytes: Number(rec.bytes) || 0,
    user: String(rec.user || ""), owner: String(rec.owner || "").slice(0, 100), editor: String(rec.editor || "").slice(0, 100)
  };
}

function tuHangDot_(row) {
  return {
    id: row.id, title: row.title, className: row.class_name, electiveClass: row.elective_class,
    time: Number(row.time_ms), count: Number(row.paper_count), reviewed: Number(row.reviewed), bytes: Number(row.bytes),
    user: row.owner, owner: row.owner_name, editor: row.editor_name
  };
}

// Người lưu đợt đầu tiên và quản trị viên được sửa tên / xóa; đợt chưa ghi người lưu thì ai cũng sửa được.
function duocSuaDot_(user, entry) {
  return !!user.admin || !entry || !entry.user || entry.user === user.taiKhoan;
}

function tenNguoiDung_(user) {
  return String(user.hoTen || user.taiKhoan);
}

function khongDuocSua_(entry, viec) {
  return { ok: false, error: "Đợt chấm này do " + (entry.owner || entry.user) + " lưu, chỉ người đó hoặc quản trị viên được " + viec + "." };
}

// Tóm tắt mọi đợt: { mã: tóm tắt }.
function docDsDot_() {
  var res = guiSupabase_("get", "/rest/v1/" + BANG_DOT + "?select=" + COT_TOM_TAT + "&order=time_ms.desc&limit=1000");
  var sessions = {};
  JSON.parse(res.getContentText()).forEach(function (row) { sessions[row.id] = tuHangDot_(row); });
  return sessions;
}

// Một đợt: tóm tắt, kèm record (chuỗi JSON) khi lay = true. Không có thì trả null.
function docMotDot_(sid, lay) {
  var res = guiSupabase_("get", "/rest/v1/" + BANG_DOT + "?id=eq." + encodeURIComponent(sid) +
    "&select=" + COT_TOM_TAT + (lay ? ",record" : ""));
  var row = JSON.parse(res.getContentText())[0];
  if (!row) return null;
  var entry = tuHangDot_(row);
  if (lay) entry.record = row.record;
  return entry;
}

function ghiDot_(rec) {
  var tom = tomTatDot_(rec);
  guiSupabase_("post", "/rest/v1/" + BANG_DOT + "?on_conflict=id", {
    json: [{
      id: rec.id, title: tom.title, class_name: tom.className, elective_class: tom.electiveClass,
      time_ms: tom.time, paper_count: tom.count, reviewed: tom.reviewed, bytes: tom.bytes,
      owner: tom.user, owner_name: tom.owner, editor_name: tom.editor, record: JSON.stringify(rec)
    }],
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" }
  });
}

function duongAnhDot_(sid, ten) {
  return encodeURIComponent(sid) + "/" + encodeURIComponent(ten);
}

// Tên các ảnh (<khóa>.jpg) của một đợt.
function tenAnhDot_(sid) {
  var res = guiSupabase_("post", "/storage/v1/object/list/" + KHO_ANH_DOT, { json: { prefix: sid, limit: 1000, offset: 0 } });
  var names = {};
  JSON.parse(res.getContentText()).forEach(function (item) { if (item && item.name) names[item.name] = true; });
  return names;
}

function docAnhSupabase_(sid, ten) {
  var res = guiSupabase_("get", "/storage/v1/object/" + KHO_ANH_DOT + "/" + duongAnhDot_(sid, ten), { allow: [400, 404] });
  return res.getResponseCode() === 200 ? res.getContent() : null;
}

function ghiAnhSupabase_(sid, ten, bytes) {
  guiSupabase_("post", "/storage/v1/object/" + KHO_ANH_DOT + "/" + duongAnhDot_(sid, ten),
    { bytes: bytes, type: "image/jpeg", headers: { "x-upsert": "true" } });
}

// Chép ảnh giữa hai đợt ngay trên Supabase; false nếu ảnh nguồn không còn.
function chepAnhSupabase_(tuSid, denSid, ten) {
  var res = guiSupabase_("post", "/storage/v1/object/copy", {
    json: { bucketId: KHO_ANH_DOT, sourceKey: tuSid + "/" + ten, destinationKey: denSid + "/" + ten },
    allow: [400, 404]
  });
  return res.getResponseCode() === 200;
}

function xoaAnhSupabase_(sid, tenAnhs) {
  if (!tenAnhs.length) return;
  guiSupabase_("delete", "/storage/v1/object/" + KHO_ANH_DOT, {
    json: { prefixes: tenAnhs.map(function (ten) { return sid + "/" + ten; }) }
  });
}

// Kiểm tra kết nối: chạy trong trình soạn thảo Apps Script rồi xem Execution log.
function kiemTraSupabase() {
  var sessions = docDsDot_();
  Logger.log("Bảng " + BANG_DOT + ": OK, đang có " + Object.keys(sessions).length + " đợt chấm.");
  tenAnhDot_("kiem-tra");
  Logger.log("Kho ảnh " + KHO_ANH_DOT + ": OK.");
}

function khoaDanhSach_(run) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return run(); } finally { lock.releaseLock(); }
}

function khoaAnhBai_(paper) {
  return paper.imageRev ? paper.id + "_" + paper.imageRev : paper.id;
}

function dsDot_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: HET_PHIEN, expired: true };
  var sessions = docDsDot_();
  return {
    ok: true,
    sessions: Object.keys(sessions).map(function (id) {
      var item = {};
      Object.keys(sessions[id]).forEach(function (key) { item[key] = sessions[id][key]; });
      item.canEdit = duocSuaDot_(user, sessions[id]);
      return item;
    })
  };
}

// Chỉ ghi đợt chấm khi đã đủ ảnh. Ảnh còn thiếu được chép từ đợt khác (req.from)
// hoặc từ phiên đang mở (req.ws); ảnh không chép được thì trả về trong "missing" để trình duyệt tải lên.
function luuDot_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: HET_PHIEN, expired: true };
  var invalid = { ok: false, error: "Dữ liệu đợt chấm không hợp lệ." };
  if (typeof req.record !== "string" || req.record.length > 20 * 1024 * 1024) return invalid;
  var rec = JSON.parse(req.record);
  if (!rec || !idAnhHopLe_(rec.id) || !(Number(rec.time) > 0) || !Array.isArray(rec.papers) ||
      !rec.papers.length || rec.papers.length > 200 ||
      !rec.papers.every(function (p) { return p && idAnhHopLe_(p.id) && idAnhHopLe_(khoaAnhBai_(p)); })) return invalid;

  var old = docMotDot_(rec.id, false);
  if (old && old.time > rec.time) return { ok: true, done: false, stale: true };

  var have = tenAnhDot_(rec.id);
  var teacher = null, sources = null, missing = [], remaining = 0, copied = 0;
  var fromWorkspace = {};
  (Array.isArray(req.ws) ? req.ws : []).forEach(function (id) { fromWorkspace[id] = true; });
  rec.papers.forEach(function (paper) {
    var key = khoaAnhBai_(paper), name = key + ".jpg";
    if (have[name]) return;
    if (copied >= SO_ANH_CHEP_MOI_LAN) { remaining += 1; return; } // để lần gọi sau
    if (!sources) {
      sources = (Array.isArray(req.from) ? req.from : []).filter(idAnhHopLe_).slice(0, 20)
        .map(function (id) { return { id: id, names: tenAnhDot_(id) }; });
    }
    var done = false;
    for (var i = 0; i < sources.length && !done; i += 1) {
      if (sources[i].names[name]) done = chepAnhSupabase_(sources[i].id, rec.id, name);
    }
    if (!done && fromWorkspace[paper.id]) {
      teacher = teacher || thuMucCham_(user);
      var file = timFile_(teacher, paper.id + ".jpg");
      if (file) { ghiAnhSupabase_(rec.id, name, file.getBlob().getBytes()); done = true; }
    }
    if (!done) { missing.push(key); return; }
    have[name] = true;
    copied += 1;
  });
  if (missing.length || remaining) return { ok: true, done: false, missing: missing, remaining: remaining };

  return khoaDanhSach_(function () {
    var current = docMotDot_(rec.id, false);
    if (current && current.time > rec.time) return { ok: true, done: false, stale: true };
    // Người lưu đầu tiên vẫn là chủ đợt; người lưu sau chỉ được ghi là người sửa gần nhất.
    rec.user = (current && current.user) || user.taiKhoan;
    rec.owner = (current && current.owner) || tenNguoiDung_(user);
    rec.editor = tenNguoiDung_(user);
    ghiDot_(rec);
    var keep = {};
    rec.papers.forEach(function (paper) { keep[khoaAnhBai_(paper) + ".jpg"] = true; });
    xoaAnhSupabase_(rec.id, Object.keys(have).filter(function (name) { return /\.jpg$/.test(name) && !keep[name]; }));
    return { ok: true, done: true };
  });
}

function taiDot_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: HET_PHIEN, expired: true };
  if (!idAnhHopLe_(req.sid)) return { ok: false, error: "Mã đợt chấm không hợp lệ." };
  var entry = docMotDot_(req.sid, true);
  if (!entry) return { ok: false, error: "Không tìm thấy đợt chấm (có thể đã bị xóa)." };
  var out = { ok: true, record: entry.record };
  // Kèm link tải ảnh ký tạm thời (một lượt gọi cho cả đợt) để trình duyệt tải thẳng từ Supabase,
  // khỏi phải gọi Apps Script cho từng ảnh. Không ký được thì trình duyệt tải qua ws_dot_image_get như cũ.
  try { out.urls = kyLinkAnhDot_(req.sid, JSON.parse(entry.record).papers || []); } catch (err) {}
  return out;
}

var HAN_LINK_ANH_DOT = 15 * 60; // giây

// { khóa ảnh: link tải ký sẵn } cho các ảnh của một đợt.
function kyLinkAnhDot_(sid, papers) {
  var keys = papers.map(khoaAnhBai_).filter(idAnhHopLe_);
  if (!keys.length) return {};
  var res = guiSupabase_("post", "/storage/v1/object/sign/" + KHO_ANH_DOT, {
    json: { expiresIn: HAN_LINK_ANH_DOT, paths: keys.map(function (key) { return sid + "/" + key + ".jpg"; }) }
  });
  var base = cauHinhSupabase_().url + "/storage/v1", urls = {};
  JSON.parse(res.getContentText()).forEach(function (item, i) {
    var link = item && !item.error && item.signedURL;
    if (!link) return;
    urls[keys[i]] = /^https:\/\//.test(link) ? link : base + (link.charAt(0) === "/" ? "" : "/") + link;
  });
  return urls;
}

function luuAnhDot_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: HET_PHIEN, expired: true };
  if (!idAnhHopLe_(req.sid) || !idAnhHopLe_(req.key)) return { ok: false, error: "Mã ảnh không hợp lệ." };
  if (typeof req.data !== "string" || !req.data || req.data.length > Math.ceil(6 * 1024 * 1024 / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(req.data)) {
    return { ok: false, error: "Ảnh bài làm không hợp lệ hoặc quá lớn." };
  }
  var bytes = Utilities.base64Decode(req.data);
  if (bytes.length < 3 || (bytes[0] & 255) !== 255 || (bytes[1] & 255) !== 216 || (bytes[2] & 255) !== 255) {
    return { ok: false, error: "Ảnh phải là JPEG." };
  }
  ghiAnhSupabase_(req.sid, req.key + ".jpg", bytes);
  return { ok: true };
}

function docAnhDot_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: HET_PHIEN, expired: true };
  if (!idAnhHopLe_(req.sid) || !idAnhHopLe_(req.key)) return { ok: false, error: "Mã ảnh không hợp lệ." };
  var bytes = docAnhSupabase_(req.sid, req.key + ".jpg");
  if (!bytes) return { ok: false, error: "Không tìm thấy ảnh." };
  return { ok: true, data: Utilities.base64Encode(bytes) };
}

function doiTenDot_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: HET_PHIEN, expired: true };
  var title = String(req.title || "").trim().slice(0, 200);
  if (!idAnhHopLe_(req.sid) || !title || !(Number(req.time) > 0)) return { ok: false, error: "Tên đợt chấm không hợp lệ." };
  return khoaDanhSach_(function () {
    var entry = docMotDot_(req.sid, true);
    if (!entry) return { ok: false, error: "Không tìm thấy đợt chấm (có thể đã bị xóa)." };
    if (!duocSuaDot_(user, entry)) return khongDuocSua_(entry, "đổi tên");
    var rec = JSON.parse(entry.record);
    rec.title = title;
    rec.time = Math.max(Number(req.time), Number(rec.time) + 1);
    ghiDot_(rec);
    return { ok: true, time: rec.time };
  });
}

// Xóa hẳn đợt chấm và ảnh khỏi Supabase (không có thùng rác).
function xoaDot_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: HET_PHIEN, expired: true };
  if (!idAnhHopLe_(req.sid)) return { ok: false, error: "Mã đợt chấm không hợp lệ." };
  return khoaDanhSach_(function () {
    var entry = docMotDot_(req.sid, false);
    if (!duocSuaDot_(user, entry)) return khongDuocSua_(entry, "xóa");
    // Xóa dòng trước: nếu dừng giữa chừng chỉ còn ảnh mồ côi chứ không có đợt chấm thiếu ảnh.
    guiSupabase_("delete", "/rest/v1/" + BANG_DOT + "?id=eq." + encodeURIComponent(req.sid));
    xoaAnhSupabase_(req.sid, Object.keys(tenAnhDot_(req.sid)));
    return { ok: true };
  });
}

// ===== Công bố điểm cho học sinh tự tra cứu (không cần đăng nhập, chỉ xem) =====
// Giáo viên bấm "Công bố" mới có dữ liệu; mỗi giáo viên một file congbo-<tài khoản>.json ở thư mục gốc.
// Lưu tên, lớp, SBD, mã đề, điểm, đáp án từng câu và ảnh bài làm đã chấm (pub-<mã>.jpg, mã ngẫu nhiên khó đoán).

function goc_() {
  return thuMucGocCham_(); // tự tạo thư mục gốc nếu chưa có
}

function tenCongBo_(user) {
  return "congbo-" + user.taiKhoan.replace(/[^a-z0-9_.-]/g, "_") + ".json";
}

function docCongBo_(file) {
  try { return file ? JSON.parse(file.getBlob().getDataAsString("UTF-8")) : { exams: {} }; }
  catch (err) { return { exams: {} }; }
}

function khoaDotCongBo_(exam) {
  return String(exam || "").normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
}

// Drive can contain several files with the same name. Keep the newest snapshot
// of each exam, rather than relying on the unspecified order of its iterator.
function gopBanCongBo_(files) {
  var latest = Object.create(null);
  files.forEach(function (file) {
    var data = docCongBo_(file), fileTime = file.getLastUpdated().getTime();
    Object.keys(data.exams || {}).forEach(function (exam) {
      var entry = data.exams[exam];
      if (!entry || !Array.isArray(entry.records)) return;
      var key = khoaDotCongBo_(exam), time = Date.parse(entry.at) || fileTime;
      var old = latest[key];
      if (!old || time > old.time || (time === old.time && fileTime > old.fileTime)) {
        latest[key] = { exam: exam, entry: entry, time: time, fileTime: fileTime };
      }
    });
  });
  var exams = Object.create(null);
  Object.keys(latest).forEach(function (key) {
    var item = latest[key];
    exams[item.exam] = Object.assign({}, item.entry, { at: new Date(item.time).toISOString() });
  });
  return { exams: exams };
}

function tepCongBo_(root, name) {
  var it = root.getFilesByName(name), files = [];
  while (it.hasNext()) files.push(it.next());
  return files;
}

function ghiCongBo_(user, mutate) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var root = goc_();
    var name = tenCongBo_(user);
    var files = tepCongBo_(root, name);
    var data = gopBanCongBo_(files);
    mutate(data);
    var text = JSON.stringify(data);
    if (!files.length) files.push(root.createFile(name, text, "application/json"));
    else files.forEach(function (file) { file.setContent(text); });
    // Read back every copy before reporting success. Unpublishing also updates
    // every copy, so an older duplicate cannot reappear in student lookup.
    files.forEach(function (file) {
      if (file.getBlob().getDataAsString("UTF-8") !== text) {
        throw new Error("Chưa xác minh được dữ liệu công bố đã lưu. Hãy công bố lại.");
      }
    });
  } finally {
    // Dữ liệu công bố có thể đã đổi (kể cả khi lỗi giữa chừng): bỏ bộ nhớ đệm tra cứu cũ.
    lamMoiBoNhoTraCuu_();
    lock.releaseLock();
  }
}

function idAnhCongBo_(id) {
  return typeof id === "string" && /^[a-z0-9]{16,40}$/.test(id);
}

function luuAnhCongBo_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  if (!idAnhCongBo_(req.id)) return { ok: false, error: "Mã ảnh không hợp lệ." };
  if (typeof req.data !== "string" || !req.data || req.data.length > Math.ceil(2 * 1024 * 1024 / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(req.data)) {
    return { ok: false, error: "Ảnh bài làm không hợp lệ hoặc quá lớn." };
  }
  var bytes = Utilities.base64Decode(req.data);
  if (bytes.length < 3 || (bytes[0] & 255) !== 255 || (bytes[1] & 255) !== 216 || (bytes[2] & 255) !== 255) {
    return { ok: false, error: "Ảnh phải là JPEG." };
  }
  var root = goc_();
  var name = "pub-" + req.id + ".jpg";
  var old = timFile_(root, name);
  if (old) old.setTrashed(true);
  root.createFile(Utilities.newBlob(bytes, "image/jpeg", name));
  return { ok: true };
}

function docAnhCongBo_(req) {
  if (!idAnhCongBo_(req.id)) return { ok: false, error: "Mã ảnh không hợp lệ." };
  var file = timFile_(goc_(), "pub-" + req.id + ".jpg");
  if (!file) return { ok: false, error: "Không tìm thấy ảnh." };
  return { ok: true, data: Utilities.base64Encode(file.getBlob().getBytes()) };
}

function xoaAnhCongBo_(records) {
  var root = goc_();
  (records || []).forEach(function (r) {
    if (!idAnhCongBo_(r.img)) return;
    var f = timFile_(root, "pub-" + r.img + ".jpg");
    if (f) f.setTrashed(true);
  });
}

function congBoDiem_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  var exam = String(req.exam || "").trim().slice(0, 120);
  if (!exam || !Array.isArray(req.records) || req.records.length > 2000) return { ok: false, error: "Dữ liệu công bố không hợp lệ." };
  var records = req.records.map(function (r) {
    return {
      name: String(r.name || "").slice(0, 80),
      className: String(r.className || "").slice(0, 30), electiveClass: String(r.electiveClass || "").slice(0, 30),
      sbd: String(r.sbd || "").slice(0, 20),
      code: String(r.code || "").slice(0, 20),
      img: idAnhCongBo_(r.img) ? r.img : "",
      score: Number(r.score),
      correct: Number(r.correct) || 0,
      total: Number(r.total) || 0,
      detail: (Array.isArray(r.detail) ? r.detail : []).slice(0, 250).map(function (d) {
        return [String(d.q).slice(0, 8), String(d.selected || "").slice(0, 4), String(d.answer || "").slice(0, 4), d.correct ? 1 : 0];
      })
    };
  }).filter(function (r) { return r.name && isFinite(r.score); });
  var at, revision = Utilities.getUuid(), oldImages = [];
  ghiCongBo_(user, function (data) {
    at = new Date().toISOString();
    Object.keys(data.exams).forEach(function (oldExam) {
      if (khoaDotCongBo_(oldExam) !== khoaDotCongBo_(exam)) return;
      oldImages = oldImages.concat(data.exams[oldExam].records);
      delete data.exams[oldExam];
    });
    data.exams[exam] = { at: at, revision: revision, teacher: user.hoTen, records: records };
  });
  // Only remove the previous images after the new scores have been saved.
  try {
    xoaAnhCongBo_(oldImages.filter(function (o) {
      return !records.some(function (r) { return r.img && r.img === o.img; });
    }));
  } catch (err) { console.warn("Không dọn được ảnh công bố cũ: " + err.message); }
  return { ok: true, count: records.length, at: at, revision: revision, verified: true };
}

function goCongBo_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  var exam = String(req.exam || "").trim();
  var cu = [];
  ghiCongBo_(user, function (data) {
    Object.keys(data.exams).forEach(function (oldExam) {
      if (khoaDotCongBo_(oldExam) !== khoaDotCongBo_(exam)) return;
      cu = cu.concat(data.exams[oldExam].records);
      delete data.exams[oldExam];
    });
  });
  xoaAnhCongBo_(cu);
  return { ok: true };
}

function dsCongBo_(req) {
  var user = nguoiDung_(req.token);
  if (!user) return { ok: false, error: "Phiên đăng nhập đã hết hạn, hãy đăng nhập lại.", expired: true };
  var root = goc_(), data = gopBanCongBo_(tepCongBo_(root, tenCongBo_(user)));
  return { ok: true, exams: Object.keys(data.exams || {}).map(function (k) {
    var classes = {};
    data.exams[k].records.forEach(function (r) {
      var seen = {};
      [r.className, r.electiveClass].forEach(function (c) { if (c && !seen[c]) { seen[c] = true; classes[c] = (classes[c] || 0) + 1; } });
    });
    return { exam: k, at: data.exams[k].at, count: data.exams[k].records.length, classes: classes };
  }) };
}

function chuanTen_(text) {
  return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/đ/g, "d").replace(/Đ/g, "D")
    .toLowerCase().replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
}

// ===== Bộ nhớ đệm cho tra cứu =====
// Mỗi lần tra cứu mà phải đọc lại Drive thì rất chậm. Dữ liệu công bố của từng giáo viên được giữ
// trong CacheService (tối đa 6 giờ), khoá theo một "phiên bản" lưu ở ScriptProperties. Mỗi lần công bố
// hoặc gỡ công bố, phiên bản đổi nên học sinh không bao giờ thấy điểm cũ. Nếu bộ nhớ đệm lỗi hay
// dữ liệu quá lớn thì vẫn đọc thẳng từ Drive như trước.
var TRA_CUU_CACHE_TTL = 6 * 60 * 60;
var TRA_CUU_CACHE_PHAN = 30000; // ký tự mỗi phần: dưới giới hạn 100KB/giá trị kể cả chữ có dấu

function boNhoTraCuu_() {
  try {
    return { cache: CacheService.getScriptCache(),
      ver: PropertiesService.getScriptProperties().getProperty("CONG_BO_VER") || "0" };
  } catch (err) { return null; }
}

function lamMoiBoNhoTraCuu_() {
  try { PropertiesService.getScriptProperties().setProperty("CONG_BO_VER", Utilities.getUuid()); }
  catch (err) { console.warn("Không làm mới được bộ nhớ đệm tra cứu: " + err.message); }
}

function khoaBoNho_(bn, name) {
  var hash = Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, bn.ver + "|" + name, Utilities.Charset.UTF_8);
  return "tc_" + hash.map(function (b) { return ("0" + (b & 0xff).toString(16)).slice(-2); }).join("");
}

function docBoNho_(bn, key) {
  try {
    var n = Number(bn.cache.get(key));
    if (!(n > 0)) return null;
    var keys = [];
    for (var i = 0; i < n; i += 1) keys.push(key + "_" + i);
    var got = bn.cache.getAll(keys), text = "";
    for (var j = 0; j < n; j += 1) {
      if (typeof got[keys[j]] !== "string") return null;
      text += got[keys[j]];
    }
    return JSON.parse(text);
  } catch (err) { return null; }
}

function ghiBoNho_(bn, key, value) {
  try {
    var text = JSON.stringify(value), parts = {}, n = Math.max(1, Math.ceil(text.length / TRA_CUU_CACHE_PHAN));
    for (var i = 0; i < n; i += 1) parts[key + "_" + i] = text.slice(i * TRA_CUU_CACHE_PHAN, (i + 1) * TRA_CUU_CACHE_PHAN);
    bn.cache.putAll(parts, TRA_CUU_CACHE_TTL);
    bn.cache.put(key, String(n), TRA_CUU_CACHE_TTL); // ghi sau cùng: chỉ dùng khi đủ mọi phần
  } catch (err) { console.warn("Không lưu được bộ nhớ đệm tra cứu: " + err.message); }
}

// Chỉ hỏi Drive các tệp congbo-*.json, không duyệt hàng nghìn ảnh bài làm cùng thư mục.
function tenCacTepCongBo_(root) {
  var it = root.searchFiles("title contains 'congbo-' and trashed = false"), names = {};
  while (it.hasNext()) {
    var name = it.next().getName();
    if (/^congbo-.*\.json$/.test(name)) names[name] = true;
  }
  return Object.keys(names).sort();
}

function duLieuTraCuu_() {
  var bn = boNhoTraCuu_(), root = null;
  var getRoot = function () { return root || (root = goc_()); };
  var listKey = bn && khoaBoNho_(bn, "#ds");
  var names = bn && docBoNho_(bn, listKey);
  if (!Array.isArray(names)) {
    names = tenCacTepCongBo_(getRoot());
    if (bn) ghiBoNho_(bn, listKey, names);
  }
  return names.map(function (name) {
    var key = bn && khoaBoNho_(bn, name);
    var data = bn && docBoNho_(bn, key);
    if (!data || !data.exams) {
      data = gopBanCongBo_(tepCongBo_(getRoot(), name));
      if (bn) ghiBoNho_(bn, key, data);
    }
    return data;
  });
}

function traCuuDiem_(req) {
  var q = chuanTen_(String(req.ten || "").slice(0, 80));
  var tokens = q ? q.split(" ") : [];
  if (q.length < 5 || tokens.length < 2) return { ok: false, error: "Hãy nhập họ và tên đầy đủ (ít nhất 2 từ) và lớp." };
  var lop = chuanTen_(req.lop).replace(/ /g, "");
  if (!lop) return { ok: false, error: "Hãy nhập lớp của em." };
  var found = [];
  duLieuTraCuu_().forEach(function (data) {
    Object.keys(data.exams || {}).forEach(function (exam) {
      data.exams[exam].records.forEach(function (r) {
        var n = " " + chuanTen_(r.name) + " ";
        if ((chuanTen_(r.className).replace(/ /g, "") === lop || chuanTen_(r.electiveClass).replace(/ /g, "") === lop) && tokens.every(function (t) { return n.indexOf(" " + t) >= 0; })) {
          found.push({ exam: exam, at: data.exams[exam].at, teacher: data.exams[exam].teacher, name: r.name,
            className: r.className, electiveClass: r.electiveClass || "", sbd: r.sbd, code: r.code, img: r.img || "", score: r.score, correct: r.correct, total: r.total, detail: r.detail });
        }
      });
    });
  });
  found.sort(function (a, b) { return Date.parse(b.at) - Date.parse(a.at); });
  return { ok: true, results: found.slice(0, 15) };
}
