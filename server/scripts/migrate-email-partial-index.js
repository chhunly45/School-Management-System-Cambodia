const mongoose = require('mongoose');
const path = require('path');
require('dotenv').config({ path: path.resolve(process.cwd(), '.env') });

const PARTIAL_INDEX_NAME = 'email_1_partial_active';
const OLD_INDEX_NAME = 'email_1';

const args = process.argv.slice(2);
const apply = args.includes('--apply');
const dryRun = args.includes('--dry-run');

if (apply && dryRun) {
  console.error('Use either --apply or --dry-run, not both.');
  process.exit(1);
}

if (args.some((arg) => arg !== '--apply' && arg !== '--dry-run')) {
  console.error('Supported flags: --dry-run (default) or --apply.');
  process.exit(1);
}

const isPartialEmailIndex = (index) => (
  index.name !== undefined
  && index.key?.email === 1
  && index.unique === true
  && index.partialFilterExpression?.isDeleted === false
  && index.partialFilterExpression?.email?.$type === 'string'
);

const normalizeEmail = (email) => {
  if (typeof email !== 'string') return null;
  return email.trim().toLowerCase();
};

const reportIds = (ids) => ids.length === 0 ? 'none' : ids.join(', ');

const run = async () => {
  try {
    await require('../config/database')();
    const collection = mongoose.connection.db.collection('users');
    const docs = await collection.find({}, {
      projection: { _id: 1, email: 1, isDeleted: 1 }
    }).toArray();

    const missingDeletedIds = [];
    const unnormalizedIds = [];
    const emptyEmailIds = [];
    const invalidEmailIds = [];
    const normalizedGroups = new Map();
    const activeGroups = new Map();

    for (const doc of docs) {
      if (!Object.prototype.hasOwnProperty.call(doc, 'isDeleted')) {
        missingDeletedIds.push(String(doc._id));
      }

      if (doc.email === undefined || doc.email === null) {
        if (doc.email === null) emptyEmailIds.push(String(doc._id));
        continue;
      }

      if (typeof doc.email !== 'string') {
        invalidEmailIds.push(String(doc._id));
        continue;
      }

      const normalized = normalizeEmail(doc.email);
      if (normalized.length === 0) {
        emptyEmailIds.push(String(doc._id));
        continue;
      }

      if (doc.email !== normalized) {
        unnormalizedIds.push(String(doc._id));
      }

      const group = normalizedGroups.get(normalized) || [];
      group.push({ id: String(doc._id), isDeleted: doc.isDeleted });
      normalizedGroups.set(normalized, group);

      if (doc.isDeleted !== true) {
        const activeGroup = activeGroups.get(normalized) || [];
        activeGroup.push(String(doc._id));
        activeGroups.set(normalized, activeGroup);
      }
    }

    const duplicateGroups = [...normalizedGroups.entries()]
      .filter(([, group]) => group.length > 1)
      .map(([email, group]) => ({ email, ids: group.map((item) => item.id) }));
    const activeDuplicateGroups = [...activeGroups.entries()]
      .filter(([, ids]) => ids.length > 1)
      .map(([email, ids]) => ({ email, ids }));

    console.log(`Mode: ${apply ? '--apply' : '--dry-run'}`);
    console.log(`Users inspected: ${docs.length}`);
    console.log(`Missing isDeleted (${missingDeletedIds.length}): ${reportIds(missingDeletedIds)}`);
    console.log(`Unnormalized emails (${unnormalizedIds.length}): ${reportIds(unnormalizedIds)}`);
    console.log(`Empty/null emails (${emptyEmailIds.length}): ${reportIds(emptyEmailIds)}`);
    console.log(`Invalid non-string emails (${invalidEmailIds.length}): ${reportIds(invalidEmailIds)}`);
    console.log(`Duplicate normalized email groups (${duplicateGroups.length}):`);
    for (const group of duplicateGroups) {
      console.log(`  ${group.email}: ${group.ids.join(', ')}`);
    }
    console.log(`Duplicate active/non-deleted email groups (${activeDuplicateGroups.length}):`);
    for (const group of activeDuplicateGroups) {
      console.log(`  ${group.email}: ${group.ids.join(', ')}`);
    }

    if (!apply) {
      console.log('Dry run complete; no database changes made.');
      return;
    }

    if (invalidEmailIds.length > 0) {
      throw new Error('Cannot apply: non-string email values were found. Resolve them manually first.');
    }
    if (activeDuplicateGroups.length > 0) {
      throw new Error('Cannot apply: duplicate active/non-deleted normalized emails were found.');
    }

    const updates = [];
    for (const doc of docs) {
      if (!Object.prototype.hasOwnProperty.call(doc, 'isDeleted')) {
        updates.push({
          updateOne: {
            filter: { _id: doc._id },
            update: { $set: { isDeleted: false } }
          }
        });
      }

      if (doc.email === null || (typeof doc.email === 'string' && doc.email.trim().length === 0)) {
        updates.push({
          updateOne: {
            filter: { _id: doc._id },
            update: { $unset: { email: '' } }
          }
        });
      } else if (typeof doc.email === 'string') {
        const normalized = normalizeEmail(doc.email);
        if (doc.email !== normalized) {
          updates.push({
            updateOne: {
              filter: { _id: doc._id },
              update: { $set: { email: normalized } }
            }
          });
        }
      }
    }

    if (updates.length > 0) {
      await collection.bulkWrite(updates, { ordered: true });
      console.log(`Applied ${updates.length} user field updates.`);
    }

    const indexes = await collection.indexes();
    let partialIndex = indexes.find(isPartialEmailIndex);
    if (!partialIndex) {
      const conflictingIndex = indexes.find((index) => (
        index.name === PARTIAL_INDEX_NAME
        && !isPartialEmailIndex(index)
      ));
      if (conflictingIndex) {
        throw new Error(`Index ${PARTIAL_INDEX_NAME} exists with incompatible options.`);
      }

      await collection.createIndex(
        { email: 1 },
        {
          name: PARTIAL_INDEX_NAME,
          unique: true,
          partialFilterExpression: {
            isDeleted: false,
            email: { $type: 'string' }
          }
        }
      );
      console.log(`Created partial unique email index ${PARTIAL_INDEX_NAME}.`);
    } else {
      console.log(`Partial unique email index already exists (${partialIndex.name}).`);
    }

    const refreshedIndexes = await collection.indexes();
    partialIndex = refreshedIndexes.find(isPartialEmailIndex);
    if (!partialIndex) {
      throw new Error('Partial unique email index was not found after creation.');
    }

    const oldIndex = refreshedIndexes.find((index) => index.name === OLD_INDEX_NAME);
    if (oldIndex && !isPartialEmailIndex(oldIndex)) {
      await collection.dropIndex(OLD_INDEX_NAME);
      console.log(`Dropped old ${OLD_INDEX_NAME} index.`);
    } else if (oldIndex) {
      console.log(`Old ${OLD_INDEX_NAME} index already uses the partial filter.`);
    } else {
      console.log(`Old ${OLD_INDEX_NAME} index not found; skipping drop.`);
    }

    console.log('Apply complete.');
  } catch (error) {
    console.error('Migration failed:', error);
    process.exitCode = 1;
  } finally {
    await mongoose.disconnect();
  }
};

run();
