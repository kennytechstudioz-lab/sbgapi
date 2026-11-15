import express from 'express'
import multer from 'multer'
import { 
    createOperation, 
    getOperation, 
    getOperations, 
    searchOperations, 
    updateOperation,
    deleteOperation,
    getPerformanceSummary,
    sendOperationsReport,
    getReportHistory,
    deleteReportHistory
} from '../controllers/operationController'

const upload = multer()

const router = express.Router()

router.route('/send-report').post(upload.any(), sendOperationsReport).get(sendOperationsReport)
router.route('/reports').get(getReportHistory)
router.route('/reports/:id').delete(deleteReportHistory)
router.route('/search').get(searchOperations)
router.route('/performance-summary').get(getPerformanceSummary)
router.route('/:id').get(getOperation).patch(upload.any(), updateOperation).delete(deleteOperation)
router.route('/').get(getOperations).post(upload.any(), createOperation)

export default router
