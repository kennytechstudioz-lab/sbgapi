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
const mongoose_1 = __importDefault(require("mongoose"));
const dotenv_1 = __importDefault(require("dotenv"));
const productModel_1 = require("../models/productModel");
const transactionModel_1 = require("../models/transactionModel");
const consumptionModel_1 = require("../models/consumptionModel");
const operationModel_1 = require("../models/operationModel");
const emptySack_1 = require("../utils/emptySack");
dotenv_1.default.config();
const MONGO_URI = process.env.MONGO_URI_CLOUD || '';
function reconcileEmptyBags() {
    return __awaiter(this, void 0, void 0, function* () {
        if (!MONGO_URI) {
            console.error('MONGO_URI is not defined');
            process.exit(1);
        }
        yield mongoose_1.default.connect(MONGO_URI);
        console.log('Connected to MongoDB');
        const feeds = yield productModel_1.Product.find({ type: 'Feed' });
        console.log(`Found ${feeds.length} feed products`);
        if (feeds.length === 0) {
            yield mongoose_1.default.disconnect();
            return;
        }
        const emptySack = yield (0, emptySack_1.findOrCreateEmptySackProduct)(feeds[0]);
        const emptySackId = emptySack._id.toString();
        let totalExpectedBags = 0;
        for (const feed of feeds) {
            const feedId = feed._id.toString();
            const factor = feed.unitPerPurchase || 1;
            const consumptions = yield consumptionModel_1.Consumption.find({ feedId });
            for (const c of consumptions) {
                const bags = Math.round((Number(c.consumption || 0) / factor) * 1000) / 1000;
                if (bags <= 0)
                    continue;
                totalExpectedBags += bags;
                const existingOp = (c.emptySackOperationId ? yield operationModel_1.Operation.findById(c.emptySackOperationId) : null) ||
                    (yield operationModel_1.Operation.findOne({ consumptionId: c._id.toString() }));
                if (!existingOp) {
                    const op = yield operationModel_1.Operation.create({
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
                    });
                    yield consumptionModel_1.Consumption.findByIdAndUpdate(c._id, {
                        emptySackOperationId: op._id.toString(),
                    });
                }
            }
        }
        // Calculate total Empty Sacks sold
        const transactions = yield transactionModel_1.Transaction.find({
            isProfit: true,
            status: true,
            $or: [
                { 'cartProducts._id': emptySackId },
                { 'product._id': emptySackId },
            ],
        });
        let totalSoldBags = 0;
        transactions.forEach((t) => {
            if (Array.isArray(t.cartProducts)) {
                t.cartProducts.forEach((p) => {
                    if (p._id.toString() === emptySackId) {
                        totalSoldBags += Number(p.cartUnits || 0) * Number(p.unitPerPurchase || 1);
                    }
                });
            }
            if (t.product && t.product._id && t.product._id.toString() === emptySackId) {
                totalSoldBags += Number(t.product.cartUnits || 0) * Number(t.product.unitPerPurchase || 1);
            }
        });
        const correctStock = Math.max(0, Math.round((totalExpectedBags - totalSoldBags) * 100) / 100);
        console.log(`Reconciling "${emptySack.name}" (${emptySackId}): expected=${totalExpectedBags}, sold=${totalSoldBags}, current=${emptySack.units}, target=${correctStock}`);
        yield productModel_1.Product.findByIdAndUpdate(emptySackId, {
            units: correctStock,
            isSelling: true,
            isProducing: true,
        });
        console.log('Empty bags reconciliation complete');
        yield mongoose_1.default.disconnect();
    });
}
reconcileEmptyBags().catch((err) => {
    console.error(err);
    process.exit(1);
});
