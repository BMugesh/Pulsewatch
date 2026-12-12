import mongoose from 'mongoose';

const userSchema = new mongoose.Schema(
  {
    email: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      minlength: 3,
      maxlength: 320,
    },
    passwordHash: {
      type: String,
      required: true,
    },
    role: {
      type: String,
      required: true,
      enum: ['admin'],
      default: 'admin',
    },
    failedLoginCount: {
      type: Number,
      required: true,
      default: 0,
      min: 0,
      validate: {
        validator: Number.isInteger,
        message: 'failedLoginCount must be an integer',
      },
    },
    lockedUntil: {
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
    collection: 'users',
    versionKey: false,
    strict: 'throw',
    writeConcern: { w: 'majority', j: true },
  }
);

userSchema.index({ email: 1 }, { name: 'users_email_unique', unique: true });

export const User = mongoose.model('User', userSchema);
