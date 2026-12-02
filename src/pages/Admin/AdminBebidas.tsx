import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";
import { useAdminMutation, useAdminQuery } from "./useAdminOperations";
import ProductImage from "../../components/ProductImage";
import { getCategorias, type Categoria } from "../../services/categoriasService";
import {
  criarBebida,
  recuperarBebida,
  getBebidas,
  getBebidaEdicao,
  uploadImagemBebida,
  atualizarBebida,
  excluirBebida,
  type Bebida,
  type BebidaEdicao,
  type CreateBebida,
} from "../../services/bebidasService";

import { AdminError, adminErrorMessage, needsVersionReview, type AdminRequest } from "../../services/adminRequest";
import { EXPIRED_RECEIPT } from "../../services/creationAttempt";
import type { EditSnapshot } from "../../services/adminSnapshot";
import { AdminVersionPanel, VersionReview, type VersionField } from "./AdminVersionPanel";
import { useEditSnapshot } from "./useEditSnapshot";
import "./AdminBebidas.css";
import { CreationRecovery } from "./CreationRecovery";
import { useCatalogCreation } from "./useCatalogCreation";

type Formulario = {
  name: string;
  price: string;
  quantity: string;
  categoryId: string;
  description: string;
};

const formularioVazio: Formulario = {
  name: "",
  price: "",
  quantity: "",
  categoryId: "",
  description: "",
};


const camposEdicao = {
  name: "Nome",
  price: "Preço (R$)",
  quantity: "Estoque",
  categoryId: "Categoria (ID)",
  description: "Descrição",
} satisfies Record<keyof Formulario, string>;

const chavesEdicao = Object.keys(camposEdicao) as (keyof Formulario)[];

function preencher(dados: Readonly<BebidaEdicao>): Formulario {
  return {
    name: dados.name,
    price: String(dados.price),
    quantity: String(dados.quantity),
    categoryId: String(dados.categoryId),
    description: dados.description ?? "",
  };
}

function valoresComparaveis(rascunho: Formulario, original: Readonly<BebidaEdicao>): Formulario {
  const valores = { ...rascunho, name: rascunho.name.trim(), description: rascunho.description.trim() };
  for (const chave of ["price", "quantity", "categoryId"] as const) {
    if (valores[chave] !== "" && Number.isFinite(Number(valores[chave]))) {
      valores[chave] = String(Number(valores[chave]));
    }
  }
  const base = preencher(original);
  for (const chave of chavesEdicao) {
    if (rascunho[chave] === base[chave]) valores[chave] = base[chave];
  }
  return valores;
}

function compararBebida(original: Readonly<BebidaEdicao>, atual: Readonly<BebidaEdicao>,
  rascunho?: Formulario, arquivo?: File | null) {
  const base = preencher(original);
  const atualizados = preencher(atual);
  const campos: VersionField[] = chavesEdicao.map((key) => ({
    key, label: camposEdicao[key], original: base[key], draft: rascunho?.[key], current: atualizados[key],
  }));
  campos.push({
    key: "imageUrl", label: "Imagem no catálogo", original: original.imageUrl ?? "", current: atual.imageUrl ?? "",
    draft: arquivo ? "Arquivo selecionado: " + arquivo.name : undefined,
  });
  return campos;
}

const limiteDescricao = 1000;
const listaVazia: Bebida[] = [];

const formatarMoeda = (valor: number) =>
  valor.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });

function validarFormulario(form: Formulario, categorias: Categoria[]): CreateBebida {
  const name = form.name.trim();
  const price = Number(form.price);
  const quantity = Number(form.quantity);
  const categoryId = Number(form.categoryId);

  if (name.length < 2 || name.length > 100) {
    throw new Error("O nome deve ter entre 2 e 100 caracteres.");
  }
  if (form.price.trim() === "" || !Number.isFinite(price) || price < 0.01 || price > 10000) {
    throw new Error("O preço deve estar entre R$ 0,01 e R$ 10.000.");
  }
  if (Math.round(price * 100) !== price * 100 && Math.abs(Math.round(price * 100) - price * 100) > 1e-7) {
    throw new Error("Informe o preço com no máximo duas casas decimais.");
  }
  if (form.quantity.trim() === "" || !Number.isInteger(quantity) || quantity < 0 || quantity > 100000) {
    throw new Error("A quantidade deve ser um inteiro entre 0 e 100.000.");
  }
  if (!Number.isInteger(categoryId) || !categorias.some((c) => c.id === categoryId)) {
    throw new Error("Selecione uma categoria válida.");
  }
  const description = form.description.trim();
  if (description.length > limiteDescricao) {
    throw new Error("A descrição deve ter no máximo 1000 caracteres.");
  }
  return { name, price, quantity, categoryId, description: description || null };
}

