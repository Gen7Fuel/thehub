const express = require("express");
const Location = require("../models/Location");
const Permission = require("../models/Permission");
const Role = require("../models/Role");
const User = require('../models/User');
const router = express.Router();
const { auth, hasEffectiveAccess } = require("../middleware/authMiddleware");
const { logChange } = require('../middleware/changeLogger');
const { requirePermission } = require('../utils/requirePermission');
const { getPermissionMap } = require('../utils/permissionStore');

const requireSettings = requirePermission('settings');
const fuelInvoiceFields = ['fuelInvoiceShipToName', 'fuelInvoiceCustomerId'];
const selectFuelInvoiceFields = fuelInvoiceFields.map(field => `+${field}`).join(' ');
const sageEntityFields = ['sageEntityKey', 'sageEntityId'];
const settingsMappingFields = [...fuelInvoiceFields, ...sageEntityFields];

function selectSageEntityId(query, user) {
  const permissionId = getPermissionMap().get('settings');
  if (permissionId !== undefined && user && hasEffectiveAccess(user, user.role, permissionId) === true) {
    query.select('+sageEntityId');
  }
  return query;
}

// Create a new location
// router.post("/", async (req, res) => {
//   try {
//     const { stationName, legalName, INDNumber } = req.body;

//     if (!stationName || !legalName || !INDNumber) {
//       return res.status(400).json({ message: "All fields are required." });
//     }

//     const newLocation = new Location({ stationName, legalName, INDNumber });
//     const savedLocation = await newLocation.save();

//     res.status(201).json(savedLocation);
//   } catch (err) {
//     console.error(err);
//     res.status(500).json({ message: "Failed to create location." });
//   }
// });

