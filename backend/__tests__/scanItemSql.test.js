import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);

it('looks up one UPC with bounded Last7 sales and ABC classification selects and retains the exact matching rows', async () => {
  const sql = require('mssql');
  const master = { upc: '12345678905 ', cost: 3, unitsInCase: 12 };
  const sales = { upc: '12345678905', asOfDate: '2026-11-29', totalSoldQty: 10.5, dayDuration: 7 };
  const classification = { upc: '12345678905', targetDays: 28, leadTimeDays: 6 };
  const input = vi.fn();
  const query = vi.fn().mockResolvedValueOnce({
    recordsets: [[{ upc: '12345678905', cost: 2 }, master], [sales], [classification]],
  }).mockResolvedValueOnce({
    recordsets: [[{ upc: '12345678905', cost: 2 }], [], []],
  });
  const pool = { connected: true, on: vi.fn(), request: () => ({ input, query }) };
  const connect = vi.spyOn(sql, 'connect').mockResolvedValue(pool);

  try {
    const { getScanItemMetrics } = require('../services/sqlService');
    await expect(getScanItemMetrics('', '12345678905')).rejects.toThrow('Station and UPC are required.');
    expect(connect).not.toHaveBeenCalled();
    await expect(getScanItemMetrics('00100', '12345678905')).resolves.toEqual({ master, sales, classification });
    expect(input.mock.calls).toEqual([
      ['stationSk', sql.VarChar, '00100'],
      ['upc', sql.VarChar, '12345678905'],
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    const statement = query.mock.calls[0][0];
    expect(statement).toContain('FROM [CSO].[Master_Item]');
    expect(statement.match(/SELECT TOP \(1\)/g)).toHaveLength(2);
    expect(statement).toContain('[Total Sold Qty] AS totalSoldQty, [Day_Duration] AS dayDuration');
    expect(statement).toContain("FROM [CSO].[Inventory_TimeFrame]\n    WHERE [Station_SK] = @stationSk AND [UPC] = @upc AND [Time Frame] = 'Last7'\n    ORDER BY [Date_SK] DESC");
    expect(statement).toContain('[TS] AS targetDays, [LT] AS leadTimeDays');
    expect(statement).toContain('FROM [CSO].[ABC_Classification]\n    WHERE [Station_SK] = @stationSk AND [UPC] = @upc\n    ORDER BY [To Date] DESC, [From Date] DESC');
    await expect(getScanItemMetrics('00100', '012345678905')).resolves.toEqual({ master: null, sales: null, classification: null });
  } finally {
    connect.mockRestore();
  }
});
