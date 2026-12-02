import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { startApi } from "./admin-api.mjs";

const drinks = "/api/bebidas";
const categories = "/api/categorias";
const tokenKey = "codigo-dos-bares-admin-token";
const storageKey = (kind) => "cdb-creation-v1:" + JSON.stringify(["admin-one", kind]);
const problem = (type) => ({ type: "urn:codigo-dos-bares:problem:idempotency-" + type });
const image = { name: "fixture.png", mimeType: "image/png", buffer: Buffer.from([1, 2, 3]) };
let api, frontend, browser, context, page, origin;

before(async () => {
  api = await startApi();
  process.env.VITE_API_URL = api.origin;
  frontend = await createServer({
    cacheDir: "node_modules/.vite-tests/admin-idempotency",
    server: { host: "127.0.0.1", port: 0 },
  });
  await frontend.listen();
  origin = new URL(frontend.resolvedUrls.local[0]).origin;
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
  page = await context.newPage();
  page.setDefaultTimeout(5000);
  await page.goto(origin);
  await page.evaluate((key) => sessionStorage.setItem(key, "fixture-token"), tokenKey);
});

afterEach(async () => context?.close());

const button = (name) => page.getByRole("button", { name, exact: true });
const text = (value) => page.getByText(value, { exact: typeof value === "string" });
const posts = (path) => api.requests.filter((req) => req.method === "POST" && req.path === path);
const recoveries = (path) => posts(path + "/recuperacao");
function assertRecovery(path, count = 1) {
  assert.equal(posts(path).length, 1);
  assert.equal(recoveries(path).length, count);
  assert.ok(recoveries(path).every((req) => keyOf(req) === keyOf(posts(path)[0]) &&
    req.body === posts(path)[0].body && req.headers.authorization === "Bearer fixture-token"));
}
const recover = () => button("Recuperar cadastro original").click();
const keyOf = (req) => req.headers["idempotency-key"];
const read = (kind) => page.evaluate((key) => JSON.parse(sessionStorage.getItem(key)), storageKey(kind));
const waitUnknown = () => page.getByRole("heading", { name: "Cadastro com resultado desconhecido" }).waitFor();

async function beginCategory(name = "Categoria original") {
  await page.goto(origin + "/admin/categorias");
  await button("+ Nova categoria").click();
  await page.locator("#ac-nome").fill(name);
}

async function beginDrink() {
  await page.goto(origin + "/admin/bebidas");
  await button("+ Nova bebida").click();
  await page.locator("#cadastro-nome").fill("Bebida original");
  await page.locator("#cadastro-preco").fill("6.50");
  await page.locator("#cadastro-quantidade").fill("12");
  await page.locator("#cadastro-categoria").selectOption("20");
  await page.locator("#imagem-cadastro").setInputFiles(image);
}

test("envia UUID v4 diferente para cada intenção nos modos compatível e obrigatório", async () => {
  await beginCategory();
  await button("Cadastrar categoria").click();
  await text("Categoria cadastrada com sucesso!").waitFor();
  api.requireIdempotencyKey();
  await button("+ Nova categoria").click();
  await page.locator("#ac-nome").fill("Segunda intenção");
  await button("Cadastrar categoria").click();
  await text("Segunda intenção").waitFor();
  const keys = posts(categories).map(keyOf);
  assert.equal(keys.length, 2);
  for (const key of keys) assert.match(key, /^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i);
  assert.notEqual(keys[0], keys[1]);
  assert.equal(await read("categoria"), null);
});

test("persiste antes do envio e recupera o mesmo conteúdo após timeout, sem clique duplicado", async () => {
  await beginCategory();
  await page.evaluate(() => {
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => timeout(ms === 15000 ? 700 : ms);
  });
  const sent = Promise.withResolvers();
  api.once("POST", categories, ({ commitWithoutResponse }) => { commitWithoutResponse(); sent.resolve(); });
  await button("Cadastrar categoria").evaluate((node) => { node.click(); node.click(); });
  await sent.promise;
  const pending = await read("categoria");
  assert.equal(pending.phase, "unknown");
  assert.equal(pending.attempt.key, keyOf(posts(categories)[0]));
  assert.deepEqual(pending.attempt.payload, { name: "Categoria original" });
  assert.equal(posts(categories).length, 1);
  await waitUnknown();
  assert.equal(await button("Cadastrar categoria").isDisabled(), true);
  assert.equal(await page.locator("#ac-nome").isDisabled(), true);
  // A mudança artificial no DOM também é incapaz de substituir o snapshot.
  await page.locator("#ac-nome").evaluate((node) => { node.value = "Outro conteúdo"; });
  await recover();
  await text("Categoria cadastrada com sucesso!").waitFor();
  assertRecovery(categories);
});

