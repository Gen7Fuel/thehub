const { hasEffectiveAccess } = require('../middleware/authMiddleware');
const { getPermissionMap } = require('../utils/permissionStore');

function documentationPermissionPaths() {
  return new Map([...getPermissionMap()].map(([path, id]) => [id, path]));
}

function audienceIncludes(audience, user) {
  const { roleIds = [], userIds = [], explicitUsers } = audience ?? {};
  const userId = String(user._id);
  const roleId = String(user.role?._id ?? user.role ?? '');
  const named = userIds.some((id) => String(id) === userId);
  if (explicitUsers) return named;
  return (!roleIds.length && !userIds.length) || named || roleIds.some((id) => String(id) === roleId);
}

function pinnedPermissionPath(record, id, paths) {
  const path = paths.get(id);
  const saved = record.permissionPaths;
  const pinned = saved instanceof Map ? saved.get(String(id)) : saved?.[id];
  return path && (!saved || pinned === path) ? path : undefined;
}

function permissionScope(paths, ancestors) {
  let allowed = new Set(paths.keys());
  let heads = new Set();
  for (const ancestor of ancestors) {
    if (!ancestor.permissionIds?.length) continue;
    heads = new Set(ancestor.permissionIds.filter((id) => (
      (allowed.has(id) || heads.has(id)) && pinnedPermissionPath(ancestor, id, paths)
    )));
    const nodes = [...heads].map((id) => paths.get(id));
    allowed = new Set([...allowed].filter((id) => {
      const path = paths.get(id);
      return !heads.has(id) && nodes.some((parent) => path.startsWith(`${parent}.`));
    }));
  }
  return { allowed, heads };
}

function documentationAccess(user) {
  const paths = documentationPermissionPaths();
  const idsByPath = new Map([...paths].map(([id, path]) => [path, id]));
  function effective(record, id) {
    const path = pinnedPermissionPath(record, id, paths);
    if (!path) return false;
    const names = path.split('.');
    return names.every((_, index) => {
      const ancestorId = idsByPath.get(names.slice(0, index + 1).join('.'));
      return ancestorId != null && hasEffectiveAccess(user, user.role, ancestorId);
    });
  }
  function matches(document, record, ancestors) {
    if (document.visibilityMode !== 'hubPermissions') return audienceIncludes(record.audienceRestriction, user);
    if (!record.permissionIds?.length) return true;
    const { allowed, heads } = permissionScope(paths, ancestors);
    return record.permissionIds.some((id) => (allowed.has(id) || heads.has(id)) && effective(record, id));
  }
  return {
    paths,
    document: (collection, document) => (
      (document.visibilityMode === 'hubPermissions' || audienceIncludes(collection.defaultAudience, user))
      && matches(document, document, [])
    ),
    section: (document, record, ancestors = [document]) => matches(document, record, ancestors),
  };
}

module.exports = { documentationAccess, documentationPermissionPaths, audienceIncludes, permissionScope };
