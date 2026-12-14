/* PFS V2.5 — Casa compartilhada.
   Uma linha na tabela `households` por casa, criptografada com a SENHA DA CASA (que os dois sabem).
   Cada pessoa publica ali uma cópia só dos lançamentos das categorias da casa. O resto do cofre não sai do aparelho. */
const CASA_DEFAULT_CATS = ["Mercado", "Delivery/Restaurante", "Contas da casa", "Itens para casa", "Assinaturas", "Transporte", "Viagens"];
const CASA_WINDOW_BACK = 6, CASA_WINDOW_AHEAD = 3;
const casa = { status: "idle", row: null, key: null, data: null, version: 0, tab: "contas", month: null, who: "all", err: "", timer: null, busy: false };
const casaNorm = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
const casaMe = () => (window.pfsShared?.user()?.email || "").toLowerCase();

function casaIsShared(t) {
  const cats = (casa.data?.cats || CASA_DEFAULT_CATS).map(casaNorm);
  return cats.includes(casaNorm(categoryName(t.categoryId)));
}
// Ocultar vale para a compra inteira (todas as parcelas) ou para a série da conta fixa.
const casaRootId = (t) => t.parentId || t.recurrenceId || t.id;
function casaHidden(t) {
  const root = transactions.find((x) => x.id === casaRootId(t));
  return !!(t.casaHide || root?.casaHide);
}
const casaIsOwner = () => !!casa.row && casa.row.created_by === window.pfsShared?.user()?.id;
function casaMyEntries() {
  const cur = monthKey(today()), out = [];
  for (let i = -CASA_WINDOW_BACK; i <= CASA_WINDOW_AHEAD; i++) {
    const k = shiftMonth(cur, i);
    for (const t of monthTransactions(k))
      if (t.type === "expense" && casaIsShared(t) && !casaHidden(t))
        out.push({ id: t.id, root: casaRootId(t), k, d: t.paymentMethod === "card" ? t.entryDate : t.dueDate || t.entryDate, desc: t.description || "", cat: categoryName(t.categoryId), c: t.amountCents, m: t.paymentMethod === "card" ? "Cartão" : "Conta", ok: t.status === "paid" });
  }
  return out;
}
// Junta duas versões: cada pessoa manda na própria parte; itens da lista pelo mais recente.
function casaMerge(a, b) {
  const people = { ...(a.people || {}) };
  for (const [e, p] of Object.entries(b.people || {})) if (!people[e] || (p.at || 0) > (people[e].at || 0)) people[e] = p;
  const items = { ...(a.items || {}) };
  for (const [id, it] of Object.entries(b.items || {})) if (!items[id] || (it.at || 0) > (items[id].at || 0)) items[id] = it;
  const old = Date.now() - 30 * 864e5;
  for (const [id, it] of Object.entries(items)) if (it.del && it.at < old) delete items[id];
  return { ...a, ...b, people, items, catsAt: Math.max(a.catsAt || 0, b.catsAt || 0), cats: (a.catsAt || 0) >= (b.catsAt || 0) ? a.cats : b.cats };
}
async function casaFetch() {
  const S = window.pfsShared;
  const { data, error } = await S.sb.from("households").select("id,members,created_by,salt,iv,data,fmt,version").order("created_at").limit(1);
  if (error) throw error;
  return data && data[0];
}
async function casaLoad(silent) {
  const S = window.pfsShared;
  if (!S || !S.user()) return;
  if (!silent) { casa.status = "loading"; casaRerender(); }
  try {
    const row = await casaFetch();
    if (!row) { casa.status = "none"; casa.row = null; }
    else {
      casa.row = row;
      casa.version = row.version;
      const key = casa.key || (await S.keyGet(row.id));
      if (key) {
        try { casa.data = await S.decrypt(row, key); casa.key = key; casa.status = "open"; }
        catch (e) { await S.keyDel(row.id); casa.key = null; casa.status = "locked"; }
      } else casa.status = "locked";
    }
    if (casa.status === "open") await casaPublish();
  } catch (e) {
    casa.err = e.message || String(e);
    casa.status = /households|relation|schema cache/i.test(casa.err) ? "nosql" : "error";
  }
  casaUpdateNav();
  casaRerender();
}
async function casaSave(mutate) {
  const S = window.pfsShared;
  for (let tries = 0; tries < 4; tries++) {
    const next = JSON.parse(JSON.stringify(casa.data));
    mutate(next);
    const enc = await S.encrypt(casa.key, next);
    const res = await S.sb.from("households").update({ ...enc, version: casa.version + 1, updated_at: new Date().toISOString() }).eq("id", casa.row.id).eq("version", casa.version).select("version");
    if (res.error) throw res.error;
    if (res.data && res.data.length) { casa.data = next; casa.version = res.data[0].version; return; }
    const row = await casaFetch(); // a outra pessoa salvou antes: junta e tenta de novo
    casa.data = casaMerge(casa.data, await S.decrypt(row, casa.key));
    casa.version = row.version;
  }
  throw new Error("Não consegui salvar na casa. Tente de novo.");
}
async function casaPublish() {
  if (casa.status !== "open" || casa.busy) return;
  const me = casaMe(), entries = casaMyEntries(), mine = casa.data.people?.[me];
  if (mine && JSON.stringify(mine.entries) === JSON.stringify(entries)) return;
  casa.busy = true;
  try {
    await casaSave((d) => { d.people = d.people || {}; d.people[me] = { ...(d.people[me] || {}), name: d.people[me]?.name || me.split("@")[0], entries, at: Date.now() }; });
  } finally { casa.busy = false; }
}
async function casaPoll() {
  if (casa.status !== "open") return;
  try {
    const { data } = await window.pfsShared.sb.from("households").select("version").eq("id", casa.row.id).maybeSingle();
    if (data && data.version !== casa.version) {
      const row = await casaFetch();
      casa.data = casaMerge(casa.data, await window.pfsShared.decrypt(row, casa.key));
      casa.version = row.version;
      casaRerender();
    }
    await casaPublish();
  } catch (e) { console.warn("[PFS] casa", e); }
}
function casaStart() {
  clearInterval(casa.timer);
  casaLoad(true);
  casa.timer = setInterval(() => { casaPoll(); }, 20000);
}
window.casaForget = async () => { if (casa.row) await window.pfsShared?.keyDel(casa.row.id); casa.key = null; };
function casaRerender() { if (currentView === "casa") render(); }
function casaUpdateNav() {
  const b = document.querySelector('.nav-item[data-view="casa"]');
  const name = casa.data?.name || "Casa";
  if (b) b.innerHTML = `<span>⌂</span> ${esc(name)}`;
  pageTitles.casa = name;
  if (currentView === "casa") document.querySelector("#page-title").textContent = name;
}
function casaPeople() {
  const me = casaMe(), members = casa.row?.members || [me];
  return [me, ...members.filter((e) => e !== me)].map((e) => ({ email: e, me: e === me, name: casa.data?.people?.[e]?.name || (e === me ? "Você" : e.split("@")[0]), joined: !!casa.data?.people?.[e], entries: casa.data?.people?.[e]?.entries || [], at: casa.data?.people?.[e]?.at }));
}

