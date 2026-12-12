import mongoose from 'mongoose';
import {
  MONITOR_DEFAULTS,
  MONITOR_LIMITS,
  MONITOR_METHODS_ENUM,
  MONITOR_STATUS_ENUM,
} from '../../config/constants.js';

const monitorSchema = new mongoose.Schema(
  {
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
      minlength: MONITOR_LIMITS.NAME_MIN,
      maxlength: MONITOR_LIMITS.NAME_MAX,
    },
    url: {
      type: String,
      required: true,
      maxlength: MONITOR_LIMITS.URL_MAX,
    },
    method: {
      type: String,
      required: true,
      enum: MONITOR_METHODS_ENUM,
      default: MONITOR_DEFAULTS.method,
    },
    interval: {
      type: Number,
      required: true,
      default: MONITOR_DEFAULTS.interval,
      min: MONITOR_LIMITS.INTERVAL_MIN,
      max: MONITOR_LIMITS.INTERVAL_MAX,
      validate: {
        validator: Number.isInteger,
        message: 'interval must be an integer',
      },
    },
    timeout: {
      type: Number,
      required: true,
      default: MONITOR_DEFAULTS.timeout,
      min: MONITOR_LIMITS.TIMEOUT_MIN,
      max: MONITOR_LIMITS.TIMEOUT_MAX,
      validate: {
        validator: Number.isInteger,
        message: 'timeout must be an integer',
      },
    },
    expectedStatus: {
      type: Number,
      required: true,
      default: MONITOR_DEFAULTS.expectedStatus,
      min: MONITOR_LIMITS.STATUS_MIN,
      max: MONITOR_LIMITS.STATUS_MAX,
      validate: {
        validator: Number.isInteger,
        message: 'expectedStatus must be an integer',
      },
    },
    isActive: {
      type: Boolean,
      required: true,
      default: MONITOR_DEFAULTS.isActive,
    },
    currentStatus: {
      type: String,
      required: true,
      enum: MONITOR_STATUS_ENUM,
      default: 'unknown',
    },
    lastCheckedAt: {
      type: Date,
      default: null,
    },
    lastStatusCode: {
      type: Number,
      default: null,
      validate: {
        validator: (v) =>
          v === null ||
          (Number.isInteger(v) &&
            v >= MONITOR_LIMITS.STATUS_MIN &&
            v <= MONITOR_LIMITS.STATUS_MAX),
        message: 'lastStatusCode must be null or integer 100-599',
      },
    },
    lastResponseTime: {
      type: Number,
      default: null,
      validate: {
        validator: (v) => v === null || (Number.isInteger(v) && v >= 0),
        message: 'lastResponseTime must be null or non-negative integer',
      },
    },
    lastErrorMessage: {
      type: String,
      default: null,
      maxlength: MONITOR_LIMITS.ERROR_MESSAGE_MAX,
    },
    consecutiveFailures: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'consecutiveFailures must be an integer',
      },
    },
    configVersion: {
      type: Number,
      required: true,
      default: 1,
      min: 1,
      validate: {
        validator: Number.isInteger,
        message: 'configVersion must be an integer',
      },
    },
    deletedAt: {
      type: Date,
      default: null,
    },
    createdAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    updatedAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  {
    collection: 'monitors',
    versionKey: false,
    strict: 'throw',
    writeConcern: { w: 'majority', j: true },
  }
);

// M2: scheduler load set
monitorSchema.index(
  { isActive: 1 },
  {
    name: 'M2_active_live',
    partialFilterExpression: { isActive: true, deletedAt: null },
  }
);
// M3: legacy list ordering support
monitorSchema.index({ createdAt: -1 }, { name: 'M3_created_desc' });
// M4: duplicate guard (ownerId, url, method) on live monitors
monitorSchema.index(
  { ownerId: 1, url: 1, method: 1 },
  {
    name: 'M4_owner_url_method_unique',
    unique: true,
    partialFilterExpression: { deletedAt: null },
  }
);
// M5: owner list + sort
monitorSchema.index(
  { ownerId: 1, isActive: 1, createdAt: -1 },
  { name: 'M5_owner_active_created' }
);
// M6: owner + soft-delete + created
monitorSchema.index(
  { ownerId: 1, deletedAt: 1, createdAt: -1 },
  { name: 'M6_owner_deleted_created' }
);

export const Monitor = mongoose.model('Monitor', monitorSchema);
