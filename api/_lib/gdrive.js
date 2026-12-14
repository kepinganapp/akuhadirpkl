import crypto from 'crypto';

/**
 * Mengunggah foto ber-watermark ke Google Drive.
 * Mendukung 3 mode konfigurasi Environment Variable di Vercel:
 *  1. GAS_DRIVE_WEBHOOK_URL (+ GAS_DRIVE_SECRET) — Paling mudah untuk akun Gmail biasa
 *  2. GOOGLE_CLIENT_ID + GOOGLE_CLIENT_SECRET + GOOGLE_REFRESH_TOKEN (+ GOOGLE_DRIVE_FOLDER_ID)
 *  3. GOOGLE_SERVICE_ACCOUNT_JSON (+ GOOGLE_DRIVE_FOLDER_ID) — Untuk Google Workspace Shared Drive
 */
export async function uploadPhotoToGoogleDrive({ base64Data, fileName, mimeType = 'image/jpeg', subFolder }) {
  const cleanBase64 = String(base64Data || '').replace(/^data:image\/\w+;base64,/, '');
  if (!cleanBase64) {
    throw new Error('Data foto tidak valid atau kosong.');
  }

  // Batasi ukuran mentah sekitar ~3.5 MB agar aman di Vercel Serverless
  if (cleanBase64.length > 5_000_000) {
    throw new Error('Ukuran foto terlalu besar. Pastikan kompresi kamera aktif.');
  }

  // MODE 1: Google Apps Script Bridge (Rekomendasi utama untuk Gmail pribadi)
  if (process.env.GAS_DRIVE_WEBHOOK_URL) {
    const resp = await fetch(process.env.GAS_DRIVE_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      redirect: 'follow',
      body: JSON.stringify({
        secret: process.env.GAS_DRIVE_SECRET || '',
        base64: cleanBase64,
        fileName,
        mimeType,
        subFolder
      })
    });
    const text = await resp.text();
    let result;
    try {
      result = JSON.parse(text);
    } catch {
      throw new Error('Respon Google Apps Script tidak valid. Pastikan Web App di-deploy dengan akses "Siapa saja".');
    }
    if (!result.ok) {
      throw new Error(result.error || 'Gagal mengunggah foto via Google Apps Script.');
    }
    return {
      fileId: result.fileId,
      photoUrl: result.photoUrl || `https://drive.google.com/thumbnail?id=${result.fileId}&sz=w1000`,
      webViewLink: result.webViewLink || `https://drive.google.com/file/d/${result.fileId}/view`
    };
  }

  // MODE 2: Google Drive API v3 via OAuth2 Refresh Token
  if (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET && process.env.GOOGLE_REFRESH_TOKEN) {
    const accessToken = await getOAuthAccessToken();
    return uploadViaDriveApiV3({
      accessToken,
      cleanBase64,
      fileName,
      mimeType,
      folderId: process.env.GOOGLE_DRIVE_FOLDER_ID || ''
    });
  }

  // MODE 3: Google Drive API v3 via Service Account JSON
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    const accessToken = await getServiceAccountAccessToken(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
    return uploadViaDriveApiV3({
      accessToken,
      cleanBase64,
      fileName,
      mimeType,
      folderId: process.env.GOOGLE_DRIVE_FOLDER_ID || ''
    });
  }

  throw new Error(
    'Penyimpanan Google Drive belum dikonfigurasi di Vercel Environment Variables (isi GAS_DRIVE_WEBHOOK_URL atau kredensial Google Drive API).'
  );
}

async function getOAuthAccessToken() {
  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID,
      client_secret: process.env.GOOGLE_CLIENT_SECRET,
      refresh_token: process.env.GOOGLE_REFRESH_TOKEN,
      grant_type: 'refresh_token'
    })
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(`Gagal memperoleh OAuth token Google Drive: ${data.error_description || data.error || resp.status}`);
  }
  return data.access_token;
}

async function getServiceAccountAccessToken(rawJson) {
  const sa = JSON.parse(rawJson);
  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(JSON.stringify({
    iss: sa.client_email,
    scope: 'https://www.googleapis.com/auth/drive.file',
    aud: 'https://oauth2.googleapis.com/token',
    iat: now,
    exp: now + 3600
  })).toString('base64url');

  const signer = crypto.createSign('RSA-SHA256');
  signer.update(`${header}.${claim}`);
  const signature = signer.sign(sa.private_key, 'base64url');
  const assertion = `${header}.${claim}.${signature}`;

  const resp = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion
    })
  });
  const data = await resp.json();
  if (!resp.ok || !data.access_token) {
    throw new Error(`Gagal autentikasi Service Account Google Drive: ${data.error_description || data.error || resp.status}`);
  }
  return data.access_token;
}

async function uploadViaDriveApiV3({ accessToken, cleanBase64, fileName, mimeType, folderId }) {
  const boundary = 'pindad_pkl_boundary_' + Date.now();
  const metadata = { name: fileName, mimeType };
  if (folderId) metadata.parents = [folderId];

  const fileBuffer = Buffer.from(cleanBase64, 'base64');
  const head = Buffer.from(
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${mimeType}\r\n\r\n`,
    'utf8'
  );
  const tail = Buffer.from(`\r\n--${boundary}--`, 'utf8');
  const multipartBody = Buffer.concat([head, fileBuffer, tail]);

  const uploadResp = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,webViewLink',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`
      },
      body: multipartBody
    }
  );
  const uploaded = await uploadResp.json();
  if (!uploadResp.ok || !uploaded.id) {
    throw new Error(`Upload Google Drive gagal: ${uploaded.error?.message || uploadResp.status}`);
  }

  // Buka izin baca dengan tautan agar thumbnail langsung tampil di aplikasi
  await fetch(
    `https://www.googleapis.com/drive/v3/files/${uploaded.id}/permissions?supportsAllDrives=true`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ role: 'reader', type: 'anyone' })
    }
  ).catch(() => {});

  return {
    fileId: uploaded.id,
    photoUrl: `https://drive.google.com/thumbnail?id=${uploaded.id}&sz=w1000`,
    webViewLink: uploaded.webViewLink || `https://drive.google.com/file/d/${uploaded.id}/view`
  };
}
