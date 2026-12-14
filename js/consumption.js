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

const state = {
  entries: new Map(),
  sequence: 1,
  loteId: crypto.randomUUID(),
  deparas: [],
  busy: false,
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

  window.addEventListener("auditopme:backend-connected", () => {
    loadDeparas();
    updateSummary();
  });
  window.addEventListener("auditopme:backend-disconnected", updateSummary);

  if (getBackendConfig().url && getBackendConfig().token) loadDeparas();
}

async function handleFiles(files) {
  const pdfs = files.filter(file => file.type === "application/pdf" || file.name.toLowerCase().endsWith(".pdf"));
  if (!pdfs.length || state.busy) return;

  summary.classList.remove("hidden");
  resultsSection.classList.remove("hidden");

  for (const file of pdfs) {
    const id = `consumo-${state.sequence++}`;
    state.entries.set(id, {
      id,
      fileName: file.name,
      note: null,
      status: "PROCESSANDO",
      errors: [],
      warnings: [],
      separated: false,
      imported: false,
      duplicate: false,
      idCirurgia: "",
    });
    refresh();

    try {
      const extracted = await extractPdfText(file);
      const processed = processExtractedText(extracted.text, file, extracted);
      const note = processed.note;
      applyDepara(note);
      const assessment = assessConsumption(note);
      state.entries.set(id, {
        ...state.entries.get(id),
        note,
        status: assessment.ready ? "PRONTO" : "ERRO",
        errors: assessment.errors,
        warnings: assessment.warnings,
      });
    } catch (error) {
      state.entries.set(id, {
        ...state.entries.get(id),
        status: "ERRO",
        errors: [error?.message || "Não foi possível processar o PDF."],
      });
    }
    refresh();
  }

  input.value = "";
}

function assessConsumption(note) {
  const errors = [];
  const warnings = [];
  const addError = message => { if (message && !errors.includes(message)) errors.push(message); };
  const addWarning = message => { if (message && !warnings.includes(message)) warnings.push(message); };

  if (!note || note.sistema?.status === "NAO_RECONHECIDO") addError("Layout/fornecedor não reconhecido.");
  if (!note?.paciente?.nome) addError("Paciente não identificado.");
  if (!note?.cirurgia?.data) addError("Data da cirurgia não identificada.");
  if (!(note?.cirurgia?.tipoPadronizado || note?.cirurgia?.tipoOriginal)) addError("Cirurgia/procedimento não identificado.");
  if (!note?.documento?.fornecedor) addError("Fornecedor não identificado.");
  if (!note?.documento?.numeroNF) addError("Número da NF não identificado.");
  if (!note?.nota?.dataEmissao) addError("Data de emissão não identificada.");
  if (!Array.isArray(note?.itens) || !note.itens.length) addError("Nenhum item foi identificado.");

  (note?.sistema?.alertas || []).forEach(alert => {
    if (alert.level === "error") addError(alert.message);
    else addWarning(alert.message);
  });

  if (!note?.paciente?.cpf) addWarning("CPF do paciente não localizado no PDF.");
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
  const config = getBackendConfig();
  if (!config.url || !config.token) return;
  try {
    const result = await backendRequest("listDeparas", {}, { timeout: 20000 });
    state.deparas = Array.isArray(result?.rules) ? result.rules : [];
    for (const entry of state.entries.values()) {
      if (entry.note && !entry.imported) {
        applyDepara(entry.note);
        const assessment = assessConsumption(entry.note);
        entry.status = assessment.ready ? "PRONTO" : "ERRO";
        entry.errors = assessment.errors;
        entry.warnings = assessment.warnings;
      }
    }
    refresh();
  } catch (error) {
    console.warn("Não foi possível carregar De-Para para consumo:", error);
  }
}

function onResultsClick(event) {
  const button = event.target.closest("[data-consumption-action]");
  if (!button) return;
  const row = button.closest(".consumption-card");
  const entry = state.entries.get(row?.dataset.entryId);
  if (!entry) return;

  const action = button.dataset.consumptionAction;
  if (action === "separate") {
    entry.separated = true;
    refresh();
  }
  if (action === "restore") {
    entry.separated = false;
    refresh();
  }
  if (action === "remove") {
    state.entries.delete(entry.id);
    refresh();
  }
}

function refresh() {
  results.innerHTML = "";
  for (const entry of state.entries.values()) results.appendChild(renderEntry(entry));
  updateSummary();
}

