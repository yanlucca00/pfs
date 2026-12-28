const DB_NAME = "pfs_local_db",
  DB_VERSION = 1;
const STORES = [
  "transactions",
  "accounts",
  "cards",
  "categories",
  "goals",
  "fiesInstallments",
  "settings",
  "auditLogs",
];
const DEFAULT_CATEGORIES = [
  ["Moradia", "expense"],
  ["Alimentação", "expense"],
  ["Transporte", "expense"],
  ["Saúde", "expense"],
  ["Pessoal", "expense"],
  ["Assinaturas", "expense"],
  ["Financeiro", "expense"],
  ["Viagens", "expense"],
  ["Outros", "expense"],
  ["Salário", "income"],
  ["Renda extra", "income"],
  ["Reembolso recebido", "income"],
  ["Metas", "expense"],
  ["FIES", "expense"],
];
const DEFAULT_CARDS = [
  "Nubank",
  "Itaú Uniclass",
  "Itaú Platinum",
  "Credicard On",
];
let db,
  currentView = "dashboard",
  transactions = [],
  accounts = [],
  cards = [],
  categories = [],
  goals = [],
  fies = [],
  selectedSpendingCategoryId = null,
  selectedSpendingMonth = null,
  selectedDashboardMonth = null,
  selectedDashboardYear = null,
  selectedDashboardCard = "all",
  selectedDashboardAccount = "all",
  selectedInvoiceCard = null,
  selectedInvoiceKey = null;
const money = (cents) =>
  new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(
    (Number(cents) || 0) / 100,
  );
const cents = (value) => {
  if (typeof value === "number") return Math.round(value * 100);
  const s = String(value ?? "")
    .replace(/R\$\s?/g, "")
    .replace(/\./g, "")
    .replace(",", ".");
  return Math.round((Number(s) || 0) * 100);
};
function maskBRL(raw) {
  let d = String(raw ?? "").replace(/\D/g, "");
  if (!d) return "";
  d = d.padStart(3, "0");
  return (
    (d
      .slice(0, -2)
      .replace(/^0+(?=\d)/, "")
      .replace(/\B(?=(\d{3})+(?!\d))/g, ".") || "0") +
    "," +
    d.slice(-2)
  );
}
function bindMoneyMasks() {
  document.querySelectorAll("[data-money]").forEach((el) => {
    el.addEventListener("input", () => (el.value = maskBRL(el.value)));
    if (el.value) el.value = maskBRL(el.value);
  });
}
const uuid = () =>
  crypto.randomUUID
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 3) | 8).toString(16);
      });
const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const monthKey = (d) => (d || today()).slice(0, 7);
const monthName = (key) =>
  new Date(key + "-02T12:00:00").toLocaleDateString("pt-BR", {
    month: "long",
    year: "numeric",
  });
function addMonthsClamped(dateString, offset) {
  const [year, month, day] = dateString.split("-").map(Number),
    first = new Date(year, month - 1 + offset, 1, 12),
    last = new Date(first.getFullYear(), first.getMonth() + 1, 0, 12).getDate();
  return `${first.getFullYear()}-${String(first.getMonth() + 1).padStart(2, "0")}-${String(Math.min(day, last)).padStart(2, "0")}`;
}
/* ===== Fatura (V1.1.0) =====
   Cada fatura é identificada pelo mês de VENCIMENTO (AAAA-MM).
   Compra feita antes do dia de fechamento entra na fatura que fecha no mesmo mês;
   compra no dia do fechamento ou depois entra na fatura seguinte.
   Parcela N de uma compra cai N-1 faturas depois da primeira. */
const pad2 = (n) => String(n).padStart(2, "0");
function shiftMonth(key, offset) {
  const [y, m] = key.split("-").map(Number),
    d = new Date(y, m - 1 + offset, 1, 12);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
}
function dayInMonth(key, day) {
  const [y, m] = key.split("-").map(Number),
    last = new Date(y, m, 0).getDate();
  return `${key}-${pad2(Math.min(Math.max(1, Number(day) || 1), last))}`;
}
function daysBetween(a, b) {
  return Math.round(
    (new Date(b + "T12:00:00") - new Date(a + "T12:00:00")) / 86400000,
  );
}
const cardHasCycle = (card) => !!(card && card.closingDay > 0 && card.dueDay > 0);
function invoiceKeyForPurchase(card, date) {
  if (!cardHasCycle(card)) return date.slice(0, 7);
  const month = date.slice(0, 7),
    closing = dayInMonth(month, card.closingDay),
    closingMonth = date < closing ? month : shiftMonth(month, 1);
  return card.dueDay > card.closingDay ? closingMonth : shiftMonth(closingMonth, 1);
}
function invoiceDates(card, key) {
  if (!cardHasCycle(card))
    return { closing: dayInMonth(key, 31), due: dayInMonth(key, 31) };
  const closingMonth = card.dueDay > card.closingDay ? key : shiftMonth(key, -1);
  return {
    closing: dayInMonth(closingMonth, card.closingDay),
    due: dayInMonth(key, card.dueDay),
  };
}
function currentInvoiceKey(card) {
  return invoiceKeyForPurchase(card, today());
}
const isCardItem = (t) =>
  t.type === "expense" &&
  t.paymentMethod === "card" &&
  !!t.cardId &&
  !(t.installments > 1 && !t.generatedFromCard);
const isCardPayment = (t) => t.type === "card_payment";
/* V1.4.0: assinatura no cartão gerada pela conta fixa é só PREVISÃO.
   Não soma na fatura, no limite nem no teto até você clicar em "Lançar na fatura". */
const isSubscriptionCategory = (id) =>
  (categories.find((c) => c.id === id)?.name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .startsWith("assinatura");
const isForecast = (t) =>
  !!t.recurrenceId &&
  t.type === "expense" &&
  t.paymentMethod === "card" &&
  !t.postedToInvoice &&
  t.status !== "paid" &&
  isSubscriptionCategory(t.categoryId);
function txInvoiceKey(t) {
  const card = cards.find((c) => c.id === t.cardId),
    first = invoiceKeyForPurchase(card, t.entryDate || t.dueDate || today());
  return isCardItem(t) ? shiftMonth(first, (t.installmentNumber || 1) - 1) : first;
}
// Recalcula em memória a fatura, a competência e o vencimento das compras no cartão.
function applyInvoiceFields() {
  for (const t of transactions) {
    if (t.type !== "expense" || t.paymentMethod !== "card" || !t.cardId) continue;
    const card = cards.find((c) => c.id === t.cardId),
      key = txInvoiceKey(t);
    t.invoiceKey = key;
    t.competence = key;
    t.dueDate = invoiceDates(card, key).due;
  }
}
function buildInvoice(card, key, excludeId = null, limitOnly = false, keep = null) {
  const items = transactions
      .filter(
        (t) =>
          (!keep || keep(t)) &&
          isCardItem(t) &&
          !isForecast(t) &&
          t.cardId === card.id &&
          t.invoiceKey === key &&
          (!limitOnly || (t.entryDate || "") <= today()) &&
          (excludeId === null || (t.id !== excludeId && t.parentId !== excludeId)),
      )
      .sort((a, b) => (a.entryDate || "").localeCompare(b.entryDate || "")),
    payments = transactions
      .filter((t) => (!keep || keep(t)) && isCardPayment(t) && t.cardId === card.id && t.invoiceKey === key)
      .sort((a, b) => (a.entryDate || "").localeCompare(b.entryDate || "")),
    total = items.reduce((s, t) => s + t.amountCents, 0),
    paidByPayments = payments.reduce((s, t) => s + t.amountCents, 0),
    legacyPaid = items
      .filter((t) => t.status === "paid" && !t.settledByInvoice)
      .reduce((s, t) => s + t.amountCents, 0),
    settledFlag = payments.some((p) => p.settlesInvoice),
    paid = settledFlag ? Math.max(total, paidByPayments + legacyPaid) : paidByPayments + legacyPaid,
    outstanding = settledFlag ? 0 : Math.max(0, total - paid),
    { closing, due } = invoiceDates(card, key),
    now = today(),
    status =
      !items.length && !payments.length
        ? "empty"
        : outstanding <= 0
          ? "paid"
          : now < closing
            ? key === currentInvoiceKey(card)
              ? "open"
              : "future"
            : now > due
              ? "overdue"
              : "closed";
  const forecasts = transactions.filter(
    (t) => isCardItem(t) && isForecast(t) && t.cardId === card.id && t.invoiceKey === key,
  );
  return { card, key, items, forecasts, total, payments, paid, outstanding, closing, due, status };
}
function cardInvoiceKeys(cardId) {
  return [
    ...new Set(
      transactions
        .filter((t) => (isCardItem(t) || isCardPayment(t)) && t.cardId === cardId)
        .map((t) => t.invoiceKey)
        .filter(Boolean),
    ),
  ].sort();
}
function allInvoices() {
  return cards.flatMap((c) => cardInvoiceKeys(c.id).map((k) => buildInvoice(c, k)));
}
// Fatura quitada => compras ficam "pagas"; pagamento removido => voltam a pendentes.
async function syncInvoiceStatuses() {
  let changed = false;
  for (const inv of allInvoices()) {
    const settled = inv.total > 0 && inv.outstanding <= 0 && inv.payments.length > 0 && inv.status !== "open";
    for (const t of inv.items) {
      if (settled && t.status !== "paid") {
        Object.assign(t, { status: "paid", paidAt: inv.payments.at(-1).entryDate || today(), settledByInvoice: true });
      } else if (!settled && t.settledByInvoice) {
        Object.assign(t, { status: "pending", paidAt: null, settledByInvoice: false });
      } else continue;
      t.updatedAt = new Date().toISOString();
      await put("transactions", t);
      changed = true;
    }
  }
  return changed;
}
function invoiceBadge(status) {
  return (
    {
      open: '<span class="badge gray">Aberta</span>',
      future: '<span class="badge gray">Futura</span>',
      closed: '<span class="badge yellow">Fechada</span>',
      overdue: '<span class="badge red">Vencida</span>',
      paid: '<span class="badge green">Paga</span>',
    }[status] || '<span class="badge gray">Sem compras</span>'
  );
}
const invoiceLabel = (key) => monthName(key).replace(/^./, (c) => c.toUpperCase());
function monthOptions() {
  const found = transactions.map((t) => t.competence).filter(Boolean),
    current = monthKey(today()),
    base = new Date(current + "-01T12:00:00");
  const keys = new Set(found);
  for (let n = -12; n <= 12; n++) {
    const d = new Date(base);
    d.setMonth(d.getMonth() + n);
    keys.add(d.toISOString().slice(0, 7));
  }
  return [...keys].sort().reverse();
}
// Limite utilizado = soma do que está em aberto em todas as faturas do cartão (inclui parcelas futuras).
function cardUsedFromEntries(cardId, excludeId = null, keep = null) {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return 0;
  return cardInvoiceKeys(cardId).reduce(
    (sum, k) => sum + buildInvoice(card, k, excludeId || null, true, keep).outstanding,
    0,
  );
}
/* V2.2: ajuste pelo banco sem contar em dobro.
   No ajuste guardamos o utilizado que o banco mostrava (calBankUsedCents) e o momento (calAt).
   Depois disso só mexem no limite os lançamentos NOVOS: criados (ou lançados na fatura) depois do ajuste
   e com data a partir do dia do ajuste. Compras antigas cadastradas depois (o banco já sabia delas) não somam de novo. */
function isAfterCalibration(card, t) {
  const calAt = card.calAt || "",
    stamp = [t.createdAt, t.postedAt].filter(Boolean).sort().at(-1) || "";
  return stamp > calAt && (t.entryDate || "") >= (card.calibratedAt || "");
}
function cardUsedBreakdown(cardId, excludeId = null) {
  const card = cards.find((c) => c.id === cardId);
  if (!card) return { used: 0, mode: "none", entries: 0, delta: 0 };
  const entries = cardUsedFromEntries(cardId, excludeId);
  if (card.calAt && typeof card.calBankUsedCents === "number") {
    const oldOnly = cardUsedFromEntries(cardId, excludeId, (t) => !isAfterCalibration(card, t)),
      delta = entries - oldOnly;
    return { used: Math.max(0, card.calBankUsedCents + delta), mode: "bank", entries, delta, bank: card.calBankUsedCents };
  }
  if (card.usedOffsetCents) return { used: Math.max(0, entries + card.usedOffsetCents), mode: "legacy", entries, delta: card.usedOffsetCents };
  return { used: entries, mode: "none", entries, delta: 0 };
}
function cardUsedCents(cardId, excludeId = null) {
  return cardUsedBreakdown(cardId, excludeId).used;
}
// Aceita 6000 | 6.000 | 6.000,50 | 6000,50 | 6000.50
function parseMoneyInput(value) {
  const t = String(value ?? "").replace(/R\$|\s/g, "");
  if (/^\d+\.\d{1,2}$/.test(t)) return Math.round(Number(t) * 100);
  return cents(t);
}
/* V2: dados só em memória enquanto o cofre está aberto.
   Nada fica legível no aparelho; a cópia persistente é o cofre criptografado (js/cloud.js). */
const MEM = {};
const memClone = (o) => (typeof structuredClone === "function" ? structuredClone(o) : JSON.parse(JSON.stringify(o)));
function openDB() {
  for (const s of STORES) if (!MEM[s]) MEM[s] = new Map();
  return Promise.resolve({});
}
function all(name) {
  return Promise.resolve([...MEM[name].values()].map(memClone));
}
function put(name, obj) {
  const copy = memClone(obj);
  copy._ts = Date.now();
  MEM[name].set(copy.id, copy);
  if (window.cloudTouch) window.cloudTouch(name, copy.id, false);
  return Promise.resolve(obj);
}
function del(name, id) {
  MEM[name].delete(id);
  if (window.cloudTouch) window.cloudTouch(name, id, true);
  return Promise.resolve();
}
async function seed() {
  categories = await all("categories");
  if (!categories.length) {
    for (const [name, type] of DEFAULT_CATEGORIES)
      await put("categories", {
        id: uuid(),
        name,
        type,
        active: true,
        system: true,
        createdAt: new Date().toISOString(),
      });
  }
  categories = await all("categories");
  if (
    !categories.some(
      (c) =>
        c.type === "expense" && c.name.toLocaleLowerCase("pt-BR") === "metas",
    )
  ) {
    await put("categories", {
      id: uuid(),
      name: "Metas",
      type: "expense",
      active: true,
      system: true,
      createdAt: new Date().toISOString(),
    });
  }
  if (
    !categories.some(
      (c) =>
        c.type === "expense" && c.name.toLocaleLowerCase("pt-BR") === "fies",
    )
  ) {
    await put("categories", {
      id: uuid(),
      name: "FIES",
      type: "expense",
      active: true,
      system: true,
      createdAt: new Date().toISOString(),
    });
  }
  // Migração antiga: roda uma única vez (antes rodava a cada abertura e podia desfazer pagamentos).
  const settings = await all("settings");
  if (!settings.some((s) => s.id === "migration_paidAt_v1")) {
    for (const t of await all("transactions")) {
      if (t.status === "paid" && !t.paidAt) {
        t.status = "pending";
        t.updatedAt = new Date().toISOString();
        await put("transactions", t);
      }
    }
    await put("settings", { id: "migration_paidAt_v1", doneAt: new Date().toISOString() });
  }
  if (!settings.some((s) => s.id === "migration_subscriptions_v1")) {
    const subCat = new Set(
      (await all("categories"))
        .filter((c) => c.type === "expense" && c.name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().startsWith("assinatura"))
        .map((c) => c.id),
    );
    for (const t of await all("transactions")) {
      if (
        t.type === "expense" && t.paymentMethod === "card" && subCat.has(t.categoryId) &&
        !t.recurring && !t.recurrenceId && !t.generatedFromCard && !(t.installments > 1)
      ) {
        t.recurring = true;
        t.updatedAt = new Date().toISOString();
        await put("transactions", t);
      }
    }
    await put("settings", { id: "migration_subscriptions_v1", doneAt: new Date().toISOString() });
  }
  // V2.3.4: receitas guardavam o dia em que foram digitadas; passa a valer a data de recebimento.
  if (!settings.some((s) => s.id === "migration_income_dates_v1")) {
    for (const t of await all("transactions")) {
      if (t.type === "income" && t.dueDate && t.entryDate !== t.dueDate) {
        t.entryDate = t.dueDate;
        await put("transactions", t);
      }
    }
    await put("settings", { id: "migration_income_dates_v1", doneAt: new Date().toISOString() });
  }
  cards = await all("cards");
  const legacyNames = [
    "Nubank",
    "Itaú Uniclass",
    "Itaú Platinum",
    "Credicard On",
  ];
  const linkedCardIds = new Set(
    (await all("transactions")).map((t) => t.cardId).filter(Boolean),
  );
  for (const c of cards) {
    const isLegacy =
      legacyNames.includes(c.name) &&
      !c.limitCents &&
      !c.closingDay &&
      !c.dueDay &&
      !linkedCardIds.has(c.id);
    if (isLegacy) await del("cards", c.id);
  }
}
/* ===== Contas fixas (V1.2.0) =====
   O lançamento original marcado como fixo gera uma previsão por mês (mesmo dia),
   sempre até 12 meses à frente. Cada mês pode ser editado, pago ou removido sozinho. */
const RECURRENCE_HORIZON_MONTHS = 12;
const RECUR_NAMES = { 1: "Fixa", 2: "Bimestral", 3: "Trimestral", 6: "Semestral", 12: "Anual" };
function recurLabel(t) {
  const base = t.recurrenceId ? transactions.find((x) => x.id === t.recurrenceId) : t;
  return RECUR_NAMES[Number(base?.recurEvery) || 1] || "Fixa";
}
const isFixed = (t) => !!(t.recurring || t.recurrenceId || t.endedSeries);
async function ensureRecurrences() {
  let created = false;
  const horizonEnd = dayInMonth(shiftMonth(monthKey(today()), RECURRENCE_HORIZON_MONTHS), 31);
  for (const base of transactions.filter((t) => t.recurring && !t.recurrenceId)) {
    const existing = new Set(
        transactions.filter((t) => t.recurrenceId === base.id).map((t) => t.recurrenceIndex),
      ),
      skips = new Set(base.recurrenceSkips || []),
      start = base.dueDate && base.paymentMethod !== "card" ? base.dueDate : base.entryDate || base.dueDate;
    const every = Math.max(1, Number(base.recurEvery) || 1),
      existingMonths = new Set(transactions.filter((t) => t.recurrenceId === base.id).map((t) => (t.dueDate || "").slice(0, 7)));
    for (let i = 1; i < 600; i++) {
      const date = addMonthsClamped(start, i * every);
      if (date > horizonEnd || (base.recurrenceEnd && date > base.recurrenceEnd)) break;
      if (skips.has(i) || (every === 1 ? existing.has(i) : existingMonths.has(date.slice(0, 7)))) continue;
      await put("transactions", {
        ...base,
        id: uuid(),
        recurring: false,
        recurrenceId: base.id,
        recurrenceIndex: i,
        recurrenceSkips: undefined,
        recurrenceEnd: undefined,
        recurEvery: undefined,
        seriesAmountCents: undefined,
        amountCents: base.seriesAmountCents ?? base.amountCents,
        originalAmountCents: base.seriesAmountCents ?? base.amountCents,
        customized: false,
        checked: false,
        postedToInvoice: false,
        entryDate: date,
        dueDate: date,
        competence: date.slice(0, 7),
        status: "pending",
        paidAt: null,
        settledByInvoice: false,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      });
      created = true;
    }
  }
  return created;
}
// Remove previsões futuras ainda não pagas nem editadas (para regenerar ou encerrar a série).
async function clearPendingInstances(baseId, onlyAfterDate = null) {
  for (const t of transactions.filter(
    (x) => x.recurrenceId === baseId && x.status !== "paid" && !x.customized,
  )) {
    if (onlyAfterDate && (t.dueDate || "") <= onlyAfterDate) continue;
    await del("transactions", t.id);
  }
}
async function refresh() {
  [transactions, accounts, cards, categories, goals, fies] = await Promise.all(
    [
      "transactions",
      "accounts",
      "cards",
      "categories",
      "goals",
      "fiesInstallments",
    ].map(all),
  );
  categories.sort((a, b) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }));
  if (await ensureRecurrences()) transactions = await all("transactions");
  applyInvoiceFields();
  if (await syncInvoiceStatuses()) {
    transactions = await all("transactions");
    applyInvoiceFields();
  }
}
const pageTitles = {
  dashboard: "Dashboard",
  transactions: "Lançamentos",
  spending: "Gastos por categoria",
  accounts: "Contas bancárias",
  cards: "Cartões",
  invoices: "Fatura",
  simulator: "Posso comprar?",
  future: "Simulador de futuro",
  casa: "Casa",
  budget: "Orçamento",
  goals: "Metas financeiras",
  fies: "Quitação FIES",
  plan: "Plano de recuperação",
  cofre: "Cofrinhos",
  guide: "Guia",
  categories: "Categorias",
  backup: "Backup e dados",
};
function setView(view) {
  currentView = view;
  document
    .querySelectorAll(".nav-item")
    .forEach((b) => b.classList.toggle("active", b.dataset.view === view));
  document.querySelector("#page-title").textContent = pageTitles[view] || "PFS";
  render();
}
function monthTransactions(key, includeForecasts = false) {
  return transactions.filter(
    (t) =>
      t.competence === key &&
      (includeForecasts || !isForecast(t)) &&
      !(
        t.paymentMethod === "card" &&
        t.installments > 1 &&
        !t.generatedFromCard
      ),
  );
}
function accountProjectedBalance(a) {
  const endOfMonth = dayInMonth(monthKey(today()), 31);
  return transactions
    .filter((t) => t.accountId === a.id && t.status !== "paid" && (t.dueDate || "") <= endOfMonth)
    .reduce(
      (s, t) => s + (t.type === "income" ? t.amountCents : t.type === "expense" ? -t.amountCents : 0),
      accountBalance(a),
    );
}
function accountBalance(a) {
  // V2.13: gasto feito pelo cofrinho (fromBoxId) não sai da conta; o que está guardado nos cofrinhos não conta.
  return transactions
    .filter((t) => t.accountId === a.id && t.status === "paid" && !t.fromBoxId)
    .reduce(
      (s, t) =>
        s +
        (t.type === "income"
          ? t.amountCents
          : t.type === "expense"
            ? -t.amountCents
            : t.type === "expense" || t.type === "card_payment"
            ? -t.amountCents
            : 0),
      a.openingBalanceCents || 0,
    ) - boxAccountNet(a.id);
}
function statusBadge(status, t = null) {
  if (status === "paid") return '<span class="badge green">Pago</span>';
  if (status === "unpaid") return `<span class="badge red">Atrasada${t && t.postponedTo ? " • p/ " + esc(invoiceLabel(t.postponedTo).slice(0, 3).toLowerCase()) : ""}</span>`;
  if (status === "overdue" || (t && t.dueDate && t.dueDate < today() && t.type !== "income"))
    return '<span class="badge red">Atrasada</span>';
  return '<span class="badge yellow">Aguardando confirmação</span>';
}
// Conta marcada como "Não paguei" continua devida e aparece nos meses seguintes até ser paga.
// V2.2: "Adiar" grava postponedTo; a conta passa a aparecer a partir desse mês, marcada como atrasada.
// V2.7: Adiar escolhe o mês. Para contas fixas, dá para "ficar um mês atrasado" até um mês e pagar duas nele.
let postponeCtx = null;
function postponeSeries(t, from) {
  const base = t.recurrenceId || (t.recurring ? t.id : null);
  if (!base) return [];
  return transactions
    .filter((x) => (x.recurrenceId === base || x.id === base) && x.status !== "paid" && x.paymentMethod !== "card" && monthKey(x.dueDate) >= monthKey(t.dueDate))
    .sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || ""));
}
function openPostpone(t, from) {
  const series = postponeSeries(t, from),
    opts = (start, n) => Array.from({ length: n }, (_, i) => shiftMonth(start, i + 1)),
    q = (s) => document.querySelector(s);
  postponeCtx = { t, from, series };
  q("#postpone-title").textContent = `Adiar "${t.description}"`;
  q("#postpone-to").innerHTML = opts(from, 12).map((m) => `<option value="${m}">${invoiceLabel(m)}</option>`).join("");
  q("#postpone-until").innerHTML = opts(from, 11).map((m) => `<option value="${m}">${invoiceLabel(m)}</option>`).join("");
  q("#postpone-until").value = shiftMonth(from, 2);
  q("#postpone-roll-opt").classList.toggle("hidden", series.length < 2);
  q("#postpone-roll-sel").classList.toggle("hidden", series.length < 2);
  q('#postpone-form [value="single"]').checked = true;
  postponePreview();
  q("#postpone-dialog").showModal();
}
function postponePlan() {
  const { t, from, series } = postponeCtx,
    mode = document.querySelector('#postpone-form [name="mode"]:checked').value;
  if (mode === "single") return [{ tx: t, to: document.querySelector("#postpone-to").value }];
  const until = document.querySelector("#postpone-until").value;
  // A conta deste mês e as seguintes (até o mês antes de regularizar) vão, cada uma, para o mês seguinte.
  return series.filter((x) => monthKey(x.dueDate) >= monthKey(t.dueDate) && shiftMonth(monthKey(x.dueDate), 1) <= until && (x.id === t.id || monthKey(x.dueDate) > monthKey(t.dueDate))).map((x) => ({ tx: x, to: shiftMonth(x.id === t.id ? from : monthKey(x.dueDate), 1) }));
}
function postponePreview() {
  if (!postponeCtx) return;
  const plan = postponePlan(), last = plan[plan.length - 1], mode = document.querySelector('#postpone-form [name="mode"]:checked').value;
  document.querySelector("#postpone-preview").innerHTML =
    mode === "single"
      ? `Sai de ${monthName(postponeCtx.from)} e entra em <strong>${monthName(last.to)}</strong> como atrasada (${money(postponeCtx.t.amountCents)}).`
      : `${plan.length} parcela(s) passam a ser pagas um mês depois: ${plan.map((p) => `${monthName(monthKey(p.tx.dueDate)).slice(0, 3)}→${monthName(p.to).slice(0, 3)}`).join(", ")}. Em <strong>${monthName(last.to)}</strong> você paga duas (${money(last.tx.amountCents)} atrasada + a do mês) e fica em dia.`;
}
document.querySelector("#postpone-form").addEventListener("change", postponePreview);
document.querySelector("#postpone-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!postponeCtx) return;
  for (const { tx, to } of postponePlan()) {
    await put("transactions", { ...tx, status: "unpaid", unpaidAt: tx.unpaidAt || today(), postponedTo: to, updatedAt: new Date().toISOString() });
  }
  postponeCtx = null;
  document.querySelector("#postpone-dialog").close();
  const y = window.scrollY;
  await refresh();
  render();
  window.scrollTo(0, y);
  toast("Conta adiada.");
});
const isCarriedUnpaid = (t, key) =>
  t.status === "unpaid" && t.paymentMethod !== "card" && (t.postponedTo ? key >= t.postponedTo : monthKey(t.dueDate) < key);