test("restaura durante recarregamento, recupera o ID original e solicita o arquivo novamente", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  api.requireIdempotencyKey();
  await beginDrink();
  const committed = Promise.withResolvers();
  api.once("POST", drinks, ({ commitWithoutResponse }) => {
    commitWithoutResponse();
    committed.resolve();
  });
  await button("Cadastrar bebida").click();
  await committed.promise;
  const first = await read("bebida");
  assert.equal(first.attempt.imagePending, true);
  assert.ok(!JSON.stringify(first).includes(image.name));
  await page.reload();
  await waitUnknown();
  await text(/arquivo de imagem precisa ser selecionado novamente/).waitFor();
  assert.equal(posts(drinks).length, 1);
  await recover();
  await text("Cadastro confirmado com imagem pendente").waitFor();
  assert.equal((await read("bebida")).id, 3);
  assertRecovery(drinks);
  assert.equal(api.products.size, 3);
  await button("Retomar envio da imagem").click();
  await page.getByLabel("Selecionar imagem").setInputFiles(image);
  const tag = api.products.get(3).etag;
  await button("Enviar imagem").click();
  await text("Imagem enviada com sucesso!").waitFor();
  assert.equal(posts(drinks + "/3/imagem")[0].headers["if-match"], tag);
  assert.equal(posts(drinks + "/3/imagem")[0].headers["idempotency-key"], undefined);
  assert.equal(await read("bebida"), null);
});

test("replay com imagem em memória exige revisão quando a representação atual mudou", async () => {
  await beginDrink();
  api.once("POST", drinks, ({ commitWithoutResponse, respond }) => {
    commitWithoutResponse();
    respond(201, { id: null });
  });
  await button("Cadastrar bebida").click();
  await waitUnknown();
  const changed = api.product(3, { price: 8 });
  await recover();
  await text(/A bebida mudou após a gravação/).waitFor();
  assert.equal(posts(drinks + "/3/imagem").length, 0);
  await text(image.name).waitFor();
  await button("Usar versão atual para o envio").click();
  await button("Enviar imagem").click();
  await text("Imagem enviada com sucesso!").waitFor();
  assert.equal(posts(drinks + "/3/imagem")[0].headers["if-match"], changed.etag);
  assertRecovery(drinks);
});

test("persiste ID após sucesso parcial e recarrega sem reenviar a criação", async () => {
  await beginDrink();
  api.once("POST", drinks + "/3/imagem", ({ respond }) => respond(413));
  await button("Cadastrar bebida").click();
  await text(/O arquivo excede o limite de envio/).waitFor();
  assert.equal((await read("bebida")).phase, "confirmed");
  await page.reload();
  await text("Cadastro confirmado com imagem pendente").waitFor();
  assert.equal(posts(drinks).length, 1);
  assert.equal(posts(drinks + "/3/imagem").length, 1);
});

test("expiração da sessão preserva tentativa e só a mesma identidade autenticada pode recuperá-la", async () => {
  await beginCategory();
  api.once("POST", categories, ({ commitWithoutResponse, respond }) => {
    commitWithoutResponse();
    respond(503, problem("outcome-unknown"));
  });
  await button("Cadastrar categoria").click();
  await waitUnknown();
  api.once("POST", categories + "/recuperacao", ({ respond }) => respond(401));
  await recover();
  await page.waitForURL("**/admin/login");
  assert.equal(await text(/Cadastro original:/).count(), 0);
  assert.ok(await read("categoria"));
  await page.evaluate((key) => sessionStorage.setItem(key, "other-token"), tokenKey);
  await page.goto(origin + "/admin/categorias");
  await button("+ Nova categoria").waitFor({ state: "visible" });
  assert.equal(await text(/Cadastro original:/).count(), 0);
  assertRecovery(categories);
  await page.evaluate((key) => sessionStorage.setItem(key, "fixture-token"), tokenKey);
  await page.reload();
  await waitUnknown();
  await recover();
  await text("Categoria cadastrada com sucesso!").waitFor();
  assertRecovery(categories, 2);
});

