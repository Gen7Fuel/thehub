require('dotenv').config();

const sql = require('mssql');

const sqlConfig = {
  server: process.env.SQL_SERVER,
  database: process.env.SQL_DB,
  user: process.env.SQL_USER,
  password: process.env.SQL_PASSWORD,
  options: { encrypt: true }
};

/**
 * Gets categorized sales data for a station and date range.
 * @param {number} csoCode 
 * @param {string} startDate - 'YYYY-MM-DD'
 * @param {string} endDate - 'YYYY-MM-DD'
 * @returns {Promise<Array>} Array of daily categorized sales
 */
// async function getCategorizedSalesData(csoCode, startDate, endDate) {
//   try {
//     await sql.connect(sqlConfig);
//     // const result = await sql.query(`SELECT TOP (10) * from [CSO].[Sales]`);
//     const result = await sql.query(`
//       SELECT
//         s.[Date],
//         SUM(
//           CASE 
//             WHEN i.[Category] IN ('Chew FN', 'Cigarettes FN', 'Cigars FN') 
//             THEN s.[Total Sales] 
//             ELSE 0 
//           END
//         ) AS [FN],
//         SUM(
//           CASE 
//             WHEN i.[Category] IN ('Chew Quota', 'Cigarettes Quota', 'Cigars Quota') 
//             THEN s.[Total Sales] 
//             ELSE 0 
//           END
//         ) AS [Quota],
//         SUM(
//           CASE 
//             WHEN i.[Category] IN (
//               'Cannabis Vapes', 'Cannabis Flower', 'Cannabis Pre Rolls', 
//               'Cannabis Concentrates', 'Cannabis Others', 'Cannabis Edibles'
//             ) 
//             THEN s.[Total Sales] 
//             ELSE 0 
//           END
//         ) AS [Cannabis],
//         SUM(
//           CASE 
//             WHEN i.[Category] = 'Cigarettes GRE'
//             THEN s.[Total Sales]
//             ELSE 0
//           END
//         ) AS [GRE],
//         SUM(
//           CASE 
//             WHEN i.[Category] NOT IN (
//               'Chew FN', 'Cigarettes FN', 'Cigars FN',
//               'Chew Quota', 'Cigarettes Quota', 'Cigars Quota',
//               'Cannabis Vapes', 'Cannabis Flower', 'Cannabis Pre Rolls', 
//               'Cannabis Concentrates', 'Cannabis Others',
//               'Cigarettes GRE'
//             ) OR i.[Category] IS NULL
//             THEN s.[Total Sales]
//             ELSE 0
//           END
//         ) AS [Convenience],
//         SUM(s.[Total Sales]) AS [Total_Sales]
//       FROM [CSO].[Sales] s
//       LEFT JOIN [CSO].[ItemBookCSO] i
//         ON s.[UPC] = i.[UPC]
//       WHERE
//         s.[Station_Code] = ${csoCode}
//         AND s.[Date] BETWEEN '${startDate}' AND '${endDate}'
//       GROUP BY s.[Date]
//       ORDER BY s.[Date]
//     `);
//     await sql.close();
//     return result.recordset;
//   } catch (err) {
//     console.error('SQL error:', err);
//     return [];
//   }
// }
async function getCategorizedSalesData(pool, csoCode, startDate, endDate) {
  const result = await pool.request().query(`
    SELECT
      s.[Date_SK],s.[FN],s.[Quota],s.[Cannabis],s.[GRE],s.[Vapes],s.[Native Gifts],s.[Convenience],s.[Bistro],s.[Total_Sales]
    FROM [CSO].[TotalSales] s
    WHERE
      s.[Station_SK] = ${csoCode}
      AND s.[Date_SK] BETWEEN '${startDate}' AND '${endDate}'
    ORDER BY s.[Date_SK]
  `);
  return result.recordset;
}

async function getGradeVolumeFuelData(pool, csoCode, startDate, endDate) {
  const dbStartDate = formatDateForDB(startDate);
  const dbEndDate = formatDateForDB(endDate);
  const result = await pool.request().query(`
    SELECT s.[Station_SK], s.[Date_SK] as 'businessDate', s.[FuelGradeID] as 'fuelGradeID', s.[Sales_Volume_LTR] as 'fuelGradeSalesVolume', s.[Sales_Amount] as 'fuelSalesAmount', s.[Description] as 'fuelGradeDescription'
    FROM [CSO].[FuelSummary] s
    WHERE
      s.[Station_SK] = ${csoCode}
      AND TRY_CONVERT(NVARCHAR, s.[Date_SK], 112) BETWEEN '${dbStartDate}' AND '${dbEndDate}'
    ORDER BY s.[Date_SK]
  `);
  const rowsWithDate = result.recordset.map(r => ({
    ...r,
    businessDate: parseBusinessDate(r.businessDate)
  }));

  return rowsWithDate;
}

async function getCurrentInventory(site, limit = null) {
  try {
    // await sql.connect(sqlConfig);
    const pool = await getPool();
    const request = pool.request();
    request.input("site", sql.NVarChar, site);

    let query = `
       SELECT ${limit ? `TOP ${limit}` : ''} CI.[Item_Name]
            ,CI.[UPC-A (12 digits)] AS 'UPC'
            ,CI.[Category Name] as 'Category'
            ,CI.[On Hand Qty]
            ,(
              SELECT MAX([Last_Inv_Date]) 
              FROM [CSO].[Inventory Balance] IB 
              WHERE IB.[UPC] = CI.[UPC] AND IB.[Station_SK] = CI.[Station_SK]
             ) AS last_inv_date
            ,(
              SELECT TOP 1 [URL] 
              FROM [CSO].[UPC Details] UD
              WHERE UD.[UPC] = CI.[UPC]
            ) AS image_url
      FROM [CSO].[Current_Inventory] CI
      WHERE CI.[Station] = @site
    `;

    const result = await request.query(query);
    // await sql.close();
    return result.recordset;
  } catch (err) {
    console.error('SQL error:', err);
    return [];
  }
}

async function getInventoryCategories(site) {
  try {
    // await sql.connect(sqlConfig);
    const pool = await getPool();
    const result = await pool.request().query(`
      SELECT DISTINCT [Category Name] as 'Category'
      FROM [CSO].[Current_Inventory]
      WHERE [Station] = '${site}'
        AND [Category Name] IS NOT NULL
      ORDER BY [Category Name]
    `);
    // await sql.close();
    return result.recordset;
  } catch (err) {
    console.error('SQL error:', err);
    return [];
  }
}

async function getBulkOnHandQtyCSO(site, gtins = []) {
  if (!gtins.length) return {};
  try {
    const pool = await getPool();
    const list = gtins.map(u => `'${u}'`).join(",");

    const query = `
      SELECT [GTIN] AS gtin, [On Hand Qty] AS qty
      FROM [CSO].[Current_Inventory]
      WHERE [Station] = '${site}' AND [GTIN] IN (${list})
    `;

    const result = await pool.request().query(query);
    // Convert array → dictionary
    const data = {};
    for (const row of result.recordset) {
      data[row.gtin] = row.qty;
    }

    return data;
  } catch (err) {
    console.error("SQL error:", err);
    return {};
  }
}

async function getBulkCSOData(site, gtins = []) {
  if (!gtins.length) return {};
  try {
    const pool = await getPool();
    const list = gtins.map(u => `'${u}'`).join(",");

    const query = `
      SELECT 
          [GTIN] AS gtin, 
          [On Hand Qty] AS qty,
          [Retail] AS unitPrice
      FROM [CSO].[Current_Inventory]
      WHERE [Station] = '${site}' 
        AND [GTIN] IN (${list})
    `;

    const result = await pool.request().query(query);

    // Map results: { "gtin": { qty: 10, unitPrice: 5.99 } }
    const data = {};
    for (const row of result.recordset) {
      data[row.gtin] = {
        qty: row.qty,
        unitPrice: row.unitPrice
      };
    }
    return data;
  } catch (err) {
    console.error("SQL error in getBulkCSOData:", err);
    return {};
  }
}

/**
 * @param {string} csoCode - Station_SK code
 * @param {string[]} gtins - Array of GTIN strings
 * @param {string} targetDate - Date string "YYYY-MM-DD"
 */
async function getOnHandBulkCSOData(csoCode, gtins = [], targetDate) {
  if (!gtins.length || !csoCode || !targetDate) return {};

  try {
    const pool = await getPool();
    const request = pool.request();

    // 1. Station_SK is INT in SQL schema
    request.input("stationSK", sql.Int, parseInt(csoCode, 10));

    // 2. Date_SK is DATE in SQL schema (format: "YYYY-MM-DD")
    const formattedDate = new Date(targetDate).toISOString().split("T")[0];
    request.input("targetDate", sql.Date, formattedDate);

    // 3. GTIN is NVARCHAR(100) in SQL schema
    const gtinParams = gtins.map((gtin, index) => {
      const paramName = `gtin_${index}`;
      request.input(paramName, sql.NVarChar(100), String(gtin).trim());
      return `@${paramName}`;
    });

    const query = `
      SELECT 
          [GTIN] AS gtin, 
          [On Hand Qty] AS qty,
          [Unit Retail] AS unitPrice
      FROM [CSO].[Current_Inventory]
      WHERE [Station_SK] = @stationSK 
        AND [GTIN] IN (${gtinParams.join(",")})
        AND [Date_SK] = @targetDate
    `;

    const result = await request.query(query);

    const data = {};
    for (const row of result.recordset) {
      if (!row.gtin) continue;
      data[row.gtin.trim()] = {
        qty: row.qty != null ? Number(row.qty) : 0,
        unitPrice: row.unitPrice != null ? Number(row.unitPrice) : 0
      };
    }
    return data;
  } catch (err) {
    console.error(`SQL error in getOnHandBulkCSOData for station ${csoCode}:`, err);
    return {};
  }
}


async function getBulkUnitPriceCSO(site, gtins = []) {
  if (!gtins.length) return {};
  try {
    const pool = await getPool();
    const list = gtins.map(u => `'${u}'`).join(",");

    const query = `
      SELECT 
          [GTIN] AS gtin, 
          [Retail] AS unitPrice
      FROM [CSO].[Master_Item]
      WHERE [Station_SK] = '${site}' 
        AND [GTIN] IN (${list})
        AND [Retail] IS NOT NULL 
        AND [Retail] > 0;
    `;
    const result = await pool.request().query(query);
    // Convert array → dictionary
    const data = {};
    for (const row of result.recordset) {
      data[row.gtin] = row.unitPrice;
    }

    return data;
  } catch (err) {
    console.error("SQL error:", err);
    return {};
  }
}


let pool = null;

async function getPool(retries = 3, delay = 5000) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      // Re-use active connection if healthy
      if (pool && pool.connected) {
        return pool;
      }

      // Clean up dead pool if present
      if (pool) {
        try { await pool.close(); } catch { }
        pool = null;
      }

      console.log(`🔌 [Attempt ${attempt}/${retries}] Creating new SQL connection pool...`);

      pool = await sql.connect({
        server: process.env.SQL_SERVER,
        database: process.env.SQL_DB,
        user: process.env.SQL_USER,
        password: process.env.SQL_PASSWORD,
        connectionTimeout: 60000, // 60s initial connection timeout (prevents 15s ETIMEOUT)
        requestTimeout: 60000,    // 60s per query execution
        pool: {
          max: 50,
          min: 0,
          idleTimeoutMillis: 60000,
          acquireTimeoutMillis: 30000,
        },
        options: {
          encrypt: true,
          trustServerCertificate: false,
          enableArithAbort: true,
        },
      });

      pool.on("error", (err) => {
        console.error("SQL Pool Error:", err);
        pool = null; // Force reset pool on error
      });

      return pool; // Connection succeeded

    } catch (err) {
      console.error(`❌ Connection attempt ${attempt} failed: ${err.message}`);
      pool = null;

      if (attempt < retries) {
        console.log(`⏳ Retrying in ${delay / 1000} seconds...`);
        await new Promise((resolve) => setTimeout(resolve, delay));
        delay *= 2; // Exponential backoff (5s -> 10s -> 20s)
      } else {
        throw new Error(`Failed to establish SQL connection after ${retries} attempts: ${err.message}`);
      }
    }
  }
}

/**
 * Returns the AR customer master list maintained in SQL Server.
 * Customer names must contain at least one alphabetic character; numeric-only
 * or otherwise non-name rows are excluded before syncing to MongoDB.
 */
async function getArCustomersFromSQL() {
  const sqlPool = await getPool();
  const result = await sqlPool.request().query(`
    SELECT [Customer ID], [Customer Name]
    FROM [CSO].[AR_Customer]
    WHERE [Customer ID] IS NOT NULL
      AND [Customer Name] IS NOT NULL
  `);

  const customers = result.recordset
    .map((row) => ({
      customerId: String(row["Customer ID"]).trim(),
      name: String(row["Customer Name"]).trim(),
    }))
    .filter(({ customerId, name }) =>
      customerId.length > 0 && name.length > 0 && /[A-Za-z]/.test(name),
    );

  console.log(
    `✅ Loaded ${customers.length} AR customers from SQL (${result.recordset.length - customers.length} filtered).`,
  );
  return customers;
}

// let pool = null;

// async function getPool() {
//   try {
//     if (!pool || !pool.connected) {
//       if (pool) {
//         try { await pool.close(); } catch { }
//       }

