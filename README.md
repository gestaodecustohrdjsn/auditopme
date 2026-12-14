# AuditOPME v0.5.2

Sistema web para leitura local de DANFEs de OPME, auditoria e importação de consumo para Google Sheets.

## Consumo

- Somente notas lidas corretamente aparecem na lista.
- Cada item da NF vira uma linha em `CONSUMO`.
- Cada nota recebe um `id_nota` interno exclusivo.
- `numero_nf` continua armazenado e visível, mas não é tratado como identificador global.
- Todos os itens da mesma nota compartilham o mesmo `id_nota`.
- Duplicidade é validada pela chave da NF-e ou, sem ela, por CNPJ + série + número da NF.
- O total de uma nota pode ser reconstruído pela soma de `valor_total_item` das linhas daquele `id_nota`.
- Após uma importação bem-sucedida, o lote é limpo da tela e o sistema informa o resultado.

Exemplo:

```text
id_nota | numero_nf | paciente | cirurgia | item | valor_total_item
UUID-A  | 29842     | ...      | ...      | 1    | ...
UUID-A  | 29842     | ...      | ...      | 2    | ...
UUID-B  | 29842     | ...      | ...      | 1    | ...
```

No exemplo acima, o número 29842 pode existir em contextos diferentes, mas os `id_nota` não colidem.

## Atualização

1. Copie `apps-script/Code.gs` da `main` para o Apps Script.
2. Execute `setupAuditOPME()`.
3. Ele atualiza a estrutura da aba `CONSUMO`; se ela estiver no formato v0.5.1, os dados existentes são migrados automaticamente.
4. Em **Implantar > Gerenciar implantações**, edite a implantação e selecione **Nova versão**.
5. Atualize o AuditOPME com Ctrl+F5.
