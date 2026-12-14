import { extractPdfText } from "./pdf-reader.js";
import { processExtractedText } from "./audit.js";
import { backendRequest, getBackendConfig } from "./backend.js";

const input = document.querySelector("#consumption-file-input");
const selectButton = document.querySelector("#consumption-select-files");
const dropZone = document.querySelector("#consumption-drop-zone");
const summary = document.querySelector("#consumption-summary");
const resultsSection = document.querySelector("#consumption-results-section");
const results = document.querySelector("#consumption-results");
const importButton = document.querySelector("#consumption-import");
const clearButton = document.querySelector("#consumption-clear");
const batchMessage = document.querySelector("#consumption-batch-message");
const failuresSection = document.querySelector("#consumption-failures");
const failuresCount = document.querySelector("#consumption-failures-count");
const failuresList = document.querySelector("#consumption-failures-list");
const copyFailuresButton = document.querySelector("#consumption-copy-failures");
const clearFailuresButton = document.querySelector("#consumption-clear-failures");

const state = {
  entries: new Map(),
  sequence: 1,
  loteId: crypto.randomUUID(),
  deparas: [],
  busy: false,
  totalFiles: 0,
  failedFiles: [],
};

if (input && selectButton && dropZone) {
  selectButton.addEventListener("click", event => { event.stopPropagation(); input.click(); });
  dropZone.addEventListener("click", () => input.click());
  dropZone.addEventListener("keydown", event => {
    if (event.key === "Enter" || event.key === " ") input.click();
  });
  input.addEventListener("change", () => handleFiles([...input.files]));

  ["dragenter", "dragover"].forEach(type => dropZone.addEventListener(type, event => {
    event.preventDefault();
    dropZone.classList.add("dragover");
  }));
  ["dragleave", "drop"].forEach(type => dropZone.addEventListener(type, event => {
    event.preventDefault();
    dropZone.classList.remove("dragover");
  }));
  dropZone.addEventListener("drop", event => handleFiles([...event.dataTransfer.files]));

  clearButton.addEventListener("click", clearBatch);
  importButton.addEventListener("click", importConsumption);
  results.addEventListener("click", onResultsClick);
  copyFailuresButton?.addEventListener("click", copyFailureNames);
  clearFailuresButton?.addEventListener("click", clearFailures);

  window.addEventListener("auditopme:backend-connected", () => {
    loadDeparas();
    updateSummary();
  });
  window.addEventListener("auditopme:backend-disconnected", updateSummary);

  if (getBackendConfig().token) loadDeparas();
}

