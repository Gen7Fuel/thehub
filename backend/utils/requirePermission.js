const { getPermissionMap } = require('./permissionStore');

function requirePermission(name, { getPermissionMap: readPermissionMap = getPermissionMap } = {}) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Authentication required' });

    const permId = readPermissionMap().get(name);
    if (permId !== undefined) {
      const override = req.user.customPermissionsArray?.find((entry) => entry.permId === permId);
      const rolePermission = req.user.role?.permissionsArray?.find((entry) => entry.permId === permId);
      if ((override === undefined ? rolePermission?.value : override.value) === true) return next();
    }

    return res.status(403).json({ message: `Access denied for ${name}` });
  };
}

module.exports = { requirePermission };
