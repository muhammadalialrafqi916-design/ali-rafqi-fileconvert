'use strict';

var CACHE_VERSION = 'alidev-studio-shell-v3';
var SHELL_ASSETS = [
  './',
  './index.html',
  './styles.css',
  './app.js',
  './manifest.json',
  './app-icon.svg',
  './pwa-192x192.png',
  './pwa-512x512.png'
];

var SHARE_DB_NAME = 'alidev-share-target-db';
var SHARE_DB_VERSION = 1;
var SHARE_STORE_NAME = 'incoming_shares';

function openShareDb() {
  return new Promise(function (resolve, reject) {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB tidak tersedia'));
      return;
    }
    var req = indexedDB.open(SHARE_DB_NAME, SHARE_DB_VERSION);
    req.onupgradeneeded = function (event) {
      var db = event.target.result;
      if (!db.objectStoreNames.contains(SHARE_STORE_NAME)) {
        db.createObjectStore(SHARE_STORE_NAME, { keyPath: 'id' });
      }
    };
    req.onsuccess = function () {
      resolve(req.result);
    };
    req.onerror = function () {
      reject(req.error || new Error('Gagal membuka IndexedDB'));
    };
  });
}

function saveShareBatchToDb(payload) {
  return openShareDb().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction(SHARE_STORE_NAME, 'readwrite');
      var store = tx.objectStore(SHARE_STORE_NAME);
      store.put(payload);
      tx.oncomplete = function () {
        try { db.close(); } catch (e) {}
        resolve();
      };
      tx.onerror = function () {
        try { db.close(); } catch (e) {}
        reject(tx.error || new Error('Gagal menyimpan file berbagi'));
      };
    });
  });
}

self.addEventListener('install', function (event) {
  event.waitUntil(
    caches.open(CACHE_VERSION).then(function (cache) {
      return Promise.all(
        SHELL_ASSETS.map(function (assetUrl) {
          return cache.add(assetUrl).catch(function () {
            return null;
          });
        })
      );
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (event) {
  event.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(
        keys
          .filter(function (key) { return key !== CACHE_VERSION; })
          .map(function (oldKey) { return caches.delete(oldKey); })
      );
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function isShareTargetPost(request, url) {
  return (
    request.method === 'POST' &&
    (url.searchParams.has('share-target') || url.pathname === '/share-target')
  );
}

async function handleShareTargetPost(request) {
  try {
    var formData = await request.formData();
    var rawFiles = formData.getAll('shared_files');
    var validFiles = [];
    for (var i = 0; i < rawFiles.length; i++) {
      var item = rawFiles[i];
      if (item && typeof item === 'object' && typeof item.arrayBuffer === 'function' && item.size > 0) {
        validFiles.push(item);
      }
    }

    var title = String(formData.get('title') || '').trim().slice(0, 200);
    var text = String(formData.get('text') || '').trim().slice(0, 500);
    var sharedUrl = String(formData.get('url') || '').trim().slice(0, 500);

    var batch = {
      id: 'share_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
      files: validFiles,
      title: title,
      text: text,
      url: sharedUrl,
      receivedAt: Date.now()
    };

    await saveShareBatchToDb(batch);

    var clientList = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (var c = 0; c < clientList.length; c++) {
      try {
        clientList[c].postMessage({ type: 'ALIDEV_SHARE_RECEIVED', batchId: batch.id });
      } catch (e) {}
    }

    return Response.redirect('./?share-target=received', 303);
  } catch (err) {
    return Response.redirect('./?share-target=error', 303);
  }
}

self.addEventListener('fetch', function (event) {
  var request = event.request;
  var url = new URL(request.url);

  if (isShareTargetPost(request, url)) {
    event.respondWith(handleShareTargetPost(request));
    return;
  }

  if (request.method !== 'GET') return;

  // Jangan pernah men-cache endpoint API, Supabase, atau autentikasi Google
  if (
    url.origin !== self.location.origin ||
    url.pathname.indexOf('/api/') === 0
  ) {
    return;
  }

  // Network-first untuk HTML/JS/CSS agar update selalu langsung diterima, fallback ke cache saat offline
  event.respondWith(
    fetch(request)
      .then(function (networkResponse) {
        if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
          var copy = networkResponse.clone();
          caches.open(CACHE_VERSION).then(function (cache) {
            cache.put(request, copy);
          }).catch(function () {});
        }
        return networkResponse;
      })
      .catch(function () {
        return caches.match(request).then(function (cached) {
          if (cached) return cached;
          if (request.mode === 'navigate') {
            return caches.match('./index.html').then(function (idx) {
              return idx || caches.match('./github-index.html');
            });
          }
          return Response.error();
        });
      })
  );
});
