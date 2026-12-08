// Run from the backend container after applying the fuel pricing migrations:
// node manual/backfill-fuel-pricing-grades.js
require('dotenv').config();
const mongoose = require('mongoose');
const { getPg } = require('../config/pg');
const Location = require('../models/Location');
const { lockCatalogOrder } = require('../services/retailPriceGrades');

const grades = [
  { legacy_code: 'REG', name: 'Regular', short_name: 'REG', color: '#22c55e' },
  // The catalog stores a single hex color. Use the midpoint of the legacy gradient.
  { legacy_code: 'MID', name: 'Mid Grade', short_name: 'MID', color: '#898551' },
  { legacy_code: 'PNL', name: 'Premium', short_name: 'PNL', color: '#ef4444' },
  { legacy_code: 'DSL', name: 'Diesel', short_name: 'DSL', color: '#fbbf24' },
  { legacy_code: 'DYED', name: 'Dyed Diesel', short_name: 'DYED', color: '#991b1b' },
  { legacy_code: 'GAS-DYED', name: 'Dyed Premium', short_name: 'PULD', color: '#c6395c' },
].map((grade) => ({
  ...grade,
  active: true,
  dashboard_visibility: grade.legacy_code !== 'MID',
}));

const normalizeName = (name) => name.trim().replace(/\s+/g, ' ').toLowerCase();
const pricingTables = ['fuel_price_logs', 'fuel_current_price'];

async function rotateLegacyGradeIds(db) {
  return db.transaction(async (trx) => {
    await lockCatalogOrder(trx);
    // IDs from the PostgreSQL default are uppercase UUIDv4 strings without dashes.
    const rotated = await trx('fuel_pricing_grades')
      .whereNull('previous_grade_id')
      .whereRaw("grade_id !~ '^[A-F0-9]{12}4[A-F0-9]{3}[89AB][A-F0-9]{15}$'")
      .update({
        previous_grade_id: trx.ref('grade_id'),
        grade_id: trx.raw('DEFAULT'),
        updated_at: trx.fn.now(),
      });
    for (const table of pricingTables) {
      const result = await trx.raw(
        `UPDATE ?? AS price
         SET fuel_grade_id = catalog.grade_id
         FROM fuel_pricing_grades AS catalog
         WHERE price.fuel_grade_id = catalog.previous_grade_id`,
        [table],
      );
      console.log(`${table}: remapped ${result.rowCount} existing fuel grade IDs.`);
    }
    return rotated;
  });
}

async function backfillPriceGradeIds(db, catalogByCode) {
  // Historical prices use fixed legacy names, even if the catalog grade is renamed or deactivated.
  const values = grades.map(() => '(?, ?)').join(', ');
  const mappings = grades.flatMap(({ name, legacy_code }) => [name, catalogByCode.get(legacy_code).grade_id]);
  for (const table of pricingTables) {
    const result = await db.raw(
      `UPDATE ?? AS price
       SET fuel_grade_id = mapping.grade_id
       FROM (VALUES ${values}) AS mapping(legacy_name, grade_id)
       WHERE price.fuel_grade_id IS NULL AND price.grade = mapping.legacy_name`,
      [table, ...mappings],
    );
    console.log(`${table}: backfilled ${result.rowCount} fuel grade IDs.`);
  }
}

async function run() {
  if (!process.env.MONGO_URI) throw new Error('MONGO_URI is required.');

  const db = getPg();
  try {
    await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
    const saved = await db.transaction(async (trx) => {
      await lockCatalogOrder(trx);
      const existing = await trx('fuel_pricing_grades').select('legacy_code', 'sort_order');
      const existingCodes = new Set(existing.map(grade => grade.legacy_code));
      const last = existing.reduce((max, grade) => Math.max(max, grade.sort_order), 0);
      const missing = grades.filter(grade => !existingCodes.has(grade.legacy_code))
        .map((grade, index) => ({ ...grade, sort_order: last + index + 1 }));
      if (!missing.length) return [];
      return trx('fuel_pricing_grades').insert(missing).returning('grade_id');
    });
    const rotated = await rotateLegacyGradeIds(db);
    const { updated, remapped, skippedNames, catalogByCode } = await db.transaction(async (trx) => {
      // Use the same row locks as the management API to serialize with deactivation.
      const catalog = await trx('fuel_pricing_grades')
        .select('grade_id', 'previous_grade_id', 'legacy_code', 'name', 'active').orderBy('grade_id').forUpdate();
      const idsByName = new Map();
      const catalogByCode = new Map();
      let remapped = 0;
      for (const grade of catalog) {
        if (grade.previous_grade_id) {
          const result = await Location.updateMany({ availableGradeIds: grade.previous_grade_id }, [
            { $set: { availableGradeIds: { $setUnion: [
              { $map: {
                input: '$availableGradeIds',
                as: 'id',
                in: { $cond: [{ $eq: ['$$id', grade.previous_grade_id] }, grade.grade_id, '$$id'] },
              } },
              [],
            ] } } },
          ]);
          remapped += result.modifiedCount;
        }
        const name = normalizeName(grade.name);
        idsByName.set(name, idsByName.has(name) || !grade.active ? null : grade.grade_id);
        if (grade.legacy_code) catalogByCode.set(grade.legacy_code, grade);
      }
      for (const { name, legacy_code } of grades) {
        const grade = catalogByCode.get(legacy_code);
        idsByName.set(normalizeName(name), grade.active ? grade.grade_id : null);
      }

      let updated = 0;
      const skippedNames = new Set();
      const locations = Location.find({ 'availableGrades.0': { $exists: true } }).select('availableGrades').lean().cursor();
      for await (const location of locations) {
        const ids = new Set();
        for (const name of location.availableGrades) {
          if (typeof name !== 'string') continue;
          const id = idsByName.get(normalizeName(name));
          if (id) ids.add(id);
          else skippedNames.add(name);
        }
        if (ids.size) {
          const result = await Location.updateOne(
            { _id: location._id, availableGrades: location.availableGrades },
            { $addToSet: { availableGradeIds: { $each: [...ids] } } },
          );
          updated += result.modifiedCount;
        }
      }
      return { updated, remapped, skippedNames, catalogByCode };
    });

    console.log(`Inserted ${saved.length} pricing grades. Rotated ${rotated} legacy IDs.`);
    console.log(`Remapped ${remapped} location assignments and backfilled grades on ${updated} locations.`);
    if (skippedNames.size) {
      console.log(`Unmatched, inactive, or ambiguous legacy names: ${[...skippedNames].sort().join(', ')}`);
    }
    await backfillPriceGradeIds(db, catalogByCode);
  } finally {
    await Promise.all([db.destroy(), mongoose.disconnect()]);
  }
}

run().catch((error) => {
  console.error('Fuel pricing grade backfill failed:', error.message);
  process.exitCode = 1;
});