//       console.log("🔌 Creating new SQL connection pool...");
//       pool = await sql.connect({
//         server: process.env.SQL_SERVER,
//         database: process.env.SQL_DB,
//         user: process.env.SQL_USER,
//         password: process.env.SQL_PASSWORD,
//         requestTimeout: 60000, // 60s per query (default was 15s)
//         pool: {
//           max: 50, // increase if VPS can handle it
//           min: 0,
//           idleTimeoutMillis: 60000, // more time for idle connections
//           acquireTimeoutMillis: 300000, // more time to acquire heavy queries
//         },
//         options: {
//           encrypt: true,
//           trustServerCertificate: false,
//           enableArithAbort: true,
//         },
//       });

//       pool.on("error", (err) => {
//         console.error("SQL Pool Error:", err);
//         pool = null; // force reconnect next time
//       });
//     }

//     return pool;
//   } catch (err) {
//     console.error("Failed to get SQL pool:", err);
//     pool = null;
//     throw err;
//   }
// }

async function getUPC_barcode(gtin) {
  try {
    const pool = await getPool();
    const request = pool.request();
    request.input("gtin", sql.VarChar, gtin);

    // ⏱ Timeout ensures long-running queries don't hang forever
    const result = await request.query(
      "SELECT [UPC-A (12 digits)] as 'UPC_barcode', [UPC] FROM [CSO].[ItemBookCSO] WHERE [GTIN] = @gtin",
      { timeout: 30000 } // 30 seconds
    );
    return result.recordset;
  } catch (err) {
    console.error("SQL error for", gtin, ":", err);
    return [];
  }
}

// ---------------- SQL FUNCTION ----------------
// /**
//  * Fetch category names from SQL for given GTINs
//  * @param {string[]} gtins 
//  * @returns {Promise<Object>} Map of gtin => category_name
//  */
async function getCategoriesFromSQL(gtins) {
  if (!gtins || !gtins.length) return {};

  const pool = await getPool();
  const categoryMap = {};

  // Create parameter placeholders for the batch
  const params = gtins.map((_, idx) => `@p${idx}`).join(",");
  const sqlQuery = `
    SELECT [GTIN], [Category ID]
    FROM [CSO].[Master_Item]
    WHERE [GTIN] IN (${params}) AND [Inactive on Account] = 0
      AND [Category ID] != 0 AND [Category Name] IS NOT NULL
  `;

  const request = pool.request();
  gtins.forEach((gtin, idx) => request.input(`p${idx}`, gtin));

  try {
    const result = await request.query(sqlQuery);
    result.recordset.forEach(row => {
      const gtinKey = String(row.GTIN).trim();
      if (gtinKey && row["Category ID"] != null) {
        categoryMap[gtinKey] = row["Category ID"];
      }
    });
  } catch (err) {
    console.error("SQL query error", err);
  }

  return categoryMap;
}


async function getCategoryNumbersFromSQL() {
  const pool = await getPool();

  try {
    const sql = `
      SELECT DISTINCT [Category ID],[Category Name]
      FROM [CSO].[Master_Item]
      WHERE [Category Name] IS NOT NULL AND [Category ID] IS NOT NULL
      ORDER BY [Category ID]
    `;
    const request = pool.request();
    const result = await request.query(sql);
    return result;
  } catch (err) {
    console.error("SQL error:", err);
    return { recordset: [] };
  }
}

// /app/services/sqlService.js

async function getFuelPricingDate(date) {
  const pool = await getPool();

  try {
    // 1. Rename this variable from 'sql' to 'queryText' to avoid the scope collision
    const queryText = `
      SELECT [Station_SK]
            ,[Date_SK]
            ,[Provider]
            ,[Location]
            ,[Type]
            ,[Effective Date]
            ,[T-1's Rack]
            ,[Today's Rack]
            ,[Prev Close]
            ,[T-1 Landed Cost]
            ,[Landed Cost]
            ,[Rec Price]
            ,[Low]
            ,[T-1 Low]
            ,[Avg]
            ,[T-1 Avg]
            ,[High]
            ,[T-1 High]
            ,[Competitor Type]
            ,[Competitor]
            ,[Competitor Address]
            ,[Competitor Price]
            ,[C_Updated Date]
            ,[C_Updated Time]
            ,[UpdatedAt]
            ,[T+1 Rack] AS [T+1's Rack]
            ,[T+1 Landed Cost] AS [T+1's Landed Cost]
      FROM [FUEL].[Fuel_Pricing] WHERE [Date_SK] = @date
    `;

    const request = pool.request();

    // 2. Now 'sql.VarChar' correctly references the global mssql module instance
    request.input("date", sql.VarChar, date);

    // 3. Pass the renamed query variable into the driver execution method
    const result = await request.query(queryText);
    return result;
  } catch (err) {
    console.error("SQL error:", err);
    return { recordset: [] };
  }
}
// async function getFuelPricingDate(date) {
//   const pool = await getPool();

//   try {
//     const queryText = `
//       SELECT fp.[Station_SK]
//             ,fp.[Date_SK]
//             ,fp.[Provider]
//             ,fp.[Location]
//             ,fp.[Type]
//             ,fp.[Effective Date]
//             ,fp.[T-1's Rack]
//             ,fp.[Today's Rack]
//             -- ⬇️ Populated from the Tomorrow PriceSheet table
//             ,fpt.[Rack] AS [T+1's Rack]
//             ,fp.[Prev Close]
//             ,fp.[T-1 Landed Cost]
//             ,fp.[Landed Cost]
//             -- ⬇️ Populated from the Tomorrow PriceSheet table
//             ,fpt.[Landed Price] AS [T+1's Landed Cost]
//             ,fp.[Rec Price]
//             ,fp.[Low]
//             ,fp.[T-1 Low]
//             ,fp.[Avg]
//             ,fp.[T-1 Avg]
//             ,fp.[High]
//             ,fp.[T-1 High]
//             ,fp.[Competitor Type]
//             ,fp.[Competitor]
//             ,fp.[Competitor Address]
//             ,fp.[Competitor Price]
//             ,fp.[C_Updated Date]
//             ,fp.[C_Updated Time]
//             ,fp.[UpdatedAt]
//       FROM [FUEL].[Fuel_Pricing] fp
//       LEFT JOIN [FUEL].[Fuel_PriceSheet_Tomorrow] fpt 
//         ON fp.[Station_SK] = fpt.[Station_SK]
//         AND fp.[Pickup] = fpt.[Pickup]
//         AND fp.[Carrier] = fpt.[Carrier]
//         AND fp.[Type] = fpt.[Type]
//         AND fp.[Location] = fpt.[Location] -- Matching location ensures spec alignment
//         AND fpt.[ReceivedDate_SK] = @date
//         AND fpt.[Effective Date] = DATEADD(day, 1, CONVERT(DATE, fpt.[ReceivedDate_SK], 112))
//       WHERE fp.[Date_SK] = @date
//     `;

//     const request = pool.request();
//     request.input("date", sql.VarChar, date);

//     const result = await request.query(queryText);
//     return result;
//   } catch (err) {
//     console.error("SQL error:", err);
//     return { recordset: [] };
//   }
// }


async function getFuelSupplierDiscounts() {
  try {
    const { getPool } = require('./sqlService'); // Adjust path if needed
    const pool = await getPool();

    // Coalesce primary keys to safeguard output integrity against missing links on either side
    const result = await pool.request().query(`
      SELECT 
        COALESCE(live.[Supplier Code], stg.[Supplier Code]) AS [Supplier Code],
        COALESCE(live.[ Supplier Item], stg.[ Supplier Item]) AS [ Supplier Item],
        COALESCE(live.[Inventory Item], stg.[Inventory Item]) AS [Inventory Item],
        live.[Discounts] AS [Live_Discounts],
        live.[Updated At] AS [Live_Updated_At],
        stg.[Discounts] AS [Stg_Discounts],
        stg.[Updated At] AS [Stg_Updated_At]
      FROM [FUEL].[SupplierDiscounts] AS live
      FULL OUTER JOIN [FUEL].[Stg_SupplierDiscounts] AS stg
        ON  live.[Supplier Code] = stg.[Supplier Code]
        AND live.[ Supplier Item] = stg.[ Supplier Item]
        AND live.[Inventory Item] = stg.[Inventory Item]
    `);

    return result.recordset;
  } catch (err) {
    console.error('SQL error executing dual-table fetch:', err);
    return [];
  }
}

// async function getFuelCarrierHaulage() {
//   try {
//     const pool = await getPool();
//     const result = await pool.request().query(`
//       SELECT [Carrier]
//             ,[Type]
//             ,[Location]
//             ,[Pickup]
//             ,[Haulage]
//             ,[Updated At]
//       FROM [FUEL].[TEST_CarrierHaulage]
//     `);
//     await sql.close();
//     return result.recordset;
//   } catch (err) {
//     console.error('SQL error:', err);
//     return [];
//   }
// }

// async function getFuelCarrierFCS() {
//   try {
//     const pool = await getPool();
//     const result = await pool.request().query(`
//       SELECT [Carrier]
//             ,[Province]
//             ,[FCS]
//             ,[Updated At]
//         FROM [FUEL].[TEST_CarrierFCS]
//         WHERE [Province] IS NOT NULL
//     `);
//     await sql.close();
//     return result.recordset;
//   } catch (err) {
//     console.error('SQL error:', err);
//     return [];
//   }
// }

async function getFuelCarrierHaulage() {
  try {
    const { getPool } = require('./sqlService'); // Adjust path if needed
    const pool = await getPool();

    // FULL OUTER JOIN on all 5 composite keys: Carrier, Type, Location, Pickup, and IsSplit
    const result = await pool.request().query(`
      SELECT 
        COALESCE(live.[Carrier], stg.[Carrier]) AS [Carrier],
        COALESCE(live.[Type], stg.[Type]) AS [Type],
        COALESCE(live.[Location], stg.[Location]) AS [Location],
        COALESCE(live.[Pickup], stg.[Pickup]) AS [Pickup],
        COALESCE(live.[IsSplit], stg.[IsSplit]) AS [IsSplit],
        live.[Haulage] AS [Live_Haulage],
        live.[Updated At] AS [Live_Updated_At],
        stg.[Haulage] AS [Stg_Haulage],
        stg.[Updated At] AS [Stg_Updated_At]
      FROM [FUEL].[CarrierHaulage] AS live
      FULL OUTER JOIN [FUEL].[Stg_CarrierHaulage] AS stg
        ON  live.[Carrier] = stg.[Carrier]
        AND live.[Type] = stg.[Type]
        AND live.[Location] = stg.[Location]
        AND live.[Pickup] = stg.[Pickup]
        AND live.[IsSplit] = stg.[IsSplit]
    `);

    return result.recordset;
  } catch (err) {
    console.error('SQL error executing dual-table fetch for Carrier Haulage:', err);
    return [];
  }
}

async function getFuelCarrierFCS() {
  try {
    const { getPool } = require('./sqlService'); // Adjust path if needed
    const pool = await getPool();

    // FULL OUTER JOIN on the 2 composite keys: Carrier and Province
    const result = await pool.request().query(`
      SELECT 
        COALESCE(live.[Carrier], stg.[Carrier]) AS [Carrier],
        COALESCE(live.[Province], stg.[Province]) AS [Province],
        live.[FCS] AS [Live_FCS],
        live.[Updated At] AS [Live_Updated_At],
        stg.[FCS] AS [Stg_FCS],
        stg.[Updated At] AS [Stg_Updated_At]
      FROM [FUEL].[CarrierFCS] AS live
      FULL OUTER JOIN [FUEL].[Stg_CarrierFCS] AS stg
        ON  live.[Carrier] = stg.[Carrier]
        AND live.[Province] = stg.[Province]
      WHERE live.[Province] IS NOT NULL OR stg.[Province] IS NOT NULL
    `);

    return result.recordset;
  } catch (err) {
    console.error('SQL error executing dual-table fetch for Carrier FCS:', err);
    return [];
  }
}

async function getFuelStationDiscounts() {
  try {
    const { getPool } = require('./sqlService');
    const pool = await getPool();

    // FULL OUTER JOIN on the 5 keys representing a unique station assignment row
    const result = await pool.request().query(`
      SELECT 
        COALESCE(live.[Station_SK], stg.[Station_SK]) AS [Station_SK],
        COALESCE(live.[Location], stg.[Location]) AS [Location],
        COALESCE(live.[Province], stg.[Province]) AS [Province],
        COALESCE(live.[Type], stg.[Type]) AS [Type],
        COALESCE(live.[Fuel_Grade], stg.[Fuel_Grade]) AS [Fuel_Grade],
        live.[Discounts] AS [Live_Discounts],
        live.[Updated_At] AS [Live_Updated_At],
        stg.[Discounts] AS [Stg_Discounts],
        stg.[Updated_At] AS [Stg_Updated_At],
        stg.[Schedule_Effective_From] AS [Schedule_Effective_From]
      FROM [FUEL].[Station_Discounts] AS live
      FULL OUTER JOIN [FUEL].[Stg_Station_Discounts] AS stg
        ON  live.[Station_SK] = stg.[Station_SK]
        AND live.[Location] = stg.[Location]
        AND live.[Province] = stg.[Province]
        AND (live.[Type] = stg.[Type] OR (live.[Type] IS NULL AND stg.[Type] IS NULL))
        AND (live.[Fuel_Grade] = stg.[Fuel_Grade] OR (live.[Fuel_Grade] IS NULL AND stg.[Fuel_Grade] IS NULL))
      WHERE live.[Station_SK] IS NOT NULL OR stg.[Station_SK] IS NOT NULL
      ORDER BY live.[Station_SK]
    `);

    return result.recordset;
  } catch (err) {
    console.error('SQL error executing dual-table fetch for Station Discounts:', err);
    return [];
  }
}


