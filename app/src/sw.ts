/// <reference lib="webworker" />
// The app's service worker (vite-plugin-pwa injectManifest; type-checked by tsconfig.sw.json). It does exactly what
// the generated generateSW worker did — precache the built shell, serve the shell for navigations when the network can't (never /api/),
// take over at once (autoUpdate) — and adds web push: "Notify me on this phone" (components/PushCard, lib/push.ts).
// The Worker sends { title, body, url, tag } JSON (worker/src/push.ts); a tap opens `url` in the app's own window.
import { clientsClaim } from 'workbox-core';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { NavigationRoute, registerRoute } from 'workbox-routing';

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Parameters<typeof precacheAndRoute>[0] };

self.skipWaiting();
clientsClaim();
precacheAndRoute(self.__WB_MANIFEST, {});
cleanupOutdatedCaches();
// Never cache the API (same-origin /api/ is not used today — the Worker lives on api.fixmypvd.org — but keep the rule).
// The page itself comes from the network when that answers in time, so a visit after a release opens the new version at once
// instead of drawing the saved one and then reloading. Slow or offline: the saved shell.
const shell = createHandlerBoundToURL('/index.html');
registerRoute(new NavigationRoute(async (o) => {
  const slow = new Promise<null>((ok) => { setTimeout(() => ok(null), 2500); });
  const r = await Promise.race([fetch(o.request).catch(() => null), slow]);
  // A redirect the browser has to follow itself comes back opaque: hand it on.
  return r && (r.ok || r.type === 'opaqueredirect') ? r : shell(o);
}, { denylist: [/^\/api\//] }));

interface PushPayload { title?: string; body?: string; url?: string; tag?: string }

/** `url` from a payload, resolved against this origin; anything cross-origin falls back to the home screen. */
function safeUrl(url: string | undefined): string {
  try {
    const u = new URL(url || '/', self.location.origin);
    return u.origin === self.location.origin ? u.href : self.location.origin + '/';
  } catch { return self.location.origin + '/'; }
}

self.addEventListener('push', (event: PushEvent) => {
  let data: PushPayload = {};
  try { data = (event.data?.json() as PushPayload | null) ?? {}; } catch { data = { body: event.data?.text() ?? '' }; }
  const options = {
    body: data.body ?? '',
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-mono.svg',
    tag: data.tag || undefined,
    renotify: false, // a repeat on the same tag (one case moving twice) updates quietly
    data: { url: safeUrl(data.url) },
  } as NotificationOptions;
  event.waitUntil(self.registration.showNotification(data.title || 'FixMyPVD', options));
});

self.addEventListener('notificationclick', (event: NotificationEvent) => {
  event.notification.close();
  const url = safeUrl((event.notification.data as { url?: string } | undefined)?.url);
  event.waitUntil((async () => {
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const client = clients.find((c) => c.url.startsWith(self.location.origin));
    if (client) {
      await client.focus().catch(() => undefined);
      try { await client.navigate(url); return; } catch { /* an uncontrolled window cannot be navigated: open a new one */ }
    }
    await self.clients.openWindow(url);
  })());
});
