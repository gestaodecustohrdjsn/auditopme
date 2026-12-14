import { emptyAuditNote, normalizeText, compactText, parseBrazilianNumber, formatCompetence } from "./parser-base.js";

const PARSER_ID = "medpro-v1";
const LAYOUT_ID = "MEDPRO DANFE v1";

export function canParseMedpro(text) {
  const compact = compactText(text).toUpperCase();
  return compact.includes("MEDPRO") && compact.includes("14.927.939/0001-00") && compact.includes("DANFE");
}

function firstMatch(text, regex, group = 1) {
  const match = text.match(regex);
  return match ? String(match[group] ?? "").trim() : "";
}

function cleanSpaces(value) {
  return String(value || "").replace(/\s+/g, " ").trim();
}

function extractAccessKey(compact) {
  const aroundKey = firstMatch(compact, /([0-9][0-9\s]{42,60}[0-9])\s+CHAVE DE ACESSO/i);
  const digits = aroundKey.replace(/\D/g, "");
  if (digits.length === 44) return digits;
  const candidates = compact.match(/(?:\d[\s]*){44}/g) || [];
  for (const candidate of candidates) {
    const c = candidate.replace(/\D/g, "");
    if (c.length === 44) return c;
  }
  return "";
}

function extractNfAndSerie(normalized, fileName = "", accessKey = "") {
  // A camada de texto de alguns DANFEs vem em ordem diferente da aparência visual:
  // "N.º" -> "Série:" -> "28880" -> "1".
  const stackedBlock = normalized.match(
    /\bN\s*\.?\s*[º°o]?\s*[\r\n ]*S[ée]rie\s*:\s*[\r\n ]*(\d{3,})\s*[\r\n ]*(\d{1,3})\b/i
  );

  // Outros PDFs mantêm a ordem visual: "N.º 28880".
  const directNf = firstMatch(
    normalized,
    /\bN\s*\.?\s*[º°o]?\s*:?\s*(\d{3,})\b/i
  );

  // O nome do arquivo é fallback útil para lotes renomeados pelo número da NF.
  const fileNf = firstMatch(fileName, /\bNF\s*(\d{3,})\b/i)
    || firstMatch(fileName, /^\s*(\d{3,})\b/i);

  // Série direta só é aceita quando já aparece como valor curto após o rótulo.
  const directSerie = firstMatch(normalized, /S[ée]rie\s*:\s*(\d{1,3})\b/i);

  // Fallback fiscal: a chave NF-e de 44 dígitos contém série e nNF.
  // Estrutura: cUF(2)+AAMM(4)+CNPJ(14)+mod(2)+serie(3)+nNF(9)+...
  const key = String(accessKey || "").replace(/\D/g, "");
  const keySerie = key.length === 44 ? String(Number(key.slice(22, 25))) : "";
  const keyNf = key.length === 44 ? String(Number(key.slice(25, 34))) : "";

  return {
    numeroNF: stackedBlock?.[1] || directNf || fileNf || keyNf || "",
    serieNF: stackedBlock?.[2] || directSerie || keySerie || "",
  };
}

function normalizeClinicalDate(value) {
  const raw = cleanSpaces(value).replace(/\./g, "/").replace(/-/g, "/");
  const match = raw.match(/^(\d{1,3})\/(\d{1,2})\/(\d{3,4})$/);
  if (!match) return raw;

  const day = Number(match[1]);
  const month = Number(match[2]);
  const year = Number(match[3]);

  if (match[1].length > 2 || match[3].length !== 4) return raw;
  const date = new Date(year, month - 1, day, 12, 0, 0);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return raw;

  return `${String(day).padStart(2, "0")}/${String(month).padStart(2, "0")}/${String(year).padStart(4, "0")}`;
}

