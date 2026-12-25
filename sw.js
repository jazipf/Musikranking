'use strict';
/* Bei Änderungen an der App die Nummer erhöhen. */
const SHELL = 'albumranking-shell-2';
const COVERS = 'albumranking-covers';
const FILES = ['./', 'index.html', 'style.css', 'story.js', 'app.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png'];

self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(SHELL);
  await c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })));
  await self.skipWaiting();
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  // Nur eigene alte Caches löschen: auf github.io teilen sich alle Projekte eine Adresse
  for (const k of await caches.keys()) if (k.startsWith('albumranking-shell-') && k !== SHELL) await caches.delete(k);
  await self.clients.claim();
})()));
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  const own = url.href.startsWith(self.registration.scope);
  if (!own && !url.hostname.endsWith('.mzstatic.com')) return;
  e.respondWith((async () => {
    const c = await caches.open(own ? SHELL : COVERS);
    return await c.match(e.request.url, { ignoreVary: true, ignoreSearch: own }) || fetch(e.request);
  })());
});
