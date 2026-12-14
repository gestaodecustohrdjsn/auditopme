const AUDITOPME_BACKEND_VERSION = '0.5.6';
const AUDITOPME_SCHEMA_VERSION = '4';

const JOB_PREFIX = 'AUDITOPME_JOB_';
const SESSION_PREFIX = 'AUDITOPME_SESSION_';
const SPREADSHEET_PROPERTY = 'AUDITOPME_SPREADSHEET_ID';
const LOGIN_USER_PROPERTY = 'AUDITOPME_LOGIN_USER';
const LOGIN_HASH_PROPERTY = 'AUDITOPME_LOGIN_HASH';
const SESSION_TTL_SECONDS = 21600;

const SHEET_HEADERS = {
  NOTAS: [
    'id_nota','id_lote','chave_unica','fornecedor','cnpj_fornecedor','numero_nf','serie_nf','chave_acesso','pedido',
    'data_emissao','data_cirurgia','competencia','tipo_cirurgia_original','tipo_cirurgia','valor_total',
    'qtd_tipos_opme','qtd_unidades_opme','status','data_importacao','usuario_importacao','origem'
  ],
  ITENS: [
    'id_item','id_nota','id_lote','competencia','data_cirurgia','fornecedor','cnpj_fornecedor','numero_nf',
    'codigo','descricao_original','descricao_padronizada','descricao_final','ncm','cst','cfop','unidade',
    'quantidade','valor_unitario','valor_total'
  ],
  AUDITORIA: ['id_evento','id_lote','id_nota','acao','data_evento','detalhe','usuario','origem'],
  DEPARA: ['id_regra','ativo','fornecedor_cnpj','layout','campo','valor_origem','valor_destino','criado_em','atualizado_em','criado_por','origem'],
  LAYOUTS: ['id_layout','fornecedor','cnpj_fornecedor','layout','parser','ativo','atualizado_em','observacao'],
  CONFIG: ['chave','valor','descricao'],
  CONSUMO: [
    'id_nota','numero_nf','paciente','cpf','medicos','data_cirurgia','competencia','tipo_cirurgia_original','tipo_cirurgia',
    'fornecedor','cnpj_fornecedor','serie_nf','chave_acesso','pedido','data_emissao','qtd_itens_nf','qtd_unidades_nf',
    'codigo_item','descricao_original','descricao_padronizada','descricao_final','ncm','cst','cfop','unidade','quantidade',
    'valor_unitario','valor_total_item','arquivo_nome','layout','parser','data_importacao','usuario_importacao','origem',
    'chave_consumo','id_lote'
  ],
};

const CONSUMO_HEADERS_V3 = [
  'numero_nf','paciente','cpf','medicos','data_cirurgia','competencia','tipo_cirurgia_original','tipo_cirurgia',
  'fornecedor','cnpj_fornecedor','serie_nf','chave_acesso','pedido','data_emissao','valor_total_nf','qtd_itens_nf',
  'qtd_unidades_nf','codigo_item','descricao_original','descricao_padronizada','descricao_final','ncm','cst','cfop',
  'unidade','quantidade','valor_unitario','valor_total_item','arquivo_nome','layout','parser','data_importacao',
  'usuario_importacao','origem','chave_consumo','id_lote'
];

function setupAuditOPME() {
  const ss = SpreadsheetApp.getActive();
  if (!ss) throw new Error('Abra o Apps Script a partir da planilha AuditOPME e execute novamente.');

  const props = PropertiesService.getScriptProperties();
  props.setProperty(SPREADSHEET_PROPERTY, ss.getId());

  ss.setSpreadsheetLocale('pt_BR');
  ss.setSpreadsheetTimeZone('America/Campo_Grande');

  ensureConsumptionSheet_(ss);
  Object.keys(SHEET_HEADERS).filter(name => name !== 'CONSUMO').forEach(name => ensureSheet_(ss, name, SHEET_HEADERS[name]));
  seedConfig_(ss);
  seedLayout_(ss);
  formatSheets_(ss);

  const access = ensureLogin_();

  Logger.log('AuditOPME configurado.');
  Logger.log('Usuário: ' + access.username);
  if (access.password) {
    Logger.log('Senha temporária: ' + access.password);
    Logger.log('Guarde essa senha. Ela não poderá ser consultada depois; se esquecer, execute renovarAcessoAuditOPME().');
  } else {
    Logger.log('A senha já estava configurada. Se precisar de uma nova, execute renovarAcessoAuditOPME().');
  }

  return {
    backendVersion: AUDITOPME_BACKEND_VERSION,
    schemaVersion: AUDITOPME_SCHEMA_VERSION,
    username: access.username,
    passwordCreated: Boolean(access.password),
  };
}

function renovarAcessoAuditOPME() {
  const props = PropertiesService.getScriptProperties();
  const username = props.getProperty(LOGIN_USER_PROPERTY) || 'auditopme';
  const password = generatePassword_();

  props.setProperty(LOGIN_USER_PROPERTY, username);
  props.setProperty(LOGIN_HASH_PROPERTY, hashPassword_(password));

  Logger.log('NOVO ACESSO AUDITOPME');
  Logger.log('Usuário: ' + username);
  Logger.log('Senha: ' + password);

  return { username: username, password: password };
}

function mostrarUsuarioAuditOPME() {
  const username = PropertiesService.getScriptProperties().getProperty(LOGIN_USER_PROPERTY) || 'auditopme';
  Logger.log('Usuário: ' + username);
  Logger.log('A senha não é exibida. Para gerar outra, execute renovarAcessoAuditOPME().');
  return username;
}

