/* V2.13: Cofrinhos (Planejamento > Cofrinhos).
   Dinheiro guardado e separado do saldo da conta, como as caixinhas do banco.
   - "Guardar" tira da conta e põe no cofrinho; "Resgatar" faz o contrário. Não é receita nem despesa.
   - O saldo da conta no app exclui o que está nos cofrinhos (igual ao saldo disponível do banco).
   - "Já guardado" ao criar: dinheiro que já estava na caixinha; não mexe no saldo da conta.
   - "Gastar do cofrinho": cria uma despesa paga (aparece nos gastos e categorias), com fromBoxId,
     que sai do cofrinho e não da conta.
   - "Mês de uso": o saldo do cofrinho volta para o caixa previsto naquele mês.
   Tudo fica em settings "cofrinhos" (sincroniza e é criptografado). */
const BOX_ID = "cofrinhos";
function boxData() {
  const s = MEM.settings && MEM.settings.get(BOX_ID);
  return s ? memClone(s) : { id: BOX_ID, boxes: [], moves: [] };
}
async function boxSave(d) {
  await put("settings", { ...d, id: BOX_ID, updatedAt: new Date().toISOString() });
}
const boxSpends = (id) => transactions.filter((t) => t.fromBoxId === id && t.type === "expense");
function boxBalance(b, d = boxData()) {
  const mv = d.moves.filter((m) => m.boxId === b.id).reduce((s, m) => s + (m.kind === "in" ? m.amountCents : -m.amountCents), 0);
  return (b.initialCents || 0) + mv - boxSpends(b.id).filter((t) => t.status === "paid").reduce((s, t) => s + t.amountCents, 0);
}
// Quanto saiu da conta para os cofrinhos (guardar − resgatar). Desconta do saldo da conta.
function boxAccountNet(accountId) {
  if (!MEM.settings) return 0;
  const d = boxData(), ids = new Set(d.boxes.filter((b) => b.accountId === accountId).map((b) => b.id));
  return d.moves.filter((m) => ids.has(m.boxId)).reduce((s, m) => s + (m.kind === "in" ? m.amountCents : -m.amountCents), 0);
}
// Moves como linhas do extrato da conta.
function boxStatementRows(accountId) {
  const d = boxData(), byId = new Map(d.boxes.filter((b) => b.accountId === accountId).map((b) => [b.id, b]));
  return d.moves
    .filter((m) => byId.has(m.boxId))
    .map((m) => ({ id: m.id, date: m.date, desc: `${m.kind === "in" ? "Guardado no" : "Resgate do"} cofrinho ${byId.get(m.boxId).name}`, cat: "Cofrinho", v: m.kind === "in" ? -m.amountCents : m.amountCents }));
}
// Cofrinhos com mês de uso: o saldo volta para o caixa naquele mês.
function boxReleaseIn(key) {
  return boxData().boxes.filter((b) => !b.closed && b.useMonth === key).reduce((s, b) => s + Math.max(0, boxBalance(b)), 0);
}
function boxReleaseUntil(endKey) {
  return boxData().boxes.filter((b) => !b.closed && b.useMonth && b.useMonth <= endKey).reduce((s, b) => s + Math.max(0, boxBalance(b)), 0);
}
const boxTotal = () => { const d = boxData(); return d.boxes.filter((b) => !b.closed).reduce((s, b) => s + boxBalance(b, d), 0); };
let boxAction = null; // { boxId, kind: in|out|spend }
function cofreHTML() {
  const d = boxData(), cur = monthKey(today()), months = Array.from({ length: 13 }, (_, i) => shiftMonth(cur, i));
  const accName = (id) => accounts.find((a) => a.id === id)?.name || "sem conta";
  const avail = accounts.reduce((s, a) => s + accountBalance(a), 0), total = boxTotal();
  const cards = d.boxes.filter((b) => !b.closed).map((b) => {
    const bal = boxBalance(b, d), hist = [
      ...d.moves.filter((m) => m.boxId === b.id).map((m) => ({ date: m.date, desc: m.kind === "in" ? "Guardado" : "Resgatado para a conta", v: m.kind === "in" ? m.amountCents : -m.amountCents, id: m.id })),
      ...boxSpends(b.id).map((t) => ({ date: t.paidAt || t.dueDate, desc: `${t.description} • ${categoryName(t.categoryId)}`, v: -t.amountCents, tx: t.id })),
    ].sort((x, y) => (y.date || "").localeCompare(x.date || ""));
    const act = boxAction && boxAction.boxId === b.id ? boxAction.kind : null;
    const form = !act ? "" : `<form class="form-grid box-form" data-box-form="${b.id}" style="margin-top:12px">
<label>Valor (R$)<input name="amount" inputmode="numeric" data-money required placeholder="0,00"></label>
<label>Data<input name="date" type="date" value="${today()}" required></label>
${act === "spend" ? `<label class="wide">Descrição<input name="desc" required placeholder="Ex.: Hotel, passagem"></label><label>Categoria<select name="cat" required>${categories.filter((c) => c.active && !c.legacy && c.type === "expense").map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select></label>` : ""}
<div class="actions wide"><button class="btn btn-primary">${act === "in" ? "Guardar" : act === "out" ? "Resgatar" : "Lançar gasto"}</button><button type="button" class="btn btn-quiet" data-box-cancel>Cancelar</button></div>
<p class="row-meta wide">${act === "in" ? `Sai do saldo de ${esc(accName(b.accountId))} e fica guardado.` : act === "out" ? `Volta para o saldo de ${esc(accName(b.accountId))}.` : "Vira uma despesa paga (entra nos gastos e categorias), mas sai do cofrinho, não da conta."}</p></form>`;
    return `<section class="card box-card"><div class="section-head"><div><h2>${esc(b.name)}</h2><div class="section-sub">${esc(accName(b.accountId))}${b.purpose ? " • " + esc(b.purpose) : ""}</div></div><div class="kpi-value">${money(bal)}</div></div>
<div class="actions" style="margin-top:6px"><button class="small-btn" data-box-act="${b.id}|in">Guardar</button><button class="small-btn" data-box-act="${b.id}|out">Resgatar</button><button class="small-btn" data-box-act="${b.id}|spend">Gastar do cofrinho</button>
<label class="row-meta" style="display:inline-flex;gap:6px;align-items:center;margin-left:auto">Usar em<select data-box-use="${b.id}"><option value="">sem data (não entra no previsto)</option>${months.concat(b.useMonth && !months.includes(b.useMonth) ? [b.useMonth] : []).map((m) => `<option value="${m}" ${b.useMonth === m ? "selected" : ""}>${invoiceLabel(m)}</option>`).join("")}</select></label>
<button class="small-btn btn-danger" data-box-close="${b.id}">Encerrar</button></div>${b.initialCents ? `<div class="notice" style="margin-top:10px">${money(b.initialCents)} deste cofrinho não saíram do saldo da conta. <button class="small-btn" data-box-debit="${b.id}">Tirar da conta agora</button></div>` : ""}${form}
<details style="margin-top:10px"><summary class="row-meta">Movimentos (${hist.length})</summary><div class="list-stack">${hist.map((h) => `<div class="row-item"><div><div class="row-title">${esc(h.desc)}</div><div class="row-meta">${fmtDate(h.date)}</div></div><div class="actions"><strong class="money ${h.v < 0 ? "negative" : "positive"}">${h.v < 0 ? "−" : "+"}${money(Math.abs(h.v))}</strong>${h.id ? `<button class="small-btn btn-danger" data-box-undo="${h.id}">Desfazer</button>` : ""}</div></div>`).join("") || '<div class="row-meta">Nada ainda.</div>'}</div></details></section>`;
  }).join("");
  return `<div class="grid kpis"><div class="card kpi green"><div class="kpi-label">Disponível nas contas</div><div class="kpi-value">${money(avail)}</div><div class="kpi-foot">sem os cofrinhos</div><div class="kpi-accent"></div></div><div class="card kpi"><div class="kpi-label">Guardado nos cofrinhos</div><div class="kpi-value">${money(total)}</div><div class="kpi-foot">${d.boxes.filter((b) => !b.closed).length} cofrinho(s)</div><div class="kpi-accent"></div></div><div class="card kpi"><div class="kpi-label">Total com cofrinhos</div><div class="kpi-value">${money(avail + total)}</div><div class="kpi-foot">o que você tem de fato</div><div class="kpi-accent"></div></div></div>
<p class="section-sub" style="margin:4px 0 14px">O app faz as contas só com o disponível. O dinheiro de um cofrinho volta para o caixa previsto no mês de uso que você escolher, ou quando você resgata.</p>
${cards || ""}
<section class="card"><h2>Novo cofrinho</h2><form id="box-new" class="form-grid" style="margin-top:10px"><label>Nome<input name="name" required placeholder="Ex.: Viagem"></label><label>Conta<select name="account" required>${accounts.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("")}</select></label><label class="wide">Finalidade (opcional)<input name="purpose" placeholder="Ex.: gastos da viagem sem cartão"></label><label>Usar em (opcional)<select name="use"><option value="">sem data</option>${months.map((m) => `<option value="${m}">${invoiceLabel(m)}</option>`).join("")}</select></label><label>Valor inicial (R$)<input name="initial" inputmode="numeric" data-money placeholder="0,00"></label><label class="wide" style="flex-direction:row;align-items:center;gap:8px"><input type="checkbox" name="fromAccount" checked style="width:auto"> Tirar esse valor do saldo da conta agora</label><div class="actions wide"><button class="btn btn-primary">Criar cofrinho</button></div></form>
<p class="row-meta">Deixe marcado para o valor sair do saldo da conta no app. Desmarque só se o saldo da conta no app já não inclui esse dinheiro.</p></section>`;
}
function bindCofre() {
  const q = (s) => document.querySelector(s), all = (s) => document.querySelectorAll(s);
  const keep = async (fn, msg) => { const d = boxData(), y = window.scrollY; await fn(d); await boxSave(d); boxAction = null; render(); window.scrollTo(0, y); if (msg) toast(msg); };
  all("[data-money]").forEach((el) => { if (el.closest("#view")) el.oninput = () => (el.value = el.value ? maskBRL(el.value) : ""); });
  const nf = q("#box-new");
  if (nf) nf.onsubmit = (e) => {
    e.preventDefault();
    const f = new FormData(nf);
    const v = cents(f.get("initial") || "0"), fromAcc = !!f.get("fromAccount"), id = "bx" + uuid().slice(0, 8);
    keep((d) => {
      d.boxes.push({ id, name: String(f.get("name")).trim(), accountId: f.get("account"), purpose: String(f.get("purpose") || "").trim(), useMonth: f.get("use") || null, initialCents: fromAcc ? 0 : v, createdAt: new Date().toISOString() });
      if (fromAcc && v > 0) d.moves.push({ id: "mv" + uuid().slice(0, 8), boxId: id, kind: "in", amountCents: v, date: today(), createdAt: new Date().toISOString() });
    }, "Cofrinho criado.");
  };
  all("[data-box-act]").forEach((b) => (b.onclick = () => { const [boxId, kind] = b.dataset.boxAct.split("|"); boxAction = { boxId, kind }; const y = window.scrollY; render(); window.scrollTo(0, y); }));
  all("[data-box-cancel]").forEach((b) => (b.onclick = () => { boxAction = null; render(); }));
  all("[data-box-form]").forEach((fm) => (fm.onsubmit = async (e) => {
    e.preventDefault();
    const f = new FormData(fm), d = boxData(), box = d.boxes.find((x) => x.id === fm.dataset.boxForm), amount = cents(f.get("amount") || "0"), date = f.get("date");
    if (!box || amount <= 0) return;
    if (boxAction.kind === "out" && amount > boxBalance(box, d)) { toast("Valor maior que o saldo do cofrinho."); return; }
    if (boxAction.kind === "spend") {
      await put("transactions", { id: uuid(), type: "expense", description: String(f.get("desc")).trim(), categoryId: f.get("cat"), amountCents: amount, paymentMethod: "account", accountId: box.accountId, installments: 1, entryDate: date, dueDate: date, competence: date.slice(0, 7), status: "paid", paidAt: date, fromBoxId: box.id, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
      await refresh();
      boxAction = null;
      render();
      toast("Gasto lançado no cofrinho.");
      return;
    }
    const kind = boxAction.kind;
    keep((dd) => dd.moves.push({ id: "mv" + uuid().slice(0, 8), boxId: box.id, kind, amountCents: amount, date, createdAt: new Date().toISOString() }), kind === "in" ? "Guardado." : "Resgatado para a conta.");
  }));
  all("[data-box-debit]").forEach((b) => (b.onclick = () => keep((d) => {
    const box = d.boxes.find((x) => x.id === b.dataset.boxDebit);
    if (!box || !box.initialCents) return;
    d.moves.push({ id: "mv" + uuid().slice(0, 8), boxId: box.id, kind: "in", amountCents: box.initialCents, date: today(), createdAt: new Date().toISOString() });
    box.initialCents = 0;
  }, "Valor tirado do saldo da conta.")));
  all("[data-box-use]").forEach((s) => (s.onchange = () => keep((d) => { d.boxes.find((x) => x.id === s.dataset.boxUse).useMonth = s.value || null; }, "Mês de uso salvo.")));
  all("[data-box-undo]").forEach((b) => (b.onclick = () => { if (confirm("Desfazer este movimento?")) keep((d) => { d.moves = d.moves.filter((m) => m.id !== b.dataset.boxUndo); }, "Movimento desfeito."); }));
  all("[data-box-close]").forEach((b) => (b.onclick = () => {
    const d = boxData(), box = d.boxes.find((x) => x.id === b.dataset.boxClose), bal = boxBalance(box, d);
    if (bal > 0 && !confirm(`O cofrinho ainda tem ${money(bal)}. Resgatar tudo para a conta e encerrar?`)) return;
    if (bal <= 0 && !confirm("Encerrar este cofrinho?")) return;
    keep((dd) => { if (bal > 0) dd.moves.push({ id: "mv" + uuid().slice(0, 8), boxId: box.id, kind: "out", amountCents: bal, date: today(), createdAt: new Date().toISOString() }); dd.boxes.find((x) => x.id === box.id).closed = true; }, "Cofrinho encerrado.");
  }));
}
