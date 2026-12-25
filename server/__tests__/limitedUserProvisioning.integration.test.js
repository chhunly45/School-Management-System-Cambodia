const { strict: assert } = require('node:assert');
const { describe, it, before, beforeEach, after } = require('node:test');
const { MongoMemoryServer } = require('mongodb-memory-server');
const mongoose = require('mongoose');
const http = require('http');
const axios = require('axios');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

let mongod;
let server;
let base;
let User;
let AuditLog;
let Teacher;
let EmployeeAttendance;
let Attendance;
let Payment;
let config;

const getCsrf = async () => {
  const response = await axios.get(`${base}/csrf-token`);
  return {
    csrfToken: response.data.csrfToken,
    cookie: (response.headers['set-cookie'] || []).join('; ')
  };
};

const login = async (identifier, password) => {
  const { csrfToken, cookie } = await getCsrf();
  const response = await axios.post(`${base}/auth/login`, {
    identifier,
    password,
    useOtp: false
  }, {
    headers: { 'X-CSRF-Token': csrfToken, Cookie: cookie }
  });

  return {
    token: response.data.data.accessToken,
    refreshToken: response.data.data.refreshToken,
    csrfToken,
    cookie
  };
};

const createUser = async ({ email, phoneNumber, role }) => User.create({
  email,
  phoneNumber,
  passwordHash: await bcrypt.hash('Password123!', 12),
  displayName: `${role} account`,
  role,
  emailVerified: true
});

const authHeaders = ({ token, csrfToken, cookie }) => ({
  Authorization: `Bearer ${token}`,
  'X-CSRF-Token': csrfToken,
  Cookie: cookie
});

