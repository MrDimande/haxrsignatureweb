import "server-only";

import { ayllaGiftAdminQuery, ayllaGiftQuery } from "@/lib/neon/aylla-gift-db";
import { getPrivateStorageProvider } from "@/lib/storage/private-storage";
import { catalogOperation, catalogState, publicCatalog, type CatalogOperation, type CatalogState } from "./catalog-manager-contract";

export function isDynamicGiftCatalogEnabled() {
  return process.env.HAXR_GIFT_CATALOG_V3_ENABLED === "true";
}

export async function readCatalogManager(eventId: string, actorId: string) {
  const result = await ayllaGiftAdminQuery<{ value: unknown }>(
    "SELECT public.read_gift_catalog_manager($1, $2) AS value", [eventId, actorId],
  );
  return withCatalogPhotoPreviews(catalogState.parse(result.rows[0]?.value));
}

export async function mutateCatalog(eventId: string, actorId: string, input: CatalogOperation) {
  const command = catalogOperation.parse(input);
  let body = {};
  if (command.operation === "save") {
    const document = command.document;
    for (const item of document.items) {
      if (item.imageRef && !item.imageRef.startsWith(`gift-catalog/${eventId}/`)) {
        throw new Error("Fotografia fora do evento.");
      }
    }
    body = {
      categories: document.categories.map(({ id, title, lead, position }) => ({ id, title, lead, pos: position })),
      items: document.items.map((item) => ({
        id: item.id, category: item.categoryId, name: item.name, description: item.description,
        pos: item.position, visible: item.visible, image: item.imageRef, alt: item.imageAlt,
        replaces: item.replacesItemId, evidence: item.familyEvidence, pending: item.confirmationPending,
        stock: item.stock,
      })),
    };
  } else if (command.operation === "rollback") {
    body = { expectedPublishedId: command.expectedPublishedId };
  }
  const result = await ayllaGiftAdminQuery<{ value: unknown }>(
    "SELECT public.mutate_gift_catalog($1, $2, $3, $4, $5, $6) AS value",
    [eventId, actorId, command.operation, "versionId" in command ? command.versionId : null,
      "revision" in command ? command.revision : null, JSON.stringify(body)],
  );
  return withCatalogPhotoPreviews(catalogState.parse(result.rows[0]?.value));
}

async function signImage(ref: string, seconds: number) {
  try {
    return await getPrivateStorageProvider().createSignedUrl("", ref, seconds);
  } catch {
    console.warn("[gift-catalog] private photo signing unavailable");
    return null;
  }
}

async function withCatalogPhotoPreviews(state: CatalogState) {
  const entries = (state.draft ?? state.published)?.items ?? [];
  const previews = await Promise.all(entries.map(async ({ id, imageRef }) =>
    imageRef ? [id, await signImage(imageRef, 3600)] as const : null
  ));
  const photoPreviews: Record<string, string> = {};
  for (const preview of previews) if (preview?.[1]) photoPreviews[preview[0]] = preview[1];
  return { ...state, photoPreviews };
}

export async function readPublishedAyllaCatalog() {
  if (!isDynamicGiftCatalogEnabled()) return null;
  const result = await ayllaGiftQuery<{ value: unknown }>(
    "SELECT public.read_aylla_published_gift_catalog() AS value",
  );
  if (!result.rows[0]?.value) return null;
  const doc = publicCatalog.parse(result.rows[0].value);
  return {
    id: doc.id,
    categories: doc.categories,
    items: await Promise.all(doc.items.map(async ({ imageRef, ...item }) => {
      const imageUrl = imageRef ? await signImage(imageRef, 3600) : null;
      return { ...item, imageUrl };
    })),
  };
}
