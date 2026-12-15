import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);

it('matches station, vendor and canonical GTIN with bound parameters and excludes conflicting VINs', async () => {
  const sql = require('mssql');
  const gtins = Array.from({ length: 501 }, (_, i) => String(100000000000 + i).padStart(14, '0'));
  const input = vi.fn();
  const query = vi.fn()
    .mockResolvedValueOnce({ recordset: [
      { gtin: gtins[0], vin: ' 000501 ' },
      { gtin: gtins[0], vin: '000501' },
      { gtin: gtins[1], vin: 'A21' },
      { gtin: gtins[1], vin: 'B13' },
      { gtin: '00111111111111', vin: 'Unrequested' },
    ] })
    .mockResolvedValueOnce({ recordset: [{ gtin: gtins[500], vin: '000602' }] });
  const pool = { connected: true, on: vi.fn(), request: () => ({ input, query }) };
  const connect = vi.spyOn(sql, 'connect').mockResolvedValue(pool);

  try {
    const { getOrderRecExportVins } = require('../services/sqlService');
    expect(await getOrderRecExportVins('00010', ' Example Vendor ', gtins)).toEqual({
      [gtins[0]]: '000501',
      [gtins[500]]: '000602',
    });
    expect(query).toHaveBeenCalledTimes(2);
    expect(input).toHaveBeenCalledWith('stationSk', sql.VarChar, '00010');
    expect(input).toHaveBeenCalledWith('vendorName', sql.NVarChar, 'Example Vendor');
    expect(input.mock.calls.filter(([key]) => key.startsWith('gtin'))).toHaveLength(501);
    for (const [statement] of query.mock.calls) {
      expect(statement).toContain('mi.[Station_SK] = @stationSk');
      expect(statement).toContain('LOWER(LTRIM(RTRIM(mi.[Vendor]))) = LOWER(@vendorName)');
      expect(statement).toContain('normalized.gtin IN (@gtin0');
      expect(statement).not.toContain('Example Vendor');
      expect(statement).not.toContain(gtins[0]);
    }
  } finally {
    connect.mockRestore();
  }
});
