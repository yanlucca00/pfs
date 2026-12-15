/* V2.11: Plano de recuperação (aba Obrigações > Plano).
   Linha do tempo em checklist. Cada item pode se marcar sozinho a partir dos lançamentos:
   - tx: um lançamento vinculado foi pago;
   - cat: pagamentos da categoria no mês somam o valor do item (ex.: FIES);
   - invoices: todas as faturas que vencem no mês estão pagas;
   - freeze: nenhuma compra nova no cartão desde o congelamento.
   Sem regra, o item é marcado à mão. Tudo fica em settings "recovery_plan" (sincroniza). */
const PLAN_ID = "recovery_plan";
const planR = (v) => Math.round(v * 100);
/* O repositório é público: nenhum valor do plano fica no código. O plano entra por um texto que você cola
   (fica só no seu cofre criptografado). Formato, uma linha por item:
     AAAA-MM | descrição | valor
     caixa AAAA-MM | valor
     teto Categoria | valor
     congelar AAAA-MM-DD
     cortaveis ate AAAA-MM
   Item com "FIES" no texto se marca pelos pagamentos na categoria FIES; "congelad" vira a regra do cartão;
   "faturas" vira a regra das faturas pagas. */
const PLAN_EXAMPLE = `AAAA-MM | descrição do item | valor
caixa AAAA-MM | valor
teto Categoria | valor
congelar AAAA-MM-DD
cortaveis ate AAAA-MM`;
function planParse(text, base = null) {
  const p = base ? memClone(base) : { id: PLAN_ID, items: [], cash: {}, caps: {}, freezeFrom: null, cutUntil: null };
  const errs = [];
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const isDone = /^\[x\]\s*/i.test(line);
    const parts = line.replace(/^\[x\]\s*/i, "").split("|").map((x) => x.trim());
    let m;
    if ((m = parts[0].match(/^caixa\s+(\d{4}-\d{2})$/i))) p.cash[m[1]] = cents(parts[1] || "0");
    else if ((m = parts[0].match(/^teto\s+(.+)$/i))) p.caps[m[1].trim()] = cents(parts[1] || "0");
    else if ((m = parts[0].match(/^congelar\s+(\d{4}-\d{2}-\d{2})$/i))) p.freezeFrom = m[1];
    else if ((m = parts[0].match(/^cort[aá]veis\s+at[eé]\s+(\d{4}-\d{2})$/i))) p.cutUntil = m[1];
    else if (/^\d{4}-\d{2}$/.test(parts[0]) && parts[1]) {
      const text = parts[1], n = normName(text);
      const rule = n.includes("fies") && !n.includes("pedir") ? "cat" : n.includes("congelad") ? "freeze" : n.includes("faturas") ? "invoices" : null;
      p.items.push({ id: "p" + Math.random().toString(36).slice(2, 9), month: parts[0], text, amountCents: cents(parts[2] || "0"), rule, cat: rule === "cat" ? "FIES" : undefined, done: isDone });
    } else errs.push(line);
  }
  p.items.sort((a, b) => a.month.localeCompare(b.month));
  return { p, errs };
}
function planGet() {
  const s = MEM.settings && MEM.settings.get(PLAN_ID);
  return s ? memClone(s) : null;
}
async function planSave(p) {
  await put("settings", { ...p, id: PLAN_ID, updatedAt: new Date().toISOString() });
}
const planPaidDate = (t) => t.paidAt || t.dueDate || t.entryDate || "";
function planCatId(name) {
  const c = categories.find((x) => x.type === "expense" && normName(x.name) === normName(name));
  return c ? c.id : null;
}
function planFreezeViolations(p, key = null) {
  if (!p || !p.freezeFrom) return [];
  return transactions.filter((t) => isCardItem(t) && !isForecast(t) && !t.recurrenceId && !t.recurring && (t.entryDate || "") >= p.freezeFrom && (!key || monthKey(t.entryDate) === key) && (!t.generatedFromCard || (t.installmentNumber || 1) === 1));
}
// Estado do item: done | fail | open, e de onde veio.
function planItemState(p, it) {
  if (it.done) return { s: "done", why: "marcado à mão" };
  const cur = monthKey(today());
  if (it.txId) {
    const t = transactions.find((x) => x.id === it.txId);
    if (!t) return { s: "open", why: "lançamento vinculado não existe mais" };
    return t.status === "paid" ? { s: "done", why: `pago: ${t.description}` } : { s: "open", why: `vinculado: ${t.description} (${t.status === "unpaid" ? "adiado" : "a pagar"})` };
  }
  if (it.rule === "cat") {
    const id = planCatId(it.cat || "");
    const paid = transactions.filter((t) => t.type === "expense" && t.categoryId === id && t.status === "paid" && monthKey(planPaidDate(t)) === it.month).reduce((s, t) => s + t.amountCents, 0);
    if (paid && paid >= it.amountCents * 0.99) return { s: "done", why: `pago em ${it.cat}: ${money(paid)}` };
    return { s: it.month < cur ? "fail" : "open", why: `pago em ${it.cat} no mês: ${money(paid)}` };
  }
  if (it.rule === "invoices") {
    const invs = cards.map((c) => buildInvoice(c, it.month)).filter((i) => i.status !== "empty");
    const open = invs.filter((i) => i.outstanding > 0);
    if (invs.length && !open.length) return { s: "done", why: "todas as faturas do mês pagas" };
    return { s: it.month < cur ? "fail" : "open", why: open.length ? `falta: ${open.map((i) => `${i.card.name} ${money(i.outstanding)}`).join(", ")}` : "sem faturas no mês" };
  }
  if (it.rule === "freeze") {
    if (!p.freezeFrom) return { s: "open", why: 'falta a linha "congelar AAAA-MM-DD"' };
    const v = planFreezeViolations(p);
    if (v.length) return { s: "fail", why: `${v.length} compra(s) no cartão depois de ${fmtDate(p.freezeFrom)}` };
    return { s: today() >= p.freezeFrom ? "done" : "open", why: today() >= p.freezeFrom ? "nenhuma compra nova no cartão" : "começa em " + fmtDate(p.freezeFrom) };
  }
  return { s: it.month < cur ? "fail" : "open", why: "marque à mão ou vincule um lançamento" };
}
// Caixa no fim do mês: saldo de hoje menos o que foi pago depois do fim do mês (aproximado: ignora correções de saldo).
function planCashAt(key) {
  const cur = monthKey(today()), now = accounts.reduce((s, a) => s + accountBalance(a), 0);
  // V2.15.3: previsão no mesmo cenário do Dashboard (dia a dia pelos tetos do Plano, cartão congelado):
  // fim deste mês = saldo + o que falta entrar/sair no mês − o que falta gastar dos tetos; meses seguintes somam a "sobra" de cada mês.
  if (key >= cur) {
    const pv = planVariable(cur);
    let v = projectedBalanceUntil(dayInMonth(cur, 31)).total - (pv ? pv.remaining : 0);
    for (let m = shiftMonth(cur, 1); m <= key; m = shiftMonth(m, 1)) v += monthCash(m).free;
    return { v, label: key === cur ? "previsto p/ fim do mês" : "previsto pelo app" };
  }
  const end = dayInMonth(key, 31);
  const after = transactions.filter((t) => t.status === "paid" && t.accountId && !t.fromBoxId && planPaidDate(t) > end).reduce((s, t) => s + (t.type === "income" ? t.amountCents : -t.amountCents), 0)
    + boxData().moves.filter((m) => (m.date || "") > end).reduce((s, m) => s + (m.kind === "in" ? -m.amountCents : m.amountCents), 0);
  return { v: now - after, label: "realizado" };
}
function planSpend(key) {
  // Mês do gasto: compra à vista no cartão = data da compra; parcela = mês da fatura; conta = vencimento.
  const mk = (t) => (t.paymentMethod === "card" ? (t.generatedFromCard ? t.invoiceKey : monthKey(t.entryDate)) : monthKey(t.dueDate || t.entryDate));
  const rows = transactions.filter((t) => t.type === "expense" && !isForecast(t) && !(t.installments > 1 && !t.generatedFromCard) && mk(t) === key);
  const by = {};
  for (const t of rows) by[t.categoryId] = (by[t.categoryId] || 0) + t.amountCents;
  return by;
}
function planCapRows(p, key) {
  const by = planSpend(key), out = [];
  for (const [name, cap] of Object.entries(p.caps || {})) {
    const id = planCatId(name);
    out.push({ name, cap, spent: id ? by[id] || 0 : 0 });
  }
  if (p.cutUntil && key <= p.cutUntil) {
    const cut = categories.filter((c) => c.type === "expense" && !c.legacy && !isEssentialCat(c.id) && !(c.name in (p.caps || {})));
    const spent = cut.reduce((s, c) => s + (by[c.id] || 0), 0);
    out.push({ name: "Cortáveis (" + cut.map((c) => c.name).join(", ") + ")", cap: 0, spent, cut: true });
  }
  return out;
}
let planCapMonth = null, planEditId = null, planShowDone = false;
function planAlertsHTML() {
  const p = planGet();
  if (!p) return "";
  const key = monthKey(today()), out = [];
  const over = planCapRows(p, key).filter((r) => r.spent > r.cap);
  if (over.length) out.push(`<div class="budget-alert over"><strong>Plano: teto do mês passou</strong> — ${over.map((r) => `${esc(r.cut ? "Cortáveis" : r.name)} ${money(r.spent)} de ${money(r.cap)}`).join(" • ")} <button class="small-btn" data-goto="plan">Ver plano</button></div>`);
  const v = planFreezeViolations(p);
  if (v.length) out.push(`<div class="budget-alert over"><strong>Cartão congelado</strong> — ${v.length} compra(s) nova(s) no cartão desde ${fmtDate(p.freezeFrom)}: ${v.slice(0, 3).map((t) => esc(t.description)).join(", ")}${v.length > 3 ? "…" : ""} <button class="small-btn" data-goto="plan">Ver plano</button></div>`);
  return out.join("");
}
function planHTML() {
  const p = planGet();
  if (!p) return `<section class="card"><h2>Plano de recuperação</h2><p class="section-sub">Linha do tempo do plano em checklist, com caixa previsto x realizado e tetos de gasto por categoria. Cole o texto do plano abaixo (o Claude manda pronto na conversa). Ele fica só no seu cofre criptografado.</p><textarea id="plan-text" style="width:100%;height:220px;margin-top:10px;font:12px/1.5 monospace;border:1px solid var(--line);border-radius:8px;padding:10px;background:var(--white);color:var(--ink)" placeholder="${esc(PLAN_EXAMPLE)}"></textarea><div class="actions" style="margin-top:10px"><button class="btn btn-primary" id="plan-create">Criar o plano</button></div><div id="plan-errs" class="row-meta"></div></section>`;
  const cur = monthKey(today()), months = [...new Set([...p.items.map((i) => i.month), ...Object.keys(p.cash || {})])].sort();
  const states = p.items.map((i) => ({ i, st: planItemState(p, i) })), done = states.filter((x) => x.st.s === "done").length;
  const ico = { done: "✓", fail: "!", open: "○" };
  const txOpts = (it) => {
    const lo = shiftMonth(it.month, -1), hi = shiftMonth(it.month, 1);
    return transactions
      .filter((t) => t.type === "expense" && t.paymentMethod !== "card" && (t.status !== "paid" || t.id === it.txId) && monthKey(t.dueDate || t.entryDate) >= lo && monthKey(t.dueDate || t.entryDate) <= hi)
      .sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || ""))
      .map((t) => `<option value="${t.id}" ${it.txId === t.id ? "selected" : ""}>${esc(fmtDate(t.dueDate || t.entryDate).slice(0, 5))} ${esc(t.description)} • ${money(t.amountCents)}</option>`)
      .join("");
  };
  const edit = p.items.find((i) => i.id === planEditId);
  const timeline = months
    .map((m) => {
      const its = states.filter((x) => x.i.month === m && (planShowDone || x.st.s !== "done")), doneHere = states.filter((x) => x.i.month === m && x.st.s === "done").length, cash = planCashAt(m), plan = (p.cash || {})[m];
      const diff = plan !== undefined ? cash.v - plan : null;
      return `<div class="plan-month${m === cur ? " now" : ""}${m < cur ? " past" : ""}"><div class="plan-head"><h3>${invoiceLabel(m)}${m === cur ? ' <span class="badge yellow">agora</span>' : ""}</h3><div class="plan-cash"><span>Caixa no fim do mês</span><span>plano <strong class="money">${plan !== undefined ? money(plan) : "—"}</strong></span><span>${cash.label} <strong class="money ${diff !== null && diff < 0 ? "negative" : ""}">${money(cash.v)}</strong>${diff !== null ? ` <em class="${diff < 0 ? "negative" : "positive"}">${diff < 0 ? "−" : "+"}${money(Math.abs(diff))}</em>` : ""}</span></div></div>
<ul class="plan-list">${its
        .map(({ i, st }) => `<li class="plan-item ${st.s}"><button class="plan-check" data-plan-done="${i.id}" title="${i.done ? "Desmarcar" : "Marcar como feito"}">${ico[st.s]}</button><div class="plan-body"><div><strong>${esc(i.text)}</strong>${i.amountCents ? ` <span class="money">${money(i.amountCents)}</span>` : ""}</div><div class="row-meta">${esc(st.why)}${i.rule ? "" : ""}</div>${i.rule === "freeze" || i.rule === "invoices" ? "" : `<select class="plan-link" data-plan-link="${i.id}"><option value="">${i.rule === "cat" ? `Automático: pagamentos em ${esc(i.cat)} no mês` : "Vincular a um lançamento…"}</option>${txOpts(i)}</select>`}</div><div class="actions"><button class="small-btn" data-plan-edit="${i.id}">Editar</button><button class="small-btn btn-danger" data-plan-del="${i.id}">Remover</button></div></li>`)
        .join("") || `<li class="row-meta">${doneHere ? "Tudo concluído neste mês." : "Sem itens neste mês."}</li>`}</ul>${!planShowDone && doneHere ? `<div class="row-meta" style="margin-top:6px">✓ ${doneHere} concluído(s) oculto(s)</div>` : ""}</div>`;
    })
    .join("");
  const capKey = planCapMonth || cur, capRows = planCapRows(p, capKey), capTotal = capRows.reduce((s, r) => s + r.cap, 0), spentTotal = capRows.reduce((s, r) => s + r.spent, 0);
  const capMonths = Array.from({ length: 12 }, (_, k) => shiftMonth("2026-12", k));
  return `<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>Plano de recuperação <span class="badge ${done === p.items.length ? "green" : "gray"}">${done}/${p.items.length}</span></h2><div class="section-sub">Os itens se marcam sozinhos pelos lançamentos quando há um vinculado (pago = feito), pelos pagamentos de FIES no mês, pelas faturas pagas e pelo congelamento do cartão. Os demais você marca no círculo. Vermelho = mês passou sem cumprir.</div></div></div>
<div class="plan-progress"><div style="width:${p.items.length ? (done / p.items.length) * 100 : 0}%"></div></div><label class="row-meta" style="display:inline-flex;gap:6px;align-items:center;margin-top:10px"><input type="checkbox" id="plan-show-done" ${planShowDone ? "checked" : ""}> Mostrar concluídos (${done})</label></section>
<div class="plan-timeline">${timeline}</div>
<section class="card" style="margin-top:16px"><h2>${edit ? "Editar item" : "Adicionar item"}</h2><form id="plan-form" class="form-grid" style="margin-top:10px"><label>Mês<select name="month">${capMonths.concat(months).filter((v, i, a) => a.indexOf(v) === i).sort().map((m) => `<option value="${m}" ${(edit ? edit.month : cur) === m ? "selected" : ""}>${invoiceLabel(m)}</option>`).join("")}</select></label><label class="wide">Descrição<input name="text" required value="${edit ? esc(edit.text) : ""}"></label><label>Valor (R$)<input name="amount" inputmode="numeric" data-money placeholder="0,00" value="${edit && edit.amountCents ? maskBRL(String(edit.amountCents)) : ""}"></label><label>Caixa previsto do mês (R$)<input name="cash" inputmode="numeric" data-money placeholder="opcional" value=""></label><div class="actions wide"><button class="btn btn-primary">${edit ? "Salvar" : "Adicionar"}</button>${edit ? '<button type="button" class="btn btn-quiet" id="plan-cancel">Cancelar</button>' : ""}</div></form><p class="row-meta">O campo "Caixa previsto" muda o valor do plano para o mês escolhido (deixe vazio para manter).</p></section>
<section class="card" style="margin-top:16px"><div class="section-head"><div><h2>Teto do variável por mês</h2><div class="section-sub">Gasto do mês por categoria (débito e cartão) contra o teto do plano. ${p.cutUntil ? `As cortáveis ficam com teto zero até ${invoiceLabel(p.cutUntil)} (nome limpo).` : ""} Passou do teto, aparece um alerta no topo de todas as abas.</div></div><label class="period-filter">Mês<select id="plan-cap-month">${capMonths.map((m) => `<option value="${m}" ${capKey === m ? "selected" : ""}>${invoiceLabel(m)}</option>`).join("")}</select></label></div>
<div class="table-wrap"><table><thead><tr><th>Categoria</th><th>Teto</th><th>Gasto</th><th>Uso</th></tr></thead><tbody>${capRows
    .map((r) => {
      const pct = r.cap ? Math.min(100, (r.spent / r.cap) * 100) : r.spent ? 100 : 0, over = r.spent > r.cap;
      return `<tr><td>${esc(r.name)}</td><td>${r.cut ? money(0) : `<input class="budget-input" data-plan-cap="${esc(r.name)}" data-money inputmode="numeric" value="${maskBRL(String(r.cap))}" style="width:100px">`}</td><td class="money ${over ? "negative" : ""}">${money(r.spent)}</td><td><div class="plan-bar ${over ? "over" : pct >= 80 ? "warn" : ""}"><div style="width:${pct}%"></div></div></td></tr>`;
    })
    .join("")}<tr><td><strong>Total</strong></td><td class="money"><strong>${money(capTotal)}</strong></td><td class="money ${spentTotal > capTotal ? "negative" : ""}"><strong>${money(spentTotal)}</strong></td><td></td></tr></tbody></table></div>
<div class="actions" style="margin-top:10px"><button class="btn btn-primary" id="plan-save-caps">Salvar tetos</button></div></section>
<section class="card" style="margin-top:16px"><details><summary><strong>Atualizar o plano por texto</strong> <span class="row-meta">cole o texto novo (o Claude manda pronto); substitui itens, caixa e tetos</span></summary><textarea id="plan-retext" style="width:100%;height:220px;margin-top:10px;font:12px/1.5 monospace;border:1px solid var(--line);border-radius:8px;padding:10px;background:var(--white);color:var(--ink)" placeholder="${esc(PLAN_EXAMPLE)}"></textarea><p class="row-meta">Linha que começa com [x] entra como concluída. Itens iguais aos de agora (mesmo mês e texto) mantêm a marcação e o vínculo.</p><div class="actions"><button class="btn btn-danger" id="plan-replace">Substituir o plano</button></div></details></section>`;
}
function bindPlan() {
  const q = (s) => document.querySelector(s), all = (s) => document.querySelectorAll(s);
  const keep = async (fn, msg) => {
    const p = planGet(), y = window.scrollY;
    await fn(p);
    await planSave(p);
    await planSyncFies();
    render();
    window.scrollTo(0, y);
    if (msg) toast(msg);
  };
  if (q("#plan-create")) q("#plan-create").onclick = async () => {
    const { p, errs } = planParse(q("#plan-text").value);
    if (!p.items.length) { q("#plan-errs").textContent = "Nenhum item reconhecido. Use: AAAA-MM | descrição | valor"; return; }
    await planSave(p);
    await planSyncFies();
    render();
    toast(`Plano criado: ${p.items.length} itens${errs.length ? `, ${errs.length} linha(s) ignorada(s)` : ""}.`);
  };
  all("[data-plan-done]").forEach((b) => (b.onclick = () => keep((p) => { const i = p.items.find((x) => x.id === b.dataset.planDone); i.done = !i.done; })));
  all("[data-plan-link]").forEach((s) => (s.onchange = () => keep((p) => { const i = p.items.find((x) => x.id === s.dataset.planLink); i.txId = s.value || null; }, s.value ? "Item vinculado ao lançamento." : "Vínculo removido.")));
  all("[data-plan-edit]").forEach((b) => (b.onclick = () => { planEditId = b.dataset.planEdit; render(); q("#plan-form").scrollIntoView({ behavior: "smooth", block: "center" }); }));
  all("[data-plan-del]").forEach((b) => (b.onclick = () => { if (confirm("Remover este item do plano?")) keep((p) => { p.items = p.items.filter((x) => x.id !== b.dataset.planDel); }, "Item removido."); }));
  if (q("#plan-replace")) q("#plan-replace").onclick = async () => {
    const old = planGet(), { p, errs } = planParse(q("#plan-retext").value);
    if (!p.items.length) { toast("Nenhum item reconhecido no texto."); return; }
    if (!confirm(`Substituir o plano atual (${old.items.length} itens) por ${p.items.length} itens?`)) return;
    for (const i of p.items) {
      const o = old.items.find((x) => x.month === i.month && normName(x.text) === normName(i.text));
      if (o) Object.assign(i, { id: o.id, done: i.done || o.done, txId: o.txId || null });
    }
    await planSave(p);
    await planSyncFies();
    render();
    toast(`Plano atualizado: ${p.items.length} itens${errs.length ? `, ${errs.length} linha(s) ignorada(s)` : ""}.`);
  };
  if (q("#plan-show-done")) q("#plan-show-done").onchange = (e) => { planShowDone = e.target.checked; const y = window.scrollY; render(); window.scrollTo(0, y); };
  if (q("#plan-cancel")) q("#plan-cancel").onclick = () => { planEditId = null; render(); };
  if (q("#plan-cap-month")) q("#plan-cap-month").onchange = (e) => { planCapMonth = e.target.value; render(); };
  const f = q("#plan-form");
  if (f) {
    f.querySelectorAll("[data-money]").forEach((el) => (el.oninput = () => (el.value = el.value ? maskBRL(el.value) : "")));
    f.onsubmit = (e) => {
      e.preventDefault();
      const d = new FormData(f), month = d.get("month"), text = String(d.get("text") || "").trim(), amountCents = cents(d.get("amount") || "0"), cash = String(d.get("cash") || "").trim();
      keep((p) => {
        if (text) {
          const i = p.items.find((x) => x.id === planEditId);
          if (i) Object.assign(i, { month, text, amountCents });
          else p.items.push({ id: "p" + Math.random().toString(36).slice(2, 9), month, text, amountCents, rule: null, done: false });
        }
        if (cash) p.cash = { ...(p.cash || {}), [month]: cents(cash) };
        planEditId = null;
      }, "Plano salvo.");
    };
  }
  if (q("#plan-save-caps")) q("#plan-save-caps").onclick = () => keep((p) => { all("[data-plan-cap]").forEach((el) => (p.caps[el.dataset.planCap] = cents(el.value || "0"))); }, "Tetos salvos.");
  all("[data-plan-cap]").forEach((el) => (el.oninput = () => (el.value = el.value ? maskBRL(el.value) : "")));
}
/* V2.12: o Plano manda na programação do FIES atrasado. Itens "FIES atrasado" do plano (não concluídos)
   definem quanto pagar em cada mês; as parcelas atrasadas em aberto são distribuídas nesses meses,
   das mais antigas para as mais novas, sem passar do valor do mês. As que sobram ficam sem mês. */
