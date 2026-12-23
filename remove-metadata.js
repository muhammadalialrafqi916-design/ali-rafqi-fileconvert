/**
 * Standalone Metadata Remover for AliDev File Studio (100% client-side, zero uploads).
 * Losslessly strips hidden privacy metadata (EXIF/GPS, XMP, IPTC, author/dates,
 * ID3/INFO tags, MP4/MOV udta/meta/XMP) without re-encoding media or shifting
 * video chunk offsets.
 *
 * Works in both browsers (window.AliDevRemoveMetadata) and Node.js (module.exports).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.AliDevRemoveMetadata = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAX_METADATA_BYTES = 80 * 1024 * 1024;

  var CATEGORY_SPECS = {
    auto: {
      label: 'Semua (Foto, PDF, Video, Audio)',
      accept: 'image/jpeg,image/png,image/webp,application/pdf,video/mp4,video/quicktime,audio/mpeg,audio/wav,.jpg,.jpeg,.png,.webp,.pdf,.mp4,.mov,.m4v,.mp3,.wav',
      extensions: ['jpg', 'jpeg', 'png', 'webp', 'pdf', 'mp4', 'mov', 'm4v', 'mp3', 'wav'],
      requirements: 'JPG, PNG, WebP, PDF, MP4, MOV, MP3, WAV · maks. 10 file'
    },
    image: {
      label: 'Foto (JPG, PNG, WebP)',
      accept: 'image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp',
      extensions: ['jpg', 'jpeg', 'png', 'webp'],
      requirements: 'JPG, PNG, WebP · maks. 10 file'
    },
    pdf: {
      label: 'Dokumen PDF',
      accept: 'application/pdf,.pdf',
      extensions: ['pdf'],
      requirements: 'PDF · maks. 10 file'
    },
    video: {
      label: 'Video (MP4, MOV)',
      accept: 'video/mp4,video/quicktime,.mp4,.mov,.m4v',
      extensions: ['mp4', 'mov', 'm4v'],
      requirements: 'MP4, MOV · maks. 10 file'
    },
    audio: {
      label: 'Audio (MP3, WAV)',
      accept: 'audio/mpeg,audio/wav,.mp3,.wav',
      extensions: ['mp3', 'wav'],
      requirements: 'MP3, WAV · maks. 10 file'
    }
  };

  function readAscii(bytes, start, len) {
    var out = '';
    var end = Math.min(bytes.length, start + len);
    for (var i = Math.max(0, start); i < end; i++) {
      out += String.fromCharCode(bytes[i]);
    }
    return out;
  }

  function writeAscii(bytes, start, str) {
    for (var i = 0; i < str.length && start + i < bytes.length; i++) {
      bytes[start + i] = str.charCodeAt(i) & 0xff;
    }
  }

  function concatChunks(chunks) {
    var total = 0;
    for (var i = 0; i < chunks.length; i++) total += chunks[i].length;
    var out = new Uint8Array(total);
    var offset = 0;
    for (var j = 0; j < chunks.length; j++) {
      out.set(chunks[j], offset);
      offset += chunks[j].length;
    }
    return out;
  }

  function readUint32BE(bytes, pos) {
    return (
      (bytes[pos] << 24) |
      (bytes[pos + 1] << 16) |
      (bytes[pos + 2] << 8) |
      bytes[pos + 3]
    ) >>> 0;
  }

  function readUint32LE(bytes, pos) {
    return (
      bytes[pos] |
      (bytes[pos + 1] << 8) |
      (bytes[pos + 2] << 16) |
      (bytes[pos + 3] << 24)
    ) >>> 0;
  }

  function writeUint32LE(bytes, pos, val) {
    bytes[pos] = val & 0xff;
    bytes[pos + 1] = (val >>> 8) & 0xff;
    bytes[pos + 2] = (val >>> 16) & 0xff;
    bytes[pos + 3] = (val >>> 24) & 0xff;
  }

  function readUint64BEAsNumber(bytes, pos) {
    var hi = readUint32BE(bytes, pos);
    var lo = readUint32BE(bytes, pos + 4);
    if (hi > 0x1fffff) return -1; // exceeds JS safe integer
    return hi * 4294967296 + lo;
  }

  function addUnique(list, label) {
    if (list.indexOf(label) === -1) list.push(label);
  }

  function detectFormat(bytes, filename) {
    if (!bytes || bytes.length < 4) return null;
    // JPEG
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
    // PNG
    if (
      bytes.length >= 8 &&
      bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
      bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
    ) return 'png';
    // RIFF container (WebP / WAV)
    if (bytes.length >= 12 && readAscii(bytes, 0, 4) === 'RIFF') {
      var form = readAscii(bytes, 8, 4);
      if (form === 'WEBP') return 'webp';
      if (form === 'WAVE') return 'wav';
    }
    // PDF
    if (bytes.length >= 5 && readAscii(bytes, 0, 5) === '%PDF-') return 'pdf';
    // ISO BMFF (MP4 / MOV)
    if (bytes.length >= 12 && readAscii(bytes, 4, 4) === 'ftyp') {
      var brand = readAscii(bytes, 8, 4).toLowerCase();
      if (brand === 'heic' || brand === 'heix' || brand === 'hevc' || brand === 'mif1' || brand === 'msf1' || brand === 'avif') {
        return null;
      }
      if (brand === 'qt  ') return 'mov';
      return 'mp4';
    }
    // MP3 (ID3v2 header or MPEG frame sync)
    if (bytes.length >= 10 && readAscii(bytes, 0, 3) === 'ID3') return 'mp3';
    if (bytes.length >= 2 && bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0) {
      var ext = String(filename || '').split('.').pop().toLowerCase();
      if (ext === 'mp3' || ext === 'mpeg' || !ext) return 'mp3';
    }
    // QuickTime movie starting with moov/mdat/wide/free
    if (bytes.length >= 8) {
      var top = readAscii(bytes, 4, 4);
      if ((top === 'moov' || top === 'wide' || top === 'free' || top === 'skip') && /\.mov$/i.test(String(filename || ''))) {
        return 'mov';
      }
    }
    return null;
  }

  function formatToCategory(fmt) {
    if (fmt === 'jpeg' || fmt === 'png' || fmt === 'webp') return 'image';
    if (fmt === 'pdf') return 'pdf';
    if (fmt === 'mp4' || fmt === 'mov') return 'video';
    if (fmt === 'mp3' || fmt === 'wav') return 'audio';
    return null;
  }

  function stripJpegMetadata(bytes) {
    if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) {
      throw new Error('Header JPG tidak valid.');
    }
    var chunks = [bytes.subarray(0, 2)];
    var removed = [];
    var pos = 2;
    var n = bytes.length;
    var reachedSos = false;

    while (pos + 1 < n) {
      if (bytes[pos] !== 0xff) {
        // Malformed gap before SOS — preserve remainder safely rather than corrupting image
        chunks.push(bytes.subarray(pos));
        break;
      }
      while (pos < n && bytes[pos] === 0xff) pos++;
      if (pos >= n) break;
      var marker = bytes[pos++];

      // Standalone markers without length
      if (marker === 0x00 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
        chunks.push(new Uint8Array([0xff, marker]));
        continue;
      }
      if (marker === 0xd9) { // EOI
        chunks.push(new Uint8Array([0xff, 0xd9]));
        if (pos < n) addUnique(removed, 'Data tambahan akhir file');
        break;
      }
      if (marker === 0xda) { // SOS — copy entropy stream verbatim up to real EOI
        var scanStart = pos - 2;
        reachedSos = true;
        // Trim appended Motion Photo trailer (Pixel/Samsung) only when EOI is
        // immediately followed by a recognizable trailer signature.
        var sliceEnd = n;
        if (n - pos > 32) {
          for (var s = n - 1; s >= pos + 1; s--) {
            if (bytes[s - 1] === 0xff && bytes[s] === 0xd9) {
              var markerPos = s + 1;
              if (n - markerPos < 8) {
                break; // Normal JPEG ending at EOF
              }
              var trailerCheck = readAscii(bytes, markerPos, Math.min(32, n - markerPos));
              var hasFtypHeader = (n - markerPos >= 12) && readAscii(bytes, markerPos + 4, 4) === 'ftyp';
              if (
                hasFtypHeader ||
                trailerCheck.indexOf('SEFT') !== -1 ||
                trailerCheck.indexOf('MotionPhoto') !== -1 ||
                trailerCheck.indexOf('ftyp') === 0
              ) {
                sliceEnd = markerPos;
                addUnique(removed, 'Klip Motion Photo');
                break;
              }
              // Keep scanning backwards in case 0xFFD9 appeared inside an appended MP4 trailer
            }
          }
        }
        chunks.push(bytes.subarray(scanStart, sliceEnd));
        break;
      }

      if (pos + 2 > n) break;
      var segLen = (bytes[pos] << 8) | bytes[pos + 1];
      if (segLen < 2 || pos + segLen > n) {
        throw new Error('Struktur segmen JPG rusak atau terpotong.');
      }
      var segStart = pos - 2;
      var segEnd = pos + segLen;
      var payloadStart = pos + 2;

      var shouldStrip = false;
      if (marker === 0xe1) { // APP1 (EXIF, XMP, extended XMP)
        var head1 = readAscii(bytes, payloadStart, Math.min(29, segEnd - payloadStart));
        if (head1.indexOf('Exif') === 0) addUnique(removed, 'EXIF/GPS');
        else if (head1.indexOf('http://ns.adobe.com/xap') === 0 || head1.indexOf('http://ns.adobe.com/xmp') === 0) addUnique(removed, 'XMP');
        else addUnique(removed, 'APP1');
        shouldStrip = true;
      } else if (marker === 0xe2) { // APP2 — keep ICC_PROFILE for accurate colors
        var iccSig = readAscii(bytes, payloadStart, Math.min(12, segEnd - payloadStart));
        if (iccSig.indexOf('ICC_PROFILE') !== 0) {
          addUnique(removed, 'Segmen APP2');
          shouldStrip = true;
        }
      } else if (marker === 0xed) { // APP13 (IPTC / Photoshop)
        addUnique(removed, 'IPTC/Photoshop');
        shouldStrip = true;
      } else if (marker === 0xec) { // APP12 (Ducky / camera tags)
        addUnique(removed, 'Tag Kamera');
        shouldStrip = true;
      } else if (marker >= 0xe3 && marker <= 0xef && marker !== 0xee) {
        // Keep APP14 (Adobe) so CMYK/YCbCr colors stay accurate; strip APP3..APP11, APP15
        addUnique(removed, 'Segmen Metadata');
        shouldStrip = true;
      } else if (marker === 0xfe) { // COM comment
        addUnique(removed, 'Komentar');
        shouldStrip = true;
      }

      if (!shouldStrip) {
        chunks.push(bytes.subarray(segStart, segEnd));
      }
      pos = segEnd;
    }

    if (!reachedSos) {
      throw new Error('File JPG tidak lengkap atau tidak memiliki data gambar.');
    }

    return {
      bytes: concatChunks(chunks),
      mimeType: 'image/jpeg',
      removed: removed
    };
  }

  function stripPngMetadata(bytes) {
    if (bytes.length < 33) throw new Error('File PNG tidak valid atau kosong.');
    var chunks = [bytes.subarray(0, 8)];
    var removed = [];
    var pos = 8;
    var n = bytes.length;
    var sawIend = false;
    var stripTypes = {
      eXIf: 'EXIF/GPS',
      tEXt: 'Teks/Prompt',
      zTXt: 'Teks Terkompresi',
      iTXt: 'XMP/Teks',
      tIME: 'Tanggal Edit'
    };

    while (pos + 12 <= n) {
      var len = readUint32BE(bytes, pos);
      var totalLen = len + 12;
      if (pos + totalLen > n) {
        throw new Error('Struktur chunk PNG rusak atau terpotong.');
      }
      var type = readAscii(bytes, pos + 4, 4);
      if (Object.prototype.hasOwnProperty.call(stripTypes, type)) {
        addUnique(removed, stripTypes[type]);
      } else {
        chunks.push(bytes.subarray(pos, pos + totalLen));
      }
      pos += totalLen;
      if (type === 'IEND') {
        sawIend = true;
        break;
      }
    }

    if (!sawIend) throw new Error('Struktur akhir file PNG (IEND) tidak ditemukan.');
    return {
      bytes: concatChunks(chunks),
      mimeType: 'image/png',
      removed: removed
    };
  }

  function stripWebpMetadata(bytes) {
    if (bytes.length < 16 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WEBP') {
      throw new Error('File WebP tidak valid.');
    }
    var chunks = [];
    var removed = [];
    var pos = 12;
    var n = bytes.length;

    while (pos + 8 <= n) {
      var fourcc = readAscii(bytes, pos, 4);
      var size = readUint32LE(bytes, pos + 4);
      var padded = size + (size & 1);
      var end = Math.min(n, pos + 8 + padded);
      if (pos + 8 + size > n) {
        throw new Error('Struktur chunk WebP rusak atau terpotong.');
      }
      if (fourcc === 'EXIF') {
        addUnique(removed, 'EXIF/GPS');
      } else if (fourcc === 'XMP ') {
        addUnique(removed, 'XMP');
      } else {
        var chunk = bytes.slice(pos, end);
        // Clear EXIF (bit 3 = 0x08) and XMP (bit 2 = 0x04) flags in VP8X header
        if (fourcc === 'VP8X' && size >= 4) {
          chunk[8] = chunk[8] & ~(0x04 | 0x08);
        }
        chunks.push(chunk);
      }
      pos = end;
    }

    var body = concatChunks(chunks);
    var out = new Uint8Array(12 + body.length);
    writeAscii(out, 0, 'RIFF');
    writeUint32LE(out, 4, 4 + body.length);
    writeAscii(out, 8, 'WEBP');
    out.set(body, 12);

    return {
      bytes: out,
      mimeType: 'image/webp',
      removed: removed
    };
  }

  function stripMp4Metadata(bytes, ext) {
    // Copy once so we never mutate caller's buffer; zero metadata payloads in-place
    // using valid 'free' boxes of identical size so stco/co64 offsets NEVER shift!
    var out = bytes.slice();
    var removed = [];
    var n = out.length;

    function parseBoxHeader(start, limit) {
      if (start + 8 > limit) return null;
      var size = readUint32BE(out, start);
      var type = readAscii(out, start + 4, 4);
      var headerLen = 8;
      if (size === 1) {
        if (start + 16 > limit) return null;
        size = readUint64BEAsNumber(out, start + 8);
        headerLen = 16;
        if (size < 16) return null;
      } else if (size === 0) {
        size = limit - start;
      }
      if (size < headerLen || start + size > limit) return null;
      return { start: start, end: start + size, size: size, headerLen: headerLen, type: type };
    }

    function zeroAsFreeBox(box, label) {
      if (box.size < 8) return;
      // Preserve 8 or 16 byte header size cleanly as 'free'
      writeAscii(out, box.start + 4, 'free');
      var payloadStart = box.start + box.headerLen;
      var hasNonZero = false;
      for (var i = payloadStart; i < box.end; i++) {
        if (out[i] !== 0) {
          hasNonZero = true;
          out[i] = 0;
        }
      }
      if (hasNonZero || box.type !== 'free') addUnique(removed, label);
    }

    function scanBoxes(start, limit, depth) {
      if (depth > 4) return;
      var pos = start;
      while (pos + 8 <= limit) {
        var box = parseBoxHeader(pos, limit);
        if (!box) break;
        if (box.type === 'udta') {
          zeroAsFreeBox(box, 'Metadata Video (udta/GPS)');
        } else if (box.type === 'meta') {
          zeroAsFreeBox(box, 'Metadata Video (meta/tag)');
        } else if (box.type === 'XMP_' || box.type === 'XMP ') {
          zeroAsFreeBox(box, 'XMP');
        } else if (box.type === 'uuid' && box.end - (box.start + box.headerLen) >= 16) {
          // Adobe XMP UUID: BE7ACFCB-97A9-42E8-9C71-999491E3AFAC
          var uuidHex = '';
          for (var u = 0; u < 16; u++) {
            var h = out[box.start + box.headerLen + u].toString(16);
            uuidHex += (h.length < 2 ? '0' : '') + h;
          }
          if (uuidHex === 'be7acfcb97a942e89c71999491e3afac') {
            zeroAsFreeBox(box, 'XMP');
          }
        } else if (box.type === 'moov' || box.type === 'trak' || box.type === 'edts' || box.type === 'mdia') {
          scanBoxes(box.start + box.headerLen, box.end, depth + 1);
        }
        pos = box.end;
      }
    }

    scanBoxes(0, n, 0);

    return {
      bytes: out,
      mimeType: ext === 'mov' ? 'video/quicktime' : 'video/mp4',
      removed: removed
    };
  }

  function stripMp3Metadata(bytes) {
    var start = 0;
    var end = bytes.length;
    var removed = [];

    // Strip leading ID3v2 tag(s) (handles synchsafe 28-bit integer size)
    while (end - start >= 10 && readAscii(bytes, start, 3) === 'ID3') {
      var flags = bytes[start + 5];
      var s0 = bytes[start + 6];
      var s1 = bytes[start + 7];
      var s2 = bytes[start + 8];
      var s3 = bytes[start + 9];
      if ((s0 | s1 | s2 | s3) & 0x80) break; // invalid synchsafe size
      var tagSize = ((s0 << 21) | (s1 << 14) | (s2 << 7) | s3) >>> 0;
      var fullLen = 10 + tagSize + ((flags & 0x10) ? 10 : 0);
      if (start + fullLen >= end) break; // never strip entire file
      start += fullLen;
      addUnique(removed, 'ID3v2');
    }

    // Strip trailing ID3v1 tag (128 bytes starting with "TAG")
    if (end - start > 128 && readAscii(bytes, end - 128, 3) === 'TAG') {
      end -= 128;
      addUnique(removed, 'ID3v1');
    }

    // Strip trailing APEv2 footer/tag if present
    if (end - start > 32 && readAscii(bytes, end - 32, 8) === 'APETAGEX') {
      var apeSize = readUint32LE(bytes, end - 20);
      var apeFlags = readUint32LE(bytes, end - 12);
      var hasHeader = Boolean(apeFlags & (1 << 31));
      var totalApe = apeSize + (hasHeader ? 32 : 0);
      if (totalApe >= 32 && end - start > totalApe) {
        end -= totalApe;
        addUnique(removed, 'APEv2');
      }
    }

    if (end - start < 4) {
      throw new Error('File MP3 tidak memiliki data audio yang valid.');
    }

    return {
      bytes: bytes.slice(start, end),
      mimeType: 'audio/mpeg',
      removed: removed
    };
  }

  function stripWavMetadata(bytes) {
    if (bytes.length < 16 || readAscii(bytes, 0, 4) !== 'RIFF' || readAscii(bytes, 8, 4) !== 'WAVE') {
      throw new Error('File WAV tidak valid.');
    }
    var chunks = [];
    var removed = [];
    var pos = 12;
    var n = bytes.length;
    var stripIds = {
      'id3 ': 'ID3',
      'ID3 ': 'ID3',
      'bext': 'Broadcast BEXT',
      'iXML': 'iXML',
      'axml': 'AXML'
    };

    while (pos + 8 <= n) {
      var fourcc = readAscii(bytes, pos, 4);
      var size = readUint32LE(bytes, pos + 4);
      var padded = size + (size & 1);
      var end = Math.min(n, pos + 8 + padded);
      if (pos + 8 + size > n) {
        throw new Error('Struktur chunk WAV rusak atau terpotong.');
      }
      if (fourcc === 'LIST' && size >= 4 && readAscii(bytes, pos + 8, 4) === 'INFO') {
        addUnique(removed, 'INFO/Tag Audio');
      } else if (Object.prototype.hasOwnProperty.call(stripIds, fourcc)) {
        addUnique(removed, stripIds[fourcc]);
      } else {
        chunks.push(bytes.subarray(pos, end));
      }
      pos = end;
    }

    var body = concatChunks(chunks);
    var out = new Uint8Array(12 + body.length);
    writeAscii(out, 0, 'RIFF');
    writeUint32LE(out, 4, 4 + body.length);
    writeAscii(out, 8, 'WAVE');
    out.set(body, 12);

    return {
      bytes: out,
      mimeType: 'audio/wav',
      removed: removed
    };
  }

  async function stripPdfMetadata(bytes, PDFLibRef) {
    var lib = PDFLibRef || (typeof window !== 'undefined' ? window.PDFLib : null);
    if (!lib || !lib.PDFDocument) {
      throw new Error('Library PDF tidak tersedia.');
    }
    var doc;
    try {
      doc = await lib.PDFDocument.load(bytes, { updateMetadata: false });
    } catch (e) {
      var emsg = String(e && e.message ? e.message : e || '');
      if (/encrypt/i.test(emsg)) {
        throw new Error('PDF ini terkunci sandi. Buka dulu dengan alat Unlock PDF sebelum menghapus metadata.');
      }
      throw new Error('File PDF rusak atau tidak dapat dibaca.');
    }

    var removed = [];
    var checks = [
      ['Title', function () { return doc.getTitle(); }, function () { doc.setTitle(''); }],
      ['Author', function () { return doc.getAuthor(); }, function () { doc.setAuthor(''); }],
      ['Subject', function () { return doc.getSubject(); }, function () { doc.setSubject(''); }],
      ['Keywords', function () { return doc.getKeywords(); }, function () { doc.setKeywords([]); }],
      ['Creator', function () { return doc.getCreator(); }, function () { doc.setCreator(''); }],
      ['Producer', function () { return doc.getProducer(); }, function () { doc.setProducer(''); }]
    ];
    for (var i = 0; i < checks.length; i++) {
      try {
        var val = checks[i][1]();
        if (val && String(val).trim()) addUnique(removed, checks[i][0]);
      } catch (_e) {}
      try { checks[i][2](); } catch (_e) {}
    }

    // Remove Info dictionary dates & entries directly when available
    try {
      var infoDict = typeof doc.getInfoDict === 'function' ? doc.getInfoDict() : null;
      if (infoDict && lib.PDFName) {
        var keys = ['CreationDate', 'ModDate', 'Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer'];
        for (var k = 0; k < keys.length; k++) {
          var pdfKey = lib.PDFName.of(keys[k]);
          if (infoDict.has && infoDict.has(pdfKey)) {
            if (keys[k] === 'CreationDate' || keys[k] === 'ModDate') addUnique(removed, 'Tanggal PDF');
            if (typeof infoDict.delete === 'function') infoDict.delete(pdfKey);
          }
        }
      }
    } catch (_e) {}

    // Remove XMP /Metadata stream from PDF catalog
    try {
      if (doc.catalog && lib.PDFName) {
        var metaKey = lib.PDFName.of('Metadata');
        if (doc.catalog.has && doc.catalog.has(metaKey)) {
          doc.catalog.delete(metaKey);
          addUnique(removed, 'XMP');
        }
      }
    } catch (_e) {}

    var saved = await doc.save({ updateMetadata: false });
    return {
      bytes: saved instanceof Uint8Array ? saved : new Uint8Array(saved),
      mimeType: 'application/pdf',
      removed: removed
    };
  }

  function stripMetadataBuffer(arrayBuffer, filename, category, PDFLibRef) {
    try {
      if (!(arrayBuffer instanceof ArrayBuffer) || arrayBuffer.byteLength < 8) {
        return Promise.reject(new Error('File kosong atau tidak valid.'));
      }
      if (arrayBuffer.byteLength > MAX_METADATA_BYTES) {
        return Promise.reject(new Error('Ukuran file terlalu besar (maksimal 80 MB).'));
      }
      var bytes = new Uint8Array(arrayBuffer);
      var fmt = detectFormat(bytes, filename);
      if (!fmt) {
        return Promise.reject(new Error('Format file belum didukung untuk hapus metadata. Gunakan JPG, PNG, WebP, PDF, MP4, MOV, MP3, atau WAV.'));
      }
      var safeCat = Object.prototype.hasOwnProperty.call(CATEGORY_SPECS, category) ? category : 'auto';
      var fileCat = formatToCategory(fmt);
      if (safeCat !== 'auto' && fileCat !== safeCat) {
        return Promise.reject(new Error('File ini bukan tipe ' + CATEGORY_SPECS[safeCat].label + '. Ubah pilihan jenis file ke "Semua" atau yang sesuai.'));
      }

      if (fmt === 'jpeg') return Promise.resolve(stripJpegMetadata(bytes));
      if (fmt === 'png') return Promise.resolve(stripPngMetadata(bytes));
      if (fmt === 'webp') return Promise.resolve(stripWebpMetadata(bytes));
      if (fmt === 'mp4' || fmt === 'mov') return Promise.resolve(stripMp4Metadata(bytes, fmt));
      if (fmt === 'mp3') return Promise.resolve(stripMp3Metadata(bytes));
      if (fmt === 'wav') return Promise.resolve(stripWavMetadata(bytes));
      if (fmt === 'pdf') return stripPdfMetadata(bytes, PDFLibRef);
      return Promise.reject(new Error('Format tidak didukung.'));
    } catch (e) {
      return Promise.reject(e);
    }
  }

  async function processFile(file, category) {
    if (!file) throw new Error('File tidak tersedia.');
    var buf = typeof file.arrayBuffer === 'function'
      ? await file.arrayBuffer()
      : await new Promise(function (resolve, reject) {
          var fr = new FileReader();
          fr.onload = function () { resolve(fr.result); };
          fr.onerror = reject;
          fr.readAsArrayBuffer(file);
        });
    var result = await stripMetadataBuffer(buf, file.name, category);
    var outBlob = new Blob([result.bytes], { type: result.mimeType });
    var rawName = String(file.name || 'file');
    var dot = rawName.lastIndexOf('.');
    var stem = dot > 0 ? rawName.slice(0, dot) : rawName;
    var ext = dot > 0 ? rawName.slice(dot) : '';
    var note = result.removed.length > 0
      ? ('Dihapus: ' + result.removed.join(', '))
      : 'Sudah bersih (tidak ada metadata tambahan)';

    return {
      blob: outBlob,
      filename: stem + '_clean' + ext,
      sourceName: rawName,
      removed: result.removed,
      note: note
    };
  }

  return {
    CATEGORY_SPECS: CATEGORY_SPECS,
    detectFormat: detectFormat,
    stripJpegMetadata: stripJpegMetadata,
    stripPngMetadata: stripPngMetadata,
    stripWebpMetadata: stripWebpMetadata,
    stripMp4Metadata: stripMp4Metadata,
    stripMp3Metadata: stripMp3Metadata,
    stripWavMetadata: stripWavMetadata,
    stripPdfMetadata: stripPdfMetadata,
    stripMetadataBuffer: stripMetadataBuffer,
    processFile: processFile
  };
});
