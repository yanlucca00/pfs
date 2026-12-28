// Guarda o app (não os dados) para abrir rápido e sem internet.
const CACHE = "pfs-shell-2.19.0";
const SHELL = ["./", "./index.html", "./css/styles.css", "./js/app.js", "./js/future.js", "./js/casa.js", "./js/plan.js", "./js/cofre.js", "./js/guide.js", "./js/cloud.js", "./vendor/supabase-2.119.2.js", "./manifest.webmanifest", "./icons/icon-96.png", "./icons/icon-192.png", "./icons/icon-512.png", "./assets/itau.png", "./assets/nubank.png"];
self.addEventListener("install", (e) => e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting())));
self.addEventListener("activate", (e) => e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return; // Supabase sempre pela rede
  // Rede primeiro (pega versões novas); se cair, usa a cópia.
  // V2.10.2: "no-cache" confere com o servidor sempre, para não ficar até 10 min na versão anterior.
  e.respondWith(fetch(url.href, { cache: "no-cache", credentials: "same-origin" }).then((r) => { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); return r; }).catch(() => caches.match(e.request).then((m) => m || caches.match("./index.html"))));
});
