import { useEffect, useState, useCallback, useMemo } from 'react';
import { fuelPricingService } from '@/api/fuel-pricing/fuel-pricing.service';
import { getSocket } from "@/lib/websocket";
import { useAuth } from "@/context/AuthContext";
import type { FuelTickerStation } from "@/api/fuel-pricing/fuel-pricing.types";
import { compareFuelTickerGrades } from "@/lib/fuelPriceDisplay";

export default function FuelPriceTicker() {
  const [allTickerData, setAllTickerData] = useState<FuelTickerStation[]>([]);
  const { user } = useAuth();

  const fetchTickerData = useCallback(async () => {
    try {
      const data = await fuelPricingService.getTicker<FuelTickerStation[]>();
      setAllTickerData(data || []);
    } catch (err) {
      console.error("Failed fetching pricing ticker:", err);
    }
  }, []);

  useEffect(() => {
    fetchTickerData();
    const interval = setInterval(fetchTickerData, 2 * 60 * 1000);
    return () => clearInterval(interval);
  }, [fetchTickerData]);

  useEffect(() => {
    const socket = getSocket();
    socket.on("retail-price-published", fetchTickerData);
    return () => {
      socket.off("retail-price-published", fetchTickerData);
    };
  }, [fetchTickerData]);

  const permittedTickerData = useMemo(() => {
    const siteAccess = user?.access?.site_access || {};
    return allTickerData.filter((station) => siteAccess[station.site ?? station.stationName] === true);
  }, [allTickerData, user]);

  // 🚀 DYNAMIC SPEED LOGIC
  // Calculates marquee duration based on site volume to maintain readable scrolling velocity
  const dynamicAnimationDuration = useMemo(() => {
    const storeCount = permittedTickerData.length;
    if (storeCount === 0) return '0s';

    const BASE_DURATION = 15;      // Base minimum duration (seconds)
    const SECONDS_PER_STORE = 15;  // Duration added per store entry

    const totalSeconds = BASE_DURATION + (storeCount * SECONDS_PER_STORE);
    return `${totalSeconds}s`;
  }, [permittedTickerData.length]);

  if (!permittedTickerData || permittedTickerData.length === 0) return null;

  return (
    /* 
      The layout uses a twin-track layout pattern inside an overflow-hidden wrapper.
      This allows track 1 and track 2 to seamlessly append each other with no gaps or dead loops.
    */
    <div className="w-full overflow-hidden bg-slate-50 border-b border-slate-200 py-2 relative z-25 flex">
      <div 
        className="flex w-max animate-marquee pause-on-hover select-none items-center"
        style={{ animationDuration: dynamicAnimationDuration }}
      >
        <TickerLayoutContent data={permittedTickerData} />
        <TickerLayoutContent data={permittedTickerData} />
      </div>
    </div>
  );
}
// export default function FuelPriceTicker() {
//   const [allTickerData, setAllTickerData] = useState<TickerStationRecord[]>([]);
//   const { user } = useAuth();

//   const fetchTickerData = useCallback(async () => {
//     try {
//       const token = localStorage.getItem('token');
//       const { data } = await axios.get('/api/fuel-pricing/prices-ticker', {
//         headers: { Authorization: `Bearer ${token || ''}` }
//       });
//       setAllTickerData(data || []);
//     } catch (err) {
//       console.error("Failed fetching pricing ticker:", err);
//     }
//   }, []);

//   useEffect(() => {
//     fetchTickerData();
//     const interval = setInterval(fetchTickerData, 2 * 60 * 1000);
//     return () => clearInterval(interval);
//   }, [fetchTickerData]);

//   useEffect(() => {
//     const socket = getSocket();
//     socket.on("retail-price-published", () => {
//       fetchTickerData();
//     });
//     return () => {
//       socket.off("retail-price-published");
//     };
//   }, [fetchTickerData]);

//   const permittedTickerData = useMemo(() => {
//     const siteAccess = user?.access?.site_access || {};
//     return allTickerData.filter((station) => siteAccess[station.site ?? station.stationName] === true);
//   }, [allTickerData, user]);

//   if (!permittedTickerData || permittedTickerData.length === 0) return null;

//   return (
//     /* 
//       The layout uses a twin-track layout pattern inside an overflow-hidden wrapper.
//       This allows track 1 and track 2 to seamlessly append each other with no gaps or dead loops.
//     */
//     <div className="w-full overflow-hidden bg-slate-50 border-b border-slate-200 py-2 relative z-25 flex">
//       <div 
//         className="flex w-max animate-marquee pause-on-hover select-none items-center"
//         style={{ animationDuration: '75s' }} // Consistent, highly readable crawling velocity
//       >
//         <TickerLayoutContent data={permittedTickerData} />
//         <TickerLayoutContent data={permittedTickerData} />
//       </div>
//     </div>
//   );
// }

function TickerLayoutContent({ data }: { data: FuelTickerStation[] }) {
  return (
    // Clean, streamlined flow with equal spacing padding limits
    <div className="flex items-center gap-12 px-6 shrink-0 text-slate-600">
      {data.map((station, sIdx) => {
        
        const sortedGrades = [...station.grades].sort(compareFuelTickerGrades);

        return (
          <div key={`${station.site ?? station.stationName}-${sIdx}`} className="flex items-center gap-5">

            {/* Professional Station Identity Tag */}
            <div className="flex items-center gap-1 text-xs font-bold text-slate-800 tracking-tight shrink-0">
              <span className="text-slate-400 text-xs">🏢</span>
              <span className="uppercase font-mono tracking-wide">{station.site ?? station.stationName}</span>
            </div>
            
            {/* Sequential Pricing Streams */}
            <div className="flex items-center gap-4 border-l border-slate-200/80 pl-4">
              {sortedGrades.map((item) => (
                <div
                  key={item.gradeId ?? item.grade}
                  className="flex items-center gap-1.5 shrink-0 border-l-2 border-slate-400 py-0.5 pl-1.5 text-xs"
                  style={item.color ? { borderLeftColor: item.color } : undefined}
                >
                  <span className="font-medium text-slate-400">{item.grade}</span>
                  <span className="font-mono font-bold text-slate-900 text-[13px]">
                    ${Number(item.price).toFixed(3)}
                  </span>
                </div>
              ))}
            </div>

            {/* Splitter Icon node */}
            <span className="text-slate-300 select-none text-xs font-light">•</span>
          </div>
        );
      })}
    </div>
  );
}
