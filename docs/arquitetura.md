# Arquitetura — AuditOPME v0.5.0

Os fluxos de Auditoria e Consumo compartilham a leitura do PDF e os parsers por fornecedor.

## Auditoria
```text
PDF → parser → AuditNota → conferência/edição → RegistroCustos → NOTAS + ITENS
```

A base enxuta de auditoria continua sem persistir automaticamente paciente/CPF/médicos.

## Consumo
```text
PDF → parser → validação de consumo
                   ├─ pronto → id_cirurgia → uma linha por item → CONSUMO
                   └─ erro → separar pendência → PENDENCIAS_CONSUMO
```

No fluxo de consumo, dados do paciente podem ser persistidos porque fazem parte explicitamente da finalidade autorizada dessa importação.

## Identificadores
- `id_lote`: lote de importação;
- `id_cirurgia`: contexto de uma cirurgia/nota, compartilhado pelos itens;
- `id_item`: linha individual do consumo;
- `chave_consumo`: impede duplicidade da mesma NF no fluxo de consumo.

Os PDFs continuam sem armazenamento automático.
