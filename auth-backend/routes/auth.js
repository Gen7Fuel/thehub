const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/User");
const Location = require("../models/Location"); // Add this at the top with other requires
const router = express.Router();
const Role = require("../models/Role");
const Maintenance = require("../models/Maintenance");
const { getMergedPermissionsTreeArray } = require("../utils/mergePermissionObjects");
const { logAuthChange } = require('../utils/authLogger');

// const { auth } = require("../middleware/authMiddleware.js");

// Escape input for use in RegExp to avoid injection
function escapeRegExp(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Recursively searches for a permission value by its name path in your Tree Array.
 * path example: ["settings", "maintenance"]
 */
const checkPermissionByPath = (tree, path) => {
  if (!path || path.length === 0 || !tree) return false;

  const [currentSegment, ...remainingPath] = path;

  // Find the node (Module or Child) in the current array
  const node = tree.find(n => n.name === currentSegment);

  if (!node) return false;

  // If this was the last name in our path, return its boolean value
  if (remainingPath.length === 0) {
    return !!node.value;
  }

  // Otherwise, if there are children, search the next segment in the children array
  if (node.children && Array.isArray(node.children)) {
    return checkPermissionByPath(node.children, remainingPath);
  }

  return false;
};

// POST /login-auth/identify
// identify if a user's role belongs to store account or office account
// router.post("/identify", async (req, res) => {
//   try {
//     const inputEmail = String(req.body.email || '').trim();
//     const user = await User.findOne({
//       email: new RegExp(`^${escapeRegExp(inputEmail)}$`, 'i')
//     }).populate("role");

//     // If user exists, tell the frontend the truth
//     if (user && user.role) {
//       return res.json({ inStoreAccount: user.role.inStoreAccount });
//     }

//     // If user doesn't exist, return 404. 
//     // The frontend will catch this and default to Passcode view.
//     res.status(404).json({ message: "Identity hidden" });
//   } catch (err) {
//     res.status(500).json({ message: "Server error" });
//   }
// });
router.post("/identify", async (req, res) => {
  try {
    const inputEmail = String(req.body.email || '').trim();
    const user = await User.findOne({
      email: new RegExp(`^${escapeRegExp(inputEmail)}$`, 'i')
    }).populate("role");
    if (user) {
      res.locals.authAuditActor = {
        userId: user._id,
        username: user.email,
        locationName: user.stationName,
      };
    }

    // Check for maintenance status
    const ongoing = await Maintenance.findOne({ status: "ongoing" });

    // If user exists, provide account type + maintenance info
    if (user && user.role) {
      return res.json({
        inStoreAccount: user.role.inStoreAccount,
        maintenance: ongoing ? { active: true, endTime: ongoing.scheduleClose } : null
      });
    }
    // Security: Silent default for non-existent users
    res.status(404).json({
      message: "Identity hidden",
      maintenance: ongoing ? { active: true, endTime: ongoing.scheduleClose } : null
    });
  } catch (err) {
    res.status(500).json({ message: "Server error" });
  }
});

// GET /login-auth/maintenance-status
// Lightweight check for active maintenance state
router.get("/maintenance-status", async (req, res) => {
  try {
    const ongoing = await Maintenance.findOne({ status: "ongoing" });

    if (ongoing) {
      return res.json({
        active: true,
        maintenance: {
          status: "ongoing",
          scheduleClose: ongoing.scheduleClose,
          title: ongoing.name || "System Maintenance",
          message: ongoing.description || "System is undergoing scheduled maintenance."
        }
      });
    }

    return res.json({ active: false, maintenance: null });
  } catch (err) {
    console.error("Error checking maintenance status in auth-backend:", err);
    res.status(500).json({ message: "Server error" });
  }
});

// router.post("/register", async (req, res) => {
//   const { email, password, firstName, lastName, stationName } = req.body;

//   try {
//     // Check if user already exists
//     const userExists = await User.findOne({ email });
//     if (userExists)
//       return res.status(400).json({ message: "User already exists" });

//     // Fetch all permissions from DB
//     const permissions = await Permission.find();

//     // Build dynamic access map
//     const access = {};

//     for (const perm of permissions) {
//       if (perm.name === "site_access") {
//         access.site_access = {};

//         if (Array.isArray(perm.sites)) {
//           perm.sites.forEach((site) => {
//             // auto-true for the user's own station
//             access.site_access[site] = site === stationName;
//           });
//         }
//       } else {
//         // Regular permissions default to false
//         access[perm.name] = false;
//       }
//     }

//     // Create the user
//     const user = await User.create({
//       email,
//       password,
//       firstName,
//       lastName,
//       stationName,
//       location: stationName, // store as default location
//       access,
//     });

//     res.status(201).json(user);
//   } catch (err) {
//     console.error("Error in register:", err);
//     res.status(500).json({ message: err.message });
//   }
// });
router.post("/register", async (req, res) => {
  // 1. Check maintenance first (no need for user checks here)
  const ongoing = await Maintenance.findOne({ status: "ongoing" });

  if (ongoing) {
    return res.status(503).json({
      message: "Registration is temporarily disabled due to current ongoing system maintenance."
    });
  }
  const { email, password, firstName, lastName, stationName } = req.body;

  try {
    const inputEmail = String(email || '').trim();
    const normalizedEmail = inputEmail.toLowerCase();

    // Check if user already exists (case-insensitive)
    const userExists = await User.findOne({ email: new RegExp(`^${escapeRegExp(inputEmail)}$`, 'i') });
    if (userExists)
      return res.status(400).json({ message: "User already exists" });

    // Fetch only store-type locations
    const storeLocations = await Location.find({ type: "store" });

    // Build site_access map: all stores false except user's own
    const site_access = {};
    storeLocations.forEach((loc) => {
      site_access[loc.stationName] = loc.stationName === stationName;
    });

    // Create the user (store email in lowercase)
    const user = await User.create({
      email: normalizedEmail,
      password,
      firstName,
      lastName,
      stationName,
      site_access,
      custom_permissions: [], // empty by default
      role: null,             // no role assigned yet
      is_active: true,        // active by default
    });
    res.locals.authAuditActor = {
      userId: user._id,
      username: 'unknown',
      locationName: stationName,
    };

    logAuthChange(req, {
      action: 'create',
      resourceType: 'user',
      resourceId: user._id,
      username: 'unknown',
      locationName: stationName,
      statusCode: 201,
      source: req.headers['x-action-source'] || 'register.page',
      message: `New user registered: ${normalizedEmail}`,
      changes: [{
        operation: 'add',
        path: 'user',
        before: null,
        after: { email: normalizedEmail, firstName, lastName, stationName },
      }],
      changeSummary: { added: 1, removed: 0, replaced: 0, total: 1 },
    });

    const safeUser = user.toObject();
    delete safeUser.password;

    res.status(201).json({
      message: "User registered successfully",
      user: safeUser,
    });
  } catch (err) {
    console.error("Error in register:", err);
    res.status(500).json({ message: err.message });
  }
});

// Old Permissions login route
// router.post("/login", async (req, res) => {
//   const { email, password } = req.body;
//   try {
//     const user = await User.findOne({ email });
//     if (!user) return res.status(400).json({ message: "Invalid credentials" });

//     const isMatch = await bcrypt.compare(password, user.password);
//     if (!isMatch) return res.status(400).json({ message: "Invalid credentials" });

//     // Fetch location and timezone
//     let timezone = null;
//     if (user.stationName) {
//       const location = await Location.findOne({ stationName: user.stationName });
//       timezone = location?.timezone || null;
//     }

//     const token = jwt.sign({
//       id: user._id,
//       email: user.email,
//       isSupport: user.isSupport,
//       location: user.stationName,
//       name: `${user.firstName} ${user.lastName}`,
//       initials: `${getInitials(user.firstName, user.lastName)}`,
//       access: user.access,
//       timezone
//      }, process.env.JWT_SECRET, { expiresIn: "1d" });
//     res.json({
//       token,
//       email: user.email,
//       isSupport: user.isSupport,
//       name: `${user.firstName} ${user.lastName}`,
//       initials: `${getInitials(user.firstName, user.lastName)}`,
//       access: JSON.stringify(user.access),
//       timezone
//     });
//   } catch (err) {
//     res.status(500).json({ message: err.message });
//   }
// });

// Route with new permissions
router.post("/login", async (req, res) => {
  console.log("Login attempt from auth backend for email:", req.body.email);

  const { email, password } = req.body;

  try {
    const inputEmail = String(email || '').trim();
    // Case-insensitive lookup by email
    const user = await User.findOne({ email: new RegExp(`^${escapeRegExp(inputEmail)}$`, 'i') });
    if (!user) return res.status(400).json({ message: "Invalid credentials" });
    res.locals.authAuditActor = {
      userId: user._id,
      username: user.email,
      locationName: user.stationName,
    };

    // Check if user is inactive
    if (!user.is_active) {
      return res.status(403).json({ message: "Access Denied. Contact Admin." });
    }

    const isMatch = await bcrypt.compare(password, user.password);
    if (!isMatch) return res.status(400).json({ message: "Invalid credentials" });

    let mergedPermissions;
    // --- MAINTENANCE CHECK ---
    const ongoing = await Maintenance.findOne({ status: "ongoing" });

    if (ongoing) {
      mergedPermissions = await getMergedPermissionsTreeArray(user);

      // Check the path: Module "settings" -> Permission "maintenance"
      const canBypass = checkPermissionByPath(mergedPermissions, ["settings", "maintenance"]);

      if (!canBypass) {
        return res.status(503).json({
          message: "The system is currently undergoing maintenance.",
          endTime: ongoing.scheduleClose,
          maintenanceActive: true
        });
      }

      console.log(`[Admin Access] ${user.email} bypassed maintenance lockdown.`);
    }
    // --- END MAINTENANCE CHECK ---

    // Update login flags
    const previousLoginDate = user.lastLoginDate;
    const previousLoggedIn = !!user.is_loggedIn;
    const now = new Date();

    // 1. Move the old "current" login to "previous"
    user.unreadSummaryDate = user.lastLoginDate;

    // 2. Set the "current" login to now
    user.lastLoginDate = now;

    user.is_loggedIn = true;
    await user.save({ timestamps: false });

    logAuthChange(req, {
      action: 'update',
      resourceType: 'user',
      resourceId: user._id,
      username: user.email,
      locationName: user.stationName,
      source: req.headers['x-action-source'] || 'login.page',
      message: `User logged in: ${user.email}`,
      changes: [
        { operation: 'replace', path: 'is_loggedIn', before: previousLoggedIn, after: true },
        { operation: 'replace', path: 'lastLoginDate', before: previousLoginDate?.toISOString?.() || null, after: now.toISOString() },
      ],
      changeSummary: { added: 0, removed: 0, replaced: 2, total: 2 },
    });

    const token = await issueToken(user, req.query.tokenFormat, mergedPermissions);
    res.json({ token });
  } catch (err) {
    console.error("Login error:", err);
    res.status(500).json({ message: err.message });
  }
});

function getSecondsUntilNext9AMUTC() {
  const now = new Date();

  // Create a new Date set to today's 9 AM UTC
  const next9AM = new Date(Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth(),
    now.getUTCDate(),
    9, 0, 0, 0
  ));

  // If it's already past 9 AM UTC today, go to tomorrow
  if (now >= next9AM) {
    next9AM.setUTCDate(next9AM.getUTCDate() + 1);
  }

  const diffMs = next9AM - now;
  const diffSeconds = Math.floor(diffMs / 1000);
  return diffSeconds;
}