/* ---------- telas ---------- */
function casaHTML() {
  const s = casa.status;
  if (s === "idle" || s === "loading") return `<section class="card"><div class="empty">Abrindo a casa…</div></section>`;
  if (s === "nosql") return `<section class="card"><h2>Falta um passo no banco de dados</h2><p class="section-sub">A tabela da casa ainda não existe no Supabase. Rode o arquivo <code>supabase/casa.sql</code> no SQL Editor (uma vez) e recarregue.</p></section>`;
  if (s === "error") return `<section class="card"><div class="notice red">Erro ao abrir a casa: ${esc(casa.err)}</div><button class="btn btn-quiet" id="casa-retry">Tentar de novo</button></section>`;
  if (s === "none")
    return `<section class="card casa-setup"><h2>Criar a casa compartilhada</h2><p class="section-sub">Você e sua noiva veem juntos as despesas das categorias da casa e uma lista de compras. Cada um continua com o próprio cofre: só os lançamentos das categorias ${CASA_DEFAULT_CATS.join(", ")} são copiados para a casa.</p>
<form id="casa-create" class="form-grid"><label>Nome da casa<input name="name" value="Casa Yanina" required></label><label>Seu nome<input name="me" placeholder="Yan" required></label><label>E-mail de login dela<input name="partner" type="email" required placeholder="o e-mail que ela usa para entrar no PFS"></label><label>Senha da casa<input name="pass" type="password" minlength="8" required autocomplete="new-password"></label><label>Repita a senha<input name="pass2" type="password" minlength="8" required autocomplete="new-password"></label><label class="check-line"><input type="checkbox" name="remember" checked> Lembrar neste aparelho</label><div class="section-sub full">A senha da casa é diferente das senhas de vocês. Passe para ela pessoalmente. Sem ela ninguém lê os dados da casa, nem o servidor.</div><button class="btn btn-primary">Criar casa</button></form></section>`;
  if (s === "locked")
    return `<section class="card casa-setup"><h2>Entrar na casa</h2><p class="section-sub">Você foi convidado(a) para uma casa compartilhada. Digite a senha da casa (quem criou a casa sabe).</p>
<form id="casa-join" class="form-grid"><label>Seu nome<input name="me" required></label><label>Senha da casa<input name="pass" type="password" required autocomplete="current-password"></label><label class="check-line"><input type="checkbox" name="remember" checked> Lembrar neste aparelho</label><button class="btn btn-primary">Entrar</button></form></section>`;
  const tabs = `<div class="casa-tabs"><button class="${casa.tab === "contas" ? "active" : ""}" data-casa-tab="contas">Contas de casa</button><button class="${casa.tab === "lista" ? "active" : ""}" data-casa-tab="lista">Lista de compras</button></div>`;
  return tabs + (casa.tab === "lista" ? casaListHTML() : casaContasHTML());
}
function casaContasHTML() {
  const k = casa.month || monthKey(today()), people = casaPeople(),
    rows = people.flatMap((p) => p.entries.filter((e) => e.k === k).map((e) => ({ ...e, who: p })));
  const tot = (list) => list.reduce((s, e) => s + e.c, 0), total = tot(rows);
  const cats = [...new Set(rows.map((r) => r.cat))].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const shown = rows.filter((r) => casa.who === "all" || r.who.email === casa.who).sort((a, b) => (a.d || "").localeCompare(b.d || "") || b.c - a.c);
  const kpis = people.map((p) => { const v = tot(rows.filter((r) => r.who.email === p.email)); return `<div class="card kpi"><div class="kpi-label">${esc(p.name)}${p.me ? " (você)" : ""}</div><div class="kpi-value">${money(v)}</div><div class="kpi-foot">${p.joined ? (total ? Math.round((v / total) * 100) + "% do total" : "—") : "ainda não entrou na casa"}</div><div class="kpi-accent"></div></div>`; }).join("");
  return `<div class="toolbar"><div class="resumo-nav"><button class="icon-btn" data-casa-month="-1" aria-label="Mês anterior">‹</button><strong>${invoiceLabel(k)}</strong><button class="icon-btn" data-casa-month="1" aria-label="Próximo mês">›</button></div><div class="section-sub">Categorias da casa: ${esc((casa.data.cats || CASA_DEFAULT_CATS).join(", "))}. Cartão conta no mês da fatura.</div></div>
<div class="grid kpis casa-kpis">${kpis}<div class="card kpi green"><div class="kpi-label">Total da casa</div><div class="kpi-value">${money(total)}</div><div class="kpi-foot">${rows.length} lançamento(s)</div><div class="kpi-accent"></div></div></div>
<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>Por categoria</h2></div></div><div class="table-wrap"><table><thead><tr><th>Categoria</th>${people.map((p) => `<th>${esc(p.name)}</th>`).join("")}<th>Total</th></tr></thead><tbody>${cats.map((c) => `<tr><td><strong>${esc(c)}</strong></td>${people.map((p) => `<td class="money">${money(tot(rows.filter((r) => r.cat === c && r.who.email === p.email)))}</td>`).join("")}<td class="money"><strong>${money(tot(rows.filter((r) => r.cat === c)))}</strong></td></tr>`).join("") || `<tr><td colspan="${people.length + 2}" class="empty">Nada lançado nessas categorias em ${monthName(k)}.</td></tr>`}</tbody></table></div></section>
<section class="card"><div class="section-head"><div><h2>Lançamentos</h2><div class="section-sub">Para mudar um valor, edite no PFS de quem lançou. Atualiza sozinho.</div></div><label class="period-filter">Quem<select id="casa-who"><option value="all">Os dois</option>${people.map((p) => `<option value="${p.email}" ${casa.who === p.email ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select></label></div><div class="table-wrap"><table><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Quem</th><th>Meio</th><th>Valor</th><th></th></tr></thead><tbody>${shown.map((r) => `<tr><td>${fmtDate(r.d)}</td><td><strong>${esc(r.desc)}</strong></td><td>${esc(r.cat)}</td><td><span class="badge ${r.who.me ? "gray" : "fixed"}">${esc(r.who.name)}</span></td><td>${r.m}</td><td class="money">${money(r.c)}</td><td>${r.who.me ? `<button class="small-btn" data-casa-hide="${r.root || r.id}" title="Deixa de aparecer na casa (a compra inteira ou a conta fixa toda)">Ocultar</button>` : ""}</td></tr>`).join("") || '<tr><td colspan="7" class="empty">Nenhum lançamento.</td></tr>'}</tbody></table></div></section>
${casaHiddenHTML(k)}${casaCatsHTML()}`;
}
function casaHiddenHTML(k) {
  const seen = new Set(), list = monthTransactions(k).filter((t) => t.type === "expense" && casaIsShared(t) && casaHidden(t) && !seen.has(casaRootId(t)) && seen.add(casaRootId(t)));
  if (!list.length) return "";
  return `<section class="card" style="margin-top:16px"><details><summary><strong>Ocultos por você em ${monthName(k)} (${list.length})</strong> <span class="row-meta">só você vê esta lista</span></summary><div class="list-stack" style="margin-top:8px">${list.map((t) => `<div class="casa-item"><div class="casa-item-name"><strong>${esc(t.description)}</strong><span class="row-meta">${esc(categoryName(t.categoryId))}</span></div><span class="casa-qty">${money(t.amountCents)}</span><button class="small-btn" data-casa-show="${casaRootId(t)}">Mostrar</button></div>`).join("")}</div></details></section>`;
}
function casaCatsHTML() {
  const cur = casa.data.cats || CASA_DEFAULT_CATS;
  if (!casaIsOwner()) return `<div class="section-sub" style="margin-top:12px">Quem criou a casa escolhe as categorias compartilhadas. Para um lançamento seu não aparecer aqui, use "Ocultar".</div>`;
  const names = [...new Set([...categories.filter((c) => c.type === "expense").map((c) => c.name), ...cur])].sort((a, b) => a.localeCompare(b, "pt-BR"));
  const on = new Set(cur.map(casaNorm));
  return `<section class="card" style="margin-top:16px"><details><summary><strong>Categorias compartilhadas</strong> <span class="row-meta">só você (quem criou a casa) pode mudar</span></summary><p class="section-sub">Lançamentos dessas categorias aparecem na casa, os seus e os dela. Ela precisa usar categorias com o mesmo nome.</p><div class="casa-cats">${names.map((n) => `<label class="check-line"><input type="checkbox" data-casa-cat="${esc(n)}" ${on.has(casaNorm(n)) ? "checked" : ""}> ${esc(n)}</label>`).join("")}</div><button class="btn btn-primary" id="casa-cats-save" style="margin-top:10px">Salvar categorias</button></details></section>`;
}
function casaListHTML() {
  const people = casaPeople(), nameOf = (e) => people.find((p) => p.email === e)?.name || (e || "").split("@")[0];
  const items = Object.values(casa.data.items || {}).filter((i) => !i.del),
    todo = items.filter((i) => !i.done).sort((a, b) => a.desc.localeCompare(b.desc, "pt-BR")),
    done = items.filter((i) => i.done).sort((a, b) => b.at - a.at);
  const row = (i) => `<div class="casa-item${i.done ? " done" : ""}"><input type="checkbox" data-casa-done="${i.id}" ${i.done ? "checked" : ""} aria-label="Comprado"><div class="casa-item-name"><strong>${esc(i.desc)}</strong><span class="row-meta">${esc(nameOf(i.by))}</span></div><span class="casa-qty">${String(i.qty).replace(".", ",")} ${esc(i.unit)}</span><button class="icon-btn" data-casa-del="${i.id}" aria-label="Remover">✕</button></div>`;
  return `<section class="card" style="margin-bottom:16px"><h2>Lançar item</h2><form id="casa-add" class="casa-add"><input name="desc" placeholder="Ex.: Molho de tomate" required><input name="qty" type="number" min="0" step="0.1" value="1" inputmode="decimal" required><select name="unit"><option>unid.</option><option>kg</option></select><button class="btn btn-primary">Lançar item</button></form></section>
<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>Precisa comprar</h2><div class="section-sub">Marque quando comprar. Aparece para os dois.</div></div><span class="badge gray">${todo.length}</span></div><div class="list-stack">${todo.map(row).join("") || '<div class="empty">Lista vazia.</div>'}</div></section>
${done.length ? `<section class="card"><div class="section-head"><div><h2>Comprados</h2></div><button class="small-btn" id="casa-clear">Limpar comprados</button></div><div class="list-stack">${done.map(row).join("")}</div></section>` : ""}`;
}
function bindCasa() {
  const S = window.pfsShared, $ = (q) => document.querySelector(q);
  const guard = async (fn) => { try { await fn(); } catch (e) { toast(e.message || "Erro na casa."); } render(); };
  $("#casa-retry") && ($("#casa-retry").onclick = () => casaLoad());
  const fc = $("#casa-create");
  if (fc) fc.onsubmit = (e) => { e.preventDefault(); const f = fc.elements;
    if (f.pass.value !== f.pass2.value) return toast("As senhas não são iguais.");
    const partner = f.partner.value.trim().toLowerCase(), me = casaMe();
    if (partner === me) return toast("Coloque o e-mail dela, não o seu.");
    guard(async () => {
      toast("Criando a casa…");
      const salt = S.newSalt(), key = await S.deriveKey(f.pass.value, salt);
      const data = { v: 1, name: f.name.value.trim() || "Casa", cats: CASA_DEFAULT_CATS, catsAt: Date.now(), items: {}, people: { [me]: { name: f.me.value.trim(), entries: [], at: Date.now() } } };
      const enc = await S.encrypt(key, data);
      const { data: rows, error } = await S.sb.from("households").insert({ members: [me, partner], salt, ...enc, version: 1 }).select("id,members,created_by,salt,iv,data,fmt,version");
      if (error) throw error;
      casa.row = rows[0]; casa.key = key; casa.data = data; casa.version = 1; casa.status = "open";
      if (f.remember.checked) await S.keySet(casa.row.id, key);
      await casaPublish(); casaUpdateNav(); toast("Casa criada.");
    });
  };
  const fj = $("#casa-join");
  if (fj) fj.onsubmit = (e) => { e.preventDefault(); const f = fj.elements;
    guard(async () => {
      const key = await S.deriveKey(f.pass.value, casa.row.salt);
      let data;
      try { data = await S.decrypt(casa.row, key); } catch (_) { throw new Error("Senha da casa incorreta."); }
      casa.key = key; casa.data = data; casa.status = "open";
      if (f.remember.checked) await S.keySet(casa.row.id, key);
      const me = casaMe(), name = f.me.value.trim();
      await casaSave((d) => { d.people = d.people || {}; d.people[me] = { ...(d.people[me] || { entries: [] }), name, at: Date.now() }; });
      await casaPublish(); casaUpdateNav();
    });
  };
  document.querySelectorAll("[data-casa-tab]").forEach((b) => (b.onclick = () => { casa.tab = b.dataset.casaTab; render(); }));
  document.querySelectorAll("[data-casa-month]").forEach((b) => (b.onclick = () => { casa.month = shiftMonth(casa.month || monthKey(today()), Number(b.dataset.casaMonth)); render(); }));
  $("#casa-who") && ($("#casa-who").onchange = (e) => { casa.who = e.target.value; render(); });
  const fa = $("#casa-add");
  if (fa) fa.onsubmit = (e) => { e.preventDefault(); const f = fa.elements;
    const it = { id: uuid(), desc: f.desc.value.trim(), qty: Number(String(f.qty.value).replace(",", ".")) || 1, unit: f.unit.value, by: casaMe(), at: Date.now(), done: false };
    if (!it.desc) return;
    guard(async () => { await casaSave((d) => { (d.items = d.items || {})[it.id] = it; }); setTimeout(() => document.querySelector('#casa-add [name="desc"]')?.focus(), 50); });
  };
  document.querySelectorAll("[data-casa-done]").forEach((c) => (c.onchange = () => guard(() => casaSave((d) => { const i = d.items[c.dataset.casaDone]; if (i) { i.done = c.checked; i.at = Date.now(); } }))));
  document.querySelectorAll("[data-casa-del]").forEach((b) => (b.onclick = () => guard(() => casaSave((d) => { const i = d.items[b.dataset.casaDel]; if (i) { i.del = true; i.at = Date.now(); } }))));
  const setHide = (rootId, hide) => guard(async () => {
    const t = transactions.find((x) => x.id === rootId);
    if (!t) throw new Error("Lançamento não encontrado.");
    await put("transactions", { ...t, casaHide: hide });
    await refresh();
    await casaPublish();
    toast(hide ? "Não aparece mais na casa." : "Voltou a aparecer na casa.");
  });
  document.querySelectorAll("[data-casa-hide]").forEach((b) => (b.onclick = () => setHide(b.dataset.casaHide, true)));
  document.querySelectorAll("[data-casa-show]").forEach((b) => (b.onclick = () => setHide(b.dataset.casaShow, false)));
  $("#casa-cats-save") && ($("#casa-cats-save").onclick = () => {
    if (!casaIsOwner()) return toast("Só quem criou a casa pode mudar as categorias.");
    const cats = [...document.querySelectorAll("[data-casa-cat]:checked")].map((c) => c.dataset.casaCat);
    guard(async () => { await casaSave((d) => { d.cats = cats; d.catsAt = Date.now(); }); await casaPublish(); toast("Categorias salvas."); });
  });
  $("#casa-clear") && ($("#casa-clear").onclick = () => guard(() => casaSave((d) => { for (const i of Object.values(d.items || {})) if (i.done && !i.del) { i.del = true; i.at = Date.now(); } })));
}
