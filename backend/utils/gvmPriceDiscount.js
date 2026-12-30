const TWO_CENT_DISCOUNT_START = "2026-12-17 00:00:00";

function getGvmPriceDiscount(gradeLabel, effectiveAtValue) {
  // GVM's YYYY-MM-DD HH:mm:ss value is already in the site's local time.
  if (effectiveAtValue >= TWO_CENT_DISCOUNT_START) return 0.02;

  // Before then Dyed Diesel was posted at the Hub price.
  return gradeLabel === "Dyed Diesel" ? 0 : 0.01;
}

module.exports = { getGvmPriceDiscount };
