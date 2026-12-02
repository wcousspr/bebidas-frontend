import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { chromium } from "playwright-core";
import { createServer } from "vite";
import { startApi } from "./admin-api.mjs";

const catalogPath = "/api/bebidas";
const cartKey = "codigo-dos-bares-cart";
let api, frontend, browser, context, page, origin;

before(async () => {
  api = await startApi();
  process.env.VITE_API_URL = api.origin;
  frontend = await createServer({
    cacheDir: "node_modules/.vite-tests/cart-estimated-total",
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
  api.product(1, { price: 6 });
  context = await browser.newContext();
  await context.route("**/*", (route) => {
    const requestOrigin = new URL(route.request().url()).origin;
    return requestOrigin === origin || requestOrigin === api.origin ? route.continue() : route.abort();
  });
  page = await context.newPage();
  page.setDefaultTimeout(5000);
});

afterEach(async () => context?.close());

function button(name, scope = page) {
  return scope.getByRole("button", { name, exact: true });
}

function cart() {
  return page.getByRole("dialog", { name: "Meu carrinho" });
}

async function total(expected) {
  const footer = cart().locator(".cart-total");
  await footer.getByText("Total estimado", { exact: true }).waitFor();
  await footer.getByText(expected, { exact: true }).waitFor();
}

async function addCola() {
  await page.goto(origin);
  await button("Adicionar Cola ao carrinho").click();
}

for (const [device, viewport] of [
  ["desktop", { width: 1280, height: 800 }],
  ["mobile", { width: 390, height: 844 }],
]) {
  test("calcula a estimativa imediatamente e acompanha quantidades, remoção e carrinho vazio no " + device, async () => {
    await page.setViewportSize(viewport);
    await addCola();
    await cart().getByText(/Preço provisório: R\$\s*6,00/).waitFor();
    await total("R$ 6,00");
    for (let count = 0; count < 4; count++) await button("Aumentar quantidade de Cola").click();
    await total("R$ 30,00");
    await button("Diminuir quantidade de Cola").click();
    await total("R$ 24,00");

    await button("Fechar carrinho").click();
    await button("Adicionar Guaraná ao carrinho").click();
    await total("R$ 36,00");
    await button("Remover", cart().getByRole("article").filter({ hasText: "Cola" })).click();
    await total("R$ 12,00");
    assert.equal(await cart().evaluate((el) => el.getBoundingClientRect().right <= innerWidth), true);

    await button("Remover", cart()).click();
    await cart().getByText("Seu carrinho está vazio").waitFor();
    assert.equal(await cart().getByText("Total estimado").count(), 0);
  });
}

test("restaura ID e quantidade e aguarda o catálogo quando o preço é desconhecido", async () => {
  await addCola();
  await button("Aumentar quantidade de Cola").click();
  await page.waitForFunction((key) => localStorage.getItem(key) === '[{"productId":1,"quantity":2}]', cartKey);
  const response = Promise.withResolvers();
  api.once("GET", catalogPath, ({ proceed }) => response.resolve(proceed));
  await page.reload();
  await button("Abrir carrinho com 2 itens").click();
  const proceed = await response.promise;
  try {
    await total("A confirmar");
    assert.equal(await button("Finalizar pelo WhatsApp").isDisabled(), true);
  } finally {
    proceed();
  }
  await total("R$ 12,00");
});

test("preserva a estimativa de preço conhecido em falha de comunicação e mantém checkout bloqueado", async () => {
  await addCola();
  api.once("GET", catalogPath, ({ respond }) => respond(503));
  await button("Atualizar carrinho").click();
  await cart().getByText(/Não foi possível atualizar o carrinho/).waitFor();
  await total("R$ 6,00");
  assert.equal(await button("Finalizar pelo WhatsApp").isDisabled(), true);
  await button("Tentar novamente").click();
  await button("Atualizar carrinho").waitFor();
  await total("R$ 6,00");
});

test("revalida preço no checkout, exige confirmação e gera o link com o preço validado", async () => {
  await addCola();
  await total("R$ 6,00");
  await page.evaluate(() => { window.open = () => null; });
  await page.getByLabel("Seu nome").fill("Cliente Teste");
  await page.getByRole("radio", { name: "Retirada" }).check();
  api.product(1, { price: 8 });
  const previousReads = api.requests.filter(({ path }) => path === catalogPath).length;
  await button("Finalizar pelo WhatsApp").click();
  await button("Confirmar preços atualizados").waitFor();
  await total("R$ 8,00");
  assert.equal(await button("Finalizar pelo WhatsApp").isDisabled(), true);
  const link = page.getByRole("link", { name: "Continuar pelo WhatsApp" });
  assert.equal(await link.count(), 0);

  await button("Confirmar preços atualizados").click();
  await button("Finalizar pelo WhatsApp").click();
  await link.waitFor();
  const destination = new URL(await link.getAttribute("href"));
  assert.equal(destination.origin, "https://wa.me");
  assert.match(destination.searchParams.get("text"), /1x Cola — R\$\s*8,00/);
  assert.equal(api.requests.filter(({ path }) => path === catalogPath).length, previousReads + 2);
});

test("exibe A confirmar e bloqueia checkout quando estoque fica insuficiente ou indisponível", async () => {
  await addCola();
  await button("Aumentar quantidade de Cola").click();
  api.product(1, { quantity: 1 });
  await button("Atualizar carrinho").click();
  await button("Ajustar ao estoque").waitFor();
  await total("A confirmar");
  assert.equal(await button("Finalizar pelo WhatsApp").isDisabled(), true);
  await button("Ajustar ao estoque").click();
  await total("R$ 6,00");

  api.products.delete(1);
  await button("Atualizar carrinho").click();
  await cart().getByText(/Produto indisponível/).waitFor();
  await total("A confirmar");
  assert.equal(await button("Finalizar pelo WhatsApp").isDisabled(), true);
});