test("gravação indisponível informa que a recuperação só vale na página e permite replay em memória", async () => {
  await page.addInitScript(() => {
    const set = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("cdb-creation-v1:")) throw new DOMException("Blocked", "QuotaExceededError");
      return set.call(this, key, value);
    };
  });
  await beginCategory();
  api.once("POST", categories, ({ commitWithoutResponse, respond }) => {
    commitWithoutResponse();
    respond(503, problem("outcome-unknown"));
  });
  await button("Cadastrar categoria").click();
  await text(/recuperação só está disponível enquanto esta página permanecer aberta/).waitFor();
  await waitUnknown();
  assert.equal(await read("categoria"), null);
  await recover();
  await text("Categoria cadastrada com sucesso!").waitFor();
  assertRecovery(categories);
});

test("storage inválido bloqueia escrita até conferência e abandono explícito", async () => {
  await page.evaluate((key) => sessionStorage.setItem(key, '{"phase":"unknown","attempt":{"adminId":"outro"}}'), storageKey("categoria"));
  await page.goto(origin + "/admin/categorias");
  await text("Tentativa salva inválida").waitFor();
  assert.equal(await button("Recuperar cadastro original").count(), 0);
  assert.equal(await button("+ Nova categoria").isDisabled(), true);
  await button("Atualizar catálogo para conferência").click();
  await button("Abandonar tentativa").waitFor();
  assert.equal(await button("Abandonar tentativa").isDisabled(), true);
  await page.getByRole("checkbox", { name: /entendo que um novo cadastro pode gerar duplicação/ }).check();
  await button("Abandonar tentativa").click();
  assert.equal(await read("categoria"), null);
  assert.equal(posts(categories).length, 0);
});

for (const [status, code, message] of [
  [400, "key-required", /API recusou a identificação/],
  [400, "key-invalid", /API recusou a identificação/],
  [413, "response-too-large", /resultado excede o limite/],
]) {
  test("distingue rejeição confirmada " + code + " e conserva o rascunho", async () => {
    await beginCategory();
    api.once("POST", categories, ({ respond }) => respond(status, problem(code)));
    await button("Cadastrar categoria").click();
    await text(message).waitFor();
    assert.equal(await page.locator("#ac-nome").inputValue(), "Categoria original");
    assert.equal(await read("categoria"), null);
    assert.equal(posts(categories).length, 1);
  });
}

test("409 em andamento aceita recuperação manual e 400 posterior preserva a mesma tentativa", async () => {
  await beginCategory();
  api.once("POST", categories, ({ respond }) => respond(409, problem("in-progress")));
  await button("Cadastrar categoria").click();
  await text(/cadastro ainda está em processamento/).waitFor();
  api.once("POST", categories + "/recuperacao", ({ respond }) => respond(400, problem("key-invalid")));
  await recover();
  await text(/API recusou a identificação/).waitFor();
  assert.equal((await read("categoria")).phase, "unknown");
  assertRecovery(categories);
});

for (const [code, heading] of [["key-reused", "Conflito de chave"], ["key-expired", "Cadastro com resultado desconhecido"]]) {
  test("bloqueia novas escritas após 409 " + code, async () => {
    await beginCategory();
    api.once("POST", categories, ({ respond }) => respond(409, problem(code)));
    await button("Cadastrar categoria").click();
    await text(heading).waitFor();
    assert.equal(await button("Recuperar cadastro original").count(), code === "key-expired" ? 1 : 0);
    assert.equal(await button("Cadastrar categoria").isDisabled(), true);
    assert.equal((await read("categoria")).attempt.key, keyOf(posts(categories)[0]));
    assert.equal(posts(categories).length, 1);
  });
}

test("consulta tentativa com mais de 47 horas no formato anterior", async () => {
  await beginCategory();
  api.once("POST", categories, ({ commitWithoutResponse, respond }) => {
    commitWithoutResponse();
    respond(503, problem("outcome-unknown"));
  });
  await button("Cadastrar categoria").click();
  await waitUnknown();
  await page.evaluate((key) => {
    const pending = JSON.parse(sessionStorage.getItem(key));
    pending.phase = "expired";
    pending.attempt.startedAt -= 47.5 * 60 * 60 * 1000;
    sessionStorage.setItem(key, JSON.stringify(pending));
  }, storageKey("categoria"));
  await page.reload();
  await waitUnknown();
  await recover();
  await text("Categoria cadastrada com sucesso!").waitFor();
  assertRecovery(categories);
});