const tiposImagem = ["image/jpeg", "image/png", "image/webp"];

function validarImagem(arquivo: File) {
  if (!tiposImagem.includes(arquivo.type)) return "Selecione uma imagem JPG, PNG ou WebP.";
  if (arquivo.size === 0 || arquivo.size > 5 * 1024 * 1024) {
    return "A imagem deve ter mais de 0 bytes e no máximo 5 MB.";
  }
  return "";
}

function PreviewImagem({ arquivo }: { arquivo: File }) {
  const preview = useCallback((image: HTMLImageElement | null) => {
    if (!image) return;
    const url = URL.createObjectURL(arquivo);
    image.src = url;
    return () => URL.revokeObjectURL(url);
  }, [arquivo]);

  return <img ref={preview} alt="Prévia da imagem selecionada" />;
}

export default function AdminBebidas() {
  const consultaCategorias = useAdminQuery(getCategorias);
  const consultaBebidas = useAdminQuery(getBebidas);
  const categorias = consultaCategorias.data ?? [];
  const bebidas = consultaBebidas.data ?? listaVazia;
  const loading = consultaCategorias.loading || consultaBebidas.loading;
  const erroCarregamento = consultaBebidas.error || consultaCategorias.error;

  async function consultar(revisao: boolean) {
    const [listaOk, categoriasOk] = await Promise.all([
      revisao || consultaBebidas.error ? consultaBebidas.refresh() : true,
      consultaCategorias.error ? consultaCategorias.refresh() : true,
    ]);
    return listaOk && categoriasOk;
  }

  const {
    executar, reconciliar, operacao, pendenteRevisao, limparMensagens,
    error, success, setError, setSuccess, registrarErro, ocupado,
  } = useAdminMutation(consultar, loading);
  const [mostrarCadastro, setMostrarCadastro] = useState(false);
  const [cadastro, setCadastro] = useState<Formulario>(formularioVazio);
  const [imagemCadastro, setImagemCadastro] = useState<File | null>(null);
  const [edicao, setEdicao] = useState<Formulario>(formularioVazio);

  const versions = useEditSnapshot(getBebidaEdicao);
  const creation = useCatalogCreation("bebida", criarBebida, recuperarBebida);
  const { workspace } = versions;
  const [arquivoEdicao, setArquivoEdicao] = useState<File | null>(null);
  const bloquearTroca = ocupado || !!arquivoEdicao || !!workspace?.reviewing;
  const [busca, setBusca] = useState("");
  const [filtroCategoria, setFiltroCategoria] = useState("");
  const categoriaFiltrada = categorias.find((item) => String(item.id) === filtroCategoria)?.name;

  useEffect(() => {
    if (mostrarCadastro) document.getElementById("cadastro-nome")?.focus();
  }, [mostrarCadastro]);

  const bebidasFiltradas = useMemo(() => {
    const termo = busca.trim().toLocaleLowerCase("pt-BR");
    return bebidas.filter((bebida) =>
      bebida.name.toLocaleLowerCase("pt-BR").includes(termo) &&
      (!categoriaFiltrada || bebida.category === categoriaFiltrada)
    );
  }, [bebidas, busca, categoriaFiltrada]);


  function abrir(id: number, modo: "edit" | "delete" | "upload") {
    if (bloquearTroca) return;
    setMostrarCadastro(false);
    limparMensagens();
    void versions.open(id, modo, (atual) => setEdicao(preencher(atual)));
  }

  function fecharOperacao() {
    versions.close();
    setArquivoEdicao(null);
    document.getElementById("buscar-bebidas")?.focus();
  }

  function selecionarImagem(arquivo: File | null, selecionar: (arquivo: File | null) => void) {
    if (ocupado) return;
    const erro = arquivo ? validarImagem(arquivo) : "";
    if (!erro) selecionar(arquivo);
    setError(erro);
  }

  async function enviarImagem(snapshot: EditSnapshot<BebidaEdicao>, arquivo: File,
    request: AdminRequest, current: () => boolean, mensagem: string, onSent?: () => void) {
    try {
      await uploadImagemBebida(snapshot, arquivo, request);
    } catch (err) {
      if (!current()) return;
      if (needsVersionReview(err)) versions.requireReview();
      registrarErro(err);
      return;
    }
    if (!current()) return;
    onSent?.();
    fecharOperacao();
    setSuccess(mensagem);
  }

  async function prepararUpload(esperado: BebidaEdicao, arquivo: File | null, request: AdminRequest,
    current: () => boolean, confirmado: string, concluido: string, onSent?: () => void, reciboExpirado = false) {
    setArquivoEdicao(arquivo);
    await versions.consult({
      id: esperado.id, mode: "upload", original: esperado, loading: true, reviewing: true, confirmed: confirmado,
    }, async (snapshot) => {
      if (!current()) return;
      const mudou = chavesEdicao.some((chave) => esperado[chave] !== snapshot.data[chave]) ||
        esperado.imageUrl !== snapshot.data.imageUrl;
      if (mudou || reciboExpirado) {
        versions.showLatest(snapshot);
        setError(mudou ? "A bebida mudou após a gravação. Revise a versão atual antes de enviar a imagem."
          : "O comprovante expirou. Revise a versão atual da bebida antes de enviar a imagem.");
        return;
      }
      versions.accept(snapshot);
      if (arquivo) await enviarImagem(snapshot, arquivo, request, current, concluido, onSent);
    }, (error) => {
      if (current() && error instanceof AdminError && error.status === 404) {
        setError("O cadastro está confirmado, mas a bebida não está mais disponível para envio de imagem.");
      }
    });
  }

  function validar(formulario: Formulario) {
    try {
      return validarFormulario(formulario, categorias);
    } catch (err) {
      if (err instanceof Error) setError(err.message);
      return null;
    }
  }

  function cadastrar(recuperar: boolean) {
    return executar("cadastro", undefined, async (request, current) => {
      if (!recuperar && creation.blocked) return;
      const dados = recuperar ? null : validar(cadastro);
      if (!recuperar && !dados) return;
      const result = await creation.run(request, current, dados
        ? { payload: dados, imagePending: !!imagemCadastro } : undefined);
      if (!result || !current()) return;
      const { id, attempt, receiptExpired } = result;
      const confirmado = receiptExpired ? EXPIRED_RECEIPT : "Bebida cadastrada com sucesso.";
      setCadastro(formularioVazio);
      setImagemCadastro(null);
      setMostrarCadastro(false);

      if (imagemCadastro && attempt.imagePending) {
        await prepararUpload({ ...attempt.payload, id, description: attempt.payload.description ?? null, imageUrl: null },
          imagemCadastro, request, current, confirmado, "Bebida e imagem cadastradas com sucesso!",
          creation.forget, receiptExpired);
      } else {
        if (!receiptExpired || !attempt.imagePending) setSuccess(receiptExpired ? confirmado : "Bebida cadastrada com sucesso!");
        if (recuperar) {
          try {
            await getBebidaEdicao(id, request);
          } catch (error) {
            if (!current()) return;
            if (error instanceof AdminError && error.status === 404) {
              if (receiptExpired) setSuccess(confirmado);
              setError("O cadastro está confirmado, mas a bebida não está mais disponível.");
              if (attempt.imagePending) creation.forget();
            } else {
              setError("Não foi possível consultar a bebida atual. " + adminErrorMessage(error));
            }
          }
        }
      }
      if (current()) await consultaBebidas.refresh();
    });
  }

  function handleCadastrar(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void cadastrar(false);
  }

  const cadastroConfirmado = creation.state.phase === "confirmed" && creation.state.attempt.imagePending
    ? creation.state : null;
  const revisarDadosEsperados = workspace?.mode === "upload" && workspace.id === cadastroConfirmado?.id &&
    !!cadastroConfirmado.receiptExpired && !workspace.snapshot;

  function retomarImagem() {
    if (!cadastroConfirmado) return;
    const { attempt, id, receiptExpired } = cadastroConfirmado;
    void executar("upload", id, (request, current) => prepararUpload(
      { ...attempt.payload, id, description: attempt.payload.description ?? null, imageUrl: null },
      null, request, current, receiptExpired ? EXPIRED_RECEIPT : "Bebida cadastrada com sucesso.",
      "Imagem enviada com sucesso!", undefined, receiptExpired,
    ));
  }

  function salvarOperacao(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspace?.snapshot || workspace.reviewing || workspace.loading) return;
    const { id, mode, snapshot } = workspace;
    return executar(mode, id, async (request, current) => {
      try {
        if (mode === "edit") {
          const dados = validar(edicao);
          if (!dados) return;
          if (edicao.description === (snapshot.data.description ?? "")) dados.description = snapshot.data.description;
          await atualizarBebida(snapshot, dados, request);
          if (!current()) return;
          if (arquivoEdicao) {
            await prepararUpload({
              ...snapshot.data, ...dados, description: dados.description ?? null,
            }, arquivoEdicao, request, current, "Dados da bebida atualizados com sucesso.",
              "Dados da bebida e imagem atualizados com sucesso!");
          } else {
            fecharOperacao();
            setSuccess("Bebida atualizada com sucesso!");
          }
          if (current()) await consultaBebidas.refresh();
        } else if (mode === "delete") {
          await excluirBebida(snapshot, request);
          if (!current()) return;
          consultaBebidas.setData((lista) => lista?.filter((item) => item.id !== id));
          fecharOperacao();
          setSuccess("Bebida excluída com sucesso!");
        } else if (arquivoEdicao) {
          await enviarImagem(snapshot, arquivoEdicao, request, current, "Imagem enviada com sucesso!",
            cadastroConfirmado?.id === id ? creation.forget : undefined);
          if (current()) await consultaBebidas.refresh();
        }
      } catch (err) {
        if (current() && needsVersionReview(err)) versions.requireReview();
        throw err;
      }
    });
  }

  function aplicarRevisao(keep: Set<string>, descartar = false) {
    const atual = workspace?.latest;
    if (!atual) return;
    if (workspace.mode === "edit") {
      const revisado = preencher(atual.data);
      for (const chave of chavesEdicao) {
        if (keep.has(chave)) revisado[chave] = edicao[chave];
      }
      setEdicao(revisado);
      if (descartar || (arquivoEdicao && workspace.original?.imageUrl !== atual.data.imageUrl && !keep.has("imageUrl"))) {
        setArquivoEdicao(null);
      }
    }
    versions.accept(atual);
    setError("");
  }

  function camposFormulario(form: Formulario, setForm: (form: Formulario) => void, prefixo: string, bloqueado = ocupado) {
    return (
      <div className="bebidas-form-grid">
        <label className="bebidas-field bebidas-field-wide" htmlFor={`${prefixo}-nome`}>
          <span>Nome da bebida</span>
          <input id={`${prefixo}-nome`} type="text" value={form.name}
            data-version-focus onChange={(e) => setForm({ ...form, name: e.target.value })}
            minLength={2} maxLength={100} required disabled={bloqueado} placeholder="Ex.: Coca-Cola 2L" />
        </label>
        <label className="bebidas-field" htmlFor={`${prefixo}-preco`}>
          <span>Preço (R$)</span>
          <input id={`${prefixo}-preco`} type="number" min="0.01" max="10000" step="0.01"
            value={form.price} onChange={(e) => setForm({ ...form, price: e.target.value })}
            required disabled={bloqueado} placeholder="12.90" />
        </label>
        <label className="bebidas-field" htmlFor={`${prefixo}-quantidade`}>
          <span>Quantidade em estoque</span>
          <input id={`${prefixo}-quantidade`} type="number" min="0" max="100000" step="1"
            value={form.quantity} onChange={(e) => setForm({ ...form, quantity: e.target.value })}
            required disabled={bloqueado} placeholder="100" />
        </label>
        <label className="bebidas-field bebidas-field-wide" htmlFor={`${prefixo}-categoria`}>
          <span>Categoria</span>
          <select id={`${prefixo}-categoria`} value={form.categoryId}
            onChange={(e) => setForm({ ...form, categoryId: e.target.value })}
            required disabled={bloqueado}>
            <option value="">Selecione uma categoria</option>
            {form.categoryId && !categorias.some((categoria) => String(categoria.id) === form.categoryId) &&
              <option value={form.categoryId}>Categoria #{form.categoryId}</option>}
            {categorias.map((categoria) => (
              <option key={categoria.id} value={categoria.id}>{categoria.name}</option>
            ))}
          </select>
        </label>
        <label className="bebidas-field bebidas-field-wide" htmlFor={`${prefixo}-descricao`}>
          <span>Descrição (opcional, até 1000 caracteres)</span>
          <textarea
            id={`${prefixo}-descricao`}
            rows={4}
            maxLength={limiteDescricao}
            value={form.description}
            onChange={(e) => setForm({ ...form, description: e.target.value })}
            disabled={bloqueado}
          />
        </label>
      </div>
    );
  }

  return (
    <div className="bebidas-page">
      <header className="bebidas-page-header">
        <div>
          <h1>Gerenciar bebidas</h1>
          <p>Cadastre e organize os produtos da distribuidora.</p>
        </div>
        <button className="bebidas-btn bebidas-btn-primary" type="button" id="nova-bebida" aria-expanded={mostrarCadastro}
          disabled={bloquearTroca || creation.blocked || categorias.length === 0}
          onClick={() => {
            if (mostrarCadastro) {
              setMostrarCadastro(false);
            } else {
              versions.close();
              setMostrarCadastro(true);
            }
            limparMensagens();
          }}>
          {mostrarCadastro ? "Fechar cadastro" : "+ Nova bebida"}
        </button>
      </header>

      {error && <p className="bebidas-alert bebidas-alert-error" role="alert">{error}</p>}
      {success && <p className="bebidas-alert bebidas-alert-success" role="status">{success}</p>}
      {erroCarregamento && <p className="bebidas-alert bebidas-alert-error" role="alert">Falha ao atualizar a listagem. {erroCarregamento}</p>}
      {(erroCarregamento || pendenteRevisao) && (
        <button type="button" className="bebidas-btn bebidas-btn-secondary" disabled={loading || !!operacao}
          onClick={reconciliar}>Consultar dados atualizados</button>
      )}
      {operacao && <p role="status">Processando operação…</p>}
      {loading && <p role="status">Carregando produtos e categorias...</p>}
      <CreationRecovery {...creation} busy={ocupado || (!!cadastroConfirmado && bloquearTroca)} recover={() => void cadastrar(true)}
        refresh={consultaBebidas.refresh}
        resumeImage={cadastroConfirmado && !(workspace?.mode === "upload" && workspace.id === cadastroConfirmado.id)
          ? retomarImagem : undefined} />

      {!loading && !erroCarregamento && categorias.length === 0 && (
        <p className="bebidas-alert bebidas-alert-error">Cadastre uma categoria antes de adicionar bebidas.</p>
      )}

      {mostrarCadastro && (
        <section className="bebidas-panel" aria-label="Cadastrar nova bebida">
          <h2>Nova bebida</h2>
          <form onSubmit={handleCadastrar} onKeyDown={(e) => {
            if (e.key === "Escape" && !ocupado) {
              setMostrarCadastro(false);
              document.getElementById("nova-bebida")?.focus();
            }
          }}>
            {camposFormulario(cadastro, setCadastro, "cadastro", ocupado || creation.blocked)}

              <div className="bebidas-cadastro-imagem">
                <label
                  className="bebidas-field"
                  htmlFor="imagem-cadastro"
                >
                  <span>Imagem do produto (opcional)</span>

                  <input
                    id="imagem-cadastro"
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={ocupado || creation.blocked}
                    onChange={(e) => {
                      const arquivo = e.target.files?.[0] ?? null;
                      selecionarImagem(arquivo, setImagemCadastro);
                      e.target.value = "";
                    }}
                  />
                </label>

                {imagemCadastro && (
                  <div className="bebidas-cadastro-preview">
                    <PreviewImagem arquivo={imagemCadastro} />

                    <button
                      type="button"
                      className="bebidas-btn bebidas-btn-secondary"
                      disabled={ocupado || creation.blocked}
                      onClick={() => selecionarImagem(null, setImagemCadastro)}
                    >
                      Remover imagem
                    </button>
                  </div>
                )}

                {imagemCadastro && (
                  <p className="bebidas-imagem-nome">
                    Arquivo: {imagemCadastro.name}
                  </p>
                )}
              </div>

            <div className="bebidas-actions">
              <button className="bebidas-btn bebidas-btn-primary" type="submit" disabled={ocupado || creation.blocked}>
                {operacao?.tipo === "cadastro"
                  ? "Processando cadastro..."
                  : "Cadastrar bebida"}
              </button>
              <button className="bebidas-btn bebidas-btn-secondary" type="button" disabled={ocupado}
                onClick={() => { setMostrarCadastro(false); document.getElementById("nova-bebida")?.focus(); }}>Cancelar</button>
            </div>
          </form>
        </section>
      )}


      {workspace && (
        <AdminVersionPanel key={workspace.mode + workspace.id}
          title={workspace.mode === "edit" ? "Editar bebida" : workspace.mode === "delete" ? "Excluir bebida" : "Enviar imagem"}
          ready={!!workspace.snapshot && !workspace.loading && !workspace.reviewing && !ocupado}
          close={() => { if (!operacao && !arquivoEdicao) fecharOperacao(); }}>
          {workspace.loading && <p role="status">Carregando dados de edição…</p>}
          {workspace.confirmed && <p role="status">{workspace.confirmed} O envio da imagem ainda não foi confirmado.</p>}
          {workspace.error && <p className="bebidas-alert bebidas-alert-error" role="alert">{workspace.error}</p>}
          {!workspace.loading && !workspace.original && (
            <div className="admin-version-actions">
              <button type="button" disabled={ocupado} onClick={() => abrir(workspace.id, workspace.mode)}>Tentar novamente</button>
            </div>
          )}
          {workspace.original && (
            <form onSubmit={salvarOperacao}>
              {workspace.mode === "edit" ? camposFormulario(edicao, setEdicao, "editar", ocupado || workspace.reviewing) : (
                <p>{revisarDadosEsperados && "Dados esperados do cadastro: "}
                  <strong>{workspace.original.name}</strong> (#{workspace.id}) · {formatarMoeda(workspace.original.price)}
                  {" · "}{workspace.original.quantity} em estoque · Categoria #{workspace.original.categoryId}
                  {workspace.original.description && <> · {workspace.original.description}</>}</p>
              )}
              {workspace.original.imageUrl && (
                <div className="bebidas-product-image">
                  <ProductImage src={workspace.original.imageUrl} alt="Imagem da versão apresentada" profile="admin" placeholder="Sem imagem" />
                </div>
              )}
              {workspace.mode !== "delete" && (
                <div className="bebidas-cadastro-imagem">
                  <label className="bebidas-field">
                    <span>Selecionar imagem</span>
                    <input type="file" accept="image/jpeg,image/png,image/webp"
                      data-version-focus={workspace.mode === "upload" || undefined}
                      disabled={ocupado || workspace.reviewing}
                      onChange={(event) => {
                        selecionarImagem(event.target.files?.[0] ?? null, setArquivoEdicao);
                        event.target.value = "";
                      }} />
                  </label>
                  {arquivoEdicao && (
                    <div className="bebidas-cadastro-preview">
                      <PreviewImagem arquivo={arquivoEdicao} />
                      <span>{arquivoEdicao.name}</span>
                      <button type="button" className="bebidas-btn bebidas-btn-secondary" disabled={!!operacao}
                        onClick={() => selecionarImagem(null, setArquivoEdicao)}>Remover seleção</button>
                    </div>
                  )}
                </div>
              )}
              {!workspace.reviewing && (
                <div className="bebidas-actions">
                  <button type="submit"
                    data-version-focus={workspace.mode === "delete" || undefined}
                    className={"bebidas-btn " + (workspace.mode === "delete" ? "bebidas-btn-danger" : "bebidas-btn-primary")}
                    disabled={ocupado || workspace.loading || !workspace.snapshot || (workspace.mode === "upload" && !arquivoEdicao)}>
                    {workspace.mode === "edit" ? (arquivoEdicao ? "Salvar alterações e enviar imagem" : "Salvar alterações")
                      : workspace.mode === "delete" ? "Confirmar exclusão" : "Enviar imagem"}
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
              originalLabel={revisarDadosEsperados ? "Esperado no cadastro" : undefined}
              fields={compararBebida(workspace.original, workspace.latest.data,
                workspace.mode === "edit" ? valoresComparaveis(edicao, workspace.original) : undefined,
                workspace.mode === "edit" ? arquivoEdicao : undefined)}
              acceptLabel={workspace.mode === "edit" ? "Aplicar revisão ao formulário"
                : workspace.mode === "delete" ? "Revisar nova confirmação" : "Usar versão atual para o envio"}
              accept={aplicarRevisao}
              discard={workspace.mode === "edit" ? () => aplicarRevisao(new Set(), true) : undefined} />
          )}
          <div className="admin-version-actions">
            <button type="button" disabled={!!operacao} onClick={fecharOperacao}>
              {arquivoEdicao ? "Fechar e descartar imagem selecionada" : "Cancelar"}
            </button>
          </div>
        </AdminVersionPanel>
      )}

      {consultaBebidas.data && (
        <section className="bebidas-panel" aria-label="Bebidas cadastradas">
          <div className="bebidas-list-heading">
            <div>
              <h2>Produtos cadastrados</h2>
              <p>{bebidas.length} {bebidas.length === 1 ? "produto" : "produtos"} no catálogo</p>
            </div>
            <span className="bebidas-count">{bebidasFiltradas.length} exibidos</span>
          </div>

          <div className="bebidas-filters">
            <label className="bebidas-field" htmlFor="buscar-bebidas">
              <span>Buscar por nome</span>
              <input id="buscar-bebidas" type="search" placeholder="Ex.: Coca-Cola"
                value={busca} onChange={(e) => setBusca(e.target.value)} />
            </label>
            <label className="bebidas-field" htmlFor="filtrar-categoria">
              <span>Categoria</span>
              <select id="filtrar-categoria" value={categorias.some((item) => String(item.id) === filtroCategoria) ? filtroCategoria : ""}
                onChange={(e) => setFiltroCategoria(e.target.value)}>
                <option value="">Todas as categorias</option>
                {categorias.map((categoria) => (
                  <option key={categoria.id} value={categoria.id}>{categoria.name}</option>
                ))}
              </select>
            </label>
          </div>

          {bebidas.length === 0 ? (
            <p className="bebidas-empty">Nenhuma bebida cadastrada ainda.</p>
          ) : bebidasFiltradas.length === 0 ? (
            <p className="bebidas-empty">Nenhum produto encontrado para os filtros selecionados.</p>
          ) : (
            <div className="bebidas-list">
              {bebidasFiltradas.map((bebida) => (
                <article className="bebidas-product" key={bebida.id}>
                  <div className="bebidas-product-top">
                    <div className="bebidas-product-image">
                      <ProductImage src={bebida.imageUrl} alt={bebida.name} profile="admin" placeholder="Sem imagem" />
                    </div>
                    <div className="bebidas-product-info">
                      <h3>{bebida.name}</h3>
                      <span className="bebidas-category">{bebida.category}</span>
                      <strong className="bebidas-price">{formatarMoeda(bebida.price)}</strong>
                      <span className={bebida.quantity === 0 ? "bebidas-stock bebidas-stock-empty" : "bebidas-stock"}>
                        {bebida.quantity === 0 ? "Sem estoque" : `${bebida.quantity} unidades em estoque`}
                      </span>
                    </div>
                    <div className="bebidas-product-actions">
                      <button type="button" className="bebidas-btn bebidas-btn-secondary"
                        id={`editar-bebida-${bebida.id}`} onClick={() => abrir(bebida.id, "edit")} disabled={bloquearTroca}>
                        Editar
                      </button>
                      <button type="button" className="bebidas-btn bebidas-btn-danger"
                        onClick={() => abrir(bebida.id, "delete")} disabled={bloquearTroca} aria-label={`Excluir ${bebida.name}`}>
                        Excluir
                      </button>
                    </div>
                  </div>


                  <div className="bebidas-upload">
                    <button className="bebidas-btn bebidas-btn-secondary" type="button"
                      disabled={bloquearTroca} onClick={() => abrir(bebida.id, "upload")}>
                      {bebida.imageUrl ? "Substituir imagem" : "Adicionar imagem"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
