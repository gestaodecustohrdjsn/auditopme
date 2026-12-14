# AuditOPME v0.5.0

Sistema web para leitura local de DANFEs de OPME, auditoria e importação estruturada para Google Sheets.

## Modos

### Auditoria
Mantém o fluxo existente: leitura, conferência, edição, aprovação/rejeição e importação enxuta para `NOTAS` e `ITENS`.

### Importação de consumo
Novo fluxo operacional:
- cada nota identificada representa um contexto de cirurgia;
- cada cirurgia recebe um `id_cirurgia`;
- cada item recebe um `id_item` e vira uma linha em `CONSUMO`;
- todos os itens da mesma nota compartilham o mesmo `id_cirurgia`;
- paciente, CPF e médicos podem ser persistidos em `CONSUMO` quando presentes no PDF;
- notas com problema podem ser separadas e registradas em `PENDENCIAS_CONSUMO`;
- o PDF não é armazenado;
- duplicidade do consumo usa a chave da NF-e ou, sem ela, CNPJ + série + número da NF.

## Atualização do Apps Script
1. Abra **Extensões > Apps Script** na planilha.
2. Substitua o `Code.gs` pelo arquivo `apps-script/Code.gs` desta branch.
3. Execute `setupAuditOPME()` para criar/validar as abas.
4. Em **Implantar > Gerenciar implantações**, edite a implantação e selecione **Nova versão**.

A URL `/exec` pode continuar a mesma.

## Segurança
URL e token não ficam embutidos no código-fonte. Se um token já tiver sido publicado anteriormente no repositório, execute `renovarTokenAuditOPME()` e use o novo token nos computadores autorizados.
