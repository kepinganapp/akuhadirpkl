/**
 * Menghitung jarak antara dua titik koordinat GPS (dalam meter)
 * menggunakan rumus Haversine.
 */
export function haversineDistanceMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000; // Radius bumi dalam meter
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

/**
 * Mengecek apakah jam HH:MM:SS sudah melewati batas keterlambatan
 */
export function isLateCheckIn(currentTimeStr, workStartTime = '07:30', toleranceMin = 15) {
  const [ch, cm] = String(currentTimeStr).split(':').map(Number);
  const [sh, sm] = String(workStartTime).split(':').map(Number);
  if (Number.isNaN(ch) || Number.isNaN(sh)) return false;
  const currentTotalMin = ch * 60 + cm;
  const limitTotalMin = sh * 60 + sm + Number(toleranceMin || 0);
  return currentTotalMin > limitTotalMin;
}