function doPost(e) {
  let requestId = '';

  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    requestId = text_(body.requestId);

    if (!/^[a-zA-Z0-9_-]{8,120}$/.test(requestId)) throw new Error('requestId inválido.');

    saveJob_(requestId, { state: 'processing', ok: true });

    const action = text_(body.action);
    let result;

    if (action === 'login') {
      result = login_(body.payload || {});
    } else {
      const session = assertSession_(body.sessionToken);

      if (action === 'logout') {
        logout_(body.sessionToken);
        result = { loggedOut: true };
      } else {
        assertSchemaReady_();
        result = handleAction_(action, body.payload || {}, body.client || {}, session.username);
      }
    }

    saveJob_(requestId, { state: 'done', ok: true, result: result });
  } catch (err) {
    if (requestId) {
      saveJob_(requestId, {
        state: 'done',
        ok: false,
        error: err && err.message ? err.message : String(err),
      });
    }
  }

  return ContentService.createTextOutput('accepted').setMimeType(ContentService.MimeType.TEXT);
}

function doGet(e) {
  const p = (e && e.parameter) || {};
  const callback = text_(p.callback) || 'callback';

  if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(callback)) {
    return ContentService.createTextOutput('/* callback inválido */')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  if (p.action !== 'status') {
    return ContentService
      .createTextOutput(callback + '(' + JSON.stringify({ state: 'done', ok: false, error: 'Ação GET inválida.' }) + ');')
      .setMimeType(ContentService.MimeType.JAVASCRIPT);
  }

  const raw = CacheService.getScriptCache().get(JOB_PREFIX + text_(p.requestId));
  const result = raw ? JSON.parse(raw) : { state: 'pending', ok: true };

  return ContentService
    .createTextOutput(callback + '(' + JSON.stringify(result) + ');')
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}

function handleAction_(action, payload, client, username) {
  if (action === 'health') return health_(username);
  if (action === 'listDeparas') return { rules: listDeparas_() };
  if (action === 'importBatch') return importBatch_(payload, client, username);
  if (action === 'importConsumptionBatch') return importConsumptionBatch_(payload, client, username);
  if (action === 'dashboard') return dashboard_(payload);
  throw new Error('Ação não suportada: ' + action);
}

function login_(payload) {
  const username = text_(payload.username);
  const password = String(payload.password == null ? '' : payload.password);

  if (!username || !password) throw new Error('Informe usuário e senha.');

  const props = PropertiesService.getScriptProperties();
  const expectedUser = props.getProperty(LOGIN_USER_PROPERTY);
  const expectedHash = props.getProperty(LOGIN_HASH_PROPERTY);

  if (!expectedUser || !expectedHash) {
    throw new Error('Acesso ainda não configurado. Execute setupAuditOPME() no Apps Script.');
  }

  if (username !== expectedUser || hashPassword_(password) !== expectedHash) {
    throw new Error('Usuário ou senha inválidos.');
  }

  const sessionToken = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  CacheService.getScriptCache().put(
    SESSION_PREFIX + sessionToken,
    JSON.stringify({ username: expectedUser, createdAt: new Date().toISOString() }),
    SESSION_TTL_SECONDS
  );

  return {
    sessionToken: sessionToken,
    username: expectedUser,
    expiresIn: SESSION_TTL_SECONDS,
  };
}

function assertSession_(sessionToken) {
  const token = text_(sessionToken);
  if (!token) throw new Error('Sessão não informada. Faça login novamente.');

  const raw = CacheService.getScriptCache().get(SESSION_PREFIX + token);
  if (!raw) throw new Error('Sessão expirada. Faça login novamente.');

  const session = JSON.parse(raw);
  CacheService.getScriptCache().put(SESSION_PREFIX + token, raw, SESSION_TTL_SECONDS);
  return session;
}

function logout_(sessionToken) {
  const token = text_(sessionToken);
  if (token) CacheService.getScriptCache().remove(SESSION_PREFIX + token);
}

function health_(username) {
  const ss = db_();
  return {
    backendVersion: AUDITOPME_BACKEND_VERSION,
    schemaVersion: AUDITOPME_SCHEMA_VERSION,
    spreadsheetName: ss.getName(),
    username: username,
    ready: true,
  };
}

