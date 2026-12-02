import { AdminError, getAdminData, type AdminRequest } from "./adminRequest";
import { invalidateCatalog } from "./product";
import { getEditSnapshot, versionHeaders, type EditSnapshot } from "./adminSnapshot";
import { recoverCreation, submitCreation } from "./catalogCreation";

export interface Bebida {
  id: number;
  name: string;
  price: number;
  quantity: number;
  category: string;
  imageUrl: string | null;
  description?: string | null;
}

export async function getBebidas(signal: AbortSignal): Promise<Bebida[]> {
  const data = await getAdminData("/api/bebidas", signal);
  if (!Array.isArray(data)) throw new AdminError("O serviço retornou uma lista de bebidas inválida.");
  return data;
}

export interface CreateBebida {
  name: string;
  price: number;
  quantity: number;
  categoryId: number;
  description?: string | null;
}

export interface BebidaEdicao extends CreateBebida {
  id: number;
  description: string | null;
  imageUrl: string | null;
}

function isBebidaEdicao(value: unknown): value is BebidaEdicao {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<BebidaEdicao>;
  return typeof data.name === "string" && Number.isFinite(data.price) &&
    Number.isInteger(data.quantity) && Number.isInteger(data.categoryId) &&
    (data.description === null || typeof data.description === "string") &&
    (data.imageUrl === null || typeof data.imageUrl === "string");
}

export function getBebidaEdicao(id: number, request: AdminRequest, signal?: AbortSignal) {
  return getEditSnapshot("/api/bebidas/" + id, id, request, signal, isBebidaEdicao);
}

export function criarBebida(bebida: CreateBebida, key: string, request: AdminRequest) {
  return submitCreation("/api/bebidas", bebida, key, request, (data) => validDrinkReceipt(data, bebida));
}

export function recuperarBebida(bebida: CreateBebida, key: string, request: AdminRequest) {
  return recoverCreation("/api/bebidas", bebida, key, request, (data) => validDrinkReceipt(data, bebida));
}

function validDrinkReceipt(data: Record<string, unknown>, bebida: CreateBebida) {
  return data.price === bebida.price && data.quantity === bebida.quantity &&
    typeof data.category === "string" && (data.description ?? null) === (bebida.description ?? null);
}

export async function uploadImagemBebida(snapshot: EditSnapshot<BebidaEdicao>, arquivo: File, request: AdminRequest) {
  const formData = new FormData();
  formData.append("file", arquivo);
  await request(`/api/bebidas/${snapshot.data.id}/imagem`, {
    method: "POST", headers: versionHeaders(snapshot.etag), body: formData,
  });
  invalidateCatalog();
}

export async function atualizarBebida(snapshot: EditSnapshot<BebidaEdicao>, bebida: CreateBebida, request: AdminRequest) {
  await request(`/api/bebidas/${snapshot.data.id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", ...versionHeaders(snapshot.etag) },
    body: JSON.stringify(bebida),
  });
  invalidateCatalog();
}

export async function excluirBebida(snapshot: EditSnapshot<BebidaEdicao>, request: AdminRequest) {
  await request(`/api/bebidas/${snapshot.data.id}`, {
    method: "DELETE", headers: versionHeaders(snapshot.etag),
  });
  invalidateCatalog();
}
