import { describe, expect, it } from "vitest";
import { getGvmPriceDiscount } from "../utils/gvmPriceDiscount";

describe("GVM Unifi price discount", () => {
  it.each(["Regular Gas", "Midgrade Gas", "Premium Gas", "Diesel"])(
    "discounts %s by two cents starting at Thursday's site-local midnight",
    (grade) => {
      expect(getGvmPriceDiscount(grade, "2026-12-16 23:59:59")).toBe(0.01);
      expect(getGvmPriceDiscount(grade, "2026-12-17 00:00:00")).toBe(0.02);
      expect(getGvmPriceDiscount(grade, "2026-12-18 12:00:00")).toBe(0.02);
    },
  );

  it.each(["2026-12-16 23:59:59", "2026-12-17 00:00:00"])(
    "posts Dyed Diesel at the Hub price for %s",
    (effectiveAt) => {
      expect(getGvmPriceDiscount("Dyed Diesel", effectiveAt)).toBe(0);
    },
  );
});