function importBatch_(payload, client, username) {
  rejectSensitiveKeys_(payload);

  const rawNotes = Array.isArray(payload.notes) ? payload.notes : [];
  if (!rawNotes.length) throw new Error('Nenhuma nota aprovada foi enviada.');
  if (rawNotes.length > 100) throw new Error('O lote excede o limite de 100 notas por importação.');

  const loteId = text_(payload.loteId) || Utilities.getUuid();
  const prepared = rawNotes.map(entry => ({
    clientId: text_(entry.clientId),
    note: sanitizeAuditNote_(entry.data || {}),
  }));

  prepared.forEach(entry => validateAuditPersistedNote_(entry.note));

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const ss = db_();
    const notasSheet = ss.getSheetByName('NOTAS');
    const itensSheet = ss.getSheetByName('ITENS');
    const auditoriaSheet = ss.getSheetByName('AUDITORIA');
    const now = new Date();

    const existingKeys = new Set(readColumnByHeader_(notasSheet, 'chave_unica').filter(Boolean).map(String));
    const seen = new Set();
    const notaRows = [];
    const itemRows = [];
    const auditRows = [];
    const results = [];

    prepared.forEach(entry => {
      const note = entry.note;
      const uniqueKey = buildUniqueKey_(note);

      if (!uniqueKey) throw new Error('Não foi possível construir a chave única da NF ' + note.numeroNF + '.');

      if (existingKeys.has(uniqueKey) || seen.has(uniqueKey)) {
        results.push({ clientId: entry.clientId, status: 'DUPLICATE', uniqueKey: uniqueKey });
        return;
      }

      existingKeys.add(uniqueKey);
      seen.add(uniqueKey);

      const noteId = Utilities.getUuid();
      const surgeryDate = parseBrDate_(note.dataCirurgia);
      const issueDate = parseBrDate_(note.dataEmissao);
      const competenceDate = firstDayOfMonth_(surgeryDate);
      const units = note.itens.reduce((sum, item) => sum + number_(item.quantidade), 0);
      const finalProcedure = note.tipoCirurgia || note.tipoCirurgiaOriginal || '';

      notaRows.push([
        noteId,loteId,uniqueKey,note.fornecedor,note.cnpjFornecedor,note.numeroNF,note.serieNF,note.chaveAcesso,note.pedido,
        issueDate,surgeryDate,competenceDate,note.tipoCirurgiaOriginal,finalProcedure,number_(note.valorTotal),
        note.itens.length,units,'IMPORTADA',now,username,'AuditOPME Web ' + AUDITOPME_BACKEND_VERSION
      ]);

      note.itens.forEach(item => {
        const finalDescription = item.descricaoPadronizada || item.descricaoOriginal || '';
        itemRows.push([
          Utilities.getUuid(),noteId,loteId,competenceDate,surgeryDate,note.fornecedor,note.cnpjFornecedor,note.numeroNF,
          item.codigo,item.descricaoOriginal,item.descricaoPadronizada,finalDescription,item.ncm,item.cst,item.cfop,item.unidade,
          number_(item.quantidade),number_(item.valorUnitario),number_(item.valorTotal)
        ]);
      });

      auditRows.push([
        Utilities.getUuid(),loteId,noteId,'IMPORTACAO_APROVADA',now,
        'NF ' + note.numeroNF + ' importada para a base de custos.',username,'AuditOPME Web ' + AUDITOPME_BACKEND_VERSION
      ]);

      results.push({
        clientId: entry.clientId,
        status: 'IMPORTED',
        idNota: noteId,
        uniqueKey: uniqueKey,
        importedAt: now.toISOString(),
      });
    });

    appendRows_(notasSheet, notaRows);
    appendRows_(itensSheet, itemRows);
    appendRows_(auditoriaSheet, auditRows);

    const deparasSaved = upsertDeparas_(Array.isArray(payload.deparas) ? payload.deparas : [], now, username);

    return {
      loteId: loteId,
      imported: results.filter(r => r.status === 'IMPORTED').length,
      duplicates: results.filter(r => r.status === 'DUPLICATE').length,
      deparasSaved: deparasSaved,
      results: results,
      importedAt: now.toISOString(),
    };
  } finally {
    lock.releaseLock();
  }
}

function importConsumptionBatch_(payload, client, username) {
  const rawEntries = Array.isArray(payload.entries) ? payload.entries : [];
  if (!rawEntries.length) throw new Error('Nenhuma nota de consumo foi enviada.');
  if (rawEntries.length > 100) throw new Error('O lote excede o limite de 100 notas.');

  const loteId = text_(payload.loteId) || Utilities.getUuid();
  const prepared = rawEntries.map(entry => ({
    clientId: text_(entry.clientId),
    note: sanitizeConsumptionNote_(entry.data || {}),
  }));

  const lock = LockService.getScriptLock();
  lock.waitLock(30000);

  try {
    const sheet = db_().getSheetByName('CONSUMO');
    const now = new Date();
    const existingKeys = new Set(readColumnByHeader_(sheet, 'chave_consumo').filter(Boolean).map(String));
    const seen = new Set();
    const rows = [];
    const results = [];

    prepared.forEach(entry => {
      const note = entry.note;

      try {
        validateConsumptionNote_(note);

        const uniqueKey = buildUniqueKey_(note);
        if (!uniqueKey) throw new Error('Não foi possível construir a chave da NF ' + (note.numeroNF || '(sem número)') + '.');

        if (existingKeys.has(uniqueKey) || seen.has(uniqueKey)) {
          results.push({
            clientId: entry.clientId,
            status: 'DUPLICATE',
            numeroNF: note.numeroNF,
            uniqueKey: uniqueKey,
          });
          return;
        }

        existingKeys.add(uniqueKey);
        seen.add(uniqueKey);

        const noteId = Utilities.getUuid();
        const surgeryDate = parseBrDate_(note.dataCirurgia);
        const issueDate = parseBrDate_(note.dataEmissao);
        const competenceDate = firstDayOfMonth_(surgeryDate);
        const units = note.itens.reduce((sum, item) => sum + number_(item.quantidade), 0);
        const finalProcedure = note.tipoCirurgia || note.tipoCirurgiaOriginal || '';
        const doctors = note.medicos.join(' / ');

        note.itens.forEach(item => {
          const finalDescription = item.descricaoPadronizada || item.descricaoOriginal || '';

          rows.push([
            noteId,
            note.numeroNF,
            note.paciente,
            note.cpf,
            doctors,
            surgeryDate,
            competenceDate,
            note.tipoCirurgiaOriginal,
            finalProcedure,
            note.fornecedor,
            note.cnpjFornecedor,
            note.serieNF,
            note.chaveAcesso,
            note.pedido,
            issueDate,
            note.itens.length,
            units,
            item.codigo,
            item.descricaoOriginal,
            item.descricaoPadronizada,
            finalDescription,
            item.ncm,
            item.cst,
            item.cfop,
            item.unidade,
            number_(item.quantidade),
            number_(item.valorUnitario),
            number_(item.valorTotal),
            note.arquivoNome,
            note.layout,
            note.parser,
            now,
            username,
            'AuditOPME Web ' + AUDITOPME_BACKEND_VERSION,
            uniqueKey,
            loteId,
          ]);
        });

        results.push({
          clientId: entry.clientId,
          status: 'IMPORTED',
          idNota: noteId,
          numeroNF: note.numeroNF,
          uniqueKey: uniqueKey,
          itemCount: note.itens.length,
          importedAt: now.toISOString(),
        });
      } catch (err) {
        results.push({
          clientId: entry.clientId,
          status: 'ERROR',
          numeroNF: note.numeroNF || '',
          error: err && err.message ? err.message : String(err),
        });
      }
    });

    appendRows_(sheet, rows);

    return {
      loteId: loteId,
      importedNotes: results.filter(r => r.status === 'IMPORTED').length,
      importedItems: rows.length,
      duplicates: results.filter(r => r.status === 'DUPLICATE').length,
      failed: results.filter(r => r.status === 'ERROR').length,
      results: results,
      importedAt: now.toISOString(),
    };
  } finally {
    lock.releaseLock();
  }
}

