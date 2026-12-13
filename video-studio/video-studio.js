(function () {
  'use strict';

  var THEME_KEY = 'aliRafqiFileStudio.theme.v1';
  var MAX_VIDEO_BYTES = 250 * 1024 * 1024;
  var MAX_AUDIO_BYTES = 120 * 1024 * 1024;
  var MAX_CLIPS = 12;

  var ALLOWED_VIDEO_EXT = ['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv'];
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
    music: null, // { name, file, objectUrl, duration, audioBuffer, volume, offset, loop }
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
    var allowExt = kind === 'video' ? ALLOWED_VIDEO_EXT : ALLOWED_AUDIO_EXT;
    if (allowExt.indexOf(ext) === -1) {
      return { ok: false, reason: 'Format .' + (ext || '?') + ' tidak didukung untuk ' + kind + '.' };
    }
    var mime = String(file.type || '').toLowerCase();
    if (mime) {
      var mimeOk = kind === 'video'
        ? mime.indexOf('video/') === 0
        : (mime.indexOf('audio/') === 0 || mime === 'video/webm' || mime === 'video/mp4');
      if (!mimeOk) {
        return { ok: false, reason: 'Tipe file tidak cocok dengan ' + kind + '.' };
      }
    }
    var maxBytes = kind === 'video' ? MAX_VIDEO_BYTES : MAX_AUDIO_BYTES;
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
    if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|Tablet/i.test(ua)) {
      return false;
    }
    if (/Mac/i.test(platform + ' ' + ua) && touch > 1) {
      return false;
    }
    if (window.matchMedia && window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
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
    var dur = Math.max(0.1, clip.duration || 0.1);
    var start = clamp(clip.trimStart, 0, Math.max(0, dur - 0.1));
    var end = clamp(clip.trimEnd, start + 0.1, dur);
    var speed = clamp(clip.speed, 0.25, 3);
    return (end - start) / speed;
  }

  function recomputeTimeline() {
    var segments = [];
    var cursor = 0;

    for (var i = 0; i < state.clips.length; i++) {
      var clip = state.clips[i];
      var activeDur = getClipActiveDuration(clip);
      var effTrans = 0;
      if (i < state.clips.length - 1) {
        var nextDur = getClipActiveDuration(state.clips[i + 1]);
        effTrans = Math.min(clamp(clip.transitionDuration, 0, 2), activeDur * 0.45, nextDur * 0.45);
      }
      var start = cursor;
      var end = start + activeDur;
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
    state.totalDuration = segments.length ? segments[segments.length - 1].timelineEnd : 0;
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
    renderTimeline();
    updateInspectorUI();
  }

  function sampleTimelineAt(t) {
    var segs = state.segments;
    if (!segs.length) return null;
    var clampedT = clamp(t, 0, state.totalDuration);

    for (var i = 0; i < segs.length; i++) {
      var seg = segs[i];
      var isLast = i === segs.length - 1;
      var overlap = seg.effectiveTransition;
      var transStart = seg.timelineEnd - overlap;

      if (clampedT <= seg.timelineEnd || isLast) {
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
    var v = clip.videoEl;
    if (!v || !v.videoWidth || !v.videoHeight) return;

    var rot = (clip.rotation || 0) % 360;
    var rotated = rot === 90 || rot === 270;
    var srcW = rotated ? v.videoHeight : v.videoWidth;
    var srcH = rotated ? v.videoWidth : v.videoHeight;

    var scale = state.fitMode === 'cover'
      ? Math.max(dstW / srcW, dstH / srcH)
      : Math.min(dstW / srcW, dstH / srcH);

    var drawW = v.videoWidth * scale;
    var drawH = v.videoHeight * scale;

    ctx.save();
    ctx.translate(dstW / 2, dstH / 2);
    if (rot) ctx.rotate((rot * Math.PI) / 180);
    if (clip.flipH) ctx.scale(-1, 1);
    ctx.drawImage(v, -drawW / 2, -drawH / 2, drawW, drawH);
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
    var tasks = [seekVideoElement(sample.clip.videoEl, sample.sourceTime)];
    if (sample.inTransition && sample.nextClip) {
      tasks.push(seekVideoElement(sample.nextClip.videoEl, sample.nextSourceTime));
    }
    await Promise.all(tasks);
    if (token !== state.seekRenderToken) return;
    renderSampleToCanvas(canvas, sample);
  }

  function updateTimecodeAndPlayhead() {
    var curEl = $('timecode-current');
    if (curEl) curEl.textContent = formatTime(state.currentTime);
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
    if (!ctx || !clip.videoEl) return;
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
      try { c.videoEl.pause(); } catch (e) {}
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
    var src = ctx.createBufferSource();
    src.buffer = state.music.audioBuffer;
    src.loop = Boolean(state.music.loop);
    var gain = ctx.createGain();
    gain.gain.value = clamp(state.music.volume, 0, 2);
    src.connect(gain);
    gain.connect(targetDestination);
    if (monitorGain) gain.connect(monitorGain);

    var musicStart = state.music.offset || 0;
    var rel = startTimelineSec - musicStart;
    if (rel >= 0) {
      var bufOffset = rel % state.music.audioBuffer.duration;
      src.start(0, bufOffset);
    } else {
      src.start(ctx.currentTime + Math.abs(rel), 0);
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
      if (sample) {
        syncPlayingVideos(sample);
        renderSampleToCanvas($('preview-canvas'), sample);
      }
      updateTimecodeAndPlayhead();
      state.rafId = requestAnimationFrame(step);
    }

    state.rafId = requestAnimationFrame(step);
  }

  function syncPlayingVideos(sample) {
    var active = sample.clip;
    var next = sample.inTransition ? sample.nextClip : null;

    state.clips.forEach(function (c) {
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

  async function addVideoFiles(fileList) {
    var files = fileList ? Array.prototype.slice.call(fileList) : [];
    if (!files.length) return;
    if (state.playing) pausePlayback();

    var added = 0;
    for (var i = 0; i < files.length; i++) {
      if (state.clips.length >= MAX_CLIPS) {
        showToast('Maksimal ' + MAX_CLIPS + ' klip video dalam satu timeline.');
        break;
      }
      var file = files[i];
      var check = validateMediaFile(file, 'video');
      if (!check.ok) {
        showToast(check.reason);
        continue;
      }
      try {
        var clip = await loadVideoClip(file);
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
      setStatus(added + ' klip video siap diedit.');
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
              name: sanitizeText(file.name, 90) || 'video.mp4',
              file: file,
              objectUrl: objectUrl,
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
      meta.textContent = formatTime(getClipActiveDuration(clip)) + ' · ' + clip.speed.toFixed(2) + 'x' + (clip.muted ? ' · Bisu' : '');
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
        if (seg) renderPreviewAt(seg.timelineStart + 0.02);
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

  function renderTimeline() {
    var pxPerSec = state.zoomPxPerSec;
    var totalWidth = Math.max(640, Math.ceil((state.totalDuration + 2) * pxPerSec));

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

    // Video 1 Track
    var vLane = $('video-track-lane');
    if (vLane) {
      vLane.replaceChildren();
      state.segments.forEach(function (seg, idx) {
        var clip = seg.clip;
        var left = seg.timelineStart * pxPerSec;
        var visualDur = Math.max(0.15, seg.activeDuration - seg.effectiveTransition);
        var width = Math.max(36, visualDur * pxPerSec);

        var block = document.createElement('button');
        block.type = 'button';
        block.className = 'vs-timeline-clip' + (clip.id === state.selectedClipId ? ' is-selected' : '');
        block.style.left = left.toFixed(1) + 'px';
        block.style.width = width.toFixed(1) + 'px';

        var title = document.createElement('strong');
        title.textContent = clip.name;
        var sub = document.createElement('small');
        sub.textContent = formatTime(seg.activeDuration) + ' · ' + clip.speed.toFixed(2) + 'x';
        block.appendChild(title);
        block.appendChild(sub);

        block.addEventListener('click', function () {
          selectClip(clip.id);
          renderPreviewAt(seg.timelineStart + 0.02);
        });
        vLane.appendChild(block);

        if (idx < state.segments.length - 1) {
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

    // Audio 1 Track
    var aLane = $('audio-track-lane');
    if (aLane) {
      aLane.replaceChildren();
      if (state.music) {
        var mBlock = document.createElement('div');
        mBlock.className = 'vs-audio-block';
        var mLeft = (state.music.offset || 0) * pxPerSec;
        var mDur = state.music.loop ? Math.max(state.music.duration, state.totalDuration - (state.music.offset || 0)) : state.music.duration;
        mBlock.style.left = mLeft.toFixed(1) + 'px';
        mBlock.style.width = Math.max(80, mDur * pxPerSec).toFixed(1) + 'px';

        var label = document.createElement('span');
        label.textContent = '♫ ' + state.music.name + ' (' + Math.round(state.music.volume * 100) + '%)';
        mBlock.appendChild(label);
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
    var idx = getSelectedClipIndex();
    var busy = Boolean(state.processing);

    if ($('btn-add-video')) $('btn-add-video').disabled = busy || clipCount >= MAX_CLIPS;
    if ($('btn-empty-upload')) $('btn-empty-upload').disabled = busy;
    if ($('btn-add-audio-shortcut')) $('btn-add-audio-shortcut').disabled = busy;
    if ($('btn-upload-audio')) $('btn-upload-audio').disabled = busy;
    if ($('btn-remove-audio')) $('btn-remove-audio').disabled = busy || !hasMusic;

    if ($('music-volume-range')) $('music-volume-range').disabled = !hasMusic;
    if ($('music-offset-range')) $('music-offset-range').disabled = !hasMusic;
    if ($('music-loop-toggle')) $('music-loop-toggle').disabled = !hasMusic;

    if ($('clip-mute-toggle')) $('clip-mute-toggle').disabled = !hasClips;
    if ($('clip-volume-range')) $('clip-volume-range').disabled = !hasClips;
    var muteAllBtn = $('btn-mute-all-clips');
    if (muteAllBtn) {
      muteAllBtn.disabled = !hasClips;
      var allMuted = hasClips && state.clips.every(function (c) { return Boolean(c.muted); });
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
      btn.disabled = !hasClips;
    });
    if ($('clip-speed-range')) $('clip-speed-range').disabled = !hasClips;
    if ($('speed-keep-audio-toggle')) $('speed-keep-audio-toggle').disabled = !hasClips;
    if ($('speed-preserve-pitch-toggle')) $('speed-preserve-pitch-toggle').disabled = !hasClips;
    if ($('btn-apply-speed-all')) $('btn-apply-speed-all').disabled = !hasMulti || busy;

    if ($('btn-render-video')) $('btn-render-video').disabled = !hasClips || busy;
    if ($('btn-export-mp3')) $('btn-export-mp3').disabled = (!hasClips && !hasMusic) || busy;
    if ($('btn-export-mp3-quick')) $('btn-export-mp3-quick').disabled = (!hasClips && !hasMusic) || busy;
    var mp3Source = $('mp3-source-select');
    if (mp3Source) {
      var selOpt = mp3Source.querySelector('option[value="selected"]');
      if (selOpt) selOpt.disabled = !hasClips;
      if (!hasClips && mp3Source.value === 'selected') mp3Source.value = 'timeline';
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
    $('inspector-clip-dur').textContent = formatTime(getClipActiveDuration(clip));

    if ($('btn-clip-rotate')) {
      $('btn-clip-rotate').textContent = clip.rotation ? 'Putar 90° (' + clip.rotation + '°)' : 'Putar 90°';
    }
    if ($('btn-clip-flip')) {
      $('btn-clip-flip').textContent = clip.flipH ? 'Balik Horizontal (Aktif)' : 'Balik Horizontal';
    }

    var trimStartInput = $('clip-trim-start');
    var trimEndInput = $('clip-trim-end');
    trimStartInput.max = clip.duration.toFixed(1);
    trimEndInput.max = clip.duration.toFixed(1);
    trimStartInput.value = clip.trimStart.toFixed(1);
    trimEndInput.value = clip.trimEnd.toFixed(1);
    $('trim-start-out').textContent = clip.trimStart.toFixed(1) + 's';
    $('trim-end-out').textContent = clip.trimEnd.toFixed(1) + 's';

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
    var tmp = state.clips[idx];
    state.clips[idx] = state.clips[target];
    state.clips[target] = tmp;
    recomputeTimeline();
    renderPreviewAt(state.currentTime);
    setStatus('Urutan klip dipindahkan.');
  }

  async function duplicateSelectedClip() {
    var clip = getSelectedClip();
    if (!clip) return;
    if (state.clips.length >= MAX_CLIPS) {
      showToast('Maksimal ' + MAX_CLIPS + ' klip video dalam satu timeline.');
      return;
    }
    if (state.playing) pausePlayback();
    var media = await createClonedVideoElement(clip.file, clip.trimStart);
    var copyName = clip.name.indexOf(' (Salinan)') !== -1 ? clip.name : clip.name + ' (Salinan)';
    var dup = {
      id: 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name: sanitizeText(copyName, 90) || clip.name,
      file: clip.file,
      objectUrl: media.objectUrl,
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
    var idx = state.clips.indexOf(clip);
    state.clips.splice(idx + 1, 0, dup);
    state.selectedClipId = dup.id;
    recomputeTimeline();
    await renderPreviewAt(state.currentTime);
    setStatus('Klip "' + clip.name + '" diduplikasi dengan semua pengaturannya.');
  }

  async function splitSelectedClipAtPlayhead() {
    var sample = sampleTimelineAt(state.currentTime);
    if (!sample) return;
    var clip = sample.clip;
    var splitSrc = sample.sourceTime;
    if (splitSrc - clip.trimStart < 0.25 || clip.trimEnd - splitSrc < 0.25) {
      showToast('Posisikan playhead minimal 0.25 detik dari ujung klip untuk memotong.');
      return;
    }
    if (state.clips.length >= MAX_CLIPS) {
      showToast('Maksimal ' + MAX_CLIPS + ' klip dalam timeline.');
      return;
    }
    if (state.playing) pausePlayback();

    var media = await createClonedVideoElement(clip.file, splitSrc);
    var origEnd = clip.trimEnd;
    clip.trimEnd = splitSrc;

    var clone = {
      id: 'clip-' + Date.now() + '-' + Math.random().toString(36).slice(2, 6),
      name: sanitizeText(clip.name + ' (Bagian 2)', 90) || clip.name,
      file: clip.file,
      objectUrl: media.objectUrl,
      videoEl: media.videoEl,
      thumbUrl: clip.thumbUrl,
      duration: clip.duration,
      trimStart: splitSrc,
      trimEnd: origEnd,
      speed: clip.speed,
      muted: clip.muted,
      volume: clip.volume,
      rotation: clip.rotation,
      flipH: clip.flipH,
      transitionOut: clip.transitionOut,
      transitionDuration: clip.transitionDuration
    };

    var idx = state.clips.indexOf(clip);
    state.clips.splice(idx + 1, 0, clone);
    state.selectedClipId = clone.id;
    recomputeTimeline();
    await renderPreviewAt(state.currentTime);
    setStatus('Klip berhasil dipisah di ' + formatTime(state.currentTime) + '.');
  }

  function setExportProgress(visible, label, pct) {
    var box = $('export-progress-box');
    if (box) box.hidden = !visible;
    if (label) $('export-progress-label').textContent = label;
    var safePct = clamp(Math.round(pct || 0), 0, 100);
    $('export-progress-pct').textContent = safePct + '%';
    $('export-progress-bar').style.width = safePct + '%';
  }

  function showExportResult(blob, filename) {
    if (state.lastExportUrl) {
      try { URL.revokeObjectURL(state.lastExportUrl); } catch (e) {}
    }
    var url = URL.createObjectURL(blob);
    state.lastExportUrl = url;

    var resultBox = $('export-result-box');
    resultBox.hidden = false;
    $('export-result-name').textContent = filename;
    $('export-result-size').textContent = formatBytes(blob.size);
    var link = $('export-download-link');
    link.href = url;
    link.download = filename;
    if (typeof resultBox.scrollIntoView === 'function') {
      resultBox.scrollIntoView({ block: 'nearest' });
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
    activateTab('export');
    setExportProgress(true, 'Menyiapkan ekstraksi audio MP3...', 10);

    try {
      var ctx = ensureAudioEngine();
      var OfflineCtx = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      if (!OfflineCtx) throw new Error('Browser tidak mendukung OfflineAudioContext.');

      var targetDuration = sourceMode === 'selected' && getSelectedClip()
        ? getClipActiveDuration(getSelectedClip())
        : (state.totalDuration > 0 ? state.totalDuration : (state.music ? state.music.duration : 0));

      if (targetDuration <= 0) throw new Error('Durasi audio kosong.');

      var sampleRate = 44100;
      var frameCount = Math.max(1, Math.ceil(targetDuration * sampleRate));
      var offline = new OfflineCtx(2, frameCount, sampleRate);
      var hasAnyAudio = false;

      setExportProgress(true, 'Menggabungkan trek audio...', 35);

      if (sourceMode === 'selected' && getSelectedClip()) {
        var sel = getSelectedClip();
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
          if (!state.keepAudioDuringSpeed || c.muted || c.volume <= 0) continue;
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

        if (state.music && state.music.audioBuffer) {
          var mSrc = offline.createBufferSource();
          mSrc.buffer = state.music.audioBuffer;
          mSrc.loop = Boolean(state.music.loop);
          var mGain = offline.createGain();
          mGain.gain.value = clamp(state.music.volume, 0, 2);
          mSrc.connect(mGain);
          mGain.connect(offline.destination);
          mSrc.start(clamp(state.music.offset, 0, targetDuration), 0);
          hasAnyAudio = true;
        }
      }

      if (!hasAnyAudio) {
        throw new Error('Tidak ada trek suara aktif pada video atau musik yang dipilih.');
      }

      setExportProgress(true, 'Merender gelombang audio...', 65);
      var rendered = await offline.startRendering();

      setExportProgress(true, 'Mengompresi ke MP3 (' + kbps + ' kbps)...', 85);
      var projectSlug = sanitizeText($('project-title-input').value, 40).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'alidev-audio';
      var outBlob = encodeAudioBufferToMp3(rendered, kbps);
      var outName = projectSlug + '.mp3';
      if (!outBlob) {
        outBlob = encodeAudioBufferToWav(rendered);
        outName = projectSlug + '.wav';
        showToast('Encoder MP3 tidak tersedia offline; diekspor sebagai WAV jernih.');
      }

      setExportProgress(true, 'Selesai!', 100);
      showExportResult(outBlob, outName);
      setStatus('Audio berhasil diekspor: ' + outName);
    } catch (err) {
      showToast(err.message || 'Gagal mengekstrak audio.');
      setStatus('Gagal ekspor MP3: ' + (err.message || 'error'));
      setExportProgress(false);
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
    activateTab('export');
    setExportProgress(true, 'Menyiapkan kanvas render & aliran audio...', 5);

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
      // Prime first frame
      await seekVideoElement(state.clips[0].videoEl, state.clips[0].trimStart);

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
            setExportProgress(true, 'Menyelesaikan berkas video...', 98);
            try { recorder.stop(); } catch (e) {}
            return;
          }

          var sample = sampleTimelineAt(elapsed);
          if (sample) {
            syncPlayingVideos(sample);
            renderSampleToCanvas(exportCanvas, sample);
            renderSampleToCanvas($('preview-canvas'), sample);
          }
          if (canvasVideoTrack && typeof canvasVideoTrack.requestFrame === 'function') {
            try { canvasVideoTrack.requestFrame(); } catch (e) {}
          }
          state.currentTime = elapsed;
          updateTimecodeAndPlayhead();

          var pct = 10 + (elapsed / state.totalDuration) * 85;
          setExportProgress(true, 'Merender video (' + formatTime(elapsed) + ' / ' + formatTime(state.totalDuration) + ')', pct);
        }, 33);
      });

      var ext = (exportBlob.type || '').indexOf('mp4') !== -1 ? 'mp4' : 'webm';
      var slug = sanitizeText($('project-title-input').value, 40).replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/^-|-$/g, '') || 'alidev-video';
      var fileName = slug + '.' + ext;

      setExportProgress(true, 'Selesai!', 100);
      showExportResult(exportBlob, fileName);
      setStatus('Video selesai dirender (' + formatBytes(exportBlob.size) + ', audio ' + (cfg.audioBps / 1000) + ' kbps).');
    } catch (err) {
      showToast(err.message || 'Gagal merender video.');
      setStatus('Ekspor video gagal.');
      setExportProgress(false);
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
    $('btn-empty-upload').addEventListener('click', function () { $('studio-video-input').click(); });
    $('btn-add-audio-shortcut').addEventListener('click', function () {
      activateTab('audio');
      $('studio-audio-input').click();
    });
    $('btn-upload-audio').addEventListener('click', function () { $('studio-audio-input').click(); });
    $('btn-remove-audio').addEventListener('click', removeMusicTrack);

    $('studio-video-input').addEventListener('change', function (e) {
      addVideoFiles(e.target.files);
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
      if (e.dataTransfer && e.dataTransfer.files) addVideoFiles(e.dataTransfer.files);
    });

    // Clip Trim, Rotate, Flip, Duplicate
    $('clip-trim-start').addEventListener('input', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      clip.trimStart = clamp(this.value, 0, Math.max(0, clip.trimEnd - 0.1));
      recomputeTimeline();
      renderPreviewAt(state.currentTime);
    });
    $('clip-trim-end').addEventListener('input', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      clip.trimEnd = clamp(this.value, clip.trimStart + 0.1, clip.duration);
      recomputeTimeline();
      renderPreviewAt(state.currentTime);
    });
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
      clip.transitionDuration = clamp(this.value, 0.2, 1.8);
      recomputeTimeline();
      renderPreviewAt(state.currentTime);
    });
    $('btn-apply-transition-all').addEventListener('click', function () {
      var clip = getSelectedClip();
      if (!clip) return;
      state.clips.forEach(function (c) {
        c.transitionOut = clip.transitionOut;
        c.transitionDuration = clip.transitionDuration;
      });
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

    // Compression & Export
    $('compression-preset-select').addEventListener('change', function () {
      state.compressionPreset = this.value;
      updateBitrateReadout();
    });
    $('preserve-audio-quality-toggle').addEventListener('change', function () {
      state.preserveAudioQuality = Boolean(this.checked);
      updateBitrateReadout();
    });
    $('btn-render-video').addEventListener('click', renderAndExportVideo);
    $('btn-open-export').addEventListener('click', function () { activateTab('export'); });
    $('btn-export-mp3').addEventListener('click', exportAudioMp3);
    $('btn-export-mp3-quick').addEventListener('click', exportAudioMp3);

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
    function seekFromPointer(clientX) {
      var rect = ruler.getBoundingClientRect();
      var x = clamp(clientX - rect.left, 0, rect.width);
      var t = x / state.zoomPxPerSec;
      renderPreviewAt(t);
    }
    var draggingRuler = false;
    ruler.addEventListener('mousedown', function (e) {
      if (state.playing) pausePlayback();
      draggingRuler = true;
      seekFromPointer(e.clientX);
    });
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
