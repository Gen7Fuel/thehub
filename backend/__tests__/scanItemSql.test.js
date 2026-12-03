import { createRequire } from 'node:module';
import { expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);

it('looks up one UPC with bounded sales and policy selects and retains the exact matching rows', async () => {
  const sql = require('mssql');
  const master = { upc: '12345678905 ', cost: 3, unitsInCase: 12 };
  const sales = { upc: '12345678905', asOfDate: '2026-11-29', avgDailySales: 1.5 };
  const input = vi.fn();
  const query = vi.fn().mockResolvedValueOnce({
    recordsets: [[{ upc: '12345678905', cost: 2 }, master], [sales], []],
  }).mockResolvedValueOnce({
    recordsets: [[{ upc: '12345678905', cost: 2 }], [], []],
  });
  const pool = { connected: true, on: vi.fn(), request: () => ({ input, query }) };
  const connect = vi.spyOn(sql, 'connect').mockResolvedValue(pool);

  try {
    const { getScanItemMetrics } = require('../services/sqlService');
    await expect(getScanItemMetrics('', '12345678905')).rejects.toThrow('Station and UPC are required.');
    expect(connect).not.toHaveBeenCalled();
    await expect(getScanItemMetrics('00100', '12345678905')).resolves.toEqual({ master, sales, policy: null });
    expect(input.mock.calls).toEqual([
      ['stationSk', sql.VarChar, '00100'],
      ['upc', sql.VarChar, '12345678905'],
    ]);
    expect(query).toHaveBeenCalledTimes(1);
    const statement = query.mock.calls[0][0];
    expect(statement).toContain('FROM [CSO].[Master_Item]');
    expect(statement.match(/SELECT TOP \(1\)/g)).toHaveLength(2);
    expect(statement).toContain('ORDER BY [Date_SK] DESC, [_Sales - Avg Daily Sales - Last 30 Days] ASC');
    expect(statement).toContain('ORDER BY [TargetStock] ASC');
    await expect(getScanItemMetrics('00100', '012345678905')).resolves.toEqual({ master: null, sales: null, policy: null });
  } finally {
    connect.mockRestore();
  }
});
