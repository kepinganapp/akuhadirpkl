-- ============================================================================
-- SKRIP INISIALISASI DATABASE NEON POSTGRESQL
-- Aplikasi Presensi Siswa/Mahasiswa PKL — PT Pindad (Persero) Divisi Munisi Turen
-- Jalankan seluruh skrip ini di Neon SQL Editor (https://console.neon.tech)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ----------------------------------------------------------------------------
-- 1. TABEL ADMINISTRATOR
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS admins (
  id SERIAL PRIMARY KEY,
  username VARCHAR(60) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  nama_lengkap VARCHAR(150) NOT NULL,
  jabatan VARCHAR(120) DEFAULT 'Administrator PKL',
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 2. TABEL SISWA / MAHASISWA PKL
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS students (
  id SERIAL PRIMARY KEY,
  id_pkl VARCHAR(60) UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  nama_lengkap VARCHAR(150) NOT NULL,
  tanggal_lahir DATE,
  jenis_kelamin VARCHAR(15) DEFAULT 'Laki-laki',
  nis_nim VARCHAR(60),
  jenjang VARCHAR(30) DEFAULT 'SMK',
  asal_sekolah VARCHAR(180) NOT NULL,
  jurusan VARCHAR(150),
  divisi_penempatan VARCHAR(150) DEFAULT 'Divisi Munisi',
  pembimbing_lapangan VARCHAR(150),
  pembimbing_sekolah VARCHAR(150),
  no_hp VARCHAR(30),
  email VARCHAR(150),
  tanggal_awal_pkl DATE NOT NULL,
  tanggal_akhir_pkl DATE NOT NULL,
  status_pkl VARCHAR(20) NOT NULL DEFAULT 'aktif_pkl'
    CHECK (status_pkl IN ('calon_pkl', 'aktif_pkl', 'pasca_pkl')),
  catatan TEXT,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_students_status ON students(status_pkl);
CREATE INDEX IF NOT EXISTS idx_students_sekolah ON students(asal_sekolah);
CREATE INDEX IF NOT EXISTS idx_students_divisi ON students(divisi_penempatan);

-- ----------------------------------------------------------------------------
-- 3. TABEL PRESENSI KEHADIRAN
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS attendances (
  id SERIAL PRIMARY KEY,
  student_id INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  attendance_date DATE NOT NULL,
  status VARCHAR(35) NOT NULL
    CHECK (status IN ('hadir', 'sakit', 'keperluan_sekolah', 'keperluan_pribadi')),
  is_late BOOLEAN DEFAULT FALSE,

  -- Data Presensi Masuk / Ketidakhadiran
  check_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  check_in_lat DOUBLE PRECISION,
  check_in_lng DOUBLE PRECISION,
  check_in_accuracy DOUBLE PRECISION,
  check_in_distance_m DOUBLE PRECISION,
  check_in_address TEXT,
  check_in_photo_url TEXT,
  check_in_drive_id VARCHAR(120),

  -- Data Presensi Pulang (Khusus status 'hadir')
  check_out_at TIMESTAMPTZ,
  check_out_lat DOUBLE PRECISION,
  check_out_lng DOUBLE PRECISION,
  check_out_accuracy DOUBLE PRECISION,
  check_out_distance_m DOUBLE PRECISION,
  check_out_address TEXT,
  check_out_photo_url TEXT,
  check_out_drive_id VARCHAR(120),

  keterangan TEXT,
  device_info TEXT,
  created_by VARCHAR(40) DEFAULT 'student',
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),

  UNIQUE(student_id, attendance_date)
);

CREATE INDEX IF NOT EXISTS idx_attendances_date ON attendances(attendance_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendances_student_date ON attendances(student_id, attendance_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendances_status ON attendances(status);

-- ----------------------------------------------------------------------------
-- 4. TABEL PENGATURAN GEOFENCE & JAM KERJA PT PINDAD TUREN
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS app_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  company_name VARCHAR(180) DEFAULT 'PT Pindad (Persero) - Divisi Munisi Turen',
  company_address TEXT DEFAULT 'Jl. Panglima Sudirman No. 1, Sedayu, Turen, Kab. Malang, Jawa Timur 65175',
  geofence_lat DOUBLE PRECISION DEFAULT -8.176300,
  geofence_lng DOUBLE PRECISION DEFAULT 112.695200,
  geofence_radius_m INTEGER DEFAULT 350,
  work_start_time VARCHAR(5) DEFAULT '07:30',
  late_tolerance_min INTEGER DEFAULT 15,
  work_end_time VARCHAR(5) DEFAULT '16:00',
  enable_checkout BOOLEAN DEFAULT TRUE,
  require_gps_for_absent BOOLEAN DEFAULT TRUE,
  timezone VARCHAR(50) DEFAULT 'Asia/Jakarta',
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

-- ----------------------------------------------------------------------------
-- 5. DATA AWAL (DEFAULT ADMIN, PENGATURAN, DAN CONTOH SISWA)
-- ----------------------------------------------------------------------------
INSERT INTO app_settings (id)
VALUES (1)
ON CONFLICT (id) DO NOTHING;

-- Default Admin: username = admin | password = pindad2026 (SEGERA GANTI SETELAH LOGIN!)
INSERT INTO admins (username, password_hash, nama_lengkap, jabatan)
VALUES (
  'admin',
  crypt('pindad2026', gen_salt('bf', 10)),
  'Administrator PKL Pindad Turen',
  'Koordinator SDM & PKL Divisi Munisi'
)
ON CONFLICT (username) DO NOTHING;

-- Contoh Data Siswa untuk Uji Coba (Password default: 123456)
INSERT INTO students (
  id_pkl, password_hash, nama_lengkap, tanggal_lahir, jenis_kelamin, nis_nim,
  jenjang, asal_sekolah, jurusan, divisi_penempatan, pembimbing_lapangan,
  pembimbing_sekolah, no_hp, email, tanggal_awal_pkl, tanggal_akhir_pkl, status_pkl
)
VALUES
(
  'PKL2026001',
  crypt('123456', gen_salt('bf', 10)),
  'Ahmad Rizky Pratama',
  '2008-05-14',
  'Laki-laki',
  '2401001',
  'SMK',
  'SMK Negeri 1 Turen',
  'Teknik Pemesinan',
  'Produksi Munisi Kaliber Kecil',
  'Budi Santoso, S.T.',
  'Drs. Hendra Wijaya',
  '081234567890',
  'rizky.pratama@example.com',
  CURRENT_DATE - INTERVAL '30 days',
  CURRENT_DATE + INTERVAL '60 days',
  'aktif_pkl'
),
(
  'PKL2026002',
  crypt('123456', gen_salt('bf', 10)),
  'Siti Aisyah Wulandari',
  '2005-09-22',
  'Perempuan',
  '2241720045',
  'D4',
  'Politeknik Negeri Malang',
  'Teknik Informatika',
  'Teknologi Informasi & Sistem',
  'Andi Kurniawan, S.Kom.',
  'Ir. Dwi Lestari, M.T.',
  '082198765432',
  'aisyah.w@example.com',
  CURRENT_DATE - INTERVAL '20 days',
  CURRENT_DATE + INTERVAL '70 days',
  'aktif_pkl'
),
(
  'PKL2026003',
  crypt('123456', gen_salt('bf', 10)),
  'Dimas Bagus Saputra',
  '2008-11-03',
  'Laki-laki',
  '2401089',
  'SMK',
  'SMK Negeri 1 Kepanjen',
  'Teknik Mekatronika',
  'Pemeliharaan & Utilitas',
  'Eko Prasetyo, S.T.',
  'Slamet Riyadi, S.Pd.',
  '085612349876',
  'dimas.saputra@example.com',
  CURRENT_DATE + INTERVAL '14 days',
  CURRENT_DATE + INTERVAL '104 days',
  'calon_pkl'
),
(
  'PKL2025099',
  crypt('123456', gen_salt('bf', 10)),
  'Nadia Kusuma Putri',
  '2004-02-18',
  'Perempuan',
  '21515020011',
  'S1',
  'Universitas Brawijaya',
  'Teknik Industri',
  'Quality Control & K3L',
  'Ratna Dewi, S.T.',
  'Dr. Bambang Purnomo',
  '081355667788',
  'nadia.putri@example.com',
  CURRENT_DATE - INTERVAL '120 days',
  CURRENT_DATE - INTERVAL '15 days',
  'pasca_pkl'
)
ON CONFLICT (id_pkl) DO NOTHING;
