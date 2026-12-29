import { useId, useMemo } from "react";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ReferenceArea,
  Customized,
  type TooltipProps,
} from "recharts";
import {
  parseISO,
  eachDayOfInterval,
  startOfMonth,
  endOfMonth,
  format,
} from "date-fns";

export interface RawOrder {
  _id: string;
  currentStatus: string;
  estimatedDeliveryDate: string;
  items: { grade: string; ltrs: number }[];
}

export interface DailySalesRecord {
  date: string;
  salesData: { grade: string; volume: number }[];
}

export interface ConsumptionForecastDay {
  date: string;
  estimatedSales: DailySalesRecord["salesData"];
  upcomingOrders: DailySalesRecord["salesData"];
}

interface DeliveryVsConsumptionChartProps {
  orders: RawOrder[];
  sales: DailySalesRecord[];
  selectedGrades: string[];
  fromMonth: string;
  toMonth: string;
  businessDate?: string;
  forecastDays?: ConsumptionForecastDay[];
  isLoading?: boolean;
}

const ACTUAL_SALES = { label: "Actual Sales", color: "#6366f1" };
const ESTIMATED_SALES = { label: "Est. Sales", color: "#a21caf" };
const DELIVERED_FUEL = { label: "Delivered Fuel", color: "#10b981" };
const UPCOMING_ORDERS = { label: "Upcoming Orders", color: "#b45309" };

