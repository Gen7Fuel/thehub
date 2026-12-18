const mongoose = require("mongoose");

/**
 * One request to add a fleet card in GVM from Desk. The Hub `fleets` card is only
 * created after the card has been read back from GVM, so this record is what keeps
 * track of a request while it is queued, running, or needs a human check.
 */
const GvmCardCreationSchema = new mongoose.Schema({
  requestId: { type: String, required: true, unique: true },
  jobId: { type: String, required: true },
  requestedBy: { type: String, default: "" },
  requestedAt: { type: Date, default: Date.now },
  queuedAt: { type: Date, default: Date.now },

  state: {
    type: String,
    enum: ["queued", "running", "verified", "needs_verification", "failed"],
    default: "queued",
  },
  message: { type: String, default: "" },
  runId: { type: String, default: "" },
  // Set just before Save is clicked in GVM. After this, the request is never replayed, only re-read.
  writeAttemptedAt: { type: Date, default: null },
  verifiedAt: { type: Date, default: null },
  fleetId: { type: mongoose.Schema.Types.ObjectId, default: null },

  // What AR typed in Desk
  fleetCardNumber: { type: String, required: true, index: true },
  accountName: { type: String, required: true },
  driverName: { type: String, required: true },
  cardStatus: { type: String, enum: ["active", "inactive"], default: "active" },
  // Hub-only fields: GVM does not store them
  vehicleMakeModel: { type: String, default: "" },
  numberPlate: { type: String, default: "" },
  notes: { type: String, default: "" },
});

module.exports = mongoose.model("GvmCardCreation", GvmCardCreationSchema);