function cleanDescription(value) {
  return cleanSpaces(value)
    .replace(/\(\s*\*\s*\*\s*\)/g, " ")
    .replace(/^\d{12,14}\s+/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function baselineSignature(items, y, tolerance = 3.2) {
  return items
    .filter(item => Math.abs(item.y - y) <= tolerance)
    .sort((a, b) => a.x - b.x || a.index - b.index)
    .map(item => item.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function nearestCandidate(item, candidates) {
  let nearest = null;
  let distance = Infinity;
  for (const candidate of candidates) {
    const d = Math.abs(item.y - candidate.y);
    if (d < distance) {
      distance = d;
      nearest = candidate;
    }
  }
  return { candidate: nearest, distance };
}

/**
 * Extrai a grade de produtos usando a posição real dos textos no DANFE.
 *
 * O PDF.js pode devolver descrição, código, marcador (**) e os campos numéricos
 * em baselines diferentes apesar de visualmente pertencerem à mesma linha.
 * Por isso, cada NCM válido vira a "âncora" de uma linha de produto e os demais
 * textos são associados pela proximidade vertical e pelas colunas do layout.
 */
function extractItemsFromPositions(meta = {}) {
  const pages = Array.isArray(meta.positionedPages) ? meta.positionedPages : [];
  const result = [];

  for (const page of pages) {
    const items = (page?.items || [])
      .map((item, index) => ({
        text: cleanSpaces(item.text),
        x: Number(item.x),
        y: Number(item.y),
        index: Number.isFinite(item.index) ? item.index : index,
      }))
      .filter(item => item.text && Number.isFinite(item.x) && Number.isFinite(item.y));

    // No layout MEDPRO o NCM fica aproximadamente no terço central da página.
    // A assinatura completa da linha é usada para descartar outros números de 8 dígitos.
    const rawCandidates = [];
    for (const item of items) {
      if (item.x < 150 || item.x > 330) continue;
      const ncmMatches = item.text.match(/\b\d{8}\b/g) || [];
      for (const ncm of ncmMatches) {
        const line = baselineSignature(items, item.y);
        const signature = line.match(new RegExp(`\\b${ncm}\\s+(\\d{3})\\s+(\\d{4})\\s+([A-Z]{1,5}\\.?)\\s+([\\d.,]+)\\s+([\\d.,]+)\\s+([\\d.,]+)`, "i"));
        if (!signature) continue;

        // Evita duplicar a mesma âncora quando o NCM aparece em um text item composto.
        if (rawCandidates.some(c => Math.abs(c.y - item.y) < 0.5 && c.ncm === ncm)) continue;

        rawCandidates.push({
          y: item.y,
          x: item.x,
          ncm,
          cst: signature[1],
          cfop: signature[2],
          unidade: signature[3].replace(/\.$/, ""),
          quantidadeRaw: signature[4],
          valorUnitRaw: signature[5],
          valorTotalRaw: signature[6],
          baseline: line,
        });
      }
    }

    if (!rawCandidates.length) continue;

    // A ordem visual é de cima para baixo; no sistema de coordenadas do PDF.js,
    // valores maiores de Y ficam mais acima na página.
    rawCandidates.sort((a, b) => b.y - a.y);

    for (const candidate of rawCandidates) {
      const codeMatch = candidate.baseline.match(/^\s*(\d{3,6})\b/);
      const codigo = codeMatch?.[1] || "";

      const descriptionTokens = items.filter(item => {
        if (item.x < 48 || item.x >= candidate.x - 4) return false;
        const nearest = nearestCandidate(item, rawCandidates);
        return nearest.candidate === candidate && nearest.distance <= 12;
      });

      const descricaoRaw = descriptionTokens
        .sort((a, b) => b.y - a.y || a.x - b.x || a.index - b.index)
        .map(item => item.text)
        .join(" ");

      const descricao = cleanDescription(descricaoRaw);
      const quantidade = parseBrazilianNumber(candidate.quantidadeRaw);
      const valorUnitario = parseBrazilianNumber(candidate.valorUnitRaw);
      const valorTotal = parseBrazilianNumber(candidate.valorTotalRaw);

      if (!candidate.ncm || !Number.isFinite(quantidade) || !Number.isFinite(valorTotal)) continue;

      result.push({
        codigo,
        descricaoExtraida: descricao,
        descricaoOriginal: descricao,
        descricaoPadronizada: "",
        ncm: candidate.ncm,
        cst: candidate.cst,
        cfop: candidate.cfop,
        unidade: candidate.unidade,
        quantidade,
        valorUnitario,
        valorTotal,
      });
    }
  }

  return result;
}

function extractItemsFromText(normalized) {
  const compact = compactText(normalized)
    .replace(/\(\s*\*\s*\*\s*\)/g, "(**)");

  const start = compact.search(/Cod\. Produto/i);
  if (start < 0) return [];

  const afterStart = compact.slice(start);
  const endMatch = afterStart.search(/\bDADOS\s+ADICIONAIS\b/i);
  const block = endMatch > 0 ? afterStart.slice(0, endMatch) : afterStart;

  // Fallback textual: procura a assinatura numérica da linha sem depender da
  // posição do marcador (**), que pode mudar de lugar na extração do PDF.js.
  const itemPattern = /(?:^|\s)(\d{3,6})\s+(.+?)\s+(\d{8})\s+(\d{3})\s+(\d{4})\s+([A-Z]{1,5}\.?)\s+([\d.,]+)\s+([\d.,]+)\s+([\d.,]+)/gi;
  const items = [];
  let match;

  while ((match = itemPattern.exec(block)) !== null) {
    const [_, codigo, descricaoRaw, ncm, cst, cfop, unidadeRaw, quantidadeRaw, valorUnitRaw, valorTotalRaw] = match;
    const descricao = cleanDescription(descricaoRaw);
    const quantidade = parseBrazilianNumber(quantidadeRaw);
    const valorUnitario = parseBrazilianNumber(valorUnitRaw);
    const valorTotal = parseBrazilianNumber(valorTotalRaw);

    if (!codigo || !descricao || !Number.isFinite(quantidade) || !Number.isFinite(valorTotal)) continue;

    items.push({
      codigo,
      descricaoExtraida: descricao,
      descricaoOriginal: descricao,
      descricaoPadronizada: "",
      ncm,
      cst,
      cfop,
      unidade: unidadeRaw.replace(/\.$/, ""),
      quantidade,
      valorUnitario,
      valorTotal,
    });
  }

  return items;
}

function extractItemsFromLegacyText(normalized) {
  const compact = compactText(normalized)
    .replace(/\(\s*\*\s*\*\s*\)/g, "(**)");

  const start = compact.search(/DADOS\s+DOS\s+PRODUTOS\s*\/\s*SERVIÇOS/i);
  if (start < 0) return [];

  const afterStart = compact.slice(start);
  const endMatch = afterStart.search(/\bDADOS\s+ADICIONAIS\b/i);
  const block = endMatch > 0 ? afterStart.slice(0, endMatch) : afterStart;

  const itemPattern = /(?:^|\s)(\d{3,6})\s+(.+?)\s+\(\*\*\)\s+(\d{8})\s+(\d\s*\/\s*\d{2}|\d{3})\s+(\d{4})\s+([A-Z]{1,5}\.?)\s+([\d.,]+)\s+([\d.,]+)\s+([\d.,]+)/gi;
  const items = [];
  let match;

  while ((match = itemPattern.exec(block)) !== null) {
    const [_, codigo, descricaoRaw, ncm, cstRaw, cfop, unidadeRaw, quantidadeRaw, valorUnitRaw, valorTotalRaw] = match;
    const descricao = cleanDescription(descricaoRaw);
    const quantidade = parseBrazilianNumber(quantidadeRaw);
    const valorUnitario = parseBrazilianNumber(valorUnitRaw);
    const valorTotal = parseBrazilianNumber(valorTotalRaw);

    if (!codigo || !descricao || !Number.isFinite(quantidade) || !Number.isFinite(valorTotal)) continue;

    items.push({
      codigo,
      descricaoExtraida: descricao,
      descricaoOriginal: descricao,
      descricaoPadronizada: "",
      ncm,
      cst: cstRaw.replace(/\D/g, "").padStart(3, "0"),
      cfop,
      unidade: unidadeRaw.replace(/\.$/, ""),
      quantidade,
      valorUnitario,
      valorTotal,
    });
  }

  return items;
}

function extractItems(normalized, meta) {
  const positional = extractItemsFromPositions(meta);
  if (positional.length) return positional;

  const standardText = extractItemsFromText(normalized);
  if (standardText.length) return standardText;

  return extractItemsFromLegacyText(normalized);
}

export function parseMedpro(text, file, meta = {}) {
  const normalized = normalizeText(text);
  const compact = compactText(text);
  // Alguns DANFEs MEDPRO usam "|" no meio dos rótulos das informações
  // complementares (ex.: DATA|DA CIRURGIA). Para os metadados clínicos,
  // tratamos esse caractere apenas como separador visual.
  const complementary = compact.replace(/\|/g, " ");
  const note = emptyAuditNote(file);

  note.sistema.layout = LAYOUT_ID;
  note.sistema.parser = PARSER_ID;
  note.documento.fornecedor = "MEDPRO MEDICAMENTOS E MAT.HOSP LTDA EPP";
  note.documento.cnpjFornecedor = firstMatch(compact, /(14\.927\.939\/0001-00)/i);

  note.documento.chaveAcesso = extractAccessKey(compact);
  const ids = extractNfAndSerie(normalized, file?.name || "", note.documento.chaveAcesso);
  note.documento.numeroNF = ids.numeroNF;
  note.documento.serieNF = ids.serieNF;
  note.documento.pedido = firstMatch(compact, /PEDIDO:\s*#?\s*(\d+)/i);

  note.nota.dataEmissao = firstMatch(compact, /DATA DA EMISSÃO\s*(\d{2}\/\d{2}\/\d{4})/i)
    || firstMatch(compact, /EMISSÃO:\s*(\d{2}\/\d{2}\/\d{4})/i);

  const totalRaw = firstMatch(compact, /VALOR TOTAL\s+NOTA\s+([\d.]+,\d{2})/i)
    || firstMatch(compact, /V\.?\s*TOTAL\s+DA\s+NOTA\s+([\d.]+,\d{2})/i)
    || firstMatch(compact, /VALOR\s+TOTAL\s+DA\s+NOTA\s+([\d.]+,\d{2})/i)
    || firstMatch(compact, /EMISSÃO:\s*\d{2}\/\d{2}\/\d{4}\s+VALOR TOTAL:\s*([\d.]+,\d{2})/i);
  note.nota.valorTotal = parseBrazilianNumber(totalRaw);

  // O bloco complementar da MEDPRO muda bastante entre emissões:
  // NOME DO PACIENTE / NOMEDO PACIENTE / até OME DO PACIENTE,
  // NOME DO MEDICO / NOME MEDICO / MEDICO,
  // DATA DA CIRURGIA / DATA DACIRURGIA / DATA CIRURGIA.
  // Por isso, usamos os rótulos como âncoras e toleramos espaços e pontuação.
  const patientLabel = "(?:N?OME\\s*DO\\s*PACIENTE|NOME\\s+PACIENTE)";
  const doctorLabel = "(?:NOME\\s*DO\\s*M[ÉE]DICO|NOME\\s*M[ÉE]DICO|M[ÉE]DICO)";
  const surgeryDateLabel = "DATA\\s*(?:DA\\s*)?CIRURGIA";

  note.paciente.nome = cleanSpaces(firstMatch(
    complementary,
    new RegExp(patientLabel + "\\s*:?\\s*(.*?)\\s*[-/;]?\\s*" + doctorLabel + "\\b", "i")
  )).replace(/[\s/|;-]+$/, "");

  note.paciente.cpf = firstMatch(
    complementary,
    /(?:CPF(?:\s+DO\s+PACIENTE)?|CPF\s+PACIENTE)\s*:?\s*(\d{3}\.?\d{3}\.?\d{3}-?\d{2})/i
  );

  const doctorsRaw = cleanSpaces(firstMatch(
    complementary,
    new RegExp(doctorLabel + "\\s*:?\\s*(.*?)\\s*[-/;]?\\s*" + surgeryDateLabel + "\\b", "i")
  )).replace(/[\s/|;-]+$/, "");

  note.profissionais.medicos = doctorsRaw
    ? doctorsRaw.split(/\s*\/\s*/).map(cleanSpaces).filter(Boolean)
    : [];

  const surgeryDateRaw = firstMatch(
    complementary,
    new RegExp(surgeryDateLabel + "\\s*:?\\s*(\\d{1,3}[\\/. -]\\d{1,2}[\\/. -]\\d{3,4})", "i")
  ).replace(/\s+/g, "");

  note.cirurgia.data = normalizeClinicalDate(surgeryDateRaw);
  note.cirurgia.competencia = formatCompetence(note.cirurgia.data);

  // Procedimento após o rótulo CIRURGIA, com "-" ou "/" antes de PRESTACAO.
  note.cirurgia.tipoOriginal = cleanSpaces(
    firstMatch(
      complementary,
      new RegExp(
        surgeryDateLabel +
          "\\s*:?\\s*\\d{1,3}[\\/. -]\\d{1,2}[\\/. -]\\d{3,4}" +
          "\\s*[-–—/]?\\s*CIRURGIA\\s*:?\\s*(.*?)\\s*[-–—/]\\s*PRESTACAO\\s+DE\\s+SERVICOS",
        "i"
      )
    ) ||
    firstMatch(
      complementary,
      /[-–—/]\s*CIRURGIA\s*:?\s*(.*?)\s*[-–—/]\s*PRESTACAO\s+DE\s+SERVICOS/i
    )
  );
  note.cirurgia.tipoPadronizado = note.cirurgia.tipoOriginal;

  note.itens = extractItems(normalized, meta);
  return note;
}
