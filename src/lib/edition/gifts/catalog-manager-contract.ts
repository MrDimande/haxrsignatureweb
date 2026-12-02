import { z } from "zod";

export const eventIdSchema = z.string().uuid();
const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,119}$/);
const text = (limit: number) => z.string().trim().min(1).max(limit);

export const stockSchema = z.object({
  familyApproved: z.boolean(),
  approvedQuantity: z.number().int().positive().max(2147483647).nullable(),
  specificationsComplete: z.boolean(),
  childSafetyValidated: z.boolean(),
  enabled: z.boolean(),
});

const category = z.object({
  id, title: text(120), lead: z.string().trim().max(400), position: z.number().int().nonnegative(),
});
const item = z.object({
  id, categoryId: id, name: text(160), description: z.string().trim().max(1000),
  position: z.number().int().nonnegative(),
  imageRef: z.string().regex(/^gift-catalog\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.webp$/).nullable(),
  imageAlt: z.string().trim().max(160),
  visible: z.boolean(), confirmationPending: z.boolean(),
  familyEvidence: text(350).nullable(), replacesItemId: id.nullable(),
  stock: stockSchema.nullable(), liveStock: stockSchema,
});

export const catalogDocument = z.object({
  categories: z.array(category).max(60),
  items: z.array(item).max(400),
}).superRefine((doc, context) => {
  const categories = new Set(doc.categories.map((entry) => entry.id));
  const items = new Set(doc.items.map((entry) => entry.id));
  if (categories.size !== doc.categories.length || items.size !== doc.items.length) {
    context.addIssue({ code: "custom", message: "Há identificadores duplicados." });
  }
  for (const entry of doc.items) {
    if (!categories.has(entry.categoryId) || entry.id === entry.replacesItemId ||
        (entry.imageRef && !entry.imageAlt) || (entry.visible && entry.confirmationPending)) {
      context.addIssue({ code: "custom", message: "Verifique a categoria, fotografia e estado de cada artigo." });
      break;
    }
  }
});

const version = z.object({
  id: eventIdSchema, revision: z.number().int().nonnegative(), baseId: eventIdSchema.nullable(),
  status: z.enum(["draft", "published", "superseded", "discarded"]),
  categories: z.array(category), items: z.array(item),
});
export const catalogState = z.object({
  photoPreviews: z.record(z.string(), z.string()).optional(),
  canPublish: z.boolean(), draft: version.nullable(), published: version.nullable(),
  versions: z.array(z.object({
    id: eventIdSchema, revision: z.number().int(), status: z.enum(["published", "superseded"]), created_at: z.string(),
  })),
  history: z.array(z.object({
    id: z.number(), actor_id: eventIdSchema, operation: z.string(), touched_at: z.string(),
  })),
});

const revision = z.object({ versionId: eventIdSchema, revision: z.number().int().nonnegative() });
export const catalogOperation = z.discriminatedUnion("operation", [
  z.object({ operation: z.literal("open") }),
  revision.extend({ operation: z.literal("save"), document: catalogDocument }),
  revision.extend({ operation: z.literal("publish") }),
  revision.extend({ operation: z.literal("discard") }),
  revision.extend({ operation: z.literal("rollback"), expectedPublishedId: eventIdSchema }),
]);

export const publicCatalog = z.object({
  id: eventIdSchema, categories: z.array(category),
  items: z.array(item.pick({
    id: true, categoryId: true, name: true, description: true, position: true, imageRef: true, imageAlt: true,
  })),
});

export type CatalogState = z.infer<typeof catalogState>;
export type CatalogVersion = z.infer<typeof version>;
export type CatalogOperation = z.input<typeof catalogOperation>;
export type CatalogItem = z.infer<typeof item>;
export type CatalogStock = z.infer<typeof stockSchema>;