function getInitials(firstName, lastName) {
  const firstInitial = firstName?.trim()?.[0]?.toUpperCase() || '';
  const lastInitial = lastName?.trim()?.[0]?.toUpperCase() || '';
  return firstInitial + lastInitial;
}

async function buildSession(user, permissions) {
  const [mergedPermissions, location] = await Promise.all([
    permissions ?? getMergedPermissionsTreeArray(user),
    user.stationName ? Location.findOne({ stationName: user.stationName }) : null,
  ]);
  return {
    id: user._id,
    email: user.email,
    location: user.stationName,
    isSupport: user.isSupport,
    name: `${user.firstName} ${user.lastName}`,
    initials: getInitials(user.firstName, user.lastName),
    permissions: mergedPermissions,
    site_access: user.site_access,
    timezone: location?.timezone || null,
  };
}

async function issueToken(user, tokenFormat, permissions, legacyClaims = {}) {
  // Older clients can keep using claims from the token while they adopt /session.
  const payload = tokenFormat === 'compact'
    ? { id: user._id }
    : { ...await buildSession(user, permissions), ...legacyClaims };
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: getSecondsUntilNext9AMUTC() });
}

function verifySession(req) {
  const authorization = req.get('Authorization');
  if (!authorization?.startsWith('Bearer ')) return null;

  try {
    const session = jwt.verify(authorization.slice(7).trim(), process.env.JWT_SECRET, { algorithms: ['HS256'] });
    return typeof session.id === 'string' && /^[a-f0-9]{24}$/i.test(session.id) ? session : null;
  } catch {
    return null;
  }
}