function renderEntry(entry) {
  const details = document.createElement("details");
  details.className = `consumption-card ${entry.status.toLowerCase()}${entry.separated ? " separated" : ""}`;
  details.dataset.entryId = entry.id;

  const note = entry.note;
  const patient = note?.paciente?.nome || entry.fileName;
  const surgeryDate = note?.cirurgia?.data || "—";
  const procedure = note ? (note.cirurgia.tipoPadronizado || note.cirurgia.tipoOriginal || "—") : "Leitura incompleta";
  const itemCount = note?.itens?.length || 0;
  const status = entry.imported ? "Importado" : entry.duplicate ? "Já importado" : entry.separated ? "Pendência" : entry.status === "PRONTO" ? "Pronto" : entry.status === "PROCESSANDO" ? "Lendo…" : "Revisar";
  const statusClass = entry.imported ? "imported" : entry.duplicate ? "warning" : entry.separated ? "muted" : entry.status === "PRONTO" ? "success" : entry.status === "PROCESSANDO" ? "muted" : "error";

  details.innerHTML = `
    <summary class="consumption-row">
      <span class="consumption-patient">${escapeHtml(patient)}</span>
      <span>${escapeHtml(surgeryDate)}</span>
      <span class="consumption-procedure">${escapeHtml(procedure)}</span>
      <span>${itemCount} ${itemCount === 1 ? "item" : "itens"}</span>
      <span class="status-badge ${statusClass}">${status}</span>
    </summary>
    <div class="consumption-details">
      ${renderMeta(entry)}
      ${renderMessages(entry)}
      ${renderItems(entry)}
      ${renderActions(entry)}
    </div>
  `;
  return details;
}

function renderMeta(entry) {
  const note = entry.note;
  if (!note) return `<div class="consumption-file-name">Arquivo: <strong>${escapeHtml(entry.fileName)}</strong></div>`;
  return `
    <div class="consumption-meta-grid">
      <div><span>Arquivo</span><strong>${escapeHtml(entry.fileName)}</strong></div>
      <div><span>NF</span><strong>${escapeHtml(note.documento.numeroNF || "—")}</strong></div>
      <div><span>Fornecedor</span><strong>${escapeHtml(note.documento.fornecedor || "—")}</strong></div>
      <div><span>CPF</span><strong>${escapeHtml(note.paciente.cpf || "Não localizado")}</strong></div>
      <div><span>Médico(s)</span><strong>${escapeHtml((note.profissionais.medicos || []).join(" / ") || "Não localizado")}</strong></div>
      <div><span>Valor da NF</span><strong>${money(note.nota.valorTotal)}</strong></div>
      ${entry.idCirurgia ? `<div><span>ID cirurgia</span><strong class="mono-small">${escapeHtml(entry.idCirurgia)}</strong></div>` : ""}
    </div>
  `;
}

function renderMessages(entry) {
  const messages = [];
  entry.errors.forEach(message => messages.push(`<div class="alert error">${escapeHtml(message)}</div>`));
  entry.warnings.forEach(message => messages.push(`<div class="alert warning">${escapeHtml(message)}</div>`));
  if (entry.separated) messages.push('<div class="alert info">Esta nota será registrada em PENDENCIAS_CONSUMO e não entrará na tabela de consumo.</div>');
  if (entry.duplicate) messages.push('<div class="alert warning">Esta NF já possui consumo importado e não foi duplicada.</div>');
  return messages.length ? `<div class="consumption-messages">${messages.join("")}</div>` : "";
}

