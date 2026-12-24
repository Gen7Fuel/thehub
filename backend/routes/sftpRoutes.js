const express = require('express')
const moment = require('moment-timezone')
const Location = require('../models/Location')
const { requirePermission } = require('../utils/requirePermission')
const { getSftFileIdentity, parseBullochShift, importBullochShift } = require('../services/bullochShiftImport')
const { listShiftFiles, readShiftFile, checkShiftFile } = require('../services/shiftSftp')

const router = express.Router()

router.post('/manual-shift', requirePermission('accounting.sftp.addManual'), async (req, res) => {
  const { site, filename, content, confirmedId } = req.body ?? {}
  if (typeof site !== 'string' || !site || typeof filename !== 'string' || filename.length > 255 ||
      typeof content !== 'string' || !content.trim() ||
      (confirmedId !== undefined && (typeof confirmedId !== 'string' || !/^[a-f0-9]{24}$/i.test(confirmedId)))) {
    return res.status(400).json({ error: 'Select a store and upload a valid Bulloch .sft file.' })
  }
  if (Buffer.byteLength(content, 'utf8') > 5 * 1024 * 1024) {
    return res.status(413).json({ error: 'The SFT file exceeds 5 MB.' })
  }
  if (site !== req.user.stationName && req.user.site_access?.[site] !== true) {
    return res.status(403).json({ error: 'You do not have access to the selected store.' })
  }

  try {
    const location = await Location.findOne({ stationName: site, type: 'store' }, 'timezone').lean()
    if (!location) return res.status(400).json({ error: 'Select a valid store.' })
    const timezone = location.timezone || 'America/Toronto'
    const identity = getSftFileIdentity(filename, timezone)
    if (!identity) {
      return res.status(400).json({ error: 'Use the original Bulloch .sft filename with its timestamp and shift number.' })
    }
    const parsed = parseBullochShift(content, site, identity)
    if (!parsed) {
      return res.status(422).json({ error: 'The report contains no sales, payouts, or AR collections to import.' })
    }

    const result = await importBullochShift(parsed, { timezone, confirmedId })
    const shift = `Shift ${identity.shiftNumber} at ${site}`
    switch (result.status) {
      case 'different-date':
        return res.status(409).json({ error: `${shift} already exists for ${result.existingDate}. The file is dated ${parsed.businessDate}.` })
      case 'confirm':
        return res.status(409).json({
          error: `${shift} already exists for ${parsed.businessDate}.`,
          details: { confirmationId: result.confirmationId },
        })
      case 'busy':
        return res.status(409).json({ error: 'This shift is being imported. Try again shortly.' })
      case 'missing':
        return res.status(409).json({ error: 'The existing shift changed. Submit the file again to check for duplicates.' })
      default:
        return res.status(result.status === 'created' ? 201 : 200).json(result)
    }
  } catch (err) {
    if (err.code === 11000) {
      return res.status(409).json({ error: 'The shift was saved by another request. Submit the file again to check for duplicates.' })
    }
    console.error('Manual Bulloch shift import failed:', err?.message || err)
    return res.status(500).json({ error: 'Could not import the Bulloch shift.' })
  }
})

/**
 * Extract the shift date and number from an SFT filename.
 * Example: SFT 202602181530 00000000000 0000021678.sft
 */
function parseSftFilename(filename) {
  if (typeof filename !== 'string') return null

  const dateMatch = filename.match(/\s(\d{12})\s/)
  const shiftMatch = filename.match(/(\d+)\.sft$/i)
  if (!dateMatch || !shiftMatch) return null

  const timestamp = dateMatch[1]
  return {
    date: `${timestamp.slice(0, 4)}-${timestamp.slice(4, 6)}-${timestamp.slice(6, 8)}`,
    shiftNumber: shiftMatch[1],
  }
}

/**
 * GET /api/sftp/shift-summary
 *
 * Returns the SFT shifts available for every store for today and the
 * preceding four calendar days. File contents are intentionally not fetched.
 */
router.get('/shift-summary', async (_req, res) => {
  try {
    const locations = await Location.find({ type: 'store' }, 'stationName timezone').lean()
    const cutoff = moment().tz('America/Toronto').subtract(4, 'days').startOf('day')
    const today = moment().tz('America/Toronto').endOf('day')
    const summary = {}
    const failures = []

    for (const location of locations) {
      if (!location.stationName) continue

      try {
        const payload = await listShiftFiles(location.stationName)
        const files = Array.isArray(payload?.files) ? payload.files : []

        for (const file of files) {
          const parsed = parseSftFilename(file?.name)
          if (!parsed) continue

          const fileDate = moment.tz(parsed.date, 'YYYY-MM-DD', 'America/Toronto')
          if (fileDate.isBefore(cutoff) || fileDate.isAfter(today)) continue

          const stationSummary = summary[parsed.date] || (summary[parsed.date] = {})
          const siteSummary = stationSummary[location.stationName] || (stationSummary[location.stationName] = {
            count: 0,
            shiftNumbers: [],
          })

          if (!siteSummary.shiftNumbers.includes(parsed.shiftNumber)) {
            siteSummary.shiftNumbers.push(parsed.shiftNumber)
            siteSummary.count += 1
          }
        }
      } catch (siteError) {
        const message = siteError?.message || String(siteError)
        failures.push({ site: location.stationName, error: message })
        console.error(`[SFTP Shift Summary] Failed for site "${location.stationName}": ${message}`)
      }
    }

    if (failures.length > 0 && Object.keys(summary).length === 0) {
      return res.status(502).json({
        error: 'Failed to fetch SFTP shift summary',
        failures,
      })
    }

    return res.json(summary)
  } catch (err) {
    console.error('SFTP shift summary error:', err?.message || err)
    return res.status(502).json({ error: 'Failed to build SFTP shift summary' })
  }
})

function sendSftpError(res, err, details = {}) {
  const status = err?.status
  if (Number.isInteger(status) && status >= 400 && status < 600) {
    return res.status(status).json({ ...details, error: err.message })
  }
  console.error('SFTP request failed:', err?.message || err)
  return res.status(502).json({ ...details, error: 'Failed to fetch shift data' })
}

router.get('/receive', async (req, res) => {
  try {
    const { site, type } = req.query
    return res.json(await listShiftFiles(site, type))
  } catch (err) {
    return sendSftpError(res, err)
  }
})

router.get('/receive/:shift', async (req, res) => {
  const { shift } = req.params
  if (!/^\d+$/.test(shift)) return res.status(400).json({ error: 'Invalid shift' })

  try {
    const { site, type } = req.query
    return res.json(await readShiftFile(site, shift, type))
  } catch (err) {
    return sendSftpError(res, err)
  }
})

router.get('/check/:shift', async (req, res) => {
  const { shift } = req.params
  if (!/^\d+$/.test(shift)) return res.status(400).json({ valid: false, error: 'Invalid shift' })

  try {
    return res.json(await checkShiftFile(req.query.site, shift))
  } catch (err) {
    return sendSftpError(res, err, { valid: false })
  }
})

module.exports = router