function ConsumptionTooltip({ active, label, payload }: TooltipProps<number, string>) {
  if (!active || !payload?.length || typeof label !== "string") return null;

  return (
    <div className="rounded-xl border border-slate-200 bg-white px-3.5 py-2.5 shadow-lg">
      <p className="mb-1.5 text-xs font-extrabold text-slate-900">{format(parseISO(label), "MMM d, yyyy")}</p>
      <ul className="space-y-1 text-[11px] font-bold">
        {payload.map(({ dataKey, value, payload: point }) => {
          if (value == null || (dataKey !== "salesLtrs" && dataKey !== "orderLtrs")) return null;
          const series = dataKey === "salesLtrs"
            ? (point?.isForecast ? ESTIMATED_SALES : ACTUAL_SALES)
            : (point?.isForecast ? UPCOMING_ORDERS : DELIVERED_FUEL);
          return (
            <li key={dataKey} style={{ color: series.color }}>
              {series.label}: {value.toLocaleString(undefined, { maximumFractionDigits: 2 })} L
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ForecastLineColors({ forecastStart, orderId, salesId, offset, xAxisMap }: {
  forecastStart: string;
  orderId: string;
  salesId: string;
  offset?: { left: number; width: number };
  xAxisMap?: Record<string, { scale?: (date: string) => number }>;
}) {
  const startX = xAxisMap?.[0]?.scale?.(forecastStart);
  if (!offset || offset.width <= 0 || startX == null) return null;
  const boundary = Math.max(0, Math.min(1, (startX - offset.left) / offset.width));

  return (
    <defs>
      {[
        { id: orderId, actual: DELIVERED_FUEL.color, forecast: UPCOMING_ORDERS.color },
        { id: salesId, actual: ACTUAL_SALES.color, forecast: ESTIMATED_SALES.color },
      ].map(({ id, actual, forecast }) => (
        <linearGradient key={id} id={id} gradientUnits="userSpaceOnUse"
          x1={offset.left} x2={offset.left + offset.width} y1={0} y2={0}>
          <stop offset={boundary} stopColor={actual} />
          <stop offset={boundary} stopColor={forecast} />
        </linearGradient>
      ))}
    </defs>
  );
}

export function shouldIncludeSalesGrade(
  salesGrade: string,
  selectedGrades: string[],
) {
  if (salesGrade === "Regular" && selectedGrades.includes("E15")) {
    return true;
  }

  return selectedGrades.includes(salesGrade);
}

export function DeliveryVsConsumptionChart({
  orders,
  sales,
  selectedGrades,
  fromMonth,
  toMonth,
  businessDate,
  forecastDays,
  isLoading = false,
}: DeliveryVsConsumptionChartProps) {
  const gradientId = useId().replace(/:/g, "");
  const orderGradientId = `${gradientId}-orders`;
  const salesGradientId = `${gradientId}-sales`;
  const { chartData, totals } = useMemo(() => {
    if (!fromMonth || !toMonth)
      return { chartData: [], totals: { delivered: 0, sales: 0 } };

    const start = startOfMonth(parseISO(fromMonth));
    const rawEnd = endOfMonth(parseISO(toMonth));
    const today = businessDate ?? format(new Date(), "yyyy-MM-dd");

    const allDaysInInterval = eachDayOfInterval({ start, end: rawEnd });
    // Filter so that only days strictly before today are kept (up to yesterday)
    const validDays = allDaysInInterval.filter((day) => format(day, "yyyy-MM-dd") < today);
    const dailyMap = new Map<
      string,
      {
        dateStr: string;
        orderLtrs: number;
        salesLtrs: number;
        isForecast?: true;
      }
    >();

    validDays.forEach((day) => {
      const dateKey = format(day, "yyyy-MM-dd");
      dailyMap.set(dateKey, {
        dateStr: dateKey,
        orderLtrs: 0,
        salesLtrs: 0,
      });
    });

    let totalDelivered = 0;
    let totalSales = 0;

    (orders || []).forEach((order) => {
      if (order.currentStatus !== "Delivered" || !order.estimatedDeliveryDate)
        return;

      const dateKey = format(
        parseISO(order.estimatedDeliveryDate),
        "yyyy-MM-dd",
      );
      const targetDay = dailyMap.get(dateKey);
      if (!targetDay) return;

      (order.items || []).forEach((item) => {
        if (!selectedGrades.includes(item.grade)) return;
        const volume = Number(item.ltrs) || 0;
        targetDay.orderLtrs += volume;
        totalDelivered += volume;
      });
    });

    (sales || []).forEach((record) => {
      const dateKey = record.date;
      const targetDay = dailyMap.get(dateKey);
      if (!targetDay) return;

      (record.salesData || []).forEach((item) => {
        if (!shouldIncludeSalesGrade(item.grade, selectedGrades)) return;
        const volume = Number(item.volume) || 0;
        targetDay.salesLtrs += volume;
        totalSales += volume;
      });
    });

    if (toMonth.slice(0, 7) === today.slice(0, 7)) {
      for (const day of forecastDays ?? []) {
        dailyMap.set(day.date, {
          dateStr: day.date,
          isForecast: true,
          salesLtrs: day.estimatedSales
            .filter(({ grade }) => shouldIncludeSalesGrade(grade, selectedGrades))
            .reduce((total, { volume }) => total + volume, 0),
          orderLtrs: day.upcomingOrders
            .filter(({ grade }) => selectedGrades.includes(grade))
            .reduce((total, { volume }) => total + volume, 0),
        });
      }
    }

    return {
      chartData: Array.from(dailyMap.values()),
      totals: { delivered: totalDelivered, sales: totalSales },
    };
  }, [orders, sales, selectedGrades, fromMonth, toMonth, businessDate, forecastDays]);
  const forecastStart = chartData.find(day => day.isForecast)?.dateStr;
  const legendItems = forecastStart
    ? [ACTUAL_SALES, ESTIMATED_SALES, DELIVERED_FUEL, UPCOMING_ORDERS]
    : [ACTUAL_SALES, DELIVERED_FUEL];

  if (isLoading) {
    return (
      <div className="w-full h-[380px] bg-white rounded-2xl border border-slate-200 p-5 flex items-center justify-center">
        <span className="text-xs font-bold text-slate-400 animate-pulse">
          Loading delivery vs. consumption trends...
        </span>
      </div>
    );
  }

  return (
    <div className="w-full h-[380px] bg-white rounded-2xl border border-slate-200 p-5 shadow-sm flex flex-col justify-between">
      {/* Header */}
      <div className="flex items-center justify-between mb-1">
        <div>
          <h2 className="text-sm font-black uppercase text-slate-800 tracking-tight">
            Delivery Pacing vs. Daily Consumption
          </h2>
          <p className="text-[11px] font-semibold text-slate-400">
            Delivered fuel and sales{forecastStart ? " with a seven-day outlook" : ""} (litres)
          </p>
        </div>

        {/* Totals Summary */}
        <div className="flex items-center gap-3">
          <div className="text-right">
            <span className="text-[10px] font-extrabold uppercase text-emerald-600 block">
              Delivered
            </span>
            <span className="text-xs font-black text-slate-800">
              {totals.delivered >= 1000
                ? `${(totals.delivered / 1000).toFixed(1)}k L`
                : `${Math.round(totals.delivered)} L`}
            </span>
          </div>
          <div className="h-5 w-[1px] bg-slate-200" />
          <div className="text-right">
            <span className="text-[10px] font-extrabold uppercase text-indigo-600 block">
              Sales Burn
            </span>
            <span className="text-xs font-black text-slate-800">
              {totals.sales >= 1000
                ? `${(totals.sales / 1000).toFixed(1)}k L`
                : `${Math.round(totals.sales)} L`}
            </span>
          </div>
        </div>
      </div>

      {/* Chart Flex Container matching Volume Pipeline */}
      <div className="w-full flex-1 min-h-0 pt-2">
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={chartData}
            margin={{ top: 5, right: 15, left: -10, bottom: 0 }}
          >
            {forecastStart && (
              <Customized component={
                <ForecastLineColors forecastStart={forecastStart} orderId={orderGradientId} salesId={salesGradientId} />
              } />
            )}
            <CartesianGrid
              strokeDasharray="3 3"
              vertical={false}
              stroke="#f1f5f9"
            />

            <XAxis
              dataKey="dateStr"
              tickFormatter={(date) => format(parseISO(date), "MMM d")}
              tickLine={false}
              axisLine={{ stroke: "#e2e8f0" }}
              tick={{ fill: "#64748b", fontSize: 10, fontWeight: 600 }}
              minTickGap={25}
            />

            <YAxis
              tickLine={false}
              axisLine={{ stroke: "#e2e8f0" }}
              tick={{ fill: "#64748b", fontSize: 10, fontWeight: 600 }}
              tickFormatter={(val) =>
                val >= 1000 ? `${(val / 1000).toFixed(0)}k` : `${val}`
              }
            />

            <Tooltip
              content={<ConsumptionTooltip />}
              cursor={{
                stroke: "#cbd5e1",
                strokeWidth: 1,
                strokeDasharray: "4 4",
              }}
            />

            <Legend
              verticalAlign="top"
              align="right"
              content={() => (
                <ul aria-label="Chart legend" className="flex flex-wrap justify-end gap-x-3 gap-y-1 pb-2.5 text-[11px] font-bold text-slate-700">
                  {legendItems.map(({ label, color }) => (
                    <li key={label} className="flex items-center gap-1.5">
                      <span aria-hidden="true" className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: color }} />
                      {label}
                    </li>
                  ))}
                </ul>
              )}
            />

            <Line
              type="monotone"
              dataKey="orderLtrs"
              name={forecastStart ? "Delivered / Upcoming Fuel" : "Delivered Fuel"}
              stroke={forecastStart ? `url(#${orderGradientId}) ${DELIVERED_FUEL.color}` : DELIVERED_FUEL.color}
              strokeWidth={2.5}
              dot={false}
              activeDot={{
                r: 5,
                stroke: "#ffffff",
                strokeWidth: 2,
              }}
            />

            <Line
              type="monotone"
              dataKey="salesLtrs"
              name="Sales"
              stroke={forecastStart ? `url(#${salesGradientId}) ${ACTUAL_SALES.color}` : ACTUAL_SALES.color}
              strokeWidth={2.5}
              strokeDasharray="4 2"
              dot={false}
              activeDot={{
                r: 5,
                stroke: "#ffffff",
                strokeWidth: 2,
              }}
            />
            {forecastStart && (
              <ReferenceArea
                x1={forecastStart}
                x2={chartData.at(-1)?.dateStr}
                fill="#fef3c7"
                fillOpacity={0.45}
                stroke="none"
              />
            )}
          </LineChart>
        </ResponsiveContainer>
      </div>
    </div>
  );
}

export default DeliveryVsConsumptionChart;
