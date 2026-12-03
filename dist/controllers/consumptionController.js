"use strict";
var __awaiter = (this && this.__awaiter) || function (thisArg, _arguments, P, generator) {
    function adopt(value) { return value instanceof P ? value : new P(function (resolve) { resolve(value); }); }
    return new (P || (P = Promise))(function (resolve, reject) {
        function fulfilled(value) { try { step(generator.next(value)); } catch (e) { reject(e); } }
        function rejected(value) { try { step(generator["throw"](value)); } catch (e) { reject(e); } }
        function step(result) { result.done ? resolve(result.value) : adopt(result.value).then(fulfilled, rejected); }
        step((generator = generator.apply(thisArg, _arguments || [])).next());
    });
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.searchConsumptions = exports.getConsumptions = exports.updateConsumption = exports.getConsumption = exports.deleteConsumption = exports.createConsumption = void 0;
const query_1 = require("../utils/query");
const fileUpload_1 = require("../utils/fileUpload");
const errorHandler_1 = require("../utils/errorHandler");
const consumptionModel_1 = require("../models/consumptionModel");
const productModel_1 = require("../models/productModel");
const operationModel_1 = require("../models/operationModel");
const emptySack_1 = require("../utils/emptySack");
const app_1 = require("../app");
const roundQty = (value) => Math.round(value * 1000) / 1000;
const adjustEmptySackUnitsSafely = (productId, delta) => __awaiter(void 0, void 0, void 0, function* () {
    if (!delta)
        return;
    if (delta > 0) {
        yield productModel_1.Product.findByIdAndUpdate(productId, { $inc: { units: delta } });
        return;
    }
    const current = yield productModel_1.Product.findById(productId);
    if (!current)
        return;
    const nextUnits = Math.max(0, roundQty((Number(current.units) || 0) + delta));
    yield productModel_1.Product.findByIdAndUpdate(productId, { units: nextUnits });
});
const createConsumption = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const uploadedFiles = yield (0, fileUpload_1.uploadFilesToS3)(req);
        uploadedFiles.forEach((file) => {
            req.body[file.fieldName] = file.s3Url;
        });
        const data = Array.isArray(req.body) ? req.body : [req.body];
        for (const item of data) {
            const feedId = item.feedId;
            const consumptionAmount = Number(item.consumption || 0);
            const pro = yield productModel_1.Product.findById(feedId);
            if (!pro) {
                continue;
            }
            const productName = item.feed || pro.name;
            const isWater = productName.toLowerCase().includes('water');
            // 1) Stock Check: Prevent negative stock
            if (!isWater) {
                const updateResult = yield productModel_1.Product.updateOne({ _id: feedId, units: { $gte: consumptionAmount } }, { $inc: { units: -1 * consumptionAmount } });
                if (updateResult.modifiedCount === 0) {
                    return res.status(400).json({
                        message: `Insufficient stock for ${pro.name}. Current stock: ${pro.units}, Required: ${consumptionAmount}`,
                    });
                }
            }
            if (!item._id)
                delete item._id;
            if (!item.createdAt)
                item.createdAt = new Date();
            item.amount = Number(pro.costPrice || 0) * consumptionAmount;
            item.unitPrice = Number(pro.costPrice || 0);
            if (!item.type)
                item.type = pro.type;
            let newConsumption;
            try {
                newConsumption = yield consumptionModel_1.Consumption.create(item);
            }
            catch (createErr) {
                if (!isWater) {
                    yield productModel_1.Product.findByIdAndUpdate(feedId, {
                        $inc: { units: consumptionAmount },
                    });
                }
                throw createErr;
            }
            // 2) Auto-produce Empty Sacks into sellable stock + Daily Production record
            if (pro.type === 'Feed' && consumptionAmount > 0) {
                const bagUnits = roundQty(consumptionAmount / (pro.unitPerPurchase || 1));
                if (bagUnits > 0) {
                    const emptySack = yield (0, emptySack_1.findOrCreateEmptySackProduct)(pro);
                    yield productModel_1.Product.findByIdAndUpdate(emptySack._id, {
                        $inc: { units: bagUnits },
                    });
                    const prodOp = yield operationModel_1.Operation.create({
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
                    });
                    yield consumptionModel_1.Consumption.findByIdAndUpdate(newConsumption._id, {
                        emptySackOperationId: String(prodOp._id),
                    });
                    newConsumption.emptySackOperationId = String(prodOp._id);
                }
            }
            app_1.io.emit('consumption', { consumption: newConsumption });
        }
        app_1.io.emit('stock_update', { products: yield productModel_1.Product.find() });
        const result = yield (0, query_1.queryData)(consumptionModel_1.Consumption, req);
        res.status(200).json({
            message: data.length > 1
                ? `${data.length} consumptions were created successfully`
                : 'Consumption was created successfully',
            result,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.createConsumption = createConsumption;
const deleteConsumption = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const item = yield consumptionModel_1.Consumption.findById(req.params.id);
        if (!item) {
            return res.status(404).json({ message: 'Consumption not found' });
        }
        const feedId = item.feedId;
        const consumptionAmount = Number(item.consumption || 0);
        const pro = yield productModel_1.Product.findById(feedId);
        if (pro) {
            const productName = item.feed || pro.name;
            if (!productName.toLowerCase().includes('water')) {
                // Reverse stock deduction
                yield productModel_1.Product.findByIdAndUpdate(feedId, {
                    $inc: { units: consumptionAmount },
                });
            }
            // Reverse Empty Sack production & stock
            if (pro.type === 'Feed') {
                const linkedOp = item.emptySackOperationId
                    ? yield operationModel_1.Operation.findById(item.emptySackOperationId)
                    : yield operationModel_1.Operation.findOne({ consumptionId: String(item._id) });
                if (linkedOp) {
                    const bagsToReverse = Number(linkedOp.quantity || 0);
                    yield operationModel_1.Operation.findByIdAndDelete(linkedOp._id);
                    const emptySack = linkedOp.productId
                        ? yield productModel_1.Product.findById(linkedOp.productId)
                        : yield (0, emptySack_1.findEmptySackProduct)(pro);
                    if (emptySack && bagsToReverse > 0) {
                        yield adjustEmptySackUnitsSafely(String(emptySack._id), -bagsToReverse);
                    }
                }
                else if (!item.emptySackOperationId) {
                    // Legacy consumption with no linked Operation record
                    const emptySack = yield (0, emptySack_1.findEmptySackProduct)(pro);
                    if (emptySack && consumptionAmount > 0) {
                        const bagUnits = roundQty(consumptionAmount / (pro.unitPerPurchase || 1));
                        yield adjustEmptySackUnitsSafely(String(emptySack._id), -bagUnits);
                    }
                }
            }
        }
        yield consumptionModel_1.Consumption.findByIdAndDelete(req.params.id);
        app_1.io.emit('stock_update', { products: yield productModel_1.Product.find() });
        const result = yield (0, query_1.queryData)(consumptionModel_1.Consumption, req);
        res.status(200).json({
            message: 'The consumption is deleted successfully',
            result,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.deleteConsumption = deleteConsumption;
const getConsumption = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const consumption = yield consumptionModel_1.Consumption.findById(req.params.id);
        if (!consumption) {
            return res.status(404).json({ message: 'Consumption not found' });
        }
        res.status(200).json({ data: consumption });
    }
    catch (error) {
        console.log(error);
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getConsumption = getConsumption;
const updateConsumption = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    var _a, _b, _c, _d;
    try {
        const oldConsumption = yield consumptionModel_1.Consumption.findById(req.params.id);
        if (!oldConsumption) {
            return res.status(404).json({ message: 'Consumption not found' });
        }
        if (req.body.createdAt === null || req.body.createdAt === '') {
            delete req.body.createdAt;
        }
        const feedId = oldConsumption.feedId;
        const pro = yield productModel_1.Product.findById(feedId);
        const linkedOp = oldConsumption.emptySackOperationId
            ? yield operationModel_1.Operation.findById(oldConsumption.emptySackOperationId)
            : yield operationModel_1.Operation.findOne({ consumptionId: String(oldConsumption._id) });
        // Sync inventory if consumption amount changed
        if (req.body.consumption !== undefined) {
            const oldAmount = Number(oldConsumption.consumption || 0);
            const newAmount = Number(req.body.consumption || 0);
            const diff = oldAmount - newAmount;
            if (pro) {
                req.body.amount = Number(pro.costPrice || 0) * newAmount;
                req.body.unitPrice = Number(pro.costPrice || 0);
            }
            if (diff !== 0 && pro) {
                const productName = oldConsumption.feed || pro.name;
                if (!productName.toLowerCase().includes('water')) {
                    // If decreasing stock (new > old, diff < 0), check availability
                    if (diff < 0) {
                        const amountToDeduct = Math.abs(diff);
                        if (pro.units < amountToDeduct) {
                            return res.status(400).json({
                                message: `Insufficient stock for ${pro.name}. Available: ${pro.units}`,
                            });
                        }
                    }
                    yield productModel_1.Product.updateOne(Object.assign({ _id: feedId }, (diff < 0 ? { units: { $gte: Math.abs(diff) } } : {})), { $inc: { units: diff } });
                }
                // Sync Empty Sacks stock + linked Production Operation
                if (pro.type === 'Feed') {
                    const uPP = pro.unitPerPurchase || 1;
                    const bagDelta = roundQty((newAmount - oldAmount) / uPP);
                    const newBagUnits = roundQty(newAmount / uPP);
                    const emptySack = ((linkedOp === null || linkedOp === void 0 ? void 0 : linkedOp.productId) ? yield productModel_1.Product.findById(linkedOp.productId) : null) ||
                        (yield (0, emptySack_1.findOrCreateEmptySackProduct)(pro));
                    if (bagDelta !== 0) {
                        yield adjustEmptySackUnitsSafely(String(emptySack._id), bagDelta);
                    }
                    if (linkedOp) {
                        if (newBagUnits > 0) {
                            yield operationModel_1.Operation.findByIdAndUpdate(linkedOp._id, Object.assign(Object.assign(Object.assign({ quantity: String(newBagUnits) }, (req.body.pen !== undefined ? { pen: req.body.pen } : {})), (req.body.staffName !== undefined ? { staffName: req.body.staffName } : {})), (req.body.createdAt !== undefined ? { createdAt: req.body.createdAt } : {})));
                        }
                        else {
                            yield operationModel_1.Operation.findByIdAndDelete(linkedOp._id);
                            req.body.emptySackOperationId = '';
                        }
                    }
                    else if (!oldConsumption.emptySackOperationId && newBagUnits > 0) {
                        const prodOp = yield operationModel_1.Operation.create({
                            operation: 'Production',
                            productId: String(emptySack._id),
                            productName: emptySack.name,
                            quantity: String(newBagUnits),
                            unitName: emptySack.purchaseUnit || 'Piece',
                            unitPerPurchase: 1,
                            pen: (_b = (_a = req.body.pen) !== null && _a !== void 0 ? _a : oldConsumption.pen) !== null && _b !== void 0 ? _b : '',
                            staffName: (_d = (_c = req.body.staffName) !== null && _c !== void 0 ? _c : oldConsumption.staffName) !== null && _d !== void 0 ? _d : '',
                            type: emptySack.type || 'General',
                            remark: `Auto-produced from ${pro.name} consumption`,
                            consumptionId: String(oldConsumption._id),
                            createdAt: req.body.createdAt || oldConsumption.createdAt || new Date(),
                        });
                        req.body.emptySackOperationId = String(prodOp._id);
                    }
                }
            }
        }
        else if (linkedOp) {
            const opUpdates = {};
            if (req.body.pen !== undefined)
                opUpdates.pen = req.body.pen;
            if (req.body.staffName !== undefined)
                opUpdates.staffName = req.body.staffName;
            if (req.body.createdAt !== undefined)
                opUpdates.createdAt = req.body.createdAt;
            if (Object.keys(opUpdates).length > 0) {
                yield operationModel_1.Operation.findByIdAndUpdate(linkedOp._id, opUpdates);
            }
        }
        const consumption = yield consumptionModel_1.Consumption.findByIdAndUpdate(req.params.id, req.body, {
            new: true,
            runValidators: true,
        });
        if (!consumption) {
            return res.status(404).json({ message: 'Consumption not found' });
        }
        app_1.io.emit('stock_update', { products: yield productModel_1.Product.find() });
        const result = yield (0, query_1.queryData)(consumptionModel_1.Consumption, req);
        res.status(200).json({
            message: 'The Consumption is updated successfully',
            result,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.updateConsumption = updateConsumption;
const getConsumptions = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const result = yield (0, query_1.queryData)(consumptionModel_1.Consumption, req);
        res.status(200).json(result);
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getConsumptions = getConsumptions;
const searchConsumptions = (req, res) => {
    return (0, query_1.search)(consumptionModel_1.Consumption, req, res);
};
exports.searchConsumptions = searchConsumptions;