async function findDeskSsoUser(id) {
  if (typeof id !== 'string' || !/^[a-f0-9]{24}$/.test(id)) return null;
  const user = await User.findById(id).select('-password').populate('role');
  if (!user?.is_active || user.role?.inStoreAccount !== false) return null;

  const maintenance = await Maintenance.exists({ status: 'ongoing' });
  if (maintenance) {
    const permissions = await getMergedPermissionsTreeArray(user);
    if (!checkPermissionByPath(permissions, ['settings', 'maintenance'])) return null;
  }
  return user;
}

router.get('/session', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const session = verifySession(req);
  if (!session) return res.status(401).json({ message: 'A valid session is required' });

  try {
    const user = await User.findById(session.id).select('-password');
    if (!user || !user.is_active) {
      return res.status(403).json({ message: 'Access Denied. Contact Admin.' });
    }
    res.locals.authAuditActor = {
      userId: user._id,
      username: user.email,
      locationName: user.stationName,
    };
    res.json(await buildSession(user));
  } catch (err) {
    console.error('Error loading session:', err);
    res.status(500).json({ message: 'Failed to load session' });
  }
});

router.post("/refresh-token", async (req, res) => {
  try {
    const session = verifySession(req);
    if (!session) return res.status(401).json({ message: 'A valid session is required' });
    const { userId } = req.body;
    if (!userId) {
      return res.status(400).json({ message: "Missing userId in request body" });
    }
    if (!session.id || String(session.id) !== String(userId)) {
      return res.status(403).json({ message: 'Session does not match the requested user' });
    }

    // Fetch the user from DB
    const user = await User.findById(userId);
    if (!user) return res.status(404).json({ message: "User not found" });
    res.locals.authAuditActor = {
      userId: user._id,
      username: user.email,
      locationName: user.stationName,
    };
    if (!user.is_active) return res.status(403).json({ message: 'Access Denied. Contact Admin.' });

    const ongoing = await Maintenance.findOne({ status: 'ongoing' });
    const mergedPermissions = ongoing ? await getMergedPermissionsTreeArray(user) : undefined;
    if (ongoing && !checkPermissionByPath(mergedPermissions, ['settings', 'maintenance'])) {
      return res.status(503).json({ message: 'The system is currently undergoing maintenance.',
        endTime: ongoing.scheduleClose, maintenanceActive: true });
    }
    const token = await issueToken(user, req.query.tokenFormat, mergedPermissions, { access: user.access });
    res.json({ token });
  } catch (err) {
    console.error("Error refreshing token:", err);
    res.status(500).json({ message: "Failed to refresh token" });
  }
});

module.exports = router;
module.exports.findDeskSsoUser = findDeskSsoUser;
module.exports.verifySession = verifySession;
module.exports.issueToken = issueToken;