function dashboard_(payload) {
  const ss = db_();
  const notes = sheetObjects_(ss.getSheetByName('NOTAS'))
    .filter(row => String(row.status || '').toUpperCase() === 'IMPORTADA');

  const filters = payload && payload.filters ? payload.filters : {};
  const startDate = parseIsoDate_(filters.startDate);
  const endDate = parseIsoDate_(filters.endDate);

  if (startDate && endDate && startDate.getTime() > endDate.getTime()) {
    throw new Error('A data inicial não pode ser posterior à data final.');
  }

  const supplierCnpj = digits_(filters.supplierCnpj);
  const procedure = normalize_(filters.procedure);

  const periodNotes = notes.filter(row => {
    const date = cellDate_(row.data_cirurgia);
    if (!date) return false;
    if (startDate && dateOnlyMs_(date) < dateOnlyMs_(startDate)) return false;
    if (endDate && dateOnlyMs_(date) > dateOnlyMs_(endDate)) return false;
    return true;
  });

  const supplierMap = new Map();
  const procedureSet = new Set();

  periodNotes.forEach(row => {
    const cnpj = digits_(row.cnpj_fornecedor);
    const name = text_(row.fornecedor) || 'Fornecedor não informado';
    if (cnpj && !supplierMap.has(cnpj)) supplierMap.set(cnpj, name);
    if (text_(row.tipo_cirurgia)) procedureSet.add(text_(row.tipo_cirurgia));
  });

  const filteredNotes = periodNotes.filter(row => {
    if (supplierCnpj && digits_(row.cnpj_fornecedor) !== supplierCnpj) return false;
    if (procedure && normalize_(row.tipo_cirurgia) !== procedure) return false;
    return true;
  });

  const noteIds = new Set(filteredNotes.map(row => text_(row.id_nota)).filter(Boolean));
  const items = sheetObjects_(ss.getSheetByName('ITENS'))
    .filter(row => noteIds.has(text_(row.id_nota)));

  const totalValue = round2_(filteredNotes.reduce((sum,row) => sum + number_(row.valor_total), 0));
  const units = items.reduce((sum,row) => sum + number_(row.quantidade), 0);

  return {
    periodBasis: 'data_cirurgia',
    filters: {
      startDate: filters.startDate || '',
      endDate: filters.endDate || '',
      supplierCnpj: supplierCnpj,
      procedure: text_(filters.procedure),
    },
    totals: {
      notes: filteredNotes.length,
      itemLines: items.length,
      units: units,
      totalValue: totalValue,
      averagePerNote: filteredNotes.length ? round2_(totalValue / filteredNotes.length) : 0,
    },
    suppliers: dashboardGroups_(filteredNotes, 'supplier'),
    procedures: dashboardGroups_(filteredNotes, 'procedure'),
    topItems: dashboardItems_(items),
    months: dashboardMonths_(filteredNotes, ss.getSpreadsheetTimeZone()),
    filterOptions: {
      suppliers: Array.from(supplierMap.entries())
        .map(entry => ({ cnpj: entry[0], name: entry[1] }))
        .sort((a,b) => a.name.localeCompare(b.name)),
      procedures: Array.from(procedureSet).sort((a,b) => a.localeCompare(b)),
    },
  };
}

function dashboardGroups_(rows, type) {
  const groups = new Map();

  rows.forEach(row => {
    const key = type === 'supplier'
      ? digits_(row.cnpj_fornecedor) + '|' + text_(row.fornecedor)
      : normalize_(row.tipo_cirurgia) || '(SEM PROCEDIMENTO)';

    if (!groups.has(key)) {
      groups.set(key, {
        key: type === 'supplier' ? digits_(row.cnpj_fornecedor) : normalize_(row.tipo_cirurgia),
        label: type === 'supplier'
          ? (text_(row.fornecedor) || 'Fornecedor não informado')
          : (text_(row.tipo_cirurgia) || 'Não informado'),
        notes: 0,
        units: 0,
        totalValue: 0,
      });
    }

    const g = groups.get(key);
    g.notes += 1;
    g.units += number_(row.qtd_unidades_opme);
    g.totalValue += number_(row.valor_total);
  });

  return Array.from(groups.values())
    .map(g => ({ ...g, totalValue: round2_(g.totalValue) }))
    .sort((a,b) => b.totalValue - a.totalValue);
}

