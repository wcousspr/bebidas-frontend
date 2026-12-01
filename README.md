# React + TypeScript + Vite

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
