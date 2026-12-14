# Sistem Presensi PKL — PT Pindad (Persero) Divisi Munisi Turen

Aplikasi presensi siswa & mahasiswa Praktik Kerja Lapangan (PKL) berbasis web modern (mobile-first untuk siswa, dashboard analitik profesional untuk administrator) dengan validasi **GPS Geofencing**, **kamera langsung dengan watermark otomatis (lokasi, jarak & jam WIB)**, penyimpanan **foto ke Google Drive**, database **Neon PostgreSQL**, dan hosting **Vercel Serverless** via GitHub.

---

## Fitur Utama

### Portal Siswa / Mahasiswa PKL
- Login menggunakan `id_pkl` dan `password` yang dibuat oleh administrator (password terenkripsi `bcrypt` di Neon PostgreSQL, sesi cookie `HttpOnly` HMAC-SHA256).
- Validasi status peserta: hanya peserta berstatus **Aktif PKL** yang dapat mengirim presensi (Calon PKL & Pasca PKL tetap bisa masuk untuk melihat info/riwayat).
- **GPS Geofencing Real-Time (Haversine)** dengan peta mini interaktif dan validasi ganda di sisi klien & server.
- **Kamera Langsung + Watermark Otomatis** via HTML5 Canvas: otomatis membubuhkan label PT Pindad Turen, status kehadiran, nama & ID PKL, tanggal & jam WIB real-time, koordinat GPS, jarak ke lokasi, dan alamat jalan (reverse geocoding), sekaligus mengompresi foto agar ringan.
- **Pilihan Status Kehadiran**:
  - **Hadir** (Masuk & Pulang, wajib berada di dalam radius PT Pindad Turen, deteksi otomatis Tepat Waktu / Terlambat).
  - **Tidak Hadir**: **Sakit**, **Keperluan Sekolah/Kampus**, dan **Keperluan Pribadi** (dapat dilakukan di luar radius, tetap wajib catatan GPS, alasan, dan foto bukti ber-watermark).
- Foto kehadiran langsung diunggah & tersimpan rapi per folder bulan (`YYYY-MM`) di **Google Drive**.

### Portal Administrator
- **Dashboard Analitik Profesional**:
  - Filter cepat kehadiran **Hari Ini**, **Pekan Ini**, dan **Bulan Ini**.
  - Kartu KPI: Peserta Aktif/Calon/Pasca PKL, Tingkat Kehadiran, Tepat Waktu vs Terlambat, rincian Sakit/Izin, dan Belum Presensi Hari Ini.
  - Grafik interaktif (Chart.js): Tren Kehadiran 14 Hari Terakhir, Komposisi Kehadiran, Distribusi Asal Sekolah/Kampus & Divisi Penempatan.
  - Panel **Belum Presensi Hari Ini** lengkap tombol pengingat cepat via **WhatsApp**.
  - Panel **Peserta Akan Selesai PKL (14 Hari ke Depan)** & **Feed Presensi Terbaru** dengan Lightbox foto Google Drive.
- **Manajemen Data Peserta PKL**:
  - Status **Calon PKL**, **Aktif PKL**, **Pasca PKL** + tombol **Sinkronisasi Status Otomatis** sesuai tanggal periode PKL.
  - Data lengkap: Nama Lengkap, Tanggal Lahir, Jenis Kelamin, NIS/NIM, Jenjang (SMK/D3/D4/S1), Asal Sekolah/Kampus, Jurusan/Prodi, Divisi Penempatan, Pembimbing Lapangan & Sekolah, No. WA, Email, `id_pkl`, `password`, Tanggal Awal & Akhir PKL.
  - **Impor Massal dari Excel (`.xlsx`)** dilengkapi fitur **Unduh Template Excel (.xlsx)** dan pratinjau validasi sebelum impor.
- **Rekap Presensi & Ekspor**:
  - Filter rentang tanggal, status, sekolah, divisi, dan pencarian nama.
  - Ekspor ke **Excel Multi-Sheet (`.xlsx`)** dan **CSV (`;` delimiter)** + input koreksi presensi manual.
- **Pengaturan Geofence & Jam Kerja**:
  - Peta interaktif Leaflet untuk mengklik langsung titik pusat PT Pindad Turen dan melihat lingkaran radius geofence secara visual, atau tombol **Ambil Lokasi GPS Saya Saat Ini**.

---

## Panduan Deployment Langkah demi Langkah

### 1. Setup Database di Neon PostgreSQL
1. Buat proyek baru di [https://console.neon.tech](https://console.neon.tech) (pilih region terdekat, misalnya Singapore `ap-southeast-1`).
2. Buka menu **SQL Editor**, salin seluruh isi file `sql/neon_setup.sql`, lalu klik **Run**.
3. Salin **Connection String** (`postgresql://...`) untuk dipasang di Vercel sebagai `DATABASE_URL`.
4. Akun bawaan setelah setup:
   - **Admin**: Username `admin` | Password `pindad2026` *(segera ganti setelah login!)*
   - **Contoh Siswa Aktif**: ID PKL `PKL2026001` | Password `123456`

### 2. Setup Penyimpanan Foto di Google Drive (Metode Paling Mudah — 3 Menit)
1. Buka [https://script.google.com](https://script.google.com) menggunakan akun Google yang akan menyimpan folder foto.
2. Klik **Proyek Baru**, hapus kode bawaan, lalu tempel seluruh isi file `google-apps-script/DriveUploader.gs`.
3. Simpan proyek, lalu klik **Terapkan (Deploy)** → **Deployment baru** → Pilih jenis **Aplikasi web**:
   - **Jalankan sebagai**: `Saya`
   - **Yang memiliki akses**: `Siapa saja`
4. Klik **Terapkan**, setujui izin akses Google Drive, lalu salin **URL Aplikasi Web** (`https://script.google.com/macros/s/.../exec`).
5. Foto kehadiran siswa akan otomatis tersimpan di Google Drive pada folder `PRESENSI_PKL_PINDAD_TUREN / YYYY-MM / ...`.

*(Alternatif: Aplikasi ini juga mendukung Google Drive API v3 langsung via OAuth2 Refresh Token atau Service Account—lihat `.env.example`.)*

### 3. Upload ke GitHub & Deploy ke Vercel
1. Buat repositori baru di GitHub dan unggah seluruh isi folder proyek ini.
2. Buka [https://vercel.com](https://vercel.com) → **Add New Project** → pilih repositori GitHub tersebut.
3. Pada bagian **Environment Variables**, tambahkan:
   - `DATABASE_URL` = *(connection string Neon PostgreSQL)*
   - `SESSION_SECRET` = *(teks acak minimal 32 karakter)*
   - `GAS_DRIVE_WEBHOOK_URL` = *(URL Web App Google Apps Script dari Langkah 2)*
   - `GAS_DRIVE_SECRET` = `pindad_drive_secret_2026` *(harus sama dengan `UPLOAD_SECRET` di `DriveUploader.gs`)*
4. Klik **Deploy**. Setelah selesai, buka URL Vercel Anda (HTTPS otomatis aktif sehingga kamera & GPS smartphone langsung berjalan mulus!).
