import { useEffect, useRef, useState } from "react";
import {
  EXPIRED_RECEIPT, STORAGE_LIMIT, UNKNOWN_CREATION, type CreationKind, type CreationState,
} from "../../services/creationAttempt";
import "./AdminVersionPanel.css";

export function CreationRecovery({ state, message, storageAvailable, busy, recover, refresh, forget, resumeImage }: {
  state: CreationState<CreationKind>;
  message: string;
  storageAvailable: boolean;
  busy: boolean;
  recover: () => void;
  refresh: () => Promise<boolean>;
  forget: () => void;
  resumeImage?: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [reviewed, setReviewed] = useState(false);
  const [checked, setChecked] = useState(false);
  const [checking, setChecking] = useState(false);
  const { phase } = state;
  const pending = phase === "unknown" || phase === "conflict" || phase === "invalid";
  const imageConfirmation = phase === "confirmed" && !!resumeImage;
  useEffect(() => {
    if (pending || imageConfirmation) heading.current?.focus();
  }, [pending, imageConfirmation]);

  return (
    <>
      {!storageAvailable && <p role="status">{STORAGE_LIMIT}</p>}
      {phase === "submitting" && <p role="status">Cadastro em andamento…</p>}
      {phase === "recovering" && <p role="status">Consultando o resultado do cadastro…</p>}
      {phase === "rejected" && message && <p role="alert">{message}</p>}
      {phase === "confirmed" && resumeImage && (
        <section className="admin-version-panel" aria-label="Cadastro confirmado com imagem pendente">
          <h2 ref={heading} tabIndex={-1}>Cadastro confirmado com imagem pendente</h2>
          {state.receiptExpired && <p role="status">{EXPIRED_RECEIPT}</p>}
          <p>{state.attempt.payload.name} (#{state.id}). Selecione o arquivo novamente se a página foi recarregada.</p>
          <div className="admin-version-actions">
            <button type="button" disabled={busy} onClick={resumeImage}>Retomar envio da imagem</button>
            <button type="button" disabled={busy} onClick={forget}>Encerrar sem enviar imagem</button>
          </div>
        </section>
      )}
      {pending && (
        <section className="admin-version-panel" aria-labelledby="creation-recovery-title">
          <h2 id="creation-recovery-title" ref={heading} tabIndex={-1}>
            {phase === "conflict" ? "Conflito de chave"
              : phase === "invalid" ? "Tentativa salva inválida" : "Cadastro com resultado desconhecido"}
          </h2>
          <p role="alert">{message || (phase === "conflict"
            ? "A chave foi associada a outro conteúdo. Confira o catálogo antes de iniciar um novo cadastro."
            : phase === "invalid" ? "Os dados salvos são inválidos. Confira o catálogo antes de iniciar um novo cadastro."
              : UNKNOWN_CREATION)}</p>
          {"attempt" in state && (
            <>
              <p>Cadastro original: <strong>{state.attempt.payload.name}</strong></p>
              {"price" in state.attempt.payload && (
                <p>{state.attempt.payload.price.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })} ·
                  {" "}{state.attempt.payload.quantity} unidades · Categoria #{state.attempt.payload.categoryId}
                  {state.attempt.payload.description && <> · {state.attempt.payload.description}</>}</p>
              )}
              {state.attempt.imagePending && <p>Após recarregar a página, o arquivo de imagem precisa ser selecionado novamente.</p>}
            </>
          )}
          <div className="admin-version-actions">
            {phase === "unknown" && <button type="button" disabled={busy || checking} onClick={() => {
              setReviewed(false);
              setChecked(false);
              recover();
            }}>Recuperar cadastro original</button>}
            <button type="button" disabled={busy || checking} onClick={async () => {
              setChecking(true);
              setChecked(false);
              setReviewed(await refresh());
              setChecking(false);
            }}>Atualizar catálogo para conferência</button>
          </div>
          {reviewed && (
            <>
              <p role="status">Catálogo atualizado. Confira na lista se o cadastro já existe.</p>
              <label>
                <input type="checkbox" checked={checked} disabled={busy}
                  onChange={(event) => setChecked(event.target.checked)} />
                Conferi o catálogo e entendo que um novo cadastro pode gerar duplicação.
              </label>
              <div className="admin-version-actions">
                <button type="button" disabled={busy || !checked} onClick={() => {
                  forget();
                  setReviewed(false);
                  setChecked(false);
                }}>Abandonar tentativa</button>
              </div>
            </>
          )}
        </section>
      )}
    </>
  );
}
