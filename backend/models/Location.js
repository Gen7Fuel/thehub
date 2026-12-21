const mongoose = require("mongoose");
const { attachSiteAlias } = require("../utils/attachSiteAlias");

// Sub-schema for individual daily operating hours
const dayHoursSchema = new mongoose.Schema(
  {
    isClosed: { type: Boolean, default: false },
    open: { type: String, default: "06:00" }, // 24-hour HH:mm string format
    close: { type: String, default: "22:00" }, // 24-hour HH:mm string format
  },
  { _id: false }
);

// Define a clean sub-schema for granular device control
const pushoverDeviceSchema = new mongoose.Schema({
  deviceName: { type: String, required: true },
  notificationEnabled: { type: Boolean, default: true },
});

// Sub-schema for a physical register/till at a site. Drives the PO create
// form's per-site Register selector (frontend/src/routes/_navbarLayout/po/index.tsx) —
// only shown once a site has 2+ of these configured.
const registerSchema = new mongoose.Schema({
  number: { type: String, required: true },
});

const locationSchema = new mongoose.Schema({
  type: { type: String, required: true },
  stationName: { type: String, required: true },
  site: { type: String },
  legalName: { type: String, required: true },
  INDNumber: { type: String, required: true, unique: true },
  kardpollCode: { type: String, required: false },
  csoCode: { type: String, required: true, unique: true },
  timezone: { type: String, required: true },
  email: { type: String, required: true },
  managerEmails: [{ type: String }],
  managerCode: { type: Number, required: true },
  sellsLottery: { type: Boolean, default: false },
  chickenDelightSection: { type: Boolean, default: false },
  safeMaxBalance: { type: Number, default: 25000 },
  fuelStationNumber: { type: String, unique: true },
  fuelCustomerName: { type: String },
  address: { type: String },
  province: { type: String, required: true },
  defaultFuelRack: { type: mongoose.Schema.Types.ObjectId, ref: "FuelRack" },
  defaultFuelCarrier: { type: mongoose.Schema.Types.ObjectId, ref: "FuelCarrier" },
  // Legacy grade-name list. Pricing grade IDs are stored in availableGradeIds.
  availableGrades: [{ type: String, default: [] }],
  availableGradeIds: [{ type: String, match: /^[A-Z0-9]+(?:-[A-Z0-9]+)*$/, maxlength: 32 }],
  gasBuddyStationId: { type: String, required: false },
  // Must exactly match this site's option text in GVM Unifi's pricing-modal
  // location dropdown (https://live.gvmunifi.com/pricing) — GVM's dropdown
  // doesn't expose a separate stable ID the way GasBuddy's stationId does.
  gvmLocationName: { type: String, required: false },
  // Whether this site has access to bank statements. True for every site except
  // those switched off (see manual/backfill-bank-stmt-access.js for the initial set).
  bankStmtAccess: { type: Boolean, default: true },
  // Key of this site's entity in Sage Intacct (company-config/entity). Already
  // set on existing documents and read by Desk via /api/locations.
  sageEntityKey: { type: String, trim: true, maxlength: 64 },
  sageEntityId: { type: String, trim: true, maxlength: 64, select: false },
  fuelInvoiceShipToName: { type: String, trim: true, maxlength: 150, select: false },
  fuelInvoiceCustomerId: { type: String, trim: true, maxlength: 64, select: false },

  // --- Pushover Core Extensions ---
  pushOverUserKey: { type: String, default: null },
  devices: [pushoverDeviceSchema],

  // --- Registers/Tills ---
  registers: [registerSchema],

  // --- Flexible Operating Hours Extension ---
  storeHours: {
    monday: { type: dayHoursSchema, default: () => ({}) },
    tuesday: { type: dayHoursSchema, default: () => ({}) },
    wednesday: { type: dayHoursSchema, default: () => ({}) },
    thursday: { type: dayHoursSchema, default: () => ({}) },
    friday: { type: dayHoursSchema, default: () => ({}) },
    saturday: { type: dayHoursSchema, default: () => ({}) },
    sunday: { type: dayHoursSchema, default: () => ({}) },
  },
});

attachSiteAlias(locationSchema, "stationName");

module.exports = mongoose.model("Location", locationSchema);
