import assert from "node:assert/strict";
import test from "node:test";
import { catalogDocument, catalogOperation, publicCatalog, stockSchema } from "./catalog-manager-contract";

const event = "a0f6b5a9-4d8c-4501-81b6-52929fa9da38";
const stock = { familyApproved: true, approvedQuantity: 2, specificationsComplete: true, childSafetyValidated: true, enabled: false };
const category = { id: "books", title: "Livros", lead: "", position: 0 };
const gift = {
  id: "livro-qa", categoryId: category.id, name: "Livro sintético", description: "",
  position: 0, imageRef: null, imageAlt: "", visible: true, confirmationPending: false,
  familyEvidence: "Aprovação sintética registada", replacesItemId: null, stock, liveStock: stock,
};
const document = { categories: [category], items: [gift] };

test("accepts a stable dynamic identity without a static catalog", () => {
  const command = { operation: "save", versionId: event, revision: 0, document };
  assert.equal(catalogOperation.safeParse(command).success, true);
  assert.equal(catalogOperation.safeParse({ ...command, revision: -1 }).success, false);
});

test("rejects duplicates, missing categories, self-replacements and unconfirmed visible articles", () => {
  for (const items of [
    [gift, gift], [{ ...gift, categoryId: "missing" }], [{ ...gift, replacesItemId: gift.id }],
    [{ ...gift, confirmationPending: true }],
  ]) assert.equal(catalogDocument.safeParse({ categories: [category], items }).success, false);
});

test("requires an alt text and validates private image references", () => {
  const imageRef = `gift-catalog/${event}/${event}.webp`;
  assert.equal(catalogDocument.safeParse({ ...document, items: [{ ...gift, imageRef }] }).success, false);
  assert.equal(catalogDocument.safeParse({ ...document, items: [{ ...gift, imageRef, imageAlt: "Livro fechado" }] }).success, true);
  assert.equal(catalogDocument.safeParse({ ...document, items: [{ ...gift, imageRef: "../draft.svg", imageAlt: "Livro" }] }).success, false);
});

test("accepts pending stock and positive integers only", () => {
  for (const approvedQuantity of [null, 1, 250]) assert.equal(stockSchema.safeParse({ ...stock, approvedQuantity }).success, true);
  for (const approvedQuantity of [0, -1, 1.5, "2", 2147483648]) {
    assert.equal(stockSchema.safeParse({ ...stock, approvedQuantity }).success, false);
  }
});

test("public projection discards operational and family records", () => {
  const projected = publicCatalog.parse({ id: event, categories: [category], items: [gift], status: "published" });
  assert.deepEqual(Object.keys(projected.items[0]).sort(),
    ["categoryId", "description", "id", "imageAlt", "imageRef", "name", "position"]);
  assert.equal("status" in projected, false);
});
