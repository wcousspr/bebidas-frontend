import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { startApi } from "./admin-api.mjs";

const apple = {
  name: "lata.png", mimeType: "image/png",
  buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBBcAAAAASUVORK5CYII=", "base64"),
};
const drinkPath = "/api/bebidas/1";
const categoryPath = "/api/categorias/10";
let api, frontend, browser, context, page, origin;

before(async () => {
  api = await startApi();
  process.env.VITE_API_URL = api.origin;
  frontend = await createServer({
    cacheDir: "node_modules/.vite-tests/admin-concurrency",
    server: { host: "127.0.0.1", port: 0 },
  });
  await frontend.listen();
  origin = frontend.resolvedUrls.local[0].replace(/\/$/, "");
  browser = await chromium.launch(process.env.CDB_TEST_BROWSER_PATH
    ? { executablePath: process.env.CDB_TEST_BROWSER_PATH }
    : { channel: process.env.CDB_TEST_BROWSER || "chrome" });
});
after(async () => {
  await browser?.close();
  await frontend?.close();
  await api?.close();
});
beforeEach(async () => {
  api.reset();
  context = await browser.newContext();
  await context.route("**/*", (route) => {
    const requestOrigin = new URL(route.request().url()).origin;
    return requestOrigin === origin || requestOrigin === api.origin ? route.continue() : route.abort();
  });
  await context.addInitScript(() => {
    sessionStorage.setItem("codigo-dos-bares-admin-token", "fixture-token");
  });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
});
afterEach(async () => context?.close());

function button(name, scope = page) {
  return scope.getByRole("button", { name, exact: true });
}
function text(value) {
  return page.getByText(value, { exact: typeof value === "string" });
}
function panel(name) {
  return page.getByRole("region", { name, exact: true });
}
function writes() {
  return api.requests.filter(({ method }) => method !== "GET");
}
function assertWrite(method, path, tag) {
  const found = writes().filter((request) => request.method === method && request.path === path).at(-1);
  assert.ok(found, method + " " + path);
  assert.equal(found.headers["if-match"], tag);
  assert.equal(found.headers.authorization, "Bearer fixture-token");
  return found;
}
async function openBeverages() {
  await page.goto(origin + "/admin/bebidas");
  await page.getByRole("heading", { name: "Cola", exact: true }).waitFor();
}
async function editDrink(index = 0) {
  await button("Editar").nth(index).click();
  await page.locator("#editar-nome").waitFor();
}
async function openCategories() {
  await page.goto(origin + "/admin/categorias");
  await button("Editar").first().waitFor();
}
async function startCreation() {
  await button("+ Nova bebida").click();
  await page.locator("#cadastro-nome").fill("Água");
  await page.locator("#cadastro-preco").fill("4.50");
  await page.locator("#cadastro-quantidade").fill("6");
  await page.locator("#cadastro-categoria").selectOption("20");
  await page.locator("#imagem-cadastro").setInputFiles(apple);
}
async function consultConflict() {
  await button("Consultar versão atual").click();
  await page.getByRole("heading", { name: "Revisar versão atual" }).waitFor();
}
function holdRequest(method, path) {
  const started = Promise.withResolvers();
  const released = Promise.withResolvers();
  api.once(method, path, ({ proceed }) => {
    started.resolve();
    void released.promise.then(proceed);
  });
  return { started: started.promise, release: released.resolve };
}

test("carrega detalhe autenticado, preserva ETag completa e ignora nomes duplicados de categoria", async () => {
  await openBeverages();
  const updated = api.product(1, { name: "Nome do detalhe", quantity: 7 });
  await editDrink();
  assert.equal(await page.locator("#editar-nome").inputValue(), "Nome do detalhe");
  assert.equal(await page.locator("#editar-quantidade").inputValue(), "7");
  assert.equal(await page.locator("#editar-categoria").inputValue(), "20");
  const read = api.requests.find(({ path }) => path === drinkPath + "/edicao");
  assert.equal(read.headers.authorization, "Bearer fixture-token");
  assert.equal(await page.evaluate(() => JSON.stringify(localStorage) + JSON.stringify(sessionStorage)),
    '{}{"codigo-dos-bares-admin-token":"fixture-token"}');
  await page.locator("#editar-nome").fill("Nome do rascunho");
  await button("Salvar alterações").click();
  await text("Bebida atualizada com sucesso!").waitFor();
  assert.equal(JSON.parse(assertWrite("PUT", drinkPath, updated.etag).body).categoryId, 20);
});

