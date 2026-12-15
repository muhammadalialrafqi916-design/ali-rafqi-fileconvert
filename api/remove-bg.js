
export const config = {
  api: {
    bodyParser: {
      sizeLimit: '18mb',
    },
  },
};

const ALLOWED_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VALID_SUBJECTS = new Set(['auto', 'person', 'product', 'graphic']);
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_UPSTREAM_BYTES = 25 * 1024 * 1024;
const SUPABASE_URL = 'https://vdugagtqchydcjoqegsh.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_b67btfPJYVb7Uc2oTonFIg_XQfwr7Hy';

const RATE_WINDOW_MS = 10 * 60 * 1000;
const MAX_USER_REQS = 8;
const MAX_IP_REQS = 15;
const MAX_CONCURRENT = 4;

const rateBuckets = new Map();
let activeJobs = 0;

function checkSlidingLimit(key, maxReqs) {
  const now = Date.now();
  const windowStart = now - RATE_WINDOW_MS;
  const recent = (rateBuckets.get(key) || []).filter((ts) => ts > windowStart);
  if (recent.length >= maxReqs) {
    const oldest = recent[0] || now;
    const retryAfter = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - now) / 1000));
    rateBuckets.set(key, recent);
    return { allowed: false, retryAfter };
  }
  recent.push(now);
  rateBuckets.set(key, recent);
  if (rateBuckets.size > 2000) {
    for (const [k, list] of rateBuckets.entries()) {
      const alive = list.filter((ts) => ts > windowStart);
      if (!alive.length) rateBuckets.delete(k);
      else rateBuckets.set(k, alive);
    }
  }
  return { allowed: true, retryAfter: 0 };
}

function isAllowedHostUrl(rawUrl, reqHost) {
  if (!rawUrl) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false;
    if (reqHost && parsed.host === reqHost) return true;
    if (parsed.hostname === 'alidev-fileconvert.vercel.app') return true;
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
    return false;
  } catch {
    return false;
  }
}

function checkAllowedRequestOrigin(req, requireOriginOrReferer) {
  const secFetchSite = String(req.headers['sec-fetch-site'] || '').trim().toLowerCase();
  if (secFetchSite === 'cross-site') return false;

  const origin = String(req.headers.origin || '').trim();
  const referer = String(req.headers.referer || '').trim();
  const host = String(req.headers.host || '').trim();

  if (origin) {
    return isAllowedHostUrl(origin, host);
  }
  if (referer) {
    return isAllowedHostUrl(referer, host);
  }
  if (!requireOriginOrReferer) {
    return true;
  }
  return secFetchSite === 'same-origin';
}

function hasValidImageSignature(buffer, mimeType) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return false;
  if (mimeType === 'image/jpeg') {
    return buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return (
      buffer[0] === 0x89 &&
      buffer[1] === 0x50 &&
      buffer[2] === 0x4e &&
      buffer[3] === 0x47 &&
      buffer[4] === 0x0d &&
      buffer[5] === 0x0a &&
      buffer[6] === 0x1a &&
      buffer[7] === 0x0a
    );
  }
  if (mimeType === 'image/webp') {
    return (
      buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buffer.subarray(8, 12).toString('ascii') === 'WEBP'
    );
  }
  return false;
}

async function verifySupabaseBearerUser(req) {
  const authHeader = String(req.headers.authorization || '').trim();
  if (!/^Bearer\s+[A-Za-z0-9._-]{20,}$/i.test(authHeader)) {
    return null;
  }
  const token = authHeader.replace(/^Bearer\s+/i, '').trim();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 8000);
  try {
    const authRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
      method: 'GET',
      headers: {
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      signal: controller.signal,
    });
    if (!authRes.ok) return null;
    const user = await authRes.json().catch(() => null);
    if (!user || !user.id) return null;
    const isGoogle = user.app_metadata && user.app_metadata.provider === 'google';
    const isVerified = Boolean(user.email_confirmed_at || user.confirmed_at || isGoogle);
    if (!isVerified || user.banned_until) return null;
    return user;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function getClientIp(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return fwd || (req.socket && req.socket.remoteAddress) || 'unknown';
}

