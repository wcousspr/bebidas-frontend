import { invalidateCatalog } from "./product";

type ResponseOptions = { json?: boolean; receipt?: boolean; editSnapshot?: boolean; conflict?: string };
export type AdminRequest = (
  endpoint: string, options: RequestInit, responseOptions?: ResponseOptions,
) => Promise<unknown>;

export const SESSION_EXPIRED = "Sua sessão expirou ou deixou de ser válida. Entre novamente.";

const messages: Record<number, string> = {
  400: "Verifique os dados informados.",
  403: "Você não possui permissão para realizar esta operação.",
  404: "O registro não está mais disponível.",
  408: "A solicitação demorou mais que o esperado.",
  409: "A operação conflita com os dados atuais.",
  412: "Outro processo alterou ou removeu este registro. Consulte a versão atual para revisar a operação.",
  413: "O arquivo excede o limite de envio.",
  428: "A versão necessária não foi enviada. Consulte os dados de edição novamente antes de continuar.",
  429: "Muitas solicitações. Aguarde antes de tentar novamente.",
  500: "Ocorreu um erro no servidor.",
  503: "O serviço está temporariamente indisponível.",
};

export class AdminError extends Error {
  readonly unknownOutcome: boolean;
  readonly status?: number;
  readonly invalidPrecondition: boolean;
  readonly problemType?: string;

  constructor(message: string, unknownOutcome = false, status?: number, invalidPrecondition = false, problemType?: string) {
    super(unknownOutcome
      ? message + " O resultado da operação é desconhecido. Consulte os dados atualizados antes de repetir."
      : message);
    this.unknownOutcome = unknownOutcome;
    this.status = status;
    this.invalidPrecondition = invalidPrecondition;
    this.problemType = problemType;
  }
}

export function needsVersionReview(error: unknown) {
  return error instanceof AdminError && (error.unknownOutcome || error.invalidPrecondition ||
    error.status === 404 || error.status === 412 || error.status === 428);
}

export function adminErrorMessage(error: unknown) {
  return error instanceof AdminError ? error.message : "Não foi possível concluir a solicitação.";
}

// Only display validation messages defined by the API DTOs. Binding errors can
// contain raw input, implementation details or exception messages.
const knownValidation = new Set([
  "O nome é obrigatório.",
  "O nome deve ter entre 2 e 100 caracteres.",
  "A descrição deve ter no máximo 1000 caracteres.",
  "O preço deve ser maior que zero.",
  "A quantidade não pode ser negativa.",
  "A categoria é obrigatória.",
]);

function validationMessage(problem: { errors?: unknown } | null) {
  if (!problem?.errors || typeof problem.errors !== "object") return messages[400];
  const errors = Object.values(problem.errors).flat().filter(
    (value): value is string => typeof value === "string" && knownValidation.has(value),
  );
  return [...new Set(errors)].join(" ") || "Há campos inválidos. Revise os dados informados.";
}

async function send(
  endpoint: string,
  options: RequestInit,
  { json, receipt, editSnapshot, conflict }: ResponseOptions,
  session?: { isCurrent: () => boolean; expire: () => void },
) {
  const write = !!options.method && options.method !== "GET";
  const timeout = AbortSignal.timeout(15_000);
  const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
  const checkSession = () => {
    if (session && !session.isCurrent()) throw new AdminError(SESSION_EXPIRED);
  };
  checkSession();
  let response: Response;
  try {
    response = await fetch(`${import.meta.env.VITE_API_URL}${endpoint}`, {
      ...options, signal, cache: "no-store",
    });
  } catch {
    checkSession();
    throw new AdminError(
      timeout.aborted ? "A solicitação demorou mais que o esperado." : "Falha de conexão com o serviço.",
      write,
    );
  }
  checkSession();
  if (response.status === 401) {
    session?.expire();
    throw new AdminError(SESSION_EXPIRED, false, 401);
  }
  if (!response.ok) {
    const status = response.status;
    const problem = status === 400 || receipt ? await response.json().catch(() => null) : null;
    const problemType = typeof problem?.type === "string" ? problem.type : undefined;
    const invalidPrecondition = problemType === "urn:codigo-dos-bares:problem:invalid-if-match";
    const message = invalidPrecondition ? "A versão enviada é inválida. Consulte os dados de edição novamente."
      : status === 400 ? validationMessage(problem)
      : (status === 409 && conflict) || messages[status] || "Não foi possível concluir a solicitação.";
    checkSession();
    throw new AdminError(message, write && (status >= 500 || status === 408), status, invalidPrecondition, problemType);
  }
  if (!json && !receipt && !editSnapshot) return;
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    checkSession();
    if (receipt) return null;
    throw new AdminError(timeout.aborted
      ? "A consulta demorou mais que o esperado."
      : "Não foi possível ler os dados retornados pelo serviço.");
  }
  checkSession();
  if (receipt) return { data: body, status: response.status };
  return editSnapshot ? { data: body, etag: response.headers.get("ETag") } : body;
}

export function getAdminData(endpoint: string, signal: AbortSignal) {
  return send(endpoint, { signal }, { json: true });
}

export function createAdminRequest(
  token: string,
  isCurrent: () => boolean,
  expire: () => void,
): AdminRequest {
  let writing = false;
  return async (endpoint, options, responseOptions = {}) => {
    const write = !!options.method && options.method !== "GET";
    // Keep the lock with the session if the user navigates away mid-request.
    if (write && writing) throw new AdminError("Ainda há uma operação em processamento nesta sessão.");
    const headers = new Headers(options.headers);
    headers.set("Authorization", `Bearer ${token}`);
    if (write) writing = true;
    try {
      return await send(endpoint, { ...options, headers }, responseOptions, { isCurrent, expire });
    } catch (error) {
      if (error instanceof AdminError && error.unknownOutcome) invalidateCatalog();
      throw error;
    } finally {
      if (write) writing = false;
    }
  };
}
