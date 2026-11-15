import mongoose, { Document, Schema } from 'mongoose'

export interface IOperationReport extends Document {
  dateFrom?: Date
  dateTo?: Date
  duration: string
  totalRecords: number
  collectionsExported: number
  breakdown: {
    productions: number
    consumptions: number
    mortalities: number
    services: number
  }
  recipients: string[]
  exportedBy: string
  status: string
  fileName?: string
  createdAt: Date
}

const OperationReportSchema: Schema = new Schema(
  {
    dateFrom: { type: Date },
    dateTo: { type: Date },
    duration: { type: String, required: true },
    totalRecords: { type: Number, default: 0 },
    collectionsExported: { type: Number, default: 4 },
    breakdown: {
      productions: { type: Number, default: 0 },
      consumptions: { type: Number, default: 0 },
      mortalities: { type: Number, default: 0 },
      services: { type: Number, default: 0 },
    },
    recipients: { type: [String], default: [] },
    exportedBy: { type: String, default: 'Admin' },
    status: { type: String, default: 'Sent' },
    fileName: { type: String },
    createdAt: { type: Date, default: Date.now },
  },
  {
    timestamps: true,
  }
)

export const OperationReport = mongoose.model<IOperationReport>(
  'OperationReport',
  OperationReportSchema
)