test("bloqueia ausência de ETag mesmo com JSON válido e permite nova consulta", async () => {
  api.allowUnconditionalWrites();
  await openBeverages();
  const { etag: _etag, ...data } = api.products.get(1);
  api.once("GET", drinkPath + "/edicao", ({ respond }) => respond(200, data));
  await button("Editar").first().click();
  await text(/A API não forneceu a ETag/).waitFor();
  assert.equal(await button("Salvar alterações").count(), 0);
  assert.equal(writes().length, 0);
  await button("Tentar novamente").click();
  await page.locator("#editar-nome").waitFor();
});

test("revisa imagem substituída por terceiro em viewport mobile", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openBeverages();
  await editDrink();
  await panel("Editar bebida").locator('input[type="file"]').setInputFiles(apple);
  api.product(1, { imageUrl: api.origin + "/image.png" });
  await button("Salvar alterações e enviar imagem").click();
  await text(/Outro processo alterou/).waitFor();
  await consultConflict();
  const apply = button("Aplicar revisão ao formulário");
  assert.equal(await apply.isDisabled(), true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await page.getByLabel("Valor para imagem no catálogo", { exact: true }).selectOption("current");
  await apply.press("Enter");
  assert.equal(await text("lata.png").count(), 0);
  assert.equal(await page.locator("#editar-nome").evaluate((input) => input === document.activeElement), true);
  assert.equal(writes().length, 1);
});

test("faz comparação em três estados, exige escolher colisões e reabre a revisão em novo 412", async () => {
  await openBeverages();
  const original = api.products.get(1);
  await editDrink();
  await page.locator("#editar-nome").fill("Minha cola");
  await page.locator("#editar-descricao").fill("Rascunho local");
  await panel("Editar bebida").locator('input[type="file"]').setInputFiles(apple);
  const current = api.product(1, { name: "Cola de terceiro", price: 18 });
  await button("Salvar alterações e enviar imagem").click();
  await text(/Outro processo alterou/).waitFor();
  assert.equal(await page.locator("#editar-nome").inputValue(), "Minha cola");
  await text("lata.png").waitFor();
  await consultConflict();
  for (const name of ["Original", "Rascunho", "Atual"]) await page.getByRole("term").filter({ hasText: name }).first().waitFor();
  await text("Cola de terceiro").waitFor();
  const apply = button("Aplicar revisão ao formulário");
  assert.equal(await apply.isDisabled(), true);
  await page.getByLabel("Valor para nome", { exact: true }).selectOption("draft");
  await apply.click();
  assert.equal(await page.locator("#editar-preco").inputValue(), "18");
  assert.equal(await page.locator("#editar-descricao").inputValue(), "Rascunho local");
  assert.equal(writes().length, 1);
  assertWrite("PUT", drinkPath, original.etag);
  api.product(1, { quantity: 2 });
  await button("Salvar alterações e enviar imagem").click();
  await text(/Outro processo alterou/).waitFor();
  assertWrite("PUT", drinkPath, current.etag);
  await consultConflict();
  await button("Descartar rascunho e recarregar").click();
  assert.equal(await page.locator("#editar-nome").inputValue(), "Cola de terceiro");
  assert.equal(await page.locator("#editar-quantidade").inputValue(), "2");
  assert.equal(await text("lata.png").count(), 0);
  assert.equal(writes().length, 2);
});

