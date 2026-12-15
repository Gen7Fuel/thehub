import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);

it('returns Core-Mark SKU, UOM and minimums keyed by UPC', async () => {
  const sql = require('mssql');
  const input = vi.fn();
  const query = vi.fn().mockResolvedValue({ recordset: [
    { UPC: '00055800248404 ', sku: ' 23185 ', UOM: 'CS ', caseMoq: 2, eachMoq: 6 },
    { UPC: '00067489118589', sku: null, UOM: null, caseMoq: null, eachMoq: null },
  ] });
  const pool = { connected: true, on: vi.fn(), request: () => ({ input, query }) };
  const connect = vi.spyOn(sql, 'connect').mockResolvedValue(pool);

  try {
    const { getCoreMarkPriceBookByUPCs } = require('../services/sqlService');
    expect(await getCoreMarkPriceBookByUPCs(['00055800248404', '00067489118589'])).toEqual({
      '00055800248404': { sku: '23185', uom: 'CS', caseMoq: 2, eachMoq: 6 },
      '00067489118589': { sku: '', uom: '', caseMoq: 0, eachMoq: 0 },
    });
    expect(query.mock.calls[0][0]).toContain('[SKU] AS sku');
  } finally {
    connect.mockRestore();
  }
});