test("mantém as mensagens de validação de campos em uma rejeição confirmada", async () => {
  await beginCategory();
  api.once("POST", categories, ({ respond }) => respond(400, { errors: { Name: ["O nome é obrigatório."] } }));
  await button("Cadastrar categoria").click();
  await text("O nome é obrigatório.").waitFor();
  assert.equal(await read("categoria"), null);
  assert.equal(await page.locator("#ac-nome").inputValue(), "Categoria original");
});

test("erro de servidor com commit e 403 posterior preservam a tentativa até o replay", async () => {
  await beginCategory();
  api.once("POST", categories, ({ commitWithoutResponse, respond }) => {
    commitWithoutResponse();
    respond(500);
  });
  await button("Cadastrar categoria").click();
  await waitUnknown();
  api.once("POST", categories + "/recuperacao", ({ respond }) => respond(403));
  await recover();
  await text(/Você não possui permissão/).waitFor();
  assert.equal((await read("categoria")).attempt.key, keyOf(posts(categories)[0]));
  await recover();
  await text("Categoria cadastrada com sucesso!").waitFor();
  assert.equal(api.categories.size, 3);
  assertRecovery(categories, 2);
});

for (const status of [404, 405]) {
  test("preserva tentativa se a rota de recuperação responder " + status, async () => {
    await beginCategory();
    api.once("POST", categories, ({ respond }) => respond(503, problem("outcome-unknown")));
    await button("Cadastrar categoria").click();
    await waitUnknown();
    const original = await read("categoria");
    api.once("POST", categories + "/recuperacao", ({ respond }) => respond(status));
    await recover();
    await text(/recuperação está indisponível/).waitFor();
    assert.deepEqual(await read("categoria"), original);
    assertRecovery(categories);
  });
}

test("resposta malformada ou registro ausente preserva a tentativa até abandono explícito", async () => {
  await beginCategory();
  api.once("POST", categories, ({ respond }) => respond(503, problem("outcome-unknown")));
  await button("Cadastrar categoria").click();
  await waitUnknown();
  const original = await read("categoria");
  api.once("POST", categories + "/recuperacao", ({ respond }) => respond(200, {
    state: "confirmed", resourceIds: [3], confirmedAtUtc: "2026-12-01T12:00:00Z",
    expiresAtUtc: "2026-12-03T12:00:00Z", snapshot: null,
  }));
  await recover();
  await text(/Não foi possível confirmar se o cadastro foi concluído/).waitFor();
  assert.deepEqual(await read("categoria"), original);
  api.once("POST", categories + "/recuperacao", ({ respond }) => respond(200, {
    state: "confirmed", resourceIds: [3], confirmedAtUtc: "2026-12-01T12:00:00Z",
    expiresAtUtc: "2026-12-03T12:00:00Z",
    snapshot: { statusCode: 200, location: null, body: { id: 4, ...original.attempt.payload } },
  }));
  await recover();
  await text(/Não foi possível confirmar se o cadastro foi concluído/).waitFor();
  assert.deepEqual(await read("categoria"), original);
  await recover();
  await text(/Resultado inconclusivo/).waitFor();
  assertRecovery(categories, 3);
  await button("Atualizar catálogo para conferência").click();
  await page.getByRole("checkbox", { name: /novo cadastro pode gerar duplicação/ }).check();
  await button("Abandonar tentativa").click();
  assertRecovery(categories, 3);
  await button("Cadastrar categoria").click();
  await text("Categoria cadastrada com sucesso!").waitFor();
  assert.equal(posts(categories).length, 2);
  assert.notEqual(keyOf(posts(categories)[1]), original.attempt.key);
});

test("timeout da consulta preserva a tentativa e aguarda nova ação manual", async () => {
  await beginCategory();
  api.once("POST", categories, ({ respond }) => respond(503, problem("outcome-unknown")));
  await button("Cadastrar categoria").click();
  await waitUnknown();
  const original = await read("categoria");
  await page.evaluate(() => {
    const timeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => timeout(ms === 15000 ? 700 : ms);
  });
  api.once("POST", categories + "/recuperacao", () => {});
  await recover();
  await text(/Não foi possível confirmar se o cadastro foi concluído/).waitFor();
  assert.deepEqual(await read("categoria"), original);
  assertRecovery(categories);
});

