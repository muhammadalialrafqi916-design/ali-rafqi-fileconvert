/**
 * Vercel Serverless Function -> simpan di repo GitHub sebagai: api/gdrive-config.js
 * Membaca API Key Google Picker dari Vercel Environment Variables (AMAN: tidak ada key di GitHub).
 *
 * Di Vercel Dashboard -> Project -> Settings -> Environment Variables, tambahkan:
 *   GOOGLE_PICKER_API_KEY = <API Key baru Anda dari Google Cloud Credentials>
 *   (Opsional) GOOGLE_CLIENT_ID & GOOGLE_PROJECT_NUMBER
 */
function isAllowedEndpointOrigin(rawUrl, host) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    const isSameHost = host && parsed.host === host;
    const isAllowedVercel = parsed.hostname === 'alidev-fileconvert.vercel.app';
    const isLocal = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1';
    return Boolean(isSameHost || isAllowedVercel || isLocal);
  } catch {
    return false;
  }
}

export default function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }

  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') {
    res.status(403).json({ error: 'Akses lintas situs tidak diizinkan.' });
    return;
  }

  const origin = String(req.headers.origin || '').trim();
  const referer = String(req.headers.referer || '').trim();
  const host = String(req.headers.host || '').trim();
  if (origin && !isAllowedEndpointOrigin(origin, host)) {
    res.status(403).json({ error: 'Origin tidak diizinkan.' });
    return;
  }
  if (!origin && referer && !isAllowedEndpointOrigin(referer, host)) {
    res.status(403).json({ error: 'Referer tidak diizinkan.' });
    return;
  }

  const apiKey = String(process.env.GOOGLE_PICKER_API_KEY || '').trim();
  const clientId = String(
    process.env.GOOGLE_CLIENT_ID ||
      '314911929949-v9ls8ia4o8sak7jdnb49hbafrrq0kfa5.apps.googleusercontent.com'
  ).trim();
  const projectNumber = String(process.env.GOOGLE_PROJECT_NUMBER || '314911929949').trim();

  res.status(200).json({
    configured: Boolean(apiKey && clientId && projectNumber),
    apiKey,
    clientId,
    projectNumber,
  });
}
