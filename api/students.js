import { getDb, readJsonBody, sendJson, getJakartaNow } from './_lib/db.js';
import { requireAuth } from './_lib/auth.js';

const VALID_STATUS = new Set(['calon_pkl', 'aktif_pkl', 'pasca_pkl']);

function normalizeStatus(val) {
  const s = String(val || '').toLowerCase().trim().replace(/\s+/g, '_');
  if (s === 'calon' || s === 'calon_pkl') return 'calon_pkl';
  if (s === 'aktif' || s === 'aktif_pkl') return 'aktif_pkl';
  if (s === 'pasca' || s === 'pasca_pkl' || s === 'selesai' || s === 'alumni') return 'pasca_pkl';
  return 'aktif_pkl';
}

function cleanDate(val) {
  if (!val) return null;
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  // Format DD/MM/YYYY atau DD-MM-YYYY
  const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (m) {
    return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  }
  return null;
}

export default async function handler(req, res) {
  const session = requireAuth(req, res, 'admin');
  if (!session) return;

  const sql = getDb();

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const status = url.searchParams.get('status') || '';
      const q = (url.searchParams.get('q') || '').trim();
      const sekolah = (url.searchParams.get('sekolah') || '').trim();
      const divisi = (url.searchParams.get('divisi') || '').trim();

      const rows = await sql`
        SELECT
          s.id, s.id_pkl, s.nama_lengkap, s.tanggal_lahir, s.jenis_kelamin,
          s.nis_nim, s.jenjang, s.asal_sekolah, s.jurusan, s.divisi_penempatan,
          s.pembimbing_lapangan, s.pembimbing_sekolah, s.no_hp, s.email,
          s.tanggal_awal_pkl, s.tanggal_akhir_pkl, s.status_pkl, s.catatan,
          s.is_active, s.created_at,
          COALESCE(a.total_hadir, 0)::int AS total_hadir,
          COALESCE(a.total_izin, 0)::int AS total_izin
        FROM students s
        LEFT JOIN (
          SELECT
            student_id,
            COUNT(*) FILTER (WHERE status = 'hadir') AS total_hadir,
            COUNT(*) FILTER (WHERE status <> 'hadir') AS total_izin
          FROM attendances
          GROUP BY student_id
        ) a ON a.student_id = s.id
        WHERE (${status} = '' OR s.status_pkl = ${status})
          AND (${sekolah} = '' OR s.asal_sekolah = ${sekolah})
          AND (${divisi} = '' OR s.divisi_penempatan = ${divisi})
          AND (
            ${q} = ''
            OR s.nama_lengkap ILIKE ${'%' + q + '%'}
            OR s.id_pkl ILIKE ${'%' + q + '%'}
            OR s.asal_sekolah ILIKE ${'%' + q + '%'}
            OR COALESCE(s.jurusan, '') ILIKE ${'%' + q + '%'}
            OR COALESCE(s.divisi_penempatan, '') ILIKE ${'%' + q + '%'}
            OR COALESCE(s.nis_nim, '') ILIKE ${'%' + q + '%'}
          )
        ORDER BY
          CASE s.status_pkl WHEN 'aktif_pkl' THEN 1 WHEN 'calon_pkl' THEN 2 ELSE 3 END,
          s.nama_lengkap ASC
      `;

      const filters = await sql`
        SELECT
          ARRAY(SELECT DISTINCT asal_sekolah FROM students WHERE asal_sekolah IS NOT NULL AND asal_sekolah <> '' ORDER BY asal_sekolah) AS sekolah_list,
          ARRAY(SELECT DISTINCT divisi_penempatan FROM students WHERE divisi_penempatan IS NOT NULL AND divisi_penempatan <> '' ORDER BY divisi_penempatan) AS divisi_list
      `;

      return sendJson(res, 200, {
        ok: true,
        students: rows,
        filters: filters[0] || { sekolah_list: [], divisi_list: [] }
      });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const action = body.action || 'create';

      // Sinkronisasi otomatis status_pkl berdasarkan tanggal hari ini (WIB)
      if (action === 'sync_status') {
        const { dateStr } = getJakartaNow();
        const r1 = await sql`
          UPDATE students
          SET status_pkl = 'calon_pkl', updated_at = NOW()
          WHERE tanggal_awal_pkl > ${dateStr}::date AND status_pkl <> 'calon_pkl'
          RETURNING id
        `;
        const r2 = await sql`
          UPDATE students
          SET status_pkl = 'aktif_pkl', updated_at = NOW()
          WHERE tanggal_awal_pkl <= ${dateStr}::date AND tanggal_akhir_pkl >= ${dateStr}::date AND status_pkl <> 'aktif_pkl'
          RETURNING id
        `;
        const r3 = await sql`
          UPDATE students
          SET status_pkl = 'pasca_pkl', updated_at = NOW()
          WHERE tanggal_akhir_pkl < ${dateStr}::date AND status_pkl <> 'pasca_pkl'
          RETURNING id
        `;
        const updatedCount = r1.length + r2.length + r3.length;
        return sendJson(res, 200, {
          ok: true,
          updatedCount,
          message: `Sinkronisasi selesai. ${updatedCount} peserta diperbarui statusnya sesuai periode PKL hari ini.`
        });
      }

      // Impor massal dari Excel
      if (action === 'import') {
        const items = Array.isArray(body.students) ? body.students : [];
        const updateExisting = Boolean(body.update_existing);
        if (!items.length) {
          return sendJson(res, 400, { ok: false, error: 'Tidak ada data siswa yang dikirim untuk diimpor.' });
        }

        let inserted = 0;
        let updated = 0;
        let skipped = 0;
        const errors = [];

        for (let i = 0; i < items.length; i++) {
          const row = items[i];
          const rowNum = i + 2;
          const id_pkl = String(row.id_pkl || '').trim();
          const nama_lengkap = String(row.nama_lengkap || '').trim();
          const asal_sekolah = String(row.asal_sekolah || '').trim();
          const password = String(row.password || '123456').trim();
          const tanggal_awal_pkl = cleanDate(row.tanggal_awal_pkl);
          const tanggal_akhir_pkl = cleanDate(row.tanggal_akhir_pkl);
          const tanggal_lahir = cleanDate(row.tanggal_lahir);
          const status_pkl = normalizeStatus(row.status_pkl);

          if (!id_pkl || !nama_lengkap || !asal_sekolah || !tanggal_awal_pkl || !tanggal_akhir_pkl) {
            skipped++;
            errors.push(`Baris ${rowNum}: Kolom wajib (id_pkl, nama_lengkap, asal_sekolah, tanggal_awal_pkl, tanggal_akhir_pkl) belum lengkap/valid.`);
            continue;
          }

          try {
            const exists = await sql`SELECT id FROM students WHERE LOWER(id_pkl) = LOWER(${id_pkl}) LIMIT 1`;
            if (exists.length) {
              if (!updateExisting) {
                skipped++;
                errors.push(`Baris ${rowNum} (${id_pkl}): Sudah terdaftar (dilewati).`);
                continue;
              }
              await sql`
                UPDATE students SET
                  nama_lengkap = ${nama_lengkap},
                  tanggal_lahir = ${tanggal_lahir},
                  jenis_kelamin = ${row.jenis_kelamin || 'Laki-laki'},
                  nis_nim = ${row.nis_nim || null},
                  jenjang = ${row.jenjang || 'SMK'},
                  asal_sekolah = ${asal_sekolah},
                  jurusan = ${row.jurusan || null},
                  divisi_penempatan = ${row.divisi_penempatan || 'Divisi Munisi'},
                  pembimbing_lapangan = ${row.pembimbing_lapangan || null},
                  pembimbing_sekolah = ${row.pembimbing_sekolah || null},
                  no_hp = ${row.no_hp || null},
                  email = ${row.email || null},
                  tanggal_awal_pkl = ${tanggal_awal_pkl},
                  tanggal_akhir_pkl = ${tanggal_akhir_pkl},
                  status_pkl = ${status_pkl},
                  catatan = ${row.catatan || null},
                  updated_at = NOW()
                WHERE id = ${exists[0].id}
              `;
              updated++;
            } else {
              await sql`
                INSERT INTO students (
                  id_pkl, password_hash, nama_lengkap, tanggal_lahir, jenis_kelamin,
                  nis_nim, jenjang, asal_sekolah, jurusan, divisi_penempatan,
                  pembimbing_lapangan, pembimbing_sekolah, no_hp, email,
                  tanggal_awal_pkl, tanggal_akhir_pkl, status_pkl, catatan
                ) VALUES (
                  ${id_pkl},
                  crypt(${password}, gen_salt('bf', 10)),
                  ${nama_lengkap},
                  ${tanggal_lahir},
                  ${row.jenis_kelamin || 'Laki-laki'},
                  ${row.nis_nim || null},
                  ${row.jenjang || 'SMK'},
                  ${asal_sekolah},
                  ${row.jurusan || null},
                  ${row.divisi_penempatan || 'Divisi Munisi'},
                  ${row.pembimbing_lapangan || null},
                  ${row.pembimbing_sekolah || null},
                  ${row.no_hp || null},
                  ${row.email || null},
                  ${tanggal_awal_pkl},
                  ${tanggal_akhir_pkl},
                  ${status_pkl},
                  ${row.catatan || null}
                )
              `;
              inserted++;
            }
          } catch (e) {
            skipped++;
            errors.push(`Baris ${rowNum} (${id_pkl}): ${e.message}`);
          }
        }

        return sendJson(res, 200, {
          ok: true,
          summary: { inserted, updated, skipped, total: items.length },
          errors: errors.slice(0, 30)
        });
      }

      // Tambah 1 siswa baru
      const id_pkl = String(body.id_pkl || '').trim();
      const password = String(body.password || '').trim();
      const nama_lengkap = String(body.nama_lengkap || '').trim();
      const asal_sekolah = String(body.asal_sekolah || '').trim();
      const tanggal_awal_pkl = cleanDate(body.tanggal_awal_pkl);
      const tanggal_akhir_pkl = cleanDate(body.tanggal_akhir_pkl);
      const tanggal_lahir = cleanDate(body.tanggal_lahir);
      const status_pkl = VALID_STATUS.has(body.status_pkl) ? body.status_pkl : 'aktif_pkl';

      if (!id_pkl || !password || !nama_lengkap || !asal_sekolah || !tanggal_awal_pkl || !tanggal_akhir_pkl) {
        return sendJson(res, 400, {
          ok: false,
          error: 'ID PKL, Password, Nama Lengkap, Asal Sekolah/Kampus, Tanggal Awal, dan Tanggal Akhir PKL wajib diisi.'
        });
      }

      const dup = await sql`SELECT id FROM students WHERE LOWER(id_pkl) = LOWER(${id_pkl}) LIMIT 1`;
      if (dup.length) {
        return sendJson(res, 409, { ok: false, error: `Username ID PKL "${id_pkl}" sudah digunakan.` });
      }

      const created = await sql`
        INSERT INTO students (
          id_pkl, password_hash, nama_lengkap, tanggal_lahir, jenis_kelamin,
          nis_nim, jenjang, asal_sekolah, jurusan, divisi_penempatan,
          pembimbing_lapangan, pembimbing_sekolah, no_hp, email,
          tanggal_awal_pkl, tanggal_akhir_pkl, status_pkl, catatan
        ) VALUES (
          ${id_pkl},
          crypt(${password}, gen_salt('bf', 10)),
          ${nama_lengkap},
          ${tanggal_lahir},
          ${body.jenis_kelamin || 'Laki-laki'},
          ${body.nis_nim || null},
          ${body.jenjang || 'SMK'},
          ${asal_sekolah},
          ${body.jurusan || null},
          ${body.divisi_penempatan || 'Divisi Munisi'},
          ${body.pembimbing_lapangan || null},
          ${body.pembimbing_sekolah || null},
          ${body.no_hp || null},
          ${body.email || null},
          ${tanggal_awal_pkl},
          ${tanggal_akhir_pkl},
          ${status_pkl},
          ${body.catatan || null}
        )
        RETURNING id, id_pkl, nama_lengkap, status_pkl
      `;

      return sendJson(res, 201, { ok: true, student: created[0] });
    }

    if (req.method === 'PUT') {
      const body = await readJsonBody(req);
      const id = Number(body.id);
      if (!id) return sendJson(res, 400, { ok: false, error: 'ID peserta tidak valid.' });

      if (body.action === 'quick_status') {
        const status_pkl = normalizeStatus(body.status_pkl);
        await sql`UPDATE students SET status_pkl = ${status_pkl}, updated_at = NOW() WHERE id = ${id}`;
        return sendJson(res, 200, { ok: true, message: 'Status PKL diperbarui.' });
      }

      const id_pkl = String(body.id_pkl || '').trim();
      const nama_lengkap = String(body.nama_lengkap || '').trim();
      const asal_sekolah = String(body.asal_sekolah || '').trim();
      const tanggal_awal_pkl = cleanDate(body.tanggal_awal_pkl);
      const tanggal_akhir_pkl = cleanDate(body.tanggal_akhir_pkl);
      const tanggal_lahir = cleanDate(body.tanggal_lahir);
      const status_pkl = VALID_STATUS.has(body.status_pkl) ? body.status_pkl : 'aktif_pkl';

      if (!id_pkl || !nama_lengkap || !asal_sekolah || !tanggal_awal_pkl || !tanggal_akhir_pkl) {
        return sendJson(res, 400, { ok: false, error: 'Field wajib tidak boleh kosong.' });
      }

      const dup = await sql`
        SELECT id FROM students WHERE LOWER(id_pkl) = LOWER(${id_pkl}) AND id <> ${id} LIMIT 1
      `;
      if (dup.length) {
        return sendJson(res, 409, { ok: false, error: `Username ID PKL "${id_pkl}" sudah digunakan peserta lain.` });
      }

      await sql`
        UPDATE students SET
          id_pkl = ${id_pkl},
          nama_lengkap = ${nama_lengkap},
          tanggal_lahir = ${tanggal_lahir},
          jenis_kelamin = ${body.jenis_kelamin || 'Laki-laki'},
          nis_nim = ${body.nis_nim || null},
          jenjang = ${body.jenjang || 'SMK'},
          asal_sekolah = ${asal_sekolah},
          jurusan = ${body.jurusan || null},
          divisi_penempatan = ${body.divisi_penempatan || 'Divisi Munisi'},
          pembimbing_lapangan = ${body.pembimbing_lapangan || null},
          pembimbing_sekolah = ${body.pembimbing_sekolah || null},
          no_hp = ${body.no_hp || null},
          email = ${body.email || null},
          tanggal_awal_pkl = ${tanggal_awal_pkl},
          tanggal_akhir_pkl = ${tanggal_akhir_pkl},
          status_pkl = ${status_pkl},
          catatan = ${body.catatan || null},
          is_active = ${body.is_active !== undefined ? Boolean(body.is_active) : true},
          updated_at = NOW()
        WHERE id = ${id}
      `;

      // Jika admin mengisi password baru, reset password
      if (body.password && String(body.password).trim().length >= 4) {
        await sql`
          UPDATE students
          SET password_hash = crypt(${String(body.password).trim()}, gen_salt('bf', 10)), updated_at = NOW()
          WHERE id = ${id}
        `;
      }

      return sendJson(res, 200, { ok: true, message: 'Data peserta PKL berhasil diperbarui.' });
    }

    if (req.method === 'DELETE') {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const id = Number(url.searchParams.get('id'));
      if (!id) return sendJson(res, 400, { ok: false, error: 'ID peserta tidak ditemukan.' });
      await sql`DELETE FROM students WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, message: 'Data peserta PKL telah dihapus.' });
    }

    return sendJson(res, 405, { ok: false, error: 'Method tidak didukung.' });
  } catch (err) {
    console.error('Students API error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Gagal memproses data peserta.' });
  }
}