test("exige nova revisão e nova confirmação após exclusão concorrente", async () => {
  await openBeverages();
  const initial = api.products.get(1);
  await button("Excluir Cola").click();
  await text(/5 em estoque/).waitFor();
  const updated = api.product(1, { quantity: 6 });
  await button("Confirmar exclusão").click();
  await text(/Outro processo alterou/).waitFor();
  assertWrite("DELETE", drinkPath, initial.etag);
  await consultConflict();
  await button("Revisar nova confirmação").click();
  assert.equal(writes().length, 1);
  await text(/6 em estoque/).waitFor();
  await button("Confirmar exclusão").click();
  await text("Bebida excluída com sucesso!").waitFor();
  assertWrite("DELETE", drinkPath, updated.etag);
});

test("preserva rascunho quando o registro foi removido", async () => {
  await openBeverages();
  await editDrink();
  await page.locator("#editar-nome").fill("Ainda no formulário");
  api.products.delete(1);
  await button("Salvar alterações").click();
  await text("O registro não está mais disponível.").waitFor();
  assert.equal(await page.locator("#editar-nome").inputValue(), "Ainda no formulário");
  await button("Consultar versão atual").click();
  await panel("Editar bebida").getByRole("alert").waitFor();
  assert.equal(await button("Salvar alterações").count(), 0);
  assert.equal(writes().length, 1);
});

test("envia If-Match no PUT e DELETE de categoria e mantém o 409 de bebidas vinculadas", async () => {
  await openCategories();
  const initial = api.categories.get(10);
  await button("Editar").first().click();
  await page.locator("#ac-nome-edicao").fill("Retornáveis");
  await button("Salvar alterações").click();
  await text("Categoria atualizada com sucesso!").waitFor();
  assertWrite("PUT", categoryPath, initial.etag);
  await button("Excluir Retornáveis").click();
  await button("Confirmar exclusão").click();
  await text(/Não é possível excluir uma categoria que possui bebidas vinculadas/).waitFor();
  assertWrite("DELETE", categoryPath, api.categories.get(10).etag);
});

test("diferencia 428, ProblemDetails de precondição e validação de campos", async () => {
  await openCategories();
  await button("Editar").first().click();
  await page.locator("#ac-nome-edicao").fill("Rascunho");
  api.once("PUT", categoryPath, ({ respond }) => respond(400, { errors: { Name: ["O nome é obrigatório."] } }));
  await button("Salvar alterações").click();
  await text("O nome é obrigatório.").waitFor();
  api.once("PUT", categoryPath, ({ respond }) => respond(400, { type: "urn:codigo-dos-bares:problem:invalid-if-match" }));
  await button("Salvar alterações").click();
  await text(/A versão enviada é inválida/).waitFor();
  await consultConflict();
  await button("Aplicar revisão ao formulário").click();
  api.once("PUT", categoryPath, ({ respond }) => respond(428));
  await button("Salvar alterações").click();
  await text(/A versão necessária não foi enviada/).waitFor();
  assert.equal(await page.locator("#ac-nome-edicao").inputValue(), "Rascunho");
  assert.equal(writes().length, 3);
});

test("cria e envia multipart usando a ETag consultada para o ID retornado", async () => {
  await openBeverages();
  await startCreation();
  await button("Cadastrar bebida").click();
  await text("Bebida e imagem cadastradas com sucesso!").waitFor();
  assert.deepEqual(writes().map(({ path }) => path), ["/api/bebidas", "/api/bebidas/3/imagem"]);
  const upload = assertWrite("POST", "/api/bebidas/3/imagem", '"fixture.5"');
  assert.match(upload.headers["content-type"], /^multipart\/form-data; boundary=/);
  assert.match(upload.body, /filename="lata.png"/);
});

test("retoma após criação confirmada sem nova ETag, sem duplicar nem perder o arquivo", async () => {
  await openBeverages();
  await startCreation();
  api.once("GET", "/api/bebidas/3/edicao", ({ respond }) => {
    const { etag: _etag, ...data } = api.products.get(3);
    respond(200, data);
  });
  await button("Cadastrar bebida").click();
  await panel("Enviar imagem").getByRole("alert").waitFor();
  await text("Bebida cadastrada com sucesso. O envio da imagem ainda não foi confirmado.").waitFor();
  await text("lata.png").waitFor();
  assert.equal(writes().length, 1);
  await consultConflict();
  await button("Usar versão atual para o envio").click();
  assert.equal(writes().length, 1);
  await button("Enviar imagem", panel("Enviar imagem")).click();
  await text("Imagem enviada com sucesso!").waitFor();
  assertWrite("POST", "/api/bebidas/3/imagem", '"fixture.5"');
});

