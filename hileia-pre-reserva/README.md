# HILEIA · Pré-reserva

Página independente com formulário e confirmação na mesma tela. A versão inicial encaminha o atendimento ao GHL para a equipe conferir os dados e enviar o link da Stone por e-mail. A página não exibe um link público de cobrança.

A identidade usa a assinatura oficial em marfim do manual da marca HILEIA e a fotografia do rio da apresentação comercial. Os dois arquivos estão incluídos em `assets/`.

## Vercel

1. Suba o conteúdo desta pasta para a raiz de um repositório e importe no Vercel com o preset **Other**. Deixe Build Command e Output Directory no padrão.
2. Na subconta do GHL, crie uma integração privada com escopo `contacts.write`. Crie também um campo personalizado de **Contato**, tipo **Texto**, para CPF, ou aproveite o campo de CPF já existente. Use o ID do campo.
3. Em **Settings → Environment Variables** da Vercel, configure as variáveis abaixo no ambiente que vai usar. Faça o deploy após adicioná-las ou alterá-las.

| Variável | Valor |
|---|---|
| `GHL_PRIVATE_TOKEN` | Token da integração privada |
| `GHL_LOCATION_ID` | ID da subconta Untamed Amazon |
| `GHL_CPF_FIELD_ID` | ID do campo de contato de CPF |

Guarde o token nas variáveis da Vercel. O formulário funciona no domínio em que está hospedado e envia os dados ao endpoint server-side `/api/pre-reserva`. O endereço é brasileiro. Rua, número, complemento e bairro são gravados juntos em Endereço, enquanto cidade, UF e CEP usam os campos próprios do CRM. CPF é salvo como texto com 11 dígitos.

## GHL

- Workflow de entrada com gatilho **Tag de contato adicionada**, restrito à tag `hileia-pre-reserva-recebida`. Cadastre a tag e configure o workflow antes do teste de disparo.
- Use o gatilho para avisar a equipe e encaminhar o cadastro ao pipeline HILEIA. Envie no aviso apenas a referência do contato. CPF e endereço ficam no cadastro.
- Use o fluxo de envio de proposta e sinal após conferência. Anexe o PDF correspondente à cliente e use o link Stone correto.
- A confirmação da pré-lista segue pela etapa **FN/ Sinal recebido**, após conferir o pagamento.
- A captura atualiza o contato conforme as regras de duplicidade da subconta. Teste com um e-mail exclusivo. A tag é adicionada separadamente para preservar as existentes. Enquanto a tag permanecer no contato, um reenvio atualiza os dados sem adicionar a mesma tag de novo.

Valide com dados de teste no ambiente de Preview antes de publicar para clientes. Confirme no GHL o cadastro, o CPF, a tag e o aviso interno. A tela de sucesso confirma o registro dos dados e da tag, e a entrega do e-mail depende do workflow configurado no GHL.
