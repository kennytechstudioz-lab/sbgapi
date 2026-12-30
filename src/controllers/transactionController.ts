import { Request, Response } from 'express'
import mongoose from 'mongoose'
import { queryData } from '../utils/query'
import { handleError } from '../utils/errorHandler'
import { ITransaction, Transaction } from '../models/transactionModel'
import { IProduct, Product } from '../models/productModel'
import { uploadFilesToS3 } from '../utils/fileUpload'
import { User } from '../models/users/userModel'
import { sendNotification } from '../utils/sendNotification'
import { io } from '../app'
import { Company } from '../models/company/companyModel'
import { deductFromPenDistributions, restoreToPenDistributions } from '../utils/penDistribution'

export const purchaseProducts = async (req: Request, res: Response) => {
  try {
    const product = req.body.product
    const parsedCartUnits = Number(product.cartUnits) || 0;
    const parsedUnitPerPurchase = Number(product.unitPerPurchase) || 1;
    const addedUnits = parsedCartUnits * parsedUnitPerPurchase;
    const dbProduct = await Product.findById(product._id)
    const previousStock = Number(dbProduct?.units ?? product.units) || 0
    const currentStock = previousStock + addedUnits

    await Product.findByIdAndUpdate(product._id, {
      $inc: { units: addedUnits },
    })

    req.body.product = {
      ...product,
      units: previousStock,
      previousStock,
      currentStock,
    }
    await Transaction.create(req.body)

    io.emit('stock_update', { products: await Product.find() })

    const result = await queryData<IProduct>(Product, req)

    res.status(200).json({
      message: 'Product purchase has been successfully recorded.',
      result,
    })
  } catch (error: any) {
    handleError(res, undefined, undefined, error)
  }
}

export const updatePartPayment = async (req: Request, res: Response) => {
  try {
    const user = await User.findOne({ username: req.body.username })
    const trx = await Transaction.findById(req.params.id)
    const transaction = await Transaction.findByIdAndUpdate(
      req.params.id,
      {
        $inc: { partPayment: req.body.partPayment },
        status:
          trx.partPayment + Number(req.body.partPayment) >= trx.totalAmount,
      },
      { new: true }
    )

    let notificationResult = null

    if (transaction.status) {
      notificationResult = await sendNotification('completed', {
        user,
        transaction,
      })
    } else {
      notificationResult = await sendNotification('part_payment', {
        user,
        transaction,
      })
    }

    const result = await queryData<IProduct>(Product, req)
    res.status(200).json({
      message: 'The transaction has been created successfully.',
      result,
      transaction,
      notificationResult,
    })
  } catch (error: any) {
    handleError(res, undefined, undefined, error)
  }
}

