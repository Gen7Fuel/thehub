const TWO_CENT_DISCOUNT_START = "2026-12-17 00:00:00";

function getGvmPriceDiscount(gradeLabel, effectiveAtValue) {
  if (gradeLabel === "Dyed Diesel") return 0;

  // GVM's YYYY-MM-DD HH:mm:ss value is already in the site's local time.
  return effectiveAtValue < TWO_CENT_DISCOUNT_START ? 0.01 : 0.02;
}

module.exports = { getGvmPriceDiscount };
