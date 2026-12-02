import { AdminError, getAdminData, type AdminRequest } from "./adminRequest";
import { invalidateCatalog } from "./product";
import { getEditSnapshot, versionHeaders, type EditSnapshot } from "./adminSnapshot";
import { recoverCreation, submitCreation } from "./catalogCreation";

export interface Categoria {
  id: number;
  name: string;
}

function isCategoria(value: unknown): value is Categoria {
  return !!value && typeof value === "object" && "name" in value && typeof value.name === "string";
}

export function getCategoriaEdicao(id: number, request: AdminRequest, signal?: AbortSignal) {
  return getEditSnapshot("/api/categorias/" + id, id, request, signal, isCategoria);
}

export async function getCategorias(signal: AbortSignal): Promise<Categoria[]> {
  const data = await getAdminData("/api/categorias", signal);
  if (!Array.isArray(data)) throw new AdminError("O serviço retornou uma lista de categorias inválida.");
  return data;
}

export function criarCategoria(payload: { name: string }, key: string, request: AdminRequest) {
  return submitCreation("/api/categorias", payload, key, request, () => true);
}

export function recuperarCategoria(payload: { name: string }, key: string, request: AdminRequest) {
  return recoverCreation("/api/categorias", payload, key, request, () => true);
}

export async function atualizarCategoria(snapshot: EditSnapshot<Categoria>, nome: string, request: AdminRequest) {
  await request(`/api/categorias/${snapshot.data.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...versionHeaders(snapshot.etag) },
    body: JSON.stringify({ name: nome }),
  });
  invalidateCatalog();
}

export async function excluirCategoria(snapshot: EditSnapshot<Categoria>, request: AdminRequest) {
  await request(`/api/categorias/${snapshot.data.id}`, {
    method: "DELETE", headers: versionHeaders(snapshot.etag),
  }, {
    conflict: "Não é possível excluir uma categoria que possui bebidas vinculadas.",
  });
  invalidateCatalog();
}