export const createTrasanction = async (req: Request, res: Response) => {
  try {
    const uploadedFiles = await uploadFilesToS3(req)
    uploadedFiles.forEach((file) => {
      req.body[file.fieldName] = file.s3Url
    })
    const safeParse = (val: any, fallback: any) => {
      try {
        if (typeof val === 'string' && val !== 'undefined') return JSON.parse(val)
        return (val === 'undefined' || val === undefined) ? fallback : val
      } catch (e) {
        return fallback
      }
    }

    const cartProducts = safeParse(req.body.cartProducts, [])
    req.body.cartProducts = cartProducts
    req.body.status = safeParse(req.body.status, true)
    req.body.isProfit = safeParse(req.body.isProfit, true)
    req.body.partPayment = safeParse(req.body.partPayment, 0)

    const parsedAdjustedTotal = Number(req.body.adjustedTotal)
    if (!isNaN(parsedAdjustedTotal) && parsedAdjustedTotal > 0 && req.body.isProfit) {
      req.body.totalAmount = parsedAdjustedTotal
      req.body.adjustedTotal = parsedAdjustedTotal
    } else if (req.body.totalAmount !== undefined) {
      req.body.totalAmount = Number(req.body.totalAmount) || 0
    }

    if (Array.isArray(cartProducts)) {
      cartProducts.forEach((p: any) => {
        if (p.adjustedPrice && Number(p.adjustedPrice) > 0) {
          p.price = Number(p.adjustedPrice)
        }
      })
    }

    if (!Array.isArray(cartProducts) || cartProducts.length === 0) {
      return res.status(400).json({ message: 'Cart is empty' })
    }

    const productIds = cartProducts.map((p) => p._id)
    const dbProducts = await Product.find({ _id: { $in: productIds } })

    if (dbProducts.length !== productIds.length) {
      const missingIds = productIds.filter(
        (id) => !dbProducts.find((p) => p._id.toString() === id.toString())
      )
      return res.status(404).json({
        message: `Some products were not found: ${missingIds.join(', ')}`,
      })
    }

    const isPendingBooking =
      req.body.isBooking === 'true' ||
      req.body.isBooking === true ||
      req.body.from === 'User' ||
      req.body.status === false ||
      req.body.status === 'false'

    if (isPendingBooking) {
      for (const cartItem of cartProducts) {
        const product = dbProducts.find(
          (p) => p._id.toString() === cartItem._id.toString()
        )
        if (!product) continue
        const parsedCartUnits = Number(cartItem.cartUnits) || 0
        const parsedUnitPerPurchase = Number(cartItem.unitPerPurchase) || 1
        const inStockUnits = Math.floor((Number(product.units) || 0) / parsedUnitPerPurchase)
        const unitName = product.purchaseUnit || 'units'
        const rate = Number(product.rate) || 0

        if (parsedCartUnits <= 0) {
          return res.status(400).json({
            message: `Invalid booking quantity for ${product.name}. Must book at least 1 ${unitName}.`,
          })
        }

        // Second check: check if requested quantity can be fulfilled
        if (parsedCartUnits > inStockUnits) {
          if (rate <= 0) {
            return res.status(400).json({
              message: `Requested ${parsedCartUnits} ${unitName} exceeds current available stock (${inStockUnits} ${unitName}) and daily production/replenishment rate is not configured for ${product.name}.`,
            })
          }
          const dayOfWeek = new Date().getDay()
          const remainingDays = dayOfWeek === 0 ? 6 : Math.max(0, 6 - dayOfWeek)
          const weeklyCapacity = inStockUnits + (remainingDays * rate)
          if (parsedCartUnits > weeklyCapacity) {
            return res.status(400).json({
              message: `Requested ${parsedCartUnits} ${unitName} exceeds maximum weekly availability (${weeklyCapacity} ${unitName}) for ${product.name} through Saturday.`,
            })
          }
        }
        // Record current stock snapshot for pending booking (not deducted until approved)
        const currentDbUnits = Number(product.units) || 0
        cartItem.units = currentDbUnits
        cartItem.previousStock = currentDbUnits
        cartItem.currentStock = currentDbUnits
      }

      req.body.status = false
    } else {
      // In-person direct sales: verify immediate stock & deduct immediately
      const outOfStock: { name: string; available: number; requested: number }[] = []

      for (const cartItem of cartProducts) {
        const product = dbProducts.find(
          (p) => p._id.toString() === cartItem._id.toString()
        )
        if (!product) continue
        const parsedCartUnits = Number(cartItem.cartUnits) || 0;
        const parsedUnitPerPurchase = Number(cartItem.unitPerPurchase) || 1;
        if (product.units < parsedCartUnits * parsedUnitPerPurchase) {
          outOfStock.push({
            name: product.name,
            available: product.units,
            requested: parsedCartUnits,
          })
        }
      }

      if (outOfStock.length > 0) {
        return res.status(400).json({
          message:
            'Some items are out of stock. Please adjust your order and try again.',
          outOfStock,
        })
      }

      // --- NEW VALIDATION: Customer check before any mutation ---
      if (req.body.userId === '' || !req.body.userId) {
        const existingUser = await User.findOne({ phone: req.body.phone })
        if (existingUser) {
          return res.status(400).json({
            message: `A customer with this phone number (${req.body.phone}) already exists. Please search and select the customer instead of entering details again.`,
          })
        }
      }

      const bulkOps = cartProducts.map((cartItem) => {
        const parsedCartUnits = Number(cartItem.cartUnits) || 0;
        const parsedUnitPerPurchase = Number(cartItem.unitPerPurchase) || 1;
        const amountToDeduct = parsedCartUnits * parsedUnitPerPurchase;

        return {
          updateOne: {
            filter: { 
              _id: new mongoose.Types.ObjectId(cartItem._id),
              units: { $gte: amountToDeduct }
            },
            update: {
              $inc: { units: -amountToDeduct },
            },
          },
        };
      })

      const bulkResult = await Product.bulkWrite(bulkOps)
      if (bulkResult.modifiedCount !== cartProducts.length) {
        return res.status(400).json({
          message: 'Some items could not be processed due to insufficient stock. Please refresh and try again.',
        })
      }

      const runningStockMap = new Map<string, number>()
      for (const dbProd of dbProducts) {
        runningStockMap.set(dbProd._id.toString(), Number(dbProd.units) || 0)
      }

      for (const cartItem of cartProducts) {
        const parsedCartUnits = Number(cartItem.cartUnits) || 0
        const parsedUnitPerPurchase = Number(cartItem.unitPerPurchase) || 1
        const amountToDeduct = parsedCartUnits * parsedUnitPerPurchase
        const prodKey = String(cartItem._id)
        const prevStock = runningStockMap.get(prodKey) ?? (Number(cartItem.units) || 0)
        const currStock = Math.max(0, prevStock - amountToDeduct)
        cartItem.units = prevStock
        cartItem.previousStock = prevStock
        cartItem.currentStock = currStock
        runningStockMap.set(prodKey, currStock)

        const deductions = await deductFromPenDistributions(
          prodKey,
          amountToDeduct,
          cartItem.penId,
          cartItem.pen
        )
        if (deductions.length > 0) {
          cartItem.penDeductions = deductions
        }
      }
    }
    const sales = await Transaction.countDocuments()
    req.body.invoiceNumber = `SBG-${req.body.invoiceNumber}${sales + 1}`

    if (!req.body.email || req.body.email.trim() === '' || req.body.email === 'undefined') {
      const namePart = req.body.fullName
        ? req.body.fullName.toLowerCase().replace(/[^a-z0-9]/g, '')
        : 'customer'
      const randomPart = Math.floor(1000 + Math.random() * 9000)
      req.body.email = `${namePart}${randomPart}@sbg.com`
    }

    const transaction = await Transaction.create(req.body)

    if (!req.body.userId || req.body.userId === '') {
      await User.findOneAndUpdate(
        { phone: req.body.phone },
        {
          username: req.body.username ? req.body.username : req.body.email,
          phone: req.body.phone,
          email: req.body.email,
          address: req.body.address,
          fullName: req.body.fullName,
        },
        { new: true, upsert: true }
      )
    }
    const user = await User.findOneAndUpdate(
      { phone: req.body.phone },
      {
        $inc: { totalPurchase: req.body.totalAmount },
      }
    )
    /*
    let notificationResult = null

    if (req.body.partPayment) {
      notificationResult = await sendNotification('credit', {
        user,
        transaction,
      })
    } else {
      notificationResult = await sendNotification('product_purchase', {
        user,
        transaction,
      })
    }

    if (req.body.from) {
      io.emit(`purchase`, {
        transaction,
        notification: notificationResult.notification,
        unread: notificationResult.unread,
      })
    }
    */

    if (!isPendingBooking) {
      io.emit('stock_update', { products: await Product.find() })
    }
    io.emit('transaction', { transaction })

    const result = await queryData<IProduct>(Product, req)
    res.status(200).json({
      message: 'The transaction has been created successfully.',
      result,
      transaction,
      notificationResult: null,
    })
  } catch (error: any) {
    handleError(res, undefined, undefined, error)
  }
}

