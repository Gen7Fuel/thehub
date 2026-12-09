import { describe, expect, it } from 'vitest';
import knex from 'knex';
import policy from '../services/fuelPriceReceiptPolicy.js';
import retailGrades from '../services/retailPriceGrades.js';

const { pendingFuelPriceLogs, requiresInfonet, hasRequiredReceipts, verificationLocations } = policy;
const bullochOnly = '687aa45d0d4d01e74f0b0e9e';
const standard = '111111111111111111111111';
const db = knex({ client: 'pg' });

it('uses the catalog order for notifications and reconstructed verification groups', () => {
  expect(retailGrades.getCatalog(db).toSQL().sql)
    .toContain('order by "sort_order" asc, "name" asc, "grade_id" asc');
  const catalog = ['DIESEL-ID', 'REGULAR-ID', 'MID-ID'].map(grade_id => ({ grade_id }));
  const items = ids => ids.map(gradeId => ({ gradeId }));
  expect(retailGrades.orderVerificationGrades(items(['MID-ID', 'DIESEL-ID']).values(), catalog))
    .toEqual(items(['DIESEL-ID', 'MID-ID']));
  expect(retailGrades.orderVerificationGrades(items(['UNKNOWN', 'REGULAR-ID']), catalog))
    .toEqual(items(['REGULAR-ID', 'UNKNOWN']));
});

describe('fuel price receipt verification policy', () => {
  it('keeps the configured station Bulloch-only', () => {
    expect(requiresInfonet(bullochOnly)).toBe(false);
    expect(requiresInfonet(standard)).toBe(true);
  });

  it.each([
    [bullochOnly, 'bulloch.jpg', null, true],
    [bullochOnly, null, 'infonet.jpg', false],
    [standard, 'bulloch.jpg', null, false],
    [standard, null, 'infonet.jpg', false],
    [standard, 'bulloch.jpg', 'infonet.jpg', true],
  ])('enforces the upload requirements for station %s (%s, %s)', (site, bulloch, infonet, valid) => {
    expect(hasRequiredReceipts(site, bulloch, infonet)).toBe(valid);
  });

  it('checks both the station email and manager email assignments', () => {
    expect(verificationLocations('manager@example.test')).toEqual({
      $or: [{ email: 'manager@example.test' }, { managerEmails: 'manager@example.test' }],
    });
  });

  it('requires Bulloch for every eligible station and InfoNet except at the Bulloch-only station', () => {
    const { sql, bindings } = pendingFuelPriceLogs(db, [standard, bullochOnly]).toSQL();
    expect(sql).toContain('where "site" in (?, ?) and ("image_url" is null or ("site" not in (?) and "infonet_image_url" is null))');
    expect(bindings).toEqual([standard, bullochOnly, bullochOnly]);
  });

  it('uses an inclusive six-hour cutoff based on the database clock', () => {
    const read = pendingFuelPriceLogs(db, [standard]).toSQL();
    const write = pendingFuelPriceLogs(db, [standard]).update({ image_url: 'proof.jpg' }).toSQL();
    for (const { sql } of [read, write]) {
      expect(sql).toContain('"created_at" >= NOW() - INTERVAL \'6 hours\'');
    }
  });
});
