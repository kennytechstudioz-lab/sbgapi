import { Product } from '../models/productModel'
import { Pen } from '../models/penModel'

export interface PenDeduction {
  penId: string
  penName: string
  units: number
}

const escapeRegex = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * Adjust a product's penDistributions entry for a specific pen by `deltaUnits` (+ to add, - to deduct).
 * Matches by penId first, then case-insensitive penName. Creates the entry if adding positive units.
 */
export const adjustPenDistribution = async (
  productId: string,
  penId: string | undefined,
  penName: string | undefined,
  deltaUnits: number
): Promise<void> => {
  const delta = Math.round(Number(deltaUnits) || 0)
  if (!productId || delta === 0 || (!penId && !penName)) return

  const product = await Product.findById(productId)
  if (!product) return

  let resolvedPenId = penId ? String(penId).trim() : ''
  let resolvedPenName = penName ? String(penName).trim() : ''

  if (!resolvedPenId && resolvedPenName) {
    const penDoc = await Pen.findOne({ name: new RegExp(`^${escapeRegex(resolvedPenName)}$`, 'i') })
    if (penDoc) {
      resolvedPenId = penDoc._id.toString()
      resolvedPenName = penDoc.name
    }
  } else if (resolvedPenId && !resolvedPenName) {
    const penDoc = await Pen.findById(resolvedPenId)
    if (penDoc) resolvedPenName = penDoc.name
  }

  if (!resolvedPenId && !resolvedPenName) return

  const dists = (product.penDistributions || []).map((d: any) =>
    typeof d.toObject === 'function' ? d.toObject() : { ...d }
  )

  const idx = dists.findIndex(
    (d: any) =>
      (resolvedPenId && d.penId && String(d.penId) === resolvedPenId) ||
      (resolvedPenName && d.penName && String(d.penName).trim().toLowerCase() === resolvedPenName.toLowerCase())
  )

  if (idx >= 0) {
    const nextUnits = Math.max(0, Math.round((Number(dists[idx].units) || 0) + delta))
    dists[idx] = {
      ...dists[idx],
      penId: dists[idx].penId || resolvedPenId,
      penName: dists[idx].penName || resolvedPenName,
      units: nextUnits,
    }
  } else if (delta > 0) {
    dists.push({
      penId: resolvedPenId,
      penName: resolvedPenName,
      units: delta,
    })
  } else {
    return
  }

  await Product.findByIdAndUpdate(productId, { $set: { penDistributions: dists } })
}

/**
 * Deduct `amount` pieces from a product's penDistributions (only when penDistributions is populated).
 * Prefers `preferredPenId`/`preferredPenName` if provided, otherwise deducts from highest-stock pens first.
 */
export const deductFromPenDistributions = async (
  productId: string,
  amount: number,
  preferredPenId?: string,
  preferredPenName?: string
): Promise<PenDeduction[]> => {
  const toDeduct = Math.round(Number(amount) || 0)
  if (!productId || toDeduct <= 0) return []

  const product = await Product.findById(productId)
  if (!product || !Array.isArray(product.penDistributions) || product.penDistributions.length === 0) {
    return []
  }

  const dists = product.penDistributions.map((d: any) => ({
    ...(typeof d.toObject === 'function' ? d.toObject() : d),
    units: Math.max(0, Math.round(Number(d.units) || 0)),
  }))

  let remaining = toDeduct
  const deductions: PenDeduction[] = []

  const indices = dists.map((_, i) => i).sort((a, b) => {
    const aPref =
      (preferredPenId && String(dists[a].penId) === String(preferredPenId)) ||
      (preferredPenName && dists[a].penName?.trim().toLowerCase() === preferredPenName.trim().toLowerCase())
    const bPref =
      (preferredPenId && String(dists[b].penId) === String(preferredPenId)) ||
      (preferredPenName && dists[b].penName?.trim().toLowerCase() === preferredPenName.trim().toLowerCase())
    if (aPref && !bPref) return -1
    if (!aPref && bPref) return 1
    return dists[b].units - dists[a].units
  })

  for (const idx of indices) {
    if (remaining <= 0) break
    const avail = dists[idx].units
    if (avail <= 0) continue
    const take = Math.min(avail, remaining)
    dists[idx].units = avail - take
    remaining -= take
    deductions.push({
      penId: dists[idx].penId ? String(dists[idx].penId) : '',
      penName: dists[idx].penName || '',
      units: take,
    })
  }

  if (deductions.length > 0) {
    await Product.findByIdAndUpdate(productId, { $set: { penDistributions: dists } })
  }

  return deductions
}

/**
 * Restore `amount` pieces back into a product's penDistributions (e.g. on reversal/delete/edit).
 */
export const restoreToPenDistributions = async (
  productId: string,
  amount: number,
  savedDeductions?: PenDeduction[]
): Promise<void> => {
  const toRestore = Math.round(Number(amount) || 0)
  if (!productId || toRestore <= 0) return

  const product = await Product.findById(productId)
  if (!product || !Array.isArray(product.penDistributions) || product.penDistributions.length === 0) {
    return
  }

  const dists = product.penDistributions.map((d: any) => ({
    ...(typeof d.toObject === 'function' ? d.toObject() : d),
    units: Math.max(0, Math.round(Number(d.units) || 0)),
  }))

  if (Array.isArray(savedDeductions) && savedDeductions.length > 0) {
    let remaining = toRestore
    for (const ded of savedDeductions) {
      if (remaining <= 0) break
      const add = Math.min(remaining, Math.round(Number(ded.units) || 0))
      const idx = dists.findIndex(
        (d: any) =>
          (ded.penId && d.penId && String(d.penId) === String(ded.penId)) ||
          (ded.penName && d.penName && d.penName.trim().toLowerCase() === ded.penName.trim().toLowerCase())
      )
      if (idx >= 0) {
        dists[idx].units += add
      } else if (ded.penId || ded.penName) {
        dists.push({ penId: ded.penId, penName: ded.penName, units: add })
      }
      remaining -= add
    }
    if (remaining > 0 && dists.length > 0) {
      dists[0].units += remaining
    }
  } else {
    dists[0].units += toRestore
  }

  await Product.findByIdAndUpdate(productId, { $set: { penDistributions: dists } })
}
