function fleetCardCheckResult(card, { includeCard = true } = {}) {
  if (!card) return { valid: false, reason: 'not_found' };
  return {
    valid: card.status === 'active',
    status: card.status,
    reason: card.status,
    ...(includeCard && { card: {
      fleetCardNumber: card.fleetCardNumber,
      customerName: card.customerName,
      driverName: card.driverName,
      vehicleMakeModel: card.vehicleMakeModel,
      numberPlate: card.numberPlate,
    } }),
  };
}

module.exports = { fleetCardCheckResult };
