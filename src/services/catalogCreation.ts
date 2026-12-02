import { AdminError, type AdminRequest } from "./adminRequest";
import { invalidateCatalog } from "./product";

type Payload = { name: string };
type ValidateBody = (data: Record<string, unknown>) => boolean;
type Receipt = { id: number; receiptExpired?: true };

type RecoverySnapshot = { statusCode: 200 | 201; location: string | null; body: Record<string, unknown> };
type RecoveryConfirmation = {
  confirmedAtUtc: string;
  expiresAtUtc: string;
  resourceIds: [number];
} & (
  | { state: "confirmed"; snapshot: RecoverySnapshot }
  | { state: "confirmed-expired"; snapshot: null }
);

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function validId(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 2147483647;
}

function validDate(value: unknown): value is string {
  return typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|\+00:00)$/.test(value) &&
    Number.isFinite(Date.parse(value));
}

function validConfirmation(value: unknown, endpoint: string, payload: Payload, validate: ValidateBody):
  value is RecoveryConfirmation {
  if (!record(value) || !validDate(value.confirmedAtUtc) || !validDate(value.expiresAtUtc) ||
      Date.parse(value.expiresAtUtc) <= Date.parse(value.confirmedAtUtc) ||
      !Array.isArray(value.resourceIds) || value.resourceIds.length !== 1 || !validId(value.resourceIds[0])) {
    return false;
  }
  if (value.state === "confirmed-expired") return value.snapshot === null;
  if (value.state !== "confirmed" || !record(value.snapshot)) return false;
  const { statusCode, location, body } = value.snapshot;
  const id = value.resourceIds[0];
  const drink = endpoint === "/api/bebidas";
  return statusCode === (drink ? 201 : 200) &&
    (drink ? typeof location === "string" && location.toLowerCase() === endpoint + "/" + id : location === null) &&
    record(body) && body.id === id && body.name === payload.name && validate(body);
}

function requestReceipt(endpoint: string, payload: Payload, key: string, request: AdminRequest) {
  return request(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": key },
    body: JSON.stringify(payload),
  }, { receipt: true });
}

export async function submitCreation(
  endpoint: string, payload: Payload, key: string, request: AdminRequest, validate: ValidateBody,
) {
  const result = await requestReceipt(endpoint, payload, key, request);
  invalidateCatalog();
  if (result && typeof result === "object" && "status" in result &&
      (result.status === 200 || result.status === 201) && "data" in result &&
      result.data && typeof result.data === "object") {
    const data = result.data as Record<string, unknown>;
    if (typeof data.id === "number" && Number.isSafeInteger(data.id) && data.id > 0 && data.id <= 2147483647 &&
        data.name === payload.name && validate(data)) {
      return data.id;
    }
  }
  throw new AdminError("A API retornou um comprovante de cadastro inválido.", true);
}

export async function recoverCreation(
  endpoint: string, payload: Payload, key: string, request: AdminRequest, validate: ValidateBody,
): Promise<Receipt> {
  const result = await requestReceipt(endpoint + "/recuperacao", payload, key, request);
  if (record(result) && result.status === 200 && validConfirmation(result.data, endpoint, payload, validate)) {
    invalidateCatalog();
    const [id] = result.data.resourceIds;
    return result.data.state === "confirmed-expired" ? { id, receiptExpired: true } : { id };
  }
  throw new AdminError("A API retornou um comprovante de recuperação inválido.", true);
}
