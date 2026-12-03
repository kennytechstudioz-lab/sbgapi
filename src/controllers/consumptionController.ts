import { Request, Response } from 'express'
import { queryData, search } from '../utils/query'
import { uploadFilesToS3 } from '../utils/fileUpload'
import { handleError } from '../utils/errorHandler'
import { IConsumption, Consumption } from '../models/consumptionModel'
import { Product } from '../models/productModel'
import { Operation } from '../models/operationModel'
import { findEmptySackProduct, findOrCreateEmptySackProduct } from '../utils/emptySack'
import { io } from '../app'

const roundQty = (value: number): number => Math.round(value * 1000) / 1000

const adjustEmptySackUnitsSafely = async (productId: string, delta: number) => {
  if (!delta) return
  if (delta > 0) {
    await Product.findByIdAndUpdate(productId, { $inc: { units: delta } })
    return
  }
  const current = await Product.findById(productId)
  if (!current) return
  const nextUnits = Math.max(0, roundQty((Number(current.units) || 0) + delta))
  await Product.findByIdAndUpdate(productId, { units: nextUnits })
}

export const createConsumption = async (
  req: Request,
  res: Response
): Promise<Response | void> => {
  try {
    const uploadedFiles = await uploadFilesToS3(req)
    uploadedFiles.forEach((file) => {
      req.body[file.fieldName] = file.s3Url
    })

    const data = Array.isArray(req.body) ? req.body : [req.body]

    for (const item of data) {
      const feedId = item.feedId
      const consumptionAmount = Number(item.consumption || 0)
      const pro = await Product.findById(feedId)

      if (!pro) {
        continue
      }

      const productName = item.feed || pro.name
      const isWater = productName.toLowerCase().includes('water')

      // 1) Stock Check: Prevent negative stock
      if (!isWater) {
        const updateResult = await Product.updateOne(
          { _id: feedId, units: { $gte: consumptionAmount } },
          { $inc: { units: -1 * consumptionAmount } }
        )

        if (updateResult.modifiedCount === 0) {
          return res.status(400).json({
            message: `Insufficient stock for ${pro.name}. Current stock: ${pro.units}, Required: ${consumptionAmount}`,
          })
        }
      }

      if (!item._id) delete item._id
      if (!item.createdAt) item.createdAt = new Date()
      item.amount = Number(pro.costPrice || 0) * consumptionAmount
      item.unitPrice = Number(pro.costPrice || 0)
      if (!item.type) item.type = pro.type

      let newConsumption: IConsumption
      try {
        newConsumption = await Consumption.create(item)
      } catch (createErr) {
        if (!isWater) {
          await Product.findByIdAndUpdate(feedId, {
            $inc: { units: consumptionAmount },
          })
        }
        throw createErr
      }

      // 2) Auto-produce Empty Sacks into sellable stock + Daily Production record
      if (pro.type === 'Feed' && consumptionAmount > 0) {
        const bagUnits = roundQty(consumptionAmount / (pro.unitPerPurchase || 1))
        if (bagUnits > 0) {
          const emptySack = await findOrCreateEmptySackProduct(pro)
          await Product.findByIdAndUpdate(emptySack._id, {
            $inc: { units: bagUnits },
          })

          const prodOp = await Operation.create({
            operation: 'Production',
            productId: String(emptySack._id),
            productName: emptySack.name,
            quantity: String(bagUnits),
            unitName: emptySack.purchaseUnit || 'Piece',
            unitPerPurchase: 1,
            pen: newConsumption.pen || item.pen || '',
            staffName: newConsumption.staffName || item.staffName || '',
            type: emptySack.type || 'General',
            remark: `Auto-produced from ${pro.name} consumption`,
            consumptionId: String(newConsumption._id),
            createdAt: newConsumption.createdAt || new Date(),
          })

          await Consumption.findByIdAndUpdate(newConsumption._id, {
            emptySackOperationId: String(prodOp._id),
          })
          newConsumption.emptySackOperationId = String(prodOp._id)
        }
      }

      io.emit('consumption', { consumption: newConsumption })
    }

    io.emit('stock_update', { products: await Product.find() })

    const result = await queryData<IConsumption>(Consumption, req)
    res.status(200).json({
      message:
        data.length > 1
          ? `${data.length} consumptions were created successfully`
          : 'Consumption was created successfully',
      result,
    })
  } catch (error: any) {
    handleError(res, undefined, undefined, error)
  }
}