test("consulta em andamento impede duplicatas e divergência de fingerprint bloqueia novas consultas", async () => {
  await beginCategory();
  api.once("POST", categories, ({ respond }) => respond(503, problem("outcome-unknown")));
  await button("Cadastrar categoria").click();
  await waitUnknown();
  api.once("POST", categories + "/recuperacao", ({ respond }) => respond(409, problem("in-progress")));
  await button("Recuperar cadastro original").evaluate((node) => { node.click(); node.click(); });
  await text(/cadastro ainda está em processamento/).waitFor();
  assertRecovery(categories);
  api.once("POST", categories + "/recuperacao", ({ respond }) => respond(409, problem("key-reused")));
  await recover();
  await text("Conflito de chave").waitFor();
  assert.equal(await button("Recuperar cadastro original").count(), 0);
  assertRecovery(categories, 2);
});

for (const [offset, label] of [[72, "adiantado"], [-72, "atrasado"]]) {
  test("alterar o relógio " + label + " durante uma tentativa não bloqueia a consulta", async () => {
    await beginCategory();
    api.once("POST", categories, ({ commitWithoutResponse, respond }) => {
      commitWithoutResponse();
      respond(503, problem("outcome-unknown"));
    });
    await button("Cadastrar categoria").click();
    await waitUnknown();
    await page.evaluate((hours) => {
      const localTime = Date.now();
      Date.now = () => localTime + hours * 60 * 60 * 1000;
    }, offset);
    await recover();
    await text("Categoria cadastrada com sucesso!").waitFor();
    assertRecovery(categories);
  });
}

test("timestamp inválido em uma tentativa de estrutura anterior bloqueia recuperação", async () => {
  await beginCategory();
  api.once("POST", categories, ({ respond }) => respond(503, problem("outcome-unknown")));
  await button("Cadastrar categoria").click();
  await waitUnknown();
  await page.evaluate((key) => {
    const pending = JSON.parse(sessionStorage.getItem(key));
    pending.attempt.startedAt = -1;
    sessionStorage.setItem(key, JSON.stringify(pending));
  }, storageKey("categoria"));
  await page.reload();
  await text("Tentativa salva inválida").waitFor();
  assertRecovery(categories, 0);
});

test("comprovante expirado com mais de 48 horas preserva ID e exige revisão de upload após recarga", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await beginDrink();
  api.once("POST", drinks, ({ commitWithoutResponse, respond }) => {
    commitWithoutResponse();
    respond(503, problem("outcome-unknown"));
  });
  await button("Cadastrar bebida").click();
  await waitUnknown();
  await page.evaluate((key) => {
    const pending = JSON.parse(sessionStorage.getItem(key));
    pending.attempt.startedAt -= 49 * 60 * 60 * 1000;
    sessionStorage.setItem(key, JSON.stringify(pending));
  }, storageKey("bebida"));
  await page.reload();
  api.expireCreationReceipts();
  await recover();
  await text("Cadastro confirmado com imagem pendente").waitFor();
  assert.equal((await read("bebida")).receiptExpired, true);
  assert.equal((await read("bebida")).id, 3);
  await page.reload();
  await button("Retomar envio da imagem").click();
  await text(/comprovante expirou. Revise a versão atual/).waitFor();
  assert.equal(await button("Enviar imagem").count(), 0);
  await button("Usar versão atual para o envio").click();
  await page.getByLabel("Selecionar imagem").setInputFiles(image);
  const tag = api.products.get(3).etag;
  await button("Enviar imagem").click();
  await text("Imagem enviada com sucesso!").waitFor();
  assert.equal(posts(drinks + "/3/imagem")[0].headers["if-match"], tag);
  assertRecovery(drinks);
});

for (const [path, kind, begin, submit, collection] of [
  [drinks, "bebida", beginDrink, "Cadastrar bebida", "products"],
  [categories, "categoria", beginCategory, "Cadastrar categoria", "categories"],
]) {
  test("comprovante expirado confirma cadastro de " + kind + " mesmo após exclusão", async () => {
    await begin();
    api.once("POST", path, ({ commitWithoutResponse, respond }) => {
      commitWithoutResponse();
      respond(503, problem("outcome-unknown"));
    });
    await button(submit).click();
    await waitUnknown();
    api[collection].delete(3);
    api.expireCreationReceipts();
    await recover();
    await text(new RegExp("cadastro está confirmado, mas a " + kind + " não está mais disponível")).waitFor();
    assert.equal(posts(drinks + "/3/imagem").length, 0);
    assertRecovery(path);
  });
}
