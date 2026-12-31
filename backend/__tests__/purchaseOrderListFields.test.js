const fs = require('node:fs')
const path = require('node:path')

describe('Purchase Order list contract', () => {
  const source = fs.readFileSync(path.resolve(__dirname, '../routes/purchaseOrder.js'), 'utf8')

  // Desk's AR Entries picks each sale's tax from the station's province and
  // whether it was fuel, and splits AP bills by station.
  it('returns the station and purchase type of each order', () => {
    const [, selected] = source.match(/^router\.get\("\/", async[\s\S]*?\.select\('([^']+)'\)/m)
    expect(selected.split(' ')).toEqual(expect.arrayContaining(['stationName', 'purchaseType']))
  })
})