/**
 * Fetch GTIN -> UPC list for items marked inactive on account.
 * @param {string[]} gtins
 * @returns {Promise<Object>} mapping: { gtin: [upc1, upc2, ...], ... }
 */
async function getInactiveMasterItems(gtins = []) {
  if (!gtins || !gtins.length) return {};
  const pool = await getPool();
  const params = gtins.map((_, idx) => `@p${idx}`).join(',');
  const sqlQuery = `
    SELECT DISTINCT [GTIN], [UPC]
    FROM [CSO].[Master_Item]
    WHERE [Inactive on Account] = 1
      AND [GTIN] IN (${params})
  `;
  const request = pool.request();
  gtins.forEach((g, idx) => request.input(`p${idx}`, g));
  const mapping = {};
  try {
    const result = await request.query(sqlQuery);
    for (const row of result.recordset || []) {
      const gtin = String(row.GTIN || '').trim();
      const upc = row.UPC != null ? String(row.UPC).trim() : null;
      if (!gtin) continue;
      if (!mapping[gtin]) mapping[gtin] = [];
      if (upc) mapping[gtin].push(upc);
    }
  } catch (err) {
    console.error('SQL error in getInactiveMasterItems:', err);
  }
  return mapping;
}

/**
 * Get On_hand value from [CSO].[Inventory Balance] for a UPC and station, filtered to yesterday.
 * Uses LIKE '%upc%' to match (per existing usage).
 * @param {string} upc
 * @param {string} stationSk
 * @returns {Promise<number|null>} On_hand number or null if not found
 */
async function getInventoryOnHandForUPCAndStation(upc, stationSk) {
  if (!upc || !stationSk) return null;
  try {
    const pool = await getPool();
    const request = pool.request();
    request.input('upc', sql.VarChar, `%${upc}%`);
    request.input('stationSk', sql.VarChar, stationSk);
    const q = `
      SELECT TOP (1) [On_hand]
      FROM [CSO].[Inventory Balance]
      WHERE [UPC] LIKE @upc
        AND [Station_SK] = @stationSk
        AND [Date] = CAST(GETDATE() - 1 AS date)
      ORDER BY [On_hand] DESC  
    `;
    const result = await request.query(q);
    if (result && result.recordset && result.recordset.length) {
      const v = result.recordset[0].On_hand;
      return (v != null) ? Number(v) : null;
    }
    return null;
  } catch (err) {
    console.error('SQL error in getInventoryOnHandForUPCAndStation:', err);
    return null;
  }
}

/**
 * Get On_hand values from [CSO].[Inventory Balance] for multiple UPCs and a station for yesterday.
 * Returns a map: { upc: onHandValue | null }
 * Uses IN for exact match (batch processing).
 * @param {string[]} upcs
 * @param {string} stationSk
 * @returns {Promise<Record<string, number|null>>} 
 */
async function getInventoryOnHandForActiveUPCsAndStation(upcs = [], stationSk) {
  if (!upcs.length || !stationSk) return {};

  try {
    const pool = await getPool();
    const request = pool.request();

    // Prepare dynamic parameters for IN clause
    const params = upcs.map((_, idx) => `@p${idx}`).join(', ');
    upcs.forEach((upc, idx) => request.input(`p${idx}`, sql.VarChar, upc));
    request.input('stationSk', sql.VarChar, stationSk);

    const query = `
      SELECT UPC, MAX(On_hand) AS On_hand
      FROM [CSO].[Inventory Balance]
      WHERE Station_SK = @stationSk
        AND Date = CAST(GETDATE() - 1 AS date)
        AND UPC IN (${params})
      GROUP BY UPC
    `;

    const result = await request.query(query);

    const mapping = {};
    // Initialize all UPCs as null
    upcs.forEach((u) => { mapping[u] = null; });

    for (const row of result.recordset || []) {
      const upc = String(row.UPC || '').trim();
      const onHand = row.On_hand != null ? Number(row.On_hand) : null;
      if (upc) mapping[upc] = onHand;
    }

    return mapping;
  } catch (err) {
    console.error('SQL error in getInventoryOnHandForUPCsAndStation (bulk IN):', err);
    return upcs.reduce((acc, u) => ({ ...acc, [u]: null }), {});
  }
}

/**
 * Read-only figures for the Scan to Order screen: the item book cost and the latest 30-day average
 * daily unit sales for one item at one station. Errors are thrown so the caller can show the
 * figures as unavailable instead of treating them as zero.
 * @param {string} stationSk - Station_SK (the location's CSO code)
 * @param {string} upc - item_bk UPC
 * Also returns the item's ordering policy (target days of stock and reorder point in days) when one exists.
 * getScanItemMetricsBatch does the same for up to 500 UPCs of one station in a single round trip.
 * @returns {Promise<{ master: object|null, sales: object|null, policy: object|null }>}
 */
async function getScanItemMetricsBatch(stationSk, upcs) {
  const unique = [...new Set((upcs || []).map(String).filter(Boolean))];
  if (!stationSk || !unique.length) throw new Error('Station and UPC are required.');
  if (unique.length > 500) throw new Error('Too many items.');
  const pool = await getPool();
  const request = pool.request();
  request.input('stationSk', sql.VarChar, String(stationSk));
  const params = unique.map((upc, index) => { request.input(`u${index}`, sql.VarChar, upc); return `@u${index}`; }).join(',');
  const result = await request.query(`
    SELECT [UPC] AS upc, [Cost] AS cost, [Negotiated Cost] AS negotiatedCost,
      [Apply Negotiated Cost from] AS negotiatedFrom, [Apply Negotiated Cost to] AS negotiatedTo,
      [Units in Case] AS unitsInCase
    FROM [CSO].[Master_Item]
    WHERE [Station_SK] = @stationSk AND [UPC] IN (${params});

    WITH ranked AS (
      SELECT [UPC] AS upc, [Date_SK] AS asOfDate, [_Sales - Avg Daily Sales - Last 30 Days] AS avgDailySales,
        ROW_NUMBER() OVER (PARTITION BY [UPC] ORDER BY [Date_SK] DESC, [_Sales - Avg Daily Sales - Last 30 Days] ASC) AS rn
      FROM [CSO].[SalesInventory]
      WHERE [Station_SK] = @stationSk AND [UPC] IN (${params}) AND ISNULL([Is Fuel], 0) = 0
    )
    SELECT upc, asOfDate, avgDailySales FROM ranked WHERE rn = 1;

    WITH ranked AS (
      SELECT [UPC] AS upc, [TargetStock] AS targetStock, [ROP] AS reorderPoint,
        ROW_NUMBER() OVER (PARTITION BY [UPC] ORDER BY [TargetStock] ASC) AS rn
      FROM [CSO].[Ordering_Policy]
      WHERE CAST([Station_SK] AS bigint) = TRY_CAST(@stationSk AS bigint) AND [UPC] IN (${params})
    )
    SELECT upc, targetStock, reorderPoint FROM ranked WHERE rn = 1;
  `);
  const [masterRows = [], salesRows = [], policyRows = []] = result.recordsets || [];
  const byUpc = rows => new Map(rows.map(row => [String(row.upc).trim(), row]));
  const master = byUpc(masterRows); const sales = byUpc(salesRows); const policy = byUpc(policyRows);
  return Object.fromEntries(unique.map(upc => [upc, { master: master.get(upc) ?? null, sales: sales.get(upc) ?? null, policy: policy.get(upc) ?? null }]));
}

async function getScanItemMetrics(stationSk, upc) {
  const itemUpc = String(upc);
  if (!stationSk || !itemUpc) throw new Error('Station and UPC are required.');
  const pool = await getPool();
  const request = pool.request();
  request.input('stationSk', sql.VarChar, String(stationSk));
  request.input('upc', sql.VarChar, itemUpc);

  // Scans need only the first ranked sales and policy rows for a single UPC.
  const result = await request.query(`
    SELECT [UPC] AS upc, [Cost] AS cost, [Negotiated Cost] AS negotiatedCost,
      [Apply Negotiated Cost from] AS negotiatedFrom, [Apply Negotiated Cost to] AS negotiatedTo,
      [Units in Case] AS unitsInCase
    FROM [CSO].[Master_Item]
    WHERE [Station_SK] = @stationSk AND [UPC] = @upc;

    SELECT TOP (1) [UPC] AS upc, [Date_SK] AS asOfDate, [_Sales - Avg Daily Sales - Last 30 Days] AS avgDailySales
    FROM [CSO].[SalesInventory]
    WHERE [Station_SK] = @stationSk AND [UPC] = @upc AND ISNULL([Is Fuel], 0) = 0
    ORDER BY [Date_SK] DESC, [_Sales - Avg Daily Sales - Last 30 Days] ASC;

    SELECT TOP (1) [UPC] AS upc, [TargetStock] AS targetStock, [ROP] AS reorderPoint
    FROM [CSO].[Ordering_Policy]
    WHERE CAST([Station_SK] AS bigint) = TRY_CAST(@stationSk AS bigint) AND [UPC] = @upc
    ORDER BY [TargetStock] ASC;
  `);
  const [masterRows = [], salesRows = [], policyRows = []] = result.recordsets || [];
  const findItem = rows => rows.findLast(row => String(row.upc).trim() === itemUpc) ?? null;
  return { master: findItem(masterRows), sales: findItem(salesRows), policy: findItem(policyRows) };
}

/**
 * Batch-fetches UOM and MOQ data from the CoreMark price book view for a list
 * of 14-digit UPCs, keyed by UPC for O(1) lookup.
 * @param {string[]} upcs - 14-digit UPC strings
 * @returns {Promise<Record<string, { uom: string, caseMoq: number, eachMoq: number }>>}
 */
async function getCoreMarkPriceBookByUPCs(upcs = []) {
  if (!upcs.length) return {};
  try {
    const pool = await getPool();
    const request = pool.request();
    const params = upcs.map((_, idx) => `@p${idx}`).join(',');
    upcs.forEach((upc, idx) => request.input(`p${idx}`, sql.VarChar, upc));

    const query = `
      SELECT [UPC], [UOM], [Case MOQ] AS caseMoq, [Each MOQ] AS eachMoq
      FROM [CSO].[CoreMarkPriceBook]
      WHERE [UPC] IN (${params})
    `;
    const result = await request.query(query);

    const data = {};
    for (const row of result.recordset) {
      const upc = String(row.UPC || '').trim();
      if (!upc) continue;
      data[upc] = {
        uom: row.UOM != null ? String(row.UOM).trim() : '',
        caseMoq: row.caseMoq != null ? Number(row.caseMoq) : 0,
        eachMoq: row.eachMoq != null ? Number(row.eachMoq) : 0,
      };
    }
    return data;
  } catch (err) {
    console.error('SQL error in getCoreMarkPriceBookByUPCs:', err);
    return {};
  }
}

async function retry(fn, retries = 2, delay = 250) {
  try {
    return await fn();
  } catch (err) {
    if (retries === 0) throw err;
    await new Promise(r => setTimeout(r, delay));
    return retry(fn, retries - 1, delay);
  }
}

