import { getDb, readJsonBody, sendJson } from './_lib/db.js';
import { getSessionFromRequest, setSessionCookie, clearSessionCookie } from './_lib/auth.js';

export default async function handler(req, res) {
  const sql = getDb();

  try {
    if (req.method === 'GET') {
      const session = getSessionFromRequest(req);
      if (!session) {
        return sendJson(res, 200, { ok: true, authenticated: false, user: null });
      }

      if (session.role === 'admin') {
        const rows = await sql`
          SELECT id, username, nama_lengkap, jabatan, is_active
          FROM admins
          WHERE id = ${session.id} AND is_active = TRUE
          LIMIT 1
        `;
        if (!rows.length) {
          clearSessionCookie(res);
          return sendJson(res, 200, { ok: true, authenticated: false, user: null });
        }
        return sendJson(res, 200, {
          ok: true,
          authenticated: true,
          user: { role: 'admin', ...rows[0] }
        });
      }

      if (session.role === 'student') {
        const rows = await sql`
          SELECT id, id_pkl, nama_lengkap, tanggal_lahir, jenis_kelamin, nis_nim,
                 jenjang, asal_sekolah, jurusan, divisi_penempatan,
                 pembimbing_lapangan, pembimbing_sekolah, no_hp, email,
                 tanggal_awal_pkl, tanggal_akhir_pkl, status_pkl, is_active
          FROM students
          WHERE id = ${session.id} AND is_active = TRUE
          LIMIT 1
        `;
        if (!rows.length) {
          clearSessionCookie(res);
          return sendJson(res, 200, { ok: true, authenticated: false, user: null });
        }
        return sendJson(res, 200, {
          ok: true,
          authenticated: true,
          user: { role: 'student', ...rows[0] }
        });
      }

      return sendJson(res, 200, { ok: true, authenticated: false, user: null });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const action = body.action || 'login';

      if (action === 'logout') {
        clearSessionCookie(res);
        return sendJson(res, 200, { ok: true, message: 'Berhasil keluar.' });
      }

      if (action === 'change_password') {
        const session = getSessionFromRequest(req);
        if (!session) return sendJson(res, 401, { ok: false, error: 'Silakan login terlebih dahulu.' });
        const { old_password, new_password } = body;
        if (!old_password || !new_password || String(new_password).length < 6) {
          return sendJson(res, 400, { ok: false, error: 'Password baru minimal 6 karakter.' });
        }

        if (session.role === 'admin') {
          const check = await sql`
            SELECT id FROM admins
            WHERE id = ${session.id} AND password_hash = crypt(${old_password}, password_hash)
            LIMIT 1
          `;
          if (!check.length) return sendJson(res, 400, { ok: false, error: 'Password lama tidak sesuai.' });
          await sql`
            UPDATE admins
            SET password_hash = crypt(${new_password}, gen_salt('bf', 10)), updated_at = NOW()
            WHERE id = ${session.id}
          `;
          return sendJson(res, 200, { ok: true, message: 'Password administrator berhasil diperbarui.' });
        } else {
          const check = await sql`
            SELECT id FROM students
            WHERE id = ${session.id} AND password_hash = crypt(${old_password}, password_hash)
            LIMIT 1
          `;
          if (!check.length) return sendJson(res, 400, { ok: false, error: 'Password lama tidak sesuai.' });
          await sql`
            UPDATE students
            SET password_hash = crypt(${new_password}, gen_salt('bf', 10)), updated_at = NOW()
            WHERE id = ${session.id}
          `;
          return sendJson(res, 200, { ok: true, message: 'Password berhasil diperbarui.' });
        }
      }

      // LOGIN (Mendukung peran 'student' atau 'admin')
      const identifier = String(body.username || body.id_pkl || '').trim();
      const password = String(body.password || '');
      const loginAs = body.role === 'admin' ? 'admin' : 'student';

      if (!identifier || !password) {
        return sendJson(res, 400, { ok: false, error: 'ID PKL / Username dan Password wajib diisi.' });
      }

      if (loginAs === 'admin') {
        const rows = await sql`
          SELECT id, username, nama_lengkap, jabatan, is_active
          FROM admins
          WHERE LOWER(username) = LOWER(${identifier})
            AND password_hash = crypt(${password}, password_hash)
          LIMIT 1
        `;
        if (!rows.length) {
          return sendJson(res, 401, { ok: false, error: 'Username atau password administrator salah.' });
        }
        if (!rows[0].is_active) {
          return sendJson(res, 403, { ok: false, error: 'Akun administrator ini sedang dinonaktifkan.' });
        }
        const user = { role: 'admin', ...rows[0] };
        setSessionCookie(res, { id: user.id, role: 'admin', username: user.username });
        return sendJson(res, 200, { ok: true, user });
      }

      // Login Siswa menggunakan id_pkl
      const rows = await sql`
        SELECT id, id_pkl, nama_lengkap, tanggal_lahir, jenis_kelamin, nis_nim,
               jenjang, asal_sekolah, jurusan, divisi_penempatan,
               pembimbing_lapangan, pembimbing_sekolah, no_hp, email,
               tanggal_awal_pkl, tanggal_akhir_pkl, status_pkl, is_active
        FROM students
        WHERE LOWER(id_pkl) = LOWER(${identifier})
          AND password_hash = crypt(${password}, password_hash)
        LIMIT 1
      `;
      if (!rows.length) {
        return sendJson(res, 401, { ok: false, error: 'ID PKL atau password salah. Hubungi administrator jika lupa.' });
      }
      if (!rows[0].is_active) {
        return sendJson(res, 403, { ok: false, error: 'Akun Anda sedang dinonaktifkan oleh administrator.' });
      }

      const user = { role: 'student', ...rows[0] };
      setSessionCookie(res, { id: user.id, role: 'student', id_pkl: user.id_pkl });
      return sendJson(res, 200, { ok: true, user });
    }

    return sendJson(res, 405, { ok: false, error: 'Method tidak didukung.' });
  } catch (err) {
    console.error('Auth API error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Terjadi kesalahan pada server.' });
  }
}
