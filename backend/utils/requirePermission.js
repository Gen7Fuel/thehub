const { getPermissionMap } = require('./permissionStore');

function requireAnyPermission(names, { getPermissionMap: readPermissionMap = getPermissionMap } = {}) {
  return (req, res, next) => {
    if (!req.user) return res.status(401).json({ message: 'Authentication required' });

    const permissionMap = readPermissionMap();
    for (const name of names) {
      const permId = permissionMap.get(name);
      if (permId === undefined) continue;
      const override = req.user.customPermissionsArray?.find((entry) => entry.permId === permId);
      const rolePermission = req.user.role?.permissionsArray?.find((entry) => entry.permId === permId);
      if ((override === undefined ? rolePermission?.value : override.value) === true) return next();
    }

    return res.status(403).json({ message: `Access denied for ${names.join(' or ')}` });
  };
}

function requirePermission(name, options) {
  return requireAnyPermission([name], options);
}

module.exports = { requirePermission, requireAnyPermission };