async function handleFiles(files) {
  const pdfs = files.filter(file => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"));
  if (!pdfs.length || state.busy) return;

  summary.classList.remove("hidden");
  resultsSection.classList.remove("hidden");

  for (const file of pdfs) {
    state.totalFiles += 1;
    updateSummary();

    try {
      const extracted = await extractPdfText(file);
      const processed = processExtractedText(extracted.text, file, extracted);
      const note = processed.note;
      applyDepara(note);
      const assessment = assessConsumption(note);

      if (!assessment.ready) {
        state.failedFiles.push({
          fileName: file.name,
          reasons: assessment.errors.length ? assessment.errors : ["Não foi possível validar os campos obrigatórios."],
        });
        refreshFailures();
        updateSummary();
        continue;
      }

      const id = `consumo-${state.sequence++}`;
      state.entries.set(id, {
        id,
        fileName: file.name,
        note,
        warnings: assessment.warnings,
        imported: false,
        duplicate: false,
      });
      refresh();
    } catch (error) {
      console.error("Falha na leitura de consumo:", file.name, error);
      state.failedFiles.push({
        fileName: file.name,
        reasons: [error?.message || "Erro inesperado durante a leitura do PDF."],
      });
      refreshFailures();
      updateSummary();
    }
  }

  input.value = "";
}

function assessConsumption(note) {
  const errors = [];
  const warnings = [];
  const addError = message => { if (message && !errors.includes(message)) errors.push(message); };
  const addWarning = message => { if (message && !warnings.includes(message)) warnings.push(message); };

  if (!note || note.sistema?.status === "NAO_RECONHECIDO") addError("Layout não reconhecido.");
  if (!note?.paciente?.nome) addError("Paciente não identificado.");
  if (!note?.cirurgia?.data) addError("Data da cirurgia não identificada.");
  if (!(note?.cirurgia?.tipoPadronizado || note?.cirurgia?.tipoOriginal)) addWarning("Tipo de cirurgia não informado no documento.");
  if (!note?.documento?.fornecedor) addError("Fornecedor não identificado.");
  if (!note?.documento?.numeroNF) addError("Número da NF não identificado.");
  if (!note?.nota?.dataEmissao) addError("Data de emissão não identificada.");
  if (!Array.isArray(note?.itens) || !note.itens.length) addError("Nenhum item identificado.");

  (note?.sistema?.alertas || []).forEach(alert => {
    if (alert.message === "Tipo de cirurgia não identificado.") {
      addWarning("Tipo de cirurgia não informado no documento.");
      return;
    }
    if (alert.level === "error") addError(alert.message);
    else addWarning(alert.message);
  });

  if (!note?.paciente?.cpf) addWarning("CPF não localizado.");
  if (!note?.profissionais?.medicos?.length) addWarning("Médico(s) não localizado(s).");

  return { ready: errors.length === 0, errors, warnings };
}

function applyDepara(note) {
  if (!note) return;
  const cnpj = digits(note.documento?.cnpjFornecedor);
  const layout = normalize(note.sistema?.layout);
  const original = note.cirurgia?.tipoOriginal || "";
  const rule = state.deparas.find(item =>
    item.field === "tipoCirurgia" &&
    digits(item.supplierCnpj) === cnpj &&
    normalize(item.layout) === layout &&
    normalize(item.from) === normalize(original)
  );
  if (rule) note.cirurgia.tipoPadronizado = rule.to;
}

async function loadDeparas() {
  if (!getBackendConfig().token) return;
  try {
    const result = await backendRequest("listDeparas", {}, { timeout: 20000 });
    state.deparas = Array.isArray(result?.rules) ? result.rules : [];
    for (const entry of state.entries.values()) applyDepara(entry.note);
    refresh();
  } catch (error) {
    console.warn("Não foi possível carregar De-Para para consumo:", error);
  }
}

function onResultsClick(event) {
  const button = event.target.closest("[data-consumption-action]");
  if (!button) return;
  const card = button.closest(".consumption-card");
  const id = card?.dataset.entryId;
  if (!id) return;

  if (button.dataset.consumptionAction === "remove") {
    state.entries.delete(id);
    refresh();
  }
}

function refresh() {
  results.innerHTML = "";
  for (const entry of state.entries.values()) results.appendChild(renderEntry(entry));
  updateSummary();
}

function renderEntry(entry) {
  const note = entry.note;
  const details = document.createElement("details");
  details.className = `consumption-card${entry.imported ? " importado" : ""}`;
  details.dataset.entryId = entry.id;

  const status = entry.imported ? "Importada" : entry.duplicate ? "Já importada" : "Pronta";
  const statusClass = entry.imported ? "imported" : entry.duplicate ? "warning" : "success";
  const procedure = note.cirurgia.tipoPadronizado || note.cirurgia.tipoOriginal || "—";

  details.innerHTML = `
    <summary class="consumption-row">
      <span class="consumption-patient">NF ${escapeHtml(note.documento.numeroNF)} • ${escapeHtml(note.paciente.nome)}</span>
      <span>${escapeHtml(note.cirurgia.data)}</span>
      <span class="consumption-procedure">${escapeHtml(procedure)}</span>
      <span>${note.itens.length} ${note.itens.length === 1 ? "item" : "itens"}</span>
      <span class="status-badge ${statusClass}">${status}</span>
    </summary>
    <div class="consumption-details">
      ${renderMeta(entry)}
      ${renderWarnings(entry)}
      ${renderItems(entry)}
      ${entry.imported || entry.duplicate || state.busy ? "" : '<div class="consumption-actions"><button type="button" class="btn btn-secondary btn-compact" data-consumption-action="remove">Retirar do lote</button></div>'}
    </div>
  `;

  return details;
}

function renderMeta(entry) {
  const note = entry.note;
  return `
    <div class="consumption-meta-grid">
      <div><span>Número da nota</span><strong>${escapeHtml(note.documento.numeroNF)}</strong></div>
      <div><span>Fornecedor</span><strong>${escapeHtml(note.documento.fornecedor || "—")}</strong></div>
      <div><span>CPF</span><strong>${escapeHtml(note.paciente.cpf || "Não localizado")}</strong></div>
      <div><span>Médico(s)</span><strong>${escapeHtml((note.profissionais.medicos || []).join(" / ") || "Não localizado")}</strong></div>
      <div><span>Arquivo</span><strong>${escapeHtml(entry.fileName)}</strong></div>
    </div>
  `;
}

function renderWarnings(entry) {
  if (!entry.warnings.length) return "";
  return `<div class="consumption-messages">${entry.warnings.map(message => `<div class="alert warning">${escapeHtml(message)}</div>`).join("")}</div>`;
}

function renderItems(entry) {
  const rows = entry.note.itens.map(item => `
    <tr>
      <td>${escapeHtml(item.codigo || "")}</td>
      <td>${escapeHtml(item.descricaoPadronizada || item.descricaoOriginal || "")}</td>
      <td>${escapeHtml(item.ncm || "")}</td>
      <td>${number(item.quantidade)}</td>
      <td>${money(item.valorUnitario)}</td>
      <td>${money(item.valorTotal)}</td>
    </tr>
  `).join("");

  return `
    <div class="consumption-items-wrap">
      <h4>Itens da nota</h4>
      <div class="table-scroll">
        <table class="consumption-items-table">
          <thead><tr><th>Código</th><th>Descrição</th><th>NCM</th><th>Qtd.</th><th>V. unit.</th><th>V. total</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function updateSummary() {
  const entries = [...state.entries.values()];
  const ready = entries.filter(entry => !entry.imported && !entry.duplicate);
  const items = ready.reduce((sum, entry) => sum + entry.note.itens.length, 0);
  const logged = Boolean(getBackendConfig().token);

  setText("consumption-sum-files", state.totalFiles);
  setText("consumption-sum-ready", entries.length);
  setText("consumption-sum-errors", state.failedFiles.length);
  setText("consumption-sum-items", items);

  importButton.disabled = state.busy || !ready.length || !logged;
  importButton.textContent = ready.length ? `Importar ${ready.length} ${ready.length === 1 ? "nota" : "notas"}` : "Importar consumo";

  const parts = [];
  if (entries.length) parts.push(`${entries.length} nota(s) lida(s) corretamente`);
  if (state.failedFiles.length) parts.push(`${state.failedFiles.length} PDF(s) não entrou(aram) na lista`);
  if (!logged) parts.push("faça login para importar");
  batchMessage.textContent = parts.length ? parts.join(" • ") : "Somente notas lidas corretamente aparecem na lista abaixo.";
}

async function importConsumption() {
  if (state.busy) return;
  const entries = [...state.entries.values()].filter(entry => !entry.imported && !entry.duplicate);
  if (!entries.length) return;
  if (!getBackendConfig().token) return;

  state.busy = true;
  updateSummary();

  try {
    const result = await backendRequest("importConsumptionBatch", {
      loteId: state.loteId,
      entries: entries.map(entry => ({ clientId: entry.id, data: buildConsumptionRecord(entry) })),
    }, { timeout: 60000 });

    (result.results || []).forEach(row => {
      const entry = state.entries.get(row.clientId);
      if (!entry) return;

      if (row.status === "IMPORTED") {
        entry.imported = true;
        return;
      }

      if (row.status === "DUPLICATE") {
        entry.duplicate = true;
        return;
      }

      if (row.status === "ERROR") {
        state.failedFiles.push({
          fileName: entry.fileName,
          reasons: [row.error || "Falha na validação durante a importação."],
        });
        state.entries.delete(row.clientId);
      }
    });

    refreshFailures();

    const parts = [
      `${result.importedNotes || 0} nota(s) importada(s)`,
      `${result.importedItems || 0} linha(s) gravada(s)`,
    ];
    if (result.duplicates) parts.push(`${result.duplicates} duplicada(s) ignorada(s)`);
    if (result.failed) parts.push(`${result.failed} com erro`);

    const message = parts.join(" • ");
    resetBatchAfterImport();
    showConsumptionToast(message, result.failed ? "warning" : "success");
  } catch (error) {
    console.error(error);
    const message = error?.message || "Falha ao importar o consumo.";
    batchMessage.textContent = message;
    showConsumptionToast(message, "error");
  } finally {
    state.busy = false;
    refresh();
  }
}

function buildConsumptionRecord(entry) {
  const note = entry.note;
  return {
    arquivoNome: entry.fileName,
    fornecedor: note.documento.fornecedor,
    cnpjFornecedor: note.documento.cnpjFornecedor,
    numeroNF: note.documento.numeroNF,
    serieNF: note.documento.serieNF,
    chaveAcesso: note.documento.chaveAcesso,
    pedido: note.documento.pedido,
    dataEmissao: note.nota.dataEmissao,
    valorTotalNF: note.nota.valorTotal,
    paciente: note.paciente.nome,
    cpf: note.paciente.cpf,
    medicos: [...(note.profissionais.medicos || [])],
    dataCirurgia: note.cirurgia.data,
    competencia: note.cirurgia.competencia,
    tipoCirurgiaOriginal: note.cirurgia.tipoOriginal,
    tipoCirurgia: note.cirurgia.tipoPadronizado || note.cirurgia.tipoOriginal,
    layout: note.sistema.layout,
    parser: note.sistema.parser,
    itens: note.itens.map(item => ({
      codigo: item.codigo,
      descricaoOriginal: item.descricaoOriginal,
      descricaoPadronizada: item.descricaoPadronizada || "",
      ncm: item.ncm,
      cst: item.cst,
      cfop: item.cfop,
      unidade: item.unidade,
      quantidade: item.quantidade,
      valorUnitario: item.valorUnitario,
      valorTotal: item.valorTotal,
    })),
  };
}

function resetBatchAfterImport() {
  state.entries.clear();
  state.sequence = 1;
  state.loteId = crypto.randomUUID();
  results.innerHTML = "";
  resultsSection.classList.add("hidden");
  input.value = "";

  if (state.failedFiles.length) {
    state.totalFiles = state.failedFiles.length;
    summary.classList.remove("hidden");
    refreshFailures();
    updateSummary();
  } else {
    state.totalFiles = 0;
    summary.classList.add("hidden");
    refreshFailures();
  }
}

function clearBatch() {
  if (state.busy) return;
  state.entries.clear();
  state.sequence = 1;
  state.loteId = crypto.randomUUID();
  state.totalFiles = 0;
  state.failedFiles = [];
  results.innerHTML = "";
  summary.classList.add("hidden");
  resultsSection.classList.add("hidden");
  input.value = "";
  refreshFailures();
  updateSummary();
}

function refreshFailures() {
  if (!failuresSection || !failuresList || !failuresCount) return;

  failuresCount.textContent = state.failedFiles.length;
  failuresSection.classList.toggle("hidden", !state.failedFiles.length);
  failuresList.innerHTML = "";

  for (const failure of state.failedFiles) {
    const article = document.createElement("article");
    article.className = "consumption-failure-item";

    const title = document.createElement("strong");
    title.textContent = failure.fileName;

    const reasons = document.createElement("ul");
    for (const reason of failure.reasons || []) {
      const li = document.createElement("li");
      li.textContent = reason;
      reasons.appendChild(li);
    }

    article.appendChild(title);
    article.appendChild(reasons);
    failuresList.appendChild(article);
  }

  if (copyFailuresButton) {
    copyFailuresButton.disabled = !state.failedFiles.length;
    copyFailuresButton.textContent = "Copiar nomes";
  }
}

function clearFailures() {
  if (!state.failedFiles.length || state.busy) return;

  state.totalFiles = Math.max(0, state.totalFiles - state.failedFiles.length);
  state.failedFiles = [];
  refreshFailures();
  updateSummary();

  if (!state.entries.size && state.totalFiles === 0) {
    summary.classList.add("hidden");
  }

  showConsumptionToast("Lista de arquivos não lidos limpa.");
}

async function copyFailureNames() {
  if (!state.failedFiles.length) return;
  const text = state.failedFiles.map(item => item.fileName).join("\n");

  try {
    await navigator.clipboard.writeText(text);
    copyFailuresButton.textContent = "Copiado ✓";
    window.setTimeout(() => {
      if (copyFailuresButton) copyFailuresButton.textContent = "Copiar nomes";
    }, 1800);
  } catch (_) {
    const textarea = document.createElement("textarea");
    textarea.value = text;
    textarea.style.position = "fixed";
    textarea.style.opacity = "0";
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand("copy");
    textarea.remove();
    copyFailuresButton.textContent = "Copiado ✓";
  }
}

function showConsumptionToast(message, type = "success") {
  const toast = document.querySelector("#toast");
  if (!toast) {
    window.alert(message);
    return;
  }
  toast.textContent = message;
  toast.className = `toast ${type === "error" ? "error" : type === "warning" ? "warning" : ""}`;
  window.clearTimeout(showConsumptionToast.timer);
  showConsumptionToast.timer = window.setTimeout(() => toast.classList.add("hidden"), 5200);
}

function setText(id, value) {
  const el = document.querySelector(`#${id}`);
  if (el) el.textContent = value;
}

function digits(value) {
  return String(value || "").replace(/\D/g, "");
}

function normalize(value) {
  return String(value || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toUpperCase();
}

function money(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return "—";
  return n.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function number(value) {
  return Number(value || 0).toLocaleString("pt-BR", { maximumFractionDigits: 4 });
}

function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}
