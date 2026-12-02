import { useEffect, useMemo, useState, type FormEvent } from "react";
import { useAdminMutation, useAdminQuery } from "./useAdminOperations";
import {
  getCategorias,
  getCategoriaEdicao,
  criarCategoria,
  recuperarCategoria,
  atualizarCategoria,
  excluirCategoria,
  type Categoria,
} from "../../services/categoriasService";

import { AdminError, adminErrorMessage, needsVersionReview } from "../../services/adminRequest";
import { EXPIRED_RECEIPT } from "../../services/creationAttempt";
import { AdminVersionPanel, VersionReview } from "./AdminVersionPanel";
import { useEditSnapshot } from "./useEditSnapshot";
import "./AdminCategorias.css";
import { CreationRecovery } from "./CreationRecovery";
import { useCatalogCreation } from "./useCatalogCreation";

const listaVazia: Categoria[] = [];

export default function AdminCategorias() {
  const { data, setData, loading, error: erroConsulta, refresh } = useAdminQuery(getCategorias);
  const categorias = data ?? listaVazia;
  const {
    executar, reconciliar, operacao, pendenteRevisao, limparMensagens,
    error, success, setError, setSuccess, ocupado,
  } = useAdminMutation(refresh, loading);
  const [nome, setNome] = useState("");
  const [busca, setBusca] = useState("");
  const [mostrarFormulario, setMostrarFormulario] = useState(false);
  const versions = useEditSnapshot(getCategoriaEdicao);
  const creation = useCatalogCreation("categoria", criarCategoria, recuperarCategoria);
  const { workspace } = versions;
  const bloquearTroca = ocupado || !!workspace?.reviewing;
  const [nomeEditado, setNomeEditado] = useState("");
  const categoriasFiltradas = useMemo(() => {
    const termo = busca.trim().toLocaleLowerCase("pt-BR");
    return categorias.filter((categoria) =>
      categoria.name.toLocaleLowerCase("pt-BR").includes(termo)
    );
  }, [categorias, busca]);

  useEffect(() => {
    if (mostrarFormulario) document.getElementById("ac-nome")?.focus();

  }, [mostrarFormulario]);

  function abrir(id: number, modo: "edit" | "delete") {
    if (bloquearTroca) return;
    setMostrarFormulario(false);
    limparMensagens();
    void versions.open(id, modo, (atual) => setNomeEditado(atual.name));
  }

  function fecharOperacao() {
    if (operacao) return;
    versions.close();
    document.getElementById("ac-busca")?.focus();
  }

  function fecharCadastro() {
    setMostrarFormulario(false);
    document.getElementById("ac-nova")?.focus();
  }

  function nomeValido(valor: string) {
    if (valor.length >= 2 && valor.length <= 100) return true;
    setError("O nome deve ter entre 2 e 100 caracteres.");
    return false;
  }


  function salvarOperacao(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspace?.snapshot || workspace.reviewing || workspace.loading) return;
    const { snapshot, id, mode } = workspace;
    return executar(mode === "edit" ? "edicao" : "exclusao", id, async (request, current) => {
      const nomeLimpo = nomeEditado.trim();
      try {
        if (mode === "edit") {
          if (!nomeValido(nomeLimpo)) return;
          await atualizarCategoria(snapshot, nomeLimpo, request);
        } else {
          await excluirCategoria(snapshot, request);
        }
      } catch (err) {
        if (current() && needsVersionReview(err)) versions.requireReview();
        throw err;
      }
      if (!current()) return;
      fecharOperacao();
      if (mode === "edit") {
        setData((lista) => lista?.map((item) => item.id === id ? { ...item, name: nomeLimpo } : item));
        setSuccess("Categoria atualizada com sucesso!");
      } else {
        setData((lista) => lista?.filter((item) => item.id !== id));
        setSuccess("Categoria excluída com sucesso!");
      }
    });
  }

  function cadastrar(recuperar: boolean) {
    return executar("cadastro", undefined, async (request, current) => {
      const nomeLimpo = nome.trim();
      if (!recuperar && (creation.blocked || !nomeValido(nomeLimpo))) return;
      const result = await creation.run(request, current, recuperar ? undefined : { payload: { name: nomeLimpo } });
      if (!result || !current()) return;
      setNome("");
      setMostrarFormulario(false);
      setSuccess(result.receiptExpired ? EXPIRED_RECEIPT : "Categoria cadastrada com sucesso!");
      if (recuperar) {
        try {
          await getCategoriaEdicao(result.id, request);
        } catch (error) {
          if (!current()) return;
          setError(error instanceof AdminError && error.status === 404
            ? "O cadastro está confirmado, mas a categoria não está mais disponível."
            : "Não foi possível consultar a categoria atual. " + adminErrorMessage(error));
        }
      }
      if (current()) await refresh();
    });
  }

  function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    void cadastrar(false);
  }

  return (
    <div className="admin-categorias">
      <header className="ac-header">
        <div>
          <h1>Gerenciar categorias</h1>
          <p>Organize os produtos da distribuidora.</p>
        </div>
        <button
          type="button"
          className="ac-button ac-button-primary"
          id="ac-nova"
          onClick={() => {
            versions.close();
            setMostrarFormulario((anterior) => !anterior);
            limparMensagens();
          }}
          disabled={bloquearTroca || !data || creation.blocked}
          aria-expanded={mostrarFormulario}
          aria-controls="ac-formulario"
        >
          {mostrarFormulario ? "Fechar formulário" : "+ Nova categoria"}
        </button>
      </header>

      {error && <p className="ac-message ac-message-error" role="alert">{error}</p>}
      {success && <p className="ac-message ac-message-success" role="status">{success}</p>}
      {operacao && <p role="status">Processando operação…</p>}
      {erroConsulta && <p className="ac-message ac-message-error" role="alert">Falha ao atualizar as categorias. {erroConsulta}</p>}
      {(erroConsulta || pendenteRevisao) && (
        <button type="button" className="ac-button ac-button-secondary" disabled={loading || !!operacao}
          onClick={reconciliar}>Consultar dados atualizados</button>
      )}
      {loading && <p role="status">Carregando categorias...</p>}
      <CreationRecovery {...creation} busy={ocupado} recover={() => void cadastrar(true)} refresh={refresh} />

      {mostrarFormulario && (
        <section className="ac-panel" id="ac-formulario">
          <h2>Cadastrar nova categoria</h2>
          <form onSubmit={handleSubmit} className="ac-form"
            onKeyDown={(e) => { if (e.key === "Escape" && !ocupado) fecharCadastro(); }}>
            <div className="ac-field">
              <label htmlFor="ac-nome">Nome da categoria</label>
              <input
                id="ac-nome"
                type="text"
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                placeholder="Ex.: Refrigerantes"
                minLength={2}
                maxLength={100}
                required
                disabled={ocupado || creation.blocked}
              />
            </div>
            <div className="ac-actions">
              <button type="submit" className="ac-button ac-button-primary" disabled={ocupado || creation.blocked}>
                {operacao?.tipo === "cadastro" ? "Salvando..." : "Cadastrar categoria"}
              </button>
              <button type="button" className="ac-button ac-button-secondary" disabled={ocupado} onClick={fecharCadastro}>
                Cancelar
              </button>
            </div>
          </form>
        </section>
      )}


      {workspace && (
        <AdminVersionPanel key={workspace.mode + workspace.id} close={fecharOperacao}
          ready={!!workspace.snapshot && !workspace.loading && !workspace.reviewing && !ocupado}
          title={workspace.mode === "edit" ? "Editar categoria" : "Excluir categoria"}>
          {workspace.loading && <p role="status">Carregando dados de edição…</p>}
          {workspace.error && <p className="ac-message ac-message-error" role="alert">{workspace.error}</p>}
          {!workspace.loading && !workspace.original && (
            <div className="admin-version-actions">
              <button type="button" disabled={ocupado} onClick={() => abrir(workspace.id,
                workspace.mode === "delete" ? "delete" : "edit")}>Tentar novamente</button>
            </div>
          )}
          {workspace.original && (
            <form onSubmit={salvarOperacao}>
              {workspace.mode === "edit" ? (
                <div className="ac-field">
                  <label htmlFor="ac-nome-edicao">Nome da categoria</label>
                  <input id="ac-nome-edicao" value={nomeEditado} minLength={2} maxLength={100} data-version-focus
                    required readOnly={workspace.reviewing} disabled={ocupado}
                    onChange={(event) => setNomeEditado(event.target.value)} />
                </div>
              ) : (
                <p>Excluir <strong>{workspace.original.name}</strong> (#{workspace.id})?
                  Categorias com bebidas vinculadas não podem ser excluídas.</p>
              )}
              {!workspace.reviewing && (
                <div className="ac-actions">
                  <button type="submit" className={"ac-button " + (workspace.mode === "edit" ? "ac-button-primary" : "ac-button-danger")}
                    data-version-focus={workspace.mode === "delete" || undefined}
                    disabled={ocupado || workspace.loading || !workspace.snapshot}>
                    {workspace.mode === "edit" ? "Salvar alterações" : "Confirmar exclusão"}
                  </button>
                </div>
              )}
            </form>
          )}
          {workspace.reviewing && !workspace.loading && (
            <div className="admin-version-actions">
              <button type="button" disabled={!!operacao} onClick={versions.review}>Consultar versão atual</button>
            </div>
          )}
          {workspace.latest && workspace.original && (
            <VersionReview editing={workspace.mode === "edit"} disabled={ocupado}
              fields={[{ key: "name", label: "Nome", original: workspace.original.name,
                draft: workspace.mode === "edit" ? nomeEditado.trim() : undefined, current: workspace.latest.data.name }]}
              acceptLabel={workspace.mode === "edit" ? "Aplicar revisão ao formulário" : "Revisar nova confirmação"}
              accept={(keep) => {
                if (!keep.has("name")) setNomeEditado(workspace.latest!.data.name);
                versions.accept(workspace.latest!);
                setError("");
              }}
              discard={workspace.mode === "edit" ? () => {
                setNomeEditado(workspace.latest!.data.name);
                versions.accept(workspace.latest!);
                setError("");
              } : undefined} />
          )}
          <div className="admin-version-actions">
            <button type="button" disabled={!!operacao} onClick={fecharOperacao}>Cancelar</button>
          </div>
        </AdminVersionPanel>
      )}

      <section className="ac-panel" aria-labelledby="ac-list-title">
        <div className="ac-list-heading">
          <h2 id="ac-list-title">Categorias cadastradas</h2>
          <span className="ac-count">{categorias.length} {categorias.length === 1 ? "categoria" : "categorias"}</span>
        </div>

        <div className="ac-field ac-search">
          <label htmlFor="ac-busca">Buscar categoria</label>
          <input
            id="ac-busca"
            type="search"
            value={busca}
            onChange={(e) => setBusca(e.target.value)}
            placeholder="Digite o nome da categoria..."
          />
        </div>

        {!data ? null : categorias.length === 0 ? (
          <p className="ac-empty">Nenhuma categoria cadastrada.</p>
        ) : categoriasFiltradas.length === 0 ? (
          <p className="ac-empty">Nenhuma categoria encontrada para essa busca.</p>
        ) : (
          <ul className="ac-list">
            {categoriasFiltradas.map((categoria) => (
              <li className="ac-item" key={categoria.id}>
                  <div className="ac-item-content">
                    <div className="ac-item-details">
                      <div className="ac-item-icon" aria-hidden="true">▦</div>
                      <div>
                        <strong>{categoria.name}</strong>
                        <span>Categoria #{categoria.id}</span>
                      </div>
                    </div>
                    <div className="ac-actions">
                      <button type="button" className="ac-button ac-button-secondary" onClick={() => abrir(categoria.id, "edit")} disabled={bloquearTroca}>
                        Editar
                      </button>
                      <button type="button" className="ac-button ac-button-danger" onClick={() => abrir(categoria.id, "delete")} disabled={bloquearTroca} aria-label={`Excluir ${categoria.name}`}>
                        {operacao?.tipo === "exclusao" && operacao.id === categoria.id ? "Excluindo..." : "Excluir"}
                      </button>
                    </div>
                  </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