describe('limited student/payment user provisioning', () => {
  before(async () => {
    process.env.NODE_ENV = 'test';
    process.env.LOGIN_OTP_ENABLED = 'false';
    mongod = await MongoMemoryServer.create();
    process.env.MONGODB_URI = mongod.getUri();

    config = require('../config');
    const connectDatabase = require('../config/database');
    await connectDatabase();
    ({ User, AuditLog, Teacher, EmployeeAttendance, Attendance, Payment } = require('../models'));

    const app = require('../app');
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    base = `http://localhost:${server.address().port}/api`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    await mongoose.disconnect();
    if (mongod) await mongod.stop();
  });

  beforeEach(async () => {
    await Promise.all([
      User.deleteMany({}),
      AuditLog.deleteMany({}),
      Teacher.deleteMany({}),
      EmployeeAttendance.deleteMany({}),
      Attendance.deleteMany({}),
      Payment.deleteMany({})
    ]);
  });

  it('allows an Admin to create a hashed, inactive limited account and audits creation', async () => {
    await createUser({ email: 'limited-admin@example.com', role: 'admin' });
    const session = await login('limited-admin@example.com', 'Password123!');
    const response = await axios.post(`${base}/admin/users`, {
      displayName: 'Limited Operator',
      phoneNumber: '+85512345678',
      password: 'LimitedPass123!'
    }, { headers: authHeaders(session) });

    assert.equal(response.status, 201);
    assert.equal(response.data.data.role, 'LIMITED_STUDENT_PAYMENT');
    assert.equal(response.data.data.isActive, false);
    assert.equal(response.data.data.displayName, 'Limited Operator');
    assert.equal(response.data.data.passwordHash, undefined);
    assert.equal(response.data.data.refreshTokens, undefined);

    const created = await User.findById(response.data.data._id);
    assert.ok(await bcrypt.compare('LimitedPass123!', created.passwordHash));
    assert.equal(created.isActive, false);
    assert.equal(created.role, 'LIMITED_STUDENT_PAYMENT');
    assert.equal(await AuditLog.countDocuments({ action: 'user.create', targetId: created._id }), 1);
  });

  it('denies a regular user and a moderator from creating the limited account', async () => {
    for (const role of ['user', 'moderator']) {
      await createUser({ email: `${role}@example.com`, role });
      const session = await login(`${role}@example.com`, 'Password123!');
      const response = await axios.post(`${base}/admin/users`, {
        displayName: 'Unauthorized Limited User',
        phoneNumber: role === 'user' ? '+85512345679' : '+85512345670',
        password: 'LimitedPass123!'
      }, { headers: authHeaders(session), validateStatus: () => true });

      assert.equal(response.status, 403);
    }

    assert.equal(await User.countDocuments({ role: 'LIMITED_STUDENT_PAYMENT' }), 0);
  });

  it('ignores a public registration role selection for the limited role', async () => {
    const { csrfToken, cookie } = await getCsrf();
    const response = await axios.post(`${base}/auth/register`, {
      displayName: 'Public Signup',
      phoneNumber: '+85512345671',
      password: 'Password123!',
      role: 'LIMITED_STUDENT_PAYMENT'
    }, {
      headers: { 'X-CSRF-Token': csrfToken, Cookie: cookie }
    });

    assert.equal(response.status, 201);
    assert.notEqual(response.data.data.user.role, 'LIMITED_STUDENT_PAYMENT');
    assert.equal(await User.countDocuments({ role: 'LIMITED_STUDENT_PAYMENT' }), 0);
  });

  it('allows Admin activation through the existing status endpoint', async () => {
    await createUser({ email: 'activation-admin@example.com', role: 'admin' });
    const session = await login('activation-admin@example.com', 'Password123!');
    const createdResponse = await axios.post(`${base}/admin/users`, {
      displayName: 'Activation Target',
      phoneNumber: '+85512345672',
      password: 'LimitedPass123!'
    }, { headers: authHeaders(session) });
    const userId = createdResponse.data.data._id;

    const activationResponse = await axios.patch(`${base}/admin/users/${userId}/status`, {
      isActive: true,
      role: 'LIMITED_STUDENT_PAYMENT'
    }, { headers: authHeaders(session) });

    assert.equal(activationResponse.status, 200);
    assert.equal(activationResponse.data.data.isActive, true);
    assert.equal(activationResponse.data.data.role, 'LIMITED_STUDENT_PAYMENT');
    const activeSession = await login('+85512345672', 'LimitedPass123!');
    assert.ok(activeSession.token);

    const deactivationResponse = await axios.patch(`${base}/admin/users/${userId}/status`, {
      isActive: false
    }, { headers: authHeaders(session) });
    assert.equal(deactivationResponse.status, 200);
    assert.equal(deactivationResponse.data.data.isActive, false);

    const { csrfToken, cookie } = await getCsrf();
    const refreshResponse = await axios.post(`${base}/auth/refresh`, {
      refreshToken: activeSession.refreshToken
    }, {
      headers: { 'X-CSRF-Token': csrfToken, Cookie: cookie },
      validateStatus: () => true
    });
    assert.equal(refreshResponse.status, 401);
  });

  it('allows an Admin to assign the teacher role without changing limited-account soft deletion', async () => {
    await createUser({ email: 'teacher-role-admin@example.com', role: 'admin' });
    const teacherTarget = await createUser({ email: 'teacher-role-target@example.com', role: 'user' });
    const limitedTarget = await createUser({
      email: 'teacher-role-limited@example.com',
      role: 'LIMITED_STUDENT_PAYMENT'
    });
    const session = await login('teacher-role-admin@example.com', 'Password123!');

    const roleResponse = await axios.patch(`${base}/admin/users/${teacherTarget._id}/status`, {
      role: 'teacher'
    }, { headers: authHeaders(session) });

    assert.equal(roleResponse.status, 200);
    assert.equal(roleResponse.data.data.role, 'teacher');
    assert.equal((await User.findById(teacherTarget._id)).role, 'teacher');

    const deleteResponse = await axios.delete(`${base}/admin/users/${limitedTarget._id}`, {
      headers: authHeaders(session)
    });

    assert.equal(deleteResponse.status, 200);
    assert.equal(deleteResponse.data.data.isDeleted, true);
    assert.equal(deleteResponse.data.data.isActive, false);
    const archived = await User.findById(limitedTarget._id);
    assert.equal(archived.isDeleted, true);
    assert.equal(archived.isActive, false);
  });

  it('prevents moderators from assigning or changing limited-account status', async () => {
    const moderator = await createUser({ email: 'limited-moderator@example.com', role: 'moderator' });
    const target = await createUser({ email: 'existing-limited@example.com', role: 'LIMITED_STUDENT_PAYMENT' });
    target.isActive = false;
    await target.save();
    const session = await login('limited-moderator@example.com', 'Password123!');

    const assignResponse = await axios.patch(`${base}/admin/users/${moderator._id}/status`, {
      role: 'LIMITED_STUDENT_PAYMENT'
    }, { headers: authHeaders(session), validateStatus: () => true });
    const activateResponse = await axios.patch(`${base}/admin/users/${target._id}/status`, {
      isActive: true
    }, { headers: authHeaders(session), validateStatus: () => true });

    assert.equal(assignResponse.status, 403);
    assert.equal(activateResponse.status, 403);
    assert.equal((await User.findById(target._id)).isActive, false);
  });

  it('allows an Admin to archive a limited account without deleting linked records', async () => {
    const admin = await createUser({ email: 'archive-admin@example.com', role: 'admin' });
    const target = await createUser({ email: 'archive-target@example.com', role: 'LIMITED_STUDENT_PAYMENT' });
    const teacher = await Teacher.create({ teacherId: 'T-ARCHIVE', fullName: 'Linked Teacher' });
    target.teacherId = teacher._id;
    target.isActive = true;
    await target.save();

    await EmployeeAttendance.create({
      employeeCode: 'EMP-ARCHIVE',
      employeeName: 'Linked Employee',
      date: new Date('2026-12-23'),
      recordedBy: target._id
    });
    await Attendance.create({
      studentId: 'STUDENT-ARCHIVE',
      studentName: 'Linked Student',
      className: 'Grade 1',
      date: new Date('2026-12-23'),
      recordedBy: target._id
    });
    await Payment.create({
      receiptNumber: 'PAY-ARCHIVE',
      studentId: 'STUDENT-ARCHIVE',
      studentName: 'Linked Student',
      className: 'Grade 1',
      amount: 100,
      paymentDate: new Date('2026-12-23'),
      createdBy: target._id
    });

    const session = await login('archive-admin@example.com', 'Password123!');
    const response = await axios.delete(`${base}/admin/users/${target._id}`, {
      headers: authHeaders(session)
    });

    assert.equal(response.status, 200);
    assert.equal(response.data.data.isDeleted, true);
    assert.equal(response.data.data.isActive, false);
    assert.ok(response.data.data.deletedAt);
    assert.equal(String(response.data.data.deletedBy), String(admin._id));

    const archived = await User.findById(target._id);
    assert.equal(archived.isDeleted, true);
    assert.equal(archived.isActive, false);
    assert.equal(String(archived.deletedBy), String(admin._id));
    assert.equal(await AuditLog.countDocuments({
      action: 'user.archive',
      targetId: target._id,
      admin: admin._id
    }), 1);

    const listResponse = await axios.get(`${base}/admin/users`, {
      headers: authHeaders(session)
    });
    assert.equal(listResponse.data.data.items.some((user) => user._id === String(target._id)), false);

    assert.equal(await Teacher.countDocuments({ _id: teacher._id }), 1);
    assert.equal(await EmployeeAttendance.countDocuments({ recordedBy: target._id }), 1);
    assert.equal(await Attendance.countDocuments({ recordedBy: target._id }), 1);
    assert.equal(await Payment.countDocuments({ createdBy: target._id }), 1);
  });

  it('allows a new active account to reuse an archived email and rejects duplicate active emails', async () => {
    await createUser({ email: 'archive-email-admin@example.com', role: 'admin' });
    const archivedTarget = await createUser({
      email: 'reusable@example.com',
      phoneNumber: '+85512345674',
      role: 'LIMITED_STUDENT_PAYMENT'
    });
    const session = await login('archive-email-admin@example.com', 'Password123!');

    await axios.delete(`${base}/admin/users/${archivedTarget._id}`, {
      headers: authHeaders(session)
    });

    const createdResponse = await axios.post(`${base}/admin/users`, {
      displayName: 'Replacement Limited User',
      phoneNumber: '+85512345675',
      email: 'reusable@example.com',
      password: 'ReplacementPass123!'
    }, { headers: authHeaders(session) });

    assert.equal(createdResponse.status, 201);
    const replacementId = createdResponse.data.data._id;
    await User.findByIdAndUpdate(replacementId, {
      isActive: true,
      emailVerified: true
    });

    const replacementSession = await login('reusable@example.com', 'ReplacementPass123!');
    const payload = jwt.verify(replacementSession.token, config.jwtSecret, { algorithms: ['HS256'] });
    assert.equal(payload.userId, replacementId);

    const duplicateResponse = await axios.post(`${base}/admin/users`, {
      displayName: 'Duplicate Active Email',
      phoneNumber: '+85512345676',
      email: 'reusable@example.com',
      password: 'DuplicatePass123!'
    }, {
      headers: authHeaders(session),
      validateStatus: () => true
    });

    assert.equal(duplicateResponse.status, 409);
    assert.equal(duplicateResponse.data.message, 'Email already registered');
  });

  it('denies moderators from archiving users', async () => {
    await createUser({ email: 'archive-moderator@example.com', role: 'moderator' });
    const target = await createUser({ email: 'moderator-target@example.com', role: 'LIMITED_STUDENT_PAYMENT' });
    const session = await login('archive-moderator@example.com', 'Password123!');

    const response = await axios.delete(`${base}/admin/users/${target._id}`, {
      headers: authHeaders(session),
      validateStatus: () => true
    });

    assert.equal(response.status, 403);
    assert.equal((await User.findById(target._id)).isDeleted, false);
  });

  it('blocks self-archive and rejects non-limited targets', async () => {
    const admin = await createUser({ email: 'archive-restrictions@example.com', role: 'admin' });
    const ordinaryUser = await createUser({ email: 'ordinary-target@example.com', role: 'user' });
    const session = await login('archive-restrictions@example.com', 'Password123!');

    const selfResponse = await axios.delete(`${base}/admin/users/${admin._id}`, {
      headers: authHeaders(session),
      validateStatus: () => true
    });
    const ordinaryResponse = await axios.delete(`${base}/admin/users/${ordinaryUser._id}`, {
      headers: authHeaders(session),
      validateStatus: () => true
    });

    assert.equal(selfResponse.status, 400);
    assert.equal(ordinaryResponse.status, 400);
    assert.equal((await User.findById(admin._id)).isDeleted, false);
    assert.equal((await User.findById(ordinaryUser._id)).isDeleted, false);
  });

  it('rejects inactive limited users at login and protected API middleware', async () => {
    await createUser({ email: 'inactive-admin@example.com', role: 'admin' });
    const adminSession = await login('inactive-admin@example.com', 'Password123!');
    const createdResponse = await axios.post(`${base}/admin/users`, {
      displayName: 'Inactive Target',
      phoneNumber: '+85512345673',
      password: 'LimitedPass123!'
    }, { headers: authHeaders(adminSession) });

    const { csrfToken, cookie } = await getCsrf();
    const loginResponse = await axios.post(`${base}/auth/login`, {
      identifier: '+85512345673',
      password: 'LimitedPass123!',
      useOtp: false
    }, {
      headers: { 'X-CSRF-Token': csrfToken, Cookie: cookie },
      validateStatus: () => true
    });
    assert.equal(loginResponse.status, 401);

    const inactiveToken = jwt.sign({ userId: createdResponse.data.data._id }, config.jwtSecret, {
      expiresIn: '1m',
      algorithm: 'HS256'
    });
    const protectedResponse = await axios.get(`${base}/students`, {
      headers: { Authorization: `Bearer ${inactiveToken}` },
      validateStatus: () => true
    });
    assert.equal(protectedResponse.status, 401);
  });
});