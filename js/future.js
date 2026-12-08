/* PFS V2.4: calculadora de prestações (aba Posso comprar?) e Simulador de futuro.
   Tudo aqui é só simulação: nada é gravado nos seus lançamentos. */

// ---------- Matemática do financiamento (Tabela Price) ----------
function pricePMT(principalCents, rateMonthlyPct, n) {
  const i = (Number(rateMonthlyPct) || 0) / 100;
  if (n <= 0) return 0;
  if (!i) return Math.round(principalCents / n);
  return Math.round((principalCents * i) / (1 - Math.pow(1 + i, -n)));
}
const monthsBetween = (a, b) => (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + Number(b.slice(5, 7)) - Number(a.slice(5, 7)) + 1;
const pctTxt = (v, d = 2) => (Number(v) || 0).toFixed(d).replace(".", ",");
const parsePct = (v) => Number(String(v ?? "").replace(",", ".")) || 0;
const yearRate = (m) => (Math.pow(1 + m / 100, 12) - 1) * 100;

// ---------- Calculadora de prestações ----------
const loanState = { price: "", down: "", rate: "1,79", n: 48 };
function loanCalcHTML() {
  return `<section class="card" style="margin-top:16px"><div class="section-head"><div><h2>Calculadora de prestações</h2><div class="section-sub">Para financiamento (ex.: carro). Juros compostos, parcelas iguais (Tabela Price, a mais usada pelos bancos).</div></div></div>
<div class="form-grid loan-grid">
<label>Preço do bem (R$)<input id="loan-price" inputmode="numeric" placeholder="0,00" value="${esc(loanState.price)}"></label>
<label>Entrada (R$)<input id="loan-down" inputmode="numeric" placeholder="0,00" value="${esc(loanState.down)}"></label>
<label>Juros ao mês (%)<input id="loan-rate" inputmode="decimal" value="${esc(loanState.rate)}"></label>
<label>Parcelas<input id="loan-n" type="number" min="1" max="120" value="${loanState.n}"></label>
</div><div id="loan-result" style="margin-top:14px"></div></section>`;
}
function avgFreeNext(n = 6) {
  const start = monthKey(today());
  const arr = Array.from({ length: n }, (_, i) => monthCash(shiftMonth(start, i + 1)).free);
  return Math.round(arr.reduce((a, b) => a + b, 0) / n);
}
function renderLoan() {
  const box = document.querySelector("#loan-result");
  if (!box) return;
  const price = cents(loanState.price), down = cents(loanState.down), rate = parsePct(loanState.rate),
    n = Math.max(1, Math.min(120, Number(loanState.n) || 1)), fin = Math.max(0, price - down);
  if (price <= 0) { box.innerHTML = '<div class="empty">Digite o preço para simular.</div>'; return; }
  const pmt = pricePMT(fin, rate, n), total = pmt * n, juros = total - fin,
    free = avgFreeNext(6),
    share = free > 0 ? (pmt / free) * 100 : 999,
    verdict = free <= 0 ? "no" : share <= 50 ? "ok" : share <= 80 ? "warn" : "no",
    terms = [12, 24, 36, 48, 60, 72].filter((x) => x !== n).concat(n).sort((a, b) => a - b);
  box.innerHTML = `<div class="grid kpis loan-kpis">
<div class="card kpi"><div class="kpi-label">Valor financiado</div><div class="kpi-value">${money(fin)}</div><div class="kpi-foot">${price ? pctTxt((down / price) * 100, 0) : 0}% de entrada</div></div>
<div class="card kpi"><div class="kpi-label">Parcela</div><div class="kpi-value">${money(pmt)}</div><div class="kpi-foot">${n}x • ${pctTxt(rate)}% a.m. ≈ ${pctTxt(yearRate(rate), 1)}% a.a.</div></div>
<div class="card kpi red"><div class="kpi-label">Total de juros</div><div class="kpi-value negative">${money(juros)}</div><div class="kpi-foot">${fin ? pctTxt((juros / fin) * 100, 0) : 0}% a mais que o financiado</div></div>
<div class="card kpi"><div class="kpi-label">Custo total do bem</div><div class="kpi-value">${money(total + down)}</div><div class="kpi-foot">entrada + parcelas</div></div></div>
<div class="sim-verdict ${verdict}" style="margin:10px 0"><strong>${verdict === "ok" ? "Cabe no papel" : verdict === "warn" ? "Cabe, mas aperta" : "Não cabe hoje"}</strong><div>Sua sobra média prevista nos próximos 6 meses é ${money(free)}/mês (receitas − contas, faturas e FIES já lançados). A parcela come ${free > 0 ? pctTxt(share, 0) + "%" : "mais do que tudo"} disso${free > 0 ? ", e ainda faltam os gastos do dia a dia, seguro, IPVA, combustível e manutenção" : ""}.</div></div>
<div class="table-wrap"><table><thead><tr><th>Prazo</th><th>Parcela</th><th>Total pago</th><th>Juros</th><th>% da sobra</th></tr></thead><tbody>${terms
    .map((t) => {
      const p = pricePMT(fin, rate, t);
      return `<tr${t === n ? ' class="row-checked"' : ""}><td>${t}x</td><td class="money">${money(p)}</td><td class="money">${money(p * t + down)}</td><td class="money negative">${money(p * t - fin)}</td><td>${free > 0 ? pctTxt((p / free) * 100, 0) + "%" : "—"}</td></tr>`;
    })
    .join("")}</tbody></table></div>
<div style="margin-top:12px"><button class="btn btn-primary" id="loan-to-future">Levar para o Simulador de futuro</button> <span class="row-meta">Lá você soma seguro, IPVA e combustível e vê o efeito mês a mês.</span></div>
<p class="form-note">A taxa do banco costuma vir no contrato como "taxa de juros" e o custo real como "CET", que é maior porque inclui IOF, tarifas e seguro. Para comparar propostas, use o CET ao mês aqui.</p>`;
  const go = document.querySelector("#loan-to-future");
  if (go) go.onclick = () => {
    Object.assign(futState.car, { on: true, price: loanState.price, down: loanState.down, rate: loanState.rate, n: loanState.n });
    setView("future");
    window.scrollTo({ top: 0 });
  };
}
function bindLoan() {
  const p = document.querySelector("#loan-price");
  if (!p) return;
  const d = document.querySelector("#loan-down"), r = document.querySelector("#loan-rate"), n = document.querySelector("#loan-n");
  p.oninput = () => { p.value = maskBRL(p.value); loanState.price = p.value; renderLoan(); };
  d.oninput = () => { d.value = maskBRL(d.value); loanState.down = d.value; renderLoan(); };
  r.oninput = () => { loanState.rate = r.value; renderLoan(); };
  n.oninput = () => { loanState.n = n.value; renderLoan(); };
  renderLoan();
}

// ---------- Simulador de futuro ----------
const futState = {
  months: 12,
  edits: {}, // id -> centavos (valor simulado)
  off: {}, // id -> true (tirado da simulação)
  extras: [], // {id, name, type, amountCents, from}
  variable: null,
  newCard: null,
  car: { on: false, price: "", down: "", rate: "1,79", n: 48, start: null, insurance: "", ipva: "", fuel: "", upkeep: "" },
};
function futBase() {
  const cur = monthKey(today());
  const bases = transactions.filter((t) => t.recurring && !t.recurrenceId && (t.type === "income" || t.type === "expense") && !isCardPayment(t));
  const live = bases.filter((t) => !t.recurrenceEnd || t.recurrenceEnd >= dayInMonth(shiftMonth(cur, 1), 1));
  // valor mais recente da série (o mês atual ou o próximo, se você ajustou)
  const latest = (b) => {
    const inst = transactions.filter((x) => x.recurrenceId === b.id && (x.competence || "") <= shiftMonth(cur, 1)).sort((a, c) => (c.competence || "").localeCompare(a.competence || ""))[0];
    return inst ? inst.amountCents : b.amountCents;
  };
  const items = live.map((t) => ({ id: t.id, name: t.description, type: t.type, amountCents: latest(t), card: t.paymentMethod === "card", end: t.recurrenceEnd ? monthKey(t.recurrenceEnd) : null, every: Math.max(1, Number(t.recurEvery) || 1), start: monthKey(t.dueDate && t.paymentMethod !== "card" ? t.dueDate : t.entryDate || t.dueDate) }));
  // média de gastos variáveis (não fixos, sem parcelas antigas e sem FIES) dos últimos 3 meses
  const fiesCat = categories.find((c) => c.type === "expense" && c.name.toLocaleLowerCase("pt-BR") === "fies")?.id;
  // Dia a dia = gastos NÃO fixos pagos por conta (débito/pix/dinheiro), sem FIES.
  const varOf = (k) => monthTransactions(k).filter((t) => t.type === "expense" && t.paymentMethod !== "card" && !isFixed(t) && t.categoryId !== fiesCat && !t.fiesId).reduce((s, t) => s + t.amountCents, 0);
  // Compras novas no cartão = compras não fixas da fatura do mês (à vista + 1ª parcela).
  const cardNewOf = (k) => transactions.filter((t) => isCardItem(t) && !isForecast(t) && !t.recurring && !t.recurrenceId && t.invoiceKey === k && (t.installmentNumber || 1) === 1).reduce((s, t) => s + t.amountCents, 0);
  const avgOf = (fn) => {
    const hist = [0, 1, 2].map((i) => fn(shiftMonth(cur, -i))).filter((v) => v > 0);
    return { v: hist.length ? Math.round(hist.reduce((a, b) => a + b, 0) / hist.length) : 0, n: hist.length };
  };
  const dv = avgOf(varOf), cn = avgOf(cardNewOf);
  return { items, avgVar: dv.v, histMonths: dv.n, avgCardNew: cn.v, cardMonths: cn.n };
}
// Cartão já lançado: tudo o que já está nas faturas que vencem no mês (compras e parcelas),
// menos o que você já abateu. Assinaturas/fixas no cartão ficam em "Fixas" para não contar duas vezes.
function futInstallments(k, noNew) {
  let sum = 0;
  for (const c of cards) {
    const inv = buildInvoice(c, k),
      items = inv.items.filter((t) => !t.recurring && !t.recurrenceId).reduce((s, t) => s + t.amountCents, 0),
      fixedPart = inv.total - items;
    const launched = Math.max(0, items - Math.max(0, inv.paid - fixedPart)),
      // Fatura que ainda recebe compras: conta no mínimo o teto (menos as assinaturas, que já estão em Fixas).
      floor = cardBudget(c, k) && today() < inv.closing ? Math.max(0, cardBudget(c, k) - fixedPart) : 0;
    sum += noNew ? launched : Math.max(launched, floor);
  }
  return sum;
}
// Lançamentos avulsos (não fixos, fora do cartão) já cadastrados para o mês, inclusive contas adiadas para ele.
function futOneOff(k) {
  const cur = monthKey(today());
  let inc = 0, exp = 0;
  for (const t of transactions) {
    if (isFixed(t) || t.paymentMethod === "card" || t.status === "paid" || t.fiesId || isCardPayment(t)) continue;
    const m = t.status === "unpaid" ? (t.postponedTo || shiftMonth(monthKey(t.dueDate), 1)) : monthKey(t.dueDate || t.entryDate);
    if ((m < cur ? cur : m) !== k) continue;
    if (t.type === "income") inc += t.amountCents; else if (t.type === "expense") exp += t.amountCents;
  }
  return { inc, exp };
}
function futFies(k) {
  return fies.filter((x) => !fiesIsPaid(x) && (x.payMonth || !fiesIsLate(x)) && fiesMonth(x) === k).reduce((s, x) => s + fiesAmount(x) - fiesInstallmentPaidCents(x), 0);
}
function futCar(k, start) {
  const c = futState.car;
  if (!c.on) return { pay: 0, run: 0, down: 0 };
  const price = cents(c.price), down = cents(c.down), n = Math.max(1, Number(c.n) || 1),
    pmt = pricePMT(Math.max(0, price - down), parsePct(c.rate), n),
    idx = (Number(k.slice(0, 4)) - Number(start.slice(0, 4))) * 12 + Number(k.slice(5, 7)) - Number(start.slice(5, 7));
  if (idx < 0) return { pay: 0, run: 0, down: 0 };
  const run = cents(c.insurance) + cents(c.ipva) + cents(c.fuel) + cents(c.upkeep);
  return { pay: idx < n ? pmt : 0, run, down: idx === 0 ? down : 0, pmt };
}
function futProject(simulated) {
  const cur = monthKey(today()), base = futBase(), start = shiftMonth(cur, 1),
    carStart = futState.car.start || start,
    variable = simulated && futState.variable !== null ? futState.variable : base.avgVar,
    newCard = simulated && futState.newCard !== null ? futState.newCard : 0;
  let bal = projectedBalanceUntil(dayInMonth(cur, 31)).total;
  const startBal = bal;
  const rows = [];
  for (let i = 0; i < futState.months; i++) {
    const k = shiftMonth(start, i);
    let inc = 0, fixed = 0;
    for (const it of base.items) {
      if (it.end && k > it.end) continue;
      if (it.every > 1 && (k < it.start || (monthsBetween(it.start, k) - 1) % it.every !== 0)) continue;
      // V2.6.8: a mudança (valor novo ou tirar) pode valer só a partir de um mês.
      const from = (futState.editFrom || {})[it.id], applies = simulated && (!from || k >= from);
      if (applies && futState.off[it.id]) continue;
      const v = applies && futState.edits[it.id] !== undefined ? futState.edits[it.id] : it.amountCents;
      if (it.type === "income") inc += v; else fixed += v;
    }
    const one = futOneOff(k);
    inc += one.inc;
    fixed += one.exp;
    if (simulated) for (const x of futState.extras) {
      if (x.from && k < x.from) continue;
      if (x.once && k !== (x.from || start)) continue;
      if (x.until && k > x.until) continue;
      if (x.type === "income") inc += x.amountCents; else fixed += x.amountCents;
    }
    const inst = futInstallments(k), fiesV = futFies(k),
      car = simulated ? futCar(k, carStart) : { pay: 0, run: 0, down: 0 },
      carTotal = car.pay + car.run + car.down,
      out = fixed + inst + newCard + fiesV + variable + carTotal,
      free = inc - out;
    bal += free;
    const instLaunched = futInstallments(k, true), freeNoCard = free + inst + newCard - instLaunched;
    rows.push({ k, inc, fixed, inst, newCard, instLaunched, freeNoCard, fies: fiesV, variable, car: carTotal, carDown: car.down, out, free, bal });
  }
  return { rows, startBal, base };
}
function futureHTML() {
  futLoad();
  const cur = monthKey(today()), sim = futProject(true), now = futProject(false), base = sim.base,
    c = futState.car,
    avg = (r) => Math.round(r.reduce((s, x) => s + x.free, 0) / r.length),
    minBal = (r) => r.reduce((m, x) => (x.bal < m.bal ? x : m), r[0]),
    firstNeg = (r) => r.find((x) => x.bal < 0),
    simAvg = avg(sim.rows), nowAvg = avg(now.rows), mb = minBal(sim.rows), fn = firstNeg(sim.rows),
    carPmt = c.on ? pricePMT(Math.max(0, cents(c.price) - cents(c.down)), parsePct(c.rate), Math.max(1, Number(c.n) || 1)) : 0,
    monthOpts = Array.from({ length: 24 }, (_, i) => shiftMonth(cur, i + 1)),
    line = (it) => {
      const off = !!futState.off[it.id], val = futState.edits[it.id], from = (futState.editFrom || {})[it.id] || "",
        touched = off || (val !== undefined && val !== it.amountCents),
        fromSel = `<select class="fut-from" data-fut-from="${it.id}" aria-label="A partir de"><option value="">desde já</option>${Array.from({ length: futState.months }, (_, i) => shiftMonth(monthKey(today()), i + 2)).map((m) => `<option value="${m}" ${from === m ? "selected" : ""}>a partir de ${invoiceLabel(m)}</option>`).join("")}</select>`;
      return `<div class="fut-line has-from${off ? " off" : ""}"><div class="fut-name"><strong>${esc(it.name)}</strong><span class="row-meta">${it.card ? "Cartão • " : ""}${it.every > 1 ? RECUR_NAMES[it.every] + " • " : ""}hoje ${money(it.amountCents)}${it.end ? " • até " + invoiceLabel(it.end) : ""}</span></div><input class="fut-val" data-fut-edit="${it.id}" inputmode="numeric" value="${maskBRL(String(val !== undefined ? val : it.amountCents))}" ${off ? "disabled" : ""} aria-label="Valor simulado de ${esc(it.name)}"><button class="small-btn" data-fut-off="${it.id}">${off ? "Voltar" : "Tirar"}</button>${touched ? fromSel : ""}</div>`;
    },
    incs = base.items.filter((i) => i.type === "income"),
    exps = base.items.filter((i) => i.type === "expense").sort((a, b) => b.amountCents - a.amountCents),
    extraLine = (x) => `<div class="fut-line extra"><div class="fut-name"><strong>${esc(x.name)}</strong><span class="row-meta">${x.type === "income" ? "Receita" : "Despesa"} ${x.once ? "única" : "mensal"}${x.from ? " • a partir de " + invoiceLabel(x.from) : ""}${!x.once && x.until ? " até " + invoiceLabel(x.until) + ` (${monthsBetween(x.from, x.until)}x)` : !x.once ? " • sem fim" : ""}</span></div><span class="money">${money(x.amountCents)}</span><button class="small-btn" data-fut-xedit="${x.id}">Editar</button><button class="small-btn btn-danger" data-fut-del="${x.id}">Remover</button></div>`,
    changed = Object.keys(futState.edits).length + Object.keys(futState.off).length + futState.extras.length + (c.on ? 1 : 0) + (futState.variable !== null ? 1 : 0) + (futState.newCard ? 1 : 0);
  return futSimsHTML() + `<div class="toolbar"><div class="section-sub">Mude valores, tire ou acrescente contas e veja o que sobra nos próximos ${futState.months} meses. <strong>Nada aqui altera seus lançamentos.</strong> Parte das suas receitas e contas fixas, das parcelas que você já tem no cartão e do FIES programado.</div><div class="actions"><label class="period-filter">Horizonte<select id="fut-months">${[6, 12, 24, 36].map((m) => `<option value="${m}" ${futState.months === m ? "selected" : ""}>${m} meses</option>`).join("")}</select></label><button class="btn btn-primary" id="fut-copy">Copiar simulação</button><button class="btn btn-quiet" id="fut-reset" ${changed ? "" : "disabled"}>Desfazer simulação</button></div></div>
<div class="grid kpis">
<div class="card kpi"><div class="kpi-label">Sobra média por mês: hoje</div><div class="kpi-value ${nowAvg < 0 ? "negative" : ""}">${money(nowAvg)}</div><div class="kpi-foot">sem nenhuma mudança</div></div>
<div class="card kpi ${simAvg >= nowAvg ? "green" : "red"}"><div class="kpi-label">Sobra média: simulada</div><div class="kpi-value ${simAvg < 0 ? "negative" : "positive"}">${money(simAvg)}</div><div class="kpi-foot">${simAvg === nowAvg ? "igual a hoje" : (simAvg > nowAvg ? "+" : "−") + money(Math.abs(simAvg - nowAvg)) + " por mês"}</div><div class="kpi-accent"></div></div>
<div class="card kpi ${mb.bal < 0 ? "red" : ""}"><div class="kpi-label">Menor saldo no período</div><div class="kpi-value ${mb.bal < 0 ? "negative" : ""}">${money(mb.bal)}</div><div class="kpi-foot">em ${invoiceLabel(mb.k)} • partindo de ${money(sim.startBal)} previsto no fim de ${monthName(cur)}</div><div class="kpi-accent"></div></div>
<div class="card kpi ${fn ? "red" : "green"}"><div class="kpi-label">Saldo no fim do período</div><div class="kpi-value ${sim.rows.at(-1).bal < 0 ? "negative" : ""}">${money(sim.rows.at(-1).bal)}</div><div class="kpi-foot">${fn ? "fica negativo em " + invoiceLabel(fn.k) : "não fica negativo"}</div><div class="kpi-accent"></div></div></div>
<div class="grid two-col fut-cols">
<section class="card"><h2>Receitas fixas</h2><div class="section-sub">Mude o valor para simular (ex.: ajuda de custo maior).</div><div class="fut-list">${incs.map(line).join("") || '<div class="empty">Nenhuma receita fixa cadastrada. Marque o salário como "Receita fixa" nos Lançamentos.</div>'}</div>
<h2 style="margin-top:18px">Contas fixas</h2><div class="section-sub">Aluguel, contas, assinaturas. "Tirar" remove só da simulação.</div><div class="fut-list">${exps.map(line).join("") || '<div class="empty">Nenhuma conta fixa cadastrada.</div>'}</div>
<h2 style="margin-top:18px">Cartão além do teto (hipotético)</h2><div class="section-sub">A coluna do cartão já conta, em cada fatura ainda aberta, no mínimo o teto do cartão daquele mês (padrão ${money(cards.reduce((s, c) => s + (c.budgetCents || 0), 0))} somando todos; dá para mudar por mês em Fatura › Teto por mês). Use este campo só se acha que vai passar do teto. Sua média recente de compras novas: <strong>${money(base.avgCardNew)}</strong>.</div><div class="fut-line"><div class="fut-name"><strong>Além do teto, por mês</strong><span class="row-meta">entra a partir de ${invoiceLabel(shiftMonth(cur, 1))}</span></div><input class="fut-val" id="fut-newcard" inputmode="numeric" value="${maskBRL(String(futState.newCard || 0))}"><button class="small-btn" id="fut-newcard-avg">Usar média</button></div>
<h2 style="margin-top:18px">Gastos do dia a dia (fora do cartão)</h2><div class="section-sub">Débito, pix e dinheiro que não são contas fixas: mercado, farmácia, uber… Média ${base.histMonths ? `de ${base.histMonths} mês(es)` : "(sem dados ainda)"}. Você pode mudar.</div><div class="fut-line"><div class="fut-name"><strong>Média mensal</strong><span class="row-meta">calculada: ${money(base.avgVar)}</span></div><input class="fut-val" id="fut-var" inputmode="numeric" value="${maskBRL(String(futState.variable !== null ? futState.variable : base.avgVar))}"><span></span></div>
<h2 style="margin-top:18px">Acrescentar</h2><div class="section-sub">Ex.: aluguel novo, academia, renda extra, uma viagem. Para um empréstimo: some o valor recebido como <strong>Receita única</strong> e a parcela como <strong>Despesa todo mês</strong>, de/até o mês da última parcela.</div><div class="fut-list">${futState.extras.map(extraLine).join("")}</div>
<div class="fut-add"><input id="fut-x-name" placeholder="Descrição"><select id="fut-x-type"><option value="expense">Despesa</option><option value="income">Receita</option></select><select id="fut-x-once"><option value="">Todo mês</option><option value="1">Uma vez</option></select><label class="fut-lbl">De<select id="fut-x-from">${monthOpts.map((m) => `<option value="${m}">${invoiceLabel(m)}</option>`).join("")}</select></label><label class="fut-lbl">Até<select id="fut-x-until"><option value="">Sem fim</option>${Array.from({ length: 120 }, (_, i) => shiftMonth(cur, i + 1)).map((m) => `<option value="${m}">${invoiceLabel(m)}</option>`).join("")}</select></label><input id="fut-x-val" inputmode="numeric" placeholder="0,00"><button class="btn btn-primary" id="fut-x-add">Adicionar</button></div></section>
<section class="card"><div class="section-head"><div><h2>Comprar um carro</h2><div class="section-sub">Financiamento + custo de ter o carro. Os valores por mês são estimativas suas.</div></div><label class="check-label"><input type="checkbox" id="fut-car-on" ${c.on ? "checked" : ""}> <span>Incluir</span></label></div>
<div class="form-grid${c.on ? "" : " fut-dim"}">
<label>Preço (R$)<input data-car="price" inputmode="numeric" value="${esc(c.price)}" placeholder="0,00"></label>
<label>Entrada (R$)<input data-car="down" inputmode="numeric" value="${esc(c.down)}" placeholder="0,00"></label>
<label>Juros ao mês (%)<input data-car="rate" inputmode="decimal" value="${esc(c.rate)}"></label>
<label>Parcelas<input data-car="n" type="number" min="1" max="120" value="${esc(String(c.n))}"></label>
<label>Mês da compra<select data-car="start">${monthOpts.map((m) => `<option value="${m}" ${(c.start || monthOpts[0]) === m ? "selected" : ""}>${invoiceLabel(m)}</option>`).join("")}</select></label>
<label>Seguro por mês (R$)<input data-car="insurance" inputmode="numeric" value="${esc(c.insurance)}" placeholder="0,00"></label>
<label>IPVA + licenciamento por mês (R$)<input data-car="ipva" inputmode="numeric" value="${esc(c.ipva)}" placeholder="anual ÷ 12"></label>
<label>Combustível por mês (R$)<input data-car="fuel" inputmode="numeric" value="${esc(c.fuel)}" placeholder="0,00"></label>
<label>Manutenção por mês (R$)<input data-car="upkeep" inputmode="numeric" value="${esc(c.upkeep)}" placeholder="0,00"></label>
</div>${c.on && cents(c.price) ? `<div class="notice" style="margin-top:12px">Parcela ${money(carPmt)} × ${c.n} • custo mensal total com o carro: <strong>${money(carPmt + cents(c.insurance) + cents(c.ipva) + cents(c.fuel) + cents(c.upkeep))}</strong>${cents(c.down) ? ` • entrada de ${money(cents(c.down))} sai do saldo no mês da compra` : ""}.</div>` : ""}
<p class="form-note">Regra de bolso usada por planejadores: o custo total do carro (parcela + seguro + combustível + manutenção) não deveria passar de uns 15% a 20% da renda líquida. É uma referência, não uma lei.</p></section></div>
<section class="card" style="margin-top:16px"><div class="section-head"><div><h2>Mês a mês (simulado)</h2><div class="section-sub">Como ler cada linha:</div></div></div><div class="fut-legend">
<div><strong>Receitas</strong> suas receitas fixas (salário, ajuda de custo) + o que você acrescentou.</div>
<div><strong>Fixas</strong> contas que repetem (aluguel, prestação, luz, internet, seguros, assinaturas, também as do cartão) + contas avulsas já lançadas para aquele mês (inclusive as adiadas) + o que você acrescentou.</div>
<div><strong>Cartão</strong> o que já está nas faturas que vencem no mês (compras e parcelas). Se a fatura ainda recebe compras e o lançado é menor que o teto, conta o teto.</div>
<div><strong>Além do teto</strong> o valor hipotético que você digitar acima do teto.</div>
<div><strong>FIES</strong> parcela do mês + as atrasadas que você programou para aquele mês.</div>
<div><strong>Dia a dia</strong> gastos não fixos fora do cartão (débito, pix, dinheiro).</div>
<div><strong>Sobra</strong> receitas − tudo isso, contando o teto do cartão. Negativo = o mês não fecha.</div>
<div><strong>Sobra sem cartão novo</strong> a mesma conta se você não passar mais nada no cartão (só o que já está lançado). É o melhor caso.</div>
<div><strong>Sem mudanças</strong> a sobra que daria se você não mexesse em nada no simulador, para comparar.</div>
<div><strong>Saldo acumulado</strong> quanto teria nas contas no fim do mês: o saldo previsto para o fim de ${monthName(cur)} (${money(sim.startBal)}) somado às sobras mês a mês. Se fica negativo, é cheque especial ou dívida.</div></div><div class="table-wrap"><table><thead><tr><th>Mês</th><th>Receitas</th><th>Fixas</th><th>Cartão (mín. teto)</th><th>Além do teto</th><th>FIES</th><th>Dia a dia</th><th>Carro</th><th>Sobra</th><th>Sobra sem cartão novo</th><th>Sem mudanças</th><th>Saldo acumulado</th></tr></thead><tbody>${sim.rows
    .map((r, i) => `<tr><td><strong>${invoiceLabel(r.k)}</strong></td><td class="money positive">${money(r.inc)}</td><td class="money">${money(r.fixed)}</td><td class="money">${money(r.inst)}</td><td class="money">${r.newCard ? money(r.newCard) : "—"}</td><td class="money">${money(r.fies)}</td><td class="money">${money(r.variable)}</td><td class="money">${r.car ? money(r.car) + (r.carDown ? '<div class="row-meta">com entrada</div>' : "") : "—"}</td><td class="money ${r.free < 0 ? "negative" : "positive"}"><strong>${money(r.free)}</strong></td><td class="money ${r.freeNoCard < 0 ? "negative" : "positive"}">${money(r.freeNoCard)}</td><td class="money muted">${money(now.rows[i].free)}</td><td class="money ${r.bal < 0 ? "negative" : ""}"><strong>${money(r.bal)}</strong></td></tr>`)
    .join("")}</tbody></table></div></section>`;
}
// V2.6.7: simulação fica salva (settings "fut_current") e dá para guardar várias com nome ("fut_sims").
let futLoaded = false, futEditing = null, futSaveTimer = null;
function futLoad() {
  if (futLoaded || !MEM.settings) return;
  futLoaded = true;
  const cur = MEM.settings.get("fut_current");
  if (cur && cur.state) futApply(cur.state);
}
function futApply(st) {
  const fresh = JSON.parse(JSON.stringify(st));
  Object.assign(futState, fresh, { car: { ...futState.car, ...(fresh.car || {}) } });
}
function futPersist() {
  clearTimeout(futSaveTimer);
  futSaveTimer = setTimeout(() => put("settings", { id: "fut_current", state: JSON.parse(JSON.stringify(futState)) }).catch(() => {}), 600);
}
const futSims = () => (MEM.settings && MEM.settings.get("fut_sims")?.list) || [];
function futSimsHTML() {
  const list = futSims();
  return `<section class="card fut-sims" style="margin-bottom:16px"><div class="section-head"><div><h2>Simulações salvas</h2><div class="section-sub">A simulação atual fica guardada sozinha. Salve com um nome para comparar cenários depois.</div></div></div><div class="fut-sims-row"><input id="fut-save-name" placeholder="Nome (ex.: Emprego novo + carro)" maxlength="60"><button class="btn btn-primary" id="fut-save">Salvar simulação</button>${list.length ? `<select id="fut-load">${list.map((s) => `<option value="${s.id}">${esc(s.name)} • ${fmtDate(s.at.slice(0, 10))}</option>`).join("")}</select><button class="btn btn-quiet" id="fut-open">Abrir</button><button class="small-btn btn-danger" id="fut-delsim">Apagar</button>` : ""}</div></section>`;
}
function bindFuture() {
  if (currentView !== "future") return;
  const keep = (fn) => { const y = window.scrollY; fn(); futPersist(); render(); window.scrollTo(0, y); };
  const sv = document.querySelector("#fut-save");
  if (sv) sv.onclick = async () => {
    const name = document.querySelector("#fut-save-name").value.trim();
    if (!name) { toast("Dê um nome para a simulação."); return; }
    const list = futSims().filter((s) => s.name !== name);
    list.unshift({ id: uuid(), name, at: new Date().toISOString(), state: JSON.parse(JSON.stringify(futState)) });
    await put("settings", { id: "fut_sims", list: list.slice(0, 20) });
    toast("Simulação salva.");
    keep(() => {});
  };
  const op = document.querySelector("#fut-open");
  if (op) op.onclick = () => { const s = futSims().find((x) => x.id === document.querySelector("#fut-load").value); if (s) { keep(() => futApply(s.state)); toast(`Aberta: ${s.name}`); } };
  const ds = document.querySelector("#fut-delsim");
  if (ds) ds.onclick = async () => {
    const id = document.querySelector("#fut-load").value, s = futSims().find((x) => x.id === id);
    if (!s || !confirm(`Apagar a simulação "${s.name}"?`)) return;
    await put("settings", { id: "fut_sims", list: futSims().filter((x) => x.id !== id) });
    keep(() => {});
  };
  document.querySelectorAll("[data-fut-xedit]").forEach((b) => (b.onclick = () => { futEditing = b.dataset.futXedit; render(); document.querySelector("#fut-x-name")?.scrollIntoView({ block: "center" }); }));
  if (futEditing) {
    const x = futState.extras.find((e) => e.id === futEditing);
    if (!x) futEditing = null;
    else {
      const q = (s) => document.querySelector(s);
      q("#fut-x-name").value = x.name; q("#fut-x-type").value = x.type; q("#fut-x-once").value = x.once ? "1" : "";
      if (x.from) q("#fut-x-from").value = x.from;
      q("#fut-x-until").value = x.until || ""; q("#fut-x-val").value = maskBRL(String(x.amountCents));
      q("#fut-x-add").textContent = "Salvar alteração";
      const cancel = document.createElement("button");
      cancel.className = "btn btn-quiet"; cancel.id = "fut-x-cancel"; cancel.textContent = "Cancelar";
      cancel.onclick = () => { futEditing = null; render(); };
      q("#fut-x-add").after(cancel);
    }
  }
  document.querySelectorAll("[data-fut-edit]").forEach((el) => {
    el.oninput = () => (el.value = maskBRL(el.value));
    el.onchange = () => keep(() => (futState.edits[el.dataset.futEdit] = cents(el.value)));
  });
  document.querySelectorAll("[data-fut-from]").forEach((el) => (el.onchange = () => keep(() => { futState.editFrom = { ...(futState.editFrom || {}) }; if (el.value) futState.editFrom[el.dataset.futFrom] = el.value; else delete futState.editFrom[el.dataset.futFrom]; })));
  document.querySelectorAll("[data-fut-off]").forEach((b) => (b.onclick = () => keep(() => { const id = b.dataset.futOff; if (futState.off[id]) delete futState.off[id]; else futState.off[id] = true; })));
  document.querySelectorAll("[data-fut-del]").forEach((b) => (b.onclick = () => keep(() => (futState.extras = futState.extras.filter((x) => x.id !== b.dataset.futDel)))));
  const nc = document.querySelector("#fut-newcard");
  if (nc) { nc.oninput = () => (nc.value = maskBRL(nc.value)); nc.onchange = () => keep(() => (futState.newCard = cents(nc.value))); }
  const nca = document.querySelector("#fut-newcard-avg");
  if (nca) nca.onclick = () => keep(() => (futState.newCard = futBase().avgCardNew));
  const v = document.querySelector("#fut-var");
  if (v) { v.oninput = () => (v.value = maskBRL(v.value)); v.onchange = () => keep(() => (futState.variable = cents(v.value))); }
  const xv = document.querySelector("#fut-x-val");
  if (xv) xv.oninput = () => (xv.value = maskBRL(xv.value));
  const add = document.querySelector("#fut-x-add");
  if (add) add.onclick = () => {
    const name = document.querySelector("#fut-x-name").value.trim(), val = cents(xv.value);
    if (!name || val <= 0) { alert("Preencha a descrição e o valor."); return; }
    const from = document.querySelector("#fut-x-from").value, until = document.querySelector("#fut-x-until").value || null, once = !!document.querySelector("#fut-x-once").value;
    if (until && until < from) { alert('O mês "Até" precisa ser igual ou depois do "De".'); return; }
    const item = { id: futEditing || uuid(), name, type: document.querySelector("#fut-x-type").value, once, from, until: once ? null : until, amountCents: val };
    keep(() => {
      if (futEditing) futState.extras = futState.extras.map((x) => (x.id === futEditing ? item : x));
      else futState.extras.push(item);
      futEditing = null;
    });
  };
  const on = document.querySelector("#fut-car-on");
  if (on) on.onchange = () => keep(() => (futState.car.on = on.checked));
  document.querySelectorAll("[data-car]").forEach((el) => {
    const f = el.dataset.car, money_ = ["price", "down", "insurance", "ipva", "fuel", "upkeep"].includes(f);
    if (money_) el.oninput = () => (el.value = maskBRL(el.value));
    el.onchange = () => keep(() => { futState.car[f] = el.value; futState.car.on = true; });
  });
  const m = document.querySelector("#fut-months");
  if (m) m.onchange = () => keep(() => (futState.months = Number(m.value)));
  const cp = document.querySelector("#fut-copy");
  if (cp) cp.onclick = async () => {
    const txt = futSummary();
    try { await navigator.clipboard.writeText(txt); toast("Simulação copiada. Cole na conversa."); }
    catch (e) { const ta = document.createElement("textarea"); ta.value = txt; ta.style.cssText = "width:100%;height:240px;font:12px monospace;margin-top:10px"; cp.closest(".toolbar").after(ta); ta.select(); toast("Não deu para copiar sozinho: selecione o texto e copie."); }
  };
  const r = document.querySelector("#fut-reset");
  if (r) r.onclick = () => keep(() => { futState.edits = {}; futState.off = {}; futState.editFrom = {}; futState.extras = []; futState.variable = null; futState.newCard = null; futState.car.on = false; });
}

// V2.6.6: texto da simulação para colar na conversa (sem senhas nem lançamentos individuais além das contas fixas).
function futSummary() {
  const m = (c) => money(c).replace(/ /g, " "),
    cur = monthKey(today()), sim = futProject(true), now = futProject(false), base = sim.base, L = [];
  L.push(`# Simulador de futuro PFS • gerado em ${fmtDate(today())} • ${futState.months} meses`);
  L.push(`- Saldo previsto no fim de ${monthName(cur)}: ${m(sim.startBal)}`);
  L.push("", "## Receitas fixas");
  for (const it of base.items.filter((i) => i.type === "income")) {
    const ed = futState.edits[it.id], off = futState.off[it.id];
    L.push(`- ${it.name}: ${m(it.amountCents)}${off ? " • TIRADA na simulação" : ed !== undefined && ed !== it.amountCents ? ` • simulado ${m(ed)}` : ""}${(off || (ed !== undefined && ed !== it.amountCents)) && (futState.editFrom || {})[it.id] ? " a partir de " + invoiceLabel(futState.editFrom[it.id]) : ""}${it.end ? " • até " + invoiceLabel(it.end) : ""}`);
  }
  L.push("", "## Contas fixas");
  for (const it of base.items.filter((i) => i.type === "expense").sort((a, b) => b.amountCents - a.amountCents)) {
    const ed = futState.edits[it.id], off = futState.off[it.id];
    L.push(`- ${it.name}: ${m(it.amountCents)}${it.every > 1 ? " • " + RECUR_NAMES[it.every] : ""}${it.card ? " • cartão" : ""}${off ? " • TIRADA na simulação" : ed !== undefined && ed !== it.amountCents ? ` • simulado ${m(ed)}` : ""}${(off || (ed !== undefined && ed !== it.amountCents)) && (futState.editFrom || {})[it.id] ? " a partir de " + invoiceLabel(futState.editFrom[it.id]) : ""}${it.end ? " • até " + invoiceLabel(it.end) : ""}`);
  }
  L.push("", "## Premissas");
  L.push(`- Dia a dia fora do cartão: ${m(futState.variable !== null ? futState.variable : base.avgVar)}/mês${futState.variable !== null ? " (digitado)" : " (média calculada)"}`);
  L.push(`- Cartão: conta no mínimo o teto de cada mês nas faturas abertas • além do teto: ${m(futState.newCard || 0)}/mês`);
  for (const c of cards) L.push(`  - ${c.name}: teto padrão ${c.budgetCents ? m(c.budgetCents) : "sem teto"}${c.budgetByMonth && Object.keys(c.budgetByMonth).length ? " • por mês: " + Object.entries(c.budgetByMonth).sort().map(([k, v]) => `${invoiceLabel(k)} ${m(v)}`).join(", ") : ""}`);
  if (futState.extras.length) {
    L.push("", "## Acrescentados na simulação");
    for (const x of futState.extras) L.push(`- ${x.name}: ${x.type === "income" ? "receita" : "despesa"} ${m(x.amountCents)} ${x.once ? "uma vez" : "por mês"}${x.from ? " a partir de " + invoiceLabel(x.from) : ""}${!x.once && x.until ? " até " + invoiceLabel(x.until) : ""}`);
  }
  if (futState.car.on) {
    const c = futState.car;
    L.push("", "## Carro (simulado)");
    L.push(`- Preço ${m(cents(c.price))} • entrada ${m(cents(c.down))} • juros ${c.rate}% a.m. • ${c.n} parcelas • a partir de ${c.start ? invoiceLabel(c.start) : "—"}`);
    L.push(`- Custos por mês: seguro ${m(cents(c.insurance))} • IPVA ${m(cents(c.ipva))} • combustível ${m(cents(c.fuel))} • manutenção ${m(cents(c.upkeep))}`);
  }
  L.push("", "## Mês a mês");
  L.push("- Colunas: receitas | fixas | cartão (mín. teto) | além do teto | FIES | dia a dia | carro | SOBRA | sobra sem cartão novo | sem mudanças | saldo acumulado");
  sim.rows.forEach((r, i) => L.push(`- ${invoiceLabel(r.k)}: ${m(r.inc)} | ${m(r.fixed)} | ${m(r.inst)} | ${m(r.newCard)} | ${m(r.fies)} | ${m(r.variable)} | ${m(r.car)} | ${m(r.free)} | ${m(r.freeNoCard)} | ${m(now.rows[i].free)} | ${m(r.bal)}`));
  const neg = sim.rows.filter((r) => r.free < 0).map((r) => invoiceLabel(r.k)), low = sim.rows.reduce((a, r) => (r.bal < a.bal ? r : a), sim.rows[0]);
  L.push("", `- Meses negativos: ${neg.length ? neg.join(", ") : "nenhum"} • menor saldo acumulado: ${m(low.bal)} em ${invoiceLabel(low.k)}`);
  return L.join("\n");
}
