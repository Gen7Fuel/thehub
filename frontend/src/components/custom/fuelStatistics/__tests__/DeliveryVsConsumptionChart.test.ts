import { cleanup, render } from "@testing-library/react";
import { Children, cloneElement, createElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from "react";
import { Tooltip, type TooltipProps } from "recharts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { DeliveryVsConsumptionChart, shouldIncludeSalesGrade } from "../DeliveryVsConsumptionChart";

const { lineChart } = vi.hoisted(() => ({
  lineChart: vi.fn((_props: { data: unknown[]; children?: ReactNode }): ReactNode => null),
}));
vi.mock("recharts", async (importOriginal) => ({
  ...await importOriginal<typeof import("recharts")>(),
  ResponsiveContainer: ({ children }: { children: ReactNode }) => children,
  LineChart: lineChart,
}));

afterEach(() => {
  cleanup();
  lineChart.mockClear();
});

describe("shouldIncludeSalesGrade", () => {
  it("uses regular tank sales when E15 is selected", () => {
    expect(shouldIncludeSalesGrade("Regular", ["E15"])).toBe(true);
  });

  it("does not double represent E15 as a separate sales grade", () => {
    expect(shouldIncludeSalesGrade("E15", ["E15"])).toBe(true);
  });

  it("keeps all other grade matching exact", () => {
    expect(shouldIncludeSalesGrade("Premium", ["E15"])).toBe(false);
    expect(shouldIncludeSalesGrade("Diesel", ["Diesel"])).toBe(true);
  });
});

it("joins and recolors forecast volumes across month-end and preserves grade filters", async () => {
  const forecastDays = ["2026-12-29", "2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02", "2027-01-03", "2027-01-04"]
    .map(date => ({
      date,
      estimatedSales: [{ grade: "Regular", volume: 120 }, { grade: "Premium", volume: 9 }],
      upcomingOrders: [{ grade: "E15", volume: 600 }, { grade: "Regular", volume: 80 }],
    }));
  const props = {
    orders: [{ _id: "one", currentStatus: "Delivered", estimatedDeliveryDate: "2026-12-28", items: [{ grade: "E15", ltrs: 500 }] }],
    sales: [{ date: "2026-12-28", salesData: [{ grade: "Regular", volume: 100 }] }],
    selectedGrades: ["E15"],
    fromMonth: "2026-11-01",
    toMonth: "2026-12-01",
    businessDate: "2026-12-29",
    forecastDays,
  };
  const view = render(createElement(DeliveryVsConsumptionChart, props));
  expect(lineChart.mock.lastCall?.[0].data).toEqual(expect.arrayContaining([
      { dateStr: "2026-12-28", orderLtrs: 500, salesLtrs: 100 },
      { dateStr: "2026-12-29", isForecast: true, salesLtrs: 120, orderLtrs: 600 },
      { dateStr: "2027-01-04", isForecast: true, salesLtrs: 120, orderLtrs: 600 },
  ]));
  expect(view.getByText("500 L")).toBeInTheDocument();
  expect(view.getByText("100 L")).toBeInTheDocument();

  const tooltip = Children.toArray(lineChart.mock.lastCall?.[0].children)
    .find((child): child is ReactElement<TooltipProps<number, string>> =>
      isValidElement<TooltipProps<number, string>>(child) && child.type === Tooltip);
  const content = tooltip?.props.content;
  if (!isValidElement<TooltipProps<number, string>>(content)) throw new Error("Expected custom tooltip content");
  for (const [isForecast, orderText, orderColor, salesText, salesColor] of [
    [false, "Delivered Fuel: 500 L", "#10b981", "Actual Sales: 100 L", "#6366f1"],
    [true, "Upcoming Orders: 500 L", "#b45309", "Est. Sales: 100 L", "#a21caf"],
  ] as const) {
    const hover = render(cloneElement(content, {
      active: true,
      label: isForecast ? "2026-12-29" : "2026-12-28",
      payload: [
        { dataKey: "orderLtrs", value: 500, payload: { isForecast } },
        { dataKey: "salesLtrs", value: 100, payload: { isForecast } },
      ],
    }));
    expect(hover.getByText(orderText)).toHaveStyle({ color: orderColor });
    expect(hover.getByText(salesText)).toHaveStyle({ color: salesColor });
    hover.unmount();
  }

  const { LineChart } = await vi.importActual<typeof import("recharts")>("recharts");
  lineChart.mockImplementationOnce(chartProps => createElement(LineChart, {
    ...chartProps as ComponentProps<typeof LineChart>,
    width: 800,
    height: 260,
  }));
  view.rerender(createElement(DeliveryVsConsumptionChart, props));
  const legend = view.getByRole("list", { name: "Chart legend" });
  expect(Array.from(legend.querySelectorAll("li"), item => item.textContent))
    .toEqual(["Actual Sales", "Est. Sales", "Delivered Fuel", "Upcoming Orders"]);
  expect(Array.from(legend.querySelectorAll("span"), swatch => swatch.style.backgroundColor))
    .toEqual(["rgb(99, 102, 241)", "rgb(162, 28, 175)", "rgb(16, 185, 129)", "rgb(180, 83, 9)"]);
  const gradients = Array.from(view.container.querySelectorAll("linearGradient"));
  expect(gradients.map(gradient => Array.from(gradient.querySelectorAll("stop"), stop => stop.getAttribute("stop-color"))))
    .toEqual([["#10b981", "#b45309"], ["#6366f1", "#a21caf"]]);
  for (const gradient of gradients) {
    const offsets = Array.from(gradient.querySelectorAll("stop"), stop => Number(stop.getAttribute("offset")));
    expect(offsets[0]).toBeGreaterThan(0);
    expect(offsets[0]).toBeLessThan(1);
    expect(offsets[0]).toBe(offsets[1]);
    expect(view.container.querySelector(`path[stroke^="url(#${gradient.id})"]`)).toBeInTheDocument();
  }

  view.rerender(createElement(DeliveryVsConsumptionChart, { ...props, toMonth: "2026-11-01" }));
  const pastPoints = lineChart.mock.lastCall?.[0].data;
  expect(pastPoints).toContainEqual({ dateStr: "2026-11-30", orderLtrs: 0, salesLtrs: 0 });
  expect(pastPoints).not.toContainEqual(expect.objectContaining({ isForecast: true }));
});
