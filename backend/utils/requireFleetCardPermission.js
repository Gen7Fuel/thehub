/**
 * Server-side permission check for changing fleet cards (`fleetCardAssignment`). It does not rely on the
 * client-supplied X-Required-Permission header. A user override wins over the role setting; default is deny.
 */
const { getPermissionMap } = require("./permissionStore");

const PERMISSION = "fleetCardAssignment";

function hasFleetCardPermission(user, permissionMap = getPermissionMap()) {
  const permId = permissionMap.get(PERMISSION);
  if (!user || permId === undefined) return false;
  const override = user.customPermissionsArray?.find((p) => p.permId === permId);
  if (override !== undefined) return override.value === true;
  return user.role?.permissionsArray?.find((p) => p.permId === permId)?.value === true;
}

function requireFleetCardPermission(req, res, next) {
  if (!hasFleetCardPermission(req.user)) {
    return res.status(403).json({ message: `Access denied for ${PERMISSION}` });
  }
  return next();
}

module.exports = { requireFleetCardPermission, hasFleetCardPermission, PERMISSION };