function dashboardItems_(items) {
  const groups = new Map();

  items.forEach(row => {
    const label = text_(row.descricao_final) || text_(row.descricao_original) || 'Item não informado';
    const code = text_(row.codigo);
    const key = normalize_(code + '|' + label);

    if (!groups.has(key)) {
      groups.set(key, {
        code: code,
        label: label,
        quantity: 0,
        totalValue: 0,
        noteIds: new Set(),
      });
    }

    const g = groups.get(key);
    g.quantity += number_(row.quantidade);
    g.totalValue += number_(row.valor_total);
    if (text_(row.id_nota)) g.noteIds.add(text_(row.id_nota));
  });

  return Array.from(groups.values())
    .map(g => ({
      code: g.code,
      label: g.label,
      quantity: g.quantity,
      notes: g.noteIds.size,
      totalValue: round2_(g.totalValue),
    }))
    .sort((a,b) => b.totalValue - a.totalValue)
    .slice(0,25);
}

function dashboardMonths_(notes, timezone) {
  const groups = new Map();

  notes.forEach(row => {
    const date = cellDate_(row.data_cirurgia);
    if (!date) return;

    const key = Utilities.formatDate(date, timezone, 'yyyy-MM');

    if (!groups.has(key)) {
      groups.set(key, { key: key, notes: 0, units: 0, totalValue: 0 });
    }

    const g = groups.get(key);
    g.notes += 1;
    g.units += number_(row.qtd_unidades_opme);
    g.totalValue += number_(row.valor_total);
  });

  return Array.from(groups.values())
    .sort((a,b) => a.key.localeCompare(b.key))
    .map(g => ({
      key: g.key,
      label: g.key.slice(5,7) + '/' + g.key.slice(0,4),
      notes: g.notes,
      units: g.units,
      totalValue: round2_(g.totalValue),
    }));
}

function sanitizeAuditNote_(source) {
  return {
    fornecedor: text_(source.fornecedor),
    cnpjFornecedor: text_(source.cnpjFornecedor),
    numeroNF: text_(source.numeroNF),
    serieNF: text_(source.serieNF),
    chaveAcesso: digits_(source.chaveAcesso),
    pedido: text_(source.pedido),
    dataEmissao: text_(source.dataEmissao),
    dataCirurgia: text_(source.dataCirurgia),
    competencia: text_(source.competencia),
    tipoCirurgiaOriginal: text_(source.tipoCirurgiaOriginal),
    tipoCirurgia: text_(source.tipoCirurgia),
    valorTotal: number_(source.valorTotal),
    itens: sanitizeItems_(source.itens),
  };
}

function sanitizeConsumptionNote_(source) {
  return {
    arquivoNome: text_(source.arquivoNome),
    fornecedor: text_(source.fornecedor),
    cnpjFornecedor: text_(source.cnpjFornecedor),
    numeroNF: text_(source.numeroNF),
    serieNF: text_(source.serieNF),
    chaveAcesso: digits_(source.chaveAcesso),
    pedido: text_(source.pedido),
    dataEmissao: text_(source.dataEmissao),
    valorTotalNF: number_(source.valorTotalNF),
    paciente: text_(source.paciente),
    cpf: text_(source.cpf),
    medicos: (Array.isArray(source.medicos) ? source.medicos : []).map(text_).filter(Boolean),
    dataCirurgia: text_(source.dataCirurgia),
    competencia: text_(source.competencia),
    tipoCirurgiaOriginal: text_(source.tipoCirurgiaOriginal),
    tipoCirurgia: text_(source.tipoCirurgia),
    layout: text_(source.layout),
    parser: text_(source.parser),
    itens: sanitizeItems_(source.itens),
  };
}

function sanitizeItems_(items) {
  return (Array.isArray(items) ? items : []).map(item => ({
    codigo: text_(item.codigo),
    descricaoOriginal: text_(item.descricaoOriginal),
    descricaoPadronizada: text_(item.descricaoPadronizada),
    ncm: text_(item.ncm),
    cst: text_(item.cst),
    cfop: text_(item.cfop),
    unidade: text_(item.unidade),
    quantidade: number_(item.quantidade),
    valorUnitario: number_(item.valorUnitario),
    valorTotal: number_(item.valorTotal),
  }));
}

function validateAuditPersistedNote_(note) {
  if (!note.fornecedor) throw new Error('Fornecedor obrigatório.');
  if (!digits_(note.cnpjFornecedor)) throw new Error('CNPJ do fornecedor obrigatório.');
  if (!note.numeroNF) throw new Error('Número da NF obrigatório.');
  if (!parseBrDate_(note.dataCirurgia)) throw new Error('Data da cirurgia inválida na NF ' + note.numeroNF + '.');
  if (!parseBrDate_(note.dataEmissao)) throw new Error('Data de emissão inválida na NF ' + note.numeroNF + '.');
  if (!note.tipoCirurgia) throw new Error('Tipo de cirurgia obrigatório na NF ' + note.numeroNF + '.');
  if (!note.itens.length) throw new Error('A NF ' + note.numeroNF + ' não possui itens.');
  assertItemSum_(note.itens, note.valorTotal, note.numeroNF);
}

