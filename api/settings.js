import { getDb, readJsonBody, sendJson } from './_lib/db.js';
import { requireAuth } from './_lib/auth.js';

export default async function handler(req, res) {
  const session = requireAuth(req, res);
  if (!session) return;

  const sql = getDb();

  try {
    if (req.method === 'GET') {
      const rows = await sql`SELECT * FROM app_settings WHERE id = 1 LIMIT 1`;
      let admins = [];
      if (session.role === 'admin') {
        admins = await sql`
          SELECT id, username, nama_lengkap, jabatan, is_active, created_at
          FROM admins
          ORDER BY id ASC
        `;
      }
      return sendJson(res, 200, {
        ok: true,
        settings: rows[0] || null,
        admins,
        driveConfigured: Boolean(
          process.env.GAS_DRIVE_WEBHOOK_URL ||
          (process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_REFRESH_TOKEN) ||
          process.env.GOOGLE_SERVICE_ACCOUNT_JSON
        )
      });
    }

    if (session.role !== 'admin') {
      return sendJson(res, 403, { ok: false, error: 'Hanya administrator yang dapat mengubah pengaturan.' });
    }

    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      const lat = Number(body.geofence_lat);
      const lng = Number(body.geofence_lng);
      const radius = Math.max(20, Math.min(10000, Number(body.geofence_radius_m || 350)));
      const tolerance = Math.max(0, Math.min(180, Number(body.late_tolerance_min || 15)));

      if (Number.isNaN(lat) || Number.isNaN(lng)) {
        return sendJson(res, 400, { ok: false, error: 'Koordinat Latitude & Longitude tidak valid.' });
      }

      const updated = await sql`
        UPDATE app_settings SET
          company_name = ${String(body.company_name || 'PT Pindad (Persero) - Divisi Munisi Turen').trim()},
          company_address = ${String(body.company_address || '').trim()},
          geofence_lat = ${lat},
          geofence_lng = ${lng},
          geofence_radius_m = ${radius},
          work_start_time = ${String(body.work_start_time || '07:30').slice(0, 5)},
          late_tolerance_min = ${tolerance},
          work_end_time = ${String(body.work_end_time || '16:00').slice(0, 5)},
          enable_checkout = ${Boolean(body.enable_checkout)},
          require_gps_for_absent = ${Boolean(body.require_gps_for_absent)},
          updated_at = NOW()
        WHERE id = 1
        RETURNING *
      `;
      return sendJson(res, 200, { ok: true, settings: updated[0], message: 'Pengaturan geofence & jam kerja berhasil disimpan.' });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      if (body.action === 'create_admin') {
        const username = String(body.username || '').trim();
        const password = String(body.password || '').trim();
        const nama_lengkap = String(body.nama_lengkap || '').trim();
        const jabatan = String(body.jabatan || 'Administrator PKL').trim();

        if (!username || password.length < 6 || !nama_lengkap) {
          return sendJson(res, 400, { ok: false, error: 'Username, nama lengkap, dan password (min. 6 karakter) wajib diisi.' });
        }

        const dup = await sql`SELECT id FROM admins WHERE LOWER(username) = LOWER(${username}) LIMIT 1`;
        if (dup.length) {
          return sendJson(res, 409, { ok: false, error: 'Username admin sudah dipakai.' });
        }

        await sql`
          INSERT INTO admins (username, password_hash, nama_lengkap, jabatan)
          VALUES (${username}, crypt(${password}, gen_salt('bf', 10)), ${nama_lengkap}, ${jabatan})
        `;
        return sendJson(res, 201, { ok: true, message: 'Akun administrator baru berhasil ditambahkan.' });
      }
    }

    return sendJson(res, 405, { ok: false, error: 'Method tidak didukung.' });
  } catch (err) {
    console.error('Settings API error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Gagal memperbarui pengaturan.' });
  }
}
