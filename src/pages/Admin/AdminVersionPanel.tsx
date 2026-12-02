import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import "./AdminVersionPanel.css";

export function AdminVersionPanel({ title, close, ready, children }: {
  title: string;
  close: () => void;
  ready: boolean;
  children: ReactNode;
}) {
  const panel = useRef<HTMLElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  useEffect(() => {
    if (ready) panel.current?.querySelector<HTMLElement>("[data-version-focus]")?.focus();
  }, [ready]);
  return (
    <section ref={panel} className="admin-version-panel" aria-labelledby="admin-version-title"
      onKeyDown={(event) => { if (event.key === "Escape") close(); }}>
      <h2 id="admin-version-title" ref={heading} tabIndex={-1}>{title}</h2>
      {children}
    </section>
  );
}

export type VersionField = {
  key: string;
  label: string;
  original: string;
  draft?: string;
  current: string;
};

function competingChange(field: VersionField) {
  return field.draft !== undefined && field.draft !== field.original &&
    field.current !== field.original && field.current !== field.draft;
}

export function VersionReview({ fields, editing, disabled, acceptLabel, accept, discard, originalLabel = "Original" }: {
  fields: VersionField[];
  editing: boolean;
  disabled: boolean;
  acceptLabel: string;
  accept: (keepDraft: Set<string>) => void;
  discard?: () => void;
  originalLabel?: string;
}) {
  const [choices, setChoices] = useState<Record<string, string>>({});
  const choiceId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  const changed = fields.filter((field) =>
    field.original !== field.current || (field.draft !== undefined && field.draft !== field.original));
  const unresolved = changed.some((field) => competingChange(field) && !choices[field.key]);

  function apply() {
    const keepDraft = changed.filter((field) =>
      field.draft !== undefined && field.draft !== field.original &&
      (!competingChange(field) || choices[field.key] === "draft"));
    accept(new Set(keepDraft.map((field) => field.key)));
  }

  return (
    <section className="admin-version-review" aria-labelledby="admin-review-title">
      <h3 id="admin-review-title" ref={heading} tabIndex={-1}>Revisar versão atual</h3>
      {editing && <p>Escolha o valor de cada campo alterado nos dois lados. Revise o formulário antes de salvar.</p>}
      {changed.length === 0 && <p>Nenhuma diferença nos campos apresentados.</p>}
      {changed.map((field) => (
        <div className="admin-version-field" key={field.key}>
          <strong>{field.label}</strong>
          <dl>
            <div><dt>{originalLabel}</dt><dd>{field.original || "Vazio"}</dd></div>
            {field.draft !== undefined && <div><dt>Rascunho</dt><dd>{field.draft || "Vazio"}</dd></div>}
            <div><dt>Atual</dt><dd>{field.current || "Vazio"}</dd></div>
          </dl>
          {competingChange(field) && (
            <div className="admin-version-choice">
              <label htmlFor={choiceId + field.key}>Valor para {field.label.toLocaleLowerCase("pt-BR")}</label>
              <select id={choiceId + field.key} value={choices[field.key] ?? ""} disabled={disabled}
                onChange={(event) => setChoices({ ...choices, [field.key]: event.target.value })}>
                <option value="">Selecione uma opção</option>
                <option value="current">Usar valor atual</option>
                <option value="draft">Manter meu rascunho</option>
              </select>
            </div>
          )}
        </div>
      ))}
      <div className="admin-version-actions">
        <button type="button" disabled={disabled || unresolved} onClick={apply}>{acceptLabel}</button>
        {discard && <button type="button" disabled={disabled} onClick={discard}>Descartar rascunho e recarregar</button>}
      </div>
    </section>
  );
}