export const massDeleteTrasanction = async (req: Request, res: Response) => {
  try {
    const transactions = await Transaction.find({ _id: { $in: req.body.ids } })
    for (let x = 0; x < transactions.length; x++) {
      const tx = transactions[x]
      // Only restore stock for approved (status:true) transactions. Pending bookings have no stock deducted yet.
      if (tx.status) {
        for (let i = 0; i < tx.cartProducts.length; i++) {
          const cart = tx.cartProducts[i]
          const parsedCartUnits = Number(cart.cartUnits) || 0;
          const parsedUnitPerPurchase = Number(cart.unitPerPurchase) || 1;
          await Product.findByIdAndUpdate(cart._id, {
            $inc: { units: parsedCartUnits * parsedUnitPerPurchase },
          })
          await restoreToPenDistributions(
            String(cart._id),
            parsedCartUnits * parsedUnitPerPurchase,
            (cart as any).penDeductions
          )
        }
      }
    }
    const deletedIds: string[] = req.body.ids
    await Transaction.deleteMany({ _id: { $in: deletedIds } })

    // Emit deletion event so all clients remove them instantly
    io.emit('transaction_deleted', { ids: deletedIds })

    const result = await queryData<ITransaction>(Transaction, req)
    res.status(200).json({
      message: 'The transactions has been deleted successfully.',
      result,
    })
  } catch (error: any) {
    handleError(res, undefined, undefined, error)
  }
}

