/* PFS V2 — nuvem com cofre criptografado.
   - Login (e-mail/senha) pelo Supabase Auth.
   - Os dados viram um "cofre": JSON compactado e criptografado (AES-256-GCM) no aparelho,
     com uma chave derivada da SENHA DO COFRE (PBKDF2-SHA256, 600 mil iterações).
   - O servidor só guarda texto ilegível. A senha do cofre nunca sai do aparelho.
   - Cópia criptografada local (IndexedDB) permite usar sem internet. */
(() => {
  const CFG = window.PFS_CONFIG;
  const ITER = 600000;
  const $ = (s) => document.querySelector(s);
  const enc = new TextEncoder(),
    dec = new TextDecoder();
  const sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
  });
  const cloud = { user: null, key: null, salt: null, version: 0, hasRow: false, tomb: {}, dirty: false, timer: null, pushing: false, booted: false, lastLoginPass: null };
  window.pfsCloud = cloud;

  /* ---------- utilidades ---------- */
  const b64 = (buf) => {
    const u = new Uint8Array(buf);
    let s = "";
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000));
    return btoa(s);
  };
  const unb64 = (str) => Uint8Array.from(atob(str), (c) => c.charCodeAt(0));
  const canGzip = typeof CompressionStream === "function";
  async function streamBytes(bytes, Stream, mode) {
    const s = new Blob([bytes]).stream().pipeThrough(new Stream(mode));
    return new Uint8Array(await new Response(s).arrayBuffer());
  }
  async function deriveKey(pass, saltB64) {
    const base = await crypto.subtle.importKey("raw", enc.encode(pass), "PBKDF2", false, ["deriveKey"]);
    return crypto.subtle.deriveKey({ name: "PBKDF2", salt: unb64(saltB64), iterations: ITER, hash: "SHA-256" }, base, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  }
  async function encryptObj(obj) {
    let bytes = enc.encode(JSON.stringify(obj)),
      fmt = "raw1";
    if (canGzip) {
      bytes = await streamBytes(bytes, CompressionStream, "gzip");
      fmt = "gz1";
    }
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, cloud.key, bytes);
    return { iv: b64(iv), data: b64(ct), fmt };
  }
  async function decryptObj(row, key = cloud.key) {
    const plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(row.iv) }, key, unb64(row.data)));
    const bytes = row.fmt === "gz1" ? await streamBytes(plain, DecompressionStream, "gzip") : plain;
    return JSON.parse(dec.decode(bytes));
  }

  /* ---------- cache local (só criptografado) ---------- */
  function cacheDB() {
    return new Promise((res, rej) => {
      const r = indexedDB.open("pfs_vault_cache", 1);
      r.onupgradeneeded = () => {
        r.result.createObjectStore("vaults");
        r.result.createObjectStore("keys");
      };
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
  }
  async function cacheOp(storeName, mode, fn) {
    try {
      const d = await cacheDB();
      return await new Promise((res, rej) => {
        const t = d.transaction(storeName, mode),
          r = fn(t.objectStore(storeName));
        t.oncomplete = () => res(r && r.result);
        t.onerror = () => rej(t.error);
      });
    } catch (e) {
      return null;
    }
  }
  const cacheGet = (s, k) => cacheOp(s, "readonly", (o) => o.get(k));
  const cacheSet = (s, k, v) => cacheOp(s, "readwrite", (o) => o.put(v, k));
  const cacheDel = (s, k) => cacheOp(s, "readwrite", (o) => o.delete(k));

  /* ---------- instantâneo, mescla ---------- */
  function snapshot() {
    const data = {};
    for (const s of STORES) data[s] = [...(MEM[s] || new Map()).values()];
    return { v: 2, data, tomb: cloud.tomb, savedAt: new Date().toISOString() };
  }
  function loadSnapshot(snap) {
    for (const s of STORES) MEM[s] = new Map(((snap.data || {})[s] || []).map((x) => [x.id, x]));
    cloud.tomb = snap.tomb || {};
  }
  function merge(a, b) {
    const tomb = {},
      data = {};
    for (const t of [a.tomb || {}, b.tomb || {}])
      for (const [s, ids] of Object.entries(t)) for (const [id, ts] of Object.entries(ids)) (tomb[s] = tomb[s] || {})[id] = Math.max(ts, (tomb[s] || {})[id] || 0);
    for (const s of STORES) {
      const m = new Map();
      for (const x of [...((a.data || {})[s] || []), ...((b.data || {})[s] || [])]) {
        const cur = m.get(x.id);
        if (!cur || (x._ts || 0) > (cur._ts || 0)) m.set(x.id, x);
      }
      data[s] = [...m.values()].filter((x) => !((tomb[s] || {})[x.id] >= (x._ts || 0)));
    }
    return { v: 2, data, tomb, savedAt: new Date().toISOString() };
  }

  /* ---------- status ---------- */
  function setStatus(kind, text) {
    const tag = $("#sync-tag");
    if (!tag) return;
    tag.className = "sync-tag " + kind;
    tag.textContent = text;
  }

  /* ---------- gravação ---------- */
  window.cloudTouch = (store, id, deleted) => {
    if (!cloud.key) return;
    if (deleted) (cloud.tomb[store] = cloud.tomb[store] || {})[id] = Date.now();
    else if (cloud.tomb[store]) delete cloud.tomb[store][id];
    cloud.dirty = true;
    setStatus("saving", "Salvando…");
    clearTimeout(cloud.timer);
    cloud.timer = setTimeout(push, 1200);
  };
  async function saveLocal(row, dirty) {
    await cacheSet("vaults", cloud.user.id, { ...row, salt: cloud.salt, version: cloud.version, dirty });
  }
  async function push() {
    if (cloud.pushing) {
      clearTimeout(cloud.timer);
      cloud.timer = setTimeout(push, 800);
      return;
    }
    cloud.pushing = true;
    try {
      const row = await encryptObj(snapshot());
      await saveLocal(row, true);
      if (!navigator.onLine) {
        setStatus("offline", "Sem internet • salvo no aparelho");
        return;
      }
      let res;
      if (!cloud.hasRow) {
        res = await sb.from("vaults").insert({ user_id: cloud.user.id, salt: cloud.salt, ...row, version: 1 }).select("version");
        if (!res.error) cloud.hasRow = true;
      } else {
        res = await sb
          .from("vaults")
          .update({ ...row, version: cloud.version + 1, updated_at: new Date().toISOString() })
          .eq("user_id", cloud.user.id)
          .eq("version", cloud.version)
          .select("version");
      }
      if (res.error) throw res.error;
      if (!res.data || !res.data.length) {
        // Outro aparelho salvou antes: junta as duas versões e tenta de novo.
        await pullAndMerge();
        cloud.pushing = false;
        return push();
      }
      cloud.version = res.data[0].version;
      cloud.dirty = false;
      await saveLocal(row, false);
      setStatus("ok", "● Sincronizado");
    } catch (e) {
      console.warn("[PFS] sync", e);
      setStatus("error", navigator.onLine ? "Erro ao sincronizar • salvo no aparelho" : "Sem internet • salvo no aparelho");
    } finally {
      cloud.pushing = false;
    }
  }
  async function fetchRemote(full = true) {
    const { data, error } = await sb.from("vaults").select(full ? "salt,iv,data,fmt,version" : "version").eq("user_id", cloud.user.id).maybeSingle();
    if (error) throw error;
    return data;
  }
  async function pullAndMerge() {
    const remote = await fetchRemote();
    if (!remote) return;
    const merged = merge(snapshot(), await decryptObj(remote));
    loadSnapshot(merged);
    cloud.version = remote.version;
    cloud.hasRow = true;
    if (cloud.booted) await reloadFromCloud();
  }
  async function poll() {
    if (!cloud.key || cloud.pushing || document.hidden || !navigator.onLine) return;
    try {
      const r = await fetchRemote(false);
      if (r && r.version > cloud.version) {
        if (cloud.dirty) return push();
        const remote = await fetchRemote();
        loadSnapshot(await decryptObj(remote));
        cloud.version = remote.version;
        await saveLocal({ iv: remote.iv, data: remote.data, fmt: remote.fmt }, false);
        if (cloud.booted) await reloadFromCloud();
        setStatus("ok", "● Sincronizado");
      } else if (cloud.dirty) push();
    } catch (e) {
      /* tenta de novo no próximo ciclo */
    }
  }
  setInterval(poll, 45000);
  document.addEventListener("visibilitychange", () => !document.hidden && poll());
  window.addEventListener("online", poll);
  window.addEventListener("pagehide", () => {
    if (cloud.dirty) push();
  });

  /* ---------- telas de acesso ---------- */
  const gate = $("#cloud-gate");
  function show(html) {
    gate.classList.remove("hidden");
    $("#gate-body").innerHTML = html;
  }
  const msg = (t, kind = "") => {
    const m = $("#gate-msg");
    if (m) {
      m.className = "gate-msg " + kind;
      m.textContent = t;
    }
  };
  function busy(btn, on, label) {
    if (!btn) return;
    btn.disabled = on;
    if (label) btn.textContent = label;
  }

  function loginScreen(mode = "login") {
    const signup = mode === "signup";
    show(`<h1>${signup ? "Criar conta" : "Entrar"}</h1>
<p class="gate-sub">${signup ? "Cada pessoa tem a sua conta. Ninguém vê os dados do outro." : "Use o e-mail e a senha da sua conta PFS."}</p>
<form id="auth-form" class="gate-form">
<label>E-mail<input name="email" type="email" autocomplete="email" required></label>
<label>Senha da conta<input name="password" type="password" minlength="8" autocomplete="${signup ? "new-password" : "current-password"}" required></label>
<button class="btn btn-primary gate-btn" type="submit">${signup ? "Criar conta" : "Entrar"}</button>
</form>
<div id="gate-msg" class="gate-msg"></div>
<div class="gate-links"><button type="button" class="link-btn" id="gate-switch">${signup ? "Já tenho conta" : "Criar conta nova"}</button>${signup ? "" : '<button type="button" class="link-btn" id="gate-forgot">Esqueci a senha da conta</button>'}</div>`);
    $("#gate-switch").onclick = () => loginScreen(signup ? "login" : "signup");
    if ($("#gate-forgot"))
      $("#gate-forgot").onclick = async () => {
        const email = $("#auth-form").elements.email.value.trim();
        if (!email) return msg("Digite seu e-mail acima primeiro.", "err");
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
        msg(error ? "Não foi possível enviar: " + error.message : "Enviamos um link para trocar a senha da conta. (A senha do cofre não muda.)", error ? "err" : "ok");
      };
    $("#auth-form").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target,
        btn = f.querySelector("button"),
        email = f.elements.email.value.trim(),
        password = f.elements.password.value;
      busy(btn, true, "Aguarde…");
      const { data, error } = signup ? await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } }) : await sb.auth.signInWithPassword({ email, password });
      busy(btn, false, signup ? "Criar conta" : "Entrar");
      if (error) return msg(traduz(error.message), "err");
      cloud.lastLoginPass = password;
      if (signup && !data.session) return msg("Conta criada. Abra o e-mail de confirmação que enviamos e depois volte aqui para entrar.", "ok");
      cloud.user = data.user;
      vaultScreen();
    };
  }
  function traduz(m) {
    if (/Failed to fetch|NetworkError|Load failed/i.test(m)) return "Sem conexão com o servidor. Verifique a internet.";
    if (/rate limit/i.test(m)) return "Muitas tentativas seguidas. Espere alguns minutos e tente de novo.";
    if (/Invalid login/i.test(m)) return "E-mail ou senha incorretos.";
    if (/not confirmed/i.test(m)) return "Confirme seu e-mail pelo link que enviamos antes de entrar.";
    if (/already registered/i.test(m)) return "Este e-mail já tem conta. Use Entrar.";
    if (/at least/i.test(m)) return "A senha precisa ter pelo menos 8 caracteres.";
    return m;
  }

  async function vaultScreen() {
    show(`<h1>Abrindo…</h1><div id="gate-msg" class="gate-msg"></div>`);
    let remote = null,
      offline = false;
    try {
      remote = await fetchRemote();
    } catch (e) {
      offline = true;
    }
    const local = await cacheGet("vaults", cloud.user.id);
    const remembered = await cacheGet("keys", cloud.user.id);
    if (offline && !local) {
      show(`<h1>Sem conexão</h1><p class="gate-sub">Não consegui falar com o servidor e este aparelho ainda não tem cópia do cofre. Verifique a internet e tente de novo.</p><button class="btn btn-primary gate-btn" id="gate-retry">Tentar de novo</button><div class="gate-links"><button type="button" class="link-btn" id="gate-out">Sair da conta</button></div>`);
      $("#gate-retry").onclick = vaultScreen;
      $("#gate-out").onclick = signOut;
      return;
    }
    if (!remote && !local) return createVaultScreen();
    const salt = (remote || local).salt;
    if (remembered) {
      try {
        await openVault(remembered, salt, remote, local);
        return;
      } catch (e) {
        await cacheDel("keys", cloud.user.id);
      }
    }
    show(`<h1>Senha do cofre</h1>
<p class="gate-sub">${esc(cloud.user.email || "")}${offline ? " • sem internet, usando a cópia do aparelho" : ""}</p>
<form id="unlock-form" class="gate-form">
<label>Senha do cofre<input name="vault" type="password" autocomplete="off" required autofocus></label>
<label class="check-label"><input type="checkbox" name="remember"><span>Manter aberto neste aparelho</span></label>
<button class="btn btn-primary gate-btn" type="submit">Abrir</button>
</form>
<div id="gate-msg" class="gate-msg"></div>
<div class="gate-links"><button type="button" class="link-btn" id="gate-out">Sair da conta</button></div>
<p class="gate-note">"Manter aberto" guarda a chave neste aparelho (sem poder ser copiada). Quem pegar o celular desbloqueado consegue abrir o PFS. Use "Bloquear" no app para pedir a senha de novo.</p>`);
    $("#gate-out").onclick = signOut;
    $("#unlock-form").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target,
        btn = f.querySelector("button");
      busy(btn, true, "Abrindo…");
      try {
        const key = await deriveKey(f.elements.vault.value, salt);
        await openVault(key, salt, remote, local);
        if (f.elements.remember.checked) await cacheSet("keys", cloud.user.id, key);
      } catch (err) {
        busy(btn, false, "Abrir");
        msg(err && err.name === "OperationError" ? "Senha do cofre incorreta." : "Não foi possível abrir: " + (err.message || err), "err");
      }
    };
  }

  async function openVault(key, salt, remote, local) {
    // Testa a chave antes de tudo (erro = senha errada).
    const remoteSnap = remote ? await decryptObj(remote, key) : null;
    const localSnap = local ? await decryptObj(local, key) : null;
    cloud.key = key;
    cloud.salt = salt;
    cloud.hasRow = !!remote;
    let snap;
    if (remoteSnap && localSnap && local.dirty) {
      snap = merge(localSnap, remoteSnap);
      cloud.dirty = true;
    } else if (remoteSnap && (!localSnap || remote.version >= (local.version || 0))) snap = remoteSnap;
    else snap = localSnap || remoteSnap;
    cloud.version = remote ? remote.version : local.version || 0;
    loadSnapshot(snap);
    await enterApp();
    if (cloud.dirty) push();
    else setStatus(remote ? "ok" : "offline", remote ? "● Sincronizado" : "Sem internet • salvo no aparelho");
  }

  function createVaultScreen() {
    show(`<h1>Crie a senha do cofre</h1>
<p class="gate-sub">Ela criptografa seus dados <strong>antes</strong> de saírem do aparelho. É diferente da senha da conta.</p>
<form id="create-form" class="gate-form">
<label>Senha do cofre (mínimo 10 caracteres)<input name="p1" type="password" minlength="10" autocomplete="new-password" required></label>
<label>Repita a senha<input name="p2" type="password" minlength="10" autocomplete="new-password" required></label>
<label class="check-label"><input type="checkbox" name="ack" required><span>Entendi: se eu esquecer esta senha, <strong>ninguém recupera os dados</strong>. Vou guardar o backup.</span></label>
<label class="check-label"><input type="checkbox" name="remember" checked><span>Manter aberto neste aparelho</span></label>
<button class="btn btn-primary gate-btn" type="submit">Criar cofre</button>
</form>
<div id="gate-msg" class="gate-msg"></div>`);
    $("#create-form").onsubmit = async (e) => {
      e.preventDefault();
      const f = e.target,
        p1 = f.elements.p1.value,
        btn = f.querySelector("button");
      if (p1 !== f.elements.p2.value) return msg("As senhas não conferem.", "err");
      if (cloud.lastLoginPass && p1 === cloud.lastLoginPass) return msg("Use uma senha diferente da senha da conta. É isso que impede o servidor de ler seus dados.", "err");
      busy(btn, true, "Criando…");
      cloud.salt = b64(crypto.getRandomValues(new Uint8Array(16)));
      cloud.key = await deriveKey(p1, cloud.salt);
      if (f.elements.remember.checked) await cacheSet("keys", cloud.user.id, cloud.key);
      cloud.version = 0;
      cloud.hasRow = false;
      loadSnapshot({ data: {}, tomb: {} });
      cloud.dirty = true;
      await enterApp();
      push();
    };
  }

  async function enterApp() {
    cloud.lastLoginPass = null;
    gate.classList.add("hidden");
    const who = $("#cloud-user");
    if (who) who.textContent = cloud.user.email || "";
    if (!cloud.booted) {
      cloud.booted = true;
      await bootApp();
    } else await reloadFromCloud();
  }

  async function signOut() {
    if (cloud.dirty && !confirm("Há alterações ainda não enviadas. Sair mesmo assim? Elas ficam salvas criptografadas neste aparelho.")) return;
    if (cloud.user) await cacheDel("keys", cloud.user.id);
    if (window.casaForget) await window.casaForget();
    await sb.auth.signOut();
    location.reload();
  }
  async function lock() {
    if (cloud.dirty) await push();
    if (cloud.user) await cacheDel("keys", cloud.user.id);
    location.reload();
  }
  window.pfsLock = lock;
  window.pfsSignOut = signOut;

  function newPasswordScreen() {
    show(`<h1>Nova senha da conta</h1><form id="np-form" class="gate-form"><label>Nova senha<input name="p" type="password" minlength="8" required></label><button class="btn btn-primary gate-btn">Salvar</button></form><div id="gate-msg" class="gate-msg"></div>`);
    $("#np-form").onsubmit = async (e) => {
      e.preventDefault();
      const { error } = await sb.auth.updateUser({ password: e.target.elements.p.value });
      if (error) return msg(traduz(error.message), "err");
      msg("Senha da conta trocada.", "ok");
      setTimeout(vaultScreen, 900);
    };
  }

  /* ---------- início ---------- */
  sb.auth.onAuthStateChange((event, session) => {
    if (event === "PASSWORD_RECOVERY") {
      cloud.user = session.user;
      newPasswordScreen();
    }
  });
  (async () => {
    document.querySelectorAll("#lock-btn,#lock-btn-top").forEach((b) => (b.onclick = lock));
    $("#signout-btn") && ($("#signout-btn").onclick = signOut);
    const { data } = await sb.auth.getSession();
    if (/type=recovery/.test(location.hash)) return;
    if (data.session) {
      cloud.user = data.session.user;
      vaultScreen();
    } else loginScreen();
  })();

  // V2.5: acesso para a Casa compartilhada (js/casa.js). A casa tem a própria senha e chave.
  window.pfsShared = {
    sb,
    user: () => cloud.user,
    newSalt: () => b64(crypto.getRandomValues(new Uint8Array(16))),
    deriveKey,
    async encrypt(key, obj) {
      let bytes = enc.encode(JSON.stringify(obj)), fmt = "raw1";
      if (canGzip) { bytes = await streamBytes(bytes, CompressionStream, "gzip"); fmt = "gz1"; }
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const ct = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, bytes);
      return { iv: b64(iv), data: b64(ct), fmt };
    },
    decrypt: (row, key) => decryptObj(row, key),
    keyGet: (id) => cacheGet("keys", "casa:" + id),
    keySet: (id, key) => cacheSet("keys", "casa:" + id, key),
    keyDel: (id) => cacheDel("keys", "casa:" + id),
  };

  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("./sw.js").catch(() => {});
})();