async function getAllPeriodData(pool, csoCode, startDate, endDate) {
  const dbStartDate = formatDateForDB(startDate);
  const dbEndDate = formatDateForDB(endDate);
  const timePeriodResult = await pool.request()
    .input("csoCode", sql.Int, csoCode)
    .input("startDate", sql.VarChar, dbStartDate)
    .input("endDate", sql.VarChar, dbEndDate)
    .query(`
      WITH Classified AS (
        SELECT DISTINCT
              [Station_SK]
            , [Date_SK]
            , [Transaction ID]
            , [Status]
            , [IsCombined]
            , CASE
                  WHEN [Event Start Time] <= CONVERT(TIME, '06:00:00') THEN 'Before 06:00AM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '07:00:00') THEN '06:00AM - 07:00AM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '08:00:00') THEN '07:00AM - 08:00AM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '09:00:00') THEN '08:00AM - 09:00AM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '10:00:00') THEN '09:00AM - 10:00AM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '11:00:00') THEN '10:00AM - 11:00AM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '12:00:00') THEN '11:00AM - 12:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '13:00:00') THEN '12:00PM - 13:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '14:00:00') THEN '13:00PM - 14:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '15:00:00') THEN '14:00PM - 15:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '16:00:00') THEN '15:00PM - 16:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '17:00:00') THEN '16:00PM - 17:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '18:00:00') THEN '17:00PM - 18:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '19:00:00') THEN '18:00PM - 19:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '20:00:00') THEN '19:00PM - 20:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '21:00:00') THEN '20:00PM - 21:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '22:00:00') THEN '21:00PM - 22:00PM'
                  WHEN [Event Start Time] <= CONVERT(TIME, '23:00:00') THEN '22:00PM - 23:00PM'
                  ELSE '23:00PM - 24:00AM'
              END AS [Hour]
        FROM [CSO].[SalesTransaction]
        WHERE [Station_SK] = @csoCode
          AND [Date_SK] BETWEEN @startDate AND @endDate
      )
      SELECT [Date_SK], [Hour] AS hours, 'Fuel'    AS transaction_type, COUNT([Transaction ID]) AS transaction_count FROM Classified WHERE [Status] = 'FUEL'   GROUP BY [Date_SK], [Hour]
      UNION ALL
      SELECT [Date_SK], [Hour] AS hours, 'C-Store' AS transaction_type, COUNT([Transaction ID]) AS transaction_count FROM Classified WHERE [Status] <> 'FUEL'  GROUP BY [Date_SK], [Hour]
      UNION ALL
      SELECT [Date_SK], [Hour] AS hours, 'Both'    AS transaction_type, COUNT([Transaction ID]) AS transaction_count FROM Classified WHERE [IsCombined] = 1     GROUP BY [Date_SK], [Hour]
      ORDER BY [Date_SK];
    `);
  const timePeriodResultTransformed = transformTimePeriodData(timePeriodResult.recordset)
  return {
    timePeriodTransactions: timePeriodResultTransformed ?? [],
  };
}
async function getAllTendorData(pool, csoCode, startDate, endDate) {
  const tenderResult = await pool.request()
    .input("csoCode", sql.Int, csoCode)
    .input("startDate", sql.Date, startDate)
    .input("endDate", sql.Date, endDate)
    .query(`
      SELECT a.[Station_SK], a.[Date], a.[Number of Customer Acct ID] AS visits,
             a.[Number of Transaction ID] AS transactions, a.[Tender Code] AS tender
      FROM [CSO].[Daily Trans by Tender View] a
      WHERE a.[Station_SK] = @csoCode
        AND a.[Date] BETWEEN @startDate AND @endDate
      ORDER BY a.[Date];
    `);

  return {
    tenderTransactions: tenderResult.recordset ?? [],
  };
}
async function getAllTransactionsData(pool, csoCode, startDate, endDate) {
  const transactionsResult = await pool.request()
    .input("csoCode", sql.Int, csoCode)
    .input("startDate", sql.Date, startDate)
    .input("endDate", sql.Date, endDate)
    .query(`
      SELECT 
          a.[Station_SK], 
          a.[Date], 
          a.[Number of Transaction ID] AS transactions, 
          b.[Avg Bucket] AS bucket_size
      FROM [CSO].[Daily Transaction Traffic View] a
      LEFT JOIN [CSO].[Avg Bucket] b
          ON a.[Station_SK] = b.[Station_SK]
        AND a.[Date] = b.[Date]
      WHERE a.[Station_SK] = @csoCode
        AND a.[Date] BETWEEN @startDate AND @endDate
      ORDER BY a.[Date];
    `);

  return {
    transactions: transactionsResult.recordset ?? [],
  };
}

async function getWeeklyBistroSales(pool, csoCode) {
  const result = await pool.request()
    .input("csoCode", sql.Int, csoCode)
    .query(`
    SELECT *
    FROM [CSO].[BistroSales]
    WHERE [Station_Code] = @csoCode
    ORDER BY [WeekStart]
  `);
  return result.recordset;
}

async function getTop10Bistro(pool, csoCode) {
  const result = await pool.request()
    .input("csoCode", sql.Int, csoCode)
    .query(`
    DECLARE @EndDate DATE = CAST(GETDATE() - 1 AS DATE);
    DECLARE @StartDate DATE = DATEADD(DAY, -30, @EndDate);

    SELECT TOP 10
        s.Station_Code,
        item.[Item Description] as Item,
        SUM(s.[QTY]) AS UnitsSold,
        SUM(s.[Total Sales]) AS TotalSales,
        CAST(SUM(s.[QTY]) / 7.0 AS DECIMAL(10,2)) AS UnitsPerDay
    FROM [CSO].[Sales] s
    JOIN [CSO].[ItemBookCSO] item
        ON s.[Item_BK] = item.[Item_BK]
    WHERE s.[Station_Code] = @csoCode
      AND (
        item.[Cat #] IN (130, 134)
        OR (
          @csoCode = 62182
          AND item.[Cat #] = 131
          AND item.[CRDep] = 1001
        )
      )
      AND CAST(s.[Date] AS DATE) BETWEEN @StartDate AND @EndDate
    GROUP BY
        s.Station_Code,
        item.[Item Description]
    ORDER BY
        UnitsSold DESC;
  `);
  return result.recordset;
}
async function getShiftTransactionTimings(pool, csoCode, startDate, endDate) {
  const dbStartDate = formatDateForDB(startDate);
  const dbEndDate = formatDateForDB(endDate);
  const result = await pool.request()
    .input("csoCode", sql.VarChar, csoCode)
    .input("startDateSK", sql.VarChar, dbStartDate)
    .input("endDateSK", sql.VarChar, dbEndDate)
    .query(`
      WITH TransactionData AS (
        SELECT
          [Date_SK],
          MIN(CASE WHEN [Station] NOT LIKE '%Cardlock%' THEN [DateTime] END) as firstRegTrans,
          MAX(CASE WHEN [Station] NOT LIKE '%Cardlock%' THEN [DateTime] END) as lastRegTrans,
          MIN(CASE WHEN [Station] LIKE '%Cardlock%' THEN [DateTime] END) as firstCardlockTrans,
          MAX(CASE WHEN [Station] LIKE '%Cardlock%' THEN [DateTime] END) as lastCardlockTrans
        FROM [CSO].[Stg_CashRegisterJournal]
        WHERE [Date_SK] BETWEEN @startDateSK AND @endDateSK
            AND [Station_SK] LIKE CONCAT(@csoCode, '%')
        GROUP BY [Date_SK]
        ),
      TimesheetData AS (
        SELECT
          CONVERT(CHAR(8), [startDate], 112) as [Date_SK],
          MIN([startDate]) as firstShiftLogin,
          MAX([endDate]) as lastShiftLogout
        FROM [Payworks].[Timesheets]
        WHERE [Station_SK] = @csoCode
            AND CONVERT(CHAR(8), [startDate], 112) BETWEEN @startDateSK AND @endDateSK
            AND [position] NOT LIKE '%Manager%'
            AND [status] = 'Approved'
        GROUP BY CONVERT(CHAR(8), [startDate], 112)
      )
      SELECT
        COALESCE(t.[Date_SK], ts.[Date_SK]) as Date_SK,
        t.firstRegTrans,
        t.lastRegTrans,
        t.firstCardlockTrans,
        t.lastCardlockTrans,
        ts.firstShiftLogin,
        ts.lastShiftLogout
      FROM TransactionData t
      FULL OUTER JOIN TimesheetData ts ON t.[Date_SK] = ts.[Date_SK]
      ORDER BY Date_SK DESC;
    `);
  return result.recordset;
}

async function getRefundTransactions(csoCode, date) {
  try {
    const pool = await getPool();
    const transactionDate = formatDateForDB(date);
    const result = await pool.request()
      .input('csoCode', sql.Int, csoCode)
      .input('targetDate', sql.VarChar, transactionDate) // or sql.Date depending on your Date_SK type
      .query(`
        SELECT 
          FORMAT([DateTime], 'HH:mm:ss') AS [Event Start Time],
          [Transaction ID],
          [GTIN],
          NULL AS [UPC], -- Alias as NULL to satisfy front-end fallback logic cleanly
          [Department] AS [Category],
          [Item Description] AS [Item Name],
          [Sales Amount] AS [Actual Sales Amount]
        FROM [CSO].[Stg_CashRegisterJournal]
        WHERE [Station_SK] = @csoCode 
          AND [Event] = 'RefundEvent' 
          AND [Date_SK] = @targetDate
        ORDER BY [DateTime]
      `);

    return result.recordset;
  } catch (err) {
    console.error('SQL error:', err);
    return [];
  }
}

async function getShiftEmployees(csoCode, startDate, endDate) {
  const pool = await getPool();
  const result = await pool.request()
    .input("csoCode", sql.VarChar, csoCode)
    .input("startDate", sql.DateTime2, startDate)
    .input("endDate", sql.DateTime2, endDate)
    .query(`
      SELECT 
        e.[firstName], 
        e.[lastName], 
        t.[startDate], 
        t.[endDate], 
        e.[employeeId]
      FROM [Payworks].[Timesheets] t 
      LEFT JOIN [Payworks].[Employees] e ON t.[employeeId] = e.[employeeId] 
      WHERE t.[status] = 'Approved' 
        AND t.[Station_SK] = @csoCode 
        AND t.[position] NOT LIKE '%Manager%'
        -- Logic: Shift started before the end of our range AND ended after the start of our range
        AND t.[startDate] <= @endDate 
        AND t.[endDate] >= @startDate
    `);
  return result.recordset;
}

/**
 * Fetches flattened item data from Azure SQL by joining the latest snapshot
 * from Current_Inventory (using Date_SK), Master_Item, and Inventory Balance.
 */
async function getFullItemBackupData() {
  try {
    const pool = await getPool();
    const query = `
      WITH LatestInventory AS (
        -- Get only the most recent Date_SK snapshot for each UPC and Station_SK
        SELECT 
          [UPC],
          [Station_SK],
          [On Hand Qty],
          [Date_SK],
          ROW_NUMBER() OVER (
            PARTITION BY [UPC], [Station_SK] 
            ORDER BY [Date_SK] DESC
          ) AS rn
        FROM [CSO].[Current_Inventory]
      )
      SELECT 
        CI.[UPC],
        CI.[Station_SK],
        CI.[On Hand Qty] AS onHandQty,
        MI.[GTIN],
        MI.[SKU] AS upc_barcode,
        MI.[Description],
        MI.[Retail],
        MI.[Vendor ID] AS vendorId,
        MI.[Vendor] AS vendorName,
        MI.[Category ID] AS categoryId,
        MI.[Category] AS categoryName,
        MI.[Department ID] AS departmentId,
        MI.[Department],
        MI.[Price Group ID] AS priceGroupId,
        MI.[Price Group] AS priceGroup,
        MI.[Promo Group ID] AS promoGroupId,
        MI.[Promo Group] AS promoGroup,
        IB.[last_inv_date],
        (
          SELECT [URL] 
          FROM [CSO].[UPC Details] UD
          WHERE UD.[UPC] = CI.[UPC]
        ) AS image_url
      FROM LatestInventory CI
      LEFT JOIN [CSO].[Master_Item] MI 
        ON CI.[UPC] = MI.[UPC] AND CI.[Station_SK] = MI.[Station_SK]
      INNER JOIN (
        SELECT 
          [UPC], 
          [Station_SK], 
          MAX([Last_Inv_Date]) AS last_inv_date
        FROM [CSO].[Inventory Balance]
        WHERE [Last_Inv_Date] >= '2024-01-01'
        GROUP BY [UPC], [Station_SK]
      ) IB ON CI.[UPC] = IB.[UPC] AND CI.[Station_SK] = IB.[Station_SK]
      WHERE CI.rn = 1
        AND MI.[GTIN] IS NOT NULL 
        AND MI.[Category ID] IS NOT NULL
    `;

    const result = await pool.request().query(query);
    return result.recordset;
  } catch (err) {
    console.error("SQL error fetching backup data:", err);
    throw err;
  }
}

/**
 * Fetches the entire current inventory matrix from Azure SQL to sanitize Postgres item_bk.
 * Includes Category Name for Mongo cross-verification lookup.
 */
// async function getSanitizationBackupData() {
//   try {
//     const pool = await getPool();
//     const query = `
//       SELECT 
//         CI.[UPC],
//         CI.[Station_SK],
//         CI.[On Hand Qty] AS onHandQty,
//         MI.[GTIN],
//         MI.[SKU] AS upc_barcode,
//         MI.[Description],
//         MI.[Retail],
//         MI.[Vendor ID] AS vendorId,
//         MI.[Vendor] AS vendorName,
//         MI.[Category ID] AS categoryId,
//         MI.[Category Name] AS categoryName,
//         MI.[Department ID] AS departmentId,
//         MI.[Department],
//         MI.[Price Group ID] AS priceGroupId,
//         MI.[Price Group] AS priceGroup,
//         MI.[Promo Group ID] AS promoGroupId,
//         MI.[Promo Group] AS promoGroup,
//         (
//           SELECT MAX([Last_Inv_Date]) 
//           FROM [CSO].[Inventory Balance] IB 
//           WHERE IB.[UPC] = CI.[UPC] AND IB.[Station_SK] = CI.[Station_SK]
//         ) AS last_inv_date,
//         (
//           SELECT [URL] 
//           FROM [CSO].[UPC Details] UD
//           WHERE UD.[UPC] = CI.[UPC]
//         ) AS image_url
//       FROM [CSO].[Current_Inventory] CI
//       LEFT JOIN [CSO].[Master_Item] MI 
//         ON CI.[UPC] = MI.[UPC] AND CI.[Station_SK] = MI.[Station_SK]
//       WHERE MI.[GTIN] IS NOT NULL 
//         AND MI.[Category ID] IS NOT NULL 
//         AND MI.[Category ID] 
//           NOT IN (0, 121, 130, 131, 133, 134, 152, 153, 155, 157, 158, 175, 176, 
//                   200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 213, 
//                   214, 216, 218, 219, 220, 800, 999, 1000, 5001, 5002, 5003, 10000)
//     `;

//     const result = await pool.request().query(query);
//     return result.recordset;
//   } catch (err) {
//     console.error("SQL error fetching sanitization backup data:", err);
//     throw err;
//   }
// }

