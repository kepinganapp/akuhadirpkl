/**
 * ============================================================================
 * GOOGLE APPS SCRIPT — BRIDGE UPLOAD FOTO PRESENSI KE GOOGLE DRIVE
 * PT Pindad (Persero) Divisi Munisi Turen
 * ============================================================================
 * CARA PASANG (3 MENIT):
 * 1. Buka https://script.google.com -> klik "Proyek Baru".
 * 2. Hapus kode bawaan, tempel seluruh kode ini, lalu simpan (Ctrl+S).
 * 3. Ganti nilai `UPLOAD_SECRET` jika perlu (harus sama dengan `GAS_DRIVE_SECRET` di Vercel).
 * 4. Klik "Terapkan" (Deploy) -> "Deployment baru" -> Jenis: "Aplikasi web".
 *    - Jalankan sebagai: "Saya" (akun Google Anda)
 *    - Yang memiliki akses: "Siapa saja" (Anyone)
 * 5. Klik "Terapkan", izinkan akses Google Drive, lalu salin URL Web App-nya.
 * 6. Masukkan URL tersebut ke Environment Variable Vercel `GAS_DRIVE_WEBHOOK_URL`.
 * ============================================================================
 */

const FOLDER_NAME = 'PRESENSI_PKL_PINDAD_TUREN';
const UPLOAD_SECRET = 'pindad_drive_secret_2026'; // Harus sama dengan GAS_DRIVE_SECRET di Vercel

function getOrCreateFolder_(parentFolder, folderName) {
  const iter = parentFolder.getFoldersByName(folderName);
  if (iter.hasNext()) return iter.next();
  return parentFolder.createFolder(folderName);
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const body = JSON.parse(e.postData.contents || '{}');

    if (UPLOAD_SECRET && body.secret !== UPLOAD_SECRET) {
      return jsonResponse_({ ok: false, error: 'Unauthorized secret token' });
    }

    const base64Data = String(body.base64 || '').replace(/^data:image\/\w+;base64,/, '');
    if (!base64Data) {
      return jsonResponse_({ ok: false, error: 'Data foto kosong' });
    }

    const mimeType = body.mimeType || 'image/jpeg';
    const fileName = body.fileName || ('PRESENSI_' + Date.now() + '.jpg');
    const subFolderName = body.subFolder || Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM');

    // Struktur folder rapi: PRESENSI_PKL_PINDAD_TUREN / YYYY-MM / file.jpg
    const rootIter = DriveApp.getFoldersByName(FOLDER_NAME);
    const rootFolder = rootIter.hasNext() ? rootIter.next() : DriveApp.createFolder(FOLDER_NAME);
    const monthFolder = getOrCreateFolder_(rootFolder, subFolderName);

    const bytes = Utilities.base64Decode(base64Data);
    const blob = Utilities.newBlob(bytes, mimeType, fileName);
    const file = monthFolder.createFile(blob);

    // Agar thumbnail langsung tampil di dashboard admin & siswa tanpa kendala CORS
    file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);

    const fileId = file.getId();
    return jsonResponse_({
      ok: true,
      fileId: fileId,
      photoUrl: 'https://drive.google.com/thumbnail?id=' + fileId + '&sz=w1000',
      webViewLink: file.getUrl()
    });
  } catch (err) {
    return jsonResponse_({ ok: false, error: err.message || String(err) });
  } finally {
    lock.releaseLock();
  }
}

function doGet() {
  return jsonResponse_({
    ok: true,
    service: 'Presensi PKL PT Pindad Turen — Google Drive Uploader Ready'
  });
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