export const deleteConsumption = async (req: Request, res: Response) => {
  try {
    const item = await Consumption.findById(req.params.id)
    if (!item) {
      return res.status(404).json({ message: 'Consumption not found' })
    }

    const feedId = item.feedId
    const consumptionAmount = Number(item.consumption || 0)
    const pro = await Product.findById(feedId)

    if (pro) {
      const productName = item.feed || pro.name
      if (!productName.toLowerCase().includes('water')) {
        // Reverse stock deduction
        await Product.findByIdAndUpdate(feedId, {
          $inc: { units: consumptionAmount },
        })
      }

      // Reverse Empty Sack production & stock
      if (pro.type === 'Feed') {
        const linkedOp = item.emptySackOperationId
          ? await Operation.findById(item.emptySackOperationId)
          : await Operation.findOne({ consumptionId: String(item._id) })

        if (linkedOp) {
          const bagsToReverse = Number(linkedOp.quantity || 0)
          await Operation.findByIdAndDelete(linkedOp._id)
          const emptySack = linkedOp.productId
            ? await Product.findById(linkedOp.productId)
            : await findEmptySackProduct(pro)
          if (emptySack && bagsToReverse > 0) {
            await adjustEmptySackUnitsSafely(String(emptySack._id), -bagsToReverse)
          }
        } else if (!item.emptySackOperationId) {
          // Legacy consumption with no linked Operation record
          const emptySack = await findEmptySackProduct(pro)
          if (emptySack && consumptionAmount > 0) {
            const bagUnits = roundQty(consumptionAmount / (pro.unitPerPurchase || 1))
            await adjustEmptySackUnitsSafely(String(emptySack._id), -bagUnits)
          }
        }
      }
    }

    await Consumption.findByIdAndDelete(req.params.id)
    io.emit('stock_update', { products: await Product.find() })

    const result = await queryData<IConsumption>(Consumption, req)

    res.status(200).json({
      message: 'The consumption is deleted successfully',
      result,
    })
  } catch (error) {
    handleError(res, undefined, undefined, error)
  }
}

export const getConsumption = async (
  req: Request,
  res: Response
): Promise<Response | void> => {
  try {
    const consumption = await Consumption.findById(req.params.id)
    if (!consumption) {
      return res.status(404).json({ message: 'Consumption not found' })
    }

    res.status(200).json({ data: consumption })
  } catch (error) {
    console.log(error)
    handleError(res, undefined, undefined, error)
  }
}

