// 포마 체육관 앱: 아이콘 보관용 서비스 워커
// icons/ 폴더의 그림만 기기에 보관해 두고, 그 밖의 요청(앱 화면, 설정, 서버 통신)은 건드리지 않습니다.
// 보관한 그림은 바로 보여 주고, 하루가 지난 그림은 보여 준 뒤 뒤에서 새로 받아 둡니다.
const CACHE = 'pmex-icons-v1';
const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000;
const STAMP = 'x-pmex-cached-at';

self.addEventListener('install', () => { self.skipWaiting(); });

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const names = await caches.keys();
    await Promise.all(names.filter(name => name.startsWith('pmex-icons-') && name !== CACHE).map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

function isIconRequest(request) {
  if (request.method !== 'GET') return false;
  let url;
  try { url = new URL(request.url); } catch (error) { return false; }
  return url.origin === self.location.origin && /\/icons\/.+\.(png|webp)$/i.test(url.pathname);
}

async function keep(cache, request, response) {
  // 정상 응답(같은 출처, 200)만 보관합니다. 없는 그림(404)은 보관하지 않습니다.
  if (!response || response.status !== 200 || response.type !== 'basic') return;
  const headers = new Headers(response.headers);
  headers.set(STAMP, String(Date.now()));
  const body = await response.blob();
  await cache.put(request, new Response(body, { status: 200, statusText: 'OK', headers }));
}

async function serveIcon(event) {
  const request = event.request;
  let cache = null;
  let hit = null;
  try {
    cache = await caches.open(CACHE);
    hit = await cache.match(request);
  } catch (error) { /* 보관함을 못 쓰는 기기는 그냥 네트워크로 받습니다. */ }
  if (hit) {
    const cachedAt = Number(hit.headers.get(STAMP) || 0);
    if (Date.now() - cachedAt > REFRESH_AFTER_MS) {
      event.waitUntil(fetch(request).then(response => keep(cache, request, response)).catch(() => {}));
    }
    return hit;
  }
  const response = await fetch(request);
  if (cache) event.waitUntil(keep(cache, request, response.clone()).catch(() => {}));
  return response;
}

self.addEventListener('fetch', event => {
  if (!isIconRequest(event.request)) return;
  event.respondWith(serveIcon(event));
});
