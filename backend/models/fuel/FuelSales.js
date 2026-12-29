const mongoose = require("mongoose");

const fuelSalesSchema = new mongoose.Schema({
  stationId: { type: mongoose.Schema.Types.ObjectId, ref: "Location", required: true },
  date: { type: Date, required: true },
  dayOfWeek: {
    type: String,
    enum: ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
  },
  // Array to support multiple grades per day
  salesData: [{
    grade: { type: String, required: true },
    volume: { type: Number, default: 0 },
    estVolume: { type: Number }
  }],
  isLive: { type: Boolean },
  lastFetchedAt: { type: Date },      // When our server last talked to Supabase
  lastTransactionAt: { type: String }   // The actual MAX(date_time) from the journal
});

// Indexing for faster lookups when calculating averages
fuelSalesSchema.index({ stationId: 1, date: -1 });

module.exports = mongoose.model("FuelSales", fuelSalesSchema);
