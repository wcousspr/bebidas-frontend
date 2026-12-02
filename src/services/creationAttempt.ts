import type { CreateBebida } from "./bebidasService";
import { AdminError, adminErrorMessage } from "./adminRequest";

export type CreationPayloads = { bebida: Readonly<CreateBebida>; categoria: Readonly<{ name: string }> };
export type CreationKind = keyof CreationPayloads;
export type CreationAttempt<K extends CreationKind> = Readonly<{
  adminId: string;
  kind: K;
  key: string;
  payload: CreationPayloads[K];
  startedAt: number;
  imagePending: boolean;
}>;

export type PendingCreation<K extends CreationKind> =
  | { phase: "unknown" | "conflict"; attempt: CreationAttempt<K> }
  | { phase: "confirmed"; attempt: CreationAttempt<K>; id: number; receiptExpired?: true };

export type CreationState<K extends CreationKind> = PendingCreation<K>
  | { phase: "new" | "rejected" | "invalid" }
  | { phase: "submitting" | "recovering"; attempt: CreationAttempt<K> };

export const UNKNOWN_CREATION = "Não foi possível confirmar se o cadastro foi concluído. Verifique o resultado antes de iniciar um novo cadastro.";
export const STORAGE_LIMIT = "Sem acesso ao armazenamento da aba. A recuperação só está disponível enquanto esta página permanecer aberta.";
export const EXPIRED_RECEIPT = "O cadastro foi realizado anteriormente. O comprovante original expirou, mas a criação está confirmada.";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const memory = new Map<string, string | null>();

export function creationStorageKey(adminId: string, kind: CreationKind) {
  return "cdb-creation-v1:" + JSON.stringify([adminId, kind]);
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
}

function validPayload(kind: CreationKind, value: unknown) {
  if (!record(value) || typeof value.name !== "string" || value.name.length < 2 ||
      value.name.length > 100 || value.name !== value.name.trim()) return false;
  if (kind === "categoria") return Object.keys(value).length === 1;
  const { price, quantity, categoryId, description } = value;
  return Object.keys(value).length === 5 && typeof price === "number" && price >= 0.01 && price <= 10000 &&
    Math.abs(Math.round(price * 100) - price * 100) <= 1e-7 &&
    typeof quantity === "number" && Number.isInteger(quantity) && quantity >= 0 && quantity <= 100000 &&
    validId(categoryId) && (description === null || (typeof description === "string" && description.length <= 1000));
}

export function loadCreation<K extends CreationKind>(adminId: string, kind: K): {
  state: CreationState<K>; storageAvailable: boolean;
} {
  const key = creationStorageKey(adminId, kind);
  let storageAvailable = true;
  let raw: string | null | undefined;
  try {
    raw = sessionStorage.getItem(key);
  } catch {
    storageAvailable = false;
  }
  if (memory.has(key)) {
    raw = memory.get(key);
    storageAvailable = false;
  }
  if (raw == null) return { state: { phase: "new" }, storageAvailable };
  try {
    const value: unknown = JSON.parse(raw);
    if (!record(value) || !record(value.attempt)) throw new Error();
    const attempt = value.attempt;
    if (Object.keys(attempt).length !== 6 || attempt.adminId !== adminId || attempt.kind !== kind || typeof attempt.key !== "string" ||
        !uuid.test(attempt.key) || typeof attempt.startedAt !== "number" ||
        !Number.isSafeInteger(attempt.startedAt) || attempt.startedAt <= 0 || attempt.startedAt > 8.64e15 ||
        typeof attempt.imagePending !== "boolean" || (kind === "categoria" && attempt.imagePending) ||
        !validPayload(kind, attempt.payload)) throw new Error();
    const snapshot = Object.freeze(attempt) as unknown as CreationAttempt<K>;
    Object.freeze(snapshot.payload);
    if (value.phase === "confirmed" && snapshot.imagePending && validId(value.id) &&
        (value.receiptExpired === true ? Object.keys(value).length === 4
          : !("receiptExpired" in value) && Object.keys(value).length === 3)) {
      return { state: { phase: "confirmed", attempt: snapshot, id: value.id,
        ...(value.receiptExpired === true && { receiptExpired: true }) }, storageAvailable };
    }
    if (Object.keys(value).length === 2 &&
        (value.phase === "unknown" || value.phase === "expired" || value.phase === "conflict")) {
      const phase = value.phase === "expired" ? "unknown" : value.phase;
      return { state: { phase, attempt: snapshot }, storageAvailable };
    }
  } catch {
    // Keep the slot blocked until the administrator has checked the catalog.
  }
  return { state: { phase: "invalid" }, storageAvailable };
}

export function storeCreation<K extends CreationKind>(adminId: string, kind: K, state: PendingCreation<K> | null) {
  const key = creationStorageKey(adminId, kind);
  const raw = state ? JSON.stringify(state) : null;
  try {
    if (raw === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, raw);
    memory.delete(key);
    return true;
  } catch {
    memory.set(key, raw);
    return false;
  }
}

export function creationFailure(error: unknown, recovering: boolean): {
  phase: "unknown" | "rejected" | "conflict"; message: string;
} {
  const status = error instanceof AdminError ? error.status : undefined;
  const problem = error instanceof AdminError ? error.problemType : undefined;
  const prefix = "urn:codigo-dos-bares:problem:idempotency-";
  if (recovering && (status === 404 || status === 405)) {
    return { phase: "unknown", message: "A recuperação está indisponível nesta versão do serviço. A tentativa foi preservada para nova consulta." };
  }
  if (status === 409 && problem === prefix + "key-expired") {
    return { phase: "unknown", message: "O prazo do comprovante pode ter expirado. Consulte o resultado do cadastro." };
  }
  if (status === 409 && problem === prefix + "key-reused") {
    return { phase: "conflict", message: "A chave foi associada a outro conteúdo. Confira o catálogo antes de iniciar um novo cadastro." };
  }
  if (status === 409 && problem === prefix + "in-progress") {
    return { phase: "unknown", message: "O cadastro ainda está em processamento. Aguarde e consulte novamente." };
  }
  if (status === 503 && problem === prefix + "outcome-unknown") {
    return { phase: "unknown", message: "Resultado inconclusivo. A ausência de confirmação não significa que o cadastro falhou." };
  }

  let rejection: string | undefined;
  if (status === 400 && (problem === prefix + "key-required" || problem === prefix + "key-invalid")) {
    rejection = "A API recusou a identificação do cadastro. Verifique a integração antes de tentar novamente.";
  } else if (status === 413 && problem === prefix + "response-too-large") {
    rejection = "O resultado excede o limite suportado. Revise o conteúdo do cadastro.";
  } else if (status === 400 || status === 401 || status === 403) {
    rejection = adminErrorMessage(error);
  }
  if (rejection && !recovering) return { phase: "rejected", message: rejection };
  return { phase: "unknown", message: rejection ? UNKNOWN_CREATION + " " + rejection : UNKNOWN_CREATION };
}
