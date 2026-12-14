# AuditOPME v0.5.1

Sistema web para leitura local de DANFEs de OPME, auditoria e importação de consumo para Google Sheets.

## Acesso simplificado

A base do Apps Script fica definida no próprio sistema. O usuário não precisa informar URL nem token.

Ao abrir o AuditOPME, aparece somente um login com **usuário + senha**.

Na primeira configuração, execute `setupAuditOPME()` no Apps Script. O log mostrará:
- usuário padrão: `auditopme`;
- uma senha temporária gerada automaticamente.

Se esquecer ou quiser trocar a senha, execute `renovarAcessoAuditOPME()`.

## Consumo

O fluxo de Consumo foi simplificado:
- seleciona vários PDFs;
- somente notas lidas corretamente aparecem na lista;
- PDFs incompletos entram apenas no contador **Não lidas**;
- um único botão importa todas as notas prontas;
- cada item da NF vira uma linha na aba `CONSUMO`;
- o campo principal é `numero_nf`, repetido em todas as linhas dos itens daquela nota;
- paciente, CPF, médicos, cirurgia, datas, fornecedor, valores e dados dos itens são persistidos quando disponíveis;
- duplicidades são bloqueadas por chave da NF-e ou, como fallback, CNPJ + série + número da NF.

Exemplo:

```text
numero_nf | paciente | cirurgia | data | item
29842     | Paciente | Cirurgia | ...  | Item 1
29842     | Paciente | Cirurgia | ...  | Item 2
```

## Implantação

1. Abra a planilha Google.
2. Vá em **Extensões > Apps Script**.
3. Substitua o conteúdo por `apps-script/Code.gs`.
4. Execute `setupAuditOPME()`.
5. Copie o usuário e a senha temporária exibidos no log.
6. Vá em **Implantar > Gerenciar implantações**.
7. Edite a implantação existente.
8. Em **Versão**, selecione **Nova versão** e implante.
9. Abra o AuditOPME e faça login.

Atualizando a implantação existente, a URL `/exec` permanece a mesma e não precisa ser digitada na interface.

## Estrutura de dados

A auditoria continua usando `NOTAS`, `ITENS`, `AUDITORIA` e `DEPARA`.

A importação operacional usa `CONSUMO`, com uma linha por item e o número da NF como referência comum entre as linhas.
