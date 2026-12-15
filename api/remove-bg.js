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

function checkAllowedOrigin(req) {
  const origin = String(req.headers.origin || '').trim();
  const host = String(req.headers.host || '').trim();
  if (!origin) return true;
  try {
    const parsed = new URL(origin);
    if (host && parsed.host === host) return true;
    if (parsed.hostname === 'alidev-fileconvert.vercel.app') return true;
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return true;
    return false;
  } catch {
    return false;
  }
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

  if (!checkAllowedOrigin(req)) {
    res.status(403).json({ status: 'error', message: 'Origin tidak diizinkan.' });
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

  if (!resolved) {
    res.status(503).json({
      status: 'missing_key',
      message: 'Mode AI Cloud sedang tidak tersedia. Silakan gunakan Mode Lokal Browser (Gratis) untuk memproses gambar.',
    });
    return;
  }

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

    const upstreamRes = await fetch(upstreamUrl, {
      method: 'POST',
      headers: upstreamHeaders,
      body: form,
    });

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

    const outBuf = Buffer.from(await upstreamRes.arrayBuffer());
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
  }
}