async function getSanitizationBackupData() {
  try {
    const pool = await getPool();
    const query = `
      WITH LatestInventory AS (
        SELECT 
          CI.[UPC],
          CI.[Station_SK],
          CI.[On Hand Qty] AS onHandQty,
          CI.[Date_SK],
          ROW_NUMBER() OVER (
            PARTITION BY CI.[UPC], CI.[Station_SK] 
            ORDER BY CI.[Date_SK] DESC
          ) AS rn
        FROM [CSO].[Current_Inventory] CI
      )
      SELECT 
        CI.[UPC],
        CI.[Station_SK],
        CI.[onHandQty],
        MI.[GTIN],
        MI.[SKU] AS upc_barcode,
        MI.[Description],
        MI.[Retail],
        MI.[Vendor ID] AS vendorId,
        MI.[Vendor] AS vendorName,
        MI.[Category ID] AS categoryId,
        MI.[Category Name] AS categoryName,
        MI.[Department ID] AS departmentId,
        MI.[Department],
        MI.[Price Group ID] AS priceGroupId,
        MI.[Price Group] AS priceGroup,
        MI.[Promo Group ID] AS promoGroupId,
        MI.[Promo Group] AS promoGroup,
        (
          SELECT MAX([Last_Inv_Date]) 
          FROM [CSO].[Inventory Balance] IB 
          WHERE IB.[UPC] = CI.[UPC] AND IB.[Station_SK] = CI.[Station_SK]
        ) AS last_inv_date,
        (
          SELECT TOP 1 [URL] 
          FROM [CSO].[UPC Details] UD
          WHERE UD.[UPC] = CI.[UPC]
        ) AS image_url,
        (
          SELECT TOP 1 PH.[Units_Per_Parent]
          FROM [CSO].[UPC_Packaging_Hierarchy_Lookup] PH
          WHERE PH.[UPC] = CI.[UPC]
            AND PH.[Unit_Type] = 'PK'
            AND PH.[Parent_Unit_Type] = 'CRT'
            AND PH.[Units_Per_Parent] IS NOT NULL
            AND MI.[Category ID] in (101,102,104,105)
        ) AS pk_in_crt
      FROM LatestInventory CI
      LEFT JOIN [CSO].[Master_Item] MI 
        ON CI.[UPC] = MI.[UPC] AND CI.[Station_SK] = MI.[Station_SK]
      WHERE CI.rn = 1
        AND MI.[GTIN] IS NOT NULL 
        AND MI.[Category ID] IS NOT NULL 
        AND MI.[Category ID] 
        NOT IN (0, 121, 130, 131, 133, 134, 152, 153, 155, 157, 158, 175, 176, 
                200, 201, 202, 203, 204, 205, 206, 207, 208, 209, 210, 213, 
                214, 216, 218, 219, 220, 800, 999, 1000, 5001, 5002, 5003, 10000)
    `;

    const result = await pool.request().query(query);
    return result.recordset;
  } catch (err) {
    console.error("SQL error fetching sanitization backup data:", err);
    throw err;
  }
}

/**
 * Fetches the aggregated fuel sales and rollup treaty/non-treaty totals
 * for a specific station and target date, accounting for both regular sales and refunds.
 * * @param {string} csoCode - The Station_SK identifier (e.g., '78205')
 * @param {string|Date} targetDate - The date to fetch data for (e.g., '2026-06-15')
 * @returns {Promise<Array>} The aggregated report dataset
 */
async function getFuelSalesRollupReport(csoCode, targetDate) {
  const pool = await getPool();

  // Convert date string/object safely to 'YYYYMMDD' string format for Date_SK mapping
  const formattedDateString = formatDateForDB(targetDate.toString());

  const result = await pool.request()
    .input("csoCode", sql.VarChar, csoCode)
    .input("targetDate", sql.Char(8), formattedDateString)
    .query(`
      WITH status_discount_transactions AS (
          -- Step 1: Identify transaction IDs that contain a Status Discount
          SELECT DISTINCT [Transaction ID]
          FROM [CSO].[Stg_CashRegisterJournal]
          WHERE [Date_SK] = @targetDate
            AND [Station_SK] = @csoCode
            AND [Item Description] = 'STATUS DISCOUNT'
            AND [Transaction ID] IS NOT NULL
      ),

      extracted_fuel_sales AS (
          -- Step 2: Filter and map the large table, adjusting values for Refund events
          SELECT 
              -- Invert the sign if it's a refund event so it subtracts from totals
              CASE 
                  WHEN s.[Event] LIKE '%Refund%' THEN -1 * ABS(s.[Sales Amount])
                  ELSE s.[Sales Amount]
              END AS cte_sales_amount,
              
              CASE 
                  WHEN s.[Event] LIKE '%Refund%' THEN -1 * ABS(s.[Sales Quantity])
                  ELSE s.[Sales Quantity]
              END AS cte_sales_quantity,
              
              CASE 
                  WHEN [Item Description] LIKE '%DYED%' THEN 'Dyed Diesel'
                  WHEN [Item Description] LIKE '%DIESEL%' OR [Item Description] LIKE '%ULSD%' THEN 'Diesel'
                  WHEN [Fuel Type] = 'REG' THEN 'Regular'
                  WHEN [Fuel Type] = 'PNL' THEN 'Premium'
                  WHEN [Fuel Type] = 'MID' THEN 'Midgrade'
                  ELSE COALESCE([Fuel Type], 'Unknown Grade')
              END AS final_grade,
              CASE 
                  WHEN d.[Transaction ID] IS NOT NULL THEN 'Treaty Sale'
                  ELSE 'Non Treaty Sale'
              END AS sale_category
          FROM [CSO].[Stg_CashRegisterJournal] s
          LEFT JOIN status_discount_transactions d ON s.[Transaction ID] = d.[Transaction ID]
          WHERE s.[Date_SK] = @targetDate
            AND s.[Station_SK] = @csoCode
            -- Included both SaleEvent and Refund events
            AND (s.[Event] LIKE 'SaleEvent%' OR s.[Event] LIKE '%Refund%')
            AND s.[Transaction Type] LIKE 'Fuel%'
            -- Ensure we don't pick up flat 0 quantity baseline rows
            AND s.[Sales Quantity] <> 0
      )

      -- Step 3: Perform the final ROLLUP aggregation
      SELECT 
          COALESCE(sale_category, 'GRAND TOTAL') AS sale_category,
          CASE 
              WHEN sale_category IS NULL THEN 'All Categories'
              ELSE COALESCE(final_grade, 'All Grades') 
          END AS fuel_grade,
          CAST(SUM(COALESCE(cte_sales_amount, 0.00)) AS DECIMAL(18,2)) AS total_dollar_amount,
          CAST(SUM(COALESCE(cte_sales_quantity, 0.0000)) AS DECIMAL(18,4)) AS total_volume
      FROM extracted_fuel_sales
      GROUP BY ROLLUP(sale_category, final_grade)
      ORDER BY 
          CASE WHEN sale_category IS NULL THEN 1 ELSE 0 END, 
          sale_category, 
          CASE WHEN final_grade IS NULL THEN 1 ELSE 0 END,
          fuel_grade;
    `);

  return result.recordset;
}
// async function getFuelSalesRollupReport(csoCode, targetDate) {
//   const pool = await getPool();

//   // Convert date string/object safely to 'YYYYMMDD' string format for Date_SK mapping
//   const formattedDateString = formatDateForDB(targetDate.toString());

//   const result = await pool.request()
//     .input("csoCode", sql.VarChar, csoCode)
//     .input("targetDate", sql.Char(8), formattedDateString)
//     .query(`
//       WITH date_range AS (
//           -- TEMPORARY LOCAL FIX: Calculate targetDate + 1 day dynamically inside SQL
//           SELECT 
//             @targetDate AS start_date,
//             CONVERT(VARCHAR(8), DATEADD(day, 1, CONVERT(DATE, @targetDate, 112)), 112) AS end_date
//       ),

//       status_discount_transactions AS (
//           -- Step 1: Identify transaction IDs that contain a Status Discount across BOTH days
//           SELECT DISTINCT [Transaction ID]
//           FROM [CSO].[Stg_CashRegisterJournal]
//           CROSS JOIN date_range
//           WHERE [Date_SK] BETWEEN start_date AND end_date
//             AND [Station_SK] = @csoCode
//             AND [Item Description] = 'STATUS DISCOUNT'
//             AND [Transaction ID] IS NOT NULL
//       ),

//       extracted_fuel_sales AS (
//           -- Step 2: Filter and map across the 2-day target range
//           SELECT 
//               -- Invert the sign if it's a refund event so it subtracts from totals
//               CASE 
//                   WHEN s.[Event] LIKE '%Refund%' THEN -1 * ABS(s.[Sales Amount])
//                   ELSE s.[Sales Amount]
//               END AS cte_sales_amount,
              
//               CASE 
//                   WHEN s.[Event] LIKE '%Refund%' THEN -1 * ABS(s.[Sales Quantity])
//                   ELSE s.[Sales Quantity]
//               END AS cte_sales_quantity,
              
//               CASE 
//                   WHEN [Item Description] LIKE '%DYED%' THEN 'Dyed Diesel'
//                   WHEN [Item Description] LIKE '%DIESEL%' OR [Item Description] LIKE '%ULSD%' THEN 'Diesel'
//                   WHEN [Fuel Type] = 'REG' THEN 'Regular | E15' -- Frontend preference display mapping
//                   WHEN [Fuel Type] = 'PNL' THEN 'Premium'
//                   WHEN [Fuel Type] = 'MID' THEN 'Midgrade'
//                   ELSE COALESCE([Fuel Type], 'Unknown Grade')
//               END AS final_grade,
//               CASE 
//                   WHEN d.[Transaction ID] IS NOT NULL THEN 'Treaty Sale'
//                   ELSE 'Non Treaty Sale'
//               END AS sale_category
//           FROM [CSO].[Stg_CashRegisterJournal] s
//           CROSS JOIN date_range
//           LEFT JOIN status_discount_transactions d ON s.[Transaction ID] = d.[Transaction ID]
//           WHERE s.[Date_SK] BETWEEN start_date AND end_date
//             AND s.[Station_SK] = @csoCode
//             -- Included both SaleEvent and Refund events
//             AND (s.[Event] LIKE 'SaleEvent%' OR s.[Event] LIKE '%Refund%')
//             AND s.[Transaction Type] LIKE 'Fuel%'
//             -- Ensure we don't pick up flat 0 quantity baseline rows
//             AND s.[Sales Quantity] <> 0
//       )

//       -- Step 3: Perform the final ROLLUP aggregation
//       SELECT 
//           COALESCE(sale_category, 'GRAND TOTAL') AS sale_category,
//           CASE 
//               WHEN sale_category IS NULL THEN 'All Categories'
//               ELSE COALESCE(final_grade, 'All Grades') 
//           END AS fuel_grade,
//           CAST(SUM(COALESCE(cte_sales_amount, 0.00)) AS DECIMAL(18,2)) AS total_dollar_amount,
//           CAST(SUM(COALESCE(cte_sales_quantity, 0.0000)) AS DECIMAL(18,4)) AS total_volume
//       FROM extracted_fuel_sales
//       GROUP BY ROLLUP(sale_category, final_grade)
//       ORDER BY 
//           CASE WHEN sale_category IS NULL THEN 1 ELSE 0 END, 
//           sale_category, 
//           CASE WHEN final_grade IS NULL THEN 1 ELSE 0 END,
//           fuel_grade;
//     `);

//   return result.recordset;
// }
// Function specifically for June 25-26 matching legacy cumulative calculation logic
async function getFuelSalesTransactions25June(csoCode, targetDate) {
  const pool = await getPool();
  const formattedDateString = formatDateForDB(targetDate.toString());

  const result = await pool.request()
    .input("csoCode", sql.VarChar, csoCode)
    .input("targetDate", sql.Char(8), formattedDateString)
    .query(`
      WITH date_range AS (
          SELECT 
            @targetDate AS start_date,
            CONVERT(VARCHAR(8), DATEADD(day, 1, CONVERT(DATE, @targetDate, 112)), 112) AS end_date
      ),

      status_discount_transactions AS (
          SELECT DISTINCT [Transaction ID]
          FROM [CSO].[Stg_CashRegisterJournal]
          CROSS JOIN date_range
          WHERE [Date_SK] BETWEEN start_date AND end_date
            AND [Station_SK] = @csoCode
            AND [Item Description] = 'STATUS DISCOUNT'
            AND [Transaction ID] IS NOT NULL
      ),

      extracted_fuel_sales AS (
          SELECT 
              s.[Date_SK],
              s.[DateTime],
              s.[Register ID],
              s.[Transaction ID],
              
              CASE 
                  WHEN s.[Event] LIKE '%Refund%' THEN -1 * ABS(s.[Sales Amount])
                  ELSE s.[Sales Amount]
              END AS sales_amount,
              
              CASE 
                  WHEN s.[Event] LIKE '%Refund%' THEN -1 * ABS(s.[Sales Quantity])
                  ELSE s.[Sales Quantity]
              END AS sales_quantity,
              
              CASE 
                  WHEN s.[Item Description] LIKE '%DYED%' THEN 'Dyed Diesel'
                  WHEN s.[Item Description] LIKE '%DIESEL%' OR s.[Item Description] LIKE '%ULSD%' THEN 'Diesel'
                  WHEN s.[Fuel Type] = 'REG' THEN 'Regular | E15'
                  WHEN s.[Fuel Type] = 'PNL' THEN 'Premium'
                  WHEN s.[Fuel Type] = 'MID' THEN 'Midgrade'
                  ELSE COALESCE(s.[Fuel Type], 'Unknown Grade')
              END AS final_grade,
              CASE 
                  WHEN d.[Transaction ID] IS NOT NULL THEN 'Treaty Sale'
                  ELSE 'Non Treaty Sale'
              END AS sale_category
          FROM [CSO].[Stg_CashRegisterJournal] s
          CROSS JOIN date_range
          LEFT JOIN status_discount_transactions d ON s.[Transaction ID] = d.[Transaction ID]
          WHERE s.[Date_SK] BETWEEN start_date AND end_date
            AND s.[Station_SK] = @csoCode
            AND (s.[Event] LIKE 'SaleEvent%' OR s.[Event] LIKE '%Refund%')
            AND s.[Transaction Type] LIKE 'Fuel%'
            AND s.[Sales Quantity] <> 0
      )

      SELECT 
          [Date_SK],
          [DateTime],
          [Register ID],
          [Transaction ID],
          sale_category,
          final_grade AS fuel_grade,
          CAST(sales_amount AS DECIMAL(18,2)) AS sales_amount,
          CAST(sales_quantity AS DECIMAL(18,4)) AS sales_quantity
      FROM extracted_fuel_sales
      WHERE sale_category = 'Treaty Sale'
      ORDER BY 
          [Date_SK] ASC,
          [DateTime] ASC,
          [Transaction ID] ASC;
    `);

  return result.recordset;
}

