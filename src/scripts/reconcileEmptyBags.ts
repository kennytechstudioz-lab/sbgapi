import mongoose from 'mongoose'
import dotenv from 'dotenv'
import { Product } from '../models/productModel'
import { Transaction } from '../models/transactionModel'
import { Consumption } from '../models/consumptionModel'
import { Operation } from '../models/operationModel'
import { findOrCreateEmptySackProduct } from '../utils/emptySack'

dotenv.config()

const MONGO_URI = process.env.MONGO_URI_CLOUD || ''

async function reconcileEmptyBags() {
  if (!MONGO_URI) {
    console.error('MONGO_URI is not defined')
    process.exit(1)
  }

  await mongoose.connect(MONGO_URI)
  console.log('Connected to MongoDB')

  const feeds = await Product.find({ type: 'Feed' })
  console.log(`Found ${feeds.length} feed products`)
  if (feeds.length === 0) {
    await mongoose.disconnect()
    return
  }

  const emptySack = await findOrCreateEmptySackProduct(feeds[0])
  const emptySackId = emptySack._id.toString()

  let totalExpectedBags = 0
  for (const feed of feeds) {
    const feedId = feed._id.toString()
    const factor = feed.unitPerPurchase || 1
    const consumptions = await Consumption.find({ feedId })

    for (const c of consumptions) {
      const bags = Math.round((Number(c.consumption || 0) / factor) * 1000) / 1000
      if (bags <= 0) continue
      totalExpectedBags += bags

      const existingOp =
        (c.emptySackOperationId ? await Operation.findById(c.emptySackOperationId) : null) ||
        (await Operation.findOne({ consumptionId: c._id.toString() }))

      if (!existingOp) {
        const op = await Operation.create({
          operation: 'Production',
          productId: emptySackId,
          productName: emptySack.name,
          quantity: String(bags),
          unitName: emptySack.purchaseUnit || 'Piece',
          unitPerPurchase: 1,
          pen: c.pen || '',
          staffName: c.staffName || '',
          type: emptySack.type || 'General',
          remark: `Auto-produced from ${feed.name} consumption`,
          consumptionId: c._id.toString(),
          createdAt: c.createdAt || new Date(),
        })
        await Consumption.findByIdAndUpdate(c._id, {
          emptySackOperationId: op._id.toString(),
        })
      }
    }
  }

  // Calculate total Empty Sacks sold
  const transactions = await Transaction.find({
    isProfit: true,
    status: true,
    $or: [
      { 'cartProducts._id': emptySackId },
      { 'product._id': emptySackId },
    ],
  })

  let totalSoldBags = 0
  transactions.forEach((t) => {
    if (Array.isArray(t.cartProducts)) {
      t.cartProducts.forEach((p) => {
        if (p._id.toString() === emptySackId) {
          totalSoldBags += Number(p.cartUnits || 0) * Number(p.unitPerPurchase || 1)
        }
      })
    }
    if (t.product && t.product._id && t.product._id.toString() === emptySackId) {
      totalSoldBags += Number(t.product.cartUnits || 0) * Number(t.product.unitPerPurchase || 1)
    }
  })

  const correctStock = Math.max(0, Math.round((totalExpectedBags - totalSoldBags) * 100) / 100)
  console.log(
    `Reconciling "${emptySack.name}" (${emptySackId}): expected=${totalExpectedBags}, sold=${totalSoldBags}, current=${emptySack.units}, target=${correctStock}`
  )

  await Product.findByIdAndUpdate(emptySackId, {
    units: correctStock,
    isSelling: true,
    isProducing: true,
  })

  console.log('Empty bags reconciliation complete')
  await mongoose.disconnect()
}

reconcileEmptyBags().catch((err) => {
  console.error(err)
  process.exit(1)
})