export const deleteSingleTransaction = async (req: Request, res: Response) => {
  try {
    const { id } = req.params
    const tx = await Transaction.findById(id)
    if (!tx) {
      return res.status(404).json({ message: 'Transaction not found' })
    }

    // Users can only delete their own pending (not approved) transactions
    const isUser = req.query.fromUser === 'true'
    if (isUser && tx.status) {
      return res.status(403).json({ message: 'Cannot delete an approved transaction' })
    }

    // Restore stock only if the transaction was approved (status:true)
    if (tx.status) {
      for (let i = 0; i < tx.cartProducts.length; i++) {
        const cart = tx.cartProducts[i]
        const parsedCartUnits = Number(cart.cartUnits) || 0;
        const parsedUnitPerPurchase = Number(cart.unitPerPurchase) || 1;
        await Product.findByIdAndUpdate(cart._id, {
          $inc: { units: parsedCartUnits * parsedUnitPerPurchase },
        })
        await restoreToPenDistributions(
          String(cart._id),
          parsedCartUnits * parsedUnitPerPurchase,
          (cart as any).penDeductions
        )
      }
    }

    await Transaction.findByIdAndDelete(id)

    // Emit to all clients so they remove it instantly without refresh
    io.emit('transaction_deleted', { ids: [id] })

    res.status(200).json({ message: 'Transaction deleted successfully.' })
  } catch (error: any) {
    handleError(res, undefined, undefined, error)
  }
}

export const getTransactions = async (
  req: Request,
  res: Response
): Promise<void> => {
  try {
    const result = await queryData<ITransaction>(Transaction, req)
    res.status(200).json(result)
  } catch (error: any) {
    handleError(res, undefined, undefined, error)
  }
}

