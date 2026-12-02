# React + TypeScript + Vite

## Idempotência de cadastros administrativos

O painel envia um UUID v4 em `Idempotency-Key` para `POST /api/bebidas` e `POST /api/categorias`. A API retorna o recurso criado em `201` e `200`, respectivamente. A consulta manual usa exclusivamente `POST /api/bebidas/recuperacao` ou `POST /api/categorias/recuperacao`, com o JWT atual, a mesma chave e o conteúdo original. O backend também possui rotas de criação e recuperação em lote, que ainda não têm formulário no painel.

Se o resultado for incerto ou a API responder `idempotency-in-progress`, aguarde e preserve a chave e o conteúdo originais. Confirme que o backend compatível está disponível e consulte a rota de recuperação correspondente. O painel não reenvia automaticamente o POST de criação. Se o resultado continuar inconclusivo, confira o catálogo e reconcilie a tentativa manualmente.

Cada intenção tem uma chave e um snapshot próprio. Antes do primeiro envio, o painel salva em `sessionStorage` a identidade validada por `GET /api/auth/me`, a operação, o UUID, o conteúdo original, o horário de início e o estado de recuperação. Enquanto houver imagem pendente de um cadastro confirmado, também salva o ID do recurso. O arquivo, a senha e o token adicional ficam fora desse registro. Após expiração da sessão ou logout, a tentativa volta a aparecer somente depois que a API confirmar a mesma identidade.

A consulta retorna HTTP `200` com `state`, `confirmedAtUtc`, `expiresAtUtc`, `resourceIds` e `snapshot`. Em `confirmed`, o painel valida o comprovante histórico e seu ID. Em `confirmed-expired`, aceita `snapshot: null` e usa o ID confirmado. O servidor determina a expiração após 48 horas e preserva as referências no tombstone. O relógio local fica restrito ao registro do horário da tentativa. Tentativas válidas do formato anterior continuam consultáveis, inclusive as que foram marcadas como expiradas.

Timeout, falha de rede, comprovante inválido e `503 idempotency-outcome-unknown` preservam a tentativa. A ausência de confirmação pode ocorrer mesmo após um cadastro bem-sucedido. `409 idempotency-in-progress` permite nova consulta manual. `409 idempotency-key-reused` exige conferência do catálogo. Uma rejeição da consulta, inclusive `404` ou `405` de uma API incompatível, mantém a tentativa e sua chave. O abandono só é liberado após atualizar o catálogo e confirmar o risco de duplicação. Um novo cadastro exige outra ação explícita.

Os erros de protocolo `400 idempotency-key-required` e `idempotency-key-invalid` têm mensagem própria. Validação de campos e `413 idempotency-response-too-large` preservam o formulário para correção. Uma rejeição durante a recuperação mantém a tentativa original, inclusive em `401` e `403`. O painel nunca dispara uma escrita como resposta automática a um erro.

Se o armazenamento da aba falhar, o painel informa que a recuperação vale enquanto a página estiver aberta. `sessionStorage` permite recarregar a mesma aba, mas o fechamento definitivo da aba pode perder o estado.

Quando o cadastro tem imagem, o painel usa o ID confirmado para ler o detalhe administrativo. Divergências e comprovantes expirados exigem revisão antes do envio. O upload é protegido pelo `If-Match` da representação atual. Se o recurso tiver sido excluído, a criação continua confirmada e o upload fica bloqueado. Após recarregar, é necessário selecionar o arquivo de novo.

Publique o backend atualizado, com as novas rotas e as migrations existentes, antes do frontend. Valide os cadastros com `Idempotency__RequireKey=false` e depois com `true` em ambiente controlado. O cliente envia a chave nos dois modos. A consulta atual usa somente a rota de recuperação, inclusive durante rollback. A barreira operacional contra escritas durante rollback continua necessária para abas antigas e clientes anteriores. O ensaio local foi concluído na Etapa 123.5.4. A comprovação da barreira com os destinos e identidades efetivos de produção ainda depende do operador. O AUD-03 permanece aberto até a publicação coordenada e a validação em produção.

## Concorrência otimista no painel

Ao abrir uma edição, confirmação de exclusão ou envio de imagem, o painel faz um GET autenticado com `Cache-Control` de resposta `no-store` e lê o JSON e a ETag da mesma resposta.

| Consulta administrativa | Campos do JSON |
| --- | --- |
| `GET /api/bebidas/{id}/edicao` | `id`, `name`, `price`, `quantity`, `categoryId`, `description`, `imageUrl` |
| `GET /api/categorias/{id}/edicao` | `id`, `name` |

A ETag forte é opaca e fica em memória junto à representação e ao rascunho. O painel envia o valor integral, com aspas, em `If-Match` nos PUTs e DELETEs de bebidas e categorias e em `POST /api/bebidas/{id}/imagem`. O upload usa o campo multipart `file` e o navegador gera o boundary. A API precisa autorizar `If-Match` nas requisições CORS e expor `ETag` nas respostas. Se a ETag estiver ausente ou inválida, o painel bloqueia a escrita e oferece uma nova consulta.

