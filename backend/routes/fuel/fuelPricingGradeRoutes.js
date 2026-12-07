const express = require('express');
const mongoose = require('mongoose');
const Location = require('../../models/Location');
const { getPg } = require('../../config/pg');
const { hasEffectiveAccess } = require('../../middleware/authMiddleware');
const { logChange } = require('../../middleware/changeLogger');
const { getPermissionMap } = require('../../utils/permissionStore');

const router = express.Router();
const table = 'fuel_pricing_grades';
const managementPermission = 'fuelPricing.manageFuelGrade';
const manageGrades = requireAnyPermission(managementPermission);
const gradeIdPattern = /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
const colorPattern = /^#[0-9a-f]{6}$/i;

function validGradeId(value) {
  return typeof value === 'string' && value.length <= 32 && gradeIdPattern.test(value);
}

function requireAnyPermission(...permissions) {
  return (req, res, next) => {
    const permissionMap = getPermissionMap();
    const allowed = req.user && permissions.some((permission) => {
      const id = permissionMap.get(permission);
      return id !== undefined && hasEffectiveAccess(req.user, req.user.role, id);
    });
    if (!allowed) return res.status(403).json({ message: 'Access denied for fuel pricing grades.' });
    next();
  };
}

function parseGradeFields(fields) {
  const values = {};
  for (const [key, value] of Object.entries(fields)) {
    switch (key) {
      case 'name':
      case 'shortName': {
        const limit = key === 'name' ? 80 : 16;
        if (typeof value !== 'string' || !value.trim() || value.trim().length > limit) return null;
        values[key === 'name' ? 'name' : 'short_name'] = value.trim();
        break;
      }
      case 'color':
        if (typeof value !== 'string' || !colorPattern.test(value)) return null;
        values.color = value.toLowerCase();
        break;
      case 'active':
      case 'dashboardVisibility':
        if (typeof value !== 'boolean') return null;
        values[key === 'active' ? 'active' : 'dashboard_visibility'] = value;
        break;
      case 'sortOrder':
        if (!Number.isInteger(value) || value < 0 || value > 2147483647) return null;
        values.sort_order = value;
        break;
      default:
        return null;
    }
  }
  return values;
}

function toGrade(row) {
  return {
    gradeId: row.grade_id,
    name: row.name,
    shortName: row.short_name,
    color: row.color,
    active: row.active,
    dashboardVisibility: row.dashboard_visibility,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function scopedStores(user) {
  const access = user.site_access;
  const entries = access instanceof Map ? Array.from(access) : Object.entries(access ?? {});
  return { type: 'store', stationName: { $in: entries.filter(([, allowed]) => allowed === true).map(([name]) => name) } };
}

function handleError(res, error) {
  if (error.code === '23505') {
    return res.status(409).json({ message: 'A fuel pricing grade with that ID already exists.' });
  }
  console.error('Fuel pricing grade request failed:', error);
  return res.status(500).json({ message: 'Fuel pricing grade request failed.' });
}

async function auditGrade(req, action, statusCode, before, after) {
  await logChange(req, {
    action,
    resourceType: 'fuel-pricing-grade',
    resourceStore: 'postgresql',
    resourceId: after.gradeId,
    resourceLabel: after.name,
    before,
    after,
    success: true,
    statusCode,
    source: 'fuel-pricing-grades',
    method: req.method,
    path: req.originalUrl,
  });
}

router.get('/', requireAnyPermission(managementPermission, 'fuelPricing.setFuelPrice'), async (req, res) => {
  try {
    const rows = await getPg()(table).orderBy(['sort_order', 'name', 'grade_id']);
    res.json(rows.map(toGrade));
  } catch (error) {
    handleError(res, error);
  }
});

router.get('/stores', manageGrades, async (req, res) => {
  try {
    const stores = await Location.find(scopedStores(req.user))
      .select('stationName site availableGradeIds').sort({ stationName: 1 }).lean();
    res.json(stores);
  } catch (error) {
    handleError(res, error);
  }
});

router.put('/stores/:locationId/grades/:gradeId', manageGrades, async (req, res) => {
  const { locationId, gradeId } = req.params;
  const { linked } = req.body ?? {};
  if (!mongoose.isObjectIdOrHexString(locationId) || !validGradeId(gradeId) || typeof linked !== 'boolean') {
    return res.status(400).json({ message: 'Provide a valid store, grade and linked status.' });
  }

  try {
    const scope = { _id: locationId, ...scopedStores(req.user) };
    const result = await getPg().transaction(async (trx) => {
      const grade = await trx(table).where({ grade_id: gradeId }).forUpdate().first();
      if (!grade) return { status: 404, message: 'Fuel pricing grade not found.' };
      if (linked && !grade.active) return { status: 409, message: 'Only active grades can be linked.' };
      const before = await Location.findOneAndUpdate(scope, linked
        ? { $addToSet: { availableGradeIds: gradeId } }
        : { $pull: { availableGradeIds: gradeId } },
      { projection: 'stationName site availableGradeIds' }).lean();
      if (!before) return { status: 404, message: 'Store not found in your site scope.' };
      const assigned = new Set(before.availableGradeIds ?? []);
      const wasLinked = assigned.has(gradeId);
      if (linked) assigned.add(gradeId);
      else assigned.delete(gradeId);
      return { status: 200, store: { ...before, availableGradeIds: [...assigned] }, wasLinked };
    });
    if (!result.store) return res.status(result.status).json({ message: result.message });
    await logChange(req, {
      action: 'update', resourceType: 'location', resourceId: locationId,
      resourceLabel: result.store.stationName,
      before: { gradeId, linked: result.wasLinked }, after: { gradeId, linked },
      success: true, statusCode: 200, source: 'fuel-pricing-grades',
      method: req.method, path: req.originalUrl,
    });
    res.json(result.store);
  } catch (error) {
    handleError(res, error);
  }
});

router.post('/', manageGrades, async (req, res) => {
  const values = parseGradeFields(req.body ?? {});
  if (!values?.name || !values.short_name || !values.color) {
    return res.status(400).json({ message: 'Provide a valid name, shortName and hex color using editable fields only.' });
  }

  try {
    const [row] = await getPg()(table).insert(values).returning('*');
    const grade = toGrade(row);
    await auditGrade(req, 'create', 201, null, grade);
    res.status(201).json(grade);
  } catch (error) {
    handleError(res, error);
  }
});

router.patch('/:gradeId', manageGrades, async (req, res) => {
  const { gradeId } = req.params;
  const values = parseGradeFields(req.body ?? {});
  if (!validGradeId(gradeId) || !values || !Object.keys(values).length) {
    return res.status(400).json({ message: 'Provide valid editable fields. The gradeId is permanent.' });
  }

  try {
    const db = getPg();
    const updated = await db.transaction(async (trx) => {
      const before = await trx(table).where({ grade_id: gradeId }).forUpdate().first();
      if (!before) return null;
      const [after] = await trx(table).where({ grade_id: gradeId })
        .update({ ...values, updated_at: trx.fn.now() }).returning('*');
      // Sharing the grade row lock with assignment prevents a concurrent relink.
      if (values.active === false) {
        await Location.updateMany({ availableGradeIds: gradeId }, { $pull: { availableGradeIds: gradeId } });
      }
      return { before: toGrade(before), after: toGrade(after) };
    });
    if (!updated) return res.status(404).json({ message: 'Fuel pricing grade not found.' });

    await auditGrade(req, 'update', 200, updated.before, updated.after);
    res.json(updated.after);
  } catch (error) {
    handleError(res, error);
  }
});

module.exports = router;
