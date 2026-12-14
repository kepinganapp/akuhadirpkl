import { getDb, readJsonBody, sendJson, getJakartaNow } from './_lib/db.js';
import { requireAuth } from './_lib/auth.js';
import { haversineDistanceMeters, isLateCheckIn } from './_lib/geo.js';
import { uploadPhotoToGoogleDrive } from './_lib/gdrive.js';

const VALID_ATTENDANCE_STATUS = new Set([
  'hadir',
  'sakit',
  'keperluan_sekolah',
  'keperluan_pribadi'
]);

function sanitizeSlug(str) {
  return String(str || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

export default async function handler(req, res) {
  const session = requireAuth(req, res);
  if (!session) return;

  const sql = getDb();

  try {
    if (req.method === 'GET') {
      const url = new URL(req.url, `http://${req.headers.host}`);
      const { dateStr } = getJakartaNow();

      // Mode siswa: lihat presensi hari ini + riwayat + pengaturan geofence
      if (session.role === 'student') {
        const month = url.searchParams.get('month') || dateStr.slice(0, 7);
        const [todayRows, historyRows, settingsRows, summaryRows] = await Promise.all([
          sql`
            SELECT * FROM attendances
            WHERE student_id = ${session.id} AND attendance_date = ${dateStr}::date
            LIMIT 1
          `,
          sql`
            SELECT * FROM attendances
            WHERE student_id = ${session.id}
            ORDER BY attendance_date DESC, check_in_at DESC
            LIMIT 60
          `,
          sql`SELECT * FROM app_settings WHERE id = 1 LIMIT 1`,
          sql`
            SELECT
              COUNT(*) FILTER (WHERE status = 'hadir')::int AS hadir,
              COUNT(*) FILTER (WHERE status = 'hadir' AND is_late = TRUE)::int AS terlambat,
              COUNT(*) FILTER (WHERE status = 'sakit')::int AS sakit,
              COUNT(*) FILTER (WHERE status = 'keperluan_sekolah')::int AS keperluan_sekolah,
              COUNT(*) FILTER (WHERE status = 'keperluan_pribadi')::int AS keperluan_pribadi
            FROM attendances
            WHERE student_id = ${session.id}
              AND TO_CHAR(attendance_date, 'YYYY-MM') = ${month}
          `
        ]);

        return sendJson(res, 200, {
          ok: true,
          todayDate: dateStr,
          today: todayRows[0] || null,
          history: historyRows,
          monthSummary: summaryRows[0] || {
            hadir: 0, terlambat: 0, sakit: 0, keperluan_sekolah: 0, keperluan_pribadi: 0
          },
          settings: settingsRows[0] || null
        });
      }

      // Mode Admin: rekap & filter log presensi
      const startDate = url.searchParams.get('start_date') || dateStr;
      const endDate = url.searchParams.get('end_date') || dateStr;
      const status = url.searchParams.get('status') || '';
      const sekolah = (url.searchParams.get('sekolah') || '').trim();
      const divisi = (url.searchParams.get('divisi') || '').trim();
      const q = (url.searchParams.get('q') || '').trim();

      const rows = await sql`
        SELECT
          a.*,
          s.id_pkl, s.nama_lengkap, s.asal_sekolah, s.jurusan,
          s.divisi_penempatan, s.status_pkl, s.no_hp
        FROM attendances a
        JOIN students s ON s.id = a.student_id
        WHERE a.attendance_date >= ${startDate}::date
          AND a.attendance_date <= ${endDate}::date
          AND (${status} = '' OR a.status = ${status})
          AND (${sekolah} = '' OR s.asal_sekolah = ${sekolah})
          AND (${divisi} = '' OR s.divisi_penempatan = ${divisi})
          AND (
            ${q} = ''
            OR s.nama_lengkap ILIKE ${'%' + q + '%'}
            OR s.id_pkl ILIKE ${'%' + q + '%'}
            OR s.asal_sekolah ILIKE ${'%' + q + '%'}
            OR COALESCE(a.keterangan, '') ILIKE ${'%' + q + '%'}
          )
        ORDER BY a.attendance_date DESC, a.check_in_at DESC
        LIMIT 1000
      `;

      return sendJson(res, 200, { ok: true, records: rows, startDate, endDate });
    }

    if (req.method === 'POST') {
      const body = await readJsonBody(req);
      const { dateStr, timeStr } = getJakartaNow();

      // Admin input / koreksi presensi manual
      if (session.role === 'admin' && body.action === 'admin_upsert') {
        const studentId = Number(body.student_id);
        const attDate = body.attendance_date || dateStr;
        const status = VALID_ATTENDANCE_STATUS.has(body.status) ? body.status : 'hadir';
        const isLate = Boolean(body.is_late);
        const keterangan = String(body.keterangan || 'Diinput oleh Administrator').trim();

        if (!studentId) return sendJson(res, 400, { ok: false, error: 'Pilih siswa terlebih dahulu.' });

        await sql`
          INSERT INTO attendances (
            student_id, attendance_date, status, is_late, keterangan, created_by
          ) VALUES (
            ${studentId}, ${attDate}::date, ${status}, ${isLate}, ${keterangan}, 'admin'
          )
          ON CONFLICT (student_id, attendance_date)
          DO UPDATE SET
            status = EXCLUDED.status,
            is_late = EXCLUDED.is_late,
            keterangan = EXCLUDED.keterangan,
            updated_at = NOW()
        `;
        return sendJson(res, 200, { ok: true, message: 'Data presensi manual berhasil disimpan.' });
      }

      // Presensi Siswa (Check-In / Tidak Hadir / Check-Out)
      if (session.role !== 'student') {
        return sendJson(res, 403, { ok: false, error: 'Hanya akun siswa PKL yang dapat mencatatkan presensi mandiri.' });
      }

      const [studentRows, settingsRows] = await Promise.all([
        sql`SELECT * FROM students WHERE id = ${session.id} LIMIT 1`,
        sql`SELECT * FROM app_settings WHERE id = 1 LIMIT 1`
      ]);

      const student = studentRows[0];
      const settings = settingsRows[0] || {
        geofence_lat: -8.1763,
        geofence_lng: 112.6952,
        geofence_radius_m: 350,
        work_start_time: '07:30',
        late_tolerance_min: 15,
        enable_checkout: true,
        require_gps_for_absent: true
      };

      if (!student || !student.is_active) {
        return sendJson(res, 403, { ok: false, error: 'Akun peserta tidak aktif.' });
      }
      if (student.status_pkl !== 'aktif_pkl') {
        const label = student.status_pkl === 'calon_pkl' ? 'Calon PKL' : 'Pasca PKL';
        return sendJson(res, 403, {
          ok: false,
          error: `Status Anda saat ini adalah "${label}". Presensi hanya dapat dilakukan oleh peserta berstatus "Aktif PKL".`
        });
      }

      const mode = body.mode === 'checkout' ? 'checkout' : 'checkin';
      const status = VALID_ATTENDANCE_STATUS.has(body.status) ? body.status : 'hadir';
      const lat = body.latitude !== undefined && body.latitude !== null ? Number(body.latitude) : null;
      const lng = body.longitude !== undefined && body.longitude !== null ? Number(body.longitude) : null;
      const accuracy = body.accuracy !== undefined && body.accuracy !== null ? Number(body.accuracy) : null;
      const address = String(body.address || '').trim();
      const keterangan = String(body.keterangan || '').trim();
      const photoBase64 = String(body.photo_base64 || '');
      const deviceInfo = String(body.device_info || req.headers['user-agent'] || '').slice(0, 240);

      if (!photoBase64) {
        return sendJson(res, 400, { ok: false, error: 'Foto kamera dengan watermark wajib diunggah.' });
      }

      if (lat === null || lng === null || Number.isNaN(lat) || Number.isNaN(lng)) {
        return sendJson(res, 400, { ok: false, error: 'Lokasi GPS wajib diaktifkan sebelum mengirim presensi.' });
      }

      const distanceM = haversineDistanceMeters(
        lat,
        lng,
        Number(settings.geofence_lat),
        Number(settings.geofence_lng)
      );

      // Validasi radius GPS khusus untuk status HADIR (Masuk & Pulang)
      if (status === 'hadir' || mode === 'checkout') {
        const maxRadius = Number(settings.geofence_radius_m || 350);
        if (distanceM > maxRadius) {
          return sendJson(res, 400, {
            ok: false,
            error: `Lokasi Anda berada ${distanceM} meter dari titik PT Pindad Turen (batas maksimal ${maxRadius} meter). Silakan mendekat ke area perusahaan.`
          });
        }
      } else {
        if (!keterangan) {
          return sendJson(res, 400, {
            ok: false,
            error: 'Mohon isi keterangan/alasan ketidakhadiran Anda.'
          });
        }
      }

      // Cek apakah sudah ada record hari ini
      const existing = await sql`
        SELECT * FROM attendances
        WHERE student_id = ${student.id} AND attendance_date = ${dateStr}::date
        LIMIT 1
      `;

      if (mode === 'checkout') {
        if (!settings.enable_checkout) {
          return sendJson(res, 400, { ok: false, error: 'Fitur presensi pulang sedang dinonaktifkan oleh administrator.' });
        }
        if (!existing.length || existing[0].status !== 'hadir') {
          return sendJson(res, 400, { ok: false, error: 'Anda belum melakukan presensi masuk (Hadir) hari ini.' });
        }
        if (existing[0].check_out_at) {
          return sendJson(res, 400, { ok: false, error: 'Anda sudah mencatatkan presensi pulang hari ini.' });
        }

        const fileName = `PULANG_${dateStr}_${sanitizeSlug(student.id_pkl)}_${sanitizeSlug(student.nama_lengkap)}.jpg`;
        const uploaded = await uploadPhotoToGoogleDrive({
          base64Data: photoBase64,
          fileName,
          mimeType: 'image/jpeg',
          subFolder: dateStr.slice(0, 7)
        });

        const updated = await sql`
          UPDATE attendances SET
            check_out_at = NOW(),
            check_out_lat = ${lat},
            check_out_lng = ${lng},
            check_out_accuracy = ${accuracy},
            check_out_distance_m = ${distanceM},
            check_out_address = ${address || null},
            check_out_photo_url = ${uploaded.photoUrl},
            check_out_drive_id = ${uploaded.fileId},
            updated_at = NOW()
          WHERE id = ${existing[0].id}
          RETURNING *
        `;
        return sendJson(res, 200, {
          ok: true,
          message: 'Presensi pulang berhasil dicatat & foto tersimpan di Google Drive.',
          attendance: updated[0]
        });
      }

      // Mode Check-in / Ketidakhadiran
      if (existing.length) {
        return sendJson(res, 400, {
          ok: false,
          error: 'Anda sudah mencatatkan kehadiran/izin untuk hari ini.'
        });
      }

      const lateFlag = status === 'hadir'
        ? isLateCheckIn(timeStr, settings.work_start_time, settings.late_tolerance_min)
        : false;

      const fileName = `${status.toUpperCase()}_${dateStr}_${sanitizeSlug(student.id_pkl)}_${sanitizeSlug(student.nama_lengkap)}.jpg`;
      const uploaded = await uploadPhotoToGoogleDrive({
        base64Data: photoBase64,
        fileName,
        mimeType: 'image/jpeg',
        subFolder: dateStr.slice(0, 7)
      });

      const inserted = await sql`
        INSERT INTO attendances (
          student_id, attendance_date, status, is_late,
          check_in_at, check_in_lat, check_in_lng, check_in_accuracy,
          check_in_distance_m, check_in_address,
          check_in_photo_url, check_in_drive_id,
          keterangan, device_info, created_by
        ) VALUES (
          ${student.id}, ${dateStr}::date, ${status}, ${lateFlag},
          NOW(), ${lat}, ${lng}, ${accuracy},
          ${distanceM}, ${address || null},
          ${uploaded.photoUrl}, ${uploaded.fileId},
          ${keterangan || null}, ${deviceInfo}, 'student'
        )
        RETURNING *
      `;

      return sendJson(res, 201, {
        ok: true,
        message: status === 'hadir'
          ? (lateFlag
              ? 'Presensi masuk berhasil dicatat (Terlambat) & foto tersimpan di Google Drive.'
              : 'Presensi masuk berhasil dicatat (Tepat Waktu) & foto tersimpan di Google Drive.')
          : 'Laporan ketidakhadiran berhasil dikirim & foto bukti tersimpan di Google Drive.',
        attendance: inserted[0]
      });
    }

    if (req.method === 'DELETE') {
      if (session.role !== 'admin') {
        return sendJson(res, 403, { ok: false, error: 'Hanya administrator yang dapat menghapus data presensi.' });
      }
      const url = new URL(req.url, `http://${req.headers.host}`);
      const id = Number(url.searchParams.get('id'));
      if (!id) return sendJson(res, 400, { ok: false, error: 'ID presensi tidak valid.' });
      await sql`DELETE FROM attendances WHERE id = ${id}`;
      return sendJson(res, 200, { ok: true, message: 'Catatan presensi dihapus.' });
    }

    return sendJson(res, 405, { ok: false, error: 'Method tidak didukung.' });
  } catch (err) {
    console.error('Attendance API error:', err);
    return sendJson(res, 500, { ok: false, error: err.message || 'Gagal memproses presensi.' });
  }
}
