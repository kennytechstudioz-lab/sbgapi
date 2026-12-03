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
exports.deleteReportHistory = exports.getReportHistory = exports.sendOperationsReport = exports.searchOperations = exports.deleteOperation = exports.getOperations = exports.updateOperation = exports.getOperation = exports.createOperation = exports.getPerformanceSummary = void 0;
const query_1 = require("../utils/query");
const fileUpload_1 = require("../utils/fileUpload");
const errorHandler_1 = require("../utils/errorHandler");
const operationModel_1 = require("../models/operationModel");
const productModel_1 = require("../models/productModel");
const consumptionModel_1 = require("../models/consumptionModel");
const mortalityModel_1 = require("../models/mortalityModel");
const serviceModel_1 = require("../models/serviceModel");
const companyModel_1 = require("../models/company/companyModel");
const operationReportModel_1 = require("../models/operationReportModel");
const exceljs_1 = __importDefault(require("exceljs"));
const nodemailer_1 = __importDefault(require("nodemailer"));
const penDistribution_1 = require("../utils/penDistribution");
const getPerformanceSummary = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const { dateFrom, dateTo } = req.query;
        const filter = { operation: 'Production' };
        if (dateFrom && dateTo) {
            filter.createdAt = {
                $gte: new Date(dateFrom),
                $lte: new Date(dateTo)
            };
        }
        const operations = yield operationModel_1.Operation.find(filter).lean();
        const consumptionFilter = {};
        if (dateFrom && dateTo) {
            consumptionFilter.createdAt = {
                $gte: new Date(dateFrom),
                $lte: new Date(dateTo)
            };
        }
        const consumptions = yield consumptionModel_1.Consumption.find(consumptionFilter).lean();
        // Group by Date (YYYY-MM-DD) and Pen
        const summaryMap = {};
        operations.forEach(op => {
            var _a;
            const date = new Date(op.createdAt).toISOString().split('T')[0];
            const key = `${date}_${op.pen}`;
            if (!summaryMap[key]) {
                summaryMap[key] = {
                    date,
                    pen: op.pen,
                    penId: op.penId,
                    staffNames: new Set([op.staffName]),
                    eggBreakdown: {}, // columnId -> units
                    totalManure: 0,
                    emptyBags: 0,
                    totalEggUnits: 0
                };
            }
            else {
                summaryMap[key].staffNames.add(op.staffName);
            }
            const target = summaryMap[key];
            // Handle Eggs
            if (op.productionData && op.productionData.length > 0) {
                op.productionData.forEach(data => {
                    const units = Number(data.units || 0);
                    target.eggBreakdown[data.columnId] = (target.eggBreakdown[data.columnId] || 0) + units;
                    target.totalEggUnits += units;
                });
            }
            // Handle Manure
            if ((_a = op.productName) === null || _a === void 0 ? void 0 : _a.toLowerCase().includes('manure')) {
                target.totalManure += Number(op.quantity || 0);
            }
        });
        // Mix in Feed Consumptions (only Feed generates empty bags)
        consumptions.forEach(c => {
            if (c.type && c.type !== 'Feed')
                return;
            const date = new Date(c.createdAt).toISOString().split('T')[0];
            const key = `${date}_${c.pen}`;
            if (summaryMap[key]) {
                summaryMap[key].emptyBags += Number(c.consumption || 0);
            }
            else {
                // If there's consumption but no production recorded yet for that pen/day
                summaryMap[key] = {
                    date,
                    pen: c.pen,
                    staffNames: new Set([c.staffName]),
                    eggBreakdown: {},
                    totalManure: 0,
                    emptyBags: Number(c.consumption || 0),
                    totalEggUnits: 0
                };
            }
        });
        const result = Object.values(summaryMap).map((item) => (Object.assign(Object.assign({}, item), { staffName: Array.from(item.staffNames).join(', '), staffNames: undefined // clean up
         }))).sort((a, b) => b.date.localeCompare(a.date));
        res.status(200).json(result);
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getPerformanceSummary = getPerformanceSummary;
const sanitizeProductionData = (productionData) => {
    if (!Array.isArray(productionData))
        return [];
    return productionData.map((entry) => (Object.assign(Object.assign({}, entry), { units: Math.max(0, Math.round(Number(entry.units) || 0)) })));
};
const createOperation = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    var _a, _b;
    try {
        const uploadedFiles = yield (0, fileUpload_1.uploadFilesToS3)(req);
        uploadedFiles.forEach((file) => {
            req.body[file.fieldName] = file.s3Url;
        });
        const data = Array.isArray(req.body) ? req.body : [req.body];
        for (const item of data) {
            if (!item.createdAt) {
                item.createdAt = new Date();
            }
            if (Array.isArray(item.productionData)) {
                item.productionData = sanitizeProductionData(item.productionData);
            }
            const pro = item.productId ? yield productModel_1.Product.findById(item.productId) : null;
            if (pro) {
                if (!item.type)
                    item.type = pro.type;
                item.unitPerPurchase = Number(pro.unitPerPurchase) || 1;
                if (!item.unitName && pro.purchaseUnit && !pro.name.toLowerCase().includes('manure')) {
                    item.unitName = pro.purchaseUnit;
                }
            }
            yield operationModel_1.Operation.create(item);
            // If a product is linked, sum production units and add to stock
            if (item.productId && pro) {
                const productionData = item.productionData || [];
                const totalUnits = productionData.reduce((sum, entry) => sum + Math.round(Number(entry.units || 0)), 0) + Number(item.quantity || 0);
                if (totalUnits > 0) {
                    // 1) Update base product stock & pen distribution
                    yield productModel_1.Product.findByIdAndUpdate(item.productId, {
                        $inc: { units: totalUnits },
                    });
                    if (item.penId || item.pen) {
                        yield (0, penDistribution_1.adjustPenDistribution)(item.productId, item.penId, item.pen, totalUnits);
                    }
                    // 2) Specialized Manure Bag Handling
                    if (((_a = item.productName) === null || _a === void 0 ? void 0 : _a.toLowerCase().includes('manure')) && ((_b = item.unitName) === null || _b === void 0 ? void 0 : _b.toLowerCase().includes('bag'))) {
                        const bagName = `${item.unitName} of ${item.productName}`;
                        const emptyBag = yield productModel_1.Product.findOne({ name: bagName });
                        if (emptyBag) {
                            yield productModel_1.Product.findByIdAndUpdate(emptyBag._id, {
                                $inc: { units: Number(item.quantity) },
                                picture: pro.picture,
                                costPrice: pro.costPrice,
                                price: pro.price,
                            });
                        }
                        else {
                            yield productModel_1.Product.create({
                                name: bagName,
                                pId: pro._id,
                                units: Number(item.quantity),
                                unitPerPurchase: 1,
                                type: 'General',
                                isBuyable: true,
                                isProducing: false,
                                picture: pro.picture,
                                purchaseUnit: item.unitName,
                                costPrice: pro.costPrice,
                                price: pro.price,
                            });
                        }
                    }
                }
            }
        }
        const result = yield (0, query_1.queryData)(operationModel_1.Operation, req);
        res.status(200).json({
            message: data.length > 1 ? `${data.length} operations were created successfully` : 'Operation was created successfully',
            result,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.createOperation = createOperation;
const getOperation = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const operation = yield operationModel_1.Operation.findById(req.params.id);
        if (!operation) {
            return res.status(404).json({ message: 'operation not found' });
        }
        res.status(200).json({ data: operation });
    }
    catch (error) {
        console.log(error);
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getOperation = getOperation;
const updateOperation = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    var _a, _b;
    try {
        const uploadedFiles = yield (0, fileUpload_1.uploadFilesToS3)(req);
        uploadedFiles.forEach((file) => {
            req.body[file.fieldName] = file.s3Url;
        });
        const oldOperation = yield operationModel_1.Operation.findById(req.params.id);
        if (!oldOperation) {
            return res.status(404).json({ message: 'Operation not found' });
        }
        if (req.body.createdAt === null || req.body.createdAt === '') {
            delete req.body.createdAt;
        }
        if (Array.isArray(req.body.productionData)) {
            req.body.productionData = sanitizeProductionData(req.body.productionData);
        }
        // Sync inventory if production units changed
        if (oldOperation.productId && (req.body.productionData || req.body.quantity !== undefined)) {
            const oldProductionData = oldOperation.productionData || [];
            const oldTotalUnits = oldProductionData.reduce((sum, entry) => sum + Number(entry.units || 0), 0) + Number(oldOperation.quantity || 0);
            const newProductionData = req.body.productionData || oldOperation.productionData || [];
            const newTotalUnits = newProductionData.reduce((sum, entry) => sum + Math.round(Number(entry.units || 0)), 0) + Number(req.body.quantity !== undefined ? req.body.quantity : oldOperation.quantity || 0);
            const diff = Math.round((newTotalUnits - oldTotalUnits) * 1000) / 1000;
            if (diff !== 0) {
                const pro = yield productModel_1.Product.findById(oldOperation.productId);
                if (pro) {
                    // Check if decreasing stock (diff < 0), ensure no negative result
                    if (diff < 0 && pro.units < Math.abs(diff)) {
                        return res.status(400).json({
                            message: `Insufficient stock to update operation for ${pro.name}. Available: ${pro.units}`
                        });
                    }
                    yield productModel_1.Product.findByIdAndUpdate(oldOperation.productId, {
                        $inc: { units: diff },
                    });
                    if (oldOperation.penId || oldOperation.pen) {
                        yield (0, penDistribution_1.adjustPenDistribution)(oldOperation.productId, oldOperation.penId, oldOperation.pen, diff);
                    }
                    // Specialized Manure Bag Handling
                    if (((_a = oldOperation.productName) === null || _a === void 0 ? void 0 : _a.toLowerCase().includes('manure')) && ((_b = oldOperation.unitName) === null || _b === void 0 ? void 0 : _b.toLowerCase().includes('bag'))) {
                        const bagName = `${oldOperation.unitName} of ${oldOperation.productName}`;
                        const emptyBag = yield productModel_1.Product.findOne({ name: bagName });
                        if (emptyBag) {
                            const oldQty = Number(oldOperation.quantity || 0);
                            const newQty = Number(req.body.quantity !== undefined ? req.body.quantity : oldOperation.quantity || 0);
                            const qtyDiff = newQty - oldQty;
                            if (qtyDiff !== 0) {
                                yield productModel_1.Product.findByIdAndUpdate(emptyBag._id, {
                                    $inc: { units: qtyDiff },
                                });
                            }
                        }
                    }
                }
            }
        }
        const operation = yield operationModel_1.Operation.findByIdAndUpdate(req.params.id, req.body, {
            new: true,
            runValidators: true,
        });
        if (!operation) {
            return res.status(404).json({ message: 'Operation not found' });
        }
        const result = yield (0, query_1.queryData)(operationModel_1.Operation, req);
        res.status(200).json({
            message: 'The operation is updated successfully',
            result,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.updateOperation = updateOperation;
const getOperations = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const result = yield (0, query_1.queryData)(operationModel_1.Operation, req);
        res.status(200).json(result);
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getOperations = getOperations;
const deleteOperation = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    var _a, _b;
    try {
        const item = yield operationModel_1.Operation.findById(req.params.id);
        if (!item) {
            return res.status(404).json({ message: 'Operation not found' });
        }
        // If it's a production record, reverse the stock update
        if (item.productId) {
            const productionData = item.productionData || [];
            const totalUnits = productionData.reduce((sum, entry) => sum + Number(entry.units || 0), 0) + Number(item.quantity || 0);
            if (totalUnits > 0) {
                // Decrement product stock & pen distribution
                yield productModel_1.Product.findByIdAndUpdate(item.productId, {
                    $inc: { units: -totalUnits },
                });
                if (item.penId || item.pen) {
                    yield (0, penDistribution_1.adjustPenDistribution)(item.productId, item.penId, item.pen, -totalUnits);
                }
                // Specialized Manure Bag Handling
                if (((_a = item.productName) === null || _a === void 0 ? void 0 : _a.toLowerCase().includes('manure')) && ((_b = item.unitName) === null || _b === void 0 ? void 0 : _b.toLowerCase().includes('bag'))) {
                    const bagName = `${item.unitName} of ${item.productName}`;
                    const emptyBag = yield productModel_1.Product.findOne({ name: bagName });
                    if (emptyBag) {
                        yield productModel_1.Product.findByIdAndUpdate(emptyBag._id, {
                            $inc: { units: -Number(item.quantity) },
                        });
                    }
                }
            }
        }
        yield operationModel_1.Operation.findByIdAndDelete(req.params.id);
        const result = yield (0, query_1.queryData)(operationModel_1.Operation, req);
        res.status(200).json({
            message: 'The operation is deleted successfully',
            result,
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.deleteOperation = deleteOperation;
const searchOperations = (req, res) => {
    return (0, query_1.search)(operationModel_1.Operation, req, res);
};
exports.searchOperations = searchOperations;
const sendOperationsReport = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    var _a, _b, _c;
    try {
        const { dateFrom, dateTo, download, exportedBy } = Object.assign(Object.assign({}, req.query), req.body);
        // 1. Fetch Company for configured recipient emails
        const company = yield companyModel_1.Company.findOne();
        let recipientEmails = [];
        if (((_a = req.body) === null || _a === void 0 ? void 0 : _a.emails) && Array.isArray(req.body.emails) && req.body.emails.length > 0) {
            recipientEmails = req.body.emails;
        }
        else if ((company === null || company === void 0 ? void 0 : company.operationEmails) && company.operationEmails.length > 0) {
            recipientEmails = company.operationEmails;
        }
        else if (company === null || company === void 0 ? void 0 : company.email) {
            recipientEmails = [company.email];
        }
        recipientEmails = recipientEmails.map(e => String(e).trim()).filter(Boolean);
        if (!download && recipientEmails.length === 0) {
            return res.status(400).json({
                message: 'No recipient emails found. Please add email addresses in the reports settings.'
            });
        }
        // Helper for date string
        const formatDateStr = (d) => {
            if (!d)
                return '-';
            const date = new Date(d);
            if (isNaN(date.getTime()))
                return '-';
            return `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
        };
        // 2. Fetch last export to implement auto-duration logic
        const lastExport = yield operationReportModel_1.OperationReport.findOne().sort({ createdAt: -1 });
        let effectiveDateFrom = undefined;
        let effectiveDateTo = undefined;
        let durationDescription = '';
        const hasManualDateFrom = dateFrom && String(dateFrom).trim() !== '';
        const hasManualDateTo = dateTo && String(dateTo).trim() !== '';
        if (hasManualDateFrom || hasManualDateTo) {
            // Staff manually specified duration
            if (hasManualDateFrom) {
                effectiveDateFrom = new Date(dateFrom);
            }
            if (hasManualDateTo) {
                const end = new Date(dateTo);
                end.setHours(23, 59, 59, 999);
                effectiveDateTo = end;
            }
            else {
                effectiveDateTo = new Date();
            }
            if (effectiveDateFrom && effectiveDateTo) {
                durationDescription = `${formatDateStr(effectiveDateFrom)} - ${formatDateStr(effectiveDateTo)}`;
            }
            else if (effectiveDateFrom) {
                durationDescription = `From ${formatDateStr(effectiveDateFrom)} to Present`;
            }
            else {
                durationDescription = `Up to ${formatDateStr(effectiveDateTo)}`;
            }
        }
        else {
            // Default: "from the last time export was made to current present time"
            if (lastExport && (lastExport.dateTo || lastExport.createdAt)) {
                effectiveDateFrom = new Date(lastExport.dateTo || lastExport.createdAt);
                effectiveDateTo = new Date();
                durationDescription = `Since last export (${formatDateStr(effectiveDateFrom)}) to Present (${formatDateStr(effectiveDateTo)})`;
            }
            else {
                effectiveDateTo = new Date();
                durationDescription = `All records up to Present (${formatDateStr(effectiveDateTo)})`;
            }
        }
        // 3. Build Date Filter
        const filter = {};
        if (effectiveDateFrom && effectiveDateTo) {
            filter.createdAt = {
                $gte: effectiveDateFrom,
                $lte: effectiveDateTo
            };
        }
        else if (effectiveDateFrom) {
            filter.createdAt = { $gte: effectiveDateFrom };
        }
        else if (effectiveDateTo) {
            filter.createdAt = { $lte: effectiveDateTo };
        }
        // 4. Concurrently fetch all 4 operation tables
        const [productions, consumptions, mortalities, services] = yield Promise.all([
            operationModel_1.Operation.find(Object.assign({ operation: 'Production' }, filter)).sort({ createdAt: -1 }).lean(),
            consumptionModel_1.Consumption.find(filter).sort({ createdAt: -1 }).lean(),
            mortalityModel_1.Mortality.find(filter).sort({ createdAt: -1 }).lean(),
            serviceModel_1.Service.find(filter).sort({ createdAt: -1 }).lean()
        ]);
        // 5. Generate Excel Workbook
        const workbook = new exceljs_1.default.Workbook();
        workbook.creator = (company === null || company === void 0 ? void 0 : company.name) || 'Farm Operations';
        workbook.created = new Date();
        const applyHeaderAndZebra = (sheet, colorHex) => {
            const headerRow = sheet.getRow(1);
            headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 11 };
            headerRow.fill = {
                type: 'pattern',
                pattern: 'solid',
                fgColor: { argb: colorHex }
            };
            headerRow.alignment = { vertical: 'middle', horizontal: 'center' };
            headerRow.height = 24;
            sheet.eachRow((row, rowNumber) => {
                if (rowNumber > 1) {
                    row.alignment = { vertical: 'middle' };
                    if (rowNumber % 2 === 0) {
                        row.fill = {
                            type: 'pattern',
                            pattern: 'solid',
                            fgColor: { argb: 'FFF9FAFB' }
                        };
                    }
                }
            });
        };
        // --- Sheet 1: Productions ---
        const prodSheet = workbook.addWorksheet('Productions');
        prodSheet.columns = [
            { header: 'S/N', key: 'sn', width: 8 },
            { header: 'Date', key: 'date', width: 14 },
            { header: 'Product Name', key: 'productName', width: 24 },
            { header: 'Pen House', key: 'pen', width: 15 },
            { header: 'Staff In Charge', key: 'staffName', width: 20 },
            { header: 'Production Breakdown', key: 'breakdown', width: 38 },
            { header: 'Unit Name', key: 'unitName', width: 14 },
            { header: 'Total Quantity', key: 'quantity', width: 16 },
            { header: 'Weight', key: 'weight', width: 12 },
            { header: 'Remarks', key: 'remark', width: 30 }
        ];
        productions.forEach((item, idx) => {
            const uPP = Number(item.unitPerPurchase) || 1;
            const hasProductionData = Array.isArray(item.productionData) && item.productionData.length > 0;
            const breakdown = hasProductionData
                ? item.productionData
                    .filter((p) => p && Number(p.units) > 0)
                    .map((p) => {
                    const units = Math.round(Number(p.units) || 0);
                    if (uPP > 1) {
                        const crates = Math.floor(units / uPP);
                        const pieces = units % uPP;
                        return `${p.name}: ${crates} ${item.unitName || 'Crate'} ${pieces} Pcs`;
                    }
                    return `${p.name}: ${units}`;
                })
                    .join(', ')
                : '-';
            const totalUnits = hasProductionData
                ? item.productionData.reduce((acc, p) => acc + Math.round(Number((p === null || p === void 0 ? void 0 : p.units) || 0)), 0) + Number(item.quantity || 0)
                : Number(item.quantity || 0);
            const formattedTotal = hasProductionData && uPP > 1
                ? `${Math.floor(totalUnits / uPP)} ${item.unitName || 'Crate'} ${totalUnits % uPP} Pcs (${totalUnits} pcs)`
                : totalUnits;
            prodSheet.addRow({
                sn: idx + 1,
                date: formatDateStr(item.createdAt),
                productName: item.productName || 'General Production',
                pen: item.pen || '-',
                staffName: item.staffName || '-',
                breakdown: breakdown || '-',
                unitName: item.unitName || '-',
                quantity: formattedTotal,
                weight: item.weight || '-',
                remark: item.remark || '-'
            });
        });
        applyHeaderAndZebra(prodSheet, 'FF1E40AF'); // Dark blue
        // --- Sheet 2: Consumptions ---
        const consSheet = workbook.addWorksheet('Consumptions');
        consSheet.columns = [
            { header: 'S/N', key: 'sn', width: 8 },
            { header: 'Date', key: 'date', width: 14 },
            { header: 'Bird Class', key: 'birdClass', width: 16 },
            { header: 'Bird Age', key: 'birdAge', width: 14 },
            { header: 'Number of Birds', key: 'birds', width: 16 },
            { header: 'Consumed Item', key: 'feed', width: 24 },
            { header: 'Consumption Qty', key: 'qty', width: 18 },
            { header: 'Total Amount (NGN)', key: 'amount', width: 20 },
            { header: 'Pen House', key: 'pen', width: 15 },
            { header: 'Weight', key: 'weight', width: 12 },
            { header: 'Staff In Charge', key: 'staffName', width: 20 },
            { header: 'Remarks', key: 'remark', width: 30 }
        ];
        consumptions.forEach((item, idx) => {
            consSheet.addRow({
                sn: idx + 1,
                date: formatDateStr(item.createdAt),
                birdClass: item.birdClass || '-',
                birdAge: item.birdAge || '-',
                birds: item.birds || 0,
                feed: item.feed || '-',
                qty: `${item.consumption || 0} ${item.consumptionUnit || ''}`.trim(),
                amount: item.amount || 0,
                pen: item.pen || '-',
                weight: item.weight || '-',
                staffName: item.staffName || '-',
                remark: item.remark || '-'
            });
        });
        applyHeaderAndZebra(consSheet, 'FF166534'); // Dark green
        // --- Sheet 3: Mortality ---
        const mortSheet = workbook.addWorksheet('Mortality');
        mortSheet.columns = [
            { header: 'S/N', key: 'sn', width: 8 },
            { header: 'Date', key: 'date', width: 14 },
            { header: 'Product / Flock', key: 'productName', width: 24 },
            { header: 'Pen House', key: 'pen', width: 15 },
            { header: 'Birds Lost', key: 'birds', width: 14 },
            { header: 'Bird Age', key: 'birdAge', width: 14 },
            { header: 'Bird Class', key: 'birdClass', width: 16 },
            { header: 'Reason / Symptoms', key: 'reason', width: 30 },
            { header: 'Staff In Charge', key: 'staffName', width: 20 }
        ];
        mortalities.forEach((item, idx) => {
            mortSheet.addRow({
                sn: idx + 1,
                date: formatDateStr(item.createdAt),
                productName: item.productName || '-',
                pen: item.pen || '-',
                birds: item.birds || 0,
                birdAge: item.birdAge || '-',
                birdClass: item.birdClass || '-',
                reason: item.reason || '-',
                staffName: item.staffName || '-'
            });
        });
        applyHeaderAndZebra(mortSheet, 'FF991B1B'); // Dark red
        // --- Sheet 4: Services ---
        const servSheet = workbook.addWorksheet('Services');
        servSheet.columns = [
            { header: 'S/N', key: 'sn', width: 8 },
            { header: 'Date', key: 'date', width: 14 },
            { header: 'Service Title', key: 'title', width: 26 },
            { header: 'Client Name', key: 'clientName', width: 22 },
            { header: 'Client Phone', key: 'clientPhone', width: 18 },
            { header: 'Client Address', key: 'clientAddress', width: 28 },
            { header: 'Amount (NGN)', key: 'amount', width: 18 },
            { header: 'Staff In Charge', key: 'staffName', width: 20 },
            { header: 'Started At', key: 'startedAt', width: 14 },
            { header: 'Ended At', key: 'endedAt', width: 14 },
            { header: 'Description', key: 'description', width: 35 }
        ];
        services.forEach((item, idx) => {
            servSheet.addRow({
                sn: idx + 1,
                date: formatDateStr(item.createdAt),
                title: item.title || '-',
                clientName: item.clientName || '-',
                clientPhone: item.clientPhone || '-',
                clientAddress: item.clientAddress || '-',
                amount: item.amount || 0,
                staffName: item.staffName || '-',
                startedAt: item.startedAt ? formatDateStr(item.startedAt) : '-',
                endedAt: item.endedAt ? formatDateStr(item.endedAt) : '-',
                description: item.description || '-'
            });
        });
        applyHeaderAndZebra(servSheet, 'FF7C3AED'); // Purple
        const buffer = yield workbook.xlsx.writeBuffer();
        const dateStr = new Date().toISOString().split('T')[0];
        const filename = `Operations_Report_${dateStr}.xlsx`;
        const totalRecords = productions.length + consumptions.length + mortalities.length + services.length;
        // Record in database history
        const exportRecord = yield operationReportModel_1.OperationReport.create({
            dateFrom: effectiveDateFrom,
            dateTo: effectiveDateTo,
            duration: durationDescription,
            totalRecords,
            collectionsExported: 4,
            breakdown: {
                productions: productions.length,
                consumptions: consumptions.length,
                mortalities: mortalities.length,
                services: services.length,
            },
            recipients: recipientEmails,
            exportedBy: exportedBy || ((_b = req.user) === null || _b === void 0 ? void 0 : _b.name) || ((_c = req.user) === null || _c === void 0 ? void 0 : _c.username) || 'Admin Staff',
            status: download === 'true' ? 'Downloaded' : 'Sent',
            fileName: filename,
        });
        if (download === 'true') {
            res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
            res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
            return res.send(Buffer.from(buffer));
        }
        // 6. Send via Email using Nodemailer
        const transporter = nodemailer_1.default.createTransport({
            host: process.env.SMTP_HOST || 'server64.web-hosting.com',
            port: parseInt(process.env.SMTP_PORT || '465'),
            secure: process.env.SMTP_SECURE === 'true',
            auth: {
                user: process.env.EMAIL_USERNAME,
                pass: process.env.EMAIL_PASSWORD,
            },
        });
        const companyName = (company === null || company === void 0 ? void 0 : company.name) || 'Farm Operations';
        const mailOptions = {
            from: `"${companyName}" <${process.env.EMAIL_USERNAME}>`,
            replyTo: (company === null || company === void 0 ? void 0 : company.email) || process.env.EMAIL_USERNAME,
            to: recipientEmails.join(', '),
            subject: `📊 Farm Operations Excel Report (${dateStr}) - ${companyName}`,
            html: `
                <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; border: 1px solid #e5e7eb; border-radius: 8px; background-color: #ffffff;">
                    <div style="border-bottom: 2px solid #1E40AF; padding-bottom: 12px; margin-bottom: 20px;">
                        <h2 style="color: #1E40AF; margin: 0;">${companyName}</h2>
                        <p style="color: #6B7280; margin: 4px 0 0 0; font-size: 14px;">Daily Operations Excel Report</p>
                    </div>
                    
                    <p style="color: #374151; font-size: 15px; line-height: 1.5;">Hello,</p>
                    <p style="color: #374151; font-size: 15px; line-height: 1.5;">
                        Please find attached the latest <strong>Operations Report</strong> spreadsheet in Excel (.xlsx) format.
                    </p>

                    <div style="background-color: #F3F4F6; padding: 16px; border-radius: 6px; margin: 20px 0;">
                        <h4 style="margin: 0 0 10px 0; color: #111827;">Export Summary:</h4>
                        <p style="margin: 0 0 8px 0; font-size: 13px; color: #374151;"><strong>Coverage Duration:</strong> ${durationDescription}</p>
                        <p style="margin: 0 0 8px 0; font-size: 13px; color: #374151;"><strong>Total Records:</strong> ${totalRecords} across 4 collections</p>
                        <ul style="margin: 0; padding-left: 20px; color: #4B5563; font-size: 13px; line-height: 1.8;">
                            <li><strong>Productions:</strong> ${productions.length} record(s)</li>
                            <li><strong>Consumptions:</strong> ${consumptions.length} record(s)</li>
                            <li><strong>Mortality:</strong> ${mortalities.length} record(s)</li>
                            <li><strong>Services:</strong> ${services.length} record(s)</li>
                        </ul>
                    </div>

                    <p style="color: #374151; font-size: 14px; line-height: 1.5;">
                        The attached file can be opened directly in Microsoft Excel, Google Sheets, or any compatible spreadsheet software.
                    </p>

                    <div style="border-top: 1px solid #E5E7EB; margin-top: 24px; padding-top: 12px; font-size: 12px; color: #9CA3AF;">
                        Generated on ${new Date().toLocaleString()} by ${companyName} Management System.
                    </div>
                </div>
            `,
            attachments: [
                {
                    filename,
                    content: Buffer.from(buffer),
                    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                }
            ]
        };
        yield transporter.sendMail(mailOptions);
        return res.status(200).json({
            message: `Operations Excel report has been successfully sent to: ${recipientEmails.join(', ')}`,
            recipients: recipientEmails,
            report: exportRecord,
            lastReport: exportRecord,
            stats: {
                productions: productions.length,
                consumptions: consumptions.length,
                mortalities: mortalities.length,
                services: services.length,
                total: totalRecords
            }
        });
    }
    catch (error) {
        console.error('Error generating/sending operations report:', error);
        return res.status(500).json({
            message: error.message || 'Failed to generate and email operations report'
        });
    }
});
exports.sendOperationsReport = sendOperationsReport;
const getReportHistory = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const reports = yield operationReportModel_1.OperationReport.find().sort({ createdAt: -1 }).limit(100);
        const lastReport = reports.length > 0 ? reports[0] : null;
        const company = yield companyModel_1.Company.findOne();
        res.status(200).json({
            reports,
            lastReport,
            operationEmails: (company === null || company === void 0 ? void 0 : company.operationEmails) || [],
        });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.getReportHistory = getReportHistory;
const deleteReportHistory = (req, res) => __awaiter(void 0, void 0, void 0, function* () {
    try {
        const { id } = req.params;
        yield operationReportModel_1.OperationReport.findByIdAndDelete(id);
        res.status(200).json({ message: 'Report record deleted successfully' });
    }
    catch (error) {
        (0, errorHandler_1.handleError)(res, undefined, undefined, error);
    }
});
exports.deleteReportHistory = deleteReportHistory;