async function getFuelSalesRollupReportRange(csoCode, startDate, endDate) {
  const pool = await getPool();
  const formattedStartDate = formatDateForDB(startDate.toString());
  const formattedEndDate = formatDateForDB(endDate.toString());

  const result = await pool
    .request()
    .input("csoCode", sql.VarChar, csoCode)
    .input("startDate", sql.Char(8), formattedStartDate)
    .input("endDate", sql.Char(8), formattedEndDate)
    .query(`
      WITH date_range AS (
          SELECT 
            @startDate AS start_date,
            @endDate AS end_date
      ),

      status_discount_transactions AS (
          -- Track Date_SK and Transaction ID together (no Register ID)
          SELECT DISTINCT 
              [Date_SK],
              [Transaction ID]
          FROM [CSO].[Stg_CashRegisterJournal]
          CROSS JOIN date_range
          WHERE [Date_SK] BETWEEN start_date AND end_date
            AND [Station_SK] = @csoCode
            AND [Item Description] = 'STATUS DISCOUNT'
            AND [Transaction ID] IS NOT NULL
      ),

      extracted_fuel_sales AS (
          SELECT 
              s.[Date_SK],
              s.[DateTime],
              s.[Register ID],
              s.[Transaction ID],
              
              CASE 
                  WHEN s.[Event] LIKE '%Refund%' THEN -1 * ABS(s.[Sales Amount])
                  ELSE s.[Sales Amount]
              END AS sales_amount,
              
              CASE 
                  WHEN s.[Event] LIKE '%Refund%' THEN -1 * ABS(s.[Sales Quantity])
                  ELSE s.[Sales Quantity]
              END AS sales_quantity,
              
              CASE 
                  WHEN s.[Item Description] LIKE '%DYED%' THEN 'Dyed Diesel'
                  WHEN s.[Item Description] LIKE '%DIESEL%' OR s.[Item Description] LIKE '%ULSD%' THEN 'Diesel'
                  WHEN s.[Fuel Type] = 'REG' THEN 'Regular'
                  WHEN s.[Fuel Type] = 'PNL' THEN 'Premium'
                  WHEN s.[Fuel Type] = 'MID' THEN 'Midgrade'
                  ELSE COALESCE(s.[Fuel Type], 'Unknown Grade')
              END AS final_grade,
              CASE 
                  WHEN d.[Transaction ID] IS NOT NULL THEN 'Treaty Sale'
                  ELSE 'Non Treaty Sale'
              END AS sale_category
          FROM [CSO].[Stg_CashRegisterJournal] s
          CROSS JOIN date_range
          -- JOIN on Date_SK AND Transaction ID ONLY
          LEFT JOIN status_discount_transactions d 
                 ON s.[Transaction ID] = d.[Transaction ID] 
                AND s.[Date_SK] = d.[Date_SK]
          WHERE s.[Date_SK] BETWEEN start_date AND end_date
            AND s.[Station_SK] = @csoCode
            AND (s.[Event] LIKE 'SaleEvent%' OR s.[Event] LIKE '%Refund%')
            AND s.[Transaction Type] LIKE 'Fuel%'
            AND s.[Sales Quantity] <> 0
      )

      SELECT 
          [Date_SK],
          [DateTime],
          [Register ID],
          [Transaction ID],
          sale_category,
          final_grade AS fuel_grade,
          CAST(sales_amount AS DECIMAL(18,2)) AS sales_amount,
          CAST(sales_quantity AS DECIMAL(18,4)) AS sales_quantity
      FROM extracted_fuel_sales
      WHERE sale_category = 'Treaty Sale'
      ORDER BY 
          [Date_SK] ASC,
          [DateTime] ASC,
          [Transaction ID] ASC;
    `);

  return result.recordset;
}

function formatDateForDB(dateString) {
  // input: "2025-11-14"
  // output: "20251114"
  return dateString.replace(/-/g, "");
}

// Helper to convert YYYYMMDD integer to JS Date
function parseBusinessDate(d) {
  const str = d.toString();
  if (str.length !== 8) return new Date(NaN); // invalid
  const year = Number(str.slice(0, 4));
  const month = Number(str.slice(4, 6)) - 1; // JS months 0-11
  const day = Number(str.slice(6, 8));
  return new Date(year, month, day);
}

function transformTimePeriodData(data) {
  const normalizeHour = (hourStr) => {
    if (!hourStr) return hourStr;

    if (hourStr.toLowerCase().includes("before")) return "05:00";

    const match = hourStr.match(/^(\d{1,2}:\d{2})/);
    return match ? match[1] : hourStr;
  };

  const transformed = data.map((row) => ({
    ...row,
    hours: normalizeHour(row.hours)
  }));

  // Sort by date then by hour
  transformed.sort((a, b) => {
    if (a.Date_SK !== b.Date_SK) {
      return a.Date_SK.localeCompare(b.Date_SK);
    }
    return a.hours.localeCompare(b.hours);
  });

  return transformed;
}

async function getLatestCsoVendorsList() {
  try {
    const pool = await getPool();
    const query = `
      SELECT [VendorCode]
            ,[VendorName]
            ,[Fuel]
            ,[Expenses]
            ,[Merchandise]
            ,[Lottery]
            ,[Items QTY]
            ,[EDI Compatible]
            ,[Wholesaler]
      FROM [CSO].[Vendor_List]
    `;
    const result = await pool.request().query(query);
    return result.recordset;
  } catch (err) {
    console.error("SQL error fetching backup data:", err);
    throw err;
  }
}

/**
 * Query timesheet labor costs and hours broken down by date and status.
 */
