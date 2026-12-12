import mongoose from 'mongoose';

const sessionSchema = new mongoose.Schema(
  {
    sidHash: {
      type: String,
      required: true,
      minlength: 64,
      maxlength: 64,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
    },
    ownerId: {
      type: mongoose.Schema.Types.ObjectId,
      required: true,
    },
    expiresAt: {
      type: Date,
      required: true,
    },
    createdAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
    lastActivityAt: {
      type: Date,
      required: true,
      default: () => new Date(),
    },
  },
  {
    collection: 'sessions',
    versionKey: false,
    strict: 'throw',
    writeConcern: { w: 'majority' },
  }
);

sessionSchema.index({ sidHash: 1 }, { name: 'sessions_sid_unique', unique: true });
sessionSchema.index({ expiresAt: 1 }, { name: 'sessions_ttl', expireAfterSeconds: 0 });
sessionSchema.index({ userId: 1 }, { name: 'sessions_user_id' });

export const Session = mongoose.model('Session', sessionSchema);