test("usa ETag pós-PUT e preserva sucesso parcial se o upload falhar", async () => {
  await openBeverages();
  await editDrink();
  await page.locator("#editar-nome").fill("Cola editada");
  await panel("Editar bebida").locator('input[type="file"]').setInputFiles(apple);
  api.once("POST", drinkPath + "/imagem", ({ respond }) => respond(413));
  await button("Salvar alterações e enviar imagem").click();
  await text(/O arquivo excede o limite de envio/).waitFor();
  await text("Dados da bebida atualizados com sucesso. O envio da imagem ainda não foi confirmado.").waitFor();
  await text("lata.png").waitFor();
  assertWrite("PUT", drinkPath, '"fixture.3"');
  assertWrite("POST", drinkPath + "/imagem", '"fixture.5"');
  assert.equal(api.products.get(1).name, "Cola editada");
});

test("consulta o upload de resultado desconhecido sem recriar ou reenviar a imagem", async () => {
  await openBeverages();
  await startCreation();
  api.once("POST", "/api/bebidas/3/imagem", ({ respond }) => {
    api.product(3, { imageUrl: api.origin + "/image.png" });
    respond(503);
  });
  await button("Cadastrar bebida").click();
  await text(/O resultado da operação é desconhecido/).waitFor();
  await text("Bebida cadastrada com sucesso. O envio da imagem ainda não foi confirmado.").waitFor();
  await text("lata.png").waitFor();
  await button("Consultar dados atualizados").click();
  await consultConflict();
  await text(api.origin + "/image.png").waitFor();
  assert.equal(writes().length, 2);
  await button("Fechar e descartar imagem selecionada").click();
  assert.equal(writes().length, 2);
});

test("interrompe o upload de edição se a consulta pós-PUT encontrar outra alteração", async () => {
  await openBeverages();
  await editDrink();
  await page.locator("#editar-nome").fill("Cola editada");
  await panel("Editar bebida").locator('input[type="file"]').setInputFiles(apple);
  api.once("GET", drinkPath + "/edicao", ({ proceed }) => {
    api.product(1, { quantity: 9 });
    proceed();
  });
  await button("Salvar alterações e enviar imagem").click();
  await text(/A bebida mudou após a gravação/).waitFor();
  assert.equal(writes().length, 1);
  await button("Usar versão atual para o envio").click();
  assert.equal(writes().length, 1);
  await button("Enviar imagem", panel("Enviar imagem")).click();
  await text("Imagem enviada com sucesso!").waitFor();
  assertWrite("POST", drinkPath + "/imagem", '"fixture.6"');
});

test("protege upload avulso contra 412, preserva o arquivo e não reenvia sozinho", async () => {
  await openBeverages();
  await button("Adicionar imagem").first().click();
  const upload = panel("Enviar imagem");
  await upload.locator('input[type="file"]').setInputFiles(apple);
  const updated = api.product(1, { quantity: 11 });
  await button("Enviar imagem", upload).click();
  await text(/Outro processo alterou/).waitFor();
  assertWrite("POST", drinkPath + "/imagem", '"fixture.3"');
  await text("lata.png").waitFor();
  await consultConflict();
  await button("Usar versão atual para o envio").click();
  assert.equal(writes().length, 1);
  await button("Enviar imagem", upload).click();
  await text("Imagem enviada com sucesso!").waitFor();
  assertWrite("POST", drinkPath + "/imagem", updated.etag);
});