function renderItems(entry) {
  const items = entry.note?.itens || [];
  if (!items.length) return "";
  const rows = items.map(item => `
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
      <h4>Itens que serão importados</h4>
      <div class="table-scroll">
        <table class="consumption-items-table">
          <thead><tr><th>Código</th><th>Descrição</th><th>NCM</th><th>Qtd.</th><th>V. unit.</th><th>V. total</th></tr></thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    </div>
  `;
}

function renderActions(entry) {
  if (entry.imported || entry.duplicate || state.busy) return "";
  if (entry.status === "ERRO") {
    if (entry.separated) {
      return '<div class="consumption-actions"><button type="button" class="btn btn-secondary btn-compact" data-consumption-action="restore">Voltar para revisão</button></div>';
    }
    return '<div class="consumption-actions"><button type="button" class="btn btn-danger-soft btn-compact" data-consumption-action="separate">Separar pendência</button><button type="button" class="btn btn-secondary btn-compact" data-consumption-action="remove">Retirar sem registrar</button></div>';
  }
  return '<div class="consumption-actions"><button type="button" class="btn btn-secondary btn-compact" data-consumption-action="remove">Retirar do lote</button></div>';
}

function updateSummary() {
  const entries = [...state.entries.values()];
  const ready = entries.filter(entry => entry.status === "PRONTO" && !entry.imported && !entry.duplicate && !entry.separated);
  const unresolved = entries.filter(entry => entry.status === "ERRO" && !entry.separated);
  const separated = entries.filter(entry => entry.separated);
  const items = ready.reduce((sum, entry) => sum + (entry.note?.itens?.length || 0), 0);

  setText("consumption-sum-files", entries.length);
  setText("consumption-sum-ready", ready.length);
  setText("consumption-sum-errors", unresolved.length);
  setText("consumption-sum-separated", separated.length);
  setText("consumption-sum-items", items);

  const config = getBackendConfig();
  const canSubmit = !state.busy && !unresolved.length && (ready.length || separated.length) && config.url && config.token;
  importButton.disabled = !canSubmit;

  if (!config.url || !config.token) {
    batchMessage.textContent = "Conecte a base antes de importar o consumo.";
  } else if (unresolved.length) {
    batchMessage.textContent = `${unresolved.length} ${unresolved.length === 1 ? "nota precisa" : "notas precisam"} ser separada(s) como pendência ou retirada(s) antes da importação.`;
  } else if (ready.length || separated.length) {
    const parts = [];
    if (ready.length) parts.push(`${ready.length} cirurgia(s) pronta(s) / ${items} item(ns)`);
    if (separated.length) parts.push(`${separated.length} pendência(s) para registrar`);
    batchMessage.textContent = parts.join(" • ");
  } else {
    batchMessage.textContent = "Somente os registros marcados como prontos serão importados.";
  }

  if (ready.length && separated.length) importButton.textContent = "Importar prontas e registrar pendências";
  else if (ready.length) importButton.textContent = `Importar consumo (${ready.length})`;
  else if (separated.length) importButton.textContent = "Registrar pendências";
  else importButton.textContent = "Importar consumo";
}

async function importConsumption() {
  if (state.busy) return;
  const readyEntries = [...state.entries.values()].filter(entry => entry.status === "PRONTO" && !entry.imported && !entry.duplicate && !entry.separated);
  const separatedEntries = [...state.entries.values()].filter(entry => entry.separated && !entry.imported);
  const unresolved = [...state.entries.values()].filter(entry => entry.status === "ERRO" && !entry.separated);
  if (unresolved.length) return;
  if (!readyEntries.length && !separatedEntries.length) return;

  state.busy = true;
  updateSummary();
  importButton.textContent = "Importando…";

  try {
    const result = await backendRequest("importConsumptionBatch", {
      loteId: state.loteId,
      entries: readyEntries.map(entry => ({ clientId: entry.id, data: buildConsumptionRecord(entry) })),
      issues: separatedEntries.map(entry => buildIssueRecord(entry)),
    }, { timeout: 60000 });

    (result.results || []).forEach(row => {
      const entry = state.entries.get(row.clientId);
      if (!entry) return;
      if (row.status === "IMPORTED") {
        entry.imported = true;
        entry.status = "IMPORTADO";
        entry.idCirurgia = row.idCirurgia || "";
      } else if (row.status === "DUPLICATE") {
        entry.duplicate = true;
        entry.status = "DUPLICADO";
        entry.idCirurgia = row.idCirurgia || "";
      }
    });

    separatedEntries.forEach(entry => {
      entry.imported = true;
      entry.status = "PENDENCIA_REGISTRADA";
    });

    refresh();
    batchMessage.textContent = `${result.importedSurgeries || 0} cirurgia(s) e ${result.importedItems || 0} item(ns) importados. ${result.pendingSaved || 0} pendência(s) registrada(s).`;
  } catch (error) {
    console.error(error);
    batchMessage.textContent = error?.message || "Falha ao importar o lote de consumo.";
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

function buildIssueRecord(entry) {
  const note = entry.note;
  return {
    clientId: entry.id,
    arquivoNome: entry.fileName,
    fornecedor: note?.documento?.fornecedor || "",
    cnpjFornecedor: note?.documento?.cnpjFornecedor || "",
    numeroNF: note?.documento?.numeroNF || "",
    paciente: note?.paciente?.nome || "",
    dataCirurgia: note?.cirurgia?.data || "",
    tipoCirurgia: note ? (note.cirurgia.tipoPadronizado || note.cirurgia.tipoOriginal || "") : "",
    layout: note?.sistema?.layout || "",
    parser: note?.sistema?.parser || "",
    motivos: [...entry.errors, ...entry.warnings],
  };
}

function clearBatch() {
  if (state.busy) return;
  state.entries.clear();
  state.sequence = 1;
  state.loteId = crypto.randomUUID();
  results.innerHTML = "";
  summary.classList.add("hidden");
  resultsSection.classList.add("hidden");
  updateSummary();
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
