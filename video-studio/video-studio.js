(function () {
  'use strict';

  var THEME_KEY = 'aliRafqiFileStudio.theme.v1';
  var MAX_VIDEO_BYTES = 250 * 1024 * 1024;
  var MAX_IMAGE_BYTES = 40 * 1024 * 1024;
  var MAX_AUDIO_BYTES = 120 * 1024 * 1024;
  var MAX_CLIPS = 12;
  var IMAGE_MAX_TIMELINE_DUR = 60;
  var DEFAULT_IMAGE_DUR = 4;

  var ALLOWED_VIDEO_EXT = ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv'];
  var ALLOWED_IMAGE_EXT = ['jpg', 'jpeg', 'png', 'webp'];
  var ALLOWED_AUDIO_EXT = ['mp3', 'wav', 'm4a', 'aac', 'ogg', 'flac', 'webm'];

  var TRANSITION_SHORT_NAMES = {
    crossfade: 'Fade',
    slide: 'Slide',
    zoom: 'Zoom',
    wipe: 'Wipe',
    'fade-black': 'Gelap'
  };

  var state = {
    clips: [],
    selectedClipId: null,
    music: null, // { name, file, objectUrl, duration, trimStart, trimEnd, audioBuffer, volume, offset, loop }
    trackOrder: ['video', 'audio'], // ['video', 'audio'] or ['audio', 'video']
    activeExportModal: null, // null | 'video' | 'mp3'
    currentTime: 0,
    totalDuration: 0,
    segments: [],
    playing: false,
    processing: false,
    zoomPxPerSec: 90,
    aspectRatio: '16:9',
    fitMode: 'contain',
    filterPreset: 'none',
    brightness: 100,
    contrast: 100,
    saturate: 100,
    overlayText: '',
    overlayPos: 'bottom',
    overlaySize: 28,
    overlayColor: '#ffffff',
    keepAudioDuringSpeed: true,
    preservePitch: true,
    compressionPreset: 'balanced',
    preserveAudioQuality: true,
    rafId: null,
    lastTickMs: 0,
    seekRenderToken: 0,
    lastExportUrl: ''
  };

  var dragOp = null;

  var audioEngine = {
    ctx: null,
    masterGain: null,
    musicNode: null,
    musicGain: null
  };

  function $(id) {
    return document.getElementById(id);
  }

  function clamp(val, min, max) {
    var num = Number(val);
    if (!Number.isFinite(num)) return min;
    return Math.min(max, Math.max(min, num));
  }

  function easeInOutCubic(t) {
    var x = clamp(t, 0, 1);
    return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
  }

  function sanitizeText(raw, maxLen) {
    return String(raw || '')
      .replace(/[\u0000-\u001F\u007F]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxLen || 80);
  }

  function formatTime(sec) {
    var safe = Math.max(0, Number(sec) || 0);
    var mins = Math.floor(safe / 60);
    var secs = Math.floor(safe % 60);
    var tenths = Math.floor((safe * 10) % 10);
    return (mins < 10 ? '0' : '') + mins + ':' + (secs < 10 ? '0' : '') + secs + '.' + tenths;
  }

  function formatBytes(bytes) {
    if (!bytes) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB'];
    var idx = Math.floor(Math.log(bytes) / Math.log(1024));
    idx = clamp(idx, 0, units.length - 1);
    return (bytes / Math.pow(1024, idx)).toFixed(idx === 0 ? 0 : 1) + ' ' + units[idx];
  }

  function validateMediaFile(file, kind) {
    if (!file || typeof file.name !== 'string') {
      return { ok: false, reason: 'File tidak valid.' };
    }
    var name = file.name.trim();
    if (!name || name.length > 220) {
      return { ok: false, reason: 'Nama file tidak valid.' };
    }
    if (/[/\\<>:"|?*\u0000-\u001F]/.test(name) && !/^[^/\\]+$/.test(name)) {
      return { ok: false, reason: 'Nama file mengandung karakter path tidak aman.' };
    }
    var dot = name.lastIndexOf('.');
    var ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    var allowExt = kind === 'video' ? ALLOWED_VIDEO_EXT : kind === 'image' ? ALLOWED_IMAGE_EXT : ALLOWED_AUDIO_EXT;
    if (allowExt.indexOf(ext) === -1) {
      return { ok: false, reason: 'Format .' + (ext || '?') + ' tidak didukung untuk ' + kind + '.' };
    }
    var mime = String(file.type || '').toLowerCase();
    if (mime) {
      var mimeOk = kind === 'video'
        ? mime.indexOf('video/') === 0
        : kind === 'image'
          ? (mime === 'image/jpeg' || mime === 'image/png' || mime === 'image/webp')
          : (mime.indexOf('audio/') === 0 || mime === 'video/webm' || mime === 'video/mp4');
      if (!mimeOk) {
        return { ok: false, reason: 'Tipe file tidak cocok dengan ' + kind + '.' };
      }
    }
    var maxBytes = kind === 'video' ? MAX_VIDEO_BYTES : kind === 'image' ? MAX_IMAGE_BYTES : MAX_AUDIO_BYTES;
    if (!file.size || file.size > maxBytes) {
      return { ok: false, reason: 'Ukuran file kosong atau melewati batas ' + Math.round(maxBytes / (1024 * 1024)) + ' MB.' };
    }
    return { ok: true, ext: ext };
  }

  function showToast(msg) {
    var toast = $('vs-toast');
    if (!toast) return;
    toast.textContent = msg;
    toast.hidden = false;
    clearTimeout(toast._timer);
    toast._timer = setTimeout(function () {
      toast.hidden = true;
    }, 3200);
  }

  function setStatus(msg) {
    var el = $('studio-status-msg');
    if (el) el.textContent = msg;
  }

  function syncThemeFromStorage() {
    var saved = 'light';
    try {
      saved = localStorage.getItem(THEME_KEY) || 'light';
    } catch (e) {}
    document.body.classList.toggle('dark-theme', saved === 'dark');
  }

  function toggleTheme() {
    var isDark = document.body.classList.toggle('dark-theme');
    try {
      localStorage.setItem(THEME_KEY, isDark ? 'dark' : 'light');
    } catch (e) {}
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

  function updateDesktopAvailability() {
    var supported = isDesktopVideoStudioSupported();
    var block = $('vs-mobile-block');
    var app = $('vs-app');
    if (block) block.hidden = supported;
    if (app) app.hidden = !supported;
    if (!supported && state.playing) {
      pausePlayback();
    }
    return supported;
  }

  function getCanvasDims(aspect, maxHeight) {
    var h = Math.round(clamp(maxHeight || 720, 360, 1080) / 2) * 2;
    if (aspect === '9:16') return { width: Math.round((h * 9) / 16 / 2) * 2, height: h };
    if (aspect === '1:1') return { width: h, height: h };
    if (aspect === '4:5') return { width: Math.round((h * 4) / 5 / 2) * 2, height: h };
    return { width: Math.round((h * 16) / 9 / 2) * 2, height: h };
  }

  function getCompressionConfig() {
    var audioBps = state.preserveAudioQuality ? 256000 : 128000;
    var preset = state.compressionPreset;
    if (preset === 'high') return { videoBps: 4000000, audioBps: audioBps, maxHeight: 1080, label: '4 Mbps · 1080p' };
    if (preset === 'compact') return { videoBps: 900000, audioBps: audioBps, maxHeight: 720, label: '900 kbps · 720p' };
    if (preset === 'tiny') return { videoBps: 450000, audioBps: audioBps, maxHeight: 480, label: '450 kbps · 480p' };
    return { videoBps: 1800000, audioBps: audioBps, maxHeight: 720, label: '1.8 Mbps · 720p' };
  }

  function updateBitrateReadout() {
    var cfg = getCompressionConfig();
    var readout = $('bitrate-readout');
    if (readout) {
      var audioLabel = state.preserveAudioQuality ? '256 kbps jernih' : '128 kbps standar';
      readout.textContent = 'Video: ' + cfg.label + ' · Audio: ' + audioLabel;
    }
    var dims = getCanvasDims(state.aspectRatio, cfg.maxHeight);
    var meta = $('header-resolution-meta');
    if (meta) meta.textContent = state.aspectRatio + ' · ' + dims.width + '×' + dims.height;
    var previewCanvas = $('preview-canvas');
    if (previewCanvas) {
      var pDims = getCanvasDims(state.aspectRatio, 540);
      if (previewCanvas.width !== pDims.width || previewCanvas.height !== pDims.height) {
        previewCanvas.width = pDims.width;
        previewCanvas.height = pDims.height;
      }
    }
  }

  function buildFilterCss() {
    var b = clamp(state.brightness, 60, 150);
    var c = clamp(state.contrast, 60, 160);
    var s = clamp(state.saturate, 0, 180);
    var base = 'brightness(' + b + '%) contrast(' + c + '%) saturate(' + s + '%)';
    if (state.filterPreset === 'vivid') {
      return 'brightness(' + Math.min(160, b + 5) + '%) contrast(' + Math.min(170, c + 12) + '%) saturate(' + Math.min(200, s + 30) + '%)';
    }
    if (state.filterPreset === 'warm') return base + ' sepia(24%)';
    if (state.filterPreset === 'cinema') return 'brightness(' + b + '%) contrast(' + Math.min(170, c + 18) + '%) saturate(' + Math.max(0, s - 12) + '%)';
    if (state.filterPreset === 'bw') return 'brightness(' + b + '%) contrast(' + Math.min(170, c + 10) + '%) grayscale(100%)';
    if (state.filterPreset === 'vintage') return base + ' sepia(42%) hue-rotate(-8deg)';
    return base;
  }

  function getClipActiveDuration(clip) {
    var dur = Math.max(0.25, clip.duration || 0.25);
    var speed = clip.kind === 'image' ? 1 : clamp(clip.speed, 0.25, 3);
    var minSrcSpan = 0.25 * speed;
    var start = clamp(clip.trimStart, 0, Math.max(0, dur - minSrcSpan));
    var end = clamp(clip.trimEnd, Math.min(dur, start + minSrcSpan), dur);
    return Math.max(0.25, (end - start) / speed);
  }

  function getMusicPlayableWindow(music) {
    if (!music) return { trimStart: 0, trimEnd: 0, span: 0 };
    var dur = Math.max(0.25, music.duration || 0.25);
    var trimStart = clamp(music.trimStart || 0, 0, Math.max(0, dur - 0.25));
    var trimEnd = clamp(music.trimEnd != null ? music.trimEnd : dur, Math.min(dur, trimStart + 0.25), dur);
    return {
      trimStart: trimStart,
      trimEnd: trimEnd,
      span: Math.max(0.25, trimEnd - trimStart)
    };
  }

  function getAppendStartTime(clips) {
    if (!clips.length) return 0;
    var last = clips[clips.length - 1];
    var lastStart = Number.isFinite(last.startTime) ? last.startTime : 0;
    var lastDur = getClipActiveDuration(last);
    var nextTrans = clamp(last.transitionDuration, 0, Math.min(2, lastDur * 0.45));
    return Math.max(0, lastStart + lastDur - nextTrans);
  }

  function resolveClipsAfterDrag(movedClipId) {
    if (!state.clips.length) return;
    var items = state.clips.map(function (clip, idx) {
      return {
        clip: clip,
        idx: idx,
        start: Math.max(0, Number.isFinite(clip.startTime) ? clip.startTime : 0),
        active: getClipActiveDuration(clip)
      };
    });

    items.sort(function (a, b) {
      if (Math.abs(a.start - b.start) > 0.001) return a.start - b.start;
      if (movedClipId && a.clip.id === movedClipId) return -1;
      if (movedClipId && b.clip.id === movedClipId) return 1;
      return a.idx - b.idx;
    });

    var minNextStart = 0;
    var ordered = [];
    for (var i = 0; i < items.length; i++) {
      var entry = items[i];
      var start = Math.max(minNextStart, entry.start);
      entry.clip.startTime = start;
      ordered.push(entry.clip);

      var allowOverlap = 0;
      if (i < items.length - 1) {
        allowOverlap = Math.min(
          clamp(entry.clip.transitionDuration, 0, 2),
          entry.active * 0.45,
          items[i + 1].active * 0.45
        );
      }
      minNextStart = Math.max(0, start + entry.active - allowOverlap);
    }
    state.clips = ordered;
  }

  function renderTrackOrder() {
    var orderStr = state.trackOrder.join(',');
    var headers = $('track-headers');
    var canvas = $('tracks-canvas');
    if (headers) {
      headers.setAttribute('data-track-order', orderStr);
      var corner = headers.querySelector('.vs-ruler-corner');
      var lblVideo = $('track-label-video');
      var lblAudio = $('track-label-audio');
      if (corner && lblVideo && lblAudio) {
        headers.replaceChildren(
          corner,
          state.trackOrder[0] === 'video' ? lblVideo : lblAudio,
          state.trackOrder[1] === 'video' ? lblVideo : lblAudio
        );
      }
    }
    if (canvas) {
      canvas.setAttribute('data-track-order', orderStr);
      var ruler = $('timeline-ruler');
      var vLane = $('video-track-lane');
      var aLane = $('audio-track-lane');
      var playhead = $('timeline-playhead');
      if (ruler && vLane && aLane && playhead) {
        canvas.replaceChildren(
          ruler,
          state.trackOrder[0] === 'video' ? vLane : aLane,
          state.trackOrder[1] === 'video' ? vLane : aLane,
          playhead
        );
      }
    }
  }

  function recomputeTimeline() {
    var segments = [];
    var cursor = 0;
    var maxEnd = 0;

    for (var i = 0; i < state.clips.length; i++) {
      var clip = state.clips[i];
      var activeDur = getClipActiveDuration(clip);
      var start = Number.isFinite(clip.startTime) ? Math.max(0, clip.startTime) : cursor;
      clip.startTime = start;
      var end = start + activeDur;
      if (end > maxEnd) maxEnd = end;

      var effTrans = 0;
      if (i < state.clips.length - 1) {
        var nextClip = state.clips[i + 1];
        var nextDur = getClipActiveDuration(nextClip);
        var maxAllowed = Math.min(clamp(clip.transitionDuration, 0, 2), activeDur * 0.45, nextDur * 0.45);
        if (Number.isFinite(nextClip.startTime)) {
          var gap = Math.max(0, nextClip.startTime) - end;
          if (gap <= 0.02) {
            effTrans = Math.min(maxAllowed, Math.max(0, -gap));
          }
        } else {
          effTrans = maxAllowed;
        }
      }

      segments.push({
        clipIndex: i,
        clip: clip,
        timelineStart: start,
        timelineEnd: end,
        activeDuration: activeDur,
        effectiveTransition: effTrans
      });
      cursor = end - effTrans;
    }

    state.segments = segments;
    state.totalDuration = maxEnd;
    state.currentTime = clamp(state.currentTime, 0, state.totalDuration);

    var headerCount = $('header-clip-count');
    if (headerCount) headerCount.textContent = state.clips.length + ' klip';
    var emptyOverlay = $('empty-stage-overlay');
    if (emptyOverlay) emptyOverlay.hidden = state.clips.length > 0;
    var totalEl = $('timecode-total');
    if (totalEl) totalEl.textContent = formatTime(state.totalDuration);

    var musicOffsetRange = $('music-offset-range');
    if (musicOffsetRange) {
      var nextMax = Math.max(60, Math.ceil(state.totalDuration));
      musicOffsetRange.max = String(nextMax);
      if (state.music && state.music.offset > nextMax) {
        state.music.offset = nextMax;
        musicOffsetRange.value = String(nextMax);
        if ($('music-offset-out')) $('music-offset-out').textContent = nextMax.toFixed(1) + 's';
      }
    }

    renderMediaBin();
    renderTrackOrder();
    renderTimeline();
    updateInspectorUI();
    refreshExportModalMeta();
  }

  function sampleTimelineAt(t) {
    var segs = state.segments;
    if (!segs.length) return null;
    var clampedT = clamp(t, 0, state.totalDuration);

    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      if (clampedT < seg.timelineStart - 0.0005) {
        return null;
      }

      var isLast = i === segs.length - 1;
      var overlap = seg.effectiveTransition;
      var transStart = seg.timelineEnd - overlap;

      if (clampedT <= seg.timelineEnd + 0.0005 || isLast) {
        if (clampedT > seg.timelineEnd + 0.0005) return null;
        var elapsed = clamp(clampedT - seg.timelineStart, 0, seg.activeDuration);
        var srcTime = clamp(seg.clip.trimStart + elapsed * seg.clip.speed, seg.clip.trimStart, seg.clip.trimEnd);

        if (!isLast && overlap > 0.001 && clampedT >= transStart) {
          var nextSeg = segs[i + 1];
          var linear = clamp((clampedT - transStart) / overlap, 0, 1);
          var nextElapsed = clamp(clampedT - nextSeg.timelineStart, 0, nextSeg.activeDuration);
          var nextSrc = clamp(nextSeg.clip.trimStart + nextElapsed * nextSeg.clip.speed, nextSeg.clip.trimStart, nextSeg.clip.trimEnd);
          return {
            clipIndex: i,
            clip: seg.clip,
            sourceTime: srcTime,
            inTransition: true,
            nextClip: nextSeg.clip,
            nextSourceTime: nextSrc,
            transitionKind: seg.clip.transitionOut || 'crossfade',
            progress: linear,
            eased: easeInOutCubic(linear)
          };
        }

        return {
          clipIndex: i,
          clip: seg.clip,
          sourceTime: srcTime,
          inTransition: false,
          nextClip: null,
          nextSourceTime: 0,
          transitionKind: seg.clip.transitionOut || 'crossfade',
          progress: 0,
          eased: 0
        };
      }
    }
    return null;
  }

  function getSelectedClip() {
    for (var i = 0; i < state.clips.length; i++) {
      if (state.clips[i].id === state.selectedClipId) return state.clips[i];
    }
    return state.clips[0] || null;
  }

  function selectClip(clipId) {
    state.selectedClipId = clipId;
    renderMediaBin();
    renderTimeline();
    updateInspectorUI();
  }

  function getSelectedClipIndex() {
    var sel = getSelectedClip();
    return sel ? state.clips.indexOf(sel) : -1;
  }

  function drawTransformedClip(ctx, clip, dstW, dstH) {
    var isImg = clip.kind === 'image';
    var el = isImg ? clip.imageEl : clip.videoEl;
    var natW = isImg ? (el && el.naturalWidth) : (el && el.videoWidth);
    var natH = isImg ? (el && el.naturalHeight) : (el && el.videoHeight);
    if (!el || !natW || !natH) return;

    var rot = (clip.rotation || 0) % 360;
    var rotated = rot === 90 || rot === 270;
    var srcW = rotated ? natH : natW;
    var srcH = rotated ? natW : natH;

    var scale = state.fitMode === 'cover'
      ? Math.max(dstW / srcW, dstH / srcH)
      : Math.min(dstW / srcW, dstH / srcH);

    var drawW = natW * scale;
    var drawH = natH * scale;

    ctx.save();
    ctx.translate(dstW / 2, dstH / 2);
    if (rot) ctx.rotate((rot * Math.PI) / 180);
    if (clip.flipH) ctx.scale(-1, 1);
    ctx.drawImage(el, -drawW / 2, -drawH / 2, drawW, drawH);
    ctx.restore();
  }

  function renderSampleToCanvas(canvas, sample) {
    if (!canvas) return;
    var ctx = canvas.getContext('2d');
    if (!ctx) return;
    var w = canvas.width;
    var h = canvas.height;

    ctx.save();
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);

    if (!sample) {
      ctx.restore();
      return;
    }

    ctx.filter = buildFilterCss();

    if (!sample.inTransition || !sample.nextClip) {
      drawTransformedClip(ctx, sample.clip, w, h);
    } else {
      var p = sample.eased;
      var kind = sample.transitionKind;

      if (kind === 'crossfade') {
        ctx.save();
        ctx.globalAlpha = 1 - p;
        drawTransformedClip(ctx, sample.clip, w, h);
        ctx.restore();

        ctx.save();
        ctx.globalAlpha = p;
        drawTransformedClip(ctx, sample.nextClip, w, h);
        ctx.restore();
      } else if (kind === 'slide') {
        ctx.save();
        ctx.translate(-p * w, 0);
        drawTransformedClip(ctx, sample.clip, w, h);
        ctx.restore();

        ctx.save();
        ctx.translate((1 - p) * w, 0);
        drawTransformedClip(ctx, sample.nextClip, w, h);
        ctx.restore();
      } else if (kind === 'zoom') {
        var outScale = 1 + p * 0.28;
        ctx.save();
        ctx.globalAlpha = 1 - p;
        ctx.translate(w / 2, h / 2);
        ctx.scale(outScale, outScale);
        ctx.translate(-w / 2, -h / 2);
        drawTransformedClip(ctx, sample.clip, w, h);
        ctx.restore();

        var inScale = 0.85 + p * 0.15;
        ctx.save();
        ctx.globalAlpha = p;
        ctx.translate(w / 2, h / 2);
        ctx.scale(inScale, inScale);
        ctx.translate(-w / 2, -h / 2);
        drawTransformedClip(ctx, sample.nextClip, w, h);
        ctx.restore();
      } else if (kind === 'wipe') {
        drawTransformedClip(ctx, sample.clip, w, h);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, w * p, h);
        ctx.clip();
        drawTransformedClip(ctx, sample.nextClip, w, h);
        ctx.restore();
      } else if (kind === 'fade-black') {
        if (p < 0.5) {
          ctx.save();
          ctx.globalAlpha = 1 - p * 2;
          drawTransformedClip(ctx, sample.clip, w, h);
          ctx.restore();
        } else {
          ctx.save();
          ctx.globalAlpha = (p - 0.5) * 2;
          drawTransformedClip(ctx, sample.nextClip, w, h);
          ctx.restore();
        }
      }
    }

    ctx.filter = 'none';

    // Draw sanitized text overlay
    var overlay = sanitizeText(state.overlayText, 80);
    if (overlay) {
      var fontSize = Math.round(clamp(state.overlaySize, 16, 56) * (h / 540));
      ctx.font = '700 ' + fontSize + 'px Manrope, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      var textY = h * 0.86;
      if (state.overlayPos === 'top') textY = h * 0.14;
      else if (state.overlayPos === 'center') textY = h * 0.5;

      var metrics = ctx.measureText(overlay);
      var padX = Math.max(14, fontSize * 0.55);
      var padY = Math.max(8, fontSize * 0.35);
      ctx.fillStyle = 'rgba(17, 16, 29, 0.58)';
      ctx.fillRect(
        (w - metrics.width) / 2 - padX,
        textY - fontSize / 2 - padY / 2,
        metrics.width + padX * 2,
        fontSize + padY
      );
      ctx.fillStyle = state.overlayColor || '#ffffff';
      ctx.fillText(overlay, w / 2, textY, w - 40);
    }

    ctx.restore();
  }

  function seekVideoElement(video, targetTime) {
    return new Promise(function (resolve) {
      if (!video) return resolve();
      var clamped = clamp(targetTime, 0, Math.max(0, (video.duration || 0) - 0.02));
      if (Math.abs(video.currentTime - clamped) < 0.03) return resolve();
      var done = false;
      function finish() {
        if (done) return;
        done = true;
        video.removeEventListener('seeked', finish);
        resolve();
      }
      video.addEventListener('seeked', finish);
      setTimeout(finish, 260);
      try {
        video.currentTime = clamped;
      } catch (e) {
        finish();
      }
    });
  }

  async function renderPreviewAt(timeSec) {
    state.currentTime = clamp(timeSec, 0, state.totalDuration);
    updateTimecodeAndPlayhead();

    var sample = sampleTimelineAt(state.currentTime);
    var canvas = $('preview-canvas');
    if (!sample) {
      renderSampleToCanvas(canvas, null);
      return;
    }

    var token = ++state.seekRenderToken;
    var tasks = [];
    if (sample.clip && sample.clip.kind !== 'image' && sample.clip.videoEl) {
      tasks.push(seekVideoElement(sample.clip.videoEl, sample.sourceTime));
    }
    if (sample.inTransition && sample.nextClip && sample.nextClip.kind !== 'image' && sample.nextClip.videoEl) {
      tasks.push(seekVideoElement(sample.nextClip.videoEl, sample.nextSourceTime));
    }
    if (tasks.length) {
      await Promise.all(tasks);
      if (token !== state.seekRenderToken) return;
    }
    renderSampleToCanvas(canvas, sample);
  }

  function updateTimecodeAndPlayhead() {
    var formatted = formatTime(state.currentTime);
    var curEl = $('timecode-current');
    if (curEl) curEl.textContent = formatted;
    var badge = $('playhead-time-badge');
    if (badge) badge.textContent = formatted;
    var ph = $('timeline-playhead');
    if (ph) {
      var x = state.currentTime * state.zoomPxPerSec;
      ph.style.transform = 'translateX(' + x.toFixed(1) + 'px)';
    }
    var ruler = $('timeline-ruler');
    if (ruler && state.totalDuration > 0) {
      ruler.setAttribute('aria-valuenow', String(Math.round((state.currentTime / state.totalDuration) * 100)));
    }
  }

  function ensureAudioEngine() {
    if (audioEngine.ctx) {
      if (audioEngine.ctx.state === 'suspended') {
        audioEngine.ctx.resume().catch(function () {});
      }
      return audioEngine.ctx;
    }
    var AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    audioEngine.ctx = new AudioCtx();
    audioEngine.masterGain = audioEngine.ctx.createGain();
    audioEngine.masterGain.gain.value = 1;
    audioEngine.masterGain.connect(audioEngine.ctx.destination);
    return audioEngine.ctx;
  }

  function ensureClipAudioNodes(clip, ctx) {
    if (!ctx || clip.kind === 'image' || !clip.videoEl) return;
    if (!clip._mediaSource) {
      try {
        clip._mediaSource = ctx.createMediaElementSource(clip.videoEl);
        clip._clipGain = ctx.createGain();
        clip._mediaSource.connect(clip._clipGain);
        clip._clipGain.connect(audioEngine.masterGain);
      } catch (e) {}
    }
  }

  function stopAudioNodes() {
    state.clips.forEach(function (c) {
      if (c.videoEl) {
        try { c.videoEl.pause(); } catch (e) {}
      }
    });
    if (audioEngine.musicNode) {
      try { audioEngine.musicNode.stop(); } catch (e) {}
      try { audioEngine.musicNode.disconnect(); } catch (e) {}
      audioEngine.musicNode = null;
    }
  }

  function startMusicForPlayback(startTimelineSec, targetDestination, monitorGain) {
    if (!state.music || !state.music.audioBuffer || !audioEngine.ctx) return null;
    var ctx = audioEngine.ctx;
    var win = getMusicPlayableWindow(state.music);
    var musicStart = state.music.offset || 0;
    var rel = startTimelineSec - musicStart;
    if (!state.music.loop && rel >= win.span) {
      return null;
    }

    var src = ctx.createBufferSource();
    src.buffer = state.music.audioBuffer;
    src.loop = Boolean(state.music.loop);
    if (src.loop) {
      src.loopStart = win.trimStart;
      src.loopEnd = win.trimEnd;
    }
    var gain = ctx.createGain();
    gain.gain.value = clamp(state.music.volume, 0, 2);
    src.connect(gain);
    gain.connect(targetDestination);
    if (monitorGain) gain.connect(monitorGain);

    if (rel >= 0) {
      if (src.loop) {
        var bufOffset = win.trimStart + (rel % win.span);
        src.start(0, bufOffset);
      } else {
        var offsetInBuf = win.trimStart + rel;
        var remaining = Math.max(0.02, win.trimEnd - offsetInBuf);
        src.start(0, offsetInBuf, remaining);
      }
    } else {
      var delayWhen = ctx.currentTime + Math.abs(rel);
      if (src.loop) {
        src.start(delayWhen, win.trimStart);
      } else {
        src.start(delayWhen, win.trimStart, win.span);
      }
    }
    return src;
  }

  function togglePlayback() {
    if (!state.clips.length) {
      showToast('Tambahkan minimal 1 klip video terlebih dahulu.');
      return;
    }
    if (state.playing) {
      pausePlayback();
    } else {
      startPlayback();
    }
  }

  function pausePlayback() {
    state.playing = false;
    if (state.rafId) {
      cancelAnimationFrame(state.rafId);
      state.rafId = null;
    }
    stopAudioNodes();
    var btn = $('btn-play-pause');
    if (btn) btn.textContent = '▶';
    var app = $('vs-app');
    if (app) app.setAttribute('data-state', 'paused');
  }

  function startPlayback() {
    if (state.processing) return;
    if (state.currentTime >= state.totalDuration - 0.05) {
      state.currentTime = 0;
    }
    var ctx = ensureAudioEngine();
    if (audioEngine.masterGain) audioEngine.masterGain.gain.value = 1;
    state.clips.forEach(function (c) {
      ensureClipAudioNodes(c, ctx);
    });

    if (state.music && state.music.audioBuffer && ctx) {
      audioEngine.musicNode = startMusicForPlayback(state.currentTime, audioEngine.masterGain, null);
    }

    state.playing = true;
    state.lastTickMs = performance.now();
    var btn = $('btn-play-pause');
    if (btn) btn.textContent = '⏸';
    var app = $('vs-app');
    if (app) app.setAttribute('data-state', 'playing');

    function step(now) {
      if (!state.playing) return;
      var dt = Math.min(0.1, (now - state.lastTickMs) / 1000);
      state.lastTickMs = now;
      state.currentTime += dt;

      if (state.currentTime >= state.totalDuration) {
        state.currentTime = state.totalDuration;
        renderPreviewAt(state.currentTime);
        pausePlayback();
        return;
      }

      var sample = sampleTimelineAt(state.currentTime);
      syncPlayingVideos(sample);
      renderSampleToCanvas($('preview-canvas'), sample);
      updateTimecodeAndPlayhead();
      state.rafId = requestAnimationFrame(step);
    }

    state.rafId = requestAnimationFrame(step);
  }

  function syncPlayingVideos(sample) {
    var active = sample ? sample.clip : null;
    var next = sample && sample.inTransition ? sample.nextClip : null;

    state.clips.forEach(function (c) {
      if (c.kind === 'image' || !c.videoEl) return;
      var v = c.videoEl;
      if (c === active || c === next) {
        var target = c === active ? sample.sourceTime : sample.nextSourceTime;
        var shouldMute = !state.keepAudioDuringSpeed || c.muted;
        v.muted = false;
        v.playbackRate = clamp(c.speed, 0.25, 3);
        try { v.preservesPitch = Boolean(state.preservePitch); } catch (e) {}

        if (c._clipGain && audioEngine.ctx) {
          var gainVal = shouldMute ? 0 : clamp(c.volume, 0, 2);
          if (sample.inTransition) {
            gainVal *= (c === active ? (1 - sample.eased) : sample.eased);
          }
          c._clipGain.gain.setTargetAtTime(gainVal, audioEngine.ctx.currentTime, 0.02);
        }

        if (Math.abs(v.currentTime - target) > 0.28) {
          try { v.currentTime = target; } catch (e) {}
        }
        if (v.paused) {
          v.play().catch(function () {});
        }
      } else {
        if (!v.paused) v.pause();
        if (c._clipGain && audioEngine.ctx) {
          c._clipGain.gain.setTargetAtTime(0, audioEngine.ctx.currentTime, 0.02);
        }
      }
    });
  }

  function detectDroppedFileKind(file) {
    var name = String((file && file.name) || '');
    var dot = name.lastIndexOf('.');
    var ext = dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
    var mime = String((file && file.type) || '').toLowerCase();
    if (ALLOWED_IMAGE_EXT.indexOf(ext) !== -1 || mime.indexOf('image/') === 0) return 'image';
    if (ALLOWED_AUDIO_EXT.indexOf(ext) !== -1 || mime.indexOf('audio/') === 0) return 'audio';
    return 'video';
  }

  function loadImageClip(file) {
    return new Promise(function (resolve, reject) {
      var objectUrl = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var thumbUrl = '';
        try {
          var c = document.createElement('canvas');
          c.width = 160;
          c.height = 96;
          var cctx = c.getContext('2d');
          if (cctx && img.naturalWidth > 0) {
            cctx.drawImage(img, 0, 0, c.width, c.height);
            thumbUrl = c.toDataURL('image/jpeg', 0.8);
          }
        } catch (e) {}
        resolve({
          id: 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
          kind: 'image',
          name: sanitizeText(file.name, 90) || 'gambar.png',
          file: file,
          objectUrl: objectUrl,
          imageEl: img,
          videoEl: null,
          thumbUrl: thumbUrl || objectUrl,
          duration: IMAGE_MAX_TIMELINE_DUR,
          trimStart: 0,
          trimEnd: DEFAULT_IMAGE_DUR,
          speed: 1,
          muted: true,
          volume: 0,
          rotation: 0,
          flipH: false,
          transitionOut: 'crossfade',
          transitionDuration: 0.8
        });
      };
      img.onerror = function () {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Format gambar tidak dapat dibuka oleh browser.'));
      };
      img.src = objectUrl;
    });
  }

  async function addMediaFiles(fileList, forcedKind) {
    var files = fileList ? Array.prototype.slice.call(fileList) : [];
    if (!files.length) return;
    if (state.playing) pausePlayback();

    var added = 0;
    for (var i = 0; i < files.length; i++) {
      var file = files[i];
      var kind = forcedKind || detectDroppedFileKind(file);
      if (kind === 'audio') {
        await addAudioFile(file);
        continue;
      }
      if (state.clips.length >= MAX_CLIPS) {
        showToast('Maksimal ' + MAX_CLIPS + ' layer dalam satu timeline.');
        break;
      }
      var check = validateMediaFile(file, kind);
      if (!check.ok) {
        showToast(check.reason);
        continue;
      }
      try {
        var clip = kind === 'image' ? await loadImageClip(file) : await loadVideoClip(file);
        clip.startTime = getAppendStartTime(state.clips);
        state.clips.push(clip);
        state.selectedClipId = clip.id;
        added++;
      } catch (err) {
        showToast('Gagal memuat ' + file.name + ': ' + err.message);
      }
    }

    if (added > 0) {
      recomputeTimeline();
      await renderPreviewAt(state.currentTime);
      setStatus(added + ' layer media siap diedit.');
    }
  }

  function loadVideoClip(file) {
    return new Promise(function (resolve, reject) {
      var objectUrl = URL.createObjectURL(file);
      var video = document.createElement('video');
      video.src = objectUrl;
      video.preload = 'auto';
      video.playsInline = true;
      video.muted = true;

      var timer = setTimeout(function () {
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Waktu memuat metadata video habis.'));
      }, 15000);

      video.onloadedmetadata = function () {
        function handleMetaReady() {
          clearTimeout(timer);
          var dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 3;
          var thumbUrl = '';
          var finalized = false;

          function finalize() {
            if (finalized) return;
            finalized = true;
            resolve({
              id: 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7),
              kind: 'video',
              name: sanitizeText(file.name, 90) || 'video.mp4',
              file: file,
              objectUrl: objectUrl,
              imageEl: null,
              videoEl: video,
              thumbUrl: thumbUrl,
              duration: dur,
              trimStart: 0,
              trimEnd: dur,
              speed: 1,
              muted: false,
              volume: 1,
              rotation: 0,
              flipH: false,
              transitionOut: 'crossfade',
              transitionDuration: 0.8
            });
          }

          var thumbTimer = setTimeout(finalize, 1200);
          try {
            video.onseeked = function () {
              video.onseeked = null;
              clearTimeout(thumbTimer);
              try {
                var c = document.createElement('canvas');
                c.width = 160;
                c.height = 96;
                var cctx = c.getContext('2d');
                if (cctx && video.videoWidth > 0) {
                  cctx.drawImage(video, 0, 0, c.width, c.height);
                  thumbUrl = c.toDataURL('image/jpeg', 0.72);
                }
              } catch (e) {}
              finalize();
            };
            video.currentTime = Math.min(0.25, dur * 0.2);
          } catch (e) {
            clearTimeout(thumbTimer);
            finalize();
          }
        }

        if (!Number.isFinite(video.duration) || video.duration === Infinity) {
          var durTimer = setTimeout(handleMetaReady, 1500);
          video.ontimeupdate = function () {
            video.ontimeupdate = null;
            clearTimeout(durTimer);
            handleMetaReady();
          };
          try { video.currentTime = 1e6; } catch (e) { clearTimeout(durTimer); handleMetaReady(); }
        } else {
          handleMetaReady();
        }
      };

      video.onerror = function () {
        clearTimeout(timer);
        URL.revokeObjectURL(objectUrl);
        reject(new Error('Format video tidak dapat diputar oleh browser.'));
      };
    });
  }

  async function addAudioFile(file) {
    if (!file) return;
    var check = validateMediaFile(file, 'audio');
    if (!check.ok) {
      showToast(check.reason);
      return;
    }
    try {
      setStatus('Memuat & menganalisis trek audio...');
      var ctx = ensureAudioEngine();
      var buf = await file.arrayBuffer();
      var decoded = await ctx.decodeAudioData(buf.slice(0));
      if (state.music && state.music.objectUrl) {
        try { URL.revokeObjectURL(state.music.objectUrl); } catch (e) {}
      }
      state.music = {
        name: sanitizeText(file.name, 90) || 'audio.mp3',
        file: file,
        objectUrl: URL.createObjectURL(file),
        duration: decoded.duration,
        trimStart: 0,
        trimEnd: decoded.duration,
        audioBuffer: decoded,
        volume: clamp($('music-volume-range').value / 100, 0, 2),
        offset: clamp($('music-offset-range').value, 0, 600),
        loop: Boolean($('music-loop-toggle').checked)
      };
      $('audio-track-summary').textContent = state.music.name + ' (' + formatTime(decoded.duration) + ')';
      $('btn-remove-audio').disabled = false;
      renderTimeline();
      syncControlStates();
      setStatus('Audio latar "' + state.music.name + '" ditambahkan ke Audio 1.');
      showToast('Musik berhasil ditambahkan ke timeline.');
    } catch (err) {
      showToast('Gagal mendekode audio: ' + err.message);
      setStatus('Gagal membaca file audio.');
    }
  }

  function removeMusicTrack() {
    if (state.playing) pausePlayback();
    if (state.music && state.music.objectUrl) {
      try { URL.revokeObjectURL(state.music.objectUrl); } catch (e) {}
    }
    state.music = null;
    $('audio-track-summary').textContent = 'Belum ada audio tambahan dimuat.';
    $('btn-remove-audio').disabled = true;
    renderTimeline();
    syncControlStates();
    setStatus('Trek musik tambahan dihapus.');
  }

  function renderMediaBin() {
    var list = $('media-bin-list');
    if (!list) return;
    list.replaceChildren();

    state.clips.forEach(function (clip, idx) {
      var card = document.createElement('div');
      card.className = 'vs-clip-card' + (clip.id === state.selectedClipId ? ' is-selected' : '');

      var img = document.createElement('img');
      img.className = 'vs-clip-thumb';
      img.alt = clip.name;
      if (clip.thumbUrl) img.src = clip.thumbUrl;

      var info = document.createElement('div');
      info.className = 'vs-clip-info';
      var title = document.createElement('strong');
      title.textContent = (idx + 1) + '. ' + clip.name;
      var meta = document.createElement('span');
      meta.textContent = clip.kind === 'image'
        ? formatTime(getClipActiveDuration(clip)) + ' · Gambar'
        : formatTime(getClipActiveDuration(clip)) + ' · ' + clip.speed.toFixed(2) + 'x' + (clip.muted ? ' · Bisu' : '');
      info.appendChild(title);
      info.appendChild(meta);

      var acts = document.createElement('div');
      acts.className = 'vs-clip-actions';

      var pickBtn = document.createElement('button');
      pickBtn.type = 'button';
      pickBtn.className = 'vs-soft-btn vs-btn-xs';
      pickBtn.textContent = 'Pilih';
      pickBtn.setAttribute('aria-label', 'Pilih klip ' + clip.name);
      pickBtn.addEventListener('click', function () {
        selectClip(clip.id);
        var seg = state.segments[idx];
        if (seg && (state.currentTime < seg.timelineStart || state.currentTime > seg.timelineEnd)) {
          renderPreviewAt(seg.timelineStart + 0.01);
        }
      });

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.className = 'vs-danger-btn vs-btn-xs';
      delBtn.textContent = '×';
      delBtn.setAttribute('aria-label', 'Hapus klip ' + clip.name);
      delBtn.addEventListener('click', function () {
        deleteClipById(clip.id);
      });

      acts.appendChild(pickBtn);
      acts.appendChild(delBtn);

      card.appendChild(img);
      card.appendChild(info);
      card.appendChild(acts);
      list.appendChild(card);
    });
  }

  function updateTrimReadoutsUI(clip) {
    if (!clip) return;
    var durEl = $('inspector-clip-dur');
    if (durEl) durEl.textContent = formatTime(getClipActiveDuration(clip));
    var spanEl = $('inspector-clip-span');
    if (spanEl) {
      spanEl.textContent = clip.kind === 'image'
        ? 'Durasi ' + formatTime(getClipActiveDuration(clip))
        : formatTime(clip.trimStart) + ' – ' + formatTime(clip.trimEnd);
    }
  }

  function startClipEdgeDrag(downEvt, clip, seg, block, edge) {
    downEvt.preventDefault();
    downEvt.stopPropagation();
    if (state.playing) pausePlayback();
    selectClip(clip.id);

    var pxPerSec = state.zoomPxPerSec;
    var startX = downEvt.clientX;
    var origTrimStart = clip.trimStart;
    var origTrimEnd = clip.trimEnd;
    var origTimelineStart = seg.timelineStart;
    var origLeftPx = origTimelineStart * pxPerSec;
    var origVisualDur = Math.max(0.25, seg.activeDuration - seg.effectiveTransition);
    var origWidthPx = Math.max(44, origVisualDur * pxPerSec);
    var origRightPx = origLeftPx + origWidthPx;
    var speed = clip.kind === 'image' ? 1 : clamp(clip.speed, 0.25, 3);
    var minSrcSpan = 0.25 * speed;
    var maxDur = Math.max(minSrcSpan, clip.duration || 60);
    var subEl = block.querySelector('.vs-layer-body small');
    var handleEl = block.querySelector('.vs-layer-handle.is-' + edge);
    if (handleEl) handleEl.classList.add('is-active');

    var lastPreviewAt = 0;

    function onMove(ev) {
      var deltaTimelineSec = (ev.clientX - startX) / pxPerSec;
      var deltaSrc = deltaTimelineSec * speed;

      if (edge === 'left') {
        var nextTrimStart = clamp(origTrimStart + deltaSrc, 0, Math.max(0, origTrimEnd - minSrcSpan));
        var appliedTimelineShift = (nextTrimStart - origTrimStart) / speed;
        clip.trimStart = nextTrimStart;
        clip.startTime = Math.max(0, origTimelineStart + appliedTimelineShift);

        var newActive = getClipActiveDuration(clip);
        var newVisualDur = Math.max(0.25, newActive - seg.effectiveTransition);
        var newWidth = Math.max(44, newVisualDur * pxPerSec);
        var newLeft = Math.max(0, origRightPx - newWidth);
        block.style.left = newLeft.toFixed(1) + 'px';
        block.style.width = newWidth.toFixed(1) + 'px';
        if (subEl) {
          subEl.textContent = clip.kind === 'image'
            ? formatTime(newActive) + ' · Gambar'
            : formatTime(newActive) + ' · ' + clip.speed.toFixed(2) + 'x';
        }
        setStatus('Potong awal ' + clip.name + ': ' + formatTime(clip.trimStart) + ' (durasi ' + formatTime(newActive) + ')');
      } else {
        clip.trimEnd = clamp(origTrimEnd + deltaSrc, Math.min(maxDur, origTrimStart + minSrcSpan), maxDur);
        var activeR = getClipActiveDuration(clip);
        var visualR = Math.max(0.25, activeR - seg.effectiveTransition);
        var widthR = Math.max(44, visualR * pxPerSec);
        block.style.width = widthR.toFixed(1) + 'px';
        if (subEl) {
          subEl.textContent = clip.kind === 'image'
            ? formatTime(activeR) + ' · Gambar'
            : formatTime(activeR) + ' · ' + clip.speed.toFixed(2) + 'x';
        }
        setStatus('Potong akhir ' + clip.name + ': ' + formatTime(clip.trimEnd) + ' (durasi ' + formatTime(activeR) + ')');
      }

      updateTrimReadoutsUI(clip);
      var now = performance.now();
      if (clip.kind !== 'image' && clip.videoEl && now - lastPreviewAt > 65) {
        lastPreviewAt = now;
        var previewSrc = edge === 'left' ? clip.trimStart : Math.max(0, clip.trimEnd - 0.04);
        seekVideoElement(clip.videoEl, previewSrc).then(function () {
          renderSampleToCanvas($('preview-canvas'), {
            clipIndex: seg.clipIndex,
            clip: clip,
            sourceTime: previewSrc,
            inTransition: false,
            nextClip: null,
            nextSourceTime: 0,
            transitionKind: clip.transitionOut || 'crossfade',
            progress: 0,
            eased: 0
          });
        });
      }
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (handleEl) handleEl.classList.remove('is-active');
      dragOp = null;
      resolveClipsAfterDrag(clip.id);
      recomputeTimeline();
      renderPreviewAt(state.currentTime);
    }

    dragOp = true;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function startClipBodyDrag(downEvt, clip, seg, block, bodyEl) {
    if (downEvt.button !== 0) return;
    downEvt.preventDefault();
    downEvt.stopPropagation();
    if (state.playing) pausePlayback();

    var pxPerSec = state.zoomPxPerSec;
    var startX = downEvt.clientX;
    var startY = downEvt.clientY;
    var origStart = Number.isFinite(clip.startTime) ? clip.startTime : seg.timelineStart;
    var draggingActive = false;
    var wantsTrackSwap = false;
    var audioLane = $('audio-track-lane');

    function onMove(ev) {
      var dx = ev.clientX - startX;
      var dy = ev.clientY - startY;
      if (!draggingActive) {
        if (Math.hypot(dx, dy) < 4) return;
        draggingActive = true;
        dragOp = true;
        selectClip(clip.id);
        block.classList.add('is-dragging-layer');
        bodyEl.classList.add('is-grabbing');
      }

      var nextStart = Math.max(0, origStart + dx / pxPerSec);
      clip.startTime = nextStart;
      block.style.left = (nextStart * pxPerSec).toFixed(1) + 'px';

      var clampedDy = clamp(dy, -84, 84);
      block.style.transform = 'translateY(' + clampedDy.toFixed(1) + 'px)';

      if (audioLane) {
        var aRect = audioLane.getBoundingClientRect();
        wantsTrackSwap = ev.clientY >= aRect.top - 8 && ev.clientY <= aRect.bottom + 8;
        audioLane.classList.toggle('is-drop-target', wantsTrackSwap);
      }

      setStatus(wantsTrackSwap
        ? 'Lepas untuk menukar posisi trek Video 1 dengan Audio 1.'
        : 'Posisi layer ' + clip.name + ': ' + formatTime(nextStart));
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (audioLane) audioLane.classList.remove('is-drop-target');
      block.classList.remove('is-dragging-layer');
      bodyEl.classList.remove('is-grabbing');
      block.style.transform = '';
      dragOp = null;

      if (!draggingActive) {
        selectClip(clip.id);
        if (state.currentTime < seg.timelineStart || state.currentTime > seg.timelineEnd) {
          renderPreviewAt(seg.timelineStart + 0.01);
        }
        return;
      }

      block._suppressClickUntil = Date.now() + 180;
      if (wantsTrackSwap) {
        state.trackOrder = [state.trackOrder[1], state.trackOrder[0]];
      }
      resolveClipsAfterDrag(clip.id);
      recomputeTimeline();
      renderPreviewAt(state.currentTime);
      if (wantsTrackSwap) {
        setStatus('Posisi trek ditukar: ' + (state.trackOrder[0] === 'audio' ? 'Audio 1 di atas, Video 1 di bawah.' : 'Video 1 di atas, Audio 1 di bawah.'));
      }
    }

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function startAudioDrag(downEvt, mBlock, mode) {
    if (!state.music || downEvt.button !== 0) return;
    downEvt.preventDefault();
    downEvt.stopPropagation();
    if (state.playing) pausePlayback();

    var music = state.music;
    var win = getMusicPlayableWindow(music);
    var pxPerSec = state.zoomPxPerSec;
    var startX = downEvt.clientX;
    var startY = downEvt.clientY;
    var origTrimStart = win.trimStart;
    var origTrimEnd = win.trimEnd;
    var origOffset = music.offset || 0;
    var maxDur = Math.max(0.25, music.duration || 0.25);
    var subEl = mBlock.querySelector('.vs-audio-body small');
    var handleEl = mode === 'move' ? mBlock.querySelector('.vs-audio-body') : mBlock.querySelector('.vs-layer-handle.is-' + mode);
    if (handleEl) handleEl.classList.add(mode === 'move' ? 'is-grabbing' : 'is-active');
    if (mode === 'move') mBlock.classList.add('is-dragging-layer');

    var wantsTrackSwap = false;
    var videoLane = $('video-track-lane');

    function syncOffsetSlider(val) {
      var r = $('music-offset-range');
      if (r) {
        if (val > Number(r.max || 60)) r.max = String(Math.ceil(val + 10));
        r.value = val.toFixed(1);
      }
      if ($('music-offset-out')) $('music-offset-out').textContent = val.toFixed(1) + 's';
    }

    function onMove(ev) {
      var deltaSec = (ev.clientX - startX) / pxPerSec;
      if (mode === 'move') {
        music.offset = Math.max(0, origOffset + deltaSec);
        mBlock.style.left = (music.offset * pxPerSec).toFixed(1) + 'px';
        syncOffsetSlider(music.offset);

        var dy = ev.clientY - startY;
        var clampedDy = clamp(dy, -84, 84);
        mBlock.style.transform = 'translateY(' + clampedDy.toFixed(1) + 'px)';

        if (videoLane) {
          var vRect = videoLane.getBoundingClientRect();
          wantsTrackSwap = ev.clientY >= vRect.top - 8 && ev.clientY <= vRect.bottom + 8;
          videoLane.classList.toggle('is-drop-target', wantsTrackSwap);
        }

        setStatus(wantsTrackSwap
          ? 'Lepas untuk menukar posisi trek Audio 1 dengan Video 1.'
          : 'Posisi audio: ' + formatTime(music.offset));
      } else if (mode === 'left') {
        var nextStart = clamp(origTrimStart + deltaSec, 0, Math.max(0, origTrimEnd - 0.25));
        var appliedDelta = nextStart - origTrimStart;
        music.trimStart = nextStart;
        music.offset = Math.max(0, origOffset + appliedDelta);
        var spanL = Math.max(0.25, origTrimEnd - nextStart);
        mBlock.style.left = (music.offset * pxPerSec).toFixed(1) + 'px';
        mBlock.style.width = Math.max(48, spanL * pxPerSec).toFixed(1) + 'px';
        if (subEl) subEl.textContent = formatTime(spanL);
        syncOffsetSlider(music.offset);
        setStatus('Potong awal audio: ' + formatTime(music.trimStart) + ' (durasi ' + formatTime(spanL) + ')');
      } else {
        var nextEnd = clamp(origTrimEnd + deltaSec, Math.min(maxDur, origTrimStart + 0.25), maxDur);
        music.trimEnd = nextEnd;
        var spanR = Math.max(0.25, nextEnd - origTrimStart);
        mBlock.style.width = Math.max(48, spanR * pxPerSec).toFixed(1) + 'px';
        if (subEl) subEl.textContent = formatTime(spanR);
        setStatus('Potong akhir audio: ' + formatTime(music.trimEnd) + ' (durasi ' + formatTime(spanR) + ')');
      }
    }

    function onUp() {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (videoLane) videoLane.classList.remove('is-drop-target');
      if (handleEl) handleEl.classList.remove(mode === 'move' ? 'is-grabbing' : 'is-active');
      mBlock.classList.remove('is-dragging-layer');
      mBlock.style.transform = '';
      dragOp = null;

      if (mode === 'move' && wantsTrackSwap) {
        state.trackOrder = [state.trackOrder[1], state.trackOrder[0]];
        renderTrackOrder();
        setStatus('Posisi trek ditukar: ' + (state.trackOrder[0] === 'audio' ? 'Audio 1 di atas, Video 1 di bawah.' : 'Video 1 di atas, Audio 1 di bawah.'));
      }

      var finalWin = getMusicPlayableWindow(music);
      if ($('audio-track-summary')) {
        $('audio-track-summary').textContent = music.name + ' (' + formatTime(finalWin.span) + ')';
      }
      renderTimeline();
    }

    dragOp = true;
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }

  function renderTimeline() {
    var pxPerSec = state.zoomPxPerSec;
    var musicTail = state.music ? ((state.music.offset || 0) + getMusicPlayableWindow(state.music).span) : 0;
    var maxExtent = Math.max(state.totalDuration, musicTail);
    var totalWidth = Math.max(640, Math.ceil((maxExtent + 2) * pxPerSec));

    var tracksCanvas = $('tracks-canvas');
    if (tracksCanvas) tracksCanvas.style.width = totalWidth + 'px';

    // Ruler ticks
    var ruler = $('timeline-ruler');
    if (ruler) {
      ruler.replaceChildren();
      var stepSec = pxPerSec < 50 ? 2 : 1;
      var maxSec = Math.ceil(totalWidth / pxPerSec);
      for (var s = 0; s <= maxSec; s += stepSec) {
        var tick = document.createElement('div');
        tick.className = 'vs-ruler-tick';
        tick.style.left = (s * pxPerSec) + 'px';
        tick.textContent = formatTime(s).slice(0, 5);
        ruler.appendChild(tick);
      }
    }

    // Video 1 Track (Video & Image layers with edge trim + 2D horizontal/vertical drag)
    var vLane = $('video-track-lane');
    if (vLane) {
      vLane.replaceChildren();
      state.segments.forEach(function (seg, idx) {
        var clip = seg.clip;
        var left = seg.timelineStart * pxPerSec;
        var visualDur = Math.max(0.25, seg.activeDuration - seg.effectiveTransition);
        var width = Math.max(48, visualDur * pxPerSec);

        var block = document.createElement('div');
        block.setAttribute('role', 'button');
        block.tabIndex = 0;
        block.className = 'vs-timeline-clip'
          + (clip.kind === 'image' ? ' is-image' : '')
          + (clip.id === state.selectedClipId ? ' is-selected' : '');
        block.style.left = left.toFixed(1) + 'px';
        block.style.width = width.toFixed(1) + 'px';
        block.setAttribute('aria-label', 'Layer ' + clip.name);

        var leftHandle = document.createElement('button');
        leftHandle.type = 'button';
        leftHandle.className = 'vs-layer-handle is-left';
        leftHandle.textContent = '‹';
        leftHandle.setAttribute('aria-label', 'Potong awal layer ' + clip.name);
        leftHandle.title = 'Geser untuk potong awal layer';
        leftHandle.addEventListener('mousedown', function (e) {
          startClipEdgeDrag(e, clip, seg, block, 'left');
        });
        leftHandle.addEventListener('click', function (e) { e.stopPropagation(); });

        var body = document.createElement('div');
        body.className = 'vs-layer-body';
        body.title = 'Geser kanan/kiri untuk atur posisi atau atas/bawah untuk tukar baris trek';
        var title = document.createElement('strong');
        title.textContent = clip.name;
        var sub = document.createElement('small');
        sub.textContent = clip.kind === 'image'
          ? formatTime(seg.activeDuration) + ' · Gambar'
          : formatTime(seg.activeDuration) + ' · ' + clip.speed.toFixed(2) + 'x';
        body.appendChild(title);
        body.appendChild(sub);
        body.addEventListener('mousedown', function (e) {
          startClipBodyDrag(e, clip, seg, block, body);
        });

        var rightHandle = document.createElement('button');
        rightHandle.type = 'button';
        rightHandle.className = 'vs-layer-handle is-right';
        rightHandle.textContent = '›';
        rightHandle.setAttribute('aria-label', 'Potong akhir layer ' + clip.name);
        rightHandle.title = 'Geser untuk potong akhir / perpanjang layer';
        rightHandle.addEventListener('mousedown', function (e) {
          startClipEdgeDrag(e, clip, seg, block, 'right');
        });
        rightHandle.addEventListener('click', function (e) { e.stopPropagation(); });

        block.appendChild(leftHandle);
        block.appendChild(body);
        block.appendChild(rightHandle);

        function handleSelectBlock() {
          selectClip(clip.id);
          if (state.currentTime < seg.timelineStart || state.currentTime > seg.timelineEnd) {
            renderPreviewAt(seg.timelineStart + 0.01);
          }
        }
        block.addEventListener('click', function (e) {
          e.stopPropagation();
          if (block._suppressClickUntil && Date.now() < block._suppressClickUntil) return;
          handleSelectBlock();
        });
        block.addEventListener('keydown', function (e) {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handleSelectBlock();
          }
        });
        vLane.appendChild(block);

        if (idx < state.segments.length - 1 && seg.effectiveTransition > 0.05) {
          var badge = document.createElement('button');
          badge.type = 'button';
          badge.className = 'vs-trans-badge';
          badge.style.left = ((seg.timelineEnd - seg.effectiveTransition) * pxPerSec).toFixed(1) + 'px';
          badge.textContent = TRANSITION_SHORT_NAMES[clip.transitionOut] || 'Fade';
          badge.setAttribute('aria-label', 'Atur transisi setelah ' + clip.name);
          badge.addEventListener('click', function (e) {
            e.stopPropagation();
            selectClip(clip.id);
            activateTab('transitions');
          });
          vLane.appendChild(badge);
        }
      });
    }

    // Audio 1 Track (with left/right edge trim handles + horizontal offset drag)
    var aLane = $('audio-track-lane');
    if (aLane) {
      aLane.replaceChildren();
      if (state.music) {
        var win = getMusicPlayableWindow(state.music);
        var mBlock = document.createElement('div');
        mBlock.className = 'vs-audio-block';
        var mLeft = (state.music.offset || 0) * pxPerSec;
        var mDur = win.span;
        mBlock.style.left = mLeft.toFixed(1) + 'px';
        mBlock.style.width = Math.max(48, mDur * pxPerSec).toFixed(1) + 'px';

        var aLeftHandle = document.createElement('button');
        aLeftHandle.type = 'button';
        aLeftHandle.className = 'vs-layer-handle is-left';
        aLeftHandle.textContent = '‹';
        aLeftHandle.setAttribute('aria-label', 'Potong awal audio ' + state.music.name);
        aLeftHandle.title = 'Geser untuk potong awal audio';
        aLeftHandle.addEventListener('mousedown', function (e) {
          startAudioDrag(e, mBlock, 'left');
        });
        aLeftHandle.addEventListener('click', function (e) { e.stopPropagation(); });

        var aBody = document.createElement('div');
        aBody.className = 'vs-audio-body';
        aBody.title = 'Geser ke kiri/kanan untuk mengatur waktu mulai musik';
        var label = document.createElement('span');
        label.textContent = '♫ ' + state.music.name + ' (' + Math.round(state.music.volume * 100) + '%)';
        var durTag = document.createElement('small');
        durTag.textContent = formatTime(win.span);
        aBody.appendChild(label);
        aBody.appendChild(durTag);
        aBody.addEventListener('mousedown', function (e) {
          startAudioDrag(e, mBlock, 'move');
        });

        var aRightHandle = document.createElement('button');
        aRightHandle.type = 'button';
        aRightHandle.className = 'vs-layer-handle is-right';
        aRightHandle.textContent = '›';
        aRightHandle.setAttribute('aria-label', 'Potong akhir audio ' + state.music.name);
        aRightHandle.title = 'Geser untuk potong akhir audio';
        aRightHandle.addEventListener('mousedown', function (e) {
          startAudioDrag(e, mBlock, 'right');
        });
        aRightHandle.addEventListener('click', function (e) { e.stopPropagation(); });

        mBlock.appendChild(aLeftHandle);
        mBlock.appendChild(aBody);
        mBlock.appendChild(aRightHandle);
        aLane.appendChild(mBlock);
      } else {
        var hint = document.createElement('div');
        hint.className = 'vs-audio-empty-hint';
        hint.textContent = 'Audio 1 kosong — tambahkan musik MP3 / WAV di tab Audio.';
        aLane.appendChild(hint);
      }
    }

    updateTimecodeAndPlayhead();
  }

  function syncControlStates() {
    var clipCount = state.clips.length;
    var hasClips = clipCount > 0;
    var hasMulti = clipCount >= 2;
    var hasMusic = Boolean(state.music);
    var selClip = getSelectedClip();
    var isImg = Boolean(selClip && selClip.kind === 'image');
    var hasVideoClip = state.clips.some(function (c) { return c.kind !== 'image'; });
    var idx = getSelectedClipIndex();
    var busy = Boolean(state.processing);

    if ($('btn-add-video')) $('btn-add-video').disabled = busy || clipCount >= MAX_CLIPS;
    if ($('btn-add-image')) $('btn-add-image').disabled = busy || clipCount >= MAX_CLIPS;
    if ($('btn-empty-upload')) $('btn-empty-upload').disabled = busy;
    if ($('btn-add-audio-shortcut')) $('btn-add-audio-shortcut').disabled = busy;
    if ($('btn-upload-audio')) $('btn-upload-audio').disabled = busy;
    if ($('btn-remove-audio')) $('btn-remove-audio').disabled = busy || !hasMusic;

    if ($('music-volume-range')) $('music-volume-range').disabled = !hasMusic;
    if ($('music-offset-range')) $('music-offset-range').disabled = !hasMusic;
    if ($('music-loop-toggle')) $('music-loop-toggle').disabled = !hasMusic;

    if ($('clip-audio-image-notice')) $('clip-audio-image-notice').hidden = !isImg;
    if ($('clip-speed-image-notice')) $('clip-speed-image-notice').hidden = !isImg;

    if ($('clip-mute-toggle')) $('clip-mute-toggle').disabled = !hasClips || isImg;
    if ($('clip-volume-range')) $('clip-volume-range').disabled = !hasClips || isImg;
    var muteAllBtn = $('btn-mute-all-clips');
    if (muteAllBtn) {
      muteAllBtn.disabled = !hasVideoClip;
      var allMuted = hasVideoClip && state.clips.every(function (c) { return c.kind === 'image' || Boolean(c.muted); });
      muteAllBtn.textContent = allMuted
        ? 'Aktifkan Semua Suara Asli Video'
        : 'Bisukan Semua Suara Asli Video';
    }

    if ($('btn-clip-rotate')) $('btn-clip-rotate').disabled = !hasClips || busy;
    if ($('btn-clip-flip')) $('btn-clip-flip').disabled = !hasClips || busy;
    if ($('btn-clip-duplicate')) $('btn-clip-duplicate').disabled = !hasClips || clipCount >= MAX_CLIPS || busy;

    document.querySelectorAll('#transition-options-grid .vs-choice-card').forEach(function (card) {
      card.disabled = !hasClips;
    });
    if ($('transition-duration-range')) $('transition-duration-range').disabled = !hasClips;
    if ($('btn-apply-transition-all')) $('btn-apply-transition-all').disabled = !hasMulti || busy;
    if ($('btn-preview-transition')) $('btn-preview-transition').disabled = idx === -1 || idx >= clipCount - 1 || busy;

    document.querySelectorAll('#speed-preset-buttons .vs-speed-pill').forEach(function (btn) {
      btn.disabled = !hasClips || isImg;
    });
    if ($('clip-speed-range')) $('clip-speed-range').disabled = !hasClips || isImg;
    if ($('speed-keep-audio-toggle')) $('speed-keep-audio-toggle').disabled = !hasVideoClip;
    if ($('speed-preserve-pitch-toggle')) $('speed-preserve-pitch-toggle').disabled = !hasVideoClip;
    if ($('btn-apply-speed-all')) $('btn-apply-speed-all').disabled = !hasMulti || !hasVideoClip || isImg || busy;

    if ($('btn-open-export')) $('btn-open-export').disabled = busy;
    if ($('btn-export-mp3-quick')) $('btn-export-mp3-quick').disabled = busy;
    if ($('btn-render-video')) $('btn-render-video').disabled = !hasClips || busy;
    if ($('btn-export-mp3')) $('btn-export-mp3').disabled = (!hasVideoClip && !hasMusic) || busy;
    if ($('btn-close-video-modal')) $('btn-close-video-modal').disabled = busy;
    if ($('btn-cancel-video-modal')) $('btn-cancel-video-modal').disabled = busy;
    if ($('btn-close-mp3-modal')) $('btn-close-mp3-modal').disabled = busy;
    if ($('btn-cancel-mp3-modal')) $('btn-cancel-mp3-modal').disabled = busy;
    var mp3Source = $('mp3-source-select');
    if (mp3Source) {
      var selOpt = mp3Source.querySelector('option[value="selected"]');
      var disableSel = !hasClips || isImg;
      if (selOpt) selOpt.disabled = disableSel;
      if (disableSel && mp3Source.value === 'selected') mp3Source.value = 'timeline';
    }

    if ($('btn-jump-start')) $('btn-jump-start').disabled = !hasClips || busy;
    if ($('btn-play-pause')) $('btn-play-pause').disabled = !hasClips || busy;
    if ($('btn-jump-end')) $('btn-jump-end').disabled = !hasClips || busy;
    if ($('btn-split-clip')) $('btn-split-clip').disabled = !hasClips || clipCount >= MAX_CLIPS || busy;
    if ($('btn-move-left')) $('btn-move-left').disabled = idx <= 0 || busy;
    if ($('btn-move-right')) $('btn-move-right').disabled = idx === -1 || idx >= clipCount - 1 || busy;
    if ($('btn-delete-clip')) $('btn-delete-clip').disabled = !hasClips || busy;
  }

  function updateInspectorUI() {
    var clip = getSelectedClip();
    var box = $('selected-clip-inspector');
    if (!clip) {
      if (box) box.hidden = true;
      if ($('transition-clip-target')) {
        $('transition-clip-target').textContent = 'Pilih klip pertama atau tambahkan minimal 2 klip untuk menguji transisi antar klip.';
      }
      if ($('btn-clip-rotate')) $('btn-clip-rotate').textContent = 'Putar 90°';
      if ($('btn-clip-flip')) $('btn-clip-flip').textContent = 'Balik Horizontal';
      syncControlStates();
      return;
    }
    if (box) box.hidden = false;

    $('inspector-clip-name').textContent = clip.name;
    updateTrimReadoutsUI(clip);

    if ($('btn-clip-rotate')) {
      $('btn-clip-rotate').textContent = clip.rotation ? 'Putar 90° (' + clip.rotation + '°)' : 'Putar 90°';
    }
    if ($('btn-clip-flip')) {
      $('btn-clip-flip').textContent = clip.flipH ? 'Balik Horizontal (Aktif)' : 'Balik Horizontal';
    }

    // Sync transitions tab
    document.querySelectorAll('#transition-options-grid .vs-choice-card').forEach(function (card) {
      card.classList.toggle('is-active', card.dataset.transition === clip.transitionOut);
    });
    $('transition-duration-range').value = String(clip.transitionDuration);
    $('transition-dur-out').textContent = clip.transitionDuration.toFixed(1) + ' dtk';
    $('transition-clip-target').textContent = state.clips.length < 2
      ? 'Tambahkan klip kedua untuk mengaktifkan transisi keluar dari: ' + clip.name
      : 'Transisi keluar untuk: ' + clip.name;

    // Sync speed tab
    $('clip-speed-range').value = String(clip.speed);
    $('speed-out').textContent = clip.speed.toFixed(2) + 'x';
    document.querySelectorAll('#speed-preset-buttons .vs-speed-pill').forEach(function (btn) {
      btn.classList.toggle('is-active', Math.abs(Number(btn.dataset.speed) - clip.speed) < 0.01);
    });

    // Sync clip audio
    $('clip-mute-toggle').checked = Boolean(clip.muted);
    $('clip-volume-range').value = String(Math.round(clip.volume * 100));
    $('clip-vol-out').textContent = Math.round(clip.volume * 100) + '%';

    syncControlStates();
  }

  function createClonedVideoElement(file, initialSeekSec) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var vid = document.createElement('video');
      vid.src = url;
      vid.preload = 'auto';
      vid.playsInline = true;
      vid.muted = true;

      var settled = false;
      function finish() {
        if (settled) return;
        settled = true;
        resolve({ objectUrl: url, videoEl: vid });
      }

      var timer = setTimeout(finish, 900);
      vid.addEventListener('loadedmetadata', function onMeta() {
        vid.removeEventListener('loadedmetadata', onMeta);
        var seekTarget = clamp(initialSeekSec || 0, 0, Math.max(0, (vid.duration || 0) - 0.02));
        if (seekTarget <= 0.02) {
          clearTimeout(timer);
          finish();
          return;
        }
        vid.addEventListener('seeked', function onSeek() {
          vid.removeEventListener('seeked', onSeek);
          clearTimeout(timer);
          finish();
        });
        try {
          vid.currentTime = seekTarget;
        } catch (e) {
          clearTimeout(timer);
          finish();
        }
      });
      vid.addEventListener('error', function () {
        clearTimeout(timer);
        finish();
      });
    });
  }

  function deleteClipById(clipId) {
    var idx = -1;
    for (var i = 0; i < state.clips.length; i++) {
      if (state.clips[i].id === clipId) { idx = i; break; }
    }
    if (idx === -1) return;
    if (state.playing) pausePlayback();
    var removed = state.clips.splice(idx, 1)[0];
    try { URL.revokeObjectURL(removed.objectUrl); } catch (e) {}
    if (state.selectedClipId === clipId) {
      state.selectedClipId = state.clips[0] ? state.clips[0].id : null;
    }
    recomputeTimeline();
    renderPreviewAt(state.currentTime);
    setStatus('Klip "' + removed.name + '" dihapus.');
  }

  function moveSelectedClip(dir) {
    var idx = getSelectedClipIndex();
    if (idx === -1) return;
    var target = idx + dir;
    if (target < 0 || target >= state.clips.length) return;
    var moving = state.clips[idx];
    var other = state.clips[target];
    var firstIdx = Math.min(idx, target);
    var firstClip = firstIdx === idx ? other : moving;
    var secondClip = firstIdx === idx ? moving : other;
    var slotStart = Number.isFinite(state.clips[firstIdx].startTime) ? state.clips[firstIdx].startTime : 0;
    firstClip.startTime = slotStart;
    var firstDur = getClipActiveDuration(firstClip);
    var trans = Math.min(clamp(firstClip.transitionDuration, 0, 2), firstDur * 0.45, getClipActiveDuration(secondClip) * 0.45);
    secondClip.startTime = Math.max(0, slotStart + firstDur - trans);
    state.clips[firstIdx] = firstClip;
    state.clips[firstIdx + 1] = secondClip;
    resolveClipsAfterDrag(moving.id);
    recomputeTimeline();
    renderPreviewAt(state.currentTime);
    setStatus('Urutan klip dipindahkan.');
  }

  function cloneImageElementFromFile(file) {
    return new Promise(function (resolve) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () { resolve({ objectUrl: url, imageEl: img }); };
      img.onerror = function () { resolve({ objectUrl: url, imageEl: img }); };
      img.src = url;
    });
  }

  async function duplicateSelectedClip() {
    var clip = getSelectedClip();
    if (!clip) return;
    if (state.clips.length >= MAX_CLIPS) {
      showToast('Maksimal ' + MAX_CLIPS + ' layer dalam satu timeline.');
      return;
    }
    if (state.playing) pausePlayback();
    var copyName = clip.name.indexOf(' (Salinan)') !== -1 ? clip.name : clip.name + ' (Salinan)';
    var dup;
    if (clip.kind === 'image') {
      var imgMedia = await cloneImageElementFromFile(clip.file);
      dup = {
        id: 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        kind: 'image',
        name: sanitizeText(copyName, 90) || clip.name,
        file: clip.file,
        objectUrl: imgMedia.objectUrl,
        imageEl: imgMedia.imageEl,
        videoEl: null,
        thumbUrl: clip.thumbUrl,
        duration: clip.duration,
        trimStart: clip.trimStart,
        trimEnd: clip.trimEnd,
        speed: 1,
        muted: true,
        volume: 0,
        rotation: clip.rotation,
        flipH: clip.flipH,
        transitionOut: clip.transitionOut,
        transitionDuration: clip.transitionDuration
      };
    } else {
      var media = await createClonedVideoElement(clip.file, clip.trimStart);
      dup = {
        id: 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        kind: 'video',
        name: sanitizeText(copyName, 90) || clip.name,
        file: clip.file,
        objectUrl: media.objectUrl,
        imageEl: null,
        videoEl: media.videoEl,
        thumbUrl: clip.thumbUrl,
        duration: clip.duration,
        trimStart: clip.trimStart,
        trimEnd: clip.trimEnd,
        speed: clip.speed,
        muted: clip.muted,
        volume: clip.volume,
        rotation: clip.rotation,
        flipH: clip.flipH,
        transitionOut: clip.transitionOut,
        transitionDuration: clip.transitionDuration
      };
    }
    var idx = state.clips.indexOf(clip);
    var baseStart = Number.isFinite(clip.startTime) ? clip.startTime : 0;
    dup.startTime = baseStart + getClipActiveDuration(clip);
    state.clips.splice(idx + 1, 0, dup);
    resolveClipsAfterDrag(dup.id);
    state.selectedClipId = dup.id;
    recomputeTimeline();
    await renderPreviewAt(state.currentTime);
    setStatus('Layer "' + clip.name + '" diduplikasi dengan semua pengaturannya.');
  }

  async function splitSelectedClipAtPlayhead() {
    if (!state.segments.length) return;
    var seg = null;
    for (var sIdx = 0; sIdx < state.segments.length; sIdx++) {
      var cand = state.segments[sIdx];
      if (cand.clip.id === state.selectedClipId &&
          state.currentTime >= cand.timelineStart - 0.001 &&
          state.currentTime <= cand.timelineEnd + 0.001) {
        seg = cand;
        break;
      }
    }
    if (!seg) {
      var sample = sampleTimelineAt(state.currentTime);
      if (sample && state.segments[sample.clipIndex]) {
        seg = state.segments[sample.clipIndex];
      }
    }
    if (!seg) return;

    var clip = seg.clip;
    var speed = clip.kind === 'image' ? 1 : clamp(clip.speed, 0.25, 3);
    var elapsed = clamp(state.currentTime - seg.timelineStart, 0, seg.activeDuration);
    var splitSrc = clamp(clip.trimStart + elapsed * speed, clip.trimStart, clip.trimEnd);
    var minSrcSpan = 0.25 * speed;

    if (splitSrc - clip.trimStart < minSrcSpan || clip.trimEnd - splitSrc < minSrcSpan) {
      showToast('Posisikan playhead minimal 0.25 detik dari ujung layer untuk memotong.');
      return;
    }
    if (state.clips.length >= MAX_CLIPS) {
      showToast('Maksimal ' + MAX_CLIPS + ' layer dalam timeline.');
      return;
    }
    if (state.playing) pausePlayback();

    var origEnd = clip.trimEnd;
    var origTransOut = clip.transitionOut;
    var origTransDur = clip.transitionDuration;
    var splitTimelineTime = state.currentTime;

    var clone;
    if (clip.kind === 'image') {
      var imgClone = await cloneImageElementFromFile(clip.file);
      clone = {
        id: 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        kind: 'image',
        name: sanitizeText(clip.name + ' (Bagian 2)', 90) || clip.name,
        file: clip.file,
        objectUrl: imgClone.objectUrl,
        imageEl: imgClone.imageEl,
        videoEl: null,
        thumbUrl: clip.thumbUrl,
        duration: clip.duration,
        trimStart: splitSrc,
        trimEnd: origEnd,
        startTime: splitTimelineTime,
        speed: 1,
        muted: true,
        volume: 0,
        rotation: clip.rotation,
        flipH: clip.flipH,
        transitionOut: origTransOut,
        transitionDuration: origTransDur
      };
    } else {
      var media = await createClonedVideoElement(clip.file, splitSrc);
      clone = {
        id: 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
        kind: 'video',
        name: sanitizeText(clip.name + ' (Bagian 2)', 90) || clip.name,
        file: clip.file,
        objectUrl: media.objectUrl,
        imageEl: null,
        videoEl: media.videoEl,
        thumbUrl: clip.thumbUrl,
        duration: clip.duration,
        trimStart: splitSrc,
        trimEnd: origEnd,
        startTime: splitTimelineTime,
        speed: clip.speed,
        muted: clip.muted,
        volume: clip.volume,
        rotation: clip.rotation,
        flipH: clip.flipH,
        transitionOut: origTransOut,
        transitionDuration: origTransDur
      };
    }

    // Left half keeps its startTime and ends strictly at splitSrc with 0 overlap so Part 2 begins at exact splitTimelineTime
    clip.startTime = seg.timelineStart;
    clip.trimEnd = splitSrc;
    clip.transitionDuration = 0;

    var idx = state.clips.indexOf(clip);
    state.clips.splice(idx + 1, 0, clone);
    state.selectedClipId = clone.id;
    recomputeTimeline();
    await renderPreviewAt(splitTimelineTime);
    setStatus('Layer dipotong tepat di ' + formatTime(splitTimelineTime) + '.');
  }

  function getDefaultExportSlug(fallback) {
    var baseName = '';
    if (state.clips.length && state.clips[0].name) {
      baseName = state.clips[0].name;
    } else if (state.music && state.music.name) {
      baseName = state.music.name;
    }
    baseName = baseName.replace(/\.[^/.]+$/, '');
    var clean = sanitizeText(baseName, 36).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '');
    return clean || fallback;
  }

  function refreshExportModalMeta() {
    var cfg = getCompressionConfig();
    var dims = getCanvasDims(state.aspectRatio, cfg.maxHeight);
    var vMeta = $('video-modal-meta');
    if (vMeta) {
      vMeta.textContent = state.aspectRatio + ' · ' + dims.width + '×' + dims.height + ' · ' + state.clips.length + ' klip · Durasi ' + formatTime(state.totalDuration);
    }

    var mMeta = $('mp3-modal-meta');
    if (mMeta) {
      var videoAudioClips = state.clips.filter(function (c) { return c.kind !== 'image' && !c.muted; }).length;
      var parts = [];
      if (videoAudioClips > 0) parts.push(videoAudioClips + ' klip bersuara');
      if (state.music) parts.push('Audio 1: ' + state.music.name);
      mMeta.textContent = parts.length
        ? 'Sumber aktif: ' + parts.join(' + ') + ' · Total ' + formatTime(Math.max(state.totalDuration, state.music ? getMusicPlayableWindow(state.music).span + (state.music.offset || 0) : 0))
        : 'Belum ada klip video bersuara atau musik Audio 1 yang aktif.';
    }
  }

  function openExportModal(kind) {
    if (state.playing) pausePlayback();
    var backdrop = $('export-modal-backdrop');
    var vModal = $('modal-export-video');
    var mModal = $('modal-export-mp3');
    if (!backdrop || !vModal || !mModal) return;

    state.activeExportModal = kind;
    refreshExportModalMeta();
    updateBitrateReadout();
    syncControlStates();

    backdrop.hidden = false;
    vModal.hidden = kind !== 'video';
    mModal.hidden = kind !== 'mp3';
  }

  function closeExportModal(force) {
    if (state.processing && !force) return;
    var backdrop = $('export-modal-backdrop');
    var vModal = $('modal-export-video');
    var mModal = $('modal-export-mp3');
    state.activeExportModal = null;
    if (vModal) vModal.hidden = true;
    if (mModal) mModal.hidden = true;
    if (backdrop) backdrop.hidden = true;
  }

  function setExportProgress(kind, visible, label, pct) {
    var prefix = kind === 'mp3' ? 'mp3-export-progress' : 'video-export-progress';
    var box = $(prefix + '-box');
    if (box) box.hidden = !visible;
    if (label && $(prefix + '-label')) $(prefix + '-label').textContent = label;
    var safePct = clamp(Math.round(pct || 0), 0, 100);
    if ($(prefix + '-pct')) $(prefix + '-pct').textContent = safePct + '%';
    if ($(prefix + '-bar')) $(prefix + '-bar').style.width = safePct + '%';
  }

  function showExportResult(kind, blob, filename) {
    if (state.lastExportUrl) {
      try { URL.revokeObjectURL(state.lastExportUrl); } catch (e) {}
    }
    var url = URL.createObjectURL(blob);
    state.lastExportUrl = url;

    var prefix = kind === 'mp3' ? 'mp3-export' : 'video-export';
    var resultBox = $(prefix + '-result-box');
    if (resultBox) {
      resultBox.hidden = false;
      if ($(prefix + '-result-name')) $(prefix + '-result-name').textContent = filename;
      if ($(prefix + '-result-size')) $(prefix + '-result-size').textContent = formatBytes(blob.size);
      var link = $(prefix + '-download-link');
      if (link) {
        link.href = url;
        link.download = filename;
      }
    }

    // Auto-trigger clean browser download
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  function encodeAudioBufferToWav(buffer) {
    var numCh = Math.min(2, buffer.numberOfChannels);
    var sampleRate = buffer.sampleRate;
    var length = buffer.length * numCh * 2;
    var wav = new ArrayBuffer(44 + length);
    var view = new DataView(wav);
    function writeStr(off, s) {
      for (var i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
    }
    writeStr(0, 'RIFF');
    view.setUint32(4, 36 + length, true);
    writeStr(8, 'WAVE');
    writeStr(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, numCh, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numCh * 2, true);
    view.setUint16(32, numCh * 2, true);
    view.setUint16(34, 16, true);
    writeStr(36, 'data');
    view.setUint32(40, length, true);

    var channels = [];
    for (var ch = 0; ch < numCh; ch++) channels.push(buffer.getChannelData(ch));
    var offset = 44;
    for (var i = 0; i < buffer.length; i++) {
      for (var c = 0; c < numCh; c++) {
        var sample = Math.max(-1, Math.min(1, channels[c][i]));
        view.setInt16(offset, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
        offset += 2;
      }
    }
    return new Blob([wav], { type: 'audio/wav' });
  }

  function encodeAudioBufferToMp3(audioBuffer, kbps) {
    var lame = window.lamejs;
    if (!lame || !lame.Mp3Encoder) return null;

    var ch = Math.min(2, audioBuffer.numberOfChannels);
    var sr = audioBuffer.sampleRate;
    var enc = new lame.Mp3Encoder(ch, sr, kbps);
    var left = audioBuffer.getChannelData(0);
    var right = ch > 1 ? audioBuffer.getChannelData(1) : left;

    var left16 = new Int16Array(left.length);
    var right16 = ch > 1 ? new Int16Array(right.length) : null;
    for (var i = 0; i < left.length; i++) {
      var l = Math.max(-1, Math.min(1, left[i]));
      left16[i] = l < 0 ? l * 0x8000 : l * 0x7fff;
      if (right16) {
        var r = Math.max(-1, Math.min(1, right[i]));
        right16[i] = r < 0 ? r * 0x8000 : r * 0x7fff;
      }
    }

    var chunks = [];
    var block = 1152;
    for (var pos = 0; pos < left16.length; pos += block) {
      var lSlice = left16.subarray(pos, pos + block);
      var buf = ch > 1
        ? enc.encodeBuffer(lSlice, right16.subarray(pos, pos + block))
        : enc.encodeBuffer(lSlice);
      if (buf.length > 0) chunks.push(new Int8Array(buf));
    }
    var end = enc.flush();
    if (end.length > 0) chunks.push(new Int8Array(end));
    return new Blob(chunks, { type: 'audio/mpeg' });
  }

  async function exportAudioMp3() {
    if (state.processing) return;
    var sourceMode = $('mp3-source-select') ? $('mp3-source-select').value : 'timeline';
    var kbps = parseInt($('mp3-bitrate-select') ? $('mp3-bitrate-select').value : '192', 10) || 192;

    if (!state.clips.length && !state.music) {
      showToast('Tambahkan video atau musik terlebih dahulu.');
      return;
    }

    if (state.playing) pausePlayback();
    state.processing = true;
    syncControlStates();
    if (state.activeExportModal !== 'mp3') openExportModal('mp3');
    setExportProgress('mp3', true, 'Menyiapkan ekstraksi audio MP3...', 10);

    try {
      var ctx = ensureAudioEngine();
      var OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OfflineCtx) throw new Error('Browser tidak mendukung OfflineAudioContext.');

      var winM = state.music ? getMusicPlayableWindow(state.music) : null;
      var targetDuration = sourceMode === 'selected' && getSelectedClip()
        ? getClipActiveDuration(getSelectedClip())
        : (state.totalDuration > 0 ? state.totalDuration : (winM ? winM.span + (state.music.offset || 0) : 0));

      if (targetDuration <= 0) throw new Error('Durasi audio kosong.');

      var sampleRate = 44100;
      var frameCount = Math.max(1, Math.ceil(targetDuration * sampleRate));
      var offline = new OfflineCtx(2, frameCount, sampleRate);
      var hasAnyAudio = false;

      setExportProgress('mp3', true, 'Menggabungkan trek audio...', 35);

      if (sourceMode === 'selected' && getSelectedClip()) {
        var sel = getSelectedClip();
        if (sel.kind === 'image') {
          throw new Error('Layer gambar terpilih tidak memiliki suara asli.');
        }
        try {
          var rawBuf = await sel.file.arrayBuffer();
          var decodedSel = await ctx.decodeAudioData(rawBuf.slice(0));
          var srcSel = offline.createBufferSource();
          srcSel.buffer = decodedSel;
          srcSel.playbackRate.value = clamp(sel.speed, 0.25, 3);
          var gSel = offline.createGain();
          gSel.gain.value = sel.muted ? 0 : clamp(sel.volume, 0, 2);
          srcSel.connect(gSel);
          gSel.connect(offline.destination);
          srcSel.start(0, sel.trimStart, Math.max(0.05, getClipActiveDuration(sel)));
          if (!sel.muted && sel.volume > 0) hasAnyAudio = true;
        } catch (e) {}
      } else {
        for (var i = 0; i < state.segments.length; i++) {
          var seg = state.segments[i];
          var c = seg.clip;
          if (c.kind === 'image' || !state.keepAudioDuringSpeed || c.muted || c.volume <= 0) continue;
          try {
            var buf = await c.file.arrayBuffer();
            var decoded = await ctx.decodeAudioData(buf.slice(0));
            var src = offline.createBufferSource();
            src.buffer = decoded;
            src.playbackRate.value = clamp(c.speed, 0.25, 3);
            var gain = offline.createGain();
            gain.gain.value = clamp(c.volume, 0, 2);
            src.connect(gain);
            gain.connect(offline.destination);
            src.start(seg.timelineStart, c.trimStart, Math.max(0.05, seg.activeDuration));
            hasAnyAudio = true;
          } catch (e) {}
        }

        if (state.music && state.music.audioBuffer && winM) {
          var mSrc = offline.createBufferSource();
          mSrc.buffer = state.music.audioBuffer;
          mSrc.loop = Boolean(state.music.loop);
          if (mSrc.loop) {
            mSrc.loopStart = winM.trimStart;
            mSrc.loopEnd = winM.trimEnd;
          }
          var mGain = offline.createGain();
          mGain.gain.value = clamp(state.music.volume, 0, 2);
          mSrc.connect(mGain);
          mGain.connect(offline.destination);
          var mOffset = clamp(state.music.offset || 0, 0, targetDuration);
          if (mSrc.loop) {
            mSrc.start(mOffset, winM.trimStart);
          } else {
            mSrc.start(mOffset, winM.trimStart, winM.span);
          }
          hasAnyAudio = true;
        }
      }

      if (!hasAnyAudio) {
        throw new Error('Tidak ada trek suara aktif pada video atau musik yang dipilih.');
      }

      setExportProgress('mp3', true, 'Merender gelombang audio...', 65);
      var rendered = await offline.startRendering();

      setExportProgress('mp3', true, 'Mengompresi ke MP3 (' + kbps + ' kbps)...', 85);
      var projectSlug = getDefaultExportSlug('alidev-audio');
      var outBlob = encodeAudioBufferToMp3(rendered, kbps);
      var outName = projectSlug + '.mp3';
      if (!outBlob) {
        outBlob = encodeAudioBufferToWav(rendered);
        outName = projectSlug + '.wav';
        showToast('Encoder MP3 tidak tersedia offline; diekspor sebagai WAV jernih.');
      }

      setExportProgress('mp3', true, 'Selesai!', 100);
      showExportResult('mp3', outBlob, outName);
      setStatus('Audio berhasil diekspor: ' + outName);
    } catch (err) {
      showToast(err.message || 'Gagal mengekstrak audio.');
      setStatus('Gagal ekspor MP3: ' + (err.message || 'error'));
      setExportProgress('mp3', false);
    } finally {
      state.processing = false;
      syncControlStates();
    }
  }

  async function renderAndExportVideo() {
    if (state.processing) return;
    if (!state.clips.length || state.totalDuration <= 0) {
      showToast('Tambahkan minimal 1 klip video untuk diekspor.');
      return;
    }
    if (typeof MediaRecorder === 'undefined') {
      showToast('Browser Anda tidak mendukung perekaman MediaRecorder lokal.');
      return;
    }

    if (state.playing) pausePlayback();
    state.processing = true;
    syncControlStates();
    if (state.activeExportModal !== 'video') openExportModal('video');
    setExportProgress('video', true, 'Menyiapkan kanvas render & aliran audio...', 5);

    var cfg = getCompressionConfig();
    var dims = getCanvasDims(state.aspectRatio, cfg.maxHeight);
    var exportCanvas = document.createElement('canvas');
    exportCanvas.width = dims.width;
    exportCanvas.height = dims.height;

    var ctx = ensureAudioEngine();
    if (audioEngine.masterGain) audioEngine.masterGain.gain.value = 0; // silence speakers during export

    var exportDest = ctx ? ctx.createMediaStreamDestination() : null;
    state.clips.forEach(function (c) {
      ensureClipAudioNodes(c, ctx);
      if (c._clipGain && exportDest) {
        try { c._clipGain.connect(exportDest); } catch (e) {}
      }
    });

    var exportMusicNode = null;
    if (state.music && state.music.audioBuffer && exportDest) {
      exportMusicNode = startMusicForPlayback(0, exportDest, null);
    }

    var canvasStream = exportCanvas.captureStream(30);
    var canvasVideoTrack = canvasStream.getVideoTracks()[0] || null;
    var tracks = canvasStream.getVideoTracks().slice();
    if (exportDest) {
      exportDest.stream.getAudioTracks().forEach(function (t) { tracks.push(t); });
    }
    var combinedStream = new MediaStream(tracks);

    var mimeCandidates = [
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
      'video/mp4'
    ];
    var chosenMime = '';
    for (var m = 0; m < mimeCandidates.length; m++) {
      if (MediaRecorder.isTypeSupported(mimeCandidates[m])) {
        chosenMime = mimeCandidates[m];
        break;
      }
    }

    var recOptions = {
      videoBitsPerSecond: cfg.videoBps,
      audioBitsPerSecond: cfg.audioBps
    };
    if (chosenMime) recOptions.mimeType = chosenMime;

    var recorder;
    try {
      recorder = new MediaRecorder(combinedStream, recOptions);
    } catch (e) {
      recorder = new MediaRecorder(combinedStream);
    }

    var chunks = [];
    recorder.ondataavailable = function (ev) {
      if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    try {
      // Prime first frame safely (skip seek for image clips)
      if (state.clips[0] && state.clips[0].kind !== 'image' && state.clips[0].videoEl) {
        await seekVideoElement(state.clips[0].videoEl, state.clips[0].trimStart);
      }

      var exportBlob = await new Promise(function (resolve, reject) {
        var timerId = null;
        var finished = false;
        function cleanupExportAudio() {
          if (timerId) clearInterval(timerId);
          stopAudioNodes();
          if (exportMusicNode) {
            try { exportMusicNode.stop(); } catch (e) {}
          }
          state.clips.forEach(function (c) {
            if (c._clipGain && exportDest) {
              try { c._clipGain.disconnect(exportDest); } catch (e) {}
            }
          });
          if (audioEngine.masterGain) audioEngine.masterGain.gain.value = 1;
          canvasStream.getTracks().forEach(function (t) { try { t.stop(); } catch (e) {} });
        }

        recorder.onerror = function () {
          if (finished) return;
          finished = true;
          cleanupExportAudio();
          reject(new Error('Gagal merekam hasil ekspor video.'));
        };

        recorder.onstop = function () {
          if (finished) return;
          finished = true;
          cleanupExportAudio();
          var outType = chosenMime && chosenMime.indexOf('mp4') !== -1 ? 'video/mp4' : 'video/webm';
          resolve(new Blob(chunks, { type: outType }));
        };

        recorder.start(200);
        var startWall = performance.now();

        timerId = setInterval(function () {
          var elapsed = (performance.now() - startWall) / 1000;
          if (elapsed >= state.totalDuration) {
            clearInterval(timerId);
            setExportProgress('video', true, 'Menyelesaikan berkas video...', 98);
            try { recorder.stop(); } catch (e) {}
            return;
          }

          var sample = sampleTimelineAt(elapsed);
          syncPlayingVideos(sample);
          renderSampleToCanvas(exportCanvas, sample);
          renderSampleToCanvas($('preview-canvas'), sample);
          if (canvasVideoTrack && typeof canvasVideoTrack.requestFrame === 'function') {
            try { canvasVideoTrack.requestFrame(); } catch (e) {}
          }
          state.currentTime = elapsed;
          updateTimecodeAndPlayhead();

          var pct = 10 + (elapsed / state.totalDuration) * 85;
          setExportProgress('video', true, 'Merender video (' + formatTime(elapsed) + ' / ' + formatTime(state.totalDuration) + ')', pct);
        }, 33);
      });

      var ext = (exportBlob.type || '').indexOf('mp4') !== -1 ? 'mp4' : 'webm';
      var slug = getDefaultExportSlug('alidev-video');
      var fileName = slug + '.' + ext;

      setExportProgress('video', true, 'Selesai!', 100);
      showExportResult('video', exportBlob, fileName);
      setStatus('Video selesai dirender (' + formatBytes(exportBlob.size) + ', audio ' + (cfg.audioBps / 1000) + ' kbps).');
    } catch (err) {
      showToast(err.message || 'Gagal merender video.');
      setStatus('Ekspor video gagal.');
      setExportProgress('video', false);
    } finally {
      state.processing = false;
      syncControlStates();
    }
  }

  function activateTab(tabName) {
    document.querySelectorAll('.vs-tab').forEach(function (btn) {
      var active = btn.dataset.tab === tabName;
      btn.classList.toggle('is-active', active);
      btn.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    document.querySelectorAll('.vs-tab-panel').forEach(function (panel) {
      var match = panel.id === 'tab-' + tabName;
      panel.classList.toggle('is-active', match);
      panel.hidden = !match;
    });
  }

  function bindEvents() {
    if ($('vs-theme-toggle')) {
      $('vs-theme-toggle').addEventListener('click', toggleTheme);
    }

    document.querySelectorAll('.vs-tab').forEach(function (tabBtn) {
      tabBtn.addEventListener('click', function () {
        activateTab(tabBtn.dataset.tab);
      });
    });

    $('btn-add-video').addEventListener('click', function () { $('studio-video-input').click(); });
    $('btn-add-image').addEventListener('click', function () { $('studio-image-input').click(); });
    $('btn-empty-upload').addEventListener('click', function () { $('studio-video-input').click(); });
    $('btn-add-audio-shortcut').addEventListener('click', function () {
      activateTab('audio');
      $('studio-audio-input').click();
    });
    $('btn-upload-audio').addEventListener('click', function () { $('studio-audio-input').click(); });
    $('btn-remove-audio').addEventListener('click', removeMusicTrack);

    $('studio-video-input').addEventListener('change', function (e) {
      addMediaFiles(e.target.files, 'video');
      e.target.value = '';
    });

    $('studio-image-input').addEventListener('change', function (e) {
      addMediaFiles(e.target.files, 'image');
      e.target.value = '';
    });

    $('studio-audio-input').addEventListener('change', function (e) {
      if (e.target.files && e.target.files[0]) addAudioFile(e.target.files[0]);
      e.target.value = '';
    });

    var dropZone = $('video-drop-zone');
    dropZone.addEventListener('dragover', function (e) {
      e.preventDefault();
      dropZone.classList.add('is-dragging');
    });
    dropZone.addEventListener('dragleave', function () {
      dropZone.classList.remove('is-dragging');
    });
    dropZone.addEventListener('drop', function (e) {
      e.preventDefault();
      dropZone.classList.remove('is-dragging');
      if (e.dataTransfer && e.dataTransfer.files) addMediaFiles(e.dataTransfer.files);
    });

    // Clip Rotate, Flip, Duplicate (Trimming handled directly on timeline layer handles)
    $('btn-clip-rotate').addEventListener('click', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      clip.rotation = (clip.rotation + 90) % 360;
      updateInspectorUI();
      renderPreviewAt(state.currentTime);
    });
    $('btn-clip-flip').addEventListener('click', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      clip.flipH = !clip.flipH;
      updateInspectorUI();
      renderPreviewAt(state.currentTime);
    });
    $('btn-clip-duplicate').addEventListener('click', duplicateSelectedClip);

    // Transitions (5 smooth styles)
    document.querySelectorAll('#transition-options-grid .vs-choice-card').forEach(function (card) {
      card.addEventListener('click', function () {
        var clip = getSelectedClip();
        if (!clip) return showToast('Tambahkan dan pilih klip terlebih dahulu.');
        clip.transitionOut = card.dataset.transition;
        updateInspectorUI();
        renderTimeline();
        setStatus('Transisi diubah ke ' + card.querySelector('strong').textContent + '.');
      });
    });
    $('transition-duration-range').addEventListener('input', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      var oldDur = clamp(clip.transitionDuration, 0, 2);
      var newDur = clamp(this.value, 0.2, 1.8);
      clip.transitionDuration = newDur;
      var cIdx = state.clips.indexOf(clip);
      if (cIdx !== -1 && cIdx < state.clips.length - 1) {
        var nextClip = state.clips[cIdx + 1];
        var clipEnd = (Number.isFinite(clip.startTime) ? clip.startTime : 0) + getClipActiveDuration(clip);
        var nextStart = Number.isFinite(nextClip.startTime) ? nextClip.startTime : clipEnd;
        var prevGap = clipEnd - nextStart;
        if (Math.abs(prevGap - oldDur) <= 0.1 || nextStart <= clipEnd + 0.05) {
          var maxAllow = Math.min(newDur, getClipActiveDuration(clip) * 0.45, getClipActiveDuration(nextClip) * 0.45);
          nextClip.startTime = Math.max(0, clipEnd - maxAllow);
        }
      }
      recomputeTimeline();
      renderPreviewAt(state.currentTime);
    });
    $('btn-apply-transition-all').addEventListener('click', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      for (var tIdx = 0; tIdx < state.clips.length; tIdx++) {
        var c = state.clips[tIdx];
        c.transitionOut = clip.transitionOut;
        c.transitionDuration = clip.transitionDuration;
        if (tIdx < state.clips.length - 1) {
          var nextC = state.clips[tIdx + 1];
          var endC = (Number.isFinite(c.startTime) ? c.startTime : 0) + getClipActiveDuration(c);
          var nextS = Number.isFinite(nextC.startTime) ? nextC.startTime : endC;
          if (nextS <= endC + 0.05) {
            var allowAll = Math.min(clamp(c.transitionDuration, 0, 2), getClipActiveDuration(c) * 0.45, getClipActiveDuration(nextC) * 0.45);
            nextC.startTime = Math.max(0, endC - allowAll);
          }
        }
      }
      recomputeTimeline();
      showToast('Transisi diterapkan ke semua sambungan klip.');
    });
    $('btn-preview-transition').addEventListener('click', function () {
      var idx = getSelectedClipIndex();
      if (idx === -1 || idx >= state.segments.length - 1) {
        return showToast('Butuh minimal 2 klip berurutan untuk pratinjau transisi.');
      }
      var seg = state.segments[idx];
      var previewAt = Math.max(0, seg.timelineEnd - seg.effectiveTransition - 0.2);
      renderPreviewAt(previewAt).then(function () {
        if (!state.playing) startPlayback();
      });
    });

    // Audio controls
    $('music-volume-range').addEventListener('input', function () {
      $('music-vol-out').textContent = this.value + '%';
      if (state.music) {
        state.music.volume = clamp(this.value / 100, 0, 2);
        renderTimeline();
      }
    });
    $('music-offset-range').addEventListener('input', function () {
      $('music-offset-out').textContent = Number(this.value).toFixed(1) + 's';
      if (state.music) {
        state.music.offset = clamp(this.value, 0, 600);
        renderTimeline();
      }
    });
    $('music-loop-toggle').addEventListener('change', function () {
      if (state.music) state.music.loop = Boolean(this.checked);
    });
    $('clip-mute-toggle').addEventListener('change', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      clip.muted = Boolean(this.checked);
      renderMediaBin();
    });
    $('clip-volume-range').addEventListener('input', function () {
      $('clip-vol-out').textContent = this.value + '%';
      var clip = getSelectedClip();
      if (clip) clip.volume = clamp(this.value / 100, 0, 2);
    });
    $('btn-mute-all-clips').addEventListener('click', function () {
      if (!state.clips.length) return;
      var allMuted = state.clips.every(function (c) { return Boolean(c.muted); });
      var nextMuted = !allMuted;
      state.clips.forEach(function (c) { c.muted = nextMuted; });
      updateInspectorUI();
      renderMediaBin();
      showToast(nextMuted ? 'Semua suara asli video dibisukan.' : 'Semua suara asli video diaktifkan kembali.');
    });

    // Speed controls
    function applySpeedToSelected(spd) {
      var clip = getSelectedClip();
      if (!clip) return showToast('Tambahkan klip video terlebih dahulu.');
      clip.speed = clamp(spd, 0.25, 3);
      resolveClipsAfterDrag(clip.id);
      recomputeTimeline();
      renderPreviewAt(state.currentTime);
    }
    document.querySelectorAll('#speed-preset-buttons .vs-speed-pill').forEach(function (btn) {
      btn.addEventListener('click', function () {
        applySpeedToSelected(Number(btn.dataset.speed));
      });
    });
    $('clip-speed-range').addEventListener('input', function () {
      applySpeedToSelected(Number(this.value));
    });
    $('speed-keep-audio-toggle').addEventListener('change', function () {
      state.keepAudioDuringSpeed = Boolean(this.checked);
    });
    $('speed-preserve-pitch-toggle').addEventListener('change', function () {
      state.preservePitch = Boolean(this.checked);
    });
    $('btn-apply-speed-all').addEventListener('click', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      state.clips.forEach(function (c) { c.speed = clip.speed; });
      resolveClipsAfterDrag(clip.id);
      recomputeTimeline();
      showToast('Kecepatan ' + clip.speed.toFixed(2) + 'x diterapkan ke semua klip.');
    });

    // Effects & Text
    $('aspect-ratio-select').addEventListener('change', function () {
      state.aspectRatio = this.value;
      updateBitrateReadout();
      renderPreviewAt(state.currentTime);
    });
    $('fit-mode-select').addEventListener('change', function () {
      state.fitMode = this.value;
      renderPreviewAt(state.currentTime);
    });
    $('filter-preset-select').addEventListener('change', function () {
      state.filterPreset = this.value;
      renderPreviewAt(state.currentTime);
    });
    $('fx-brightness').addEventListener('input', function () {
      state.brightness = Number(this.value);
      $('fx-bright-out').textContent = this.value + '%';
      renderPreviewAt(state.currentTime);
    });
    $('fx-contrast').addEventListener('input', function () {
      state.contrast = Number(this.value);
      $('fx-contrast-out').textContent = this.value + '%';
      renderPreviewAt(state.currentTime);
    });
    $('fx-saturate').addEventListener('input', function () {
      state.saturate = Number(this.value);
      $('fx-saturate-out').textContent = this.value + '%';
      renderPreviewAt(state.currentTime);
    });
    $('overlay-text-input').addEventListener('input', function () {
      state.overlayText = sanitizeText(this.value, 80);
      renderPreviewAt(state.currentTime);
    });
    $('overlay-pos-select').addEventListener('change', function () {
      state.overlayPos = this.value;
      renderPreviewAt(state.currentTime);
    });
    $('overlay-size-range').addEventListener('input', function () {
      state.overlaySize = Number(this.value);
      $('overlay-size-out').textContent = this.value + 'px';
      renderPreviewAt(state.currentTime);
    });
    $('overlay-color-input').addEventListener('input', function () {
      state.overlayColor = this.value;
      renderPreviewAt(state.currentTime);
    });

    // Compression & Export Modals
    $('compression-preset-select').addEventListener('change', function () {
      state.compressionPreset = this.value;
      updateBitrateReadout();
      refreshExportModalMeta();
    });
    $('preserve-audio-quality-toggle').addEventListener('change', function () {
      state.preserveAudioQuality = Boolean(this.checked);
      updateBitrateReadout();
    });
    $('btn-render-video').addEventListener('click', renderAndExportVideo);
    $('btn-open-export').addEventListener('click', function () { openExportModal('video'); });
    $('btn-export-mp3').addEventListener('click', exportAudioMp3);
    $('btn-export-mp3-quick').addEventListener('click', function () { openExportModal('mp3'); });
    if ($('btn-close-video-modal')) $('btn-close-video-modal').addEventListener('click', function () { closeExportModal(false); });
    if ($('btn-cancel-video-modal')) $('btn-cancel-video-modal').addEventListener('click', function () { closeExportModal(false); });
    if ($('btn-close-mp3-modal')) $('btn-close-mp3-modal').addEventListener('click', function () { closeExportModal(false); });
    if ($('btn-cancel-mp3-modal')) $('btn-cancel-mp3-modal').addEventListener('click', function () { closeExportModal(false); });
    if ($('export-modal-backdrop')) {
      $('export-modal-backdrop').addEventListener('click', function (e) {
        if (e.target === $('export-modal-backdrop')) closeExportModal(false);
      });
    }

    // Transport & Timeline
    $('btn-play-pause').addEventListener('click', togglePlayback);
    $('btn-jump-start').addEventListener('click', function () {
      if (state.playing) pausePlayback();
      renderPreviewAt(0);
    });
    $('btn-jump-end').addEventListener('click', function () {
      if (state.playing) pausePlayback();
      renderPreviewAt(state.totalDuration);
    });
    $('btn-split-clip').addEventListener('click', splitSelectedClipAtPlayhead);
    $('btn-move-left').addEventListener('click', function () { moveSelectedClip(-1); });
    $('btn-move-right').addEventListener('click', function () { moveSelectedClip(1); });
    $('btn-delete-clip').addEventListener('click', function () {
      if (state.selectedClipId) deleteClipById(state.selectedClipId);
    });
    $('timeline-zoom-range').addEventListener('input', function () {
      state.zoomPxPerSec = clamp(this.value, 30, 160);
      renderTimeline();
    });

    var ruler = $('timeline-ruler');
    var playheadCap = $('playhead-drag-cap');
    var videoLaneEl = $('video-track-lane');
    var audioLaneEl = $('audio-track-lane');

    function seekFromPointer(clientX) {
      var rect = ruler.getBoundingClientRect();
      var x = clamp(clientX - rect.left, 0, rect.width);
      var t = x / state.zoomPxPerSec;
      renderPreviewAt(t);
    }

    var draggingRuler = false;
    function beginPlayheadScrub(e) {
      if (dragOp) return;
      e.preventDefault();
      if (state.playing) pausePlayback();
      draggingRuler = true;
      seekFromPointer(e.clientX);
    }

    ruler.addEventListener('mousedown', beginPlayheadScrub);
    if (playheadCap) playheadCap.addEventListener('mousedown', beginPlayheadScrub);
    if (videoLaneEl) {
      videoLaneEl.addEventListener('mousedown', function (e) {
        if (e.target === videoLaneEl) beginPlayheadScrub(e);
      });
    }
    if (audioLaneEl) {
      audioLaneEl.addEventListener('mousedown', function (e) {
        if (e.target === audioLaneEl || (e.target.classList && e.target.classList.contains('vs-audio-empty-hint'))) {
          beginPlayheadScrub(e);
        }
      });
    }
    window.addEventListener('mousemove', function (e) {
      if (draggingRuler) seekFromPointer(e.clientX);
    });
    window.addEventListener('mouseup', function () {
      draggingRuler = false;
    });
    ruler.addEventListener('keydown', function (e) {
      if (!state.clips.length || state.totalDuration <= 0) return;
      var step = e.shiftKey ? 1 : 0.2;
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        if (state.playing) pausePlayback();
        renderPreviewAt(clamp(state.currentTime - step, 0, state.totalDuration));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (state.playing) pausePlayback();
        renderPreviewAt(clamp(state.currentTime + step, 0, state.totalDuration));
      } else if (e.key === 'Home') {
        e.preventDefault();
        if (state.playing) pausePlayback();
        renderPreviewAt(0);
      } else if (e.key === 'End') {
        e.preventDefault();
        if (state.playing) pausePlayback();
        renderPreviewAt(state.totalDuration);
      }
    });

    window.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && state.activeExportModal) {
        e.preventDefault();
        closeExportModal(false);
        return;
      }
      if (state.processing || state.activeExportModal) return;
      var tag = e.target && e.target.tagName ? e.target.tagName.toLowerCase() : '';
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (e.target && e.target.isContentEditable)) {
        return;
      }
      if (e.code === 'Space' && (!e.target || e.target.tagName.toLowerCase() !== 'button')) {
        e.preventDefault();
        togglePlayback();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && state.selectedClipId) {
        e.preventDefault();
        deleteClipById(state.selectedClipId);
      }
    });

    window.addEventListener('resize', updateDesktopAvailability);

    window.addEventListener('beforeunload', function () {
      state.clips.forEach(function (c) {
        try { URL.revokeObjectURL(c.objectUrl); } catch (e) {}
      });
      if (state.music && state.music.objectUrl) {
        try { URL.revokeObjectURL(state.music.objectUrl); } catch (e) {}
      }
      if (state.lastExportUrl) {
        try { URL.revokeObjectURL(state.lastExportUrl); } catch (e) {}
      }
      if (audioEngine.ctx) {
        try { audioEngine.ctx.close(); } catch (e) {}
      }
    });
  }

  function init() {
    syncThemeFromStorage();
    updateDesktopAvailability();
    updateBitrateReadout();
    recomputeTimeline();
    bindEvents();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