test("ignora leituras atrasadas após troca de registro ou fechamento pelo teclado", async () => {
  await openBeverages();
  const first = holdRequest("GET", drinkPath + "/edicao");
  await button("Editar").first().click();
  await first.started;
  await text("Carregando dados de edição…").waitFor();
  await editDrink(1);
  first.release();
  const last = holdRequest("GET", drinkPath + "/edicao");
  await button("Editar").first().click();
  await last.started;
  await page.getByRole("heading", { name: "Editar bebida" }).press("Escape");
  last.release();
  assert.equal(await page.locator("#editar-nome").count(), 0);
  await editDrink(1);
  assert.equal(await page.locator("#editar-nome").inputValue(), "Guaraná");
});

test("bloqueia cliques duplicados e preserva revisão após falha de rede e timeout", async () => {
  await openBeverages();
  await editDrink();
  await page.locator("#editar-nome").fill("Rascunho preservado");
  const pending = Promise.withResolvers();
  const drop = Promise.withResolvers();
  let attempts = 0;
  await page.route(api.origin + drinkPath, async (route) => {
    if (route.request().method() !== "PUT") return route.fallback();
    attempts++;
    pending.resolve();
    await drop.promise;
    await route.abort();
  });
  await button("Salvar alterações").evaluate((node) => { node.click(); node.click(); });
  await pending.promise;
  assert.equal(attempts, 1);
  drop.resolve();
  await text(/Falha de conexão.*resultado da operação é desconhecido/i).waitFor();
  await page.unroute(api.origin + drinkPath);
  await button("Consultar dados atualizados").click();
  await consultConflict();
  await button("Aplicar revisão ao formulário").click();
  assert.equal(await page.locator("#editar-nome").inputValue(), "Rascunho preservado");
  assert.equal(attempts, 1);
  assert.equal(writes().length, 0);

  await page.evaluate(() => {
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => timeout(ms === 15000 ? 200 : ms);
  });
  api.once("PUT", drinkPath, () => {});
  await button("Salvar alterações").click();
  await text(/demorou mais que o esperado.*resultado da operação é desconhecido/i).waitFor();
  assert.equal(writes().length, 1);
  assert.equal(await page.locator("#editar-nome").inputValue(), "Rascunho preservado");
});

test("mantém sessão em 403 e redireciona para login ao expirar em 401", async () => {
  await openBeverages();
  api.once("GET", drinkPath + "/edicao", ({ respond }) => respond(403));
  await button("Editar").first().click();
  await text(/Você não possui permissão/).waitFor();
  assert.match(page.url(), /\/admin\/bebidas$/);
  api.once("GET", drinkPath + "/edicao", ({ respond }) => respond(401));
  await button("Tentar novamente").click();
  await page.waitForURL("**/admin/login");
  await text(/Sua sessão expirou/).waitFor();
  assert.equal(await page.evaluate(() => sessionStorage.getItem("codigo-dos-bares-admin-token")), null);
});

test("mantém catálogo público e checkout e invalida o catálogo após escrita administrativa", async () => {
  await page.goto(origin);
  await button("Adicionar Cola ao carrinho").click();
  await page.getByRole("dialog", { name: "Meu carrinho" }).waitFor();
  await page.getByLabel("Seu nome").fill("Cliente Teste");
  await page.getByRole("radio", { name: "Retirada" }).check();
  // Exercise the fallback link with pop-ups blocked, without contacting WhatsApp.
  await page.evaluate(() => { window.open = () => null; });
  await button("Finalizar pelo WhatsApp").click();
  const link = page.getByRole("link", { name: "Continuar pelo WhatsApp" });
  await link.waitFor();
  assert.match(await link.getAttribute("href"), /Cliente(?:%20|\+)Teste/);
  assert.ok(api.requests.filter(({ path }) => path.startsWith("/api/")).every(({ headers }) => !headers.authorization));
  await button("Fechar carrinho").click();
  await page.evaluate(() => {
    window.history.pushState(null, "", "/admin/bebidas");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await editDrink();
  await page.locator("#editar-nome").fill("Cola atualizada");
  await button("Salvar alterações").click();
  await text("Bebida atualizada com sucesso!").waitFor();
  await page.evaluate(() => {
    window.history.pushState(null, "", "/");
    window.dispatchEvent(new PopStateEvent("popstate"));
  });
  await button("Adicionar Cola atualizada ao carrinho").waitFor();
});
