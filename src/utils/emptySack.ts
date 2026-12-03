import { IProduct, Product } from '../models/productModel'

export const EMPTY_SACK_NAME_REGEX = /^empty\s*(sacks?|bags?)$/i

/**
 * Resolves the farm's consolidated sellable Empty Sacks product so all feed
 * consumptions credit the same sellable stock item (e.g. "Empty sacks").
 */
export const findEmptySackProduct = async (
  feedProduct?: Pick<IProduct, '_id' | 'name' | 'picture' | 'purchaseUnit'> | null
): Promise<IProduct | null> => {
  // 1. Prefer the consolidated sellable "Empty sacks" / "Empty sack" / "Empty bag" product
  let emptySack = await Product.findOne({
    name: EMPTY_SACK_NAME_REGEX,
    isSelling: true,
  })
  if (emptySack) return emptySack

  // 2. Next, any consolidated product named "Empty sacks" / "Empty sack" / "Empty bag"
  emptySack = await Product.findOne({
    name: EMPTY_SACK_NAME_REGEX,
  })
  if (emptySack) return emptySack

  // 3. Fallback: legacy per-feed empty bag product linked via pId
  if (feedProduct?._id) {
    emptySack = await Product.findOne({
      pId: String(feedProduct._id),
      name: /empty/i,
    })
    if (emptySack) return emptySack
  }

  return null
}

/**
 * Finds the consolidated Empty Sacks product (ensuring it is sellable & producible)
 * or creates one ready for stock tracking and sales.
 */
export const findOrCreateEmptySackProduct = async (
  feedProduct: Pick<IProduct, '_id' | 'name' | 'picture' | 'purchaseUnit'>
): Promise<IProduct> => {
  const existing = await findEmptySackProduct(feedProduct)
  if (existing) {
    const updates: Record<string, any> = {}
    if (!existing.isSelling) updates.isSelling = true
    if (!existing.isProducing) updates.isProducing = true
    if (!existing.purchaseUnit) updates.purchaseUnit = 'Piece'
    if (Object.keys(updates).length > 0) {
      const updated = await Product.findByIdAndUpdate(existing._id, updates, {
        new: true,
      })
      if (updated) return updated
    }
    return existing
  }

  return Product.create({
    name: 'Empty sacks',
    units: 0,
    unitPerPurchase: 1,
    type: 'General',
    isSelling: true,
    isProducing: true,
    isBuyable: false,
    picture: feedProduct.picture || '',
    purchaseUnit: 'Piece',
    costPrice: 0,
    price: 100,
  })
}
