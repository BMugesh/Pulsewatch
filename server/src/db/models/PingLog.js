import mongoose from 'mongoose';
import {
  MONITOR_LIMITS,
  PINGLOG_ERROR_TYPES,
  PINGLOG_STATUS_ENUM,
  RETENTION_POLICY,
} from '../../config/constants.js';

const pingLogMetadataSchema = new mongoose.Schema(
  {
    finalHost: {
      type: String,
      maxlength: 255,
    },
    redirectCount: {
      type: Number,
      min: 0,
      max: 10,
      validate: {
        validator: Number.isInteger,
        message: 'redirectCount must be an integer',
      },
    },
  },
  { _id: false, versionKey: false, strict: 'throw' }
);

const pingLogSchema = new mongoose.Schema(
  {
    monitorId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Monitor',
      required: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    checkId: {
      type: String,
      required: true,
      minlength: 64,
      maxlength: 64,
    },
    status: {
      type: String,
      required: true,
      enum: PINGLOG_STATUS_ENUM,
    },
    statusCode: {
      type: Number,
      default: null,
      validate: {
        validator: (v) =>
          v === null ||
          (Number.isInteger(v) &&
            v >= MONITOR_LIMITS.STATUS_MIN &&
            v <= MONITOR_LIMITS.STATUS_MAX),
        message: 'statusCode must be null or integer 100-599',
      },
    },
    responseTime: {
      type: Number,
      required: true,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'responseTime must be a non-negative integer',
      },
    },
    errorType: {
      type: String,
      default: null,
      validate: {
        validator: (v) => v === null || PINGLOG_ERROR_TYPES.includes(v),
        message: 'errorType must be null or a valid error type',
      },
    },
    errorMessage: {
      type: String,
      default: null,
      maxlength: MONITOR_LIMITS.ERROR_MESSAGE_MAX,
    },
    checkedAt: {
      type: Date,
      required: true,
    },
    metadata: {
      type: pingLogMetadataSchema,
      default: null,
    },
    configVersion: {
      type: Number,
      required: true,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'configVersion must be an integer',
      },
    },
  },
  {
    collection: 'pinglogs',
    versionKey: false,
    strict: 'throw',
    writeConcern: { w: 1 },
  }
);

// P1: monitor history / stats / latest with tie-breaker
pingLogSchema.index(
  { monitorId: 1, checkedAt: -1, _id: -1 },
  { name: 'P1_monitor_checked_id_desc' }
);
// P2: 35-day TTL retention
pingLogSchema.index(
  { checkedAt: 1 },
  {
    name: 'P2_checkedAt_ttl',
    expireAfterSeconds: RETENTION_POLICY.PINGLOG_TTL_SECONDS,
  }
);
// P3: deterministic checkId idempotency
pingLogSchema.index({ checkId: 1 }, { name: 'P3_checkId_unique', unique: true });
// P4: global owner-scoped activity & fleet queries
pingLogSchema.index(
  { ownerId: 1, checkedAt: -1, _id: -1 },
  { name: 'P4_owner_checked_id_desc' }
);

export const PingLog = mongoose.model('PingLog', pingLogSchema);
