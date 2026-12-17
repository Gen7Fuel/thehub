const mongoose = require("mongoose");

const gvmStatusChangeSchema = new mongoose.Schema({
  requestId: String,
  jobId: String,
  runId: String,
  cardHash: String,
  requestedStatus: { type: String, enum: ['active', 'inactive'] },
  requestedBy: String,
  requestedAt: Date,
  queuedAt: Date,
  state: { type: String, enum: ['queued', 'running', 'verified', 'needs_verification', 'failed'] },
  writeAttemptedAt: Date,
  verifiedAt: Date,
  observedStatus: { type: String, enum: ['active', 'inactive'] },
  message: String,
}, { _id: false });
/**
 * Fleet Schema
 * Represents a fleet card and its associated driver and customer information.
 * Each document corresponds to a unique fleet card.
 */
const fleetSchema = new mongoose.Schema({
  fleetCardNumber: { type: String, required: true, unique: true }, // Unique fleet card number
  driverName: { type: String, required: false },                   // Name of the driver (optional)
  customerName: { type: String, required: true },                  // Name of the customer
  customerId: { type: String, required: false },                   // Customer ID (optional)
  vehicleMakeModel: { type: String, required: false },             // Vehicle make and model (optional)
  customerEmail: { type: String, required: false },                // Customer email (optional)
  signature: { type: String, required: false },                    // Base64-encoded signature (optional)
  status: {
    type: String,
    enum: ['active', 'inactive', 'lost', 'stolen', 'cancelled'],
    default: 'active',
  },
  gvmStatusChange: { type: gvmStatusChangeSchema, select: false },
  numberPlate: { type: String, default: '' },
  notes:       { type: String, default: '' },
  site:        { type: String, default: '' },
});

// Export the Fleet model based on the schema
module.exports = mongoose.model("Fleet", fleetSchema);