function planFiesTargets(p = planGet()) {
  if (!p) return null;
  const t = {}, cur = monthKey(today()), fid = planCatId("FIES");
  let any = false;
  for (const i of p.items) {
    if (!(i.rule === "cat" && normName(i.cat || "") === "fies" && normName(i.text).includes("atrasad"))) continue;
    any = true;
    if (i.done || i.month < cur) continue;
    t[i.month] = (t[i.month] || 0) + (i.amountCents || 0);
  }
  // O que já foi pago na categoria FIES no mês desconta do alvo (não programa de novo o que já saiu).
  for (const m of Object.keys(t)) {
    const paid = transactions.filter((x) => x.type === "expense" && x.categoryId === fid && x.status === "paid" && monthKey(planPaidDate(x)) === m).reduce((s, x) => s + x.amountCents, 0);
    t[m] = Math.max(0, t[m] - paid);
  }
  return any ? t : null;
}
const planDrivesFies = () => !!planFiesTargets();
function planFiesSchedule(targets) {
  const late = fies.filter((x) => !fiesIsPaid(x) && fiesIsLate(x)).sort((a, b) => a.dueDate.localeCompare(b.dueDate)), out = new Map();
  let idx = 0;
  for (const m of Object.keys(targets).sort()) {
    let sum = 0;
    while (idx < late.length) {
      const x = late[idx], v = fiesAmount(x) - fiesInstallmentPaidCents(x);
      if (sum + v > targets[m] + 100) break; // tolerância de R$ 1
      out.set(x.id, m);
      sum += v;
      idx++;
    }
  }
  for (; idx < late.length; idx++) out.set(late[idx].id, null);
  return out;
}
async function planSyncFies() {
  const targets = planFiesTargets();
  if (!targets) return false;
  let changed = false;
  for (const [id, m] of planFiesSchedule(targets)) {
    const x = fies.find((y) => y.id === id);
    if (x && (x.payMonth || null) !== m) {
      await put("fiesInstallments", { ...x, payMonth: m, updatedAt: new Date().toISOString() });
      changed = true;
    }
  }
  if (changed) await refresh();
  return changed;
}
function planFiesNoticeHTML() {
  const t = planFiesTargets();
  if (!t) return "";
  const sched = planFiesSchedule(t), left = [...sched.values()].filter((m) => !m).length;
  return `<div class="notice" style="margin-bottom:12px">A programação das parcelas atrasadas vem do <strong>Plano</strong>: ${Object.keys(t).sort().map((m) => `${invoiceLabel(m).slice(0, 3).toLowerCase()} ${money(t[m])}`).join(" • ")}. Para mudar, edite os itens "FIES atrasado" no plano.${left ? ` <strong>${left} parcela(s) atrasada(s) não cabem no plano</strong> e ficaram sem mês.` : ""} <button class="small-btn" data-goto="plan">Abrir o plano</button></div>`;
}
/* V2.14: conferir o FIES com o site da Caixa. Você informa os vencimentos das parcelas que a Caixa mostra
   em aberto e o total atualizado. O app:
   - marca como paga (sem lançamento, "conferida com a Caixa") a atrasada que não está na lista;
   - põe o valor atualizado (total ÷ quantidade) nas que estão na lista;
   - avisa quais da lista o app não tem ou tem como paga. */
