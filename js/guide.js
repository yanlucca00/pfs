/* V2.19: guia de primeiros passos para quem começa do zero.
   Aparece no Dashboard só para quem entrou sem nada cadastrado (decidido na primeira abertura:
   settings "guide".active). Sempre disponível em Sistema → Guia. Cada passo se marca sozinho. */
function guideState() {
  return (MEM.settings && MEM.settings.get("guide")) || null;
}
async function guideInit() {
  if (guideState()) return;
  const fresh = !accounts.length && !cards.length && !transactions.length;
  await put("settings", { id: "guide", active: fresh, hidden: false, skip: [], createdAt: new Date().toISOString() });
}
async function guideSet(patch) {
  await put("settings", { ...(guideState() || { id: "guide", skip: [] }), ...patch, id: "guide" });
}
function guideSteps() {
  const g = guideState() || { skip: [] }, skip = new Set(g.skip || []);
  const hasCasa = typeof casa !== "undefined" && !!(casa && casa.row);
  return [
    { id: "vault", title: "Criar a conta e o cofre", done: true },
    { id: "account", title: "Cadastrar sua conta bancária", text: 'Use o saldo que aparece <b>hoje</b> no app do banco. Daqui para frente o PFS calcula sozinho a partir dos seus lançamentos.', btn: "Cadastrar conta", act: "account", done: accounts.length > 0 },
    { id: "card", title: "Cadastrar seus cartões de crédito", text: 'Nome, limite, dia em que a fatura <b>fecha</b> e dia em que <b>vence</b>. No app do banco, abra a fatura: aparece algo como "Fecha dia 3 • Vence dia 10".', btn: "Cadastrar cartão", act: "card", skippable: "Não uso cartão", done: cards.length > 0 || skip.has("card") },
    { id: "salary", title: "Lançar seu salário", text: 'Tipo <b>Receita</b>, com "Receita fixa" marcada: o app repete todo mês. Se um mês vier diferente, mude só aquele mês em Compromissos → "Valor do mês".', btn: "Lançar salário", act: "salary", done: transactions.some((t) => t.type === "income" && isFixed(t)) || skip.has("salary"), skippable: "Pular" },
    { id: "fixed", title: "Lançar as contas fixas", text: 'Aluguel, luz, água, internet, celular… Tipo <b>Despesa</b>, pagamento em <b>Conta</b> e "Conta fixa" marcada. Lance uma por vez.', btn: "Lançar conta fixa", act: "fixed", done: transactions.some((t) => t.type === "expense" && t.paymentMethod !== "card" && isFixed(t)) || skip.has("fixed"), skippable: "Não tenho" },
    { id: "invoice", title: "Lançar a fatura aberta do cartão", text: 'As compras que ainda vão vencer, com a data da compra. Parcelada? Informe o número de parcelas: o app joga cada uma na fatura certa. Assinaturas (Netflix, Spotify…) na categoria Assinaturas viram fixas sozinhas.', btn: "Lançar compra no cartão", act: "invoice", done: transactions.some((t) => t.paymentMethod === "card") || skip.has("invoice") || skip.has("card"), skippable: "Pular" },
    { id: "casa", title: "Entrar na Casa compartilhada", text: 'Para ver as despesas da casa juntos. Quem criou a casa precisa ter adicionado o seu e-mail. Peça a senha da casa para ele.', btn: "Abrir a Casa", act: "casa", done: hasCasa || skip.has("casa"), skippable: "Pular" },
  ];
}
function guideHTML(full = false) {
  const g = guideState();
  if (!full && (!g || !g.active || g.hidden)) return "";
  const steps = guideSteps(), done = steps.filter((s) => s.done).length, cur = steps.find((s) => !s.done);
  const routine = `<div class="g-routine"><h3>Rotina do dia a dia</h3><ol>
<li><b>Comprou algo?</b> Toque no <b>+</b> (canto de baixo) e lance na hora: valor, cartão ou conta, categoria. Leva 10 segundos.</li>
<li><b>Pagou uma conta?</b> No Dashboard, em Compromissos, toque em <b>Paguei</b>. Recebeu o salário? <b>Recebi</b>.</li>
<li><b>Não vai dar para pagar?</b> Use <b>Adiar</b> e escolha o mês: a conta fica marcada como atrasada até você pagar.</li>
<li><b>Fatura fechou?</b> Abra a aba <b>Fatura</b>, confira as compras com o app do banco (caixinhas de conferência) e, ao pagar, use <b>Pagar fatura</b>.</li>
<li><b>Saldo não bate com o banco?</b> Em Contas bancárias, use <b>Corrigir saldo</b>.</li>
<li><b>Dinheiro guardado?</b> Em Cofrinhos, use <b>Guardar</b>: ele sai das contas do app até você resgatar.</li></ol></div>`;
  return `<section class="card guide-card" style="margin-bottom:16px"><div class="section-head"><div><h2>${done === steps.length ? "Tudo pronto!" : "Primeiros passos"}</h2><div class="section-sub">${done === steps.length ? "Seu PFS está configurado. Agora é manter a rotina abaixo." : "Siga na ordem. Cada passo se marca sozinho quando você termina."}</div></div><span class="row-meta">${done} de ${steps.length}</span></div>
<div class="plan-progress"><div style="width:${(done / steps.length) * 100}%"></div></div>
<ol class="g-steps">${steps.map((s, i) => `<li class="g-step${s.done ? " done" : ""}${s === cur ? " now" : ""}"><span class="g-dot">${s.done ? "✓" : i + 1}</span><div><strong>${esc(s.title)}</strong>${s === cur || full ? `${s.text && !s.done ? `<div class="row-meta g-text">${s.text}</div>` : ""}${!s.done && s.act ? `<div class="actions" style="margin-top:8px"><button class="btn btn-primary" ${s.act === "account" || s.act === "card" ? `data-open="${s.act}-dialog"` : `data-guide-act="${s.act}"`}>${esc(s.btn)} →</button>${s.skippable ? `<button class="small-btn" data-guide-skip="${s.id}">${esc(s.skippable)}</button>` : ""}</div>` : ""}` : ""}</div></li>`).join("")}</ol>
${done === steps.length || full ? routine : ""}
${full ? "" : `<div class="actions" style="margin-top:10px"><button class="small-btn" data-guide-hide>Ocultar guia</button><span class="row-meta">Você pode reabrir em Sistema → Guia.</span></div>`}</section>`;
}
function guidePageHTML() {
  const g = guideState();
  return guideHTML(true) + `<section class="card"><h2>Mostrar no Dashboard</h2><p class="section-sub">O guia aparece no topo do Dashboard até você ocultar.</p><button class="btn btn-quiet" data-guide-show>${g && g.active && !g.hidden ? "Já está aparecendo" : "Mostrar no Dashboard"}</button></section>`;
}
function guideOpenTx(preset) {
  document.querySelector("#quick-add").click();
  const f = document.querySelector("#transaction-form");
  f.elements.type.value = preset.type;
  f.elements.paymentMethod.value = preset.method;
  toggleTxFields();
  if (f.elements.recurring) f.elements.recurring.checked = !!preset.recurring;
  toggleTxFields();
  if (preset.desc) f.elements.description.placeholder = preset.desc;
}
function bindGuide() {
  const all = (s) => document.querySelectorAll(s);
  all("[data-guide-act]").forEach((b) => (b.onclick = () => {
    const a = b.dataset.guideAct;
    if (a === "salary") guideOpenTx({ type: "income", method: "account", recurring: true, desc: "Ex.: Salário" });
    else if (a === "fixed") guideOpenTx({ type: "expense", method: "account", recurring: true, desc: "Ex.: Aluguel, Luz, Internet" });
    else if (a === "invoice") guideOpenTx({ type: "expense", method: "card", recurring: false, desc: "Ex.: Mercado, Farmácia" });
    else if (a === "casa") setView("casa");
  }));
  all("[data-guide-skip]").forEach((b) => (b.onclick = async () => { const g = guideState() || { skip: [] }; await guideSet({ skip: [...new Set([...(g.skip || []), b.dataset.guideSkip])] }); render(); }));
  all("[data-guide-hide]").forEach((b) => (b.onclick = async () => { await guideSet({ hidden: true }); render(); toast("Guia oculto. Reabra em Sistema → Guia."); }));
  all("[data-guide-show]").forEach((b) => (b.onclick = async () => { await guideSet({ active: true, hidden: false }); setView("dashboard"); }));
}
