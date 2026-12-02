import { AdminError, type AdminRequest } from "./adminRequest";

export type EditSnapshot<T> = Readonly<{ data: Readonly<T>; etag: string }>;

function isStrongTag(tag: unknown): tag is string {
  // Check the HTTP syntax only. The contents of the tag are opaque.
  return typeof tag === "string" && /^"[\x21\x23-\x7e\x80-\xff]*"$/.test(tag);
}

export function versionHeaders(etag: string) {
  if (!isStrongTag(etag)) {
    throw new AdminError("Não foi possível obter uma versão válida. Consulte os dados de edição novamente.");
  }
  return { "If-Match": etag };
}

export async function getEditSnapshot<T extends { id: number }>(
  path: string, id: number, request: AdminRequest, signal: AbortSignal | undefined,
  isData: (value: unknown) => value is T,
): Promise<EditSnapshot<T>> {
  const result = await request(path + "/edicao", { signal }, { editSnapshot: true });
  if (!result || typeof result !== "object" || !("etag" in result) || !isStrongTag(result.etag)) {
    throw new AdminError("A API não forneceu a ETag de edição. Verifique a compatibilidade da API e tente consultar novamente.");
  }
  if (!("data" in result) || !isData(result.data) || result.data.id !== id) {
    throw new AdminError("A API retornou dados de edição inválidos para este registro.");
  }
  return { data: result.data, etag: result.etag };
}