function resolveProvider() {
  const poofKey = String(process.env.POOF_API_KEY || '').trim();
  if (poofKey) return { provider: 'poof', apiKey: poofKey };

  const removeBgKey = String(process.env.REMOVE_BG_API_KEY || '').trim();
  if (removeBgKey) return { provider: 'removebg', apiKey: removeBgKey };

  return null;
}

export default async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  if (!checkAllowedRequestOrigin(req, req.method === 'POST')) {
    res.status(403).json({ status: 'error', message: 'Origin atau header permintaan tidak diizinkan.' });
    return;
  }

  if (req.method === 'OPTIONS') {
    res.status(204).end();
    return;
  }

  const resolved = resolveProvider();

  if (req.method === 'GET') {
    res.status(200).json({
      configured: Boolean(resolved),
      provider: resolved ? resolved.provider : 'local',
    });
    return;
  }

  if (req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    res.status(405).json({ status: 'error', message: 'Method not allowed' });
    return;
  }

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (!contentType.includes('application/json')) {
    res.status(415).json({ status: 'error', message: 'Content-Type wajib application/json.' });
    return;
  }

  const clientIp = getClientIp(req);
  const ipLimit = checkSlidingLimit(`ip:${clientIp}`, MAX_IP_REQS);
  if (!ipLimit.allowed) {
    res.setHeader('Retry-After', String(ipLimit.retryAfter));
    res.status(429).json({
      status: 'error',
      message: `Terlalu banyak permintaan dari perangkat Anda. Coba lagi dalam ${ipLimit.retryAfter} detik.`,
    });
    return;
  }

  const verifiedUser = await verifySupabaseBearerUser(req);
  if (!verifiedUser) {
    res.status(401).json({
      status: 'unauthorized',
      message: 'Sesi masuk terverifikasi diperlukan untuk memakai Mode AI Cloud. Silakan masuk ulang atau gunakan Mode Lokal Browser (Gratis).',
    });
    return;
  }

  const userLimit = checkSlidingLimit(`user:${verifiedUser.id}`, MAX_USER_REQS);
  if (!userLimit.allowed) {
    res.setHeader('Retry-After', String(userLimit.retryAfter));
    res.status(429).json({
      status: 'error',
      message: `Kuota sesi AI Cloud sementara penuh. Tunggu ${userLimit.retryAfter} detik atau gunakan Mode Lokal Browser (Gratis).`,
    });
    return;
  }

  if (!resolved) {
    res.status(503).json({
      status: 'missing_key',
      message: 'Mode AI Cloud sedang tidak tersedia. Silakan gunakan Mode Lokal Browser (Gratis) untuk memproses gambar.',
    });
    return;
  }

  if (activeJobs >= MAX_CONCURRENT) {
    res.setHeader('Retry-After', '5');
    res.status(503).json({
      status: 'error',
      message: 'Server AI Cloud sedang sibuk. Silakan coba beberapa detik lagi.',
    });
    return;
  }

  activeJobs += 1;
  try {
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    const rawMime = String(body.mimeType || '').trim().toLowerCase();
    const mimeType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
    if (!ALLOWED_MIMES.has(mimeType)) {
      res.status(400).json({ status: 'error', message: 'Format gambar harus JPG, PNG, atau WebP.' });
      return;
    }

    const rawBase64 = String(body.imageBase64 || '').trim().replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/, '');
    if (!rawBase64 || !/^[A-Za-z0-9+/=]+$/.test(rawBase64)) {
      res.status(400).json({ status: 'error', message: 'Data gambar base64 tidak valid.' });
      return;
    }

    const buffer = Buffer.from(rawBase64, 'base64');
    if (buffer.length <= 0 || buffer.length > MAX_IMAGE_BYTES) {
      res.status(400).json({
        status: 'error',
        message: 'Ukuran gambar melebihi batas maksimal 12 MB.',
      });
      return;
    }

    if (!hasValidImageSignature(buffer, mimeType)) {
      res.status(400).json({
        status: 'error',
        message: 'Isi file bukan gambar JPG, PNG, atau WebP asli.',
      });
      return;
    }

    const rawSubject = String(body.subjectType || 'auto').trim().toLowerCase();
    const subjectType = VALID_SUBJECTS.has(rawSubject) ? rawSubject : 'auto';
    const size = body.size === 'preview' ? 'preview' : 'auto';
    const filename =
      String(body.filename || 'image.png')
        .trim()
        .replace(/^(?:\.\.[/\\])+/, '')
        .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
        .slice(0, 120) || 'image.png';

    let bgColor = null;
    if (typeof body.bgColor === 'string' && body.bgColor.trim() && body.bgColor.trim().toLowerCase() !== 'transparent') {
      const candidate = body.bgColor.trim().startsWith('#') ? body.bgColor.trim() : '#' + body.bgColor.trim();
      if (!/^#[0-9a-fA-F]{6}$/.test(candidate)) {
        res.status(400).json({ status: 'error', message: 'Format warna background harus #RRGGBB.' });
        return;
      }
      bgColor = candidate.toLowerCase();
    }

    const isPoof = resolved.provider === 'poof';
    const form = new FormData();
    const imageBlob = new Blob([new Uint8Array(buffer)], { type: mimeType });

    if (isPoof) {
      form.append('file', imageBlob, filename);
      form.append('format', 'png');
      if (bgColor) {
        form.append('bg_color', bgColor.replace('#', ''));
      }
    } else {
      form.append('image_file', imageBlob, filename);
      form.append('size', size);
      form.append('type', subjectType);
      form.append('format', 'png');
      if (bgColor) {
        form.append('bg_color', bgColor.replace('#', ''));
      }
    }

    const upstreamUrl = isPoof
      ? 'https://api.poof.bg/v1/remove'
      : 'https://api.remove.bg/v1.0/removebg';
    const upstreamHeaders = isPoof
      ? { 'x-api-key': resolved.apiKey }
      : { 'X-Api-Key': resolved.apiKey };

    const controller = new AbortController();
    const upstreamTimer = setTimeout(() => controller.abort(), 15000);
    let upstreamRes;
    try {
      upstreamRes = await fetch(upstreamUrl, {
        method: 'POST',
        headers: upstreamHeaders,
        body: form,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(upstreamTimer);
    }

    if (!upstreamRes.ok) {
      const errText = await upstreamRes.text().catch(() => '');
      const serviceName = isPoof ? 'AI Cloud (Poof.bg)' : 'AI Cloud';
      let msg = `Layanan ${serviceName} sedang mengalami gangguan. Coba lagi nanti atau pakai Mode Lokal Browser (Gratis).`;
      if (upstreamRes.status === 401 || upstreamRes.status === 403) {
        msg = `Layanan ${serviceName} sedang tidak tersedia sementara. Silakan gunakan Mode Lokal Browser (Gratis).`;
      } else if (upstreamRes.status === 402) {
        msg = `Kuota bulanan ${serviceName} sedang habis. Gunakan Mode Lokal Browser (Gratis) untuk memproses gambar.`;
      } else if (upstreamRes.status === 429) {
        msg = `Permintaan ${serviceName} sedang padat. Tunggu sebentar lalu coba lagi.`;
      } else if (upstreamRes.status === 400) {
        msg = /foreground|identify|subject/i.test(errText)
          ? 'Objek utama tidak terdeteksi jelas oleh AI. Coba Mode Lokal Browser untuk latar polos.'
          : `Gambar tidak dapat diproses oleh ${serviceName}.`;
      }
      res.status(upstreamRes.status === 400 ? 400 : 502).json({ status: 'error', message: msg });
      return;
    }

    const outMime = String(upstreamRes.headers.get('content-type') || '').toLowerCase();
    if (outMime && !outMime.startsWith('image/')) {
      res.status(502).json({ status: 'error', message: 'Respons layanan AI tidak berupa file gambar.' });
      return;
    }

    const outBuf = Buffer.from(await upstreamRes.arrayBuffer());
    if (!outBuf.length || outBuf.length > MAX_UPSTREAM_BYTES) {
      res.status(502).json({ status: 'error', message: 'Ukuran gambar hasil AI tidak valid.' });
      return;
    }

    res.status(200).json({
      status: 'success',
      provider: resolved.provider,
      mimeType: 'image/png',
      imageBase64: outBuf.toString('base64'),
    });
  } catch (err) {
    console.error('Vercel remove-bg error:', err);
    res.status(500).json({
      status: 'error',
      message: 'Gagal memproses penghapusan latar belakang di server.',
    });
  } finally {
    activeJobs = Math.max(0, activeJobs - 1);
  }
}
