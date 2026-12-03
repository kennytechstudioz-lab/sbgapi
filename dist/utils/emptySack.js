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
exports.findOrCreateEmptySackProduct = exports.findEmptySackProduct = exports.EMPTY_SACK_NAME_REGEX = void 0;
const productModel_1 = require("../models/productModel");
exports.EMPTY_SACK_NAME_REGEX = /^empty\s*(sacks?|bags?)$/i;
/**
 * Resolves the farm's consolidated sellable Empty Sacks product so all feed
 * consumptions credit the same sellable stock item (e.g. "Empty sacks").
 */
const findEmptySackProduct = (feedProduct) => __awaiter(void 0, void 0, void 0, function* () {
    // 1. Prefer the consolidated sellable "Empty sacks" / "Empty sack" / "Empty bag" product
    let emptySack = yield productModel_1.Product.findOne({
        name: exports.EMPTY_SACK_NAME_REGEX,
        isSelling: true,
    });
    if (emptySack)
        return emptySack;
    // 2. Next, any consolidated product named "Empty sacks" / "Empty sack" / "Empty bag"
    emptySack = yield productModel_1.Product.findOne({
        name: exports.EMPTY_SACK_NAME_REGEX,
    });
    if (emptySack)
        return emptySack;
    // 3. Fallback: legacy per-feed empty bag product linked via pId
    if (feedProduct === null || feedProduct === void 0 ? void 0 : feedProduct._id) {
        emptySack = yield productModel_1.Product.findOne({
            pId: String(feedProduct._id),
            name: /empty/i,
        });
        if (emptySack)
            return emptySack;
    }
    return null;
});
exports.findEmptySackProduct = findEmptySackProduct;
/**
 * Finds the consolidated Empty Sacks product (ensuring it is sellable & producible)
 * or creates one ready for stock tracking and sales.
 */
const findOrCreateEmptySackProduct = (feedProduct) => __awaiter(void 0, void 0, void 0, function* () {
    const existing = yield (0, exports.findEmptySackProduct)(feedProduct);
    if (existing) {
        const updates = {};
        if (!existing.isSelling)
            updates.isSelling = true;
        if (!existing.isProducing)
            updates.isProducing = true;
        if (!existing.purchaseUnit)
            updates.purchaseUnit = 'Piece';
        if (Object.keys(updates).length > 0) {
            const updated = yield productModel_1.Product.findByIdAndUpdate(existing._id, updates, {
                new: true,
            });
            if (updated)
                return updated;
        }
        return existing;
    }
    return productModel_1.Product.create({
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
    });
});
exports.findOrCreateEmptySackProduct = findOrCreateEmptySackProduct;
