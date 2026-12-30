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

  it("discounts Dyed Diesel by two cents, with no discount before December 17", () => {
    expect(getGvmPriceDiscount("Dyed Diesel", "2026-12-16 23:59:59")).toBe(0);
    expect(getGvmPriceDiscount("Dyed Diesel", "2026-12-17 00:00:00")).toBe(0.02);
    expect(getGvmPriceDiscount("Dyed Diesel", "2026-12-30 12:00:00")).toBe(0.02);
  });
});
