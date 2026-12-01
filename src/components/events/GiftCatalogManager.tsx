"use client";

import { useEffect, useRef, useState } from "react";
import type { CatalogItem, CatalogOperation, CatalogState, CatalogVersion } from "@/lib/edition/gifts/catalog-manager-contract";
import { mutateGiftCatalogAction, readGiftCatalogAction, uploadGiftCatalogPhotoAction } from "@/lib/events/actions/gift-catalog.actions";

const field = "w-full rounded border border-admin-gold/35 bg-black/30 px-3 py-2 text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-admin-gold";
const button = "rounded border border-admin-gold/50 px-3 py-2 text-sm text-brand-gold-light hover:bg-admin-gold/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-admin-gold disabled:opacity-45";
const emptyStock = { familyApproved: false, approvedQuantity: null, specificationsComplete: false, childSafetyValidated: false, enabled: false };

function newGift(name: string, categoryId: string, position: number): CatalogItem {
  return {
    id: crypto.randomUUID(), categoryId, name, description: "", position, visible: false,
    imageRef: null, imageAlt: "", confirmationPending: false, familyEvidence: null,
    replacesItemId: null, stock: null, liveStock: emptyStock,
  };
}

function move<T extends { id: string; position: number }>(rows: T[], id: string, direction: number): T[] {
  const ordered = [...rows].sort((a, b) => a.position - b.position);
  const from = ordered.findIndex((row) => row.id === id);
  const to = from + direction;
  if (from < 0 || to < 0 || to >= ordered.length) return rows;
  [ordered[from], ordered[to]] = [ordered[to], ordered[from]];
  return ordered.map((row, position) => ({ ...row, position }));
}