export const updateTransaction = async (req: Request, res: Response) => {
  try {
    const oldTransaction = await Transaction.findById(req.params.id)
    if (!oldTransaction) {
      return res.status(404).json({ message: 'Transaction not found' })
    }

    // Sync inventory if cartUnits changed
    // IMPORTANT: Only sync stock for already-APPROVED transactions.
    // Pending bookings have no stock deducted yet, so changing their cart quantities
    // must NOT touch inventory. Also skip this when status is changing (handled below).
    const isStatusChangingEarly =
      req.body.status !== undefined &&
      Boolean(req.body.status) !== Boolean(oldTransaction.status)

    if (req.body.cartProducts && oldTransaction.status && !isStatusChangingEarly) {
      const newCart = Array.isArray(req.body.cartProducts) ? req.body.cartProducts : JSON.parse(req.body.cartProducts)
      const oldCart = oldTransaction.cartProducts

      for (const newItem of newCart) {
        const oldItem = oldCart.find((oi: any) => oi._id.toString() === newItem._id.toString())
        if (oldItem) {
          const parsedOldCartUnits = Number(oldItem.cartUnits) || 0;
          const parsedNewCartUnits = Number(newItem.cartUnits) || 0;
          const parsedUnitPerPurchase = Number(newItem.unitPerPurchase) || 1;
          const diff = parsedOldCartUnits - parsedNewCartUnits
          if (diff !== 0) {
            const amountChange = diff * parsedUnitPerPurchase
            
            // If we are increasing quantity (diff is negative), check stock
            if (amountChange < 0) {
              const product = await Product.findById(newItem._id)
              if (!product || product.units < Math.abs(amountChange)) {
                return res.status(400).json({ 
                  message: `Insufficient stock for ${newItem.name}. Available: ${product?.units || 0}` 
                })
              }
            }

            await Product.findByIdAndUpdate(newItem._id, {
              $inc: { units: amountChange },
            })
            if (amountChange < 0) {
              await deductFromPenDistributions(String(newItem._id), Math.abs(amountChange), newItem.penId, newItem.pen)
            } else if (amountChange > 0) {
              await restoreToPenDistributions(String(newItem._id), amountChange, (oldItem as any).penDeductions)
            }

            const basePrevStock = Number((oldItem as any).previousStock ?? oldItem.units) || 0
            newItem.previousStock = basePrevStock
            newItem.currentStock = Math.max(0, basePrevStock - parsedNewCartUnits * parsedUnitPerPurchase)
          }
        }
      }
      req.body.cartProducts = newCart
    } else if (req.body.cartProducts) {
      // Still parse for saving, but don't touch stock
      req.body.cartProducts = Array.isArray(req.body.cartProducts) ? req.body.cartProducts : JSON.parse(req.body.cartProducts)
    }

    // Sync inventory if product changed (for purchases)
    if (req.body.product) {
      const newProduct = typeof req.body.product === 'string' ? JSON.parse(req.body.product) : req.body.product
      const oldProduct = oldTransaction.product

      if (oldProduct && newProduct) {
        const parsedOldCartUnits = Number(oldProduct.cartUnits) || 0;
        const parsedNewCartUnits = Number(newProduct.cartUnits) || 0;
        const parsedUnitPerPurchase = Number(newProduct.unitPerPurchase) || 1;
        const diff = parsedNewCartUnits - parsedOldCartUnits
        if (diff !== 0) {
          const amountChange = diff * parsedUnitPerPurchase
          
          // For purchases, if amountChange is negative (reducing purchase qty), we are removing items from inventory.
          // Let's verify we have enough stock before removing.
          if (amountChange < 0) {
            const product = await Product.findById(newProduct._id)
            if (!product || product.units < Math.abs(amountChange)) {
              return res.status(400).json({ 
                message: `Cannot decrease purchase quantity. Insufficient stock remaining in inventory. Available: ${product?.units || 0}` 
              })
            }
          }

          await Product.findByIdAndUpdate(newProduct._id, {
            $inc: { units: amountChange },
          })

          const basePrevStock = Number((oldProduct as any).previousStock ?? oldProduct.units) || 0
          newProduct.previousStock = basePrevStock
          newProduct.currentStock = basePrevStock + parsedNewCartUnits * parsedUnitPerPurchase
        }
      }
      req.body.product = newProduct
    }

    // Handle Transaction Approval (Pending -> Approved/Paid) or reversal
    if (isStatusChangingEarly) {
      const isApproving = Boolean(req.body.status) === true

      if (isApproving) {
        // Record approving staff name (Requirement 4)
        if (req.body.staffName) {
          req.body.staffName = req.body.staffName
        }

        const cartItems = oldTransaction.cartProducts || []
        const productIds = cartItems.map((p: any) => p._id)
        const currentProducts = await Product.find({ _id: { $in: productIds } })

        // Check stock availability in DB before approving
        for (const item of cartItems) {
          const dbProd = currentProducts.find(
            (p) => p._id.toString() === item._id.toString()
          )
          const parsedCartUnits = Number(item.cartUnits) || 0
          const parsedUnitPerPurchase = Number(item.unitPerPurchase) || 1
          const neededUnits = parsedCartUnits * parsedUnitPerPurchase

          if (!dbProd || dbProd.units < neededUnits) {
            return res.status(400).json({
              message: `Cannot approve order. Insufficient stock for ${item.name || 'product'}. Available: ${
                dbProd ? Math.floor(dbProd.units / parsedUnitPerPurchase) : 0
              } crates (${dbProd?.units || 0} units), Required: ${parsedCartUnits} crates (${neededUnits} units).`,
            })
          }
        }

        // Deduct the stock upon approval (Requirement 4)
        const bulkOps = cartItems.map((cartItem: any) => {
          const parsedCartUnits = Number(cartItem.cartUnits) || 0
          const parsedUnitPerPurchase = Number(cartItem.unitPerPurchase) || 1
          const amountToDeduct = parsedCartUnits * parsedUnitPerPurchase

          return {
            updateOne: {
              filter: {
                _id: new mongoose.Types.ObjectId(cartItem._id),
                units: { $gte: amountToDeduct },
              },
              update: {
                $inc: { units: -amountToDeduct },
              },
            },
          }
        })

        if (bulkOps.length > 0) {
          const bulkResult = await Product.bulkWrite(bulkOps)
          if (bulkResult.modifiedCount !== cartItems.length) {
            return res.status(400).json({
              message:
                'Some items could not be deducted due to concurrent inventory changes. Please refresh and try again.',
            })
          }

          const approvalStockMap = new Map<string, number>()
          for (const dbProd of currentProducts) {
            approvalStockMap.set(dbProd._id.toString(), Number(dbProd.units) || 0)
          }

          const updatedCartItems = cartItems.map((item: any) => ({ ...item }))
          for (const cartItem of updatedCartItems) {
            const parsedCartUnits = Number(cartItem.cartUnits) || 0
            const parsedUnitPerPurchase = Number(cartItem.unitPerPurchase) || 1
            const amountToDeduct = parsedCartUnits * parsedUnitPerPurchase
            const prodKey = String(cartItem._id)
            const prevStock = approvalStockMap.get(prodKey) ?? (Number(cartItem.units) || 0)
            const currStock = Math.max(0, prevStock - amountToDeduct)
            cartItem.units = prevStock
            cartItem.previousStock = prevStock
            cartItem.currentStock = currStock
            approvalStockMap.set(prodKey, currStock)

            const deductions = await deductFromPenDistributions(
              prodKey,
              amountToDeduct,
              cartItem.penId,
              cartItem.pen
            )
            if (deductions.length > 0) {
              cartItem.penDeductions = deductions
            }
          }
          req.body.cartProducts = updatedCartItems
        }
      } else {
        // Reversing from approved to pending: restore the units back to stock
        const cartItems = oldTransaction.cartProducts || []
        const updatedCartItems = cartItems.map((item: any) => ({ ...item }))
        for (const item of updatedCartItems) {
          const parsedCartUnits = Number(item.cartUnits) || 0
          const parsedUnitPerPurchase = Number(item.unitPerPurchase) || 1
          const amountToRestore = parsedCartUnits * parsedUnitPerPurchase
          const updatedProd = await Product.findByIdAndUpdate(
            item._id,
            { $inc: { units: amountToRestore } },
            { new: true }
          )
          const restoredStock = Number(updatedProd?.units ?? item.previousStock ?? item.units) || 0
          item.units = restoredStock
          item.previousStock = restoredStock
          item.currentStock = restoredStock
          await restoreToPenDistributions(
            String(item._id),
            amountToRestore,
            (item as any).penDeductions
          )
        }
        req.body.cartProducts = updatedCartItems
      }
    }

    await Transaction.findByIdAndUpdate(req.params.id, req.body)

    const updatedTransaction = await Transaction.findById(req.params.id)
    io.emit('stock_update', { products: await Product.find() })
    io.emit('transaction_updated', { transaction: updatedTransaction })

    const result = await queryData<ITransaction>(Transaction, req)

    res.status(200).json({
      message: 'The transaction has been updated successfully.',
      result,
      transaction: updatedTransaction,
    })
  } catch (error: any) {
    handleError(res, undefined, undefined, error)
  }
}