async function getEmployeeTimesheetVsSalesChart(pool, csoCode, startDate, endDate) {
  // Determine End Date (default to today if not provided)
  const targetEndDate = endDate ? new Date(endDate) : new Date();

  // Calculate Start Date as the 1st day of the month, 5 months prior
  const targetStartDate = new Date(targetEndDate);
  targetStartDate.setMonth(targetStartDate.getMonth() - 10);
  targetStartDate.setDate(1); // Force to the 1st of the month

  const formattedStartDate = targetStartDate.toISOString().split("T")[0];
  const formattedEndDate = targetEndDate.toISOString().split("T")[0];

  const transactionsResult = await pool.request()
    .input("StationSK", sql.Int, csoCode)
    .input("StartDate", sql.Date, formattedStartDate)
    .input("EndDate", sql.Date, formattedEndDate)
    // .query(`
    //   WITH CategorizedTimesheets AS (
    //     SELECT 
    //         CAST(t.[startDate] AS DATE) AS LaborDate,
    //         t.[Station_SK],
    //         t.[status],
    //         t.[hours],
    //         t.[earningDescription],
            
    //         -- Cost is calculated for all valid earning types (including Holiday Pay 1.0 / ST Holiday Pay 1.0)
    //         CASE t.[earningDescription]
    //             WHEN 'Holiday Pay 1.0'       THEN ISNULL(TRY_CAST(e.[employeeRate_Holiday_Pay_1_0] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'ST Holiday Pay 1.0'    THEN ISNULL(TRY_CAST(e.[employeeRate_ST_Holiday_Pay_1_0] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'Holiday Pay @1.5'      THEN ISNULL(TRY_CAST(e.[employeeRate_Holiday_Pay_1_5] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'ST Holiday Pay @ 1.5'  THEN ISNULL(TRY_CAST(e.[employeeRate_ST_Holiday_Pay_1_5] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'Overtime'             THEN ISNULL(TRY_CAST(e.[employeeRate_Overtime] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'ST Overtime'          THEN ISNULL(TRY_CAST(e.[employeeRate_Overtime] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'Regular Pay'          THEN ISNULL(TRY_CAST(e.[employeeRate_Regular_Pay] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'ST Regular Pay'       THEN ISNULL(TRY_CAST(e.[employeeRate_ST_Regular_Pay] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'Regular Salary'       THEN (ISNULL(TRY_CAST(e.[employeeRate_Regular_Salary] AS DECIMAL(18,4)), 0) / NULLIF(TRY_CAST(e.[hoursPerPay] AS DECIMAL(18,4)), 0)) * t.[hours]
    //             WHEN 'ST Reg Salary'        THEN (ISNULL(TRY_CAST(e.[employeeRate_ST_Reg_Salary] AS DECIMAL(18,4)), 0) / NULLIF(TRY_CAST(e.[hoursPerPay] AS DECIMAL(18,4)), 0)) * t.[hours]
    //             WHEN 'Sick - Unpaid Hrs'    THEN ISNULL(TRY_CAST(e.[employeeRate_Sick_Unpaid_Hrs] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'Sick Hrs - Paid'      THEN ISNULL(TRY_CAST(e.[employeeRate_Sick_Hrs_Paid] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'Gen7Callin Hrs'       THEN (ISNULL(TRY_CAST(e.[employeeRate_Regular_Pay] AS DECIMAL(18,4)), 0) + ISNULL(TRY_CAST(e.[employeeRate_Gen7Callin_Hrs] AS DECIMAL(18,4)), 0)) * t.[hours]
    //             WHEN 'ST Gen7Callin Hrs'    THEN (ISNULL(TRY_CAST(e.[employeeRate_ST_Regular_Pay] AS DECIMAL(18,4)), 0) + ISNULL(TRY_CAST(e.[employeeRate_ST_Gen7Callin_Hrs] AS DECIMAL(18,4)), 0)) * t.[hours]
    //             WHEN 'Training'             THEN COALESCE(TRY_CAST(e.[employeeRate_ST_Regular_Pay] AS DECIMAL(18,4)), TRY_CAST(e.[employeeRate_Regular_Pay] AS DECIMAL(18,4)), 0) * t.[hours]
    //             WHEN 'Bereavement Hrs - Paid' THEN ISNULL(TRY_CAST(e.[employeeRate_Bereavement_Hrs_Paid] AS DECIMAL(18,4)), 0) * t.[hours]
    //             ELSE 0
    //         END AS ShiftCost,

    //         -- Valid Earning Flag: 1 if earningDescription is tracked, else 0
    //         CASE WHEN t.[earningDescription] IN (
    //             'Holiday Pay 1.0', 'ST Holiday Pay 1.0', 'Holiday Pay @1.5', 'ST Holiday Pay @ 1.5',
    //             'Overtime', 'ST Overtime', 'Regular Pay', 'ST Regular Pay',
    //             'Regular Salary', 'ST Reg Salary', 'Sick - Unpaid Hrs', 'Sick Hrs - Paid',
    //             'Gen7Callin Hrs', 'ST Gen7Callin Hrs', 'Training', 'Bereavement Hrs - Paid'
    //         ) THEN 1 ELSE 0 END AS IsValidEarningType,

    //         -- Hours are set to 0 ONLY for Holiday Pay 1.0 and ST Holiday Pay 1.0
    //         CASE 
    //             WHEN t.[earningDescription] IN ('Holiday Pay 1.0', 'ST Holiday Pay 1.0') THEN 0
    //             ELSE ISNULL(t.[hours], 0)
    //         END AS EffectiveHours

    //     FROM [Payworks].[Timesheets] t
    //     INNER JOIN [Payworks].[Employees] e
    //         ON CAST(t.[employeeId] AS NVARCHAR(100)) = e.[employeeId]
    //     WHERE t.[startDate] >= CAST(@StartDate AS DATETIME)
    //       AND t.[startDate] <= DATEADD(SECOND, -1, DATEADD(DAY, 1, CAST(@EndDate AS DATETIME)))
    //       AND t.[Station_SK] = @StationSK
    //       AND t.[Station_SK] IS NOT NULL
    //       AND (t.[position] NOT LIKE '%Manager%' OR t.[position] IS NULL)
    //       AND t.[DeletedAt] IS NULL
    //       AND t.[status] <> 'Deleted'
    // ),
    // AggregatedTimesheets AS (
    //     SELECT 
    //         LaborDate,
    //         Station_SK,
    //         SUM(CASE WHEN IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS TotalHoursWorked,
    //         SUM(ShiftCost) AS ActualLaborCost,
    //         SUM(CASE WHEN status IN ('Approved', 'Stat Pay') AND IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS ApprovedHoursWorked,
    //         SUM(CASE WHEN status IN ('Approved', 'Stat Pay') THEN ShiftCost ELSE 0 END) AS ApprovedLaborCost,
    //         SUM(CASE WHEN status = 'Pending' AND IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS PendingHoursWorked,
    //         SUM(CASE WHEN status = 'Pending' THEN ShiftCost ELSE 0 END) AS PendingLaborCost
    //     FROM CategorizedTimesheets
    //     GROUP BY LaborDate, Station_SK
    // ),
    // CategorizedSchedules AS (
    //     SELECT 
    //         CAST(s.[startDateTime] AS DATE) AS ScheduleDate,
    //         s.[Station_SK],
    //         DATEDIFF(MINUTE, s.[startDateTime], s.[endDateTime]) / 60.0 AS ScheduledHours,
    //         (DATEDIFF(MINUTE, s.[startDateTime], s.[endDateTime]) / 60.0) * 
    //             COALESCE(
    //                 TRY_CAST(e.[employeeRate_ST_Regular_Pay] AS DECIMAL(18,4)), 
    //                 TRY_CAST(e.[employeeRate_Regular_Pay] AS DECIMAL(18,4)), 
    //                 0
    //             ) AS ScheduledCost
    //     FROM [Payworks].[ScheduleShifts] s
    //     INNER JOIN [Payworks].[Employees] e
    //         ON CAST(s.[employeeId] AS NVARCHAR(100)) = e.[employeeId]
    //     WHERE s.[startDateTime] >= CAST(@StartDate AS DATETIME)
    //       AND s.[startDateTime] <= DATEADD(SECOND, -1, DATEADD(DAY, 1, CAST(@EndDate AS DATETIME)))
    //       AND s.[Station_SK] = @StationSK
    //       AND s.[Station_SK] IS NOT NULL
    //       AND (s.[positionName] NOT LIKE '%Manager%' OR s.[positionName] IS NULL)
    //       AND (s.[isDeleted] IS NULL OR s.[isDeleted] = 0)
    // ),
    // AggregatedSchedules AS (
    //     SELECT 
    //         ScheduleDate,
    //         Station_SK,
    //         SUM(ScheduledHours) AS ScheduledHours,
    //         SUM(ScheduledCost) AS ScheduledCost
    //     FROM CategorizedSchedules
    //     GROUP BY ScheduleDate, Station_SK
    // ),
    // AggregatedStoreSales AS (
    //     SELECT 
    //         CAST([Date_SK] AS DATE) AS SalesDate,
    //         [Station_SK],
    //         SUM(ISNULL([Total_Sales], 0)) AS StoreSalesAmount
    //     FROM [CSO].[TotalSales]
    //     WHERE [Station_SK] = @StationSK
    //       AND [Date_SK] >= @StartDate
    //       AND [Date_SK] <= @EndDate
    //     GROUP BY CAST([Date_SK] AS DATE), [Station_SK]
    // ),
    // AggregatedFuelSales AS (
    //     SELECT 
    //         CAST(
    //           CASE 
    //             WHEN LEN(CAST([Date_SK] AS VARCHAR(8))) = 8 AND CHARINDEX('-', CAST([Date_SK] AS VARCHAR(8))) = 0
    //             THEN STUFF(STUFF(CAST([Date_SK] AS VARCHAR(8)), 5, 0, '-'), 8, 0, '-')
    //             ELSE CAST([Date_SK] AS VARCHAR(10))
    //           END AS DATE
    //         ) AS FuelDate,
    //         [Station_SK],
    //         SUM(ISNULL([Sales_Amount], 0)) AS FuelSalesAmount
    //     FROM [CSO].[FuelSummary]
    //     WHERE [Station_SK] = @StationSK
    //       AND [Date_SK] >= REPLACE(CAST(@StartDate AS VARCHAR(10)), '-', '')
    //       AND [Date_SK] <= REPLACE(CAST(@EndDate AS VARCHAR(10)), '-', '')
    //     GROUP BY 
    //       CAST(
    //         CASE 
    //           WHEN LEN(CAST([Date_SK] AS VARCHAR(8))) = 8 AND CHARINDEX('-', CAST([Date_SK] AS VARCHAR(8))) = 0
    //           THEN STUFF(STUFF(CAST([Date_SK] AS VARCHAR(8)), 5, 0, '-'), 8, 0, '-')
    //           ELSE CAST([Date_SK] AS VARCHAR(10))
    //         END AS DATE
    //       ), [Station_SK]
    // )
    // SELECT 
    //     COALESCE(ts.LaborDate, sch.ScheduleDate) AS LaborDate,
    //     COALESCE(ts.Station_SK, sch.Station_SK) AS Station_SK,
    //     ISNULL(sch.ScheduledHours, 0) AS ScheduledHours,
    //     ISNULL(sch.ScheduledCost, 0) AS ScheduledCost,
    //     ISNULL(ts.TotalHoursWorked, 0) AS TotalHoursWorked,
    //     ISNULL(ts.ActualLaborCost, 0) AS ActualLaborCost,
    //     ISNULL(ts.ApprovedHoursWorked, 0) AS ApprovedHoursWorked,
    //     ISNULL(ts.ApprovedLaborCost, 0) AS ApprovedLaborCost,
    //     ISNULL(ts.PendingHoursWorked, 0) AS PendingHoursWorked,
    //     ISNULL(ts.PendingLaborCost, 0) AS PendingLaborCost,
    //     ISNULL(tr.[Number of Transaction ID], 0) AS transactions,
    //     ISNULL(ss.StoreSalesAmount, 0) AS storeSales,
    //     ISNULL(fs.FuelSalesAmount, 0) AS fuelSales,
    //     (ISNULL(ss.StoreSalesAmount, 0) + ISNULL(fs.FuelSalesAmount, 0)) AS totalSales
    // FROM AggregatedTimesheets ts
    // FULL OUTER JOIN AggregatedSchedules sch
    //     ON ts.Station_SK = sch.Station_SK
    //   AND ts.LaborDate = sch.ScheduleDate
    // LEFT JOIN [CSO].[Daily Transaction Traffic View] tr
    //     ON COALESCE(ts.Station_SK, sch.Station_SK) = tr.Station_SK 
    //   AND COALESCE(ts.LaborDate, sch.ScheduleDate) = CAST(tr.[Date] AS DATE)
    // LEFT JOIN AggregatedStoreSales ss
    //     ON COALESCE(ts.Station_SK, sch.Station_SK) = ss.Station_SK
    //   AND COALESCE(ts.LaborDate, sch.ScheduleDate) = ss.SalesDate
    // LEFT JOIN AggregatedFuelSales fs
    //     ON COALESCE(ts.Station_SK, sch.Station_SK) = fs.Station_SK
    //   AND COALESCE(ts.LaborDate, sch.ScheduleDate) = fs.FuelDate
    // ORDER BY 
    //     LaborDate ASC;
    // `);
    .query(`
      WITH CategorizedTimesheets AS (
          SELECT 
              CAST(t.[startDate] AS DATE) AS LaborDate,
              t.[Station_SK],
              t.[status],
              t.[hours],
              t.[earningDescription],
              t.[position],
              
              CASE WHEN t.[position] LIKE '%Manager%' THEN 1 ELSE 0 END AS IsManager,

              CASE t.[earningDescription]
                  WHEN 'Holiday Pay 1.0'       THEN ISNULL(TRY_CAST(e.[employeeRate_Holiday_Pay_1_0] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'ST Holiday Pay 1.0'    THEN ISNULL(TRY_CAST(e.[employeeRate_ST_Holiday_Pay_1_0] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'Holiday Pay @1.5'      THEN ISNULL(TRY_CAST(e.[employeeRate_Holiday_Pay_1_5] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'ST Holiday Pay @ 1.5'  THEN ISNULL(TRY_CAST(e.[employeeRate_ST_Holiday_Pay_1_5] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'Overtime'              THEN ISNULL(TRY_CAST(e.[employeeRate_Overtime] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'ST Overtime'           THEN ISNULL(TRY_CAST(e.[employeeRate_Overtime] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'Regular Pay'           THEN ISNULL(TRY_CAST(e.[employeeRate_Regular_Pay] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'ST Regular Pay'        THEN ISNULL(TRY_CAST(e.[employeeRate_ST_Regular_Pay] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'Regular Salary'        THEN (ISNULL(TRY_CAST(e.[employeeRate_Regular_Salary] AS DECIMAL(18,4)), 0) / NULLIF(TRY_CAST(e.[hoursPerPay] AS DECIMAL(18,4)), 0)) * t.[hours]
                  WHEN 'ST Reg Salary'         THEN (ISNULL(TRY_CAST(e.[employeeRate_ST_Reg_Salary] AS DECIMAL(18,4)), 0) / NULLIF(TRY_CAST(e.[hoursPerPay] AS DECIMAL(18,4)), 0)) * t.[hours]
                  WHEN 'Sick - Unpaid Hrs'     THEN ISNULL(TRY_CAST(e.[employeeRate_Sick_Unpaid_Hrs] AS DECIMAL(18,4)), 0) * t.[hours]

                  WHEN 'Sick Hrs - Paid' THEN
                      CASE
                          WHEN ISNULL(TRY_CAST(e.[employeeRate_Sick_Hrs_Paid] AS DECIMAL(18,4)), 0) > 100 THEN
                              (
                                  ISNULL(TRY_CAST(e.[employeeRate_Sick_Hrs_Paid] AS DECIMAL(18,4)), 0)
                                  / NULLIF(TRY_CAST(e.[hoursPerPay] AS DECIMAL(18,4)), 0)
                              ) * t.[hours]
                          ELSE
                              ISNULL(TRY_CAST(e.[employeeRate_Sick_Hrs_Paid] AS DECIMAL(18,4)), 0) * t.[hours]
                      END

                  WHEN 'Gen7Callin Hrs'        THEN (ISNULL(TRY_CAST(e.[employeeRate_Regular_Pay] AS DECIMAL(18,4)), 0) + ISNULL(TRY_CAST(e.[employeeRate_Gen7Callin_Hrs] AS DECIMAL(18,4)), 0)) * t.[hours]
                  WHEN 'ST Gen7Callin Hrs'     THEN (ISNULL(TRY_CAST(e.[employeeRate_ST_Regular_Pay] AS DECIMAL(18,4)), 0) + ISNULL(TRY_CAST(e.[employeeRate_ST_Gen7Callin_Hrs] AS DECIMAL(18,4)), 0)) * t.[hours]
                  WHEN 'Training'              THEN COALESCE(TRY_CAST(e.[employeeRate_ST_Regular_Pay] AS DECIMAL(18,4)), TRY_CAST(e.[employeeRate_Regular_Pay] AS DECIMAL(18,4)), 0) * t.[hours]
                  WHEN 'Bereavement Hrs - Paid' THEN ISNULL(TRY_CAST(e.[employeeRate_Bereavement_Hrs_Paid] AS DECIMAL(18,4)), 0) * t.[hours]
                  ELSE 0
              END AS ShiftCost,

              CASE WHEN t.[earningDescription] IN (
                  'Holiday Pay 1.0', 'ST Holiday Pay 1.0', 'Holiday Pay @1.5', 'ST Holiday Pay @ 1.5',
                  'Overtime', 'ST Overtime', 'Regular Pay', 'ST Regular Pay',
                  'Regular Salary', 'ST Reg Salary', 'Sick - Unpaid Hrs', 'Sick Hrs - Paid',
                  'Gen7Callin Hrs', 'ST Gen7Callin Hrs', 'Training', 'Bereavement Hrs - Paid'
              ) THEN 1 ELSE 0 END AS IsValidEarningType,

              CASE 
                  WHEN t.[earningDescription] IN ('Holiday Pay 1.0', 'ST Holiday Pay 1.0') THEN 0
                  ELSE ISNULL(t.[hours], 0)
              END AS EffectiveHours

          FROM [Payworks].[Timesheets] t
          INNER JOIN [Payworks].[Employees] e
              ON CAST(t.[employeeId] AS NVARCHAR(100)) = e.[employeeId]
          WHERE t.[startDate] >= CAST(@StartDate AS DATETIME)
            AND t.[startDate] <= DATEADD(SECOND, -1, DATEADD(DAY, 1, CAST(@EndDate AS DATETIME)))
            AND t.[Station_SK] = @StationSK
            AND t.[Station_SK] IS NOT NULL
            AND t.[DeletedAt] IS NULL
            AND t.[status] <> 'Deleted'
      ),
      AggregatedTimesheets AS (
          SELECT 
              LaborDate,
              Station_SK,
              SUM(CASE WHEN IsManager = 0 AND IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS TotalHoursWorked,
              SUM(CASE WHEN IsManager = 0 THEN ShiftCost ELSE 0 END) AS ActualLaborCost,
              SUM(CASE WHEN IsManager = 0 AND status IN ('Approved', 'Stat Pay') AND IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS ApprovedHoursWorked,
              SUM(CASE WHEN IsManager = 0 AND status IN ('Approved', 'Stat Pay') THEN ShiftCost ELSE 0 END) AS ApprovedLaborCost,
              SUM(CASE WHEN IsManager = 0 AND status = 'Pending' AND IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS PendingHoursWorked,
              SUM(CASE WHEN IsManager = 0 AND status = 'Pending' THEN ShiftCost ELSE 0 END) AS PendingLaborCost,
              SUM(CASE WHEN IsManager = 1 AND IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS ManagerTotalHoursWorked,
              SUM(CASE WHEN IsManager = 1 THEN ShiftCost ELSE 0 END) AS ManagerActualLaborCost,
              SUM(CASE WHEN IsManager = 1 AND status IN ('Approved', 'Stat Pay') AND IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS ManagerApprovedHoursWorked,
              SUM(CASE WHEN IsManager = 1 AND status IN ('Approved', 'Stat Pay') THEN ShiftCost ELSE 0 END) AS ManagerApprovedLaborCost,
              SUM(CASE WHEN IsManager = 1 AND status = 'Pending' AND IsValidEarningType = 1 THEN EffectiveHours ELSE 0 END) AS ManagerPendingHoursWorked,
              SUM(CASE WHEN IsManager = 1 AND status = 'Pending' THEN ShiftCost ELSE 0 END) AS ManagerPendingLaborCost
          FROM CategorizedTimesheets
          GROUP BY LaborDate, Station_SK
      ),
      CategorizedSchedules AS (
          SELECT 
              CAST(s.[startDateTime] AS DATE) AS ScheduleDate,
              s.[Station_SK],
              CASE WHEN s.[positionName] LIKE '%Manager%' THEN 1 ELSE 0 END AS IsManager,
              DATEDIFF(MINUTE, s.[startDateTime], s.[endDateTime]) / 60.0 AS ScheduledHours,
              (DATEDIFF(MINUTE, s.[startDateTime], s.[endDateTime]) / 60.0) *
                  COALESCE(
                      TRY_CAST(e.[employeeRate_ST_Regular_Pay] AS DECIMAL(18,4)),
                      TRY_CAST(e.[employeeRate_Regular_Pay] AS DECIMAL(18,4)),
                      TRY_CAST(e.[employeeRate_ST_Reg_Salary] AS DECIMAL(18,4)) / NULLIF(TRY_CAST(e.[hoursPerPay] AS DECIMAL(18,4)), 0),
                      TRY_CAST(e.[employeeRate_Regular_Salary] AS DECIMAL(18,4)) / NULLIF(TRY_CAST(e.[hoursPerPay] AS DECIMAL(18,4)), 0),
                      0
                  ) AS ScheduledCost
          FROM [Payworks].[ScheduleShifts] s
          INNER JOIN [Payworks].[Employees] e
              ON CAST(s.[employeeId] AS NVARCHAR(100)) = e.[employeeId]
          WHERE s.[startDateTime] >= CAST(@StartDate AS DATETIME)
            AND s.[startDateTime] <= DATEADD(SECOND, -1, DATEADD(DAY, 1, CAST(@EndDate AS DATETIME)))
            AND s.[Station_SK] = @StationSK
            AND s.[Station_SK] IS NOT NULL
            AND (s.[isDeleted] IS NULL OR s.[isDeleted] = 0)
      ),
      AggregatedSchedules AS (
          SELECT 
              ScheduleDate,
              Station_SK,
              SUM(CASE WHEN IsManager = 0 THEN ScheduledHours ELSE 0 END) AS ScheduledHours,
              SUM(CASE WHEN IsManager = 0 THEN ScheduledCost ELSE 0 END) AS ScheduledCost,
              SUM(CASE WHEN IsManager = 1 THEN ScheduledHours ELSE 0 END) AS ManagerScheduledHours,
              SUM(CASE WHEN IsManager = 1 THEN ScheduledCost ELSE 0 END) AS ManagerScheduledCost
          FROM CategorizedSchedules
          GROUP BY ScheduleDate, Station_SK
      ),
      AggregatedStoreSales AS (
          SELECT 
              CAST([Date_SK] AS DATE) AS SalesDate,
              [Station_SK],
              SUM(ISNULL([Total_Sales], 0)) AS StoreSalesAmount
          FROM [CSO].[TotalSales]
          WHERE [Station_SK] = @StationSK
            AND [Date_SK] >= @StartDate
            AND [Date_SK] <= @EndDate
          GROUP BY CAST([Date_SK] AS DATE), [Station_SK]
      ),
      AggregatedFuelSales AS (
          SELECT 
              CAST(
                CASE 
                  WHEN LEN(CAST([Date_SK] AS VARCHAR(8))) = 8 AND CHARINDEX('-', CAST([Date_SK] AS VARCHAR(8))) = 0
                  THEN STUFF(STUFF(CAST([Date_SK] AS VARCHAR(8)), 5, 0, '-'), 8, 0, '-')
                  ELSE CAST([Date_SK] AS VARCHAR(10))
                END AS DATE
              ) AS FuelDate,
              [Station_SK],
              SUM(ISNULL([Sales_Amount], 0)) AS FuelSalesAmount
          FROM [CSO].[FuelSummary]
          WHERE [Station_SK] = @StationSK
            AND [Date_SK] >= REPLACE(CAST(@StartDate AS VARCHAR(10)), '-', '')
            AND [Date_SK] <= REPLACE(CAST(@EndDate AS VARCHAR(10)), '-', '')
          GROUP BY 
            CAST(
              CASE 
                WHEN LEN(CAST([Date_SK] AS VARCHAR(8))) = 8 AND CHARINDEX('-', CAST([Date_SK] AS VARCHAR(8))) = 0
                THEN STUFF(STUFF(CAST([Date_SK] AS VARCHAR(8)), 5, 0, '-'), 8, 0, '-')
                ELSE CAST([Date_SK] AS VARCHAR(10))
              END AS DATE
            ), [Station_SK]
      )
      SELECT 
          COALESCE(ts.LaborDate, sch.ScheduleDate) AS LaborDate,
          COALESCE(ts.Station_SK, sch.Station_SK) AS Station_SK,
          ISNULL(sch.ScheduledHours, 0) AS ScheduledHours,
          ISNULL(sch.ScheduledCost, 0) AS ScheduledCost,
          ISNULL(sch.ManagerScheduledHours, 0) AS ManagerScheduledHours,
          ISNULL(sch.ManagerScheduledCost, 0) AS ManagerScheduledCost,
          ISNULL(ts.TotalHoursWorked, 0) AS TotalHoursWorked,
          ISNULL(ts.ActualLaborCost, 0) AS ActualLaborCost,
          ISNULL(ts.ManagerTotalHoursWorked, 0) AS ManagerTotalHoursWorked,
          ISNULL(ts.ManagerActualLaborCost, 0) AS ManagerActualLaborCost,
          ISNULL(ts.ApprovedHoursWorked, 0) AS ApprovedHoursWorked,
          ISNULL(ts.ApprovedLaborCost, 0) AS ApprovedLaborCost,
          ISNULL(ts.ManagerApprovedHoursWorked, 0) AS ManagerApprovedHoursWorked,
          ISNULL(ts.ManagerApprovedLaborCost, 0) AS ManagerApprovedLaborCost,
          ISNULL(ts.PendingHoursWorked, 0) AS PendingHoursWorked,
          ISNULL(ts.PendingLaborCost, 0) AS PendingLaborCost,
          ISNULL(ts.ManagerPendingHoursWorked, 0) AS ManagerPendingHoursWorked,
          ISNULL(ts.ManagerPendingLaborCost, 0) AS ManagerPendingLaborCost,
          ISNULL(tr.[Number of Transaction ID], 0) AS transactions,
          ISNULL(ss.StoreSalesAmount, 0) AS storeSales,
          ISNULL(fs.FuelSalesAmount, 0) AS fuelSales,
          (ISNULL(ss.StoreSalesAmount, 0) + ISNULL(fs.FuelSalesAmount, 0)) AS totalSales
      FROM AggregatedTimesheets ts
      FULL OUTER JOIN AggregatedSchedules sch
          ON ts.Station_SK = sch.Station_SK
        AND ts.LaborDate = sch.ScheduleDate
      LEFT JOIN [CSO].[Daily Transaction Traffic View] tr
          ON COALESCE(ts.Station_SK, sch.Station_SK) = tr.Station_SK 
        AND COALESCE(ts.LaborDate, sch.ScheduleDate) = CAST(tr.[Date] AS DATE)
      LEFT JOIN AggregatedStoreSales ss
          ON COALESCE(ts.Station_SK, sch.Station_SK) = ss.Station_SK
        AND COALESCE(ts.LaborDate, sch.ScheduleDate) = ss.SalesDate
      LEFT JOIN AggregatedFuelSales fs
          ON COALESCE(ts.Station_SK, sch.Station_SK) = fs.Station_SK
        AND COALESCE(ts.LaborDate, sch.ScheduleDate) = fs.FuelDate
      ORDER BY 
          LaborDate ASC;
      `)
  return {
    timesheets: transactionsResult.recordset ?? [],
  };
}

