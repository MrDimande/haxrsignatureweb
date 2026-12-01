"use server";

import { randomUUID } from "node:crypto";
import { prepareCatalogPhoto } from "@/lib/edition/gifts/catalog-photo";
import { runAction } from "@/lib/admin/actions/auth";
import { requireActiveAdminIdentity } from "@/lib/admin/admin-identity.server";
import { isAdminUserActive } from "@/lib/admin/admin-user";
import { eventIdSchema, type CatalogOperation } from "@/lib/edition/gifts/catalog-manager-contract";
import { isDynamicGiftCatalogEnabled, mutateCatalog, readCatalogManager } from "@/lib/edition/gifts/catalog-manager-store";
import { getPrivateStorageProvider } from "@/lib/storage/private-storage";

const errors: Record<string, string> = {
  "42501": "Sem autorização para gerir ou publicar o catálogo deste evento.",
  "40001": "A revisão ou o inventário mudou. Guarde uma cópia local e recarregue antes de continuar.",
  "23514": "Verifique os requisitos do artigo e as unidades já comprometidas em reservas.",
  "22023": "Verifique os dados da revisão e a evidência da aprovação familiar.",
};

async function authorize(eventId: string) {
  if (!isDynamicGiftCatalogEnabled()) throw new Error("Gestor de catálogo indisponível.");
  const id = eventIdSchema.parse(eventId);
  const identity = await requireActiveAdminIdentity();
  if (!identity.isPersisted || !identity.id || !isAdminUserActive(identity)) {
    throw new Error("É necessária uma identidade administrativa activa.");
  }
  return { id, actor: identity.id };
}

async function protectedOperation<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    throw new Error((code && errors[code]) || "Operação do catálogo indisponível ou dados inválidos.");
  }
}

export async function readGiftCatalogAction(eventId: string) {
  return runAction(() => protectedOperation(async () => {
    const { id, actor } = await authorize(eventId);
    return readCatalogManager(id, actor);
  }));
}

export async function mutateGiftCatalogAction(eventId: string, command: CatalogOperation) {
  return runAction(() => protectedOperation(async () => {
    const { id, actor } = await authorize(eventId);
    return mutateCatalog(id, actor, command);
  }));
}

export async function uploadGiftCatalogPhotoAction(eventId: string, form: FormData) {
  return runAction(async () => {
    try {
      const { id, actor } = await authorize(eventId);
      const state = await readCatalogManager(id, actor);
      if (!state.draft) return { photoError: "Abra um rascunho antes de enviar a fotografia." } as const;
      if (process.env.HAXR_GIFT_CATALOG_PHOTOS_ENABLED !== "true") {
        return { photoError: "Envio de fotografias indisponível até validação do armazenamento privado." } as const;
      }
      const file = form.get("photo");
      if (!(file instanceof File)) return { photoError: "Seleccione um ficheiro." } as const;
      const buffer = await prepareCatalogPhoto(file);
      const imageRef = `gift-catalog/${id}/${randomUUID()}.webp`;
      const provider = getPrivateStorageProvider();
      await provider.uploadBuffer("", imageRef, buffer, "image/webp");
      return { imageRef, previewUrl: await provider.createSignedUrl("", imageRef) } as const;
    } catch {
      return { photoError: "Não foi possível validar ou guardar a fotografia." } as const;
    }
  });
}
