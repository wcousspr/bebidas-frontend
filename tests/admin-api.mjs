import { createServer } from "node:http";
import { once } from "node:events";

export async function startApi() {
  const requests = [];
  const products = new Map();
  const categories = new Map();
  const overrides = new Map();
  const creations = new Map();
  let revision;
  let nextId;
  let origin;
  let requireIfMatch;
  let requireCreationKey;
  let expiredReceipts;

  function change(map, id, data) {
    const { etag: _previous, ...record } = { ...map.get(id), ...data, id };
    const snapshot = { ...record, etag: '"fixture.' + ++revision + '"' };
    map.set(id, snapshot);
    return snapshot;
  }

  function reset() {
    requests.length = 0;
    overrides.clear();
    products.clear();
    categories.clear();
    creations.clear();
    revision = 0;
    nextId = 3;
    requireIfMatch = true;
    requireCreationKey = false;
    expiredReceipts = false;
    change(categories, 10, { name: "Refrigerantes" });
    change(categories, 20, { name: "Refrigerantes" });
    change(products, 1, { name: "Cola", price: 10, quantity: 5, categoryId: 20, description: null, imageUrl: null });
    change(products, 2, { name: "Guaraná", price: 12, quantity: 8, categoryId: 10, description: null, imageUrl: null });
  }

  function publicProduct({ etag: _etag, categoryId, ...data }) {
    return { ...data, category: categories.get(categoryId)?.name };
  }

  function defaultResponse(request, respond) {
    const { method, path, headers, body } = request;
    const adminId = { "Bearer fixture-token": "admin-one", "Bearer other-token": "admin-two" }[headers.authorization];
    if (path === "/api/auth/me") return adminId ? respond(200, { id: adminId, roles: ["Admin"] }) : respond(401);
    if (path === "/api/auth/login") {
      return respond(200, { token: JSON.parse(body).email === "other@example.test" ? "other-token" : "fixture-token" });
    }
    const [, resource, idText, action, recovery] = path.match(
      /^\/api\/(bebidas|categorias)(?:\/(\d+)(?:\/(edicao|imagem))?|\/(recuperacao))?$/,
    ) ?? [];
    if (!resource) return respond(404);
    const isProduct = resource === "bebidas";
    const map = isProduct ? products : categories;
    const id = Number(idText);
    if (method === "GET" && !idText) {
      return respond(200, [...map.values()].map(isProduct ? publicProduct : ({ id, name }) => ({ id, name })));
    }
    if (!adminId) return respond(401);
    if (method === "POST" && !idText) {
      const key = headers["idempotency-key"];
      if (!key && (recovery || requireCreationKey)) return respond(400, { type: "urn:codigo-dos-bares:problem:idempotency-key-required" });
      const scope = JSON.stringify([adminId, "/api/" + resource, key]);
      const previous = key && creations.get(scope);
      if (recovery) {
        if (!previous) return respond(503, { type: "urn:codigo-dos-bares:problem:idempotency-outcome-unknown" });
        if (previous.body !== body) return respond(409, { type: "urn:codigo-dos-bares:problem:idempotency-key-reused" });
        return respond(200, {
          state: expiredReceipts ? "confirmed-expired" : "confirmed",
          confirmedAtUtc: "2026-12-01T12:00:00.1234567+00:00", expiresAtUtc: "2026-12-03T12:00:00.1234567+00:00",
          resourceIds: [previous.data.id],
          snapshot: expiredReceipts ? null : {
            statusCode: previous.status,
            location: isProduct ? "/api/Bebidas/" + previous.data.id : null,
            body: previous.data,
          },
        });
      }
      if (previous) {
        if (previous.body !== body) return respond(409, { type: "urn:codigo-dos-bares:problem:idempotency-key-reused" });
        return respond(previous.status, previous.data);
      }
      const created = change(map, nextId++, { ...JSON.parse(body), ...(isProduct && { imageUrl: null }) });
      const status = isProduct ? 201 : 200;
      const data = isProduct ? publicProduct(created) : { id: created.id, name: created.name };
      if (key) creations.set(scope, { body, status, data });
      return respond(status, data);
    }
    const record = map.get(id);
    if (!record) return respond(404);
    if (method === "GET" && action === "edicao") {
      const { etag, ...data } = record;
      return respond(200, data, { ETag: etag });
    }
    if (!headers["if-match"] && requireIfMatch) return respond(428);
    if (headers["if-match"] && headers["if-match"] !== record.etag) return respond(412);
    if (method === "PUT") {
      change(map, id, JSON.parse(body));
      return respond(isProduct ? 200 : 204);
    }
    if (method === "DELETE") {
      if (!isProduct && [...products.values()].some((product) => product.categoryId === id)) return respond(409);
      map.delete(id);
      return respond(204);
    }
    if (method === "POST" && action === "imagem") {
      const boundary = headers["content-type"]?.match(/^multipart\/form-data; boundary=(.+)$/)?.[1];
      if (!boundary || !body.includes("--" + boundary) || !body.includes('name="file"')) return respond(400);
      const imageUrl = origin + "/image.png";
      change(map, id, { imageUrl });
      return respond(200, { imageUrl });
    }
    return respond(404);
  }

  const server = createServer(async (req, res) => {
    const headers = {
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
      "Access-Control-Allow-Headers": "Authorization, Content-Type, If-Match, Idempotency-Key",
      "Access-Control-Expose-Headers": "ETag",
    };
    function respond(status, data, extra = {}) {
      res.writeHead(status, { ...headers, "Content-Type": "application/json", ...extra });
      res.end(data === undefined ? undefined : JSON.stringify(data));
    }
    if (req.method === "OPTIONS") return respond(204);
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const request = { method: req.method, path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() };
    requests.push(request);
    const override = overrides.get(req.method + " " + req.url)?.shift();
    if (override) return override({
      respond, proceed: () => defaultResponse(request, respond), disconnect: () => res.destroy(),
      commitWithoutResponse: () => defaultResponse(request, () => {}),
    });
    defaultResponse(request, respond);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  origin = "http://127.0.0.1:" + server.address().port;
  reset();
  return {
    origin, reset, products, categories, requests,
    allowUnconditionalWrites: () => { requireIfMatch = false; },
    requireIdempotencyKey: () => { requireCreationKey = true; },
    expireCreationReceipts: () => { expiredReceipts = true; },
    product: (id, data) => change(products, id, data),
    category: (id, data) => change(categories, id, data),
    once(method, path, action) {
      const key = method + " " + path;
      if (!overrides.has(key)) overrides.set(key, []);
      overrides.get(key).push(action);
    },
    close() {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}
