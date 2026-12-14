import { getDb, sendJson, getJakartaNow } from './_lib/db.js';
import { requireAuth } from './_lib/auth.js';

let shiftColumnEnsured = false;

async function ensureShiftColumn(sql) {
  if (shiftColumnEnsured) return;
  try {
    await sql`ALTER TABLE attendances ADD COLUMN IF NOT EXISTS shift VARCHAR(20)`;
  } catch (e) {
    console.warn('ensureShiftColumn warning:', e.message);
  }
  shiftColumnEnsured = true;
}

export default async function handler(req, res) {
  const session = requireAuth(req, res, 'admin');
  if (!session) return;

  if (req.method !== 'GET') {
    return sendJson(res, 405, { ok: false, error: 'Method tidak didukung.' });
  }

  const sql = getDb();

  try {
    await ensureShiftColumn(sql);
    const { dateStr } = getJakartaNow();

    const [
      studentStatsRows,
      todayStatsRows,
      weekStatsRows,
      monthStatsRows,
      trendRows,
      schoolDistRows,
      divisiDistRows,
      notCheckedInRows,
      recentRows,
      endingSoonRows
    ] = await Promise.all([
      // 1. Statistik Peserta PKL
      sql`
        SELECT
          COUNT(*)::int AS total,
          COUNT(*) FILTER (WHERE status_pkl = 'aktif_pkl')::int AS aktif_pkl,
          COUNT(*) FILTER (WHERE status_pkl = 'calon_pkl')::int AS calon_pkl,
          COUNT(*) FILTER (WHERE status_pkl = 'pasca_pkl')::int AS pasca_pkl
        FROM students
        WHERE is_active = TRUE
      `,

      // 2. Kehadiran Hari Ini (termasuk rincian Shift Pagi & Shift Siang)
      sql`
        SELECT
          COUNT(*)::int AS total_recorded,
          COUNT(*) FILTER (WHERE status = 'hadir')::int AS hadir,
          COUNT(*) FILTER (WHERE status = 'hadir' AND COALESCE(shift, 'pagi') = 'pagi')::int AS hadir_pagi,
          COUNT(*) FILTER (WHERE status = 'hadir' AND shift = 'siang')::int AS hadir_siang,
          COUNT(*) FILTER (WHERE status = 'hadir' AND is_late = FALSE)::int AS tepat_waktu,
          COUNT(*) FILTER (WHERE status = 'hadir' AND is_late = TRUE)::int AS terlambat,
          COUNT(*) FILTER (WHERE status = 'sakit')::int AS sakit,
          COUNT(*) FILTER (WHERE status = 'keperluan_sekolah')::int AS keperluan_sekolah,
          COUNT(*) FILTER (WHERE status = 'keperluan_pribadi')::int AS keperluan_pribadi
        FROM attendances
        WHERE attendance_date = ${dateStr}::date
      `,

      // 3. Kehadiran Pekan Ini (Senin - Hari Ini)
      sql`
        SELECT
          COUNT(*)::int AS total_recorded,
          COUNT(*) FILTER (WHERE status = 'hadir')::int AS hadir,
          COUNT(*) FILTER (WHERE status = 'hadir' AND COALESCE(shift, 'pagi') = 'pagi')::int AS hadir_pagi,
          COUNT(*) FILTER (WHERE status = 'hadir' AND shift = 'siang')::int AS hadir_siang,
          COUNT(*) FILTER (WHERE status = 'hadir' AND is_late = FALSE)::int AS tepat_waktu,
          COUNT(*) FILTER (WHERE status = 'hadir' AND is_late = TRUE)::int AS terlambat,
          COUNT(*) FILTER (WHERE status = 'sakit')::int AS sakit,
          COUNT(*) FILTER (WHERE status = 'keperluan_sekolah')::int AS keperluan_sekolah,
          COUNT(*) FILTER (WHERE status = 'keperluan_pribadi')::int AS keperluan_pribadi
        FROM attendances
        WHERE attendance_date >= date_trunc('week', ${dateStr}::date)::date
          AND attendance_date <= ${dateStr}::date
      `,

      // 4. Kehadiran Bulan Ini
      sql`
        SELECT
          COUNT(*)::int AS total_recorded,
          COUNT(*) FILTER (WHERE status = 'hadir')::int AS hadir,
          COUNT(*) FILTER (WHERE status = 'hadir' AND COALESCE(shift, 'pagi') = 'pagi')::int AS hadir_pagi,
          COUNT(*) FILTER (WHERE status = 'hadir' AND shift = 'siang')::int AS hadir_siang,
          COUNT(*) FILTER (WHERE status = 'hadir' AND is_late = FALSE)::int AS tepat_waktu,
          COUNT(*) FILTER (WHERE status = 'hadir' AND is_late = TRUE)::int AS terlambat,
          COUNT(*) FILTER (WHERE status = 'sakit')::int AS sakit,
          COUNT(*) FILTER (WHERE status = 'keperluan_sekolah')::int AS keperluan_sekolah,
          COUNT(*) FILTER (WHERE status = 'keperluan_pribadi')::int AS keperluan_pribadi
        FROM attendances
        WHERE attendance_date >= date_trunc('month', ${dateStr}::date)::date
          AND attendance_date <= ${dateStr}::date
      `,

      // 5. Tren Kehadiran 14 Hari Terakhir (Shift Pagi vs Shift Siang vs Sakit vs Izin)
      sql`
        WITH days AS (
          SELECT generate_series(
            ${dateStr}::date - INTERVAL '13 days',
            ${dateStr}::date,
            INTERVAL '1 day'
          )::date AS dt
        )
        SELECT
          TO_CHAR(d.dt, 'YYYY-MM-DD') AS date,
          COUNT(a.id) FILTER (WHERE a.status = 'hadir' AND COALESCE(a.shift, 'pagi') = 'pagi')::int AS hadir_pagi,
          COUNT(a.id) FILTER (WHERE a.status = 'hadir' AND a.shift = 'siang')::int AS hadir_siang,
          COUNT(a.id) FILTER (WHERE a.status = 'sakit')::int AS sakit,
          COUNT(a.id) FILTER (WHERE a.status IN ('keperluan_sekolah', 'keperluan_pribadi'))::int AS izin
        FROM days d
        LEFT JOIN attendances a ON a.attendance_date = d.dt
        GROUP BY d.dt
        ORDER BY d.dt ASC
      `,

      // 6. Distribusi Peserta Aktif per Asal Sekolah / Kampus
      sql`
        SELECT asal_sekolah, COUNT(*)::int AS jumlah
        FROM students
        WHERE is_active = TRUE AND status_pkl = 'aktif_pkl'
        GROUP BY asal_sekolah
        ORDER BY jumlah DESC, asal_sekolah ASC
        LIMIT 8
      `,

      // 7. Distribusi Peserta Aktif per Divisi Penempatan
      sql`
        SELECT COALESCE(NULLIF(divisi_penempatan, ''), 'Belum Ditentukan') AS divisi, COUNT(*)::int AS jumlah
        FROM students
        WHERE is_active = TRUE AND status_pkl = 'aktif_pkl'
        GROUP BY divisi
        ORDER BY jumlah DESC
        LIMIT 8
      `,

      // 8. Daftar Siswa Aktif yang BELUM Presensi Hari Ini
      sql`
        SELECT s.id, s.id_pkl, s.nama_lengkap, s.asal_sekolah, s.divisi_penempatan, s.no_hp
        FROM students s
        WHERE s.is_active = TRUE
          AND s.status_pkl = 'aktif_pkl'
          AND NOT EXISTS (
            SELECT 1 FROM attendances a
            WHERE a.student_id = s.id AND a.attendance_date = ${dateStr}::date
          )
        ORDER BY s.nama_lengkap ASC
      `,

      // 9. Feed Presensi Terbaru (15 Terakhir)
      sql`
        SELECT
          a.id, a.attendance_date, a.status, a.shift, a.is_late,
          a.check_in_at, a.check_in_distance_m,
          a.check_in_lat, a.check_in_lng, a.check_in_address,
          a.check_in_photo_url, a.check_in_drive_id, a.keterangan,
          s.id_pkl, s.nama_lengkap, s.asal_sekolah, s.divisi_penempatan
        FROM attendances a
        JOIN students s ON s.id = a.student_id
        ORDER BY a.check_in_at DESC
        LIMIT 15
      `,

      // 10. Peserta Aktif yang Akan Selesai PKL dalam 14 Hari ke Depan
      sql`
        SELECT id, id_pkl, nama_lengkap, asal_sekolah, divisi_penempatan, tanggal_akhir_pkl
        FROM students
        WHERE is_active = TRUE
          AND status_pkl = 'aktif_pkl'
          AND tanggal_akhir_pkl >= ${dateStr}::date
          AND tanggal_akhir_pkl <= (${dateStr}::date + INTERVAL '14 days')
        ORDER BY tanggal_akhir_pkl ASC
        LIMIT 10
      `
    ]);

    return sendJson(res, 200, {
      ok: true,
      todayDate: dateStr,
      students: studentStatsRows[0],
      periods: {
        today: todayStatsRows[0],
        week: weekStatsRows[0],
        month: monthStatsRows[0]
      },
      trend14Days: trendRows,
      schoolDistribution: schoolDistRows,
      divisiDistribution: divisiDistRows,
      notCheckedInToday: notCheckedInRows,
      recentAttendances: recentRows,
      endingSoon: endingSoonRows
    });
  } catch (err) {
    console.error('Dashboard API error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Gagal memuat analitik dashboard.' });
  }
}