function fiesCaixaParse(text) {
  const months = new Set(), toKey = (t) => {
    let m = t.match(/^(\d{4})-(\d{2})$/);
    if (m) return `${m[1]}-${m[2]}`;
    m = t.match(/^(?:\d{1,2}\/)?(\d{1,2})\/(\d{4})$/);
    return m ? `${m[2]}-${pad2(Number(m[1]))}` : null;
  };
  for (const tok of String(text || "").split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean)) {
    const r = tok.split(/\s+(?:a|até|ate|-)\s+/i).map((x) => toKey(x.trim()));
    if (r.length === 2 && r[0] && r[1]) for (let k = r[0]; k <= r[1]; k = shiftMonth(k, 1)) months.add(k);
    else if (r.length === 1 && r[0]) months.add(r[0]);
    else return { error: tok };
  }
  return { months };
}
function fiesCaixaPlan(text, totalCents) {
  const p = fiesCaixaParse(text);
  if (p.error) return { error: `Não entendi: "${p.error}"` };
  const cur = monthKey(today()), byMonth = new Map(fies.map((x) => [monthKey(x.dueDate), x]));
  const listed = [...p.months].sort(), open = listed.map((m) => byMonth.get(m)).filter(Boolean);
  return {
    listed,
    missing: listed.filter((m) => !byMonth.has(m)),
    paidInApp: open.filter((x) => fiesIsPaid(x)),
    toPay: fies.filter((x) => !fiesIsPaid(x) && monthKey(x.dueDate) < cur && !p.months.has(monthKey(x.dueDate))),
    toValue: open.filter((x) => !fiesIsPaid(x)),
    each: listed.length && totalCents ? Math.round(totalCents / listed.length) : 0,
  };
}
let fiesCaixaOpen = false;
function fiesCaixaHTML() {
  if (!fies.length) return "";
  return `<section class="card" style="margin-bottom:16px"><details id="fies-caixa"${fiesCaixaOpen ? " open" : ""}><summary><strong>Conferir com a Caixa</strong> <span class="row-meta">acerta parcelas em aberto e valores pelo que o site da Caixa mostra</span></summary>
<div class="form-grid" style="margin-top:10px"><label class="wide">Vencimentos em aberto na Caixa<textarea id="fc-months" style="height:70px" placeholder="Ex.: 01/2025 a 07/2026, 09/2026, 10/2026"></textarea></label><label>Total atualizado (R$)<input id="fc-total" inputmode="numeric" data-money placeholder="0,00"></label></div>
<div class="actions" style="margin-top:8px"><button class="btn btn-quiet" id="fc-preview">Ver o que muda</button></div><div id="fc-out" style="margin-top:10px"></div>
<p class="row-meta">Use mês/ano dos vencimentos (o dia não importa). Faça um backup antes, se quiser: nada é aplicado sem você confirmar.</p></details></section>`;
}
function bindFiesCaixa() {
  const q = (s) => document.querySelector(s), d = q("#fies-caixa");
  if (!d) return;
  d.ontoggle = () => (fiesCaixaOpen = d.open);
  q("#fc-total").oninput = (e) => (e.target.value = e.target.value ? maskBRL(e.target.value) : "");
  q("#fc-preview").onclick = () => {
    const r = fiesCaixaPlan(q("#fc-months").value, cents(q("#fc-total").value || "0")), out = q("#fc-out");
    if (r.error) { out.innerHTML = `<div class="notice red">${esc(r.error)}</div>`; return; }
    const lbl = (x) => `${esc(x.label)} (${fmtDate(x.dueDate).slice(3)})`;
    out.innerHTML = `<div class="notice">${r.listed.length} parcela(s) em aberto na Caixa${r.each ? `, ${money(r.each)} cada` : ""}.
<br>• <strong>${r.toPay.length}</strong> atrasada(s) no app que a Caixa não mostra em aberto viram <strong>pagas</strong> (sem lançamento)${r.toPay.length ? ": " + r.toPay.map(lbl).join(", ") : ""}.
<br>• <strong>${r.toValue.length}</strong> recebem o valor atualizado${r.each ? "" : " (informe o total para mudar o valor)"}.
${r.paidInApp.length ? `<br>• <strong>Atenção:</strong> ${r.paidInApp.length} estão pagas no app mas abertas na Caixa: ${r.paidInApp.map(lbl).join(", ")}. Confira (pode ser pagamento recente que a Caixa ainda não baixou).` : ""}
${r.missing.length ? `<br>• O app não tem parcela em ${r.missing.map((m) => invoiceLabel(m)).join(", ")}.` : ""}</div><div class="actions" style="margin-top:8px"><button class="btn btn-primary" id="fc-apply">Aplicar</button></div>`;
    q("#fc-apply").onclick = async () => {
      for (const x of r.toPay) await put("fiesInstallments", { ...x, paid: true, paidAt: today(), paidCents: fiesAmount(x), payMonth: null, caixaChecked: true, updatedAt: new Date().toISOString() });
      if (r.each) for (const x of r.toValue) await put("fiesInstallments", { ...x, customAmountCents: r.each, updatedAt: new Date().toISOString() });
      await refresh();
      await planSyncFies();
      const y = window.scrollY;
      render();
      window.scrollTo(0, y);
      toast("FIES conferido com a Caixa.");
    };
  };
}
/* V2.15: cenário "Plano" do caixa. Para o mês: o que ainda falta gastar dos tetos do Plano (o já gasto
   nessas categorias já está nos lançamentos) e se o cartão está congelado. Meses passados: nada. */
function planVariable(key) {
  const p = planGet();
  if (!p || !p.caps || !Object.keys(p.caps).length || key < monthKey(today())) return null;
  const by = planSpend(key);
  let remaining = 0;
  for (const [name, cap] of Object.entries(p.caps)) {
    const id = planCatId(name);
    remaining += Math.max(0, cap - (id ? by[id] || 0 : 0));
  }
  return { remaining, frozen: !!(p.freezeFrom && key >= p.freezeFrom.slice(0, 7)) };
}