// Get locations
router.get("/", async (req, res) => {
  const { stationName } = req.query;

  try {
    if (stationName) {
      // Fetch specific location by stationName
      const location = await Location.findOne({ stationName });
      if (location) {
        res.status(200).json(location);
      } else {
        res.status(404).json({ message: "Location not found." });
      }
    } else {
      // Fetch all locations
      const locations = await Location.find({ type: "store" });
      res.status(200).json(locations);
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch locations." });
  }
});

// PUBLIC: Get location by station name
router.get("/name/:stationName", async (req, res) => {
  const { stationName } = req.params;

  try {
    const location = await Location.findOne({ stationName });
    if (location) {
      res.status(200).json(location);
    } else {
      res.status(404).json({ message: "Location not found." });
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch location." });
  }
});

// Authenticated Settings views. The public location reads above remain available
// for login, registration, and shared pickers that intentionally do not require auth.
router.get('/settings', auth, async (req, res) => {
  try {
    const locations = await selectSageEntityId(Location.find({ type: 'store' }), req.user);
    res.status(200).json(locations);
  } catch (error) {
    console.error('Error fetching locations for Settings:', error);
    res.status(500).json({ message: 'Failed to fetch locations.' });
  }
});

router.get('/settings/:id', auth, async (req, res) => {
  try {
    const query = Location.findById(req.params.id).select(selectFuelInvoiceFields);
    const location = await selectSageEntityId(query, req.user);
    if (!location) return res.status(404).json({ message: 'Location not found.' });
    res.status(200).json({ location });
  } catch (error) {
    console.error('Error fetching location for Settings:', error);
    res.status(500).json({ message: 'Failed to fetch location.' });
  }
});

router.get('/fuel-invoice-customers', auth, async (req, res) => {
  try {
    const locations = await Location.find({
      type: 'store',
      fuelInvoiceShipToName: { $type: 'string', $ne: '' },
      fuelInvoiceCustomerId: { $type: 'string', $ne: '' },
    }).select({ fuelInvoiceShipToName: 1, fuelInvoiceCustomerId: 1, _id: 0 }).lean();
    const mappings = locations.map(location => ({
      shipToName: location.fuelInvoiceShipToName,
      customerId: location.fuelInvoiceCustomerId,
    }));
    res.set('Cache-Control', 'private, no-store').json({ mappings });
  } catch (error) {
    console.error('Error fetching fuel invoice customer mappings:', error);
    res.status(500).json({ message: 'Failed to fetch fuel invoice customer mappings.' });
  }
});

//--GET LOCATION BY ID--
router.get("/:id", async (req, res) => {
  const { id } = req.params;

  try {
    const location = await Location.findById(id);
    if (location) {
      res.status(200).json({ location });
    } else {
      res.status(404).json({ message: "Location not found." });
    }
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to fetch location." });
  }
});

// Protect everything below; only GET /, GET /name/:stationName and GET /:id are public
router.use(auth)

router.post('/:id/assign-users', async (req, res) => {
  try {
    const { userIds } = req.body;
    const io = req.app.get("io");
    const location = await Location.findById(req.params.id).select('stationName');
    if (!location) return res.status(404).json({ error: 'Location not found' });
    const stationName = location.stationName;

    // Identify users losing access for socket notification
    const previouslyAssigned = await User.find({
      [`site_access.${stationName}`]: true
    }).select('_id');
    const previouslyAssignedIds = previouslyAssigned.map(u => u._id.toString());

    // Update Access
    await User.updateMany(
      { _id: { $nin: userIds }, [`site_access.${stationName}`]: true },
      { $set: { [`site_access.${stationName}`]: false } }
    );
    await User.updateMany(
      { _id: { $in: userIds } },
      { $set: { [`site_access.${stationName}`]: true } }
    );

    // Notify all affected users via Socket
    if (io) {
      const allAffected = [...new Set([...userIds, ...previouslyAssignedIds])];
      allAffected.forEach(id => {
        io.to(id).emit("permissions-updated");
      });
    }

    const affectedIds = [...new Set([...userIds, ...previouslyAssignedIds])];
    await logChange(req, {
      action: 'update',
      resourceType: 'site-access',
      resourceId: location._id,
      success: true,
      statusCode: 200,
      resourceLabel: stationName,
      before: { userIds: previouslyAssignedIds },
      after: { userIds },
      bulk: {
        affectedCount: affectedIds.length,
        resourceIds: affectedIds.slice(0, 100),
        truncated: affectedIds.length > 100,
      },
      source: 'settings.sites',
    });

    res.json({ success: true });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// UPDATE LOCATION
function authorizeSettingsMappingUpdate(req, res, next) {
  const keys = Object.keys(req.body ?? {});
  const changesMapping = keys.some(key =>
    settingsMappingFields.some(field => key === field || key.startsWith(`${field}.`))
  );
  if (!changesMapping) return next();
  return requireSettings(req, res, next);
}

router.put("/:id", authorizeSettingsMappingUpdate, async (req, res) => {
  const { id } = req.params;
  const updateData = req.body;
  if (Object.keys(updateData ?? {}).some(key => key === 'availableGradeIds' || key.startsWith('availableGradeIds.'))) {
    return res.status(400).json({ message: 'Manage pricing grade assignments through Fuel Pricing.' });
  }
  if (Object.keys(updateData ?? {}).some(key =>
    fuelInvoiceFields.some(field => key.startsWith(`${field}.`))
  )) {
    return res.status(400).json({ message: 'Update the fuel invoice mapping as two text fields.' });
  }
  if (Object.keys(updateData ?? {}).some(key =>
    sageEntityFields.some(field => key.startsWith(`${field}.`))
  )) {
    return res.status(400).json({ message: 'Update the Sage entity mapping as text fields.' });
  }
  const changedEntityFields = sageEntityFields.filter(field => Object.hasOwn(updateData ?? {}, field));
  for (const field of changedEntityFields) {
    if (typeof updateData[field] !== 'string' || updateData[field].trim().length > 64) {
      return res.status(400).json({ message: 'Enter a Sage entity ID or record key of up to 64 characters.' });
    }
    updateData[field] = updateData[field].trim();
  }
  const changesMapping = fuelInvoiceFields.some(field => Object.hasOwn(updateData ?? {}, field));
  if (changesMapping) {
    const { fuelInvoiceShipToName, fuelInvoiceCustomerId } = updateData;
    if (typeof fuelInvoiceShipToName !== 'string' || typeof fuelInvoiceCustomerId !== 'string') {
      return res.status(400).json({ message: 'Enter both the Ship To name and Sage AR Customer ID.' });
    }
    const shipToName = fuelInvoiceShipToName.trim().replace(/\s+/g, ' ');
    const customerId = fuelInvoiceCustomerId.trim();
    if (Boolean(shipToName) !== Boolean(customerId) || shipToName.length > 150 || customerId.length > 64) {
      return res.status(400).json({ message: 'Enter a Ship To name (up to 150 characters) and Sage AR Customer ID (up to 64), or clear both.' });
    }
    updateData.fuelInvoiceShipToName = shipToName;
    updateData.fuelInvoiceCustomerId = customerId;
  }

  try {
    const beforeQuery = Location.findById(id);
    if (changesMapping) beforeQuery.select(selectFuelInvoiceFields);
    if (changedEntityFields.includes('sageEntityId')) beforeQuery.select('+sageEntityId');
    const beforeLocation = await beforeQuery;
    if (!beforeLocation) {
      return res.status(404).json({ message: "Location not found." });
    }
    const updateQuery = Location.findByIdAndUpdate(
      id,
      { $set: updateData },
      { new: true, runValidators: true }
    );
    if (changesMapping) updateQuery.select(selectFuelInvoiceFields);
    if (changedEntityFields.includes('sageEntityId')) updateQuery.select('+sageEntityId');
    const location = await updateQuery;
    if (!location) {
      return res.status(404).json({ message: "Location not found." });
    }
    await logChange(req, {
      action: 'update',
      resourceType: 'location',
      resourceId: location._id,
      success: true,
      statusCode: 200,
      resourceLabel: location.stationName,
      before: beforeLocation.toObject(),
      after: location.toObject(),
      diffOptions: {
        redactedPaths: ['managerCode', 'pushOverUserKey'],
      },
      source: 'settings.sites',
    });
    res.status(200).json({ message: "Location updated successfully.", location });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: "Failed to update location." });
  }
});

//--ADD NEW LOCATION--
// POST /api/locations
router.post("/", async (req, res) => {
  try {
    const { type, stationName, legalName, INDNumber, kardpollCode, csoCode, timezone, email, managerCode, sellsLottery, managerEmails, province, gasBuddyStationId, gvmLocationName } = req.body;

    // Basic validation
    if (!type || !stationName || !legalName || !INDNumber || !csoCode || !timezone || !email || !managerCode || !province) {
      return res.status(400).json({ message: "Missing required fields." });
    }

    // Create new location, include sellsLottery if provided
    const location = new Location({
      type,
      stationName,
      legalName,
      INDNumber,
      kardpollCode,
      csoCode,
      timezone,
      email,
      managerCode,
      sellsLottery: !!sellsLottery,
      managerEmails: managerEmails || [],
      province,
      gasBuddyStationId: gasBuddyStationId || "", // 🚀 NEW: Assigned fallback default string mapping
      gvmLocationName: gvmLocationName || ""
    });

    await location.save();

    // Admin-like roles which will be given the permission for the site
    const ADMIN_ROLE_NAMES = ["Admin"];

    //Fetch all roles that match these names
    const adminRoles = await Role.find({
      role_name: { $in: ADMIN_ROLE_NAMES },
    }).select("_id role_name");

    const adminRoleIds = adminRoles.map((role) => String(role._id));

    // Get all users (only _id and role)
    const users = await User.find({}, "_id role");

    // Build bulk operations
    const bulkOps = users.map((user) => {
      const isAdmin = adminRoleIds.includes(String(user.role));
      return {
        updateOne: {
          filter: { _id: user._id },
          update: { $set: { [`site_access.${stationName}`]: isAdmin } },
        },
      };
    });

    if (bulkOps.length > 0) {
      await User.bulkWrite(bulkOps);
    }

    await logChange(req, {
      action: 'create',
      resourceType: 'location',
      resourceId: location._id,
      success: true,
      statusCode: 201,
      resourceLabel: location.stationName,
      after: location.toObject(),
      diffOptions: {
        redactedPaths: ['managerCode', 'pushOverUserKey'],
      },
      source: 'settings.sites',
    });

    res.status(201).json(location);
  } catch (err) {
    console.error("Error creating location:", err);
    res.status(500).json({ message: "Failed to create location." });
  }
});

// Check station manager code
// POST /api/locations/check-code
router.post("/check-code", async (req, res) => {
  try {
    const { location, code } = req.body;

    if (!location || !code) {
      return res.status(400).json({ error: "Missing location or code" });
    }

    const locationDoc = await Location.findOne({ site: location }).lean();

    if (!locationDoc) {
      return res.status(404).json({ error: "Location not found" });
    }

    // Compare numeric managerCode
    if (Number(locationDoc.managerCode) === Number(code)) {
      return res.json({ success: true });
    } else {
      return res.status(401).json({ success: false, error: "Incorrect code" });
    }
  } catch (err) {
    console.error("Error checking code:", err);
    res.status(500).json({ error: "Server error" });
  }
});

module.exports = router;