async function getAllSQLData(csoCode, dates) {
  const pool = await getPool();

  const {
    salesStart, salesEnd,
    fuelStart, fuelEnd,
    transStart, transEnd,
    shiftStart, shiftEnd,
    timesheetStart, timesheetEnd // <--- New Parameters
  } = dates;

  const queryNames = [
    "sales", "fuel", "transactions", "timePeriod",
    "tender", "shiftTimings", "bistroWoWSales", "top10Bistro",
    "timesheets" // <--- Added
  ];

  async function runQuery(name, fn) {
    try {
      return { status: "fulfilled", value: await retry(fn) };
    } catch (err) {
      console.error(`❌ SQL query "${name}" failed after retries:`, err?.message || err);
      return { status: "rejected" };
    }
  }

  const salesResult = await runQuery("sales", () => getCategorizedSalesData(pool, csoCode, salesStart, salesEnd));
  const fuelResult = await runQuery("fuel", () => getGradeVolumeFuelData(pool, csoCode, fuelStart, fuelEnd));
  const transResult = await runQuery("transactions", () => getAllTransactionsData(pool, csoCode, transStart, transEnd));
  const periodResult = await runQuery("timePeriod", () => getAllPeriodData(pool, csoCode, transStart, transEnd));
  const tenderResult = await runQuery("tender", () => getAllTendorData(pool, csoCode, transStart, transEnd));
  const shiftResult = await runQuery("shiftTimings", () => getShiftTransactionTimings(pool, csoCode, shiftStart, shiftEnd));
  const bistroResult = await runQuery("bistroWoWSales", () => getWeeklyBistroSales(pool, csoCode));
  const top10Result = await runQuery("top10Bistro", () => getTop10Bistro(pool, csoCode));
  const timesheetsResult = await runQuery("timesheets", () => getEmployeeTimesheetVsSalesChart(pool, csoCode, timesheetStart, timesheetEnd));

  const allResults = [
    salesResult, fuelResult, transResult, periodResult, 
    tenderResult, shiftResult, bistroResult, top10Result, timesheetsResult
  ];
  
  const failedQueries = queryNames.filter((_, i) => allResults[i].status === "rejected");

  return {
    sales: salesResult.status === "fulfilled" ? salesResult.value : [],
    fuel: fuelResult.status === "fulfilled" ? fuelResult.value : [],
    transactions: transResult.status === "fulfilled" ? transResult.value.transactions : [],
    timePeriodTransactions: periodResult.status === "fulfilled" ? periodResult.value.timePeriodTransactions : [],
    tenderTransactions: tenderResult.status === "fulfilled" ? tenderResult.value.tenderTransactions : [],
    shiftTransactionTimings: shiftResult.status === "fulfilled" ? shiftResult.value : [],
    bistroWoWSales: bistroResult.status === "fulfilled" ? bistroResult.value : [],
    top10Bistro: top10Result.status === "fulfilled" ? top10Result.value : [],
    employeeTimesheets: timesheetsResult.status === "fulfilled" ? timesheetsResult.value.timesheets : [], // <--- Included
    _failedQueries: failedQueries,
  };
}

async function lookupAcademyEmployee(employeeNumber) {
  const pool = await getPool()
  const result = await pool
    .request()
    .input('employeeNumber', sql.VarChar, String(employeeNumber))
    .query('SELECT firstName, lastName FROM Payworks.Employees WHERE employeeNumber = @employeeNumber')
  if (result.recordset.length === 0) return null
  const { firstName, lastName } = result.recordset[0]
  return { employeeNumber: String(employeeNumber), name: `${firstName} ${lastName}`.trim() }
}

module.exports = {
  sqlConfig,
  getUPC_barcode,
  getCurrentInventory,
  getInventoryCategories,
  getAllSQLData,
  getBulkOnHandQtyCSO,
  getCategoriesFromSQL,
  getCategoryNumbersFromSQL,
  getInactiveMasterItems,
  getInventoryOnHandForUPCAndStation,
  getWeeklyBistroSales,
  getTop10Bistro,
  getInventoryOnHandForActiveUPCsAndStation,
  getPool,
  getArCustomersFromSQL,
  getRefundTransactions,
  getShiftTransactionTimings,
  getBulkUnitPriceCSO,
  getBulkCSOData,
  getShiftEmployees,
  lookupAcademyEmployee,
  getFullItemBackupData,
  getSanitizationBackupData,
  getFuelPricingDate,
  getOnHandBulkCSOData,
  getFuelSupplierDiscounts,
  getFuelCarrierHaulage,
  getFuelCarrierFCS,
  getFuelStationDiscounts,
  getFuelSalesRollupReport,
  getLatestCsoVendorsList,
  getCoreMarkPriceBookByUPCs,
  getScanItemMetrics,
  getScanItemMetricsBatch,
  getFuelSalesRollupReportRange,
  getFuelSalesTransactions25June
};