### Recuperação de conflitos

- Com `412`, a versão original, o rascunho e o arquivo selecionado ficam disponíveis para revisão. O administrador solicita a versão atual e pode descartar o rascunho ou reaplicar os campos editados. Campos sem edição local mantêm os valores atuais. Uma alteração diferente feita dos dois lados exige escolha explícita. A nova ETag só passa a proteger o formulário depois dessa revisão, e o envio exige outra ação.
- Em exclusão, a versão atualizada precisa ser revisada e confirmada novamente. O `409` de categoria com bebidas vinculadas continua sendo exibido. O `404` informa indisponibilidade do registro e preserva o rascunho aberto.
- O `428` e o ProblemDetails `urn:codigo-dos-bares:problem:invalid-if-match` pedem uma nova consulta. Erros de validação de campos continuam separados. A sessão expira em `401` e o `403` mantém a sessão. Em falha de rede ou timeout durante uma escrita, o resultado é tratado como desconhecido e a recuperação exige consulta e revisão.

### Criação, edição e imagem

Após um cadastro confirmado, o painel usa o ID da resposta para consultar a versão administrativa. Após um PUT confirmado, consulta o mesmo ID e verifica os campos gravados e a imagem que existia antes da atualização. O envio automático da imagem só segue quando o estado consultado corresponde ao esperado e possui ETag válida.

Quando o cadastro ou PUT foi confirmado e a consulta ou o upload falhou, o painel informa o sucesso parcial e mantém o ID e o arquivo em memória. Se houver divergência ou conflito, o administrador revê os dados atuais antes de fazer um novo envio. A retomada opera apenas sobre a imagem do registro confirmado. Recarregar a página, encerrar a sessão ou descartar o formulário encerra esse rascunho em memória.

### Publicação coordenada

1. Publicar o backend atualizado com a migration aditiva e manter `Concurrency__RequireIfMatch=false`.
2. Validar em ambiente controlado os GETs administrativos, a exposição de `ETag` por CORS e as cinco escritas condicionais. Publicar o frontend após o backend.
3. Verificar os clientes administrativos ativos e o fluxo completo de cadastro, edição, exclusão e imagem antes de habilitar `Concurrency__RequireIfMatch=true` na etapa coordenada. O AUD-02 permanece aberto até a publicação e a ativação obrigatória.

### Testes locais

Execute `npm test` com Google Chrome instalado. Use `CDB_TEST_BROWSER=msedge` para Microsoft Edge ou `CDB_TEST_BROWSER_PATH` para informar o executável de um Chromium local. Os testes usam Playwright Core com API simulada em loopback, CORS real e um arquivo de imagem de teste. O checkout valida o link gerado sem abri-lo. As suítes do backend devem usar o fixture SQL Server Developer descartável documentado naquele repositório.

A Etapa 123.5.4 aprovou **52 testes de frontend** e **164 testes de backend** com a configuração completa, totalizando **216 testes permanentes**. O CI atual do backend não provisiona o fixture `CDB_ADMIN_TEST_SQL` necessário para 52 casos. A aprovação do CI não substitui a execução completa das suítes. A automação completa fica para a Etapa 126.

## Referência do template Vite

This template provides a minimal setup to get React working in Vite with HMR and some ESLint rules.

Currently, two official plugins are available:

- [@vitejs/plugin-react](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react) uses [Oxc](https://oxc.rs)
- [@vitejs/plugin-react-swc](https://github.com/vitejs/vite-plugin-react/blob/main/packages/plugin-react-swc) uses [SWC](https://swc.rs/)

## React Compiler

The React Compiler is not enabled on this template because of its impact on dev & build performances. To add it, see [this documentation](https://react.dev/learn/react-compiler/installation).

## Expanding the ESLint configuration

If you are developing a production application, we recommend updating the configuration to enable type-aware lint rules:

```js
export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...

      // Remove tseslint.configs.recommended and replace with this
      tseslint.configs.recommendedTypeChecked,
      // Alternatively, use this for stricter rules
      tseslint.configs.strictTypeChecked,
      // Optionally, add this for stylistic rules
      tseslint.configs.stylisticTypeChecked,

      // Other configs...
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])

```

You can also install [eslint-plugin-react-x](https://npmx.dev/package/eslint-plugin-react-x) and [eslint-plugin-react-dom](https://npmx.dev/package/eslint-plugin-react-dom) for React-specific lint rules:

```js
// eslint.config.js
import reactX from 'eslint-plugin-react-x'
import reactDom from 'eslint-plugin-react-dom'

export default defineConfig([
  globalIgnores(['dist']),
  {
    files: ['**/*.{ts,tsx}'],
    extends: [
      // Other configs...
      // Enable lint rules for React
      reactX.configs['recommended-typescript'],
      // Enable lint rules for React DOM
      reactDom.configs.recommended,
    ],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.node.json', './tsconfig.app.json'],
        tsconfigRootDir: import.meta.dirname,
      },
      // other options...
    },
  },
])

```