function validateConsumptionNote_(note) {
  if (!note.paciente) throw new Error('Paciente obrigatório para importação de consumo.');
  if (!note.fornecedor) throw new Error('Fornecedor obrigatório para importação de consumo.');
  if (!digits_(note.cnpjFornecedor)) throw new Error('CNPJ do fornecedor obrigatório para importação de consumo.');
  if (!note.numeroNF) throw new Error('Número da NF obrigatório para importação de consumo.');
  if (!parseBrDate_(note.dataCirurgia)) throw new Error('Data da cirurgia inválida na NF ' + note.numeroNF + '.');
  if (!parseBrDate_(note.dataEmissao)) throw new Error('Data de emissão inválida na NF ' + note.numeroNF + '.');
  if (!note.itens.length) throw new Error('A NF ' + note.numeroNF + ' não possui itens.');
  assertItemSum_(note.itens, note.valorTotalNF, note.numeroNF);
}

function assertItemSum_(items, total, nf) {
  const sum = items.reduce((acc,item) => acc + number_(item.valorTotal), 0);
  if (Math.abs(sum - number_(total)) > 0.02) {
    throw new Error('A soma dos itens não confere com o total da NF ' + nf + '.');
  }
}

function buildUniqueKey_(note) {
  const key = digits_(note.chaveAcesso);
  if (key.length === 44) return 'KEY:' + key;

  const cnpj = digits_(note.cnpjFornecedor);
  if (!cnpj || !note.numeroNF) return '';

  return 'NF:' + cnpj + '|' + text_(note.serieNF) + '|' + text_(note.numeroNF);
}

function listDeparas_() {
  const sheet = db_().getSheetByName('DEPARA');
  if (!sheet || sheet.getLastRow() < 2) return [];

  return sheet
    .getRange(2,1,sheet.getLastRow()-1,SHEET_HEADERS.DEPARA.length)
    .getValues()
    .filter(row => row[1] === true || String(row[1]).toUpperCase() === 'TRUE')
    .map(row => ({
      id: row[0],
      field: row[4],
      supplierCnpj: row[2],
      layout: row[3],
      from: row[5],
      to: row[6],
      persisted: true,
    }));
}

function upsertDeparas_(rules, now, username) {
  if (!rules.length) return 0;

  const sheet = db_().getSheetByName('DEPARA');
  const data = sheet.getLastRow() >= 2
    ? sheet.getRange(2,1,sheet.getLastRow()-1,SHEET_HEADERS.DEPARA.length).getValues()
    : [];

  const index = new Map();
  data.forEach((row,i) => index.set(deparaKey_(row[2],row[3],row[4],row[5]),i+2));

  let saved = 0;

  rules.forEach(rule => {
    const supplierCnpj = digits_(rule.supplierCnpj);
    const layout = text_(rule.layout);
    const field = text_(rule.field);
    const from = text_(rule.from);
    const to = text_(rule.to);

    if (!supplierCnpj || !layout || !field || !from || !to || normalize_(from) === normalize_(to)) return;

    const key = deparaKey_(supplierCnpj,layout,field,from);
    const rowNumber = index.get(key);

    if (rowNumber) {
      sheet.getRange(rowNumber,2).setValue(true);
      sheet.getRange(rowNumber,7).setValue(to);
      sheet.getRange(rowNumber,9).setValue(now);
    } else {
      sheet.appendRow([
        Utilities.getUuid(),true,supplierCnpj,layout,field,from,to,now,now,username,
        'AuditOPME Web ' + AUDITOPME_BACKEND_VERSION
      ]);
      index.set(key,sheet.getLastRow());
    }

    saved++;
  });

  return saved;
}

function deparaKey_(supplierCnpj,layout,field,from) {
  return digits_(supplierCnpj) + '|' + normalize_(layout) + '|' + normalize_(field) + '|' + normalize_(from);
}

function rejectSensitiveKeys_(value, path) {
  path = path || 'payload';
  const forbidden = /^(paciente|cpf|medico|medicos|profissionais|nomePaciente|cpfPaciente|crm)$/i;

  if (Array.isArray(value)) {
    value.forEach((item,i) => rejectSensitiveKeys_(item,path + '[' + i + ']'));
    return;
  }

  if (!value || typeof value !== 'object') return;

  Object.keys(value).forEach(key => {
    if (forbidden.test(key)) {
      throw new Error('Campo de auditoria não permitido na persistência: ' + path + '.' + key);
    }
    rejectSensitiveKeys_(value[key],path + '.' + key);
  });
}

function ensureLogin_() {
  const props = PropertiesService.getScriptProperties();
  let username = props.getProperty(LOGIN_USER_PROPERTY);
  let hash = props.getProperty(LOGIN_HASH_PROPERTY);

  if (username && hash) return { username: username, password: '' };

  username = 'auditopme';
  const password = generatePassword_();

  props.setProperty(LOGIN_USER_PROPERTY, username);
  props.setProperty(LOGIN_HASH_PROPERTY, hashPassword_(password));

  return { username: username, password: password };
}

function generatePassword_() {
  return 'OPME-' + Utilities.getUuid().replace(/-/g,'').slice(0,10);
}

function hashPassword_(password) {
  const bytes = Utilities.computeDigest(
    Utilities.DigestAlgorithm.SHA_256,
    String(password || ''),
    Utilities.Charset.UTF_8
  );
  return Utilities.base64Encode(bytes);
}