export const GetTransactionSummary = async (req: Request, res: Response) => {
  try {
    const { dateFrom, dateTo } = req.query

    if (!dateFrom || !dateTo) {
      return res.status(400).json({ message: 'Date range is required' })
    }

    const from = new Date(String(dateFrom))
    const to = new Date(String(dateTo))

    if (isNaN(from.getTime()) || isNaN(to.getTime())) {
      return res.status(400).json({ message: 'Invalid date format' })
    }

    // --- 1️⃣ Determine time grouping based on range ---
    const diffDays = Math.ceil(
      (to.getTime() - from.getTime()) / (1000 * 60 * 60 * 24)
    )

    let groupBy: 'day' | 'week' | 'month' | 'year'
    if (diffDays <= 7) groupBy = 'day'
    else if (diffDays <= 30) groupBy = 'week'
    else if (diffDays <= 365) groupBy = 'month'
    else groupBy = 'year'

    // --- 2️⃣ Build group format ---
    let dateGroup: Record<string, any>
    switch (groupBy) {
      case 'day':
        dateGroup = {
          $dateToString: { format: '%Y-%m-%d', date: '$createdAt' },
        }
        break
      case 'week':
        dateGroup = {
          $concat: [
            { $toString: { $isoWeekYear: '$createdAt' } },
            '-W',
            { $toString: { $isoWeek: '$createdAt' } },
          ],
        }
        break
      case 'month':
        dateGroup = { $dateToString: { format: '%Y-%m', date: '$createdAt' } }
        break
      case 'year':
        dateGroup = { $dateToString: { format: '%Y', date: '$createdAt' } }
        break
    }

    // --- 3️⃣ Aggregate grouped data for the chart ---
    const summary = await Transaction.aggregate([
      {
        $match: {
          createdAt: { $gte: from, $lte: to },
        },
      },
      {
        $group: {
          _id: dateGroup,
          totalSales: {
            $sum: {
              $cond: [{ $eq: ['$isProfit', true] }, '$totalAmount', 0],
            },
          },
          totalPurchases: {
            $sum: {
              $cond: [{ $eq: ['$isProfit', false] }, '$totalAmount', 0],
            },
          },
        },
      },
      {
        $addFields: {
          profit: { $subtract: ['$totalSales', '$totalPurchases'] },
        },
      },
      { $sort: { _id: 1 } },
      {
        $project: {
          _id: 0,
          date: '$_id',
          totalSales: 1,
          totalPurchases: 1,
          profit: 1,
        },
      },
    ])

    // --- 4️⃣ Aggregate overall totals for the whole range ---
    const totals = await Transaction.aggregate([
      {
        $match: {
          createdAt: { $gte: from, $lte: to },
        },
      },
      {
        $group: {
          _id: null,
          totalSales: {
            $sum: {
              $cond: [{ $eq: ['$isProfit', true] }, '$totalAmount', 0],
            },
          },
          totalPurchases: {
            $sum: {
              $cond: [{ $eq: ['$isProfit', false] }, '$totalAmount', 0],
            },
          },
        },
      },
      {
        $addFields: {
          profit: { $subtract: ['$totalSales', '$totalPurchases'] },
        },
      },
      {
        $project: {
          _id: 0,
          totalSales: 1,
          totalPurchases: 1,
          profit: 1,
        },
      },
    ])

    res.status(200).json({
      groupBy,
      from,
      to,
      bars: summary, // for bar chart
      totals: totals[0] || { totalSales: 0, totalPurchases: 0, profit: 0 }, // for pie chart
    })
  } catch (error) {
    handleError(res, undefined, undefined, error)
  }
}