export const updateConsumption = async (req: Request, res: Response) => {
  try {
    const oldConsumption = await Consumption.findById(req.params.id)
    if (!oldConsumption) {
      return res.status(404).json({ message: 'Consumption not found' })
    }

    if (req.body.createdAt === null || req.body.createdAt === '') {
      delete req.body.createdAt
    }

    const feedId = oldConsumption.feedId
    const pro = await Product.findById(feedId)
    const linkedOp = oldConsumption.emptySackOperationId
      ? await Operation.findById(oldConsumption.emptySackOperationId)
      : await Operation.findOne({ consumptionId: String(oldConsumption._id) })

    // Sync inventory if consumption amount changed
    if (req.body.consumption !== undefined) {
      const oldAmount = Number(oldConsumption.consumption || 0)
      const newAmount = Number(req.body.consumption || 0)
      const diff = oldAmount - newAmount

      if (pro) {
        req.body.amount = Number(pro.costPrice || 0) * newAmount
        req.body.unitPrice = Number(pro.costPrice || 0)
      }

      if (diff !== 0 && pro) {
        const productName = oldConsumption.feed || pro.name
        if (!productName.toLowerCase().includes('water')) {
          // If decreasing stock (new > old, diff < 0), check availability
          if (diff < 0) {
            const amountToDeduct = Math.abs(diff)
            if (pro.units < amountToDeduct) {
              return res.status(400).json({
                message: `Insufficient stock for ${pro.name}. Available: ${pro.units}`,
              })
            }
          }

          await Product.updateOne(
            { _id: feedId, ...(diff < 0 ? { units: { $gte: Math.abs(diff) } } : {}) },
            { $inc: { units: diff } }
          )
        }

        // Sync Empty Sacks stock + linked Production Operation
        if (pro.type === 'Feed') {
          const uPP = pro.unitPerPurchase || 1
          const bagDelta = roundQty((newAmount - oldAmount) / uPP)
          const newBagUnits = roundQty(newAmount / uPP)

          const emptySack =
            (linkedOp?.productId ? await Product.findById(linkedOp.productId) : null) ||
            (await findOrCreateEmptySackProduct(pro))

          if (bagDelta !== 0) {
            await adjustEmptySackUnitsSafely(String(emptySack._id), bagDelta)
          }

          if (linkedOp) {
            if (newBagUnits > 0) {
              await Operation.findByIdAndUpdate(linkedOp._id, {
                quantity: String(newBagUnits),
                ...(req.body.pen !== undefined ? { pen: req.body.pen } : {}),
                ...(req.body.staffName !== undefined ? { staffName: req.body.staffName } : {}),
                ...(req.body.createdAt !== undefined ? { createdAt: req.body.createdAt } : {}),
              })
            } else {
              await Operation.findByIdAndDelete(linkedOp._id)
              req.body.emptySackOperationId = ''
            }
          } else if (!oldConsumption.emptySackOperationId && newBagUnits > 0) {
            const prodOp = await Operation.create({
              operation: 'Production',
              productId: String(emptySack._id),
              productName: emptySack.name,
              quantity: String(newBagUnits),
              unitName: emptySack.purchaseUnit || 'Piece',
              unitPerPurchase: 1,
              pen: req.body.pen ?? oldConsumption.pen ?? '',
              staffName: req.body.staffName ?? oldConsumption.staffName ?? '',
              type: emptySack.type || 'General',
              remark: `Auto-produced from ${pro.name} consumption`,
              consumptionId: String(oldConsumption._id),
              createdAt: req.body.createdAt || oldConsumption.createdAt || new Date(),
            })
            req.body.emptySackOperationId = String(prodOp._id)
          }
        }
      }
    } else if (linkedOp) {
      const opUpdates: Record<string, any> = {}
      if (req.body.pen !== undefined) opUpdates.pen = req.body.pen
      if (req.body.staffName !== undefined) opUpdates.staffName = req.body.staffName
      if (req.body.createdAt !== undefined) opUpdates.createdAt = req.body.createdAt
      if (Object.keys(opUpdates).length > 0) {
        await Operation.findByIdAndUpdate(linkedOp._id, opUpdates)
      }
    }

    const consumption = await Consumption.findByIdAndUpdate(
      req.params.id,
      req.body,
      {
        new: true,
        runValidators: true,
      }
    )
    if (!consumption) {
      return res.status(404).json({ message: 'Consumption not found' })
    }

    io.emit('stock_update', { products: await Product.find() })

    const result = await queryData<IConsumption>(Consumption, req)

    res.status(200).json({
      message: 'The Consumption is updated successfully',
      result,
    })
  } catch (error) {
    handleError(res, undefined, undefined, error)
  }
}

export const getConsumptions = async (req: Request, res: Response) => {
  try {
    const result = await queryData<IConsumption>(Consumption, req)
    res.status(200).json(result)
  } catch (error) {
    handleError(res, undefined, undefined, error)
  }
}

export const searchConsumptions = (req: Request, res: Response) => {
  return search(Consumption, req, res)
}