function setupHeadersValid_(sheet,name) {
  const expected = SHEET_HEADERS[name];
  const actual = sheet.getRange(1,1,1,expected.length).getDisplayValues()[0];
  return !expected.some((header,i) => actual[i] !== header);
}

function assertSchemaReady_() {
  const ss = db_();

  Object.keys(SHEET_HEADERS).forEach(name => {
    const sheet = ss.getSheetByName(name);

    if (!sheet) {
      throw new Error('Aba ausente: ' + name + '. Execute setupAuditOPME().');
    }

    if (!setupHeadersValid_(sheet,name)) {
      throw new Error('Cabeçalho inválido na aba ' + name + '. Execute setupAuditOPME().');
    }
  });
}

function ensureConsumptionSheet_(ss) {
  let sheet = ss.getSheetByName('CONSUMO');
  const headers = SHEET_HEADERS.CONSUMO;

  if (!sheet) sheet = ss.insertSheet('CONSUMO');

  const empty = sheet.getLastRow() === 0 ||
    (sheet.getLastRow() === 1 && sheet.getRange(1,1).getDisplayValue() === '');

  if (empty) {
    sheet.clear();
    sheet.getRange(1,1,1,headers.length).setValues([headers]);
  } else {
    const width = Math.max(sheet.getLastColumn(), headers.length, CONSUMO_HEADERS_V3.length);
    const current = sheet.getRange(1,1,1,width).getDisplayValues()[0].slice(0,headers.length);
    const currentMatches = headers.every((header,i) => current[i] === header);

    if (!currentMatches) {
      const old = sheet.getRange(1,1,1,CONSUMO_HEADERS_V3.length).getDisplayValues()[0];
      const oldMatches = CONSUMO_HEADERS_V3.every((header,i) => old[i] === header);

      if (!oldMatches) {
        throw new Error('A aba CONSUMO possui uma estrutura desconhecida. Faça uma cópia antes de ajustar manualmente.');
      }

      const data = sheet.getLastRow() > 1
        ? sheet.getRange(2,1,sheet.getLastRow()-1,CONSUMO_HEADERS_V3.length).getValues()
        : [];

      const noteIds = new Map();
      const migrated = data.map(row => {
        const obj = {};
        CONSUMO_HEADERS_V3.forEach((header,i) => obj[header] = row[i]);

        const groupKey = text_(obj.chave_consumo) || [
          text_(obj.cnpj_fornecedor),
          text_(obj.serie_nf),
          text_(obj.numero_nf)
        ].join('|');

        if (!noteIds.has(groupKey)) noteIds.set(groupKey, Utilities.getUuid());

        return headers.map(header => {
          if (header === 'id_nota') return noteIds.get(groupKey);
          return Object.prototype.hasOwnProperty.call(obj,header) ? obj[header] : '';
        });
      });

      sheet.clearContents();
      sheet.getRange(1,1,1,headers.length).setValues([headers]);
      if (migrated.length) {
        sheet.getRange(2,1,migrated.length,headers.length).setValues(migrated);
      }
    }
  }

  sheet.setFrozenRows(1);
  sheet.getRange(1,1,1,headers.length).setFontWeight('bold').setBackground('#e9f3f3');
}

function ensureSheet_(ss,name,headers) {
  let sheet = ss.getSheetByName(name);
  if (!sheet) sheet = ss.insertSheet(name);

  const hasDataRows = sheet.getLastRow() > 1;
  const empty = sheet.getLastRow() === 0 ||
    (sheet.getLastRow() === 1 && sheet.getRange(1,1).getDisplayValue() === '');

  if (empty) {
    sheet.clear();
    sheet.getRange(1,1,1,headers.length).setValues([headers]);
  } else if (!setupHeadersValid_(sheet,name)) {
    if (!hasDataRows) {
      sheet.clear();
      sheet.getRange(1,1,1,headers.length).setValues([headers]);
    } else {
      throw new Error(
        'A aba ' + name + ' possui dados com uma estrutura antiga. Renomeie essa aba antes de executar setupAuditOPME().'
      );
    }
  }

  sheet.setFrozenRows(1);
  sheet.getRange(1,1,1,headers.length).setFontWeight('bold').setBackground('#e9f3f3');
}

function seedConfig_(ss) {
  const sheet = ss.getSheetByName('CONFIG');

  const rows = [
    ['schema_version',AUDITOPME_SCHEMA_VERSION,'Versão da estrutura da base de dados.'],
    ['backend_version',AUDITOPME_BACKEND_VERSION,'Versão do backend Apps Script.'],
    ['periodo_padrao','data_cirurgia','Campo padrão para competência e relatórios de custos.'],
    ['armazenar_pdf','false','PDFs não são armazenados nesta versão.'],
    ['persistir_dados_auditoria','false','A base NOTAS/ITENS da auditoria permanece sem dados pessoais.'],
    ['persistir_dados_consumo_paciente','true','A base CONSUMO armazena paciente/CPF/médicos quando presentes no documento.'],
    ['identificador_consumo','id_nota + numero_nf','id_nota é exclusivo por nota; numero_nf permanece visível e pode se repetir entre fornecedores.'],
  ];

  const existing = sheet.getLastRow() >= 2
    ? sheet.getRange(2,1,sheet.getLastRow()-1,3).getValues()
    : [];

  const index = new Map(existing.map((row,i) => [String(row[0]),i+2]));

  rows.forEach(row => {
    const n = index.get(row[0]);
    if (n) sheet.getRange(n,1,1,3).setValues([row]);
    else sheet.appendRow(row);
  });
}

