import { SINK_CATEGORIES, isFaucetCategory } from '@/features/products/lib/categories';

// Lowe's takes a new listing by kind of product (user, 2026-12-04: "separar los
// sinks solos y los faucets de baño y cocina sí en el mismo"): the sinks in files
// of their own, the faucets — kitchen and bathroom together — in theirs. What is
// neither (the accessories) goes apart too, so the sinks' files hold only sinks.
// Plain data: the bulk bar counts the files with it without loading the exporter.
export const LOWES_GROUPS = [
  { key: 'sinks', label: 'Sinks', has: (p) => SINK_CATEGORIES.includes(String(p?.category ?? '')) },
  { key: 'faucets', label: 'Faucets', has: (p) => isFaucetCategory(p?.category) },
  { key: 'accessories', label: 'Accessories', has: () => true },
];

/** The groups a list of products makes: [{ key, label, products }], in the order above, each with its products in the list's own order. */
export function lowesGroups(products) {
  const byKey = new Map();
  for (const p of products ?? []) {
    const { key, label } = LOWES_GROUPS.find((g) => g.has(p));
    if (!byKey.has(key)) byKey.set(key, { key, label, products: [] });
    byKey.get(key).products.push(p);
  }
  return LOWES_GROUPS.map((g) => byKey.get(g.key)).filter(Boolean);
}
