process.env.JWT_SECRET = 'auth-service-unit-test-only-signing-key';

const { strict: assert } = require('node:assert');
const { describe, it, before, beforeEach, after } = require('node:test');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

let authService;
let emailService;
let User;
let mongod;

before(async () => {
  mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.LOGIN_OTP_ENABLED = 'false';
  process.env.SMS_PROVIDER = '';

  const connectDatabase = require('../config/database');
  await connectDatabase();
  ({ User } = require('../models'));
  authService = require('../services/auth.service');
  emailService = require('../services/email.service');
});

after(async () => {
  await mongoose.disconnect();
  if (mongod) {
    await mongod.stop();
  }
});

beforeEach(async () => {
  await User.deleteMany({});
});

describe('auth.service loginUser', () => {
  it('creates a partial unique email index for non-deleted string emails', async () => {
    await User.syncIndexes();
    const indexes = await User.collection.indexes();
    const emailIndex = indexes.find((index) => index.key?.email === 1 && index.unique === true);

    assert.ok(emailIndex);
    assert.deepEqual(emailIndex.partialFilterExpression, {
      isDeleted: false,
      email: { $type: 'string' }
    });
  });

  it('returns tokens for email-verified accounts with password login', async () => {
    const password = 'Password123!';
    const passwordHash = await bcrypt.hash(password, 12);
    await User.create({
      email: 'verified@example.com',
      passwordHash,
      displayName: 'Verified User',
      role: 'user',
      emailVerified: true
    });

    const result = await authService.loginUser('verified@example.com', password);

    assert.ok(result.accessToken, 'accessToken should be present');
    assert.ok(result.refreshToken, 'refreshToken should be present');
    assert.equal(result.user.email, 'verified@example.com');
    assert.equal(result.user.emailVerified, true);
  });

  it('returns tokens for phone-only accounts with password login', async () => {
    const password = 'PhonePass123!';
    const passwordHash = await bcrypt.hash(password, 12);
    await User.create({
      phoneNumber: '+85512345678',
      passwordHash,
      displayName: 'Phone User',
      role: 'user',
      emailVerified: false
    });

    const result = await authService.loginUser('+85512345678', password);

    assert.ok(result.accessToken, 'accessToken should be present');
    assert.ok(result.refreshToken, 'refreshToken should be present');
    assert.equal(result.user.phoneVerified, false);
    assert.equal(result.user.emailVerified, false);
  });

  it('does not request OTP for phone password login when useOtp is explicitly false', async () => {
    process.env.LOGIN_OTP_ENABLED = 'true';
    try {
      const password = 'PhonePass123!';
      const passwordHash = await bcrypt.hash(password, 12);
      const user = await User.create({
        phoneNumber: '+85598765432',
        passwordHash,
        displayName: 'No OTP Phone User',
        role: 'user',
        emailVerified: false
      });

      const result = await authService.loginUser('+85598765432', password, { useOtp: false });

      assert.ok(result.accessToken, 'accessToken should be present');
      assert.ok(result.refreshToken, 'refreshToken should be present');
      const storedUser = await User.findById(user.id);
      assert.equal(storedUser.loginOtpHash, undefined);
      assert.equal(storedUser.loginOtpRequestedAt, undefined);
    } finally {
      process.env.LOGIN_OTP_ENABLED = 'false';
    }
  });

  it('bypasses OTP when LOGIN_OTP_ENABLED is false even if useOtp is requested', async () => {
    const password = 'Password123!';
    const passwordHash = await bcrypt.hash(password, 12);
    await User.create({
      email: 'otp-request@example.com',
      passwordHash,
      displayName: 'OTP Request User',
      role: 'user',
      emailVerified: true
    });

    const result = await authService.loginUser('otp-request@example.com', password, { useOtp: true });

    assert.ok(result.accessToken, 'accessToken should be present');
    assert.ok(result.refreshToken, 'refreshToken should be present');
    assert.equal(result.user.email, 'otp-request@example.com');
    assert.equal(result.user.emailVerified, true);
  });

  it('requires email verification for email accounts with emailVerified=false', async () => {
    const password = 'Password123!';
    const passwordHash = await bcrypt.hash(password, 12);
    await User.create({
      email: 'unverified@example.com',
      passwordHash,
      displayName: 'Unverified User',
      role: 'user',
      emailVerified: false
    });

    await assert.rejects(
      async () => {
        await authService.loginUser('unverified@example.com', password);
      },
      {
        message: 'Email not verified. Please verify your email before logging in.',
        statusCode: 403
      }
    );
  });

  it('resolves the active account when an archived account has the same email', async () => {
    const password = 'ActivePass123!';
    const passwordHash = await bcrypt.hash(password, 12);
    await User.create({
      email: 'shared@example.com',
      passwordHash,
      displayName: 'Archived Account',
      role: 'LIMITED_STUDENT_PAYMENT',
      isActive: false,
      isDeleted: true,
      emailVerified: true
    });
    const active = await User.create({
      email: 'shared@example.com',
      passwordHash,
      displayName: 'Active Account',
      role: 'LIMITED_STUDENT_PAYMENT',
      isActive: true,
      isDeleted: false,
      emailVerified: true
    });

    const result = await authService.loginUser('shared@example.com', password);

    assert.equal(result.user.id, active.id);
    assert.equal(result.user.displayName, 'Active Account');
  });

  it('allows public registration to reuse an archived email', async () => {
    const originalSendEmail = emailService.sendEmail;
    emailService.sendEmail = async () => ({ provider: 'test' });

    try {
      await User.create({
        email: 'public-reuse@example.com',
        passwordHash: await bcrypt.hash('ArchivedPass123!', 12),
        displayName: 'Archived Public Account',
        role: 'user',
        isActive: false,
        isDeleted: true
      });

      const result = await authService.registerUser({
        email: 'public-reuse@example.com',
        password: 'NewPublicPass123!',
        displayName: 'Replacement Public Account',
        phoneNumber: '+85512345677'
      });

      assert.equal(result.requiresEmailVerification, true);
      assert.equal(result.identifier, 'public-reuse@example.com');
      assert.equal(await User.countDocuments({
        email: 'public-reuse@example.com',
        isDeleted: { $ne: true }
      }), 1);
    } finally {
      emailService.sendEmail = originalSendEmail;
    }
  });
});