function render() {
  const root = document.querySelector("#view");
  if (currentView === "dashboard") root.innerHTML = dashboardHTML();
  else if (currentView === "transactions") root.innerHTML = transactionsHTML();
  else if (currentView === "spending") root.innerHTML = spendingHTML();
  else if (currentView === "accounts") root.innerHTML = accountsHTML();
  else if (currentView === "cards") root.innerHTML = cardsHTML();
  else if (currentView === "invoices") root.innerHTML = invoicesHTML();
  else if (currentView === "budget") root.innerHTML = budgetHTML();
  else if (currentView === "goals") root.innerHTML = goalsHTML();
  else if (currentView === "fies") root.innerHTML = fiesHTML();
  else if (currentView === "categories") root.innerHTML = categoriesHTML();
  else if (currentView === "backup") root.innerHTML = backupHTML();
  else if (currentView === "simulator") root.innerHTML = simulatorHTML();
  else if (currentView === "future") root.innerHTML = futureHTML();
  else if (currentView === "casa") root.innerHTML = casaHTML();
  else if (currentView === "plan") root.innerHTML = planHTML();
  else if (currentView === "cofre") root.innerHTML = cofreHTML();
  else if (currentView === "guide") root.innerHTML = guidePageHTML();
  const alerts = document.querySelector("#budget-alerts");
  if (alerts) alerts.innerHTML = budgetAlertsHTML();
  labelTables(root);
  bindView();
  animateNumbers(root);
}
// V2.2: no celular as tabelas viram cartões; cada célula ganha o nome da coluna.
function labelTables(root) {
  root.querySelectorAll("table").forEach((tb) => {
    const names = [...tb.querySelectorAll("thead th")].map((th) => th.textContent.trim());
    if (!names.length) return;
    tb.classList.add("stack-table");
    tb.querySelectorAll("tbody tr").forEach((tr) =>
      [...tr.children].forEach((td, i) => {
        if (td.colSpan > 1) td.classList.add("full");
        else if (names[i]) td.setAttribute("data-label", names[i]);
      }),
    );
  });
}
/* ===== V1.7.0: interatividade ===== */
const prefersReducedMotion = () => window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let lastAnimatedView = null;
// Números dos indicadores "contam" até o valor quando você troca de aba.
function animateNumbers(root) {
  if (prefersReducedMotion() || lastAnimatedView === currentView + "|" + (dashboardMonthKey || "")) return;
  lastAnimatedView = currentView + "|" + (dashboardMonthKey || "");
  root.querySelectorAll(".kpi-value, .goal-number, .selected-total").forEach((el) => {
    const node = [...el.childNodes].find((n) => n.nodeType === 3 && /R\$/.test(n.textContent));
    if (!node) return;
    const original = node.textContent,
      target = cents(original.replace(/[^\d,.-]/g, "")) * (original.includes("-") ? -1 : 1);
    if (!target) return;
    const start = performance.now(), dur = 450;
    const step = (now) => {
      const k = Math.min(1, (now - start) / dur), eased = 1 - Math.pow(1 - k, 3);
      node.textContent = k < 1 ? money(Math.round(target * eased)) : original;
      if (k < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}
function budgetMonthsHTML() {
  if (!cards.length) return "";
  const start = cards.map(currentInvoiceKey).sort()[0],
    keys = Array.from({ length: 9 }, (_, i) => shiftMonth(start, i));
  return `<section class="card" style="margin-bottom:16px"><details${budgetMonthsOpen ? " open" : ""} id="budget-months"><summary><strong>Teto por mês</strong> <span class="row-meta">opcional: um teto diferente para cada fatura (ex.: mais alto até abril, mais baixo depois)</span></summary>
<p class="section-sub">Campo vazio = usa o teto padrão do cartão (${cards.map((c) => `${esc(c.name)} ${c.budgetCents ? money(c.budgetCents) : "sem teto"}`).join(" • ")}). O mês é o da fatura (vencimento). As previsões do app contam no mínimo esse teto.</p>
<div class="table-wrap"><table class="budget-months"><thead><tr><th>Fatura</th>${cards.map((c) => `<th>${esc(c.name)}</th>`).join("")}<th>Total</th></tr></thead><tbody>${keys
    .map((k) => `<tr><td><strong>${invoiceLabel(k)}</strong></td>${cards
      .map((c) => {
        const own = c.budgetByMonth && c.budgetByMonth[k] !== undefined && c.budgetByMonth[k] !== null,
          inv = buildInvoice(c, k);
        return `<td><input class="budget-input" data-bm="${c.id}|${k}" inputmode="numeric" value="${own ? maskBRL(String(c.budgetByMonth[k])) : ""}" placeholder="${c.budgetCents ? maskBRL(String(c.budgetCents)) : "0,00"}" style="width:100px"><div class="row-meta">já lançado ${money(inv.total)}</div></td>`;
      })
      .join("")}<td class="money"><strong>${money(cards.reduce((s, c) => s + cardBudget(c, k), 0))}</strong></td></tr>`)
    .join("")}</tbody></table></div><div class="actions" style="margin-top:10px"><button class="btn btn-primary" id="save-budget-months">Salvar tetos por mês</button><button class="small-btn" id="clear-budget-months">Limpar (voltar ao padrão)</button></div></details></section>`;
}
let budgetMonthsOpen = false;
function bindBudgetMonths() {
  const d = document.querySelector("#budget-months");
  if (!d) return;
  d.ontoggle = () => (budgetMonthsOpen = d.open);
  document.querySelectorAll("[data-bm]").forEach((el) => (el.oninput = () => (el.value = el.value ? maskBRL(el.value) : "")));
  const save = async (clear) => {
    const y = window.scrollY;
    for (const c of cards) {
      const map = clear ? {} : { ...(c.budgetByMonth || {}) };
      if (!clear)
        document.querySelectorAll(`[data-bm^="${c.id}|"]`).forEach((el) => {
          const k = el.dataset.bm.split("|")[1];
          if (el.value.trim() === "") delete map[k];
          else map[k] = cents(el.value);
        });
      await put("cards", { ...c, budgetByMonth: map, updatedAt: new Date().toISOString() });
    }
    await refresh();
    render();
    window.scrollTo(0, y);
    toast(clear ? "Tetos por mês apagados." : "Tetos por mês salvos.");
  };
  document.querySelector("#save-budget-months").onclick = () => save(false);
  document.querySelector("#clear-budget-months").onclick = () => save(true);
}
// V2.6.5: teto por mês. budgetByMonth[AAAA-MM] (mês da fatura) vale mais que o teto padrão (budgetCents).
function cardBudget(c, key) {
  const m = c && c.budgetByMonth;
  if (m && key && m[key] !== undefined && m[key] !== null) return m[key];
  return (c && c.budgetCents) || 0;
}
// Alerta do teto: aparece em todas as abas quando a fatura aberta passa de 80% ou 100% do teto.
function budgetAlertsHTML() {
  return planAlertsHTML() + cards
    .filter((c) => cardBudget(c, currentInvoiceKey(c)) > 0)
    .map((c) => {
      const inv = buildInvoice(c, currentInvoiceKey(c)),
        bud = cardBudget(c, inv.key),
        pct = (inv.total / bud) * 100;
      if (pct < 80) return "";
      const over = pct >= 100,
        days = Math.max(1, daysBetween(today(), inv.closing));
      return `<div class="budget-alert ${over ? "over" : "warn"}"><strong>${over ? "Teto estourado" : "Atenção ao teto"}: ${esc(c.name)}</strong> — fatura aberta em ${money(inv.total)} de ${money(bud)} (${pct.toFixed(0)}%). ${over ? `Passou ${money(inv.total - c.budgetCents)}.` : `Restam ${money(c.budgetCents - inv.total)} para ${days} dia(s) até fechar.`} <button class="small-btn" data-goto="invoices">Ver fatura</button></div>`;
    })
    .join("");
}

// ---- Simulador "Posso comprar?"
const simState = { amount: "", installments: 1, cardId: null };
function simulate(card, amountCents, n) {
  const per = Math.floor(amountCents / n), rest = amountCents - per * n,
    firstKey = currentInvoiceKey(card),
    used = cardUsedCents(card.id),
    available = (card.limitCents || 0) - used,
    months = [];
  let cumulative = 0;
  for (let i = 0; i < Math.max(n, 3); i++) {
    const key = shiftMonth(firstKey, i),
      inv = buildInvoice(card, key),
      add = i < n ? per + (i === n - 1 ? rest : 0) : 0,
      dates = invoiceDates(card, key);
    cumulative += add;
    const proj = projectedBalanceUntil(dayInMonth(key, 31)).total;
    months.push({ key, before: inv.outstanding, add, after: inv.outstanding + add, budget: cardBudget(card, key), due: dates.due, balanceBefore: proj, balanceAfter: proj - cumulative });
  }
  const problems = [];
  if (amountCents > available) problems.push(`passa do limite disponível (${money(available)})`);
  const overBudget = months.filter((m) => m.budget && m.add && m.after > m.budget);
  if (overBudget.length) problems.push(`estoura o teto em ${overBudget.length} fatura(s): ${overBudget.map((m) => invoiceLabel(m.key)).join(", ")}`);
  const negative = months.filter((m) => m.add && m.balanceAfter < 0);
  if (negative.length) problems.push(`deixa o saldo previsto negativo em ${negative.map((m) => invoiceLabel(m.key)).join(", ")}`);
  const warn = !problems.length && months.some((m) => m.budget && m.add && m.after > m.budget * 0.8);
  return { per, available, months, problems, verdict: problems.length ? "no" : warn ? "warn" : "ok" };
}
function simulatorHTML() {
  return cardSimHTML() + loanCalcHTML();
}
function cardSimHTML() {
  if (!cards.length) return '<div class="card empty">Cadastre um cartão para simular compras no cartão.</div>';
  if (!cards.some((c) => c.id === simState.cardId)) simState.cardId = cards[0].id;
  return `<div class="toolbar"><div class="section-sub">Antes de comprar, veja o efeito no teto, no limite e no saldo dos próximos meses. Nada é salvo até você clicar em "Registrar compra".</div></div>
<div class="grid two-col"><section class="card"><h2>Posso comprar?</h2><div class="form-grid" style="margin-top:14px">
<label>Valor da compra (R$)<input id="sim-amount" inputmode="numeric" placeholder="0,00" value="${esc(simState.amount)}"></label>
<label>Parcelas<input id="sim-n" type="number" min="1" max="48" value="${simState.installments}"></label>
<label class="wide">Cartão<div class="chip-row">${cards.map((c) => `<button type="button" class="chip-btn${c.id === simState.cardId ? " active" : ""}" data-sim-card="${c.id}">${esc(c.name)}</button>`).join("")}</div></label></div>
<div id="sim-result" style="margin-top:16px"></div></section>
<section class="card"><h2>Como ler</h2><div class="section-sub" style="line-height:1.7;margin-top:8px"><strong>Verde</strong>: cabe no limite, no teto e mantém o saldo previsto positivo.<br><strong>Amarelo</strong>: cabe, mas leva alguma fatura acima de 80% do teto.<br><strong>Vermelho</strong>: estoura limite, teto ou deixa o saldo previsto negativo.<br><br>O saldo previsto só considera o que já está lançado (contas fixas, parcelas, receitas). Gastos do dia a dia que ainda não aconteceram não entram, então trate o verde como "cabe no papel", não como "sobra dinheiro".</div></section></div>`;
}
function renderSimResult() {
  const box = document.querySelector("#sim-result");
  if (!box) return;
  const card = cards.find((c) => c.id === simState.cardId),
    amount = cents(simState.amount),
    n = Math.max(1, Math.min(48, Number(simState.installments) || 1));
  if (!card || amount <= 0) {
    box.innerHTML = '<div class="empty">Digite um valor para simular.</div>';
    return;
  }
  const r = simulate(card, amount, n),
    title = { ok: "Cabe no orçamento", warn: "Cabe, mas aperta", no: "Não recomendado" }[r.verdict];
  box.innerHTML = `<div class="sim-verdict ${r.verdict}"><strong>${title}</strong><div>${n}x de ${money(r.per)} no ${esc(card.name)}${r.problems.length ? " • " + r.problems.join(" • ") : ""}</div></div>
<div class="table-wrap"><table><thead><tr><th>Fatura</th><th>Hoje</th><th>+ Compra</th><th>Fica</th><th>Teto</th><th>Saldo previsto depois</th></tr></thead><tbody>${r.months
    .map(
      (m) => `<tr><td>${invoiceLabel(m.key)}<div class="row-meta">vence ${fmtDate(m.due)}</div></td><td class="money">${money(m.before)}</td><td class="money">${m.add ? money(m.add) : "—"}</td><td class="money ${m.budget && m.after > m.budget ? "negative" : ""}"><strong>${money(m.after)}</strong></td><td class="money">${m.budget ? money(m.budget) : "—"}</td><td class="money ${m.balanceAfter < 0 ? "negative" : "positive"}">${money(m.balanceAfter)}</td></tr>`,
    )
    .join("")}</tbody></table></div>
<div style="margin-top:12px"><button class="btn btn-primary" id="sim-register">Registrar compra</button> <span class="row-meta">Abre o lançamento já preenchido para você conferir.</span></div>`;
  const reg = document.querySelector("#sim-register");
  if (reg)
    reg.onclick = () => {
      document.querySelector("#quick-add").click();
      const f = document.querySelector("#transaction-form");
      f.elements.type.value = "expense";
      f.elements.paymentMethod.value = "card";
      toggleTxFields();
      f.elements.cardId.value = card.id;
      f.elements.installments.value = n;
      f.elements.amount.value = maskBRL(String(amount));
    };
}

// ---- Lançamento rápido
function topCategories(type = "expense", limit = 6) {
  const since = shiftMonth(monthKey(today()), -3) + "-01",
    count = {};
  for (const t of transactions)
    if (t.type === type && t.categoryId && (t.entryDate || "") >= since && !t.generatedFromCard && !t.recurrenceId) count[t.categoryId] = (count[t.categoryId] || 0) + 1;
  const ranked = categories.filter((c) => c.active && !c.legacy && c.type === type).sort((a, b) => (count[b.id] || 0) - (count[a.id] || 0) || a.name.localeCompare(b.name, "pt-BR"));
  return ranked.slice(0, limit);
}
const quickState = { method: "card", cardId: null, accountId: null, categoryId: null, paid: true };
function openQuickAdd() {
  const dlg = document.querySelector("#quick-dialog");
  if (!cards.length && !accounts.length) {
    alert("Cadastre um cartão ou uma conta antes.");
    return;
  }
  if (!cards.length) quickState.method = "account";
  if (!quickState.cardId || !cards.some((c) => c.id === quickState.cardId)) quickState.cardId = cards[0]?.id || null;
  if (!quickState.accountId || !accounts.some((a) => a.id === quickState.accountId)) quickState.accountId = accounts[0]?.id || null;
  quickState.categoryId = null;
  dlg.querySelector("#quick-amount").value = "";
  dlg.querySelector("#quick-desc").value = "";
  renderQuickChips();
  dlg.showModal();
  setTimeout(() => dlg.querySelector("#quick-amount").focus(), 30);
}
function renderQuickChips() {
  const dlg = document.querySelector("#quick-dialog"),
    chip = (attr, id, label, active) => `<button type="button" class="chip-btn${active ? " active" : ""}" ${attr}="${id}">${esc(label)}</button>`;
  dlg.querySelector("#quick-method").innerHTML =
    cards.map((c) => chip("data-q-card", c.id, "Cartão " + c.name, quickState.method === "card" && quickState.cardId === c.id)).join("") +
    accounts.map((a) => chip("data-q-account", a.id, "Conta " + a.name, quickState.method === "account" && quickState.accountId === a.id)).join("");
  const top = topCategories();
  if (quickState.categoryId && !top.some((c) => c.id === quickState.categoryId)) top.push(categories.find((c) => c.id === quickState.categoryId));
  dlg.querySelector("#quick-cats").innerHTML = top.map((c) => chip("data-q-cat", c.id, c.name, quickState.categoryId === c.id)).join("") +
    `<select id="quick-cat-more" class="chip-select"><option value="">Outra…</option>${categories.filter((c) => c.active && !c.legacy && c.type === "expense").map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join("")}</select>`;
  dlg.querySelector("#quick-paid-row").classList.toggle("hidden", quickState.method !== "account");
  dlg.querySelector("#quick-paid").checked = quickState.paid;
  dlg.querySelectorAll("[data-q-card]").forEach((b) => (b.onclick = () => { quickState.method = "card"; quickState.cardId = b.dataset.qCard; renderQuickChips(); }));
  dlg.querySelectorAll("[data-q-account]").forEach((b) => (b.onclick = () => { quickState.method = "account"; quickState.accountId = b.dataset.qAccount; renderQuickChips(); }));
  dlg.querySelectorAll("[data-q-cat]").forEach((b) => (b.onclick = () => { quickState.categoryId = b.dataset.qCat; renderQuickChips(); }));
  dlg.querySelector("#quick-cat-more").onchange = (e) => { if (e.target.value) { quickState.categoryId = e.target.value; renderQuickChips(); } };
  dlg.querySelector("#quick-paid").onchange = (e) => (quickState.paid = e.target.checked);
}
async function saveQuickAdd(e) {
  e.preventDefault();
  const dlg = document.querySelector("#quick-dialog"),
    amount = dlg.querySelector("#quick-amount").value,
    desc = dlg.querySelector("#quick-desc").value.trim();
  if (cents(amount) <= 0 || !desc) { alert("Informe valor e descrição."); return; }
  if (!quickState.categoryId) { alert("Escolha uma categoria."); return; }
  // Reaproveita o formulário completo (mesmas regras de fatura, limite e assinatura).
  const f = document.querySelector("#transaction-form");
  f.reset();
  delete f.dataset.instance;
  f.elements.id.value = "";
  f.elements.type.value = "expense";
  f.elements.paymentMethod.value = quickState.method;
  toggleTxFields();
  f.elements.categoryId.value = quickState.categoryId;
  if (quickState.method === "card") f.elements.cardId.value = quickState.cardId;
  else f.elements.accountId.value = quickState.accountId;
  f.elements.installments.value = 1;
  f.elements.amount.value = maskBRL(amount);
  f.elements.description.value = desc;
  f.elements.dueDate.value = today();
  f.elements.recurring.checked = quickState.method === "card" && isSubscriptionCategory(quickState.categoryId);
  const before = new Set(transactions.map((t) => t.id));
  await saveTransaction({ preventDefault() {}, target: f });
  const created = transactions.find((t) => !before.has(t.id) && t.description === desc && !t.generatedFromCard);
  if (created && quickState.method === "account" && quickState.paid) {
    created.status = "paid";
    created.paidAt = today();
    await put("transactions", created);
    await refresh();
    render();
  }
  if (created) {
    dlg.close();
    toast(`Lançado: ${desc} • ${money(cents(amount))}`);
  }
}
function toast(text) {
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = text;
  document.body.append(el);
  setTimeout(() => el.classList.add("show"), 10);
  setTimeout(() => { el.classList.remove("show"); setTimeout(() => el.remove(), 300); }, 2600);
}

// ---- Gráfico dos próximos 12 meses (saldo previsto e faturas)
// V2.3.2: caixa dos próximos meses = o que entra x o que já está comprometido (sem gastos do dia a dia ainda não lançados).
// V2.6.3: fatura que ainda vai receber compras conta, no mínimo, o teto do cartão (previsão conservadora).
function invoiceForecastCents(inv) {
  const budget = cardBudget(inv.card, inv.key);
  return budget && today() < inv.closing ? Math.max(inv.total, budget) : inv.total;
}
// V2.15.1: FIES a pagar no mês (programado + parcela do mês), o mesmo número do caixa.
const fiesOpenIn = (key) => fies.filter((x) => !fiesIsPaid(x) && (x.payMonth || !fiesIsLate(x)) && fiesMonth(x) === key).reduce((s, x) => s + fiesAmount(x) - fiesInstallmentPaidCents(x), 0);
// V2.15: entrada de empréstimo é dinheiro no caixa, mas não é receita (não entra em "Receitas" nem no "Resultado").
const isLoanIncome = (t) => t.type === "income" && normName(categoryName(t.categoryId)).startsWith("emprestimo");
function monthCash(key) {
  const cur = monthKey(today()),
    unpaidMonth = (t) => { const m = t.postponedTo || shiftMonth(monthKey(t.dueDate), 1); return m < cur ? cur : m; },
    inMonth = (t) => (t.status === "unpaid" ? unpaidMonth(t) === key : monthKey(t.dueDate || "") === key),
    income = transactions.filter((t) => t.type === "income" && monthKey(t.dueDate || t.entryDate || "") === key).reduce((s, t) => s + t.amountCents, 0) + boxReleaseIn(key),
    accountsV = transactions.filter((t) => t.type === "expense" && t.paymentMethod !== "card" && inMonth(t)).reduce((s, t) => s + t.amountCents, 0),
    invoices = cards.reduce((s, c) => s + invoiceForecastCents(buildInvoice(c, key)), 0),
    fiesV = fies.filter((x) => !fiesIsPaid(x) && (x.payMonth || !fiesIsLate(x)) && fiesMonth(x) === key).reduce((s, x) => s + fiesAmount(x) - fiesInstallmentPaidCents(x), 0),
    invoicesLaunched = cards.reduce((s, c) => s + buildInvoice(c, key).total, 0),
    // V2.15: com o Plano ativo, cartão congelado = só o que já está nas faturas, e o dia a dia no débito conta pelos tetos do Plano.
    pv = planVariable(key),
    invoicesUsed = pv && pv.frozen ? invoicesLaunched : invoices,
    variable = pv ? pv.remaining : 0,
    out = accountsV + invoicesUsed + fiesV + variable;
  return { key, income, accounts: accountsV, invoices: invoicesUsed, invoicesCeiling: invoices, invoicesLaunched, fies: fiesV, variable, planMode: !!pv, out, free: income - out, freeNoCard: income - (accountsV + invoicesLaunched + fiesV) };
}
// V2.18: mostra 3 ou 12 meses (preferência salva em settings "ui_fc_all", sincroniza).
const fcShowAll = () => !!(MEM.settings && MEM.settings.get("ui_fc_all")?.on);
function forecastChartHTML(selectedKey) {
  const start = monthKey(today()),
    N = fcShowAll() ? 12 : 3,
    data = Array.from({ length: N }, (_, i) => monthCash(shiftMonth(start, i))),
    W = 1000, H = 190, padL = 62, padR = 10, padT = 26, padB = 30,
    max = Math.max(1, ...data.flatMap((d) => [d.income, d.out])),
    slot = (W - padL - padR) / N,
    bw = slot * 0.26,
    y = (v) => padT + ((max - v) * (H - padT - padB)) / max,
    h = (v) => (v * (H - padT - padB)) / max,
    ticks = [max, max / 2, 0],
    short = (k) => new Date(k + "-02T12:00:00").toLocaleDateString("pt-BR", { month: "short" }).replace(".", "") + (k.endsWith("-01") ? " " + k.slice(2, 4) : ""),
    kfmt = (v) => (Math.abs(v) >= 100000 ? (v < 0 ? "−" : "") + "R$ " + (Math.abs(v) / 100000).toFixed(1).replace(".", ",") + " mil" : money(v).replace(/,\d\d$/, ""));
  const bars = data.map((d, i) => {
    const cx = padL + slot * i + slot / 2, xi = cx - bw - 3, xo = cx + 3;
    let yy = y(0), stack = "";
    for (const [v, cls] of [[d.accounts, "fc-acc"], [d.invoices, "fc-inv"], [d.fies, "fc-fies"], [d.variable, "fc-var"]]) {
      if (!v) continue;
      stack += `<rect x="${xo.toFixed(1)}" y="${(yy - h(v)).toFixed(1)}" width="${bw.toFixed(1)}" height="${h(v).toFixed(1)}" class="${cls}"/>`;
      yy -= h(v);
    }
    const top = Math.min(y(d.income), y(d.out));
    return `<rect x="${xi.toFixed(1)}" y="${y(d.income).toFixed(1)}" width="${bw.toFixed(1)}" height="${h(d.income).toFixed(1)}" rx="3" class="fc-in"/>${stack}
<text x="${cx.toFixed(1)}" y="${(top - 8).toFixed(1)}" text-anchor="middle" class="fc-free${d.free < 0 ? " neg" : ""}">${d.free >= 0 ? "+" : "−"}${kfmt(Math.abs(d.free)).replace("R$ ", "")}</text>
<text x="${cx.toFixed(1)}" y="${H - 10}" text-anchor="middle" class="axis-text${d.key === selectedKey ? " sel" : ""}">${short(d.key)}</text>
<rect x="${(padL + slot * i).toFixed(1)}" y="0" width="${slot.toFixed(1)}" height="${H}" class="fc-hit${d.key === selectedKey ? " sel" : ""}" data-fc-key="${d.key}" data-fc-tip="${esc(invoiceLabel(d.key))}|${money(d.income)}|${money(d.accounts)}|${money(d.invoices)}|${money(d.fies)}|${money(d.free)}"/>`;
  }).join("");
  return `<section class="card forecast-card" style="margin-bottom:16px"><div class="section-head"><div><h2>Próximos ${N} meses: entra x já comprometido <button class="small-btn" id="fc-toggle" style="margin-left:8px;vertical-align:middle">${N === 12 ? "Mostrar só 3 meses" : "Mostrar 12 meses"}</button></h2><div class="section-sub">Verde: receitas previstas. Coluna ao lado: contas, faturas do cartão e FIES que vencem no mês. ${data.some((d) => d.planMode) ? 'Com o Plano ativo, a coluna inclui o dia a dia pelos tetos do Plano (o que ainda falta gastar deles) e o cartão só pelo que já está lançado (congelado). "Sobra" é o que fica de verdade.' : '"Sobra" é o que fica para os gastos do dia a dia que ainda não foram lançados.'} Toque no mês para abrir.</div></div><div class="legend-inline"><span><i class="legend-dot fc-in-dot"></i>Receitas</span><span><i class="legend-dot fc-acc-dot"></i>Contas</span><span><i class="legend-dot fc-inv-dot"></i>Faturas</span><span><i class="legend-dot fc-fies-dot"></i>FIES</span>${data.some((d) => d.planMode) ? '<span><i class="legend-dot fc-var-dot"></i>Dia a dia (tetos do Plano)</span>' : ""}</div></div>
<div class="forecast-wrap"><svg viewBox="0 0 ${W} ${H}" class="forecast-svg" role="img" aria-label="Receitas e compromissos dos próximos ${N} meses">
${ticks.map((t) => `<line x1="${padL}" x2="${W - padR}" y1="${y(t).toFixed(1)}" y2="${y(t).toFixed(1)}" class="grid-line"/><text x="${padL - 8}" y="${(y(t) + 4).toFixed(1)}" text-anchor="end" class="axis-text">${kfmt(t)}</text>`).join("")}
${bars}
</svg><div class="fc-tip hidden" id="fc-tip"></div></div><div class="fc-list">${data.map((d) => `<button class="fc-row${d.key === selectedKey ? " sel" : ""}" data-fc-open="${d.key}"><span class="fc-m">${invoiceLabel(d.key)}</span><span class="fc-bars"><i class="fc-in" style="width:${(d.income / max) * 100}%"></i><i class="fc-out" style="width:${(d.out / max) * 100}%"></i></span><span class="fc-nums">entra ${money(d.income)} • sai ${money(d.out)}</span><strong class="${d.free < 0 ? "negative" : "positive"}">${d.free >= 0 ? "Sobra" : "Falta"} ${money(Math.abs(d.free))}</strong></button>`).join("")}</div></section>`;
}
function bindForecastChart() {
  const tg = document.querySelector("#fc-toggle");
  if (tg) tg.onclick = async () => { const y = window.scrollY; await put("settings", { id: "ui_fc_all", on: !fcShowAll() }); render(); window.scrollTo(0, y); };
  document.querySelectorAll("[data-fc-open]").forEach((b) => (b.onclick = () => { dashboardMonthKey = b.dataset.fcOpen; render(); window.scrollTo({ top: 0 }); }));
  const tip = document.querySelector("#fc-tip"),
    wrap = document.querySelector(".forecast-wrap");
  if (!tip || !wrap) return;
  wrap.querySelectorAll(".fc-hit").forEach((r) => {
    r.onmouseenter = r.onmousemove = (e) => {
      const [label, inc, acc, inv, fiesV, free] = r.dataset.fcTip.split("|"),
        box = wrap.getBoundingClientRect();
      tip.innerHTML = `<strong>${label}</strong><div>Receitas: <b>${inc}</b></div><div>Contas: ${acc}</div><div>Faturas: ${inv}</div><div>FIES: ${fiesV}</div><div>Sobra: <b>${free}</b></div>`;
      tip.classList.remove("hidden");
      const left = Math.min(box.width - 190, Math.max(0, e.clientX - box.left + 12));
      tip.style.left = left + "px";
      tip.style.top = Math.max(0, e.clientY - box.top - 70) + "px";
    };
    r.onmouseleave = () => tip.classList.add("hidden");
    r.onclick = () => {
      dashboardMonthKey = r.dataset.fcKey;
      selectedDashboardMonth = dashboardMonthKey.slice(5, 7);
      selectedDashboardYear = dashboardMonthKey.slice(0, 4);
      if (currentView !== "dashboard") setView("dashboard");
      else render();
      window.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    };
  });
}

// ---- Edição na própria linha (Lançamentos)
function canInlineEdit(t) {
  return !isCardPayment(t) && !(t.installments > 1) && (t.type === "expense" || t.type === "income");
}
function bindInlineEdit() {
  document.querySelectorAll("[data-amount-month]").forEach((b) => (b.onclick = () => document.querySelector(`[data-inline-amount="${b.dataset.amountMonth}"][data-only-month]`)?.click()));
  document.querySelectorAll("[data-inline-amount]").forEach((td) => {
    td.onclick = () => {
      if (td.querySelector("input")) return;
      const t = transactions.find((x) => x.id === td.dataset.inlineAmount);
      if (!t) return;
      td.innerHTML = `<input class="inline-input" inputmode="numeric" value="${maskBRL(String(t.amountCents))}">`;
      const input = td.querySelector("input");
      input.focus();
      input.select();
      input.oninput = () => (input.value = maskBRL(input.value));
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const v = cents(input.value);
        if (save && v > 0 && v !== t.amountCents) {
          // V2.17: pelos Compromissos, muda só aquele mês. Na conta-base da série, guarda o valor da série à parte.
          const onlyMonth = td.hasAttribute("data-only-month");
          if (onlyMonth && t.recurring && !t.recurrenceId && t.seriesAmountCents == null) t.seriesAmountCents = t.amountCents;
          t.amountCents = v;
          t.originalAmountCents = v;
          if (t.recurrenceId) t.customized = true;
          t.updatedAt = new Date().toISOString();
          await put("transactions", t);
          if (t.recurring && !t.recurrenceId && !onlyMonth) { if (t.seriesAmountCents != null) { delete t.seriesAmountCents; await put("transactions", t); } await clearPendingInstances(t.id); }
          await refresh();
          toast(`${t.description}: ${money(v)}`);
        }
        const y = window.scrollY;
        render();
        window.scrollTo(0, y);
      };
      input.onkeydown = (e) => {
        if (e.key === "Enter") finish(true);
        if (e.key === "Escape") finish(false);
      };
      input.onblur = () => finish(true);
    };
  });
  document.querySelectorAll("[data-inline-cat]").forEach((td) => {
    td.onclick = () => {
      if (td.querySelector("select")) return;
      const t = transactions.find((x) => x.id === td.dataset.inlineCat);
      if (!t) return;
      td.innerHTML = `<select class="inline-input">${categories.filter((c) => c.active && c.type === t.type && (!c.legacy || c.id === t.categoryId)).map((c) => `<option value="${c.id}" ${c.id === t.categoryId ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select>`;
      const sel = td.querySelector("select");
      sel.focus();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        if (save && sel.value !== t.categoryId) {
          t.categoryId = sel.value;
          if (t.recurrenceId) t.customized = true;
          t.updatedAt = new Date().toISOString();
          await put("transactions", t);
          if (t.recurring && !t.recurrenceId) await clearPendingInstances(t.id);
          await refresh();
          toast(`${t.description}: ${categoryName(sel.value)}`);
        }
        const y = window.scrollY;
        render();
        window.scrollTo(0, y);
      };
      sel.onchange = () => finish(true);
      sel.onblur = () => finish(false);
      sel.onkeydown = (e) => e.key === "Escape" && finish(false);
    };
  });
}
function filterAwaitingTransactions(
  items,
  month,
  year,
  cardId = "all",
  accountId = "all",
) {
  return items.filter((t) => {
    const date =
        t.dueDate || t.entryDate || (t.createdAt || today()).slice(0, 10),
      cardSelected = cardId !== "all",
      accountSelected = accountId !== "all",
      instrumentMatch =
        (!cardSelected && !accountSelected) ||
        (cardSelected && t.cardId === cardId) ||
        (accountSelected && t.accountId === accountId);
    return (
      date.slice(5, 7) === month && date.slice(0, 4) === year && instrumentMatch
    );
  });
}
// V1.6.0: navegação de meses no Dashboard
let dashboardMonthKey = null;
// Saldo projetado: saldo confirmado + receitas/despesas em conta ainda não confirmadas
// com vencimento até a data − faturas de cartão em aberto que vencem até a data.
function projectedBalanceUntil(endDate) {
  const confirmed = accounts.reduce((s, a) => s + accountBalance(a), 0),
    pendingAccount = transactions
      .filter((t) => t.accountId && t.status !== "paid" && (t.dueDate || "") <= endDate && (t.type === "income" || t.type === "expense"))
      .reduce((s, t) => s + (t.type === "income" ? t.amountCents : -t.amountCents), 0),
    invoices = allInvoices()
      .filter((i) => i.outstanding > 0 && i.due <= endDate)
      .reduce((s, i) => s + i.outstanding, 0),
    // FIES: parcelas programadas e as do mês em diante (atrasadas sem mês programado ficam de fora).
    fiesDue = fies
      .filter((x) => !fiesIsPaid(x) && (x.payMonth || !fiesIsLate(x)) && fiesMonth(x) <= endDate.slice(0, 7))
      .reduce((s, x) => s + fiesAmount(x) - fiesInstallmentPaidCents(x), 0);
  const boxes = boxReleaseUntil(endDate.slice(0, 7));
  return { confirmed, pendingAccount: pendingAccount - fiesDue, invoices, fiesDue, boxes, total: confirmed + boxes + pendingAccount - fiesDue - invoices };
}
// V2.2: compromissos separados em despesas e receitas.
// V2.3.5: conferência das contas do mês (guardada por mês em settings "checks_AAAA-MM").
const monthChecks = (key) => new Set((MEM.settings && MEM.settings.get("checks_" + key)?.ids) || []);
async function setMonthChecks(key, set) {
  if (set.size) await put("settings", { id: "checks_" + key, ids: [...set] });
  else if (MEM.settings && MEM.settings.has("checks_" + key)) await del("settings", "checks_" + key);
}
function commitmentRow(c, key, checks) {
  const ok = checks && checks.has(c.id);
  const st = c.status === "postponed" ? `<span class="badge red">Atrasada • paga em ${esc(invoiceLabel(c.postponedTo).slice(0, 3).toLowerCase())}</span>` : c.status === "unpaid" ? '<span class="badge red">Atrasada • pagar agora</span>' : statusBadge(c.status);
  let act = "";
  if (c.status === "paid" || c.status === "postponed") act = c.status === "postponed" ? `<button class="small-btn" data-pay-tx="${c.id}">Paguei</button>` : "";
  else if (c.kind === "Dívida") act = `<button class="small-btn" data-fies-pay="${c.id}">Paguei</button><button class="small-btn" data-postpone-fies="${c.id}" data-from-month="${key}">Adiar</button>`;
  else if (c.kind === "Fatura") act = `<button class="small-btn" data-open-invoice="${c.id}">Abrir fatura</button>`;
  else act = `<button class="small-btn" data-pay-tx="${c.id}">${c.kind === "Recebimento" ? "Recebi" : "Paguei"}</button>${c.type === "expense" ? `<button class="small-btn" data-unpaid-tx="${c.id}" data-from-month="${key}" title="Escolha para quando adiar">Adiar</button>` : ""}`;
  return `<tr${ok ? ' class="row-checked"' : ""}><td><input type="checkbox" class="check-tx" data-check-commit="${esc(c.id)}" data-check-month="${key}" ${ok ? "checked" : ""} aria-label="Conferido: ${esc(c.name)}"></td><td><strong>${esc(c.name)}</strong><div class="row-meta">${c.kind}${c.cat && c.kind !== "Dívida" && c.kind !== "Fatura" ? " • " + esc(c.cat) : ""}</div></td><td>${fmtDate(c.due)}</td>${c.kind !== "Fatura" && c.kind !== "Dívida" && c.status !== "paid" && transactions.some((t) => t.id === c.id) ? `<td class="money inline-edit" data-inline-amount="${c.id}" data-only-month title="Clique para mudar o valor só neste mês">${money(c.value)}</td>` : `<td class="money">${money(c.value)}</td>`}<td>${st}</td><td><div class="actions">${act}${c.kind !== "Fatura" && c.kind !== "Dívida" && c.status !== "paid" && transactions.some((t) => t.id === c.id) ? `<button class="small-btn" data-amount-month="${c.id}" title="Muda o valor só neste mês">Valor do mês</button>` : ""}</div></td></tr>`;
}
let commitFilter = "all", commitSort = "due", commitCat = "all";
function commitmentsHTML(key, commitments, lateFies) {
  const sorter = {
      due: (a, b) => a.due.localeCompare(b.due),
      "value-desc": (a, b) => b.value - a.value,
      "value-asc": (a, b) => a.value - b.value,
      name: (a, b) => a.name.localeCompare(b.name, "pt-BR", { sensitivity: "base" }),
      status: (a, b) => (a.status === "paid") - (b.status === "paid") || a.due.localeCompare(b.due),
    }[commitSort] || ((a, b) => a.due.localeCompare(b.due)),
    keepF = (c) => commitFilter === "all" || (commitFilter === "open" ? c.status !== "paid" && c.status !== "postponed" : commitFilter === "paid" ? c.status === "paid" : c.status === "overdue" || c.status === "unpaid" || (c.status === "pending" && c.due < today())),
    catList = [...new Set(commitments.map((c) => c.cat || "Sem categoria"))].sort((a, b) => a.localeCompare(b, "pt-BR")),
    catF = (c) => commitCat === "all" || (c.cat || "Sem categoria") === commitCat,
    allExpAll = commitments.filter((c) => c.type !== "income" && catF(c)),
    allExp = allExpAll.filter((c) => c.kind !== "Fatura"),
    allCards = allExpAll.filter((c) => c.kind === "Fatura"),
    cardsL = allCards.filter(keepF).sort(sorter),
    allInc = commitments.filter((c) => c.type === "income" && catF(c)),
    exp = allExp.filter(keepF).sort(sorter),
    inc = allInc.filter(keepF).sort(sorter),
    openSum = (l) => l.filter((c) => c.status !== "paid" && c.status !== "postponed").reduce((s, c) => s + c.value, 0),
    paidSum = (l) => l.filter((c) => c.status === "paid").reduce((s, c) => s + c.value, 0),
    head = '<thead><tr><th style="width:40px">Ok</th><th>Descrição</th><th>Vencimento</th><th>Valor</th><th>Situação</th><th></th></tr></thead>',
    checks = monthChecks(key),
    checkLine = (all) => {
      const done = all.filter((c) => checks.has(c.id));
      return `<div class="toolbar" style="margin:4px 0 6px"><div class="section-sub"><strong>Conferência:</strong> ${done.length} de ${all.length} itens • ${money(done.reduce((s, c) => s + c.value, 0))} de ${money(all.reduce((s, c) => s + c.value, 0))}${all.length && done.length === all.length ? ' <span class="badge green">Tudo conferido</span>' : ""}</div></div>`;
    },
    lateLine = lateFies.length
      ? `<div class="notice red" style="margin:10px 0 0">FIES: ${lateFies.length} parcela(s) atrasada(s) sem mês programado (${money(lateFies.reduce((s, x) => s + fiesAmount(x), 0))}). Elas não entram nas contas até você escolher o mês. <button class="small-btn" data-goto="fies">Programar</button></div>`
      : "";
  const block = (title, sub, list, emptyTxt, cls, all) => `<div class="commit-block"><div class="section-head" style="margin:6px 0 8px"><div><h2 style="font-size:15px">${title}</h2><div class="section-sub">${sub}</div></div><div class="commit-totals"><span class="${cls}">${money(openSum(all))}</span> em aberto${paidSum(all) ? ` • ${money(paidSum(all))} ${cls === "positive" ? "recebidos" : "pagos"}` : ""}</div></div>${all.length ? checkLine(all) : ""}${list.length ? `<div class="table-wrap"><table>${head}<tbody>${list.map((c) => commitmentRow(c, key, checks)).join("")}</tbody></table></div>` : `<div class="empty">${emptyTxt}</div>`}</div>`;
  return `<section class="card commitments-card"><div class="section-head"><div><h2>Compromissos de ${monthName(key)}</h2><div class="section-sub">Inclui contas adiadas de meses anteriores e parcelas do FIES programadas para este mês</div></div><div class="actions commit-controls"><button class="small-btn" data-uncheck-month="${key}" ${checks.size ? "" : "disabled"}>Desmarcar todos</button><label class="period-filter">Categoria<select id="commit-cat"><option value="all">Todas</option>${catList.map((c) => `<option value="${esc(c)}" ${commitCat === c ? "selected" : ""}>${esc(c)}</option>`).join("")}</select></label><label class="period-filter">Mostrar<select id="commit-filter">${[["all", "Todos"], ["open", "Falta pagar / receber"], ["paid", "Pagos / recebidos"], ["late", "Atrasados"]].map(([v, l]) => `<option value="${v}" ${commitFilter === v ? "selected" : ""}>${l}</option>`).join("")}</select></label><label class="period-filter">Ordenar<select id="commit-sort">${[["due", "Vencimento"], ["value-desc", "Valor (maior)"], ["value-asc", "Valor (menor)"], ["name", "Nome (A-Z)"], ["status", "Abertos primeiro"]].map(([v, l]) => `<option value="${v}" ${commitSort === v ? "selected" : ""}>${l}</option>`).join("")}</select></label></div></div>${block("Receitas", "Salário, ajudas e outros recebimentos", inc, commitFilter === "all" ? "Nenhuma receita prevista neste mês." : "Nada neste filtro.", "positive", allInc)}<div style="height:14px"></div>${block("Despesas", "Contas fixas, contas avulsas e dívidas (inclui FIES)", exp, commitFilter === "all" ? "Nenhuma despesa com vencimento neste mês." : "Nada neste filtro.", "negative", allExp)}${lateLine}${dayToDayHTML(key)}<div style="height:14px"></div>${block("Cartões", "Faturas que vencem no mês", cardsL, commitFilter === "all" ? "Nenhuma fatura vencendo neste mês." : "Nada neste filtro.", "negative", allCards)}${monthBalanceLine(key, allInc, allExpAll)}</section>`;
}
// V2.16: "Dia a dia" nos compromissos = tetos do Plano (o que ainda falta gastar no mês, por categoria).
function dayToDayHTML(key) {
  const p = planGet(), pv = planVariable(key);
  if (!p || !pv) return "";
  const rows = planCapRows(p, key).filter((r) => !r.cut);
  return `<div style="height:14px"></div><div class="commit-block"><div class="section-head" style="margin:6px 0 8px"><div><h2 style="font-size:15px">Dia a dia</h2><div class="section-sub">Gastos do mês pelos tetos do Plano (mercado, transporte, remédios…). "Falta gastar" é a previsão que ainda não está lançada.</div></div><div class="commit-totals"><span class="negative">${money(pv.remaining)}</span> previsto</div></div>
<div class="table-wrap"><table><thead><tr><th>Categoria</th><th>Teto</th><th>Já lançado</th><th>Falta gastar</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${esc(r.name)}</td><td class="money">${money(r.cap)}</td><td class="money ${r.spent > r.cap ? "negative" : ""}">${money(r.spent)}</td><td class="money"><strong>${money(Math.max(0, r.cap - r.spent))}</strong></td></tr>`).join("")}</tbody></table></div></div>`;
}
function monthBalanceLine(key, inc, exp) {
  const open = (l) => l.filter((c) => c.status !== "paid" && c.status !== "postponed").reduce((s, c) => s + c.value, 0);
  const pv = planVariable(key), dd = pv ? pv.remaining : 0, i = inc.reduce((s, c) => s + c.value, 0), e = exp.reduce((s, c) => s + c.value, 0);
  const res = i - e - dd;
  return `<div class="stat-line" style="margin-top:14px;border-top:1px solid var(--line);padding-top:10px"><span>Receitas ${money(i)} − despesas e cartões ${money(e)}${dd ? ` − dia a dia ${money(dd)}` : ""}</span><strong class="${res < 0 ? "negative" : "positive"}">${res < 0 ? "Falta" : "Sobra"} ${money(Math.abs(res))}</strong></div>`;
}
let resumoMonthKey = null, resumoFollow = null;
function resumoHTML(dashKey) {
  if (!resumoMonthKey || resumoFollow !== dashKey) { resumoMonthKey = dashKey; resumoFollow = dashKey; }
  const k = resumoMonthKey, l = monthTransactions(k),
    inc = l.filter((t) => t.type === "income" && !isLoanIncome(t)).reduce((s, t) => s + t.amountCents, 0),
    ex = l.filter((t) => t.type === "expense"),
    fiesK = fiesOpenIn(k),
    exp = ex.reduce((s, t) => s + t.amountCents, 0) + fiesK,
    fx = ex.filter(isFixed).reduce((s, t) => s + t.amountCents, 0) + fiesK;
  return `<section class="card"><div class="section-head"><div><h2>Resumo do mês</h2><div class="section-sub">Receitas e despesas cadastradas</div></div></div><div class="resumo-nav"><button class="small-btn" data-resumo-month="-1" aria-label="Mês anterior">◀</button><strong>${invoiceLabel(k)}</strong><button class="small-btn" data-resumo-month="1" aria-label="Próximo mês">▶</button></div><div class="stat-line navable" data-nav="transactions"><span>Receitas</span><strong class="positive">${money(inc)}</strong></div><div class="stat-line navable" data-nav="spending"><span>Despesas</span><strong class="negative">${money(exp)}</strong></div>${fiesK ? `<div class="stat-line"><span style="padding-left:14px">FIES a pagar</span><strong>${money(fiesK)}</strong></div>` : ""}<div class="stat-line"><span style="padding-left:14px">Fixas${fiesK ? " (com FIES)" : ""}</span><strong>${money(fx)}</strong></div><div class="stat-line"><span style="padding-left:14px">Variáveis</span><strong>${money(exp - fx)}</strong></div><div class="stat-line"><span>Resultado</span><strong class="${inc - exp >= 0 ? "positive" : "negative"}">${money(inc - exp)}</strong></div></section>`;
}
let awaitingType = "all";
function dashboardHTML() {
  const curKey = monthKey(today());
  if (!dashboardMonthKey) dashboardMonthKey = curKey;
  const key = dashboardMonthKey,
    isFuture = key > curKey,
    isPast = key < curKey,
    proj = projectedBalanceUntil(dayInMonth(key, 31)),
    list = monthTransactions(key);
  const income = list
      .filter((t) => t.type === "income" && !isLoanIncome(t))
      .reduce((s, t) => s + t.amountCents, 0),
    expense = list
      .filter((t) => t.type === "expense")
      .reduce((s, t) => s + t.amountCents, 0);
  const balance = accounts.reduce((s, a) => s + accountBalance(a), 0);
  const pending = transactions.filter(
    (t) =>
      t.paymentMethod !== "card" &&
      !isCardPayment(t) &&
      t.dueDate &&
      monthKey(t.dueDate) === key &&
      !(
        t.paymentMethod === "card" &&
        t.installments > 1 &&
        !t.generatedFromCard
      ),
  );
  const pendingTotal = pending.filter((t) => t.status !== "paid").reduce((s, t) => s + t.amountCents, 0);
  if (
    selectedDashboardCard !== "all" &&
    !cards.some((c) => c.id === selectedDashboardCard)
  )
    selectedDashboardCard = "all";
  if (
    selectedDashboardAccount !== "all" &&
    !accounts.some((a) => a.id === selectedDashboardAccount)
  )
    selectedDashboardAccount = "all";
  const awaiting = transactions
      .filter(
        (t) =>
          t.status !== "paid" &&
          t.paymentMethod !== "card" &&
          !(
            t.paymentMethod === "card" &&
            t.installments > 1 &&
            !t.generatedFromCard
          ),
      )
      .sort((a, b) => (a.dueDate || "").localeCompare(b.dueDate || "")),
    filterMonth = selectedDashboardMonth || today().slice(5, 7),
    filterYear = selectedDashboardYear || today().slice(0, 4),
    yearOptions = [
      ...new Set([
        today().slice(0, 4),
        filterYear,
        ...transactions
          .map((t) => (t.dueDate || t.entryDate || "").slice(0, 4))
          .filter((y) => /^\d{4}$/.test(y)),
      ]),
    ]
      .sort()
      .reverse(),
    filteredAwaiting = filterAwaitingTransactions(
      awaiting.filter((t) => awaitingType === "all" || t.type === awaitingType),
      filterMonth,
      filterYear,
      selectedDashboardCard,
      selectedDashboardAccount,
    );
  const carried = transactions.filter((t) => isCarriedUnpaid(t, key));
  const commitments = [
    ...carried.map((t) => ({
      id: t.id,
      name: t.description + " (de " + fmtDate(t.dueDate).slice(3) + ")",
      due: t.dueDate,
      value: t.amountCents,
      status: "unpaid",
      kind: "Conta atrasada",
      type: t.type,
      cat: categoryName(t.categoryId),
    })),
    ...pending.map((t) => ({
      id: t.id,
      name: t.description,
      due: t.dueDate,
      value: t.amountCents,
      status: t.status === "unpaid" && t.postponedTo && t.postponedTo > key ? "postponed" : t.status,
      postponedTo: t.postponedTo,
      kind: t.type === "income" ? "Recebimento" : isFixed(t) ? "Conta fixa" : "Conta",
      type: t.type,
      cat: categoryName(t.categoryId),
    })),
  ];
  const fiesPending = fies
    .filter((x) => !fiesIsPaid(x) && (x.payMonth ? x.payMonth === key : !fiesIsLate(x) && monthKey(x.dueDate) === key))
    .map((x) => ({
      id: x.id,
      name: "FIES • " + x.label + (fiesIsLate(x) ? " (atrasada)" : ""),
      due: x.payMonth && x.payMonth !== monthKey(x.dueDate) ? dayInMonth(x.payMonth, Number(x.dueDate.slice(8, 10))) : x.dueDate,
      value: Math.max(0, fiesAmount(x) - fiesInstallmentPaidCents(x)),
      status: fiesIsLate(x) ? "overdue" : "pending",
      kind: "Dívida",
      type: "expense",
      cat: "FIES",
    }));
  commitments.push(...fiesPending);
  const fiesLateUnscheduled = key === curKey ? fies.filter((x) => !fiesIsPaid(x) && fiesIsLate(x) && !x.payMonth) : [];
  const invoicesDue = allInvoices()
    .filter((inv) => inv.total > 0 && monthKey(inv.due) === key)
    .map((inv) => ({
      id: inv.card.id + "|" + inv.key,
      name: "Fatura " + inv.card.name + (inv.outstanding > 0 && inv.paid > 0 ? ` (pago ${money(inv.paid)} de ${money(inv.total)})` : ""),
      due: inv.due,
      value: inv.outstanding > 0 ? inv.outstanding : inv.paid,
      status: inv.outstanding <= 0 ? "paid" : inv.status === "overdue" ? "overdue" : "pending",
      kind: "Fatura",
      type: "expense",
      cat: "Fatura de cartão",
    }));
  commitments.push(...invoicesDue);
  const goalsHTMLText =
    goals
      .slice(0, 3)
      .map((g) => {
        const pct = g.targetCents
          ? Math.min(100, (g.savedCents / g.targetCents) * 100)
          : 0;
        return `<div class="row-item"><div style="flex:1"><div class="row-title">${esc(g.name)}</div><div class="row-meta">${money(g.savedCents)} de ${money(g.targetCents)}</div><div class="progress" style="margin-top:8px"><span style="width:${pct}%"></span></div></div><strong>${pct.toFixed(0)}%</strong></div>`;
      })
      .join("") ||
    '<div class="empty">Cadastre sua primeira meta para acompanhar a evolução.</div>';
  const cardSpend = list
      .filter((t) => t.type === "expense" && t.paymentMethod === "card")
      .reduce((s, t) => s + t.amountCents, 0),
    nonCardSpend = list
      .filter((t) => t.type === "expense" && t.paymentMethod !== "card")
      .reduce((s, t) => s + t.amountCents, 0),
    cardPct = income ? (cardSpend / income) * 100 : 0,
    overallSpend = cardSpend + nonCardSpend,
    overallPct = income ? (overallSpend / income) * 100 : 0;
  const cardTotals = cards.reduce(
    (a, c) => {
      const used = cardUsedCents(c.id);
      a.limit += c.limitCents || 0;
      a.used += used;
      a.available += (c.limitCents || 0) - used;
      return a;
    },
    { limit: 0, used: 0, available: 0 },
  );
  const categoryRows = categories
    .filter((c) => c.active && c.type === "expense")
    .map((c) => ({
      id: c.id,
      name: c.name,
      value: list
        .filter((t) => t.type === "expense" && t.categoryId === c.id)
        .reduce((s, t) => s + t.amountCents, 0),
    }))
    .filter((c) => c.value > 0);
  const nav = `<div class="toolbar dash-nav"><div class="actions"><button class="btn btn-quiet" data-dash-month="-1" aria-label="Mês anterior">◀</button><strong class="dash-month">${monthName(key).replace(/^./, (c) => c.toUpperCase())}</strong><button class="btn btn-quiet" data-dash-month="1" aria-label="Próximo mês">▶</button>${key !== curKey ? '<button class="small-btn" data-dash-month="0">Voltar para o mês atual</button>' : ""}</div>${isFuture ? '<span class="badge yellow">Previsão</span>' : ""}</div>`;
  return guideHTML() + nav + forecastChartHTML(key) + `<div class="grid two-col"><div class="card card-ratio navable" data-nav="spending" title="Abrir gastos por categoria"><div class="kpi-label">Cartão em relação à receita • meta 20%</div><div class="kpi-value ${cardPct <= 20 ? "positive" : "negative"}">${cardPct.toFixed(1).replace(".", ",")}%</div><div class="kpi-foot">${money(cardSpend)} no cartão de ${money(income)} em receitas</div><div class="ratio-track"><span style="width:${Math.min(100, (cardPct / 20) * 100)}%;background:${cardPct <= 20 ? "#91C483" : "#FF6464"}"></span></div><div class="kpi-foot">${cardPct <= 20 ? "Dentro da meta de 20%." : "Meta de 20% ultrapassada."}</div></div><div class="card card-ratio navable" data-nav="spending" title="Abrir gastos por categoria"><div class="kpi-label">Despesas totais em relação à receita</div><div class="kpi-value ${overallPct <= 100 ? "positive" : "negative"}">${overallPct.toFixed(1).replace(".", ",")}%</div><div class="kpi-foot">${money(nonCardSpend)} fora do cartão + ${money(cardSpend)} no cartão = ${money(overallSpend)} de ${money(income)}</div><div class="ratio-track"><span style="width:${Math.min(100, overallPct)}%;background:${overallPct <= 100 ? "#91C483" : "#FF6464"}"></span></div><div class="kpi-foot">${overallPct <= 100 ? "Dentro das receitas." : "As despesas superam as receitas."}</div></div></div>${isFuture ? `<div class="notice">Previsão para ${monthName(key)}: contas fixas, parcelas, receitas cadastradas e faturas previstas. Assinaturas previstas não entram até serem lançadas na fatura. Gastos variáveis ainda não lançados não aparecem; o valor real tende a ser maior.</div>` : isPast ? `<div class="notice">Mês anterior: ${monthName(key)}.</div>` : ""}<div class="grid kpis" style="grid-template-columns:repeat(3,minmax(0,1fr))">
${key === curKey ? `<div class="card kpi navable" data-nav="accounts" title="Abrir contas bancárias"><div class="kpi-label">Saldo das contas cadastradas</div><div class="kpi-value">${money(balance)}</div><div class="kpi-foot">${accounts.length} conta(s) • previsto no fim do mês: <strong>${money(proj.total)}</strong></div><div class="kpi-accent"></div></div>` : isFuture ? `<div class="card kpi navable" data-nav="accounts" title="Abrir contas bancárias"><div class="kpi-label">Saldo previsto no fim de ${monthName(key)}</div><div class="kpi-value ${proj.total >= 0 ? "" : "negative"}">${money(proj.total)}</div><div class="kpi-foot">Hoje ${money(proj.confirmed)} ${proj.pendingAccount >= 0 ? "+" : "−"} ${money(Math.abs(proj.pendingAccount))} em contas/receitas − ${money(proj.invoices)} em faturas</div><div class="kpi-accent"></div></div>` : `<div class="card kpi navable" data-nav="accounts" title="Abrir contas bancárias"><div class="kpi-label">Saldo atual das contas</div><div class="kpi-value">${money(balance)}</div><div class="kpi-foot">Saldo de hoje (mês anterior selecionado)</div><div class="kpi-accent"></div></div>`}
<div class="card kpi green navable" data-nav="transactions" title="Abrir lançamentos"><div class="kpi-label">Receitas do mês • registradas</div><div class="kpi-value positive">${money(income)}</div>${(() => {
  const inc = commitments.filter((c) => c.type === "income"), got = inc.filter((c) => c.status === "paid").reduce((s, c) => s + c.value, 0), rest = inc.filter((c) => c.status !== "paid").reduce((s, c) => s + c.value, 0);
  return `<div class="kpi-split"><div><span>Recebido</span><strong class="positive">${money(got)}</strong></div><div><span>Falta receber</span><strong>${money(rest)}</strong></div></div><div class="kpi-foot">Recebido = o que você marcou como "Recebi"</div>`;
})()}<div class="kpi-accent"></div></div>
<div class="card kpi red navable" data-nav="spending" title="Abrir gastos por categoria">${(() => { const f = fiesOpenIn(key), pv = planVariable(key), dd = pv ? pv.remaining : 0; return `<div class="kpi-label">Despesas do mês${f || dd ? " • previstas" : " • registradas"}</div><div class="kpi-value negative">${money(expense + f + dd)}</div>${f || dd ? `<div class="row-meta">${money(expense)} lançadas${f ? ` + ${money(f)} de FIES a pagar` : ""}${dd ? ` + ${money(dd)} de dia a dia (tetos do Plano)` : ""}</div>` : ""}`; })()}${(() => {
  const ex = commitments.filter((c) => c.type !== "income"),
    paidV = ex.filter((c) => c.status === "paid").reduce((s, c) => s + c.value, 0),
    openV = ex.filter((c) => c.status !== "paid" && c.status !== "postponed").reduce((s, c) => s + c.value, 0);
  return `<div class="kpi-split"><div><span>Pago no mês</span><strong>${money(paidV)}</strong></div><div><span>Falta pagar</span><strong class="negative">${money(openV)}</strong></div></div><div class="kpi-foot">Pago e falta pagar seguem a lista de Compromissos abaixo (contas, faturas e FIES que vencem no mês)</div>`;
})()}<div class="kpi-accent"></div></div>
</div>
${commitmentsHTML(key, commitments, fiesLateUnscheduled)}
<div class="grid three-col" style="margin-top:16px"><section class="card"><div class="section-head"><div><h2>Metas financeiras</h2><div class="section-sub">Acompanhamento dos objetivos</div></div><button class="small-btn" data-open="goal-dialog">＋ Nova meta</button></div><div class="list-stack">${goalsHTMLText}</div><div style="margin-top:12px"><button class="btn btn-quiet" data-goto="goals">Ver todas as metas</button></div></section>
${resumoHTML(key)}<section class="card"><div class="section-head"><div><h2>Cartões cadastrados</h2><div class="section-sub">Limites configurados e disponibilidade estimada</div></div><button class="small-btn" data-goto="cards">Gerenciar</button></div><div class="card-summary navable" data-nav="cards" title="Abrir cartões"><div><span>Limite total</span><strong>${money(cardTotals.limit)}</strong></div><div><span>Limite utilizado</span><strong>${money(cardTotals.used)}</strong></div><div><span>Limite disponível</span><strong>${money(cardTotals.available)}</strong></div></div>${
    cards.length
      ? `<div class="list-stack">${cards
          .map((c) => {
            const logo = bankLogo(c.bank),
              spent = cardUsedCents(c.id),
              available = (c.limitCents || 0) - spent;
            return `<div class="row-item navable" data-nav="invoices" data-nav-card="${c.id}" title="Abrir a fatura deste cartão"><div class="account-brand" style="margin:0;flex:1">${logo ? `<img class="bank-logo" src="${logo}" alt="Logo ${esc(c.bank)}">` : ""}<div><div class="row-title">${esc(c.name)}</div><div class="row-meta">Limite total: <strong>${money(c.limitCents || 0)}</strong> • Utilizado: <strong>${money(spent)}</strong> • Disponível: <strong>${money(available)}</strong><br>Fecha dia <strong>${c.closingDay || "—"}</strong> • Vence dia <strong>${c.dueDay || "—"}</strong></div></div></div></div>`;
          })
          .join("")}</div>`
      : `<div class="empty">Nenhum cartão cadastrado.</div>`
  }</section></div><section class="card awaiting-card" style="margin-top:16px"><div class="section-head"><div><h2>Pagamentos e recebimentos a confirmar</h2><div class="section-sub">Lançamentos pendentes em conta. Compras no cartão são quitadas pela aba Fatura.</div></div><span class="badge yellow">${filteredAwaiting.length} pendentes</span></div><div class="dashboard-filter-grid"><label>Mês<select id="awaiting-month">${Array.from(
    { length: 12 },
    (_, i) => String(i + 1).padStart(2, "0"),
  )
    .map(
      (m) =>
        `<option value="${m}" ${m === filterMonth ? "selected" : ""}>${new Date(2020, Number(m) - 1, 1).toLocaleDateString("pt-BR", { month: "long" })}</option>`,
    )
    .join(
      "",
    )}</select></label><label>Ano<select id="awaiting-year">${yearOptions.map((y) => `<option value="${y}" ${y === filterYear ? "selected" : ""}>${y}</option>`).join("")}</select></label><label>Tipo<select id="awaiting-type"><option value="all">Todos</option><option value="expense" ${awaitingType === "expense" ? "selected" : ""}>Despesas</option><option value="income" ${awaitingType === "income" ? "selected" : ""}>Receitas</option></select></label><label>Conta<select id="awaiting-account"><option value="all">Todas</option>${accounts.map((a) => `<option value="${a.id}" ${a.id === selectedDashboardAccount ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label></div>${filteredAwaiting.length ? `<div class="list-stack">${filteredAwaiting.map((t) => `<div class="row-item"><div><div class="row-title">${esc(t.description)}</div><div class="row-meta">${typeLabel(t.type)} • ${fmtDate(t.dueDate || t.entryDate)} • ${t.cardId ? "Cartão: " + esc(cards.find((c) => c.id === t.cardId)?.name || "") : t.accountId ? "Conta: " + esc(accounts.find((a) => a.id === t.accountId)?.name || "") : ""}</div></div><div class="actions"><strong class="money">${money(t.amountCents)}</strong><button class="small-btn" data-pay-tx="${t.id}">${t.type === "income" ? "Confirmar recebimento" : "Confirmar pagamento"}</button></div></div>`).join("")}</div>` : `<div class="empty">Nenhum lançamento pendente corresponde a estes filtros.</div>`}</section>`;
}
function chartColor(id) {
  const palette = [
      "#5B3A9E",
      "#407B9B",
      "#3F8F6B",
      "#B67B3F",
      "#B14F5B",
      "#4979A8",
      "#9A659B",
      "#59857F",
      "#C16D45",
      "#6679B6",
    ],
    items = categories.filter((c) => c.active && c.type === "expense"),
    index = Math.max(
      0,
      items.findIndex((c) => c.id === id),
    ),
    base = palette[index % palette.length],
    cycle = Math.floor(index / palette.length) % 3;
  if (cycle === 0) return base;
  const target = cycle === 1 ? "#FFFFFF" : "#20232A",
    ratio = cycle === 1 ? 0.2 : 0.17;
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = rgb(base),
    b = rgb(target);
  return (
    "#" +
    a
      .map((v, i) =>
        Math.round(v * (1 - ratio) + b[i] * ratio)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("")
  );
}
function spendingHTML() {
  const months = monthOptions();
  if (!selectedSpendingMonth) selectedSpendingMonth = monthKey(today());
  const expenseCats = categories.filter((c) => c.active && c.type === "expense"),
    years = [...new Set([...months.map((m) => m.slice(0, 4)), selectedSpendingMonth.slice(0, 4)])].sort().reverse();
  const key = selectedSpendingMonth,
    rows = monthTransactions(key).filter((t) => t.type === "expense");
  const totals = categories
    .filter((c) => c.active && c.type === "expense")
    .map((c) => ({
      id: c.id,
      name: c.name,
      value: rows
        .filter((t) => t.categoryId === c.id)
        .reduce((sum, t) => sum + t.amountCents, 0),
    }))
    .filter((c) => c.value > 0)
    .sort((a, b) => b.value - a.value);
  if (!expenseCats.some((c) => c.id === selectedSpendingCategoryId))
    selectedSpendingCategoryId = totals[0]?.id || null;
  const total = totals.reduce((sum, c) => sum + c.value, 0);
  let angle = -Math.PI / 2;
  const slices = totals
    .map((c) => {
      const sweep = total ? (2 * Math.PI * c.value) / total : 0,
        color = chartColor(c.id),
        active = c.id === selectedSpendingCategoryId;
      let part;
      if (totals.length === 1) {
        part = `<circle class="donut-slice${active ? " selected" : ""}" data-spending-cat="${c.id}" cx="110" cy="110" r="76" fill="none" stroke="${color}" stroke-width="34" transform="rotate(-90 110 110)" tabindex="0" role="button" aria-label="${esc(c.name)}: ${money(c.value)}"/>`;
      } else {
        const gap = Math.min(0.012, sweep * 0.2),
          start = angle + gap / 2,
          end = angle + sweep - gap / 2,
          x1 = 110 + 76 * Math.cos(start),
          y1 = 110 + 76 * Math.sin(start),
          x2 = 110 + 76 * Math.cos(end),
          y2 = 110 + 76 * Math.sin(end),
          large = end - start > Math.PI ? 1 : 0,
          d = `M ${x1.toFixed(3)} ${y1.toFixed(3)} A 76 76 0 ${large} 1 ${x2.toFixed(3)} ${y2.toFixed(3)}`;
        part = `<path class="donut-slice${active ? " selected" : ""}" data-spending-cat="${c.id}" d="${d}" fill="none" stroke="${color}" stroke-width="34" stroke-linecap="butt" tabindex="0" role="button" aria-label="${esc(c.name)}: ${money(c.value)}"/>`;
      }
      angle += sweep;
      return part;
    })
    .join("");
  if (!expenseCats.some((c) => c.id === selectedSpendingCategoryId))
    selectedSpendingCategoryId = totals[0]?.id || null;
  const selected =
      totals.find((c) => c.id === selectedSpendingCategoryId) ||
      (expenseCats.find((c) => c.id === selectedSpendingCategoryId)
        ? { id: selectedSpendingCategoryId, name: categoryName(selectedSpendingCategoryId), value: 0 }
        : null),
    catRows = selected ? rows.filter((t) => t.categoryId === selected.id) : [],
    catTotal = catRows.reduce((sum, t) => sum + t.amountCents, 0),
    card = catRows
      .filter((t) => t.paymentMethod === "card")
      .reduce((sum, t) => sum + t.amountCents, 0),
    other = catTotal - card,
    cardPct = catTotal ? (card / catTotal) * 100 : 0,
    otherPct = catTotal ? (other / catTotal) * 100 : 0;
  return `<div class="toolbar"><div><div class="section-sub">Distribuição das despesas por categoria e forma de pagamento.</div></div><div class="actions"><label class="period-filter">Mês<select id="spending-m">${Array.from({ length: 12 }, (_, i) => pad2(i + 1))
    .map((m) => `<option value="${m}" ${m === key.slice(5, 7) ? "selected" : ""}>${new Date(2020, Number(m) - 1, 1).toLocaleDateString("pt-BR", { month: "long" })}</option>`)
    .join("")}</select></label><label class="period-filter">Ano<select id="spending-y">${years.map((y) => `<option value="${y}" ${y === key.slice(0, 4) ? "selected" : ""}>${y}</option>`).join("")}</select></label><label class="period-filter">Categoria<select id="spending-cat">${expenseCats.map((c) => `<option value="${c.id}" ${c.id === selectedSpendingCategoryId ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label></div></div>${essentialsHTML(key, rows)}
 <div class="spending-layout"><section class="card spending-card"><div class="section-head"><div><h2>Despesas por categoria</h2><div class="section-sub">${monthName(key)}</div></div></div>${total ? `<div class="donut-and-legend"><div class="donut-wrap"><svg class="donut-chart" viewBox="0 0 220 220" role="img" aria-label="Gráfico de rosca das despesas por categoria">${slices}<circle cx="110" cy="110" r="54" style="fill:var(--white)"/><text x="110" y="105" text-anchor="middle" class="donut-total-label">Total</text><text x="110" y="128" text-anchor="middle" class="donut-total">${money(total)}</text></svg></div><div class="category-legend">${totals.map((c, i) => `<button class="legend-item${c.id === selectedSpendingCategoryId ? " active" : ""}" data-spending-cat="${c.id}"><span class="legend-dot" style="background:${chartColor(c.id)}"></span><span class="legend-name">${esc(c.name)}</span><span class="legend-value">${money(c.value)}</span><span class="legend-percent">${((c.value / total) * 100).toFixed(1).replace(".", ",")}%</span></button>`).join("")}</div></div>` : `<div class="empty">Sem despesas registradas nesta competência.</div>`}</section>
 <section class="card spending-card"><div class="section-head"><div><h2>Detalhe da categoria</h2><div class="section-sub">${selected ? esc(selected.name) : "Selecione uma categoria"}</div></div></div>${selected ? `<div class="selected-total">${money(catTotal)}<span> total no período</span></div><div class="split-bar" role="img" aria-label="${cardPct.toFixed(1)} por cento no cartão e ${otherPct.toFixed(1)} por cento por outras formas"><span class="split-card" style="width:${cardPct}%;background:${chartColor(selected.id)}"></span><span class="split-other" style="width:${otherPct}%;background:${chartColor(selected.id)};opacity:.48"></span></div><div class="payment-breakdown"><div class="payment-row"><span><i class="legend-dot card-dot" style="background:${chartColor(selected.id)}"></i>Cartão de crédito</span><strong>${money(card)} <small>${cardPct.toFixed(1).replace(".", ",")}%</small></strong></div><div class="payment-row"><span><i class="legend-dot other-dot" style="background:${chartColor(selected.id)};opacity:.48"></i>Outras formas</span><strong>${money(other)} <small>${otherPct.toFixed(1).replace(".", ",")}%</small></strong></div></div><div class="section-sub spending-help">Percentuais calculados sobre o total desta categoria no período selecionado.</div>${catRows.length ? `<h2 style="font-size:15px;margin:16px 0 6px">Lançamentos de ${esc(selected.name)}</h2><div class="list-stack cat-tx-list">${[...catRows].sort((a, b) => b.amountCents - a.amountCents).map((t) => `<div class="row-item"><div><div class="row-title">${esc(t.description)}</div><div class="row-meta">${fmtDate(t.entryDate || t.dueDate)} • ${t.paymentMethod === "card" ? "Cartão " + esc(cards.find((c) => c.id === t.cardId)?.name || "") : "Conta"}</div></div><strong class="money">${money(t.amountCents)}</strong></div>`).join("")}</div>` : ""}` : `<div class="empty">Clique em uma categoria do gráfico para ver o detalhamento.</div>`}</section></div>${cardShareHTML(key, rows, totals, total)}`;
}
let transactionsSort = "value-asc";
let txCategoryFilter = "all";
let invoiceSort = "date-asc";
function sortInvoiceItems(items) {
  const by = {
    "date-asc": (a, b) => (a.entryDate || "").localeCompare(b.entryDate || ""),
    "date-desc": (a, b) => (b.entryDate || "").localeCompare(a.entryDate || ""),
    "value-desc": (a, b) => b.amountCents - a.amountCents,
    "value-asc": (a, b) => a.amountCents - b.amountCents,
    "name-asc": (a, b) => (a.description || "").localeCompare(b.description || "", "pt-BR", { sensitivity: "base" }),
    "cat-asc": (a, b) => categoryName(a.categoryId).localeCompare(categoryName(b.categoryId), "pt-BR") || b.amountCents - a.amountCents,
    unchecked: (a, b) => (a.checked ? 1 : 0) - (b.checked ? 1 : 0) || (a.entryDate || "").localeCompare(b.entryDate || ""),
  };
  return [...items].sort(by[invoiceSort] || by["date-asc"]);
}
function txRowHTML(t) {
  return `<tr><td>${fmtDate(t.paymentMethod === "card" ? t.entryDate : t.dueDate || t.entryDate)}</td><td><strong>${esc(t.description)}</strong>${isFixed(t) ? `<span class="badge fixed">${recurLabel(t)}${t.recurrenceId ? " • " + fmtDate(t.dueDate).slice(3) : ""}</span>` : ""}</td><td>${typeLabel(t.type)}</td><td${canInlineEdit(t) ? ` class="inline-edit" data-inline-cat="${t.id}" title="Clique para trocar a categoria"` : ""}>${esc(categoryName(t.categoryId))}</td><td>${t.paymentMethod === "card" ? "Cartão" : isCardPayment(t) ? "Conta → " + esc(cards.find((c) => c.id === t.cardId)?.name || "cartão") : "Conta"}</td><td class="money${canInlineEdit(t) ? " inline-edit" : ""}"${canInlineEdit(t) ? ` data-inline-amount="${t.id}" title="Clique para corrigir o valor"` : ""}>${money(t.amountCents)}</td><td>${t.paymentMethod === "card" && t.installments > 1 && !t.generatedFromCard ? (transactions.filter((x) => x.parentId === t.id).length && transactions.filter((x) => x.parentId === t.id).every((x) => x.status === "paid") ? '<span class="badge green">Parcelas pagas</span>' : '<span class="badge gray">Parcelado</span>') : isCardPayment(t) ? `<span class="badge green">Fatura ${esc(invoiceLabel(t.invoiceKey))}</span>` : isForecast(t) ? `<span class="badge gray">Previsão</span> <button class="small-btn" data-post-tx="${t.id}">Lançar na fatura</button>` : t.paymentMethod === "card" ? (t.status === "paid" ? '<span class="badge green">Fatura paga</span>' : cardItemBadge(t)) : statusBadge(t.status, t)}</td><td><div class="actions">${!isCardPayment(t) && t.paymentMethod !== "card" && t.status !== "paid" ? `<button class="small-btn" data-pay-tx="${t.id}">${t.type === "income" ? "Recebi" : "Paguei"}</button>${t.type === "expense" ? `<button class="small-btn" data-unpaid-tx="${t.id}" data-from-month="${t.postponedTo || monthKey(t.dueDate)}" title="Joga para o mês seguinte, marcada como atrasada">Adiar</button>` : ""}` : ""}${(t.recurring && !t.recurrenceId) || (t.recurrenceId && transactions.find((x) => x.id === t.recurrenceId)?.recurring) ? `<button class="small-btn" data-stop-series="${t.recurrenceId || t.id}" title="Deixa de repetir nos próximos meses">Parar de repetir</button>` : ""}${isCardPayment(t) ? "" : `<button class="small-btn" data-edit-tx="${t.parentId || t.id}"${t.parentId ? ' title="Edita a compra parcelada inteira"' : ""}>Editar</button>`}<button class="small-btn btn-danger" data-delete-tx="${t.parentId || t.id}"${t.parentId ? ' title="Remove a compra parcelada inteira"' : ""}>Remover</button></div></td></tr>`;
}
const txFilters = {
  account: { status: "all", month: "all", year: "all", cat: "all" },
  card: { status: "all", month: "all", year: "all", card: "all", cat: "all" },
};
function cardItemStatus(t) {
  if (isCardPayment(t)) return "paid";
  if (t.status === "paid") return "paid";
  const card = cards.find((c) => c.id === t.cardId),
    inv = card && t.invoiceKey ? buildInvoice(card, t.invoiceKey) : null;
  if (inv && inv.status === "overdue") return "overdue";
  return "pending";
}
function cardItemBadge(t) {
  const st = cardItemStatus(t),
    label = esc(invoiceLabel(t.invoiceKey || monthKey(t.dueDate)));
  return st === "overdue"
    ? `<span class="badge red">Fatura ${label} vencida</span>`
    : `<span class="badge gray">Fatura ${label}</span>`;
}
function accountItemStatus(t) {
  if (t.status === "paid") return "paid";
  if (t.status === "unpaid" || (t.dueDate && t.dueDate < today())) return "overdue";
  return "pending";
}
// Mês/ano: contas pelo vencimento; cartão pelo mês da fatura.
const txPeriod = (t, kind) => (kind === "card" ? t.invoiceKey || monthKey(t.dueDate) : monthKey(t.dueDate || t.entryDate));
function applyTxFilter(items, kind) {
  const f = txFilters[kind],
    statusOf = kind === "card" ? cardItemStatus : accountItemStatus;
  return items.filter((t) => {
    const period = txPeriod(t, kind) || "";
    if (f.card && f.card !== "all" && t.cardId !== f.card) return false;
    if (f.cat && f.cat !== "all" && t.categoryId !== f.cat) return false;
    if (f.status !== "all" && statusOf(t) !== f.status) return false;
    if (f.year !== "all" && period.slice(0, 4) !== f.year) return false;
    if (f.month !== "all" && period.slice(5, 7) !== f.month) return false;
    return true;
  });
}
function txFilterBar(kind, items) {
  const f = txFilters[kind],
    years = [...new Set([...items.map((t) => (txPeriod(t, kind) || "").slice(0, 4)).filter(Boolean), today().slice(0, 4)])].sort().reverse(),
    monthLabel = kind === "card" ? "Mês da fatura" : "Mês de vencimento",
    statuses =
      kind === "card"
        ? [["all", "Todas"], ["paid", "Pago (fatura paga)"], ["pending", "Em aberto"], ["overdue", "Atrasado (fatura vencida)"]]
        : [["all", "Todas"], ["paid", "Pago"], ["pending", "Em aberto (no prazo)"], ["overdue", "Atrasada / não paga"]];
  const cardSel = kind === "card" ? `<label>Cartão<select data-txf="card|card"><option value="all">Todos</option>${cards.map((c) => `<option value="${c.id}" ${f.card === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>` : "";
  const usedCats = new Set(items.map((t) => t.categoryId)),
    catSel = `<label>Categoria<select data-txf="${kind}|cat"><option value="all">Todas</option>${categories.filter((c) => usedCats.has(c.id) || c.id === f.cat).sort((a, b) => a.name.localeCompare(b.name, "pt-BR")).map((c) => `<option value="${c.id}" ${f.cat === c.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label>`;
  return `<div class="dashboard-filter-grid tx-filters${kind === "card" ? " six" : " five"}">${cardSel}${catSel}<label>Situação<select data-txf="${kind}|status">${statuses.map(([v, l]) => `<option value="${v}" ${f.status === v ? "selected" : ""}>${l}</option>`).join("")}</select></label><label>${monthLabel}<select data-txf="${kind}|month"><option value="all">Todos</option>${Array.from({ length: 12 }, (_, i) => pad2(i + 1)).map((m) => `<option value="${m}" ${f.month === m ? "selected" : ""}>${new Date(2020, Number(m) - 1, 1).toLocaleDateString("pt-BR", { month: "long" })}</option>`).join("")}</select></label><label>Ano<select data-txf="${kind}|year"><option value="all">Todos</option>${years.map((y) => `<option value="${y}" ${f.year === y ? "selected" : ""}>${y}</option>`).join("")}</select></label><label>&nbsp;<button class="small-btn" data-txf-clear="${kind}" ${f.status === "all" && f.month === "all" && f.year === "all" && (!f.card || f.card === "all") && (!f.cat || f.cat === "all") ? "disabled" : ""}>Limpar filtros</button></label></div>`;
}
// V1.5.2: quanto do total de despesas do mês é cartão de crédito.
// V2.9: fixos x variáveis x cartão, e essencial x cortável (marcado por categoria).
const ESSENTIAL_DEFAULT = ["moradia", "alimentacao", "saude", "transporte", "financeiro", "fies", "educacao", "contas", "mercado"];
const normName = (s) => (s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
function isEssentialCat(id) {
  const c = categories.find((x) => x.id === id);
  if (!c) return false;
  if (typeof c.essential === "boolean") return c.essential;
  return ESSENTIAL_DEFAULT.includes(normName(c.name));
}
function essentialsHTML(key, rows) {
  const groups = [
    { k: "fixed", title: "Gastos fixos", sub: "Contas que se repetem, pagas pela conta", list: rows.filter((t) => t.paymentMethod !== "card" && isFixed(t)) },
    { k: "var", title: "Gastos variáveis", sub: "Débito, pix e boleto que não se repetem", list: rows.filter((t) => t.paymentMethod !== "card" && !isFixed(t)) },
    { k: "card", title: "Cartão de crédito", sub: "Tudo o que cai na fatura deste mês", list: rows.filter((t) => t.paymentMethod === "card") },
  ];
  const sum = (l) => l.reduce((s, t) => s + t.amountCents, 0),
    total = sum(rows),
    ess = sum(rows.filter((t) => isEssentialCat(t.categoryId))),
    cut = total - ess,
    locked = (t) => (t.installmentNumber || 1) > 1 || (t.generatedFromCard && t.installments > 1) || isFixed(t),
    cuttable = rows.filter((t) => !isEssentialCat(t.categoryId)).sort((a, b) => b.amountCents - a.amountCents),
    pct = (v) => (total ? Math.round((v / total) * 100) : 0) + "%";
  const catBlock = (list) => {
    const by = {};
    for (const t of list) by[t.categoryId] = (by[t.categoryId] || 0) + t.amountCents;
    return Object.entries(by).sort((a, b) => b[1] - a[1]).map(([id, v]) => `<div class="ess-row"><span>${esc(categoryName(id))}</span><button class="ess-tag ${isEssentialCat(id) ? "on" : ""}" data-ess-cat="${id}" title="Clique para trocar">${isEssentialCat(id) ? "Essencial" : "Cortável"}</button><strong class="money">${money(v)}</strong></div>`).join("") || '<div class="empty">Nada neste mês.</div>';
  };
  return `<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>Fixos, variáveis e cartão</h2><div class="section-sub">${monthName(key)} • clique em "Essencial" / "Cortável" para reclassificar a categoria (vale para todos os meses).</div></div></div>
<div class="grid kpis ess-kpis">${groups.map((g) => `<div class="card kpi"><div class="kpi-label">${g.title}</div><div class="kpi-value">${money(sum(g.list))}</div><div class="kpi-foot">${pct(sum(g.list))} das despesas</div></div>`).join("")}<div class="card kpi"><div class="kpi-label">Essencial</div><div class="kpi-value">${money(ess)}</div><div class="kpi-foot">essencial ${pct(ess)} • cortável <strong>${money(cut)}</strong> (${pct(cut)})</div></div></div>
<div class="ess-grid">${groups.map((g) => `<div class="ess-col"><h3>${g.title} <span class="muted">${money(sum(g.list))}</span></h3><div class="section-sub">${g.sub}</div>${catBlock(g.list)}</div>`).join("")}</div>
${cuttable.length ? `<h2 style="font-size:15px;margin:18px 0 4px">Onde dá para cortar</h2><div class="section-sub">Gastos de categorias cortáveis, do maior para o menor. Parcelas e contas fixas já estão contratadas: cortar só vale para os próximos meses (cancelar a assinatura, não fazer a próxima compra).</div><div class="list-stack">${cuttable.slice(0, 12).map((t) => `<div class="row-item"><div><div class="row-title">${esc(t.description)}</div><div class="row-meta">${esc(categoryName(t.categoryId))} • ${t.paymentMethod === "card" ? "Cartão" : isFixed(t) ? "Fixa" : "Variável"}${locked(t) ? " • já comprometido" : " • dá para evitar"}</div></div><strong class="money">${money(t.amountCents)}</strong></div>`).join("")}</div>` : ""}</section>`;
}
function cardShareHTML(key, rows, totals, total) {
  if (!total) return "";
  const CARD = "#B14F5B", OTHER = "#9AA6B2",
    cardTotal = rows.filter((t) => t.paymentMethod === "card").reduce((s, t) => s + t.amountCents, 0),
    otherTotal = total - cardTotal,
    cardPct = (cardTotal / total) * 100,
    income = monthTransactions(key).filter((t) => t.type === "income").reduce((s, t) => s + t.amountCents, 0),
    incomePct = income ? (cardTotal / income) * 100 : null,
    pct = (v) => v.toFixed(1).replace(".", ","),
    r = 76, C = 2 * Math.PI * r, cardLen = (cardTotal / total) * C,
    perCat = totals
      .map((c) => {
        const card = rows.filter((t) => t.categoryId === c.id && t.paymentMethod === "card").reduce((s, t) => s + t.amountCents, 0);
        return { ...c, card, other: c.value - card };
      })
      .sort((a, b) => b.card - a.card || b.value - a.value),
    maxCat = Math.max(1, ...perCat.map((c) => c.value));
  return `<section class="card" style="margin-top:16px"><div class="section-head"><div><h2>Cartão de crédito no total de despesas</h2><div class="section-sub">${monthName(key)} • compras no cartão contam no mês da fatura</div></div></div>
<div class="card-share">
  <div class="donut-wrap"><svg class="donut-chart" viewBox="0 0 220 220" role="img" aria-label="Cartão ${pct(cardPct)} por cento do total de despesas">
    <circle cx="110" cy="110" r="${r}" fill="none" stroke="${OTHER}" stroke-width="34"/>
    ${cardTotal ? `<circle cx="110" cy="110" r="${r}" fill="none" stroke="${CARD}" stroke-width="34" stroke-dasharray="${cardLen.toFixed(2)} ${(C - cardLen).toFixed(2)}" transform="rotate(-90 110 110)"/>` : ""}
    <circle cx="110" cy="110" r="54" style="fill:var(--white)"/>
    <text x="110" y="105" text-anchor="middle" class="donut-total-label">Cartão</text>
    <text x="110" y="128" text-anchor="middle" class="donut-total">${pct(cardPct)}%</text>
  </svg></div>
  <div class="card-share-numbers">
    <div class="payment-row"><span><i class="legend-dot" style="background:${CARD}"></i>Cartão de crédito</span><strong>${money(cardTotal)} <small>${pct(cardPct)}%</small></strong></div>
    <div class="payment-row"><span><i class="legend-dot" style="background:${OTHER}"></i>Outras formas (conta, Pix, boleto)</span><strong>${money(otherTotal)} <small>${pct(100 - cardPct)}%</small></strong></div>
    <div class="payment-row"><span><strong>Total de despesas</strong></span><strong>${money(total)}</strong></div>
    ${incomePct === null ? "" : `<div class="payment-row"><span>Cartão sobre a receita do mês (${money(income)})</span><strong class="${incomePct <= 20 ? "positive" : "negative"}">${pct(incomePct)}% <small>meta 20%</small></strong></div>`}
  </div>
</div>
<h2 style="font-size:15px;margin:18px 0 4px">Cartão por categoria</h2><div class="section-sub">Barra inteira = total da categoria; parte colorida = cartão. Ordenado pelo valor no cartão.</div>
<div class="list-stack" style="margin-top:8px">${perCat
    .map(
      (c) => `<div class="cat-share-row" data-spending-cat="${c.id}" role="button" tabindex="0" title="Ver lançamentos desta categoria"><span class="cat-share-name">${esc(c.name)}</span><div class="cat-share-bar"><span style="width:${(c.card / maxCat) * 100}%;background:${CARD}"></span><span style="width:${(c.other / maxCat) * 100}%;background:${OTHER}"></span></div><span class="cat-share-val"><strong>${money(c.card)}</strong> de ${money(c.value)}</span></div>`,
    )
    .join("")}</div></section>`;
}
function transactionsHTML() {
  const curMonth = monthKey(today()),
    hideFuture = (t, kind) =>
      t.recurrenceId && (t.competence || "") > curMonth && txFilters[kind]?.month === "all" && txFilters[kind]?.year === "all",
    sorters = {
      "value-asc": (a, b) => a.amountCents - b.amountCents,
      "value-desc": (a, b) => b.amountCents - a.amountCents,
      "date-desc": (a, b) => (b.dueDate || "").localeCompare(a.dueDate || ""),
      "date-asc": (a, b) => (a.dueDate || "").localeCompare(b.dueDate || ""),
      "name-asc": (a, b) => (a.description || "").localeCompare(b.description || "", "pt-BR", { sensitivity: "base" }),
      "name-desc": (a, b) => (b.description || "").localeCompare(a.description || "", "pt-BR", { sensitivity: "base" }),
      "cat-asc": (a, b) => categoryName(a.categoryId).localeCompare(categoryName(b.categoryId), "pt-BR", { sensitivity: "base" }) || a.amountCents - b.amountCents,
    },
    catOk = (t) => txCategoryFilter === "all" || t.categoryId === txCategoryFilter,
    sortFn = sorters[transactionsSort] || sorters["value-asc"],
    incomeAll = transactions.filter((t) => t.type === "income" && catOk(t) && !(t.recurrenceId && (t.competence || "") > curMonth)),
    accountAll = transactions.filter((t) => t.type === "expense" && catOk(t) && t.paymentMethod !== "card"),
    // Cartão: mostra cada parcela (cai em uma fatura) em vez da compra-mãe, para o filtro de mês funcionar.
    cardAll = transactions.filter((t) => (isCardItem(t) && catOk(t)) || (isCardPayment(t) && txCategoryFilter === "all")),
    groups = [
      { title: "Receitas", sub: "Salário, renda extra e reembolsos", items: incomeAll, all: incomeAll },
      {
        kind: "account",
        title: "Contas",
        sub: "Despesas pagas por conta bancária: fixas (aluguel, luz, financiamentos) e variáveis. Filtro pelo vencimento.",
        all: accountAll,
        items: applyTxFilter(accountAll.filter((t) => !hideFuture(t, "account")), "account"),
      },
      {
        kind: "card",
        title: "Cartão de crédito",
        sub: "Compras (cada parcela na sua fatura) e pagamentos de fatura. Filtro pelo mês da fatura.",
        all: cardAll,
        items: applyTxFilter(cardAll.filter((t) => !hideFuture(t, "card")), "card"),
      },
    ],
    head = '<thead><tr><th>Data</th><th>Descrição</th><th>Tipo</th><th>Categoria</th><th>Meio</th><th>Valor</th><th>Situação</th><th></th></tr></thead>';
  return `<div class="toolbar"><div><div class="section-sub">Sem filtro de mês, contas fixas mostram até o mês atual. Escolha um mês para ver os meses seguintes.</div></div><div class="actions"><label class="period-filter">Ordenar por<select id="tx-sort"><option value="value-asc" ${transactionsSort === "value-asc" ? "selected" : ""}>Valor (menor → maior)</option><option value="value-desc" ${transactionsSort === "value-desc" ? "selected" : ""}>Valor (maior → menor)</option><option value="date-desc" ${transactionsSort === "date-desc" ? "selected" : ""}>Data (mais recente)</option><option value="date-asc" ${transactionsSort === "date-asc" ? "selected" : ""}>Data (mais antiga)</option><option value="name-asc" ${transactionsSort === "name-asc" ? "selected" : ""}>Nome (A → Z)</option><option value="name-desc" ${transactionsSort === "name-desc" ? "selected" : ""}>Nome (Z → A)</option><option value="cat-asc" ${transactionsSort === "cat-asc" ? "selected" : ""}>Categoria (A → Z)</option></select></label><button class="btn btn-primary" data-open="transaction-dialog">＋ Novo lançamento</button></div></div>${groups
    .map(
      (g) => `<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>${g.title}</h2><div class="section-sub">${g.sub}</div></div><span class="badge gray">${g.items.length} • ${money(g.items.filter((t) => !isForecast(t) && !isCardPayment(t)).reduce((s, t) => s + t.amountCents, 0))}</span></div>${g.kind ? txFilterBar(g.kind, g.all) : ""}<div class="table-wrap"><table>${head}<tbody>${[...g.items].sort(sortFn).map(txRowHTML).join("") || '<tr><td colspan="8" class="empty">Nenhum lançamento com esses filtros.</td></tr>'}</tbody></table></div></section>`,
    )
    .join("")}`;
}
function accountsHTML() {
  return `<div class="toolbar"><div class="section-sub">Cadastre suas contas e informe o saldo inicial real.</div><button class="btn btn-primary" data-open="account-dialog">＋ Nova conta</button></div><div class="grid kpis">${
    accounts
      .map((a) => {
        const logo = bankLogo(a.bank);
        return `<div class="card"><div class="account-brand">${logo ? `<img class="bank-logo" src="${logo}" alt="Logo ${esc(a.bank)}">` : ""}<div><div class="kpi-label">${esc(a.bank || "Banco")}</div><div class="row-title">${esc(a.name)}</div></div></div><div class="kpi-label" style="margin-top:12px">Saldo atual (confirmado)</div><div class="kpi-value">${money(accountBalance(a))}</div>${(() => { const g = boxData().boxes.filter((b) => !b.closed && b.accountId === a.id).reduce((s, b) => s + boxBalance(b), 0); return g ? `<div class="row-meta">fora deste saldo: ${money(g)} em cofrinhos</div>` : ""; })()}<div class="kpi-label">Saldo previsto até o fim do mês</div><div class="kpi-value" style="font-size:18px">${money(accountProjectedBalance(a))}</div>${(() => {
          const pend = transactions.filter((t) => t.accountId === a.id && t.status !== "paid" && (t.dueDate || "") <= today());
          return pend.length
            ? `<div class="notice" style="margin-top:10px">${pend.length} lançamento(s) com data até hoje ainda não confirmado(s). Receita só entra no saldo atual depois de confirmada.</div><div class="list-stack">${pend
                .map(
                  (t) => `<div class="row-item"><div><div class="row-title">${esc(t.description)}</div><div class="row-meta">${typeLabel(t.type)} • ${fmtDate(t.dueDate)}</div></div><div class="actions"><strong class="money">${money(t.amountCents)}</strong><button class="small-btn" data-pay-tx="${t.id}">${t.type === "income" ? "Recebi" : "Paguei"}</button></div></div>`,
                )
                .join("")}</div>`
            : "";
        })()}<div class="actions" style="margin-top:12px"><button class="small-btn" data-edit-account="${a.id}">Editar</button><button class="small-btn" data-fix-balance="${a.id}">Corrigir saldo</button><button class="small-btn btn-danger" data-delete-account="${a.id}">Remover</button></div></div>`;
      })
      .join("") ||
    '<div class="card empty">Nenhuma conta cadastrada. O PFS não presume saldos bancários.</div>'
  }</div>${statementHTML()}`;
}
// V2.8: extrato por conta, mês a mês, com saldo linha a linha (só o que foi confirmado entra no saldo).
let stmtAccount = null, stmtMonth = null;
function statementRows(a) {
  const fixes = a.balanceFixes || [],
    rows = transactions
      .filter((t) => t.accountId === a.id && t.status === "paid" && !t.fromBoxId && (t.type === "income" || t.type === "expense" || t.type === "card_payment"))
      .map((t) => ({
        id: t.id,
        date: t.paidAt || t.dueDate || t.entryDate || "",
        desc: t.type === "card_payment" ? `Pagamento fatura ${cards.find((c) => c.id === t.cardId)?.name || ""} ${t.invoiceKey ? invoiceLabel(t.invoiceKey) : ""}`.trim() : t.description,
        cat: t.type === "card_payment" ? "Fatura de cartão" : categoryName(t.categoryId),
        v: t.type === "income" ? t.amountCents : -t.amountCents,
      }));
  rows.push(...boxStatementRows(a.id));
  for (const f of fixes) rows.push({ id: "fix" + f.date, date: f.date, desc: "Correção de saldo (ajuste manual)", cat: "Ajuste", v: f.diffCents, fix: true });
  rows.sort((x, y) => x.date.localeCompare(y.date) || (y.v > 0) - (x.v > 0));
  const start = (a.openingBalanceCents || 0) - fixes.reduce((s, f) => s + f.diffCents, 0);
  let bal = start;
  for (const r of rows) r.bal = bal += r.v;
  return { start, rows };
}
function statementHTML() {
  if (!accounts.length) return "";
  if (!accounts.some((a) => a.id === stmtAccount)) stmtAccount = accounts[0].id;
  const k = stmtMonth || monthKey(today()), a = accounts.find((x) => x.id === stmtAccount),
    { start, rows } = statementRows(a),
    before = rows.filter((r) => r.date.slice(0, 7) < k),
    inMonth = rows.filter((r) => r.date.slice(0, 7) === k),
    open = before.length ? before[before.length - 1].bal : start,
    ins = inMonth.filter((r) => r.v > 0).reduce((s, r) => s + r.v, 0),
    outs = inMonth.filter((r) => r.v < 0).reduce((s, r) => s - r.v, 0),
    close = open + ins - outs,
    pending = transactions
      .filter((t) => t.accountId === a.id && t.status !== "paid" && (t.type === "income" || t.type === "expense") && (t.status === "unpaid" ? (t.postponedTo || monthKey(t.dueDate)) : monthKey(t.dueDate || "")) === k)
      .sort((x, y) => (x.dueDate || "").localeCompare(y.dueDate || ""));
  return `<section class="card" style="margin-top:16px"><div class="section-head"><div><h2>Extrato</h2><div class="section-sub">Só o que você confirmou (Paguei / Recebi) entra no saldo. A data é a do pagamento.</div></div><div class="actions"><label class="period-filter">Conta<select id="stmt-account">${accounts.map((x) => `<option value="${x.id}" ${x.id === a.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></label><div class="resumo-nav"><button class="icon-btn" data-stmt-month="-1" aria-label="Mês anterior">‹</button><strong>${invoiceLabel(k)}</strong><button class="icon-btn" data-stmt-month="1" aria-label="Próximo mês">›</button></div></div></div>
<div class="card-summary stmt-sum"><div><span>Saldo no início do mês</span><strong>${money(open)}</strong></div><div><span>Entradas</span><strong class="positive">${money(ins)}</strong></div><div><span>Saídas</span><strong class="negative">${money(outs)}</strong></div><div><span>Saldo no fim do mês</span><strong>${money(close)}</strong></div></div>
<div class="table-wrap" style="margin-top:12px"><table><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Valor</th><th>Saldo</th></tr></thead><tbody>${inMonth
    .map((r) => `<tr${r.fix ? ' class="muted"' : ""}><td>${fmtDate(r.date)}</td><td><strong>${esc(r.desc)}</strong></td><td>${esc(r.cat)}</td><td class="money ${r.v < 0 ? "negative" : "positive"}">${r.v < 0 ? "−" : "+"}${money(Math.abs(r.v))}</td><td class="money ${r.bal < 0 ? "negative" : ""}">${money(r.bal)}</td></tr>`)
    .join("") || `<tr><td colspan="5" class="empty">Nenhum lançamento confirmado em ${monthName(k)}.</td></tr>`}</tbody></table></div>
${pending.length ? `<h2 style="font-size:15px;margin:16px 0 4px">Ainda não confirmados neste mês</h2><div class="section-sub">Não entram no saldo até você marcar Paguei / Recebi.</div><div class="list-stack">${pending.map((t) => `<div class="row-item"><div><div class="row-title">${esc(t.description)}</div><div class="row-meta">${typeLabel(t.type)} • ${fmtDate(t.dueDate)}${t.status === "unpaid" ? " • atrasada" : ""}</div></div><div class="actions"><strong class="money ${t.type === "income" ? "positive" : "negative"}">${t.type === "income" ? "+" : "−"}${money(t.amountCents)}</strong><button class="small-btn" data-pay-tx="${t.id}">${t.type === "income" ? "Recebi" : "Paguei"}</button></div></div>`).join("")}</div>` : ""}</section>`;
}
function bankLogo(bank) {
  const key = String(bank || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  return key.includes("nubank")
    ? "assets/nubank.png"
    : key.includes("itau")
      ? "assets/itau.png"
      : "";
}
// V2.2: mostra de onde vem o "limite utilizado", fatura por fatura.
function limitExplainHTML(c) {
  const b = cardUsedBreakdown(c.id),
    invs = cardInvoiceKeys(c.id)
      .map((k) => buildInvoice(c, k, null, true))
      .filter((i) => i.outstanding > 0);
  const rows = invs.map((i) => `<div class="stat-line"><span>Fatura ${esc(invoiceLabel(i.key))} ${invoiceBadge(i.status)}</span><strong>${money(i.outstanding)}</strong></div>`).join("");
  const warn = b.mode === "legacy"
    ? `<div class="notice red" style="margin:8px 0">Este cartão usa o ajuste antigo (${b.delta > 0 ? "+" : "−"}${money(Math.abs(b.delta))}, feito em ${fmtDate(c.calibratedAt)}). Ele conta em dobro as compras antigas cadastradas depois do ajuste. Toque em <strong>Ajustar pelo banco</strong> de novo com o disponível de hoje para corrigir.</div>`
    : "";
  const tail = b.mode === "bank"
    ? `<div class="stat-line"><span>Utilizado no banco em ${fmtDate(c.calibratedAt)}</span><strong>${money(b.bank)}</strong></div><div class="stat-line"><span>Compras − pagamentos lançados depois</span><strong>${b.delta >= 0 ? "+" : "−"}${money(Math.abs(b.delta))}</strong></div>`
    : b.mode === "legacy"
      ? `<div class="stat-line"><span>Ajuste antigo</span><strong>${b.delta >= 0 ? "+" : "−"}${money(Math.abs(b.delta))}</strong></div>`
      : "";
  return `${warn}<details class="limit-explain"><summary>Como o utilizado é calculado</summary>${b.mode === "bank" ? '<div class="row-meta" style="margin:6px 0">Partimos do número do banco no dia do ajuste. As faturas abaixo são só para conferência.</div>' : '<div class="row-meta" style="margin:6px 0">Soma do que está em aberto em cada fatura (inclui parcelas futuras, como o banco faz). Fatura antiga que você já pagou no banco mas não registrou aqui conta como em aberto.</div>'}${rows || '<div class="row-meta">Nenhuma fatura em aberto.</div>'}${b.mode !== "bank" ? `<div class="stat-line"><span>Soma das faturas</span><strong>${money(b.entries)}</strong></div>` : ""}${tail}<div class="stat-line"><span><strong>Limite utilizado</strong></span><strong>${money(b.used)}</strong></div></details>`;
}
function cardsHTML() {
  const totalSpend = cards.reduce((sum, c) => sum + cardUsedCents(c.id), 0);
  return `<div class="toolbar"><div class="section-sub">Cadastre e gerencie seus cartões. Limite disponível é uma estimativa com base nas compras registradas no PFS.</div><button class="btn btn-primary" data-open="card-dialog">＋ Novo cartão</button></div>
 ${
   cards.length
     ? `<div class="grid kpis">${cards
         .map((c) => {
           const spent = cardUsedCents(c.id);
           const available = (c.limitCents || 0) - spent;
           const logo = bankLogo(c.bank);
           return `<div class="card"><div class="account-brand">${logo ? `<img class="bank-logo" src="${logo}" alt="Logo ${esc(c.bank)}">` : ""}<div><div class="kpi-label">${esc(c.bank || "Instituição")}</div><div class="row-title">${esc(c.name)}</div></div></div><div class="card-info-big"><div class="kpi-foot">Limite total: <strong>${money(c.limitCents || 0)}</strong></div><div class="kpi-foot">Limite utilizado: <strong>${money(spent)}</strong></div><div class="kpi-foot">Disponível estimado: <strong>${money(available)}</strong></div>${(() => {
             const open = buildInvoice(c, currentInvoiceKey(c)),
               closed = allInvoices().filter((i) => i.card.id === c.id && (i.status === "closed" || i.status === "overdue"));
             return `<div class="kpi-foot navable" data-nav="invoices" data-nav-card="${c.id}" data-nav-key="${open.key}" title="Abrir esta fatura" style="border-top:1px solid var(--line);padding-top:8px">Fatura atual (aberta): <strong>${money(open.outstanding)}</strong> <span style="font-size:12px;color:var(--slate)">• fecha ${fmtDate(open.closing).slice(0, 5)}, vence ${fmtDate(open.due).slice(0, 5)}</span></div>${closed
               .map(
                 (i) => `<div class="kpi-foot navable" data-nav="invoices" data-nav-card="${c.id}" data-nav-key="${i.key}" title="Abrir esta fatura" style="color:${i.status === "overdue" ? "#b82d2d" : "var(--ink)"}">Fatura fechada ${i.status === "overdue" ? "vencida" : "a pagar"}: <strong>${money(i.outstanding)}</strong> <span style="font-size:12px;color:var(--slate)">• vence ${fmtDate(i.due).slice(0, 5)}</span></div>`,
               )
               .join("")}`;
           })()}${limitExplainHTML(c)}<div class="kpi-foot">Fecha dia <strong>${c.closingDay || "—"}</strong> • Vence dia <strong>${c.dueDay || "—"}</strong></div></div><div class="actions" style="margin-top:12px"><button class="small-btn" data-edit-card="${c.id}">Editar</button><button class="small-btn" data-calibrate-card="${c.id}">Ajustar pelo banco</button>${c.usedOffsetCents || c.calAt ? `<button class="small-btn" data-uncalibrate-card="${c.id}">Remover ajuste</button>` : ""}<button class="small-btn btn-danger" data-delete-card="${c.id}">Excluir</button></div></div>`;
         })
         .join("")}</div>`
     : '<div class="card empty">Nenhum cartão cadastrado. Clique em “Novo cartão” para começar.</div>'
 }
 ${cardPurchasesHTML()}`;
}
// V2.3.3: compras registradas no cartão com filtros e as faturas de cada parcela.
const cpFilter = { card: "all", year: "all", month: "all", kind: "all" };
function cardPurchasesHTML() {
  const short = (k) => (k ? new Date(k + "-02T12:00:00").toLocaleDateString("pt-BR", { month: "short", year: "2-digit" }).replace(". de ", "/").replace(".", "") : "—"),
    base = transactions.filter((t) => t.type === "expense" && t.paymentMethod === "card" && !t.generatedFromCard),
    rows = base.map((t) => {
      const parts = t.installments > 1 ? transactions.filter((x) => x.parentId === t.id).sort((a, b) => (a.installmentNumber || 0) - (b.installmentNumber || 0)) : [t],
        keys = parts.map((x) => x.invoiceKey).filter(Boolean),
        open = parts.filter((x) => x.status !== "paid"),
        cur = monthKey(today());
      return { t, parts, first: keys[0], last: keys.at(-1), open, openSum: open.reduce((s, x) => s + x.amountCents, 0), future: (t.entryDate || "") > today(), futureInv: keys.filter((k) => k > cur).length };
    }),
    years = [...new Set(base.map((t) => (t.entryDate || "").slice(0, 4)).filter(Boolean))].sort().reverse(),
    f = cpFilter,
    shown = rows
      .filter((r) => (f.card === "all" || r.t.cardId === f.card) && (f.year === "all" || (r.t.entryDate || "").startsWith(f.year)) && (f.month === "all" || (r.t.entryDate || "").slice(5, 7) === f.month))
      .filter((r) => f.kind === "all" || (f.kind === "inst" ? r.t.installments > 1 : f.kind === "open" ? r.openSum > 0 : f.kind === "futuredate" ? r.future : r.futureInv > 0))
      .sort((a, b) => (b.t.entryDate || "").localeCompare(a.t.entryDate || "")),
    futureDated = rows.filter((r) => r.future).length,
    total = shown.reduce((s, r) => s + (r.t.originalAmountCents || r.t.amountCents), 0),
    openTotal = shown.reduce((s, r) => s + r.openSum, 0),
    sel = (name, opts, val) => `<select data-cpf="${name}">${opts.map(([v, l]) => `<option value="${v}" ${val === v ? "selected" : ""}>${l}</option>`).join("")}</select>`;
  return `<section class="card" style="margin-top:16px"><div class="section-head"><div><h2>Compras registradas no cartão</h2><div class="section-sub">Mês e ano pela data da compra. A coluna Faturas mostra em quais faturas cada compra (ou parcela) cai.</div></div><span class="badge gray">${shown.length} compra(s) • ${money(total)} • em aberto ${money(openTotal)}</span></div>
${futureDated ? `<div class="notice">${futureDated} compra(s) com <strong>data no futuro</strong>. Normalmente é erro de digitação na data. Use "Mostrar: Data no futuro" para ver quais são.</div>` : ""}
<div class="dashboard-filter-grid tx-filters five"><label>Cartão${sel("card", [["all", "Todos"], ...cards.map((c) => [c.id, esc(c.name)])], f.card)}</label><label>Ano${sel("year", [["all", "Todos"], ...years.map((y) => [y, y])], f.year)}</label><label>Mês${sel("month", [["all", "Todos"], ...Array.from({ length: 12 }, (_, i) => [pad2(i + 1), new Date(2020, i, 1).toLocaleDateString("pt-BR", { month: "long" })])], f.month)}</label><label>Mostrar${sel("kind", [["all", "Todas"], ["inst", "Só parceladas"], ["futureinv", "Caem em faturas futuras"], ["open", "Com valor em aberto"], ["futuredate", "Data no futuro"]], f.kind)}</label><label>&nbsp;<button class="small-btn" data-cpf-clear ${Object.values(f).every((v) => v === "all") ? "disabled" : ""}>Limpar filtros</button></label></div>
<div class="table-wrap"><table><thead><tr><th>Data da compra</th><th>Cartão</th><th>Descrição</th><th>Valor total</th><th>Parcelas</th><th>Faturas</th><th>Em aberto</th><th></th></tr></thead><tbody>${
    shown
      .map(
        (r) => `<tr><td>${fmtDate(r.t.entryDate)}${r.future ? ' <span class="badge yellow">futura</span>' : ""}</td><td>${esc(cards.find((c) => c.id === r.t.cardId)?.name || "—")}</td><td><strong>${esc(r.t.description)}</strong><div class="row-meta">${esc(categoryName(r.t.categoryId))}</div></td><td class="money">${money(r.t.originalAmountCents || r.t.amountCents)}</td><td>${r.t.installments || 1}x${r.t.installments > 1 ? ` de ${money(r.parts[0]?.amountCents || 0)}` : ""}</td><td>${r.first === r.last ? short(r.first) : `${short(r.first)} → ${short(r.last)}`}${r.futureInv && r.t.installments > 1 ? `<div class="row-meta">${r.futureInv} parcela(s) em faturas futuras</div>` : ""}</td><td class="money">${r.openSum ? money(r.openSum) + (r.t.installments > 1 ? `<div class="row-meta">${r.open.length} parcela(s)</div>` : "") : '<span class="badge green">Pago</span>'}</td><td><div class="actions"><button class="small-btn" data-edit-tx="${r.t.id}">Editar</button><button class="small-btn btn-danger" data-delete-tx="${r.t.id}">Remover</button></div></td></tr>`,
      )
      .join("") || '<tr><td colspan="8" class="empty">Nenhuma compra com esses filtros.</td></tr>'
  }</tbody></table></div></section>`;
}

function invoicesHTML() {
  if (!cards.length)
    return '<div class="card empty">Cadastre um cartão (com dia de fechamento e vencimento) na aba Cartões para ver as faturas.</div>';
  if (!cards.some((c) => c.id === selectedInvoiceCard)) {
    selectedInvoiceCard = cards[0].id;
    selectedInvoiceKey = null;
  }
  const card = cards.find((c) => c.id === selectedInvoiceCard),
    now = today(),
    openKey = currentInvoiceKey(card);
  if (!selectedInvoiceKey) selectedInvoiceKey = openKey;

  // 1) Teto de gasto por cartão sobre a fatura aberta
  const budgetRows = cards.map((c) => {
    const key = currentInvoiceKey(c),
      inv = buildInvoice(c, key),
      oldInstallments = inv.items
        .filter((t) => t.generatedFromCard && (t.installmentNumber || 1) > 1)
        .reduce((s, t) => s + t.amountCents, 0),
      newSpend = inv.total - oldInstallments,
      budget = cardBudget(c, key),
      left = budget - inv.total,
      days = Math.max(1, daysBetween(now, inv.closing)),
      perDay = left > 0 ? Math.floor(left / days) : 0,
      pct = budget ? Math.min(100, (inv.total / budget) * 100) : 0,
      color = !budget ? "#9AA6B2" : inv.total <= budget * 0.8 ? "#91C483" : inv.total <= budget ? "#E0B600" : "#FF6464";
    return { c, key, inv, oldInstallments, newSpend, budget, left, days, perDay, pct, color };
  });
  const totBudget = budgetRows.reduce((s, r) => s + r.budget, 0),
    totOpen = budgetRows.reduce((s, r) => s + r.inv.total, 0);

  // 2) Parcelas já comprometidas nas próximas faturas (depois da aberta)
  const horizon = 6,
    firstFuture = shiftMonth(cards.map(currentInvoiceKey).sort()[0], 1),
    future = Array.from({ length: horizon }, (_, i) => {
      const key = shiftMonth(firstFuture, i),
        values = cards.map((c) => (key > currentInvoiceKey(c) ? buildInvoice(c, key).outstanding : 0));
      return { label: invoiceLabel(key), value: values.reduce((a, b) => a + b, 0) };
    }),
    futureTotal = future.reduce((s, f) => s + f.value, 0),
    futureMax = Math.max(1, ...future.map((f) => f.value)),
    closedOpen = allInvoices().filter((inv) => inv.status === "closed" || inv.status === "overdue"),
    closedOpenTotal = closedOpen.reduce((s, inv) => s + inv.outstanding, 0);

  // 3) Linha do tempo do cartão selecionado
  const keys = [...new Set([...cardInvoiceKeys(card.id), ...Array.from({ length: 10 }, (_, i) => shiftMonth(openKey, i - 3))])].sort(),
    timeline = keys.map((k) => buildInvoice(card, k)).filter((inv) => inv.status !== "empty" || inv.key === openKey);
  if (!keys.includes(selectedInvoiceKey)) selectedInvoiceKey = openKey;
  const sel = buildInvoice(card, selectedInvoiceKey);

  return `<div class="toolbar"><div class="section-sub">Compras entram na fatura pelo dia de fechamento do cartão. Pagar a fatura debita a conta escolhida e quita as compras dela.</div><button class="btn btn-primary" data-open="transaction-dialog">＋ Nova compra</button></div>
<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>Teto de gasto na fatura aberta</h2><div class="section-sub">Defina quanto aceita gastar por fatura em cada cartão. Parcelas de compras antigas já contam contra o teto.</div></div><div class="kpi-value" style="margin:0">${money(totOpen)} <span class="muted" style="font-size:13px;font-weight:400">/ ${totBudget ? money(totBudget) : "sem teto"}</span></div></div>
<div class="table-wrap"><table><thead><tr><th>Cartão</th><th>Fatura aberta</th><th>Fecha em</th><th>Gasto</th><th>Teto</th><th>Pode gastar</th><th>Por dia até fechar</th><th></th></tr></thead><tbody>${budgetRows
    .map(
      (r) => `<tr><td><strong>${esc(r.c.name)}</strong>${cardHasCycle(r.c) ? "" : '<div class="row-meta" style="color:#b82d2d">Sem fechamento/vencimento</div>'}</td><td>${invoiceLabel(r.key)}<div class="row-meta">vence ${fmtDate(r.inv.due)}</div></td><td>${fmtDate(r.inv.closing)}<div class="row-meta">${r.days} dia(s)</div></td><td class="money">${money(r.inv.total)}<div class="row-meta">${money(r.newSpend)} novas • ${money(r.oldInstallments)} parcelas antigas</div>${r.inv.paid ? `<div class="row-meta positive">Já abatido: ${money(r.inv.paid)} • falta ${money(r.inv.outstanding)}</div>` : ""}<div class="ratio-track" style="margin-top:6px"><span style="width:${r.pct}%;background:${r.color}"></span></div></td><td><input class="budget-input" data-money data-card-budget="${r.c.id}" value="${r.budget ? maskBRL(String(r.budget)) : ""}" placeholder="0,00" inputmode="numeric" style="width:110px"></td><td class="money ${r.budget ? (r.left >= 0 ? "positive" : "negative") : ""}">${r.budget ? money(r.left) : "—"}</td><td class="money"><strong>${r.budget ? money(r.perDay) : "—"}</strong></td><td><div class="actions"><button class="small-btn" data-save-budget="${r.c.id}">Salvar teto</button><button class="small-btn" data-pay-invoice="${r.c.id}|${r.key}">Abater valor</button></div></td></tr>`,
    )
    .join("")}</tbody></table></div></section>
${budgetMonthsHTML()}<div class="grid kpis">
<div class="card kpi"><div class="kpi-label">Faturas abertas (todos os cartões)</div><div class="kpi-value">${money(totOpen)}</div><div class="kpi-foot">Ainda recebendo compras</div><div class="kpi-accent"></div></div>
<div class="card kpi ${closedOpenTotal ? "red" : "green"}"><div class="kpi-label">Fechadas a pagar / vencidas</div><div class="kpi-value ${closedOpenTotal ? "negative" : ""}">${money(closedOpenTotal)}</div><div class="kpi-foot">${closedOpen.length} fatura(s)</div><div class="kpi-accent"></div></div>
<div class="card kpi yellow"><div class="kpi-label">Já comprometido nas próximas ${horizon} faturas</div><div class="kpi-value">${money(futureTotal)}</div><div class="kpi-foot">Parcelas que você já deve, sem nenhuma compra nova</div><div class="kpi-accent"></div></div>
<div class="card kpi navable" data-nav="cards" title="Abrir cartões"><div class="kpi-label">Limite utilizado estimado</div><div class="kpi-value">${money(cards.reduce((s, c) => s + cardUsedCents(c.id), 0))}</div><div class="kpi-foot">de ${money(cards.reduce((s, c) => s + (c.limitCents || 0), 0))} de limite total</div><div class="kpi-accent"></div></div></div>
<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>Parcelas comprometidas por mês</h2><div class="section-sub">Soma de todos os cartões, por mês de vencimento</div></div></div><div class="list-stack">${future
    .map(
      (f) => `<div class="stat-line"><span style="min-width:150px">${esc(f.label)}</span><div class="ratio-track" style="flex:1;margin:0 14px"><span style="width:${(f.value / futureMax) * 100}%;background:#566575"></span></div><strong class="money">${money(f.value)}</strong></div>`,
    )
    .join("")}</div></section>
<div class="grid two-col inv-grid"><section class="card"><div class="section-head"><div><h2>Faturas</h2><div class="section-sub">Clique em uma fatura para ver as compras</div></div><label class="period-filter">Cartão<select id="invoice-card">${cards.map((c) => `<option value="${c.id}" ${c.id === card.id ? "selected" : ""}>${esc(c.name)}</option>`).join("")}</select></label></div>
<div class="table-wrap"><table><thead><tr><th>Fatura</th><th>Fecha</th><th>Vence</th><th>Total</th><th>Em aberto</th><th>Situação</th></tr></thead><tbody>${timeline
    .map(
      (inv) => `<tr class="invoice-row${inv.key === sel.key ? " selected" : ""}" data-invoice-key="${inv.key}" style="cursor:pointer${inv.key === sel.key ? ";background:#eef1f5" : ""}"><td><strong>${invoiceLabel(inv.key)}</strong>${inv.key === openKey ? '<div class="row-meta">atual</div>' : ""}</td><td>${fmtDate(inv.closing)}</td><td>${fmtDate(inv.due)}</td><td class="money">${money(inv.total)}</td><td class="money">${money(inv.outstanding)}</td><td>${invoiceBadge(inv.status)}</td></tr>`,
    )
    .join("")}</tbody></table></div></section>
<section class="card"><div class="section-head"><div><h2>Fatura ${esc(card.name)} • ${invoiceLabel(sel.key)}</h2><div class="section-sub">Fecha ${fmtDate(sel.closing)} • vence ${fmtDate(sel.due)}</div></div>${invoiceBadge(sel.status)}</div>
<div class="card-summary"><div><span>Total</span><strong>${money(sel.total)}</strong></div><div><span>Pago</span><strong>${money(sel.paid)}</strong></div><div><span>Em aberto</span><strong>${money(sel.outstanding)}</strong></div></div>
${sel.outstanding > 0 ? `<div style="margin:12px 0"><button class="btn btn-primary" data-pay-invoice="${card.id}|${sel.key}">${sel.status === "open" || sel.status === "future" ? "Abater / adiantar valor" : "Pagar fatura"}</button>${sel.status === "open" ? ' <span class="row-meta">A fatura ainda está aberta: o valor pago agora é abatido dela e libera limite.</span>' : ""}</div>` : ""}
${(() => {
    const checked = sel.items.filter((t) => t.checked),
      checkedSum = checked.reduce((s, t) => s + t.amountCents, 0);
    return `<div class="toolbar" style="margin:12px 0 6px"><div class="section-sub"><strong>Conferência:</strong> ${checked.length} de ${sel.items.length} itens • ${money(checkedSum)} de ${money(sel.total)}${sel.items.length && checked.length === sel.items.length ? ' <span class="badge green">Tudo conferido</span>' : ""}</div><label class="period-filter inv-sort">Ordenar<select id="inv-sort">${[["date-asc", "Data (mais antiga)"], ["date-desc", "Data (mais recente)"], ["value-desc", "Valor (maior → menor)"], ["value-asc", "Valor (menor → maior)"], ["name-asc", "Nome (A → Z)"], ["cat-asc", "Categoria (A → Z)"], ["unchecked", "Não conferidos primeiro"]].map(([v, l]) => `<option value="${v}" ${invoiceSort === v ? "selected" : ""}>${l}</option>`).join("")}</select></label><button class="small-btn" data-uncheck-all="${card.id}|${sel.key}" ${checked.length ? "" : "disabled"}>Desmarcar todos</button></div>`;
  })()}
<div class="table-wrap"><table class="inv-table"><thead><tr><th style="width:40px">Ok</th><th>Data</th><th>Compra</th><th>Categoria</th><th>Valor</th><th></th></tr></thead><tbody>${
    sortInvoiceItems(sel.items)
      .map(
        (t) => `<tr${t.checked ? ' style="background:#f1f8ee"' : ""}><td><input type="checkbox" class="check-tx" data-check-tx="${t.id}" ${t.checked ? "checked" : ""} aria-label="Conferido: ${esc(t.description)}"></td><td>${fmtDate(t.entryDate)}</td><td><strong>${esc(t.description)}</strong>${t.postedToInvoice ? ' <span class="badge fixed">Assinatura lançada</span>' : ""}</td><td>${esc(categoryName(t.categoryId))}</td><td class="money">${money(t.amountCents)}</td><td>${t.postedToInvoice && t.status !== "paid" ? `<button class="small-btn" data-unpost-tx="${t.id}">Voltar a previsão</button>` : ""}</td></tr>`,
      )
      .join("") || '<tr><td colspan="6" class="empty">Nenhuma compra nesta fatura.</td></tr>'
  }</tbody></table></div>
${(() => {
    const subs = transactions.filter((t) => t.recurring && !t.recurrenceId && t.cardId === card.id && t.paymentMethod === "card" && isSubscriptionCategory(t.categoryId));
    if (!subs.length) return "";
    return `<h2 style="font-size:15px;margin-top:16px">Assinaturas deste cartão</h2><div class="section-sub">Primeira cobrança conta na fatura; os meses seguintes ficam como previsão até você lançar.</div><div class="list-stack">${subs
      .map((s) => {
        const next = transactions
          .filter((x) => x.recurrenceId === s.id && isForecast(x))
          .sort((a, b) => (a.invoiceKey || "").localeCompare(b.invoiceKey || ""))[0];
        return `<div class="row-item"><div><div class="row-title">${esc(s.description)}</div><div class="row-meta">Início na fatura ${esc(invoiceLabel(s.invoiceKey))}${next ? ` • próxima prevista: fatura ${esc(invoiceLabel(next.invoiceKey))}` : ""}</div></div><strong class="money">${money(s.amountCents)}/mês</strong></div>`;
      })
      .join("")}</div>`;
  })()}
${sel.forecasts.length ? `<h2 style="font-size:15px;margin-top:16px">Assinaturas previstas <span class="badge gray">não somam na fatura</span></h2><div class="section-sub">Quando a cobrança aparecer na fatura do banco, clique em "Lançar na fatura". Ajuste o valor antes, se mudou.</div><div class="list-stack">${sel.forecasts
    .map(
      (t) => `<div class="row-item"><div><div class="row-title">${esc(t.description)}</div><div class="row-meta">Previsão • ${fmtDate(t.entryDate)}</div></div><div class="actions"><strong class="money muted">${money(t.amountCents)}</strong><button class="small-btn" data-edit-tx="${t.id}">Ajustar valor</button><button class="small-btn" data-post-tx="${t.id}">Lançar na fatura</button></div></div>`,
    )
    .join("")}</div>` : ""}
${sel.payments.length ? `<h2 style="font-size:15px;margin-top:16px">Pagamentos e abatimentos</h2><div class="list-stack">${sel.payments
    .map(
      (p) => `<div class="row-item"><div><div class="row-title">${fmtDate(p.entryDate)} • ${esc(accounts.find((a) => a.id === p.accountId)?.name || "Conta removida")}</div></div><div class="actions"><strong class="money">${money(p.amountCents)}</strong>${p.settlesInvoice ? `<span class="badge green">Quitou a fatura</span><button class="small-btn" data-settle-pay="${p.id}">Não quitou</button>` : sel.outstanding > 0 && sel.status !== "open" && sel.status !== "future" ? `<button class="small-btn" data-settle-pay="${p.id}" title="Use se você pagou a fatura inteira no banco e o total do PFS ficou diferente">Quitou a fatura</button>` : ""}<button class="small-btn btn-danger" data-delete-tx="${p.id}">Desfazer</button></div></div>`,
    )
    .join("")}</div>` : ""}
</section></div>`;
}
function budgetHTML() {
  const keys = [...new Set(transactions.map((t) => t.competence))]
    .sort()
    .reverse();
  return `<section class="card"><h2>Orçamento por competência</h2><div class="section-sub">Comparação inicial baseada nos lançamentos registrados. Metas orçamentárias por categoria serão adicionadas na próxima iteração.</div>${
    keys.length
      ? keys
          .map((k) => {
            const arr = monthTransactions(k, true),
              inc = arr
                .filter((t) => t.type === "income")
                .reduce((s, t) => s + t.amountCents, 0),
              exp = arr
                .filter((t) => t.type === "expense")
                .reduce((s, t) => s + t.amountCents, 0);
            const fixed = arr
              .filter((t) => t.type === "expense" && isFixed(t))
              .reduce((s, t) => s + t.amountCents, 0);
            return `<div class="stat-line clickable" data-dash-goto="${k}" title="Abrir este mês no Dashboard"><strong style="min-width:170px">${monthName(k)}${k > monthKey(today()) ? ' <span class="badge gray">previsto</span>' : ""}</strong><span class="positive">Receitas ${money(inc)}</span><span>Fixas ${money(fixed)}</span><span class="negative">Despesas ${money(exp)}</span><strong>${money(inc - exp)}</strong></div>`;
          })
          .join("")
      : '<div class="empty">Ainda não há lançamentos para consolidar.</div>'
  }</section>`;
}
// V2.2: parcela vencida (mês anterior ao atual) e não paga vale o valor de atraso.
function fiesIsLate(x) {
  return !x.paid && monthKey(x.dueDate) < monthKey(today());
}
function fiesAmount(x) {
  if (x.paid && x.paidCents) return x.paidCents;
  if (x.customAmountCents) return x.customAmountCents;
  return fiesIsLate(x) && x.lateAmountCents ? x.lateAmountCents : x.amountCents || 0;
}
// Mês em que a parcela entra nas contas: o programado, ou o do vencimento.
const fiesMonth = (x) => x.payMonth || monthKey(x.dueDate);
function fiesInstallmentPaidCents(x) {
  return Math.min(
    fiesAmount(x),
    Math.max(x.paid ? fiesAmount(x) : 0, x.categoryPaidCents || 0),
  );
}
function fiesIsPaid(x) {
  return !!x.paid || fiesInstallmentPaidCents(x) >= fiesAmount(x);
}
function allocateFiesPayment(amount, schedule) {
  let remaining = amount;
  const updated = [];
  for (const x of [...schedule]
    .filter((x) => !x.paid)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))) {
    if (remaining <= 0) break;
    const current = Math.min(fiesAmount(x), x.categoryPaidCents || 0),
      capacity = fiesAmount(x) - current,
      part = Math.min(remaining, capacity);
    if (part <= 0) continue;
    x.categoryPaidCents = current + part;
    x.categoryPaidAt = x.categoryPaidCents >= fiesAmount(x) ? today() : null;
    remaining -= part;
    updated.push(x);
  }
  return { updated, remaining, allocated: amount - remaining };
}
function fiesPaymentTotals() {
  const category = categories.find(
      (c) =>
        c.type === "expense" && c.name.toLocaleLowerCase("pt-BR") === "fies",
    ),
    recorded = category
      ? transactions
          .filter(
            (t) =>
              t.type === "expense" &&
              t.categoryId === category.id &&
              t.status === "paid" &&
              !(
                t.paymentMethod === "card" &&
                t.installments > 1 &&
                !t.generatedFromCard
              ),
          )
          .reduce((sum, t) => sum + t.amountCents, 0)
      : 0,
    allocated = fies.reduce((sum, x) => sum + (x.categoryPaidCents || 0), 0);
  return { recorded, allocated, difference: recorded - allocated };
}
function goalAllocationTotals() {
  const cat = categories.find(
      (c) =>
        c.type === "expense" && c.name.toLocaleLowerCase("pt-BR") === "metas",
    ),
    earmarked = cat
      ? transactions
          .filter(
            (t) =>
              t.type === "expense" &&
              t.categoryId === cat.id &&
              !t.generatedFromCard,
          )
          .reduce((sum, t) => sum + t.amountCents, 0)
      : 0,
    allocated = goals.reduce((sum, g) => sum + (g.allocatedCents || 0), 0),
    contributions = goals.reduce((sum, g) => sum + (g.savedCents || 0), 0);
  return {
    earmarked,
    allocated,
    contributions,
    difference: earmarked - allocated,
  };
}
function goalsHTML() {
  const totals = goalAllocationTotals(),
    allocationNotice =
      totals.difference === 0
        ? `<div class="notice green">O valor destinado para <strong>Metas</strong> está totalmente distribuído.</div>`
        : `<div class="notice red">Valor destinado para <strong>Metas</strong>: ${money(totals.earmarked)} • Distribuído: ${money(totals.allocated)} • ${totals.difference > 0 ? `faltando a ser distribuído: ${money(totals.difference)}` : `distribuição acima do valor destinado: ${money(-totals.difference)}`}</div>`;
  return `<div class="grid kpis"><div class="card kpi green"><div class="kpi-label">Aportes feitos</div><div class="kpi-value">${money(totals.contributions)}</div><div class="kpi-foot">Soma dos valores acumulados nas metas</div></div><div class="card kpi"><div class="kpi-label">Valor destinado para Metas</div><div class="kpi-value">${money(totals.earmarked)}</div><div class="kpi-foot">Lançamentos na categoria Metas</div></div><div class="card kpi yellow"><div class="kpi-label">Ainda não distribuído</div><div class="kpi-value">${money(Math.max(0, totals.difference))}</div><div class="kpi-foot">A distribuição precisa bater com o valor destinado</div></div></div>${allocationNotice}<div class="toolbar"><div class="section-sub">Informe valor-alvo e saldo acumulado. O prazo é opcional.</div><button class="btn btn-primary" data-open="goal-dialog">＋ Nova meta</button></div><div class="grid two-col">${
    goals
      .map((g) => {
        const pct = g.targetCents
          ? Math.min(100, (g.savedCents / g.targetCents) * 100)
          : 0;
        const months = g.deadline
          ? Math.max(
              1,
              Math.ceil(
                (new Date(g.deadline + "T12:00:00") -
                  new Date(today() + "T12:00:00")) /
                  (30.4375 * 86400000),
              ),
            )
          : null;
        const needed = months
          ? Math.ceil(Math.max(0, g.targetCents - g.savedCents) / months)
          : null;
        return `<section class="card goal-card"><div class="goal-top"><div><h2>${esc(g.name)}</h2><div class="section-sub">${g.deadline ? "Prazo: " + fmtDate(g.deadline) : "Sem prazo definido"}</div></div><span class="badge ${pct >= 100 ? "green" : "yellow"}">${pct.toFixed(0)}%</span></div><div class="goal-number">${money(g.savedCents)} <span class="muted" style="font-size:12px;font-weight:400">/ ${money(g.targetCents)}</span></div><div class="progress"><span style="width:${pct}%"></span></div><div class="stat-line"><span>Falta acumular</span><strong>${money(Math.max(0, g.targetCents - g.savedCents))}</strong></div><div class="stat-line"><span>Aporte distribuído</span><strong>${money(g.allocatedCents || 0)}</strong></div><div class="stat-line"><span>Aporte mensal necessário</span><strong>${needed === null ? "—" : money(needed)}</strong></div><div class="actions goal-actions"><button class="small-btn" data-edit-goal="${g.id}">Editar meta</button><button class="small-btn" data-add-goal="${g.id}">Registrar aporte</button><button class="small-btn" data-allocate-goal="${g.id}">Distribuir valor</button><button class="small-btn btn-danger" data-delete-goal="${g.id}">Remover meta</button></div></section>`;
      })
      .join("") || '<div class="card empty">Nenhuma meta cadastrada.</div>'
  }</div>`;
}
function fiesHTML() {
  const cur = monthKey(today()),
    sorted = [...fies].sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    paid = sorted.filter(fiesIsPaid),
    open = sorted.filter((x) => !fiesIsPaid(x)),
    late = open.filter(fiesIsLate),
    lateUnscheduled = late.filter((x) => !x.payMonth),
    future = open.filter((x) => !fiesIsLate(x)),
    scheduled = open.filter((x) => x.payMonth),
    byMonth = {};
  for (const x of open) {
    if (!x.payMonth && fiesIsLate(x)) continue;
    const m = fiesMonth(x);
    (byMonth[m] ||= []).push(x);
  }
  const monthOpts = Array.from({ length: 25 }, (_, i) => shiftMonth(cur, i)),
    totals = fiesPaymentTotals(),
    lastLate = Object.keys(byMonth).filter((m) => byMonth[m].some((x) => x.payMonth)).sort().pop(),
    planMonths = Object.keys(byMonth).sort().filter((m, i) => i < 6 || (lastLate && m <= lastLate));
  const head = `<div class="toolbar"><div class="section-sub">Parcelas vencidas e não pagas valem o valor de atraso. Em "Pagar em", escolha o mês em que vai pagar cada parcela: ela soma nas contas daquele mês. Programe várias no mesmo mês, se quiser.</div><div class="actions"><button class="btn btn-quiet" data-open="fies-gen-dialog">Gerar cronograma</button><button class="btn btn-quiet" data-open="fies-dialog">＋ Parcela avulsa</button></div></div>` + planFiesNoticeHTML() + fiesCaixaHTML();
  if (!fies.length)
    return head + `<div class="card empty">Nenhuma parcela cadastrada. Toque em <strong>Gerar cronograma</strong> para criar as parcelas de uma vez.</div>`;
  const legacy = totals.difference > 0
    ? `<div class="notice">Há ${money(totals.difference)} pagos na categoria FIES (lançamentos antigos) que não estão em nenhuma parcela. <button class="small-btn" data-distribute-fies>Distribuir nas parcelas mais antigas</button></div>`
    : "";
  return head + legacy + `<div class="grid kpis">
<div class="card kpi red"><div class="kpi-label">Atrasadas</div><div class="kpi-value negative">${late.length}</div><div class="kpi-foot">${money(late.reduce((s, x) => s + fiesAmount(x), 0))} • ${lateUnscheduled.length} sem mês programado</div><div class="kpi-accent"></div></div>
<div class="card kpi yellow"><div class="kpi-label">A vencer</div><div class="kpi-value">${future.length}</div><div class="kpi-foot">${money(future.reduce((s, x) => s + fiesAmount(x), 0))}</div><div class="kpi-accent"></div></div>
<div class="card kpi green"><div class="kpi-label">Pagas</div><div class="kpi-value">${paid.length} de ${fies.length}</div><div class="kpi-foot">${money(paid.reduce((s, x) => s + fiesInstallmentPaidCents(x), 0))} pagos</div><div class="kpi-accent"></div></div>
<div class="card kpi"><div class="kpi-label">Saldo devedor</div><div class="kpi-value">${money(open.reduce((s, x) => s + fiesAmount(x), 0))}</div><div class="kpi-foot">Atrasadas pelo valor de atraso</div><div class="kpi-accent"></div></div></div>
<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>Plano de pagamento</h2><div class="section-sub">Quanto do FIES entra nas contas de cada mês (programadas + a parcela do mês)</div></div></div>${planMonths.length ? planMonths.map((m) => `<div class="stat-line"><span>${invoiceLabel(m)} <span class="muted">• ${byMonth[m].length} parcela(s)</span></span><strong class="money">${money(byMonth[m].reduce((s, x) => s + fiesAmount(x), 0))}</strong></div>`).join("") : '<div class="empty">Nada programado.</div>'}${lateUnscheduled.length ? `<div class="notice red" style="margin-top:8px"><strong>${lateUnscheduled.length} parcela(s) atrasada(s) sem mês (${money(lateUnscheduled.reduce((s, x) => s + fiesAmount(x), 0))})</strong>: não entram nas contas de nenhum mês. ${planDrivesFies() ? "Aumente o valor de algum item \"FIES atrasado\" no Plano." : "Programe em \"Pagar em\"."}</div>` : ""}<div class="row-meta" style="margin-top:8px">Esses valores entram nas Despesas e nos Compromissos de cada mês e no caixa previsto.</div></section>
<section class="card"><div class="section-head"><div><h2>Cronograma FIES</h2><div class="section-sub">${fies.length} parcelas</div></div><label class="period-filter">Mostrar<select id="fies-show"><option value="open" ${fiesShow === "open" ? "selected" : ""}>Em aberto</option><option value="all" ${fiesShow === "all" ? "selected" : ""}>Todas</option><option value="paid" ${fiesShow === "paid" ? "selected" : ""}>Pagas</option></select></label></div><div class="table-wrap"><table><thead><tr><th>Parcela</th><th>Vencimento</th><th>Valor</th><th>Situação</th><th>Pagar em</th><th></th></tr></thead><tbody>${
    sorted
      .filter((x) => fiesShow === "all" || (fiesShow === "paid" ? fiesIsPaid(x) : !fiesIsPaid(x)))
      .map((x) => {
        const isPaid = fiesIsPaid(x),
          badge = isPaid
            ? `<span class="badge green">Paga${x.paidAt ? " " + fmtDate(x.paidAt).slice(0, 5) : ""}</span>`
            : fiesIsLate(x)
              ? '<span class="badge red">Atrasada</span>'
              : '<span class="badge yellow">A vencer</span>';
        return `<tr><td>${esc(x.label)}</td><td>${fmtDate(x.dueDate)}</td><td class="money">${money(fiesAmount(x))}${!isPaid && x.customAmountCents ? '<div class="row-meta">valor ajustado</div>' : !isPaid && fiesIsLate(x) && x.lateAmountCents ? `<div class="row-meta">em dia: ${money(x.amountCents)}</div>` : ""}</td><td>${badge}</td><td>${isPaid ? "—" : `<select ${planDrivesFies() && fiesIsLate(x) ? 'disabled title="Programado pelo Plano"' : ""} class="fies-sel ${!x.payMonth ? (fiesIsLate(x) ? "unset" : "ontime") : x.payMonth < monthKey(today()) ? "late" : "set"}" data-fies-month="${x.id}" aria-label="Mês de pagamento de ${esc(x.label)}"><option value="">${fiesIsLate(x) ? "Não programada" : "No vencimento"}</option>${x.payMonth && !monthOpts.includes(x.payMonth) ? `<option value="${x.payMonth}" selected>${invoiceLabel(x.payMonth)} (passou)</option>` : ""}${monthOpts.map((m) => `<option value="${m}" ${x.payMonth === m ? "selected" : ""}>${invoiceLabel(m)}</option>`).join("")}</select>`}</td><td>${isPaid ? `<button class="small-btn" data-unpay-fies="${x.id}">Desfazer</button>` : `<div class="actions"><button class="small-btn" data-fies-pay="${x.id}">Paguei</button><button class="small-btn" data-fies-amount="${x.id}" title="Ajustar o valor desta parcela (juros)">Valor</button></div>`}</td></tr>`;
      })
      .join("") || '<tr><td colspan="6" class="empty">Nenhuma parcela neste filtro.</td></tr>'
  }</tbody></table></div></section>`;
}
let fiesShow = "open";
async function ensureFiesCategory() {
  let cat = categories.find((c) => c.type === "expense" && c.name.toLocaleLowerCase("pt-BR") === "fies");
  if (!cat) {
    cat = { id: uuid(), name: "FIES", type: "expense", active: true, createdAt: new Date().toISOString() };
    await put("categories", cat);
    categories.push(cat);
  }
  return cat;
}
function openFiesPay(id) {
  const x = fies.find((y) => y.id === id);
  if (!x) return;
  if (!accounts.length) { alert("Cadastre a conta bancária de onde sai o pagamento."); return; }
  const f = document.querySelector("#fies-pay-form");
  f.reset();
  f.elements.id.value = x.id;
  f.elements.accountId.innerHTML = accounts.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
  f.elements.amount.value = maskBRL(String(fiesAmount(x)));
  f.elements.paidDate.value = today();
  document.querySelector("#fies-pay-title").textContent = `Pagar FIES • ${x.label}`;
  document.querySelector("#fies-pay-dialog").showModal();
}
async function saveFiesPay(e) {
  e.preventDefault();
  const f = new FormData(e.target),
    x = fies.find((y) => y.id === f.get("id")),
    amount = cents(f.get("amount")),
    date = f.get("paidDate") || today();
  if (!x || amount <= 0) return;
  const cat = await ensureFiesCategory();
  await put("transactions", {
    id: uuid(), type: "expense", description: `FIES • ${x.label}`, categoryId: cat.id,
    amountCents: amount, originalAmountCents: amount, paymentMethod: "account", accountId: f.get("accountId"),
    cardId: null, installments: 1, entryDate: date, dueDate: date, competence: date.slice(0, 7),
    status: "paid", paidAt: date, generatedFromCard: false, fiesId: x.id,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  });
  Object.assign(x, { paid: true, paidAt: date, paidCents: amount, categoryPaidCents: amount, payMonth: null });
  await put("fiesInstallments", x);
  await refresh();
  document.querySelector("#fies-pay-dialog").close();
  render();
}
async function saveFiesGen(e) {
  e.preventDefault();
  const f = new FormData(e.target),
    first = f.get("firstDate"),
    n = Math.max(1, Math.min(600, Number(f.get("count")) || 0)),
    normal = cents(f.get("amount")),
    lateV = cents(f.get("lateAmount")) || normal;
  if (!first || normal <= 0) { alert("Preencha o primeiro vencimento e o valor."); return; }
  const keepPaid = fies.filter(fiesIsPaid),
    paidMonths = new Set(keepPaid.map((x) => monthKey(x.dueDate))),
    toDelete = fies.filter((x) => !fiesIsPaid(x));
  if (fies.length && !confirm(`Isso substitui as ${toDelete.length} parcela(s) em aberto do cronograma atual${keepPaid.length ? ` (as ${keepPaid.length} pagas ficam)` : ""} por ${n} parcelas novas. Continuar?`)) return;
  for (const x of toDelete) await del("fiesInstallments", x.id);
  const pad = String(n).length;
  for (let i = 0; i < n; i++) {
    const due = addMonthsClamped(first, i);
    if (paidMonths.has(monthKey(due))) continue;
    await put("fiesInstallments", {
      id: uuid(), label: `Parcela ${String(i + 1).padStart(pad, "0")}/${n}`, dueDate: due,
      amountCents: normal, lateAmountCents: lateV, paid: false, categoryPaidCents: 0, payMonth: null,
      createdAt: new Date().toISOString(),
    });
  }
  await refresh();
  document.querySelector("#fies-gen-dialog").close();
  render();
}
function categoriesHTML() {
  return recatHTML() + `<section class="card"><h2>Resumo por categoria</h2><div class="section-sub">Selecione uma categoria para ver receitas/despesas registradas no mês e no ano atual.</div><div class="category-chips" style="margin-top:16px">${categories
    .filter((c) => c.active)
    .map(
      (c) =>
        `<button class="chip" data-category="${c.id}">${esc(c.name)} <span class="muted">· ${c.type === "income" ? "Receita" : c.legacy ? "antiga" : isEssentialCat(c.id) ? "Essencial" : "Cortável"}</span></button>`,
    )
    .join(
      "",
    )}</div><div id="category-detail" class="category-detail">Escolha uma categoria para abrir o resumo.</div><form id="category-form" class="toolbar" style="margin-top:22px"><input name="name" required placeholder="Nome da nova categoria"><select name="type"><option value="expense">Despesa</option><option value="income">Receita</option></select><button class="btn btn-primary">＋ Adicionar</button></form></section>`;
}
// V2.3: resumo em texto para colar na conversa com o Claude (o servidor não consegue ler o cofre).
function analysisSummary() {
  const cur = monthKey(today()),
    months = [shiftMonth(cur, -1), cur, shiftMonth(cur, 1)].filter((k) => k >= cur || monthTransactions(k).length),
    m = (c) => money(c).replace(/\u00a0/g, " "),
    L = [];
  L.push(`# Resumo PFS • gerado em ${fmtDate(today())}`);
  L.push("", "## Contas");
  for (const a of accounts) L.push(`- ${a.name}: saldo ${m(accountBalance(a))} • previsto fim do mês ${m(accountProjectedBalance(a))}`);
  for (const b of boxData().boxes.filter((b) => !b.closed)) L.push(`- Cofrinho ${b.name}: ${m(boxBalance(b))} (fora das contas)${b.purpose ? ` • ${b.purpose}` : ""}`);
  L.push("", "## Cartões");
  for (const c of cards) {
    const open = buildInvoice(c, currentInvoiceKey(c));
    L.push(`- ${c.name}: limite ${m(c.limitCents || 0)} • utilizado ${m(cardUsedCents(c.id))} • fatura aberta ${invoiceLabel(open.key)} ${m(open.total)} (abatido ${m(open.paid)}) • teto ${cardBudget(c, open.key) ? m(cardBudget(c, open.key)) : "sem teto"}${c.budgetByMonth && Object.keys(c.budgetByMonth).length ? " • teto por mês: " + Object.entries(c.budgetByMonth).sort().map(([k, v]) => `${invoiceLabel(k)} ${m(v)}`).join(", ") : ""} • fecha ${fmtDate(open.closing)}`);
    for (const k of [1, 2, 3].map((i) => shiftMonth(open.key, i))) {
      const inv = buildInvoice(c, k);
      if (inv.total) L.push(`  - fatura ${invoiceLabel(k)} já comprometida: ${m(inv.total)}`);
    }
    const late = allInvoices().filter((i) => i.card.id === c.id && (i.status === "closed" || i.status === "overdue"));
    for (const i of late) L.push(`  - fatura ${invoiceLabel(i.key)} ${i.status === "overdue" ? "VENCIDA" : "fechada"}: falta ${m(i.outstanding)}`);
  }
  for (const k of months) {
    const list = monthTransactions(k),
      inc = list.filter((t) => t.type === "income" && !isLoanIncome(t)).reduce((s, t) => s + t.amountCents, 0),
      loanIn = list.filter(isLoanIncome).reduce((s, t) => s + t.amountCents, 0),
      exp = list.filter((t) => t.type === "expense"),
      tot = exp.reduce((s, t) => s + t.amountCents, 0),
      card = exp.filter((t) => t.paymentMethod === "card").reduce((s, t) => s + t.amountCents, 0),
      fixed = exp.filter(isFixed).reduce((s, t) => s + t.amountCents, 0),
      byCat = {};
    for (const t of exp) byCat[categoryName(t.categoryId)] = (byCat[categoryName(t.categoryId)] || 0) + t.amountCents;
    L.push("", `## ${invoiceLabel(k)}${k > cur ? " (previsão)" : k === cur ? " (mês atual)" : ""}`);
    L.push(`- Receitas ${m(inc)}${loanIn ? ` (+ empréstimo recebido ${m(loanIn)}, fora do resultado)` : ""} • Despesas ${m(tot)} (cartão ${m(card)}, fixas ${m(fixed)}) • Resultado ${m(inc - tot)}`);
    const cats = Object.entries(byCat).sort((a, b) => b[1] - a[1]);
    if (cats.length) L.push("- Por categoria: " + cats.map(([n, v]) => `${n} ${m(v)}`).join("; "));
    if (k === cur) {
      const top = [...exp].sort((a, b) => b.amountCents - a.amountCents).slice(0, 10);
      if (top.length) L.push("- Maiores despesas: " + top.map((t) => `${t.description} ${m(t.amountCents)}`).join("; "));
    }
  }
  // V2.6.2: caixa dos próximos 12 meses (o que entra x o que vence: contas, faturas pelo vencimento e FIES programado).
  L.push("", "## Caixa mês a mês (próximos 12 meses)");
  L.push("- Entra = receitas lançadas. Sai = contas que vencem + faturas que vencem + FIES do mês e programado. Fatura ainda aberta conta no mínimo o teto do cartão.");
  L.push(planGet() ? "- Com o Plano ativo, \"sobra (plano)\" = entra − contas − faturas já lançadas (cartão congelado) − FIES − o que falta gastar dos tetos do Plano no dia a dia. \"Sem cartão novo\" ignora o dia a dia." : "- Dois cenários: \"com teto\" (gastando o teto do cartão) e \"sem cartão novo\" (só o que já está lançado nas faturas).");
  let acc = 0, accNo = 0;
  for (let i = 0; i < 12; i++) {
    const c = monthCash(shiftMonth(cur, i));
    acc += c.free;
    accNo += c.freeNoCard;
    L.push(`- ${invoiceLabel(c.key)}: entra ${m(c.income)} • contas ${m(c.accounts)} • faturas ${c.planMode && c.invoices === c.invoicesLaunched ? `${m(c.invoices)} já lançadas (cartão congelado)` : `${m(c.invoices)} com teto / ${m(c.invoicesLaunched)} já lançado`} • FIES ${m(c.fies)}${c.planMode ? ` • dia a dia (tetos do Plano) ${m(c.variable)}` : ""} • sobra ${c.planMode ? "(plano)" : "com teto"} ${m(c.free)} (somado ${m(acc)}) • sobra sem cartão novo ${m(c.freeNoCard)} (somado ${m(accNo)})`);
  }
  const pendingNow = transactions.filter((t) => t.type === "expense" && t.paymentMethod !== "card" && t.status !== "paid" && (t.postponedTo || monthKey(t.dueDate)) <= cur);
  if (pendingNow.length) {
    L.push("", "## Contas em aberto até este mês");
    for (const t of pendingNow) L.push(`- ${t.description} ${m(t.amountCents)} • venc. ${fmtDate(t.dueDate)}${t.status === "unpaid" ? " • ADIADA" : ""}`);
  }
  if (fies.length) {
    const open = fies.filter((x) => !fiesIsPaid(x)), late = open.filter(fiesIsLate);
    L.push("", "## FIES", `- ${fies.length - open.length} pagas • ${late.length} atrasadas (${m(late.reduce((s, x) => s + fiesAmount(x), 0))}) • ${open.length - late.length} a vencer • saldo ${m(open.reduce((s, x) => s + fiesAmount(x), 0))}`);
    const plan = {};
    for (const x of open.filter((x) => x.payMonth)) plan[x.payMonth] = (plan[x.payMonth] || 0) + fiesAmount(x);
    const pk = Object.keys(plan).sort();
    if (pk.length) L.push("- Programado: " + pk.map((k) => `${invoiceLabel(k)} ${m(plan[k])}`).join("; "));
  }
  if (goals.length) {
    L.push("", "## Metas");
    for (const g of goals) L.push(`- ${g.name}: ${m(g.savedCents || 0)} de ${m(g.targetCents || 0)}${g.targetDate ? " até " + fmtDate(g.targetDate) : ""}`);
  }
  return L.join("\n");
}
function backupHTML() {
  return `<section class="card" style="margin-bottom:16px"><h2>Resumo para análise</h2><p class="section-sub">Seus dados ficam criptografados e ninguém consegue lê-los no servidor, nem o Claude. Para pedir uma análise, copie este resumo e cole na conversa. Ele leva saldos, faturas, totais por categoria, maiores despesas do mês, FIES e metas. Não leva senhas, números de cartão nem a lista completa de lançamentos. Leia antes de colar.</p><div class="actions"><button class="btn btn-primary" id="copy-summary">Copiar resumo</button><button class="btn btn-quiet" id="show-summary">Ver o texto</button></div><textarea id="summary-text" class="hidden" readonly style="width:100%;height:260px;margin-top:12px;font:12px/1.5 monospace;border:1px solid var(--line);border-radius:8px;padding:10px;background:var(--white);color:var(--ink)"></textarea></section><div class="grid two-col"><section class="card"><h2>Exportar backup</h2><p class="section-sub">Gera um arquivo JSON com todos os seus dados (sem criptografia). É o seu seguro se esquecer a senha do cofre: guarde em local seguro, fora do OneDrive da empresa. Para trazer os dados do PFS antigo, exporte lá e use Restaurar aqui.</p><button class="btn btn-primary" id="export-backup">⇩ Exportar backup JSON</button></section><section class="card"><h2>Restaurar backup</h2><p class="section-sub">A restauração substitui os registros atuais. Faça um backup antes de continuar.</p><input type="file" id="import-file" accept=".json,application/json"><button class="btn btn-danger" id="import-backup" style="margin-top:12px">Restaurar backup</button></section></div><div class="notice" style="margin-top:16px">Seus dados ficam criptografados na nuvem e no aparelho. Exporte um backup de vez em quando: se você esquecer a senha do cofre, só ele recupera os dados.</div>`;
}
function bindView() {
  if (currentView === "plan") bindPlan();
  if (currentView === "cofre") bindCofre();
  bindGuide();
  if (currentView === "fies") bindFiesCaixa();
  const rm = document.querySelector("#recat-month");
  if (rm) rm.onchange = () => { recatMonth = rm.value; render(); };
  document.querySelectorAll("[data-recat]").forEach((sel) => (sel.onchange = async () => {
    const t = transactions.find((x) => x.id === sel.dataset.recat);
    if (!t || !sel.value) return;
    const y = window.scrollY, n = await recategorize(t, sel.value);
    await refresh();
    await migrateCategoriesV2();
    fillSelects();
    render();
    window.scrollTo(0, y);
    toast(`${t.description} → ${categoryName(sel.value)}${n > 1 ? ` (${n} lançamentos)` : ""}`);
  }));
  document.querySelectorAll("[data-ess-cat]").forEach((b) => (b.onclick = async () => {
    const c = categories.find((x) => x.id === b.dataset.essCat);
    if (!c) return;
    const y = window.scrollY;
    await put("categories", { ...c, essential: !isEssentialCat(c.id), updatedAt: new Date().toISOString() });
    await refresh();
    render();
    window.scrollTo(0, y);
  }));
  const sa = document.querySelector("#stmt-account");
  if (sa) sa.onchange = () => { const y = window.scrollY; stmtAccount = sa.value; render(); window.scrollTo(0, y); };
  document.querySelectorAll("[data-stmt-month]").forEach((b) => (b.onclick = () => { const y = window.scrollY; stmtMonth = shiftMonth(stmtMonth || monthKey(today()), Number(b.dataset.stmtMonth)); render(); window.scrollTo(0, y); }));
  bindBudgetMonths();
  if (currentView === "casa") bindCasa();
  document.querySelectorAll("[data-edit-account]").forEach(
    (b) =>
      (b.onclick = () => {
        const a = accounts.find((x) => x.id === b.dataset.editAccount);
        if (!a) return;
        const f = document.querySelector("#account-form");
        f.elements.id.value = a.id;
        f.elements.bank.value = a.bank || "Itaú";
        f.elements.name.value = a.name;
        f.elements.openingBalance.value = maskBRL(
          String(a.openingBalanceCents || 0),
        );
        document.querySelector("#account-dialog h2").textContent =
          "Editar conta bancária";
        document.querySelector("#account-dialog").showModal();
      }),
  );
  document.querySelectorAll("[data-delete-account]").forEach(
    (b) =>
      (b.onclick = async () => {
        const id = b.dataset.deleteAccount;
        if (transactions.some((t) => t.accountId === id)) {
          alert(
            "Esta conta tem lançamentos vinculados. Edite/remova os lançamentos antes de remover a conta para preservar o histórico.",
          );
          return;
        }
        if (confirm("Remover esta conta?")) {
          await del("accounts", id);
          await refresh();
          fillSelects();
          render();
        }
      }),
  );
  document.querySelectorAll("[data-edit-card]").forEach(
    (b) =>
      (b.onclick = () => {
        const c = cards.find((x) => x.id === b.dataset.editCard);
        if (!c) return;
        const f = document.querySelector("#card-form");
        f.elements.id.value = c.id;
        f.elements.bank.value = c.bank || "Itaú";
        f.elements.name.value = c.name;
        f.elements.limit.value = maskBRL(String(c.limitCents || 0));
        f.elements.closingDay.value = c.closingDay || "";
        f.elements.dueDay.value = c.dueDay || "";
        document.querySelector("#card-dialog h2").textContent = "Editar cartão";
        document.querySelector("#card-dialog").showModal();
      }),
  );
  document.querySelectorAll("[data-delete-card]").forEach(
    (b) =>
      (b.onclick = async () => {
        const id = b.dataset.deleteCard;
        if (transactions.some((t) => t.cardId === id)) {
          alert(
            "Este cartão possui compras vinculadas. Não é possível excluí-lo sem comprometer o histórico.",
          );
          return;
        }
        if (confirm("Excluir este cartão?")) {
          await del("cards", id);
          await refresh();
          fillSelects();
          render();
        }
      }),
  );
  const awaitingMonth = document.querySelector("#awaiting-month"),
    awaitingYear = document.querySelector("#awaiting-year"),
    awaitingCard = document.querySelector("#awaiting-card"),
    awaitingAccount = document.querySelector("#awaiting-account"),
    awaitingTypeSel = document.querySelector("#awaiting-type");
  const refreshAwaiting = () => {
    if (awaitingMonth) selectedDashboardMonth = awaitingMonth.value;
    if (awaitingYear) selectedDashboardYear = awaitingYear.value;
    if (awaitingCard) selectedDashboardCard = awaitingCard.value;
    if (awaitingAccount) selectedDashboardAccount = awaitingAccount.value;
    if (awaitingTypeSel) awaitingType = awaitingTypeSel.value;
    const scrollY = window.scrollY;
    render();
    window.scrollTo(0, scrollY);
  };
  document.querySelectorAll("[data-resumo-month]").forEach((b) => (b.onclick = () => { const y = window.scrollY; resumoMonthKey = shiftMonth(resumoMonthKey, Number(b.dataset.resumoMonth)); render(); window.scrollTo(0, y); }));
  [awaitingMonth, awaitingYear, awaitingCard, awaitingAccount, awaitingTypeSel]
    .filter(Boolean)
    .forEach((el) => (el.onchange = refreshAwaiting));
  document.querySelectorAll("[data-spending-cat]").forEach((b) => {
    b.onclick = () => {
      selectedSpendingCategoryId = b.dataset.spendingCat;
      const fromShare = b.classList.contains("cat-share-row");
      render();
      if (fromShare) document.querySelector(".spending-card")?.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
    };
    b.onkeydown = (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        selectedSpendingCategoryId = b.dataset.spendingCat;
        render();
      }
    };
  });
  const spM = document.querySelector("#spending-m"),
    spY = document.querySelector("#spending-y"),
    spC = document.querySelector("#spending-cat");
  if (spM && spY)
    spM.onchange = spY.onchange = () => {
      selectedSpendingMonth = `${spY.value}-${spM.value}`;
      render();
    };
  if (spC)
    spC.onchange = () => {
      selectedSpendingCategoryId = spC.value;
      render();
    };
  document.querySelectorAll("[data-stop-series]").forEach(
    (b) =>
      (b.onclick = async () => {
        const base = transactions.find((x) => x.id === b.dataset.stopSeries);
        if (!base) return;
        const fut = transactions.filter((x) => x.recurrenceId === base.id && x.status !== "paid" && !x.customized && (x.dueDate || "") > today());
        if (!confirm(`Parar de repetir "${base.description}"? ${fut.length} lançamento(s) futuro(s) ainda não ${base.type === "income" ? "recebido(s)" : "pago(s)"} serão removidos. O que já aconteceu fica.`)) return;
        base.recurring = false;
        base.updatedAt = new Date().toISOString();
        await put("transactions", base);
        await clearPendingInstances(base.id, today());
        await refresh();
        render();
        toast("Não repete mais.");
      }),
  );
  document.querySelectorAll("[data-delete-goal]").forEach(
    (b) =>
      (b.onclick = async () => {
        const g = goals.find((x) => x.id === b.dataset.deleteGoal);
        if (!g || !confirm(`Remover a meta "${g.name}"? Os lançamentos de aporte já feitos continuam nos Lançamentos; só a meta some.`)) return;
        await del("goals", g.id);
        await refresh();
        render();
      }),
  );
  document.querySelectorAll("[data-edit-goal]").forEach(
    (b) =>
      (b.onclick = () => {
        const g = goals.find((x) => x.id === b.dataset.editGoal);
        if (!g) return;
        const f = document.querySelector("#goal-form");
        f.elements.id.value = g.id;
        f.elements.name.value = g.name;
        f.elements.target.value = maskBRL(String(g.targetCents || 0));
        f.elements.saved.value = maskBRL(String(g.savedCents || 0));
        f.elements.deadline.value = g.deadline || "";
        document.querySelector("#goal-dialog h2").textContent =
          "Editar meta financeira";
        bindMoneyMasks();
        document.querySelector("#goal-dialog").showModal();
      }),
  );
  document.querySelectorAll("[data-category]").forEach(
    (b) =>
      (b.onclick = () => {
        const id = b.dataset.category,
          category = categories.find((c) => c.id === id),
          year = today().slice(0, 4),
          rows = transactions.filter(
            (t) =>
              t.type === category?.type &&
              t.categoryId === id &&
              !t.generatedFromCard,
          ),
          month = rows.filter((t) => t.competence === monthKey(today())),
          annual = rows.filter((t) => (t.competence || "").startsWith(year)),
          sum = (a) => a.reduce((s, t) => s + t.amountCents, 0),
          card = (a) => sum(a.filter((t) => t.paymentMethod === "card")),
          other = (a) => sum(a.filter((t) => t.paymentMethod !== "card")),
          label = category?.type === "income" ? "Recebimentos" : "Despesas";
        document.querySelector("#category-detail").innerHTML =
          "<strong>" +
          esc(categoryName(id)) +
          " • " +
          label +
          "</strong><div class=grid><div>Mês: " +
          money(sum(month)) +
          "<br>Cartão: " +
          money(card(month)) +
          "<br>Conta/dinheiro: " +
          money(other(month)) +
          "</div><div>Ano: " +
          money(sum(annual)) +
          "<br>Cartão: " +
          money(card(annual)) +
          "<br>Conta/dinheiro: " +
          money(other(annual)) +
          "</div></div>";
      }),
  );
  document.querySelectorAll("[data-open]").forEach(
    (b) =>
      (b.onclick = () => {
        const dlg = document.getElementById(b.dataset.open);
        if (b.dataset.open === "card-dialog") {
          const f = document.querySelector("#card-form");
          f.reset();
          f.elements.id.value = "";
          document.querySelector("#card-dialog h2").textContent =
            "Novo cartão de crédito";
          bindMoneyMasks();
        }
        if (b.dataset.open === "account-dialog") {
          const f = document.querySelector("#account-form");
          f.reset();
          f.elements.id.value = "";
          document.querySelector("#account-dialog h2").textContent =
            "Nova conta bancária";
          bindMoneyMasks();
        }
        if (b.dataset.open === "goal-dialog") {
          const f = document.querySelector("#goal-form");
          f.reset();
          f.elements.id.value = "";
          document.querySelector("#goal-dialog h2").textContent =
            "Nova meta financeira";
          bindMoneyMasks();
        }
        if (dlg.id === "transaction-dialog") {
          const f = document.querySelector("#transaction-form");
          f.reset();
          delete f.dataset.instance;
          f.elements.id.value = "";
          document.querySelector("#transaction-dialog h2").textContent =
            "Novo lançamento";
          toggleTxFields();
          document.querySelector("#tx-date").value = today();
        }
        dlg.showModal();
      }),
  );
  document
    .querySelectorAll("[data-goto]")
    .forEach((b) => (b.onclick = () => setView(b.dataset.goto)));
  document.querySelectorAll("[data-pay-tx]").forEach(
    (b) =>
      (b.onclick = async () => {
        const t = transactions.find((x) => x.id === b.dataset.payTx);
        if (t) {
          t.status = "paid";
          t.paidAt = today();
          t.updatedAt = new Date().toISOString();
          await put("transactions", t);
          await refresh();
          render();
        }
      }),
  );
  document
    .querySelectorAll("[data-trigger-fies-import]")
    .forEach(
      (b) =>
        (b.onclick = () =>
          document.querySelector("#fies-import-file")?.click()),
    );
  const fiesImportInput = document.querySelector("#fies-import-file");
  if (fiesImportInput)
    fiesImportInput.onchange = () => {
      if (fiesImportInput.files[0])
        importFiesSchedule(fiesImportInput.files[0]);
    };
  document.querySelectorAll("[data-distribute-fies]").forEach(
    (b) =>
      (b.onclick = async () => {
        const totals = fiesPaymentTotals();
        if (totals.difference <= 0) {
          alert("Não há pagamentos da categoria FIES aguardando distribuição.");
          return;
        }
        const allocation = allocateFiesPayment(totals.difference, fies);
        for (const x of allocation.updated) await put("fiesInstallments", x);
        await refresh();
        render();
        if (allocation.remaining > 0)
          alert(
            `Distribuí as parcelas disponíveis. Ainda há ${money(allocation.remaining)} sem parcela correspondente; adicione os próximos vencimentos ao cronograma.`,
          );
      }),
  );
  document.querySelectorAll("[data-pay-fies]").forEach(
    (b) =>
      (b.onclick = async () => {
        const x = fies.find((x) => x.id === b.dataset.payFies);
        if (x) {
          x.paid = true;
          x.paidAt = today();
          await put("fiesInstallments", x);
          await refresh();
          render();
        }
      }),
  );
  document.querySelectorAll("[data-fies-pay]").forEach((b) => (b.onclick = () => openFiesPay(b.dataset.fiesPay)));
  document.querySelectorAll("[data-fies-amount]").forEach(
    (b) =>
      (b.onclick = async () => {
        const x = fies.find((y) => y.id === b.dataset.fiesAmount);
        if (!x) return;
        const raw = prompt(`Valor de ${x.label} (R$). Deixe em branco para voltar ao padrão (${money(fiesIsLate(x) && x.lateAmountCents ? x.lateAmountCents : x.amountCents)}).`, x.customAmountCents ? maskBRL(String(x.customAmountCents)) : "");
        if (raw === null) return;
        const v = raw.trim() ? parseMoneyInput(raw) : 0;
        if (raw.trim() && v <= 0) { alert("Valor inválido."); return; }
        x.customAmountCents = v || null;
        await put("fiesInstallments", x);
        await refresh();
        const y = window.scrollY;
        render();
        window.scrollTo(0, y);
      }),
  );
  document.querySelectorAll("[data-fies-month]").forEach(
    (sel) =>
      (sel.onchange = async () => {
        const x = fies.find((y) => y.id === sel.dataset.fiesMonth);
        if (!x) return;
        x.payMonth = sel.value || null;
        await put("fiesInstallments", x);
        await refresh();
        const y = window.scrollY;
        render();
        window.scrollTo(0, y);
      }),
  );
  const fiesShowSel = document.querySelector("#fies-show");
  if (fiesShowSel) fiesShowSel.onchange = () => { fiesShow = fiesShowSel.value; render(); };
  document.querySelectorAll("[data-postpone-fies]").forEach(
    (b) =>
      (b.onclick = async () => {
        const x = fies.find((y) => y.id === b.dataset.postponeFies);
        if (!x) return;
        if (planDrivesFies() && fiesIsLate(x)) { toast("Parcela atrasada: a programação vem do Plano. Mude lá."); setView("plan"); return; }
        x.payMonth = shiftMonth(b.dataset.fromMonth || fiesMonth(x), 1);
        await put("fiesInstallments", x);
        await refresh();
        render();
      }),
  );
  document.querySelectorAll("[data-unpay-fies]").forEach(
    (b) =>
      (b.onclick = async () => {
        const x = fies.find((x) => x.id === b.dataset.unpayFies);
        if (x) {
          const linked = transactions.filter((t) => t.fiesId === x.id);
          if (!confirm(`Desfazer o pagamento de ${x.label}?${linked.length ? " O lançamento de pagamento na conta também será removido." : ""}`)) return;
          for (const t of linked) await del("transactions", t.id);
          x.paid = false;
          x.paidAt = null;
          x.paidCents = 0;
          x.categoryPaidCents = 0;
          await put("fiesInstallments", x);
          await refresh();
          render();
        }
      }),
  );
  document.querySelectorAll("[data-edit-tx]").forEach(
    (b) =>
      (b.onclick = () => {
        const t = transactions.find((x) => x.id === b.dataset.editTx);
        if (!t) return;
        if (
          transactions.some((x) => x.parentId === t.id && x.status === "paid")
        ) {
          alert(
            "Esta compra já possui parcelas pagas. Não é possível editá-la sem alterar o histórico confirmado.",
          );
          return;
        }
        const f = document.querySelector("#transaction-form");
        f.reset();
        if (t.recurrenceId) f.dataset.instance = "1";
        else delete f.dataset.instance;
        f.elements.recurring.checked = !!t.recurring;
        f.elements.recurringUntil.value = t.recurrenceEnd || "";
        f.elements.recurEvery.value = String(t.recurEvery || 1);
        f.elements.id.value = t.id;
        f.elements.type.value = t.type;
        f.elements.paymentMethod.value = t.paymentMethod || "account";
        toggleTxFields();
        f.elements.amount.value = maskBRL(
          String(t.originalAmountCents || t.amountCents),
        );
        f.elements.description.value = t.description
          .replace(/\s+\(\d+\/\d+\)$/, " ")
          .trim();
        f.elements.categoryId.value = t.categoryId || "";
        f.elements.accountId.value = t.accountId || "";
        f.elements.cardId.value = t.cardId || "";
        f.elements.installments.value = t.installments || 1;
        f.elements.dueDate.value =
          t.type === "expense"
            ? t.entryDate || t.dueDate || today()
            : t.dueDate || today();
        document.querySelector("#transaction-dialog h2").textContent =
          "Editar lançamento";
        document.querySelector("#tx-date").value = f.elements.dueDate.value;
        document.querySelector("#transaction-dialog").showModal();
      }),
  );
  document.querySelectorAll("[data-delete-tx]").forEach(
    (b) =>
      (b.onclick = async () => {
        const id = b.dataset.deleteTx,
          target = transactions.find((t) => t.id === id);
        if (target?.recurrenceId) {
          if (!confirm("Remover somente a previsão deste mês? Os outros meses da conta fixa continuam.")) return;
          const base = transactions.find((t) => t.id === target.recurrenceId);
          if (base) {
            base.recurrenceSkips = [...new Set([...(base.recurrenceSkips || []), target.recurrenceIndex])];
            await put("transactions", base);
          }
          await del("transactions", id);
          await refresh();
          render();
          return;
        }
        if (target?.recurring) {
          if (!confirm("Remover esta conta fixa? As previsões futuras não pagas serão apagadas; meses já pagos ficam no histórico.")) return;
          await clearPendingInstances(id);
          for (const t of transactions.filter((x) => x.recurrenceId === id && (x.status === "paid" || x.customized)))
            await put("transactions", { ...t, recurrenceId: null, recurrenceIndex: null, endedSeries: id });
          await del("transactions", id);
          await refresh();
          render();
          return;
        }
        if (
          transactions.some((t) => t.parentId === id && t.status === "paid")
        ) {
          alert(
            "Esta compra possui parcelas pagas. Não é possível removê-la sem apagar o histórico confirmado.",
          );
          return;
        }
        if (
          confirm(
            "Remover este lançamento? Em compras parceladas, todas as parcelas futuras também serão removidas.",
          )
        ) {
          for (const child of transactions.filter((t) => t.parentId === id))
            await del("transactions", child.id);
          await del("transactions", id);
          await refresh();
          render();
        }
      }),
  );
  document.querySelectorAll("[data-add-goal]").forEach(
    (b) =>
      (b.onclick = async () => {
        const g = goals.find((x) => x.id === b.dataset.addGoal),
          value = prompt("Valor do aporte (R$):");
        if (value !== null) {
          const amount = cents(value);
          if (amount > 0) {
            g.savedCents = (g.savedCents || 0) + amount;
            g.updatedAt = new Date().toISOString();
            await put("goals", g);
            await refresh();
            render();
          }
        }
      }),
  );
  document.querySelectorAll("[data-allocate-goal]").forEach(
    (b) =>
      (b.onclick = async () => {
        const g = goals.find((x) => x.id === b.dataset.allocateGoal),
          totals = goalAllocationTotals(),
          available = Math.max(0, totals.difference);
        if (!available) {
          alert("Não há valor destinado pendente para distribuir.");
          return;
        }
        const value = prompt(
          `Valor a distribuir para ${g.name} (máximo ${money(available)}):`,
        );
        if (value === null) return;
        const amount = cents(value);
        if (amount <= 0) {
          alert("Informe um valor válido.");
          return;
        }
        if (amount > available) {
          alert(
            `O valor excede o montante pendente de distribuição (${money(available)}).`,
          );
          return;
        }
        if (
          (g.savedCents || 0) + amount > g.targetCents &&
          !confirm("O aporte supera o valor-alvo desta meta. Deseja continuar?")
        )
          return;
        g.savedCents = (g.savedCents || 0) + amount;
        g.allocatedCents = (g.allocatedCents || 0) + amount;
        g.updatedAt = new Date().toISOString();
        await put("goals", g);
        await refresh();
        render();
      }),
  );
  const invoiceCard = document.querySelector("#invoice-card");
  if (invoiceCard)
    invoiceCard.onchange = () => {
      selectedInvoiceCard = invoiceCard.value;
      selectedInvoiceKey = null;
      render();
    };
  document.querySelectorAll("[data-invoice-key]").forEach(
    (r) =>
      (r.onclick = () => {
        selectedInvoiceKey = r.dataset.invoiceKey;
        render();
      }),
  );
  document.querySelectorAll("[data-open-invoice]").forEach(
    (b) =>
      (b.onclick = () => {
        [selectedInvoiceCard, selectedInvoiceKey] = b.dataset.openInvoice.split("|");
        setView("invoices");
      }),
  );
  document.querySelectorAll("[data-card-budget]").forEach((el) => {
    el.oninput = () => (el.value = maskBRL(el.value));
  });
  document.querySelectorAll("[data-save-budget]").forEach(
    (b) =>
      (b.onclick = async () => {
        const c = cards.find((x) => x.id === b.dataset.saveBudget),
          input = document.querySelector(`[data-card-budget="${b.dataset.saveBudget}"]`);
        if (!c || !input) return;
        const k = currentInvoiceKey(c);
        if (c.budgetByMonth && c.budgetByMonth[k] !== undefined) c.budgetByMonth = { ...c.budgetByMonth, [k]: cents(input.value) };
        else c.budgetCents = cents(input.value);
        c.updatedAt = new Date().toISOString();
        await put("cards", c);
        await refresh();
        render();
      }),
  );
  document.querySelectorAll("[data-pay-invoice]").forEach(
    (b) =>
      (b.onclick = () => {
        const [cardId, key] = b.dataset.payInvoice.split("|"),
          card = cards.find((c) => c.id === cardId);
        if (!card) return;
        if (!accounts.length) {
          alert("Cadastre a conta bancária de onde sai o pagamento antes de pagar a fatura.");
          return;
        }
        const inv = buildInvoice(card, key),
          f = document.querySelector("#invoice-form");
        f.reset();
        f.elements.cardId.value = cardId;
        f.elements.invoiceKey.value = key;
        f.elements.accountId.innerHTML = accounts.map((a) => `<option value="${a.id}">${esc(a.name)}</option>`).join("");
        const early = inv.status === "open" || inv.status === "future" || inv.status === "empty";
        f.elements.amount.value = early ? "" : maskBRL(String(inv.outstanding));
        f.elements.paidDate.value = today();
        f.querySelector(".settle-wrap").classList.toggle("hidden", early);
        f.elements.settles.checked = false;
        document.querySelector("#invoice-dialog h2").textContent = `${early ? "Abater valor na fatura" : "Pagar fatura"} ${card.name} • ${invoiceLabel(key)}`;
        document.querySelector("#invoice-dialog-note").textContent = early
          ? `Fatura ainda aberta: ${money(inv.total)} em compras, ${money(inv.paid)} já abatido, falta ${money(inv.outstanding)}. O valor sai da conta escolhida, é descontado desta fatura e libera limite. Pode abater quantas vezes quiser.`
          : `Em aberto: ${money(inv.outstanding)}. Pagamento parcial é permitido; a fatura só fica paga quando o total for quitado.`;
        document.querySelector("#invoice-dialog").showModal();
      }),
  );
  document.querySelectorAll("[data-unpaid-tx]").forEach(
    (b) =>
      (b.onclick = () => {
        const t = transactions.find((x) => x.id === b.dataset.unpaidTx);
        if (t) openPostpone(t, b.dataset.fromMonth || monthKey(t.dueDate));
      }),
  );
  const keepScroll = async (fn) => {
    const y = window.scrollY;
    await fn();
    await refresh();
    render();
    window.scrollTo(0, y);
  };
  document.querySelectorAll("[data-check-tx]").forEach(
    (el) =>
      (el.onchange = () =>
        keepScroll(async () => {
          const t = transactions.find((x) => x.id === el.dataset.checkTx);
          if (!t) return;
          t.checked = el.checked;
          await put("transactions", t);
        })),
  );
  document.querySelectorAll("[data-uncheck-all]").forEach(
    (b) =>
      (b.onclick = () =>
        keepScroll(async () => {
          const [cardId, key] = b.dataset.uncheckAll.split("|"),
            card = cards.find((c) => c.id === cardId);
          if (!card) return;
          for (const t of buildInvoice(card, key).items.filter((x) => x.checked)) {
            t.checked = false;
            await put("transactions", t);
          }
        })),
  );
  document.querySelectorAll("[data-post-tx]").forEach(
    (b) =>
      (b.onclick = () =>
        keepScroll(async () => {
          const t = transactions.find((x) => x.id === b.dataset.postTx);
          if (!t) return;
          t.postedToInvoice = true;
          t.postedAt = new Date().toISOString();
          t.customized = true; // não é regenerado se você editar a conta fixa original
          t.updatedAt = new Date().toISOString();
          await put("transactions", t);
        })),
  );
  document.querySelectorAll("[data-unpost-tx]").forEach(
    (b) =>
      (b.onclick = () =>
        keepScroll(async () => {
          const t = transactions.find((x) => x.id === b.dataset.unpostTx);
          if (!t) return;
          t.postedToInvoice = false;
          t.checked = false;
          t.updatedAt = new Date().toISOString();
          await put("transactions", t);
        })),
  );
  document.querySelectorAll("[data-calibrate-card]").forEach(
    (b) =>
      (b.onclick = async () => {
        const c = cards.find((x) => x.id === b.dataset.calibrateCard);
        if (!c) return;
        if (!c.limitCents) {
          alert("Informe primeiro o limite total do cartão em Editar.");
          return;
        }
        const raw = prompt(
          `Limite DISPONÍVEL que aparece hoje no app do banco para ${c.name} (R$):\nLimite total cadastrado: ${money(c.limitCents)}`,
        );
        if (raw === null) return;
        const bankAvailable = parseMoneyInput(raw);
        if (bankAvailable < 0 || bankAvailable > c.limitCents) {
          alert("O disponível precisa estar entre zero e o limite total. Se o banco aumentou seu limite, corrija o limite total em Editar.");
          return;
        }
        const bankUsed = c.limitCents - bankAvailable,
          fromEntries = cardUsedFromEntries(c.id);
        if (
          !confirm(
            `Banco: ${money(bankUsed)} utilizado. Seus lançamentos: ${money(fromEntries)}.\n\nA partir de agora o PFS parte do número do banco. Só compras e pagamentos NOVOS (de hoje em diante) mexem no limite. Compras antigas que você cadastrar depois não contam de novo. Confirmar?`,
          )
        )
          return;
        c.calBankUsedCents = bankUsed;
        c.calAt = new Date().toISOString();
        c.usedOffsetCents = 0;
        c.calibratedAt = today();
        c.updatedAt = new Date().toISOString();
        await put("cards", c);
        await refresh();
        render();
      }),
  );
  document.querySelectorAll("[data-uncalibrate-card]").forEach(
    (b) =>
      (b.onclick = async () => {
        const c = cards.find((x) => x.id === b.dataset.uncalibrateCard);
        if (!c || !confirm("Remover o ajuste e voltar a calcular o limite só pelos lançamentos?")) return;
        c.usedOffsetCents = 0;
        c.calibratedAt = null;
        c.calAt = null;
        c.calBankUsedCents = null;
        await put("cards", c);
        await refresh();
        render();
      }),
  );
  const copyBtn = document.querySelector("#copy-summary");
  if (copyBtn) {
    const ta = document.querySelector("#summary-text");
    document.querySelector("#show-summary").onclick = () => { ta.value = analysisSummary(); ta.classList.toggle("hidden"); };
    copyBtn.onclick = async () => {
      const txt = analysisSummary();
      ta.value = txt;
      try { await navigator.clipboard.writeText(txt); toast("Resumo copiado. Cole na conversa."); }
      catch (e) { ta.classList.remove("hidden"); ta.select(); toast("Não deu para copiar sozinho: selecione o texto e copie."); }
    };
  }
  document.querySelectorAll("[data-settle-pay]").forEach(
    (b) =>
      (b.onclick = async () => {
        const p = transactions.find((t) => t.id === b.dataset.settlePay);
        if (!p) return;
        if (!p.settlesInvoice && !confirm("Marcar esta fatura como quitada? As compras dela passam a contar como pagas, mesmo que o total no PFS seja diferente do valor pago.")) return;
        p.settlesInvoice = !p.settlesInvoice;
        p.updatedAt = new Date().toISOString();
        await put("transactions", p);
        await refresh();
        render();
      }),
  );
  document.querySelectorAll("[data-fix-balance]").forEach(
    (b) =>
      (b.onclick = async () => {
        const a = accounts.find((x) => x.id === b.dataset.fixBalance);
        if (!a) return;
        const cur = accountBalance(a),
          raw = prompt(`Saldo REAL que aparece hoje no app do banco para ${a.name} (R$).\nSaldo atual no PFS: ${money(cur)}.\nPode ser negativo (ex.: -150,00).`);
        if (raw === null || !raw.trim()) return;
        const neg = /^\s*-/.test(raw),
          real = (neg ? -1 : 1) * parseMoneyInput(raw.replace("-", ""));
        const diff = real - cur;
        if (!diff) { alert("O saldo já está igual."); return; }
        if (!confirm(`Saldo do PFS: ${money(cur)} → ${money(real)} (diferença de ${diff > 0 ? "+" : "−"}${money(Math.abs(diff))}). Os lançamentos continuam como estão; só o ponto de partida da conta muda. Confirmar?`)) return;
        a.openingBalanceCents = (a.openingBalanceCents || 0) + diff;
        a.balanceFixes = [...(a.balanceFixes || []), { date: today(), diffCents: diff }];
        a.updatedAt = new Date().toISOString();
        await put("accounts", a);
        await refresh();
        render();
        toast("Saldo corrigido.");
      }),
  );
  const invSort = document.querySelector("#inv-sort");
  if (invSort) invSort.onchange = () => { const y = window.scrollY; invoiceSort = invSort.value; render(); window.scrollTo(0, y); };
  document.querySelectorAll("[data-txf]").forEach(
    (el) =>
      (el.onchange = () => {
        const [kind, field] = el.dataset.txf.split("|"),
          y = window.scrollY;
        txFilters[kind][field] = el.value;
        render();
        window.scrollTo(0, y);
      }),
  );
  document.querySelectorAll("[data-txf-clear]").forEach(
    (b) =>
      (b.onclick = () => {
        const y = window.scrollY;
        txFilters[b.dataset.txfClear] = { status: "all", month: "all", year: "all", card: "all", cat: "all" };
        render();
        window.scrollTo(0, y);
      }),
  );
  document.querySelectorAll("[data-dash-month]").forEach(
    (b) =>
      (b.onclick = () => {
        const step = Number(b.dataset.dashMonth),
          cur = monthKey(today());
        dashboardMonthKey = step === 0 ? cur : shiftMonth(dashboardMonthKey || cur, step);
        selectedDashboardMonth = dashboardMonthKey.slice(5, 7);
        selectedDashboardYear = dashboardMonthKey.slice(0, 4);
        render();
      }),
  );
  bindInlineEdit();
  bindForecastChart();
  bindFuture();
  if (currentView === "simulator") bindLoan();
  if (currentView === "simulator" && document.querySelector("#sim-amount")) {
    const a = document.querySelector("#sim-amount"), n = document.querySelector("#sim-n");
    a.oninput = () => { a.value = maskBRL(a.value); simState.amount = a.value; renderSimResult(); };
    n.oninput = () => { simState.installments = n.value; renderSimResult(); };
    document.querySelectorAll("[data-sim-card]").forEach((b) => (b.onclick = () => { simState.cardId = b.dataset.simCard; render(); }));
    renderSimResult();
  }
  document.querySelectorAll("[data-dash-goto]").forEach(
    (r) =>
      (r.onclick = () => {
        dashboardMonthKey = r.dataset.dashGoto;
        selectedDashboardMonth = dashboardMonthKey.slice(5, 7);
        selectedDashboardYear = dashboardMonthKey.slice(0, 4);
        setView("dashboard");
      }),
  );
  const txSort = document.querySelector("#tx-sort");
  if (txSort)
    txSort.onchange = () => {
      transactionsSort = txSort.value;
      render();
    };
  document.querySelectorAll("[data-cpf]").forEach((el) => (el.onchange = () => { const y = window.scrollY; cpFilter[el.dataset.cpf] = el.value; render(); window.scrollTo(0, y); }));
  document.querySelectorAll("[data-cpf-clear]").forEach((b) => (b.onclick = () => { const y = window.scrollY; Object.keys(cpFilter).forEach((k) => (cpFilter[k] = "all")); render(); window.scrollTo(0, y); }));
  document.querySelectorAll("[data-check-commit]").forEach(
    (el) =>
      (el.onchange = async () => {
        const k = el.dataset.checkMonth, set = monthChecks(k), y = window.scrollY;
        if (el.checked) set.add(el.dataset.checkCommit); else set.delete(el.dataset.checkCommit);
        await setMonthChecks(k, set);
        render();
        window.scrollTo(0, y);
      }),
  );
  document.querySelectorAll("[data-uncheck-month]").forEach(
    (b) =>
      (b.onclick = async () => {
        const y = window.scrollY;
        await setMonthChecks(b.dataset.uncheckMonth, new Set());
        render();
        window.scrollTo(0, y);
      }),
  );
  const cmF = document.querySelector("#commit-filter"), cmS = document.querySelector("#commit-sort");
  const keepY = (fn) => () => { const y = window.scrollY; fn(); render(); window.scrollTo(0, y); };
  if (cmF) cmF.onchange = keepY(() => (commitFilter = cmF.value));
  if (cmS) cmS.onchange = keepY(() => (commitSort = cmS.value));
  const cmC = document.querySelector("#commit-cat");
  if (cmC) cmC.onchange = keepY(() => (commitCat = cmC.value));
  const txCat = document.querySelector("#tx-cat");
  if (txCat)
    txCat.onchange = () => {
      txCategoryFilter = txCat.value;
      render();
    };
  const cf = document.querySelector("#category-form");
  if (cf)
    cf.onsubmit = async (e) => {
      e.preventDefault();
      const f = new FormData(cf);
      await put("categories", {
        id: uuid(),
        name: f.get("name").trim(),
        type: f.get("type"),
        active: true,
        createdAt: new Date().toISOString(),
      });
      await refresh();
      render();
    };
  const ex = document.querySelector("#export-backup");
  if (ex) ex.onclick = exportBackup;
  const im = document.querySelector("#import-backup");
  if (im) im.onclick = importBackup;
}
function esc(s) {
  return String(s ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}
function fmtDate(s) {
  if (!s) return "—";
  const [y, m, d] = s.split("-");
  return `${d}/${m}/${y}`;
}
function categoryName(id) {
  return categories.find((c) => c.id === id)?.name || "Sem categoria";
}
function typeLabel(t) {
  return t === "income"
    ? "Receita"
    : t === "transfer"
      ? "Transferência"
      : t === "card_payment"
        ? "Pagamento de fatura"
        : "Despesa";
}
function fillSelects() {
  const type = document.querySelector('[name="type"]').value,
    cat = document.querySelector("#tx-category");
  cat.innerHTML =
    '<option value="">Selecione a categoria</option>' +
    categories
      .filter((c) => c.active && !c.legacy && c.type === type)
      .sort((x, y) => x.name.localeCompare(y.name, "pt-BR"))
      .map((c) => `<option value="${c.id}">${esc(c.name)}</option>`)
      .join("");
  cat.required = true;
  document.querySelector("#tx-account").innerHTML =
    accounts
      .map((a) => `<option value="${a.id}">${esc(a.name)}</option>`)
      .join("") || '<option value="">Cadastre uma conta</option>';
  document.querySelector("#tx-card").innerHTML = cards
    .map((c) => `<option value="${c.id}">${esc(c.name)}</option>`)
    .join("");
}
function toggleTxFields() {
  const method = document.querySelector('[name="paymentMethod"]').value,
    type = document.querySelector('[name="type"]').value;
  document
    .querySelector("#card-field")
    .classList.toggle("hidden", method !== "card" || type !== "expense");
  document
    .querySelector("#installments-field")
    .classList.toggle("hidden", method !== "card" || type !== "expense");
  document
    .querySelector("#account-field")
    .classList.toggle("hidden", method === "card" && type === "expense");
  const isInstance = !!document.querySelector("#transaction-form").dataset.instance,
    recurringOn = document.querySelector("#tx-recurring").checked;
  document.querySelector("#recurring-field").classList.toggle("hidden", isInstance);
  document
    .querySelector("#recurring-until-field")
    .classList.toggle("hidden", isInstance || !recurringOn);
  document.querySelector("#recurring-every-field").classList.toggle("hidden", isInstance || !recurringOn);
  document.querySelector("#recurring-instance-note").classList.toggle("hidden", !isInstance);
  const isCardExp = type === "expense" && method === "card";
  document.querySelector("#tx-date-label").childNodes[0].textContent =
    type === "income" ? "Data de recebimento" : isCardExp ? "Data da compra" : "Vencimento";
  document.querySelector("#recurring-text").textContent =
    type === "income"
      ? "Receita fixa: repetir (ex.: salário). Deixe desmarcado para reembolso, venda ou renda extra."
      : isCardExp
        ? "Fixa no cartão: repetir (ex.: assinatura mensal ou anual)"
        : "Conta fixa: repetir (ex.: aluguel, luz, internet, IPTU)";
  document.querySelector("#tx-date-note").textContent =
    type === "income"
      ? "Use o dia em que o dinheiro cai (ex.: 05/01/2027). Se for fixa, os próximos meses repetem esse dia."
      : isCardExp
        ? "Dia em que você passou o cartão. A fatura é calculada sozinha pelo dia de fechamento."
        : "Use o dia em que a conta vence, não o dia de hoje (ex.: aluguel vence dia 10 → 10/12/2026). Se for fixa, os próximos meses repetem esse dia.";
  fillSelects();
}
async function saveTransaction(e) {
  e.preventDefault();
  const f = new FormData(e.target),
    id = f.get("id") || "",
    previous = transactions.find((t) => t.id === id),
    type = f.get("type"),
    method = f.get("paymentMethod"),
    amount = cents(f.get("amount"));
  if (amount <= 0) {
    alert("Informe um valor válido.");
    return;
  }
  if (type !== "expense" && method === "card") {
    alert("Cartão de crédito está disponível apenas para despesas.");
    return;
  }
  if (type === "transfer") {
    alert(
      "Transferências entre contas serão habilitadas na próxima iteração para evitar movimentações incompletas.",
    );
    return;
  }
  if (method === "account" && !f.get("accountId")) {
    alert(
      "Cadastre uma conta bancária antes de registrar movimentações por conta.",
    );
    return;
  }
  const recurring = !previous?.recurrenceId && f.get("recurring") === "on",
    recurringUntil = recurring ? f.get("recurringUntil") || null : null,
    recurEvery = recurring ? Math.max(1, Number(f.get("recurEvery")) || 1) : 1;
  if (recurring && method === "card" && Number(f.get("installments")) > 1) {
    alert("Conta fixa no cartão deve ser à vista (1x). Ex.: assinaturas.");
    return;
  }
  const existingInstallments = transactions.filter((t) => t.parentId === id);
  if (id && existingInstallments.some((t) => t.status === "paid")) {
    alert(
      "Esta compra já possui parcelas pagas. Não é possível editá-la sem alterar o histórico confirmado.",
    );
    return;
  }
  const n =
      method === "card"
        ? Math.max(1, Math.min(48, Number(f.get("installments")) || 1))
        : 1,
    card =
      method === "card" ? cards.find((c) => c.id === f.get("cardId")) : null;
  if (method === "card" && !previous?.recurrenceId) {
    if (!card) {
      alert("Selecione um cartão cadastrado.");
      return;
    }
    const available = (card.limitCents || 0) - cardUsedCents(card.id, id);
    if (
      amount > available &&
      !confirm(
        `Atenção: o valor (${money(amount)}) passa do limite disponível estimado (${money(Math.max(0, available))}). Se a compra já aconteceu, registre mesmo assim e confira as faturas. Registrar?`,
      )
    )
      return;
  }
  if (method === "card" && !card) {
    alert("Selecione um cartão cadastrado.");
    return;
  }
  const referenceDate = f.get("dueDate") || today(),
    entryDate = referenceDate,
    base = {
      id: id || uuid(),
      type,
      description: f.get("description").trim(),
      categoryId: f.get("categoryId") || null,
      amountCents: amount,
      originalAmountCents: amount,
      paymentMethod: method,
      accountId: method === "account" ? f.get("accountId") : null,
      cardId: card?.id || null,
      installments: n,
      entryDate,
      dueDate: referenceDate,
      createdAt: previous?.createdAt || new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      status: method !== "card" && previous?.status === "paid" ? "paid" : "pending",
      paidAt: method !== "card" ? previous?.paidAt || null : null,
      competence: (type === "income" ? referenceDate : entryDate).slice(0, 7),
      generatedFromCard: false,
      checked: !!previous?.checked,
      postedToInvoice: !!previous?.postedToInvoice,
      recurring,
      recurrenceEnd: recurringUntil,
      recurEvery,
      recurrenceSkips: previous?.recurrenceSkips || [],
      ...(previous?.recurrenceId
        ? {
            recurring: false,
            recurrenceId: previous.recurrenceId,
            recurrenceIndex: previous.recurrenceIndex,
            customized: true,
            recurrenceEnd: undefined,
            recurrenceSkips: undefined,
          }
        : {}),
    };
  for (const child of existingInstallments) await del("transactions", child.id);
  if (method === "card" && n > 1) {
    const per = Math.floor(amount / n),
      remainder = amount - per * n;
    for (let i = 0; i < n; i++) {
      const d = addMonthsClamped(referenceDate, i);
      await put("transactions", {
        ...base,
        id: uuid(),
        description: `${base.description} (${i + 1}/${n})`,
        amountCents: per + (i === n - 1 ? remainder : 0),
        dueDate: d,
        competence: d.slice(0, 7),
        status: "pending",
        paidAt: null,
        generatedFromCard: true,
        parentId: base.id,
        installmentNumber: i + 1,
      });
    }
  }
  await put("transactions", base);
  // Série fixa: alterou o original => regenera as previsões futuras não pagas/editadas.
  if (previous && previous.recurring && !previous.recurrenceId) {
    await clearPendingInstances(base.id);
  }
  await refresh();
  e.target.reset();
  delete e.target.dataset.instance;
  e.target.elements.id.value = "";
  document.querySelector("#transaction-dialog h2").textContent =
    "Novo lançamento";
  document.querySelector("#transaction-dialog").close();
  fillSelects();
  render();
}
async function saveInvoicePayment(e) {
  e.preventDefault();
  const f = new FormData(e.target),
    card = cards.find((c) => c.id === f.get("cardId")),
    key = f.get("invoiceKey"),
    amount = cents(f.get("amount")),
    date = f.get("paidDate") || today();
  if (!card || !key) return;
  if (amount <= 0) {
    alert("Informe um valor válido.");
    return;
  }
  const inv = buildInvoice(card, key);
  if (amount > inv.outstanding && !e.target.elements.settles?.checked && !confirm(`O valor passa do que está em aberto (${money(inv.outstanding)}). Registrar mesmo assim?`)) return;
  const settles = !!e.target.elements.settles?.checked;
  await put("transactions", {
    id: uuid(),
    settlesInvoice: settles,
    type: "card_payment",
    description: `Pagamento fatura ${card.name} • ${invoiceLabel(key)}`,
    categoryId: null,
    amountCents: amount,
    originalAmountCents: amount,
    paymentMethod: "account",
    accountId: f.get("accountId"),
    cardId: card.id,
    invoiceKey: key,
    installments: 1,
    entryDate: date,
    dueDate: date,
    competence: date.slice(0, 7),
    status: "paid",
    paidAt: date,
    generatedFromCard: false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await refresh();
  document.querySelector("#invoice-dialog").close();
  render();
}
async function saveAccount(e) {
  e.preventDefault();
  const f = new FormData(e.target),
    id = f.get("id") || uuid(),
    old = accounts.find((a) => a.id === id);
  await put("accounts", {
    id,
    name: f.get("name").trim(),
    bank: f.get("bank"),
    openingBalanceCents: cents(f.get("openingBalance")),
    createdAt: old?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await refresh();
  e.target.reset();
  e.target.elements.id.value = "";
  document.querySelector("#account-dialog h2").textContent =
    "Nova conta bancária";
  document.querySelector("#account-dialog").close();
  fillSelects();
  render();
}
async function saveCard(e) {
  e.preventDefault();
  const f = new FormData(e.target),
    id = f.get("id") || uuid(),
    old = cards.find((c) => c.id === id),
    limitCents = cents(f.get("limit")),
    used = cardUsedCents(id);
  if (
    limitCents < used &&
    !confirm(
      `O novo limite (${money(limitCents)}) é menor que o utilizado estimado (${money(used)}). Salvar mesmo assim?`,
    )
  )
    return;
  await put("cards", {
    id,
    name: f.get("name").trim(),
    bank: f.get("bank"),
    limitCents,
    closingDay: Number(f.get("closingDay")),
    dueDay: Number(f.get("dueDay")),
    budgetCents: old?.budgetCents || 0,
    budgetByMonth: old?.budgetByMonth || {},
    usedOffsetCents: old?.usedOffsetCents || 0,
    calibratedAt: old?.calibratedAt || null,
    calAt: old?.calAt || null,
    calBankUsedCents: old?.calBankUsedCents ?? null,
    active: true,
    createdAt: old?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await refresh();
  e.target.reset();
  e.target.elements.id.value = "";
  document.querySelector("#card-dialog").close();
  fillSelects();
  render();
}
async function saveGoal(e) {
  e.preventDefault();
  const f = new FormData(e.target),
    id = f.get("id") || uuid(),
    old = goals.find((g) => g.id === id),
    target = cents(f.get("target")),
    saved = cents(f.get("saved"));
  if (
    saved > target &&
    !confirm("O valor acumulado supera a meta. Deseja continuar?")
  )
    return;
  await put("goals", {
    id,
    name: f.get("name").trim(),
    targetCents: target,
    savedCents: saved,
    allocatedCents: old?.allocatedCents || 0,
    deadline: f.get("deadline") || null,
    createdAt: old?.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  });
  await refresh();
  e.target.reset();
  e.target.elements.id.value = "";
  document.querySelector("#goal-dialog h2").textContent =
    "Nova meta financeira";
  document.querySelector("#goal-dialog").close();
  render();
}
function parseCsvRows(text) {
  const delimiter = (text.split(/\r?\n/, 1)[0] || "").includes(";") ? ";" : ",",
    rows = [];
  let row = [],
    field = "",
    quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field.trim());
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  row.push(field.trim());
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}
function parseFiesDate(value) {
  const text = String(value || "").trim(),
    iso = text.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (iso)
    return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
  const br = text.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
  return br
    ? `${br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`
    : "";
}
async function importFiesSchedule(file) {
  try {
    const rows = parseCsvRows(await file.text());
    if (rows.length < 2)
      throw new Error(
        "O arquivo deve conter cabeçalho e pelo menos uma parcela.",
      );
    const headers = rows[0].map((h) =>
        h
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .toLowerCase(),
      ),
      labelIndex = headers.findIndex(
        (h) =>
          h.includes("parcela") || h.includes("identificacao") || h === "label",
      ),
      dateIndex = headers.findIndex(
        (h) =>
          h.includes("vencimento") || h.includes("data") || h.includes("due"),
      ),
      amountIndex = headers.findIndex(
        (h) => h.includes("valor") || h.includes("amount"),
      );
    if (labelIndex < 0 || dateIndex < 0 || amountIndex < 0)
      throw new Error("Use cabeçalhos para Parcela, Vencimento e Valor.");
    const existing = new Set(
        fies.map((x) => `${x.label}|${x.dueDate}|${x.amountCents}`),
      ),
      records = [],
      invalid = [];
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i],
        label = r[labelIndex] || `Parcela ${i}`,
        dueDate = parseFiesDate(r[dateIndex]),
        rawAmount = (r[amountIndex] || "").replace(/\s/g, "");
      const amountCents = cents(rawAmount);
      if (!dueDate || amountCents <= 0) {
        invalid.push(i + 1);
        continue;
      }
      const key = `${label}|${dueDate}|${amountCents}`;
      if (existing.has(key)) continue;
      existing.add(key);
      records.push({
        id: uuid(),
        label: String(label).trim(),
        amountCents,
        dueDate,
        paid: false,
        categoryPaidCents: 0,
        createdAt: new Date().toISOString(),
      });
    }
    if (!records.length) {
      alert(
        invalid.length
          ? `Nenhuma parcela válida foi encontrada. Linhas inválidas: ${invalid.join(", ")}`
          : "Nenhuma parcela nova para importar; os registros já existem.",
      );
      return;
    }
    if (
      !confirm(
        `Importar ${records.length} parcela(s) do cronograma?${invalid.length ? ` ${invalid.length} linha(s) inválida(s) serão ignoradas.` : ""}`,
      )
    )
      return;
    for (const record of records) await put("fiesInstallments", record);
    await refresh();
    render();
    alert(
      `${records.length} parcela(s) importada(s).${invalid.length ? ` Linhas ignoradas: ${invalid.join(", ")}` : ""}`,
    );
  } catch (err) {
    alert("Não foi possível importar o cronograma: " + err.message);
  } finally {
    const input = document.querySelector("#fies-import-file");
    if (input) input.value = "";
  }
}
async function saveFies(e) {
  e.preventDefault();
  const f = new FormData(e.target);
  await put("fiesInstallments", {
    id: uuid(),
    label: f.get("label").trim(),
    amountCents: cents(f.get("amount")),
    dueDate: f.get("dueDate"),
    paid: false,
    categoryPaidCents: 0,
    createdAt: new Date().toISOString(),
  });
  await refresh();
  e.target.reset();
  document.querySelector("#fies-dialog").close();
  render();
}
async function exportBackup() {
  await refresh();
  const payload = {
    app: "PFS",
    version: "2.0.0",
    exportedAt: new Date().toISOString(),
    data: {
      transactions,
      accounts,
      cards,
      categories,
      goals,
      fiesInstallments: fies,
    },
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = url;
  a.download = `PFS_backup_${today()}.json`;
  a.click();
  URL.revokeObjectURL(url);
}
async function importBackup() {
  const input = document.querySelector("#import-file"),
    file = input.files[0];
  if (!file) {
    alert("Selecione um arquivo JSON.");
    return;
  }
  if (
    !confirm(
      "A restauração substituirá todos os dados atuais do PFS. Você exportou um backup antes de continuar?",
    )
  )
    return;
  try {
    const p = JSON.parse(await file.text());
    if (p.app !== "PFS" || !p.data)
      throw new Error("Arquivo não reconhecido como backup PFS.");
    p.data.categories = p.data.categories || [];
    if (
      !p.data.categories.some(
        (c) =>
          c.type === "expense" &&
          String(c.name || "").toLocaleLowerCase("pt-BR") === "metas",
      )
    )
      p.data.categories.push({
        id: uuid(),
        name: "Metas",
        type: "expense",
        active: true,
        system: true,
        createdAt: new Date().toISOString(),
      });
    if (
      !p.data.categories.some(
        (c) =>
          c.type === "expense" &&
          String(c.name || "").toLocaleLowerCase("pt-BR") === "fies",
      )
    )
      p.data.categories.push({
        id: uuid(),
        name: "FIES",
        type: "expense",
        active: true,
        system: true,
        createdAt: new Date().toISOString(),
      });
    for (const s of STORES) for (const id of [...MEM[s].keys()]) await del(s, id);
    await Promise.all(
      Object.entries({
        transactions: p.data.transactions || [],
        accounts: p.data.accounts || [],
        cards: p.data.cards || [],
        categories: p.data.categories || [],
        goals: p.data.goals || [],
        fiesInstallments: p.data.fiesInstallments || [],
      }).map(([s, arr]) => Promise.all(arr.map((x) => put(s, x)))),
    );
    await refresh();
    alert("Backup restaurado.");
    render();
  } catch (err) {
    alert("Não foi possível restaurar: " + err.message);
  }
}
document
  .querySelectorAll(".nav-item")
  .forEach((b) => b.addEventListener("click", () => setView(b.dataset.view)));
document.querySelector("#quick-add").onclick = () => {
  const f = document.querySelector("#transaction-form");
  f.reset();
  delete f.dataset.instance;
  f.elements.id.value = "";
  document.querySelector("#transaction-dialog h2").textContent =
    "Novo lançamento";
  toggleTxFields();
  document.querySelector("#tx-date").value = today();
  document.querySelector("#transaction-dialog").showModal();
};
document
  .querySelectorAll("[data-close]")
  .forEach(
    (b) => (b.onclick = () => document.getElementById(b.dataset.close).close()),
  );
document
  .querySelector('[name="paymentMethod"]')
  .addEventListener("change", toggleTxFields);
document
  .querySelector('[name="type"]')
  .addEventListener("change", toggleTxFields);
// Assinatura no cartão já nasce como conta fixa (os meses seguintes viram "assinaturas previstas").
function autoCheckSubscription() {
  const f = document.querySelector("#transaction-form");
  if (f.dataset.instance || f.elements.id.value) return;
  if (f.elements.paymentMethod.value === "card" && f.elements.type.value === "expense" && isSubscriptionCategory(f.elements.categoryId.value)) {
    f.elements.recurring.checked = true;
    f.elements.installments.value = 1;
    const keepCat = f.elements.categoryId.value;
    toggleTxFields();
    f.elements.categoryId.value = keepCat;
  }
}
document.querySelector("#tx-category").addEventListener("change", autoCheckSubscription);
document.querySelector('[name="paymentMethod"]').addEventListener("change", autoCheckSubscription);
document.querySelector("#tx-recurring").addEventListener("change", () => {
  const keepCat = document.querySelector("#tx-category").value;
  toggleTxFields();
  document.querySelector("#tx-category").value = keepCat;
});
document
  .querySelector("#transaction-form")
  .addEventListener("submit", saveTransaction);
document.querySelector("#account-form").addEventListener("submit", saveAccount);
document.querySelector("#card-form").addEventListener("submit", saveCard);
document.querySelector("#goal-form").addEventListener("submit", saveGoal);
document.querySelector("#fies-form").addEventListener("submit", saveFies);
document.querySelector("#fies-pay-form").addEventListener("submit", saveFiesPay);
document.querySelector("#fies-gen-form").addEventListener("submit", saveFiesGen);
document.querySelector("#invoice-form").addEventListener("submit", saveInvoicePayment);
// Tema: claro/escuro (lembrado neste navegador)
function applyTheme(theme) {
  document.documentElement.dataset.theme = theme;
  const b = document.querySelector("#theme-toggle");
  if (b) b.textContent = theme === "dark" ? "☀ Claro" : "☾ Escuro";
  applyAccent(currentAccent);
}
// ===== V2.1: cor de destaque (uma cor só, escolhida pelo usuário) =====
const ACCENT_GROUPS = [
  ["Verdes", ["#9FB056", "#00924A", "#14655E", "#4C5222", "#7C763A", "#888148", "#2F7D4A", "#5A8A73", "#1E4032"]],
  ["Azuis e petróleo", ["#23727A", "#46677F", "#6A8CA6", "#5A86BD", "#3F6FA8", "#1F3F7A", "#1428C8", "#14284B"]],
  ["Terrosos", ["#C2875F", "#B67B3F", "#C9A24B", "#7B4A2A", "#655F41", "#46432D", "#8C6B4F"]],
  ["Outros", ["#8A72A8", "#9A659B", "#C16D45", "#B5475A", "#566575", "#2B3440"]],
];
let currentAccent = null;
function hexToRgb(h) { const n = parseInt(h.slice(1), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; }
function luminance(h) {
  return hexToRgb(h).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); })
    .reduce((acc, v, i) => acc + v * [0.2126, 0.7152, 0.0722][i], 0);
}
function mixWhite(h, t) { return "#" + hexToRgb(h).map((v) => Math.round(v + (255 - v) * t).toString(16).padStart(2, "0")).join(""); }
function applyAccent(hex) {
  currentAccent = /^#[0-9a-f]{6}$/i.test(hex || "") ? hex.toUpperCase() : null;
  const root = document.documentElement;
  try { if (currentAccent) localStorage.setItem("pfs_accent", currentAccent); else localStorage.removeItem("pfs_accent"); } catch (e) {}
  if (!currentAccent) {
    root.classList.remove("has-accent");
    ["--accent", "--on-accent", "--accent-line"].forEach((v) => root.style.removeProperty(v));
  } else {
    const L = luminance(currentAccent);
    root.classList.add("has-accent");
    root.style.setProperty("--accent", currentAccent);
    root.style.setProperty("--on-accent", L > 0.36 ? "#1b2128" : "#ffffff");
    const dark = root.dataset.theme === "dark";
    root.style.setProperty("--accent-line", dark && L < 0.2 ? mixWhite(currentAccent, 0.45) : currentAccent);
  }
  renderAccentGrid();
  if (typeof render === "function" && document.querySelector(".forecast-svg")) render();
}
function loadAccentSetting() {
  const s = MEM.settings && MEM.settings.get("ui_accent");
  const hex = s ? s.color : null;
  if ((hex || null) !== currentAccent) applyAccent(hex);
}
async function saveAccent(hex) {
  applyAccent(hex);
  if (currentAccent) await put("settings", { id: "ui_accent", color: currentAccent });
  else if (MEM.settings && MEM.settings.has("ui_accent")) await del("settings", "ui_accent");
}
function renderAccentGrid() {
  const grid = document.querySelector("#accent-grid");
  if (!grid) return;
  grid.innerHTML = ACCENT_GROUPS.map(([name, list]) => `<div><div class="accent-group-name">${name}</div><div class="accent-row">${list
    .map((h) => `<button type="button" class="accent-swatch${h === currentAccent ? " selected" : ""}" data-accent="${h}" title="${h}" aria-label="Cor ${h}" style="background:${h};--on-sw:${luminance(h) > 0.36 ? "#1b2128" : "#fff"}"></button>`)
    .join("")}</div></div>`).join("");
  const hexEl = document.querySelector("#accent-hex");
  if (hexEl) hexEl.textContent = currentAccent ? "Atual: " + currentAccent : "Atual: padrão do app";
  const c = document.querySelector("#accent-custom");
  if (c && currentAccent) c.value = currentAccent.toLowerCase();
}
(() => {
  let cached = null;
  try { cached = localStorage.getItem("pfs_accent"); } catch (e) {}
  if (cached) applyAccent(cached);
  document.querySelector("#accent-btn").onclick = () => { renderAccentGrid(); document.querySelector("#accent-dialog").showModal(); };
  document.querySelector("#accent-grid").addEventListener("click", (e) => {
    const b = e.target.closest("[data-accent]");
    if (b) saveAccent(b.dataset.accent);
  });
  document.querySelector("#accent-custom").addEventListener("change", (e) => saveAccent(e.target.value));
  document.querySelector("#accent-reset").onclick = () => saveAccent(null);
})();
(() => {
  let saved = null;
  try { saved = localStorage.getItem("pfs_theme"); } catch (e) {}
  applyTheme(saved || (window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  document.querySelector("#theme-toggle").onclick = () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(next);
    try { localStorage.setItem("pfs_theme", next); } catch (e) {}
  };
  document.querySelector("#fab-quick").onclick = openQuickAdd;
  document.querySelector("#quick-form").addEventListener("submit", saveQuickAdd);
  document.querySelector("#quick-amount").addEventListener("input", (e) => (e.target.value = maskBRL(e.target.value)));
  document.querySelector("#quick-full").onclick = () => {
    document.querySelector("#quick-dialog").close();
    document.querySelector("#quick-add").click();
  };
  // Atalho de teclado: N abre o lançamento rápido
  document.addEventListener("keydown", (e) => {
    if (e.key.toLowerCase() === "n" && !e.ctrlKey && !e.metaKey && !e.altKey && !/input|select|textarea/i.test(document.activeElement?.tagName || "") && !document.querySelector("dialog[open]")) {
      e.preventDefault();
      openQuickAdd();
    }
  });
})();
// V2.10: categorias separadas em essencial x cortável. As antigas que misturavam os dois viram "legado":
// continuam visíveis com seus lançamentos, mas somem da escolha; quando ficam vazias, são desativadas.
const CATS_V2 = [
  ["cat-v2-mercado", "Mercado", true],
  ["cat-v2-delivery", "Delivery/Restaurante", false],
  ["cat-v2-cuidados", "Cuidados pessoais", true],
  ["cat-v2-roupas", "Roupas", false],
  ["cat-v2-compras-pessoais", "Compras pessoais", false],
  ["cat-v2-presentes", "Presentes", false],
  ["cat-v2-lazer", "Lazer", false],
  ["cat-v2-contas-casa", "Contas da casa", true],
  ["cat-v2-itens-casa", "Itens para casa", false],
  ["cat-v2-remedios", "Remédios", true],
  ["cat-v2-consultas", "Consultas/Terapia", true],
];
const CATS_LEGACY = ["alimentacao", "pessoal", "moradia", "saude", "outros"];
const CATS_FLAGS = { transporte: true, financeiro: true, fies: true, metas: true, assinaturas: false, viagens: false };
async function migrateCategoriesV2() {
  let changed = false;
  for (const [id, name, essential] of CATS_V2) {
    if (categories.some((c) => c.id === id || (c.type === "expense" && normName(c.name) === normName(name) && !c.legacy))) continue;
    await put("categories", { id, name, type: "expense", active: true, essential, createdAt: new Date().toISOString() });
    changed = true;
  }
  if (!categories.some((c) => c.type === "income" && normName(c.name).startsWith("emprestimo"))) {
    await put("categories", { id: "cat-v2-emprestimo", name: "Empréstimo/Financiamento", type: "income", active: true, createdAt: new Date().toISOString() });
    changed = true;
  }
  const done = MEM.settings && MEM.settings.get("migration_cats_v2");
  for (const c of categories) {
    if (c.type !== "expense") continue;
    const n = normName(c.name), upd = {};
    if (!done && CATS_LEGACY.includes(n) && !c.legacy) upd.legacy = true;
    if (!done && n in CATS_FLAGS && typeof c.essential !== "boolean") upd.essential = CATS_FLAGS[n];
    // Categoria antiga só aparece enquanto tiver lançamentos.
    if (c.legacy || upd.legacy) {
      const used = transactions.some((t) => t.categoryId === c.id);
      if (c.active !== used) upd.active = used;
    }
    if (Object.keys(upd).length) { await put("categories", { ...c, ...upd, updatedAt: new Date().toISOString() }); changed = true; }
  }
  if (!done) { await put("settings", { id: "migration_cats_v2", at: new Date().toISOString() }); changed = true; }
  if (changed) await refresh();
}
// Muda a categoria do lançamento e da "família": todas as parcelas da compra ou todos os meses da conta fixa.
async function recategorize(t, catId) {
  const fam = new Set([t.id]);
  const root = t.parentId || t.recurrenceId || t.id;
  fam.add(root);
  for (const x of transactions) if (x.parentId === root || x.recurrenceId === root) fam.add(x.id);
  for (const id of fam) {
    const x = transactions.find((y) => y.id === id);
    if (x && x.categoryId !== catId) await put("transactions", { ...x, categoryId: catId, updatedAt: new Date().toISOString() });
  }
  return fam.size;
}
let recatMonth = "all";
function recatHTML() {
  const legacyIds = new Set(categories.filter((c) => c.legacy && c.type === "expense").map((c) => c.id));
  if (!legacyIds.size) return "";
  const shown = transactions
    .filter((t) => legacyIds.has(t.categoryId) && !t.parentId && !(t.recurrenceId && transactions.some((b) => b.id === t.recurrenceId)))
    .map((t) => ({ t, k: t.paymentMethod === "card" ? t.invoiceKey || monthKey(t.dueDate) : monthKey(t.dueDate || t.entryDate) }));
  const months = [...new Set(shown.map((x) => x.k))].sort();
  const list = shown.filter((x) => recatMonth === "all" || x.k === recatMonth).sort((a, b) => a.k.localeCompare(b.k) || b.t.amountCents - a.t.amountCents);
  const opts = categories.filter((c) => c.active && !c.legacy && c.type === "expense").sort((a, b) => a.name.localeCompare(b.name, "pt-BR"));
  if (!shown.length) return "";
  return `<section class="card" style="margin-bottom:16px"><div class="section-head"><div><h2>Recategorizar lançamentos <span class="badge yellow">${shown.length}</span></h2><div class="section-sub">Estes lançamentos ainda estão em categorias antigas (${[...legacyIds].map((id) => esc(categoryName(id))).join(", ")}), que misturam essencial com cortável. Escolha a nova categoria: ela vale para a compra inteira (todas as parcelas) ou para todos os meses da conta fixa. Quando uma categoria antiga ficar vazia, ela some.</div></div><label class="period-filter">Mês<select id="recat-month"><option value="all">Todos</option>${months.map((m) => `<option value="${m}" ${recatMonth === m ? "selected" : ""}>${invoiceLabel(m)}</option>`).join("")}</select></label></div>
<div class="table-wrap"><table><thead><tr><th>Mês</th><th>Lançamento</th><th>Agora</th><th>Valor</th><th>Nova categoria</th></tr></thead><tbody>${list
    .map(({ t, k }) => `<tr><td>${invoiceLabel(k)}</td><td><strong>${esc(t.description)}</strong><div class="row-meta">${t.paymentMethod === "card" ? "Cartão" : isFixed(t) ? "Conta fixa (todos os meses)" : "Conta"}${t.installments > 1 ? ` • ${t.installments}x (todas as parcelas)` : ""}</div></td><td>${esc(categoryName(t.categoryId))}</td><td class="money">${money(t.amountCents)}</td><td><select data-recat="${t.id}"><option value="">Escolher…</option>${opts.map((c) => `<option value="${c.id}">${esc(c.name)} • ${isEssentialCat(c.id) ? "essencial" : "cortável"}</option>`).join("")}</select></td></tr>`)
    .join("") || '<tr><td colspan="5" class="empty">Nada neste mês.</td></tr>'}</tbody></table></div></section>`;
}
// Chamado por cloud.js depois que o cofre é aberto.
async function bootApp() {
  try {
    db = await openDB();
    await seed();
    await refresh();
    await migrateCategoriesV2();
    await planSyncFies();
    await guideInit();
    loadAccentSetting();
    fillSelects();
    toggleTxFields();
    bindMoneyMasks();
    render();
    casaStart();
  } catch (e) {
    document.querySelector("#view").innerHTML =
      `<div class="notice red">Não foi possível abrir os dados: ${esc(e.message)}.</div>`;
  }
}
// V2.2: números clicáveis levam para a aba certa.
document.querySelector("#view").addEventListener("click", (e) => {
  const el = e.target.closest("[data-nav]");
  if (!el || e.target.closest("button,a,input,select,textarea,summary,label")) return;
  if (el.dataset.navCard) {
    selectedInvoiceCard = el.dataset.navCard;
    selectedInvoiceKey = el.dataset.navKey || null;
  }
  setView(el.dataset.nav);
  window.scrollTo({ top: 0 });
});
// Recarrega a tela depois que chegam dados de outro aparelho.
async function reloadFromCloud() {
  await refresh();
  await migrateCategoriesV2();
  await planSyncFies();
  loadAccentSetting();
  fillSelects();
  render();
  casaPublish().catch(() => {});
}