function seedLayout_(ss) {
  const sheet = ss.getSheetByName('LAYOUTS');

  if (readColumnByHeader_(sheet,'id_layout').map(String).indexOf('medpro-v1') >= 0) return;

  sheet.appendRow([
    'medpro-v1',
    'MEDPRO MEDICAMENTOS E MAT.HOSP LTDA EPP',
    '14.927.939/0001-00',
    'MEDPRO DANFE v1',
    'medpro-v1',
    true,
    new Date(),
    'Layout inicial validado.'
  ]);
}

function formatSheets_(ss) {
  const formats = {
    NOTAS: [
      ['data_emissao','dd/mm/yyyy'],
      ['data_cirurgia','dd/mm/yyyy'],
      ['competencia','mm/yyyy'],
      ['valor_total','R$ #,##0.00'],
      ['data_importacao','dd/mm/yyyy hh:mm:ss']
    ],
    ITENS: [
      ['competencia','mm/yyyy'],
      ['data_cirurgia','dd/mm/yyyy'],
      ['quantidade','0.####'],
      ['valor_unitario','R$ #,##0.0000'],
      ['valor_total','R$ #,##0.00']
    ],
    AUDITORIA: [['data_evento','dd/mm/yyyy hh:mm:ss']],
    DEPARA: [
      ['criado_em','dd/mm/yyyy hh:mm:ss'],
      ['atualizado_em','dd/mm/yyyy hh:mm:ss']
    ],
    LAYOUTS: [['atualizado_em','dd/mm/yyyy hh:mm:ss']],
    CONSUMO: [
      ['data_cirurgia','dd/mm/yyyy'],
      ['competencia','mm/yyyy'],
      ['data_emissao','dd/mm/yyyy'],
      ['quantidade','0.####'],
      ['valor_unitario','R$ #,##0.0000'],
      ['valor_total_item','R$ #,##0.00'],
      ['data_importacao','dd/mm/yyyy hh:mm:ss']
    ],
  };

  Object.keys(formats).forEach(name => {
    formats[name].forEach(pair => setColumnFormat_(ss.getSheetByName(name),pair[0],pair[1]));
  });
}

function setColumnFormat_(sheet,header,format) {
  const idx = SHEET_HEADERS[sheet.getName()].indexOf(header) + 1;
  if (idx > 0) {
    sheet.getRange(2,idx,Math.max(sheet.getMaxRows()-1,1),1).setNumberFormat(format);
  }
}

function sheetObjects_(sheet) {
  if (!sheet || sheet.getLastRow() < 2) return [];

  const headers = SHEET_HEADERS[sheet.getName()];

  return sheet
    .getRange(2,1,sheet.getLastRow()-1,headers.length)
    .getValues()
    .map(row => {
      const obj = {};
      headers.forEach((header,i) => obj[header] = row[i]);
      return obj;
    });
}

function appendRows_(sheet,rows) {
  if (rows && rows.length) {
    sheet.getRange(sheet.getLastRow()+1,1,rows.length,rows[0].length).setValues(rows);
  }
}

function readColumnByHeader_(sheet,header) {
  if (!sheet || sheet.getLastRow() < 2) return [];

  const idx = SHEET_HEADERS[sheet.getName()].indexOf(header) + 1;
  if (idx <= 0) return [];

  return sheet.getRange(2,idx,sheet.getLastRow()-1,1).getValues().flat();
}

function parseBrDate_(value) {
  const m = text_(value).match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (!m) return null;

  const date = new Date(Number(m[3]),Number(m[2])-1,Number(m[1]),12,0,0);

  if (
    date.getFullYear() !== Number(m[3]) ||
    date.getMonth() !== Number(m[2])-1 ||
    date.getDate() !== Number(m[1])
  ) return null;

  return date;
}

function parseIsoDate_(value) {
  const m = text_(value).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return null;

  const date = new Date(Number(m[1]),Number(m[2])-1,Number(m[3]),12,0,0);

  if (
    date.getFullYear() !== Number(m[1]) ||
    date.getMonth() !== Number(m[2])-1 ||
    date.getDate() !== Number(m[3])
  ) return null;

  return date;
}

function cellDate_(value) {
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) return value;
  return typeof value === 'string'
    ? (parseBrDate_(value) || parseIsoDate_(value.slice(0,10)))
    : null;
}

function firstDayOfMonth_(date) {
  return new Date(date.getFullYear(),date.getMonth(),1,12,0,0);
}

function dateOnlyMs_(date) {
  return new Date(date.getFullYear(),date.getMonth(),date.getDate(),12,0,0).getTime();
}

function db_() {
  const id = PropertiesService.getScriptProperties().getProperty(SPREADSHEET_PROPERTY);
  if (!id) throw new Error('Banco não vinculado. Execute setupAuditOPME() pela planilha.');
  return SpreadsheetApp.openById(id);
}

function text_(value) {
  return String(value == null ? '' : value).trim();
}

function digits_(value) {
  return text_(value).replace(/\D/g,'');
}

function number_(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function normalize_(value) {
  return text_(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g,'')
    .replace(/\s+/g,' ')
    .toUpperCase();
}

function round2_(value) {
  return Math.round((number_(value) + Number.EPSILON) * 100) / 100;
}

function saveJob_(requestId,data) {
  CacheService.getScriptCache().put(JOB_PREFIX + requestId,JSON.stringify(data),600);
}
