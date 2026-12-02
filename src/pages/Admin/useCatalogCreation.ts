import { useState } from "react";
import { useAuth } from "../../contexts/useAuth";
import type { AdminRequest } from "../../services/adminRequest";
import {
  creationFailure, loadCreation, storeCreation,
  type CreationAttempt, type CreationKind, type CreationPayloads, type CreationState, type PendingCreation,
} from "../../services/creationAttempt";

export function useCatalogCreation<K extends CreationKind>(kind: K,
  submit: (payload: CreationPayloads[K], key: string, request: AdminRequest) => Promise<number>,
  recover: (payload: CreationPayloads[K], key: string, request: AdminRequest) => Promise<{ id: number; receiptExpired?: true }>) {
  const { adminId } = useAuth();
  const [initial] = useState(() => adminId ? loadCreation(adminId, kind) : null);
  const [state, setState] = useState<CreationState<K>>(initial?.state ?? { phase: "new" });
  const [storageAvailable, setStorageAvailable] = useState(initial?.storageAvailable ?? false);
  const [message, setMessage] = useState("");

  const blocked = state.phase === "unknown" || state.phase === "conflict" ||
    state.phase === "invalid" || (state.phase === "confirmed" && state.attempt.imagePending);

  function save(value: PendingCreation<K> | null) {
    if (adminId) setStorageAvailable(storeCreation(adminId, kind, value));
  }

  function forget() {
    save(null);
    setState({ phase: "new" });
    setMessage("");
  }

  async function run(request: AdminRequest, current: () => boolean,
    input?: { payload: CreationPayloads[K]; imagePending?: boolean }) {
    if (!adminId) return;
    let attempt: CreationAttempt<K>;
    const recovering = !input;
    if (input) {
      if (blocked || state.phase === "submitting" || state.phase === "recovering") return;
      if (typeof globalThis.crypto?.randomUUID !== "function") {
        setState({ phase: "rejected" });
        setMessage("O navegador não consegue identificar este cadastro com segurança. Use uma conexão segura.");
        return;
      }
      const payload = Object.assign({}, input.payload);
      Object.freeze(payload);
      attempt = {
        adminId, kind, key: crypto.randomUUID(), payload,
        startedAt: Date.now(), imagePending: !!input.imagePending,
      };
    } else {
      if (state.phase !== "unknown" || state.attempt.adminId !== adminId) return;
      attempt = state.attempt;
    }

    save({ phase: "unknown", attempt });
    setState({ phase: recovering ? "recovering" : "submitting", attempt });
    setMessage("");
    try {
      const receipt = recovering ? await recover(attempt.payload, attempt.key, request)
        : { id: await submit(attempt.payload, attempt.key, request) };
      if (!current()) return;
      const result = { phase: "confirmed", attempt, ...receipt } as const;
      save(attempt.imagePending ? result : null);
      setState(result);
      return result;
    } catch (error) {
      if (!current()) return;
      const failure = creationFailure(error, recovering);
      if (failure.phase === "rejected") {
        save(null);
        setState({ phase: "rejected" });
      } else {
        const pending = { phase: failure.phase, attempt };
        save(pending);
        setState(pending);
      }
      setMessage(failure.message);
    }
  }

  return {
    state, message, storageAvailable, blocked, run, forget,
  };
}