export default function GiftCatalogManager({ eventId }: { eventId: string }) {
  const [state, setState] = useState<CatalogState | null>(null);
  const [draft, setDraft] = useState<CatalogVersion | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState(false);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("all");
  const [editingId, setEditingId] = useState<string | null>(null);
  const editorHeading = useRef<HTMLHeadingElement>(null);
  const [selection, setSelection] = useState<string[]>([]);
  const [categoryId, setCategoryId] = useState("");
  const [categoryName, setCategoryName] = useState("");
  const [evidence, setEvidence] = useState("");
  const [batch, setBatch] = useState("");
  const [photoPreviews, setPhotoPreviews] = useState<Record<string, string>>({});
  const [preview, setPreview] = useState(false);

  useEffect(() => {
    if (editingId) editorHeading.current?.focus();
  }, [editingId]);

  function apply(snapshot: CatalogState) {
    setState(snapshot);
    setDraft(snapshot.draft);
    setPhotoPreviews(snapshot.photoPreviews ?? {});
    setDirty(false);
    setSelection([]);
  }

  async function request(command?: CatalogOperation) {
    setBusy(true);
    setMessage("");
    setError(false);
    try {
      const result = command ? await mutateGiftCatalogAction(eventId, command) : await readGiftCatalogAction(eventId);
      if (!result.success) throw new Error(result.error);
      apply(result.data);
      setMessage(command ? "Operação concluída." : "");
    } catch (failure) {
      setError(true);
      setMessage(failure instanceof Error ? failure.message : "Não foi possível carregar o catálogo.");
    } finally {
      setBusy(false);
    }
  }

  function update(next: CatalogVersion) {
    setDraft(next);
    setDirty(true);
  }

  function updateItem(id: string, patch: Partial<CatalogItem>) {
    if (draft) update({ ...draft, items: draft.items.map((item) => item.id === id ? { ...item, ...patch } : item) });
  }

  async function upload(id: string, photo?: File) {
    if (!photo) return;
    setBusy(true);
    setError(false);
    try {
      const data = new FormData();
      data.append("photo", photo);
      const result = await uploadGiftCatalogPhotoAction(eventId, data);
      if (!result.success) throw new Error(result.error);
      if (!result.data.imageRef) throw new Error(result.data.photoError);
      updateItem(id, { imageRef: result.data.imageRef });
      const previewUrl = result.data.previewUrl;
      setPhotoPreviews((previous) => ({ ...previous, [id]: previewUrl }));
      setMessage("Fotografia recebida. Adicione a descrição alternativa e guarde o rascunho.");
    } catch (failure) {
      setMessage(failure instanceof Error ? failure.message : "Não foi possível enviar a fotografia.");
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  const categories = draft?.categories ?? [];
  const activeCategory = categories.some((category) => category.id === categoryId) ? categoryId : categories[0]?.id;
  const editing = draft?.items.find((item) => item.id === editingId);
  const revision = draft ? { versionId: draft.id, revision: draft.revision } : null;
  const normalizedQuery = query.trim().toLocaleLowerCase("pt");
  const visibleItems = draft?.items.filter((item) => {
    const category = categories.find((entry) => entry.id === item.categoryId);
    const stock = item.stock ?? item.liveStock;
    return `${item.name} ${category?.title ?? ""}`.toLocaleLowerCase("pt").includes(normalizedQuery) &&
      (filter === "all" || (filter === "visible" && item.visible) ||
        (filter === "pending" && (!stock.familyApproved || item.confirmationPending)) ||
        (filter === "archived" && !item.visible));
  }) ?? [];
  const previewDoc = draft ?? state?.published;
  const nextVisibleCount = draft?.items.filter((item) => item.visible).length ?? 0;
  const currentVisibleCount = state?.published?.items.filter((item) => item.visible).length ?? 0;

  return (
    <section className="admin-card mb-5 space-y-4 p-4 text-white sm:p-6" aria-labelledby="gift-catalog-title">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="font-mono text-xs uppercase tracking-widest text-brand-gold-light">HAXR Signature</p>
          <h2 id="gift-catalog-title" className="mt-1 text-2xl text-white">Gestor do catálogo de presentes</h2>
          <p className="mt-2 text-sm text-white/75">Prepare a próxima edição do catálogo e confirme-a antes de publicar.</p>
        </div>
        {!state && <button type="button" className={button} disabled={busy} onClick={() => void request()}>{busy ? "A carregar…" : "Abrir gestor"}</button>}
      </header>
      {message && <p role={error ? "alert" : "status"} className={error ? "text-sm text-red-200" : "text-sm text-white"}>{message}</p>}
      {state && <p className="text-sm text-white/75">Catálogo publicado · {currentVisibleCount} presentes</p>}
      {state && !draft && <button type="button" className={button} disabled={busy} onClick={() => void request({ operation: "open" })}>Criar rascunho</button>}
      {draft && revision && <fieldset disabled={busy} className="min-w-0 space-y-5">
        <legend className="mb-3 text-brand-gold-light">{dirty ? "Rascunho · alterações por gravar" : `Rascunho · revisão ${draft.revision}`}</legend>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button} disabled={!dirty} onClick={() => void request({ operation: "save", ...revision, document: draft })}>Guardar rascunho</button>
          <button type="button" className={button} onClick={() => setPreview(!preview)} aria-expanded={preview}>Pré-visualizar</button>
          <button type="button" className={button} disabled={dirty || !state?.canPublish || nextVisibleCount === 0} onClick={() => {
            const summary = currentVisibleCount > nextVisibleCount
              ? `A revisão passará de ${currentVisibleCount} para ${nextVisibleCount} presentes visíveis. Confirmar publicação?`
              : `Publicar ${nextVisibleCount} presentes na revisão editorial?`;
            if (window.confirm(summary)) void request({ operation: "publish", ...revision });
          }}>Publicar revisão</button>
          <button type="button" className={button} onClick={() => {
            if (window.confirm("Descartar este rascunho?")) void request({ operation: "discard", ...revision });
          }}>Descartar rascunho</button>
          <button type="button" className={button} onClick={() => {
            if (!dirty || window.confirm("Recarregar e perder as alterações por gravar?")) void request();
          }}>Recarregar</button>
        </div>
        {nextVisibleCount === 0 && <p className="text-sm text-white/75">Torne pelo menos um presente visível para publicar a revisão.</p>}
        <details className="rounded border border-white/20 p-3">
          <summary className="cursor-pointer text-brand-gold-light">Categorias · {categories.length}</summary>
          <ul className="my-3 space-y-2">
            {categories.map((category) => <li key={category.id} className="flex flex-wrap items-center gap-2">
              <input className={`${field} max-w-xs`} aria-label={`Nome de ${category.title}`} value={category.title} onChange={(event) =>
                update({ ...draft, categories: categories.map((row) => row.id === category.id ? { ...row, title: event.target.value } : row) })} />
              <button type="button" className={button} aria-label={`Subir ${category.title}`} onClick={() => update({ ...draft, categories: move(categories, category.id, -1) })}>↑</button>
              <button type="button" className={button} aria-label={`Descer ${category.title}`} onClick={() => update({ ...draft, categories: move(categories, category.id, 1) })}>↓</button>
              <button type="button" className={button} disabled={draft.items.some((item) => item.categoryId === category.id)} onClick={() => update({ ...draft, categories: categories.filter((row) => row.id !== category.id) })}>Retirar categoria vazia</button>
            </li>)}
          </ul>
          <div className="flex flex-wrap gap-2">
            <input className={`${field} max-w-xs`} aria-label="Nova categoria" maxLength={120} value={categoryName} onChange={(event) => setCategoryName(event.target.value)} />
            <button type="button" className={button} disabled={!categoryName.trim()} onClick={() => {
              const id = crypto.randomUUID();
              update({ ...draft, categories: [...categories, { id, title: categoryName.trim(), lead: "", position: categories.length }] });
              setCategoryName("");
              setCategoryId(id);
            }}>Adicionar categoria</button>
          </div>
        </details>
        <div className="grid gap-3 sm:grid-cols-3">
          <label className="space-y-1">Categoria para adicionar<select className={field} value={activeCategory ?? ""} onChange={(event) => setCategoryId(event.target.value)}>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.title}</option>)}
          </select></label>
          <label className="space-y-1">Pesquisar<input className={field} value={query} onChange={(event) => setQuery(event.target.value)} /></label>
          <label className="space-y-1">Estado<select className={field} value={filter} onChange={(event) => setFilter(event.target.value)}>
            <option value="all">Todos</option><option value="visible">Visíveis</option><option value="pending">Por aprovar</option><option value="archived">Ocultos</option>
          </select></label>
        </div>
        <button type="button" className={button} disabled={!activeCategory} onClick={() => {
          if (!activeCategory) return;
          const item = newGift("", activeCategory, draft.items.length);
          update({ ...draft, items: [...draft.items, item] });
          setEditingId(item.id);
        }}>Novo presente</button>
        <details className="rounded border border-white/20 p-3">
          <summary className="cursor-pointer text-brand-gold-light">Importação e aprovação em lote</summary>
          <label className="mt-3 block">Lista de presentes, um por linha<textarea className={field} rows={3} value={batch} onChange={(event) => setBatch(event.target.value)} /></label>
          <label className="mt-3 block">Referência da aprovação familiar<input className={field} maxLength={350} value={evidence} onChange={(event) => setEvidence(event.target.value)} /></label>
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className={button} disabled={!activeCategory || !batch.trim()} onClick={() => {
              if (!activeCategory) return;
              const names = [...new Set(batch.split(/\r?\n/).map((line) => line.trim()).filter(Boolean))];
              const additions = names.map((name, index) => newGift(name, activeCategory, draft.items.length + index));
              update({ ...draft, items: [...draft.items, ...additions] });
              setSelection(additions.map((item) => item.id));
              setBatch("");
            }}>Importar para rascunho</button>
            <button type="button" className={button} disabled={!selection.length || !evidence.trim()} onClick={() => {
              if (!window.confirm(`Registar a aprovação familiar para ${selection.length} presentes seleccionados?`)) return;
              update({ ...draft, items: draft.items.map((item) => selection.includes(item.id) && !(item.stock ?? item.liveStock).familyApproved ? {
                ...item, familyEvidence: evidence.trim(), confirmationPending: false,
                stock: { ...(item.stock ?? item.liveStock), familyApproved: true },
              } : item) });
            }}>Aprovar selecção ({selection.length})</button>
          </div>
        </details>
        <ul className="max-h-[26rem] divide-y divide-white/15 overflow-y-auto rounded border border-white/20">
          {visibleItems.map((item) => <li key={item.id} className="flex flex-wrap items-center gap-2 p-2 text-sm">
            <input type="checkbox" aria-label={`Seleccionar ${item.name || "novo presente"}`} checked={selection.includes(item.id)} onChange={(event) => setSelection(event.target.checked ? [...selection, item.id] : selection.filter((id) => id !== item.id))} />
            <button type="button" className="min-w-28 flex-1 text-left text-white focus-visible:outline focus-visible:outline-admin-gold" onClick={() => setEditingId(item.id)}>{item.name || "Novo presente"}</button>
            <span className="text-white/75">{item.visible ? "Visível" : "Oculto"} · {(item.stock ?? item.liveStock).familyApproved ? "Aprovado" : "Por aprovar"}</span>
            <button type="button" className={button} aria-label={`Subir ${item.name}`} onClick={() => update({ ...draft, items: move(draft.items, item.id, -1) })}>↑</button>
            <button type="button" className={button} aria-label={`Descer ${item.name}`} onClick={() => update({ ...draft, items: move(draft.items, item.id, 1) })}>↓</button>
          </li>)}
        </ul>
        {visibleItems.length === 0 && <p className="text-sm text-white/75">Nenhum presente corresponde à selecção.</p>}
        {editing && <div className="grid gap-3 rounded border border-admin-gold/35 p-4 sm:grid-cols-2">
          <h3 ref={editorHeading} tabIndex={-1} className="text-lg text-brand-gold-light sm:col-span-2">Editar presente</h3>
          <label>Nome<input className={field} maxLength={160} value={editing.name} onChange={(event) => updateItem(editing.id, { name: event.target.value })} /></label>
          <label>Categoria<select className={field} value={editing.categoryId} onChange={(event) => updateItem(editing.id, { categoryId: event.target.value })}>
            {categories.map((category) => <option key={category.id} value={category.id}>{category.title}</option>)}
          </select></label>
          <label className="sm:col-span-2">Descrição<textarea className={field} maxLength={1000} value={editing.description} onChange={(event) => updateItem(editing.id, { description: event.target.value })} /></label>
          <label>Evidência familiar<input className={field} maxLength={350} value={editing.familyEvidence ?? ""} onChange={(event) => updateItem(editing.id, { familyEvidence: event.target.value || null })} /></label>
          <label>Quantidade autorizada<input type="number" min={1} step={1} className={field} value={(editing.stock ?? editing.liveStock).approvedQuantity ?? ""} onChange={(event) => updateItem(editing.id, {
            stock: { ...(editing.stock ?? editing.liveStock), approvedQuantity: event.target.value === "" ? null : Number(event.target.value) },
          })} /></label>
          <div className="space-y-2 sm:col-span-2">
            <label className="flex gap-2"><input type="checkbox" checked={editing.visible} disabled={editing.confirmationPending} onChange={(event) => updateItem(editing.id, { visible: event.target.checked })} />Visível no catálogo publicado</label>
            <label className="flex gap-2"><input type="checkbox" checked={editing.confirmationPending} onChange={(event) => updateItem(editing.id, { confirmationPending: event.target.checked, visible: false })} />Confirmação familiar pendente</label>
            {([
              ["familyApproved", "Aprovação familiar registada"],
              ["specificationsComplete", "Especificações verificadas quando aplicáveis"],
              ["childSafetyValidated", "Segurança infantil verificada quando aplicável"],
              ["enabled", "Disponível para reserva quando a funcionalidade estiver aberta"],
            ] as const).map(([key, label]) => <label key={key} className="flex gap-2"><input type="checkbox" checked={(editing.stock ?? editing.liveStock)[key]} onChange={(event) =>
              updateItem(editing.id, { stock: { ...(editing.stock ?? editing.liveStock), [key]: event.target.checked } })} />{label}</label>)}
          </div>
          <label>Fotografia de referência<input className={field} type="file" accept="image/jpeg,image/png,image/webp" onChange={(event) => void upload(editing.id, event.target.files?.[0])} /></label>
          <label>Descrição alternativa<input className={field} maxLength={160} value={editing.imageAlt} onChange={(event) => updateItem(editing.id, { imageAlt: event.target.value })} /></label>
          <div className="flex flex-wrap gap-2 sm:col-span-2">
            {editing.imageRef && <button type="button" className={button} onClick={() => updateItem(editing.id, { imageRef: null, imageAlt: "" })}>Retirar fotografia</button>}
            {(["Duplicar", "Substituir"] as const).map((operation) => <button key={operation} type="button" className={button} onClick={() => {
              const replacement = operation === "Substituir";
              if (replacement && !window.confirm("Preparar um substituto? A publicação verifica as reservas do artigo original.")) return;
              const copy = { ...newGift(`${editing.name} · ${replacement ? "Substituto" : "Cópia"}`, editing.categoryId, draft.items.length),
                description: editing.description, replacesItemId: replacement ? editing.id : null };
              update({ ...draft, items: [...draft.items.map((item) => replacement && item.id === editing.id ? { ...item, visible: false, stock: null } : item), copy] });
              setEditingId(copy.id);
            }}>{operation}</button>)}
            <button type="button" className={button} onClick={() => updateItem(editing.id, { visible: false, stock: null })}>Arquivar da próxima revisão</button>
            <button type="button" className={button} onClick={() => setEditingId(null)}>Fechar edição</button>
          </div>
        </div>}
      </fieldset>}
      {preview && previewDoc && <section aria-label="Pré-visualização da revisão" className="rounded bg-[#f5e8dd] p-4 text-[#442f2e]">
        <h3 className="mb-3 font-serif text-2xl">Pré-visualização dos presentes</h3>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {previewDoc.items.filter((item) => item.visible).map((item) => <article key={item.id} className="rounded border border-[#9e7376] p-3">
            {item.imageRef && photoPreviews[item.id] && (
              // Signed private URL is intentionally served by R2.
              // eslint-disable-next-line @next/next/no-img-element
              <img className="mb-2 aspect-square w-full rounded object-cover" src={photoPreviews[item.id]} alt={item.imageAlt} />
            )}
            <h4 className="font-serif text-lg">{item.name}</h4><p className="text-sm">{item.description}</p>
          </article>)}
        </div>
      </section>}
      {state && <details className="rounded border border-white/20 p-3">
        <summary className="cursor-pointer text-brand-gold-light">Publicações e histórico</summary>
        {state.versions.map((version) => <div key={version.id} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          <time dateTime={version.created_at}>{new Date(version.created_at).toLocaleString("pt-MZ")}</time>
          <span>{version.status === "published" ? "Publicada" : "Versão anterior"}</span>
          {version.status === "superseded" && state.published && state.canPublish && <button type="button" className={button} disabled={busy || dirty} onClick={() => {
            if (state.published && window.confirm("Repor a revisão editorial sem reverter reservas ou quantidades?")) {
              void request({ operation: "rollback", versionId: version.id, revision: version.revision, expectedPublishedId: state.published.id });
            }
          }}>Repor versão</button>}
        </div>)}
        <ul className="mt-3 space-y-1 text-sm text-white/75">
          {state.history.map((entry) => <li key={entry.id}><time dateTime={entry.touched_at}>{new Date(entry.touched_at).toLocaleString("pt-MZ")}</time> · {({ open: "Rascunho aberto", save: "Rascunho guardado", publish: "Revisão publicada", rollback: "Revisão reposta", discard: "Rascunho descartado" } as Record<string, string>)[entry.operation]} · {entry.actor_id}</li>)}
        </ul>
      </details>}
    </section>
  );
}
