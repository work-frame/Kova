import { z } from 'zod';
import { STORE } from '../../config/store.js';
import { addressFields } from '../account/account.schemas.js';
import { SKU_FORMAT } from './names.js';
import { STORE_QUOTAS } from './quotas.js';

/**
 * Seller product bodies (seller portal 6.3). Strict: any other key is refused with 422, so a seller can never send
 * status, reviewNote, badge, editorialNote, isFeatured, stock, slug, minPriceKobo or any time (5.1 rule 6, Q7a).
 */
/** One line of text: no line breaks or other control characters (names also go into email subjects) */
export const line = z.string().trim().regex(/^\P{Cc}*$/u, 'Use plain text on one line.');
/** Longer text: line breaks and tabs are fine, other control characters are not (PostgreSQL cannot store NUL) */
const paragraph = z.string().trim().regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]*$/, 'Remove the unusual control characters.');
const sku = z.string().trim().toUpperCase().max(64, 'A SKU is at most 64 characters.')
  .regex(SKU_FORMAT, 'Use letters, digits and hyphens, starting with your store prefix (for example LAGO-BAG-01).');
const sortOrder = z.number().int().min(0).max(10_000);
const code = z.string().trim().toLowerCase().regex(/^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/, 'Use 1 to 40 letters, digits or hyphens.');
const kobo = z.number('Enter a whole number of kobo.').int('Enter a whole number of kobo.').min(1, 'The price must be above zero.')
  .max(STORE.maxUnitPriceKobo, 'The price is above the N50 million limit.');

const imageFields = {
  url: z.string().min(1).max(4_096), // the real rules are in image-url.ts, which explains what is wrong
  alt: line.min(1, 'Describe the image.').max(200),
  colorId: z.uuid('Invalid colour').nullable(),
  sortOrder,
};
export const createImageBody = z.strictObject({ ...imageFields, colorId: imageFields.colorId.optional(), sortOrder: sortOrder.optional() });
export type CreateImageBody = z.infer<typeof createImageBody>;
const notEmpty = [(v: object) => Object.values(v).some((x) => x !== undefined), 'Nothing to update.'] as const;
export const updateImageBody = z.strictObject(imageFields).partial().refine(...notEmpty);
export type UpdateImageBody = z.infer<typeof updateImageBody>;

const productFields = {
  categoryId: z.uuid('Choose a category.'),
  name: line.min(1, 'Give the product a name.').max(120, 'The name is at most 120 characters.'),
  subtitle: line.max(160, 'The subtitle is at most 160 characters.'),
  description: paragraph.max(5_000, 'The description is at most 5,000 characters.'),
  sku: sku.nullable(),
  materials: z.array(line.min(1).max(120)).max(20),
  careInstructions: z.array(line.min(1).max(200)).max(20),
  specifications: z.array(z.strictObject({ label: line.min(1).max(60), value: line.min(1).max(200) })).max(30),
};
/** A draft needs only a category and a name (Q2) */
export const createProductBody = z.strictObject({
  ...productFields,
  subtitle: productFields.subtitle.default(''),
  description: productFields.description.default(''),
  sku: productFields.sku.optional(),
  materials: productFields.materials.default([]),
  careInstructions: productFields.careInstructions.default([]),
  specifications: productFields.specifications.default([]),
});
export type CreateProductBody = z.infer<typeof createProductBody>;

/**
 * `images`, when sent, replaces the whole list in the order given, so one edit can change name, description, category
 * and images together and be recorded in one audit row (D4 and gate S4).
 */
export const updateProductBody = z.strictObject({
  ...productFields,
  images: z.array(z.strictObject({ url: imageFields.url, alt: imageFields.alt, colorId: imageFields.colorId.optional() }))
    .max(STORE_QUOTAS.imagesPerProduct, `A product has at most ${STORE_QUOTAS.imagesPerProduct} images.`),
}).partial().refine(...notEmpty);
export type UpdateProductBody = z.infer<typeof updateProductBody>;

const colorFields = {
  code, name: line.min(1).max(60), hex: z.string().trim().regex(/^#[0-9A-Fa-f]{6}$/, 'Use the form #RRGGBB.'), sortOrder,
};
export const createColorBody = z.strictObject({ ...colorFields, sortOrder: sortOrder.optional() });
export const updateColorBody = z.strictObject(colorFields).partial().refine(...notEmpty);
const sizeFields = { code, label: line.min(1).max(40), detail: line.max(120).nullable(), sortOrder };
export const createSizeBody = z.strictObject({ ...sizeFields, detail: sizeFields.detail.optional(), sortOrder: sortOrder.optional() });
export const updateSizeBody = z.strictObject(sizeFields).partial().refine(...notEmpty);

export const createVariantBody = z.strictObject({
  colorId: z.uuid('Invalid colour').nullable().optional(),
  sizeId: z.uuid('Invalid size').nullable().optional(),
  sku,
  priceKobo: kobo,
  compareAtKobo: kobo.nullable().optional(),
  initialStock: z.number().int().min(0).max(STORE_QUOTAS.stockPerVariant).default(0),
  isActive: z.boolean().optional(),
});
export type CreateVariantBody = z.infer<typeof createVariantBody>;

export const updateVariantBody = z.strictObject({
  priceKobo: kobo.optional(),
  compareAtKobo: kobo.nullable().optional(),
  confirmLargeChange: z.boolean().optional(),
  isActive: z.boolean().optional(),
  sku: sku.optional(),
}).refine(({ confirmLargeChange: _c, ...v }) => Object.values(v).some((x) => x !== undefined), 'Nothing to update.');
export type UpdateVariantBody = z.infer<typeof updateVariantBody>;

/** PATCH /seller/store (6.1). Name, slug and SKU prefix are not here: they are locked after approval. */
export const updateStoreBody = z.strictObject({
  description: paragraph.min(20, 'Say in a sentence or two what the store sells.').max(2_000),
  logoUrl: imageFields.url.nullable(),
  contactEmail: z.email('Enter a valid email address.').trim().toLowerCase().max(254),
  contactPhone: addressFields.phone,
  lowStockThreshold: z.number('Enter a whole number.').int('Enter a whole number.').min(0).max(1_000),
}).partial().refine(...notEmpty);
export type UpdateStoreBody = z.infer<typeof updateStoreBody>;

export const page = z.coerce.number().int().min(1).max(10_000).default(1);
export const pageSize = z.coerce.number().int().min(1).max(50).default(20);
export const productStatus = z.enum(['DRAFT', 'PENDING_REVIEW', 'ACTIVE', 'REJECTED', 'ARCHIVED']);
export const listSellerProductsQuery = z.object({ status: productStatus.optional(), search: line.min(1).max(100).optional(), page, pageSize });
export type ListSellerProductsQuery = z.infer<typeof listSellerProductsQuery>;
export const adminProductsQuery = z.object({ status: productStatus.default('PENDING_REVIEW'), page, pageSize });
export const productIdParam = z.object({ productId: z.uuid('Invalid product id') });
