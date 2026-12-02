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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.updatePenQuantity = exports.transferLivestock = exports.getProductStocks = exports.deleteProductStocking = exports.updateProductStock = exports.postProductStock = exports.searchProducts = exports.deleteProduct = exports.getProducts = exports.updateProduct = exports.getAProduct = exports.createProduct = void 0;
const productModel_1 = require("../models/productModel");
const query_1 = require("../utils/query");
const fileUpload_1 = require("../utils/fileUpload");
const errorHandler_1 = require("../utils/errorHandler");
const app_1 = require("../app");
const body_1 = require("../utils/body");
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const userModel_1 = require("../models/users/userModel");
const createProduct = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const uploadedFiles = yield (0, fileUpload_1.uploadFilesToS3)(req);
        uploadedFiles.forEach((file) => {
            req.body[file.fieldName] = file.s3Url;
        });
        (0, body_1.parseJsonFields)(req, ['penDistributions']);
        if (typeof req.body.penDistributions === 'string') {
            try {
                req.body.penDistributions = JSON.parse(req.body.penDistributions);
            }
            catch (e) {
                console.error("Error parsing penDistributions:", e);
            }
        }
        if (req.body.type === 'Livestock') {
            const distributions = req.body.penDistributions || [];
            const totalUnits = Number(req.body.units) || 0;
            const distributedUnits = distributions.reduce((sum, d) => sum + Number(d.units), 0);
            if (distributedUnits > totalUnits) {
                return res.status(400).json({
                    message: `Total distributed units (${distributedUnits}) exceeds product quantity (${totalUnits})`
                });
            }
        }
        yield productModel_1.Product.create(req.body);
        const result = yield (0, query_1.queryData)(productModel_1.Product, req);
        res.status(200).json(Object.assign({ message: 'Product is created successfully' }, result));
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.createProduct = createProduct;
const getAProduct = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const product = yield productModel_1.Product.findById(req.params.id);
        if (!product) {
            return res.status(404).json({ message: 'product not found' });
        }
        res.status(200).json({ data: product });
    }
    catch (error) {
        console.log(error);
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getAProduct = getAProduct;
const updateProduct = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const uploadedFiles = yield (0, fileUpload_1.uploadFilesToS3)(req);
        uploadedFiles.forEach((file) => {
            req.body[file.fieldName] = file.s3Url;
        });
        (0, body_1.parseJsonFields)(req, ['penDistributions']);
        if (typeof req.body.penDistributions === 'string') {
            try {
                req.body.penDistributions = JSON.parse(req.body.penDistributions);
            }
            catch (e) {
                console.error("Error parsing penDistributions:", e);
            }
        }
        if (req.body.type === 'Livestock' || req.body.isSelling) {
            const distributions = req.body.penDistributions || [];
            let totalUnits = Number(req.body.units);
            if (isNaN(totalUnits) || totalUnits === 0) {
                const existingProduct = yield productModel_1.Product.findById(req.params.id);
                totalUnits = existingProduct ? existingProduct.units : 0;
            }
            const distributedUnits = distributions.reduce((sum, d) => sum + Number(d.units), 0);
            if (distributedUnits > totalUnits) {
                return res.status(400).json({
                    message: `Total distributed units (${distributedUnits}) exceeds product quantity (${totalUnits})`
                });
            }
        }
        const product = yield productModel_1.Product.findByIdAndUpdate(req.params.id, req.body, {
            new: true,
            runValidators: true,
        });
        if (!product) {
            return res.status(404).json({ message: 'product not found' });
        }
        const result = yield (0, query_1.queryData)(productModel_1.Product, req);
        res.status(200).json(Object.assign({ message: 'The product is updated successfully' }, result));
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.updateProduct = updateProduct;
const getProducts = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const result = yield (0, query_1.queryData)(productModel_1.Product, req);
        res.status(200).json(result);
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getProducts = getProducts;
const deleteProduct = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        yield productModel_1.Product.findByIdAndDelete(req.params.id);
        yield productModel_1.Stocking.findOneAndDelete({ productId: req.params.id });
        const result = yield (0, query_1.queryData)(productModel_1.Product, req);
        res.status(200).json(result);
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.deleteProduct = deleteProduct;
const searchProducts = (req, res) => {
    return (0, query_1.search)(productModel_1.Product, req, res);
};
exports.searchProducts = searchProducts;
// export const postProductStock = async (
//   req: Request,
//   res: Response
// ): Promise<void> => {
//   try {
//     const isProfit = req.body.isProfit === true || req.body.isProfit === 'true'
//     const units = Number(req.body.units)
//     if (isNaN(units)) {
//       res.status(400).json({ message: 'Invalid units value' })
//     }
//     await Product.findByIdAndUpdate(req.body.productId, {
//       $inc: { units: isProfit ? units : -units },
//     })
//     const stocking = await Stocking.create(req.body)
//     const result = await queryData<IStocking>(Stocking, req)
//     io.emit("stocking", { stocking, production: stocking })
//     if (!isProfit) {
//       io.emit("motality", { stocking })
//     }
//     res.status(200).json({
//       message: 'Product stock record has been created successfully',
//       result,
//     })
//   } catch (error: any) {
//     handleError(res, undefined, undefined, error)
//   }
// }
const postProductStock = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const isProfit = req.body.isProfit === true || req.body.isProfit === 'true';
        const units = Number(req.body.units);
        if (isNaN(units) || units <= 0) {
            res.status(400).json({ message: 'Invalid units value' });
            return;
        }
        const product = yield productModel_1.Product.findById(req.body.productId);
        if (!product) {
            res.status(404).json({ message: 'Product not found' });
            return;
        }
        // ✅ Prevent stock going below 0
        if (!isProfit && product.units < units) {
            res.status(400).json({
                message: 'Insufficient stock available',
            });
            return;
        }
        // ✅ Update safely
        yield productModel_1.Product.findByIdAndUpdate(req.body.productId, {
            $inc: { units: isProfit ? units : -units },
        });
        if (req.body.parentProductId) {
            const stock = yield productModel_1.Product.findById(req.body.parentProductId);
            const percent = req.body.units / (stock.units);
            yield productModel_1.Product.findByIdAndUpdate(req.body.parentProductId, { percentageProduction: percent });
            req.body.percentageProduction = percent;
            req.body.purchaseUnit = product.purchaseUnit;
            req.body.unitPerPurchase = product.unitPerPurchase;
        }
        const stocking = yield productModel_1.Stocking.create(req.body);
        const result = yield (0, query_1.queryData)(productModel_1.Stocking, req);
        app_1.io.emit('stocking', { stocking, production: stocking });
        if (!isProfit) {
            app_1.io.emit('motality', { stocking });
        }
        res.status(200).json({
            message: 'Product stock record has been created successfully',
            result,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.postProductStock = postProductStock;
const updateProductStock = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const isProfit = req.body.isProfit === true || req.body.isProfit === 'true';
        const units = Number(req.body.units);
        if (isNaN(units)) {
            res.status(400).json({ message: 'Invalid units value' });
        }
        yield productModel_1.Product.findByIdAndUpdate(req.body.productId, {
            $inc: { units: isProfit ? units : -units },
        });
        yield productModel_1.Stocking.create(req.body);
        const result = yield (0, query_1.queryData)(productModel_1.Stocking, req);
        res.status(200).json({
            message: 'Product stock record has been created successfully',
            result,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.updateProductStock = updateProductStock;
const deleteProductStocking = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const stock = yield productModel_1.Stocking.findByIdAndDelete(req.params.id);
        if (!stock) {
            return res.status(404).json({ message: 'stock not found' });
        }
        yield productModel_1.Product.findByIdAndUpdate(req.body.productId, {
            $inc: { units: stock.isProfit ? -stock.units : stock.units },
        });
        const result = yield (0, query_1.queryData)(productModel_1.Stocking, req);
        res.status(200).json(result);
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.deleteProductStocking = deleteProductStocking;
const getProductStocks = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const result = yield (0, query_1.queryData)(productModel_1.Stocking, req);
        res.status(200).json(result);
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getProductStocks = getProductStocks;
const transferLivestock = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const { fromPenId, toPenId, toPenName, quantity, transferAs } = req.body;
        const unitsToTransfer = Number(quantity);
        if (isNaN(unitsToTransfer) || unitsToTransfer <= 0) {
            res.status(400).json({ message: 'Invalid quantity' });
            return;
        }
        const product = yield productModel_1.Product.findById(req.params.id);
        if (!product) {
            res.status(404).json({ message: 'Product not found' });
            return;
        }
        if (!product.penDistributions) {
            product.penDistributions = [];
        }
        const fromDistribution = product.penDistributions.find(d => d.penId === fromPenId);
        if (!fromDistribution || fromDistribution.units < unitsToTransfer) {
            res.status(400).json({ message: 'Insufficient livestock in the source pen' });
            return;
        }
        const targetName = transferAs ? transferAs.trim() : product.name;
        if (targetName !== product.name) {
            // Inter-product transfer
            product.units -= unitsToTransfer;
            fromDistribution.units -= unitsToTransfer;
            if (fromDistribution.units === 0) {
                product.penDistributions = product.penDistributions.filter(d => d.penId !== fromPenId);
            }
            yield product.save();
            let targetProduct = yield productModel_1.Product.findOne({ name: targetName });
            if (targetProduct) {
                // Increment existing product
                targetProduct.units += unitsToTransfer;
                if (!targetProduct.penDistributions)
                    targetProduct.penDistributions = [];
                let toDistribution = targetProduct.penDistributions.find(d => d.penId === toPenId);
                if (toDistribution) {
                    toDistribution.units += unitsToTransfer;
                }
                else {
                    targetProduct.penDistributions.push({
                        penId: toPenId,
                        penName: toPenName,
                        units: unitsToTransfer,
                        dateOfBirth: fromDistribution.dateOfBirth
                    });
                }
                yield targetProduct.save();
            }
            else {
                // Create new product copying source traits
                const newProductData = Object.assign({}, product.toObject());
                delete newProductData._id;
                delete newProductData.createdAt;
                delete newProductData.updatedAt;
                newProductData.name = targetName;
                newProductData.units = unitsToTransfer;
                newProductData.penDistributions = [{
                        penId: toPenId,
                        penName: toPenName,
                        units: unitsToTransfer,
                        dateOfBirth: fromDistribution.dateOfBirth
                    }];
                yield productModel_1.Product.create(newProductData);
            }
        }
        else {
            // Normal intra-product transfer
            fromDistribution.units -= unitsToTransfer;
            let toDistribution = product.penDistributions.find(d => d.penId === toPenId);
            if (toDistribution) {
                toDistribution.units += unitsToTransfer;
            }
            else {
                product.penDistributions.push({
                    penId: toPenId,
                    penName: toPenName,
                    units: unitsToTransfer,
                    dateOfBirth: fromDistribution.dateOfBirth
                });
            }
            if (fromDistribution.units === 0) {
                product.penDistributions = product.penDistributions.filter(d => d.penId !== fromPenId);
            }
            yield product.save();
        }
        let returnProducts = [product];
        if (targetName !== product.name) {
            const createdTarget = yield productModel_1.Product.findOne({ name: targetName });
            if (createdTarget)
                returnProducts.push(createdTarget);
        }
        res.status(200).json({
            message: 'Livestock transferred successfully',
            updatedProducts: returnProducts
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.transferLivestock = transferLivestock;
const updatePenQuantity = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        // 1. Authenticate & enforce CEO or Director role
        const authHeader = req.headers.authorization;
        if (!authHeader || !authHeader.startsWith('Bearer ')) {
            res.status(401).json({ message: 'Unauthorized: Please sign in again.' });
            return;
        }
        const token = authHeader.split(' ')[1];
        let decoded;
        try {
            decoded = jsonwebtoken_1.default.verify(token, process.env.JWT_SECRET || '');
        }
        catch (_a) {
            res.status(401).json({ message: 'Invalid or expired session token.' });
            return;
        }
        const caller = (decoded === null || decoded === void 0 ? void 0 : decoded.userId) ? yield userModel_1.User.findById(decoded.userId).select('-password') : null;
        if (!caller) {
            res.status(401).json({ message: 'User not found.' });
            return;
        }
        const roleText = `${caller.staffPositions || ''},${caller.roles || ''}`.toLowerCase();
        const isAuthorized = roleText.includes('ceo') || roleText.includes('director');
        if (!isAuthorized) {
            res.status(403).json({
                message: 'Access Denied: Only CEO or Director can edit pen quantities.',
            });
            return;
        }
        // 2. Validate payload
        const { penId, penName, newUnits, reason } = req.body;
        const parsedNewUnits = Math.round(Number(newUnits));
        if (isNaN(parsedNewUnits) || parsedNewUnits < 0) {
            res.status(400).json({ message: 'Invalid quantity. Must be 0 or greater.' });
            return;
        }
        if (!penId && !penName) {
            res.status(400).json({ message: 'Pen identifier is required.' });
            return;
        }
        const product = yield productModel_1.Product.findById(req.params.id);
        if (!product) {
            res.status(404).json({ message: 'Product not found.' });
            return;
        }
        const dists = (product.penDistributions || []).map((d) => typeof d.toObject === 'function' ? d.toObject() : Object.assign({}, d));
        const idx = dists.findIndex((d) => (penId && d.penId && String(d.penId) === String(penId)) ||
            (penName && d.penName && String(d.penName).trim().toLowerCase() === String(penName).trim().toLowerCase()));
        const oldPenUnits = idx >= 0 ? Math.round(Number(dists[idx].units) || 0) : 0;
        const diff = parsedNewUnits - oldPenUnits;
        if (idx >= 0) {
            if (parsedNewUnits === 0) {
                dists.splice(idx, 1);
            }
            else {
                dists[idx] = Object.assign(Object.assign({}, dists[idx]), { units: parsedNewUnits });
            }
        }
        else if (parsedNewUnits > 0) {
            dists.push({
                penId: penId ? String(penId) : '',
                penName: penName ? String(penName) : '',
                units: parsedNewUnits,
            });
        }
        const distributedSum = dists.reduce((sum, d) => sum + Math.round(Number(d.units) || 0), 0);
        const nextGlobalUnits = Math.max(distributedSum, Math.max(0, Math.round((Number(product.units) || 0) + diff)));
        const updatedProduct = yield productModel_1.Product.findByIdAndUpdate(product._id, {
            $set: {
                units: nextGlobalUnits,
                penDistributions: dists,
            },
        }, { new: true });
        // 3. Log audit trail entry in Stocking when quantity changed
        if (diff !== 0) {
            yield productModel_1.Stocking.create({
                staffName: caller.fullName || caller.username || 'CEO/Director',
                name: product.name,
                picture: product.picture,
                reason: (reason && String(reason).trim()) ||
                    `Emergency pen quantity correction in ${penName || penId} (${oldPenUnits} → ${parsedNewUnits})`,
                units: Math.abs(diff),
                productId: product._id.toString(),
                amount: 0,
                isProfit: diff > 0,
                pen: penName || '',
                purchaseUnit: product.purchaseUnit,
                unitPerPurchase: product.unitPerPurchase || 1,
            });
        }
        app_1.io.emit('stock_update', { products: yield productModel_1.Product.find() });
        res.status(200).json({
            message: `${product.name} quantity in ${penName || 'pen'} updated successfully.`,
            updatedProducts: updatedProduct ? [updatedProduct] : [],
            product: updatedProduct,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.updatePenQuantity = updatePenQuantity;
