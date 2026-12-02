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
exports.restoreToPenDistributions = exports.deductFromPenDistributions = exports.adjustPenDistribution = void 0;
const productModel_1 = require("../models/productModel");
const penModel_1 = require("../models/penModel");
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/**
 * Adjust a product's penDistributions entry for a specific pen by `deltaUnits` (+ to add, - to deduct).
 * Matches by penId first, then case-insensitive penName. Creates the entry if adding positive units.
 */
const adjustPenDistribution = (productId, penId, penName, deltaUnits) => __awaiter(void 0, void 0, void 0, function* () {
    const delta = Math.round(Number(deltaUnits) || 0);
    if (!productId || delta === 0 || (!penId && !penName))
        return;
    const product = yield productModel_1.Product.findById(productId);
    if (!product)
        return;
    let resolvedPenId = penId ? String(penId).trim() : '';
    let resolvedPenName = penName ? String(penName).trim() : '';
    if (!resolvedPenId && resolvedPenName) {
        const penDoc = yield penModel_1.Pen.findOne({ name: new RegExp(`^${escapeRegex(resolvedPenName)}$`, 'i') });
        if (penDoc) {
            resolvedPenId = penDoc._id.toString();
            resolvedPenName = penDoc.name;
        }
    }
    else if (resolvedPenId && !resolvedPenName) {
        const penDoc = yield penModel_1.Pen.findById(resolvedPenId);
        if (penDoc)
            resolvedPenName = penDoc.name;
    }
    if (!resolvedPenId && !resolvedPenName)
        return;
    const dists = (product.penDistributions || []).map((d) => typeof d.toObject === 'function' ? d.toObject() : Object.assign({}, d));
    const idx = dists.findIndex((d) => (resolvedPenId && d.penId && String(d.penId) === resolvedPenId) ||
        (resolvedPenName && d.penName && String(d.penName).trim().toLowerCase() === resolvedPenName.toLowerCase()));
    if (idx >= 0) {
        const nextUnits = Math.max(0, Math.round((Number(dists[idx].units) || 0) + delta));
        dists[idx] = Object.assign(Object.assign({}, dists[idx]), { penId: dists[idx].penId || resolvedPenId, penName: dists[idx].penName || resolvedPenName, units: nextUnits });
    }
    else if (delta > 0) {
        dists.push({
            penId: resolvedPenId,
            penName: resolvedPenName,
            units: delta,
        });
    }
    else {
        return;
    }
    yield productModel_1.Product.findByIdAndUpdate(productId, { $set: { penDistributions: dists } });
});
exports.adjustPenDistribution = adjustPenDistribution;
/**
 * Deduct `amount` pieces from a product's penDistributions (only when penDistributions is populated).
 * Prefers `preferredPenId`/`preferredPenName` if provided, otherwise deducts from highest-stock pens first.
 */
const deductFromPenDistributions = (productId, amount, preferredPenId, preferredPenName) => __awaiter(void 0, void 0, void 0, function* () {
    const toDeduct = Math.round(Number(amount) || 0);
    if (!productId || toDeduct <= 0)
        return [];
    const product = yield productModel_1.Product.findById(productId);
    if (!product || !Array.isArray(product.penDistributions) || product.penDistributions.length === 0) {
        return [];
    }
    const dists = product.penDistributions.map((d) => (Object.assign(Object.assign({}, (typeof d.toObject === 'function' ? d.toObject() : d)), { units: Math.max(0, Math.round(Number(d.units) || 0)) })));
    let remaining = toDeduct;
    const deductions = [];
    const indices = dists.map((_, i) => i).sort((a, b) => {
        var _a, _b;
        const aPref = (preferredPenId && String(dists[a].penId) === String(preferredPenId)) ||
            (preferredPenName && ((_a = dists[a].penName) === null || _a === void 0 ? void 0 : _a.trim().toLowerCase()) === preferredPenName.trim().toLowerCase());
        const bPref = (preferredPenId && String(dists[b].penId) === String(preferredPenId)) ||
            (preferredPenName && ((_b = dists[b].penName) === null || _b === void 0 ? void 0 : _b.trim().toLowerCase()) === preferredPenName.trim().toLowerCase());
        if (aPref && !bPref)
            return -1;
        if (!aPref && bPref)
            return 1;
        return dists[b].units - dists[a].units;
    });
    for (const idx of indices) {
        if (remaining <= 0)
            break;
        const avail = dists[idx].units;
        if (avail <= 0)
            continue;
        const take = Math.min(avail, remaining);
        dists[idx].units = avail - take;
        remaining -= take;
        deductions.push({
            penId: dists[idx].penId ? String(dists[idx].penId) : '',
            penName: dists[idx].penName || '',
            units: take,
        });
    }
    if (deductions.length > 0) {
        yield productModel_1.Product.findByIdAndUpdate(productId, { $set: { penDistributions: dists } });
    }
    return deductions;
});
exports.deductFromPenDistributions = deductFromPenDistributions;
/**
 * Restore `amount` pieces back into a product's penDistributions (e.g. on reversal/delete/edit).
 */
const restoreToPenDistributions = (productId, amount, savedDeductions) => __awaiter(void 0, void 0, void 0, function* () {
    const toRestore = Math.round(Number(amount) || 0);
    if (!productId || toRestore <= 0)
        return;
    const product = yield productModel_1.Product.findById(productId);
    if (!product || !Array.isArray(product.penDistributions) || product.penDistributions.length === 0) {
        return;
    }
    const dists = product.penDistributions.map((d) => (Object.assign(Object.assign({}, (typeof d.toObject === 'function' ? d.toObject() : d)), { units: Math.max(0, Math.round(Number(d.units) || 0)) })));
    if (Array.isArray(savedDeductions) && savedDeductions.length > 0) {
        let remaining = toRestore;
        for (const ded of savedDeductions) {
            if (remaining <= 0)
                break;
            const add = Math.min(remaining, Math.round(Number(ded.units) || 0));
            const idx = dists.findIndex((d) => (ded.penId && d.penId && String(d.penId) === String(ded.penId)) ||
                (ded.penName && d.penName && d.penName.trim().toLowerCase() === ded.penName.trim().toLowerCase()));
            if (idx >= 0) {
                dists[idx].units += add;
            }
            else if (ded.penId || ded.penName) {
                dists.push({ penId: ded.penId, penName: ded.penName, units: add });
            }
            remaining -= add;
        }
        if (remaining > 0 && dists.length > 0) {
            dists[0].units += remaining;
        }
    }
    else {
        dists[0].units += toRestore;
    }
    yield productModel_1.Product.findByIdAndUpdate(productId, { $set: { penDistributions: dists } });
});
exports.restoreToPenDistributions = restoreToPenDistributions;
