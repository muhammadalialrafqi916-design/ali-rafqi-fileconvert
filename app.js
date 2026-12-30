(function () {
  'use strict';

  var SUPABASE_URL = 'https://vdugagtqchydcjoqegsh.supabase.co';
  var SUPABASE_ANON_KEY = 'sb_publishable_b67btfPJYVb7Uc2oTonFIg_XQfwr7Hy';
  var TURNSTILE_SITE_KEY = (typeof window !== 'undefined' && typeof window.ALIDEV_TURNSTILE_SITE_KEY === 'string')
    ? window.ALIDEV_TURNSTILE_SITE_KEY.trim()
    : '0x4AAAAAAGOvsUFvnpYVkFEd';
  var supabaseClient = window.supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY);

  var THEME_KEY = 'aliRafqiFileStudio.theme.v1';
  var SESSION_ONLY_KEY = 'aliRafqiFileStudio.sessionOnly.v1';
  var SESSION_ALIVE_KEY = 'aliRafqiFileStudio.sessionAlive.v1';
  var AUTH_GUARD_KEY = 'aliRafqiFileStudio.authGuard.v1';
  var PENDING_TOOL_KEY = 'aliRafqiFileStudio.pendingTool.v1';
  var DEVICE_SESSION_VER_KEY = 'aliRafqiFileStudio.sessionVersion.v1';
  var FORCE_LOGOUT_SYNC_KEY = 'aliRafqiFileStudio.forceLogout.v1';
  var AUTH_BROADCAST_CHANNEL = 'alidev_auth_sync_v1';
  var SESSION_CHECK_INTERVAL_MS = 20000;
  var PDF_WORKER_URL = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  var MAX_FILE_SIZE = 80 * 1024 * 1024;
  var MAX_TOTAL_SIZE = 200 * 1024 * 1024;
  var MAX_SHARED_FILE_SIZE = 50 * 1024 * 1024;
  var MAX_IMAGE_PIXELS = 40000000;
  var MAX_PDF_PAGES = 60;
  var AUTH_BURST_WINDOW_MS = 2 * 60 * 1000;
  var AUTH_MAX_BURST = 5;
  var AUTH_COOLDOWN_MS = 60 * 1000;
  var SHARE_COOLDOWN_MS = 15 * 1000;
  var SHARE_WINDOW_MS = 10 * 60 * 1000;
  var SHARE_MAX_WINDOW = 3;

  var turnstileWidgetId = null;
  var turnstileToken = '';
  var authAttempts = [];
  var authLockedUntil = 0;
  var shareTimestamps = [];
  var shareDedupCache = Object.create(null);
  var sessionSyncChannel = null;
  var authBroadcastChannel = null;
  var sessionCheckIntervalId = null;
  var activeSessionUserId = '';
  var activeSessionVersion = 0;
  var isForcingLogout = false;
  var isCheckingRemoteSession = false;

  function loadPersistedAuthGuard(now) {
    try {
      var raw = localStorage.getItem(AUTH_GUARD_KEY);
      if (!raw) return;
      var parsed = JSON.parse(raw);
      if (parsed && Array.isArray(parsed.attempts)) {
        authAttempts = parsed.attempts.filter(function (ts) {
          return typeof ts === 'number' && isFinite(ts) && ts > now - AUTH_BURST_WINDOW_MS;
        });
      }
      if (parsed && typeof parsed.lockedUntil === 'number' && isFinite(parsed.lockedUntil)) {
        authLockedUntil = parsed.lockedUntil > now ? parsed.lockedUntil : 0;
      }
    } catch (e) {}
  }

  function savePersistedAuthGuard() {
    try {
      localStorage.setItem(AUTH_GUARD_KEY, JSON.stringify({
        attempts: authAttempts.slice(-10),
        lockedUntil: authLockedUntil
      }));
    } catch (e) {}
  }

  function clearPersistedAuthGuard() {
    authAttempts = [];
    authLockedUntil = 0;
    try { localStorage.removeItem(AUTH_GUARD_KEY); } catch (e) {}
  }

  var toastQueue = [];
  var toastVisible = false;
  var installPromptEvent = null;
  var state = {
    authMode: 'login',
    currentUser: null,
    selectedTool: 'images',
    files: [],
    results: [],
    sharedLinks: [],
    pendingShareResult: null,
    activeShareUrl: '',
    activeShareFilename: '',
    signPdf: { pdfDocument: null, pdfFile: null, pageNumber: 1, pageCount: 0, renderToken: 0, strokes: [], signatureDataUrl: '', signatureWidth: 0, signatureHeight: 0, inkColor: '#111827', penWidth: 3, xRatio: 0.60, yRatio: 0.70, wRatio: 0.28, hRatio: 0.12, opacity: 1, includeDate: false },
    zipExtract: { archiveName: '', zipInstance: null, entries: [], currentDir: '', hideMacOs: true, folderName: '', keepSubfolders: true, skippedUnsafe: 0, totalUncompressed: 0, parseToken: 0 },
    organizePdf: { sources: [], items: [], selectedIds: {}, undoStack: [], outputMode: 'organize', extractRange: '', splitSubMode: 'single', splitChunkSize: 1, splitRanges: '', zipOutput: true, outputName: '', nextSourceSeq: 0, nextItemSeq: 0, originalSeq: 0, renderToken: 0, zoomItemId: '', zoomRenderToken: 0, dragIndex: -1, loading: false, errorMessage: '' },
    resultZipFolderFilter: '',
    processing: false,
    lastFailures: [],
    // State khusus AI Sumarice
    aiFiles: [],
    aiProcessing: false
  };

  var ALL_IMAGE_EXTENSIONS = ['jpg', 'jpeg', 'jfif', 'pjpeg', 'pjp', 'png', 'webp', 'gif', 'bmp', 'avif', 'ico', 'heic', 'heif', 'tif', 'tiff', 'svg'];
  var ALL_IMAGE_ACCEPT = 'image/*,.jpg,.jpeg,.jfif,.pjpeg,.pjp,.png,.webp,.gif,.bmp,.avif,.ico,.heic,.heif,.tif,.tiff,.svg';

  var tools = {
    images: {
      marker: 'GAMBAR', title: 'Ubah, Perkecil & Pangkas Gambar', description: 'Ubah format, perkecil ukuran (KB/MB), atau pangkas rasio semua jenis foto/gambar.',
      dropTitle: 'Tarik gambar ke sini', requirements: 'atau pilih dari perangkat · Semua format gambar · maksimal 15 file',
      accept: ALL_IMAGE_ACCEPT, extensions: ALL_IMAGE_EXTENSIONS, acceptsAllImages: true, maxFiles: 15, runLabel: 'Proses Gambar'
    },
    'remove-bg': {
      marker: 'HAPUS LATAR BELAKANG', title: 'Hapus Latar Belakang', description: 'Hilangkan latar belakang foto, logo, atau screenshot menjadi PNG transparan atau warna solid.',
      dropTitle: 'Tarik gambar atau screenshot ke sini', requirements: 'atau pilih dari perangkat · Semua format gambar · maksimal 5 file',
      accept: ALL_IMAGE_ACCEPT, extensions: ALL_IMAGE_EXTENSIONS, acceptsAllImages: true, maxFiles: 5, runLabel: 'Hapus Latar Belakang'
    },
    'pdf-images': {
      marker: 'PDF → GAMBAR', title: 'PDF ke gambar', description: 'Render halaman PDF menjadi gambar PNG atau JPG.',
      dropTitle: 'Tarik PDF ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 4 file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 4, runLabel: 'Ubah PDF ke gambar'
    },
    'pdf-word': {
      marker: 'PDF → WORD', title: 'PDF ke Word', description: 'Ubah file PDF menjadi dokumen Word yang rapi dan langsung bisa diedit di Microsoft Word, WPS Office, atau Google Docs.',
      dropTitle: 'Tarik file PDF ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 4 file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 4, runLabel: 'Ubah PDF ke Word'
    },
    'compress-pdf': {
      marker: 'KOMPRES PDF', title: 'Kompres PDF ke ukuran lebih kecil', description: 'Kecilkan ukuran PDF dengan preset kualitas atau target ukuran dalam KB.',
      dropTitle: 'Tarik PDF ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 4 file · maks. 80 MB per file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 4, runLabel: 'Kompres PDF'
    },
    'images-pdf': {
      marker: 'GAMBAR → PDF', title: 'Gambar ke PDF', description: 'Gabungkan satu atau beberapa gambar menjadi satu dokumen PDF.',
      dropTitle: 'Tarik gambar ke sini', requirements: 'atau pilih dari perangkat · Semua format gambar · maksimal 15 file',
      accept: ALL_IMAGE_ACCEPT, extensions: ALL_IMAGE_EXTENSIONS, acceptsAllImages: true, maxFiles: 15, runLabel: 'Buat PDF'
    },
    documents: {
      marker: 'DOKUMEN → PDF', title: 'Dokumen teks ke PDF', description: 'Ekspor isi TXT atau DOCX (Word) menjadi PDF.',
      dropTitle: 'Tarik dokumen ke sini', requirements: 'atau pilih dari perangkat · TXT, DOCX · maksimal 5 file',
      accept: 'text/plain,.txt,.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document', extensions: ['txt', 'docx'], maxFiles: 5, runLabel: 'Buat PDF dokumen'
    },
    'merge-pdf': {
      marker: 'GABUNG PDF', title: 'Gabungkan PDF', description: 'Satukan beberapa PDF mengikuti urutan file yang dipilih.',
      dropTitle: 'Tarik beberapa PDF ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 12 file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 12, runLabel: 'Gabungkan PDF'
    },
    'organize-pdf': {
      marker: 'ATUR & PISAH PDF', title: 'Pisah & Atur Halaman PDF', description: 'Urutkan ulang, putar, duplikat, hapus, sisipkan halaman kosong, atau pisah PDF menjadi beberapa file langsung di browser.',
      dropTitle: 'Tarik satu atau beberapa PDF ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 10 file · maks. 80 MB per file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 10, runLabel: 'Simpan PDF Hasil Atur'
    },
    'video-audio': {
      marker: 'VIDEO → AUDIO', title: 'Video ke Audio', description: 'Ekstrak suara dari MP4 menjadi format Audio (WAV) murni tanpa server.',
      dropTitle: 'Tarik video MP4 ke sini', requirements: 'atau pilih dari perangkat · MP4 · maksimal 5 file',
      accept: 'video/mp4,.mp4', extensions: ['mp4'], maxFiles: 5, runLabel: 'Ekstrak Audio WAV'
    },
    'crop-video': {
      marker: 'PANGKAS VIDEO', title: 'Pangkas Area Video (Crop)', description: 'Potong area/resolusi tampilan video MP4 atau WebM sesuai koordinat piksel.',
      dropTitle: 'Tarik video ke sini', requirements: 'atau pilih dari perangkat · MP4, WebM · maksimal 2 file',
      accept: 'video/mp4,video/webm,.mp4,.webm', extensions: ['mp4', 'webm'], maxFiles: 2, runLabel: 'Pangkas Video'
    },
    'watermark-pdf': {
      marker: 'WATERMARK PDF', title: 'Watermark ke PDF', description: 'Tambahkan tanda air teks atau gambar ke dokumen PDF langsung di perangkat secara lokal.',
      dropTitle: 'Tarik PDF ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 10 file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 10, runLabel: 'Watermark ke PDF'
    },
    'protect-pdf': {
      marker: 'LINDUNGI PDF', title: 'Lindungi PDF dengan Sandi', description: 'Enkripsi dan kunci dokumen PDF dengan kata sandi aman secara lokal di browser.',
      dropTitle: 'Tarik PDF ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 5 file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 5, runLabel: 'Kunci & Enkripsi PDF'
    },
    'unlock-pdf': {
      marker: 'UNLOCK PDF', title: 'Unlock PDF', description: 'Hapus kata sandi dari file PDF yang Anda miliki secara lokal di browser.',
      dropTitle: 'Tarik PDF terkunci ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 5 file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 5, runLabel: 'Buka Kunci PDF'
    },
    'remove-metadata': {
      marker: 'HAPUS METADATA', title: 'Hapus Metadata', description: 'Bersihkan lokasi GPS, data kamera, penulis, dan tag tersembunyi tanpa menurunkan kualitas.',
      dropTitle: 'Tarik file ke sini', requirements: 'JPG, PNG, WebP, PDF, MP4, MOV, MP3, WAV · maks. 10 file',
      accept: 'image/jpeg,image/png,image/webp,application/pdf,video/mp4,video/quicktime,audio/mpeg,audio/wav,.jpg,.jpeg,.png,.webp,.pdf,.mp4,.mov,.m4v,.mp3,.wav',
      extensions: ['jpg', 'jpeg', 'png', 'webp', 'pdf', 'mp4', 'mov', 'm4v', 'mp3', 'wav'], maxFiles: 10, runLabel: 'Hapus Metadata'
    },
    'heic-to-image': {
      marker: 'HEIC → GAMBAR', title: 'HEIC ke JPG, PNG, WebP', description: 'Ubah foto HEIC/HEIF menjadi JPG, PNG, atau WebP langsung di browser.',
      dropTitle: 'Tarik foto HEIC/HEIF ke sini', requirements: 'HEIC, HEIF (termasuk .jpg dari HP) · maksimal 10 file',
      accept: 'image/heic,image/heif,.heic,.heif,.jpg,.jpeg',
      extensions: ['heic', 'heif', 'jpg', 'jpeg'], maxFiles: 10, runLabel: 'Ubah Gambar'
    },
    'sign-pdf': {
      marker: 'TANDA TANGAN PDF', title: 'Tanda Tangani PDF', description: 'Gambar, ketik, atau unggah tanda tangan lalu tempatkan secara presisi langsung di PDF.',
      dropTitle: 'Tarik PDF ke sini', requirements: 'atau pilih dari perangkat · PDF · maksimal 1 file',
      accept: 'application/pdf,.pdf', extensions: ['pdf'], maxFiles: 1, runLabel: 'Simpan PDF Bertanda Tangan'
    },
    'image-to-text': {
      marker: 'SCAN TEKS', title: 'Scan Teks dari Gambar', description: 'Ambil dan ekstrak tulisan dari foto atau tangkapan layar secara lokal di perangkat.',
      dropTitle: 'Tarik gambar teks ke sini', requirements: 'atau pilih dari perangkat · Semua format gambar · maksimal 5 file',
      accept: ALL_IMAGE_ACCEPT, extensions: ALL_IMAGE_EXTENSIONS, acceptsAllImages: true, maxFiles: 5, runLabel: 'Scan & Ambil Teks'
    },
    'create-zip': {
      marker: 'BUAT ZIP', title: 'Buat File ZIP (Semua Tipe File)', description: 'Satukan APK, foto kualitas tinggi, audio/musik, video, PDF, atau dokumen apa pun menjadi satu arsip ZIP.',
      dropTitle: 'Tarik file apa saja ke sini', requirements: 'atau pilih dari perangkat · Semua jenis file (APK, gambar, musik, video, dokumen, dll.) · maks. 30 file',
      accept: '*', extensions: ['*'], maxFiles: 30, runLabel: 'Buat File ZIP'
    },
    'extract-zip': {
      marker: 'EKSTRAK ZIP', title: 'Buka & Ekstrak File ZIP', description: 'Lihat semua file di dalam arsip ZIP, lalu unduh satu per satu atau unduh semua file sekaligus.',
      dropTitle: 'Tarik file ZIP ke sini', requirements: 'atau pilih dari perangkat · Format ZIP · maksimal 1 file arsip',
      accept: '.zip,application/zip,application/x-zip-compressed', extensions: ['zip'], maxFiles: 1, runLabel: 'Unduh Semua File'
    }
  };

  var el = {};

  document.addEventListener('DOMContentLoaded', function () {
    cacheElements();
    syncSaweriaSupportLink();
    updateVideoStudioCardVisibility();
    window.addEventListener('resize', updateVideoStudioCardVisibility);
    initializeTheme();
    bindAuthEvents();
    bindStudioEvents();
    bindAiSummarizeEvents();
    configurePdfWorker();
    initializePwa();
    captureRequestedToolOnBoot();
    checkPendingPwaShareOnBoot();
    initializeApplication();
  });

  function isValidToolName(toolName) {
    return typeof toolName === 'string' && Object.prototype.hasOwnProperty.call(tools, toolName);
  }

  function captureRequestedToolOnBoot() {
    try {
      var u = new URL(window.location.href);
      var reqTool = String(u.searchParams.get('tool') || '').trim();
      if (reqTool && isValidToolName(reqTool)) {
        localStorage.setItem(PENDING_TOOL_KEY, JSON.stringify({ tool: reqTool, at: Date.now() }));
      }
    } catch (e) {}
  }

  function consumePendingRequestedTool() {
    var chosen = '';
    try {
      var u = new URL(window.location.href);
      var urlTool = String(u.searchParams.get('tool') || '').trim();
      if (urlTool && isValidToolName(urlTool)) {
        chosen = urlTool;
        u.searchParams.delete('tool');
        window.history.replaceState({}, document.title, u.pathname + u.search + u.hash);
      }
    } catch (e) {}
    try {
      var raw = localStorage.getItem(PENDING_TOOL_KEY);
      localStorage.removeItem(PENDING_TOOL_KEY);
      if (!chosen && raw) {
        var parsed = JSON.parse(raw);
        if (parsed && isValidToolName(parsed.tool) && (Date.now() - Number(parsed.at || 0)) < 15 * 60 * 1000) {
          chosen = parsed.tool;
        }
      }
    } catch (e) {}
    return chosen || 'images';
  }

  function focusRequestedToolIfAny(toolName) {
    if (!toolName || toolName === 'images') return;
    setTimeout(function () {
      var target = document.querySelector('#converter-view .workbench') || document.querySelector('.workbench');
      if (target && typeof target.scrollIntoView === 'function') {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }, 120);
  }

  function isDesktopVideoStudioSupported() {
    var width = window.innerWidth || document.documentElement.clientWidth || 1280;
    if (width < 900) return false;
    var ua = String(navigator.userAgent || '');
    var platform = String(navigator.platform || '');
    var touch = Number(navigator.maxTouchPoints || 0);
    var uaData = navigator.userAgentData || null;
    if (uaData && uaData.mobile === true) return false;
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet|CrOS/i.test(ua)) {
      return false;
    }
    if (window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
      return false;
    }
    var platformHint = (uaData && uaData.platform) ? String(uaData.platform) : platform;
    var isWindows = /^Win/i.test(platformHint) || /\bWindows NT\b/i.test(ua);
    var isMac = (/^Mac/i.test(platformHint) || /\bMacintosh|Mac OS X\b/i.test(ua)) && touch <= 1;
    if (!isWindows && !isMac) {
      return false;
    }
    if (/Edg\/|EdgA\/|EdgiOS\/|OPR\/|Opera\/|Vivaldi\/|YaBrowser\/|SamsungBrowser\/|UCBrowser\/|DuckDuckGo\/|Firefox\/|FxiOS\/|Brave\//i.test(ua)) {
      return false;
    }
    if (uaData && Array.isArray(uaData.brands) && uaData.brands.length > 0) {
      var hasGoogleChromeBrand = uaData.brands.some(function (entry) {
        return entry && entry.brand === 'Google Chrome';
      });
      if (!hasGoogleChromeBrand) return false;
    } else if (!/Chrome\/\d+/i.test(ua) || /Chromium\//i.test(ua)) {
      return false;
    }
    return true;
  }

  function updateVideoStudioCardVisibility() {
    var supported = isDesktopVideoStudioSupported();
    ['video-studio-card', 'nav-video-studio-btn'].forEach(function (id) {
      var node = document.getElementById(id);
      if (!node) return;
      node.hidden = !supported;
      node.setAttribute('aria-hidden', supported ? 'false' : 'true');
    });
  }

  function cacheElements() {
    [
      'auth-screen', 'studio-shell', 'auth-form', 'auth-kicker', 'auth-heading', 'auth-message',
      'auth-submit', 'auth-submit-label', 'switch-auth-mode', 'switch-copy', 'display-name', 'username', 'password',
      'auth-website', 'auth-turnstile', 'google-signin-btn', 'google-signin-label',
      'share-pending-auth-banner', 'share-pending-auth-text', 'share-received-banner', 'share-received-title', 'share-received-detail', 'share-switch-removebg', 'share-dismiss-banner',
      'remember-device', 'theme-toggle', 'open-history', 'history-count', 'open-settings', 'profile-avatar', 'profile-name',
      'welcome-name', 'settings-avatar', 'settings-name', 'settings-username', 'logout-button', 'delete-local-data',
      'file-picker', 'drop-zone', 'drop-title', 'file-requirements', 'choose-files', 'selected-files', 'selected-file-count',
      'file-list', 'clear-files', 'active-tool-marker', 'workbench-title', 'workbench-description', 'conversion-options',
      'run-conversion', 'run-label', 'work-status', 'progress-wrap', 'progress-label', 'progress-value', 'progress-bar',
      'results-section', 'result-list', 'download-all', 'save-all-gdrive', 'saweria-support-link', 'pwa-ios-dialog',
      'history-dialog', 'history-list', 'shared-links-history-list', 'clear-history', 'settings-dialog', 'global-toast',
      'share-link-dialog', 'share-create-controls', 'share-expiry-select', 'create-share-link', 'share-link-result', 'share-file-name', 'share-expiry-display', 'share-link-input', 'share-qr-code', 'native-share-link', 'copy-share-link', 'download-qr-png', 'share-link-status',
      'gdrive-dialog', 'open-gdrive-modal', 'launch-gdrive-picker', 'gdrive-picker-status', 'gdrive-link-input', 'fetch-gdrive-file',
      // Elemen UI Navigasi Tampilan & AI Sumarice
      'converter-workspace-view', 'ai-summarize-view', 'nav-converter-btn', 'nav-results-btn', 'nav-ai-summarize-btn', 'nav-video-studio-btn',
      'ai-drop-zone', 'ai-file-picker', 'ai-choose-files', 'ai-selected-files', 'ai-selected-file-count', 'ai-list',
      'ai-clear-files', 'ai-mode-select', 'ai-question-wrapper', 'ai-custom-question', 'run-ai-summarize', 'ai-run-label',
      'ai-work-status', 'ai-progress-wrap', 'ai-progress-label', 'ai-progress-value', 'ai-progress-bar',
      'ai-results-section', 'copy-ai-output', 'ai-output-box'
    ].forEach(function (id) { el[id] = document.getElementById(id); });
  }

  function initializeTurnstileIfConfigured() {
    if (!TURNSTILE_SITE_KEY || !el['auth-turnstile']) return;
    el['auth-turnstile'].hidden = false;
    var renderWidget = function () {
      if (!window.turnstile || turnstileWidgetId !== null) return;
      turnstileWidgetId = window.turnstile.render(el['auth-turnstile'], {
        sitekey: TURNSTILE_SITE_KEY,
        theme: 'auto',
        callback: function (token) { turnstileToken = token || ''; },
        'expired-callback': function () { turnstileToken = ''; },
        'error-callback': function () {
          turnstileToken = '';
          setAuthMessage('Verifikasi keamanan gagal dimuat. Coba muat ulang halaman atau matikan pemblokir iklan sebentar.');
        }
      });
    };
    if (window.turnstile) {
      renderWidget();
      return;
    }
    var script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.defer = true;
    script.onload = renderWidget;
    script.onerror = function () {
      turnstileToken = '';
      setAuthMessage('Verifikasi keamanan tidak bisa dimuat. Pastikan koneksi internet Anda lancar ya.');
    };
    document.head.appendChild(script);
  }

  function resetTurnstileWidget() {
    turnstileToken = '';
    if (window.turnstile && turnstileWidgetId !== null) {
      try { window.turnstile.reset(turnstileWidgetId); } catch (e) {}
    }
  }

  function syncSaweriaSupportLink() {
    var linkEl = el['saweria-support-link'];
    if (!linkEl) return;
    var rawUrl = (typeof window !== 'undefined' && typeof window.ALIDEV_SAWERIA_URL === 'string')
      ? window.ALIDEV_SAWERIA_URL.trim()
      : '';
    if (/^https:\/\/(www\.)?saweria\.co\/[a-zA-Z0-9._-]{2,64}\/?$/i.test(rawUrl)) {
      linkEl.href = rawUrl;
    }
  }

  function consumeOAuthRedirectErrorIfAny() {
    try {
      var u = new URL(window.location.href);
      var qErr = u.searchParams.get('error_description') || u.searchParams.get('error');
      var hParams = new URLSearchParams((u.hash || '').replace(/^#/, ''));
      var hErr = hParams.get('error_description') || hParams.get('error');
      var rawErr = qErr || hErr;
      if (rawErr) {
        setAuthMessage('Proses masuk Google dibatalkan atau gagal: ' + String(rawErr).slice(0, 140), false);
        u.searchParams.delete('error');
        u.searchParams.delete('error_description');
        u.searchParams.delete('error_code');
        window.history.replaceState({}, document.title, u.pathname + u.search);
      }
    } catch (e) {}
  }

  async function initializeApplication() {
    loadPersistedAuthGuard(Date.now());
    initializeTurnstileIfConfigured();
    preloadGoogleDrivePicker();
    consumeOAuthRedirectErrorIfAny();
    initCrossTabLogoutListeners();
    if (supabaseClient && supabaseClient.auth && typeof supabaseClient.auth.onAuthStateChange === 'function') {
      supabaseClient.auth.onAuthStateChange(function (eventName, session) {
        if (eventName === 'SIGNED_OUT') {
          if (state.currentUser && !isForcingLogout) {
            performLocalForceLogout('Sesi Anda telah keluar.');
          }
          return;
        }
        if ((eventName === 'SIGNED_IN' || eventName === 'TOKEN_REFRESHED') && session && session.user && !state.currentUser && !isForcingLogout) {
          restoreSession().catch(function () {});
        }
      });
    }
    try {
      await restoreSession();
    } catch (error) {
      console.error(error);
      setAuthMessage('Gagal memuat sesi online.');
    }
  }

  function configurePdfWorker() {
    if (window.pdfjsLib) {
      window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDF_WORKER_URL;
    }
  }

  function initializeTheme() {
    var savedTheme = safeStorageGet(THEME_KEY);
    var shouldUseDark = savedTheme === 'dark' || (!savedTheme && window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.body.classList.toggle('dark-theme', shouldUseDark);
  }

  function bindAuthEvents() {
    if (el['google-signin-btn']) {
      el['google-signin-btn'].addEventListener('click', function () {
        signInWithGoogle();
      });
    }

    var showPassBtn = document.querySelector('.show-password');
    if (showPassBtn) {
      showPassBtn.addEventListener('click', function () {
        var willShow = el.password.type === 'password';
        el.password.type = willShow ? 'text' : 'password';
        this.textContent = willShow ? 'Sembunyi' : 'Tampil';
      });
    }

    if (el['switch-auth-mode']) {
      el['switch-auth-mode'].addEventListener('click', function () {
        setAuthMode(state.authMode === 'login' ? 'register' : 'login');
      });
    }

    if (el.username) {
      el.username.addEventListener('input', function () { this.removeAttribute('aria-invalid'); });
    }
    if (el.password) {
      el.password.addEventListener('input', function () { this.removeAttribute('aria-invalid'); });
    }

    if (el['auth-form']) {
      el['auth-form'].addEventListener('submit', function (event) {
        event.preventDefault();
        submitAuthForm();
      });
    }
  }

  async function signInWithGoogle() {
    var btn = el['google-signin-btn'];
    var lbl = el['google-signin-label'];
    setAuthMessage('');
    if (btn) btn.disabled = true;
    if (lbl) lbl.textContent = 'Menghubungkan ke Google…';

    try {
      applyRememberDevicePreference();
      var redirectUrl = window.location.origin + window.location.pathname;
      var oauthResp = await supabaseClient.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectUrl,
          queryParams: {
            prompt: 'select_account'
          }
        }
      });
      if (oauthResp && oauthResp.error) {
        throw oauthResp.error;
      }
    } catch (err) {
      console.error(err);
      if (btn) btn.disabled = false;
      if (lbl) lbl.textContent = 'Lanjutkan dengan Google';
      var raw = String((err && err.message) || '');
      if (/provider is not enabled|unsupported provider/i.test(raw)) {
        setAuthMessage('Login Google sedang belum aktif. Silakan coba masuk dengan email atau coba beberapa saat lagi.');
      } else {
        setAuthMessage(raw || 'Gagal masuk lewat Google. Coba lagi sebentar ya.');
      }
    }
  }

  function bindStudioEvents() {
    if (el['theme-toggle']) {
      el['theme-toggle'].addEventListener('click', function () {
        var isDark = document.body.classList.toggle('dark-theme');
        safeStorageSet(THEME_KEY, isDark ? 'dark' : 'light');
      });
    }

    document.querySelectorAll('.tool-card[data-tool]').forEach(function (button) {
      button.addEventListener('click', function () { selectTool(this.dataset.tool); });
    });

    if (el['nav-converter-btn']) {
      el['nav-converter-btn'].addEventListener('click', function () {
        switchView('converter');
        var target = document.getElementById('tools-section');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    if (el['nav-results-btn']) {
      el['nav-results-btn'].addEventListener('click', function () {
        switchView('converter');
        if (!state.results.length) {
          showToast('Belum ada hasil konversi untuk ditampilkan.', 'info');
          return;
        }
        var target = document.getElementById('results-section');
        if (target) target.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }

    if (el['nav-ai-summarize-btn']) {
      el['nav-ai-summarize-btn'].addEventListener('click', function () {
        switchView('ai');
      });
    }

    if (el['choose-files']) {
      el['choose-files'].addEventListener('click', function (event) {
        event.stopPropagation();
        el['file-picker'].click();
      });
    }
    if (el['drop-zone']) {
      el['drop-zone'].addEventListener('click', function (event) {
        if (event.target.closest('button')) return;
        el['file-picker'].click();
      });
      el['drop-zone'].addEventListener('keydown', function (event) {
        if (state.processing) return;
        if (event.key === 'Enter' || event.key === ' ') {
          if (event.target && event.target.closest('button')) return;
          event.preventDefault();
          el['file-picker'].click();
        }
      });
      ['dragenter', 'dragover'].forEach(function (evtName) {
        el['drop-zone'].addEventListener(evtName, function (event) {
          event.preventDefault();
          if (!state.processing) el['drop-zone'].classList.add('is-dragging');
        });
      });
      ['dragleave', 'drop'].forEach(function (evtName) {
        el['drop-zone'].addEventListener(evtName, function (event) {
          event.preventDefault();
          el['drop-zone'].classList.remove('is-dragging');
        });
      });
      el['drop-zone'].addEventListener('drop', function (event) {
        if (state.processing) return;
        if (event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files.length) {
          addFiles(Array.prototype.slice.call(event.dataTransfer.files));
        }
      });
    }
    if (el['file-picker']) {
      el['file-picker'].addEventListener('change', function () {
        var inputEl = this;
        var picked = Array.prototype.slice.call(inputEl.files || []);
        var snapshotPromises = addFiles(picked);
        var cleared = false;
        var clearInput = function () {
          if (cleared) return;
          cleared = true;
          try { inputEl.value = ''; } catch (e) {}
        };
        if (snapshotPromises && snapshotPromises.length) {
          var timer = setTimeout(clearInput, 4000);
          Promise.all(snapshotPromises).then(function () {
            clearTimeout(timer);
            clearInput();
          }, function () {
            clearTimeout(timer);
            clearInput();
          });
        } else {
          clearInput();
        }
      });
    }

    if (el['open-gdrive-modal']) {
      el['open-gdrive-modal'].addEventListener('click', function (event) {
        event.stopPropagation();
        handleGoogleDriveButtonClick({ fromDialog: false });
      });
    }
    if (el['launch-gdrive-picker']) {
      el['launch-gdrive-picker'].addEventListener('click', function () {
        handleGoogleDriveButtonClick({ fromDialog: true });
      });
    }
    if (el['fetch-gdrive-file']) {
      el['fetch-gdrive-file'].addEventListener('click', handleGoogleDriveImport);
    }

    if (el['file-list']) {
      el['file-list'].addEventListener('click', function (event) {
        var removeButton = event.target.closest('[data-remove-file]');
        if (!removeButton || state.processing) return;
        var removeIdx = Number(removeButton.dataset.removeFile);
        var removedFile = state.files[removeIdx];
        if (removedFile) {
          var remKey = getFilePreviewCacheKey(removedFile);
          var remEntry = filePreviewCache[remKey];
          if (remEntry && remEntry.url && remEntry.revoke) {
            try { URL.revokeObjectURL(remEntry.url); } catch (e) {}
          }
          delete filePreviewCache[remKey];
        }
        state.files.splice(removeIdx, 1);
        if (state.selectedTool === 'sign-pdf') clearSignPdfPreview();
        if (state.selectedTool === 'extract-zip') clearZipExtractState();
        if (state.selectedTool === 'organize-pdf') removeOrganizePdfSourceByFile(removedFile);
        renderFiles();
        setStatus(state.files.length ? 'File diperbarui. Siap diproses.' : 'Pilih file untuk memulai.');
      });
    }

    if (el['clear-files']) {
      el['clear-files'].addEventListener('click', function () {
        if (state.processing) return;
        clearFiles();
        clearResults(); 
        setStatus('Menunggu file...');
      });
    }

    if (el['run-conversion']) el['run-conversion'].addEventListener('click', runConversion);
    if (el['open-history']) el['open-history'].addEventListener('click', openHistory);
    document.querySelectorAll('[data-close-dialog]').forEach(function (button) {
      button.addEventListener('click', function () { this.closest('dialog').close(); });
    });
    if (el['clear-history']) el['clear-history'].addEventListener('click', clearHistory);
    document.querySelectorAll('[data-history-tab]').forEach(function (button) {
      button.addEventListener('click', function () { setHistoryTab(this.dataset.historyTab); });
    });
    if (el['history-dialog']) el['history-dialog'].addEventListener('click', handleHistoryDialogClick);
    if (el['create-share-link']) el['create-share-link'].addEventListener('click', createShareLinkForPendingResult);
    if (el['native-share-link']) el['native-share-link'].addEventListener('click', nativeShareCurrentLink);
    if (el['copy-share-link']) el['copy-share-link'].addEventListener('click', copyCurrentShareLink);
    if (el['download-qr-png']) el['download-qr-png'].addEventListener('click', downloadCurrentQrPng);
    if (el['open-settings']) el['open-settings'].addEventListener('click', function () { el['settings-dialog'].showModal(); });
    if (el['logout-button']) el['logout-button'].addEventListener('click', logout);
    if (el['delete-local-data']) el['delete-local-data'].addEventListener('click', deleteAllLocalData);
    if (el['download-all']) el['download-all'].addEventListener('click', downloadAllResults);
    if (el['save-all-gdrive']) el['save-all-gdrive'].addEventListener('click', saveAllResultsToGoogleDrive);
    if (el['share-dismiss-banner']) {
      el['share-dismiss-banner'].addEventListener('click', function () {
        if (el['share-received-banner']) el['share-received-banner'].hidden = true;
      });
    }
    if (el['share-switch-removebg']) {
      el['share-switch-removebg'].addEventListener('click', function () {
        selectTool('remove-bg', true);
        if (el['share-received-banner']) el['share-received-banner'].hidden = true;
      });
    }
    
    if (el['result-list']) {
      el['result-list'].addEventListener('click', async function (event) {
        var downloadBtn = event.target.closest('[data-download-result]');
        if (downloadBtn) {
          var index = Number(downloadBtn.dataset.downloadResult);
          var result = state.results[index];
          if (!result) return;
          downloadBlob(result.blob, result.filename);
          saveToHistory(result);
          return;
        }

        var copyBtn = event.target.closest('[data-copy-result]');
        if (copyBtn) {
          var index = Number(copyBtn.dataset.copyResult);
          var result = state.results[index];
          if (!result) return;

          if (result.blob.type.startsWith('image/')) {
            if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
              showToast('Clipboard tidak didukung di browser ini.', 'error');
              return;
            }
            try {
              var pngBlobPromise = loadImageFromUrl(result.previewUrl).then(function (img) {
                var canvas = document.createElement('canvas');
                canvas.width = img.naturalWidth || img.width;
                canvas.height = img.naturalHeight || img.height;
                var ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0);
                return new Promise(function (resolve, reject) {
                  canvas.toBlob(function (b) {
                    if (b) resolve(b);
                    else reject(new Error('Canvas conversion failed'));
                  }, 'image/png');
                });
              });
              var item = new ClipboardItem({ 'image/png': pngBlobPromise });
              await navigator.clipboard.write([item]);
              showToast('Gambar berhasil disalin ke clipboard!', 'success');
            } catch (err) {
              showToast('Gagal menyalin gambar.', 'error');
            }
          } else {
            try {
              var textContent = (typeof result.textContent === 'string') ? result.textContent : await result.blob.text();
              await navigator.clipboard.writeText(textContent);
              showToast('Teks dokumen berhasil disalin!', 'success');
            } catch (err) {
              showToast('Gagal menyalin teks.', 'error');
            }
          }
          return;
        }

        var shareBtn = event.target.closest('[data-share-result]');
        if (shareBtn) {
          var index = Number(shareBtn.dataset.shareResult);
          var result = state.results[index];
          await shareResultViaDevice(result);
          return;
        }

        var createLinkBtn = event.target.closest('[data-create-share-link]');
        if (createLinkBtn) {
          try {
            var shareIndex = Number(createLinkBtn.dataset.createShareLink);
            openShareDialogForResult(state.results[shareIndex]);
          } catch (err) {
            showToast('Gagal membuka dialog berbagi: ' + getErrorMessage(err), 'error');
          }
          return;
        }

        var saveDriveBtn = event.target.closest('[data-save-gdrive]');
        if (saveDriveBtn) {
          var driveIdx = Number(saveDriveBtn.dataset.saveGdrive);
          await saveResultToGoogleDrive(driveIdx, saveDriveBtn);
          return;
        }
      });
    }
  }

  function switchView(viewName) {
    var isAi = viewName === 'ai';
    if (el['converter-workspace-view']) el['converter-workspace-view'].hidden = isAi;
    if (el['ai-summarize-view']) el['ai-summarize-view'].hidden = !isAi;

    if (el['nav-converter-btn']) el['nav-converter-btn'].classList.toggle('is-active', !isAi);
    if (el['nav-results-btn']) el['nav-results-btn'].classList.remove('is-active');
    if (el['nav-ai-summarize-btn']) el['nav-ai-summarize-btn'].classList.toggle('is-active', isAi);
  }

  function bindAiSummarizeEvents() {
    if (el['ai-choose-files'] && el['ai-file-picker']) {
      el['ai-choose-files'].addEventListener('click', function (e) {
        e.stopPropagation();
        el['ai-file-picker'].click();
      });
    }

    if (el['ai-drop-zone'] && el['ai-file-picker']) {
      el['ai-drop-zone'].addEventListener('click', function (e) {
        if (e.target.closest('button')) return;
        el['ai-file-picker'].click();
      });
      el['ai-drop-zone'].addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          el['ai-file-picker'].click();
        }
      });
      ['dragenter', 'dragover'].forEach(function (evtName) {
        el['ai-drop-zone'].addEventListener(evtName, function (e) {
          e.preventDefault();
          if (!state.aiProcessing) el['ai-drop-zone'].classList.add('is-dragging');
        });
      });
      ['dragleave', 'drop'].forEach(function (evtName) {
        el['ai-drop-zone'].addEventListener(evtName, function (e) {
          e.preventDefault();
          el['ai-drop-zone'].classList.remove('is-dragging');
        });
      });
      el['ai-drop-zone'].addEventListener('drop', function (e) {
        if (state.aiProcessing) return;
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
          addAiFiles(Array.prototype.slice.call(e.dataTransfer.files));
        }
      });
      el['ai-file-picker'].addEventListener('change', function () {
        addAiFiles(Array.prototype.slice.call(this.files));
        this.value = '';
      });
    }

    if (el['ai-clear-files']) {
      el['ai-clear-files'].addEventListener('click', function () {
        if (state.aiProcessing) return;
        state.aiFiles = [];
        renderAiFiles();
        if (el['ai-output-box']) {
          el['ai-output-box'].textContent = '';
          delete el['ai-output-box'].dataset.rawText;
        }
        if (el['ai-results-section']) el['ai-results-section'].hidden = true;
        setAiStatus('Pilih file PDF atau gambar untuk memulai.');
      });
    }

    if (el['ai-mode-select']) {
      el['ai-mode-select'].addEventListener('change', function () {
        var isQa = this.value === 'qa';
        if (el['ai-question-wrapper']) el['ai-question-wrapper'].hidden = !isQa;
      });
    }

    if (el['run-ai-summarize']) {
      el['run-ai-summarize'].addEventListener('click', runAiSummarize);
    }

    if (el['copy-ai-output']) {
      el['copy-ai-output'].addEventListener('click', async function () {
        var box = el['ai-output-box'];
        var text = box ? (box.dataset.rawText || box.textContent || '') : '';
        if (!text) return;
        try {
          await copyTextToClipboard(text);
          showToast('Ringkasan AI berhasil disalin!', 'success');
        } catch (err) {
          showToast('Gagal menyalin teks.', 'error');
        }
      });
    }
  }

  function addAiFiles(newFiles) {
    if (state.aiProcessing) return;
    var added = 0;
    newFiles.forEach(function (file) {
      if (state.aiFiles.length >= 5) {
        showToast('Maksimal 5 file untuk AI Sumarice.', 'error');
        return;
      }
      var ext = file.name.split('.').pop().toLowerCase();
      if (['pdf', 'jpg', 'jpeg', 'png', 'webp'].indexOf(ext) === -1) {
        showToast('Format file ' + ext.toUpperCase() + ' tidak didukung untuk AI.', 'error');
        return;
      }
      state.aiFiles.push(file);
      added++;
    });

    if (added > 0) {
      renderAiFiles();
      setAiStatus(state.aiFiles.length + ' file siap dianalisis oleh AI.');
    }
  }

  function renderAiFiles() {
    if (!el['ai-selected-files'] || !el['run-ai-summarize'] || !el['ai-selected-file-count'] || !el['ai-list']) return;
    el['ai-selected-files'].hidden = !state.aiFiles.length;
    el['run-ai-summarize'].disabled = !state.aiFiles.length;
    if (el['ai-clear-files']) el['ai-clear-files'].disabled = !state.aiFiles.length;
    el['ai-selected-file-count'].textContent = state.aiFiles.length + ' File Dipilih';
    el['ai-list'].replaceChildren();

    state.aiFiles.forEach(function (file, index) {
      var li = document.createElement('li');
      var thumbEl = createFilePreviewElement(file, false);
      var metaDiv = document.createElement('div');
      metaDiv.className = 'file-detail';
      var nameSpan = document.createElement('span'); nameSpan.className = 'file-name'; nameSpan.textContent = file.name;
      var sizeSpan = document.createElement('span'); sizeSpan.className = 'file-size'; sizeSpan.textContent = formatBytes(file.size);
      metaDiv.append(nameSpan, sizeSpan);
      var removeBtn = document.createElement('button'); removeBtn.className = 'remove-file';
      removeBtn.type = 'button';
      removeBtn.innerHTML = '&times;';
      removeBtn.addEventListener('click', function () {
        if (state.aiProcessing) return;
        state.aiFiles.splice(index, 1);
        renderAiFiles();
        if (!state.aiFiles.length) {
          if (el['ai-output-box']) {
            el['ai-output-box'].textContent = '';
            delete el['ai-output-box'].dataset.rawText;
          }
          if (el['ai-results-section']) el['ai-results-section'].hidden = true;
        }
        setAiStatus(state.aiFiles.length ? 'File diperbarui.' : 'Pilih file PDF atau gambar untuk memulai.');
      });
      li.append(thumbEl, metaDiv, removeBtn);
      el['ai-list'].append(li);
    });
  }

  function setAiStatus(msg, isError) {
    if (!el['ai-work-status']) return;
    el['ai-work-status'].textContent = msg;
    el['ai-work-status'].classList.toggle('is-error', Boolean(isError));
  }

  function updateAiProgress(percent, label) {
    var p = Math.max(0, Math.min(100, Math.round(percent)));
    if (el['ai-progress-bar']) el['ai-progress-bar'].style.width = p + '%';
    if (el['ai-progress-value']) el['ai-progress-value'].textContent = p + '%';
    if (label && el['ai-progress-label']) el['ai-progress-label'].textContent = label;
  }

  var AI_SUMMARIZE_ENDPOINT = (typeof window !== 'undefined' && window.ALIDEV_AI_ENDPOINT)
    ? window.ALIDEV_AI_ENDPOINT
    : 'https://script.google.com/macros/s/AKfycbzCfdgmWPEQw4mcA00bvdASZgs8K_wiYXud1BGBfJ_tigZYLMVFkcCNwmWbtMn1IWkM/exec';

  function isSafeEndpointUrl(url) {
    var val = String(url || '').trim();
    return val.indexOf('https://') === 0 || (val.indexOf('/') === 0 && val.indexOf('//') !== 0);
  }

  function getAiFileMimeType(file) {
    if (file.type) return file.type;
    var ext = (file.name.split('.').pop() || '').toLowerCase();
    if (ext === 'pdf') return 'application/pdf';
    if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
    if (ext === 'png') return 'image/png';
    if (ext === 'webp') return 'image/webp';
    return 'application/octet-stream';
  }

  function sanitizeAiErrorMessage(msg) {
    var text = String(msg || '');
    if (!text) return 'Belum berhasil diproses. Coba lagi sebentar ya.';
    if (/https?:\/\/|key=|Exception:|Timeout|Failed to fetch|NetworkError/i.test(text)) {
      if (/timeout/i.test(text)) {
        return 'Server lagi lambat merespons. Coba kirim ulang sebentar lagi ya.';
      }
      return 'Koneksi lagi terganggu. Coba lagi sebentar ya.';
    }
    return text;
  }

  async function compressImageForAi(file) {
    var dataUrl = await readFileAsDataUrl(file);
    var img = await loadImageFromUrl(dataUrl);
    var maxDim = 1024;
    var w = img.naturalWidth || img.width;
    var h = img.naturalHeight || img.height;

    if (w <= maxDim && h <= maxDim && file.size <= 350 * 1024) {
      return {
        mimeType: getAiFileMimeType(file),
        base64: String(dataUrl).split(',')[1] || ''
      };
    }

    var scale = Math.min(1, maxDim / Math.max(w, h));
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(w * scale));
    canvas.height = Math.max(1, Math.round(h * scale));
    var ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        mimeType: getAiFileMimeType(file),
        base64: String(dataUrl).split(',')[1] || ''
      };
    }
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    var compressedUrl = canvas.toDataURL('image/jpeg', 0.78);
    canvas.width = 0;
    canvas.height = 0;
    return {
      mimeType: 'image/jpeg',
      base64: String(compressedUrl).split(',')[1] || ''
    };
  }

  function escapeAiHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function renderAiMarkdown(markdown) {
    var escaped = escapeAiHtml(markdown || '').replace(/\r\n/g, '\n');
    var lines = escaped.split('\n');
    var html = [];
    var inUl = false;
    var inOl = false;

    function formatInline(text) {
      return text
        .replace(/`([^`]+)`/g, '<code style="background:rgba(128,128,128,0.18);padding:2px 5px;border-radius:4px;font-family:monospace;font-size:0.9em;">$1</code>')
        .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
        .replace(/\*([^*]+)\*/g, '<em>$1</em>');
    }

    function closeLists() {
      if (inUl) { html.push('</ul>'); inUl = false; }
      if (inOl) { html.push('</ol>'); inOl = false; }
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) {
        closeLists();
        continue;
      }

      var h3 = line.match(/^###\s+(.+)$/);
      var h2 = line.match(/^##\s+(.+)$/);
      var h1 = line.match(/^#\s+(.+)$/);
      var ul = line.match(/^[-*•]\s+(.+)$/);
      var ol = line.match(/^\d+\.\s+(.+)$/);

      if (h3) {
        closeLists();
        html.push('<h4 style="margin:14px 0 6px;font-size:1rem;font-weight:700;">' + formatInline(h3[1]) + '</h4>');
      } else if (h2) {
        closeLists();
        html.push('<h3 style="margin:16px 0 8px;font-size:1.08rem;font-weight:700;">' + formatInline(h2[1]) + '</h3>');
      } else if (h1) {
        closeLists();
        html.push('<h2 style="margin:16px 0 8px;font-size:1.18rem;font-weight:800;">' + formatInline(h1[1]) + '</h2>');
      } else if (ul) {
        if (inOl) { html.push('</ol>'); inOl = false; }
        if (!inUl) { html.push('<ul style="margin:6px 0 10px 20px;padding:0;list-style:disc;">'); inUl = true; }
        html.push('<li style="margin:4px 0;">' + formatInline(ul[1]) + '</li>');
      } else if (ol) {
        if (inUl) { html.push('</ul>'); inUl = false; }
        if (!inOl) { html.push('<ol style="margin:6px 0 10px 20px;padding:0;list-style:decimal;">'); inOl = true; }
        html.push('<li style="margin:4px 0;">' + formatInline(ol[1]) + '</li>');
      } else if (/^---+$/.test(line)) {
        closeLists();
        html.push('<hr style="border:none;border-top:1px solid var(--border-color);margin:12px 0;">');
      } else {
        closeLists();
        html.push('<p style="margin:6px 0;">' + formatInline(line) + '</p>');
      }
    }

    closeLists();
    return html.join('');
  }

  // Logika Utama Pemrosesan AI Sumarice (Kirim file langsung ke Gemini AI via Backend Proxy)
  async function runAiSummarize() {
    if (state.aiProcessing || !state.aiFiles.length) return;
    if (!state.currentUser || !state.currentUser.id) {
      showToast('Masuk ke akun terlebih dahulu untuk menggunakan AI Sumarice.', 'error');
      return;
    }
    if (!isSafeEndpointUrl(AI_SUMMARIZE_ENDPOINT)) {
      showToast('Konfigurasi endpoint AI tidak valid.', 'error');
      return;
    }

    state.aiProcessing = true;
    if (el['run-ai-summarize']) el['run-ai-summarize'].disabled = true;
    if (el['ai-clear-files']) el['ai-clear-files'].disabled = true;
    if (el['ai-progress-wrap']) el['ai-progress-wrap'].hidden = false;
    if (el['ai-results-section']) el['ai-results-section'].hidden = true;

    var mode = el['ai-mode-select'] ? el['ai-mode-select'].value : 'summary';
    var customQuestion = el['ai-custom-question'] ? el['ai-custom-question'].value.trim().slice(0, 1000) : '';

    try {
      var sessionCheck = await supabaseClient.auth.getSession();
      var activeSession = sessionCheck && sessionCheck.data ? sessionCheck.data.session : null;
      if (!activeSession || !activeSession.access_token) {
        throw new Error('Sesi akun tidak aktif. Silakan masuk ulang.');
      }

      var encodedFiles = [];

      for (var i = 0; i < state.aiFiles.length; i++) {
        var file = state.aiFiles[i];
        if (file.size > 10 * 1024 * 1024) {
          throw new Error('Ukuran file "' + file.name + '" melebihi batas 10 MB untuk AI Sumarice.');
        }
        var mimeType = getAiFileMimeType(file);
        updateAiProgress(
          ((i + 0.5) / state.aiFiles.length) * 45,
          'Menyiapkan file ' + (i + 1) + '/' + state.aiFiles.length + ' (' + file.name + ')'
        );

        var base64Data = '';
        if (mimeType.indexOf('image/') === 0) {
          var compressed = await compressImageForAi(file);
          mimeType = compressed.mimeType;
          base64Data = compressed.base64;
        } else {
          var dataUrl = await readFileAsDataUrl(file);
          base64Data = String(dataUrl).split(',')[1] || '';
        }

        if (!base64Data) {
          throw new Error('Gagal membaca data file ' + file.name + '.');
        }

        encodedFiles.push({
          name: file.name,
          mimeType: mimeType,
          base64: base64Data
        });
      }

      updateAiProgress(65, 'Sedang membaca dan merangkum file…');

      var isAppsScript = AI_SUMMARIZE_ENDPOINT.indexOf('script.google.com') !== -1;
      var response = await fetch(AI_SUMMARIZE_ENDPOINT, {
        method: 'POST',
        headers: {
          'Content-Type': isAppsScript ? 'text/plain;charset=utf-8' : 'application/json'
        },
        body: JSON.stringify({
          files: encodedFiles,
          mode: mode,
          question: customQuestion,
          accessToken: activeSession.access_token
        })
      });

      var resultJson = await response.json().catch(function () { return {}; });
      if (!response.ok || resultJson.status !== 'success' || !resultJson.text) {
        throw new Error(resultJson.message || 'Belum berhasil merangkum file. Coba lagi sebentar ya.');
      }

      var aiResponseText = resultJson.text;

      updateAiProgress(100, 'Selesai!');
      if (el['ai-output-box']) {
        el['ai-output-box'].dataset.rawText = aiResponseText.trim();
        el['ai-output-box'].style.whiteSpace = 'normal';
        el['ai-output-box'].innerHTML = renderAiMarkdown(aiResponseText.trim());
      }
      if (el['ai-results-section']) el['ai-results-section'].hidden = false;
      setAiStatus('Ringkasan & jawaban berhasil dibuat!');
      showToast('AI Sumarice selesai!', 'success');
    } catch (err) {
      setAiStatus(sanitizeAiErrorMessage(err && err.message), true);
      showToast('Belum berhasil memproses dokumen. Coba lagi ya.', 'error');
    } finally {
      state.aiProcessing = false;
      if (el['run-ai-summarize']) el['run-ai-summarize'].disabled = !state.aiFiles.length;
      if (el['ai-clear-files']) el['ai-clear-files'].disabled = !state.aiFiles.length;
      if (el['ai-progress-wrap']) el['ai-progress-wrap'].hidden = true;
    }
  }


  // --- KODE KONVERSI & FITUR UTAMA LAINNYA DIBAWAH INI TETAP UTUH 100% TANPA DIKURANGI ---

  // Scope Google Drive: cukup drive.file (Non-Sensitive) agar Google Picker & simpan ke Drive tetap berfungsi tanpa memicu peringatan verifikasi/audit CASA
  var GDRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
  var gdriveConfigState = {
    loaded: false,
    configured: false,
    apiKey: '',
    clientId: (typeof window !== 'undefined' && window.ALIDEV_GDRIVE_CONFIG && window.ALIDEV_GDRIVE_CONFIG.clientId)
      ? String(window.ALIDEV_GDRIVE_CONFIG.clientId).trim()
      : '',
    projectNumber: (typeof window !== 'undefined' && window.ALIDEV_GDRIVE_CONFIG && window.ALIDEV_GDRIVE_CONFIG.projectNumber)
      ? String(window.ALIDEV_GDRIVE_CONFIG.projectNumber).trim()
      : ''
  };
  var gdriveConfigPromise = null;
  var gdriveScriptsPromise = null;
  var gdrivePickerReady = false;
  var gdriveTokenClient = null;
  // Simpan access token OAuth Google HANYA di memori RAM (jangan pernah di localStorage/sessionStorage)
  var gdriveAccessToken = '';
  var gdriveTokenExpiresAt = 0;
  var gdrivePickerBusy = false;

  function loadExternalScriptOnce(src) {
    return new Promise(function (resolve, reject) {
      if (typeof src !== 'string' || !/^https:\/\/(accounts\.google\.com|apis\.google\.com)\//i.test(src)) {
        reject(new Error('Sumber skrip eksternal tidak diizinkan.'));
        return;
      }
      var existing = null;
      var allScripts = document.querySelectorAll('script[src]');
      for (var i = 0; i < allScripts.length; i++) {
        if (allScripts[i].getAttribute('src') === src || allScripts[i].src === src) {
          existing = allScripts[i];
          break;
        }
      }
      if (existing) {
        if (existing.dataset.loaded === '1') { resolve(); return; }
        existing.addEventListener('load', function () { resolve(); }, { once: true });
        existing.addEventListener('error', function () { reject(new Error('Gagal memuat skrip ' + src)); }, { once: true });
        return;
      }
      var s = document.createElement('script');
      s.src = src;
      s.async = true;
      s.defer = true;
      s.referrerPolicy = 'strict-origin-when-cross-origin';
      s.onload = function () { s.dataset.loaded = '1'; resolve(); };
      s.onerror = function () { reject(new Error('Gagal memuat skrip ' + src)); };
      document.head.appendChild(s);
    });
  }

  function fetchGoogleDriveConfig() {
    if (gdriveConfigState.loaded && gdriveConfigState.configured) {
      return Promise.resolve(gdriveConfigState);
    }
    if (gdriveConfigPromise) return gdriveConfigPromise;

    gdriveConfigPromise = fetch('/api/gdrive-config', { cache: 'no-store' })
      .then(function (res) {
        if (!res.ok) throw new Error('Config endpoint unavailable');
        return res.json();
      })
      .then(function (data) {
        var apiKey = data && typeof data.apiKey === 'string' ? data.apiKey.trim() : '';
        var clientId = (data && typeof data.clientId === 'string' && data.clientId.trim())
          ? data.clientId.trim()
          : gdriveConfigState.clientId;
        var projectNumber = (data && typeof data.projectNumber === 'string' && data.projectNumber.trim())
          ? data.projectNumber.trim()
          : gdriveConfigState.projectNumber;

        gdriveConfigState.apiKey = apiKey;
        gdriveConfigState.clientId = clientId;
        gdriveConfigState.projectNumber = projectNumber;
        gdriveConfigState.configured = Boolean(apiKey && clientId && projectNumber);
        gdriveConfigState.loaded = true;
        return gdriveConfigState;
      })
      .catch(function () {
        gdriveConfigState.loaded = true;
        gdriveConfigState.configured = Boolean(
          gdriveConfigState.apiKey && gdriveConfigState.clientId && gdriveConfigState.projectNumber
        );
        return gdriveConfigState;
      })
      .finally(function () {
        gdriveConfigPromise = null;
      });

    return gdriveConfigPromise;
  }

  function ensureGooglePickerScriptsLoaded() {
    if (
      gdrivePickerReady &&
      window.google && window.google.accounts && window.google.accounts.oauth2 &&
      window.google.picker
    ) {
      return Promise.resolve();
    }
    if (gdriveScriptsPromise) return gdriveScriptsPromise;

    gdriveScriptsPromise = Promise.all([
      loadExternalScriptOnce('https://accounts.google.com/gsi/client'),
      loadExternalScriptOnce('https://apis.google.com/js/api.js')
    ]).then(function () {
      return new Promise(function (resolve, reject) {
        if (window.google && window.google.picker) {
          gdrivePickerReady = true;
          resolve();
          return;
        }
        if (!window.gapi || typeof window.gapi.load !== 'function') {
          reject(new Error('Google Picker API gagal diinisialisasi.'));
          return;
        }
        window.gapi.load('picker', {
          callback: function () {
            gdrivePickerReady = true;
            resolve();
          },
          onerror: function () {
            reject(new Error('Gagal memuat modul Google Picker.'));
          }
        });
      });
    }).catch(function (err) {
      gdriveScriptsPromise = null;
      throw err;
    });

    return gdriveScriptsPromise;
  }

  function preloadGoogleDrivePicker() {
    fetchGoogleDriveConfig().then(function (cfg) {
      if (cfg && cfg.configured) {
        ensureGooglePickerScriptsLoaded().catch(function () {});
      }
    });
  }

  function setGdriveDialogStatus(msg, isError) {
    if (!el['gdrive-picker-status']) return;
    el['gdrive-picker-status'].textContent = msg;
    el['gdrive-picker-status'].classList.toggle('is-error', Boolean(isError));
  }

  function setGdriveTriggerBusy(busy, label) {
    gdrivePickerBusy = Boolean(busy);
    if (el['open-gdrive-modal']) {
      el['open-gdrive-modal'].disabled = gdrivePickerBusy;
      el['open-gdrive-modal'].textContent = busy && label ? label : 'Import Google Drive';
    }
    if (el['launch-gdrive-picker']) {
      el['launch-gdrive-picker'].disabled = gdrivePickerBusy;
      el['launch-gdrive-picker'].textContent = busy && label ? label : 'Buka Google Drive Saya →';
    }
  }

  function sanitizeDriveFilename(rawName, fallbackExt) {
    var cleaned = String(rawName || 'gdrive_file')
      .trim()
      .replace(/^(?:\.\.[/\\])+/, '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
      .trim()
      .replace(/^[._]+/, '');
    var base = cleaned || 'gdrive_file';
    if (fallbackExt && !/\.[a-z0-9]{1,8}$/i.test(base)) {
      var cleanExt = String(fallbackExt).replace(/^\.+/, '').toLowerCase();
      if (cleanExt) return base + '.' + cleanExt;
    }
    return base.slice(0, 180);
  }

  function resolveDriveDownloadSpec(fileId, name, mimeType, preferPdfExport) {
    var safeId = encodeURIComponent(String(fileId || '').trim());
    var normalizedMime = String(mimeType || '').trim().toLowerCase();
    var exportMap = {
      'application/vnd.google-apps.document': {
        exportMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        extension: 'docx'
      },
      'application/vnd.google-apps.spreadsheet': {
        exportMime: 'application/pdf',
        extension: 'pdf'
      },
      'application/vnd.google-apps.presentation': {
        exportMime: 'application/pdf',
        extension: 'pdf'
      },
      'application/vnd.google-apps.drawing': {
        exportMime: 'image/png',
        extension: 'png'
      }
    };
    var exportSpec = exportMap[normalizedMime];
    if (exportSpec) {
      var usePdf = Boolean(preferPdfExport && normalizedMime === 'application/vnd.google-apps.document');
      var targetMime = usePdf ? 'application/pdf' : exportSpec.exportMime;
      var targetExt = usePdf ? 'pdf' : exportSpec.extension;
      return {
        url: 'https://www.googleapis.com/drive/v3/files/' + safeId + '/export?mimeType=' + encodeURIComponent(targetMime) + '&supportsAllDrives=true',
        filename: sanitizeDriveFilename(name, targetExt),
        mimeType: targetMime
      };
    }
    return {
      url: 'https://www.googleapis.com/drive/v3/files/' + safeId + '?alt=media&supportsAllDrives=true',
      filename: sanitizeDriveFilename(name),
      mimeType: normalizedMime || 'application/octet-stream'
    };
  }

  function getGooglePickerOrigin() {
    if (window.location.ancestorOrigins && window.location.ancestorOrigins.length > 0) {
      var topOrigin = String(window.location.ancestorOrigins[window.location.ancestorOrigins.length - 1] || '').trim();
      try {
        var parsedTop = new URL(topOrigin);
        if (
          parsedTop.origin === window.location.origin ||
          /(^|\.)(google\.com|scf\.usercontent\.goog)$/i.test(parsedTop.hostname)
        ) {
          return parsedTop.origin;
        }
      } catch (e) {}
    }
    return window.location.origin || (window.location.protocol + '//' + window.location.host);
  }

  async function downloadPickedDriveFiles(docs) {
    if (!docs || !docs.length) return;
    if (!gdriveAccessToken) {
      showToast('Token Google Drive tidak tersedia. Silakan masuk ulang.', 'error');
      return;
    }
    setGdriveTriggerBusy(true, 'Mengimpor file…');
    var tool = tools[state.selectedTool];
    var preferPdf = Boolean(tool && tool.extensions && tool.extensions.indexOf('pdf') !== -1);
    var imported = [];
    var failedCount = 0;

    try {
      for (var i = 0; i < docs.length; i++) {
        var doc = docs[i];
        if (!doc || !doc.id) continue;
        var spec = resolveDriveDownloadSpec(doc.id, doc.name, doc.mimeType, preferPdf);
        try {
          var res = await fetch(spec.url, {
            headers: { Authorization: 'Bearer ' + gdriveAccessToken }
          });
          if (res.status === 401) {
            gdriveAccessToken = '';
            gdriveTokenExpiresAt = 0;
            showToast('Sesi login Google Drive berakhir. Klik Import Google Drive lagi untuk masuk ulang.', 'error');
            return;
          }
          if (!res.ok) {
            failedCount++;
            continue;
          }
          var declaredLen = Number(res.headers.get('content-length') || 0);
          if (declaredLen > MAX_FILE_SIZE) {
            failedCount++;
            continue;
          }
          var blob = await res.blob();
          var finalMime = (blob && blob.type && blob.type !== 'application/octet-stream') ? blob.type : spec.mimeType;
          var mimeLower = String(finalMime || '').toLowerCase();
          if (
            !blob ||
            blob.size <= 0 ||
            blob.size > MAX_FILE_SIZE ||
            mimeLower.indexOf('text/html') !== -1 ||
            mimeLower.indexOf('javascript') !== -1 ||
            mimeLower.indexOf('svg') !== -1
          ) {
            failedCount++;
            continue;
          }
          imported.push(new File([blob], spec.filename, { type: finalMime || 'application/octet-stream' }));
        } catch (err) {
          failedCount++;
        }
      }

      if (imported.length) {
        addFiles(imported);
        showToast('Berhasil mengimpor ' + imported.length + ' file dari Google Drive!', 'success');
      }
      if (failedCount > 0) {
        showToast(failedCount + ' file Google Drive gagal diimpor atau melebihi batas 80 MB.', 'error');
      }
    } finally {
      setGdriveTriggerBusy(false);
    }
  }

  function handleGooglePickerCallback(data) {
    if (!data || !window.google || !window.google.picker) return;
    if (data.action === window.google.picker.Action.PICKED && Array.isArray(data.docs) && data.docs.length) {
      downloadPickedDriveFiles(data.docs);
    } else if (data.action === window.google.picker.Action.CANCEL) {
      setGdriveTriggerBusy(false);
    } else if (
      (window.google.picker.Action.ERROR && data.action === window.google.picker.Action.ERROR) ||
      data.action === 'error'
    ) {
      setGdriveTriggerBusy(false);
      setGdriveDialogStatus(
        'Jendela Google Drive gagal dimuat di browser ini (biasanya karena pemblokir pelacakan/referrer ketat). Coba matikan sementara pelindung pelacakan untuk situs ini atau gunakan Chrome, atau tempel link publik di bawah.',
        true
      );
      if (el['gdrive-dialog'] && !el['gdrive-dialog'].open) el['gdrive-dialog'].showModal();
    }
  }

  function buildAndShowGooglePicker() {
    if (!window.google || !window.google.picker) {
      showToast('Komponen Google Picker belum siap. Coba klik lagi sebentar lagi.', 'error');
      return;
    }
    try {
      var tool = tools[state.selectedTool];
      var view = new window.google.picker.DocsView(window.google.picker.ViewId.DOCS);
      view.setIncludeFolders(true);
      if (window.google.picker.DocsViewMode && window.google.picker.DocsViewMode.GRID) {
        view.setMode(window.google.picker.DocsViewMode.GRID);
      }

      var builder = new window.google.picker.PickerBuilder()
        .setAppId(gdriveConfigState.projectNumber)
        .setDeveloperKey(gdriveConfigState.apiKey)
        .setOAuthToken(gdriveAccessToken)
        .setOrigin(getGooglePickerOrigin())
        .setTitle('Pilih file dari Google Drive Anda')
        .addView(view)
        .setCallback(handleGooglePickerCallback);

      if (window.google.picker.Feature && window.google.picker.Feature.SUPPORT_DRIVES) {
        builder.enableFeature(window.google.picker.Feature.SUPPORT_DRIVES);
      }
      if (tool && tool.maxFiles > 1 && window.google.picker.Feature && window.google.picker.Feature.MULTISELECT_ENABLED) {
        builder.enableFeature(window.google.picker.Feature.MULTISELECT_ENABLED);
      }

      if (el['gdrive-dialog'] && el['gdrive-dialog'].open) {
        el['gdrive-dialog'].close();
      }
      var picker = builder.build();
      picker.setVisible(true);
    } catch (err) {
      setGdriveTriggerBusy(false);
      setGdriveDialogStatus(
        'Gagal membuka jendela Google Drive di browser ini. Silakan coba lagi atau gunakan Chrome / link publik di bawah.',
        true
      );
      if (el['gdrive-dialog'] && !el['gdrive-dialog'].open) el['gdrive-dialog'].showModal();
    }
  }

  function startGoogleOAuthAndOpenPicker() {
    if (!window.google || !window.google.accounts || !window.google.accounts.oauth2) {
      setGdriveDialogStatus('Layanan login Google belum termuat. Periksa koneksi internet lalu coba klik tombol di bawah.', true);
      if (el['gdrive-dialog'] && !el['gdrive-dialog'].open) el['gdrive-dialog'].showModal();
      return;
    }

    if (gdriveAccessToken && Date.now() < gdriveTokenExpiresAt - 60000 && window.google.picker) {
      buildAndShowGooglePicker();
      return;
    }

    gdriveTokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: gdriveConfigState.clientId,
      scope: GDRIVE_SCOPE,
      callback: function (tokenResponse) {
        if (!tokenResponse || tokenResponse.error || !tokenResponse.access_token) {
          setGdriveTriggerBusy(false);
          var errMsg = (tokenResponse && tokenResponse.error === 'access_denied')
            ? 'Izin akses Google Drive dibatalkan.'
            : 'Gagal masuk ke akun Google Drive. Silakan coba lagi.';
          showToast(errMsg, 'error');
          return;
        }
        gdriveAccessToken = tokenResponse.access_token;
        var expiresSec = Number(tokenResponse.expires_in) || 3500;
        gdriveTokenExpiresAt = Date.now() + expiresSec * 1000;
        ensureGooglePickerScriptsLoaded()
          .then(buildAndShowGooglePicker)
          .catch(function () {
            showToast('Gagal membuka jendela Google Drive Picker.', 'error');
          });
      },
      error_callback: function () {
        setGdriveTriggerBusy(false);
        setGdriveDialogStatus('Popup login Google diblokir browser. Klik tombol "Buka Google Drive Saya" di bawah ini.', true);
        if (el['gdrive-dialog'] && !el['gdrive-dialog'].open) el['gdrive-dialog'].showModal();
      }
    });

    gdriveTokenClient.requestAccessToken({ prompt: gdriveAccessToken ? '' : 'select_account' });
  }

  async function handleGoogleDriveButtonClick(options) {
    if (state.processing || gdrivePickerBusy) return;

    var configReadySynchronously =
      gdriveConfigState.configured &&
      window.google && window.google.accounts && window.google.accounts.oauth2 &&
      window.google.picker;

    if (configReadySynchronously) {
      startGoogleOAuthAndOpenPicker();
      return;
    }

    setGdriveTriggerBusy(true, 'Menyiapkan Drive…');
    try {
      var cfg = await fetchGoogleDriveConfig();
      if (!cfg || !cfg.configured) {
        setGdriveTriggerBusy(false);
        setGdriveDialogStatus(
          'Akses langsung Google Drive belum aktif di server ini. Sementara Anda masih bisa mengambil file lewat link publik Google Drive di bawah.',
          false
        );
        if (el['gdrive-dialog'] && !el['gdrive-dialog'].open) el['gdrive-dialog'].showModal();
        return;
      }

      await ensureGooglePickerScriptsLoaded();
      setGdriveTriggerBusy(false);

      if (options && options.fromDialog) {
        startGoogleOAuthAndOpenPicker();
      } else if (gdriveAccessToken && Date.now() < gdriveTokenExpiresAt - 60000) {
        buildAndShowGooglePicker();
      } else {
        // Panggil dari dialog bila baru pertama kali dimuat secara async agar tidak terblokir popup blocker
        setGdriveDialogStatus('Google Drive siap dibuka. Klik tombol di bawah untuk memilih akun Google dan file Anda.', false);
        if (el['gdrive-dialog'] && !el['gdrive-dialog'].open) el['gdrive-dialog'].showModal();
      }
    } catch (err) {
      setGdriveTriggerBusy(false);
      setGdriveDialogStatus('Gagal memuat Google Drive Picker. Pastikan koneksi internet aktif atau gunakan link publik di bawah.', true);
      if (el['gdrive-dialog'] && !el['gdrive-dialog'].open) el['gdrive-dialog'].showModal();
    }
  }

  function extractGoogleDriveFileId(urlOrId) {
    var trimmed = String(urlOrId || '').trim();
    if (!trimmed) return null;
    if (/^[a-zA-Z0-9_-]{25,80}$/.test(trimmed)) {
      return trimmed;
    }
    var matchFileD = trimmed.match(/^https:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]{25,80})/);
    if (matchFileD && matchFileD[1]) return matchFileD[1];

    var matchId = trimmed.match(/^https:\/\/drive\.google\.com\/[^\s]*[?&]id=([a-zA-Z0-9_-]{25,80})/);
    if (matchId && matchId[1]) return matchId[1];

    return null;
  }

  async function handleGoogleDriveImport() {
    var inputVal = el['gdrive-link-input'] ? el['gdrive-link-input'].value : '';
    var fileId = extractGoogleDriveFileId(inputVal);
    if (!fileId) {
      showToast('Link atau ID Google Drive tidak valid.', 'error');
      return;
    }

    el['fetch-gdrive-file'].disabled = true;
    el['fetch-gdrive-file'].textContent = 'Mengambil...';

    // Gunakan hanya endpoint resmi Google HTTPS (tanpa proxy pihak ketiga)
    var endpoints = [
      'https://lh3.googleusercontent.com/d/' + encodeURIComponent(fileId),
      'https://drive.google.com/thumbnail?id=' + encodeURIComponent(fileId) + '&sz=w2500'
    ];

    var response = null;
    var success = false;

    for (var i = 0; i < endpoints.length; i++) {
      try {
        var res = await fetch(endpoints[i]);
        if (res.ok) {
          var testBlob = await res.blob();
          var blobType = String(testBlob.type || '').toLowerCase();
          var isForbiddenType = blobType.includes('text/html') || blobType.includes('javascript') || blobType.includes('svg');
          if (!isForbiddenType && testBlob.size > 200 && testBlob.size <= MAX_FILE_SIZE) {
            response = testBlob;
            success = true;
            break;
          }
        }
      } catch (e) {}
    }

    if (!success || !response) {
      el['fetch-gdrive-file'].disabled = false;
      el['fetch-gdrive-file'].textContent = 'Ambil dari Link';
      showToast('Gagal mengambil file dari link publik. Gunakan tombol "Buka Google Drive Saya" di atas untuk memilih file langsung.', 'error');
      return;
    }

    try {
      var blob = response;
      var type = blob.type;
      var filename = 'gdrive_file';

      if (type.includes('image/jpeg')) filename = 'gdrive_image.jpg';
      else if (type.includes('image/png')) filename = 'gdrive_image.png';
      else if (type.includes('image/webp')) filename = 'gdrive_image.webp';
      else if (type.includes('video/mp4')) filename = 'gdrive_video.mp4';
      else if (type.includes('video/webm')) filename = 'gdrive_video.webm';
      else if (type.includes('audio/')) filename = 'gdrive_audio.wav';
      else if (type.includes('pdf')) filename = 'gdrive_document.pdf';
      else filename = 'gdrive_image.jpg';

      var file = new File([blob], filename, { type: blob.type || 'image/jpeg' });
      addFiles([file]);
      if (el['gdrive-dialog']) el['gdrive-dialog'].close();
      if (el['gdrive-link-input']) el['gdrive-link-input'].value = '';
      showToast('Berhasil mengimpor file dari Google Drive!', 'success');
    } catch (error) {
      showToast('Gagal memproses file Google Drive.', 'error');
    } finally {
      el['fetch-gdrive-file'].disabled = false;
      el['fetch-gdrive-file'].textContent = 'Ambil dari Link';
    }
  }

  function showToast(message, tone) {
    if (!el['global-toast'] || !message) return;
    toastQueue.push({ message: String(message), tone: tone || 'info' });
    if (!toastVisible) showNextToast();
  }

  function showNextToast() {
    if (!toastQueue.length || !el['global-toast']) { toastVisible = false; return; }
    toastVisible = true;
    var toast = toastQueue.shift();
    el['global-toast'].textContent = toast.message;
    el['global-toast'].className = 'toast-container toast-' + toast.tone + ' is-visible';
    el['global-toast'].hidden = false;
    window.setTimeout(function () {
      el['global-toast'].classList.remove('is-visible');
      window.setTimeout(function () { el['global-toast'].hidden = true; showNextToast(); }, 220);
    }, 4200);
  }

  function ensureGoogleDriveTokenForAction(onSuccess, onFailure) {
    if (gdriveAccessToken && Date.now() < gdriveTokenExpiresAt - 60000) {
      onSuccess(gdriveAccessToken);
      return;
    }
    if (!window.google || !window.google.accounts || !window.google.accounts.oauth2 || !gdriveConfigState.clientId) {
      if (onFailure) onFailure(new Error('Layanan OAuth Google Drive belum siap.'));
      return;
    }
    var client = window.google.accounts.oauth2.initTokenClient({
      client_id: gdriveConfigState.clientId,
      scope: GDRIVE_SCOPE,
      callback: function (tokenResponse) {
        if (!tokenResponse || tokenResponse.error || !tokenResponse.access_token) {
          if (onFailure) {
            onFailure(new Error(
              tokenResponse && tokenResponse.error === 'access_denied'
                ? 'Izin simpan ke Google Drive dibatalkan.'
                : 'Gagal masuk ke akun Google Drive.'
            ));
          }
          return;
        }
        gdriveAccessToken = tokenResponse.access_token;
        var expiresSec = Number(tokenResponse.expires_in) || 3500;
        gdriveTokenExpiresAt = Date.now() + expiresSec * 1000;
        onSuccess(gdriveAccessToken);
      },
      error_callback: function () {
        if (onFailure) onFailure(new Error('Popup login Google diblokir browser. Izinkan popup lalu coba lagi.'));
      }
    });
    client.requestAccessToken({ prompt: gdriveAccessToken ? '' : 'select_account' });
  }

  function requestGoogleDriveAccessTokenAsync() {
    return fetchGoogleDriveConfig().then(function (cfg) {
      if (!cfg || !cfg.clientId) {
        throw new Error('Client ID Google Drive belum tersedia.');
      }
      return ensureGooglePickerScriptsLoaded().catch(function () {
        return loadExternalScriptOnce('https://accounts.google.com/gsi/client');
      });
    }).then(function () {
      return new Promise(function (resolve, reject) {
        ensureGoogleDriveTokenForAction(resolve, reject);
      });
    });
  }

  async function uploadResultBlobToGoogleDrive(result, token) {
    var safeName = sanitizeDriveFilename(result.filename || 'alidev_hasil');
    var cleanMime = String((result.blob && result.blob.type) || inferMimeTypeFromFilenameEs5(safeName, 'application/octet-stream'))
      .split(';')[0]
      .trim() || 'application/octet-stream';

    var metadata = {
      name: safeName,
      mimeType: cleanMime,
      description: 'Dibuat dengan AliDev File Studio'
    };

    var formData = new FormData();
    formData.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json; charset=UTF-8' }));
    formData.append('file', result.blob, safeName);

    var uploadRes = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink',
      {
        method: 'POST',
        headers: {
          Authorization: 'Bearer ' + token
        },
        body: formData
      }
    );

    if (uploadRes.status === 401) {
      gdriveAccessToken = '';
      gdriveTokenExpiresAt = 0;
      throw new Error('AUTH_EXPIRED');
    }

    var uploadJson = await uploadRes.json().catch(function () { return {}; });
    if (!uploadRes.ok || !uploadJson || !uploadJson.id) {
      var rawDetail = String((uploadJson && uploadJson.error && uploadJson.error.message) || '');
      if (/insufficient|scope|permission|forbidden/i.test(rawDetail)) {
        throw new Error('Izin simpan ke Google Drive belum lengkap. Klik tombolnya lagi lalu centang izin Drive ya.');
      }
      if (/quota|storage/i.test(rawDetail)) {
        throw new Error('Penyimpanan Google Drive Anda sedang penuh.');
      }
      if (/rate|limit|429/i.test(rawDetail) || uploadRes.status === 429) {
        throw new Error('Google Drive lagi sibuk. Tunggu sebentar lalu coba simpan lagi ya.');
      }
      throw new Error('Belum berhasil menyimpan ke Google Drive. Coba lagi sebentar ya.');
    }

    var safeId = String(uploadJson.id).trim();
    var viewUrl = (uploadJson.webViewLink && /^https:\/\/drive\.google\.com\//i.test(uploadJson.webViewLink))
      ? uploadJson.webViewLink
      : ('https://drive.google.com/file/d/' + encodeURIComponent(safeId) + '/view');

    return {
      id: safeId,
      name: uploadJson.name || safeName,
      webViewLink: viewUrl
    };
  }

  async function saveResultToGoogleDrive(index, buttonEl) {
    if (!state.currentUser) {
      showToast('Masuk ke Studio terlebih dahulu untuk menyimpan ke Google Drive.', 'error');
      return;
    }
    var result = state.results[index];
    if (!result || !result.blob) return;

    if (result.driveSaved && result.driveSaved.webViewLink) {
      showToast('File sudah tersimpan di Google Drive Anda.', 'info');
      return;
    }

    var btn = buttonEl || document.querySelector('[data-save-gdrive="' + index + '"]');
    var prevText = btn ? btn.textContent : 'Simpan ke Drive';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Menyimpan…';
    }

    try {
      var token = await requestGoogleDriveAccessTokenAsync();
      var saved = null;
      try {
        saved = await uploadResultBlobToGoogleDrive(result, token);
      } catch (err) {
        if (err && err.message === 'AUTH_EXPIRED') {
          token = await requestGoogleDriveAccessTokenAsync();
          saved = await uploadResultBlobToGoogleDrive(result, token);
        } else {
          throw err;
        }
      }
      result.driveSaved = saved;
      renderResults();
      showToast('Berhasil disimpan ke Google Drive: ' + saved.name, 'success');
    } catch (err) {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevText;
      }
      showToast(getErrorMessage(err) || 'Gagal menyimpan ke Google Drive.', 'error');
    }
  }

  async function saveAllResultsToGoogleDrive() {
    if (!state.currentUser) {
      showToast('Masuk ke Studio terlebih dahulu untuk menyimpan ke Google Drive.', 'error');
      return;
    }
    if (!state.results.length) return;
    var btn = el['save-all-gdrive'];
    var prevText = btn ? btn.textContent : 'Simpan Semua ke Drive';
    if (btn) {
      btn.disabled = true;
      btn.textContent = 'Menyimpan ke Drive…';
    }

    try {
      var token = await requestGoogleDriveAccessTokenAsync();
      var savedCount = 0;
      for (var i = 0; i < state.results.length; i++) {
        var r = state.results[i];
        if (!r || !r.blob || r.driveSaved) continue;
        if (btn) btn.textContent = 'Menyimpan ' + (i + 1) + '/' + state.results.length + '…';
        try {
          r.driveSaved = await uploadResultBlobToGoogleDrive(r, token);
          savedCount++;
        } catch (err) {
          if (err && err.message === 'AUTH_EXPIRED') {
            token = await requestGoogleDriveAccessTokenAsync();
            r.driveSaved = await uploadResultBlobToGoogleDrive(r, token);
            savedCount++;
          } else {
            throw err;
          }
        }
      }
      renderResults();
      showToast(savedCount + ' file berhasil disimpan ke Google Drive Anda!', 'success');
    } catch (err) {
      showToast(getErrorMessage(err) || 'Sebagian file gagal disimpan ke Google Drive.', 'error');
    } finally {
      if (btn) {
        btn.disabled = false;
        btn.textContent = prevText;
      }
    }
  }

  var PWA_SHARE_DB_NAME = 'alidev-share-target-db';
  var PWA_SHARE_DB_VERSION = 1;
  var PWA_SHARE_STORE_NAME = 'incoming_shares';

  function openPwaShareDb() {
    return new Promise(function (resolve, reject) {
      if (typeof indexedDB === 'undefined') {
        reject(new Error('IndexedDB tidak didukung'));
        return;
      }
      var req = indexedDB.open(PWA_SHARE_DB_NAME, PWA_SHARE_DB_VERSION);
      req.onupgradeneeded = function (event) {
        var db = event.target.result;
        if (!db.objectStoreNames.contains(PWA_SHARE_STORE_NAME)) {
          db.createObjectStore(PWA_SHARE_STORE_NAME, { keyPath: 'id' });
        }
      };
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error('Gagal membuka penyimpanan berbagi')); };
    });
  }

  function readAllPendingPwaShares() {
    return openPwaShareDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx = db.transaction(PWA_SHARE_STORE_NAME, 'readonly');
        var store = tx.objectStore(PWA_SHARE_STORE_NAME);
        var req = store.getAll();
        req.onsuccess = function () {
          try { db.close(); } catch (e) {}
          var all = Array.isArray(req.result) ? req.result : [];
          var now = Date.now();
          var expiredIds = [];
          var fresh = [];
          for (var i = 0; i < all.length; i++) {
            var b = all[i];
            if (!b || !b.receivedAt || (now - b.receivedAt) > (24 * 60 * 60 * 1000)) {
              if (b && b.id) expiredIds.push(b.id);
            } else {
              fresh.push(b);
            }
          }
          if (expiredIds.length) {
            deletePendingPwaShareIds(expiredIds);
          }
          resolve(fresh);
        };
        req.onerror = function () {
          try { db.close(); } catch (e) {}
          reject(req.error || new Error('Gagal membaca data berbagi'));
        };
      });
    }).catch(function () { return []; });
  }

  function deletePendingPwaShareIds(ids) {
    if (!ids || !ids.length) return Promise.resolve();
    return openPwaShareDb().then(function (db) {
      return new Promise(function (resolve) {
        var tx = db.transaction(PWA_SHARE_STORE_NAME, 'readwrite');
        var store = tx.objectStore(PWA_SHARE_STORE_NAME);
        ids.forEach(function (id) {
          try { store.delete(id); } catch (e) {}
        });
        tx.oncomplete = function () { try { db.close(); } catch (e) {} resolve(); };
        tx.onerror = function () { try { db.close(); } catch (e) {} resolve(); };
      });
    }).catch(function () {});
  }

  function recommendStudioToolForIncomingShare(files) {
    if (!files || !files.length) return { tool: 'images', isImage: false };
    var first = files[0];
    var mime = String(first.type || '').toLowerCase();
    var name = String(first.name || '').toLowerCase();
    if (mime.indexOf('image/') === 0 || /\.(jpg|jpeg|png|webp)$/i.test(name)) {
      return { tool: 'images', isImage: true };
    }
    if (mime === 'application/pdf' || /\.pdf$/i.test(name)) {
      return { tool: 'compress-pdf', isImage: false };
    }
    if (mime.indexOf('video/') === 0 || /\.(mp4|webm)$/i.test(name)) {
      return { tool: 'crop-video', isImage: false };
    }
    if (mime === 'application/zip' || mime === 'application/x-zip-compressed' || /\.zip$/i.test(name)) {
      return { tool: 'extract-zip', isImage: false };
    }
    if (/\.(docx|txt)$/i.test(name) || mime.indexOf('text/') === 0) {
      return { tool: 'documents', isImage: false };
    }
    return { tool: 'create-zip', isImage: false };
  }

  async function checkPendingPwaShareOnBoot() {
    var batches = await readAllPendingPwaShares();
    var totalFiles = 0;
    var firstFilename = '';
    batches.forEach(function (b) {
      if (b && Array.isArray(b.files)) {
        totalFiles += b.files.length;
        if (!firstFilename && b.files[0] && b.files[0].name) firstFilename = b.files[0].name;
      }
    });
    if (totalFiles > 0 && el['share-pending-auth-banner']) {
      el['share-pending-auth-banner'].hidden = false;
      if (el['share-pending-auth-text']) {
        el['share-pending-auth-text'].textContent =
          totalFiles + ' berkas (' + (firstFilename || 'file terlampir') + ') siap dibuka otomatis setelah Anda masuk.';
      }
    }
  }

  async function consumePendingPwaShareIfLoggedIn() {
    if (!state.currentUser) return;
    if (el['share-pending-auth-banner']) el['share-pending-auth-banner'].hidden = true;

    var batches = await readAllPendingPwaShares();
    if (!batches.length) return;

    var incomingFiles = [];
    var batchIds = [];
    var metaNoteParts = [];

    batches.forEach(function (b) {
      if (!b || !b.id) return;
      batchIds.push(b.id);
      if (b.title) metaNoteParts.push(b.title);
      if (b.text) metaNoteParts.push(b.text);
      if (b.url) metaNoteParts.push(b.url);
      if (Array.isArray(b.files)) {
        b.files.forEach(function (f) {
          if (f && typeof f.size === 'number' && f.size > 0) {
            var fileObj = (f instanceof File)
              ? f
              : new File([f], f.name || 'shared_file', { type: f.type || 'application/octet-stream' });
            incomingFiles.push(fileObj);
          }
        });
      }
    });

    await deletePendingPwaShareIds(batchIds);

    try {
      var u = new URL(window.location.href);
      if (u.searchParams.has('share-target')) {
        u.searchParams.delete('share-target');
        window.history.replaceState({}, document.title, u.pathname + u.search + u.hash);
      }
    } catch (e) {}

    if (!incomingFiles.length) return;

    var rec = recommendStudioToolForIncomingShare(incomingFiles);
    switchView('converter');
    selectTool(rec.tool, false);
    addFiles(incomingFiles);

    if (el['share-received-banner']) {
      el['share-received-banner'].hidden = false;
      if (el['share-received-title']) {
        el['share-received-title'].textContent =
          incomingFiles.length + ' file diterima dari menu Bagikan perangkat';
      }
      if (el['share-received-detail']) {
        el['share-received-detail'].textContent = metaNoteParts.length
          ? metaNoteParts.slice(0, 2).join(' · ')
          : ('File otomatis dimuat ke alat ' + (tools[rec.tool] ? tools[rec.tool].marker : 'Studio') + '.');
      }
      if (el['share-switch-removebg']) {
        el['share-switch-removebg'].hidden = !rec.isImage;
      }
    }
    showToast('Berhasil menerima ' + incomingFiles.length + ' file dari Bagikan perangkat!', 'success');
  }

  function initializePwa() {
    var isStandalone =
      (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) ||
      window.navigator.standalone === true;

    document.querySelectorAll('[data-install-app]').forEach(function (button) {
      if (isStandalone) button.hidden = true;
      button.addEventListener('click', installApplication);
    });
    window.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      installPromptEvent = event;
    });
    window.addEventListener('appinstalled', function () {
      installPromptEvent = null;
      document.querySelectorAll('[data-install-app]').forEach(function (button) { button.hidden = true; });
      showToast('AliDev File Studio berhasil dipasang.', 'success');
    });
    if (!('serviceWorker' in navigator)) return;
    if (!window.isSecureContext) return;
    navigator.serviceWorker.addEventListener('message', function (event) {
      if (event.origin && event.origin !== window.location.origin) return;
      if (event.data && event.data.type === 'ALIDEV_SHARE_RECEIVED') {
        if (state.currentUser) consumePendingPwaShareIfLoggedIn();
        else checkPendingPwaShareOnBoot();
      }
    });
    navigator.serviceWorker.register('./service-worker.js', { scope: './' }).then(function () {}).catch(function () {});
  }

  async function installApplication() {
    if (!installPromptEvent) {
      if (el['pwa-ios-dialog'] && typeof el['pwa-ios-dialog'].showModal === 'function') {
        el['pwa-ios-dialog'].showModal();
      } else {
        showToast('Pilih menu browser lalu “Install aplikasi” atau “Add to Home Screen”.', 'info');
      }
      return;
    }
    installPromptEvent.prompt();
    try { await installPromptEvent.userChoice; } catch (e) {}
    installPromptEvent = null;
  }

  function safeStorageGet(key) { try { return localStorage.getItem(key); } catch (e) { return null; } }
  function safeStorageSet(key, value) { try { localStorage.setItem(key, value); } catch (e) {} }
  function formatBytes(bytes) {
    if (bytes === 0) return '0 B';
    var k = 1024, sizes = ['B', 'KB', 'MB', 'GB'], i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  }

  async function generateAvatarDataUrl(name) {
    var canvas = document.createElement('canvas');
    canvas.width = 64; canvas.height = 64;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#4a90e2';
    ctx.fillRect(0, 0, 64, 64);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 30px system-ui, sans-serif';
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText((name || 'U').charAt(0).toUpperCase(), 32, 34);
    return canvas.toDataURL('image/png');
  }

  function setAuthMode(mode) {
    state.authMode = mode;
    var isReg = mode === 'register';

    if (el['auth-heading']) el['auth-heading'].textContent = isReg ? 'Buat Akun Baru' : 'Masuk ke Studio';
    if (el['auth-submit-label']) el['auth-submit-label'].textContent = isReg ? 'Buat Akun Baru' : 'Masuk ke Studio';
    if (el['auth-kicker']) el['auth-kicker'].textContent = isReg ? 'SUDAH PUNYA AKUN?' : 'SELAMAT DATANG';
    
    if (el['switch-copy']) {
      el['switch-copy'].textContent = isReg ? 'Masuk sekarang.' : 'Buat akun baru';
    } else if (el['switch-auth-mode']) {
      el['switch-auth-mode'].textContent = isReg ? 'Masuk sekarang.' : 'Buat akun baru';
    }

    var nameFieldContainer = document.querySelector('.auth-name-field') || (el['display-name'] && el['display-name'].parentElement);
    if (nameFieldContainer) {
       nameFieldContainer.hidden = !isReg;
    }
    if (el['display-name']) {
       if (isReg) {
         el['display-name'].setAttribute('required', 'required');
       } else {
         el['display-name'].removeAttribute('required');
       }
    }

    if (el.password) {
       el.password.minLength = isReg ? 8 : 6;
       el.password.placeholder = isReg ? 'Minimal 8 karakter' : 'Minimal 6 karakter';
       el.password.autocomplete = isReg ? 'new-password' : 'current-password';
    }

    setAuthMessage('');
    if (el['auth-form']) el['auth-form'].reset();
    resetTurnstileWidget();
  }

  function setAuthMessage(text, isSuccess) {
    if (!el['auth-message']) return;
    el['auth-message'].textContent = text || '';
    el['auth-message'].classList.toggle('is-success', Boolean(isSuccess));
  }

  function setFormLoading(isLoading) {
    if (el['auth-submit']) el['auth-submit'].disabled = isLoading;
    if (el['auth-form']) el['auth-form'].classList.toggle('loading', isLoading);
  }

  var DISPOSABLE_EMAIL_DOMAINS = [
    '10minutemail.com', '10minutemail.net', 'tempmail.com', 'temp-mail.org', 'temp-mail.io',
    'guerrillamail.com', 'guerrillamail.net', 'guerrillamail.org', 'mailinator.com',
    'yopmail.com', 'yopmail.fr', 'trashmail.com', 'sharklasers.com', 'getnada.com',
    'dispostable.com', 'mohmal.com', 'maildrop.cc', 'throwawaymail.com', 'fakeinbox.com', 'mintemail.com'
  ];

  var WEAK_SIGNUP_PASSWORDS = [
    '12345678', '123456789', '1234567890', 'password', 'password123',
    'qwerty123', 'admin123', 'alidev123', 'abcdefgh', '11111111', '00000000'
  ];

  function isVerifiedSessionUser(user) {
    if (!user || !user.id) return false;
    if (user.app_metadata && user.app_metadata.provider === 'google') return true;
    return Boolean(user.email_confirmed_at || user.confirmed_at);
  }

  function isValidAuthEmail(rawEmail, isSignup) {
    var email = String(rawEmail || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email) || email.length > 254) {
      return { valid: false, reason: 'Masukkan alamat email yang valid.' };
    }
    var domain = email.split('@')[1] || '';
    if (!domain || domain.indexOf('..') !== -1 || domain.indexOf('_') !== -1) {
      return { valid: false, reason: 'Domain email tidak valid.' };
    }
    var parts = domain.split('.');
    var tld = parts[parts.length - 1] || '';
    if (!/^[a-z]{2,24}$/.test(tld)) {
      return { valid: false, reason: 'Akhiran domain email tidak valid.' };
    }
    if (isSignup) {
      for (var d = 0; d < DISPOSABLE_EMAIL_DOMAINS.length; d++) {
        var blocked = DISPOSABLE_EMAIL_DOMAINS[d];
        if (domain === blocked || domain.slice(-(blocked.length + 1)) === '.' + blocked) {
          return { valid: false, reason: 'Email sementara tidak bisa dipakai ya. Gunakan email pribadi Anda yang aktif.' };
        }
      }
      for (var p = 0; p < parts.length; p++) {
        var lbl = parts[p] || '';
        if (!lbl || /^\d+$/.test(lbl) || /^\d+-\d+$/.test(lbl)) {
          return { valid: false, reason: 'Gunakan email asli yang valid ya, bukan alamat domain angka.' };
        }
      }
    }
    return { valid: true };
  }

  function mapAuthErrorMessage(err) {
    var raw = String((err && err.message) || '');
    if (/email not confirmed/i.test(raw)) {
      return 'Email Anda belum diverifikasi. Cek kotak masuk atau folder spam lalu klik link konfirmasinya ya.';
    }
    if (/rate limit|too many requests|429/i.test(raw)) {
      return 'Terlalu sering mencoba dalam waktu singkat. Tunggu beberapa menit lalu coba lagi ya.';
    }
    if (/already registered|already exists/i.test(raw)) {
      return 'Email ini sudah terdaftar. Langsung masuk saja pakai kata sandi Anda.';
    }
    if (/captcha/i.test(raw)) {
      return 'Verifikasi keamanan belum lolos. Centang ulang kotak verifikasi lalu coba lagi.';
    }
    if (/invalid login credentials/i.test(raw)) {
      return 'Email atau kata sandi belum cocok. Periksa kembali ya.';
    }
    return raw || 'Belum berhasil masuk. Periksa kembali email dan kata sandi Anda.';
  }

  async function submitAuthForm() {
    setAuthMessage('');

    // 1. Cek perangkap bot (honeypot tersembunyi)
    var hpVal = el['auth-website'] ? el['auth-website'].value.trim() : '';
    if (hpVal) {
      finishAuthError(null, 'Permintaan tidak dapat diproses. Muat ulang halaman lalu coba lagi.');
      return;
    }

    if (TURNSTILE_SITE_KEY && !turnstileToken) {
      finishAuthError(null, 'Selesaikan kotak verifikasi di atas dulu sebelum lanjut.');
      return;
    }

    // 2. Proteksi rate-limit & lockout lokal (tersimpan lintas refresh) dari percobaan bertubi-tubi
    var now = Date.now();
    loadPersistedAuthGuard(now);
    if (authLockedUntil > now) {
      var waitSec = Math.max(1, Math.ceil((authLockedUntil - now) / 1000));
      finishAuthError(null, 'Terlalu banyak percobaan. Tunggu ' + waitSec + ' detik dulu sebelum mencoba lagi.');
      return;
    }
    authAttempts = authAttempts.filter(function (ts) { return ts > now - AUTH_BURST_WINDOW_MS; });
    if (authAttempts.length >= AUTH_MAX_BURST) {
      authLockedUntil = now + AUTH_COOLDOWN_MS;
      savePersistedAuthGuard();
      finishAuthError(null, 'Terlalu banyak percobaan dalam waktu singkat. Tunggu 60 detik lalu coba lagi ya.');
      return;
    }
    authAttempts.push(now);
    savePersistedAuthGuard();

    setFormLoading(true);

    var dNameEl = el['display-name'];
    var unameEl = el.username;
    var passEl = el.password;

    var dName = dNameEl ? dNameEl.value.trim() : '';
    var email = unameEl ? unameEl.value.trim().toLowerCase() : '';
    var pass = passEl ? passEl.value : '';
    var isRegister = state.authMode === 'register';

    var emailCheck = isValidAuthEmail(email, isRegister);
    if (!emailCheck.valid) { finishAuthError(unameEl, emailCheck.reason); return; }

    var minLen = isRegister ? 8 : 6;
    if (!pass || pass.length < minLen) {
      finishAuthError(passEl, 'Kata sandi minimal ' + minLen + ' karakter.');
      return;
    }

    if (isRegister) {
      if (WEAK_SIGNUP_PASSWORDS.indexOf(pass.toLowerCase()) !== -1) {
        finishAuthError(passEl, 'Kata sandi ini terlalu umum dan mudah ditebak. Pilih kombinasi yang lebih aman.');
        return;
      }
      if (!/[a-zA-Z]/.test(pass) || !/[\d\W_]/.test(pass)) {
        finishAuthError(passEl, 'Gabungkan huruf dengan angka atau simbol supaya kata sandi lebih aman.');
        return;
      }
      var localPart = email.split('@')[0] || '';
      if (localPart.length >= 4 && pass.toLowerCase().indexOf(localPart) !== -1) {
        finishAuthError(passEl, 'Kata sandi sebaiknya tidak sama dengan nama email Anda.');
        return;
      }
    }

    try {
      if (isRegister) {
        if (!dName) { finishAuthError(dNameEl, 'Nama lengkap diperlukan.'); return; }

        var signUpOptions = { data: { full_name: dName } };
        if (turnstileToken) signUpOptions.captchaToken = turnstileToken;

        var authResp = await supabaseClient.auth.signUp({
          email: email,
          password: pass,
          options: signUpOptions
        });

        if (authResp.error) throw authResp.error;

        // Jika Supabase Confirm Email ON, session bernilai null -> JANGAN masuk Studio dulu & JANGAN upsert profil sebelum verifikasi!
        if (!authResp.data || !authResp.data.session || !isVerifiedSessionUser(authResp.data.user)) {
          if (authResp.data && authResp.data.session) {
            await supabaseClient.auth.signOut().catch(function () {});
          }
          setFormLoading(false);
          setAuthMode('login');
          if (el.username) el.username.value = email;
          setAuthMessage('Pendaftaran berhasil! Cek email Anda dan klik tautan verifikasi sebelum masuk ke Studio.', true);
          return;
        }

        var defaultData = {
          history: [],
          settings: { autoConvert: false, autoDelete: false }
        };

        if (authResp.data.user) {
          var regUpsertResp = await supabaseClient.from('user_profiles').upsert([{
            id: authResp.data.user.id,
            username: dName,
            email: email,
            user_data: defaultData
          }]);
          if (regUpsertResp.error) throw regUpsertResp.error;

          var avatarUrl = await generateAvatarDataUrl(dName);
          state.currentUser = {
            id: authResp.data.user.id,
            username: email,
            displayName: dName,
            avatarDataUrl: avatarUrl,
            history: [],
            settings: defaultData.settings
          };
        }

        clearPersistedAuthGuard();
        finishAuthSuccess(state.currentUser);
      } else {
        var signInPayload = { email: email, password: pass };
        if (turnstileToken) signInPayload.options = { captchaToken: turnstileToken };

        var signInResp = await supabaseClient.auth.signInWithPassword(signInPayload);
        if (signInResp.error) throw signInResp.error;
        if (!signInResp.data || !signInResp.data.user || !isVerifiedSessionUser(signInResp.data.user)) {
          await supabaseClient.auth.signOut().catch(function () {});
          finishAuthError(unameEl, 'Email Anda belum terverifikasi. Buka email Anda dan klik tautan verifikasi sebelum masuk.');
          return;
        }

        var profileResp = await supabaseClient
          .from('user_profiles')
          .select('*')
          .eq('id', signInResp.data.user.id)
          .maybeSingle();
        if (profileResp.error) throw profileResp.error;

        var profile = profileResp.data;
        var displayName = profile?.username || signInResp.data.user.user_metadata?.full_name || email.split('@')[0];
        var savedData = profile?.user_data || { history: [], settings: {} };
        var avatarUrl = await generateAvatarDataUrl(displayName);

        // Jika akun baru saja mengonfirmasi email dan profil belum dibuat, buat otomatis sekarang setelah sesi terverifikasi
        if (!profile && signInResp.data.user) {
          var loginUpsertResp = await supabaseClient.from('user_profiles').upsert([{
            id: signInResp.data.user.id,
            username: displayName,
            email: email,
            user_data: { history: [], settings: { autoConvert: false, autoDelete: false } }
          }]);
          if (loginUpsertResp.error) throw loginUpsertResp.error;
        }

        var serverVerLogin = getServerSessionVersion(savedData);
        var loginSecurity = Object.assign({}, (savedData && savedData.security) || {}, { sessionVersion: serverVerLogin });
        state.currentUser = {
          id: signInResp.data.user.id,
          username: email,
          displayName: displayName,
          avatarDataUrl: avatarUrl,
          history: savedData.history || [],
          settings: savedData.settings || {},
          security: loginSecurity
        };

        saveLocalSessionVersion(state.currentUser.id, serverVerLogin);
        clearPersistedAuthGuard();
        finishAuthSuccess(state.currentUser);
        startSessionSync(state.currentUser.id, serverVerLogin);
      }
    } catch (err) {
      console.error(err);
      finishAuthError(null, mapAuthErrorMessage(err));
    } finally {
      resetTurnstileWidget();
    }
  }

  function finishAuthError(inputEl, msg) {
    if (inputEl) inputEl.setAttribute('aria-invalid', 'true');
    setAuthMessage(msg, false);
    setFormLoading(false);
  }

  function applyRememberDevicePreference() {
    var remember = !el['remember-device'] || el['remember-device'].checked;
    if (remember) {
      try { localStorage.removeItem(SESSION_ONLY_KEY); } catch (e) {}
      try { sessionStorage.removeItem(SESSION_ALIVE_KEY); } catch (e) {}
    } else {
      safeStorageSet(SESSION_ONLY_KEY, '1');
      try { sessionStorage.setItem(SESSION_ALIVE_KEY, '1'); } catch (e) {}
    }
  }

  function finishAuthSuccess(userRecord) {
    setFormLoading(false);
    applyRememberDevicePreference();
    if (el.password) el.password.value = '';
    applyUserToUi();
    if (el['auth-screen']) el['auth-screen'].hidden = true;
    if (el['studio-shell']) el['studio-shell'].hidden = false;
    var targetTool = consumePendingRequestedTool();
    selectTool(targetTool);
    focusRequestedToolIfAny(targetTool);
    consumePendingPwaShareIfLoggedIn();
    showToast('Selamat datang, ' + userRecord.displayName + '!', 'success');
  }

  async function restoreSession() {
    if (safeStorageGet(SESSION_ONLY_KEY) === '1') {
      var tabAlive = false;
      try { tabAlive = sessionStorage.getItem(SESSION_ALIVE_KEY) === '1'; } catch (e) {}
      if (!tabAlive) {
        try { localStorage.removeItem(SESSION_ONLY_KEY); } catch (e) {}
        await supabaseClient.auth.signOut();
        return;
      }
    }

    var sessionResp = await supabaseClient.auth.getSession();
    var session = sessionResp.data.session;
    if (!session || !session.user) return;

    var user = session.user;
    if (!isVerifiedSessionUser(user)) {
      await supabaseClient.auth.signOut().catch(function () {});
      setAuthMessage('Silakan buka kotak masuk email Anda dan klik tautan verifikasi terlebih dahulu.');
      return;
    }
    var profileResp = await supabaseClient
      .from('user_profiles')
      .select('*')
      .eq('id', user.id)
      .maybeSingle();
    if (profileResp.error) throw profileResp.error;

    var profile = profileResp.data;
    var fallbackName = (user.email || '').split('@')[0] || 'Teman';
    var displayName = profile?.username || user.user_metadata?.full_name || user.user_metadata?.name || fallbackName;
    var savedData = profile?.user_data || { history: [], settings: { autoConvert: false, autoDelete: false } };

    if (!profile) {
      var restoreUpsert = await supabaseClient.from('user_profiles').upsert([{
        id: user.id,
        username: displayName,
        email: user.email || '',
        user_data: savedData
      }]);
      if (restoreUpsert.error) throw restoreUpsert.error;
    }

    var serverVerRestore = getServerSessionVersion(savedData);
    var localVerRestore = getLocalSessionVersion(user.id);
    if (localVerRestore > 0 && localVerRestore !== serverVerRestore) {
      clearLocalSessionVersion();
      try { localStorage.removeItem(SESSION_ONLY_KEY); } catch (e) {}
      try { sessionStorage.removeItem(SESSION_ALIVE_KEY); } catch (e) {}
      await supabaseClient.auth.signOut({ scope: 'local' }).catch(function () {});
      if (el['studio-shell']) el['studio-shell'].hidden = true;
      if (el['auth-screen']) el['auth-screen'].hidden = false;
      setAuthMessage('Sesi Anda telah keluar dari perangkat lain. Silakan masuk kembali.');
      return;
    }
    saveLocalSessionVersion(user.id, serverVerRestore);

    var oauthAvatar = (user.user_metadata && (user.user_metadata.avatar_url || user.user_metadata.picture)) || '';
    var avatarUrl = /^https:\/\//i.test(String(oauthAvatar)) ? String(oauthAvatar) : await generateAvatarDataUrl(displayName);

    state.currentUser = {
      id: user.id,
      username: user.email || '',
      displayName: displayName,
      avatarDataUrl: avatarUrl,
      history: savedData.history || [],
      settings: savedData.settings || {},
      security: Object.assign({}, (savedData && savedData.security) || {}, { sessionVersion: serverVerRestore })
    };

    applyUserToUi();
    if (el['auth-screen']) el['auth-screen'].hidden = true;
    if (el['studio-shell']) el['studio-shell'].hidden = false;
    var targetTool = consumePendingRequestedTool();
    selectTool(targetTool);
    focusRequestedToolIfAny(targetTool);
    consumePendingPwaShareIfLoggedIn();
    startSessionSync(user.id, serverVerRestore);
  }

  function getUserAvatarInitial(displayName, email) {
    var candidates = [String(displayName || ''), String(email || '')];
    for (var i = 0; i < candidates.length; i++) {
      var trimmed = candidates[i].trim().replace(/^[^A-Za-z0-9\u00C0-\u024F]+/, '');
      if (trimmed) return trimmed.charAt(0).toUpperCase();
    }
    return 'A';
  }

  function setAvatarElement(node, initial, avatarDataUrl) {
    if (!node) return;
    if (node.tagName === 'IMG') {
      node.src = avatarDataUrl || '';
    } else {
      node.textContent = initial;
    }
  }

  function applyUserToUi() {
    if (!state.currentUser) return;
    var displayName = state.currentUser.displayName || '';
    var initial = getUserAvatarInitial(displayName, state.currentUser.username);
    if (el['profile-name']) el['profile-name'].textContent = displayName || state.currentUser.username || 'Profil';
    setAvatarElement(el['profile-avatar'], initial, state.currentUser.avatarDataUrl);
    if (el['welcome-name']) el['welcome-name'].textContent = (displayName.split(' ')[0] || 'teman') + '!';
    setAvatarElement(el['settings-avatar'], initial, state.currentUser.avatarDataUrl);
    if (el['settings-name']) el['settings-name'].textContent = displayName || state.currentUser.username || 'Profil';
    if (el['settings-username']) el['settings-username'].textContent = state.currentUser.username || '';
    updateHistoryBadge();
  }

  function getServerSessionVersion(userData) {
    var sec = userData && userData.security;
    var v = sec && typeof sec.sessionVersion === 'number' && isFinite(sec.sessionVersion) ? Math.floor(sec.sessionVersion) : 0;
    return v > 0 ? v : 1;
  }

  function getLocalSessionVersion(userId) {
    try {
      var raw = localStorage.getItem(DEVICE_SESSION_VER_KEY);
      if (!raw) return 0;
      var parsed = JSON.parse(raw);
      if (!parsed || (userId && parsed.userId !== userId)) return 0;
      var v = Number(parsed.version || 0);
      return (isFinite(v) && v > 0) ? Math.floor(v) : 0;
    } catch (e) {
      return 0;
    }
  }

  function saveLocalSessionVersion(userId, version) {
    if (!userId) return;
    try {
      localStorage.setItem(DEVICE_SESSION_VER_KEY, JSON.stringify({
        userId: userId,
        version: Math.max(1, Math.floor(Number(version) || 1)),
        at: Date.now()
      }));
    } catch (e) {}
  }

  function clearLocalSessionVersion() {
    try { localStorage.removeItem(DEVICE_SESSION_VER_KEY); } catch (e) {}
  }

  function buildUserDataPayload(history, settings) {
    var payload = {
      history: Array.isArray(history) ? history : [],
      settings: settings || {}
    };
    if (state.currentUser && state.currentUser.security && typeof state.currentUser.security === 'object') {
      payload.security = Object.assign({}, state.currentUser.security);
    }
    return payload;
  }

  function closeAllOpenDialogs() {
    var ids = ['settings-dialog', 'history-dialog', 'share-link-dialog', 'gdrive-dialog', 'pwa-ios-dialog', 'organize-pdf-zoom-dialog', 'rbg-editor-dialog'];
    ids.forEach(function (id) {
      var dlg = document.getElementById(id);
      if (dlg && dlg.open && typeof dlg.close === 'function') {
        try { dlg.close(); } catch (e) {}
      }
    });
  }

  function stopSessionSync() {
    if (sessionCheckIntervalId) {
      try { clearInterval(sessionCheckIntervalId); } catch (e) {}
      sessionCheckIntervalId = null;
    }
    if (sessionSyncChannel && supabaseClient && typeof supabaseClient.removeChannel === 'function') {
      try { supabaseClient.removeChannel(sessionSyncChannel); } catch (e) {}
    }
    sessionSyncChannel = null;
    activeSessionUserId = '';
    activeSessionVersion = 0;
  }

  function broadcastSameBrowserLogout(userId, sessionVersion) {
    var payload = {
      type: 'LOGOUT',
      userId: userId || '',
      sessionVersion: sessionVersion || 0,
      at: Date.now(),
      nonce: Math.random().toString(36).slice(2)
    };
    if (authBroadcastChannel) {
      try { authBroadcastChannel.postMessage(payload); } catch (e) {}
    }
    try {
      localStorage.setItem(FORCE_LOGOUT_SYNC_KEY, JSON.stringify(payload));
    } catch (e) {}
  }

  function cleanupLocalAuthState(toastMessage) {
    stopSessionSync();
    clearLocalSessionVersion();
    try { localStorage.removeItem(SESSION_ONLY_KEY); } catch (e) {}
    try { sessionStorage.removeItem(SESSION_ALIVE_KEY); } catch (e) {}
    state.currentUser = null;
    state.sharedLinks = [];
    state.pendingShareResult = null;
    state.aiFiles = [];
    shareDedupCache = Object.create(null);
    shareTimestamps = [];
    if (
      gdriveAccessToken &&
      window.google && window.google.accounts && window.google.accounts.oauth2 &&
      typeof window.google.accounts.oauth2.revoke === 'function'
    ) {
      try { window.google.accounts.oauth2.revoke(gdriveAccessToken, function () {}); } catch (e) {}
    }
    gdriveAccessToken = '';
    gdriveTokenExpiresAt = 0;
    gdriveTokenClient = null;
    setAvatarElement(el['profile-avatar'], 'A', '');
    setAvatarElement(el['settings-avatar'], 'A', '');
    if (el['ai-output-box']) {
      el['ai-output-box'].textContent = '';
      delete el['ai-output-box'].dataset.rawText;
    }
    if (el['ai-results-section']) el['ai-results-section'].hidden = true;
    renderAiFiles();
    switchView('converter');
    clearFiles(); clearResults();
    closeAllOpenDialogs();
    if (el['studio-shell']) el['studio-shell'].hidden = true;
    if (el['auth-screen']) el['auth-screen'].hidden = false;
    if (toastMessage) showToast(toastMessage, 'info');
  }

  async function performLocalForceLogout(reasonMessage) {
    if (isForcingLogout) return;
    isForcingLogout = true;
    try {
      stopSessionSync();
      await supabaseClient.auth.signOut({ scope: 'local' }).catch(function () {});
      cleanupLocalAuthState(reasonMessage || 'Sesi Anda telah keluar dari perangkat lain.');
    } finally {
      isForcingLogout = false;
    }
  }

  async function checkRemoteSessionValidity() {
    if (!state.currentUser || !state.currentUser.id || isForcingLogout || isCheckingRemoteSession) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    isCheckingRemoteSession = true;
    var uid = state.currentUser.id;
    var localVer = getLocalSessionVersion(uid) || activeSessionVersion;
    try {
      var userResp = await supabaseClient.auth.getUser();
      if (userResp && userResp.error) {
        var eMsg = String(userResp.error.message || '').toLowerCase();
        var eStatus = Number(userResp.error.status || 0);
        if (eStatus === 401 || eStatus === 403 || eMsg.indexOf('session') !== -1 || eMsg.indexOf('jwt') !== -1 || eMsg.indexOf('not found') !== -1 || eMsg.indexOf('invalid') !== -1) {
          broadcastSameBrowserLogout(uid, localVer + 1);
          isCheckingRemoteSession = false;
          await performLocalForceLogout('Sesi Anda telah keluar dari perangkat lain.');
          return;
        }
      }
      var profResp = await supabaseClient
        .from('user_profiles')
        .select('user_data')
        .eq('id', uid)
        .maybeSingle();
      if (!profResp.error && profResp.data && state.currentUser && state.currentUser.id === uid) {
        var serverVer = getServerSessionVersion(profResp.data.user_data);
        if (localVer > 0 && serverVer !== localVer) {
          broadcastSameBrowserLogout(uid, serverVer);
          isCheckingRemoteSession = false;
          await performLocalForceLogout('Sesi Anda telah keluar dari perangkat lain.');
          return;
        }
        if (profResp.data.user_data && profResp.data.user_data.security) {
          state.currentUser.security = Object.assign({}, profResp.data.user_data.security);
        }
      }
    } catch (e) {
      // Abaikan gangguan jaringan sementara agar tidak salah keluar saat offline
    } finally {
      isCheckingRemoteSession = false;
    }
  }

  var crossTabLogoutWired = false;
  function initCrossTabLogoutListeners() {
    if (crossTabLogoutWired) return;
    crossTabLogoutWired = true;

    var handleSignal = function (data) {
      if (!data || data.type !== 'LOGOUT') return;
      if (!state.currentUser || isForcingLogout) return;
      if (data.userId && state.currentUser.id !== data.userId) return;
      performLocalForceLogout('Sesi Anda telah keluar dari tab atau perangkat lain.');
    };

    if (typeof BroadcastChannel !== 'undefined') {
      try {
        authBroadcastChannel = new BroadcastChannel(AUTH_BROADCAST_CHANNEL);
        authBroadcastChannel.onmessage = function (ev) {
          handleSignal(ev && ev.data);
        };
      } catch (e) {}
    }

    window.addEventListener('storage', function (ev) {
      if (!ev || ev.key !== FORCE_LOGOUT_SYNC_KEY || !ev.newValue) return;
      try {
        handleSignal(JSON.parse(ev.newValue));
      } catch (e) {}
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden && state.currentUser) checkRemoteSessionValidity();
    });
    window.addEventListener('focus', function () {
      if (state.currentUser) checkRemoteSessionValidity();
    });
    window.addEventListener('online', function () {
      if (state.currentUser) checkRemoteSessionValidity();
    });
  }

  function startSessionSync(userId, version) {
    if (!userId) return;
    stopSessionSync();
    activeSessionUserId = userId;
    activeSessionVersion = Math.max(1, Math.floor(Number(version) || 1));

    if (supabaseClient && typeof supabaseClient.channel === 'function') {
      try {
        var ch = supabaseClient.channel('alidev-session-' + userId, {
          config: { broadcast: { self: false } }
        });
        ch.on('broadcast', { event: 'force_logout' }, function (msg) {
          if (!state.currentUser || state.currentUser.id !== userId || isForcingLogout) return;
          var incomingVer = msg && msg.payload ? Number(msg.payload.sessionVersion || 0) : 0;
          if (!incomingVer || incomingVer !== activeSessionVersion) {
            broadcastSameBrowserLogout(userId, incomingVer || (activeSessionVersion + 1));
            performLocalForceLogout('Sesi Anda telah keluar dari perangkat lain.');
          }
        }).subscribe();
        sessionSyncChannel = ch;
      } catch (e) {}
    }

    sessionCheckIntervalId = setInterval(function () {
      if (!document.hidden && state.currentUser && state.currentUser.id === activeSessionUserId) {
        checkRemoteSessionValidity();
      }
    }, SESSION_CHECK_INTERVAL_MS);
  }

  async function logout() {
    if (isForcingLogout) return;
    isForcingLogout = true;
    var uid = state.currentUser && state.currentUser.id;
    var nextVer = (activeSessionVersion || 1) + 1;
    try {
      if (uid) {
        try {
          var latestResp = await supabaseClient
            .from('user_profiles')
            .select('user_data')
            .eq('id', uid)
            .maybeSingle();
          var baseData = (!latestResp.error && latestResp.data && latestResp.data.user_data)
            ? latestResp.data.user_data
            : buildUserDataPayload(state.currentUser.history, state.currentUser.settings);
          nextVer = Math.max(getServerSessionVersion(baseData), activeSessionVersion || 1) + 1;
          var nextUserData = Object.assign({}, baseData, {
            security: Object.assign({}, (baseData && baseData.security) || {}, {
              sessionVersion: nextVer,
              lastLogoutAt: Date.now()
            })
          });
          await supabaseClient
            .from('user_profiles')
            .update({ user_data: nextUserData })
            .eq('id', uid);
        } catch (e) {}

        if (sessionSyncChannel && typeof sessionSyncChannel.send === 'function') {
          try {
            await sessionSyncChannel.send({
              type: 'broadcast',
              event: 'force_logout',
              payload: { userId: uid, sessionVersion: nextVer, at: Date.now() }
            });
            await delayMs(140);
          } catch (e) {}
        }
        broadcastSameBrowserLogout(uid, nextVer);
      }

      try {
        await supabaseClient.auth.signOut({ scope: 'global' });
      } catch (e) {
        await supabaseClient.auth.signOut().catch(function () {});
      }
      cleanupLocalAuthState('Berhasil keluar dari semua perangkat & tab.');
    } finally {
      isForcingLogout = false;
    }
  }

  async function deleteAllLocalData() {
    if (!confirm('Bersihkan seluruh riwayat aktivitas dari cloud?')) return;
    if (!state.currentUser) return;
    var prevHistory = state.currentUser.history;
    try {
      var delResp = await supabaseClient
        .from('user_profiles')
        .update({ user_data: buildUserDataPayload([], state.currentUser.settings) })
        .eq('id', state.currentUser.id);
      if (delResp.error) throw delResp.error;

      state.currentUser.history = [];
      updateHistoryBadge();
      showToast('Riwayat berhasil dibersihkan dari cloud.', 'success');
    } catch (error) {
      state.currentUser.history = prevHistory;
      showToast('Gagal menghapus data: ' + getErrorMessage(error), 'error');
    }
  }

  async function saveToHistory(resultData) {
    if (!state.currentUser || !state.currentUser.id) return;
    var prevHistory = (state.currentUser.history || []).slice();
    try {
      var newEntry = {
        id: Date.now(),
        timestamp: Date.now(),
        filename: resultData.filename,
        sizeBytes: resultData.blob ? resultData.blob.size : Number(resultData.sizeBytes || 0),
        toolUsed: state.selectedTool,
        shareCode: resultData.shareCode || null,
        shareUrl: resultData.shareUrl || null,
        shareFilePath: resultData.shareFilePath || null,
        expiresAt: resultData.expiresAt || null
      };

      state.currentUser.history.unshift(newEntry);
      if (state.currentUser.history.length > 50) state.currentUser.history.pop();

      var histResp = await supabaseClient
        .from('user_profiles')
        .update({
          user_data: buildUserDataPayload(state.currentUser.history, state.currentUser.settings)
        })
        .eq('id', state.currentUser.id);
      if (histResp.error) throw histResp.error;

      updateHistoryBadge();
    } catch (e) {
      state.currentUser.history = prevHistory;
      console.error('Gagal simpan riwayat ke cloud', e);
      showToast('Gagal menyimpan riwayat ke cloud: ' + getErrorMessage(e), 'error');
    }
  }

  function updateHistoryBadge() {
    if (!state.currentUser || !el['history-count']) return;
    var history = state.currentUser.history || [];
    el['history-count'].textContent = history.length ? history.length : '';
  }

  function setHistoryTab(tabName) {
    var activeTab = tabName === 'shared-links' ? 'shared-links' : 'downloads';
    document.querySelectorAll('[data-history-tab]').forEach(function (button) {
      var active = button.dataset.historyTab === activeTab;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-history-pane]').forEach(function (pane) {
      var active = pane.dataset.historyPane === activeTab;
      pane.classList.toggle('is-active', active);
      pane.hidden = !active;
    });
    if (el['clear-history']) el['clear-history'].hidden = activeTab !== 'downloads';
  }

  function renderDownloadHistory() {
    if (!el['history-list'] || !state.currentUser) return;
    el['history-list'].replaceChildren();
    var history = state.currentUser.history || [];
    if (!history.length) {
      var empty = document.createElement('div');
      empty.className = 'empty-history';
      empty.textContent = 'Belum ada catatan unduhan.';
      el['history-list'].append(empty);
    } else {
      history.forEach(function (h) {
        var item = document.createElement('div'); item.className = 'history-record';
        var copy = document.createElement('div'); copy.className = 'history-record-copy';
        var name = document.createElement('strong'); name.textContent = h.filename || 'File tanpa nama';
        var details = document.createElement('span');
        var date = new Date(h.timestamp);
        details.textContent = formatBytes(Number(h.sizeBytes || 0)) + ' • ' + (h.toolUsed || 'Konversi') + ' • ' + date.toLocaleDateString() + ' ' + date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        copy.append(name, details); item.append(copy);
        if (h.shareUrl && h.shareCode) {
          var actions = document.createElement('div'); actions.className = 'history-record-actions';
          var view = document.createElement('button'); view.className = 'history-action'; view.type = 'button';
          view.dataset.viewHistoryShare = String(h.id); view.textContent = 'Lihat Link & QR';
          actions.append(view); item.append(actions);
        }
        el['history-list'].append(item);
      });
    }
  }

  async function loadSharedLinksHistory() {
    if (!el['shared-links-history-list'] || !state.currentUser || !state.currentUser.id) return;
    el['shared-links-history-list'].replaceChildren();
    var loading = document.createElement('div'); loading.className = 'empty-history'; loading.textContent = 'Memuat tautan dibagikan…';
    el['shared-links-history-list'].append(loading);
    try {
      var response = await supabaseClient
        .from('shared_links')
        .select('id, short_code, file_path, public_url, filename, mime_type, file_size, expires_at, download_count, created_at')
        .eq('user_id', state.currentUser.id)
        .gt('expires_at', new Date().toISOString())
        .order('created_at', { ascending: false });
      if (response.error) throw response.error;
      state.sharedLinks = response.data || [];
      renderSharedLinksHistory();
    } catch (error) {
      state.sharedLinks = [];
      el['shared-links-history-list'].replaceChildren();
      var failed = document.createElement('div'); failed.className = 'empty-history'; failed.textContent = 'Tautan dibagikan belum dapat dimuat.';
      el['shared-links-history-list'].append(failed);
      showToast('Gagal memuat tautan dibagikan: ' + getErrorMessage(error), 'error');
    }
  }

  function renderSharedLinksHistory() {
    if (!el['shared-links-history-list']) return;
    el['shared-links-history-list'].replaceChildren();
    if (!state.sharedLinks.length) {
      var empty = document.createElement('div'); empty.className = 'empty-history'; empty.textContent = 'Belum ada tautan aktif yang dibagikan.';
      el['shared-links-history-list'].append(empty);
      return;
    }
    state.sharedLinks.forEach(function (link) {
      var item = document.createElement('div'); item.className = 'history-record';
      var copy = document.createElement('div'); copy.className = 'history-record-copy';
      var name = document.createElement('strong'); name.textContent = link.filename || 'File tanpa nama';
      var detail = document.createElement('span');
      detail.textContent = formatBytes(Number(link.file_size || 0)) + ' • aktif ' + formatRemainingTime(link.expires_at);
      copy.append(name, detail);
      var actions = document.createElement('div'); actions.className = 'history-record-actions';
      var copyButton = document.createElement('button'); copyButton.className = 'history-action'; copyButton.type = 'button'; copyButton.dataset.copySharedLink = link.short_code; copyButton.textContent = 'Salin Link';
      var qrButton = document.createElement('button'); qrButton.className = 'history-action'; qrButton.type = 'button'; qrButton.dataset.openSharedQr = link.short_code; qrButton.textContent = 'Buka QR';
      var deleteButton = document.createElement('button'); deleteButton.className = 'history-action is-danger'; deleteButton.type = 'button'; deleteButton.dataset.deleteSharedLink = link.id; deleteButton.textContent = 'Hapus Link';
      actions.append(copyButton, qrButton, deleteButton); item.append(copy, actions);
      el['shared-links-history-list'].append(item);
    });
  }

  async function openHistory() {
    if (!el['history-list'] || !state.currentUser) return;
    setHistoryTab('downloads');
    renderDownloadHistory();
    if (el['history-dialog']) el['history-dialog'].showModal();
    await loadSharedLinksHistory();
  }

  async function handleHistoryDialogClick(event) {
    var historyShareButton = event.target.closest('[data-view-history-share]');
    if (historyShareButton) {
      var history = state.currentUser && state.currentUser.history ? state.currentUser.history : [];
      var entry = history.find(function (item) { return String(item.id) === historyShareButton.dataset.viewHistoryShare; });
      if (!entry) { showToast('Data tautan pada riwayat tidak ditemukan.', 'error'); return; }
      openExistingShareLink({ short_code: entry.shareCode, filename: entry.filename, expires_at: entry.expiresAt, file_size: entry.sizeBytes });
      return;
    }
    var copyButton = event.target.closest('[data-copy-shared-link]');
    if (copyButton) {
      try {
        await copyTextToClipboard(buildShareUrl(copyButton.dataset.copySharedLink));
        showToast('Tautan berhasil disalin.', 'success');
      } catch (error) {
        showToast('Gagal menyalin tautan: ' + getErrorMessage(error), 'error');
      }
      return;
    }
    var qrButton = event.target.closest('[data-open-shared-qr]');
    if (qrButton) {
      var qrLink = state.sharedLinks.find(function (item) { return item.short_code === qrButton.dataset.openSharedQr; });
      if (!qrLink) { showToast('Tautan tidak ditemukan.', 'error'); return; }
      openExistingShareLink(qrLink);
      return;
    }
    var deleteButton = event.target.closest('[data-delete-shared-link]');
    if (deleteButton) await deleteSharedLink(deleteButton.dataset.deleteSharedLink);
  }

  function setShareStatus(message, tone) {
    if (!el['share-link-status']) return;
    el['share-link-status'].textContent = message || '';
    el['share-link-status'].classList.remove('is-error', 'is-success');
    if (tone === 'error') el['share-link-status'].classList.add('is-error');
    else if (tone === 'success') el['share-link-status'].classList.add('is-success');
  }

  function inferShareMimeType(blob, filename) {
    var raw = String((blob && blob.type) || '').trim().toLowerCase().split(';')[0].trim();
    if (raw === 'image/jpg') return 'image/jpeg';
    if (raw === 'application/x-zip-compressed') return 'application/zip';
    if (raw && raw !== 'application/octet-stream') return raw;
    return inferMimeTypeFromFilenameEs5(filename, raw);
  }

  async function triggerCloudShareFallback(result, reasonText) {
    if (!state.currentUser || !state.currentUser.id) return false;
    if (!result || !result.blob || result.blob.size > MAX_SHARED_FILE_SIZE) return false;
    var resolvedMime = inferShareMimeType(result.blob, result.filename);
    if (ALLOWED_SHARE_MIME_TYPES.indexOf(resolvedMime) === -1) return false;
    openShareDialogForResult(result);
    await createShareLinkForPendingResult({
      fromDeviceShare: true,
      introStatus: reasonText || 'Browser membatasi kirim file langsung. Menyiapkan tautan agar bisa dibagikan ke WA / IG…'
    });
    return true;
  }

  function applyCreateShareButtonState(button, hasLink) {
    if (!button) return;
    if (hasLink) {
      button.disabled = true;
      button.setAttribute('aria-disabled', 'true');
      button.classList.add('is-link-ready');
      button.textContent = 'Link & QR Dibuat';
      button.title = 'Tautan & Kode QR sudah tersedia. Tekan Share untuk membuka QR, salin tautan, atau bagikan.';
    } else {
      button.disabled = false;
      button.removeAttribute('aria-disabled');
      button.classList.remove('is-link-ready');
      button.textContent = 'Buat Link & QR';
      button.title = 'Unggah ke cloud dan buat tautan bagikan serta Kode QR';
    }
  }

  function syncResultShareButtons(result) {
    if (!result || !el['result-list']) return;
    var index = state.results.indexOf(result);
    if (index === -1) return;
    var btn = el['result-list'].querySelector('[data-create-share-link="' + index + '"]');
    applyCreateShareButtonState(btn, Boolean(result.shareLinkData && result.shareLinkData.short_code));
  }

  async function shareResultViaDevice(result) {
    if (!result || !result.blob) return;

    // Jika link & QR sudah terbuat (baik dari "Buat Link & QR" maupun "Share"), langsung tampilkan QR, link, Salin, Unduh QR, & Bagikan
    if (result.shareLinkData && result.shareLinkData.short_code) {
      openExistingShareLink(result.shareLinkData);
      return;
    }

    var shareMime = inferShareMimeType(result.blob, result.filename);
    var safeFileName = makeSafeFilename(result.filename || 'file');
    var displayName = result.filename || safeFileName;
    var hasNativeShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

    if (!hasNativeShare) {
      if (await triggerCloudShareFallback(result, 'Menu berbagi perangkat tidak tersedia di browser ini. Menyiapkan tautan agar bisa dibagikan ke WA / IG…')) return;
      showToast('Menu berbagi perangkat tidak tersedia di browser ini. Gunakan "Unduh" atau "Buat Link & QR".', 'error');
      return;
    }

    var file = null;
    try {
      file = new File([result.blob], safeFileName, { type: shareMime });
    } catch (fileErr) {
      file = null;
    }

    var canCheckFiles = typeof navigator.canShare === 'function';
    var canShareFile = false;
    if (file && canCheckFiles) {
      try {
        canShareFile = Boolean(navigator.canShare({ files: [file] }));
      } catch (canShareErr) {
        canShareFile = false;
      }
    }

    // 1. Kirim file langsung jika browser/perangkat mendukung format ini (gambar, audio, video, atau DOCX di perangkat yang mendukung)
    if (file && (canShareFile || !canCheckFiles)) {
      try {
        await navigator.share({
          files: [file],
          title: displayName,
          text: 'File dari AliDev File Studio: ' + displayName
        });
        return;
      } catch (err) {
        if (err && err.name === 'AbortError') return;
        // Jika browser menolak file saat runtime (umum pada .docx di Chrome Windows/Android), lanjut ke fallback URL cloud
      }
    }

    // 2. Jika tautan publik sudah ada tanpa data QR lokal, buka menu berbagi sistem langsung dengan URL unduhan
    if (result.shareUrl) {
      try {
        await navigator.share({
          title: displayName,
          text: 'Unduh file ' + displayName + ' dari AliDev File Studio:',
          url: result.shareUrl
        });
        return;
      } catch (urlErr) {
        if (urlErr && urlErr.name === 'AbortError') return;
        if (await triggerCloudShareFallback(result, 'Menyiapkan tautan agar bisa dibagikan ke WA / IG…')) return;
      }
    }

    // 3. Otomatis buat tautan publik + tampilkan QR, link, & tombol "Bagikan (WA / IG / dll)" ketika file langsung dibatasi browser
    var extLabel = (safeFileName.split('.').pop() || 'file').toUpperCase();
    if (await triggerCloudShareFallback(result, 'Perangkat/browser membatasi kirim file ' + extLabel + ' langsung. Menyiapkan tautan agar bisa dibagikan ke WA / IG…')) {
      return;
    }

    // 4. Fallback terakhir bila belum login & terdapat ringkasan teks aman
    if (result.textContent && String(result.textContent).trim()) {
      try {
        var cleanPreviewText = String(result.textContent).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\uFFFD]/g, '').trim();
        if (cleanPreviewText) {
          await navigator.share({
            title: displayName,
            text: cleanPreviewText.slice(0, 1500)
          });
          return;
        }
      } catch (textErr) {
        if (textErr && textErr.name === 'AbortError') return;
      }
    }

    if (result.blob && result.blob.size > MAX_SHARED_FILE_SIZE) {
      showToast('File di atas 50 MB dan browser membatasi kirim langsung. Gunakan tombol "Unduh".', 'error');
    } else if (!state.currentUser || !state.currentUser.id) {
      showToast('Browser tidak mendukung kirim file ' + extLabel + ' langsung. Masuk ke akun lalu klik "Buat Link & QR" untuk bagikan ke WA/IG.', 'error');
    } else {
      showToast('Browser tidak dapat membuka menu berbagi. Gunakan "Unduh" atau "Buat Link & QR".', 'error');
    }
  }

  function openShareDialogForResult(result) {
    if (!state.currentUser || !state.currentUser.id) { showToast('Masuk ke akun untuk membuat tautan bagikan.', 'error'); return; }
    if (!result || !result.blob) { showToast('File hasil tidak tersedia untuk dibagikan.', 'error'); return; }
    if (result.shareLinkData && result.shareLinkData.short_code) {
      openExistingShareLink(result.shareLinkData);
      return;
    }
    if (result.blob.size > MAX_SHARED_FILE_SIZE) { showToast('File untuk tautan bagikan maksimal 50 MB.', 'error'); return; }
    state.pendingShareResult = result;
    state.activeShareUrl = '';
    state.activeShareFilename = '';
    if (el['native-share-link']) el['native-share-link'].hidden = true;
    if (el['share-create-controls']) el['share-create-controls'].hidden = false;
    if (el['share-link-result']) el['share-link-result'].hidden = true;
    if (el['share-expiry-select']) el['share-expiry-select'].value = '24';
    setShareStatus('');
    if (el['share-link-dialog'] && !el['share-link-dialog'].open) el['share-link-dialog'].showModal();
  }

  function openExistingShareLink(link) {
    if (!link || !link.short_code) { showToast('Tautan tidak valid.', 'error'); return; }
    state.pendingShareResult = null;
    if (el['share-create-controls']) el['share-create-controls'].hidden = true;
    if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
      setShareStatus('Tautan & Kode QR aktif siap dibagikan ke WA / IG atau disalin.', 'success');
    } else {
      setShareStatus('Tautan & Kode QR aktif siap disalin atau diunduh.', 'success');
    }
    if (el['history-dialog'] && el['history-dialog'].open) el['history-dialog'].close();
    if (el['share-link-dialog'] && !el['share-link-dialog'].open) el['share-link-dialog'].showModal();
    showShareLinkResult(link);
  }

  async function createShareLinkForPendingResult(options) {
    var opts = (options && options.fromDeviceShare) ? options : null;
    var result = state.pendingShareResult;
    if (!result || !result.blob) { showToast('Pilih hasil file yang ingin dibagikan terlebih dahulu.', 'error'); return; }
    if (!state.currentUser || !state.currentUser.id) { showToast('Masuk ke akun untuk membuat tautan bagikan.', 'error'); return; }
    if (result.blob.size <= 0 || result.blob.size > MAX_SHARED_FILE_SIZE) { showToast('Ukuran file untuk tautan bagikan harus antara 1 B hingga 50 MB.', 'error'); return; }

    var expiryHours = Number(el['share-expiry-select'] && el['share-expiry-select'].value);
    if ([1, 24, 168].indexOf(expiryHours) === -1) expiryHours = 24;

    // Cegah duplikasi unggahan untuk hasil file & masa aktif yang sama persis
    var dedupKey = state.currentUser.id + '|' + String(result.filename || 'file') + '|' + String(result.blob.size) + '|' + String(expiryHours) + '|' + String(result.editRevision || 0);
    var cachedLinkEntry = shareDedupCache[dedupKey];
    var cachedExpMs = cachedLinkEntry && cachedLinkEntry.expires_at ? new Date(cachedLinkEntry.expires_at).getTime() : NaN;
    if (cachedLinkEntry && isFinite(cachedExpMs) && cachedExpMs > Date.now()) {
      var cachedLink = shareDedupCache[dedupKey];
      result.shareUrl = buildShareUrl(cachedLink.short_code);
      result.shareLinkData = cachedLink;
      syncResultShareButtons(result);
      if (el['share-create-controls']) el['share-create-controls'].hidden = true;
      showShareLinkResult(cachedLink);
      setShareStatus(
        opts
          ? 'Tautan siap! Tekan tombol "Bagikan (WA / IG / dll)" di bawah ini untuk memilih aplikasi.'
          : 'Menggunakan tautan aktif yang baru saja dibuat untuk file ini.',
        'success'
      );
      return;
    }

    // Proteksi cooldown & burst flood di sisi klien
    var now = Date.now();
    shareTimestamps = shareTimestamps.filter(function (ts) { return ts > now - SHARE_WINDOW_MS; });
    if (shareTimestamps.length >= SHARE_MAX_WINDOW) {
      var waitMin = Math.max(1, Math.ceil((shareTimestamps[0] + SHARE_WINDOW_MS - now) / 60000));
      var windowMsg = 'Batas pembuatan tautan sementara tercapai (maks. ' + SHARE_MAX_WINDOW + ' per 10 menit). Coba lagi dalam ' + waitMin + ' menit.';
      setShareStatus(windowMsg, 'error');
      showToast(windowMsg, 'error');
      return;
    }
    var lastUploadAt = shareTimestamps[shareTimestamps.length - 1];
    if (lastUploadAt && (now - lastUploadAt) < SHARE_COOLDOWN_MS) {
      var waitSec = Math.max(1, Math.ceil((lastUploadAt + SHARE_COOLDOWN_MS - now) / 1000));
      var cooldownMsg = 'Tunggu ' + waitSec + ' detik sebelum mengunggah tautan baru.';
      setShareStatus(cooldownMsg, 'error');
      showToast(cooldownMsg, 'error');
      return;
    }

    var button = el['create-share-link'];
    if (button) { button.disabled = true; button.textContent = 'Membuat tautan…'; }
    setShareStatus((opts && opts.introStatus) || 'Mengunggah file dan membuat tautan publik…');

    try {
      var link = await createSharedLink(result, expiryHours);
      var createdShareUrl = buildShareUrl(link.short_code);
      result.shareUrl = createdShareUrl;
      result.shareLinkData = link;
      syncResultShareButtons(result);
      shareTimestamps.push(Date.now());
      shareDedupCache[dedupKey] = link;
      await saveToHistory(Object.assign({}, result, {
        shareCode: link.short_code,
        shareUrl: createdShareUrl,
        shareFilePath: link.file_path,
        expiresAt: link.expires_at
      }));
      state.sharedLinks = state.sharedLinks.filter(function (item) { return item.id !== link.id; });
      state.sharedLinks.unshift(link);
      if (el['history-dialog'] && el['history-dialog'].open) renderSharedLinksHistory();
      if (el['share-create-controls']) el['share-create-controls'].hidden = true;
      showShareLinkResult(link);
      if (opts && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        setShareStatus('Tautan siap! Tekan tombol "Bagikan (WA / IG / dll)" di bawah ini untuk memilih aplikasi.', 'success');
      } else {
        setShareStatus('Tautan aktif berhasil dibuat.', 'success');
      }
      showToast('Tautan dan Kode QR berhasil dibuat.', 'success');
    } catch (error) {
      var rawMsg = getErrorMessage(error);
      var friendlyMsg = /row-level security|violates|kuota|terlalu banyak|verifikasi/i.test(rawMsg)
        ? rawMsg
        : ('Gagal membuat tautan bagikan: ' + rawMsg);
      setShareStatus(friendlyMsg, 'error');
      showToast(friendlyMsg, 'error');
    } finally {
      if (button) { button.disabled = false; button.innerHTML = '<span>Buat Tautan &amp; QR</span><b aria-hidden="true">→</b>'; }
    }
  }

  var ALLOWED_SHARE_MIME_TYPES = [
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'audio/wav',
    'audio/mpeg',
    'audio/mp4',
    'video/mp4',
    'video/webm',
    'text/plain',
    'application/zip'
  ];

  function sanitizeShareMimeType(mimeType, filename) {
    var raw = String(mimeType || '').trim().toLowerCase().split(';')[0].trim();
    if (raw === 'image/jpg') raw = 'image/jpeg';
    if (raw === 'application/x-zip-compressed') raw = 'application/zip';
    if (ALLOWED_SHARE_MIME_TYPES.indexOf(raw) !== -1) {
      return raw;
    }
    var ext = String(filename || '').split('.').pop().toLowerCase();
    if ((!raw || raw === 'application/octet-stream') && ext === 'zip') return 'application/zip';
    if ((!raw || raw === 'application/octet-stream') && ext === 'txt') return 'text/plain';
    if ((!raw || raw === 'application/octet-stream') && ext === 'docx') return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    if (/html|svg|javascript|ecmascript|xml|x-msdownload|x-sh|php|octet-stream/i.test(raw)) {
      throw new Error('Jenis file ini tidak diizinkan untuk diunggah ke cloud.');
    }
    throw new Error('Hanya file PDF, Word (.docx), ZIP (.zip), JPG, PNG, WebP, GIF, WAV, MP4, WebM, atau TXT yang diizinkan untuk dibagikan.');
  }

  async function createSharedLink(result, expiryHours) {
    var blob = result.blob;
    var safeMime = sanitizeShareMimeType(blob.type, result.filename);
    var expiresAt = new Date(Date.now() + (expiryHours * 60 * 60 * 1000)).toISOString();
    var safeFilename = makeSafeFilename(result.filename);
    var lastError;

    for (var attempt = 0; attempt < 3; attempt += 1) {
      var shortCode = generateShortCode();
      var filePath = state.currentUser.id + '/' + Date.now() + '_' + shortCode + '_' + safeFilename;
      var upload = await supabaseClient.storage.from('shared-files').upload(filePath, blob, {
        cacheControl: '3600',
        upsert: false,
        contentType: safeMime
      });
      if (upload.error) throw upload.error;

      var publicResponse = supabaseClient.storage.from('shared-files').getPublicUrl(filePath);
      var publicUrl = publicResponse && publicResponse.data && publicResponse.data.publicUrl;
      if (!publicUrl) {
        var publicUrlCleanup = await supabaseClient.storage.from('shared-files').remove([filePath]);
        if (publicUrlCleanup.error) throw publicUrlCleanup.error;
        throw new Error('URL publik file tidak dapat dibuat.');
      }

      var insert = await supabaseClient.from('shared_links').insert({
        short_code: shortCode,
        user_id: state.currentUser.id,
        file_path: filePath,
        public_url: publicUrl,
        filename: result.filename || safeFilename,
        mime_type: safeMime,
        file_size: blob.size,
        expires_at: expiresAt,
        download_count: 0
      }).select().single();

      if (!insert.error) return insert.data;

      lastError = insert.error;
      var insertCleanup = await supabaseClient.storage.from('shared-files').remove([filePath]);
      if (insertCleanup.error) throw insertCleanup.error;
      if (!(insert.error.code === '23505' || /duplicate|unique/i.test(getErrorMessage(insert.error)))) throw insert.error;
    }
    throw lastError || new Error('Kode tautan unik tidak dapat dibuat. Coba lagi.');
  }

  function showShareLinkResult(link) {
    var shareUrl = buildShareUrl(link.short_code);
    state.activeShareUrl = shareUrl;
    state.activeShareFilename = link.filename || 'File dibagikan';
    if (el['share-file-name']) el['share-file-name'].textContent = state.activeShareFilename;
    if (el['share-expiry-display']) el['share-expiry-display'].textContent = 'Aktif ' + formatRemainingTime(link.expires_at) + '.';
    if (el['share-link-input']) el['share-link-input'].value = shareUrl;
    if (el['native-share-link']) {
      el['native-share-link'].hidden = !(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    }
    if (el['share-link-result']) el['share-link-result'].hidden = false;
    try {
      renderShareQr(shareUrl);
    } catch (error) {
      setShareStatus('Kode QR gagal dibuat: ' + getErrorMessage(error), 'error');
      showToast('Kode QR gagal dibuat: ' + getErrorMessage(error), 'error');
    }
  }

  async function nativeShareCurrentLink() {
    var shareUrl = state.activeShareUrl || (el['share-link-input'] && el['share-link-input'].value) || '';
    var shareTitle = state.activeShareFilename || (el['share-file-name'] && el['share-file-name'].textContent) || 'File dari AliDev File Studio';
    if (!shareUrl) {
      showToast('Tautan bagikan belum tersedia.', 'error');
      return;
    }
    if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
      try {
        await copyTextToClipboard(shareUrl);
        showToast('Menu berbagi tidak didukung di browser ini. Tautan sudah disalin otomatis!', 'success');
      } catch (e) {
        showToast('Menu berbagi tidak didukung. Silakan tekan Salin Tautan.', 'error');
      }
      return;
    }
    try {
      await navigator.share({
        title: shareTitle,
        text: 'Unduh file ' + shareTitle + ' dari AliDev File Studio:',
        url: shareUrl
      });
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      try {
        await copyTextToClipboard(shareUrl);
        setShareStatus('Menu berbagi perangkat menolak membuka jendela sistem. Tautan sudah disalin — tempel langsung ke WA/IG.', 'success');
        showToast('Tautan sudah disalin otomatis — tempel langsung di WhatsApp/IG.', 'success');
      } catch (copyErr) {
        setShareStatus('Browser membatasi menu berbagi. Tekan "Salin Tautan" lalu tempel di WhatsApp/IG.', 'error');
        showToast('Tekan "Salin Tautan" lalu tempel di WhatsApp/IG.', 'error');
      }
    }
  }

  function renderShareQr(shareUrl) {
    if (!el['share-qr-code']) throw new Error('Area Kode QR tidak tersedia.');
    if (!window.QRCode) throw new Error('Library Kode QR belum dimuat.');
    el['share-qr-code'].replaceChildren();
    var QRCode = window.QRCode;
    new QRCode(el['share-qr-code'], {
      text: shareUrl,
      width: 220,
      height: 220,
      colorDark: '#131228',
      colorLight: '#ffffff',
      correctLevel: window.QRCode.CorrectLevel.H
    });
  }

  async function copyCurrentShareLink() {
    try {
      await copyTextToClipboard(el['share-link-input'] && el['share-link-input'].value);
      showToast('Tautan berhasil disalin.', 'success');
    } catch (error) {
      showToast('Gagal menyalin tautan: ' + getErrorMessage(error), 'error');
    }
  }

  async function downloadCurrentQrPng() {
    try {
      var qrContainer = el['share-qr-code'];
      var canvas = qrContainer && qrContainer.querySelector('canvas');
      var image = qrContainer && qrContainer.querySelector('img');
      var pngBlob;
      if (canvas) {
        pngBlob = await new Promise(function (resolve, reject) {
          canvas.toBlob(function (blob) { if (blob) resolve(blob); else reject(new Error('Gambar QR tidak dapat dibuat.')); }, 'image/png');
        });
      } else if (image && image.src) {
        var imageResponse = await fetch(image.src);
        if (!imageResponse.ok) throw new Error('Gambar QR tidak dapat diunduh.');
        pngBlob = await imageResponse.blob();
      } else {
        throw new Error('Kode QR belum tersedia.');
      }
      downloadBlob(pngBlob, 'ali-dev-qr-' + Date.now() + '.png');
      showToast('Kode QR PNG berhasil diunduh.', 'success');
    } catch (error) {
      showToast('Gagal mengunduh Kode QR: ' + getErrorMessage(error), 'error');
    }
  }

  async function deleteSharedLink(linkId) {
    var link = state.sharedLinks.find(function (item) { return String(item.id) === String(linkId); });
    if (!link || !state.currentUser) { showToast('Tautan tidak ditemukan.', 'error'); return; }
    if (!confirm('Hapus tautan ini? File publiknya juga akan dihapus.')) return;
    try {
      if (link.file_path) {
        var removal = await supabaseClient.storage.from('shared-files').remove([link.file_path]);
        if (removal.error) throw removal.error;
      }
      var deletion = await supabaseClient.from('shared_links').delete().eq('id', link.id).eq('user_id', state.currentUser.id);
      if (deletion.error) throw deletion.error;
      state.sharedLinks = state.sharedLinks.filter(function (item) { return String(item.id) !== String(link.id); });
      Object.keys(shareDedupCache).forEach(function (cacheKey) {
        if (shareDedupCache[cacheKey] && String(shareDedupCache[cacheKey].short_code) === String(link.short_code)) {
          delete shareDedupCache[cacheKey];
        }
      });
      state.results.forEach(function (resItem) {
        if (resItem && resItem.shareLinkData && String(resItem.shareLinkData.short_code) === String(link.short_code)) {
          resItem.shareUrl = '';
          resItem.shareLinkData = null;
          syncResultShareButtons(resItem);
        }
      });
      renderSharedLinksHistory();
      showToast('Tautan dan file publik berhasil dihapus.', 'success');
    } catch (error) {
      showToast('Gagal menghapus tautan: ' + getErrorMessage(error), 'error');
    }
  }

  function buildShareUrl(shortCode) { return new URL('share.html?code=' + encodeURIComponent(shortCode), window.location.href).href; }

  function generateShortCode() {
    var alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
    var bytes = new Uint8Array(8);
    if (window.crypto && window.crypto.getRandomValues) window.crypto.getRandomValues(bytes);
    else for (var i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    return Array.prototype.map.call(bytes, function (byte) { return alphabet.charAt(byte % alphabet.length); }).join('');
  }

  function makeSafeFilename(filename) {
    var safe = String(filename || 'file').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/_+/g, '_');
    return safe.replace(/^[_\.]+|[_\.]+$/g, '') || 'file';
  }

  function formatRemainingTime(expiresAt) {
    var milliseconds = new Date(expiresAt).getTime() - Date.now();
    if (!isFinite(milliseconds) || milliseconds <= 0) return 'sudah kedaluwarsa';
    var totalMinutes = Math.max(1, Math.ceil(milliseconds / 60000));
    var days = Math.floor(totalMinutes / 1440);
    var hours = Math.floor((totalMinutes % 1440) / 60);
    var minutes = totalMinutes % 60;
    if (days) return 'tersisa ' + days + ' hari ' + hours + ' jam';
    if (hours) return 'tersisa ' + hours + ' jam ' + minutes + ' menit';
    return 'tersisa ' + minutes + ' menit';
  }

  function getErrorMessage(error) {
    var msg = String((error && error.message) || '').trim();
    if (!msg) return 'Terjadi kendala. Coba lagi sebentar ya.';
    if (/failed to fetch|networkerror|load failed|network request failed/i.test(msg)) {
      return 'Koneksi internet terputus atau jaringan lagi lambat. Coba cek koneksi Anda ya.';
    }
    if (/jwt expired|token.*expired/i.test(msg)) {
      return 'Sesi masuk Anda sudah habis. Silakan masuk ulang ya.';
    }
    if (/row-level security|permission denied/i.test(msg)) {
      return 'Akses belum diizinkan. Coba masuk ulang ke akun Anda ya.';
    }
    return msg;
  }

  async function copyTextToClipboard(value) {
    if (!value) throw new Error('Tautan belum tersedia.');
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(value); return; }
    var textarea = document.createElement('textarea'); textarea.value = value; textarea.setAttribute('readonly', '');
    textarea.style.position = 'fixed'; textarea.style.opacity = '0'; document.body.append(textarea); textarea.select();
    var copied = document.execCommand('copy'); textarea.remove();
    if (!copied) throw new Error('Clipboard tidak didukung di browser ini.');
  }

  async function clearHistory() {
    if (!confirm('Hapus seluruh riwayat unduhanmu dari cloud?')) return;
    if (!state.currentUser) return;
    var prevHistory = state.currentUser.history;
    try {
      var clearResp = await supabaseClient
        .from('user_profiles')
        .update({
          user_data: buildUserDataPayload([], state.currentUser.settings)
        })
        .eq('id', state.currentUser.id);
      if (clearResp.error) throw clearResp.error;

      state.currentUser.history = [];
      if (el['history-list']) {
        el['history-list'].replaceChildren();
        var empty = document.createElement('div');
        empty.className = 'empty-history';
        empty.textContent = 'Riwayat sudah bersih.';
        el['history-list'].append(empty);
      }
      updateHistoryBadge();
      showToast('Riwayat berhasil dikosongkan.', 'success');
    } catch (e) {
      state.currentUser.history = prevHistory;
      showToast('Gagal menghapus riwayat: ' + getErrorMessage(e), 'error');
    }
  }

  function selectTool(toolName, skipClear) {
    if (state.processing) return;
    if (!tools[toolName]) toolName = 'images';
    var previousTool = state.selectedTool;
    if (previousTool === 'sign-pdf' && toolName !== 'sign-pdf') clearSignPdfPreview();
    if (previousTool === 'extract-zip' && toolName !== 'extract-zip') clearZipExtractState();
    if (previousTool === 'organize-pdf' && toolName !== 'organize-pdf') clearOrganizePdfState();
    state.selectedTool = toolName;
    var tool = tools[toolName];

    document.querySelectorAll('.tool-card[data-tool]').forEach(function (btn) {
      var isSelected = btn.dataset.tool === toolName;
      btn.classList.toggle('is-selected', isSelected);
      btn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
    });

    if (el['active-tool-marker']) el['active-tool-marker'].textContent = tool.marker; 
    if (el['workbench-title']) el['workbench-title'].textContent = tool.title;
    if (el['workbench-description']) el['workbench-description'].textContent = tool.description; 
    if (el['drop-title']) el['drop-title'].textContent = tool.dropTitle;
    if (el['file-requirements']) el['file-requirements'].textContent = tool.requirements; 
    if (el['file-picker']) {
      if (tool.accept === '*') {
        el['file-picker'].removeAttribute('accept');
      } else {
        el['file-picker'].accept = tool.accept;
      }
    }
    if (el['run-label']) el['run-label'].textContent = tool.runLabel;

    if (el['conversion-options']) {
      el['conversion-options'].replaceChildren();

      if (toolName === 'images') {
        var group = document.createElement('div');
        group.className = 'option-group';
        group.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; width: 100%;';

        var lblFormat = document.createElement('label');
        lblFormat.className = 'field compact';
        lblFormat.innerHTML = '<span>Format hasil</span>';
        var selectFormat = document.createElement('select');
        selectFormat.id = 'dynamic-format-select';
        selectFormat.innerHTML = '<option value="jpg">JPG — ukuran lebih ringan</option><option value="png">PNG — kualitas tajam</option><option value="webp">WebP — efisien & modern</option>';
        lblFormat.appendChild(selectFormat);

        var lblQuality = document.createElement('label');
        lblQuality.className = 'field compact';
        lblQuality.innerHTML = '<span>Kualitas kompresi: <strong id="dynamic-quality-output">85%</strong></span>';
        var inputQuality = document.createElement('input');
        inputQuality.type = 'range';
        inputQuality.id = 'dynamic-quality-input';
        inputQuality.min = '10';
        inputQuality.max = '100';
        inputQuality.value = '85';
        inputQuality.addEventListener('input', function() {
          var out = document.getElementById('dynamic-quality-output');
          if (out) out.textContent = this.value + '%';
        });
        lblQuality.appendChild(inputQuality);

        var lblScale = document.createElement('label');
        lblScale.className = 'field compact';
        lblScale.innerHTML = '<span>Skala dimensi (perkecil)</span>';
        var selectScale = document.createElement('select');
        selectScale.id = 'dynamic-scale-select';
        selectScale.innerHTML = '<option value="1">100% (Ukuran Asli)</option><option value="0.75">75% (Sedang)</option><option value="0.5">50% (Separuh Piksel)</option><option value="0.25">25% (Kecil - Sangat Ringan)</option>';
        lblScale.appendChild(selectScale);

        var lblCrop = document.createElement('label');
        lblCrop.className = 'field compact';
        lblCrop.innerHTML = '<span>Pangkas rasio (Crop)</span>';
        var selectCrop = document.createElement('select');
        selectCrop.id = 'dynamic-crop-select';
        selectCrop.innerHTML = '<option value="none">Tanpa Pangkas (Utuh)</option><option value="1:1">1:1 — Persegi (Foto Profil)</option><option value="16:9">16:9 — Lansekap (Layar Lebar)</option><option value="4:3">4:3 — Standar</option><option value="3:4">3:4 — Potret</option>';
        lblCrop.appendChild(selectCrop);

        group.appendChild(lblFormat);
        group.appendChild(lblQuality);
        group.appendChild(lblScale);
        group.appendChild(lblCrop);
        el['conversion-options'].appendChild(group);

      } else if (toolName === 'remove-bg') {
        var rbgGroup = document.createElement('div');
        rbgGroup.className = 'option-group';
        rbgGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; width: 100%;';

        var rbgModelInfo = {
          'local-modnet': {
            key: 'modnet',
            short: 'MODNet',
            size: '±25 MB',
            wasmOnly: false,
            gpuDtypeLabel: 'FP32',
            desc: '<strong>MODNet (±25 MB)</strong> adalah model paling ringan &amp; cepat untuk foto orang/potret di HP maupun laptop (mendukung WebGPU FP32 + fallback CPU/WASM). Hanya diunduh saat dipakai.'
          },
          'local-isnet': {
            key: 'isnet-q8',
            short: 'IS-Net QDQ',
            size: '±44 MB',
            wasmOnly: true,
            gpuDtypeLabel: 'Q8',
            desc: '<strong>IS-Net QDQ (±44 MB · 1024px)</strong> adalah peningkatan ringan dari MODNet (lisensi MIT, aman komersial). Berjalan stabil di mode <strong>CPU / WASM Q8</strong> agar bebas error GPU di semua laptop &amp; HP, lebih rapi memisahkan baju/rok dari dinding bertekstur.'
          }
        };

        var lblEngine = document.createElement('label');
        lblEngine.className = 'field compact';
        lblEngine.innerHTML = '<span>Mesin Pemroses</span>';
        var selEngine = document.createElement('select');
        selEngine.id = 'removebg-engine-select';
        selEngine.innerHTML =
          '<option value="local-isnet" selected>AI Lokal · IS-Net QDQ (Stabil &amp; Tajam · ±44 MB)</option>' +
          '<option value="local-modnet">AI Lokal · MODNet (Cepat &amp; Ringan · ±25 MB)</option>' +
          '<option value="removebg-api">AI Cloud (Poof.bg · Foto &amp; Objek)</option>';
        lblEngine.appendChild(selEngine);

        var lblSubject = document.createElement('label');
        lblSubject.className = 'field compact';
        lblSubject.id = 'removebg-subject-wrap';
        lblSubject.innerHTML = '<span>Jenis Subjek</span>';
        var selSubject = document.createElement('select');
        selSubject.id = 'removebg-subject-select';
        selSubject.innerHTML =
          '<option value="auto" selected>Otomatis</option>' +
          '<option value="person">Orang / Foto Profil</option>' +
          '<option value="product">Produk / Barang</option>' +
          '<option value="graphic">Logo / Screenshot / Teks</option>';
        lblSubject.appendChild(selSubject);

        var lblBgMode = document.createElement('label');
        lblBgMode.className = 'field compact';
        lblBgMode.id = 'removebg-bg-mode-wrap';
        lblBgMode.innerHTML = '<span>Latar Pengganti</span>';
        var selBgMode = document.createElement('select');
        selBgMode.id = 'removebg-bg-mode';
        selBgMode.innerHTML =
          '<option value="transparent" selected>Transparan (PNG)</option>' +
          '<option value="white">Putih Bersih (#FFFFFF)</option>' +
          '<option value="custom">Pilih Warna Sendiri</option>';
        lblBgMode.appendChild(selBgMode);

        var lblCustomColor = document.createElement('label');
        lblCustomColor.className = 'field compact';
        lblCustomColor.id = 'removebg-color-wrap';
        lblCustomColor.hidden = true;
        lblCustomColor.innerHTML = '<span>Warna Latar Custom</span>';
        var inpColor = document.createElement('input');
        inpColor.type = 'color';
        inpColor.id = 'removebg-bg-color';
        inpColor.value = '#6553e8';
        inpColor.style.height = '39px';
        lblCustomColor.appendChild(inpColor);

        var lblEdgeRefine = document.createElement('label');
        lblEdgeRefine.className = 'field compact';
        lblEdgeRefine.id = 'removebg-edge-wrap';
        lblEdgeRefine.innerHTML = '<span>Ketajaman Tepi: <strong id="removebg-edge-out">35%</strong></span>';
        var inpEdge = document.createElement('input');
        inpEdge.type = 'range';
        inpEdge.id = 'removebg-edge-refinement';
        inpEdge.min = '0';
        inpEdge.max = '100';
        inpEdge.value = '35';
        inpEdge.addEventListener('input', function () {
          var out = document.getElementById('removebg-edge-out');
          if (out) out.textContent = this.value + '%';
        });
        lblEdgeRefine.appendChild(inpEdge);

        var rbgMetaBar = document.createElement('div');
        rbgMetaBar.className = 'rbg-meta-bar';
        rbgMetaBar.id = 'removebg-ai-meta';
        var rbgMetaText = document.createElement('span');
        rbgMetaText.className = 'rbg-meta-text';
        rbgMetaText.id = 'removebg-ai-meta-text';
        rbgMetaText.textContent = 'Memeriksa akselerasi perangkat (WebGPU / WASM)...';
        var rbgClearBtn = document.createElement('button');
        rbgClearBtn.type = 'button';
        rbgClearBtn.className = 'rbg-cache-btn';
        rbgClearBtn.id = 'removebg-clear-cache';
        rbgClearBtn.textContent = 'Hapus cache model';
        rbgClearBtn.hidden = true;
        rbgMetaBar.append(rbgMetaText, rbgClearBtn);

        var rbgNote = document.createElement('div');
        rbgNote.className = 'option-group note-options';
        rbgNote.style.gridColumn = '1 / -1';
        rbgNote.innerHTML = '<span>ℹ</span><p id="removebg-status-note">' + rbgModelInfo['local-isnet'].desc + '</p>';

        var cachedModelsMap = {};
        var lastCapsInfo = null;
        var lastWasmOnlyModels = ['isnet-q8'];
        var updateAiMetaText = function () {
          var txtEl = document.getElementById('removebg-ai-meta-text');
          var clearEl = document.getElementById('removebg-clear-cache');
          if (!txtEl) return;
          var activeInfo = Object.prototype.hasOwnProperty.call(rbgModelInfo, selEngine.value) ? rbgModelInfo[selEngine.value] : rbgModelInfo['local-isnet'];
          var anyCached = Boolean(cachedModelsMap && Object.keys(cachedModelsMap).some(function (k) { return Boolean(cachedModelsMap[k]); }));
          var isWasmOnly = Boolean(activeInfo.wasmOnly || (Array.isArray(lastWasmOnlyModels) && lastWasmOnlyModels.indexOf(activeInfo.key) !== -1));
          if (!lastCapsInfo) {
            txtEl.textContent = 'Siap dijalankan lokal di browser' + (isWasmOnly ? ' (CPU / WASM Q8)' : '') + ' — unduhan pertama ' + activeInfo.short + ' ' + activeInfo.size + ' perlu internet.';
            if (clearEl) clearEl.hidden = !anyCached;
            return;
          }
          var accel = isWasmOnly
            ? 'CPU / WASM Q8 (Stabil)'
            : (lastCapsInfo.webgpu
                ? ('WebGPU ' + (activeInfo.gpuDtypeLabel || 'FP32'))
                : 'CPU / WASM');
          var isCached = Boolean(cachedModelsMap && cachedModelsMap[activeInfo.key]);
          txtEl.innerHTML = 'Mode: <strong>' + accel + '</strong> · Model ' + activeInfo.short + ': <strong>' + (isCached ? 'Tersimpan offline' : ('Unduh saat dipakai (' + activeInfo.size + ')')) + '</strong>';
          if (clearEl) clearEl.hidden = !anyCached;
        };

        var refreshRbgMeta = function () {
          getRemoveBgWorkerCapabilities()
            .then(function (info) {
              lastCapsInfo = info && info.caps ? info.caps : null;
              cachedModelsMap = (info && info.cachedModels) ? info.cachedModels : {};
              if (info && Array.isArray(info.wasmOnlyModels)) {
                lastWasmOnlyModels = info.wasmOnlyModels;
              }
              updateAiMetaText();
            })
            .catch(function () {
              var txtEl = document.getElementById('removebg-ai-meta-text');
              if (txtEl) {
                txtEl.textContent = 'Worker AI lokal belum siap di browser ini. Coba gunakan browser modern atau AI Cloud.';
              }
            });
        };
        rbgMetaBar._refreshMeta = refreshRbgMeta;

        var syncRbgOptionState = function () {
          var isAiLocal = selEngine.value !== 'removebg-api';
          var activeInfo = Object.prototype.hasOwnProperty.call(rbgModelInfo, selEngine.value) ? rbgModelInfo[selEngine.value] : rbgModelInfo['local-isnet'];
          lblEdgeRefine.hidden = !isAiLocal;
          rbgMetaBar.hidden = !isAiLocal;
          lblSubject.hidden = isAiLocal;
          lblBgMode.hidden = !isAiLocal;
          lblCustomColor.hidden = !isAiLocal || selBgMode.value !== 'custom';
          var noteEl = document.getElementById('removebg-status-note');
          if (noteEl) {
            if (isAiLocal) {
              noteEl.innerHTML = activeInfo.desc;
              updateAiMetaText();
            } else {
              noteEl.innerHTML = '<strong>AI Cloud</strong> menghapus latar foto orang, produk, &amp; objek menjadi PNG transparan lewat server. Gunakan <strong>AI Lokal</strong> jika kuota habis atau ingin ganti warna latar.';
            }
          }
        };

        selEngine.addEventListener('change', syncRbgOptionState);
        selBgMode.addEventListener('change', syncRbgOptionState);
        rbgClearBtn.addEventListener('click', function () {
          rbgClearBtn.disabled = true;
          clearRemoveBgModelCache()
            .then(function () {
              cachedModelsMap = {};
              updateAiMetaText();
              showToast('Semua cache model AI lokal berhasil dibersihkan.', 'success');
            })
            .catch(function (err) {
              showToast('Gagal menghapus cache model: ' + (err && err.message ? err.message : 'Coba lagi.'), 'error');
            })
            .finally(function () {
              rbgClearBtn.disabled = false;
            });
        });

        rbgGroup.append(
          lblEngine,
          lblSubject,
          lblBgMode,
          lblCustomColor,
          lblEdgeRefine,
          rbgMetaBar,
          rbgNote
        );
        el['conversion-options'].appendChild(rbgGroup);
        syncRbgOptionState();

        refreshRbgMeta();

        fetch('/api/remove-bg', { cache: 'no-store' })
          .then(function (r) { return r.json(); })
          .then(function (data) {
            if (!document.getElementById('removebg-engine-select')) return;
            if (!(data && data.configured)) {
              var cloudOpt = selEngine.querySelector('option[value="removebg-api"]');
              if (cloudOpt) cloudOpt.textContent = 'AI Cloud (Belum aktif)';
              if (selEngine.value === 'removebg-api') {
                selEngine.value = 'local-isnet';
                syncRbgOptionState();
              }
            }
          })
          .catch(function () {});

      } else if (toolName === 'pdf-images') {
        var groupPdf = document.createElement('div');
        groupPdf.className = 'option-group';
        groupPdf.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; width: 100%;';

        var lblPdfFmt = document.createElement('label');
        lblPdfFmt.className = 'field compact';
        lblPdfFmt.innerHTML = '<span>Format hasil</span>';
        var selectPdfFmt = document.createElement('select');
        selectPdfFmt.id = 'dynamic-format-select';
        selectPdfFmt.innerHTML = '<option value="png">PNG — tajam</option><option value="jpg">JPG — lebih ringan</option>';
        lblPdfFmt.appendChild(selectPdfFmt);

        groupPdf.appendChild(lblPdfFmt);
        el['conversion-options'].appendChild(groupPdf);

      } else if (toolName === 'pdf-word') {
        var docxGroup = document.createElement('div');
        docxGroup.className = 'option-group';
        docxGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px; align-items: end; width: 100%;';

        var lblDocxMode = document.createElement('label');
        lblDocxMode.className = 'field compact';
        lblDocxMode.innerHTML = '<span>Pilihan Hasil Word</span>';
        var selDocxMode = document.createElement('select');
        selDocxMode.id = 'pdf-word-mode';
        selDocxMode.innerHTML =
          '<option value="auto" selected>Otomatis — Bisa Diedit (Disarankan)</option>' +
          '<option value="ocr">Baca Teks dari Foto / Scan</option>' +
          '<option value="images">Gambar Halaman Asli (Tidak Diedit)</option>';
        lblDocxMode.appendChild(selDocxMode);

        var lblDocxLang = document.createElement('label');
        lblDocxLang.className = 'field compact';
        lblDocxLang.innerHTML = '<span>Bahasa Tulisan di File</span>';
        var selDocxLang = document.createElement('select');
        selDocxLang.id = 'pdf-word-lang';
        selDocxLang.innerHTML =
          '<option value="ind+eng" selected>Indonesia &amp; Inggris (Otomatis)</option>' +
          '<option value="ind">Bahasa Indonesia</option>' +
          '<option value="eng">Bahasa Inggris</option>' +
          '<option value="msa">Bahasa Melayu / Malaysia</option>' +
          '<option value="chi_sim">Bahasa Mandarin</option>' +
          '<option value="jpn">Bahasa Jepang</option>';
        lblDocxLang.appendChild(selDocxLang);

        var lblDocxTidy = document.createElement('label');
        lblDocxTidy.className = 'sign-checkbox';
        lblDocxTidy.style.cssText = 'grid-column: 1 / -1; display: inline-flex; align-items: center; gap: 10px; padding: 4px 0; font-size: 0.78rem; font-weight: 600; color: var(--ink-soft); cursor: pointer;';
        var chkDocxTidy = document.createElement('input');
        chkDocxTidy.type = 'checkbox';
        chkDocxTidy.id = 'pdf-word-tidy';
        chkDocxTidy.checked = true;
        chkDocxTidy.style.cssText = 'width: 18px; height: 18px; min-height: 0; padding: 0; margin: 0; flex: 0 0 auto; accent-color: var(--purple);';
        var spanDocxTidy = document.createElement('span');
        spanDocxTidy.textContent = 'Rapikan judul, paragraf, daftar poin, tabel, dan spasi secara otomatis';
        lblDocxTidy.append(chkDocxTidy, spanDocxTidy);

        selDocxMode.addEventListener('change', function () {
          var isImageOnly = this.value === 'images';
          selDocxLang.disabled = isImageOnly;
          chkDocxTidy.disabled = isImageOnly;
        });

        var lblDocxNote = document.createElement('div');
        lblDocxNote.className = 'option-group note-options';
        lblDocxNote.style.gridColumn = '1 / -1';
        lblDocxNote.innerHTML = '<span>ℹ</span><p>Hasil berbentuk file <strong>Word (.docx)</strong> yang langsung bisa dibuka, diedit, dan dibagikan lewat <strong>Microsoft Word</strong>, <strong>WPS Office</strong>, maupun <strong>Google Docs</strong>.</p>';

        docxGroup.append(lblDocxMode, lblDocxLang, lblDocxTidy, lblDocxNote);
        el['conversion-options'].appendChild(docxGroup);

      } else if (toolName === 'compress-pdf') {
        var compressGroup = document.createElement('div');
        compressGroup.className = 'option-group';
        compressGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; width: 100%;';
        var levelLabel = document.createElement('label');
        levelLabel.className = 'field compact';
        levelLabel.innerHTML = '<span>Tingkat kompresi</span>';
        var levelSelect = document.createElement('select');
        levelSelect.id = 'compress-level';
        levelSelect.innerHTML = '<option value="low">Rendah — kualitas lebih terjaga</option><option value="medium" selected>Sedang — seimbang</option><option value="high">Tinggi — ukuran lebih kecil</option><option value="target">Target ukuran manual</option>';
        levelLabel.appendChild(levelSelect);
        var targetLabel = document.createElement('label');
        targetLabel.className = 'field compact';
        targetLabel.innerHTML = '<span>Target maksimum (KB)</span>';
        var targetInput = document.createElement('input');
        targetInput.id = 'compress-target-kb'; targetInput.type = 'number'; targetInput.min = '20'; targetInput.max = '200000'; targetInput.step = '10'; targetInput.value = '300'; targetInput.disabled = true;
        targetLabel.appendChild(targetInput);
        levelSelect.addEventListener('change', function () { targetInput.disabled = this.value !== 'target'; });
        compressGroup.append(levelLabel, targetLabel);
        el['conversion-options'].appendChild(compressGroup);
        var compressNote = document.createElement('div');
        compressNote.className = 'option-group note-options';
        compressNote.innerHTML = '<span>ℹ</span><p>Untuk mengecilkan ukuran secara nyata, halaman PDF dirender ulang sebagai gambar. Teks hasil tidak bisa dicari atau disalin.</p>';
        el['conversion-options'].appendChild(compressNote);
      } else if (toolName === 'documents' || toolName === 'images-pdf' || toolName === 'merge-pdf') {
        var noteDiv = document.createElement('div');
        noteDiv.className = 'option-group note-options';
        noteDiv.innerHTML = '<span>ℹ</span><p>' + 
          (toolName === 'documents' ? 'Format yang didukung: TXT dan DOCX (Word). Hasil akan berupa dokumen PDF.' : 
          (toolName === 'images-pdf' ? 'Pilih beberapa gambar untuk disusun menjadi satu file PDF.' : 
          'Urutan PDF mengikuti daftar file di atas. Pilih beberapa file PDF lalu gabungkan.')) + 
          '</p>';
        el['conversion-options'].appendChild(noteDiv);

      } else if (toolName === 'video-audio') {
        var noteAud = document.createElement('div');
        noteAud.className = 'option-group note-options';
        noteAud.innerHTML = '<span>ℹ</span><p>Audio akan diekstrak langsung dari file MP4 Anda menjadi file audio WAV murni tanpa server.</p>';
        el['conversion-options'].appendChild(noteAud);

      } else if (toolName === 'crop-video') {
        var cropGroup = document.createElement('div');
        cropGroup.className = 'option-group';
        cropGroup.style.cssText = 'width: 100%; display: flex; flex-direction: column; gap: 10px;';

        var lblCropInfo = document.createElement('span');
        lblCropInfo.style.fontWeight = 'bold';
        lblCropInfo.textContent = 'Pengaturan Pemotongan Area Video (Piksel):';
        cropGroup.appendChild(lblCropInfo);

        var gridCrop = document.createElement('div');
        gridCrop.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(140px, 1fr)); gap: 10px;';

        var cropInputs = [
          { id: 'cropX', label: 'Posisi AWAL X (px):', default: '0' },
          { id: 'cropY', label: 'Posisi AWAL Y (px):', default: '0' },
          { id: 'cropW', label: 'LEBAR Hasil (px):', default: '1280' },
          { id: 'cropH', label: 'TINGGI Hasil (px):', default: '720' }
        ];

        cropInputs.forEach(function (inp) {
          var wrapper = document.createElement('label');
          wrapper.className = 'field compact';
          var spanLabel = document.createElement('span');
          spanLabel.textContent = inp.label;
          wrapper.appendChild(spanLabel);
          var input = document.createElement('input');
          input.type = 'number';
          input.id = inp.id;
          input.value = inp.default;
          input.min = '0';
          wrapper.appendChild(input);
          gridCrop.appendChild(wrapper);
        });

        var wrapperBitrate = document.createElement('label');
        wrapperBitrate.className = 'field compact';
        wrapperBitrate.style.gridColumn = '1 / -1';
        wrapperBitrate.innerHTML = '<span>Kualitas (Ukuran File):</span>';
        var selectBitrate = document.createElement('select');
        selectBitrate.id = 'videoBitrate';
        selectBitrate.innerHTML = '<option value="2500000">Tinggi (2.5 Mbps - Standar)</option>' +
                                  '<option value="1000000">Sedang (1 Mbps - Ukuran Berkurang)</option>' +
                                  '<option value="500000">Rendah (500 Kbps - Sangat Kecil)</option>';
        wrapperBitrate.appendChild(selectBitrate);
        gridCrop.appendChild(wrapperBitrate);

        cropGroup.appendChild(gridCrop);
        el['conversion-options'].appendChild(cropGroup);

      } else if (toolName === 'watermark-pdf') {
        var wmGroup = document.createElement('div');
        wmGroup.className = 'option-group';
        wmGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; width: 100%;';

        var lblType = document.createElement('label');
        lblType.className = 'field compact';
        lblType.innerHTML = '<span>Jenis Tanda Air</span>';
        var selType = document.createElement('select');
        selType.id = 'wm-type';
        selType.innerHTML = '<option value="text">Teks Tanda Air</option><option value="image">Gambar Tanda Air</option>';
        lblType.appendChild(selType);

        var lblText = document.createElement('label');
        lblText.className = 'field compact';
        lblText.id = 'wm-text-wrapper';
        lblText.innerHTML = '<span>Isi Teks Watermark</span>';
        var inputWmText = document.createElement('input');
        inputWmText.type = 'text';
        inputWmText.id = 'wm-text-input';
        inputWmText.value = 'AliDev Studio';
        lblText.appendChild(inputWmText);

        var lblImg = document.createElement('label');
        lblImg.className = 'field compact';
        lblImg.id = 'wm-img-wrapper';
        lblImg.hidden = true;
        lblImg.innerHTML = '<span>File Gambar Tanda Air (PNG/JPG)</span>';
        var inputWmImg = document.createElement('input');
        inputWmImg.type = 'file';
        inputWmImg.id = 'wm-img-input';
        inputWmImg.accept = 'image/png,image/jpeg';
        lblImg.appendChild(inputWmImg);

        var lblStyle = document.createElement('label');
        lblStyle.className = 'field compact';
        lblStyle.id = 'wm-style-wrapper';
        lblStyle.innerHTML = '<span>Format Huruf</span>';
        var selStyle = document.createElement('select');
        selStyle.id = 'wm-style-select';
        selStyle.innerHTML = '<option value="normal">Normal</option><option value="bold">Huruf Tebal (Bold)</option><option value="italic">Garis Miring (Italic)</option><option value="bold-italic">Tebal & Miring</option>';
        lblStyle.appendChild(selStyle);

        var lblPos = document.createElement('label');
        lblPos.className = 'field compact';
        lblPos.innerHTML = '<span>Posisi pada Halaman PDF</span>';
        var selPos = document.createElement('select');
        selPos.id = 'wm-pos-select';
        selPos.innerHTML = '<option value="bottom-right">Ujung Kanan Bawah</option>' +
                           '<option value="bottom-left">Ujung Kiri Bawah</option>' +
                           '<option value="top-right">Ujung Kanan Atas</option>' +
                           '<option value="top-left">Ujung Kiri Atas</option>' +
                           '<option value="center">Tengah Bingkai (Diagonal)</option>';
        lblPos.appendChild(selPos);

        var lblOpacity = document.createElement('label');
        lblOpacity.className = 'field compact';
        lblOpacity.innerHTML = '<span>Transparansi (<strong id="wm-opacity-val">40%</strong>)</span>';
        var inputOpacity = document.createElement('input');
        inputOpacity.type = 'range';
        inputOpacity.id = 'wm-opacity-input';
        inputOpacity.min = '10';
        inputOpacity.max = '100';
        inputOpacity.value = '40';
        inputOpacity.addEventListener('input', function() {
          document.getElementById('wm-opacity-val').textContent = this.value + '%';
        });
        lblOpacity.appendChild(inputOpacity);

        selType.addEventListener('change', function() {
          var isText = this.value === 'text';
          lblText.hidden = !isText;
          lblStyle.hidden = !isText;
          lblImg.hidden = isText;
        });

        wmGroup.append(lblType, lblText, lblImg, lblStyle, lblPos, lblOpacity);
        el['conversion-options'].appendChild(wmGroup);

      } else if (toolName === 'protect-pdf') {
        var protectGroup = document.createElement('div');
        protectGroup.className = 'option-group';
        protectGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; width: 100%;';

        var lblPass = document.createElement('label');
        lblPass.className = 'field compact';
        lblPass.innerHTML = '<span>Kata Sandi PDF</span>';
        var inputPass = document.createElement('input');
        inputPass.type = 'password';
        inputPass.id = 'protect-password-input';
        inputPass.placeholder = 'Masukkan kata sandi rahasia';
        lblPass.appendChild(inputPass);

        var lblNote = document.createElement('div');
        lblNote.className = 'option-group note-options';
        lblNote.style.gridColumn = '1 / -1';
        lblNote.innerHTML = '<span>🔒</span><p>File PDF akan dienkripsi dengan kata sandi secara lokal di perangkat Anda. Siapa pun yang membuka file ini harus memasukkan kata sandi yang benar.</p>';

        protectGroup.append(lblPass, lblNote);
        el['conversion-options'].appendChild(protectGroup);
      } else if (toolName === 'unlock-pdf') {
        var unlockGroup = document.createElement('div');
        unlockGroup.className = 'option-group';
        unlockGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; width: 100%;';

        var lblUnlockPass = document.createElement('label');
        lblUnlockPass.className = 'field compact';
        lblUnlockPass.innerHTML = '<span>Kata Sandi PDF</span>';
        var unlockPassWrap = document.createElement('div');
        unlockPassWrap.style.cssText = 'display: flex; gap: 8px; align-items: center;';
        var inputUnlockPass = document.createElement('input');
        inputUnlockPass.type = 'password';
        inputUnlockPass.id = 'unlock-password-input';
        inputUnlockPass.placeholder = 'Masukkan kata sandi PDF';
        inputUnlockPass.autocomplete = 'off';
        inputUnlockPass.style.flex = '1';
        var btnToggleUnlock = document.createElement('button');
        btnToggleUnlock.type = 'button';
        btnToggleUnlock.className = 'outline-button';
        btnToggleUnlock.textContent = 'Tampil';
        btnToggleUnlock.addEventListener('click', function () {
          var showing = inputUnlockPass.type === 'text';
          inputUnlockPass.type = showing ? 'password' : 'text';
          btnToggleUnlock.textContent = showing ? 'Tampil' : 'Sembunyi';
        });
        unlockPassWrap.append(inputUnlockPass, btnToggleUnlock);
        lblUnlockPass.appendChild(unlockPassWrap);

        var unlockNote = document.createElement('div');
        unlockNote.className = 'option-group note-options';
        unlockNote.style.gridColumn = '1 / -1';
        unlockNote.innerHTML = '<span>🔓</span><p>Masukkan sandi yang benar untuk menyimpan salinan PDF tanpa kunci. Kosongkan jika hanya dibatasi izin cetak/salin.</p>';

        unlockGroup.append(lblUnlockPass, unlockNote);
        el['conversion-options'].appendChild(unlockGroup);
      } else if (toolName === 'remove-metadata') {
        var metaGroup = document.createElement('div');
        metaGroup.className = 'option-group';
        metaGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px; width: 100%;';

        var lblMetaType = document.createElement('label');
        lblMetaType.className = 'field compact';
        lblMetaType.innerHTML = '<span>Jenis File</span>';
        var selMetaType = document.createElement('select');
        selMetaType.id = 'remove-metadata-category';
        selMetaType.innerHTML =
          '<option value="auto" selected>Semua (Foto, PDF, Video, Audio)</option>' +
          '<option value="image">Foto (JPG, PNG, WebP)</option>' +
          '<option value="pdf">Dokumen PDF</option>' +
          '<option value="video">Video (MP4, MOV)</option>' +
          '<option value="audio">Audio (MP3, WAV)</option>';
        lblMetaType.appendChild(selMetaType);

        var metaNote = document.createElement('div');
        metaNote.className = 'option-group note-options';
        metaNote.style.gridColumn = '1 / -1';
        var metaNoteText = document.createElement('p');
        metaNoteText.id = 'remove-metadata-note';
        metaNoteText.textContent = 'Metadata dihapus langsung di browser tanpa menurunkan kualitas gambar, video, atau audio.';
        metaNote.innerHTML = '<span>ℹ</span>';
        metaNote.appendChild(metaNoteText);

        var syncMetaCategory = function () {
          var metaLib = window.AliDevRemoveMetadata;
          if (!metaLib || !metaLib.CATEGORY_SPECS) return;
          var cat = Object.prototype.hasOwnProperty.call(metaLib.CATEGORY_SPECS, selMetaType.value) ? selMetaType.value : 'auto';
          var spec = metaLib.CATEGORY_SPECS[cat];
          tools['remove-metadata'].accept = spec.accept;
          tools['remove-metadata'].extensions = spec.extensions.slice();
          tools['remove-metadata'].requirements = spec.requirements;
          if (el['file-picker']) el['file-picker'].accept = spec.accept;
          if (el['file-requirements']) el['file-requirements'].textContent = spec.requirements;
          if (cat !== 'auto' && state.files.length) validateFilesAgainstTool();
        };
        selMetaType.addEventListener('change', syncMetaCategory);
        syncMetaCategory();

        metaGroup.append(lblMetaType, metaNote);
        el['conversion-options'].appendChild(metaGroup);
      } else if (toolName === 'heic-to-image') {
        var heicGroup = document.createElement('div');
        heicGroup.className = 'option-group';
        heicGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; width: 100%;';

        var lblHeicFmt = document.createElement('label');
        lblHeicFmt.className = 'field compact';
        lblHeicFmt.innerHTML = '<span>Format Hasil</span>';
        var selHeicFmt = document.createElement('select');
        selHeicFmt.id = 'heic-format-select';
        selHeicFmt.innerHTML =
          '<option value="jpg" selected>JPG — kompatibel semua perangkat</option>' +
          '<option value="png">PNG — tajam tanpa kompresi</option>' +
          '<option value="webp">WebP — ukuran lebih ringan</option>';
        lblHeicFmt.appendChild(selHeicFmt);

        var lblHeicQual = document.createElement('label');
        lblHeicQual.className = 'field compact';
        lblHeicQual.id = 'heic-quality-wrap';
        lblHeicQual.innerHTML = '<span>Kualitas: <strong id="heic-quality-out">90%</strong></span>';
        var inpHeicQual = document.createElement('input');
        inpHeicQual.type = 'range';
        inpHeicQual.id = 'heic-quality-input';
        inpHeicQual.min = '50';
        inpHeicQual.max = '100';
        inpHeicQual.value = '90';
        inpHeicQual.addEventListener('input', function () {
          var out = document.getElementById('heic-quality-out');
          if (out) out.textContent = this.value + '%';
        });
        lblHeicQual.appendChild(inpHeicQual);

        selHeicFmt.addEventListener('change', function () {
          lblHeicQual.hidden = this.value === 'png';
        });

        heicGroup.append(lblHeicFmt, lblHeicQual);
        el['conversion-options'].appendChild(heicGroup);
      } else if (toolName === 'sign-pdf') {
        createSignPdfOptions();
      } else if (toolName === 'image-to-text') {
        var ocrGroup = document.createElement('div');
        ocrGroup.className = 'option-group';
        ocrGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; width: 100%;';

        var lblLang = document.createElement('label');
        lblLang.className = 'field compact';
        lblLang.innerHTML = '<span>Bahasa Dokumen Teks</span>';
        var selLang = document.createElement('select');
        selLang.id = 'ocr-lang-select';
        selLang.innerHTML = '<option value="ind+eng" selected>Indonesia &amp; English (Auto)</option>' +
                            '<option value="ind">Bahasa Indonesia (IND)</option>' +
                            '<option value="eng">English (ENG)</option>' +
                            '<option value="msa">Bahasa Malaysia (MS)</option>' +
                            '<option value="chi_sim">Bahasa China / Mandarin (ZH)</option>' +
                            '<option value="jpn">Bahasa Jepang (JP)</option>';
        lblLang.appendChild(selLang);

        var lblLayout = document.createElement('label');
        lblLayout.className = 'field compact';
        lblLayout.innerHTML = '<span>Mode Tata Letak Gambar</span>';
        var selLayout = document.createElement('select');
        selLayout.id = 'ocr-layout-select';
        selLayout.innerHTML = '<option value="auto" selected>Otomatis (Pisah Kolom &amp; Bersih)</option>' +
                              '<option value="single">Dokumen 1 Kolom Utuh</option>' +
                              '<option value="dense">Paragraf Rapat / Screenshot Teks</option>';
        lblLayout.appendChild(selLayout);

        var lblMerge = document.createElement('label');
        lblMerge.className = 'sign-checkbox';
        lblMerge.style.cssText = 'grid-column: 1 / -1; display: inline-flex; align-items: center; gap: 10px; padding: 4px 0; font-size: 0.78rem; font-weight: 600; color: var(--ink-soft); cursor: pointer;';
        var chkMerge = document.createElement('input');
        chkMerge.type = 'checkbox';
        chkMerge.id = 'ocr-merge-paragraphs';
        chkMerge.checked = true;
        chkMerge.style.cssText = 'width: 18px; height: 18px; min-height: 0; padding: 0; margin: 0; flex: 0 0 auto; accent-color: var(--purple);';
        var spanMerge = document.createElement('span');
        spanMerge.textContent = 'Rapikan tanda baca, spasi, & gabungkan baris kalimat terpotong otomatis';
        lblMerge.append(chkMerge, spanMerge);

        var lblNoteOcr = document.createElement('div');
        lblNoteOcr.className = 'option-group note-options';
        lblNoteOcr.style.gridColumn = '1 / -1';
        lblNoteOcr.innerHTML = '<span>ℹ</span><p>Menggunakan mesin lokal presisi tinggi (Tesseract 5 LSTM) dengan pemindaian adaptif otomatis agar huruf, angka, kutip, dan tanda baca terbaca lebih akurat. Hasil bisa langsung Anda edit sebelum diunduh.</p>';

        ocrGroup.append(lblLang, lblLayout, lblMerge, lblNoteOcr);
        el['conversion-options'].appendChild(ocrGroup);
      } else if (toolName === 'create-zip') {
        var zipGroup = document.createElement('div');
        zipGroup.className = 'option-group';
        zipGroup.style.cssText = 'display: grid; grid-template-columns: repeat(auto-fit, minmax(210px, 1fr)); gap: 12px; width: 100%;';

        var lblZipName = document.createElement('label');
        lblZipName.className = 'field compact';
        lblZipName.innerHTML = '<span>Nama File ZIP</span>';
        var inpZipName = document.createElement('input');
        inpZipName.type = 'text';
        inpZipName.id = 'zip-output-name';
        inpZipName.maxLength = 100;
        inpZipName.placeholder = 'Contoh: arsip_studio (otomatis .zip)';
        lblZipName.appendChild(inpZipName);

        var lblZipFolder = document.createElement('label');
        lblZipFolder.className = 'field compact';
        lblZipFolder.innerHTML = '<span>Folder di Dalam ZIP (Opsional)</span>';
        var inpZipFolder = document.createElement('input');
        inpZipFolder.type = 'text';
        inpZipFolder.id = 'zip-inner-folder';
        inpZipFolder.maxLength = 80;
        inpZipFolder.placeholder = 'Kosongkan atau isi nama folder';
        lblZipFolder.appendChild(inpZipFolder);

        var lblZipLevel = document.createElement('label');
        lblZipLevel.className = 'field compact';
        lblZipLevel.innerHTML = '<span>Mode Kompresi</span>';
        var selZipLevel = document.createElement('select');
        selZipLevel.id = 'zip-compression-level';
        selZipLevel.innerHTML =
          '<option value="balanced" selected>Standar — Seimbang untuk Semua File</option>' +
          '<option value="fast">Cepat — Kualitas Penuh Tanpa Kompresi (APK, Foto HD, Musik, Video)</option>' +
          '<option value="max">Maksimal — Ukuran Paling Kecil (Dokumen &amp; Teks)</option>';
        lblZipLevel.appendChild(selZipLevel);

        var lblZipNote = document.createElement('div');
        lblZipNote.className = 'option-group note-options';
        lblZipNote.style.gridColumn = '1 / -1';
        lblZipNote.innerHTML = '<span>ℹ</span><p>Mendukung semua jenis file (<strong>APK</strong>, foto resolusi tinggi, musik/audio, video, PDF, Word, kode) dengan kualitas asli terjaga. Setelah jadi ZIP, file bisa diunduh, dibuatkan Link &amp; QR, atau dibuka lagi lewat <strong>Buka &amp; Ekstrak ZIP</strong>.</p>';

        zipGroup.append(lblZipName, lblZipFolder, lblZipLevel, lblZipNote);
        el['conversion-options'].appendChild(zipGroup);
      } else if (toolName === 'extract-zip') {
        var extractRoot = document.createElement('div');
        extractRoot.id = 'zip-explorer-root';
        extractRoot.className = 'zip-explorer';
        el['conversion-options'].appendChild(extractRoot);
        renderZipExplorer();
      } else if (toolName === 'organize-pdf') {
        var organizeRoot = document.createElement('div');
        organizeRoot.id = 'organize-pdf-root';
        organizeRoot.className = 'organize-pdf-root';
        el['conversion-options'].appendChild(organizeRoot);
        renderOrganizePdfPanel();
      }
    }

    if (!skipClear) { clearFiles(); clearResults(); setStatus('Menunggu file...'); } 
    else {
      validateFilesAgainstTool();
      if (toolName === 'sign-pdf' && state.files.length) loadSignPdfPreview();
      if (toolName === 'extract-zip' && state.files.length) loadZipArchivePreview();
      if (toolName === 'organize-pdf' && state.files.length) syncOrganizePdfFiles();
    }
  }

  function createSignPdfOptions() {
    if (!el['conversion-options']) return;
    var panel = document.createElement('section');
    panel.className = 'sign-pdf-panel';
    panel.innerHTML =
      '<div class="sign-builder">' +
        '<div class="sign-builder-head"><div><p class="eyebrow">PEMBUAT TANDA TANGAN</p><h3>Tanda tangan Anda</h3></div><span class="sign-local-badge">100% lokal</span></div>' +
        '<div class="sign-tabs" role="tablist" aria-label="Cara membuat tanda tangan">' +
          '<button class="sign-tab is-active" type="button" data-sign-tab="draw" role="tab" aria-selected="true">Gambar</button>' +
          '<button class="sign-tab" type="button" data-sign-tab="type" role="tab" aria-selected="false">Ketik</button>' +
          '<button class="sign-tab" type="button" data-sign-tab="upload" role="tab" aria-selected="false">Unggah</button>' +
        '</div>' +
        '<div class="sign-pane is-active" data-sign-pane="draw">' +
          '<canvas id="sign-draw-canvas" class="sign-draw-canvas" aria-label="Area gambar tanda tangan"></canvas>' +
          '<div class="sign-draw-controls"><div class="sign-control-group"><span>Warna tinta</span><div class="sign-color-options"><button type="button" class="sign-color is-active" data-sign-ink="#111827" style="--ink:#111827" aria-label="Hitam"></button><button type="button" class="sign-color" data-sign-ink="#1d4ed8" style="--ink:#1d4ed8" aria-label="Biru"></button><button type="button" class="sign-color" data-sign-ink="#b91c1c" style="--ink:#b91c1c" aria-label="Merah"></button></div></div>' +
          '<label class="sign-control-group">Ketebalan pena<select id="sign-pen-width"><option value="2">Tipis</option><option value="3" selected>Sedang</option><option value="5">Tebal</option></select></label>' +
          '<div class="sign-draw-actions"><button class="history-action" type="button" id="sign-undo">Undo</button><button class="history-action is-danger" type="button" id="sign-clear">Hapus</button></div></div>' +
        '</div>' +
        '<div class="sign-pane" data-sign-pane="type" hidden>' +
          '<label class="field compact"><span>Nama / tanda tangan</span><input type="text" id="sign-type-name" maxlength="80" placeholder="Ketik nama Anda"></label>' +
          '<div class="sign-type-grid"><label class="field compact"><span>Gaya tulisan</span><select id="sign-type-font"><option value="cursive">Klasik</option><option value="serif">Kaligrafi Serif</option><option value="monospace">Tanda tangan modern</option><option value="fantasy">Ekspresif</option></select></label><div class="sign-control-group"><span>Warna tinta</span><div class="sign-color-options"><button type="button" class="sign-color is-active" data-sign-type-ink="#111827" style="--ink:#111827" aria-label="Hitam"></button><button type="button" class="sign-color" data-sign-type-ink="#1d4ed8" style="--ink:#1d4ed8" aria-label="Biru"></button><button type="button" class="sign-color" data-sign-type-ink="#b91c1c" style="--ink:#b91c1c" aria-label="Merah"></button></div></div></div>' +
          '<p class="sign-hint">Tanda tangan PNG transparan diperbarui otomatis saat Anda mengetik.</p>' +
        '</div>' +
        '<div class="sign-pane" data-sign-pane="upload" hidden>' +
          '<label class="field compact"><span>File tanda tangan PNG / JPG</span><input id="sign-upload-input" type="file" accept="image/png,image/jpeg,.png,.jpg,.jpeg"></label>' +
          '<label class="sign-checkbox"><input id="sign-remove-white" type="checkbox" checked> Hapus latar putih otomatis</label>' +
          '<p class="sign-hint">Piksel terang akan dibuat transparan; gunakan PNG transparan untuk hasil terbaik.</p>' +
        '</div>' +
        '<div class="sign-save-row"><label class="sign-checkbox"><input id="sign-include-date" type="checkbox"> Sertakan tanggal di bawah TTD</label><div><button class="history-action" id="sign-save" type="button">Simpan TTD</button><button class="history-action" id="sign-use-saved" type="button">Pakai TTD Tersimpan</button><button class="history-action is-danger" id="sign-delete-saved" type="button">Hapus TTD</button></div></div>' +
      '</div>' +
      '<div class="sign-preview-section">' +
        '<div class="sign-preview-head"><div><p class="eyebrow">PRATINJAU & PENEMPATAN</p><h3>Letakkan tanda tangan</h3></div><div class="sign-page-nav"><button class="history-action" id="sign-prev-page" type="button">← Prev</button><span id="sign-page-label">Pilih PDF</span><button class="history-action" id="sign-next-page" type="button">Next →</button></div></div>' +
        '<div class="sign-preview-controls"><label class="field compact"><span>Cakupan</span><select id="sign-page-scope"><option value="current">Halaman ini saja</option><option value="all">Semua halaman</option></select></label><label class="field compact"><span>Ukuran TTD <strong id="sign-size-output">28%</strong></span><input id="sign-size-input" type="range" min="10" max="70" value="28"></label><label class="field compact"><span>Opasitas <strong id="sign-opacity-output">100%</strong></span><input id="sign-opacity-input" type="range" min="30" max="100" value="100"></label></div>' +
        '<div class="sign-pdf-stage" id="sign-pdf-stage"><canvas id="sign-pdf-canvas" hidden></canvas><p class="sign-preview-empty" id="sign-preview-empty">Pilih satu file PDF untuk memuat pratinjau halaman.</p><div class="sign-overlay" id="sign-pdf-overlay" hidden><img id="sign-overlay-image" alt="Pratinjau tanda tangan"><span class="sign-overlay-date" id="sign-overlay-date"></span><button class="sign-resize-handle" type="button" aria-label="Ubah ukuran tanda tangan"></button></div></div>' +
        '<p class="sign-hint">Geser kotak TTD, gunakan handle pojok kanan-bawah untuk mengubah ukuran, atau klik langsung di halaman PDF untuk memindahkan.</p>' +
      '</div>';
    el['conversion-options'].appendChild(panel);
    initializeSignPdfUi();
  }

  function initializeSignPdfUi() {
    var sign = state.signPdf;
    document.querySelectorAll('[data-sign-tab]').forEach(function (tab) {
      tab.addEventListener('click', function () { activateSignTab(this.dataset.signTab); });
    });
    document.querySelectorAll('[data-sign-ink]').forEach(function (button) {
      button.addEventListener('click', function () {
        sign.inkColor = this.dataset.signInk;
        document.querySelectorAll('[data-sign-ink]').forEach(function (item) { item.classList.toggle('is-active', item === button); });
        redrawSignatureCanvas();
      });
    });
    document.querySelectorAll('[data-sign-type-ink]').forEach(function (button) {
      button.addEventListener('click', function () {
        sign.typeInkColor = this.dataset.signTypeInk;
        document.querySelectorAll('[data-sign-type-ink]').forEach(function (item) { item.classList.toggle('is-active', item === button); });
        renderTypedSignature();
      });
    });
    var pen = document.getElementById('sign-pen-width');
    if (pen) pen.addEventListener('change', function () { sign.penWidth = Number(this.value); });
    var undo = document.getElementById('sign-undo');
    if (undo) undo.addEventListener('click', function () { sign.strokes.pop(); syncDrawnSignature(); });
    var clear = document.getElementById('sign-clear');
    if (clear) clear.addEventListener('click', function () { sign.strokes = []; setSignatureImage(''); redrawSignatureCanvas(); });
    var name = document.getElementById('sign-type-name');
    var font = document.getElementById('sign-type-font');
    if (name) name.addEventListener('input', renderTypedSignature);
    if (font) font.addEventListener('change', renderTypedSignature);
    var upload = document.getElementById('sign-upload-input');
    if (upload) upload.addEventListener('change', function () { if (this.files && this.files[0]) processUploadedSignature(this.files[0]); });
    var white = document.getElementById('sign-remove-white');
    if (white) white.addEventListener('change', function () { if (upload && upload.files && upload.files[0]) processUploadedSignature(upload.files[0]); });
    var includeDate = document.getElementById('sign-include-date');
    if (includeDate) includeDate.addEventListener('change', function () { sign.includeDate = this.checked; updateSignatureOverlay(); });
    var save = document.getElementById('sign-save');
    if (save) save.addEventListener('click', saveCurrentSignature);
    var useSaved = document.getElementById('sign-use-saved');
    if (useSaved) useSaved.addEventListener('click', useSavedSignature);
    var deleteSaved = document.getElementById('sign-delete-saved');
    if (deleteSaved) deleteSaved.addEventListener('click', deleteSavedSignature);
    var size = document.getElementById('sign-size-input');
    if (size) size.addEventListener('input', function () { sign.wRatio = Number(this.value) / 100; document.getElementById('sign-size-output').textContent = this.value + '%'; updateSignatureOverlay(); });
    var opacity = document.getElementById('sign-opacity-input');
    if (opacity) opacity.addEventListener('input', function () { sign.opacity = Number(this.value) / 100; document.getElementById('sign-opacity-output').textContent = this.value + '%'; updateSignatureOverlay(); });
    var prev = document.getElementById('sign-prev-page');
    var next = document.getElementById('sign-next-page');
    if (prev) prev.addEventListener('click', function () { if (sign.pageNumber > 1) { sign.pageNumber -= 1; renderSignPdfPage(); } });
    if (next) next.addEventListener('click', function () { if (sign.pageNumber < sign.pageCount) { sign.pageNumber += 1; renderSignPdfPage(); } });
    setupSignatureCanvas();
    setupSignOverlayInteractions();
    updateSignPageControls();
  }

  var signResizeBound = false;

  function activateSignTab(tabName) {
    document.querySelectorAll('[data-sign-tab]').forEach(function (tab) {
      var active = tab.dataset.signTab === tabName;
      tab.classList.toggle('is-active', active); tab.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-sign-pane]').forEach(function (pane) {
      var active = pane.dataset.signPane === tabName;
      pane.classList.toggle('is-active', active); pane.hidden = !active;
    });
    if (tabName === 'draw') setTimeout(redrawSignatureCanvas, 0);
  }

  function setupSignatureCanvas() {
    var canvas = document.getElementById('sign-draw-canvas');
    if (!canvas) return;
    var drawing = false;
    var activeStroke = null;
    function point(event) {
      var rect = canvas.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    }
    canvas.addEventListener('pointerdown', function (event) {
      event.preventDefault(); drawing = true; canvas.setPointerCapture(event.pointerId);
      activeStroke = { color: state.signPdf.inkColor, width: state.signPdf.penWidth, points: [point(event)] };
      state.signPdf.strokes.push(activeStroke); redrawSignatureCanvas();
    });
    canvas.addEventListener('pointermove', function (event) {
      if (!drawing || !activeStroke) return; event.preventDefault(); activeStroke.points.push(point(event)); redrawSignatureCanvas();
    });
    function end(event) {
      if (!drawing) return; drawing = false; activeStroke = null;
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      syncDrawnSignature();
    }
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    if (!signResizeBound) {
      signResizeBound = true;
      window.addEventListener('resize', function () {
        if (state.selectedTool !== 'sign-pdf') return;
        redrawSignatureCanvas();
        updateSignatureOverlay();
      });
    }
    setTimeout(redrawSignatureCanvas, 0);
  }

  function redrawSignatureCanvas() {
    var canvas = document.getElementById('sign-draw-canvas');
    if (!canvas) return;
    var rect = canvas.getBoundingClientRect();
    var width = Math.max(1, Math.round(rect.width)); var height = Math.max(1, Math.round(rect.height));
    var dpr = window.devicePixelRatio || 1;
    if (canvas.width !== width * dpr || canvas.height !== height * dpr) { canvas.width = width * dpr; canvas.height = height * dpr; }
    var ctx = canvas.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, height);
    state.signPdf.strokes.forEach(function (stroke) {
      if (!stroke.points.length) return;
      ctx.strokeStyle = stroke.color; ctx.lineWidth = stroke.width; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.moveTo(stroke.points[0].x, stroke.points[0].y);
      for (var i = 1; i < stroke.points.length; i += 1) ctx.lineTo(stroke.points[i].x, stroke.points[i].y);
      if (stroke.points.length === 1) ctx.lineTo(stroke.points[0].x + 0.1, stroke.points[0].y + 0.1);
      ctx.stroke();
    });
  }

  function trimTransparentCanvas(sourceCanvas, padding) {
    var w = sourceCanvas.width; var h = sourceCanvas.height;
    if (!w || !h) return null;
    var ctx = sourceCanvas.getContext('2d');
    var data = ctx.getImageData(0, 0, w, h).data;
    var minX = w, minY = h, maxX = -1, maxY = -1;
    for (var y = 0; y < h; y += 1) {
      for (var x = 0; x < w; x += 1) {
        if (data[(y * w + x) * 4 + 3] > 8) {
          if (x < minX) minX = x;
          if (x > maxX) maxX = x;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < minX || maxY < minY) return null;
    var pad = Math.max(0, padding || 10);
    var sx = Math.max(0, minX - pad);
    var sy = Math.max(0, minY - pad);
    var sw = Math.min(w - sx, (maxX - minX + 1) + pad * 2);
    var sh = Math.min(h - sy, (maxY - minY + 1) + pad * 2);
    var out = document.createElement('canvas');
    out.width = Math.max(1, sw); out.height = Math.max(1, sh);
    out.getContext('2d').drawImage(sourceCanvas, sx, sy, sw, sh, 0, 0, sw, sh);
    return out;
  }

  function syncDrawnSignature() {
    redrawSignatureCanvas();
    var canvas = document.getElementById('sign-draw-canvas');
    if (!canvas || !state.signPdf.strokes.length) { setSignatureImage(''); return; }
    var trimmed = trimTransparentCanvas(canvas, 12);
    setSignatureImage((trimmed || canvas).toDataURL('image/png'));
  }

  function renderTypedSignature() {
    var name = document.getElementById('sign-type-name');
    if (!name || !name.value.trim()) { setSignatureImage(''); return; }
    var font = document.getElementById('sign-type-font');
    var canvas = document.createElement('canvas'); canvas.width = 1400; canvas.height = 420;
    var ctx = canvas.getContext('2d');
    var fontMap = {
      cursive: '"Brush Script MT", "Segoe Script", cursive',
      serif: 'Georgia, "Times New Roman", serif',
      monospace: '"Courier New", monospace',
      fantasy: '"Palatino Linotype", "Book Antiqua", Georgia, serif'
    };
    ctx.fillStyle = state.signPdf.typeInkColor || '#111827';
    ctx.font = 'italic 180px ' + (fontMap[font ? font.value : 'cursive'] || 'cursive');
    ctx.textBaseline = 'middle';
    var text = name.value.trim(); var metrics = ctx.measureText(text); var scale = Math.min(1, 1280 / Math.max(1, metrics.width));
    ctx.save(); ctx.translate(60, 210); ctx.scale(scale, scale); ctx.fillText(text, 0, 0); ctx.restore();
    var trimmed = trimTransparentCanvas(canvas, 14);
    setSignatureImage((trimmed || canvas).toDataURL('image/png'));
  }

  async function processUploadedSignature(file) {
    try {
      var image = await loadImageFromUrl(await readFileAsDataUrl(file));
      var ratio = Math.min(1, 1400 / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
      var width = Math.max(1, Math.round((image.naturalWidth || image.width) * ratio)); var height = Math.max(1, Math.round((image.naturalHeight || image.height) * ratio));
      var canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      var ctx = canvas.getContext('2d'); ctx.drawImage(image, 0, 0, width, height);
      var removeWhite = document.getElementById('sign-remove-white');
      if (removeWhite && removeWhite.checked) {
        var pixels = ctx.getImageData(0, 0, width, height); var data = pixels.data;
        for (var i = 0; i < data.length; i += 4) if (data[i] > 235 && data[i + 1] > 235 && data[i + 2] > 235) data[i + 3] = 0;
        ctx.putImageData(pixels, 0, 0);
      }
      setSignatureImage(canvas.toDataURL('image/png'));
    } catch (error) { showToast('Gagal membaca gambar tanda tangan: ' + getErrorMessage(error), 'error'); }
  }

  function isSafeSignatureDataUrl(value) {
    return typeof value === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(value);
  }

  function setSignatureImage(dataUrl) {
    var safeUrl = dataUrl && isSafeSignatureDataUrl(dataUrl) ? dataUrl : '';
    state.signPdf.signatureDataUrl = safeUrl;
    state.signPdf.signatureWidth = 0; state.signPdf.signatureHeight = 0;
    if (!safeUrl) { updateSignatureOverlay(); return; }
    var image = new Image(); image.onload = function () {
      state.signPdf.signatureWidth = image.naturalWidth || image.width;
      state.signPdf.signatureHeight = image.naturalHeight || image.height;
      updateSignatureOverlay();
    }; image.onerror = function () { showToast('Gambar tanda tangan tidak valid.', 'error'); }; image.src = safeUrl;
  }

  function saveCurrentSignature() {
    if (!state.signPdf.signatureDataUrl) { showToast('Buat tanda tangan terlebih dahulu.', 'error'); return; }
    safeStorageSet('aliRafqiFileStudio.savedSignature.v1', JSON.stringify({ dataUrl: state.signPdf.signatureDataUrl, width: state.signPdf.signatureWidth, height: state.signPdf.signatureHeight }));
    showToast('Tanda tangan disimpan di perangkat ini.', 'success');
  }

  function useSavedSignature() {
    try {
      var stored = JSON.parse(safeStorageGet('aliRafqiFileStudio.savedSignature.v1') || 'null');
      if (!stored || !isSafeSignatureDataUrl(stored.dataUrl)) throw new Error('TTD tersimpan tidak valid.');
      setSignatureImage(stored.dataUrl); showToast('Tanda tangan tersimpan digunakan.', 'success');
    } catch (error) { showToast('Tidak dapat memuat TTD tersimpan.', 'error'); }
  }

  function deleteSavedSignature() {
    try { localStorage.removeItem('aliRafqiFileStudio.savedSignature.v1'); showToast('Tanda tangan tersimpan dihapus.', 'success'); }
    catch (error) { showToast('Gagal menghapus TTD tersimpan.', 'error'); }
  }

  function getSignSurfaceRect() {
    var stage = document.getElementById('sign-pdf-stage');
    var canvas = document.getElementById('sign-pdf-canvas');
    var target = (canvas && !canvas.hidden && canvas.getBoundingClientRect().height > 1) ? canvas : stage;
    if (!target) return { left: 0, top: 0, width: 1, height: 1 };
    var rect = target.getBoundingClientRect();
    return {
      left: rect.left,
      top: rect.top,
      width: Math.max(1, rect.width),
      height: Math.max(1, rect.height)
    };
  }

  function setupSignOverlayInteractions() {
    var stage = document.getElementById('sign-pdf-stage'); var overlay = document.getElementById('sign-pdf-overlay');
    if (!stage || !overlay) return;
    stage.addEventListener('pointerdown', function (event) {
      if (!state.signPdf.signatureDataUrl || event.target.closest('#sign-pdf-overlay')) return;
      moveSignatureToPoint(event.clientX, event.clientY); event.preventDefault();
    });
    overlay.addEventListener('pointerdown', function (event) {
      if (!state.signPdf.signatureDataUrl) return; event.preventDefault(); event.stopPropagation();
      var resizing = Boolean(event.target.closest('.sign-resize-handle')); var startX = event.clientX; var startY = event.clientY;
      var initialX = state.signPdf.xRatio; var initialY = state.signPdf.yRatio; var initialW = state.signPdf.wRatio;
      function move(moveEvent) {
        var rect = getSignSurfaceRect();
        if (resizing) state.signPdf.wRatio = Math.max(.10, Math.min(.70, initialW + ((moveEvent.clientX - startX) / rect.width)));
        else { state.signPdf.xRatio = initialX + ((moveEvent.clientX - startX) / rect.width); state.signPdf.yRatio = initialY + ((moveEvent.clientY - startY) / rect.height); }
        syncSignSizeControl(); updateSignatureOverlay();
      }
      function end() { document.removeEventListener('pointermove', move); document.removeEventListener('pointerup', end); }
      document.addEventListener('pointermove', move); document.addEventListener('pointerup', end);
    });
  }

  function moveSignatureToPoint(clientX, clientY) {
    var rect = getSignSurfaceRect();
    state.signPdf.xRatio = ((clientX - rect.left) / rect.width) - (state.signPdf.wRatio / 2);
    state.signPdf.yRatio = ((clientY - rect.top) / rect.height) - (state.signPdf.hRatio / 2);
    updateSignatureOverlay();
  }

  function updateSignatureOverlay() {
    var stage = document.getElementById('sign-pdf-stage'); var overlay = document.getElementById('sign-pdf-overlay'); var image = document.getElementById('sign-overlay-image'); var date = document.getElementById('sign-overlay-date');
    if (!stage || !overlay || !image) return;
    var sign = state.signPdf;
    if (!sign.signatureDataUrl || !sign.pdfDocument) { overlay.hidden = true; return; }
    var rect = getSignSurfaceRect();
    var aspect = sign.signatureWidth && sign.signatureHeight ? sign.signatureWidth / sign.signatureHeight : 3.5;
    sign.hRatio = Math.max(.035, Math.min(.9, sign.wRatio * rect.width / (aspect * rect.height)));
    sign.xRatio = Math.max(0, Math.min(1 - sign.wRatio, sign.xRatio)); sign.yRatio = Math.max(0, Math.min(1 - sign.hRatio, sign.yRatio));
    image.src = sign.signatureDataUrl; overlay.hidden = false; overlay.style.left = (sign.xRatio * 100) + '%'; overlay.style.top = (sign.yRatio * 100) + '%'; overlay.style.width = (sign.wRatio * 100) + '%'; overlay.style.opacity = sign.opacity;
    if (date) { date.hidden = !sign.includeDate; date.textContent = sign.includeDate ? indonesianDate() : ''; }
  }

  function syncSignSizeControl() {
    var size = document.getElementById('sign-size-input'); var output = document.getElementById('sign-size-output');
    if (size) size.value = String(Math.round(state.signPdf.wRatio * 100)); if (output) output.textContent = Math.round(state.signPdf.wRatio * 100) + '%';
  }

  function clearSignPdfPreview() {
    var sign = state.signPdf; sign.renderToken += 1;
    if (sign.pdfDocument && sign.pdfDocument.destroy) { try { sign.pdfDocument.destroy(); } catch (e) {} }
    sign.pdfDocument = null; sign.pdfFile = null; sign.pageNumber = 1; sign.pageCount = 0;
    var stage = document.getElementById('sign-pdf-stage');
    var canvas = document.getElementById('sign-pdf-canvas'); var empty = document.getElementById('sign-preview-empty'); var overlay = document.getElementById('sign-pdf-overlay');
    if (stage) stage.classList.remove('has-pdf');
    if (canvas) { canvas.width = 1; canvas.height = 1; canvas.hidden = true; }
    if (empty) { empty.hidden = false; empty.textContent = 'Pilih satu file PDF untuk memuat pratinjau halaman.'; }
    if (overlay) overlay.hidden = true; updateSignPageControls();
  }

  async function loadSignPdfPreview() {
    if (state.selectedTool !== 'sign-pdf' || !state.files[0]) return;
    var sign = state.signPdf; var file = state.files[0]; var token = ++sign.renderToken;
    var empty = document.getElementById('sign-preview-empty'); if (empty) { empty.hidden = false; empty.textContent = 'Memuat halaman PDF…'; }
    try {
      await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'pdfjsLib'); configurePdfWorker();
      var buffer = await readFileAsArrayBuffer(file); var documentTask = window.pdfjsLib.getDocument({ data: new Uint8Array(buffer) }); var pdf = await documentTask.promise;
      if (token !== sign.renderToken || state.selectedTool !== 'sign-pdf') { if (pdf.destroy) pdf.destroy(); return; }
      if (sign.pdfDocument && sign.pdfDocument !== pdf && sign.pdfDocument.destroy) { try { sign.pdfDocument.destroy(); } catch (e) {} }
      sign.pdfDocument = pdf; sign.pdfFile = file; sign.pageCount = pdf.numPages; sign.pageNumber = 1; updateSignPageControls(); await renderSignPdfPage();
    } catch (error) {
      if (token !== sign.renderToken) return;
      if (empty) empty.textContent = 'Pratinjau PDF gagal dimuat.';
      showToast('Gagal memuat pratinjau PDF: ' + getErrorMessage(error), 'error');
    }
  }

  async function renderSignPdfPage() {
    var sign = state.signPdf; var stage = document.getElementById('sign-pdf-stage'); var canvas = document.getElementById('sign-pdf-canvas'); var empty = document.getElementById('sign-preview-empty');
    if (!sign.pdfDocument || !canvas) return;
    var token = sign.renderToken;
    try {
      var page = await sign.pdfDocument.getPage(sign.pageNumber); var viewport = page.getViewport({ scale: 1.6 });
      var ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Browser tidak dapat membuat kanvas pratinjau PDF.');
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height); canvas.hidden = false;
      if (stage) stage.classList.add('has-pdf');
      if (empty) empty.hidden = true;
      await page.render({ canvasContext: ctx, viewport: viewport }).promise;
      page.cleanup();
      if (token !== sign.renderToken) return;
      updateSignPageControls(); updateSignatureOverlay();
    } catch (error) { showToast('Gagal merender halaman PDF: ' + getErrorMessage(error), 'error'); }
  }

  function updateSignPageControls() {
    var sign = state.signPdf; var label = document.getElementById('sign-page-label'); var prev = document.getElementById('sign-prev-page'); var next = document.getElementById('sign-next-page');
    if (label) label.textContent = sign.pageCount ? 'Halaman ' + sign.pageNumber + ' dari ' + sign.pageCount : 'Pilih PDF';
    if (prev) prev.disabled = sign.pageNumber <= 1; if (next) next.disabled = !sign.pageCount || sign.pageNumber >= sign.pageCount;
  }

  function getFileStem(filename, fallback) {
    var name = String(filename || '');
    var dotIdx = name.lastIndexOf('.');
    var stem = dotIdx > 0 ? name.substring(0, dotIdx) : name;
    return stem.trim() || (fallback || 'file');
  }

  function sanitizePdfWinAnsiText(raw, fallback) {
    var cleaned = String(raw == null ? '' : raw)
      .replace(/[\r\n\t]+/g, ' ')
      .replace(/[^\x20-\x7E\u00A0-\u00FF]/g, '')
      .trim();
    return cleaned || (fallback || 'AliDev Studio');
  }

  async function signatureDataUrlToPngBytes(dataUrl) {
    if (/^data:image\/png;/i.test(String(dataUrl || ''))) {
      return dataUrlToUint8Array(dataUrl);
    }
    var img = await loadImageFromUrl(dataUrl);
    var c = document.createElement('canvas');
    c.width = Math.max(1, img.naturalWidth || img.width);
    c.height = Math.max(1, img.naturalHeight || img.height);
    var cctx = c.getContext('2d');
    if (!cctx) throw new Error('Kanvas tidak tersedia untuk tanda tangan.');
    cctx.drawImage(img, 0, 0);
    var pngUrl = c.toDataURL('image/png');
    c.width = 0; c.height = 0;
    return dataUrlToUint8Array(pngUrl);
  }

  async function signPdfFile(file) {
    var sign = state.signPdf; var scope = document.getElementById('sign-page-scope');
    var sourceBytes = await readFileAsArrayBuffer(file); var pdfDoc = await window.PDFLib.PDFDocument.load(sourceBytes, { ignoreEncryption: true });
    var signatureBytes = await signatureDataUrlToPngBytes(sign.signatureDataUrl);
    var signature = await pdfDoc.embedPng(signatureBytes); var pages = pdfDoc.getPages();
    var targetPages = scope && scope.value === 'all' ? pages : [pages[Math.max(0, sign.pageNumber - 1)]];
    var dateFont = sign.includeDate ? await pdfDoc.embedFont(window.PDFLib.StandardFonts.Helvetica) : null;
    targetPages.forEach(function (page) {
      if (!page) return;
      var pw = page.getWidth(); var ph = page.getHeight();
      var rot = ((page.getRotation().angle % 360) + 360) % 360;
      var visW = (rot === 90 || rot === 270) ? ph : pw;
      var visH = (rot === 90 || rot === 270) ? pw : ph;

      var width = sign.wRatio * visW; var height = width * (signature.height / signature.width);
      var datePad = dateFont ? 14 : 0;
      var vx = Math.max(0, Math.min(visW - width, sign.xRatio * visW));
      var vy = Math.max(datePad, Math.min(visH - height, visH - (sign.yRatio * visH) - height));

      var drawX = vx, drawY = vy;
      var dateX = vx, dateY = Math.max(4, vy - 11);
      if (rot === 90) {
        drawX = pw - vy; drawY = vx;
        dateX = pw - dateY; dateY = vx;
      } else if (rot === 180) {
        drawX = pw - vx; drawY = ph - vy;
        dateX = pw - vx; dateY = ph - dateY;
      } else if (rot === 270) {
        drawX = vy; drawY = ph - vx;
        dateX = dateY; dateY = ph - vx;
      }

      page.drawImage(signature, { x: drawX, y: drawY, width: width, height: height, opacity: sign.opacity, rotate: window.PDFLib.degrees(rot) });
      if (dateFont) {
        page.drawText(indonesianDate(), {
          x: dateX, y: dateY,
          size: Math.max(7, Math.min(11, width / 18)),
          font: dateFont,
          color: window.PDFLib.rgb(0.07, 0.09, 0.15),
          opacity: sign.opacity,
          rotate: window.PDFLib.degrees(rot)
        });
      }
    });
    var pdfBytes = await pdfDoc.save(); var baseName = file.name.replace(/\.pdf$/i, '') || 'dokumen';
    return { blob: new Blob([pdfBytes], { type: 'application/pdf' }), filename: baseName + '_signed.pdf', sourceName: file.name, note: 'Ditandatangani secara lokal' };
  }

  function dataUrlToUint8Array(dataUrl) {
    var base64 = String(dataUrl).split(',')[1]; if (!base64) throw new Error('Data tanda tangan PNG tidak valid.');
    var binary = atob(base64); var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }

  function indonesianDate() {
    try { return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'long', year: 'numeric' }).format(new Date()); }
    catch (error) { return new Date().toLocaleDateString(); }
  }

  function resolveFileExtWithMime(file) {
    var name = String((file && file.name) || '');
    var dotPos = name.lastIndexOf('.');
    var ext = dotPos !== -1 ? name.slice(dotPos + 1).toLowerCase().trim() : '';
    var mime = String((file && file.type) || '').toLowerCase().trim();
    if (!ext && mime) {
      var mimeExtMap = {
        'image/jpeg': 'jpg', 'image/jpg': 'jpg', 'image/pjpeg': 'jpg',
        'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
        'image/bmp': 'bmp', 'image/avif': 'avif', 'image/heic': 'heic',
        'image/heif': 'heif', 'image/svg+xml': 'svg', 'image/tiff': 'tiff',
        'image/x-icon': 'ico', 'image/vnd.microsoft.icon': 'ico',
        'application/pdf': 'pdf', 'text/plain': 'txt',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
        'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov',
        'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/wav': 'wav', 'audio/x-wav': 'wav',
        'application/zip': 'zip', 'application/x-zip-compressed': 'zip'
      };
      ext = mimeExtMap[mime] || '';
    }
    return { ext: ext, mime: mime };
  }

  function isFileAllowedForTool(file, tool) {
    if (!tool || tool.extensions.indexOf('*') !== -1) return true;
    var info = resolveFileExtWithMime(file);
    if (tool.acceptsAllImages) {
      if (info.mime.indexOf('image/') === 0) return true;
      if (info.ext && ALL_IMAGE_EXTENSIONS.indexOf(info.ext) !== -1) return true;
    }
    if (info.ext && tool.extensions.indexOf(info.ext) !== -1) return true;
    if (info.mime === 'application/pdf' && tool.extensions.indexOf('pdf') !== -1) return true;
    if (info.mime === 'video/mp4' && tool.extensions.indexOf('mp4') !== -1) return true;
    if (info.mime === 'video/webm' && tool.extensions.indexOf('webm') !== -1) return true;
    if (info.mime === 'video/quicktime' && tool.extensions.indexOf('mov') !== -1) return true;
    if ((info.mime === 'audio/mpeg' || info.mime === 'audio/mp3') && tool.extensions.indexOf('mp3') !== -1) return true;
    if ((info.mime === 'audio/wav' || info.mime === 'audio/x-wav') && tool.extensions.indexOf('wav') !== -1) return true;
    if ((info.mime === 'application/zip' || info.mime === 'application/x-zip-compressed') && tool.extensions.indexOf('zip') !== -1) return true;
    return false;
  }

  function addFiles(newFiles) {
    if (state.processing) return [];
    var tool = tools[state.selectedTool];
    var totalSize = state.files.reduce(function (sum, f) { return sum + f.size; }, 0);
    var addedCount = 0;
    var snapshotPromises = [];

    newFiles.forEach(function (file) {
      if (state.files.length >= tool.maxFiles) { setStatus('Maksimal ' + tool.maxFiles + ' file.', true); return; }
      var info = resolveFileExtWithMime(file);
      if (!isFileAllowedForTool(file, tool)) {
        setStatus('Format ' + (info.ext ? info.ext.toUpperCase() : (info.mime || 'file')) + ' tidak didukung.', true);
        return;
      }
      if (file.size > MAX_FILE_SIZE) { setStatus(file.name + ' melebihi batas 80MB.', true); return; }
      if (totalSize + file.size > MAX_TOTAL_SIZE) { setStatus('Total ukuran melampaui 200MB.', true); return; }
      if (state.files.some(function (f) { return f.name === file.name && f.size === file.size; })) return;

      var previewKey = getFilePreviewCacheKey(file);
      if (filePreviewCache[previewKey] && filePreviewCache[previewKey].broken) {
        delete filePreviewCache[previewKey];
      }

      state.files.push(file); totalSize += file.size; addedCount++;
      var snapP = snapshotFileToMemory(file).then(function (memFile) {
        if (memFile && memFile !== file) {
          var existing = filePreviewCache[previewKey];
          if (existing && existing.broken) {
            delete filePreviewCache[previewKey];
            if (state.files.indexOf(memFile) !== -1) renderFiles();
          }
        }
        return memFile;
      });
      snapshotPromises.push(snapP);
    });

    if (addedCount > 0) {
      renderFiles(); setStatus(state.files.length + ' file siap diproses.');
      if (state.selectedTool === 'sign-pdf') loadSignPdfPreview();
      if (state.selectedTool === 'extract-zip') loadZipArchivePreview();
      if (state.selectedTool === 'organize-pdf') syncOrganizePdfFiles();
    }
    return snapshotPromises;
  }

  function validateFilesAgainstTool() {
    var tool = tools[state.selectedTool];
    var validFiles = state.files.filter(function (file) {
      return isFileAllowedForTool(file, tool);
    });
    if (validFiles.length !== state.files.length) { state.files = validFiles; setStatus('Beberapa file dihapus.', true); }
    if (state.files.length > tool.maxFiles) { state.files = state.files.slice(0, tool.maxFiles); setStatus('Jumlah file dipangkas.', true); }
    renderFiles();
    if (state.selectedTool === 'sign-pdf') {
      if (state.files.length) loadSignPdfPreview();
      else clearSignPdfPreview();
    }
    if (state.selectedTool === 'extract-zip') {
      if (state.files.length) loadZipArchivePreview();
      else clearZipExtractState();
    }
    if (state.selectedTool === 'organize-pdf') {
      if (state.files.length) syncOrganizePdfFiles();
      else clearOrganizePdfState();
    }
  }

  var filePreviewCache = Object.create(null);

  function getFilePreviewCacheKey(file) {
    return [file.name || '', file.size || 0, file.lastModified || 0, file.type || ''].join('|');
  }

  function clearFilePreviewCache() {
    Object.keys(filePreviewCache).forEach(function (key) {
      var entry = filePreviewCache[key];
      if (entry && entry.url && entry.revoke) {
        try { URL.revokeObjectURL(entry.url); } catch (e) {}
      }
      delete filePreviewCache[key];
    });
  }

  function resolveFilePreviewKind(file) {
    var mime = String((file && file.type) || '').toLowerCase();
    var meta = getZipExtBadgeMeta(file && file.name);
    if (mime.indexOf('image/') === 0 || meta.toneClass === 'tone-img') return 'image';
    if (mime.indexOf('video/') === 0 || meta.toneClass === 'tone-video') return 'video';
    if (mime === 'application/pdf' || meta.toneClass === 'tone-pdf') return 'pdf';
    return 'other';
  }

  function captureVideoThumbnailDataUrl(file) {
    return new Promise(function (resolve) {
      var tempUrl = '';
      try {
        tempUrl = URL.createObjectURL(file);
      } catch (e) {
        resolve('');
        return;
      }
      var video = document.createElement('video');
      var settled = false;
      var finish = function (dataUrl) {
        if (settled) return;
        settled = true;
        try { video.pause(); } catch (e) {}
        try { video.removeAttribute('src'); video.load(); } catch (e) {}
        if (tempUrl) { try { URL.revokeObjectURL(tempUrl); } catch (e) {} }
        resolve(dataUrl || '');
      };
      var timer = setTimeout(function () { finish(''); }, 4000);
      video.muted = true;
      video.playsInline = true;
      video.preload = 'metadata';
      video.addEventListener('error', function () { clearTimeout(timer); finish(''); }, { once: true });
      video.addEventListener('loadeddata', function () {
        var seekTarget = (video.duration && isFinite(video.duration)) ? Math.min(0.6, Math.max(0.05, video.duration * 0.15)) : 0;
        var draw = function () {
          try {
            var vw = video.videoWidth || 160;
            var vh = video.videoHeight || 120;
            var scale = Math.min(1, 180 / Math.max(vw, vh));
            var canvas = document.createElement('canvas');
            canvas.width = Math.max(2, Math.round(vw * scale));
            canvas.height = Math.max(2, Math.round(vh * scale));
            var ctx = canvas.getContext('2d');
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              clearTimeout(timer);
              finish(canvas.toDataURL('image/jpeg', 0.72));
              return;
            }
          } catch (e) {}
          clearTimeout(timer);
          finish('');
        };
        if (seekTarget > 0 && typeof video.currentTime === 'number') {
          video.addEventListener('seeked', draw, { once: true });
          try { video.currentTime = seekTarget; } catch (e) { draw(); }
        } else {
          draw();
        }
      }, { once: true });
      video.src = tempUrl;
    });
  }

  function capturePdfThumbnailDataUrl(file) {
    if (!window.pdfjsLib || typeof window.pdfjsLib.getDocument !== 'function') {
      return Promise.resolve('');
    }
    return readFileAsArrayBuffer(file).then(function (buf) {
      var loadingTask = window.pdfjsLib.getDocument({ data: buf });
      return loadingTask.promise.then(function (pdf) {
        return pdf.getPage(1).then(function (page) {
          var baseVp = page.getViewport({ scale: 1 });
          var scale = Math.min(1.2, 160 / Math.max(1, baseVp.width));
          var vp = page.getViewport({ scale: scale });
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(2, Math.round(vp.width));
          canvas.height = Math.max(2, Math.round(vp.height));
          var ctx = canvas.getContext('2d');
          if (!ctx) {
            try { page.cleanup(); } catch (e) {}
            try { pdf.destroy(); } catch (e) {}
            return '';
          }
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          return page.render({ canvasContext: ctx, viewport: vp }).promise.then(function () {
            var dataUrl = canvas.toDataURL('image/jpeg', 0.76);
            canvas.width = 0;
            canvas.height = 0;
            try { page.cleanup(); } catch (e) {}
            try { pdf.destroy(); } catch (e) {}
            return dataUrl;
          }, function () {
            canvas.width = 0;
            canvas.height = 0;
            try { page.cleanup(); } catch (e) {}
            try { pdf.destroy(); } catch (e) {}
            return '';
          });
        }, function () {
          try { pdf.destroy(); } catch (e) {}
          return '';
        });
      });
    }).catch(function () {
      return '';
    });
  }

  function populateThumbnailBox(box, file, kind) {
    var key = getFilePreviewCacheKey(file);
    var cached = filePreviewCache[key];

    var applyImage = function (url) {
      if (!url || !box.isConnected) return;
      var img = document.createElement('img');
      img.className = 'file-thumb-img';
      img.alt = 'Pratinjau ' + (file.name || 'file');
      img.onerror = function () {
        if (!box.isConnected) return;
        var badge = document.createElement('span');
        badge.className = 'file-type';
        badge.textContent = '!';
        badge.title = 'Pratinjau tidak bisa dibuka — file mungkin HEIC/Live Photo, rusak, atau belum terunduh penuh.';
        badge.setAttribute('aria-label', badge.title);
        box.replaceChildren(badge);
        filePreviewCache[key] = { url: '', revoke: false, broken: true };
        var row = box.closest('.file-item, li');
        if (row && !row.querySelector('.file-warn-tag')) {
          var metaEl = row.querySelector('.file-detail span, .file-size');
          if (metaEl && metaEl.textContent && metaEl.textContent.indexOf('format belum terbaca') === -1) {
            var warn = document.createElement('span');
            warn.className = 'file-warn-tag';
            warn.textContent = ' · format belum terbaca browser';
            metaEl.append(warn);
          }
        }
        try { URL.revokeObjectURL(url); } catch (e) {}
      };
      img.src = url;
      box.replaceChildren(img);
      if (kind === 'video') {
        var playBadge = document.createElement('span');
        playBadge.className = 'file-thumb-play';
        playBadge.setAttribute('aria-hidden', 'true');
        playBadge.textContent = '▶';
        box.append(playBadge);
      }
    };

    if (cached) {
      if (cached.broken) {
        var brokenBadge = document.createElement('span');
        brokenBadge.className = 'file-type';
        brokenBadge.textContent = '!';
        brokenBadge.title = 'Pratinjau tidak bisa dibuka — file mungkin HEIC/Live Photo, rusak, atau belum terunduh penuh.';
        box.replaceChildren(brokenBadge);
        return;
      }
      if (typeof cached.then === 'function') {
        cached.then(function (entry) {
          if (entry && entry.url) applyImage(entry.url);
        });
      } else if (cached.url) {
        applyImage(cached.url);
      }
      return;
    }

    if (kind === 'image') {
      resolveSnapshotFile(file).then(function (target) {
        if (!box.isConnected) return;
        if (filePreviewCache[key] && filePreviewCache[key].url && !filePreviewCache[key].broken) {
          applyImage(filePreviewCache[key].url);
          return;
        }
        try {
          var objUrl = URL.createObjectURL(target || file);
          filePreviewCache[key] = { url: objUrl, revoke: true };
          applyImage(objUrl);
        } catch (e) {}
      });
      return;
    }

    if (kind === 'video') {
      filePreviewCache[key] = captureVideoThumbnailDataUrl(file).then(function (dataUrl) {
        var entry = { url: dataUrl, revoke: false };
        filePreviewCache[key] = entry;
        if (dataUrl) applyImage(dataUrl);
        return entry;
      });
      return;
    }

    if (kind === 'pdf') {
      filePreviewCache[key] = capturePdfThumbnailDataUrl(file).then(function (dataUrl) {
        var entry = { url: dataUrl, revoke: false };
        filePreviewCache[key] = entry;
        if (dataUrl) applyImage(dataUrl);
        return entry;
      });
    }
  }

  function createFilePreviewElement(file, isGridCard) {
    var meta = getZipExtBadgeMeta(file && file.name);
    var kind = resolveFilePreviewKind(file);
    var box = document.createElement('div');
    box.className = isGridCard ? 'zip-card-thumb' : 'file-thumb';

    var badge = document.createElement('span');
    badge.className = 'zip-ext-badge ' + (isGridCard ? '' : 'is-sm ') + meta.toneClass;
    badge.textContent = meta.label;
    box.append(badge);

    if (kind === 'image' || kind === 'video' || kind === 'pdf') {
      queueMicrotask(function () {
        populateThumbnailBox(box, file, kind);
      });
    }
    return box;
  }

  function renderFiles() {
    if (!el['selected-files'] || !el['run-conversion'] || !el['selected-file-count'] || !el['file-list']) return;
    el['selected-files'].hidden = !state.files.length;
    el['run-conversion'].disabled = state.processing || !state.files.length;
    if (el['clear-files']) el['clear-files'].disabled = state.processing || !state.files.length;
    var totalBytes = state.files.reduce(function (sum, f) { return sum + (f.size || 0); }, 0);
    el['selected-file-count'].textContent = state.selectedTool === 'create-zip'
      ? (state.files.length + ' File Dipilih · ' + formatBytes(totalBytes))
      : (state.files.length + ' File Dipilih');

    var isZipGrid = state.selectedTool === 'create-zip';
    el['file-list'].classList.toggle('is-zip-grid', isZipGrid);
    el['file-list'].replaceChildren();

    state.files.forEach(function (file, index) {
      var li = document.createElement('li');
      if (isZipGrid) {
        li.className = 'zip-grid-card';
        var badgeMeta = getZipExtBadgeMeta(file.name);

        var topRow = document.createElement('div');
        topRow.className = 'zip-card-top';
        var titleSpan = document.createElement('span');
        titleSpan.className = 'zip-card-title';
        titleSpan.title = file.name;
        titleSpan.textContent = file.name;
        var removeBtn = document.createElement('button');
        removeBtn.className = 'remove-file';
        removeBtn.type = 'button';
        removeBtn.dataset.removeFile = String(index);
        removeBtn.setAttribute('aria-label', 'Hapus ' + file.name);
        removeBtn.innerHTML = '&times;';
        topRow.append(titleSpan, removeBtn);

        var thumbWrap = createFilePreviewElement(file, true);

        var metaRow = document.createElement('div');
        metaRow.className = 'zip-card-meta';
        var sizeTag = document.createElement('span');
        sizeTag.textContent = formatBytes(file.size);
        var extTag = document.createElement('span');
        extTag.textContent = badgeMeta.label;
        metaRow.append(sizeTag, extTag);

        li.append(topRow, thumbWrap, metaRow);
      } else {
        var thumbStd = createFilePreviewElement(file, false);
        var detailDiv = document.createElement('div');
        detailDiv.className = 'file-detail';
        var nameSpan = document.createElement('span'); nameSpan.className = 'file-name'; nameSpan.title = file.name; nameSpan.textContent = file.name;
        var sizeSpan = document.createElement('span'); sizeSpan.className = 'file-size'; sizeSpan.textContent = formatBytes(file.size);
        detailDiv.append(nameSpan, sizeSpan);
        var removeBtnStd = document.createElement('button'); removeBtnStd.className = 'remove-file'; removeBtnStd.type = 'button'; removeBtnStd.dataset.removeFile = String(index);
        removeBtnStd.setAttribute('aria-label', 'Hapus ' + file.name);
        removeBtnStd.innerHTML = '&times;';
        li.append(thumbStd, detailDiv, removeBtnStd);
      }
      el['file-list'].append(li);
    });
  }

  function clearFiles() {
    state.files = [];
    clearFilePreviewCache();
    if (state.selectedTool === 'sign-pdf') clearSignPdfPreview();
    if (state.selectedTool === 'extract-zip') clearZipExtractState();
    if (state.selectedTool === 'organize-pdf') clearOrganizePdfState();
    renderFiles();
  }

  function clearResults() {
    if (state.results && state.results.length) {
      state.results.forEach(function(r) {
        if (r.previewUrl) { URL.revokeObjectURL(r.previewUrl); }
        if (r.previewThumbnailUrl && r.previewThumbnailUrl.indexOf('blob:') === 0) { URL.revokeObjectURL(r.previewThumbnailUrl); }
      });
    }
    state.results = [];
    state.resultZipFolderFilter = '';
    if (el['results-section']) el['results-section'].hidden = true;
  }

  function renderResults() {
    if (!el['results-section'] || !el['download-all'] || !el['result-list']) return;
    el['results-section'].hidden = !state.results.length;
    el['download-all'].hidden = state.results.length < 2;
    if (el['save-all-gdrive']) el['save-all-gdrive'].hidden = state.results.length < 2;
    el['result-list'].replaceChildren();

    state.results.forEach(function (result, index) {
      var item = document.createElement('div'); item.className = 'result-item';

      var previewBox = document.createElement('div');
      previewBox.style.cssText = 'width: 100%; background-color: var(--paper-alt); border-radius: 8px; overflow: hidden; display: flex; justify-content: center; align-items: center; border: 1px solid var(--line);';
      if (result.isTransparentCutout) {
        previewBox.classList.add('removebg-checker-preview');
      }
      var type = result.blob.type || inferMimeTypeFromFilenameEs5(result.filename, '');
      var isPlainText = type === 'text/plain' || type.indexOf('text/plain') === 0;
      var isTextCode = !isPlainText && Boolean(result.extractMeta && isTextCodePreviewExtEs5(result.filename));
      var isDocx = type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' || /\.docx$/i.test(result.filename || '');
      var isZip = type === 'application/zip' || type === 'application/x-zip-compressed' || /\.zip$/i.test(result.filename || '');
      var isCloudShareAllowed = ALLOWED_SHARE_MIME_TYPES.indexOf(inferShareMimeType(result.blob, result.filename)) !== -1;

      var infoBar = document.createElement('div'); infoBar.style.cssText = 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; width: 100%; min-width: 0; max-width: 100%;';
      var copy = document.createElement('div'); copy.style.cssText = 'min-width: 0; max-width: 100%; flex: 1 1 200px; overflow: hidden;';
      var name = document.createElement('strong');
      name.textContent = result.filename;
      name.style.cssText = 'display: block; max-width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis;';
      var detail = document.createElement('div'); detail.style.cssText = 'font-size: 0.8em; color: var(--muted); overflow-wrap: anywhere; word-break: break-word;';
      detail.textContent = formatBytes(result.blob.size) + ' · dari ' + result.sourceName + (result.note ? ' · ' + result.note : '');
      copy.append(name, detail);

      if (type.startsWith('image/')) {
        var img = document.createElement('img'); img.src = result.previewUrl; img.alt = result.filename; img.style.cssText = 'max-width: 100%; max-height: 250px; object-fit: contain; display: block;';
        previewBox.append(img);
      } else if (type === 'application/pdf') {
        var iframe = document.createElement('iframe'); iframe.src = result.previewUrl; iframe.style.cssText = 'width: 100%; height: 350px; border: none; display: block;';
        previewBox.append(iframe);
      } else if (type.startsWith('audio/')) {
        var audio = document.createElement('audio'); audio.controls = true; audio.src = result.previewUrl; audio.style.cssText = 'width: 100%; margin: 15px;';
        previewBox.append(audio);
      } else if (type.startsWith('video/')) {
        var video = document.createElement('video'); video.controls = true; video.src = result.previewUrl; video.style.cssText = 'max-width: 100%; max-height: 300px; display: block;';
        previewBox.append(video);
      } else if (isZip && result.zipManifest && Array.isArray(result.zipManifest.entries)) {
        previewBox.className = 'zip-archive-contents';
        var zipBar = document.createElement('div');
        zipBar.className = 'zip-archive-bar';
        var zipTitle = document.createElement('strong');
        zipTitle.style.color = 'var(--purple)';
        zipTitle.textContent = 'ZIP · ' + result.zipManifest.entries.length + ' file di dalam arsip';
        var zipMeta = document.createElement('span');
        zipMeta.textContent = result.zipManifest.compressionLabel || 'Siap diunduh & dibagikan';
        zipBar.append(zipTitle, zipMeta);

        var zipRows = document.createElement('div');
        zipRows.className = 'zip-archive-rows';
        result.zipManifest.entries.forEach(function (entryItem) {
          var row = document.createElement('div');
          row.className = 'zip-archive-row';
          var left = document.createElement('div');
          left.className = 'zip-archive-row-left';
          var bMeta = getZipExtBadgeMeta(entryItem.path);
          var badge = document.createElement('span');
          badge.className = 'zip-ext-badge is-sm ' + bMeta.toneClass;
          badge.textContent = bMeta.label;
          var label = document.createElement('strong');
          label.textContent = entryItem.path;
          left.append(badge, label);
          var sz = document.createElement('span');
          sz.className = 'zip-archive-row-size';
          sz.textContent = formatBytes(entryItem.size);
          row.append(left, sz);
          zipRows.append(row);
        });
        previewBox.append(zipBar, zipRows);
      } else if (isDocx) {
        previewBox.style.flexDirection = 'column';
        previewBox.style.alignItems = 'stretch';

        var docxBar = document.createElement('div');
        docxBar.style.cssText = 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; padding: 10px 14px; border-bottom: 1px solid var(--line); font-size: 0.78rem; color: var(--ink-soft); width: 100%; background: var(--card);';
        var docxBadge = document.createElement('strong');
        docxBadge.style.cssText = 'color: var(--purple); font-size: 0.78rem;';
        docxBadge.textContent = 'W · Dokumen Word (.docx) · MS Word / WPS / Google Docs';
        var docxMeta = document.createElement('span');
        docxMeta.style.cssText = 'color: var(--muted); font-size: 0.75rem;';
        docxMeta.textContent = result.docxMeta || 'Siap diunduh & diunggah';
        docxBar.append(docxBadge, docxMeta);
        previewBox.append(docxBar);

        if (result.previewThumbnailUrl) {
          var thumbWrap = document.createElement('div');
          thumbWrap.style.cssText = 'padding: 12px; display: flex; justify-content: center; background: var(--paper-alt);';
          var thumbImg = document.createElement('img');
          thumbImg.src = result.previewThumbnailUrl;
          thumbImg.alt = 'Pratinjau halaman pertama ' + result.filename;
          thumbImg.style.cssText = 'max-width: 100%; max-height: 240px; object-fit: contain; border-radius: 6px; border: 1px solid var(--line);';
          thumbWrap.append(thumbImg);
          previewBox.append(thumbWrap);
        } else {
          var docxPreviewBody = document.createElement('pre');
          docxPreviewBody.style.cssText = 'margin: 0; width: 100%; max-height: 260px; overflow-y: auto; padding: 14px; white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 0.88rem; line-height: 1.6; color: var(--ink); box-sizing: border-box;';
          docxPreviewBody.textContent = result.textContent || '(Dokumen Word berhasil dibuat dan siap dibuka di Word / WPS Office / Google Docs)';
          previewBox.append(docxPreviewBody);
        }
      } else if (isTextCode) {
        previewBox.style.flexDirection = 'column';
        previewBox.style.alignItems = 'stretch';
        var codePre = document.createElement('pre');
        codePre.style.cssText = 'margin: 0; width: 100%; max-height: 240px; overflow-y: auto; padding: 14px; white-space: pre-wrap; word-break: break-word; font-family: "DM Mono", monospace; font-size: 0.78rem; line-height: 1.55; color: var(--ink); box-sizing: border-box;';
        codePre.textContent = 'Memuat pratinjau teks…';
        previewBox.append(codePre);
        result.blob.slice(0, 65536).text().then(function (txt) {
          result.textContent = txt;
          codePre.textContent = txt.slice(0, 8000) + (txt.length > 8000 ? '\n\n… (dipotong untuk pratinjau)' : '');
        }).catch(function () {
          codePre.textContent = '(Pratinjau teks tidak tersedia)';
        });
      } else if (isPlainText) {
        previewBox.style.flexDirection = 'column';
        previewBox.style.alignItems = 'stretch';

        var editorBar = document.createElement('div');
        editorBar.style.cssText = 'display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 8px; padding: 8px 12px; border-bottom: 1px solid var(--line); font-size: 0.78rem; color: var(--muted); width: 100%;';

        var statsSpan = document.createElement('span');
        var tidyBtn = document.createElement('button');
        tidyBtn.type = 'button';
        tidyBtn.className = 'history-action';
        tidyBtn.textContent = 'Rapikan Teks';

        var textarea = document.createElement('textarea');
        textarea.rows = 8;
        textarea.setAttribute('aria-label', 'Edit teks hasil scan ' + result.filename);
        textarea.placeholder = '(Teks tidak terdeteksi pada gambar — Anda bisa mengetik atau menempel teks di sini)';
        textarea.style.cssText = 'width: 100%; min-height: 260px; max-height: 440px; resize: vertical; padding: 14px; border: 0; background: transparent; color: var(--ink); font-family: inherit; font-size: 0.92rem; line-height: 1.6; outline: none; box-sizing: border-box;';

        var updateTextStats = function (val) {
          var words = String(val || '').trim() ? String(val || '').trim().split(/\s+/).length : 0;
          statsSpan.textContent = 'Edit Teks · ' + words + ' kata · ' + String(val || '').length + ' karakter';
        };

        var syncTextResult = function (val) {
          result.textContent = val;
          result.editRevision = (result.editRevision || 0) + 1;
          result.shareUrl = '';
          result.shareLinkData = null;
          syncResultShareButtons(result);
          if (result.previewUrl) {
            try { URL.revokeObjectURL(result.previewUrl); } catch (e) {}
          }
          result.blob = new Blob([val], { type: 'text/plain;charset=utf-8' });
          result.previewUrl = URL.createObjectURL(result.blob);
          detail.textContent = formatBytes(result.blob.size) + ' · dari ' + result.sourceName + (result.note ? ' · ' + result.note : '');
          updateTextStats(val);
        };

        if (typeof result.textContent === 'string') {
          textarea.value = result.textContent;
          updateTextStats(result.textContent);
        } else {
          fetch(result.previewUrl).then(function (res) { return res.text(); }).then(function (txt) {
            result.textContent = txt || '';
            textarea.value = result.textContent;
            updateTextStats(result.textContent);
          }).catch(function () {
            textarea.value = '';
            updateTextStats('');
          });
        }

        textarea.addEventListener('input', function () {
          syncTextResult(textarea.value);
        });

        tidyBtn.addEventListener('click', function () {
          var cleaned = scanOcrCleanText(textarea.value, { mergeParagraphs: true });
          textarea.value = cleaned;
          syncTextResult(cleaned);
          showToast('Spasi dan tanda baca dirapikan.', 'success');
        });

        editorBar.append(statsSpan, tidyBtn);
        previewBox.append(editorBar, textarea);
      } else {
        var bInfo = getZipExtBadgeMeta(result.filename);
        var binaryBox = document.createElement('div');
        binaryBox.style.cssText = 'display: flex; align-items: center; gap: 12px; padding: 16px; width: 100%;';
        var binaryBadge = document.createElement('span');
        binaryBadge.className = 'zip-ext-badge is-sm ' + bInfo.toneClass;
        binaryBadge.textContent = bInfo.label;
        var binaryText = document.createElement('span');
        binaryText.style.cssText = 'font-size: 0.82rem; color: var(--muted);';
        binaryText.textContent = bInfo.label === 'APK'
          ? 'Paket Aplikasi Android (.apk) siap diunduh dan dipasang di perangkat.'
          : 'File siap diunduh dengan tombol Unduh di bawah.';
        binaryBox.append(binaryBadge, binaryText);
        previewBox.append(binaryBox);
      }

      var actionsDiv = document.createElement('div');
      actionsDiv.style.cssText = 'display: flex; flex-wrap: wrap; gap: 6px; align-items: center; max-width: 100%;';

      var download = document.createElement('button'); download.className = 'download-one'; download.type = 'button'; download.dataset.downloadResult = String(index);
      download.textContent = isPlainText ? 'Unduh TXT' : (isDocx ? 'Unduh DOCX' : (isZip ? 'Unduh ZIP' : 'Unduh'));
      actionsDiv.append(download);

      if (type.startsWith('image/') && result.isCutoutEditable) {
        var manualEditBtn = document.createElement('button');
        manualEditBtn.className = 'download-one rbg-edit-trigger';
        manualEditBtn.type = 'button';
        manualEditBtn.textContent = 'Rapikan Manual';
        manualEditBtn.title = 'Sempurnakan potongan dengan kuas Pulihkan atau Hapus manual';
        manualEditBtn.addEventListener('click', function () {
          openRbgCutoutEditor(result, index);
        });
        actionsDiv.append(manualEditBtn);
      }

      if (type.startsWith('image/') || isPlainText || isTextCode || (isDocx && result.textContent)) {
        var copyBtn = document.createElement('button');
        copyBtn.className = 'download-one';
        copyBtn.type = 'button';
        copyBtn.textContent = (isPlainText || isDocx || isTextCode) ? 'Salin Teks' : 'copy';
        copyBtn.dataset.copyResult = String(index);
        actionsDiv.append(copyBtn);
      }

      if (isCloudShareAllowed) {
        var createLink = document.createElement('button');
        createLink.className = 'download-one';
        createLink.type = 'button';
        createLink.dataset.createShareLink = String(index);
        applyCreateShareButtonState(createLink, Boolean(result.shareLinkData && result.shareLinkData.short_code));
        actionsDiv.append(createLink);
      }

      var saveDriveBtn = document.createElement('button');
      saveDriveBtn.className = 'download-one gdrive-save-btn' + (result.driveSaved ? ' is-saved' : '');
      saveDriveBtn.type = 'button';
      saveDriveBtn.dataset.saveGdrive = String(index);
      saveDriveBtn.textContent = result.driveSaved ? 'Tersimpan di Drive ✓' : 'Simpan ke Drive';
      actionsDiv.append(saveDriveBtn);

      if (result.driveSaved && result.driveSaved.webViewLink) {
        var openDriveLink = document.createElement('a');
        openDriveLink.className = 'download-one gdrive-open-btn';
        openDriveLink.href = result.driveSaved.webViewLink;
        openDriveLink.target = '_blank';
        openDriveLink.rel = 'noopener noreferrer';
        openDriveLink.textContent = 'Buka di Drive ↗';
        actionsDiv.append(openDriveLink);
      }

      if (type.startsWith('image/') || isDocx || isZip || type.startsWith('audio/') || type.startsWith('video/') || type === 'application/pdf' || isPlainText) {
        var shareBtn = document.createElement('button');
        shareBtn.className = 'download-one';
        shareBtn.type = 'button';
        shareBtn.textContent = type.startsWith('image/') ? 'share' : 'Share';
        shareBtn.title = 'Bagikan lewat WhatsApp, Instagram, atau aplikasi lain di perangkat';
        shareBtn.dataset.shareResult = String(index);
        actionsDiv.append(shareBtn);
      }

      infoBar.append(copy, actionsDiv); item.append(previewBox, infoBar); el['result-list'].append(item);
    });
  }

  function friendlyErrorMessage(message) {
    var text = String(message || '');
    if (state.selectedTool === 'unlock-pdf' && /kata sandi|tidak terkunci|bukan dokumen pdf/i.test(text)) return text;
    if (state.selectedTool === 'heic-to-image' && /heic|heif/i.test(text)) return text;
    if (/invalid pdf|pdf structure|corrupt|damaged/i.test(text)) return 'File PDF ini sepertinya rusak atau tidak bisa dibuka.';
    if (/password|encrypted/i.test(text)) return 'PDF ini terkunci kata sandi, jadi tidak bisa diproses otomatis.';
    if (/heic|heif/i.test(text)) return 'Format HEIC/HEIF (sering dari Live Photo/kamera HP) belum bisa dibuka di browser ini. Simpan sebagai JPG atau PNG dulu ya.';
    if (/avif/i.test(text)) return 'Format AVIF ini tidak dapat dibuka di browser. Coba ubah ke JPG atau PNG dulu ya.';
    if (/timeout|terlalu lama|habis waktu/i.test(text)) return 'Proses terlalu lama di perangkat ini. Coba ulangi atau kurangi jumlah foto sekaligus ya.';
    if (/memory|canvas|allocation|aborted|oom|webassembly|enlarge memory|bad_alloc|rangeerror/i.test(text)) return 'Memori perangkat sempat penuh saat memproses file ini. Mesin AI sudah direset — coba proses ulang ya.';
    if (/failed to fetch|networkerror|load failed/i.test(text)) return 'Koneksi lagi terputus. Coba cek jaringan internet Anda lalu ulangi ya.';
    return text.length > 200 ? 'File belum bisa diproses. Pastikan formatnya sesuai atau coba file lain ya.' : (text || 'File belum bisa diproses.');
  }

  function setStatus(msg, isError) {
    if (!el['work-status']) return;
    el['work-status'].textContent = msg;
    el['work-status'].classList.toggle('is-error', Boolean(isError));
    el['work-status'].classList.toggle('is-success', !isError && /^Selesai!/.test(msg));
    if (isError) showToast(msg, 'error');
  }

  function setProcessing(isProcessing, statusText) {
    state.processing = isProcessing; document.body.classList.toggle('is-processing', isProcessing);
    if (el['run-conversion']) el['run-conversion'].disabled = isProcessing || !state.files.length;
    if (el['clear-files']) el['clear-files'].disabled = isProcessing || !state.files.length;
    if (el['file-picker']) el['file-picker'].disabled = isProcessing;
    document.querySelectorAll('.remove-file').forEach(function (b) { b.disabled = isProcessing; });

    if (isProcessing) {
      if (el['progress-wrap']) el['progress-wrap'].hidden = false;
      if (el['progress-label']) el['progress-label'].textContent = statusText || 'Memproses...';
      if (el['progress-value']) el['progress-value'].textContent = '0%';
      if (el['progress-bar']) el['progress-bar'].style.width = '0%';
      clearResults(); setStatus('Bekerja, mohon tunggu...', false);
    } else {
      if (el['progress-wrap']) el['progress-wrap'].hidden = true;
      if (state.lastFailures.length > 0) {
        var failed = state.lastFailures[0];
        var shortDetail = failed.file + ': ' + friendlyErrorMessage(failed.error);
        var moreTag = state.lastFailures.length > 1 ? (' (dan ' + (state.lastFailures.length - 1) + ' file lainnya)') : '';
        var statusMsg = 'Ada ' + state.lastFailures.length + ' file yang gagal diproses — ' + shortDetail + moreTag;
        if (el['work-status']) {
          el['work-status'].textContent = statusMsg;
          el['work-status'].classList.add('is-error');
          el['work-status'].classList.remove('is-success');
        }
        showToast(shortDetail + moreTag, 'error');
      }
      else { setStatus(state.results.length ? 'Selesai! Silakan periksa hasil di bawah.' : 'Pilih file untuk memulai.'); }
    }
  }

  function updateProgress(percent, label) {
    var p = Math.max(0, Math.min(100, Math.round(percent)));
    if (el['progress-bar']) el['progress-bar'].style.width = p + '%';
    if (el['progress-value']) el['progress-value'].textContent = p + '%';
    if (label && el['progress-label']) el['progress-label'].textContent = label;
  }

  async function runConversion() {
    if (state.processing || !state.files.length) return;
    setProcessing(true, 'Menyiapkan mesin...');
    state.lastFailures = [];

    var tool = state.selectedTool; 
    var outputs = [];

    try {
      if (tool === 'images') {
        var fmtEl = document.getElementById('dynamic-format-select');
        var qualityEl = document.getElementById('dynamic-quality-input');
        var scaleEl = document.getElementById('dynamic-scale-select');
        var cropEl = document.getElementById('dynamic-crop-select');

        var targetFormat = fmtEl ? fmtEl.value : 'jpg';
        var quality = qualityEl ? parseInt(qualityEl.value, 10) / 100 : 0.85;
        var scale = scaleEl ? parseFloat(scaleEl.value) : 1.0;
        var cropRatio = cropEl ? cropEl.value : 'none';

        for (var i = 0; i < state.files.length; i++) {
          updateProgress((i / state.files.length) * 100, 'Memproses ' + (i + 1) + '/' + state.files.length);
          try { 
            outputs.push(await convertImageFormat(state.files[i], targetFormat, quality, scale, cropRatio)); 
          } catch (e) { 
            state.lastFailures.push({ file: state.files[i].name, error: e.message }); 
          }
        }
      } else if (tool === 'remove-bg') {
        var rbgEngineEl = document.getElementById('removebg-engine-select');
        var rbgSubjEl = document.getElementById('removebg-subject-select');
        var rbgBgModeEl = document.getElementById('removebg-bg-mode');
        var rbgBgColorEl = document.getElementById('removebg-bg-color');
        var rbgEdgeEl = document.getElementById('removebg-edge-refinement');

        var rbgEngine = rbgEngineEl ? rbgEngineEl.value : 'local-isnet';
        var isRbgLocal = rbgEngine !== 'removebg-api';
        var rbgModelMap = {
          'local-modnet': 'modnet',
          'local-isnet': 'isnet-q8',
          'local-ai': 'modnet'
        };
        var rbgModelKey = Object.prototype.hasOwnProperty.call(rbgModelMap, rbgEngine) ? rbgModelMap[rbgEngine] : 'isnet-q8';
        var rbgSubject = rbgSubjEl ? rbgSubjEl.value : 'auto';
        var rbgBgMode = rbgBgModeEl ? rbgBgModeEl.value : 'transparent';
        var rbgBgColor = isRbgLocal
          ? (rbgBgMode === 'white' ? '#ffffff' : (rbgBgMode === 'custom' && rbgBgColorEl ? rbgBgColorEl.value : 'transparent'))
          : 'transparent';
        var rbgEdgeRefinement = rbgEdgeEl ? parseInt(rbgEdgeEl.value, 10) : 35;

        for (var rb = 0; rb < state.files.length; rb++) {
          var rbBase = 5 + (rb / state.files.length) * 90;
          var rbSpan = 90 / state.files.length;
          updateProgress(rbBase, 'Menghapus background ' + (rb + 1) + '/' + state.files.length);
          try {
            if (isRbgLocal) {
              outputs.push(await removeBackgroundWithLocalAi(
                state.files[rb],
                {
                  modelKey: rbgModelKey,
                  edgeRefinement: Number.isFinite(rbgEdgeRefinement) ? rbgEdgeRefinement : 35,
                  bgColor: rbgBgColor,
                  outputFormat: 'png',
                  maxOutputDim: getSafeRemoveBgMaxDim(false)
                },
                (function (base, span, idx, total) {
                  return function (pct, detail) {
                    var prefix = total > 1 ? ('[' + (idx + 1) + '/' + total + '] ') : '';
                    updateProgress(base + (pct / 100) * span, prefix + detail);
                  };
                })(rbBase, rbSpan, rb, state.files.length)
              ));
              var metaRefreshEl = document.getElementById('removebg-ai-meta');
              if (metaRefreshEl && typeof metaRefreshEl._refreshMeta === 'function') {
                metaRefreshEl._refreshMeta();
              }
            } else {
              outputs.push(await removeBackgroundViaServerApi(state.files[rb], rbgSubject, 'transparent'));
            }
          } catch (e) {
            state.lastFailures.push({ file: state.files[rb].name, error: (e && e.message) ? e.message : String(e) });
          }
          // Give Android Chrome GC a brief breather between batch photos to prevent memory buildup
          if (isRbgLocal && rb < state.files.length - 1) {
            await delayMs(140);
          }
        }
      } else if (tool === 'images-pdf') {
        updateProgress(10, 'Memuat library PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'jspdf');
        outputs.push(await convertImagesToPdf(state.files));
      } else if (tool === 'documents') {
        updateProgress(10, 'Memuat library PDF & DOCX...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'jspdf');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/mammoth/1.8.0/mammoth.browser.min.js', 'mammoth');
        for (var j = 0; j < state.files.length; j++) {
          updateProgress(10 + ((j / state.files.length) * 80), 'Merender dokumen ' + (j + 1));
          try { outputs.push(await convertDocumentToPdf(state.files[j])); } 
          catch (e) { state.lastFailures.push({ file: state.files[j].name, error: e.message }); }
        }
      } else if (tool === 'merge-pdf') {
        updateProgress(10, 'Memuat library PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', 'PDFLib');
        outputs.push(await mergePdfs(state.files));
      } else if (tool === 'organize-pdf') {
        updateProgress(8, 'Menyiapkan mesin PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', 'PDFLib');
        if (state.organizePdf.outputMode === 'split' && state.organizePdf.zipOutput) {
          await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', 'JSZip');
        }
        outputs = await exportOrganizedPdfResults();
      } else if (tool === 'compress-pdf') {
        updateProgress(5, 'Menyiapkan mesin kompresi PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'pdfjsLib');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'jspdf');
        configurePdfWorker();
        var levelSelect = document.getElementById('compress-level');
        var targetInput = document.getElementById('compress-target-kb');
        var level = levelSelect ? levelSelect.value : 'medium';
        var targetBytes = level === 'target' ? Math.round(Number(targetInput && targetInput.value) * 1024) : 0;
        if (level === 'target' && (!Number.isFinite(targetBytes) || targetBytes < 20 * 1024)) throw new Error('Masukkan target minimal 20 KB.');
        for (var cp = 0; cp < state.files.length; cp++) {
          updateProgress(5 + cp / state.files.length * 90, 'Mengompres PDF ' + (cp + 1) + '/' + state.files.length);
          try { outputs.push(await compressPdf(state.files[cp], level, targetBytes, cp, state.files.length)); }
          catch (e) { state.lastFailures.push({ file: state.files[cp].name, error: e.message }); }
        }
      } else if (tool === 'pdf-images') {
        var pdfFmtEl = document.getElementById('dynamic-format-select');
        var targetPdfFmt = pdfFmtEl ? pdfFmtEl.value : 'png';
        var mimeType = targetPdfFmt === 'jpg' ? 'image/jpeg' : 'image/png';

        updateProgress(5, 'Menyiapkan mesin PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'pdfjsLib');
        configurePdfWorker();
        for (var k = 0; k < state.files.length; k++) {
          updateProgress(10 + ((k / state.files.length) * 80), 'Mengekstrak PDF ' + (k + 1));
          try {
            var extracted = await extractPdfToImages(state.files[k], mimeType, targetPdfFmt, 0.9);
            outputs = outputs.concat(extracted);
          } catch (e) { state.lastFailures.push({ file: state.files[k].name, error: e.message }); }
        }
      } else if (tool === 'pdf-word') {
        var pwModeEl = document.getElementById('pdf-word-mode');
        var pwLangEl = document.getElementById('pdf-word-lang');
        var pwTidyEl = document.getElementById('pdf-word-tidy');
        var pwMode = pwModeEl ? pwModeEl.value : 'auto';
        var pwLang = pwLangEl ? pwLangEl.value : 'ind+eng';
        var pwTidy = pwTidyEl ? Boolean(pwTidyEl.checked) : true;

        updateProgress(5, 'Menyiapkan mesin PDF & pembuat DOCX...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'pdfjsLib');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', 'JSZip');
        configurePdfWorker();

        for (var pw = 0; pw < state.files.length; pw++) {
          updateProgress(8 + ((pw / state.files.length) * 85), 'Mengonversi PDF ke Word ' + (pw + 1) + '/' + state.files.length);
          try {
            outputs.push(await convertPdfToDocx(state.files[pw], {
              mode: pwMode,
              lang: pwLang,
              tidy: pwTidy,
              fileIndex: pw,
              fileCount: state.files.length
            }));
          } catch (e) {
            state.lastFailures.push({ file: state.files[pw].name, error: e.message });
          }
        }
      } else if (tool === 'video-audio') {
        updateProgress(5, 'Mengekstrak audio murni...');
        for (var v = 0; v < state.files.length; v++) {
          updateProgress(5 + ((v / state.files.length) * 90), 'Memproses video ' + (v + 1));
          try { outputs.push(await extractAudioFromVideo(state.files[v])); } 
          catch (e) { state.lastFailures.push({ file: state.files[v].name, error: e.message }); }
        }
      } else if (tool === 'crop-video') {
        var cropXEl = document.getElementById('cropX');
        var cropYEl = document.getElementById('cropY');
        var cropWEl = document.getElementById('cropW');
        var cropHEl = document.getElementById('cropH');
        var bitrateEl = document.getElementById('videoBitrate');

        var cX = cropXEl ? parseInt(cropXEl.value, 10) || 0 : 0;
        var cY = cropYEl ? parseInt(cropYEl.value, 10) || 0 : 0;
        var cW = cropWEl ? parseInt(cropWEl.value, 10) || 1280 : 1280;
        var cH = cropHEl ? parseInt(cropHEl.value, 10) || 720 : 720;
        var cBitrate = bitrateEl ? parseInt(bitrateEl.value, 10) : 2500000;

        for (var cv = 0; cv < state.files.length; cv++) {
          updateProgress(5 + ((cv / state.files.length) * 90), 'Memotong area video ' + (cv + 1));
          try { 
            outputs.push(await cropVideo(state.files[cv], cX, cY, cW, cH, cBitrate)); 
          } 
          catch (e) { state.lastFailures.push({ file: state.files[cv].name, error: e.message }); }
        }
      } else if (tool === 'watermark-pdf') {
        updateProgress(5, 'Menyiapkan mesin Watermark PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', 'PDFLib');

        var wmTypeEl = document.getElementById('wm-type');
        var wmTextEl = document.getElementById('wm-text-input');
        var wmStyleEl = document.getElementById('wm-style-select');
        var wmPosEl = document.getElementById('wm-pos-select');
        var wmOpacityEl = document.getElementById('wm-opacity-input');
        var wmImgEl = document.getElementById('wm-img-input');

        var wmType = wmTypeEl ? wmTypeEl.value : 'text';
        var wmText = wmTextEl ? wmTextEl.value.trim() : 'AliDev Studio';
        var wmStyle = wmStyleEl ? wmStyleEl.value : 'normal';
        var wmPos = wmPosEl ? wmPosEl.value : 'bottom-right';
        var wmOpacity = wmOpacityEl ? parseInt(wmOpacityEl.value, 10) / 100 : 0.4;

        var imageBytes = null;
        if (wmType === 'image' && wmImgEl && wmImgEl.files && wmImgEl.files[0]) {
          imageBytes = await readFileAsArrayBuffer(wmImgEl.files[0]);
        }

        if (wmType === 'image' && !imageBytes) {
          throw new Error('Pilih file gambar untuk watermark terlebih dahulu.');
        }

        for (var w = 0; w < state.files.length; w++) {
          updateProgress(5 + ((w / state.files.length) * 90), 'Menambahkan watermark ke PDF ' + (w + 1) + '/' + state.files.length);
          try {
            var resWm = await watermarkPdfFile(state.files[w], {
              type: wmType,
              text: wmText,
              style: wmStyle,
              position: wmPos,
              opacity: wmOpacity,
              imageBytes: imageBytes
            });
            outputs.push(resWm);
          } catch (e) {
            state.lastFailures.push({ file: state.files[w].name, error: e.message });
          }
        }
      } else if (tool === 'protect-pdf') {
        var passInput = document.getElementById('protect-password-input');
        var password = passInput ? passInput.value.trim() : '';
        if (!password) throw new Error('Masukkan kata sandi terlebih dahulu untuk melindungi PDF.');

        updateProgress(5, 'Menyiapkan mesin enkripsi PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'pdfjsLib');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'jspdf');
        configurePdfWorker();

        for (var p = 0; p < state.files.length; p++) {
          updateProgress(10 + (p / state.files.length) * 80, 'Mengenkripsi PDF ' + (p + 1) + '/' + state.files.length);
          try {
            outputs.push(await protectPdfWithPassword(state.files[p], password));
          } catch (e) {
            state.lastFailures.push({ file: state.files[p].name, error: e.message });
          }
        }
      } else if (tool === 'unlock-pdf') {
        var unlockPassEl = document.getElementById('unlock-password-input');
        var unlockPassword = unlockPassEl ? unlockPassEl.value : '';

        updateProgress(5, 'Menyiapkan mesin pembuka kunci PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'pdfjsLib');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', 'jspdf');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', 'PDFLib');
        configurePdfWorker();

        for (var up = 0; up < state.files.length; up++) {
          updateProgress(8 + (up / state.files.length) * 85, 'Membuka kunci PDF ' + (up + 1) + '/' + state.files.length);
          try {
            outputs.push(await unlockPdfWithPassword(state.files[up], unlockPassword, up, state.files.length));
          } catch (e) {
            state.lastFailures.push({ file: state.files[up].name, error: (e && e.message) ? e.message : String(e) });
          }
          if (up < state.files.length - 1) await delayMs(100);
        }
      } else if (tool === 'remove-metadata') {
        var metaLib = window.AliDevRemoveMetadata;
        if (!metaLib || typeof metaLib.processFile !== 'function') {
          throw new Error('Modul remove-metadata.js belum dimuat. Pastikan file remove-metadata.js sudah diunggah.');
        }
        var metaCatEl = document.getElementById('remove-metadata-category');
        var metaCat = metaCatEl ? metaCatEl.value : 'auto';
        var hasPdfFile = metaCat === 'pdf';
        if (!hasPdfFile) {
          for (var pf = 0; pf < state.files.length; pf++) {
            var fCheck = state.files[pf];
            if (/\.pdf$/i.test(fCheck.name || '') || fCheck.type === 'application/pdf') {
              hasPdfFile = true;
              break;
            }
            try {
              var sniff = new Uint8Array(await fCheck.slice(0, 5).arrayBuffer());
              if (sniff.length >= 5 && sniff[0] === 0x25 && sniff[1] === 0x50 && sniff[2] === 0x44 && sniff[3] === 0x46 && sniff[4] === 0x2d) {
                hasPdfFile = true;
                break;
              }
            } catch (_snErr) {}
          }
        }
        if (hasPdfFile) {
          updateProgress(5, 'Menyiapkan mesin pembersih PDF...');
          await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', 'PDFLib');
        }
        for (var rm = 0; rm < state.files.length; rm++) {
          updateProgress(8 + (rm / state.files.length) * 85, 'Membersihkan metadata ' + (rm + 1) + '/' + state.files.length);
          try {
            outputs.push(await metaLib.processFile(state.files[rm], metaCat));
          } catch (e) {
            state.lastFailures.push({ file: state.files[rm].name, error: (e && e.message) ? e.message : String(e) });
          }
        }
      } else if (tool === 'heic-to-image') {
        var heicFmtEl = document.getElementById('heic-format-select');
        var heicQualEl = document.getElementById('heic-quality-input');
        var heicFmt = heicFmtEl ? heicFmtEl.value : 'jpg';
        var heicQual = heicQualEl ? Math.max(0.5, Math.min(1, parseInt(heicQualEl.value, 10) / 100)) : 0.9;

        for (var hc = 0; hc < state.files.length; hc++) {
          updateProgress(5 + (hc / state.files.length) * 90, 'Mengubah HEIC ' + (hc + 1) + '/' + state.files.length);
          try {
            outputs.push(await convertHeicToImage(state.files[hc], heicFmt, heicQual));
          } catch (e) {
            state.lastFailures.push({ file: state.files[hc].name, error: (e && e.message) ? e.message : String(e) });
          }
          if (hc < state.files.length - 1) await delayMs(120);
        }
      } else if (tool === 'sign-pdf') {
        if (!state.files[0]) throw new Error('Pilih satu file PDF terlebih dahulu.');
        if (!state.signPdf.signatureDataUrl) throw new Error('Buat, ketik, atau unggah gambar tanda tangan PNG terlebih dahulu.');
        updateProgress(10, 'Menyiapkan mesin tanda tangan PDF...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf-lib/1.17.1/pdf-lib.min.js', 'PDFLib');
        outputs.push(await signPdfFile(state.files[0]));
      } else if (tool === 'image-to-text') {
        var langEl = document.getElementById('ocr-lang-select');
        var layoutEl = document.getElementById('ocr-layout-select');
        var mergeEl = document.getElementById('ocr-merge-paragraphs');
        var ocrLang = langEl ? langEl.value : 'ind+eng';
        var ocrLayout = layoutEl ? layoutEl.value : 'auto';
        var ocrMerge = mergeEl ? Boolean(mergeEl.checked) : true;

        updateProgress(5, 'Menyiapkan mesin Scan Teks presisi tinggi (Tesseract 5)...');
        await loadTesseractV5();

        for (var o = 0; o < state.files.length; o++) {
          var ocrFileIdx = o;
          var ocrBase = 10 + (ocrFileIdx / state.files.length) * 82;
          var ocrSpan = 82 / Math.max(1, state.files.length);
          updateProgress(ocrBase, 'Memproses & memindai teks gambar ' + (ocrFileIdx + 1) + '/' + state.files.length);
          try {
            outputs.push(await scanImageToText(state.files[ocrFileIdx], ocrLang, {
              layoutMode: ocrLayout,
              mergeParagraphs: ocrMerge,
              onProgress: function (frac, label) {
                var pct = ocrBase + Math.max(0, Math.min(1, Number(frac) || 0)) * ocrSpan;
                updateProgress(pct, label + ' (' + (ocrFileIdx + 1) + '/' + state.files.length + ')');
              }
            }));
          } catch (e) {
            state.lastFailures.push({ file: state.files[o].name, error: e.message });
          }
        }
      } else if (tool === 'create-zip') {
        updateProgress(5, 'Menyiapkan mesin arsip ZIP...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', 'JSZip');
        var zipNameEl = document.getElementById('zip-output-name');
        var zipFolderEl = document.getElementById('zip-inner-folder');
        var zipLevelEl = document.getElementById('zip-compression-level');
        outputs.push(await createZipArchiveFromFiles(state.files, {
          outputName: zipNameEl ? zipNameEl.value : '',
          innerFolder: zipFolderEl ? zipFolderEl.value : '',
          compressionMode: zipLevelEl ? zipLevelEl.value : 'balanced'
        }));
      } else if (tool === 'extract-zip') {
        updateProgress(5, 'Menyiapkan mesin ekstrak ZIP...');
        await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', 'JSZip');
        outputs = await extractSelectedEntriesFromZip();
      }

      updateProgress(100, 'Merapikan hasil...');
      outputs.forEach(function(out) { out.previewUrl = URL.createObjectURL(out.blob); if (out.warning) showToast(out.warning, 'warning'); });
      state.results = outputs; renderResults();

      if (tool === 'extract-zip' && outputs.length) {
        outputs.forEach(function (out, idx) {
          setTimeout(function () {
            downloadBlob(out.blob, out.filename);
          }, idx * 220);
        });
        setStatus('Berhasil mengekstrak ' + outputs.length + ' file! Unduhan dimulai satu per satu.');
      }

    } catch (criticalError) { setStatus('Kesalahan: ' + criticalError.message, true); } 
    finally { setProcessing(false); }
  }

  async function removeBackgroundViaServerApi(file, subjectType, bgColor) {
    var dataUrl = await readFileAsDataUrl(file);
    var mimeType = (file.type && /^image\/(jpeg|jpg|png|webp)$/i.test(file.type))
      ? (file.type.toLowerCase() === 'image/jpg' ? 'image/jpeg' : file.type.toLowerCase())
      : inferMimeTypeFromFilenameEs5(file.name, 'image/png');

    var headers = { 'Content-Type': 'application/json' };
    try {
      var sessionObj = await supabaseClient.auth.getSession();
      var accessToken = sessionObj && sessionObj.data && sessionObj.data.session && sessionObj.data.session.access_token;
      if (accessToken) {
        headers.Authorization = 'Bearer ' + accessToken;
      }
    } catch (e) {}

    var res = await fetch('/api/remove-bg', {
      method: 'POST',
      headers: headers,
      body: JSON.stringify({
        imageBase64: dataUrl,
        mimeType: mimeType,
        filename: file.name,
        subjectType: subjectType || 'auto',
        bgColor: 'transparent',
        size: 'auto'
      })
    });

    var json = await res.json().catch(function () { return {}; });
    if (!res.ok || json.status !== 'success' || !json.imageBase64) {
      if (json.status === 'missing_key') {
        throw new Error('Mode AI Cloud sedang belum aktif. Pakai Mode Lokal Browser (Gratis) dulu ya.');
      }
      throw new Error(json.message || 'Gagal menghapus latar gambar dengan AI Cloud. Coba Mode Lokal Browser ya.');
    }

    var binary = atob(json.imageBase64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    var outBlob = new Blob([bytes], { type: 'image/png' });
    var baseName = String(file.name || 'gambar').replace(/\.[^.]+$/, '');
    return {
      blob: outBlob,
      filename: baseName + '_nobg.png',
      sourceName: file.name,
      isTransparentCutout: true,
      isCutoutEditable: true,
      originalFile: file,
      bgColor: 'transparent',
      note: 'AI Cloud · PNG Transparan'
    };
  }

  var rbgWorkerInstance = null;
  var rbgWorkerPending = {};
  var rbgWorkerSeq = 1;

  function delayMs(ms) {
    return new Promise(function (resolve) { setTimeout(resolve, ms); });
  }

  function getSafeRemoveBgMaxDim(isRetry) {
    if (isRetry) return 1280;
    var ua = (typeof navigator !== 'undefined' && navigator.userAgent) ? navigator.userAgent : '';
    var isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(ua);
    var mem = (typeof navigator !== 'undefined' && typeof navigator.deviceMemory === 'number')
      ? navigator.deviceMemory
      : (isMobile ? 4 : 8);
    if (isMobile || mem <= 4) return 1600;
    return 2048;
  }

  function isFatalRemoveBgError(err) {
    if (err && err.fatal) return true;
    var msg = String(err && err.message ? err.message : err || '').toLowerCase();
    return (
      msg.indexOf('out of memory') !== -1 ||
      msg.indexOf('memori perangkat penuh') !== -1 ||
      msg.indexOf('aborted') !== -1 ||
      msg.indexOf('cannot enlarge memory') !== -1 ||
      msg.indexOf('memory access out of bounds') !== -1 ||
      msg.indexOf('allocation failed') !== -1 ||
      msg.indexOf('bad_alloc') !== -1 ||
      msg.indexOf('runtimeerror') !== -1 ||
      msg.indexOf('rangeerror') !== -1 ||
      msg.indexOf('webassembly') !== -1 ||
      msg.indexOf('worker ai lokal terhenti') !== -1 ||
      msg.indexOf('respons worker') !== -1 ||
      msg.indexOf('terlalu lama') !== -1 ||
      msg.indexOf('oom') !== -1
    );
  }

  function resetRemoveBgWorker(errMsg) {
    if (rbgWorkerInstance) {
      try { rbgWorkerInstance.terminate(); } catch (e) {}
      rbgWorkerInstance = null;
    }
    var keys = Object.keys(rbgWorkerPending);
    for (var i = 0; i < keys.length; i++) {
      var entry = rbgWorkerPending[keys[i]];
      delete rbgWorkerPending[keys[i]];
      if (entry && entry.timer) {
        try { clearTimeout(entry.timer); } catch (e) {}
      }
      if (entry && entry.reject) {
        var fatalErr = new Error(errMsg || 'Worker AI lokal terhenti. Silakan coba lagi.');
        fatalErr.fatal = true;
        entry.reject(fatalErr);
      }
    }
  }

  function ensureRemoveBgWorker() {
    if (rbgWorkerInstance) return rbgWorkerInstance;
    if (typeof Worker === 'undefined') {
      throw new Error('Browser ini tidak mendukung Web Worker untuk AI lokal.');
    }
    var worker;
    try {
      worker = new Worker('./remove-bg/remove-bg-worker.js', { type: 'module' });
    } catch (e) {
      throw new Error('Browser belum mendukung module Web Worker. Gunakan AI Cloud.');
    }
    worker.onmessage = function (event) {
      var msg = event.data || {};
      var reqId = msg.requestId;
      var entry = reqId ? rbgWorkerPending[reqId] : null;
      if (!entry) return;
      if (msg.type === 'progress') {
        if (entry.resetTimer) entry.resetTimer();
        if (entry.onProgress) {
          entry.onProgress(Number(msg.percent || 0), String(msg.detail || 'Memproses gambar...'));
        }
        return;
      }
      delete rbgWorkerPending[reqId];
      if (entry.timer) {
        try { clearTimeout(entry.timer); } catch (e) {}
      }
      if (msg.type === 'error') {
        var err = new Error(msg.message || 'Gagal memproses gambar dengan AI lokal.');
        err.code = msg.code || '';
        err.fatal = Boolean(msg.fatal || isFatalRemoveBgError(err));
        if (err.fatal) {
          resetRemoveBgWorker();
        }
        entry.reject(err);
      } else {
        entry.resolve(msg);
      }
    };
    worker.onerror = function (event) {
      var reason = (event && event.message) ? event.message : 'Worker AI lokal terhenti karena keterbatasan memori perangkat.';
      resetRemoveBgWorker(reason);
    };
    worker.onmessageerror = function () {
      resetRemoveBgWorker('Respons worker AI lokal tidak terbaca.');
    };
    rbgWorkerInstance = worker;
    return worker;
  }

  function callRemoveBgWorker(payload, transferList, onProgress, timeoutMs) {
    var worker = ensureRemoveBgWorker();
    var requestId = 'rbg_' + (rbgWorkerSeq++);
    var body = Object.assign({}, payload, { requestId: requestId });
    var waitMs = timeoutMs || (payload && payload.type === 'remove-bg' ? 150000 : 20000);
    return new Promise(function (resolve, reject) {
      var entry = { resolve: resolve, reject: reject, onProgress: onProgress || null, timer: null, resetTimer: null };
      var armTimer = function () {
        if (entry.timer) {
          try { clearTimeout(entry.timer); } catch (e) {}
        }
        entry.timer = setTimeout(function () {
          if (!rbgWorkerPending[requestId]) return;
          resetRemoveBgWorker('Proses AI lokal terlalu lama atau terhenti di perangkat ini.');
        }, waitMs);
      };
      entry.resetTimer = armTimer;
      rbgWorkerPending[requestId] = entry;
      armTimer();
      try {
        worker.postMessage(body, transferList || []);
      } catch (e) {
        delete rbgWorkerPending[requestId];
        if (entry.timer) {
          try { clearTimeout(entry.timer); } catch (te) {}
        }
        reject(e);
      }
    });
  }

  function getRemoveBgWorkerCapabilities() {
    return callRemoveBgWorker({ type: 'capabilities' }, [], null, 20000);
  }

  function clearRemoveBgModelCache() {
    return callRemoveBgWorker({ type: 'clear-cache' }, [], null, 20000).finally(function () {
      resetRemoveBgWorker();
    });
  }

  async function normalizeImageFileForLocalAi(file, maxDim) {
    var workingFile = await resolveSnapshotFile(file);
    var fallbackUrl = '';
    try {
      var pKey = getFilePreviewCacheKey(workingFile);
      var pEntry = filePreviewCache && filePreviewCache[pKey];
      if (pEntry && pEntry.url && !pEntry.broken) fallbackUrl = pEntry.url;
    } catch (e) {}

    return new Promise(function (resolve, reject) {
      var url = '';
      var shouldRevoke = false;
      var img = new Image();
      var triedFallback = false;
      var cleanup = function () {
        if (url && shouldRevoke) {
          try { URL.revokeObjectURL(url); } catch (e) {}
        }
        url = '';
        shouldRevoke = false;
      };
      var timer = setTimeout(function () {
        cleanup();
        reject(new Error('Gambar gagal dibaca oleh browser.'));
      }, 15000);
      img.onload = function () {
        clearTimeout(timer);
        var canvas = null;
        try {
          var ow = img.naturalWidth || img.width;
          var oh = img.naturalHeight || img.height;
          if (!ow || !oh) throw new Error('Dimensi gambar tidak valid.');
          var cap = Math.max(512, Math.min(2048, Number(maxDim) || 1600));
          var scale = Math.min(1, cap / Math.max(ow, oh));
          var w = Math.max(1, Math.round(ow * scale));
          var h = Math.max(1, Math.round(oh * scale));
          canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          var ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Gagal membuat kanvas sementara.');
          ctx.drawImage(img, 0, 0, w, h);
          canvas.toBlob(function (blob) {
            cleanup();
            if (canvas) { canvas.width = 0; canvas.height = 0; }
            if (!blob) { reject(new Error('Gagal menormalkan gambar.')); return; }
            blob.arrayBuffer().then(function (buf) {
              resolve({ buffer: buf, mimeType: blob.type || 'image/png' });
            }, reject);
          }, 'image/png');
        } catch (err) {
          cleanup();
          if (canvas) { canvas.width = 0; canvas.height = 0; }
          reject(err);
        }
      };
      img.onerror = function () {
        if (!triedFallback && fallbackUrl && url !== fallbackUrl) {
          triedFallback = true;
          cleanup();
          url = fallbackUrl;
          shouldRevoke = false;
          img.src = fallbackUrl;
          return;
        }
        clearTimeout(timer);
        cleanup();
        reject(new Error('Format gambar tidak dapat dibuka di browser ini (mungkin HEIC/Live Photo atau file rusak).'));
      };
      try {
        url = URL.createObjectURL(workingFile);
        shouldRevoke = true;
        img.src = url;
      } catch (e) {
        if (fallbackUrl) {
          triedFallback = true;
          url = fallbackUrl;
          shouldRevoke = false;
          img.src = fallbackUrl;
          return;
        }
        clearTimeout(timer);
        cleanup();
        reject(e);
      }
    });
  }

  async function removeBackgroundWithLocalAi(file, opts, onProgress) {
    opts = opts || {};
    var workingFile = await resolveSnapshotFile(file);
    var baseMimeType = (workingFile.type && /^image\/(jpeg|jpg|png|webp|gif|bmp|avif|heic|heif)$/i.test(workingFile.type))
      ? (workingFile.type.toLowerCase() === 'image/jpg' ? 'image/jpeg' : workingFile.type.toLowerCase())
      : inferMimeTypeFromFilenameEs5(workingFile.name, 'image/jpeg');
    var baseMaxDim = Number(opts.maxOutputDim) || getSafeRemoveBgMaxDim(false);
    var lastErr = null;
    var res = null;
    var usedFallbackDecode = false;

    for (var attempt = 0; attempt < 2; attempt++) {
      var isRetry = attempt > 0;
      var attemptMaxDim = isRetry ? Math.min(baseMaxDim, getSafeRemoveBgMaxDim(true)) : baseMaxDim;
      var buffer;
      var mimeType = baseMimeType;

      try {
        if (usedFallbackDecode) {
          var normalized = await normalizeImageFileForLocalAi(workingFile, attemptMaxDim);
          buffer = normalized.buffer;
          mimeType = normalized.mimeType;
        } else {
          // Always read a fresh ArrayBuffer per attempt because postMessage transfer detaches it
          buffer = await readFileAsArrayBuffer(workingFile);
        }

        res = await callRemoveBgWorker(
          {
            type: 'remove-bg',
            modelKey: opts.modelKey || 'isnet-q8',
            mimeType: mimeType,
            buffer: buffer,
            options: {
              edgeRefinement: opts.edgeRefinement != null ? opts.edgeRefinement : 35,
              guidedFilterEnabled: true,
              removeSpeckles: true,
              defringe: true,
              bgColor: opts.bgColor || 'transparent',
              outputFormat: opts.outputFormat || 'png',
              maxOutputDim: attemptMaxDim
            }
          },
          [buffer],
          onProgress,
          150000
        );
        lastErr = null;
        break;
      } catch (err) {
        lastErr = err;
        var canDecodeRetry = !isRetry && err && (err.code === 'decode-failed' || (!usedFallbackDecode && isFileReadPermissionError(err)));
        var canFatalRetry = !isRetry && isFatalRemoveBgError(err);

        if (canDecodeRetry) {
          usedFallbackDecode = true;
          if (onProgress) onProgress(5, 'Membaca ulang gambar dengan mode kompatibel...');
          continue;
        }
        if (canFatalRetry) {
          resetRemoveBgWorker();
          if (onProgress) onProgress(6, 'Memulihkan mesin AI untuk mencoba ulang...');
          await delayMs(350);
          continue;
        }
        if (isFileReadPermissionError(err)) {
          throw new Error(toFriendlyFileReadError(workingFile && workingFile.name));
        }
        throw err;
      }
    }

    if (lastErr || !res) {
      throw lastErr || new Error('Gagal memproses gambar dengan AI lokal.');
    }

    var outMime = res.mimeType || 'image/png';
    var outExt = outMime === 'image/webp' ? 'webp' : 'png';
    var outBlob = new Blob([res.buffer], { type: outMime });
    var baseName = String(workingFile.name || 'gambar').replace(/\.[^.]+$/, '');
    var useSolidBg = Boolean(opts.bgColor && opts.bgColor !== 'transparent');
    var engineTag = (res.device ? String(res.device).toUpperCase() : 'LOKAL') +
      (res.dtype ? (' ' + String(res.dtype).toUpperCase()) : '');

    var alphaMaskBytes = res.alphaBuffer ? new Uint8Array(res.alphaBuffer) : null;

    return {
      blob: outBlob,
      filename: baseName + '_nobg.' + outExt,
      sourceName: workingFile.name,
      isTransparentCutout: !useSolidBg,
      isCutoutEditable: true,
      originalFile: workingFile,
      bgColor: opts.bgColor || 'transparent',
      outputFormat: opts.outputFormat || 'png',
      alphaBytes: alphaMaskBytes,
      initialAlphaBytes: alphaMaskBytes ? new Uint8Array(alphaMaskBytes) : null,
      note: 'AI Lokal (' + (res.modelLabel ? res.modelLabel.split(' ')[0] : String(opts.modelKey || 'MODNet').toUpperCase()) + ' · ' + engineTag + ')' + (useSolidBg ? (' · Latar ' + opts.bgColor) : ' · Transparan PNG')
    };
  }

  async function convertImageFormat(file, format, quality, scale, cropRatio) {
    scale = scale || 1.0;
    cropRatio = cropRatio || 'none';

    var dataUrl = await readFileAsDataUrl(file);
    var img = await loadImageFromUrl(dataUrl);
    if (img.width * img.height > MAX_IMAGE_PIXELS) throw new Error('Resolusi gambar terlalu besar. Maks 40MP.');

    var startX = 0;
    var startY = 0;
    var cropWidth = img.width;
    var cropHeight = img.height;

    if (cropRatio !== 'none') {
      var targetRatio = 1;
      if (cropRatio === '1:1') targetRatio = 1;
      else if (cropRatio === '16:9') targetRatio = 16 / 9;
      else if (cropRatio === '4:3') targetRatio = 4 / 3;
      else if (cropRatio === '3:4') targetRatio = 3 / 4;

      var currentRatio = img.width / img.height;
      if (currentRatio > targetRatio) {
        cropHeight = img.height;
        cropWidth = cropHeight * targetRatio;
        startX = (img.width - cropWidth) / 2;
      } else {
        cropWidth = img.width;
        cropHeight = cropWidth / targetRatio;
        startY = (img.height - cropHeight) / 2;
      }
    }

    var finalWidth = Math.round(cropWidth * scale);
    var finalHeight = Math.round(cropHeight * scale);

    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, finalWidth);
    canvas.height = Math.max(1, finalHeight);
    var ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Browser tidak dapat membuat kanvas untuk gambar.');

    if (format === 'jpg') {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }

    ctx.drawImage(
      img,
      startX, startY, cropWidth, cropHeight,
      0, 0, finalWidth, finalHeight
    );

    return new Promise(function (resolve, reject) {
      var mime = format === 'jpg' ? 'image/jpeg' : (format === 'webp' ? 'image/webp' : 'image/png');
      canvas.toBlob(function (blob) {
        canvas.width = 0;
        canvas.height = 0;
        if (!blob) return reject(new Error('Canvas toBlob gagal'));
        var baseName = getFileStem(file.name, 'gambar');
        resolve({ blob: blob, filename: baseName + '_studio.' + format, sourceName: file.name });
      }, mime, quality);
    });
  }

  async function loadLibrary(url, globalObjName) {
    if (window[globalObjName] || (globalObjName === 'jspdf' && window.jspdf)) return;
    return new Promise(function (resolve, reject) {
      var script = document.createElement('script'); script.src = url; script.onload = resolve;
      script.onerror = function () { reject(new Error('Gagal memuat ' + globalObjName)); };
      document.head.appendChild(script);
    });
  }

  var MAX_EAGER_SNAPSHOT_BYTES = 25 * 1024 * 1024;

  function isFileReadPermissionError(err) {
    if (!err) return false;
    var name = String(err.name || '');
    var msg = String(err.message || err || '').toLowerCase();
    return (
      name === 'NotReadableError' ||
      name === 'SecurityError' ||
      msg.indexOf('notreadableerror') !== -1 ||
      msg.indexOf('permission problems') !== -1 ||
      msg.indexOf('could not be read') !== -1 ||
      msg.indexOf('tidak bisa dibaca lagi oleh browser') !== -1
    );
  }

  function toFriendlyFileReadError(fileName) {
    var safeName = fileName ? ('"' + fileName + '" ') : '';
    return 'File ' + safeName + 'tidak bisa dibaca lagi oleh browser HP karena akses sementara dari galeri sudah ditutup. Silakan hapus lalu pilih ulang foto tersebut (atau pilih langsung dari folder Penyimpanan/File).';
  }

  function readBufferViaFileReader(file) {
    return new Promise(function (resolve, reject) {
      try {
        var reader = new FileReader();
        reader.onload = function () { resolve(reader.result); };
        reader.onerror = function () { reject(reader.error || new Error('Gagal membaca file.')); };
        reader.onabort = function () { reject(new Error('Pembacaan file dibatalkan.')); };
        reader.readAsArrayBuffer(file);
      } catch (e) {
        reject(e);
      }
    });
  }

  function readBufferViaPreviewCache(file) {
    try {
      var key = getFilePreviewCacheKey(file);
      var entry = filePreviewCache && filePreviewCache[key];
      if (!entry || !entry.url || entry.broken || typeof fetch !== 'function') {
        return Promise.reject(new Error('Cache pratinjau tidak tersedia.'));
      }
      return fetch(entry.url).then(function (res) {
        if (!res.ok) throw new Error('Pratinjau tidak terbaca.');
        return res.arrayBuffer();
      });
    } catch (e) {
      return Promise.reject(e);
    }
  }

  function cloneArrayBufferSafe(buf) {
    if (!buf) return new ArrayBuffer(0);
    if (buf instanceof ArrayBuffer) return buf.slice(0);
    if (ArrayBuffer.isView(buf)) {
      return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
    }
    return buf;
  }

  function resolveSnapshotFile(file) {
    if (!file) return Promise.resolve(file);
    if (file._memoryFile) return Promise.resolve(file._memoryFile);
    if (file._snapshotPromise && typeof file._snapshotPromise.then === 'function') {
      return file._snapshotPromise.then(function (snap) {
        return snap || file._memoryFile || file;
      }, function () {
        return file._memoryFile || file;
      });
    }
    return Promise.resolve(file);
  }

  function snapshotFileToMemory(file) {
    if (!file || file._isMemorySnapshot) return Promise.resolve(file);
    if (file._memoryFile) return Promise.resolve(file._memoryFile);
    if (file._snapshotPromise) return resolveSnapshotFile(file);
    if (typeof file.size === 'number' && file.size > MAX_EAGER_SNAPSHOT_BYTES) {
      return Promise.resolve(file);
    }
    var readPromise = (typeof file.arrayBuffer === 'function')
      ? file.arrayBuffer().catch(function () { return readBufferViaFileReader(file); })
      : readBufferViaFileReader(file);

    var snapPromise = readPromise.then(function (buf) {
      if (!buf || !buf.byteLength) return file;
      var memFile = new File([cloneArrayBufferSafe(buf)], file.name || 'file', {
        type: file.type || '',
        lastModified: file.lastModified || Date.now()
      });
      try { memFile._isMemorySnapshot = true; } catch (e) {}
      try { file._memoryFile = memFile; } catch (e) {}
      var idx = state.files.indexOf(file);
      if (idx !== -1) state.files[idx] = memFile;
      return memFile;
    }).catch(function () {
      return file;
    });

    try { file._snapshotPromise = snapPromise; } catch (e) {}
    return snapPromise;
  }

  function readFileAsDataUrl(file) {
    return resolveSnapshotFile(file).then(function (target) {
      return new Promise(function (resolve, reject) {
        var reader = new FileReader();
        reader.onload = function () { resolve(reader.result); };
        reader.onerror = function () {
          var readErr = reader.error || new Error('Gagal membaca file.');
          readBufferViaPreviewCache(target).then(function (buf) {
            var mime = target.type || inferMimeTypeFromFilenameEs5(target.name, 'application/octet-stream');
            var fallbackBlob = new Blob([cloneArrayBufferSafe(buf)], { type: mime });
            var r2 = new FileReader();
            r2.onload = function () { resolve(r2.result); };
            r2.onerror = function () {
              reject(isFileReadPermissionError(readErr) ? new Error(toFriendlyFileReadError(target && target.name)) : readErr);
            };
            r2.readAsDataURL(fallbackBlob);
          }, function () {
            reject(isFileReadPermissionError(readErr) ? new Error(toFriendlyFileReadError(target && target.name)) : readErr);
          });
        };
        reader.readAsDataURL(target);
      });
    });
  }

  function readFileAsArrayBuffer(file) {
    return resolveSnapshotFile(file).then(function (target) {
      var primary = (target && typeof target.arrayBuffer === 'function')
        ? target.arrayBuffer().catch(function () { return readBufferViaFileReader(target); })
        : readBufferViaFileReader(target);
      return primary.catch(function (firstErr) {
        return readBufferViaPreviewCache(target).catch(function () {
          if (isFileReadPermissionError(firstErr)) {
            throw new Error(toFriendlyFileReadError(target && target.name));
          }
          throw firstErr;
        });
      }).then(function (buf) {
        return cloneArrayBufferSafe(buf);
      });
    });
  }

  function loadImageFromUrl(url) {
    return new Promise(function (resolve, reject) {
      var img = new Image(); img.onload = function () { resolve(img); };
      img.onerror = function () { reject(new Error('Gagal membaca gambar.')); }; img.src = url;
    });
  }

  async function convertImagesToPdf(files) {
    var doc = new window.jspdf.jsPDF({ orientation: 'p', unit: 'px', format: 'a4' });
    var docWidth = doc.internal.pageSize.getWidth(), docHeight = doc.internal.pageSize.getHeight();

    for (var i = 0; i < files.length; i++) {
      if (i > 0) doc.addPage();
      updateProgress((i / files.length) * 100, 'Memproses gambar ' + (i + 1));
      var dataUrl = await readFileAsDataUrl(files[i]);
      var img = await loadImageFromUrl(dataUrl);

      var ratio = img.width / img.height;
      var finalW, finalH, x = 0, y = 0;

      if (ratio > docWidth / docHeight) { finalW = docWidth; finalH = docWidth / ratio; y = (docHeight - finalH) / 2; } 
      else { finalH = docHeight; finalW = docHeight * ratio; x = (docWidth - finalW) / 2; }

      doc.addImage(img, 'JPEG', x, y, finalW, finalH, undefined, 'FAST');
    }

    return { blob: doc.output('blob'), filename: 'Studio_Album_Gambar.pdf', sourceName: files.length + ' Gambar' };
  }

  async function convertDocumentToPdf(file) {
    var ext = file.name.split('.').pop().toLowerCase();
    var text = '';

    if (ext === 'txt') {
      text = await file.text();
    } else if (ext === 'docx') {
      if (!window.mammoth) throw new Error('Library Mammoth belum dimuat.');
      var arrayBuffer = await readFileAsArrayBuffer(file);
      var result = await window.mammoth.extractRawText({ arrayBuffer: arrayBuffer });
      text = result.value;
    } else {
      throw new Error('Format dokumen "' + ext + '" tidak didukung. Gunakan file TXT atau DOCX.');
    }

    var jsPDF = window.jspdf ? window.jspdf.jsPDF : window.jsPDF;
    var doc = new jsPDF();
    var lines = doc.splitTextToSize(text || ' ', 180);
    var cursorY = 20;

    for (var i = 0; i < lines.length; i++) {
      if (cursorY > 280) {
        doc.addPage();
        cursorY = 20;
      }
      doc.text(lines[i], 15, cursorY);
      cursorY += 7;
    }

    var baseName = getFileStem(file.name, 'dokumen');
    return { blob: doc.output('blob'), filename: baseName + '_studio.pdf', sourceName: file.name };
  }

  async function compressPdf(file, level, targetBytes, fileIndex, fileCount) {
    var baseName = file.name.replace(/\.pdf$/i, '') || 'dokumen';
    var original = new Blob([file], { type: 'application/pdf' });
    var targetReached = targetBytes > 0 && file.size <= targetBytes;
    var best = original; var bestQuality = 1;
    var candidates = level === 'target'
      ? [{ quality: 0.82, scale: 1 }, { quality: 0.70, scale: 0.88 }, { quality: 0.58, scale: 0.76 }, { quality: 0.46, scale: 0.64 }, { quality: 0.35, scale: 0.52 }, { quality: 0.26, scale: 0.42 }]
      : level === 'low' ? [{ quality: 0.82, scale: 1 }] : level === 'high' ? [{ quality: 0.45, scale: 0.64 }] : [{ quality: 0.65, scale: 0.82 }];
    if (targetReached) return { blob: original, filename: baseName + '_compressed.pdf', sourceName: file.name, note: 'sudah memenuhi target; ukuran dipertahankan' };
    for (var attempt = 0; attempt < candidates.length; attempt++) {
      var candidate = candidates[attempt];
      updateProgress(10 + (fileIndex + attempt / candidates.length) / fileCount * 80, 'Merender PDF (kualitas ' + Math.round(candidate.quality * 100) + '%)');
      var compressed = await rasterizePdfToJpeg(file, candidate.quality, candidate.scale);
      if (compressed.size < best.size) { best = compressed; bestQuality = candidate.quality; }
      if (targetBytes > 0 && compressed.size <= targetBytes) { best = compressed; targetReached = true; break; }
      if (targetBytes === 0) break;
    }
    var note = ''; var warning = '';
    if (targetBytes > 0 && !targetReached) {
      note = 'target ' + formatBytes(targetBytes) + ' belum tercapai';
      warning = file.name + ': target ' + formatBytes(targetBytes) + ' belum tercapai; hasil terkecil ' + formatBytes(best.size) + '.';
    } else if (best.size >= file.size) note = 'PDF sudah kecil; ukuran sumber dipertahankan';
    else {
      note = 'berkurang ' + Math.round((1 - best.size / file.size) * 100) + '%';
      if (level !== 'target') note += ' · kualitas ' + Math.round(bestQuality * 100) + '%';
    }
    return { blob: best, filename: baseName + '_compressed.pdf', sourceName: file.name, note: note, warning: warning };
  }

  async function rasterizePdfToJpeg(file, quality, requestedScale) {
    var pdf = await window.pdfjsLib.getDocument({ data: await readFileAsArrayBuffer(file) }).promise;
    if (pdf.numPages > MAX_PDF_PAGES) { await pdf.destroy(); throw new Error('PDF memiliki ' + pdf.numPages + ' halaman. Batas kompresi adalah ' + MAX_PDF_PAGES + ' halaman.'); }
    var jsPDF = window.jspdf && window.jspdf.jsPDF;
    if (!jsPDF) { await pdf.destroy(); throw new Error('Library pembuat PDF tidak tersedia.'); }
    var output = null;
    try {
      for (var number = 1; number <= pdf.numPages; number++) {
        updateProgress(number / pdf.numPages * 90, 'Merender halaman ' + number + '/' + pdf.numPages);
        var page = await pdf.getPage(number);
        var baseView = page.getViewport({ scale: 1 });
        var scale = Math.min(requestedScale, 2200 / Math.max(baseView.width, baseView.height));
        scale = Math.min(scale, Math.sqrt(5000000 / (baseView.width * baseView.height)));
        var view = page.getViewport({ scale: scale });
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(view.width)); canvas.height = Math.max(1, Math.ceil(view.height));
        var context = canvas.getContext('2d', { alpha: false });
        if (!context) throw new Error('Browser tidak dapat membuat kanvas untuk PDF.');
        context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: context, viewport: view, background: '#ffffff' }).promise;
        var image = canvas.toDataURL('image/jpeg', quality);
        var width = baseView.width, height = baseView.height;
        var orientation = width > height ? 'landscape' : 'portrait';
        if (!output) output = new jsPDF({ orientation: orientation, unit: 'pt', format: [width, height], compress: true });
        else output.addPage([width, height], orientation);
        output.addImage(image, 'JPEG', 0, 0, width, height, undefined, 'FAST');
        canvas.width = 0; canvas.height = 0; page.cleanup();
      }
    } finally { await pdf.destroy(); }
    if (!output) throw new Error('PDF tidak memiliki halaman yang dapat diproses.');
    return output.output('blob');
  }

  async function mergePdfs(files) {
    var PDFDocument = window.PDFLib.PDFDocument;
    var mergedPdf = await PDFDocument.create();

    for (var i = 0; i < files.length; i++) {
      updateProgress((i / files.length) * 100, 'Membaca PDF ' + (i + 1));
      var buffer = await readFileAsArrayBuffer(files[i]);
      var pdfDoc = await PDFDocument.load(buffer, { ignoreEncryption: true });
      var copiedPages = await mergedPdf.copyPages(pdfDoc, pdfDoc.getPageIndices());
      copiedPages.forEach(function (page) { mergedPdf.addPage(page); });
    }

    var mergedBytes = await mergedPdf.save();
    return { blob: new Blob([mergedBytes], { type: 'application/pdf' }), filename: 'Studio_Gabungan.pdf', sourceName: files.length + ' Dokumen PDF' };
  }

  async function watermarkPdfFile(file, options) {
    var PDFLib = window.PDFLib;
    if (!PDFLib) throw new Error('Library PDFLib belum dimuat.');

    var arrayBuffer = await readFileAsArrayBuffer(file);
    var pdfDoc = await PDFLib.PDFDocument.load(arrayBuffer, { ignoreEncryption: true });
    var pages = pdfDoc.getPages();

    var type = options.type;
    var text = sanitizePdfWinAnsiText(options.text, 'AliDev Studio');
    var style = options.style || 'normal';
    var position = options.position || 'bottom-right';
    var opacity = options.opacity || 0.4;
    var imageBytes = options.imageBytes;

    var fontName = PDFLib.StandardFonts.Helvetica;
    if (style === 'bold') fontName = PDFLib.StandardFonts.HelveticaBold;
    else if (style === 'italic') fontName = PDFLib.StandardFonts.HelveticaOblique;
    else if (style === 'bold-italic') fontName = PDFLib.StandardFonts.HelveticaBoldOblique;

    var customFont = await pdfDoc.embedFont(fontName);
    var embeddedImage = null;
    if (type === 'image' && imageBytes) {
      try {
        embeddedImage = await pdfDoc.embedPng(imageBytes);
      } catch (e) {
        try {
          embeddedImage = await pdfDoc.embedJpg(imageBytes);
        } catch (err) {
          throw new Error('Format gambar watermark tidak didukung. Gunakan PNG atau JPG.');
        }
      }
    }

    for (var i = 0; i < pages.length; i++) {
      var page = pages[i];
      var dims = page.getSize();
      var width = dims.width;
      var height = dims.height;

      if (type === 'text') {
        var fontSize = 24;
        var textWidth = customFont.widthOfTextAtSize(text, fontSize);

        var x = 40, y = 40;
        var rotate = PDFLib.degrees(0);

        if (position === 'bottom-right') {
          x = Math.max(10, width - textWidth - 40);
          y = 40;
        } else if (position === 'bottom-left') {
          x = 40;
          y = 40;
        } else if (position === 'top-right') {
          x = Math.max(10, width - textWidth - 40);
          y = Math.max(20, height - 40);
        } else if (position === 'top-left') {
          x = 40;
          y = Math.max(20, height - 40);
        } else if (position === 'center') {
          x = Math.max(10, width / 2 - textWidth / 2);
          y = height / 2;
          rotate = PDFLib.degrees(45);
        }

        page.drawText(text, {
          x: x,
          y: y,
          size: fontSize,
          font: customFont,
          color: PDFLib.rgb(0.5, 0.5, 0.5),
          opacity: opacity,
          rotate: rotate
        });
      } else if (type === 'image' && embeddedImage) {
        var maxWmW = Math.max(40, width * 0.4);
        var maxWmH = Math.max(40, height * 0.4);
        var imgScale = Math.min(0.25, maxWmW / Math.max(1, embeddedImage.width), maxWmH / Math.max(1, embeddedImage.height));
        var imgDims = embeddedImage.scale(imgScale);
        var imgW = imgDims.width;
        var imgH = imgDims.height;

        var x = 40, y = 40;
        if (position === 'bottom-right') {
          x = Math.max(10, width - imgW - 40);
          y = 40;
        } else if (position === 'bottom-left') {
          x = 40;
          y = 40;
        } else if (position === 'top-right') {
          x = Math.max(10, width - imgW - 40);
          y = Math.max(10, height - imgH - 40);
        } else if (position === 'top-left') {
          x = 40;
          y = Math.max(10, height - 40 - imgH);
        } else if (position === 'center') {
          x = width / 2 - imgW / 2;
          y = height / 2 - imgH / 2;
        }

        page.drawImage(embeddedImage, {
          x: x,
          y: y,
          width: imgW,
          height: imgH,
          opacity: opacity
        });
      }
    }

    var pdfBytes = await pdfDoc.save();
    var baseName = file.name.replace(/\.pdf$/i, '') || 'dokumen';
    return {
      blob: new Blob([pdfBytes], { type: 'application/pdf' }),
      filename: baseName + '_watermarked.pdf',
      sourceName: file.name,
      note: 'Watermark berhasil ditambahkan'
    };
  }

  async function protectPdfWithPassword(file, password) {
    var jsPDF = window.jspdf && window.jspdf.jsPDF;
    if (!jsPDF) throw new Error('Library jsPDF tidak tersedia.');
    var buffer = await readFileAsArrayBuffer(file);
    var pdf = await window.pdfjsLib.getDocument({ data: buffer }).promise;
    if (pdf.numPages > MAX_PDF_PAGES) {
      await pdf.destroy();
      throw new Error('PDF memiliki ' + pdf.numPages + ' halaman. Batas enkripsi adalah ' + MAX_PDF_PAGES + ' halaman.');
    }

    var encryptedDoc = null;
    try {
      for (var num = 1; num <= pdf.numPages; num++) {
        updateProgress((num / pdf.numPages) * 90, 'Memproses halaman ' + num + '/' + pdf.numPages);
        var page = await pdf.getPage(num);
        var baseVp = page.getViewport({ scale: 1 });
        var safeScale = Math.min(
          1.5,
          2200 / Math.max(1, baseVp.width, baseVp.height),
          Math.sqrt(5000000 / Math.max(1, baseVp.width * baseVp.height))
        );
        var viewport = page.getViewport({ scale: safeScale });
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        var ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Browser tidak dapat membuat kanvas untuk PDF.');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport: viewport }).promise;
        var imgData = canvas.toDataURL('image/jpeg', 0.85);

        var width = baseVp.width;
        var height = baseVp.height;
        var orientation = width > height ? 'landscape' : 'portrait';

        if (!encryptedDoc) {
          encryptedDoc = new jsPDF({
            orientation: orientation,
            unit: 'pt',
            format: [width, height],
            encryption: {
              userPassword: password,
              ownerPassword: password,
              permissions: ['print']
            }
          });
        } else {
          encryptedDoc.addPage([width, height], orientation);
        }
        encryptedDoc.addImage(imgData, 'JPEG', 0, 0, width, height, undefined, 'FAST');
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
      }
    } finally {
      await pdf.destroy();
    }

    if (!encryptedDoc) throw new Error('Gagal mengenkripsi dokumen PDF.');
    var pdfBlob = encryptedDoc.output('blob');
    var baseName = file.name.replace(/\.pdf$/i, '') || 'dokumen';
    return {
      blob: pdfBlob,
      filename: baseName + '_protected.pdf',
      sourceName: file.name,
      note: 'Dilindungi sandi secara lokal'
    };
  }

  async function unlockPdfWithPassword(file, password, fileIndex, fileCount) {
    var jsPDF = window.jspdf && window.jspdf.jsPDF;
    if (!jsPDF) throw new Error('Library jsPDF tidak tersedia.');
    if (!window.pdfjsLib) throw new Error('Library PDF.js tidak tersedia.');

    var buffer = await readFileAsArrayBuffer(file);
    if (!buffer || buffer.byteLength < 8) {
      throw new Error('File PDF kosong atau tidak valid.');
    }
    var head = new Uint8Array(buffer, 0, Math.min(16, buffer.byteLength));
    var headStr = '';
    for (var hi = 0; hi < head.length; hi++) headStr += String.fromCharCode(head[hi]);
    if (headStr.indexOf('%PDF-') === -1) {
      throw new Error('File bukan dokumen PDF yang valid.');
    }

    // Open using a fresh Uint8Array copy so worker transfer never detaches buffer
    var pdf = null;
    var openedWithoutPassword = false;
    try {
      pdf = await window.pdfjsLib.getDocument({ data: buffer.slice(0) }).promise;
      openedWithoutPassword = true;
    } catch (firstErr) {
      var errName = (firstErr && firstErr.name) ? firstErr.name : '';
      var errCode = (firstErr && firstErr.code) ? firstErr.code : 0;
      if (errName === 'PasswordException' || errCode === 1 || errCode === 2) {
        if (!password) {
          throw new Error('PDF ini membutuhkan kata sandi. Masukkan kata sandi lalu coba lagi.');
        }
        try {
          pdf = await window.pdfjsLib.getDocument({ data: buffer.slice(0), password: password }).promise;
        } catch (pwErr) {
          if (pwErr && (pwErr.name === 'PasswordException' || pwErr.code === 2 || pwErr.code === 1)) {
            throw new Error('Kata sandi PDF salah. Periksa huruf besar/kecil lalu coba lagi.');
          }
          throw new Error('Gagal membuka PDF terkunci: ' + ((pwErr && pwErr.message) ? pwErr.message : 'file tidak dapat dibaca.'));
        }
      } else {
        throw new Error('File PDF rusak atau tidak dapat dibaca.');
      }
    }

    // Check if PDF is genuinely unencrypted (skip pointless rasterize)
    if (openedWithoutPassword && window.PDFLib && window.PDFLib.PDFDocument) {
      var isEncryptedOwner = false;
      try {
        await window.PDFLib.PDFDocument.load(buffer.slice(0), { ignoreEncryption: false });
      } catch (libErr) {
        if (/encrypt/i.test(String(libErr && libErr.message ? libErr.message : libErr))) {
          isEncryptedOwner = true;
        }
      }
      if (!isEncryptedOwner) {
        await pdf.destroy();
        throw new Error('PDF ini tidak terkunci sandi.');
      }
    }

    if (pdf.numPages > MAX_PDF_PAGES) {
      var count = pdf.numPages;
      await pdf.destroy();
      throw new Error('PDF memiliki ' + count + ' halaman. Batas unlock adalah ' + MAX_PDF_PAGES + ' halaman.');
    }

    var isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    var maxSide = isMobile ? 1800 : 2200;
    var maxArea = isMobile ? 3500000 : 5000000;
    var unlockedDoc = null;
    var numPages = pdf.numPages;

    try {
      for (var num = 1; num <= numPages; num++) {
        var basePct = 10 + (((fileIndex || 0) + (num / numPages) * 0.9) / Math.max(1, fileCount || 1)) * 82;
        updateProgress(basePct, 'Membuka halaman ' + num + '/' + numPages);
        var page = await pdf.getPage(num);
        var baseVp = page.getViewport({ scale: 1 });
        var safeScale = Math.min(
          isMobile ? 1.75 : 2.0,
          maxSide / Math.max(1, baseVp.width, baseVp.height),
          Math.sqrt(maxArea / Math.max(1, baseVp.width * baseVp.height))
        );
        var viewport = page.getViewport({ scale: safeScale });
        var canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));
        var ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Browser tidak dapat membuat kanvas untuk PDF.');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);

        await page.render({ canvasContext: ctx, viewport: viewport }).promise;
        var imgData = canvas.toDataURL('image/jpeg', 0.90);
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();

        var width = baseVp.width;
        var height = baseVp.height;
        var orientation = width > height ? 'landscape' : 'portrait';
        if (!unlockedDoc) {
          unlockedDoc = new jsPDF({
            orientation: orientation,
            unit: 'pt',
            format: [width, height]
          });
        } else {
          unlockedDoc.addPage([width, height], orientation);
        }
        unlockedDoc.addImage(imgData, 'JPEG', 0, 0, width, height, undefined, 'FAST');
      }
    } finally {
      await pdf.destroy();
    }

    if (!unlockedDoc) throw new Error('Gagal membuat PDF tanpa sandi.');
    var outBlob = unlockedDoc.output('blob');
    var baseName = String(file.name || 'dokumen').replace(/\.pdf$/i, '') || 'dokumen';
    return {
      blob: outBlob,
      filename: baseName + '_unlocked.pdf',
      sourceName: file.name,
      note: 'Sandi dilepas · ' + numPages + ' halaman'
    };
  }

  async function convertHeicToImage(file, targetFormat, quality) {
    var fmt = (targetFormat === 'png' || targetFormat === 'webp') ? targetFormat : 'jpg';
    var outMime = fmt === 'png' ? 'image/png' : (fmt === 'webp' ? 'image/webp' : 'image/jpeg');
    var safeQuality = Math.max(0.5, Math.min(1, Number(quality) || 0.9));

    var encodeBitmapToBlob = function (bitmap) {
      return new Promise(function (resolve, reject) {
        var w = bitmap.width;
        var h = bitmap.height;
        if (!w || !h || w * h > MAX_IMAGE_PIXELS) {
          try { bitmap.close(); } catch (e) {}
          reject(new Error('Resolusi gambar terlalu besar atau tidak valid (maks. 40 MP).'));
          return;
        }
        var canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        var ctx = canvas.getContext('2d');
        if (!ctx) {
          try { bitmap.close(); } catch (e) {}
          reject(new Error('Browser gagal menyiapkan kanvas gambar.'));
          return;
        }
        if (fmt === 'jpg') {
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, w, h);
        }
        ctx.drawImage(bitmap, 0, 0, w, h);
        try { bitmap.close(); } catch (e) {}
        canvas.toBlob(function (blob) {
          canvas.width = 0;
          canvas.height = 0;
          if (!blob) { reject(new Error('Gagal menyimpan hasil gambar.')); return; }
          resolve(blob);
        }, outMime, fmt === 'png' ? undefined : safeQuality);
      });
    };

    var outBlob = null;
    // 1. Try native browser decode first (Safari/iOS & misnamed JPG/PNG/WebP files)
    if (typeof createImageBitmap === 'function') {
      var nativeBmp = null;
      try {
        try {
          nativeBmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        } catch (_optErr) {
          nativeBmp = await createImageBitmap(file);
        }
      } catch (_nativeErr) {
        nativeBmp = null;
      }
      if (nativeBmp) {
        // Do not swallow encode/resolution errors into the HEIC fallback path
        outBlob = await encodeBitmapToBlob(nativeBmp);
      }
    }

    // 2. Fallback to heic2any for browsers without native HEIC/HEIF decoder (Chrome/Android/Windows)
    if (!outBlob) {
      updateProgress(25, 'Menyiapkan dekoder HEIC...');
      await loadLibrary('https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js', 'heic2any');
      if (typeof window.heic2any !== 'function') {
        throw new Error('Library HEIC tidak tersedia. Periksa koneksi internet lalu coba lagi.');
      }
      var decoded;
      try {
        decoded = await window.heic2any({
          blob: file,
          toType: fmt === 'png' ? 'image/png' : 'image/jpeg',
          quality: safeQuality
        });
      } catch (hErr) {
        var hMsg = String((hErr && hErr.message) ? hErr.message : hErr || '');
        if (/already browser readable/i.test(hMsg)) {
          throw new Error('File ini bukan HEIC standar atau rusak. Coba gunakan menu Ubah Format Gambar.');
        }
        throw new Error('Gagal membaca file HEIC/HEIF. Pastikan file asli dan tidak korup.');
      }
      var firstBlob = Array.isArray(decoded) ? decoded[0] : decoded;
      if (!firstBlob) throw new Error('Hasil konversi HEIC kosong.');

      if (fmt === 'webp') {
        var bmp = await createImageBitmap(firstBlob);
        outBlob = await encodeBitmapToBlob(bmp);
      } else {
        outBlob = firstBlob;
      }
    }

    var baseName = String(file.name || 'foto').replace(/\.[^.]+$/, '') || 'foto';
    return {
      blob: outBlob,
      filename: baseName + '.' + fmt,
      sourceName: file.name,
      note: fmt.toUpperCase() + (fmt === 'png' ? ' · Tajam' : (' · Kualitas ' + Math.round(safeQuality * 100) + '%'))
    };
  }

  var OCR_VALID_SHORT_WORDS = {
    a: 1, i: 1, di: 1, ke: 1, yg: 1, no: 1, id: 1, ad: 1, rp: 1, pt: 1, cv: 1,
    of: 1, on: 1, in: 1, to: 1, at: 1, by: 1, is: 1, it: 1, or: 1, an: 1, as: 1,
    be: 1, do: 1, go: 1, he: 1, if: 1, me: 1, my: 1, ok: 1, so: 1, up: 1, us: 1, we: 1,
    vs: 1, km: 1, kg: 1, gb: 1, mb: 1, kb: 1, tb: 1, am: 1, pm: 1, dr: 1, mr: 1, ms: 1
  };

  function isOcrNoiseSymbolToken(token) {
    return /^[|_~^°•·«»“”‘’£€¥§¶†‡■□▪▫▬●○★☆—–\-\\/*+<>`'".,:;!?()[\]{}]+$/.test(token);
  }

  function isLikelyOcrGarbageLine(line, avgConfidence, words) {
    var trimmed = String(line || '').trim();
    if (!trimmed) return true;
    if (/^[|_~^°•·«»“”‘’£€¥§¶†‡■□▪▫▬●○★☆—–\-\\/*+<>.,:;'"`\s]+$/.test(trimmed)) return true;

    var weirdMatches = trimmed.match(/[£€¥§¶†‡■□▪▫▬●○★☆«»“”]/g);
    var weirdChars = weirdMatches ? weirdMatches.length : 0;
    var alnumMatches = trimmed.match(/[A-Za-z0-9]/g);
    var alnumChars = alnumMatches ? alnumMatches.length : 0;
    if (weirdChars > 0 && alnumChars <= 6 && avgConfidence < 72) return true;

    var tokens = trimmed.split(/\s+/).filter(Boolean);
    if (!tokens.length) return true;

    if (tokens.length === 1 && tokens[0].length === 1) {
      if (!/^[0-9A-Za-z]$/.test(tokens[0])) return true;
      if (avgConfidence < 82) return true;
    }

    var shortOrJunkCount = tokens.filter(function (t) {
      var clean = t.replace(/[.,:;!?'"()[\]{}]/g, '');
      return clean.length <= 1 || isOcrNoiseSymbolToken(t) || /[£€¥§¶†‡■□▪▫“”]/.test(t);
    }).length;

    if (tokens.length >= 2 && (shortOrJunkCount / tokens.length) >= 0.6 && avgConfidence < 70) return true;

    if (Array.isArray(words) && words.length > 0) {
      var meaningful = words.filter(function (w) {
        var clean = String(w.text || '').replace(/[^A-Za-z0-9]/g, '');
        return clean.length >= 3 && (Number(w.confidence) || 0) >= 48;
      });
      if (meaningful.length === 0 && avgConfidence < 55) return true;
    }
    return false;
  }

  function normalizeOcrLinePunctuation(text) {
    var out = String(text || '')
      .replace(/\u00A0/g, ' ')
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'")
      .replace(/^[\s"'`.,;:*•\-–—]+(?=[A-Za-z0-9(])/, function (prefix) {
        return /^[-•]\s+$/.test(prefix) ? '- ' : '';
      })
      .replace(/\s+/g, ' ')
      .trim();

    out = out.replace(/\s+([,.;:!?])/g, '$1');
    out = out.replace(/,{2,}/g, ',');
    out = out.replace(/;{2,}/g, ';');
    out = out.replace(/:{2,}/g, ':');
    out = out.replace(/,\s*\./g, '.');
    out = out.replace(/\.\s*,/g, ',');
    out = out.replace(/([^.])\.\.([^.])/g, '$1.$2').replace(/^\.\.([^.])/, '.$1').replace(/([^.])\.\.$/, '$1.');
    out = out.replace(/,([A-Za-z])/g, ', $1');
    out = out.replace(/;([A-Za-z0-9])/g, '; $1');
    out = out.replace(/:(?!\/\/)([A-Za-z])/g, ': $1');
    out = out.replace(/([A-Za-z]):(\d)/g, '$1: $2');
    out = out.replace(/([a-z])\.([A-Z][a-z])/g, '$1. $2');
    out = out.replace(/([?!])([A-Za-z0-9])/g, '$1 $2');

    var quoteCount = (out.match(/"/g) || []).length;
    if (quoteCount === 1) out = out.replace(/"/g, '');
    return out.replace(/\s{2,}/g, ' ').trim();
  }

  function cleanOcrLineInput(line) {
    var rawText = String((line && line.text) || '')
      .replace(/\u00A0/g, ' ')
      .replace(/\uFB00/g, 'ff')
      .replace(/\uFB01/g, 'fi')
      .replace(/\uFB02/g, 'fl')
      .replace(/\uFB03/g, 'ffi')
      .replace(/\uFB04/g, 'ffl')
      .replace(/[|¦│┃]+/g, ' ')
      .replace(/[■□▪▫▬●○★☆†‡§¶£€¥]/g, ' ')
      .trim();
    if (!rawText) return null;

    var avgConf = (line && typeof line.confidence === 'number') ? line.confidence : 75;
    var keptTokens = [];

    if (line && Array.isArray(line.words) && line.words.length > 0) {
      var confSum = 0;
      for (var wi = 0; wi < line.words.length; wi++) confSum += (Number(line.words[wi].confidence) || 0);
      avgConf = confSum / line.words.length;

      for (var wj = 0; wj < line.words.length; wj++) {
        var wordObj = line.words[wj];
        var token = String(wordObj.text || '')
          .replace(/\u00A0/g, ' ')
          .replace(/\uFB00/g, 'ff')
          .replace(/\uFB01/g, 'fi')
          .replace(/\uFB02/g, 'fl')
          .replace(/\uFB03/g, 'ffi')
          .replace(/\uFB04/g, 'ffl')
          .replace(/^[|_~^°•·«»“”‘’£€¥§¶†‡■□▪▫▬●○★☆—–`]+/, '')
          .replace(/[|_~^°•·«»“”‘’£€¥§¶†‡■□▪▫▬●○★☆`]+$/, '')
          .trim();

        if (!token || isOcrNoiseSymbolToken(token)) continue;
        var alnumOnly = token.replace(/[^A-Za-z0-9]/g, '');
        var conf = Number(wordObj.confidence) || 0;
        if (!alnumOnly || conf < 24) continue;
        if (alnumOnly.length === 1 && conf < 62 && !OCR_VALID_SHORT_WORDS[alnumOnly.toLowerCase()] && !/^\d$/.test(alnumOnly)) continue;
        if (alnumOnly.length <= 2 && conf < 40 && !OCR_VALID_SHORT_WORDS[alnumOnly.toLowerCase()] && !/^\d+$/.test(alnumOnly)) continue;
        if (keptTokens.length > 0 && /^(?:[a-z]|fi|fl):$/i.test(token)) continue;
        keptTokens.push(token);
      }
    } else {
      var rawTokens = rawText.split(/\s+/).filter(Boolean);
      for (var rt = 0; rt < rawTokens.length; rt++) {
        if (rt > 0 && /^(?:[a-z]|fi|fl):$/i.test(rawTokens[rt])) continue;
        keptTokens.push(rawTokens[rt]);
      }
    }

    var joined = keptTokens.join(' ').trim();
    if (!joined || isLikelyOcrGarbageLine(joined, avgConf, line && line.words)) return null;
    return normalizeOcrLinePunctuation(joined);
  }

  function cleanOcrTextFromLinesOrString(linesOrText, options) {
    var mergeParagraphs = !options || options.mergeParagraphs !== false;
    var cleanedLines = [];

    if (Array.isArray(linesOrText)) {
      for (var i = 0; i < linesOrText.length; i++) {
        var cleaned = cleanOcrLineInput(linesOrText[i]);
        if (cleaned !== null) cleanedLines.push(cleaned);
        else if (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] !== '') cleanedLines.push('');
      }
    } else {
      var rawLines = String(linesOrText || '').replace(/\r\n/g, '\n').split('\n');
      for (var r = 0; r < rawLines.length; r++) {
        var cleanedRaw = cleanOcrLineInput({ text: rawLines[r], confidence: 75 });
        if (cleanedRaw !== null) cleanedLines.push(cleanedRaw);
        else if (cleanedLines.length > 0 && cleanedLines[cleanedLines.length - 1] !== '') cleanedLines.push('');
      }
    }

    var normalized = [];
    for (var n = 0; n < cleanedLines.length; n++) {
      var item = cleanedLines[n];
      if (item === '' && (normalized.length === 0 || normalized[normalized.length - 1] === '')) continue;
      normalized.push(item);
    }
    while (normalized.length > 0 && normalized[normalized.length - 1] === '') normalized.pop();

    if (!mergeParagraphs) return normalized.join('\n').trim();

    var reflowed = [];
    for (var p = 0; p < normalized.length; p++) {
      var line = normalized[p];
      if (line === '') {
        if (reflowed.length > 0 && reflowed[reflowed.length - 1] !== '') reflowed.push('');
        continue;
      }
      var prev = reflowed[reflowed.length - 1];
      var shouldJoin = Boolean(prev) &&
        prev !== '' &&
        !/[.!?:;]$/.test(prev) &&
        !/^[•\-*]|\d+[.)]\s/.test(line) &&
        !/^[A-Z0-9\s:.-]{4,}$/.test(prev) &&
        /^[a-z]/.test(line);

      if (shouldJoin) {
        reflowed[reflowed.length - 1] = (prev + ' ' + line).replace(/\s{2,}/g, ' ');
      } else {
        reflowed.push(line);
      }
    }
    return reflowed.join('\n').trim();
  }

  function detectVerticalColumnSplit(gray, width, height) {
    if (width < 650 || height < 350) return null;
    var yStart = Math.floor(height * 0.12);
    var yEnd = Math.floor(height * 0.88);
    var rowSpan = Math.max(1, yEnd - yStart);
    var density = new Array(width);

    for (var x = 0; x < width; x++) {
      var inkRows = 0;
      for (var y = yStart; y < yEnd; y++) {
        if (gray[y * width + x] < 185) inkRows += 1;
      }
      density[x] = inkRows / rowSpan;
    }

    var startX = Math.floor(width * 0.25);
    var endX = Math.floor(width * 0.75);
    var leftHasInk = false;
    for (var lx = Math.floor(width * 0.05); lx < startX; lx++) {
      if (density[lx] > 0.04) { leftHasInk = true; break; }
    }
    var rightHasInk = false;
    for (var rx = endX; rx < Math.floor(width * 0.95); rx++) {
      if (density[rx] > 0.04) { rightHasInk = true; break; }
    }
    if (!leftHasInk || !rightHasInk) return null;

    // 1. Cari garis pembatas vertikal tipis yang diapit celah putih bersih
    for (var cx = startX + 10; cx < endX - 10; cx++) {
      if (density[cx] >= 0.40) {
        var lineEnd = cx;
        while (lineEnd + 1 < endX - 8 && density[lineEnd + 1] >= 0.35) lineEnd++;
        if ((lineEnd - cx + 1) <= 14) {
          var leftClean = true;
          for (var lg = Math.max(startX, cx - 12); lg < cx; lg++) {
            if (density[lg] > 0.04) { leftClean = false; break; }
          }
          var rightClean = true;
          for (var rg = lineEnd + 1; rg <= Math.min(endX, lineEnd + 12); rg++) {
            if (density[rg] > 0.04) { rightClean = false; break; }
          }
          if (leftClean && rightClean) return Math.round((cx + lineEnd) / 2);
        }
        cx = lineEnd;
      }
    }

    // 2. Cari celah putih lebar antar kolom
    var minRun = Math.max(18, Math.round(width * 0.018));
    var bestStart = -1;
    var bestLen = 0;
    var curStart = -1;
    for (var gx = startX; gx <= endX; gx++) {
      if (density[gx] <= 0.025) {
        if (curStart === -1) curStart = gx;
        var runLen = gx - curStart + 1;
        if (runLen > bestLen) { bestLen = runLen; bestStart = curStart; }
      } else {
        curStart = -1;
      }
    }
    if (bestLen >= minRun && bestStart !== -1) return Math.round(bestStart + bestLen / 2);
    return null;
  }

  function preprocessCanvasForOcr(img) {
    var srcW = img.naturalWidth || img.width;
    var srcH = img.naturalHeight || img.height;
    var longEdge = Math.max(srcW, srcH);
    var scale = longEdge < 2200 ? Math.min(2.3, 2200 / Math.max(1, longEdge)) : Math.min(1, 3000 / longEdge);
    while ((srcW * scale) * (srcH * scale) > 8500000) scale *= 0.92;

    var w = Math.max(1, Math.round(srcW * scale));
    var h = Math.max(1, Math.round(srcH * scale));

    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);

    var imageData = ctx.getImageData(0, 0, w, h);
    var data = imageData.data;
    var total = w * h;
    var lum = new Uint8Array(total);
    var hist = new Int32Array(256);

    for (var i = 0, p = 0; i < data.length; i += 4, p++) {
      var g = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      lum[p] = g;
      hist[g] += 1;
    }

    var getPercentile = function (frac) {
      var target = total * frac;
      var acc = 0;
      for (var k = 0; k < 256; k++) {
        acc += hist[k];
        if (acc >= target) return k;
      }
      return 255;
    };

    // Deteksi screenshot mode gelap (mayoritas gelap -> balikkan agar jadi teks gelap di atas latar putih)
    var p50 = getPercentile(0.50);
    if (p50 < 108) {
      hist.fill(0);
      for (var inv = 0; inv < total; inv++) {
        lum[inv] = 255 - lum[inv];
        hist[lum[inv]] += 1;
      }
    }

    // Pastikan halaman putih bersih dengan teks tipis (< 2% area gelap) tidak ikut dianggap hitam
    var p2 = Math.min(175, getPercentile(0.005));
    var p96 = Math.max(p2 + 30, getPercentile(0.96));
    var span = p96 - p2;

    // Integral image untuk normalisasi background lokal (menghapus motif watermark/gradasi warna tanpa memutus titik/koma)
    var stride = w + 1;
    var integral = new Float64Array(stride * (h + 1));
    for (var y = 0; y < h; y++) {
      var rowSum = 0;
      var yOffset = y * w;
      var intCur = (y + 1) * stride;
      var intPrev = y * stride;
      for (var x = 0; x < w; x++) {
        rowSum += lum[yOffset + x];
        integral[intCur + x + 1] = integral[intPrev + x + 1] + rowSum;
      }
    }

    var radius = Math.max(12, Math.min(28, Math.round(Math.min(w, h) * 0.018)));
    var grayOut = new Uint8Array(total);

    for (var py = 0; py < h; py++) {
      var y0 = Math.max(0, py - radius);
      var y1 = Math.min(h - 1, py + radius);
      var rowOff = py * w;
      for (var px = 0; px < w; px++) {
        var x0 = Math.max(0, px - radius);
        var x1 = Math.min(w - 1, px + radius);
        var area = (x1 - x0 + 1) * (y1 - y0 + 1);
        var localSum =
          integral[(y1 + 1) * stride + (x1 + 1)] -
          integral[y0 * stride + (x1 + 1)] -
          integral[(y1 + 1) * stride + x0] +
          integral[y0 * stride + x0];
        var localMean = localSum / area;
        var val = lum[rowOff + px];
        var diff = localMean - val;
        var stretched = Math.max(0, Math.min(255, ((val - p2) / span) * 255));

        var finalVal;
        if (diff < 16 && val > p2 + span * 0.48) {
          finalVal = 255;
        } else if (diff >= 16) {
          var boosted = Math.max(0, Math.min(255, Math.round(255 - diff * 3.1)));
          finalVal = Math.min(boosted, Math.round(stretched * 0.85));
        } else {
          finalVal = Math.round(stretched);
        }
        grayOut[rowOff + px] = finalVal;
      }
    }

    // Penajaman ringan (3x3 unsharp) agar tanda baca titik, koma, tanda hubung tidak hilang
    for (var sy = 1; sy < h - 1; sy++) {
      var sOff = sy * w;
      for (var sx = 1; sx < w - 1; sx++) {
        var idx = sOff + sx;
        var center = grayOut[idx];
        var neighborAvg = (grayOut[idx - 1] + grayOut[idx + 1] + grayOut[idx - w] + grayOut[idx + w]) * 0.25;
        var sharp = Math.max(0, Math.min(255, Math.round(center * 1.32 - neighborAvg * 0.32)));
        var di = idx * 4;
        data[di] = sharp;
        data[di + 1] = sharp;
        data[di + 2] = sharp;
        data[di + 3] = 255;
        grayOut[idx] = sharp;
      }
    }

    ctx.putImageData(imageData, 0, 0);
    return { canvas: canvas, gray: grayOut, width: w, height: h };
  }

  function createPaddedCanvasRegion(sourceCanvas, sx, sy, sw, sh, padPx) {
    var pad = padPx || 28;
    var out = document.createElement('canvas');
    out.width = Math.max(1, sw + pad * 2);
    out.height = Math.max(1, sh + pad * 2);
    var ctx = out.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, pad, pad, sw, sh);
    return out;
  }

  var ocrV5State = {
    lib: null,
    isLegacyV4: false,
    promise: null
  };

  function loadTesseractV5() {
    if (ocrV5State.lib) return Promise.resolve(ocrV5State);
    if (ocrV5State.promise) return ocrV5State.promise;

    ocrV5State.promise = new Promise(function (resolve, reject) {
      var prevGlobal = window.Tesseract;
      var script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
      script.crossOrigin = 'anonymous';
      script.async = true;

      var settled = false;
      var finishOk = function (lib, isLegacyV4) {
        if (settled) return;
        settled = true;
        ocrV5State.lib = lib;
        ocrV5State.isLegacyV4 = Boolean(isLegacyV4);
        resolve(ocrV5State);
      };
      var finishErr = function (err) {
        if (settled) return;
        settled = true;
        ocrV5State.promise = null;
        reject(err);
      };

      script.onload = function () {
        var loaded = window.Tesseract;
        // Pulihkan window.Tesseract agar fitur lain (seperti PDF ke Word) tetap memakai versi bawaannya.
        if (prevGlobal && prevGlobal !== loaded) {
          window.Tesseract = prevGlobal;
        }
        if (loaded && typeof loaded.createWorker === 'function') {
          finishOk(loaded, false);
        } else if (prevGlobal && typeof prevGlobal.createWorker === 'function') {
          finishOk(prevGlobal, true);
        } else {
          finishErr(new Error('Library Tesseract OCR tidak valid setelah dimuat.'));
        }
      };

      script.onerror = function () {
        if (prevGlobal) window.Tesseract = prevGlobal;
        if (prevGlobal && typeof prevGlobal.createWorker === 'function') {
          finishOk(prevGlobal, true);
        } else {
          finishErr(new Error('Gagal memuat mesin OCR Tesseract 5. Pastikan koneksi internet aktif lalu coba lagi.'));
        }
      };

      document.head.appendChild(script);
    });

    return ocrV5State.promise;
  }

  var SCAN_OCR_UNICODE_ALNUM_RE = null;
  var SCAN_OCR_UNICODE_LETTER_RE = null;
  var SCAN_OCR_UNICODE_LOWER_RE = null;
  try {
    SCAN_OCR_UNICODE_ALNUM_RE = new RegExp('[\\p{L}\\p{N}]', 'u');
    SCAN_OCR_UNICODE_LETTER_RE = new RegExp('\\p{L}', 'u');
    SCAN_OCR_UNICODE_LOWER_RE = new RegExp('^\\p{Ll}', 'u');
  } catch (e) {
    SCAN_OCR_UNICODE_ALNUM_RE = /[A-Za-z0-9\u00C0-\u024F\u3040-\u30FF\u4E00-\u9FFF]/;
    SCAN_OCR_UNICODE_LETTER_RE = /[A-Za-z\u00C0-\u024F\u3040-\u30FF\u4E00-\u9FFF]/;
    SCAN_OCR_UNICODE_LOWER_RE = /^[a-z\u00DF-\u00F6\u00F8-\u00FF]/;
  }

  function scanOcrHasLetterOrDigit(text) {
    return SCAN_OCR_UNICODE_ALNUM_RE.test(String(text || ''));
  }

  function scanOcrNormalizeLigatures(text) {
    return String(text || '')
      .replace(/\u00A0/g, ' ')
      .replace(/\uFB00/g, 'ff')
      .replace(/\uFB01/g, 'fi')
      .replace(/\uFB02/g, 'fl')
      .replace(/\uFB03/g, 'ffi')
      .replace(/\uFB04/g, 'ffl')
      .replace(/\u200B|\u200C|\u200D|\uFEFF/g, '')
      .replace(/[“”]/g, '"')
      .replace(/[‘’]/g, "'");
  }

  function scanOcrIsPureJunkArtifact(token) {
    var t = String(token || '').trim();
    if (!t) return true;
    return /^[\uFFFD¦│┃■□▪▫▬]+$/.test(t);
  }

  function scanOcrNormalizePunctuation(text) {
    var out = scanOcrNormalizeLigatures(text)
      .replace(/[ \t]+/g, ' ')
      .trim();
    if (!out) return '';

    // Rapikan spasi sebelum tanda baca umum tanpa menghapus karakter asli
    out = out.replace(/[ \t]+([,.;:!?])/g, '$1');

    // Rapikan spasi sesudah koma hanya bila diikuti huruf (aman untuk angka 1,000 atau 3,14)
    out = out.replace(/,([A-Za-z\u00C0-\u024F])/g, ', $1');
    // Titik koma diikuti huruf atau angka
    out = out.replace(/;([A-Za-z0-9\u00C0-\u024F])/g, '; $1');
    // Titik dua diikuti huruf (aman untuk jam 09:30 dan URL https://)
    out = out.replace(/:(?!\/\/)([A-Za-z\u00C0-\u024F])/g, ': $1');
    // Tanda tanya / seru diikuti huruf atau angka (tetap menjaga ?!, !!, ...)
    out = out.replace(/([?!])([A-Za-z0-9\u00C0-\u024F"'])/g, function (m, p1, p2) {
      if (p2 === '"' || p2 === "'") return p1 + p2;
      return p1 + ' ' + p2;
    });
    // Titik di antara akhir kalimat huruf kecil & awal kalimat baru huruf kapital (aman untuk v2.5, example.com, e.g.)
    out = out.replace(/([a-z\u00DF-\u00FF])\.([A-Z\u00C0-\u00DE][a-z\u00DF-\u00FF])/g, '$1. $2');
    // Rapikan spasi berlebih di dalam tanda kurung
    out = out.replace(/\(\s+/g, '(').replace(/\s+\)/g, ')');
    out = out.replace(/\[\s+/g, '[').replace(/\s+\]/g, ']');

    return out.replace(/[ \t]{2,}/g, ' ').trim();
  }

  function scanOcrCleanLine(line, options) {
    var tidyPunctuation = !options || options.mergeParagraphs !== false;
    var rawText = scanOcrNormalizeLigatures((line && line.text) || '').replace(/\r/g, '');
    if (!rawText.trim()) return '';

    var resultText = rawText;

    if (line && Array.isArray(line.words) && line.words.length > 0) {
      var kept = [];
      for (var wi = 0; wi < line.words.length; wi++) {
        var wordObj = line.words[wi];
        var token = scanOcrNormalizeLigatures((wordObj && wordObj.text) || '').trim();
        var conf = (wordObj && typeof wordObj.confidence === 'number') ? wordObj.confidence : 75;
        if (!token) continue;

        // Buang hanya noise kotak/simbol rusak murni atau halusinasi berkepercayaan sangat rendah
        if (scanOcrIsPureJunkArtifact(token)) continue;
        if (/^[|]+$/.test(token) && (wi === 0 || wi === line.words.length - 1) && conf < 45) continue;
        if (conf < 12 && !scanOcrHasLetterOrDigit(token)) continue;

        // Bersihkan simbol rusak \uFFFD di dalam kata tanpa menyentuh tanda baca valid
        token = token.replace(/\uFFFD+/g, '').trim();
        if (!token) continue;

        kept.push(token);
      }
      if (kept.length > 0) {
        resultText = kept.join(' ');
      } else {
        return '';
      }
    }

    if (!tidyPunctuation) {
      return resultText.replace(/[ \t]+$/g, '').replace(/^[ \t]+/g, '');
    }
    return scanOcrNormalizePunctuation(resultText);
  }

  function scanOcrCleanText(linesOrText, options) {
    var mergeParagraphs = !options || options.mergeParagraphs !== false;
    var lines = [];

    if (Array.isArray(linesOrText)) {
      for (var i = 0; i < linesOrText.length; i++) {
        var cleaned = scanOcrCleanLine(linesOrText[i], { mergeParagraphs: mergeParagraphs });
        if (cleaned) {
          lines.push(cleaned);
        } else if (lines.length > 0 && lines[lines.length - 1] !== '') {
          lines.push('');
        }
      }
    } else {
      var rawLines = String(linesOrText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
      for (var r = 0; r < rawLines.length; r++) {
        var rawLine = scanOcrCleanLine({ text: rawLines[r] }, { mergeParagraphs: mergeParagraphs });
        if (rawLine) {
          lines.push(rawLine);
        } else if (lines.length > 0 && lines[lines.length - 1] !== '') {
          lines.push('');
        }
      }
    }

    var normalized = [];
    for (var n = 0; n < lines.length; n++) {
      var item = lines[n];
      if (item === '' && (normalized.length === 0 || normalized[normalized.length - 1] === '')) continue;
      normalized.push(item);
    }
    while (normalized.length > 0 && normalized[normalized.length - 1] === '') normalized.pop();

    if (!mergeParagraphs) return normalized.join('\n').trim();

    var reflowed = [];
    for (var p = 0; p < normalized.length; p++) {
      var cur = normalized[p];
      if (cur === '') {
        if (reflowed.length > 0 && reflowed[reflowed.length - 1] !== '') reflowed.push('');
        continue;
      }
      var prev = reflowed[reflowed.length - 1];
      var isBulletOrNumbered = /^(?:[•\-*+]|\d+[.)]|[A-Za-z][.)])\s+/.test(cur);
      var isDialogueStart = /^["']/.test(cur);
      var prevEndsSentence = Boolean(prev) && /[.!?:;"']$/.test(prev);
      var prevLooksHeading = Boolean(prev) && prev.length <= 42 && !/[,;]$/.test(prev) && /^[A-Z0-9\s:.\-–—&()]+$/.test(prev);
      var prevOpenQuoteUnclosed = Boolean(prev) && ((prev.match(/"/g) || []).length % 2 === 1);
      var curStartsLower = SCAN_OCR_UNICODE_LOWER_RE.test(cur);

      var shouldJoin = Boolean(prev) &&
        prev !== '' &&
        !isBulletOrNumbered &&
        !isDialogueStart &&
        !prevLooksHeading &&
        !prevEndsSentence &&
        (curStartsLower || prevOpenQuoteUnclosed || /[,–—]$/.test(prev));

      if (shouldJoin) {
        reflowed[reflowed.length - 1] = (prev + ' ' + cur).replace(/[ \t]{2,}/g, ' ').trim();
      } else {
        reflowed.push(cur);
      }
    }
    return reflowed.join('\n').trim();
  }

  function scanOcrDetectColumnSplit(gray, width, height) {
    if (width < 700 || height < 360) return null;
    var yStart = Math.floor(height * 0.10);
    var yEnd = Math.floor(height * 0.90);
    var rowSpan = Math.max(1, yEnd - yStart);
    var density = new Float32Array(width);

    for (var x = 0; x < width; x++) {
      var inkRows = 0;
      for (var y = yStart; y < yEnd; y++) {
        if (gray[y * width + x] < 200) inkRows += 1;
      }
      density[x] = inkRows / rowSpan;
    }

    var startX = Math.floor(width * 0.30);
    var endX = Math.floor(width * 0.70);

    var leftSum = 0;
    var leftCnt = 0;
    for (var lx = Math.floor(width * 0.06); lx < startX; lx++) {
      leftSum += density[lx];
      leftCnt += 1;
    }
    var rightSum = 0;
    var rightCnt = 0;
    for (var rx = endX; rx < Math.floor(width * 0.94); rx++) {
      rightSum += density[rx];
      rightCnt += 1;
    }
    if (!leftCnt || !rightCnt) return null;
    if ((leftSum / leftCnt) < 0.035 || (rightSum / rightCnt) < 0.035) return null;

    // 1. Garis pembatas vertikal tipis yang diapit ruang putih bersih di kedua sisi
    for (var cx = startX + 12; cx < endX - 12; cx++) {
      if (density[cx] >= 0.45) {
        var lineEnd = cx;
        while (lineEnd + 1 < endX - 10 && density[lineEnd + 1] >= 0.38) lineEnd++;
        if ((lineEnd - cx + 1) <= 12) {
          var leftClean = true;
          for (var lg = Math.max(startX, cx - 16); lg < cx; lg++) {
            if (density[lg] > 0.02) { leftClean = false; break; }
          }
          var rightClean = true;
          for (var rg = lineEnd + 1; rg <= Math.min(endX, lineEnd + 16); rg++) {
            if (density[rg] > 0.02) { rightClean = false; break; }
          }
          if (leftClean && rightClean) return Math.round((cx + lineEnd) / 2);
        }
        cx = lineEnd;
      }
    }

    // 2. Celah putih benar-benar bersih antar 2 kolom (tidak memotong cerita rata tengah / paragraf tunggal)
    var minRun = Math.max(26, Math.round(width * 0.028));
    var bestStart = -1;
    var bestLen = 0;
    var curStart = -1;
    for (var gx = startX; gx <= endX; gx++) {
      if (density[gx] <= 0.012) {
        if (curStart === -1) curStart = gx;
        var runLen = gx - curStart + 1;
        if (runLen > bestLen) { bestLen = runLen; bestStart = curStart; }
      } else {
        curStart = -1;
      }
    }
    if (bestLen >= minRun && bestStart !== -1) {
      var splitX = Math.round(bestStart + bestLen / 2);
      var crossInkRows = 0;
      var bandHalf = Math.max(4, Math.min(10, Math.floor(bestLen * 0.25)));
      for (var ry = yStart; ry < yEnd; ry++) {
        var rowHit = false;
        var rOff = ry * width;
        for (var bx = splitX - bandHalf; bx <= splitX + bandHalf; bx++) {
          if (gray[rOff + bx] < 195) { rowHit = true; break; }
        }
        if (rowHit) crossInkRows += 1;
      }
      if ((crossInkRows / rowSpan) <= 0.018) return splitX;
    }

    return null;
  }

  function scanOcrBuildCanvas(img, mode, forceInvert) {
    var srcW = img.naturalWidth || img.width;
    var srcH = img.naturalHeight || img.height;
    var longEdge = Math.max(srcW, srcH);

    // Target resolusi ideal agar tinggi huruf nyaman untuk model LSTM (~30-45px x-height)
    var scale = 1;
    if (longEdge < 2200) {
      scale = Math.min(2.6, 2400 / Math.max(1, longEdge));
    } else if (longEdge > 3200) {
      scale = 3200 / longEdge;
    }
    while ((srcW * scale) * (srcH * scale) > 7500000) scale *= 0.92;

    var w = Math.max(1, Math.round(srcW * scale));
    var h = Math.max(1, Math.round(srcH * scale));

    var canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(img, 0, 0, w, h);

    var imageData = ctx.getImageData(0, 0, w, h);
    var data = imageData.data;
    var total = w * h;
    var lum = new Uint8Array(total);
    var hist = new Int32Array(256);

    for (var i = 0, p = 0; i < data.length; i += 4, p++) {
      var g = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      lum[p] = g;
      hist[g] += 1;
    }

    var getPercentile = function (frac) {
      var target = total * frac;
      var acc = 0;
      for (var k = 0; k < 256; k++) {
        acc += hist[k];
        if (acc >= target) return k;
      }
      return 255;
    };

    var p10 = getPercentile(0.10);
    var p50 = getPercentile(0.50);
    var p85 = getPercentile(0.85);
    var p90 = getPercentile(0.90);
    var isDarkMode = (p50 < 95 && p90 < 185) || (p50 < 85 && p85 < 160);
    var shouldInvert = (typeof forceInvert === 'boolean') ? forceInvert : isDarkMode;

    if (shouldInvert) {
      hist.fill(0);
      for (var inv = 0; inv < total; inv++) {
        lum[inv] = 255 - lum[inv];
        hist[lum[inv]] += 1;
      }
    }

    var pLow = getPercentile(0.004);
    var pHigh = getPercentile(0.992);
    var span = Math.max(24, pHigh - pLow);

    // Deteksi pencahayaan/bayangan tidak merata (mis. foto kertas miring atau gradasi latar) lewat grid 4x4
    var tileBgs = [];
    for (var ty = 0; ty < 4; ty++) {
      var ty0 = Math.floor((ty * h) / 4);
      var ty1 = Math.floor(((ty + 1) * h) / 4);
      for (var tx = 0; tx < 4; tx++) {
        var tx0 = Math.floor((tx * w) / 4);
        var tx1 = Math.floor(((tx + 1) * w) / 4);
        var tSamples = [];
        var stepY = Math.max(1, Math.floor((ty1 - ty0) / 10));
        var stepX = Math.max(1, Math.floor((tx1 - tx0) / 10));
        for (var sy = ty0; sy < ty1; sy += stepY) {
          var sRow = sy * w;
          for (var sx = tx0; sx < tx1; sx += stepX) {
            tSamples.push(lum[sRow + sx]);
          }
        }
        if (tSamples.length) {
          tSamples.sort(function (a, b) { return a - b; });
          tileBgs.push(tSamples[Math.floor(tSamples.length * 0.85)]);
        }
      }
    }
    var minTileBg = tileBgs.length ? Math.min.apply(null, tileBgs) : 255;
    var maxTileBg = tileBgs.length ? Math.max.apply(null, tileBgs) : 255;
    var hasUnevenLighting = (maxTileBg - minTileBg) >= 28;
    var isLowContrast = (pHigh - pLow) < 165;

    var grayOut = new Uint8Array(total);

    if (mode === 'adaptive') {
      // Normalisasi pencahayaan halus berbasis integral image (tanpa hard-clipping yang menghapus titik/koma)
      var stride = w + 1;
      var integral = new Float64Array(stride * (h + 1));
      for (var y = 0; y < h; y++) {
        var rowSum = 0;
        var yOff = y * w;
        var intCur = (y + 1) * stride;
        var intPrev = y * stride;
        for (var x = 0; x < w; x++) {
          rowSum += lum[yOff + x];
          integral[intCur + x + 1] = integral[intPrev + x + 1] + rowSum;
        }
      }

      var radius = Math.max(22, Math.min(64, Math.round(Math.min(w, h) * 0.035)));
      var normBuf = new Uint8Array(total);
      var normHist = new Int32Array(256);

      for (var py = 0; py < h; py++) {
        var y0 = Math.max(0, py - radius);
        var y1 = Math.min(h - 1, py + radius);
        var rOff = py * w;
        for (var px = 0; px < w; px++) {
          var x0 = Math.max(0, px - radius);
          var x1 = Math.min(w - 1, px + radius);
          var area = (x1 - x0 + 1) * (y1 - y0 + 1);
          var localSum =
            integral[(y1 + 1) * stride + (x1 + 1)] -
            integral[y0 * stride + (x1 + 1)] -
            integral[(y1 + 1) * stride + x0] +
            integral[y0 * stride + x0];
          var bg = Math.max(36, localSum / area);
          var val = lum[rOff + px];
          var divided = Math.max(0, Math.min(255, Math.round((val / (bg * 1.05)) * 246)));
          normBuf[rOff + px] = divided;
          normHist[divided] += 1;
        }
      }

      var nAcc = 0;
      var nLow = 0;
      var nLowTarget = total * 0.008;
      for (var nl = 0; nl < 256; nl++) {
        nAcc += normHist[nl];
        if (nAcc >= nLowTarget) { nLow = Math.min(130, nl); break; }
      }
      var nHigh = 242;
      var nSpan = Math.max(40, nHigh - nLow);

      for (var ai = 0; ai < total; ai++) {
        var av = Math.max(0, Math.min(255, Math.round(((normBuf[ai] - nLow) / nSpan) * 255)));
        grayOut[ai] = av;
        var adi = ai * 4;
        data[adi] = av;
        data[adi + 1] = av;
        data[adi + 2] = av;
        data[adi + 3] = 255;
      }
    } else {
      // Mode lembut (default): anti-aliased grayscale agar bentuk huruf & tanda baca tetap utuh untuk LSTM
      var needsStretch = (pLow > 24 || pHigh < 232 || span < 205);
      for (var gi = 0; gi < total; gi++) {
        var gv = needsStretch
          ? Math.max(0, Math.min(255, Math.round(((lum[gi] - pLow) / span) * 255)))
          : lum[gi];
        grayOut[gi] = gv;
        var gdi = gi * 4;
        data[gdi] = gv;
        data[gdi + 1] = gv;
        data[gdi + 2] = gv;
        data[gdi + 3] = 255;
      }
    }

    ctx.putImageData(imageData, 0, 0);
    return {
      canvas: canvas,
      gray: grayOut,
      width: w,
      height: h,
      isMixedContrast: (p10 < 60 && p90 > 195),
      hasUnevenLighting: hasUnevenLighting,
      isLowContrast: isLowContrast,
      inverted: shouldInvert
    };
  }

  function scanOcrCreatePaddedRegion(sourceCanvas, sx, sy, sw, sh, padPx) {
    var pad = padPx || 36;
    var out = document.createElement('canvas');
    out.width = Math.max(1, sw + pad * 2);
    out.height = Math.max(1, sh + pad * 2);
    var ctx = out.getContext('2d');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(sourceCanvas, sx, sy, sw, sh, pad, pad, sw, sh);
    return out;
  }

  function scanOcrComputeStats(cleanedText, rawData) {
    var text = String(cleanedText || '').trim();
    var nonSpace = text.replace(/\s+/g, '');
    var nonSpaceLen = nonSpace.length;
    var wordsList = text ? text.split(/\s+/).filter(Boolean) : [];
    var wordCount = wordsList.length;

    var alnumCount = 0;
    var garbageCount = 0;
    for (var i = 0; i < nonSpace.length; i++) {
      var ch = nonSpace[i];
      if (SCAN_OCR_UNICODE_ALNUM_RE.test(ch)) alnumCount += 1;
      else if (/[\uFFFD¦│┃■□▪▫▬~^`]/.test(ch)) garbageCount += 1;
    }

    var weightedSum = 0;
    var weightTotal = 0;
    var rawWords = (rawData && Array.isArray(rawData.words)) ? rawData.words : [];
    if (!rawWords.length && rawData && Array.isArray(rawData.lines)) {
      for (var li = 0; li < rawData.lines.length; li++) {
        var lw = rawData.lines[li] && rawData.lines[li].words;
        if (Array.isArray(lw)) rawWords = rawWords.concat(lw);
      }
    }
    for (var wi = 0; wi < rawWords.length; wi++) {
      var rw = rawWords[wi];
      var rt = String((rw && rw.text) || '').trim();
      var rc = (rw && typeof rw.confidence === 'number') ? rw.confidence : 0;
      if (!rt) continue;
      var wt = Math.max(1, Math.min(12, rt.length));
      weightedSum += rc * wt;
      weightTotal += wt;
    }

    var rawConf = (rawData && typeof rawData.confidence === 'number') ? rawData.confidence : 0;
    var avgConf = weightTotal > 0 ? (weightedSum / weightTotal) : rawConf;
    var garbageRatio = nonSpaceLen > 0 ? (garbageCount / nonSpaceLen) : 1;
    var coverageFactor = Math.min(1, nonSpaceLen / 18);
    var score = (avgConf * 0.85) + (coverageFactor * 15) + Math.min(8, Math.log(wordCount + 1) * 2.1) - (garbageRatio * 65);
    if (nonSpaceLen === 0) score = -100;

    return {
      score: score,
      avgConf: avgConf,
      nonSpaceLen: nonSpaceLen,
      wordCount: wordCount,
      alnumCount: alnumCount,
      garbageRatio: garbageRatio
    };
  }

  function scanOcrPickBetter(best, candidate) {
    if (!best) return candidate;
    if (!candidate) return best;
    if (best.stats.nonSpaceLen === 0 && candidate.stats.nonSpaceLen > 0) return candidate;
    if (candidate.stats.nonSpaceLen === 0 && best.stats.nonSpaceLen > 0) return best;
    // Jika kandidat baru jauh lebih lengkap dan kepercayaannya hampir sama / lebih tinggi, pilih kandidat baru
    if (candidate.stats.score > best.stats.score + 0.5) return candidate;
    return best;
  }

  async function scanOcrRunPass(worker, pre, layoutMode, psm, mergeParagraphs) {
    if (typeof worker.setParameters === 'function') {
      await worker.setParameters({
        tessedit_pageseg_mode: String(psm),
        preserve_interword_spaces: '1',
        user_defined_dpi: '300'
      });
    }

    var regions = [];
    var splitX = (layoutMode === 'auto' && psm === '3')
      ? scanOcrDetectColumnSplit(pre.gray, pre.width, pre.height)
      : null;

    if (splitX !== null && splitX > 90 && splitX < pre.width - 90) {
      var cutGap = 6;
      regions.push(scanOcrCreatePaddedRegion(pre.canvas, 0, 0, Math.max(1, splitX - cutGap), pre.height, 36));
      regions.push(scanOcrCreatePaddedRegion(pre.canvas, splitX + cutGap, 0, Math.max(1, pre.width - (splitX + cutGap)), pre.height, 36));
    } else {
      regions.push(scanOcrCreatePaddedRegion(pre.canvas, 0, 0, pre.width, pre.height, 36));
    }

    var sectionTexts = [];
    var combinedData = { confidence: 0, words: [], lines: [] };
    var confSum = 0;

    for (var r = 0; r < regions.length; r++) {
      var ret = await worker.recognize(regions[r]);
      var data = (ret && ret.data) || {};
      confSum += (typeof data.confidence === 'number') ? data.confidence : 0;
      if (Array.isArray(data.words)) combinedData.words = combinedData.words.concat(data.words);
      if (Array.isArray(data.lines)) combinedData.lines = combinedData.lines.concat(data.lines);

      var linesData = (Array.isArray(data.lines) && data.lines.length)
        ? data.lines
        : (data.text || '');
      var cleanedSection = scanOcrCleanText(linesData, { mergeParagraphs: mergeParagraphs });
      if (cleanedSection) sectionTexts.push(cleanedSection);

      regions[r].width = 0;
      regions[r].height = 0;
    }

    combinedData.confidence = regions.length > 0 ? (confSum / regions.length) : 0;
    var finalText = sectionTexts.join('\n\n').trim();
    return {
      text: finalText,
      columns: regions.length,
      psm: psm,
      stats: scanOcrComputeStats(finalText, combinedData)
    };
  }

  async function scanImageToText(file, lang, options) {
    var engine = await loadTesseractV5();
    var Tesseract = engine.lib;
    if (!Tesseract) throw new Error('Library Tesseract belum dimuat.');

    var opts = options || {};
    var layoutMode = opts.layoutMode || 'auto';
    var mergeParagraphs = opts.mergeParagraphs !== false;
    var onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : function () {};
    var safeLang = lang || 'ind+eng';

    onProgress(0.05, 'Menyiapkan gambar...');
    var dataUrl = await readFileAsDataUrl(file);
    var img = await loadImageFromUrl(dataUrl);

    var gentlePre = scanOcrBuildCanvas(img, 'gentle');
    var adaptivePre = null;
    var invertedPre = null;

    var primaryPsm = (layoutMode === 'dense') ? '6' : (layoutMode === 'single' ? '4' : '3');
    var altPsm = (primaryPsm === '6') ? '3' : '6';

    var worker = null;
    var lastProgressMsg = '';
    try {
      var logger = function (m) {
        if (!m || !m.status) return;
        var p = typeof m.progress === 'number' ? m.progress : 0;
        if (m.status === 'loading language traineddata' && lastProgressMsg !== 'lang') {
          onProgress(0.18, 'Mengunduh data bahasa presisi tinggi...');
          if (p > 0.9) lastProgressMsg = 'lang';
        } else if (m.status === 'recognizing text') {
          onProgress(0.32 + p * 0.45, 'Membaca teks gambar...');
        }
      };

      if (engine.isLegacyV4) {
        worker = await Tesseract.createWorker({ logger: logger });
        await worker.loadLanguage(safeLang);
        await worker.initialize(safeLang);
      } else {
        worker = await Tesseract.createWorker(safeLang, 1, {
          workerPath: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js',
          corePath: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
          logger: logger,
          errorHandler: function () {}
        });
      }

      // Pass 1: Grayscale lembut anti-aliased (terbaik untuk screenshot, PDF hasil render, dan foto tajam)
      var best = await scanOcrRunPass(worker, gentlePre, layoutMode, primaryPsm, mergeParagraphs);

      // Pass 2A: Jika kepercayaan kurang optimal atau hasil terlalu sedikit, uji mode segmentasi alternatif
      if (best.stats.avgConf < 86 || best.stats.nonSpaceLen < 12 || best.stats.garbageRatio > 0.08) {
        onProgress(0.78, 'Menguji pembacaan ulang untuk presisi lebih tinggi...');
        var passAltPsm = await scanOcrRunPass(worker, gentlePre, layoutMode, altPsm, mergeParagraphs);
        best = scanOcrPickBetter(best, passAltPsm);
      }

      // Pass 2B: Jika masih kurang yakin ATAU terdeteksi bayangan/gradasi/kontras rendah, gunakan normalisasi latar adaptif
      if (best.stats.avgConf < 84 || best.stats.nonSpaceLen < 12 || best.stats.garbageRatio > 0.10 || gentlePre.hasUnevenLighting || gentlePre.isLowContrast) {
        onProgress(0.86, 'Membersihkan bayangan & memindai ulang...');
        adaptivePre = scanOcrBuildCanvas(img, 'adaptive', gentlePre.inverted);
        var passAdaptive = await scanOcrRunPass(worker, adaptivePre, layoutMode, best.psm || primaryPsm, mergeParagraphs);
        best = scanOcrPickBetter(best, passAdaptive);
      }

      // Pass 2C: Screenshot kontras campuran (kartu putih di latar gelap atau sebaliknya) yang gagal di Pass 1 & 2
      if ((best.stats.avgConf < 76 || best.stats.nonSpaceLen < 8) && gentlePre.isMixedContrast) {
        onProgress(0.92, 'Menyesuaikan kontras teks & memindai ulang...');
        invertedPre = scanOcrBuildCanvas(img, 'gentle', !gentlePre.inverted);
        var passInverted = await scanOcrRunPass(worker, invertedPre, layoutMode, '6', mergeParagraphs);
        best = scanOcrPickBetter(best, passInverted);
      }

      var finalText = String((best && best.text) || '').trim();
      var confLabel = best && best.stats && best.stats.nonSpaceLen > 0
        ? (' · Akurasi estimasi ' + Math.round(Math.max(0, Math.min(99, best.stats.avgConf))) + '%')
        : '';
      var textBlob = new Blob([finalText], { type: 'text/plain;charset=utf-8' });
      var dotIdx = file.name.lastIndexOf('.');
      var baseName = (dotIdx > 0 ? file.name.substring(0, dotIdx) : file.name) || 'scan';

      onProgress(1, 'Selesai memindai teks');
      return {
        blob: textBlob,
        textContent: finalText,
        editRevision: 0,
        filename: baseName + '_scanned.txt',
        sourceName: file.name,
        note: (best && best.columns > 1
          ? 'Teks 2 kolom dipindai'
          : 'Teks dipindai lokal (Tesseract 5 LSTM)') + confLabel + ' (bisa langsung diedit)'
      };
    } catch (err) {
      throw new Error('Gagal memindai teks dari gambar: ' + ((err && err.message) ? err.message : String(err)));
    } finally {
      gentlePre.canvas.width = 0; gentlePre.canvas.height = 0;
      if (adaptivePre) { adaptivePre.canvas.width = 0; adaptivePre.canvas.height = 0; }
      if (invertedPre) { invertedPre.canvas.width = 0; invertedPre.canvas.height = 0; }
      if (worker) {
        try { await worker.terminate(); } catch (e) {}
      }
    }
  }

  async function extractPdfToImages(file, mimeType, extension, quality) {
    var buffer = await readFileAsArrayBuffer(file);
    var pdf = await window.pdfjsLib.getDocument({ data: buffer }).promise;
    var totalPages = Math.min(pdf.numPages, MAX_PDF_PAGES);
    var results = [];
    var baseName = getFileStem(file.name, 'dokumen');

    try {
      for (var i = 1; i <= totalPages; i++) {
        updateProgress(((i / totalPages) * 100), 'Render Halaman ' + i);
        var page = await pdf.getPage(i);
        var baseVp = page.getViewport({ scale: 1 });
        var safeScale = Math.min(
          2.0,
          2600 / Math.max(1, baseVp.width, baseVp.height),
          Math.sqrt(6000000 / Math.max(1, baseVp.width * baseVp.height))
        );
        var viewport = page.getViewport({ scale: safeScale });
        var canvas = document.createElement('canvas');
        var ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) throw new Error('Browser tidak dapat membuat kanvas untuk gambar PDF.');
        canvas.width = Math.max(1, Math.ceil(viewport.width));
        canvas.height = Math.max(1, Math.ceil(viewport.height));

        if (extension === 'jpg') { ctx.fillStyle = '#FFFFFF'; ctx.fillRect(0, 0, canvas.width, canvas.height); }
        await page.render({ canvasContext: ctx, viewport: viewport }).promise;

        var blob = await new Promise(function (resolve) { canvas.toBlob(resolve, mimeType, quality); });
        canvas.width = 0;
        canvas.height = 0;
        page.cleanup();
        if (!blob) throw new Error('Gagal mengekspor gambar halaman ' + i + '.');
        results.push({ blob: blob, filename: baseName + '_Hal' + i + '.' + extension, sourceName: file.name + ' (Hal ' + i + ')' });
      }
    } finally {
      try { await pdf.destroy(); } catch (e) {}
    }
    return results;
  }

  function countBrokenPdfGlyphsEs5(input) {
    var normalized = String(input == null ? '' : input).replace(/[\uF0B7\uF0A7\uF076\uF0FC\uF0D8]/g, '•');
    var matches = normalized.match(/[\uE000-\uF8FF\uFFFD]/g);
    return matches ? matches.length : 0;
  }

  function sanitizeDocxXmlText(input) {
    var raw = String(input == null ? '' : input)
      .replace(/\uFB00/g, 'ff')
      .replace(/\uFB01/g, 'fi')
      .replace(/\uFB02/g, 'fl')
      .replace(/\uFB03/g, 'ffi')
      .replace(/\uFB04/g, 'ffl')
      .replace(/[\uF0B7\uF0A7\uF076\uF0FC\uF0D8]/g, '•')
      .replace(/\u00A0/g, ' ');
    var out = '';
    for (var i = 0; i < raw.length; i++) {
      var code = raw.charCodeAt(i);
      if (code >= 0xD800 && code <= 0xDBFF) {
        var next = i + 1 < raw.length ? raw.charCodeAt(i + 1) : 0;
        if (next >= 0xDC00 && next <= 0xDFFF) {
          out += raw.charAt(i) + raw.charAt(i + 1);
          i++;
        }
        continue;
      }
      if (code >= 0xDC00 && code <= 0xDFFF) continue;
      if ((code >= 0x7F && code <= 0x9F) || (code >= 0xE000 && code <= 0xF8FF) || code === 0xFFFD) continue;
      if (code === 0x09 || code === 0x0A || code === 0x0D || (code >= 0x20 && code <= 0xD7FF) || (code >= 0xF900 && code <= 0xFFFC)) {
        out += raw.charAt(i);
      }
    }
    return out;
  }

  function escapeDocxXml(input) {
    return sanitizeDocxXmlText(input)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&apos;');
  }

  function mergeDocxRunsEs5(runs) {
    var merged = [];
    for (var i = 0; i < runs.length; i++) {
      var run = runs[i];
      var clean = sanitizeDocxXmlText(run && run.text);
      if (!clean) continue;
      var prev = merged.length ? merged[merged.length - 1] : null;
      if (prev && Boolean(prev.bold) === Boolean(run.bold) && Boolean(prev.italic) === Boolean(run.italic)) {
        prev.text += clean;
      } else {
        merged.push({ text: clean, bold: Boolean(run.bold), italic: Boolean(run.italic) });
      }
    }
    return merged;
  }

  function groupPdfSpansToVisualLinesEs5(spans) {
    if (!spans.length) return [];
    var sorted = spans.slice().sort(function (a, b) { return (a.yTop - b.yTop) || (a.x - b.x); });
    var rawGroups = [];
    for (var i = 0; i < sorted.length; i++) {
      var span = sorted[i];
      var lastGroup = rawGroups.length ? rawGroups[rawGroups.length - 1] : null;
      if (!lastGroup) {
        rawGroups.push([span]);
        continue;
      }
      var baseY = lastGroup[0].yTop;
      var avgFont = Math.max(8, lastGroup[0].fontSize);
      if (Math.abs(span.yTop - baseY) <= Math.max(3, avgFont * 0.45)) {
        lastGroup.push(span);
      } else {
        rawGroups.push([span]);
      }
    }

    var lines = [];
    for (var g = 0; g < rawGroups.length; g++) {
      var group = rawGroups[g];
      group.sort(function (a, b) { return a.x - b.x; });
      var fontSorted = group.slice().sort(function (a, b) { return a.fontSize - b.fontSize; });
      var medianFont = (fontSorted[Math.floor(fontSorted.length / 2)] || { fontSize: 11 }).fontSize || 11;
      var columns = [];
      var curCol = null;

      for (var j = 0; j < group.length; j++) {
        var sp = group[j];
        var spanW = sp.endX > sp.x ? sp.endX - sp.x : sp.text.length * sp.fontSize * 0.48;
        var effEndX = sp.x + spanW;

        if (!curCol) {
          curCol = { x: sp.x, endX: effEndX, runs: [{ text: sp.text, bold: sp.bold, italic: sp.italic }], text: sp.text };
          continue;
        }

        var gap = sp.x - curCol.endX;
        var colThreshold = Math.max(24, medianFont * 2.1);
        var spaceThreshold = Math.max(1.2, medianFont * 0.16);

        if (gap >= colThreshold && curCol.text.trim() && sp.text.trim()) {
          curCol.runs = mergeDocxRunsEs5(curCol.runs);
          curCol.text = curCol.runs.map(function (r) { return r.text; }).join('').trim();
          columns.push(curCol);
          curCol = { x: sp.x, endX: effEndX, runs: [{ text: sp.text, bold: sp.bold, italic: sp.italic }], text: sp.text };
        } else {
          var lastChar = curCol.text.slice(-1);
          var firstChar = sp.text.charAt(0);
          var needsSpace = gap >= spaceThreshold && lastChar && firstChar && !/\s/.test(lastChar) && !/\s/.test(firstChar);
          if (needsSpace) {
            curCol.runs.push({ text: ' ', bold: sp.bold, italic: sp.italic });
            curCol.text += ' ';
          }
          curCol.runs.push({ text: sp.text, bold: sp.bold, italic: sp.italic });
          curCol.text += sp.text;
          curCol.endX = Math.max(curCol.endX, effEndX);
        }
      }

      if (curCol) {
        curCol.runs = mergeDocxRunsEs5(curCol.runs);
        curCol.text = curCol.runs.map(function (r) { return r.text; }).join('').trim();
        if (curCol.text) columns.push(curCol);
      }
      if (!columns.length) continue;

      var fullText = columns.map(function (c) { return c.text; }).join(' ').replace(/\s+/g, ' ').trim();
      if (!fullText) continue;

      var boldChars = 0;
      var totalChars = 0;
      for (var cIdx = 0; cIdx < columns.length; cIdx++) {
        for (var rIdx = 0; rIdx < columns[cIdx].runs.length; rIdx++) {
          var rLen = columns[cIdx].runs[rIdx].text.replace(/\s+/g, '').length;
          totalChars += rLen;
          if (columns[cIdx].runs[rIdx].bold) boldChars += rLen;
        }
      }

      lines.push({
        yTop: group[0].yTop,
        minX: columns[0].x,
        maxX: columns[columns.length - 1].endX,
        fontSize: medianFont,
        columns: columns,
        text: fullText,
        mostlyBold: totalChars > 0 && (boldChars / totalChars) >= 0.72
      });
    }
    return lines;
  }

  function joinDocxWrappedRunsEs5(prevRuns, nextRuns) {
    var prevClone = prevRuns.map(function (r) { return { text: r.text, bold: r.bold, italic: r.italic }; });
    var nextClone = nextRuns.map(function (r) { return { text: r.text, bold: r.bold, italic: r.italic }; });
    var lastPrev = prevClone[prevClone.length - 1];
    var firstNext = nextClone[0];
    if (lastPrev && firstNext) {
      var prevTrim = lastPrev.text.replace(/\s+$/, '');
      var nextTrim = firstNext.text.replace(/^\s+/, '');
      if (/[A-Za-z]-$/.test(prevTrim) && /^[a-z]/.test(nextTrim)) {
        lastPrev.text = prevTrim.slice(0, -1);
        firstNext.text = nextTrim;
        return mergeDocxRunsEs5(prevClone.concat(nextClone));
      }
      lastPrev.text = prevTrim;
      firstNext.text = nextTrim;
      return mergeDocxRunsEs5(prevClone.concat([{ text: ' ', bold: lastPrev.bold, italic: lastPrev.italic }], nextClone));
    }
    return mergeDocxRunsEs5(prevClone.concat(nextClone));
  }

  function stripDocxMarkerFromRunsEs5(runs, markerLen) {
    var remaining = markerLen;
    var out = [];
    for (var i = 0; i < runs.length; i++) {
      var r = runs[i];
      if (remaining <= 0) {
        out.push({ text: r.text, bold: r.bold, italic: r.italic });
      } else if (r.text.length <= remaining) {
        remaining -= r.text.length;
      } else {
        out.push({ text: r.text.slice(remaining), bold: r.bold, italic: r.italic });
        remaining = 0;
      }
    }
    return mergeDocxRunsEs5(out);
  }

  function reconstructPdfLinesToBlocksEs5(lines, pageWidth, tidy) {
    if (!lines.length) return [];

    var weights = [];
    for (var w = 0; w < lines.length; w++) {
      var len = lines[w].text.replace(/\s+/g, '').length;
      if (len > 0) weights.push({ size: Math.round(lines[w].fontSize * 2) / 2, weight: len });
    }
    weights.sort(function (a, b) { return a.size - b.size; });
    var totalW = weights.reduce(function (acc, item) { return acc + item.weight; }, 0);
    var bodySize = 11;
    var accW = 0;
    for (var wi = 0; wi < weights.length; wi++) {
      accW += weights[wi].weight;
      if (accW >= totalW / 2) { bodySize = weights[wi].size; break; }
    }

    var steps = [];
    for (var s = 1; s < lines.length; s++) {
      var dyStep = lines[s].yTop - lines[s - 1].yTop;
      if (dyStep > 4 && dyStep < 60) steps.push(dyStep);
    }
    steps.sort(function (a, b) { return a - b; });
    var medianStep = steps.length ? steps[Math.floor(steps.length / 2)] : 14;

    var blocks = [];
    var i = 0;
    var lastParaYTop = -1;
    var lastParaLeftX = 0;

    while (i < lines.length) {
      var line = lines[i];

      if (line.columns.length >= 2) {
        var endIdx = i + 1;
        while (endIdx < lines.length && lines[endIdx].columns.length >= 2 && (lines[endIdx].yTop - lines[endIdx - 1].yTop) <= medianStep * 2.4) {
          endIdx++;
        }

        if ((endIdx - i) >= 2 || line.columns.length >= 3) {
          var rowSpan = endIdx - i;
          var maxCols = 0;
          var col0LenSum = 0;
          var col1LenSum = 0;
          for (var rr = i; rr < endIdx; rr++) {
            maxCols = Math.max(maxCols, lines[rr].columns.length);
            col0LenSum += (lines[rr].columns[0] ? lines[rr].columns[0].text.length : 0);
            col1LenSum += (lines[rr].columns[1] ? lines[rr].columns[1].text.length : 0);
          }

          var isTwoColProse = maxCols === 2 && rowSpan >= 4 && (col0LenSum / rowSpan) >= 28 && (col1LenSum / rowSpan) >= 28;
          if (isTwoColProse) {
            var leftLines = [];
            var rightLines = [];
            for (var pIdx = i; pIdx < endIdx; pIdx++) {
              var c0 = lines[pIdx].columns[0];
              var c1 = lines[pIdx].columns[1];
              if (c0 && c0.text) {
                leftLines.push({
                  yTop: lines[pIdx].yTop, minX: c0.x, maxX: c0.endX, fontSize: lines[pIdx].fontSize,
                  columns: [c0], text: c0.text, mostlyBold: c0.runs.every(function (r) { return r.bold; })
                });
              }
              if (c1 && c1.text) {
                rightLines.push({
                  yTop: lines[pIdx].yTop, minX: c1.x, maxX: c1.endX, fontSize: lines[pIdx].fontSize,
                  columns: [c1], text: c1.text, mostlyBold: c1.runs.every(function (r) { return r.bold; })
                });
              }
            }
            blocks = blocks.concat(reconstructPdfLinesToBlocksEs5(leftLines, pageWidth, tidy));
            blocks = blocks.concat(reconstructPdfLinesToBlocksEs5(rightLines, pageWidth, tidy));
            lastParaYTop = -1;
            i = endIdx;
            continue;
          }

          var tableRows = [];
          for (var tr = i; tr < endIdx; tr++) {
            var rowCells = [];
            for (var tc = 0; tc < maxCols; tc++) {
              var cellCol = lines[tr].columns[tc];
              rowCells.push(cellCol ? cellCol.runs : [{ text: '' }]);
            }
            tableRows.push(rowCells);
          }
          blocks.push({ type: 'table', rows: tableRows });
          lastParaYTop = -1;
          i = endIdx;
          continue;
        }
      }

      var rawRuns = [];
      for (var c = 0; c < line.columns.length; c++) {
        if (c > 0) rawRuns.push({ text: '   ' });
        rawRuns = rawRuns.concat(line.columns[c].runs);
      }
      var combinedRuns = mergeDocxRunsEs5(rawRuns);
      var lineText = combinedRuns.map(function (r) { return r.text; }).join('').trim();
      if (!lineText) { i++; continue; }

      var bulletMatch = lineText.match(/^([•●○▪▫‣◦]|[-*])\s+(.+)$/);
      if (bulletMatch) {
        var strippedB = stripDocxMarkerFromRunsEs5(combinedRuns, bulletMatch[0].length - bulletMatch[2].length);
        blocks.push({ type: 'bullet', runs: strippedB.length ? strippedB : [{ text: bulletMatch[2] }] });
        lastParaYTop = line.yTop;
        lastParaLeftX = line.minX;
        i++;
        continue;
      }

      var numMatch = lineText.match(/^((?:\d{1,3}|[A-Za-z])[.)])\s+(.+)$/);
      if (numMatch) {
        var strippedN = stripDocxMarkerFromRunsEs5(combinedRuns, numMatch[0].length - numMatch[2].length);
        blocks.push({ type: 'numbered', marker: numMatch[1], runs: strippedN.length ? strippedN : [{ text: numMatch[2] }] });
        lastParaYTop = line.yTop;
        lastParaLeftX = line.minX;
        i++;
        continue;
      }

      var sizeRatio = line.fontSize / Math.max(8, bodySize);
      var isShortLine = lineText.length <= 120;
      var isAllCapsHeading = lineText.length >= 4 && lineText.length <= 75 && /[A-Z]/.test(lineText) && !/[a-z]/.test(lineText) && line.mostlyBold;
      var centered = line.minX > pageWidth * 0.18 && Math.abs(((line.minX + line.maxX) / 2) - (pageWidth / 2)) < pageWidth * 0.08 && (line.maxX - line.minX) < pageWidth * 0.65;

      if (isShortLine && sizeRatio >= 1.42) {
        blocks.push({ type: 'heading1', runs: combinedRuns.map(function (r) { return { text: r.text, bold: true, italic: r.italic }; }), align: centered ? 'center' : 'left' });
        lastParaYTop = -1;
        i++;
        continue;
      }
      if (isShortLine && (sizeRatio >= 1.18 || isAllCapsHeading)) {
        blocks.push({ type: 'heading2', runs: combinedRuns.map(function (r) { return { text: r.text, bold: true, italic: r.italic }; }), align: centered ? 'center' : 'left' });
        lastParaYTop = -1;
        i++;
        continue;
      }
      if (line.mostlyBold && lineText.length <= 75 && !/[,;]$/.test(lineText) && (sizeRatio >= 1.05 || (lastParaYTop === -1 && blocks.length === 0) || (lastParaYTop !== -1 && (line.yTop - lastParaYTop) > medianStep * 1.45))) {
        blocks.push({ type: 'heading3', runs: combinedRuns.map(function (r) { return { text: r.text, bold: true, italic: r.italic }; }), align: centered ? 'center' : 'left' });
        lastParaYTop = -1;
        i++;
        continue;
      }

      var prevBlock = blocks.length ? blocks[blocks.length - 1] : null;
      var dy = lastParaYTop > -1 ? line.yTop - lastParaYTop : 9999;
      var prevText = (prevBlock && prevBlock.type === 'paragraph') ? prevBlock.runs.map(function (r) { return r.text; }).join('').trim() : '';
      var canMerge = tidy && prevBlock && prevBlock.type === 'paragraph' && dy <= medianStep * 1.55 && Math.abs(line.minX - lastParaLeftX) < 35 && prevText.length >= 24 && !/[.!?:]$/.test(prevText);

      if (canMerge) {
        prevBlock.runs = joinDocxWrappedRunsEs5(prevBlock.runs, combinedRuns);
        lastParaYTop = line.yTop;
      } else {
        blocks.push({ type: 'paragraph', runs: combinedRuns, align: centered ? 'center' : 'left' });
        lastParaYTop = line.yTop;
        lastParaLeftX = line.minX;
      }
      i++;
    }

    if (tidy) {
      for (var bi = 0; bi < blocks.length; bi++) {
        var blk = blocks[bi];
        if (blk.runs && blk.runs.length === 1 && blk.type === 'paragraph') {
          blk.runs[0].text = normalizeOcrLinePunctuation(blk.runs[0].text);
        }
      }
    }
    return blocks;
  }

  function reconstructPdfPageBlocksEs5(items, styles, pageWidth, pageHeight, tidy) {
    var spans = [];
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      var rawStr = sanitizeDocxXmlText(item && item.str ? item.str : '');
      if (!rawStr || !rawStr.trim()) continue;
      var t = (Array.isArray(item.transform) && item.transform.length >= 6) ? item.transform : [11, 0, 0, 11, 50, 750];
      var fontSize = Math.max(6, Math.round((Math.hypot(t[0], t[1]) || item.height || 11) * 10) / 10);
      var x = Number(t[4]) || 0;
      var yTop = pageHeight - (Number(t[5]) || 0);
      var width = Math.max(0, Number(item.width) || 0);
      var styleMeta = (item.fontName && styles && styles[item.fontName]) || {};
      var combinedFont = String(item.fontName || '') + ' ' + String(styleMeta.fontFamily || '');
      spans.push({
        x: x,
        endX: x + width,
        yTop: yTop,
        fontSize: fontSize,
        bold: /bold|black|heavy|demi|semibold|extrabold|ultrabold/i.test(combinedFont),
        italic: /italic|oblique|slant/i.test(combinedFont),
        text: rawStr
      });
    }
    var lines = groupPdfSpansToVisualLinesEs5(spans);
    return reconstructPdfLinesToBlocksEs5(lines, pageWidth, tidy);
  }

  function ocrTextToDocxBlocksEs5(text) {
    var normalized = sanitizeDocxXmlText(text).replace(/\r\n/g, '\n');
    var lines = normalized.split('\n');
    var blocks = [];
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var bulletMatch = line.match(/^([•●○▪▫‣]|[-*])\s+(.+)$/);
      if (bulletMatch) {
        blocks.push({ type: 'bullet', runs: [{ text: bulletMatch[2].trim() }] });
        continue;
      }
      var numMatch = line.match(/^((?:\d{1,3}|[A-Za-z])[.)])\s+(.+)$/);
      if (numMatch) {
        blocks.push({ type: 'numbered', marker: numMatch[1], runs: [{ text: numMatch[2].trim() }] });
        continue;
      }
      var nextBlank = (i + 1 >= lines.length) || !lines[i + 1].trim();
      var isCapsHeader = line.length >= 4 && line.length <= 75 && /[A-Z]/.test(line) && !/[a-z]/.test(line) && nextBlank;
      if (isCapsHeader) {
        blocks.push({ type: 'heading2', runs: [{ text: line, bold: true }] });
        continue;
      }
      blocks.push({ type: 'paragraph', runs: [{ text: line }] });
    }
    return blocks;
  }

  function renderDocxRunXmlEs5(run) {
    var safeText = escapeDocxXml(run.text);
    if (!safeText) return '';
    var rPrParts = [];
    if (run.bold) rPrParts.push('<w:b/>');
    if (run.italic) rPrParts.push('<w:i/>');
    var rPr = rPrParts.length ? ('<w:rPr>' + rPrParts.join('') + '</w:rPr>') : '';
    return '<w:r>' + rPr + '<w:t xml:space="preserve">' + safeText + '</w:t></w:r>';
  }

  function renderDocxBlockXmlEs5(block) {
    if (block.type === 'pageBreak') {
      return '<w:p><w:r><w:br w:type="page"/></w:r></w:p>';
    }
    if (block.type === 'image') {
      var cx = Math.max(100000, Math.round(block.widthEmu));
      var cy = Math.max(100000, Math.round(block.heightEmu));
      var docPrId = Math.max(1, Number(block.docPrId) || 1);
      var imgName = escapeDocxXml(block.name || 'page.jpg');
      var relId = escapeDocxXml(block.relationshipId);
      return (
        '<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:before="0" w:after="120"/></w:pPr><w:r><w:drawing>' +
        '<wp:inline distT="0" distB="0" distL="0" distR="0" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
        '<wp:extent cx="' + cx + '" cy="' + cy + '"/>' +
        '<wp:effectExtent l="0" t="0" r="0" b="0"/>' +
        '<wp:docPr id="' + docPrId + '" name="' + imgName + '"/>' +
        '<wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
        '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
        '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
        '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
        '<pic:nvPicPr><pic:cNvPr id="' + docPrId + '" name="' + imgName + '"/><pic:cNvPicPr/></pic:nvPicPr>' +
        '<pic:blipFill><a:blip r:embed="' + relId + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
        '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' + cx + '" cy="' + cy + '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
        '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>'
      );
    }
    if (block.type === 'table') {
      var colCount = 1;
      for (var r0 = 0; r0 < block.rows.length; r0++) colCount = Math.max(colCount, block.rows[r0].length);
      var colW = Math.max(1200, Math.floor(9638 / colCount));
      var gridCols = '';
      for (var g = 0; g < colCount; g++) gridCols += '<w:gridCol w:w="' + colW + '"/>';
      var rowsXml = block.rows.map(function (row) {
        var cellsXml = '';
        for (var c = 0; c < colCount; c++) {
          var cellRuns = row[c] || [{ text: '' }];
          var cellRunsXml = cellRuns.map(renderDocxRunXmlEs5).join('');
          cellsXml += '<w:tc><w:tcPr><w:tcW w:w="' + colW + '" w:type="dxa"/><w:tcMar><w:top w:w="80" w:type="dxa"/><w:left w:w="110" w:type="dxa"/><w:bottom w:w="80" w:type="dxa"/><w:right w:w="110" w:type="dxa"/></w:tcMar></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="40"/></w:pPr>' + cellRunsXml + '</w:p></w:tc>';
        }
        return '<w:tr>' + cellsXml + '</w:tr>';
      }).join('');
      return (
        '<w:tbl><w:tblPr><w:tblW w:w="9638" w:type="dxa"/><w:tblBorders>' +
        '<w:top w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/>' +
        '<w:left w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/>' +
        '<w:bottom w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/>' +
        '<w:right w:val="single" w:sz="4" w:space="0" w:color="D1D5DB"/>' +
        '<w:insideH w:val="single" w:sz="4" w:space="0" w:color="E5E7EB"/>' +
        '<w:insideV w:val="single" w:sz="4" w:space="0" w:color="E5E7EB"/>' +
        '</w:tblBorders></w:tblPr><w:tblGrid>' + gridCols + '</w:tblGrid>' + rowsXml + '</w:tbl>' +
        '<w:p><w:pPr><w:spacing w:before="0" w:after="80"/></w:pPr></w:p>'
      );
    }
    if (block.type === 'bullet') {
      return '<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' + block.runs.map(renderDocxRunXmlEs5).join('') + '</w:p>';
    }
    if (block.type === 'numbered') {
      return '<w:p><w:pPr><w:pStyle w:val="ListParagraph"/><w:ind w:left="480" w:hanging="320"/><w:spacing w:before="0" w:after="90" w:line="276" w:lineRule="auto"/></w:pPr>' + renderDocxRunXmlEs5({ text: block.marker + ' ', bold: true }) + block.runs.map(renderDocxRunXmlEs5).join('') + '</w:p>';
    }
    var pPrParts = [];
    if (block.type === 'heading1') pPrParts.push('<w:pStyle w:val="Heading1"/>');
    else if (block.type === 'heading2') pPrParts.push('<w:pStyle w:val="Heading2"/>');
    else if (block.type === 'heading3') pPrParts.push('<w:pStyle w:val="Heading3"/>');
    if (block.align === 'center') pPrParts.push('<w:jc w:val="center"/>');
    else if (block.align === 'right') pPrParts.push('<w:jc w:val="right"/>');
    var pPr = pPrParts.length ? ('<w:pPr>' + pPrParts.join('') + '</w:pPr>') : '';
    return '<w:p>' + pPr + block.runs.map(renderDocxRunXmlEs5).join('') + '</w:p>';
  }

  function buildDocxPackageIntoZip(zip, opts) {
    var title = escapeDocxXml(opts.title || 'Dokumen Hasil Konversi PDF');
    var creator = escapeDocxXml('AliDev File Studio');
    var nowIso = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
    var images = opts.images || [];
    var hasJpg = images.some(function (im) { return im.contentType === 'image/jpeg'; });
    var hasPng = images.some(function (im) { return im.contentType === 'image/png'; });

    var contentTypesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      (hasJpg ? '<Default Extension="jpg" ContentType="image/jpeg"/>' : '') +
      (hasPng ? '<Default Extension="png" ContentType="image/png"/>' : '') +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
      '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
      '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
      '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
      '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
      '</Types>';

    var rootRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" Target="docProps/app.xml"/>' +
      '</Relationships>';

    var imageRels = images.map(function (img) {
      return '<Relationship Id="' + escapeDocxXml(img.relationshipId) + '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/' + escapeDocxXml(img.filename) + '"/>';
    }).join('');

    var docRelsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
      '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>' +
      '<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
      imageRels +
      '</Relationships>';

    var stylesXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:docDefaults>' +
      '<w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:color w:val="1F2937"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="id-ID" w:eastAsia="en-US" w:bidi="ar-SA"/></w:rPr></w:rPrDefault>' +
      '<w:pPrDefault><w:pPr><w:spacing w:before="0" w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault>' +
      '</w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120" w:line="264" w:lineRule="auto"/></w:pPr>' +
      '<w:rPr><w:b/><w:color w:val="111827"/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:keepNext/><w:spacing w:before="200" w:after="90" w:line="264" w:lineRule="auto"/></w:pPr>' +
      '<w:rPr><w:b/><w:color w:val="1E293B"/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:keepNext/><w:spacing w:before="140" w:after="70" w:line="264" w:lineRule="auto"/></w:pPr>' +
      '<w:rPr><w:b/><w:color w:val="334155"/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr></w:style>' +
      '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:qFormat/>' +
      '<w:pPr><w:ind w:left="480"/><w:spacing w:before="0" w:after="80" w:line="276" w:lineRule="auto"/></w:pPr></w:style>' +
      '</w:styles>';

    var settingsXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/>' +
      '<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>' +
      '</w:settings>';

    var numberingXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
      '<w:abstractNum w:abstractNumId="0">' +
      '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/>' +
      '<w:pPr><w:ind w:left="540" w:hanging="300"/></w:pPr><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri"/></w:rPr></w:lvl>' +
      '</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';

    var coreXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">' +
      '<dc:title>' + title + '</dc:title><dc:creator>' + creator + '</dc:creator><cp:lastModifiedBy>' + creator + '</cp:lastModifiedBy>' +
      '<dcterms:created xsi:type="dcterms:W3CDTF">' + nowIso + '</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">' + nowIso + '</dcterms:modified></cp:coreProperties>';

    var appXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>AliDev File Studio</Application><AppVersion>1.0</AppVersion></Properties>';

    var bodyBlocks = opts.blocks && opts.blocks.length ? opts.blocks : [{ type: 'paragraph', runs: [{ text: '' }] }];
    var bodyXml = bodyBlocks.map(renderDocxBlockXmlEs5).join('');
    var sectXml = opts.landscape
      ? '<w:sectPr><w:pgSz w:w="16838" w:h="11906" w:orient="landscape"/><w:pgMar w:top="850" w:right="850" w:bottom="850" w:left="850" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>'
      : '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr>';

    var docXml =
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
      '<w:body>' + bodyXml + sectXml + '</w:body></w:document>';

    zip.file('[Content_Types].xml', contentTypesXml);
    zip.file('_rels/.rels', rootRelsXml);
    zip.file('docProps/core.xml', coreXml);
    zip.file('docProps/app.xml', appXml);
    zip.file('word/document.xml', docXml);
    zip.file('word/styles.xml', stylesXml);
    zip.file('word/settings.xml', settingsXml);
    zip.file('word/numbering.xml', numberingXml);
    zip.file('word/_rels/document.xml.rels', docRelsXml);
    for (var im = 0; im < images.length; im++) {
      zip.file('word/media/' + images[im].filename, images[im].data);
    }
  }

  function docxBlocksToPreviewText(blocks) {
    var out = [];
    for (var i = 0; i < blocks.length; i++) {
      var b = blocks[i];
      if (b.type === 'pageBreak') {
        out.push('— Halaman Berikutnya —');
      } else if (b.type === 'bullet') {
        out.push('• ' + b.runs.map(function (r) { return r.text; }).join(''));
      } else if (b.type === 'numbered') {
        out.push(b.marker + ' ' + b.runs.map(function (r) { return r.text; }).join(''));
      } else if (b.type === 'table') {
        for (var r = 0; r < b.rows.length; r++) {
          var rowText = b.rows[r].map(function (cell) {
            return cell.map(function (run) { return run.text; }).join('').trim();
          }).join('  |  ');
          if (rowText.trim()) out.push(rowText);
        }
      } else if (b.runs) {
        var line = b.runs.map(function (r) { return r.text; }).join('').trim();
        if (line) out.push(line);
      }
    }
    return out.join('\n\n').trim();
  }

  async function renderPdfPageToCanvasForDocx(page, maxPixels, targetScale) {
    var baseView = page.getViewport({ scale: 1 });
    var scale = targetScale || 2.0;
    while ((baseView.width * scale) * (baseView.height * scale) > (maxPixels || 5500000)) {
      scale *= 0.9;
    }
    var view = page.getViewport({ scale: scale });
    var canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.ceil(view.width));
    canvas.height = Math.max(1, Math.ceil(view.height));
    var ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('Browser tidak dapat membuat kanvas untuk merender PDF.');
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport: view, background: '#ffffff' }).promise;
    return canvas;
  }

  async function convertPdfToDocx(file, options) {
    var opts = options || {};
    var mode = opts.mode || 'auto';
    var lang = opts.lang || 'ind+eng';
    var tidy = opts.tidy !== false;
    var fileIndex = opts.fileIndex || 0;
    var fileCount = Math.max(1, opts.fileCount || 1);

    if (!window.pdfjsLib) throw new Error('Library PDF.js belum dimuat.');
    if (!window.JSZip) throw new Error('Library JSZip belum dimuat.');

    var buffer = await readFileAsArrayBuffer(file);
    var pdf = await window.pdfjsLib.getDocument({ data: buffer }).promise;
    var totalPages = Math.min(pdf.numPages, MAX_PDF_PAGES);
    var allBlocks = [];
    var embeddedImages = [];
    var ocrPagesUsed = 0;
    var textPagesUsed = 0;
    var imagePagesUsed = 0;
    var ocrWorker = null;
    var firstLandscape = false;
    var previewThumbnailUrl = '';

    var ensureOcrWorker = async function () {
      if (ocrWorker) return ocrWorker;
      await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/4.1.1/tesseract.min.js', 'Tesseract');
      if (!window.Tesseract) throw new Error('Library Tesseract OCR belum dimuat.');
      ocrWorker = await window.Tesseract.createWorker();
      await ocrWorker.loadLanguage(lang || 'ind+eng');
      await ocrWorker.initialize(lang || 'ind+eng');
      if (typeof ocrWorker.setParameters === 'function') {
        await ocrWorker.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1', user_defined_dpi: '300' });
      }
      return ocrWorker;
    };

    try {
      for (var p = 1; p <= totalPages; p++) {
        var progressBase = 8 + ((fileIndex + (p - 1) / Math.max(1, totalPages)) / fileCount) * 84;
        updateProgress(progressBase, 'Memproses halaman ' + p + '/' + totalPages + ' (' + file.name + ')');

        var page = await pdf.getPage(p);
        var baseView = page.getViewport({ scale: 1 });
        if (p === 1 && baseView.width > baseView.height) firstLandscape = true;

        if (p > 1) {
          allBlocks.push({ type: 'pageBreak' });
        }

        if (mode === 'images') {
          var imgCanvas = await renderPdfPageToCanvasForDocx(page, 5000000, 2.0);
          if (p === 1) previewThumbnailUrl = imgCanvas.toDataURL('image/jpeg', 0.72);
          var jpegBlob = await new Promise(function (resolve) { imgCanvas.toBlob(resolve, 'image/jpeg', 0.90); });
          var jpegBytes = new Uint8Array(await jpegBlob.arrayBuffer());
          var relId = 'rImg' + p;
          var filenameImg = 'page_' + p + '.jpg';
          embeddedImages.push({ filename: filenameImg, relationshipId: relId, contentType: 'image/jpeg', data: jpegBytes });

          // Skala proporsional agar muat pas di dalam margin halaman Word (A4 printable ~6.5" x 9.6")
          var maxEmuW = firstLandscape ? 9144000 : 5900000;
          var maxEmuH = firstLandscape ? 5700000 : 8600000;
          var aspect = imgCanvas.width / Math.max(1, imgCanvas.height);
          var wEmu = maxEmuW;
          var hEmu = Math.round(wEmu / aspect);
          if (hEmu > maxEmuH) {
            hEmu = maxEmuH;
            wEmu = Math.round(hEmu * aspect);
          }
          allBlocks.push({ type: 'image', relationshipId: relId, widthEmu: wEmu, heightEmu: hEmu, docPrId: p, name: filenameImg });
          imgCanvas.width = 0; imgCanvas.height = 0;
          imagePagesUsed += 1;
          page.cleanup();
          continue;
        }

        var pageBlocks = [];
        var extractedCharCount = 0;
        var brokenGlyphCount = 0;
        if (mode === 'auto') {
          var textContent = await page.getTextContent({ includeMarkedContent: false });
          var items = (textContent && Array.isArray(textContent.items)) ? textContent.items : [];
          var styles = (textContent && textContent.styles) || {};
          for (var it = 0; it < items.length; it++) {
            var itemStr = String((items[it] && items[it].str) || '');
            extractedCharCount += itemStr.replace(/\s+/g, '').length;
            brokenGlyphCount += countBrokenPdfGlyphsEs5(itemStr);
          }
          if (extractedCharCount >= 25) {
            pageBlocks = reconstructPdfPageBlocksEs5(items, styles, baseView.width, baseView.height, tidy);
          }
        }

        var needsOcrFallback = mode === 'ocr' || (mode === 'auto' && (extractedCharCount < 25 || !pageBlocks.length || brokenGlyphCount >= 3));
        if (needsOcrFallback) {
          updateProgress(progressBase + 2, 'Membaca tulisan di halaman ' + p + '/' + totalPages + '…');
          var rawCanvas = await renderPdfPageToCanvasForDocx(page, 6000000, 2.1);
          var pre = preprocessCanvasForOcr(rawCanvas);
          rawCanvas.width = 0; rawCanvas.height = 0;

          var regions = [];
          var splitX = detectVerticalColumnSplit(pre.gray, pre.width, pre.height);
          if (splitX !== null && splitX > 80 && splitX < pre.width - 80) {
            regions.push(createPaddedCanvasRegion(pre.canvas, 0, 0, Math.max(1, splitX - 6), pre.height, 28));
            regions.push(createPaddedCanvasRegion(pre.canvas, splitX + 6, 0, Math.max(1, pre.width - (splitX + 6)), pre.height, 28));
          } else {
            regions.push(createPaddedCanvasRegion(pre.canvas, 0, 0, pre.width, pre.height, 28));
          }
          pre.canvas.width = 0; pre.canvas.height = 0;

          var ocrText = '';
          try {
            var worker = await ensureOcrWorker();
            var sectionTexts = [];
            for (var rg = 0; rg < regions.length; rg++) {
              var ocrRet = await worker.recognize(regions[rg]);
              var linesData = (ocrRet && ocrRet.data && Array.isArray(ocrRet.data.lines) && ocrRet.data.lines.length)
                ? ocrRet.data.lines
                : ((ocrRet && ocrRet.data && ocrRet.data.text) || '');
              var cleanedOcr = cleanOcrTextFromLinesOrString(linesData, { mergeParagraphs: tidy });
              if (cleanedOcr) sectionTexts.push(cleanedOcr);
              regions[rg].width = 0; regions[rg].height = 0;
            }
            ocrText = sectionTexts.join('\n\n').trim();
          } catch (ocrErr) {
            for (var cr = 0; cr < regions.length; cr++) { regions[cr].width = 0; regions[cr].height = 0; }
            if (mode === 'ocr' || !pageBlocks.length) throw ocrErr;
          }

          if (ocrText && (mode === 'ocr' || brokenGlyphCount >= 3 || extractedCharCount < 25 || !pageBlocks.length)) {
            pageBlocks = ocrTextToDocxBlocksEs5(ocrText);
            ocrPagesUsed += 1;
          } else if (pageBlocks.length) {
            textPagesUsed += 1;
          } else {
            pageBlocks = [{ type: 'paragraph', runs: [{ text: '(Halaman ' + p + ' tidak memiliki teks yang terbaca)' }] }];
            ocrPagesUsed += 1;
          }
        } else {
          textPagesUsed += 1;
        }

        allBlocks = allBlocks.concat(pageBlocks);
        page.cleanup();
      }
    } finally {
      if (ocrWorker) {
        try { await ocrWorker.terminate(); } catch (e) {}
      }
      try { await pdf.destroy(); } catch (e) {}
    }

    var baseName = file.name.replace(/\.pdf$/i, '') || 'dokumen';
    var zip = new window.JSZip();
    buildDocxPackageIntoZip(zip, {
      title: baseName,
      blocks: allBlocks,
      images: embeddedImages,
      landscape: mode === 'images' && firstLandscape
    });

    var docxBlob = await zip.generateAsync({
      type: 'blob',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 }
    });

    var modeDesc = [];
    if (textPagesUsed) modeDesc.push(textPagesUsed + ' hal teks');
    if (ocrPagesUsed) modeDesc.push(ocrPagesUsed + ' hal foto/scan');
    if (imagePagesUsed) modeDesc.push(imagePagesUsed + ' hal gambar');
    var summaryMeta = totalPages + ' halaman' + (modeDesc.length ? (' · ' + modeDesc.join(' + ')) : '');
    var previewText = mode === 'images' ? '' : docxBlocksToPreviewText(allBlocks);

    return {
      blob: docxBlob,
      filename: baseName + '_studio.docx',
      sourceName: file.name,
      textContent: previewText,
      previewThumbnailUrl: previewThumbnailUrl,
      docxMeta: summaryMeta,
      note: 'Siap dibuka di MS Word, WPS Office & Google Docs (' + summaryMeta + ')'
    };
  }

  async function extractAudioFromVideo(file) {
    return new Promise(function (resolve, reject) {
      if (!window.AudioContext && !window.webkitAudioContext) return reject(new Error('Browser tidak mendukung Web Audio API.'));
      var audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      var closed = false;
      function closeCtx() {
        if (closed) return;
        closed = true;
        try { audioCtx.close(); } catch (e) {}
      }
      var reader = new FileReader();

      reader.onload = function () {
        audioCtx.decodeAudioData(reader.result, function (buffer) {
          try {
            var wavBlob = audioBufferToWav(buffer);
            var baseName = getFileStem(file.name, 'audio');
            closeCtx();
            resolve({ blob: wavBlob, filename: baseName + '_studio.wav', sourceName: file.name });
          } catch (err) {
            closeCtx();
            reject(new Error('Gagal memproses audio dari video.'));
          }
        }, function () {
          closeCtx();
          reject(new Error('Gagal mendekode audio dari video.'));
        });
      };
      reader.onerror = function () {
        closeCtx();
        reject(new Error('Gagal membaca file video.'));
      };
      reader.readAsArrayBuffer(file);
    });
  }

  async function cropVideo(file, cropX, cropY, cropWidth, cropHeight, videoBitrate) {
    return new Promise(function (resolve, reject) {
      var video = document.createElement('video');
      var objectUrl = URL.createObjectURL(file);
      video.src = objectUrl;
      video.muted = true;
      video.playsInline = true;

      var stream = null;
      var canvas = null;
      function cleanupResources() {
        if (stream) {
          try { stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) {}
          stream = null;
        }
        if (canvas) {
          canvas.width = 0;
          canvas.height = 0;
        }
        try { URL.revokeObjectURL(objectUrl); } catch (e) {}
      }

      video.onloadedmetadata = function () {
        var startX = Math.max(0, cropX || 0);
        var startY = Math.max(0, cropY || 0);
        var targetW = Math.min(cropWidth || video.videoWidth, video.videoWidth - startX);
        var targetH = Math.min(cropHeight || video.videoHeight, video.videoHeight - startY);

        if (targetW <= 0 || targetH <= 0) {
          cleanupResources();
          return reject(new Error('Ukuran pangkas tidak valid atau melebihi resolusi video.'));
        }

        canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        var ctx = canvas.getContext('2d');
        if (!ctx) {
          cleanupResources();
          return reject(new Error('Browser tidak dapat membuat kanvas untuk video.'));
        }

        stream = canvas.captureStream(30);

        var recorderOptions = { mimeType: 'video/webm' };
        if (videoBitrate) recorderOptions.videoBitsPerSecond = videoBitrate;

        if (typeof MediaRecorder !== 'undefined' && !MediaRecorder.isTypeSupported('video/webm')) {
          recorderOptions = { mimeType: 'video/mp4' };
          if (videoBitrate) recorderOptions.videoBitsPerSecond = videoBitrate;
        }

        var mediaRecorder;
        try {
          mediaRecorder = new MediaRecorder(stream, recorderOptions);
        } catch (e) {
          mediaRecorder = new MediaRecorder(stream);
        }

        var chunks = [];
        mediaRecorder.ondataavailable = function (e) {
          if (e.data && e.data.size > 0) chunks.push(e.data);
        };

        mediaRecorder.onerror = function () {
          cleanupResources();
          reject(new Error('Gagal merekam hasil pemangkasan video.'));
        };

        mediaRecorder.onstop = function () {
          var blob = new Blob(chunks, { type: mediaRecorder.mimeType || 'video/webm' });
          var ext = (mediaRecorder.mimeType && mediaRecorder.mimeType.indexOf('mp4') !== -1) ? '.mp4' : '.webm';
          var baseName = getFileStem(file.name, 'video');
          cleanupResources();
          resolve({
            blob: blob,
            filename: baseName + '_cropped' + ext,
            sourceName: file.name
          });
        };

        video.play().then(function () {
          mediaRecorder.start();

          function renderFrame() {
            if (video.paused || video.ended) {
              if (mediaRecorder.state === 'recording') mediaRecorder.stop();
              return;
            }
            ctx.drawImage(video, startX, startY, targetW, targetH, 0, 0, targetW, targetH);
            requestAnimationFrame(renderFrame);
          }

          renderFrame();
        }).catch(function (err) {
          cleanupResources();
          reject(err);
        });
      };

      video.onerror = function () {
        cleanupResources();
        reject(new Error('Gagal memuat file video. Format mungkin tidak didukung.'));
      };
    });
  }

  function audioBufferToWav(buffer) {
    var numOfChan = buffer.numberOfChannels, length = buffer.length * numOfChan * 2 + 44,
      bufferArray = new ArrayBuffer(length), view = new DataView(bufferArray),
      channels = [], i, sample, offset = 0, pos = 0;

    function setUint16(data) { view.setUint16(pos, data, true); pos += 2; }
    function setUint32(data) { view.setUint32(pos, data, true); pos += 4; }

    setUint32(0x46464952); setUint32(length - 8); setUint32(0x45564157); setUint32(0x20746d66);
    setUint32(16); setUint16(1); setUint16(numOfChan); setUint32(buffer.sampleRate);
    setUint32(buffer.sampleRate * 2 * numOfChan); setUint16(numOfChan * 2); setUint16(16);
    setUint32(0x61746164); setUint32(length - pos - 4);

    for (i = 0; i < buffer.numberOfChannels; i++) channels.push(buffer.getChannelData(i));

    while (pos < length) {
      for (i = 0; i < numOfChan; i++) {
        sample = Math.max(-1, Math.min(1, channels[i][offset])); 
        sample = (0.5 + sample < 0 ? sample * 32768 : sample * 32767) | 0; 
        view.setInt16(pos, sample, true); pos += 2;
      }
      offset++;
    }
    return new Blob([bufferArray], { type: 'audio/wav' });
  }

  function downloadBlob(blob, filename) {
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a'); a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 1000);
  }

  async function downloadAllResults() {
    if (state.results.length === 1) {
      var r = state.results[0]; downloadBlob(r.blob, r.filename); saveToHistory(r); return;
    }
    
    var btn = el['download-all']; var originalText = btn.textContent;
    if (!btn) return;
    btn.disabled = true; btn.textContent = 'Menyiapkan ZIP...';

    try {
      await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', 'JSZip');
      var zip = new window.JSZip();
      var usedArchivePaths = Object.create(null);
      state.results.forEach(function (result) {
        var uniquePath = deduplicateArchivePathEs5(result.filename || 'file', usedArchivePaths);
        zip.file(uniquePath, result.blob);
      });
      var content = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 } });
      downloadBlob(content, 'AliRafqiStudio_BanyakFile.zip');
      state.results.forEach(function (r) { saveToHistory(r); });
    } catch (e) { showToast('Gagal membuat ZIP. Unduh file satu per satu.', 'error'); } 
    finally { btn.disabled = false; btn.textContent = originalText; }
  }

  var MAX_ZIP_ENTRIES_CLIENT = 150;
  var MAX_ZIP_UNCOMPRESSED_CLIENT = 250 * 1024 * 1024;

  function sanitizeArchiveSegmentEs5(segment, fallback) {
    var cleaned = String(segment || '')
      .replace(/[\x00-\x1F\x7F<>:"|?*\\]+/g, '_')
      .replace(/^\.+$/, '')
      .trim()
      .replace(/\.+$/, '');
    if (!cleaned || cleaned === '.' || cleaned === '..' || /^[._\s]+$/.test(cleaned)) return fallback || 'item';
    return cleaned.slice(0, 120);
  }

  function sanitizeFolderNameEs5(rawName, fallback) {
    var parts = String(rawName || '')
      .replace(/\.zip$/i, '')
      .split(/[\/\\]+/);
    var safeParts = [];
    for (var i = 0; i < parts.length; i += 1) {
      var trimmed = String(parts[i] || '').trim();
      if (trimmed && trimmed !== '.' && trimmed !== '..' && !/^\.+$/.test(trimmed)) {
        safeParts.push(trimmed);
      }
    }
    return sanitizeArchiveSegmentEs5(safeParts.join('_').replace(/\s+/g, '_'), fallback || 'Ekstrak_ZIP');
  }

  function sanitizeArchiveEntryPathEs5(rawPath) {
    var normalized = String(rawPath || '').replace(/\\/g, '/').trim();
    if (!normalized) return { valid: false, path: '' };
    if (/^[A-Za-z]:/.test(normalized) || normalized.charAt(0) === '/') return { valid: false, path: '' };
    if (/[\x00-\x1F\x7F]/.test(normalized)) return { valid: false, path: '' };
    var parts = normalized.split('/').filter(function (part) { return part.length > 0 && part !== '.'; });
    if (!parts.length) return { valid: false, path: '' };
    for (var i = 0; i < parts.length; i += 1) {
      if (parts[i] === '..') return { valid: false, path: '' };
    }
    var cleanParts = parts.map(function (part, idx) {
      return sanitizeArchiveSegmentEs5(part, idx === parts.length - 1 ? 'file' : 'folder');
    });
    return { valid: true, path: cleanParts.join('/') };
  }

  function deduplicateArchivePathEs5(candidatePath, usedMap) {
    var clean = candidatePath || 'file';
    var lower = clean.toLowerCase();
    if (!usedMap[lower]) {
      usedMap[lower] = true;
      return clean;
    }
    var lastSlash = clean.lastIndexOf('/');
    var dir = lastSlash >= 0 ? clean.slice(0, lastSlash + 1) : '';
    var fname = lastSlash >= 0 ? clean.slice(lastSlash + 1) : clean;
    var lastDot = fname.lastIndexOf('.');
    var stem = lastDot > 0 ? fname.slice(0, lastDot) : fname;
    var ext = lastDot > 0 ? fname.slice(lastDot) : '';
    for (var counter = 1; counter < 10000; counter += 1) {
      var attempt = dir + stem + ' (' + counter + ')' + ext;
      var attemptKey = attempt.toLowerCase();
      if (!usedMap[attemptKey]) {
        usedMap[attemptKey] = true;
        return attempt;
      }
    }
    var fallback = dir + stem + '_' + Date.now() + ext;
    usedMap[fallback.toLowerCase()] = true;
    return fallback;
  }

  function isMacOsMetadataPathEs5(entryPath) {
    var normalized = String(entryPath || '').replace(/\\/g, '/');
    if (normalized === '__MACOSX' || normalized.indexOf('__MACOSX/') === 0) return true;
    var base = normalized.split('/').pop() || '';
    return base === '.DS_Store' || base.indexOf('._') === 0;
  }

  function inferMimeTypeFromFilenameEs5(filename, existingMime) {
    var raw = String(existingMime || '').trim().toLowerCase().split(';')[0].trim();
    if (raw === 'image/jpg') return 'image/jpeg';
    if (raw === 'application/x-zip-compressed') return 'application/zip';
    if (raw && raw !== 'application/octet-stream') return raw;
    var ext = String(filename || '').split('.').pop().toLowerCase();
    var map = {
      apk: 'application/vnd.android.package-archive',
      zip: 'application/zip',
      jpg: 'image/jpeg',
      jpeg: 'image/jpeg',
      png: 'image/png',
      webp: 'image/webp',
      gif: 'image/gif',
      bmp: 'image/bmp',
      svg: 'image/svg+xml',
      mp3: 'audio/mpeg',
      wav: 'audio/wav',
      ogg: 'audio/ogg',
      m4a: 'audio/mp4',
      aac: 'audio/aac',
      flac: 'audio/flac',
      mp4: 'video/mp4',
      webm: 'video/webm',
      mov: 'video/quicktime',
      pdf: 'application/pdf',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      txt: 'text/plain',
      csv: 'text/csv',
      json: 'application/json',
      js: 'text/javascript',
      ts: 'text/plain',
      html: 'text/html',
      htm: 'text/html',
      css: 'text/css',
      md: 'text/plain',
      xml: 'application/xml'
    };
    return map[ext] || 'application/octet-stream';
  }

  function isTextCodePreviewExtEs5(filename) {
    var ext = String(filename || '').split('.').pop().toLowerCase();
    return ['txt', 'md', 'csv', 'json', 'js', 'ts', 'css', 'html', 'htm', 'xml', 'log', 'ini', 'yaml', 'yml'].indexOf(ext) !== -1;
  }

  function getZipExtBadgeMeta(filename) {
    var cleanName = String(filename || '');
    var lastDot = cleanName.lastIndexOf('.');
    var ext = lastDot > 0 ? cleanName.slice(lastDot + 1).toLowerCase() : '';
    var label = ext ? ext.slice(0, 5).toUpperCase() : 'FILE';
    var toneClass = 'tone-other';
    if (ext === 'apk' || ext === 'xapk') toneClass = 'tone-apk';
    else if (['jpg', 'jpeg', 'png', 'webp', 'gif', 'bmp', 'svg', 'heic'].indexOf(ext) !== -1) toneClass = 'tone-img';
    else if (['mp3', 'wav', 'ogg', 'm4a', 'aac', 'flac'].indexOf(ext) !== -1) toneClass = 'tone-audio';
    else if (['mp4', 'webm', 'mkv', 'mov', 'avi'].indexOf(ext) !== -1) toneClass = 'tone-video';
    else if (ext === 'pdf') toneClass = 'tone-pdf';
    else if (['doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'csv'].indexOf(ext) !== -1) toneClass = 'tone-doc';
    else if (['js', 'ts', 'html', 'htm', 'css', 'json', 'xml', 'py', 'java'].indexOf(ext) !== -1) toneClass = 'tone-code';
    else if (['zip', 'rar', '7z', 'tar', 'gz'].indexOf(ext) !== -1) toneClass = 'tone-zip';
    return { label: label, toneClass: toneClass };
  }

  async function createZipArchiveFromFiles(files, opts) {
    if (!window.JSZip) throw new Error('Library JSZip belum dimuat.');
    if (!files || !files.length) throw new Error('Pilih minimal 1 file untuk dijadikan ZIP.');

    var outputNameRaw = (opts && opts.outputName) ? opts.outputName.trim() : '';
    var defaultName = files.length === 1
      ? files[0].name.replace(/\.[^.]+$/, '') + '_studio'
      : 'Arsip_AliDev_Studio';
    var zipFilename = sanitizeFolderNameEs5(outputNameRaw || defaultName, 'Arsip_Studio') + '.zip';

    var innerFolderRaw = (opts && opts.innerFolder) ? opts.innerFolder.trim() : '';
    var innerFolder = innerFolderRaw ? sanitizeFolderNameEs5(innerFolderRaw, '') : '';
    var mode = (opts && opts.compressionMode) || 'balanced';

    var zip = new window.JSZip();
    var usedPaths = Object.create(null);
    var manifestEntries = [];
    var totalInputBytes = 0;

    for (var i = 0; i < files.length; i += 1) {
      var file = files[i];
      updateProgress(8 + (i / files.length) * 62, 'Menambahkan ' + file.name + ' (' + (i + 1) + '/' + files.length + ')');
      var safeFile = sanitizeArchiveSegmentEs5(file.name, 'file_' + (i + 1));
      var targetPath = innerFolder ? (innerFolder + '/' + safeFile) : safeFile;
      var uniquePath = deduplicateArchivePathEs5(targetPath, usedPaths);
      var buffer = await readFileAsArrayBuffer(file);
      totalInputBytes += file.size || 0;
      zip.file(uniquePath, buffer);
      manifestEntries.push({ path: uniquePath, size: file.size || 0 });
    }

    var jszipOptions = {
      type: 'blob',
      mimeType: 'application/zip',
      compression: mode === 'fast' ? 'STORE' : 'DEFLATE'
    };
    if (mode !== 'fast') {
      jszipOptions.compressionOptions = { level: mode === 'max' ? 9 : 5 };
    }

    updateProgress(78, 'Mengemas arsip ZIP…');
    var zipBlob = await zip.generateAsync(jszipOptions, function (metadata) {
      if (metadata && typeof metadata.percent === 'number') {
        updateProgress(78 + (metadata.percent / 100) * 20, 'Mengemas arsip ZIP (' + Math.round(metadata.percent) + '%)…');
      }
    });

    var compressionLabel = mode === 'fast'
      ? 'Tanpa kompresi (kualitas asli)'
      : (mode === 'max' ? 'Kompresi maksimal' : 'Kompresi standar');
    var savedPct = totalInputBytes > 0 ? Math.max(0, Math.round((1 - zipBlob.size / totalInputBytes) * 100)) : 0;

    return {
      blob: new Blob([zipBlob], { type: 'application/zip' }),
      filename: zipFilename,
      sourceName: files.length + ' file' + (innerFolder ? (' · folder ' + innerFolder + '/') : ''),
      note: compressionLabel + (savedPct > 0 ? (' · hemat ' + savedPct + '%') : ''),
      zipManifest: {
        entries: manifestEntries,
        innerFolder: innerFolder,
        compressionLabel: compressionLabel + (savedPct > 0 ? (' · hemat ' + savedPct + '%') : '')
      }
    };
  }

  function clearZipExtractState() {
    state.zipExtract.parseToken += 1;
    state.zipExtract.archiveName = '';
    state.zipExtract.zipInstance = null;
    state.zipExtract.entries = [];
    state.zipExtract.currentDir = '';
    state.zipExtract.hideMacOs = true;
    state.zipExtract.folderName = '';
    state.zipExtract.keepSubfolders = true;
    state.zipExtract.skippedUnsafe = 0;
    state.zipExtract.totalUncompressed = 0;
    if (state.selectedTool === 'extract-zip') {
      if (el['run-label']) el['run-label'].textContent = tools['extract-zip'].runLabel;
      renderZipExplorer();
    }
  }

  async function loadZipArchivePreview() {
    if (state.selectedTool !== 'extract-zip' || !state.files[0]) return;
    var file = state.files[0];
    var token = ++state.zipExtract.parseToken;
    var root = document.getElementById('zip-explorer-root');
    if (root) {
      root.replaceChildren();
      var loadingP = document.createElement('p');
      loadingP.className = 'sign-hint';
      loadingP.textContent = 'Membaca isi arsip ZIP…';
      root.append(loadingP);
    }

    try {
      await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', 'JSZip');
      if (!window.JSZip) throw new Error('Library JSZip belum dimuat.');
      var buffer = await readFileAsArrayBuffer(file);
      var zip = await window.JSZip.loadAsync(buffer);
      if (token !== state.zipExtract.parseToken || state.selectedTool !== 'extract-zip') return;

      var parsedEntries = [];
      var skippedUnsafe = 0;
      var totalUncompressed = 0;
      var keys = Object.keys(zip.files || {});

      for (var i = 0; i < keys.length; i += 1) {
        var key = keys[i];
        var entry = zip.files[key];
        if (!entry || entry.dir) continue;

        var checked = sanitizeArchiveEntryPathEs5(entry.name);
        if (!checked.valid) {
          skippedUnsafe += 1;
          continue;
        }

        var uncompSize = 0;
        if (entry._data && typeof entry._data.uncompressedSize === 'number') {
          uncompSize = Math.max(0, entry._data.uncompressedSize);
        }
        totalUncompressed += uncompSize;
        if (parsedEntries.length >= MAX_ZIP_ENTRIES_CLIENT) {
          throw new Error('Arsip ZIP melebihi batas aman ' + MAX_ZIP_ENTRIES_CLIENT + ' file.');
        }
        if (totalUncompressed > MAX_ZIP_UNCOMPRESSED_CLIENT) {
          throw new Error('Total isi ZIP setelah diekstrak melebihi batas aman 250 MB di browser.');
        }

        var cleanPath = checked.path;
        var slashIdx = cleanPath.lastIndexOf('/');
        var dirPath = slashIdx >= 0 ? cleanPath.slice(0, slashIdx) : '';
        var baseFilename = slashIdx >= 0 ? cleanPath.slice(slashIdx + 1) : cleanPath;
        var isMacNoise = isMacOsMetadataPathEs5(cleanPath);

        parsedEntries.push({
          rawKey: key,
          cleanPath: cleanPath,
          dirPath: dirPath,
          filename: baseFilename,
          size: uncompSize,
          isMacNoise: isMacNoise,
          selected: !isMacNoise
        });
      }

      if (!parsedEntries.length) {
        throw new Error('Arsip ZIP ini kosong atau tidak memiliki file yang dapat diekstrak.');
      }

      state.zipExtract.archiveName = file.name;
      state.zipExtract.zipInstance = zip;
      state.zipExtract.entries = parsedEntries;
      state.zipExtract.currentDir = '';
      state.zipExtract.hideMacOs = true;
      state.zipExtract.skippedUnsafe = skippedUnsafe;
      state.zipExtract.totalUncompressed = totalUncompressed;

      renderZipExplorer();
      setStatus('Terdeteksi ' + parsedEntries.length + ' file di dalam ZIP. Unduh per file atau klik Unduh Semua File.');
    } catch (err) {
      if (token !== state.zipExtract.parseToken) return;
      clearZipExtractState();
      setStatus('Gagal membaca file ZIP: ' + getErrorMessage(err), true);
    }
  }

  function getVisibleZipExtractEntries() {
    return state.zipExtract.entries.filter(function (entry) {
      return !(state.zipExtract.hideMacOs && entry.isMacNoise);
    });
  }

  function renderZipExplorer() {
    var root = document.getElementById('zip-explorer-root');
    if (!root) return;
    root.replaceChildren();

    var ze = state.zipExtract;
    if (!ze.zipInstance || !ze.entries.length) {
      var emptyNote = document.createElement('div');
      emptyNote.className = 'option-group note-options';
      emptyNote.innerHTML = '<span>📂</span><p>Pilih file <strong>.zip</strong> di atas untuk langsung melihat semua file di dalamnya dan mengunduhnya satu per satu atau sekaligus.</p>';
      root.append(emptyNote);
      if (el['run-conversion']) el['run-conversion'].disabled = true;
      if (el['run-label']) el['run-label'].textContent = tools['extract-zip'].runLabel;
      return;
    }

    var visibleEntries = getVisibleZipExtractEntries();
    var selectedCount = visibleEntries.filter(function (e) { return e.selected; }).length;
    if (el['run-conversion']) el['run-conversion'].disabled = state.processing || selectedCount === 0;
    if (el['run-label']) {
      el['run-label'].textContent = (selectedCount > 0 && selectedCount < visibleEntries.length)
        ? ('Unduh File Terpilih (' + selectedCount + ')')
        : 'Unduh Semua File';
    }

    var head = document.createElement('div');
    head.className = 'zip-explorer-head';
    var headTitleWrap = document.createElement('div');
    var headEyebrow = document.createElement('p');
    headEyebrow.className = 'eyebrow';
    headEyebrow.textContent = 'ISI FILE ZIP';
    var headTitle = document.createElement('h3');
    headTitle.textContent = ze.archiveName + ' · ' + visibleEntries.length + ' file terdeteksi';
    headTitleWrap.append(headEyebrow, headTitle);

    var headStats = document.createElement('span');
    headStats.className = 'sign-local-badge';
    headStats.textContent = selectedCount + ' dipilih' + (ze.totalUncompressed > 0 ? (' · ' + formatBytes(ze.totalUncompressed)) : '');
    head.append(headTitleWrap, headStats);
    root.append(head);

    if (ze.skippedUnsafe > 0) {
      var warnBox = document.createElement('div');
      warnBox.className = 'option-group note-options';
      warnBox.innerHTML = '<span>⚠</span><p>' + ze.skippedUnsafe + ' entri ber-path tidak aman diabaikan otomatis demi keamanan.</p>';
      root.append(warnBox);
    }

    var toolbar = document.createElement('div');
    toolbar.className = 'zip-explorer-toolbar';

    var hideMacLabel = document.createElement('label');
    hideMacLabel.className = 'sign-checkbox';
    var hideMacCheck = document.createElement('input');
    hideMacCheck.type = 'checkbox';
    hideMacCheck.checked = ze.hideMacOs;
    hideMacCheck.addEventListener('change', function () {
      ze.hideMacOs = this.checked;
      renderZipExplorer();
    });
    hideMacLabel.append(hideMacCheck, document.createTextNode('Sembunyikan file sistem (__MACOSX)'));

    var toolbarActions = document.createElement('div');
    toolbarActions.className = 'zip-toolbar-actions';
    var btnSelectAll = document.createElement('button');
    btnSelectAll.type = 'button';
    btnSelectAll.className = 'history-action';
    btnSelectAll.textContent = 'Pilih Semua';
    btnSelectAll.addEventListener('click', function () {
      visibleEntries.forEach(function (e) { e.selected = true; });
      renderZipExplorer();
    });

    var btnClearSel = document.createElement('button');
    btnClearSel.type = 'button';
    btnClearSel.className = 'history-action';
    btnClearSel.textContent = 'Batal Pilih';
    btnClearSel.addEventListener('click', function () {
      visibleEntries.forEach(function (e) { e.selected = false; });
      renderZipExplorer();
    });
    toolbarActions.append(btnSelectAll, btnClearSel);
    toolbar.append(hideMacLabel, toolbarActions);
    root.append(toolbar);

    var gridBox = document.createElement('div');
    gridBox.className = 'zip-extract-grid';

    visibleEntries.forEach(function (entry) {
      var card = document.createElement('div');
      card.className = 'zip-extract-card' + (entry.selected ? ' is-selected' : '');

      var top = document.createElement('div');
      top.className = 'zip-extract-card-top';

      var check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'zip-entry-check';
      check.checked = entry.selected;
      check.setAttribute('aria-label', 'Pilih ' + entry.filename);
      check.addEventListener('change', function () {
        entry.selected = this.checked;
        renderZipExplorer();
      });

      var titleWrap = document.createElement('div');
      titleWrap.className = 'zip-extract-card-title';
      var title = document.createElement('strong');
      title.textContent = entry.filename;
      title.title = entry.cleanPath;
      titleWrap.append(title);
      if (entry.dirPath) {
        var subLoc = document.createElement('span');
        subLoc.textContent = entry.cleanPath;
        subLoc.title = entry.cleanPath;
        titleWrap.append(subLoc);
      }
      top.append(check, titleWrap);

      var center = document.createElement('div');
      center.className = 'zip-extract-card-center';
      var bMeta = getZipExtBadgeMeta(entry.filename);
      var badge = document.createElement('span');
      badge.className = 'zip-ext-badge ' + bMeta.toneClass;
      badge.textContent = bMeta.label;
      center.append(badge);

      var foot = document.createElement('div');
      foot.className = 'zip-extract-card-foot';
      var sizeSpan = document.createElement('span');
      sizeSpan.className = 'zip-extract-card-size';
      sizeSpan.textContent = entry.size > 0 ? formatBytes(entry.size) : 'File ZIP';

      var quickBtn = document.createElement('button');
      quickBtn.type = 'button';
      quickBtn.className = 'zip-card-dl';
      quickBtn.setAttribute('aria-label', 'Unduh ' + entry.filename);
      quickBtn.title = 'Unduh ' + entry.filename;
      quickBtn.innerHTML = '<svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>';
      quickBtn.addEventListener('click', async function () {
        try {
          quickBtn.disabled = true;
          var zipEntry = ze.zipInstance.file(entry.rawKey);
          if (!zipEntry) throw new Error('File tidak ditemukan di ZIP.');
          var rawBlob = await zipEntry.async('blob');
          if (rawBlob.size > MAX_ZIP_UNCOMPRESSED_CLIENT) {
            throw new Error('Ukuran file hasil ekstrak melebihi batas aman 250 MB di browser.');
          }
          var inferredType = inferMimeTypeFromFilenameEs5(entry.filename, rawBlob.type);
          var typedBlob = new Blob([rawBlob], { type: inferredType });
          downloadBlob(typedBlob, entry.filename);
          showToast(entry.filename + ' berhasil diunduh.', 'success');
        } catch (err) {
          showToast('Gagal mengunduh file dari ZIP: ' + getErrorMessage(err), 'error');
        } finally {
          quickBtn.disabled = false;
        }
      });

      foot.append(sizeSpan, quickBtn);
      card.append(top, center, foot);
      gridBox.append(card);
    });

    if (!visibleEntries.length) {
      var emptyDir = document.createElement('div');
      emptyDir.className = 'empty-history';
      emptyDir.textContent = 'Tidak ada file yang ditampilkan.';
      gridBox.append(emptyDir);
    }

    root.append(gridBox);
  }

  async function extractSelectedEntriesFromZip() {
    var ze = state.zipExtract;
    if (!ze.zipInstance || !ze.entries.length) {
      throw new Error('Pilih file ZIP yang valid terlebih dahulu.');
    }

    var selectedEntries = getVisibleZipExtractEntries().filter(function (e) { return e.selected; });
    if (!selectedEntries.length) {
      throw new Error('Pilih minimal satu file untuk diunduh.');
    }

    var usedFilenames = Object.create(null);
    var results = [];
    var extractedTotalBytes = 0;

    for (var i = 0; i < selectedEntries.length; i += 1) {
      var item = selectedEntries[i];
      updateProgress(8 + (i / selectedEntries.length) * 86, 'Menyiapkan ' + item.filename + ' (' + (i + 1) + '/' + selectedEntries.length + ')');
      var zipEntry = ze.zipInstance.file(item.rawKey);
      if (!zipEntry) continue;

      var rawBlob = await zipEntry.async('blob');
      extractedTotalBytes += rawBlob.size || 0;
      if (extractedTotalBytes > MAX_ZIP_UNCOMPRESSED_CLIENT) {
        throw new Error('Total ukuran file hasil ekstrak melebihi batas aman 250 MB di browser.');
      }

      var inferredMime = inferMimeTypeFromFilenameEs5(item.filename, rawBlob.type);
      var typedBlob = new Blob([rawBlob], { type: inferredMime });
      var outFilename = deduplicateArchivePathEs5(item.filename, usedFilenames);

      results.push({
        blob: typedBlob,
        filename: outFilename,
        sourceName: ze.archiveName,
        note: item.dirPath ? ('Lokasi asli: ' + item.cleanPath) : '',
        extractMeta: {
          cleanPath: item.cleanPath
        }
      });
    }

    if (!results.length) {
      throw new Error('Tidak ada file yang berhasil diambil dari arsip ZIP.');
    }
    state.resultZipFolderFilter = '';
    return results;
  }

  /* ==========================================================================
     Pisah & Atur Halaman PDF (Organize + Split PDF) — 100% Lokal di Browser
     ========================================================================== */
  var ORGANIZE_MAX_AUTO_THUMBS = 80;
  var organizeZoomBound = false;

  function orgNormalizeRotation(angle) {
    var num = Number.isFinite(Number(angle)) ? Math.round(Number(angle)) : 0;
    var mod = ((num % 360) + 360) % 360;
    return (Math.round(mod / 90) * 90) % 360;
  }

  function orgIndexToLabel(index) {
    var n = Math.max(0, Math.floor(Number(index) || 0));
    var label = '';
    do {
      label = String.fromCharCode(65 + (n % 26)) + label;
      n = Math.floor(n / 26) - 1;
    } while (n >= 0);
    return label;
  }

  function orgEffectiveSize(width, height, angle) {
    var rot = orgNormalizeRotation(angle);
    return (rot === 90 || rot === 270) ? { width: height, height: width } : { width: width, height: height };
  }

  function orgParsePageRanges(rawInput, maxPage) {
    var max = Math.floor(Number(maxPage) || 0);
    if (max <= 0) return { pages: [], error: 'Belum ada halaman PDF untuk diproses.' };
    var cleaned = String(rawInput || '').trim();
    if (!cleaned) return { pages: [], error: 'Masukkan nomor atau rentang halaman, misalnya: 1, 3-5, 8.' };
    var tokens = cleaned.split(/[,;]+/).map(function (t) { return t.trim(); }).filter(Boolean);
    if (!tokens.length) return { pages: [], error: 'Format rentang halaman tidak valid.' };

    var pages = [];
    var seen = Object.create(null);
    for (var i = 0; i < tokens.length; i += 1) {
      var token = tokens[i];
      var rangeMatch = token.match(/^(\d+)\s*-\s*(\d+)$/);
      var singleMatch = token.match(/^(\d+)$/);
      if (rangeMatch) {
        var start = Number(rangeMatch[1]);
        var end = Number(rangeMatch[2]);
        if (start < 1 || end < 1) return { pages: [], error: 'Nomor halaman harus mulai dari 1 (ditemukan "' + token + '").' };
        if (start > max || end > max) return { pages: [], error: 'Rentang "' + token + '" melebihi jumlah halaman saat ini (' + max + ').' };
        if (start > end) return { pages: [], error: 'Rentang terbalik "' + token + '". Gunakan urutan kecil ke besar, misalnya ' + end + '-' + start + '.' };
        for (var p = start; p <= end; p += 1) {
          if (!seen[p]) { seen[p] = true; pages.push(p); }
        }
      } else if (singleMatch) {
        var page = Number(singleMatch[1]);
        if (page < 1 || page > max) return { pages: [], error: 'Halaman ' + page + ' tidak tersedia (total ' + max + ' halaman).' };
        if (!seen[page]) { seen[page] = true; pages.push(page); }
      } else {
        return { pages: [], error: 'Format "' + token + '" tidak dikenali. Contoh: 1, 3-5, 8.' };
      }
    }
    if (!pages.length) return { pages: [], error: 'Tidak ada halaman yang cocok dengan rentang tersebut.' };
    return { pages: pages, error: '' };
  }

  function orgParseSplitGroups(rawInput, maxPage) {
    var max = Math.floor(Number(maxPage) || 0);
    if (max <= 0) return { groups: [], error: 'Belum ada halaman PDF untuk dipisah.' };
    var cleaned = String(rawInput || '').trim();
    if (!cleaned) return { groups: [], error: 'Masukkan kelompok rentang pisah, misalnya: 1-2, 3-5, 6.' };
    var parts = cleaned.split(/[,;]+/).map(function (p) { return p.trim(); }).filter(Boolean);
    var groups = [];
    for (var i = 0; i < parts.length; i += 1) {
      var parsed = orgParsePageRanges(parts[i], max);
      if (parsed.error) return { groups: [], error: parsed.error };
      groups.push(parsed.pages);
    }
    return { groups: groups, error: '' };
  }

  function orgBuildChunkGroups(totalPages, chunkSize) {
    var total = Math.max(0, Math.floor(Number(totalPages) || 0));
    var size = Math.max(1, Math.floor(Number(chunkSize) || 1));
    var groups = [];
    for (var start = 1; start <= total; start += size) {
      var end = Math.min(total, start + size - 1);
      var group = [];
      for (var p = start; p <= end; p += 1) group.push(p);
      groups.push(group);
    }
    return groups;
  }

  function orgFormatPositionsRange(positions) {
    var unique = Object.create(null);
    var sorted = [];
    positions.forEach(function (n) {
      var v = Math.floor(Number(n));
      if (v >= 1 && !unique[v]) { unique[v] = true; sorted.push(v); }
    });
    sorted.sort(function (a, b) { return a - b; });
    if (!sorted.length) return '';
    var parts = [];
    var start = sorted[0];
    var end = sorted[0];
    for (var i = 1; i < sorted.length; i += 1) {
      if (sorted[i] === end + 1) {
        end = sorted[i];
      } else {
        parts.push(start === end ? String(start) : (start + '-' + end));
        start = sorted[i];
        end = sorted[i];
      }
    }
    parts.push(start === end ? String(start) : (start + '-' + end));
    return parts.join(', ');
  }

  function orgGetFileKey(file) {
    return [file.name || '', file.size || 0, file.lastModified || 0].join('|');
  }

  function orgGetBaseName(filename) {
    var name = String(filename || 'dokumen').trim();
    var dot = name.lastIndexOf('.');
    if (dot > 0) name = name.slice(0, dot);
    return name || 'dokumen';
  }

  function orgSanitizeOutputBase(rawName, fallback) {
    var cleaned = String(rawName || '')
      .replace(/\.pdf$/i, '')
      .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^[.\-\s]+|[.\-\s]+$/g, '');
    if (!cleaned) return fallback || 'dokumen-atur';
    return cleaned.slice(0, 80);
  }

  function orgGetSourceById(sourceId) {
    var sources = state.organizePdf.sources;
    for (var i = 0; i < sources.length; i += 1) {
      if (sources[i].id === sourceId) return sources[i];
    }
    return null;
  }

  function orgGetSelectedItemIds() {
    var org = state.organizePdf;
    return org.items.filter(function (item) { return Boolean(org.selectedIds[item.id]); }).map(function (item) { return item.id; });
  }

  function orgPushUndo() {
    var org = state.organizePdf;
    var snapshot = {
      items: org.items.map(function (item) {
        return {
          id: item.id,
          sourceId: item.sourceId,
          pageNumber: item.pageNumber,
          isBlank: item.isBlank,
          rotationDelta: item.rotationDelta,
          originalOrder: item.originalOrder,
          blankWidth: item.blankWidth,
          blankHeight: item.blankHeight
        };
      }),
      selectedIds: Object.assign({}, org.selectedIds)
    };
    org.undoStack.push(snapshot);
    if (org.undoStack.length > 30) org.undoStack.shift();
  }

  function orgUndo() {
    var org = state.organizePdf;
    if (!org.undoStack.length) return;
    var prev = org.undoStack.pop();
    var validSources = Object.create(null);
    org.sources.forEach(function (src) { validSources[src.id] = true; });
    org.items = prev.items.filter(function (item) {
      return item.isBlank || Boolean(validSources[item.sourceId]);
    });
    org.selectedIds = {};
    org.items.forEach(function (item) {
      if (prev.selectedIds[item.id]) org.selectedIds[item.id] = true;
    });
    renderOrganizePdfPanel();
    orgUpdateRunButtonLabel();
    showToast('Perubahan terakhir dibatalkan.', 'info');
  }

  function clearOrganizePdfState() {
    var org = state.organizePdf;
    org.renderToken += 1;
    org.zoomRenderToken += 1;
    org.sources.forEach(function (src) {
      if (src.pdfDoc && typeof src.pdfDoc.destroy === 'function') {
        try { src.pdfDoc.destroy(); } catch (e) {}
      }
      src.thumbs = {};
    });
    org.sources = [];
    org.items = [];
    org.selectedIds = {};
    org.undoStack = [];
    org.zoomItemId = '';
    org.dragIndex = -1;
    org.loading = false;
    org.errorMessage = '';
    org.outputName = '';
    org.extractRange = '';
    org.splitRanges = '';
    var zoomDialog = document.getElementById('organize-pdf-zoom-dialog');
    if (zoomDialog && zoomDialog.open && typeof zoomDialog.close === 'function') {
      try { zoomDialog.close(); } catch (e) {}
    }
    if (state.selectedTool === 'organize-pdf') {
      renderOrganizePdfPanel();
      orgUpdateRunButtonLabel();
    }
  }

  function removeOrganizePdfSourceByFile(file) {
    if (!file) return;
    var key = orgGetFileKey(file);
    var org = state.organizePdf;
    var removedIds = Object.create(null);
    org.sources = org.sources.filter(function (src) {
      if (src.fileKey === key) {
        removedIds[src.id] = true;
        if (src.pdfDoc && typeof src.pdfDoc.destroy === 'function') {
          try { src.pdfDoc.destroy(); } catch (e) {}
        }
        return false;
      }
      return true;
    });
    if (Object.keys(removedIds).length) {
      org.items = org.items.filter(function (item) {
        if (removedIds[item.sourceId]) {
          delete org.selectedIds[item.id];
          return false;
        }
        return true;
      });
      // Hapus riwayat undo yang masih merujuk ke file yang sudah dihapus
      org.undoStack = [];
    }
    org.sources.forEach(function (src, idx) {
      src.order = idx;
      src.label = orgIndexToLabel(idx);
      src.colorIndex = idx % 6;
    });
    renderOrganizePdfPanel();
    orgUpdateRunButtonLabel();
  }

  function orgCreateIcon(name, size) {
    var ns = 'http://www.w3.org/2000/svg';
    var s = size || 15;
    var svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', String(s));
    svg.setAttribute('height', String(s));
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    svg.setAttribute('aria-hidden', 'true');
    var paths = {
      plus: [['path', { d: 'M12 5v14' }], ['path', { d: 'M5 12h14' }]],
      filePlus: [['path', { d: 'M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z' }], ['path', { d: 'M14 2v6h6' }], ['path', { d: 'M12 18v-6' }], ['path', { d: 'M9 15h6' }]],
      undo: [['path', { d: 'M3 7v6h6' }], ['path', { d: 'M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13' }]],
      zoom: [['circle', { cx: '11', cy: '11', r: '8' }], ['path', { d: 'm21 21-4.3-4.3' }], ['path', { d: 'M11 8v6' }], ['path', { d: 'M8 11h6' }]],
      rotate: [['path', { d: 'M21 12a9 9 0 1 1-3-6.7L21 8' }], ['path', { d: 'M21 3v5h-5' }]],
      copy: [['rect', { x: '9', y: '9', width: '13', height: '13', rx: '2' }], ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }]],
      trash: [['path', { d: 'M3 6h18' }], ['path', { d: 'M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6' }], ['path', { d: 'M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2' }]],
      x: [['path', { d: 'M18 6 6 18' }], ['path', { d: 'm6 6 12 12' }]],
      left: [['path', { d: 'm15 18-6-6 6-6' }]],
      right: [['path', { d: 'm9 18 6-6-6-6' }]]
    };
    (paths[name] || []).forEach(function (entry) {
      var node = document.createElementNS(ns, entry[0]);
      Object.keys(entry[1]).forEach(function (k) { node.setAttribute(k, entry[1][k]); });
      svg.appendChild(node);
    });
    return svg;
  }

  function orgUpdateRunButtonLabel() {
    if (state.selectedTool !== 'organize-pdf' || !el['run-label']) return;
    var org = state.organizePdf;
    if (org.outputMode === 'extract') {
      el['run-label'].textContent = 'Ambil Halaman PDF';
    } else if (org.outputMode === 'split') {
      var willZip = Boolean(org.zipOutput && org.items.length > 1);
      if (org.splitSubMode === 'chunk' && org.items.length <= (org.splitChunkSize || 1)) willZip = false;
      el['run-label'].textContent = willZip ? 'Pisah & Unduh ZIP' : 'Pisah PDF';
    } else {
      el['run-label'].textContent = 'Simpan PDF';
    }
  }

  async function syncOrganizePdfFiles() {
    if (state.selectedTool !== 'organize-pdf') return;
    var org = state.organizePdf;
    var activeKeys = Object.create(null);
    state.files.forEach(function (f) { activeKeys[orgGetFileKey(f)] = f; });

    // Buang sumber yang sudah tidak ada di state.files
    var keptSources = [];
    var droppedIds = Object.create(null);
    org.sources.forEach(function (src) {
      if (activeKeys[src.fileKey]) {
        keptSources.push(src);
      } else {
        droppedIds[src.id] = true;
        if (src.pdfDoc && typeof src.pdfDoc.destroy === 'function') {
          try { src.pdfDoc.destroy(); } catch (e) {}
        }
      }
    });
    org.sources = keptSources;
    if (Object.keys(droppedIds).length) {
      org.items = org.items.filter(function (item) { return !droppedIds[item.sourceId]; });
    }

    var existingKeys = Object.create(null);
    org.sources.forEach(function (src) { existingKeys[src.fileKey] = true; });
    var toLoad = state.files.filter(function (f) { return !existingKeys[orgGetFileKey(f)]; });

    if (!toLoad.length) {
      org.sources.forEach(function (src, idx) {
        src.order = idx;
        src.label = orgIndexToLabel(idx);
        src.colorIndex = idx % 6;
      });
      renderOrganizePdfPanel();
      orgUpdateRunButtonLabel();
      return;
    }

    var myToken = ++org.renderToken;
    org.loading = true;
    org.errorMessage = '';
    renderOrganizePdfPanel();

    try {
      await loadLibrary('https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js', 'pdfjsLib');
      configurePdfWorker();
    } catch (libErr) {
      if (myToken !== org.renderToken) return;
      org.loading = false;
      org.errorMessage = 'Gagal memuat mesin pembaca PDF. Periksa koneksi internet Anda lalu coba lagi.';
      renderOrganizePdfPanel();
      return;
    }

    for (var i = 0; i < toLoad.length; i += 1) {
      if (myToken !== org.renderToken || state.selectedTool !== 'organize-pdf') return;
      var file = toLoad[i];
      try {
        var buffer = await readFileAsArrayBuffer(file);
        var bytes = new Uint8Array(buffer);
        var loadingTask = window.pdfjsLib.getDocument({ data: bytes.slice() });
        var pdfDoc = await loadingTask.promise;
        if (myToken !== org.renderToken || state.selectedTool !== 'organize-pdf') {
          if (pdfDoc && typeof pdfDoc.destroy === 'function') pdfDoc.destroy();
          return;
        }
        var srcIdx = org.sources.length;
        var srcId = 'src-' + (++org.nextSourceSeq);
        var srcObj = {
          id: srcId,
          fileKey: orgGetFileKey(file),
          file: file,
          name: file.name,
          pageCount: pdfDoc.numPages,
          pdfDoc: pdfDoc,
          bytes: bytes,
          thumbs: {},
          order: srcIdx,
          label: orgIndexToLabel(srcIdx),
          colorIndex: srcIdx % 6
        };
        org.sources.push(srcObj);
        for (var p = 1; p <= pdfDoc.numPages; p += 1) {
          org.items.push({
            id: 'pg-' + (++org.nextItemSeq),
            sourceId: srcId,
            pageNumber: p,
            isBlank: false,
            rotationDelta: 0,
            originalOrder: org.originalSeq++,
            blankWidth: 595.28,
            blankHeight: 841.89
          });
        }
      } catch (err) {
        var msg = String(err && (err.name || err.message) || '');
        if (/Password/i.test(msg)) {
          org.errorMessage = file.name + ' dikunci kata sandi. Buka kuncinya terlebih dahulu sebelum mengatur halaman.';
        } else {
          org.errorMessage = 'File ' + file.name + ' tidak bisa dibaca atau rusak.';
        }
        showToast(org.errorMessage, 'error');
      }
    }

    if (!org.outputName && org.sources.length) {
      org.outputName = orgGetBaseName(org.sources[0].name) + '-atur';
    }
    org.loading = false;
    renderOrganizePdfPanel();
    orgUpdateRunButtonLabel();
    renderOrganizeThumbnailsAsync(myToken);
  }

  async function renderOrganizeThumbnailsAsync(token) {
    var org = state.organizePdf;
    var renderedCount = 0;
    var limitReached = false;
    for (var s = 0; s < org.sources.length; s += 1) {
      var src = org.sources[s];
      if (!src.pdfDoc) continue;
      for (var p = 1; p <= src.pageCount; p += 1) {
        if (token !== org.renderToken || state.selectedTool !== 'organize-pdf') return;
        if (src.thumbs[p]) continue;
        if (limitReached || renderedCount >= ORGANIZE_MAX_AUTO_THUMBS) {
          limitReached = true;
          src.thumbs[p] = { skipped: true };
          document.querySelectorAll('.organize-thumb-box[data-src-id="' + src.id + '"][data-page-num="' + p + '"]').forEach(function (box) {
            box.replaceChildren();
            var ph = document.createElement('div');
            ph.className = 'organize-thumb-placeholder';
            ph.textContent = 'Hal. ' + p + ' (klik untuk lihat)';
            box.appendChild(ph);
          });
          continue;
        }
        renderedCount += 1;
        try {
          var page = await src.pdfDoc.getPage(p);
          if (token !== org.renderToken || state.selectedTool !== 'organize-pdf') return;
          var baseVp = page.getViewport({ scale: 1 });
          var maxDim = 210;
          var scale = Math.min(0.65, maxDim / Math.max(baseVp.width || 1, baseVp.height || 1));
          var vp = page.getViewport({ scale: Math.max(0.18, scale) });
          var canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(vp.width));
          canvas.height = Math.max(1, Math.round(vp.height));
          var ctx = canvas.getContext('2d');
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport: vp }).promise;
          var dataUrl = canvas.toDataURL('image/jpeg', 0.72);
          src.thumbs[p] = {
            url: dataUrl,
            width: baseVp.width,
            height: baseVp.height
          };
          // Perbarui semua kartu DOM yang menampilkan halaman sumber ini tanpa merender ulang seluruh grid
          document.querySelectorAll('.organize-thumb-box[data-src-id="' + src.id + '"][data-page-num="' + p + '"]').forEach(function (box) {
            var rot = Number(box.getAttribute('data-rot-delta') || 0);
            box.replaceChildren();
            var img = document.createElement('img');
            img.src = dataUrl;
            img.alt = 'Halaman ' + p + ' dari ' + src.name;
            img.draggable = false;
            img.style.transform = rot ? ('rotate(' + rot + 'deg)' + ((rot === 90 || rot === 270) ? ' scale(0.72)' : '')) : '';
            box.appendChild(img);
          });
        } catch (err) {
          src.thumbs[p] = { error: true };
        }
      }
    }
  }

  function orgInsertBlankAfter(index) {
    var org = state.organizePdf;
    orgPushUndo();
    var refItem = org.items[index] || org.items[0] || null;
    var w = 595.28;
    var h = 841.89;
    if (refItem) {
      if (refItem.isBlank) {
        w = refItem.blankWidth || w;
        h = refItem.blankHeight || h;
      } else {
        var refSrc = orgGetSourceById(refItem.sourceId);
        var thumbMeta = refSrc && refSrc.thumbs[refItem.pageNumber];
        if (thumbMeta && thumbMeta.width && thumbMeta.height) {
          var eff = orgEffectiveSize(thumbMeta.width, thumbMeta.height, refItem.rotationDelta);
          w = eff.width;
          h = eff.height;
        }
      }
    }
    org.items.splice(index + 1, 0, {
      id: 'pg-' + (++org.nextItemSeq),
      sourceId: '',
      pageNumber: 0,
      isBlank: true,
      rotationDelta: 0,
      originalOrder: org.originalSeq++,
      blankWidth: w,
      blankHeight: h
    });
    renderOrganizePdfPanel();
  }

  function orgRotateItem(itemId, delta) {
    var org = state.organizePdf;
    var item = org.items.find(function (x) { return x.id === itemId; });
    if (!item) return;
    orgPushUndo();
    item.rotationDelta = orgNormalizeRotation(item.rotationDelta + delta);
    renderOrganizePdfPanel();
    if (org.zoomItemId === itemId) renderOrganizeZoomModal();
  }

  function orgDuplicateItem(itemId) {
    var org = state.organizePdf;
    var idx = org.items.findIndex(function (x) { return x.id === itemId; });
    if (idx === -1) return;
    orgPushUndo();
    var srcItem = org.items[idx];
    var copy = {
      id: 'pg-' + (++org.nextItemSeq),
      sourceId: srcItem.sourceId,
      pageNumber: srcItem.pageNumber,
      isBlank: srcItem.isBlank,
      rotationDelta: srcItem.rotationDelta,
      originalOrder: org.originalSeq++,
      blankWidth: srcItem.blankWidth,
      blankHeight: srcItem.blankHeight
    };
    org.items.splice(idx + 1, 0, copy);
    renderOrganizePdfPanel();
    if (org.zoomItemId) renderOrganizeZoomModal();
  }

  function orgDeleteItem(itemId) {
    var org = state.organizePdf;
    var idx = org.items.findIndex(function (x) { return x.id === itemId; });
    if (idx === -1) return;
    orgPushUndo();
    org.items.splice(idx, 1);
    delete org.selectedIds[itemId];
    if (org.zoomItemId === itemId) {
      if (org.items.length) {
        org.zoomItemId = org.items[Math.min(idx, org.items.length - 1)].id;
        renderOrganizeZoomModal();
      } else {
        org.zoomItemId = '';
        var zd = document.getElementById('organize-pdf-zoom-dialog');
        if (zd && zd.open && typeof zd.close === 'function') zd.close();
      }
    }
    renderOrganizePdfPanel();
  }

  function orgMoveItem(fromIdx, toIdx) {
    var org = state.organizePdf;
    if (fromIdx < 0 || toIdx < 0 || fromIdx >= org.items.length || toIdx >= org.items.length || fromIdx === toIdx) return;
    orgPushUndo();
    var moved = org.items.splice(fromIdx, 1)[0];
    org.items.splice(toIdx, 0, moved);
    renderOrganizePdfPanel();
  }

  function orgBindZoomModalEvents() {
    if (organizeZoomBound) return;
    organizeZoomBound = true;
    var prevBtn = document.getElementById('organize-zoom-prev');
    var nextBtn = document.getElementById('organize-zoom-next');
    var rotL = document.getElementById('organize-zoom-rotate-left');
    var rotR = document.getElementById('organize-zoom-rotate-right');
    var dupBtn = document.getElementById('organize-zoom-dup');
    var delBtn = document.getElementById('organize-zoom-delete');
    if (prevBtn) prevBtn.addEventListener('click', function () {
      var idx = state.organizePdf.items.findIndex(function (x) { return x.id === state.organizePdf.zoomItemId; });
      if (idx > 0) { state.organizePdf.zoomItemId = state.organizePdf.items[idx - 1].id; renderOrganizeZoomModal(); }
    });
    if (nextBtn) nextBtn.addEventListener('click', function () {
      var idx = state.organizePdf.items.findIndex(function (x) { return x.id === state.organizePdf.zoomItemId; });
      if (idx !== -1 && idx < state.organizePdf.items.length - 1) { state.organizePdf.zoomItemId = state.organizePdf.items[idx + 1].id; renderOrganizeZoomModal(); }
    });
    if (rotL) rotL.addEventListener('click', function () {
      if (state.organizePdf.zoomItemId) orgRotateItem(state.organizePdf.zoomItemId, -90);
    });
    if (rotR) rotR.addEventListener('click', function () {
      if (state.organizePdf.zoomItemId) orgRotateItem(state.organizePdf.zoomItemId, 90);
    });
    if (dupBtn) dupBtn.addEventListener('click', function () {
      if (state.organizePdf.zoomItemId) orgDuplicateItem(state.organizePdf.zoomItemId);
    });
    if (delBtn) delBtn.addEventListener('click', function () {
      if (state.organizePdf.zoomItemId) orgDeleteItem(state.organizePdf.zoomItemId);
    });
  }

  function openOrganizeZoomModal(itemId) {
    orgBindZoomModalEvents();
    var dialog = document.getElementById('organize-pdf-zoom-dialog');
    if (!dialog) return;
    state.organizePdf.zoomItemId = itemId;
    if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
    renderOrganizeZoomModal();
  }

  async function renderOrganizeZoomModal() {
    var org = state.organizePdf;
    var idx = org.items.findIndex(function (x) { return x.id === org.zoomItemId; });
    if (idx === -1) return;
    var item = org.items[idx];
    var src = item.isBlank ? null : orgGetSourceById(item.sourceId);

    var metaEl = document.getElementById('organize-zoom-meta');
    var titleEl = document.getElementById('organize-zoom-title');
    var canvas = document.getElementById('organize-zoom-canvas');
    var blankEl = document.getElementById('organize-zoom-blank');
    var loadingEl = document.getElementById('organize-zoom-loading');
    var prevBtn = document.getElementById('organize-zoom-prev');
    var nextBtn = document.getElementById('organize-zoom-next');

    if (prevBtn) prevBtn.disabled = idx <= 0;
    if (nextBtn) nextBtn.disabled = idx >= org.items.length - 1;
    if (metaEl) metaEl.textContent = 'Halaman ' + (idx + 1) + ' dari ' + org.items.length + (item.rotationDelta ? (' · Diputar ' + item.rotationDelta + '°') : '');
    if (titleEl) titleEl.textContent = item.isBlank ? 'Halaman Kosong' : ((src ? src.name : 'PDF') + ' — Hal. ' + item.pageNumber);

    if (item.isBlank || !src || !src.pdfDoc) {
      if (canvas) canvas.hidden = true;
      if (loadingEl) loadingEl.hidden = true;
      if (blankEl) blankEl.hidden = false;
      return;
    }

    if (blankEl) blankEl.hidden = true;
    if (canvas) canvas.hidden = true;
    if (loadingEl) loadingEl.hidden = false;

    var myZoomToken = ++org.zoomRenderToken;
    try {
      var page = await src.pdfDoc.getPage(item.pageNumber);
      if (myZoomToken !== org.zoomRenderToken) return;
      var baseRotation = Number(page.rotate || 0);
      var totalRotation = orgNormalizeRotation(baseRotation + item.rotationDelta);
      var rawVp = page.getViewport({ scale: 1, rotation: totalRotation });
      var scale = Math.min(1.6, 680 / Math.max(rawVp.width || 1, 1));
      var vp = page.getViewport({ scale: Math.max(0.5, scale), rotation: totalRotation });
      canvas.width = Math.max(1, Math.round(vp.width));
      canvas.height = Math.max(1, Math.round(vp.height));
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport: vp }).promise;
      if (myZoomToken !== org.zoomRenderToken) return;
      canvas.hidden = false;
      if (loadingEl) loadingEl.hidden = true;
    } catch (e) {
      if (myZoomToken !== org.zoomRenderToken) return;
      if (loadingEl) loadingEl.textContent = 'Gagal merender pratinjau halaman.';
    }
  }

  function renderOrganizePdfPanel() {
    var root = document.getElementById('organize-pdf-root');
    if (!root) return;
    var org = state.organizePdf;
    root.replaceChildren();

    if (!state.files.length && !org.items.length) {
      var empty = document.createElement('div');
      empty.className = 'organize-empty';
      empty.textContent = 'Pilih atau tarik file PDF di atas untuk melihat halaman, mengatur urutan, memutar, menghapus, menambah halaman kosong, atau memisah file.';
      root.appendChild(empty);
      return;
    }

    var layout = document.createElement('div');
    layout.className = 'organize-layout';

    /* ==== STAGE KIRI: Toolbar Ringkas + Grid Halaman ==== */
    var stage = document.createElement('div');
    stage.className = 'organize-stage';

    var toolbar = document.createElement('div');
    toolbar.className = 'organize-toolbar';

    var leftGroup = document.createElement('div');
    leftGroup.className = 'organize-toolbar-group is-left';

    var addPdfBtn = document.createElement('button');
    addPdfBtn.type = 'button';
    addPdfBtn.className = 'organize-btn is-primary';
    var addPdfLabel = document.createElement('span');
    addPdfLabel.textContent = 'Tambah PDF';
    addPdfBtn.append(orgCreateIcon('plus', 15), addPdfLabel);
    addPdfBtn.addEventListener('click', function () {
      if (el['file-picker']) el['file-picker'].click();
    });

    var addBlankBtn = document.createElement('button');
    addBlankBtn.type = 'button';
    addBlankBtn.className = 'organize-btn';
    addBlankBtn.title = 'Tambahkan halaman kosong di akhir dokumen';
    var addBlankLabel = document.createElement('span');
    addBlankLabel.textContent = 'Hal. kosong';
    addBlankBtn.append(orgCreateIcon('filePlus', 15), addBlankLabel);
    addBlankBtn.addEventListener('click', function () {
      orgInsertBlankAfter(org.items.length - 1);
    });

    var undoBtn = document.createElement('button');
    undoBtn.type = 'button';
    undoBtn.className = 'organize-btn is-ghost';
    undoBtn.disabled = !org.undoStack.length;
    undoBtn.title = 'Batalkan perubahan terakhir';
    var undoLabel = document.createElement('span');
    undoLabel.textContent = org.undoStack.length ? ('Undo (' + org.undoStack.length + ')') : 'Undo';
    undoBtn.append(orgCreateIcon('undo', 15), undoLabel);
    undoBtn.addEventListener('click', orgUndo);

    leftGroup.append(addPdfBtn, addBlankBtn, undoBtn);

    var rightGroup = document.createElement('div');
    rightGroup.className = 'organize-toolbar-group is-right';

    var sortSelect = document.createElement('select');
    sortSelect.className = 'organize-select';
    sortSelect.setAttribute('aria-label', 'Atur semua halaman');
    [
      { value: '', label: 'Atur' },
      { value: 'orig', label: 'Urut awal' },
      { value: 'reverse', label: 'Balik' }
    ].concat(org.sources.length > 1 ? [{ value: 'byfile', label: 'Per file' }] : [])
      .concat([{ value: 'rotateAll', label: 'Putar 90°' }])
      .forEach(function (opt) {
        var o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        sortSelect.appendChild(o);
      });
    sortSelect.addEventListener('change', function () {
      var act = sortSelect.value;
      sortSelect.value = '';
      if (!act || !org.items.length) return;
      orgPushUndo();
      if (act === 'orig') {
        org.items.sort(function (a, b) { return a.originalOrder - b.originalOrder; });
      } else if (act === 'reverse') {
        org.items.reverse();
      } else if (act === 'byfile') {
        org.items.sort(function (a, b) {
          if (a.isBlank !== b.isBlank) return a.isBlank ? 1 : -1;
          var sa = orgGetSourceById(a.sourceId);
          var sb = orgGetSourceById(b.sourceId);
          var oa = sa ? sa.order : 9999;
          var ob = sb ? sb.order : 9999;
          if (oa !== ob) return oa - ob;
          return a.pageNumber - b.pageNumber || a.originalOrder - b.originalOrder;
        });
      } else if (act === 'rotateAll') {
        org.items.forEach(function (it) { it.rotationDelta = orgNormalizeRotation(it.rotationDelta + 90); });
      }
      renderOrganizePdfPanel();
    });

    var presetSelect = document.createElement('select');
    presetSelect.className = 'organize-select';
    presetSelect.setAttribute('aria-label', 'Pilih halaman');
    [
      { value: '', label: 'Pilih' },
      { value: 'all', label: 'Semua' },
      { value: 'odd', label: 'Ganjil' },
      { value: 'even', label: 'Genap' },
      { value: 'none', label: 'Batal' }
    ].forEach(function (opt) {
      var o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.label;
      presetSelect.appendChild(o);
    });
    presetSelect.addEventListener('change', function () {
      var mode = presetSelect.value;
      if (!mode) return;
      org.selectedIds = {};
      if (mode !== 'none') {
        org.items.forEach(function (it, idx) {
          var pos = idx + 1;
          if (mode === 'all' || (mode === 'odd' && pos % 2 === 1) || (mode === 'even' && pos % 2 === 0)) {
            org.selectedIds[it.id] = true;
          }
        });
      }
      renderOrganizePdfPanel();
    });

    rightGroup.append(sortSelect, presetSelect);
    toolbar.append(leftGroup, rightGroup);
    stage.appendChild(toolbar);

    var selectedIds = orgGetSelectedItemIds();
    if (selectedIds.length) {
      var selBar = document.createElement('div');
      selBar.className = 'organize-selection-bar';

      var selCount = document.createElement('span');
      selCount.className = 'organize-selection-count';
      selCount.textContent = selectedIds.length + ' halaman dipilih';

      var selActions = document.createElement('div');
      selActions.className = 'organize-selection-actions';

      var rotSelBtn = document.createElement('button');
      rotSelBtn.type = 'button';
      rotSelBtn.className = 'organize-btn';
      rotSelBtn.textContent = 'Putar 90°';
      rotSelBtn.addEventListener('click', function () {
        orgPushUndo();
        org.items.forEach(function (it) {
          if (org.selectedIds[it.id]) it.rotationDelta = orgNormalizeRotation(it.rotationDelta + 90);
        });
        renderOrganizePdfPanel();
      });

      var extractSelBtn = document.createElement('button');
      extractSelBtn.type = 'button';
      extractSelBtn.className = 'organize-btn';
      extractSelBtn.textContent = 'Ambil';
      extractSelBtn.addEventListener('click', function () {
        var positions = [];
        org.items.forEach(function (it, idx) { if (org.selectedIds[it.id]) positions.push(idx + 1); });
        org.outputMode = 'extract';
        org.extractRange = orgFormatPositionsRange(positions);
        renderOrganizePdfPanel();
        orgUpdateRunButtonLabel();
      });

      var delSelBtn = document.createElement('button');
      delSelBtn.type = 'button';
      delSelBtn.className = 'organize-btn is-danger';
      delSelBtn.textContent = 'Hapus';
      delSelBtn.addEventListener('click', function () {
        orgPushUndo();
        org.items = org.items.filter(function (it) { return !org.selectedIds[it.id]; });
        org.selectedIds = {};
        renderOrganizePdfPanel();
      });

      selActions.append(rotSelBtn, extractSelBtn, delSelBtn);
      selBar.append(selCount, selActions);
      stage.appendChild(selBar);
    }

    if (org.errorMessage) {
      var errBanner = document.createElement('p');
      errBanner.className = 'organize-range-error';
      errBanner.style.marginBottom = '.75rem';
      errBanner.textContent = org.errorMessage;
      stage.appendChild(errBanner);
    }

    if (org.loading) {
      var loadingNote = document.createElement('div');
      loadingNote.className = 'organize-empty';
      loadingNote.textContent = 'Membaca halaman PDF…';
      stage.appendChild(loadingNote);
    } else if (!org.items.length) {
      var noPages = document.createElement('div');
      noPages.className = 'organize-empty';
      noPages.textContent = 'Semua halaman dihapus. Klik Undo, Hal. kosong, atau Reset urutan untuk memulihkan.';
      stage.appendChild(noPages);
    } else {
      var grid = document.createElement('div');
      grid.className = 'organize-grid';

      org.items.forEach(function (item, idx) {
        var src = item.isBlank ? null : orgGetSourceById(item.sourceId);
        var colorIdx = src ? src.colorIndex : 0;

        var wrap = document.createElement('div');
        wrap.className = 'organize-card-wrap';

        var card = document.createElement('div');
        card.className = 'organize-card' + (item.isBlank ? ' is-blank' : '') + (org.selectedIds[item.id] ? ' is-selected' : '');
        card.setAttribute('data-src-color', String(colorIdx));
        card.draggable = true;

        card.addEventListener('dragstart', function (ev) {
          org.dragIndex = idx;
          card.classList.add('is-dragging');
          if (ev.dataTransfer) {
            ev.dataTransfer.effectAllowed = 'move';
            try { ev.dataTransfer.setData('text/plain', String(idx)); } catch (e) {}
          }
        });
        card.addEventListener('dragend', function () {
          org.dragIndex = -1;
          card.classList.remove('is-dragging');
          grid.querySelectorAll('.is-drop-target').forEach(function (n) { n.classList.remove('is-drop-target'); });
        });
        card.addEventListener('dragover', function (ev) {
          if (org.dragIndex === -1 || org.dragIndex === idx) return;
          ev.preventDefault();
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'move';
          card.classList.add('is-drop-target');
        });
        card.addEventListener('dragleave', function () {
          card.classList.remove('is-drop-target');
        });
        card.addEventListener('drop', function (ev) {
          ev.preventDefault();
          card.classList.remove('is-drop-target');
          var fromIdx = org.dragIndex;
          org.dragIndex = -1;
          if (fromIdx !== -1 && fromIdx !== idx) {
            orgMoveItem(fromIdx, idx);
          }
        });

        var cardHead = document.createElement('div');
        cardHead.className = 'organize-card-head';

        var checkWrap = document.createElement('label');
        checkWrap.className = 'organize-card-check';
        checkWrap.title = 'Pilih halaman ' + (idx + 1);
        var cb = document.createElement('input');
        cb.type = 'checkbox';
        cb.checked = Boolean(org.selectedIds[item.id]);
        cb.addEventListener('change', function () {
          if (cb.checked) org.selectedIds[item.id] = true;
          else delete org.selectedIds[item.id];
          renderOrganizePdfPanel();
        });
        checkWrap.appendChild(cb);

        var posNum = document.createElement('span');
        posNum.className = 'organize-pos-num';
        posNum.textContent = String(idx + 1);
        posNum.title = 'Urutan halaman saat disimpan';

        cardHead.append(checkWrap, posNum);

        var thumbBox = document.createElement('div');
        thumbBox.className = 'organize-thumb-box';
        thumbBox.title = 'Klik untuk memperbesar';
        thumbBox.addEventListener('click', function () { openOrganizeZoomModal(item.id); });

        if (item.isBlank) {
          var blankSheet = document.createElement('div');
          blankSheet.className = 'organize-blank-sheet';
          blankSheet.textContent = 'Kosong';
          if (item.rotationDelta) {
            blankSheet.style.transform = 'rotate(' + item.rotationDelta + 'deg)' + ((item.rotationDelta === 90 || item.rotationDelta === 270) ? ' scale(0.72)' : '');
          }
          thumbBox.appendChild(blankSheet);
        } else {
          thumbBox.setAttribute('data-src-id', item.sourceId);
          thumbBox.setAttribute('data-page-num', String(item.pageNumber));
          thumbBox.setAttribute('data-rot-delta', String(item.rotationDelta));
          var cachedThumb = src && src.thumbs[item.pageNumber];
          if (cachedThumb && cachedThumb.url) {
            var img = document.createElement('img');
            img.src = cachedThumb.url;
            img.alt = 'Halaman ' + item.pageNumber + ' dari ' + (src ? src.name : 'PDF');
            img.draggable = false;
            if (item.rotationDelta) {
              img.style.transform = 'rotate(' + item.rotationDelta + 'deg)' + ((item.rotationDelta === 90 || item.rotationDelta === 270) ? ' scale(0.72)' : '');
            }
            thumbBox.appendChild(img);
          } else {
            var ph = document.createElement('div');
            ph.className = 'organize-thumb-placeholder';
            ph.textContent = cachedThumb && cachedThumb.error
              ? ('Hal. ' + item.pageNumber + ' (gagal dimuat)')
              : (cachedThumb && cachedThumb.skipped ? ('Hal. ' + item.pageNumber + ' (klik untuk lihat)') : ('Memuat hal. ' + item.pageNumber + '…'));
            thumbBox.appendChild(ph);
          }
        }

        var metaRow = document.createElement('div');
        metaRow.className = 'organize-card-meta';
        var srcLabel = document.createElement('span');
        srcLabel.className = 'organize-source-label';
        if (!item.isBlank && org.sources.length > 1 && src) {
          var dot = document.createElement('span');
          dot.className = 'organize-src-dot';
          dot.setAttribute('aria-hidden', 'true');
          srcLabel.appendChild(dot);
          srcLabel.appendChild(document.createTextNode(src.label + ' · Hal. ' + item.pageNumber));
        } else {
          srcLabel.textContent = item.isBlank ? 'Hal. kosong' : ('Hal. ' + item.pageNumber);
        }
        metaRow.appendChild(srcLabel);
        if (item.rotationDelta) {
          var rotText = document.createElement('span');
          rotText.className = 'organize-rot-text';
          rotText.textContent = item.rotationDelta + '°';
          metaRow.appendChild(rotText);
        }

        var actionsRow = document.createElement('div');
        actionsRow.className = 'organize-card-actions';

        var zoomBtn = document.createElement('button');
        zoomBtn.type = 'button';
        zoomBtn.className = 'organize-action-btn';
        zoomBtn.title = 'Perbesar halaman';
        zoomBtn.setAttribute('aria-label', 'Perbesar halaman ' + (idx + 1));
        zoomBtn.appendChild(orgCreateIcon('zoom', 15));
        zoomBtn.addEventListener('click', function () { openOrganizeZoomModal(item.id); });

        var rotBtn = document.createElement('button');
        rotBtn.type = 'button';
        rotBtn.className = 'organize-action-btn';
        rotBtn.title = 'Putar 90° kanan';
        rotBtn.setAttribute('aria-label', 'Putar halaman ' + (idx + 1));
        rotBtn.appendChild(orgCreateIcon('rotate', 15));
        rotBtn.addEventListener('click', function () { orgRotateItem(item.id, 90); });

        var dupBtn = document.createElement('button');
        dupBtn.type = 'button';
        dupBtn.className = 'organize-action-btn';
        dupBtn.title = 'Duplikat halaman';
        dupBtn.setAttribute('aria-label', 'Duplikat halaman ' + (idx + 1));
        dupBtn.appendChild(orgCreateIcon('copy', 15));
        dupBtn.addEventListener('click', function () { orgDuplicateItem(item.id); });

        var delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'organize-action-btn is-danger';
        delBtn.title = 'Hapus halaman';
        delBtn.setAttribute('aria-label', 'Hapus halaman ' + (idx + 1));
        delBtn.appendChild(orgCreateIcon('trash', 15));
        delBtn.addEventListener('click', function () { orgDeleteItem(item.id); });

        actionsRow.append(zoomBtn, rotBtn, dupBtn, delBtn);

        var moveRow = document.createElement('div');
        moveRow.className = 'organize-move-row';
        var leftBtn = document.createElement('button');
        leftBtn.type = 'button';
        leftBtn.className = 'organize-action-btn';
        leftBtn.title = 'Geser ke kiri';
        leftBtn.setAttribute('aria-label', 'Geser halaman ' + (idx + 1) + ' ke kiri');
        leftBtn.disabled = idx === 0;
        leftBtn.appendChild(orgCreateIcon('left', 14));
        leftBtn.addEventListener('click', function () { orgMoveItem(idx, idx - 1); });

        var rightBtn = document.createElement('button');
        rightBtn.type = 'button';
        rightBtn.className = 'organize-action-btn';
        rightBtn.title = 'Geser ke kanan';
        rightBtn.setAttribute('aria-label', 'Geser halaman ' + (idx + 1) + ' ke kanan');
        rightBtn.disabled = idx === org.items.length - 1;
        rightBtn.appendChild(orgCreateIcon('right', 14));
        rightBtn.addEventListener('click', function () { orgMoveItem(idx, idx + 1); });

        moveRow.append(leftBtn, rightBtn);

        card.append(cardHead, thumbBox, metaRow, actionsRow, moveRow);

        var insertAfterBtn = document.createElement('button');
        insertAfterBtn.type = 'button';
        insertAfterBtn.className = 'organize-insert-btn';
        insertAfterBtn.title = 'Sisipkan halaman kosong di sini';
        insertAfterBtn.setAttribute('aria-label', 'Sisipkan halaman kosong setelah halaman ' + (idx + 1));
        insertAfterBtn.textContent = '+';
        insertAfterBtn.addEventListener('click', function () { orgInsertBlankAfter(idx); });

        wrap.append(card, insertAfterBtn);
        grid.appendChild(wrap);
      });

      stage.appendChild(grid);
    }

    /* ==== PANEL KANAN: File + Mode Output ==== */
    var side = document.createElement('aside');
    side.className = 'organize-side-panel';

    var fileSection = document.createElement('div');
    fileSection.className = 'organize-side-section';

    var sideHead = document.createElement('div');
    sideHead.className = 'organize-side-head';
    var sideTitle = document.createElement('h3');
    sideTitle.textContent = 'File (' + org.sources.length + ')';
    var resetAllBtn = document.createElement('button');
    resetAllBtn.type = 'button';
    resetAllBtn.className = 'organize-text-btn is-danger';
    resetAllBtn.textContent = 'Reset urutan';
    resetAllBtn.addEventListener('click', function () {
      if (!org.sources.length) return;
      orgPushUndo();
      org.items = [];
      org.selectedIds = {};
      org.originalSeq = 0;
      org.sources.forEach(function (src) {
        for (var p = 1; p <= src.pageCount; p += 1) {
          org.items.push({
            id: 'pg-' + (++org.nextItemSeq),
            sourceId: src.id,
            pageNumber: p,
            isBlank: false,
            rotationDelta: 0,
            originalOrder: org.originalSeq++,
            blankWidth: 595.28,
            blankHeight: 841.89
          });
        }
      });
      renderOrganizePdfPanel();
      showToast('Urutan halaman dikembalikan ke awal.', 'info');
    });
    sideHead.append(sideTitle, resetAllBtn);
    fileSection.appendChild(sideHead);

    var fileList = document.createElement('div');
    fileList.className = 'organize-file-list';
    org.sources.forEach(function (src) {
      var row = document.createElement('div');
      row.className = 'organize-file-row';
      row.setAttribute('data-src-color', String(src.colorIndex));

      var letter = document.createElement('span');
      letter.className = 'organize-file-letter';
      letter.textContent = src.label;

      var copy = document.createElement('div');
      copy.className = 'organize-file-copy';
      var strong = document.createElement('strong');
      strong.textContent = src.name;
      strong.title = src.name;
      var sm = document.createElement('small');
      sm.textContent = src.pageCount + ' hal · ' + formatBytes(src.file.size);
      copy.append(strong, sm);

      var rmBtn = document.createElement('button');
      rmBtn.type = 'button';
      rmBtn.className = 'organize-action-btn organize-file-remove is-danger';
      rmBtn.title = 'Hapus file ' + src.name;
      rmBtn.setAttribute('aria-label', 'Hapus file ' + src.name);
      rmBtn.appendChild(orgCreateIcon('x', 14));
      rmBtn.addEventListener('click', function () {
        state.files = state.files.filter(function (f) { return orgGetFileKey(f) !== src.fileKey; });
        removeOrganizePdfSourceByFile(src.file);
        renderFiles();
      });

      row.append(letter, copy, rmBtn);
      fileList.appendChild(row);
    });
    fileSection.appendChild(fileList);
    side.appendChild(fileSection);

    var exportSection = document.createElement('div');
    exportSection.className = 'organize-side-section';

    var expTitle = document.createElement('h3');
    expTitle.className = 'organize-side-title';
    expTitle.textContent = 'Hasil akhir';
    exportSection.appendChild(expTitle);

    var modeList = document.createElement('div');
    modeList.className = 'organize-mode-list';
    modeList.setAttribute('role', 'radiogroup');
    modeList.setAttribute('aria-label', 'Pilih mode hasil PDF');
    [
      { id: 'organize', label: 'Gabungkan jadi 1 PDF' },
      { id: 'extract', label: 'Ambil halaman pilihan' },
      { id: 'split', label: 'Pisahkan ke beberapa PDF' }
    ].forEach(function (mode) {
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(org.outputMode === mode.id));
      btn.className = 'organize-mode-row' + (org.outputMode === mode.id ? ' is-active' : '');
      var radio = document.createElement('span');
      radio.className = 'organize-radio-dot';
      radio.setAttribute('aria-hidden', 'true');
      var lSpan = document.createElement('span');
      lSpan.textContent = mode.label;
      btn.append(radio, lSpan);
      btn.addEventListener('click', function () {
        org.outputMode = mode.id;
        renderOrganizePdfPanel();
        orgUpdateRunButtonLabel();
      });
      modeList.appendChild(btn);
    });
    exportSection.appendChild(modeList);

    var subOpts = document.createElement('div');
    subOpts.className = 'organize-sub-options';

    var nameLabel = document.createElement('label');
    nameLabel.className = 'organize-field';
    nameLabel.textContent = 'Nama file';
    var nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.placeholder = 'dokumen-atur';
    nameInput.value = org.outputName;
    nameInput.addEventListener('input', function () { org.outputName = nameInput.value; });
    nameLabel.appendChild(nameInput);
    subOpts.appendChild(nameLabel);

    if (org.outputMode === 'extract') {
      var exLabel = document.createElement('label');
      exLabel.className = 'organize-field';
      exLabel.textContent = 'Nomor halaman (1–' + org.items.length + ')';
      var exInput = document.createElement('input');
      exInput.type = 'text';
      exInput.placeholder = 'Contoh: 1, 3-5, 8';
      exInput.value = org.extractRange;
      var exErr = document.createElement('p');
      exErr.className = 'organize-range-error';
      exErr.hidden = true;
      var updateExError = function () {
        if (!org.extractRange.trim()) { exErr.hidden = true; return; }
        var res = orgParsePageRanges(org.extractRange, org.items.length);
        exErr.hidden = !res.error;
        exErr.textContent = res.error || '';
      };
      exInput.addEventListener('input', function () {
        org.extractRange = exInput.value;
        updateExError();
      });
      exLabel.appendChild(exInput);
      subOpts.appendChild(exLabel);
      updateExError();
      subOpts.appendChild(exErr);

      var exHint = document.createElement('p');
      exHint.className = 'organize-range-hint';
      exHint.textContent = 'Ikuti angka urutan di pojok kanan atas tiap halaman.';
      subOpts.appendChild(exHint);
    } else if (org.outputMode === 'split') {
      var subLabel = document.createElement('label');
      subLabel.className = 'organize-field';
      subLabel.textContent = 'Cara pisah';
      var subSelect = document.createElement('select');
      [
        { value: 'single', label: '1 halaman per file' },
        { value: 'chunk', label: 'Per beberapa halaman' },
        { value: 'ranges', label: 'Rentang khusus' }
      ].forEach(function (opt) {
        var o = document.createElement('option');
        o.value = opt.value;
        o.textContent = opt.label;
        subSelect.appendChild(o);
      });
      subSelect.value = org.splitSubMode;
      subSelect.addEventListener('change', function () {
        org.splitSubMode = subSelect.value;
        renderOrganizePdfPanel();
        orgUpdateRunButtonLabel();
      });
      subLabel.appendChild(subSelect);
      subOpts.appendChild(subLabel);

      if (org.splitSubMode === 'chunk') {
        var chunkLabel = document.createElement('label');
        chunkLabel.className = 'organize-field';
        chunkLabel.textContent = 'Jumlah halaman per file';
        var chunkInput = document.createElement('input');
        chunkInput.type = 'number';
        chunkInput.min = '1';
        chunkInput.max = String(Math.max(1, org.items.length));
        chunkInput.value = String(org.splitChunkSize || 1);
        chunkInput.addEventListener('input', function () {
          org.splitChunkSize = Math.max(1, Math.floor(Number(chunkInput.value) || 1));
          orgUpdateRunButtonLabel();
        });
        chunkLabel.appendChild(chunkInput);
        subOpts.appendChild(chunkLabel);
      } else if (org.splitSubMode === 'ranges') {
        var rgLabel = document.createElement('label');
        rgLabel.className = 'organize-field';
        rgLabel.textContent = 'Rentang (1–' + org.items.length + ')';
        var rgInput = document.createElement('input');
        rgInput.type = 'text';
        rgInput.placeholder = 'Contoh: 1-2, 3-5, 6';
        rgInput.value = org.splitRanges;
        var rgErr = document.createElement('p');
        rgErr.className = 'organize-range-error';
        rgErr.hidden = true;
        var updateRgError = function () {
          if (!org.splitRanges.trim()) { rgErr.hidden = true; return; }
          var res = orgParseSplitGroups(org.splitRanges, org.items.length);
          rgErr.hidden = !res.error;
          rgErr.textContent = res.error || '';
        };
        rgInput.addEventListener('input', function () {
          org.splitRanges = rgInput.value;
          updateRgError();
        });
        rgLabel.appendChild(rgInput);
        subOpts.appendChild(rgLabel);
        updateRgError();
        subOpts.appendChild(rgErr);

        var rgHint = document.createElement('p');
        rgHint.className = 'organize-range-hint';
        rgHint.textContent = 'Pisahkan tiap file dengan tanda koma.';
        subOpts.appendChild(rgHint);
      }

      var zipCheckLabel = document.createElement('label');
      zipCheckLabel.className = 'organize-inline-check';
      var zipCheck = document.createElement('input');
      zipCheck.type = 'checkbox';
      zipCheck.checked = Boolean(org.zipOutput);
      zipCheck.addEventListener('change', function () {
        org.zipOutput = zipCheck.checked;
        orgUpdateRunButtonLabel();
      });
      var zipCheckText = document.createElement('span');
      zipCheckText.textContent = 'Simpan semua dalam 1 file ZIP';
      zipCheckLabel.append(zipCheck, zipCheckText);
      subOpts.appendChild(zipCheckLabel);
    }

    exportSection.appendChild(subOpts);

    var summaryLine = document.createElement('p');
    summaryLine.className = 'organize-summary-line';
    var blankCount = org.items.filter(function (x) { return x.isBlank; }).length;
    summaryLine.textContent = org.items.length + ' halaman' + (blankCount ? (' · ' + blankCount + ' kosong') : '');
    exportSection.appendChild(summaryLine);

    side.appendChild(exportSection);
    layout.append(stage, side);
    root.appendChild(layout);
  }

  async function orgBuildPdfBytesFromItems(pageItems, loadedPdfLibDocs) {
    var outDoc = await window.PDFLib.PDFDocument.create();
    for (var i = 0; i < pageItems.length; i += 1) {
      var item = pageItems[i];
      if (item.isBlank) {
        var eff = orgEffectiveSize(item.blankWidth || 595.28, item.blankHeight || 841.89, item.rotationDelta);
        outDoc.addPage([eff.width, eff.height]);
      } else {
        var srcDoc = loadedPdfLibDocs[item.sourceId];
        if (!srcDoc) throw new Error('Dokumen sumber tidak ditemukan.');
        var copiedPages = await outDoc.copyPages(srcDoc, [item.pageNumber - 1]);
        var page = copiedPages[0];
        var existingAngle = page.getRotation ? Number(page.getRotation().angle || 0) : 0;
        var finalAngle = orgNormalizeRotation(existingAngle + (item.rotationDelta || 0));
        page.setRotation(window.PDFLib.degrees(finalAngle));
        outDoc.addPage(page);
      }
    }
    return await outDoc.save();
  }

  async function exportOrganizedPdfResults() {
    var org = state.organizePdf;
    if (!org.items.length) {
      throw new Error('Belum ada halaman untuk disimpan. Tambahkan file PDF atau halaman kosong terlebih dahulu.');
    }

    var baseName = orgSanitizeOutputBase(org.outputName, 'dokumen-atur');
    var groups = [];

    if (org.outputMode === 'extract') {
      var exParsed = orgParsePageRanges(org.extractRange, org.items.length);
      if (exParsed.error) throw new Error(exParsed.error);
      groups = [{ pages: exParsed.pages, filename: baseName + '-ekstrak.pdf' }];
    } else if (org.outputMode === 'split') {
      var rawGroups = [];
      if (org.splitSubMode === 'single') {
        rawGroups = orgBuildChunkGroups(org.items.length, 1);
      } else if (org.splitSubMode === 'chunk') {
        rawGroups = orgBuildChunkGroups(org.items.length, org.splitChunkSize || 1);
      } else {
        var spParsed = orgParseSplitGroups(org.splitRanges, org.items.length);
        if (spParsed.error) throw new Error(spParsed.error);
        rawGroups = spParsed.groups;
      }
      if (!rawGroups.length) throw new Error('Tidak ada kelompok halaman untuk dipisah.');
      groups = rawGroups.map(function (g, idx) {
        var label = g.length === 1 ? ('hal-' + g[0]) : ('hal-' + g[0] + '-' + g[g.length - 1]);
        return { pages: g, filename: baseName + '-bagian-' + (idx + 1) + '-' + label + '.pdf' };
      });
    } else {
      var allPositions = org.items.map(function (_, i) { return i + 1; });
      groups = [{ pages: allPositions, filename: baseName + '.pdf' }];
    }

    // Muat setiap PDF sumber ke pdf-lib sekali saja agar hemat memori
    updateProgress(18, 'Memuat dokumen sumber ke mesin editor PDF...');
    var neededSourceIds = Object.create(null);
    groups.forEach(function (g) {
      g.pages.forEach(function (pos) {
        var it = org.items[pos - 1];
        if (it && !it.isBlank && it.sourceId) neededSourceIds[it.sourceId] = true;
      });
    });

    var loadedDocs = Object.create(null);
    for (var s = 0; s < org.sources.length; s += 1) {
      var src = org.sources[s];
      if (!neededSourceIds[src.id]) continue;
      try {
        loadedDocs[src.id] = await window.PDFLib.PDFDocument.load(src.bytes.slice(), { ignoreEncryption: false });
      } catch (loadErr) {
        var errTxt = String(loadErr && loadErr.message || '');
        if (/encrypt|password/i.test(errTxt)) {
          throw new Error('File "' + src.name + '" dikunci kata sandi atau izin PDF. Buka kuncinya terlebih dahulu sebelum menyimpan.');
        }
        throw new Error('File "' + src.name + '" gagal diproses karena struktur PDF rusak atau tidak didukung.');
      }
    }

    var builtFiles = [];
    for (var gi = 0; gi < groups.length; gi += 1) {
      updateProgress(25 + (gi / groups.length) * 65, 'Menyusun file PDF ' + (gi + 1) + '/' + groups.length + '...');
      var grp = groups[gi];
      var pageItems = grp.pages.map(function (pos) { return org.items[pos - 1]; });
      var pdfBytes = await orgBuildPdfBytesFromItems(pageItems, loadedDocs);
      builtFiles.push({
        filename: grp.filename,
        bytes: pdfBytes,
        pageCount: pageItems.length
      });
    }

    if (org.outputMode === 'split' && org.zipOutput && builtFiles.length > 1) {
      updateProgress(92, 'Membungkus ' + builtFiles.length + ' file PDF ke dalam ZIP...');
      var zip = new window.JSZip();
      builtFiles.forEach(function (bf) {
        zip.file(bf.filename, bf.bytes);
      });
      var zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE', compressionOptions: { level: 5 } });
      return [{
        blob: zipBlob,
        filename: baseName + '-pisah.zip',
        sourceName: org.sources.length + ' PDF · ' + builtFiles.length + ' bagian',
        note: 'Berisi ' + builtFiles.length + ' file PDF hasil pemisahan.'
      }];
    }

    return builtFiles.map(function (bf) {
      return {
        blob: new Blob([bf.bytes], { type: 'application/pdf' }),
        filename: bf.filename,
        sourceName: org.sources.map(function (sc) { return sc.name; }).join(', '),
        note: bf.pageCount + ' halaman'
      };
    });
  }

  // =========================================================================
  // Manual Cutout Studio (Kuas Hapus & Pulihkan) — High-Precision Mask Editor
  // =========================================================================
  var rbgEditorMathPromise = null;
  var rbgEd = {
    wired: false,
    isSaving: false,
    math: null,
    result: null,
    width: 0,
    height: 0,
    origRgba: null,
    origCanvas: null,
    compCanvas: null,
    compCtx: null,
    compImageData: null,
    mask: null,
    initialMask: null,
    undoStack: [],
    redoStack: [],
    maxHistory: 28,
    tool: 'restore',
    brushSize: 42,
    softness: 0.25,
    backdrop: 'checker',
    compareOriginal: false,
    zoom: 1,
    panX: 0,
    panY: 0,
    spaceHeld: false,
    isDrawing: false,
    isPanning: false,
    panStartX: 0,
    panStartY: 0,
    panOrigX: 0,
    panOrigY: 0,
    lastImgPt: null,
    strokeBeforePatch: null,
    strokeDirtyBounds: null,
    strokePrevMask: null,
    activePointers: new Map(),
    pinchStartDist: 0,
    pinchStartZoom: 1,
    pinchMidX: 0,
    pinchMidY: 0,
    rafId: 0,
    isDirty: false,
    stageRect: null
  };

  /* @RBG_EDITOR_MATH_START */
  var rbgEditorMathImpl = (function () {
    function clamp(v, min, max) {
      return v < min ? min : v > max ? max : v;
    }
    function computeFitZoom(imgW, imgH, viewW, viewH, padding) {
      var pad = padding == null ? 28 : padding;
      var safeW = Math.max(1, Number(imgW) || 1);
      var safeH = Math.max(1, Number(imgH) || 1);
      var availW = Math.max(32, (Number(viewW) || 1) - pad * 2);
      var availH = Math.max(32, (Number(viewH) || 1) - pad * 2);
      return clamp(Math.min(availW / safeW, availH / safeH), 0.05, 8);
    }
    function stageToImagePoint(localX, localY, stageW, stageH, imgW, imgH, zoom, panX, panY) {
      var safeZoom = Math.max(0.05, Number(zoom) || 1);
      var cx = stageW * 0.5 + (Number(panX) || 0);
      var cy = stageH * 0.5 + (Number(panY) || 0);
      return {
        x: (localX - cx) / safeZoom + imgW * 0.5,
        y: (localY - cy) / safeZoom + imgH * 0.5
      };
    }
    function zoomAroundPoint(localX, localY, stageW, stageH, oldZoom, newZoom, panX, panY) {
      var safeOld = Math.max(0.05, Number(oldZoom) || 1);
      var safeNew = clamp(Number(newZoom) || 1, 0.05, 10);
      var dx = localX - stageW * 0.5 - (Number(panX) || 0);
      var dy = localY - stageH * 0.5 - (Number(panY) || 0);
      var ratio = safeNew / safeOld;
      return {
        panX: (Number(panX) || 0) - dx * (ratio - 1),
        panY: (Number(panY) || 0) - dy * (ratio - 1)
      };
    }
    function interpolateStrokePoints(p0, p1, brushRadius, includeStart) {
      var step = clamp(brushRadius * 0.25, 1, 14);
      var dx = p1.x - p0.x;
      var dy = p1.y - p0.y;
      var dist = Math.hypot(dx, dy);
      var pts = [];
      if (includeStart) pts.push({ x: p0.x, y: p0.y });
      if (dist < 0.001) {
        if (!includeStart) pts.push({ x: p1.x, y: p1.y });
        return pts;
      }
      var steps = Math.max(1, Math.ceil(dist / step));
      for (var i = 1; i <= steps; i++) {
        var t = i / steps;
        pts.push({ x: p0.x + dx * t, y: p0.y + dy * t });
      }
      return pts;
    }
    function brushFalloff(normDist, softness) {
      if (normDist >= 1) return 0;
      var s = clamp(Number(softness) || 0, 0, 1);
      var inner = 1 - s;
      if (normDist <= inner) return 1;
      var t = clamp((1 - normDist) / Math.max(1e-4, s), 0, 1);
      return t * t * (3 - 2 * t);
    }
    function applyBrushStampToMask(mask, width, height, cx, cy, radius, mode, softness, strength) {
      var r = Math.max(0.5, Number(radius) || 1);
      var x0 = Math.max(0, Math.floor(cx - r));
      var y0 = Math.max(0, Math.floor(cy - r));
      var x1 = Math.min(width - 1, Math.ceil(cx + r));
      var y1 = Math.min(height - 1, Math.ceil(cy + r));
      if (x0 > x1 || y0 > y1) return null;
      var isRestore = mode === 'restore';
      var s = clamp(Number(softness == null ? 0.25 : softness), 0, 1);
      var power = clamp(Number(strength == null ? 1 : strength), 0.05, 1);
      var r2 = r * r;
      for (var y = y0; y <= y1; y++) {
        var dy = y - cy;
        var dy2 = dy * dy;
        var row = y * width;
        for (var x = x0; x <= x1; x++) {
          var dx = x - cx;
          var d2 = dx * dx + dy2;
          if (d2 > r2) continue;
          var falloff = brushFalloff(Math.sqrt(d2) / r, s) * power;
          if (falloff <= 0.002) continue;
          var idx = row + x;
          var cur = mask[idx];
          if (isRestore) {
            var nextR = cur + (255 - cur) * falloff;
            mask[idx] = nextR > cur ? Math.min(255, Math.round(nextR)) : cur;
          } else {
            var nextE = cur * (1 - falloff);
            mask[idx] = nextE < cur ? Math.max(0, Math.round(nextE)) : cur;
          }
        }
      }
      return { x0: x0, y0: y0, x1: x1, y1: y1 };
    }
    function unionBounds(a, b) {
      if (!a) return b ? { x0: b.x0, y0: b.y0, x1: b.x1, y1: b.y1 } : null;
      if (!b) return { x0: a.x0, y0: a.y0, x1: a.x1, y1: a.y1 };
      return {
        x0: Math.min(a.x0, b.x0),
        y0: Math.min(a.y0, b.y0),
        x1: Math.max(a.x1, b.x1),
        y1: Math.max(a.y1, b.y1)
      };
    }
    function captureMaskPatch(mask, width, bounds) {
      var w = bounds.x1 - bounds.x0 + 1;
      var h = bounds.y1 - bounds.y0 + 1;
      var data = new Uint8ClampedArray(w * h);
      for (var row = 0; row < h; row++) {
        var srcStart = (bounds.y0 + row) * width + bounds.x0;
        data.set(mask.subarray(srcStart, srcStart + w), row * w);
      }
      return { x0: bounds.x0, y0: bounds.y0, w: w, h: h, data: data };
    }
    function applyMaskPatch(mask, width, patch) {
      for (var row = 0; row < patch.h; row++) {
        var dstStart = (patch.y0 + row) * width + patch.x0;
        var srcStart = row * patch.w;
        mask.set(patch.data.subarray(srcStart, srcStart + patch.w), dstStart);
      }
    }
    function computeKeptPercent(mask) {
      if (!mask || !mask.length) return 0;
      var kept = 0;
      for (var i = 0; i < mask.length; i++) {
        if (mask[i] >= 128) kept++;
      }
      return Math.round((kept / mask.length) * 100);
    }
    return {
      clamp: clamp,
      computeFitZoom: computeFitZoom,
      stageToImagePoint: stageToImagePoint,
      zoomAroundPoint: zoomAroundPoint,
      interpolateStrokePoints: interpolateStrokePoints,
      brushFalloff: brushFalloff,
      applyBrushStampToMask: applyBrushStampToMask,
      unionBounds: unionBounds,
      captureMaskPatch: captureMaskPatch,
      applyMaskPatch: applyMaskPatch,
      computeKeptPercent: computeKeptPercent
    };
  })();
  /* @RBG_EDITOR_MATH_END */

  function loadRbgEditorMath() {
    if (!rbgEditorMathPromise) {
      rbgEditorMathPromise = Promise.resolve(rbgEditorMathImpl);
    }
    return rbgEditorMathPromise;
  }

  function rbgEdEl(id) {
    return document.getElementById(id);
  }

  function rbgEdParseHex(hex) {
    if (typeof hex !== 'string') return null;
    var c = hex.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{3}$/.test(c)) {
      return [parseInt(c[0] + c[0], 16), parseInt(c[1] + c[1], 16), parseInt(c[2] + c[2], 16)];
    }
    if (/^[0-9a-fA-F]{6}$/.test(c)) {
      return [parseInt(c.slice(0, 2), 16), parseInt(c.slice(2, 4), 16), parseInt(c.slice(4, 6), 16)];
    }
    return null;
  }

  function rbgEdUpdateCompRegion(x0, y0, x1, y1) {
    if (!rbgEd.compImageData || !rbgEd.origRgba || !rbgEd.mask) return;
    var w = rbgEd.width;
    var dst = rbgEd.compImageData.data;
    var src = rbgEd.origRgba;
    var mask = rbgEd.mask;
    var isMaskView = rbgEd.backdrop === 'mask';

    var bx0 = Math.max(0, x0 | 0);
    var by0 = Math.max(0, y0 | 0);
    var bx1 = Math.min(w - 1, x1 | 0);
    var by1 = Math.min(rbgEd.height - 1, y1 | 0);
    if (bx0 > bx1 || by0 > by1) return;

    for (var y = by0; y <= by1; y++) {
      var row = y * w;
      for (var x = bx0; x <= bx1; x++) {
        var i = row + x;
        var p4 = i * 4;
        var aByte = mask[i];
        if (isMaskView) {
          var inv = (255 - aByte) / 255;
          var tintMix = inv * 0.62;
          dst[p4] = Math.round(src[p4] * (1 - tintMix) + 235 * tintMix);
          dst[p4 + 1] = Math.round(src[p4 + 1] * (1 - tintMix) + 52 * tintMix);
          dst[p4 + 2] = Math.round(src[p4 + 2] * (1 - tintMix) + 86 * tintMix);
          dst[p4 + 3] = 255;
        } else {
          dst[p4] = src[p4];
          dst[p4 + 1] = src[p4 + 1];
          dst[p4 + 2] = src[p4 + 2];
          dst[p4 + 3] = aByte;
        }
      }
    }
    rbgEd.compCtx.putImageData(rbgEd.compImageData, 0, 0, bx0, by0, bx1 - bx0 + 1, by1 - by0 + 1);
  }

  function rbgEdScheduleDraw() {
    if (rbgEd.rafId) return;
    rbgEd.rafId = requestAnimationFrame(function () {
      rbgEd.rafId = 0;
      rbgEdDrawStage();
    });
  }

  function rbgEdDrawStage() {
    var canvas = rbgEdEl('rbg-ed-canvas');
    var stage = rbgEdEl('rbg-ed-stage');
    if (!canvas || !stage || !rbgEd.width || !rbgEd.height) return;

    var rect = stage.getBoundingClientRect();
    var cssW = Math.max(1, Math.round(rect.width));
    var cssH = Math.max(1, Math.round(rect.height));
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var targetW = Math.round(cssW * dpr);
    var targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }

    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    var drawW = rbgEd.width * rbgEd.zoom;
    var drawH = rbgEd.height * rbgEd.zoom;
    var drawX = cssW * 0.5 + rbgEd.panX - drawW * 0.5;
    var drawY = cssH * 0.5 + rbgEd.panY - drawH * 0.5;

    // Subtle crisp frame around active canvas bounds
    ctx.save();
    var isDark = document.body.classList.contains('dark-theme');
    ctx.strokeStyle = (rbgEd.backdrop === 'white' || (!isDark && rbgEd.backdrop === 'checker'))
      ? 'rgba(23,21,41,0.18)'
      : 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 1;
    ctx.strokeRect(Math.floor(drawX) - 0.5, Math.floor(drawY) - 0.5, Math.ceil(drawW) + 1, Math.ceil(drawH) + 1);

    ctx.imageSmoothingEnabled = rbgEd.zoom < 1.5;
    ctx.imageSmoothingQuality = 'high';

    var sourceCanvas = rbgEd.compareOriginal ? rbgEd.origCanvas : rbgEd.compCanvas;
    if (sourceCanvas) {
      ctx.drawImage(sourceCanvas, drawX, drawY, drawW, drawH);
    }
    ctx.restore();

    var zLabel = rbgEdEl('rbg-ed-zoom-label');
    if (zLabel) zLabel.textContent = Math.round(rbgEd.zoom * 100) + '%';
  }

  function rbgEdSyncControls() {
    var undoBtn = rbgEdEl('rbg-ed-undo');
    var redoBtn = rbgEdEl('rbg-ed-redo');
    if (undoBtn) undoBtn.disabled = rbgEd.undoStack.length === 0;
    if (redoBtn) redoBtn.disabled = rbgEd.redoStack.length === 0;

    var tools = document.querySelectorAll('#rbg-editor-dialog [data-rbg-tool]');
    for (var i = 0; i < tools.length; i++) {
      var btn = tools[i];
      var active = btn.getAttribute('data-rbg-tool') === rbgEd.tool;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-pressed', active ? 'true' : 'false');
    }

    var desc = rbgEdEl('rbg-ed-tool-desc');
    if (desc) {
      if (rbgEd.tool === 'restore') {
        desc.textContent = 'Usap pada bagian yang terpotong (seperti rok atau rambut) untuk mengembalikan dari foto asli.';
      } else if (rbgEd.tool === 'erase') {
        desc.textContent = 'Usap pada sisa latar belakang atau bintik yang masih menempel untuk menghapusnya.';
      } else {
        desc.textContent = 'Seret kanvas untuk menggeser gambar saat di-zoom. Anda juga bisa menahan tombol Spasi.';
      }
    }

    var stage = rbgEdEl('rbg-ed-stage');
    if (stage) {
      stage.setAttribute('data-backdrop', rbgEd.backdrop);
      var showPan = rbgEd.tool === 'pan' || rbgEd.spaceHeld || rbgEd.compareOriginal;
      stage.classList.toggle('is-pan-cursor', showPan);
      stage.classList.toggle('is-panning', rbgEd.isPanning);
    }

    var bBtns = document.querySelectorAll('#rbg-editor-dialog [data-rbg-backdrop]');
    for (var j = 0; j < bBtns.length; j++) {
      var bb = bBtns[j];
      bb.classList.toggle('is-active', bb.getAttribute('data-rbg-backdrop') === rbgEd.backdrop);
    }

    var cmp = rbgEdEl('rbg-ed-compare');
    if (cmp) {
      cmp.classList.toggle('is-active', rbgEd.compareOriginal);
      cmp.setAttribute('aria-pressed', rbgEd.compareOriginal ? 'true' : 'false');
      cmp.textContent = rbgEd.compareOriginal ? 'Kembali ke Hasil' : 'Lihat Foto Asli';
    }

    var sizeVal = rbgEdEl('rbg-ed-size-val');
    if (sizeVal) sizeVal.textContent = rbgEd.brushSize + 'px';
    var sizeInp = rbgEdEl('rbg-ed-brush-size');
    if (sizeInp && String(sizeInp.value) !== String(rbgEd.brushSize)) sizeInp.value = String(rbgEd.brushSize);

    var softVal = rbgEdEl('rbg-ed-soft-val');
    if (softVal) softVal.textContent = Math.round(rbgEd.softness * 100) + '%';

    var meta = rbgEdEl('rbg-ed-meta');
    if (meta && rbgEd.width && rbgEd.height && rbgEd.math && rbgEd.mask) {
      var pct = rbgEd.math.computeKeptPercent(rbgEd.mask);
      meta.textContent = rbgEd.width + ' × ' + rbgEd.height + ' px · Subjek ' + pct + '%' + (rbgEd.isDirty ? ' · Belum disimpan' : '');
    }
  }

  function rbgEdUpdateCursorVisual(clientX, clientY, visible) {
    var cursor = rbgEdEl('rbg-ed-cursor');
    var stage = rbgEdEl('rbg-ed-stage');
    if (!cursor || !stage) return;
    var show = visible && !rbgEd.spaceHeld && rbgEd.tool !== 'pan' && !rbgEd.compareOriginal && !rbgEd.isPanning;
    if (!show) {
      cursor.hidden = true;
      return;
    }
    var rect = stage.getBoundingClientRect();
    var lx = clientX - rect.left;
    var ly = clientY - rect.top;
    var dia = Math.max(6, Math.round(rbgEd.brushSize * rbgEd.zoom));
    cursor.hidden = false;
    cursor.classList.toggle('is-erase', rbgEd.tool === 'erase');
    cursor.style.width = dia + 'px';
    cursor.style.height = dia + 'px';
    cursor.style.transform = 'translate(' + lx + 'px, ' + ly + 'px) translate(-50%, -50%)';
  }

  function rbgEdFitView() {
    var stage = rbgEdEl('rbg-ed-stage');
    if (!stage || !rbgEd.math || !rbgEd.width || !rbgEd.height) return;
    var rect = stage.getBoundingClientRect();
    var isNarrow = window.innerWidth <= 860;
    var bottomPad = isNarrow ? 50 : 54;
    var availH = Math.max(80, rect.height - bottomPad);
    rbgEd.zoom = rbgEd.math.computeFitZoom(rbgEd.width, rbgEd.height, rect.width, availH, isNarrow ? 16 : 24);
    rbgEd.panX = 0;
    rbgEd.panY = -Math.round(bottomPad * 0.34);
    rbgEdScheduleDraw();
  }

  function rbgEdApplyZoomFactor(factor, clientX, clientY) {
    var stage = rbgEdEl('rbg-ed-stage');
    if (!stage || !rbgEd.math) return;
    var rect = stage.getBoundingClientRect();
    var lx = (typeof clientX === 'number') ? (clientX - rect.left) : rect.width * 0.5;
    var ly = (typeof clientY === 'number') ? (clientY - rect.top) : rect.height * 0.5;
    var oldZoom = rbgEd.zoom;
    var nextZoom = rbgEd.math.clamp(oldZoom * factor, 0.08, 8);
    var nextPan = rbgEd.math.zoomAroundPoint(lx, ly, rect.width, rect.height, oldZoom, nextZoom, rbgEd.panX, rbgEd.panY);
    rbgEd.zoom = nextZoom;
    rbgEd.panX = nextPan.panX;
    rbgEd.panY = nextPan.panY;
    rbgEdScheduleDraw();
    if (typeof clientX === 'number') rbgEdUpdateCursorVisual(clientX, clientY, true);
  }

  function rbgEdPushHistory(beforePatch, afterPatch) {
    rbgEd.undoStack.push({ before: beforePatch, after: afterPatch });
    if (rbgEd.undoStack.length > rbgEd.maxHistory) {
      rbgEd.undoStack.shift();
    }
    rbgEd.redoStack = [];
    rbgEd.isDirty = true;
    rbgEdSyncControls();
  }

  function rbgEdUndo() {
    if (!rbgEd.undoStack.length || !rbgEd.math || !rbgEd.mask) return;
    var item = rbgEd.undoStack.pop();
    rbgEd.math.applyMaskPatch(rbgEd.mask, rbgEd.width, item.before);
    rbgEd.redoStack.push(item);
    rbgEdUpdateCompRegion(item.before.x0, item.before.y0, item.before.x0 + item.before.w - 1, item.before.y0 + item.before.h - 1);
    rbgEd.isDirty = true;
    rbgEdSyncControls();
    rbgEdScheduleDraw();
  }

  function rbgEdRedo() {
    if (!rbgEd.redoStack.length || !rbgEd.math || !rbgEd.mask) return;
    var item = rbgEd.redoStack.pop();
    rbgEd.math.applyMaskPatch(rbgEd.mask, rbgEd.width, item.after);
    rbgEd.undoStack.push(item);
    rbgEdUpdateCompRegion(item.after.x0, item.after.y0, item.after.x0 + item.after.w - 1, item.after.y0 + item.after.h - 1);
    rbgEd.isDirty = true;
    rbgEdSyncControls();
    rbgEdScheduleDraw();
  }

  function rbgEdResetToAi() {
    if (!rbgEd.mask || !rbgEd.initialMask || !rbgEd.math) return;
    var changed = false;
    for (var i = 0; i < rbgEd.mask.length; i++) {
      if (rbgEd.mask[i] !== rbgEd.initialMask[i]) { changed = true; break; }
    }
    if (!changed) {
      showToast('Masker sudah sama dengan hasil awal.', 'info');
      return;
    }
    var fullBounds = { x0: 0, y0: 0, x1: rbgEd.width - 1, y1: rbgEd.height - 1 };
    var beforePatch = rbgEd.math.captureMaskPatch(rbgEd.mask, rbgEd.width, fullBounds);
    rbgEd.mask.set(rbgEd.initialMask);
    var afterPatch = rbgEd.math.captureMaskPatch(rbgEd.mask, rbgEd.width, fullBounds);
    rbgEdUpdateCompRegion(0, 0, rbgEd.width - 1, rbgEd.height - 1);
    rbgEdPushHistory(beforePatch, afterPatch);
    rbgEdScheduleDraw();
    showToast('Dikembalikan ke hasil awal (bisa Undo).', 'success');
  }

  function rbgEdFinishStroke() {
    if (!rbgEd.isDrawing) return;
    rbgEd.isDrawing = false;
    rbgEd.lastImgPt = null;
    if (rbgEd.strokeDirtyBounds && rbgEd.strokePrevMask && rbgEd.math) {
      var b = rbgEd.strokeDirtyBounds;
      var beforePatch = rbgEd.math.captureMaskPatch(rbgEd.strokePrevMask, rbgEd.width, b);
      var afterPatch = rbgEd.math.captureMaskPatch(rbgEd.mask, rbgEd.width, b);
      rbgEdPushHistory(beforePatch, afterPatch);
    }
    rbgEd.strokeDirtyBounds = null;
    rbgEd.strokePrevMask = null;
  }

  function rbgEdApplyBrushAt(imgX, imgY, isStart) {
    if (!rbgEd.math || !rbgEd.mask) return;
    if (!Number.isFinite(imgX) || !Number.isFinite(imgY)) return;
    var safeBrush = rbgEd.math.clamp(Number(rbgEd.brushSize) || 42, 4, 180);
    var safeSoft = rbgEd.math.clamp(Number(rbgEd.softness) || 0, 0, 1);
    var radius = Math.max(1.5, safeBrush * 0.5);
    var pts = (isStart || !rbgEd.lastImgPt)
      ? [{ x: imgX, y: imgY }]
      : rbgEd.math.interpolateStrokePoints(rbgEd.lastImgPt, { x: imgX, y: imgY }, radius, false);
    rbgEd.lastImgPt = { x: imgX, y: imgY };

    var batchBounds = null;
    for (var i = 0; i < pts.length; i++) {
      var hit = rbgEd.math.applyBrushStampToMask(
        rbgEd.mask,
        rbgEd.width,
        rbgEd.height,
        pts[i].x,
        pts[i].y,
        radius,
        rbgEd.tool === 'erase' ? 'erase' : 'restore',
        safeSoft,
        1.0
      );
      batchBounds = rbgEd.math.unionBounds(batchBounds, hit);
    }

    if (batchBounds) {
      rbgEd.strokeDirtyBounds = rbgEd.math.unionBounds(rbgEd.strokeDirtyBounds, batchBounds);
      rbgEdUpdateCompRegion(batchBounds.x0, batchBounds.y0, batchBounds.x1, batchBounds.y1);
      rbgEdScheduleDraw();
    }
  }

  function rbgEdOnKeyDown(e) {
    var dlg = rbgEdEl('rbg-editor-dialog');
    if (!dlg || !dlg.open) return;
    var tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'select' || tag === 'textarea') return;

    var key = (e.key || '').toLowerCase();
    if ((e.ctrlKey || e.metaKey) && key === 'z') {
      e.preventDefault();
      if (e.shiftKey) rbgEdRedo();
      else rbgEdUndo();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && key === 'y') {
      e.preventDefault();
      rbgEdRedo();
      return;
    }
    if (key === ' ') {
      e.preventDefault();
      if (!rbgEd.spaceHeld) {
        rbgEd.spaceHeld = true;
        rbgEdSyncControls();
        rbgEdUpdateCursorVisual(0, 0, false);
      }
      return;
    }
    if (key === 'r' || key === 'b') {
      rbgEd.tool = 'restore';
      rbgEd.compareOriginal = false;
      rbgEdSyncControls();
      rbgEdScheduleDraw();
    } else if (key === 'e') {
      rbgEd.tool = 'erase';
      rbgEd.compareOriginal = false;
      rbgEdSyncControls();
      rbgEdScheduleDraw();
    } else if (key === 'h') {
      rbgEd.tool = 'pan';
      rbgEdSyncControls();
    } else if (key === '[') {
      rbgEd.brushSize = Math.max(4, rbgEd.brushSize - (rbgEd.brushSize > 30 ? 8 : 4));
      rbgEdSyncControls();
    } else if (key === ']') {
      rbgEd.brushSize = Math.min(180, rbgEd.brushSize + (rbgEd.brushSize >= 30 ? 8 : 4));
      rbgEdSyncControls();
    } else if (key === '0') {
      rbgEdFitView();
    }
  }

  function rbgEdOnKeyUp(e) {
    if ((e.key || '').toLowerCase() === ' ' && rbgEd.spaceHeld) {
      rbgEd.spaceHeld = false;
      rbgEdSyncControls();
    }
  }

  function rbgEdSaveAndClose() {
    if (rbgEd.isSaving || !rbgEd.result || !rbgEd.origRgba || !rbgEd.mask) return;
    rbgEdFinishStroke();
    rbgEd.isSaving = true;
    var saveBtn = rbgEdEl('rbg-ed-save');
    if (saveBtn) {
      saveBtn.disabled = true;
      saveBtn.textContent = 'Menyimpan…';
    }

    var bgSel = rbgEdEl('rbg-ed-export-bg');
    var bgColorInp = rbgEdEl('rbg-ed-export-color');
    var bgChoice = bgSel ? bgSel.value : 'transparent';
    var chosenBg = bgChoice === 'custom' ? (bgColorInp ? bgColorInp.value : '#6553e8') : bgChoice;
    var solidRgb = chosenBg !== 'transparent' ? rbgEdParseHex(chosenBg) : null;
    if (chosenBg !== 'transparent' && !solidRgb) {
      chosenBg = 'transparent';
    }

    var targetResult = rbgEd.result;
    var targetMime = (targetResult.outputFormat === 'webp') ? 'image/webp' : 'image/png';
    var savedMask = new Uint8Array(rbgEd.mask);
    var w = rbgEd.width;
    var h = rbgEd.height;
    var outCanvas = document.createElement('canvas');
    outCanvas.width = w;
    outCanvas.height = h;
    var outCtx = outCanvas.getContext('2d');
    var outImg = outCtx.createImageData(w, h);
    var dst = outImg.data;
    var src = rbgEd.origRgba;

    for (var i = 0; i < w * h; i++) {
      var p4 = i * 4;
      var aByte = savedMask[i];
      if (solidRgb) {
        var a = aByte / 255;
        var inv = 1 - a;
        dst[p4] = Math.round(src[p4] * a + solidRgb[0] * inv);
        dst[p4 + 1] = Math.round(src[p4 + 1] * a + solidRgb[1] * inv);
        dst[p4 + 2] = Math.round(src[p4 + 2] * a + solidRgb[2] * inv);
        dst[p4 + 3] = 255;
      } else {
        dst[p4] = aByte > 1 ? src[p4] : 0;
        dst[p4 + 1] = aByte > 1 ? src[p4 + 1] : 0;
        dst[p4 + 2] = aByte > 1 ? src[p4 + 2] : 0;
        dst[p4 + 3] = aByte;
      }
    }
    outCtx.putImageData(outImg, 0, 0);

    outCanvas.toBlob(function (blob) {
      rbgEd.isSaving = false;
      outCanvas.width = 0;
      outCanvas.height = 0;
      if (saveBtn) {
        saveBtn.disabled = false;
        saveBtn.textContent = 'Simpan Perubahan';
      }
      if (!blob) {
        showToast('Gagal menyimpan gambar hasil edit.', 'error');
        return;
      }
      if (targetResult.previewUrl) {
        try { URL.revokeObjectURL(targetResult.previewUrl); } catch (e) {}
      }
      targetResult.blob = blob;
      targetResult.previewUrl = URL.createObjectURL(blob);
      targetResult.alphaBytes = savedMask;
      targetResult.bgColor = chosenBg;
      targetResult.isTransparentCutout = !solidRgb;
      targetResult.editRevision = (targetResult.editRevision || 0) + 1;
      targetResult.shareUrl = '';
      targetResult.shareLinkData = null;
      targetResult.driveSaved = null;
      var baseNote = String(targetResult.note || 'Hapus Latar').replace(/\s*·\s*Diedit manual$/i, '').replace(/\s*·\s*Latar\s+#?[0-9a-fA-F]+/i, '').replace(/\s*·\s*Transparan PNG/i, '');
      targetResult.note = baseNote + (solidRgb ? (' · Latar ' + chosenBg) : ' · Transparan PNG') + ' · Diedit manual';

      renderResults();
      var dlg = rbgEdEl('rbg-editor-dialog');
      if (dlg && dlg.open && rbgEd.result === targetResult) dlg.close();
      showToast('Perubahan manual berhasil disimpan.', 'success');
    }, targetMime, 1.0);
  }

  function rbgEdCloseDialog() {
    rbgEdFinishStroke();
    rbgEd.spaceHeld = false;
    rbgEd.isPanning = false;
    rbgEd.activePointers.clear();
    var dlg = rbgEdEl('rbg-editor-dialog');
    if (dlg && dlg.open) dlg.close();
  }

  function wireRbgEditorEvents() {
    if (rbgEd.wired) return;
    rbgEd.wired = true;

    var dlg = rbgEdEl('rbg-editor-dialog');
    var stage = rbgEdEl('rbg-ed-stage');
    if (!dlg || !stage) return;

    rbgEdEl('rbg-ed-close').addEventListener('click', rbgEdCloseDialog);
    rbgEdEl('rbg-ed-save').addEventListener('click', rbgEdSaveAndClose);
    rbgEdEl('rbg-ed-undo').addEventListener('click', rbgEdUndo);
    rbgEdEl('rbg-ed-redo').addEventListener('click', rbgEdRedo);
    rbgEdEl('rbg-ed-reset').addEventListener('click', rbgEdResetToAi);
    rbgEdEl('rbg-ed-zoom-in').addEventListener('click', function () { rbgEdApplyZoomFactor(1.25); });
    rbgEdEl('rbg-ed-zoom-out').addEventListener('click', function () { rbgEdApplyZoomFactor(0.8); });
    rbgEdEl('rbg-ed-zoom-fit').addEventListener('click', rbgEdFitView);

    var tools = dlg.querySelectorAll('[data-rbg-tool]');
    for (var i = 0; i < tools.length; i++) {
      tools[i].addEventListener('click', function () {
        rbgEd.tool = this.getAttribute('data-rbg-tool') || 'restore';
        if (rbgEd.tool !== 'pan') rbgEd.compareOriginal = false;
        rbgEdSyncControls();
        rbgEdScheduleDraw();
      });
    }

    var bBtns = dlg.querySelectorAll('[data-rbg-backdrop]');
    for (var j = 0; j < bBtns.length; j++) {
      bBtns[j].addEventListener('click', function () {
        rbgEd.backdrop = this.getAttribute('data-rbg-backdrop') || 'checker';
        rbgEd.compareOriginal = false;
        rbgEdUpdateCompRegion(0, 0, rbgEd.width - 1, rbgEd.height - 1);
        rbgEdSyncControls();
        rbgEdScheduleDraw();
      });
    }

    rbgEdEl('rbg-ed-compare').addEventListener('click', function () {
      rbgEd.compareOriginal = !rbgEd.compareOriginal;
      rbgEdSyncControls();
      rbgEdScheduleDraw();
    });

    rbgEdEl('rbg-ed-brush-size').addEventListener('input', function () {
      var parsed = parseInt(this.value, 10);
      rbgEd.brushSize = Number.isFinite(parsed) ? Math.max(4, Math.min(180, parsed)) : 42;
      rbgEdSyncControls();
    });

    rbgEdEl('rbg-ed-softness').addEventListener('input', function () {
      var parsed = parseInt(this.value, 10);
      rbgEd.softness = Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) / 100 : 0.25;
      rbgEdSyncControls();
    });

    var exportSel = rbgEdEl('rbg-ed-export-bg');
    var exportColor = rbgEdEl('rbg-ed-export-color');
    exportSel.addEventListener('change', function () {
      exportColor.hidden = this.value !== 'custom';
    });

    stage.addEventListener('wheel', function (e) {
      e.preventDefault();
      var factor = e.deltaY < 0 ? 1.14 : 0.88;
      rbgEdApplyZoomFactor(factor, e.clientX, e.clientY);
    }, { passive: false });

    stage.addEventListener('pointerdown', function (e) {
      if (e.target && e.target.closest && e.target.closest('.rbg-editor-zoombar')) return;
      if (!rbgEd.math || !rbgEd.mask) return;
      stage.setPointerCapture(e.pointerId);
      rbgEd.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (rbgEd.activePointers.size === 2) {
        rbgEdFinishStroke();
        var pts = Array.from(rbgEd.activePointers.values());
        rbgEd.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        rbgEd.pinchStartZoom = rbgEd.zoom;
        rbgEd.pinchMidX = (pts[0].x + pts[1].x) * 0.5;
        rbgEd.pinchMidY = (pts[0].y + pts[1].y) * 0.5;
        rbgEd.panOrigX = rbgEd.panX;
        rbgEd.panOrigY = rbgEd.panY;
        return;
      }

      if (rbgEd.tool === 'pan' || rbgEd.spaceHeld || rbgEd.compareOriginal || e.button === 1 || e.button === 2) {
        rbgEd.isPanning = true;
        rbgEd.panStartX = e.clientX;
        rbgEd.panStartY = e.clientY;
        rbgEd.panOrigX = rbgEd.panX;
        rbgEd.panOrigY = rbgEd.panY;
        rbgEdSyncControls();
        rbgEdUpdateCursorVisual(e.clientX, e.clientY, false);
        return;
      }

      var rect = stage.getBoundingClientRect();
      var imgPt = rbgEd.math.stageToImagePoint(
        e.clientX - rect.left,
        e.clientY - rect.top,
        rect.width,
        rect.height,
        rbgEd.width,
        rbgEd.height,
        rbgEd.zoom,
        rbgEd.panX,
        rbgEd.panY
      );
      rbgEd.isDrawing = true;
      rbgEd.strokePrevMask = new Uint8ClampedArray(rbgEd.mask);
      rbgEd.strokeDirtyBounds = null;
      rbgEdApplyBrushAt(imgPt.x, imgPt.y, true);
      rbgEdUpdateCursorVisual(e.clientX, e.clientY, true);
    });

    stage.addEventListener('pointermove', function (e) {
      if (rbgEd.activePointers.has(e.pointerId)) {
        rbgEd.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (rbgEd.activePointers.size === 2 && rbgEd.math) {
        var pts = Array.from(rbgEd.activePointers.values());
        var dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y) || 1;
        var midX = (pts[0].x + pts[1].x) * 0.5;
        var midY = (pts[0].y + pts[1].y) * 0.5;
        rbgEd.zoom = rbgEd.math.clamp(rbgEd.pinchStartZoom * (dist / rbgEd.pinchStartDist), 0.08, 8);
        rbgEd.panX = rbgEd.panOrigX + (midX - rbgEd.pinchMidX);
        rbgEd.panY = rbgEd.panOrigY + (midY - rbgEd.pinchMidY);
        rbgEdScheduleDraw();
        return;
      }

      if (rbgEd.isPanning) {
        rbgEd.panX = rbgEd.panOrigX + (e.clientX - rbgEd.panStartX);
        rbgEd.panY = rbgEd.panOrigY + (e.clientY - rbgEd.panStartY);
        rbgEdScheduleDraw();
        return;
      }

      rbgEdUpdateCursorVisual(e.clientX, e.clientY, e.pointerType === 'mouse');

      if (rbgEd.isDrawing && rbgEd.math) {
        var rect = stage.getBoundingClientRect();
        var imgPt = rbgEd.math.stageToImagePoint(
          e.clientX - rect.left,
          e.clientY - rect.top,
          rect.width,
          rect.height,
          rbgEd.width,
          rbgEd.height,
          rbgEd.zoom,
          rbgEd.panX,
          rbgEd.panY
        );
        rbgEdApplyBrushAt(imgPt.x, imgPt.y, false);
      }
    });

    var endPointer = function (e) {
      rbgEd.activePointers.delete(e.pointerId);
      if (rbgEd.isPanning) {
        rbgEd.isPanning = false;
        rbgEdSyncControls();
      }
      rbgEdFinishStroke();
    };
    stage.addEventListener('pointerup', endPointer);
    stage.addEventListener('pointercancel', endPointer);
    stage.addEventListener('pointerleave', function () {
      rbgEdUpdateCursorVisual(0, 0, false);
    });
    stage.addEventListener('contextmenu', function (e) { e.preventDefault(); });

    dlg.addEventListener('close', function () {
      window.removeEventListener('keydown', rbgEdOnKeyDown);
      window.removeEventListener('keyup', rbgEdOnKeyUp);
      window.removeEventListener('resize', rbgEdScheduleDraw);
      if (rbgEd.rafId) {
        cancelAnimationFrame(rbgEd.rafId);
        rbgEd.rafId = 0;
      }
      rbgEd.spaceHeld = false;
      rbgEd.isDrawing = false;
      rbgEd.isPanning = false;
      rbgEd.activePointers.clear();
      rbgEd.undoStack = [];
      rbgEd.redoStack = [];
      rbgEd.strokePrevMask = null;
      rbgEd.strokeDirtyBounds = null;
      rbgEd.origRgba = null;
      rbgEd.mask = null;
      rbgEd.initialMask = null;
      rbgEd.compImageData = null;
      if (rbgEd.origCanvas) { rbgEd.origCanvas.width = 0; rbgEd.origCanvas.height = 0; rbgEd.origCanvas = null; }
      if (rbgEd.compCanvas) { rbgEd.compCanvas.width = 0; rbgEd.compCanvas.height = 0; rbgEd.compCanvas = null; rbgEd.compCtx = null; }
      rbgEd.result = null;
    });
  }

  async function openRbgCutoutEditor(result) {
    var dlg = rbgEdEl('rbg-editor-dialog');
    var loading = rbgEdEl('rbg-ed-loading');
    if (!dlg) {
      showToast('Dialog editor manual belum tersedia di halaman ini.', 'error');
      return;
    }

    wireRbgEditorEvents();
    rbgEd.result = result;
    rbgEd.undoStack = [];
    rbgEd.redoStack = [];
    rbgEd.isDirty = false;
    rbgEd.compareOriginal = false;
    rbgEd.tool = 'restore';
    rbgEd.backdrop = 'checker';

    var subtitle = rbgEdEl('rbg-editor-subtitle');
    if (subtitle) subtitle.textContent = (result.sourceName || result.filename) + ' — usap untuk pulihkan atau hapus bagian yang kurang rapi';

    var exportSel = rbgEdEl('rbg-ed-export-bg');
    var exportColor = rbgEdEl('rbg-ed-export-color');
    if (exportSel && exportColor) {
      var bg = result.bgColor || 'transparent';
      if (bg === 'transparent' || bg === '#ffffff' || bg === '#000000') {
        exportSel.value = bg;
        exportColor.hidden = true;
      } else {
        exportSel.value = 'custom';
        exportColor.value = bg;
        exportColor.hidden = false;
      }
    }

    if (loading) loading.hidden = false;
    if (!dlg.open) dlg.showModal();
    window.addEventListener('keydown', rbgEdOnKeyDown);
    window.addEventListener('keyup', rbgEdOnKeyUp);
    window.addEventListener('resize', rbgEdScheduleDraw);

    try {
      var mathMod = await loadRbgEditorMath();
      rbgEd.math = mathMod;

      var cutBitmap = await createImageBitmap(result.blob, { imageOrientation: 'from-image' });
      var w = cutBitmap.width;
      var h = cutBitmap.height;
      if (!w || !h || w * h > 16000000) {
        try { cutBitmap.close(); } catch (e) {}
        throw new Error('Resolusi gambar terlalu besar untuk editor manual (maksimal 16 MP).');
      }
      rbgEd.width = w;
      rbgEd.height = h;
      rbgEd.maxHistory = (w * h > 3500000) ? 14 : 28;

      // Read original photo aligned to exact cutout dimensions
      var origCanvas = document.createElement('canvas');
      origCanvas.width = w;
      origCanvas.height = h;
      var origCtx = origCanvas.getContext('2d', { willReadFrequently: true });
      if (result.originalFile) {
        var origFile = await resolveSnapshotFile(result.originalFile);
        var origDrawn = false;
        try {
          var origBitmap;
          try {
            origBitmap = await createImageBitmap(origFile, { imageOrientation: 'from-image' });
          } catch (optErr) {
            origBitmap = await createImageBitmap(origFile);
          }
          origCtx.imageSmoothingEnabled = true;
          origCtx.imageSmoothingQuality = 'high';
          origCtx.drawImage(origBitmap, 0, 0, w, h);
          origBitmap.close();
          origDrawn = true;
        } catch (bmpErr) {
          var tmpObjUrl = '';
          try {
            tmpObjUrl = URL.createObjectURL(origFile);
            var fallbackImg = await loadImageFromUrl(tmpObjUrl);
            origCtx.imageSmoothingEnabled = true;
            origCtx.imageSmoothingQuality = 'high';
            origCtx.drawImage(fallbackImg, 0, 0, w, h);
            origDrawn = true;
          } finally {
            if (tmpObjUrl) { try { URL.revokeObjectURL(tmpObjUrl); } catch (e) {} }
          }
        }
        if (!origDrawn) origCtx.drawImage(cutBitmap, 0, 0, w, h);
      } else {
        origCtx.drawImage(cutBitmap, 0, 0, w, h);
      }
      var origData = origCtx.getImageData(0, 0, w, h);
      rbgEd.origRgba = new Uint8ClampedArray(origData.data);
      rbgEd.origCanvas = origCanvas;

      // Obtain exact single-channel alpha mask
      var mask = new Uint8ClampedArray(w * h);
      if (result.alphaBytes && result.alphaBytes.length === w * h) {
        mask.set(result.alphaBytes);
      } else {
        var tmpCanvas = document.createElement('canvas');
        tmpCanvas.width = w;
        tmpCanvas.height = h;
        var tmpCtx = tmpCanvas.getContext('2d', { willReadFrequently: true });
        tmpCtx.drawImage(cutBitmap, 0, 0, w, h);
        var cutPx = tmpCtx.getImageData(0, 0, w, h).data;
        for (var i = 0; i < w * h; i++) {
          mask[i] = cutPx[i * 4 + 3];
        }
      }
      cutBitmap.close();

      rbgEd.mask = mask;
      if (!result.initialAlphaBytes || result.initialAlphaBytes.length !== w * h) {
        result.initialAlphaBytes = new Uint8Array(mask);
      }
      rbgEd.initialMask = new Uint8ClampedArray(result.initialAlphaBytes);

      // Prepare live composite buffer
      var compCanvas = document.createElement('canvas');
      compCanvas.width = w;
      compCanvas.height = h;
      var compCtx = compCanvas.getContext('2d');
      rbgEd.compCanvas = compCanvas;
      rbgEd.compCtx = compCtx;
      rbgEd.compImageData = compCtx.createImageData(w, h);
      rbgEdUpdateCompRegion(0, 0, w - 1, h - 1);

      // Default brush size proportional to photo dimension
      rbgEd.brushSize = Math.round(mathMod.clamp(Math.min(w, h) * 0.045, 16, 84));
      rbgEdSyncControls();
      rbgEdFitView();
      var restoreBtn = rbgEdEl('rbg-ed-tool-restore');
      if (restoreBtn && typeof restoreBtn.focus === 'function') {
        try { restoreBtn.focus({ preventScroll: true }); } catch (e) {}
      }
    } catch (err) {
      showToast('Gagal membuka editor manual: ' + (err && err.message ? err.message : 'Coba lagi.'), 'error');
      rbgEdCloseDialog();
    } finally {
      if (loading) loading.hidden = true;
    }
  }

})();
