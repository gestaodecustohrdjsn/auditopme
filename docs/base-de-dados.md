# Base de dados — AuditOPME v0.5.0

## NOTAS / ITENS
Continuam sendo a base enxuta oriunda da auditoria.

## CONSUMO
Uma linha por item consumido. Cada linha repete o contexto necessário da cirurgia para permitir filtros e tabelas dinâmicas.

Principais campos:
- `id_item`, `id_cirurgia`, `id_lote`, `chave_consumo`;
- paciente, CPF e médicos;
- data/competência/tipo de cirurgia;
- fornecedor, CNPJ, NF, série, chave de acesso, pedido;
- data de emissão e valor total da NF;
- quantidade de itens/unidades da NF;
- código, descrição, NCM, CST, CFOP, unidade, quantidade e valores do item;
- arquivo, layout, parser e data de importação.

Uma cirurgia com três itens gera três linhas com o mesmo `id_cirurgia` e três `id_item` diferentes.

## PENDENCIAS_CONSUMO
Registra arquivos separados por problema, com a identificação disponível e os motivos encontrados. O PDF não é armazenado.

## Duplicidade
1. chave de acesso de 44 dígitos;
2. fallback: CNPJ + série + número da NF.

A checagem de consumo é independente da base `NOTAS`.
