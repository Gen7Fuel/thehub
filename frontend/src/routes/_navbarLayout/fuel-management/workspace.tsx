import { useState, useMemo, useEffect, useRef } from "react";
import { createFileRoute, Link } from "@tanstack/react-router";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query"; // Recommended for fetching
import { buildFuelOrderAccessGroupId, fuelOrdersService } from '@/api/fuel-management/fuel-orders.service'
import { fuelGradeOptionsQuery, type FuelGradeOption } from '@/api/fuel-management/fuel-grades.service'
import { fuelRacksService } from '@/api/fuel-management/fuel-racks.service'
import { fuelSalesService } from '@/api/fuel-management/fuel-sales.service'
import { fuelStationTanksService } from '@/api/fuel-management/fuel-station-tanks.service'
import { fuelSuppliersService } from '@/api/fuel-management/fuel-suppliers.service'
import { FuelGradeLabel } from '@/components/custom/FuelGradeLabel'
import { sortByFuelGrade } from '@/lib/fuelGradeDisplay'
import { cn } from "@/lib/utils";
import {
  Search,
  X,
  ChevronLeft,
  ChevronRight,
  Building2,
  Settings2,
  Filter,
  History,
  ArrowRight,
  Split,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  format,
  addDays,
  isAfter,
  isValid,
  parseISO,
  startOfDay,
  subDays,
  isBefore,
} from "date-fns";
import {
  WorkspaceDatePicker,
  DatePicker,
} from "@/components/custom/datePicker";
import {
  XCircle,
  MessageSquare,
  User,
  Loader2,
  RefreshCw,
  Truck,
  Clock,
  Edit3,
  CheckCircle2,
  PackagePlus,
  AlertTriangle,
  FileText,
  Download,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
// import { Label } from "@/components/ui/label";
import {
  POPreviewDocument,
  formatPDFDate,
  getISODateOnly,
} from "@/components/custom/fuelPoPDF";
import { PDFViewer, PDFDownloadLink } from "@react-pdf/renderer";
import { formatInTimeZone, toZonedTime } from "date-fns-tz";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useAuth } from "@/context/AuthContext";

const workspaceDateFormat = "yyyy-MM-dd";

export const Route = createFileRoute(
  "/_navbarLayout/fuel-management/workspace",
)({
  validateSearch: (search: Record<string, unknown>): { date?: string } => {
    const { date } = search;
    if (typeof date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return { date: undefined };

    const parsed = parseISO(date);
    return { date: isValid(parsed) && format(parsed, workspaceDateFormat) === date ? date : undefined };
  },
  component: WorkspaceComponent,
});

interface RescheduleDialogProps {
  order: any;
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  locationId: string;
}

export const getStatusColor = (status: string) => {
  switch (status) {
    case "Created":
      return "bg-yellow-100 text-yellow-600 border-yellow-200"; // Neutral for new orders
    case "In Transit":
      return "bg-blue-100 text-blue-700 border-blue-200";
    case "Delivered":
      return "bg-green-100 text-green-700 border-green-200";
    case "Cancelled":
      return "bg-red-100 text-red-700 border-red-200";
    default:
      return "bg-slate-100 text-slate-500";
  }
};

function WorkspaceComponent() {
  const { date } = Route.useSearch();
  const navigate = Route.useNavigate();
  const selectedDate = date ? parseISO(date) : startOfDay(new Date());
  const setSelectedDate = (nextDate: Date) => {
    void navigate({
      search: (previous: Record<string, unknown>) => ({
        ...previous,
        date: format(nextDate, workspaceDateFormat),
      }),
      resetScroll: false,
    });
  };
  const { data: grades = [] } = useQuery(fuelGradeOptionsQuery);
  const [stationSearch, setStationSearch] = useState("");
  const [selectedStationIds, setSelectedStationIds] = useState<string[]>([]);
  // 1. Fetch Real Locations from your Backend
  const { data: locations = [], isLoading: isLocationsLoading } = useQuery({
    queryKey: ["all-locations"],
    queryFn: () => fuelStationTanksService.listLocations<any[]>('fuel-management.workspace', 'Fuel workspace stations viewed'),
    retry: 2,
  });

  // Fetch all racks once at the top level
  const { data: racks = [] } = useQuery({
    queryKey: ["all-racks"],
    queryFn: () => fuelRacksService.list<any[]>('fuel-management.workspace', 'Fuel racks viewed in the workspace'),
    staleTime: 5 * 60 * 1000, // Optional: Keep data fresh for 5 minutes
  });

  // Place this inside WorkspaceComponent, after the 'locations' useQuery

  const sortedSelectedStations = useMemo(() => {
    // 1. Map IDs to full objects
    const selectedLocs = selectedStationIds
      .map((id) => locations.find((l: any) => l._id === id))
      .filter(Boolean);

    // 2. Sort logic
    return [...selectedLocs].sort((a: any, b: any) => {
      const provA = (a.province || "").toUpperCase();
      const provB = (b.province || "").toUpperCase();

      // --- STEP 1: PROVINCE PRIORITY ---
      // If provinces are different, handle Ontario vs Others
      if (provA !== provB) {
        if (provA === "ON" || provA === "ONTARIO") return -1;
        if (provB === "ON" || provB === "ONTARIO") return 1;
        return provA.localeCompare(provB);
      }

      // --- STEP 2: NATURAL SELECTION ORDER ---
      // If they are in the same province, use the order of selectedStationIds
      const indexA = selectedStationIds.indexOf(a._id);
      const indexB = selectedStationIds.indexOf(b._id);

      return indexA - indexB;
    });
  }, [selectedStationIds, locations]);

  const selectedDateLabel = format(selectedDate, workspaceDateFormat);
  const orderAccessContext = useMemo(() => {
    const eligibleLocations = locations.filter((location: any) => location.tankCount > 0);
    const isAllSites = eligibleLocations.length > 0
      && eligibleLocations.every((location: any) => selectedStationIds.includes(location._id));
    const names = sortedSelectedStations.map((location: any) =>
      location.stationName || location.site || location.fuelCustomerName || location._id,
    );
    const selection = isAllSites ? "all sites" : names.join(", ");

    return {
      message: `Fuel orders viewed for ${selection} on ${selectedDateLabel}`,
      groupId: buildFuelOrderAccessGroupId(
        "fuel-management.workspace",
        selectedDateLabel,
        selectedStationIds,
      ),
    };
  }, [locations, selectedDateLabel, selectedStationIds, sortedSelectedStations]);
  const projectionAccessContext = useMemo(() => ({
    ...orderAccessContext,
    message: orderAccessContext.message.replace('Fuel orders viewed', 'Fuel tank projections viewed'),
  }), [orderAccessContext]);

  const hasInitialLoaded = useRef(false);

  useEffect(() => {
    if (locations.length > 0 && !hasInitialLoaded.current) {
      // Filter out stations with 0 tanks, then map to their IDs
      const stationsWithTanks = locations
        .filter((loc: any) => loc.tankCount > 0)
        .map((loc: any) => loc._id);

      setSelectedStationIds(stationsWithTanks);
      hasInitialLoaded.current = true;
    }
  }, [locations]);

  // Filter locations for the Dialog Search
  const filteredLocations = useMemo(() => {
    return locations.filter((loc: any) =>
      (loc.site ?? loc.stationName)
        .toLowerCase()
        .includes(stationSearch.toLowerCase()),
    );
  }, [locations, stationSearch]);

  const shiftDate = (amount: number) => {
    // Use pure local system time for the "Future" boundary
    const localToday = startOfDay(new Date());
    const maxFuture = addDays(localToday, 4);
    const newDate = addDays(selectedDate, amount);

    if (isAfter(newDate, maxFuture)) return;
    setSelectedDate(newDate);
  };

  const toggleStation = (id: string) => {
    setSelectedStationIds((prev) =>
      prev.includes(id) ? prev.filter((i) => i !== id) : [...prev, id],
    );
  };

  // 1. Bulk toggle function for convenience
  const toggleAll = () => {
    if (selectedStationIds.length === locations.length) {
      setSelectedStationIds([]); // Deselect all
    } else {
      setSelectedStationIds(locations.map((loc: any) => loc._id)); // Select all
    }
  };

  return (
    // "w-full" and no max-width ensures it hits the edges of the screen
    <div className="w-full min-h-screen bg-[#f8fafc] pb-10">
      {/* HEADER SECTION: CONTROL CENTER */}
      <div className="w-full bg-white border-b sticky top-0 z-30 shadow-sm">
        <div className="w-full px-6 py-4 flex flex-col gap-4">
          <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-6">
            {/* Left: Station Selection Logic */}
            {/* Left: Station Selection Logic */}
            <div className="flex-1 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-6">
                  {" "}
                  {/* Increased gap to separate Title and Legend */}
                  <div className="flex items-center gap-2">
                    <div className="bg-blue-600 p-1.5 rounded-lg">
                      <Building2 className="h-5 w-5 text-white" />
                    </div>
                    <h1 className="text-xl font-black tracking-tight text-slate-800 uppercase">
                      Fuel Workspace
                    </h1>
                  </div>
                  {/* --- INVENTORY LEGEND --- */}
                  <div className="hidden md:flex items-center gap-4 px-4 py-1.5 bg-slate-100/80 border border-slate-200 rounded-xl">
                    <span className="text-[10px] font-black text-slate-400 uppercase tracking-wider border-r border-slate-300 pr-4">
                      Status Legend
                    </span>

                    {/* Critical Low */}
                    <div className="flex items-center gap-1.5">
                      <div className="w-2 h-2 rounded-full bg-red-500 animate-ping" />
                      <span className="text-[10px] font-bold text-slate-600">
                        Critical Low
                      </span>
                    </div>

                    {/* Physical Overflow */}
                    <div className="flex items-center gap-1.5">
                      <div className="w-2 h-2 rounded-full bg-orange-400 border border-orange-600 animate-pulse" />
                      <span className="text-[10px] font-bold text-slate-600">
                        Overflow Risk
                      </span>
                    </div>

                    {/* Above Max */}
                    <div className="flex items-center gap-1.5">
                      <div className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                      <span className="text-[10px] font-bold text-slate-600">
                        Above Max
                      </span>
                    </div>

                    {/* Live Data Indicator */}
                    <div className="flex items-center gap-1.5 ml-2 border-l border-slate-300 pl-4">
                      <div className="w-1.5 h-1.5 rounded-full bg-blue-600" />
                      <span className="text-[10px] font-bold text-blue-600 uppercase">
                        Live Sales
                      </span>
                    </div>
                  </div>
                </div>

                <Dialog>
                  <DialogTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="border-blue-200 text-blue-700 hover:bg-blue-50 font-bold gap-2"
                    >
                      <Settings2 className="h-4 w-4" />
                      Manage Sites
                    </Button>
                  </DialogTrigger>
                  <DialogContent className="max-w-2xl">
                    <DialogHeader>
                      <DialogTitle className="flex items-center gap-2 text-2xl font-black uppercase">
                        <Filter className="h-5 w-5 text-blue-600" />
                        Authorize Sites for Workspace
                      </DialogTitle>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={toggleAll}
                        className="text-[10px] font-black uppercase tracking-tighter text-blue-600 hover:bg-blue-50"
                      >
                        {selectedStationIds.length === locations.length
                          ? "Deselect All"
                          : "Select All"}
                      </Button>
                    </DialogHeader>

                    <div className="relative my-4">
                      <Search className="absolute left-3 top-3 h-5 w-5 text-slate-400" />
                      <Input
                        placeholder="Search stations by name..."
                        className="pl-10 h-12 text-lg shadow-sm"
                        value={stationSearch}
                        onChange={(e) => setStationSearch(e.target.value)}
                      />
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-[60vh] overflow-y-auto pr-2 custom-scrollbar">
                      {filteredLocations.map((loc: any) => {
                        const hasNoTanks = loc.tankCount === 0;

                        return (
                          <div
                            key={loc._id}
                            className={`flex items-center justify-between p-4 border-2 rounded-xl cursor-pointer transition-all ${
                              selectedStationIds.includes(loc._id)
                                ? "border-blue-500 bg-blue-50/50 shadow-md"
                                : hasNoTanks
                                  ? "border-slate-50 bg-slate-50/30 opacity-60 grayscale" // Dim out empty stations
                                  : "border-slate-100 hover:border-slate-300"
                            }`}
                            onClick={() =>
                              !hasNoTanks && toggleStation(loc._id)
                            } // Prevent clicking if no tanks
                          >
                            <div className="flex flex-col">
                              <span
                                className={`font-bold ${hasNoTanks ? "text-slate-400" : "text-slate-800"}`}
                              >
                                {loc.site ?? loc.stationName}
                              </span>
                              <span className="text-[10px] text-slate-500 font-mono uppercase">
                                {loc.fuelStationNumber} • {loc.tankCount} Tanks
                              </span>
                            </div>

                            {hasNoTanks ? (
                              <span className="text-[8px] font-black uppercase text-slate-400 bg-slate-100 px-2 py-1 rounded">
                                Inactive
                              </span>
                            ) : (
                              <Checkbox
                                checked={selectedStationIds.includes(loc._id)}
                                className="h-5 w-5 border-2 rounded-md"
                              />
                            )}
                          </div>
                        );
                      })}
                    </div>
                  </DialogContent>
                </Dialog>
              </div>

              {/* Tag Cloud for Selected Stations */}
              <div className="flex flex-wrap gap-2 min-h-[54px] p-3 bg-slate-50 rounded-xl border-2 border-dashed border-slate-200 items-center">
                {selectedStationIds.length === 0 ? (
                  <span className="text-sm text-slate-400 italic px-2">
                    No stations selected. Click 'Manage Sites' to populate your
                    workspace.
                  </span>
                ) : (
                  selectedStationIds.map((id) => {
                    const loc = locations.find((l: any) => l._id === id);
                    return (
                      <div
                        key={id}
                        className="flex items-center gap-2 bg-white border-2 border-blue-100 pl-4 pr-2 py-1.5 rounded-full text-xs font-black text-blue-800 shadow-sm animate-in fade-in zoom-in duration-200"
                      >
                        {loc?.site ?? loc?.stationName}
                        <button
                          onClick={() => toggleStation(id)}
                          className="p-1 hover:bg-red-50 hover:text-red-500 rounded-full transition-colors"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Right: Date Selection Navigation */}
            <div className="flex flex-col items-center lg:items-end gap-2 shrink-0">
              <p className="text-[10px] font-black uppercase text-slate-400 tracking-[0.2em]">
                Viewing Data For
              </p>
              <div className="flex items-center gap-3 bg-white-900 p-2 rounded-2xl shadow-xl border-4">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Previous day"
                  className="text-slate-400 hover:text-white hover:bg-slate-800"
                  onClick={() => shiftDate(-1)}
                >
                  <ChevronLeft className="h-6 w-6" />
                </Button>

                <div className="flex items-center gap-2 px-2">
                  <WorkspaceDatePicker
                    date={selectedDate}
                    setDate={setSelectedDate}
                  />
                </div>

                <Button
                  variant="ghost"
                  size="icon"
                  aria-label="Next day"
                  className="text-slate-400 hover:text-white hover:bg-slate-800"
                  onClick={() => shiftDate(1)}
                >
                  <ChevronRight className="h-6 w-6" />
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* WORKSPACE STRIPS AREA */}
      {/* < div className="w-full px-0 py-0 space-y-0" >
        {
          selectedStationIds.length === 0 ? (
            <div className="w-full h-96 border-4 border-dashed rounded-3xl flex flex-col items-center justify-center text-slate-300">
              <Building2 className="h-20 w-20 mb-4 opacity-20" />
              <p className="text-xl font-bold italic opacity-30">Select stations above to begin operations</p>
            </div>
          ) : (
            selectedStationIds.map(stationId => {
              const locData = locations.find((l: any) => l._id === stationId);
              return (
                <StationStrip key={stationId} location={locData} date={selectedDate} />
              );
            })
          )
        }
      </div > */}
      {/* WORKSPACE STRIPS AREA */}
      <div className="w-full px-0 py-0 space-y-0">
        {isLocationsLoading ? (
          <div className="w-full h-96 border-4 border-dashed rounded-3xl flex flex-col items-center justify-center text-slate-300">
            <Loader2 className="h-10 w-10 mb-4 animate-spin opacity-40" />
            <p className="text-xl font-bold italic opacity-50">
              Loading workspace stations...
            </p>
          </div>
        ) : selectedStationIds.length === 0 ? (
          <div className="w-full h-96 border-4 border-dashed rounded-3xl flex flex-col items-center justify-center text-slate-300">
            <Building2 className="h-20 w-20 mb-4 opacity-20" />
            <p className="text-xl font-bold italic opacity-30">
              Select stations above to begin operations
            </p>
          </div>
        ) : (
          // Use the sorted objects here
          sortedSelectedStations.map((locData: any) => (
            <StationStrip
              key={locData._id}
              location={locData}
              date={selectedDate}
              grades={grades}
              racks={racks}
              locations={locations}
              orderAccessContext={orderAccessContext}
              projectionAccessContext={projectionAccessContext}
            />
          ))
        )}
      </div>
    </div>
  );
}

function StationStrip({
  location,
  date,
  grades,
  racks,
  locations,
  orderAccessContext,
  projectionAccessContext,
}: {
  location: any;
  date: Date;
  grades: readonly FuelGradeOption[];
  racks: any[];
  locations: any[];
  orderAccessContext: { message: string; groupId: string };
  projectionAccessContext: { message: string; groupId: string };
}) {
  const { user } = useAuth();
  const access = user?.access || {};
  const canEditOrderQty = access?.fuelManagement?.workspace?.editOrderQty;
  const canEditOrderMetadata =
    access?.fuelManagement?.workspace?.editOrderMetadata;
  const canUpdateOrderStatus =
    access?.fuelManagement?.workspace?.updateOrderStatus;
  const canAddOrderComments =
    access?.fuelManagement?.workspace?.viewOrderComments?.addOrderComments;
  const canViewOrderComments =
    access?.fuelManagement?.workspace?.viewOrderComments?.value;
  const canViewPo = access?.fuelManagement?.workspace?.viewPo;
  const canRescheduleOrder = access?.fuelManagement?.workspace?.rescheduleOrder;

  const [rescheduleOrder, setRescheduleOrder] = useState<any>(null);
  const [viewingCommentsOrder, setViewingCommentsOrder] = useState<any | null>(
    null,
  );
  const [updateStatusOrder, setUpdateStatusOrder] = useState<any>(null);
  const [editQtyOrder, setEditQtyOrder] = useState<any>(null);
  const [viewingPO, setViewingPO] = useState<any | null>(null);
  const [stationTime, setStationTime] = useState("");
  // State to track which order is currently being edited for logistics metadata
  const [editMetaOrder, setEditMetaOrder] = useState<any | null>(null);

  // 1. Add a state to track if we should return to status dialog after editing
  const [returnToStatus, setReturnToStatus] = useState(false);
  const [resumeStep, setResumeStep] = useState<
    "schedule" | "quantities" | "final" | null
  >(null);

  const openRescheduleFromStatus = (order: any) => {
    setReturnToStatus(true);
    setResumeStep("schedule"); // We want to go back to step 1
    setUpdateStatusOrder(null);
    setRescheduleOrder(order);
  };

  const openEditQtyFromStatus = (order: any) => {
    setReturnToStatus(true);
    setResumeStep("quantities"); // We want to go back to step 2
    setUpdateStatusOrder(null);
    setEditQtyOrder(order);
  };

  const stationTz = location.timezone || "America/Toronto";
  const selectedDateStr = format(date, workspaceDateFormat);

  const {
    data: tankResponse,
    isLoading: isTanksLoading,
    isError: isTanksError,
    isFetching: isTanksFetching,
  } = useQuery({
    queryKey: ["station-tanks", location?._id, selectedDateStr],
    queryFn: async () => {
      return fuelStationTanksService.getStationProjection<any>(
        location._id,
        selectedDateStr,
        'fuel-management.workspace',
        'fuelManagement.workspace',
        projectionAccessContext,
      );
    },
    enabled: !!location?._id,
    retry: 2,
  });

  // Use the date provided by the SERVER
  const stationTodayStr =
    tankResponse?.stationToday ||
    formatInTimeZone(new Date(), stationTz, "yyyy-MM-dd");

  // Now comparisons are relative to the SERVER clock
  const isToday = selectedDateStr === stationTodayStr;
  const isPast = stationTodayStr ? selectedDateStr < stationTodayStr : false;
  const isFuture = stationTodayStr ? selectedDateStr > stationTodayStr : false;

  const dateParam = selectedDateStr;
  // Extract data from response
  const tanks = tankResponse?.tanks || [];
  const lastTxAt = tankResponse?.lastTransaction;

  // 2. Aggregate tanks by grade (handling multiple tanks per grade)
  const gradeInventory = useMemo(() => {
    const summary: Record<string, any> = {};

    tanks.forEach((tank: any) => {
      const gradeKey = tank.grade;
      if (!summary[gradeKey]) {
        summary[gradeKey] = {
          grade: gradeKey,
          opening: 0,
          estSales: 0,
          savedEstSales: null,
          currentSales: 0,
          closing: 0,
          minLimit: 0,
          maxLimit: 0,
          totalCapacity: 0,
        };
      }
      // Summing values from the enriched backend fields
      summary[gradeKey].opening += tank.openingL || 0;
      summary[gradeKey].estSales += tank.estSalesL || 0;
      if (typeof tank.savedEstSalesL === "number") {
        summary[gradeKey].savedEstSales = (summary[gradeKey].savedEstSales ?? 0) + tank.savedEstSalesL;
      }
      summary[gradeKey].currentSales += tank.currentSalesL || 0;
      summary[gradeKey].closing += tank.closingL || 0;
      summary[gradeKey].minLimit += tank.minVolumeCapacity || 0;
      summary[gradeKey].maxLimit += tank.maxVolumeCapacity || 0;
      summary[gradeKey].totalCapacity += tank.tankCapacity || 0;
    });

    return sortByFuelGrade(Object.values(summary), grades);
  }, [tanks, grades]);

  // Fetch Orders (Your existing logic)
  const {
    data: orders = [],
    isLoading,
    isFetching,
    isError,
  } = useQuery({
    queryKey: ["workspace-orders", location?._id, dateParam], // Use dateParam
    queryFn: async () => {
      return fuelOrdersService.listWorkspace<any[]>(
        location._id,
        dateParam,
        'fuel-management.workspace',
        orderAccessContext,
      );
    },
    enabled: !!location?._id,
    retry: 2,
  });

  const getRowStatusColor = (item: any) => {
    if (isPast) return "hover:bg-slate-50/50";

    const isCriticalLow =
      item.closing <= item.minLimit || item.opening <= item.minLimit;
    const isPhysicalOverflow = item.closing > item.totalCapacity;
    const isAboveMaxLimit = item.closing > item.maxLimit;

    if (isCriticalLow) return "bg-red-50/80 hover:bg-red-100/80";
    if (isPhysicalOverflow) return "bg-orange-50/90 hover:bg-orange-100/90"; // Brighter for overflow
    if (isAboveMaxLimit) return "bg-amber-50/80 hover:bg-amber-100/80";

    return "hover:bg-slate-50/50";
  };

  const queryClient = useQueryClient();

  const syncMutation = useMutation({
    mutationFn: async () => {
      return fuelSalesService.sync(location._id, location.stationName);
    },
    onSuccess: () => {
      // Refresh the tank query to show updated currentSales and closing volumes
      queryClient.invalidateQueries({
        queryKey: ["station-tanks", location?._id],
      });
      // toast.success("Sales Synced");
    },
  });

  useEffect(() => {
    const tz = location?.timezone || "America/Toronto";

    const updateClock = () => {
      const now = new Date();
      // 'MMM do' adds the ordinal (st, nd, rd, th) for the date
      const formatted = formatInTimeZone(now, tz, "MMM do, h:mm:ss a");
      setStationTime(formatted);
    };

    updateClock();
    const timer = setInterval(updateClock, 1000);

    return () => clearInterval(timer);
  }, [location?.timezone]);

  // const today = new Date();
  // today.setHours(0, 0, 0, 0);

  // const selected = new Date(date);
  // selected.setHours(0, 0, 0, 0);

  // const isPast = selected.getTime() < today.getTime();
  // const isToday = selected.getTime() === today.getTime();
  // const isFuture = selected.getTime() > today.getTime();

  // Helper to get the YYYY-MM-DD string without timezone shifting
  // const getUTCString = (dateInput: string | Date) => {
  //   const d = new Date(dateInput);
  //   // This extracts the year, month, and day directly from the UTC values
  //   return d.toISOString().split('T')[0];
  // };

  return (
    <>
      <Card className="w-full border-2 rounded-2xl gap-0 py-0 overflow-hidden shadow-lg border-slate-200/60 hover:border-blue-300 transition-all duration-300">
        <CardContent className="p-0 flex flex-col xl:flex-row">
          {/* LEFT SIDE: STATION INFO & INVENTORY - Tightened padding and flex */}
          <div className="w-full xl:w-2/5 p-3 bg-slate-50/50 border-r border-slate-100 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-3 mb-2">
                {" "}
                {/* Reduced margin from mb-6 */}
                {/* Station Number Badge */}
                <div className="bg-white px-2 py-1 rounded-xl border-2 border-slate-100 shadow-sm font-black text-blue-700 font-mono text-lg mt-1">
                  {location?.fuelStationNumber || "00"}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex flex-col min-w-0">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <h2 className="text-xl font-black text-slate-800 leading-none tracking-tight uppercase truncate">
                          {location?.site ?? location?.stationName}
                        </h2>
                        {isPast && location?.gvmLocationName?.trim() && tankResponse?.hasCardlockSales === false && (
                          <Badge variant="outline" className="border-amber-300 bg-amber-50 text-[10px] text-amber-900">
                            Missing Cardlock sales
                          </Badge>
                        )}
                      </div>
                      <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wide truncate mt-1">
                        {location?.address}
                      </p>
                    </div>

                    {/* COMPACT LIVE STATION CLOCK & DATE */}
                    <div className="flex items-center gap-2 bg-slate-900 text-white pl-2 pr-3 py-1.5 rounded-xl shadow-lg border border-slate-800 flex-shrink-0">
                      {/* Live Ping Indicator */}
                      <div className="relative flex h-2 w-2 mr-1">
                        <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75"></span>
                        <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500"></span>
                      </div>

                      {/* Date & Time String */}
                      <div className="flex items-center gap-2">
                        <span className="text-[11px] font-black text-slate-400 uppercase tracking-widest border-r border-slate-700 pr-2">
                          Station Local
                        </span>
                        <span className="text-[12px] font-mono font-black tracking-tighter uppercase whitespace-nowrap">
                          {stationTime || "Syncing..."}
                        </span>
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              {/* INVENTORY TABLE - Compact rows */}
              <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="bg-slate-100/50 border-b border-slate-200">
                      <th className="py-1.5 px-3 text-[9px] font-black text-slate-500 uppercase">
                        Grade (Min Limit)
                      </th>
                      <th className="py-1.5 px-3 text-[9px] font-black text-slate-500 uppercase text-right">
                        {isFuture ? "Est Opening" : "Opening"} (L)
                      </th>
                      <th className="py-1.5 px-3 text-[9px] font-black text-slate-500 uppercase text-right">
                        Est. Sales (L)
                      </th>
                      {isPast && (
                        <th className="py-1.5 px-3 text-[9px] font-black text-slate-500 uppercase text-right">
                          Sales (L)
                        </th>
                      )}
                      {isToday && (
                        <th className="py-1.5 px-3 text-[9px] font-black text-slate-500 uppercase text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <div className="flex items-center gap-1">
                              <span>Current (L)</span>
                              {/* Check for the string and split by either 'T' or a space ' ' */}
                              {lastTxAt && typeof lastTxAt === "string" && (
                                <span className="text-[8px] font-bold text-blue-500 lowercase">
                                  [
                                  {lastTxAt.includes("T")
                                    ? lastTxAt.split("T")[1]?.substring(0, 5)
                                    : lastTxAt.split(" ")[1]?.substring(0, 5)}
                                  ]
                                </span>
                              )}
                            </div>
                            <button
                              onClick={(e) => {
                                e.stopPropagation();
                                syncMutation.mutate();
                              }}
                              disabled={syncMutation.isPending}
                              className="hover:text-blue-600 transition-colors disabled:opacity-50"
                            >
                              <RefreshCw
                                className={`h-2.5 w-2.5 ${syncMutation.isPending ? "animate-spin" : ""}`}
                              />
                            </button>
                          </div>
                        </th>
                      )}
                      <th className="py-1.5 px-3 text-[9px] font-black text-slate-500 uppercase text-right">
                        {isPast ? "Closing" : "Est Closing"} (L)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {isTanksLoading ? (
                      <tr>
                        <td
                          colSpan={isPast || isToday ? 5 : 4}
                          className="p-4 text-center"
                        >
                          <Loader2 className="h-4 w-4 animate-spin mx-auto text-slate-300" />
                        </td>
                      </tr>
                    ) : isTanksError ? (
                      <tr>
                        <td
                          colSpan={isPast || isToday ? 5 : 4}
                          className="p-4 text-center text-[10px] font-bold uppercase text-red-400"
                        >
                          Unable to load tank data
                        </td>
                      </tr>
                    ) : (
                      gradeInventory.map((item: any) => {
                        const rowColorClass = getRowStatusColor(item);

                        // Status Flags
                        const isLow = !isPast && item.closing <= item.minLimit;
                        const isOverflow =
                          !isPast && item.closing > item.totalCapacity;
                        const isWarning =
                          !isPast &&
                          item.closing > item.maxLimit &&
                          !isOverflow;

                        return (
                          <tr
                            key={item.grade}
                            className={`${rowColorClass} transition-colors`}
                          >
                            <td className="py-1.5 px-3 flex items-center gap-2">
                              <FuelGradeLabel grade={item.grade} grades={grades} tank />

                              {/* Added Min Limit in brackets */}
                              {item.minLimit !== undefined && (
                                <span className="text-[9px] font-bold text-slate-400 font-mono">
                                  ({item.minLimit.toLocaleString()} L)
                                </span>
                              )}

                              {/* ALERT DOTS */}
                              {isLow && (
                                <div
                                  className="w-2 h-2 rounded-full bg-red-500 animate-ping"
                                  title="Low Inventory"
                                />
                              )}
                              {isOverflow && (
                                <div
                                  className="w-2 h-2 rounded-full bg-orange-400 animate-pulse border border-orange-600"
                                  title="Physical Overflow Warning"
                                />
                              )}
                              {isWarning && (
                                <div
                                  className="w-1.5 h-1.5 rounded-full bg-amber-400"
                                  title="Above Max Limit"
                                />
                              )}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono text-[11px] font-bold text-slate-600">
                              {item.opening.toLocaleString()}
                            </td>

                            <td className="py-1.5 px-3 text-right font-mono text-[11px] font-bold text-slate-400">
                              {isPast
                                ? item.savedEstSales?.toLocaleString(undefined, { maximumFractionDigits: 0 }) ?? "—"
                                : item.estSales.toLocaleString(undefined, { maximumFractionDigits: 0 })}
                            </td>

                            {isPast && (
                              <td className="py-1.5 px-3 text-right font-mono text-[11px] font-bold text-slate-600">
                                {item.estSales.toLocaleString()}
                              </td>
                            )}
                            {isToday && (
                              <td className="py-1.5 px-3 text-right font-mono text-[11px] font-bold text-blue-600">
                                {item.currentSales.toLocaleString()}
                              </td>
                            )}

                            <td
                              className={`py-1.5 px-3 text-right font-mono text-[11px] font-black 
                            ${isLow ? "text-red-600" : isOverflow ? "text-yellow-700" : "text-slate-800"}`}
                            >
                              {item.closing.toLocaleString()}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* VIEW VOLUME ANALYSIS BUTTON - Compact margin */}
            <div className="mt-2">
              <Button
                variant="outline"
                size="sm" // Added small size
                className="w-full border-dashed border-2 text-blue-600 font-bold hover:bg-blue-50 transition-all text-xs h-9"
                asChild
              >
                <Link
                  to="/fuel-management/volume"
                  search={{ site: location?.site ?? location?.stationName }}
                >
                  View Current Tanks Volume
                </Link>
              </Button>
            </div>
          </div>

          {/* RIGHT SIDE: ORDERS SCHEDULE */}
          <div className="flex-1 p-3 bg-white border-t xl:border-t-0 xl:border-l-2 font-sans">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-2">
                <div className="p-1.5 bg-blue-50 rounded-lg">
                  <Truck className="h-5 w-5 text-blue-600" />
                </div>
                <h3 className="text-sm font-black uppercase tracking-wide text-slate-700">
                  Delivery Schedule
                </h3>
                {!isLoading && (
                  <Badge
                    variant="secondary"
                    className="rounded-full bg-slate-100 text-[10px] text-slate-500 px-2 h-5 font-bold"
                  >
                    {orders.length} LOADS
                  </Badge>
                )}
              </div>
              {(isLoading || isFetching || isTanksFetching) && (
                <Loader2 className="h-4 w-4 animate-spin text-blue-600" />
              )}
            </div>

            {/* SCROLLABLE CONTAINER START */}
            <div
              className={`space-y-2 overflow-y-auto pr-1 transition-all duration-300 ${
                orders.length > 1 ? "max-h-[240px]" : "max-h-fit"
              } scrollbar-thin scrollbar-thumb-slate-200 scrollbar-track-transparent hover:scrollbar-thumb-slate-300`}
            >
              {isLoading ? (
                [1, 2].map((i) => (
                  <div
                    key={i}
                    className="h-28 w-full bg-slate-50 animate-pulse rounded-2xl border border-slate-100"
                  />
                ))
              ) : isError ? (
                <div className="flex flex-col items-center justify-center py-12 text-red-300 border-2 border-dashed rounded-2xl bg-red-50/30">
                  <p className="font-bold italic text-sm text-red-400">
                    Unable to load orders for this date
                  </p>
                </div>
              ) : orders.length === 0 ? (
                <div className="flex flex-col items-center justify-center py-12 text-slate-300 border-2 border-dashed rounded-2xl bg-slate-50/30">
                  <p className="font-bold italic text-sm text-slate-400">
                    No orders scheduled for this date
                  </p>
                </div>
              ) : (
                orders.map((order: any) => {
                  const stationTz = location.timezone || "America/Toronto";

                  // 1. Convert DB dates to simple YYYY-MM-DD strings relative to the Station
                  const estDate = formatInTimeZone(
                    new Date(order.estimatedDeliveryDate),
                    stationTz,
                    "yyyy-MM-dd",
                  );
                  const origDate = formatInTimeZone(
                    new Date(order.originalDeliveryDate),
                    stationTz,
                    "yyyy-MM-dd",
                  );

                  // 2. Format the active 'date' prop from your page
                  const activeDateStr = format(date, "yyyy-MM-dd");

                  const isDelivered =
                    order.currentStatus === "Delivered" ||
                    order.currentStatus === "Cancelled";
                  const wasMovedFromHere =
                    origDate === activeDateStr && estDate !== activeDateStr;
                  const arrivedHereFromHistory =
                    estDate === activeDateStr && origDate !== activeDateStr;

                  // Use your formatSafeDate helper for display labels
                  const formatSafeDate = (dateInput: string | Date) => {
                    return formatInTimeZone(
                      new Date(dateInput),
                      stationTz,
                      "EEE, MMM do",
                    );
                  };

                  // --- UI Rendering follows your existing logic ---
                  if (wasMovedFromHere) {
                    return (
                      <div
                        key={order._id}
                        className="flex items-center justify-between p-3 bg-slate-50/50 border-2 border-dashed border-slate-200 rounded-xl"
                      >
                        <div className="flex items-center gap-3">
                          <div className="p-1 bg-orange-100 rounded">
                            <ArrowRight className="h-3 w-3 text-orange-600" />
                          </div>
                          <span className="font-black text-slate-500 text-sm tracking-tight">
                            {order.poNumber}
                          </span>
                          <Badge
                            className={`text-[10px] font-black uppercase px-1.5 py-0 shadow-none border opacity-60 ${getStatusColor(order.currentStatus)}`}
                          >
                            {order.currentStatus}
                          </Badge>
                          {order.splitStation && order.splitOrderPo && <SplitOrderBadge order={order} grades={grades} />}
                        </div>

                        <div className="text-[10px] font-black text-orange-600 uppercase flex items-center gap-1">
                          {/* MOVED TO <span className="underline">{format(new Date(order.estimatedDeliveryDate), 'EEE, MMM do')}</span> */}
                          MOVED TO{" "}
                          <span className="underline">
                            {formatSafeDate(order.estimatedDeliveryDate)}
                          </span>
                        </div>
                      </div>
                    );
                  }

                  // --- 2. FULL CARD VIEW (For orders actually scheduled for today) ---
                  return (
                    <div
                      key={order._id}
                      className="group border-2 border-slate-100 rounded-2xl p-2.5 flex flex-col gap-2 hover:border-blue-400 hover:shadow-md transition-all duration-300 bg-white"
                    >
                      {/* Arrived Here Indicator */}
                      {arrivedHereFromHistory && (
                        <div className="flex items-center gap-2 text-[10px] font-black text-blue-500 uppercase">
                          <History className="h-3 w-3" />
                          Originally for{" "}
                          {formatSafeDate(order.originalDeliveryDate)}
                        </div>
                      )}

                      {/* LINE 1: IDENTIFIERS & STATUS ACTIONS */}
                      <div className="flex items-center justify-between gap-4">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-black text-slate-900 text-lg tracking-tight">
                            {order.poNumber}
                          </span>
                          <Badge
                            className={`text-[12px] font-black uppercase px-2 py-0.5 shadow-none border ${getStatusColor(order.currentStatus)}`}
                          >
                            {order.currentStatus}
                          </Badge>
                          {canUpdateOrderStatus && (
                            <Button
                              variant="ghost"
                              disabled={isDelivered} // LOCKED IF DELIVERED
                              onClick={() => setUpdateStatusOrder(order)}
                              className="h-6 px-2 text-[11px] font-black uppercase text-blue-600"
                            >
                              Update Status
                            </Button>
                          )}
                          {order.splitStation && order.splitOrderPo && <SplitOrderBadge order={order} grades={grades} />}
                        </div>

                        {/* Metadata Breadcrumbs */}
                        {/* Metadata Breadcrumbs */}
                        <div className="hidden md:flex items-center gap-2">
                          <div className="flex items-center gap-2 text-[11px] font-bold text-slate-400 bg-slate-50/50 px-2 py-0.5 rounded-full border border-slate-100">
                            <span className="text-blue-500 uppercase">
                              {order.supplier?.supplierName || "No Supplier"}
                            </span>
                            <span className="text-slate-300">•</span>
                            <span className="text-blue-500 uppercase">
                              {order.rack?.rackName || "No Rack"}
                            </span>
                            <span className="text-slate-300">•</span>
                            <span className="text-blue-500 uppercase">
                              {order.rack?.rackLocation || "No Rack"}
                            </span>
                            <span className="text-slate-300">•</span>
                            <span className="text-blue-500 uppercase">
                              {order.carrier?.carrierName || "No Carrier"}
                            </span>
                          </div>

                          {/* NEW EDIT META BUTTON */}
                          {canEditOrderMetadata && (
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={isDelivered}
                              onClick={() => setEditMetaOrder(order)} // Opens the dialog by setting the order
                              className="h-6 w-6 p-0 text-slate-400 hover:text-blue-600"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </Button>
                          )}

                          {/* NEW VIEW PO BUTTON */}
                          {canViewPo && (
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setViewingPO(order)}
                              className="h-6 px-2 text-[10px] font-black uppercase text-slate-500 hover:text-blue-600 hover:bg-blue-50"
                            >
                              <FileText className="h-3 w-3 mr-1" />
                              View PO
                            </Button>
                          )}
                        </div>
                      </div>

                      {/* LINE 2: LOGISTICS & QUANTITIES */}
                      <div className="flex items-center justify-between gap-6 border-t border-slate-50 pt-2">
                        {/* LEFT: Delivery Time + Reschedule */}
                        <div className="flex items-center gap-3 min-w-fit">
                          <div className="bg-amber-100 p-1.5 rounded-lg">
                            <Clock className="h-3.5 w-3.5 text-amber-700" />
                          </div>
                          <div className="flex flex-col">
                            <div className="flex items-center gap-2">
                              <span className="font-black text-slate-700 text-[15px] tracking-tight">
                                {order.estimatedDeliveryWindow?.start} —{" "}
                                {order.estimatedDeliveryWindow?.end}
                              </span>
                              {canRescheduleOrder && (
                                <Button
                                  variant="ghost"
                                  disabled={isDelivered} // LOCKED IF DELIVERED
                                  onClick={() => setRescheduleOrder(order)}
                                  className="h-5 px-1.5 text-[11px] font-black uppercase"
                                >
                                  Reschedule
                                </Button>
                              )}

                              {/* NEW DEDICATED AUDIT THREAD ACTION - UNLOCKED FOR ANY STATUS POSITION */}
                              {canViewOrderComments && (
                                <Button
                                  variant="ghost"
                                  onClick={() => setViewingCommentsOrder(order)}
                                  className="h-5 px-1.5 text-[11px] font-black uppercase text-slate-500 hover:text-blue-600 flex items-center gap-1 bg-slate-50 hover:bg-slate-100 rounded-md"
                                >
                                  <MessageSquare className="h-3 w-3" />
                                  <span>
                                    Comments ({order.comments?.length || 0})
                                  </span>
                                </Button>
                              )}
                            </div>
                          </div>
                        </div>

                        {/* RIGHT: Fuel Qtys */}
                        <div className="flex items-center gap-2">
                          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar max-w-[500px]">
                            {sortByFuelGrade(order.items || [], grades).map((item: any) => (
                              <div
                                key={item.grade}
                                className="flex items-center gap-2 px-2 py-1 rounded-lg border border-slate-200"
                              >
                                <FuelGradeLabel grade={item.grade} grades={grades} className="text-[12px] tracking-tight" />
                                <span className="font-mono font-black text-slate-900 text-[12px]">
                                  {(item.ltrs || 0).toLocaleString()}
                                </span>
                              </div>
                            ))}
                          </div>
                          {canEditOrderQty && (
                            <Button
                              variant="outline"
                              disabled={isDelivered} // LOCKED IF DELIVERED
                              onClick={() => setEditQtyOrder(order)}
                              className="h-8 w-8 p-0"
                            >
                              <Edit3 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            {/* SCROLLABLE CONTAINER END */}
          </div>
        </CardContent>
      </Card>
      {/* RENDER THE DIALOGS IF STATE EXISTS */}
      {rescheduleOrder && (
        <RescheduleDialog
          order={rescheduleOrder}
          isOpen={!!rescheduleOrder}
          // onOpenChange={(open) => !open && setRescheduleOrder(null)}
          onOpenChange={(open) => {
            if (!open) {
              setRescheduleOrder(null);
              if (returnToStatus) {
                setUpdateStatusOrder(rescheduleOrder);
                setReturnToStatus(false); // <--- Clear it here!
              }
            }
          }}
          locationId={location._id}
        />
      )}

      {/* {updateStatusOrder && (
        <UpdateStatusDialog
          order={updateStatusOrder}
          open={!!updateStatusOrder}
          onOpenChange={(open: any) => !open && setUpdateStatusOrder(null)}
          locationId={location._id}
        />
      )} */}
      {updateStatusOrder && (
        <UpdateStatusDialog
          // CRITICAL: Find the LATEST order data from your main list/query
          // so the "Edited" values show up immediately.
          order={
            orders?.find((o: any) => o._id === updateStatusOrder._id) ||
            updateStatusOrder
          }
          open={!!updateStatusOrder}
          initialStep={resumeStep} // Pass the step we want to land on
          onOpenChange={(open: any) => {
            if (!open) {
              setUpdateStatusOrder(null);
              setReturnToStatus(false);
              setResumeStep(null);
            }
          }}
          locationId={location._id}
          onEditSchedule={openRescheduleFromStatus}
          onEditQty={openEditQtyFromStatus}
          locations={locations}
          grades={grades}
        />
      )}

      {viewingCommentsOrder && (
        <OrderCommentsDialog
          order={
            orders?.find((o: any) => o._id === viewingCommentsOrder._id) ||
            viewingCommentsOrder
          }
          open={!!viewingCommentsOrder}
          onOpenChange={(open: boolean) =>
            !open && setViewingCommentsOrder(null)
          }
          locationId={location._id}
          canAddComments={canAddOrderComments} // <--- Added permission prop
        />
      )}

      {editQtyOrder && (
        <EditQtyDialog
          order={editQtyOrder}
          grades={grades}
          open={!!editQtyOrder}
          // onOpenChange={(open: any) => !open && setEditQtyOrder(null)}
          onOpenChange={(open: any) => {
            if (!open) {
              setEditQtyOrder(null);
              if (returnToStatus) {
                setUpdateStatusOrder(editQtyOrder);
                setReturnToStatus(false); // <--- Clear it here!
              }
            }
          }}
          locationId={location._id}
        />
      )}

      {/* Logistics Metadata Editor Dialog */}
      {editMetaOrder && (
        <EditMetaDialog
          isOpen={!!editMetaOrder}
          onOpenChange={(open: boolean) => !open && setEditMetaOrder(null)}
          order={editMetaOrder}
          racks={racks} // Ensure the 'racks' list is available in the parent component
          onUpdateSuccess={() => {
            // Refresh the specific station data after a successful save
            queryClient.invalidateQueries({
              queryKey: ["workspace-orders", location._id],
            });
          }}
        />
      )}
      {/* <Dialog open={!!viewingPO} onOpenChange={(open) => !open && setViewingPO(null)}>
        <DialogContent className="max-w-5xl h-[90vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-blue-600" />
              PO Record Preview - {viewingPO?.poNumber}
            </DialogTitle>
          </DialogHeader>

          <div className="flex-1 border rounded-lg overflow-hidden bg-slate-100">
            {viewingPO && (
              <PDFViewer width="100%" height="100%" showToolbar={false}>
                <POPreviewDocument
                  data={{
                    deliveryDate: getISODateOnly(viewingPO.originalDeliveryDate),
                    poNumber: viewingPO.poNumber,
                    badgeNo: viewingPO.badgeNo || '',
                    startTime: viewingPO.originalDeliveryWindow?.start || '',
                    endTime: viewingPO.originalDeliveryWindow?.end || '',
                    items: viewingPO.items || []
                  }}
                  selectedStation={viewingPO.station}
                  carrierName={viewingPO.carrier?.carrierName}
                  rackName={viewingPO.rack?.rackName}
                  rackLocation={viewingPO.rack?.rackLocation}
                />
              </PDFViewer>
            )}
          </div>

          <DialogFooter className="flex justify-end items-center sm:justify-end gap-2">
            <Button variant="ghost" onClick={() => setViewingPO(null)}>
              Close
            </Button>

            {viewingPO && (
              <PDFDownloadLink
                document={
                  <POPreviewDocument
                    data={{
                      deliveryDate: getISODateOnly(viewingPO.originalDeliveryDate),
                      poNumber: viewingPO.poNumber,
                      badgeNo: viewingPO.badgeNo || '',
                      startTime: viewingPO.originalDeliveryWindow?.start || '',
                      endTime: viewingPO.originalDeliveryWindow?.end || '',
                      items: viewingPO.items || []
                    }}
                    selectedStation={viewingPO.station}
                    carrierName={viewingPO.carrier?.carrierName}
                    rackName={viewingPO.rack?.rackName}
                    rackLocation={viewingPO.rack?.rackLocation}
                  />
                }
                fileName={`Fuel Order Form NSP ${viewingPO?.station?.fuelCustomerName || 'Order'} ${formatPDFDate(getISODateOnly(viewingPO.originalDeliveryDate), false)}.pdf`}
              >
                {({ loading }) => (
                  <Button className="bg-blue-600 hover:bg-blue-700" disabled={loading}>
                    <Download className="h-4 w-4 mr-2" />
                    {loading ? "Preparing..." : "Download PDF"}
                  </Button>
                )}
              </PDFDownloadLink>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog> */}
      <Dialog
        open={!!viewingPO}
        onOpenChange={(open) => !open && setViewingPO(null)}
      >
        <DialogContent className="max-w-5xl h-[90vh] flex flex-col p-0">
          {" "}
          {/* p-0 to control spacing better */}
          <DialogHeader className="p-6 pb-2">
            <DialogTitle className="flex items-center gap-2">
              <FileText className="h-5 w-5 text-blue-600" />
              PO Record Preview - {viewingPO?.poNumber}
            </DialogTitle>
          </DialogHeader>
          {viewingPO &&
            (() => {
              const activeBadge = viewingPO.supplier?.supplierBadges?.find(
                (b: any) => b.badgeNumber === viewingPO.badgeNo,
              );

              const commonProps = {
                grades,
                data: {
                  deliveryDate: getISODateOnly(viewingPO.originalDeliveryDate),
                  poNumber: viewingPO.poNumber,
                  badgeNo: viewingPO.badgeNo || "",
                  startTime: viewingPO.originalDeliveryWindow?.start || "",
                  endTime: viewingPO.originalDeliveryWindow?.end || "",
                  items: viewingPO.items || [],
                },
                // We use the same fallback logic as your logs
                selectedStation: viewingPO.stationId || viewingPO.station,
                carrierName: viewingPO.carrier?.carrierName,
                rackName: viewingPO.rack?.rackName,
                rackLocation: viewingPO.rack?.rackLocation,
                carrierBookworksId: viewingPO.carrier?.carrierId,
                supplierBookworksId: activeBadge?.accountingId || "N/A",
              };

              return (
                <>
                  {/* Scrollable Area for PDF */}
                  <div className="flex-1 border-y bg-slate-100 overflow-hidden">
                    <PDFViewer
                      width="100%"
                      height="100%"
                      showToolbar={false}
                      style={{ border: "none" }}
                    >
                      <POPreviewDocument {...commonProps} />
                    </PDFViewer>
                  </div>

                  {/* Footer moved OUTSIDE the viewer container */}
                  <div className="p-4 flex justify-end items-center gap-2 bg-white">
                    <Button variant="ghost" onClick={() => setViewingPO(null)}>
                      Close
                    </Button>

                    <PDFDownloadLink
                      document={<POPreviewDocument {...commonProps} />}
                      fileName={`Fuel Order Form NSP ${commonProps.selectedStation?.fuelCustomerName || "Order"} ${formatPDFDate(getISODateOnly(viewingPO.originalDeliveryDate), false)}.pdf`}
                    >
                      {({ loading }) => (
                        <Button
                          className="bg-blue-600 hover:bg-blue-700"
                          disabled={loading}
                        >
                          <Download className="h-4 w-4 mr-2" />
                          {loading ? "Preparing..." : "Download PDF"}
                        </Button>
                      )}
                    </PDFDownloadLink>
                  </div>
                </>
              );
            })()}
        </DialogContent>
      </Dialog>
    </>
  );
}

export function RescheduleDialog({
  order,
  isOpen,
  onOpenChange,
  locationId,
}: RescheduleDialogProps) {
  const stationTz = order.station?.timezone || order.location?.timezone || "America/Toronto";

  // Helper to parse date string correctly relative to station timezone
  const getInitialDate = () => {
    if (!order?.estimatedDeliveryDate) return new Date();

    const rawDate = order.estimatedDeliveryDate;
    
    // If it's a simple YYYY-MM-DD string, parse as midnight local to station timezone
    if (typeof rawDate === "string" && rawDate.length === 10) {
      const [year, month, day] = rawDate.split("-").map(Number);
      return new Date(year, month - 1, day);
    }

    // If it's an ISO string or Date object, convert to station timezone date
    return toZonedTime(new Date(rawDate), stationTz);
  };

  const [date, setDate] = useState<Date | undefined>(getInitialDate);

  // Keep state in sync whenever a new order is opened
  useEffect(() => {
    if (isOpen) {
      setDate(getInitialDate());
      setWindow(order.estimatedDeliveryWindow || { start: "08:00", end: "12:00" });
    }
  }, [order, isOpen]);

  const [window, setWindow] = useState(
    order.estimatedDeliveryWindow || { start: "08:00", end: "12:00" },
  );

  const queryClient = useQueryClient();
  const allowedMinDate = useMemo(() => {
    const tz = order.station?.timezone || "America/Toronto";

    // 1. Get current time in the Station's Timezone
    const nowInStationTz = toZonedTime(new Date(), tz);

    // 2. Subtract 1 day and set to 00:00:00
    const yesterdayInStationTz = startOfDay(subDays(nowInStationTz, 1));

    return yesterdayInStationTz;
  }, [order.station?.timezone]);

  const mutation = useMutation({
    mutationFn: async (updateData: any) => {
      return fuelOrdersService.update(order._id, updateData, `Fuel order ${order.poNumber || order._id} reschedule requested`, 'fuelManagement.workspace.rescheduleOrder');
    },
    onSuccess: () => {
      // Refresh both orders and tanks (since est closing depends on order dates)
      queryClient.invalidateQueries({
        queryKey: ["workspace-orders", locationId],
      });
      queryClient.invalidateQueries({
        queryKey: ["station-tanks", locationId],
      });
      onOpenChange(false);
    },
  });

  const isInvalidDate = useMemo(() => {
    if (!date) return false;
    return isBefore(startOfDay(date), allowedMinDate);
  }, [date, allowedMinDate]);

  const handleConfirm = () => {
    if (!date || isInvalidDate) return;
    // Use a library like 'date-fns' or just format it manually to YYYY-MM-DD
    // This ensures we send "2026-04-25" instead of an ISO string with a timezone
    const dateString = format(date, "yyyy-MM-dd");

    // 4. Proceed with mutation if validation passes
    mutation.mutate({
      estimatedDeliveryDate: dateString, // Send the string!
      estimatedDeliveryWindow: window,
    });
  };

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[400px] font-sans">
        <DialogHeader>
          <DialogTitle className="font-black uppercase tracking-tight text-slate-800">
            Reschedule PO: {order.poNumber}
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-6 py-4">
          <div className="flex flex-col gap-2">
            <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
              Move to Date
            </label>
            <DatePicker date={date} setDate={setDate} />
            {/* 3. The Error Message */}
            {isInvalidDate && (
              <span className="text-[10px] text-red-500 font-bold uppercase mt-1 animate-in fade-in slide-in-from-top-1">
                ⚠️ Date cannot be earlier than yesterday (
                {format(allowedMinDate, "MMM do")})
              </span>
            )}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-2">
              <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
                Window Start
              </label>
              <Input
                type="time"
                className="font-bold"
                value={window.start}
                onChange={(e) =>
                  setWindow({ ...window, start: e.target.value })
                }
              />
            </div>
            <div className="flex flex-col gap-2">
              <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
                Window End
              </label>
              <Input
                type="time"
                className="font-bold"
                value={window.end}
                onChange={(e) => setWindow({ ...window, end: e.target.value })}
              />
            </div>
          </div>
        </div>

        <Button
          className="w-full font-black uppercase tracking-widest h-12 shadow-lg"
          variant={isInvalidDate ? "secondary" : "default"} // Visual cue button is disabled
          onClick={handleConfirm}
          // 4. Disable the button if the date is invalid
          disabled={mutation.isPending || !date || isInvalidDate}
        >
          {mutation.isPending ? "Updating Schedule..." : "Confirm Reschedule"}
        </Button>
      </DialogContent>
    </Dialog>
  );
}

// interface StatusDialogProps {
//   order: any;
//   open: boolean;
//   onOpenChange: (open: boolean) => void;
//   onUpdate: (newStatus: string) => void;
// }

export function SplitOrderBadge({
  order,
  grades,
  iconOnly = false,
}: {
  order: { _id: string; splitStation: string; splitOrderPo: string };
  grades: readonly FuelGradeOption[];
  iconOnly?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const details = useQuery({
    queryKey: ["fuel-order-split", order._id],
    queryFn: () => fuelOrdersService.getSplitDetails(order._id, iconOnly),
    enabled: open,
  });
  const linkedOrders = details.data ? [details.data.order, details.data.pairedOrder] : [];
  const carrier = linkedOrders.map(entry => entry.carrier?.carrierName || "—");
  const rack = linkedOrders.map(entry =>
    [entry.rack?.rackName, entry.rack?.rackLocation].filter(Boolean).join(" · ") || "—",
  );
  const logisticsLabel = (values: string[]) => values[0] === values[1]
    ? values[0]
    : linkedOrders.map((entry, index) => `${entry.poNumber} · ${values[index]}`).join(" / ");

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Badge asChild variant="outline" className={cn(
          "cursor-pointer border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100",
          iconOnly && "px-1.5",
        )}>
          <button type="button" aria-label="View split order" title="Split order">
            <Split aria-hidden="true" />
            {!iconOnly && "Split"}
          </button>
        </Badge>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Split Order</DialogTitle>
          <DialogDescription>Paired delivery to {order.splitStation} · PO {order.splitOrderPo}</DialogDescription>
        </DialogHeader>
        {details.isPending && <p role="status" className="text-sm text-muted-foreground">Loading split orders…</p>}
        {details.isError && <p role="alert" className="text-sm text-destructive">{details.error.message}</p>}
        {details.data && (
          <>
            <dl className="grid gap-2 rounded-lg bg-muted p-3 text-sm sm:grid-cols-2">
              <div><dt className="font-semibold">Carrier</dt><dd>{logisticsLabel(carrier)}</dd></div>
              <div><dt className="font-semibold">Rack</dt><dd>{logisticsLabel(rack)}</dd></div>
            </dl>
            <div className="grid gap-3 sm:grid-cols-2">
              {linkedOrders.map((entry, index) => (
                <section key={entry.poNumber} className="space-y-2 rounded-lg border p-3 text-sm">
                  <h3 className="font-semibold">{entry.station?.site || entry.station?.stationName || (index === 1 ? order.splitStation : "Selected station")}</h3>
                  <div className="flex flex-wrap items-center gap-2">
                    <span>PO {entry.poNumber}</span>
                    <Badge variant="outline" className={getStatusColor(entry.currentStatus)}>{entry.currentStatus}</Badge>
                  </div>
                  {entry.estimatedDeliveryDate && (
                    <p className="text-muted-foreground">
                      {formatInTimeZone(new Date(entry.estimatedDeliveryDate), entry.station?.timezone || "America/Toronto", "MMM d, yyyy")}
                      {entry.estimatedDeliveryWindow?.start && entry.estimatedDeliveryWindow?.end &&
                        ` · ${entry.estimatedDeliveryWindow.start}–${entry.estimatedDeliveryWindow.end}`}
                    </p>
                  )}
                  {entry.badgeNo && <p className="text-muted-foreground">Supplier badge {entry.badgeNo}</p>}
                  <ul className="space-y-1 border-t pt-2">
                    {sortByFuelGrade(entry.items, grades).map((item, itemIndex) => (
                      <li key={itemIndex} className="flex justify-between gap-2">
                        <FuelGradeLabel grade={item.grade} grades={grades} />
                        <span>{item.ltrs.toLocaleString()} L</span>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function UpdateStatusDialog({
  order,
  open,
  initialStep,
  onOpenChange,
  locationId,
  onEditSchedule,
  onEditQty,
  locations = [],
  grades,
}: any) {
  const [pendingStatus, setPendingStatus] = useState<string | null>(
    initialStep ? "Delivered" : null,
  );
  const [confirmStep, setConfirmStep] = useState<
    "schedule" | "quantities" | "final"
  >(initialStep || "schedule");
  const [cancelReason, setCancelReason] = useState("");
  const [retainDialogOpen, setRetainDialogOpen] = useState(false);
  const [retainActualItems, setRetainActualItems] = useState<any[]>([]);
  const [retainItems, setRetainItems] = useState<any[]>([]);
  const [retainPreviewOpen, setRetainPreviewOpen] = useState(false);
  const [retainDeliveryDate, setRetainDeliveryDate] = useState("");
  const [retainStartTime, setRetainStartTime] = useState("");
  const [retainEndTime, setRetainEndTime] = useState("");
  const [retainStationId, setRetainStationId] = useState("");
  const [retainOrderDate, setRetainOrderDate] = useState("");
  const [retainPoNumber, setRetainPoNumber] = useState("");
  const [dropAtOtherStation, setDropAtOtherStation] = useState(false);
  const [retainPreviewItems, setRetainPreviewItems] = useState<any[]>([]);

  const queryClient = useQueryClient();

  const statuses = [
    {
      id: "Created",
      label: "Created",
      icon: PackagePlus,
      color: "text-slate-500",
      bg: "bg-slate-50",
    },
    {
      id: "In Transit",
      label: "In Transit",
      icon: Truck,
      color: "text-blue-500",
      bg: "bg-blue-50",
    },
    {
      id: "Delivered",
      label: "Delivered",
      icon: CheckCircle2,
      color: "text-green-500",
      bg: "bg-green-50",
    },
  ];

  useEffect(() => {
    if (open) {
      if (initialStep) {
        setPendingStatus("Delivered");
        setConfirmStep(initialStep);
      } else {
        setPendingStatus(null);
        setConfirmStep("schedule");
      }
      setCancelReason("");
      setRetainDialogOpen(false);
      setRetainPreviewOpen(false);
      setRetainActualItems([]);
      setRetainItems([]);
      setRetainPreviewItems([]);
      setDropAtOtherStation(false);
      setRetainStationId(order.station?._id || order.station || "");
      setRetainOrderDate(getISODateOnly(order.orderDate));
      setRetainPoNumber(`${order.poNumber}-RET`);
      setRetainDeliveryDate("");
      setRetainStartTime("");
      setRetainEndTime("");
    }
  }, [open, initialStep]);

  const getStationId = (station: any) => {
    if (!station) return "";
    return typeof station === "string" ? station : station._id;
  };

  const originalStationId = getStationId(order.station);
  const selectedRetainStation = locations.find(
    (location: any) => location._id === retainStationId,
  ) || (dropAtOtherStation ? null : order.station);
  const retainedPositiveItems = retainPreviewItems.filter(
    (item) => Number(item.ltrs || 0) > 0,
  );

  const openRetainPreview = () => {
    const positiveRetainItems = retainItems
      .filter((item) => Number(item.ltrs || 0) > 0)
      .map((item) => ({
        grade: item.grade,
        ltrs: Number(item.ltrs || 0),
      }));

    if (!positiveRetainItems.length) {
      mutation.mutate({
        status: "Delivered",
        items: retainActualItems,
      });
      return;
    }

    setRetainPreviewItems(positiveRetainItems);
    setRetainStationId(originalStationId);
    setDropAtOtherStation(false);
    setRetainDialogOpen(false);
    setRetainPreviewOpen(true);
  };

  useEffect(() => {
    if (!retainPreviewOpen || !retainStationId) return;

    const nextOrderDate = dropAtOtherStation
      ? format(new Date(), "yyyy-MM-dd")
      : getISODateOnly(order.orderDate);
    setRetainOrderDate(nextOrderDate);

    let cancelled = false;
    fuelOrdersService
      .getRetainPoNumber<any>(order._id, retainStationId, nextOrderDate)
      .then((data) => {
        if (cancelled) return;
        setRetainPoNumber(data.poNumber || "");
        setRetainOrderDate(data.orderDate || nextOrderDate);
      })
      .catch((err) => {
        if (cancelled) return;
        setRetainPoNumber("");
        alert(err?.response?.data?.message || "Failed to calculate retain PO number.");
      });

    return () => {
      cancelled = true;
    };
  }, [
    retainPreviewOpen,
    retainStationId,
    dropAtOtherStation,
    retainDeliveryDate,
    order._id,
    order.orderDate,
  ]);

  useEffect(() => {
    if (!retainDeliveryDate) {
      setRetainStartTime("");
      setRetainEndTime("");
      return;
    }

    setRetainStartTime((current) => current || "08:00");
    setRetainEndTime((current) => current || "10:00");
  }, [retainDeliveryDate]);

  const currentIndex = statuses.findIndex((s) => s.id === order.currentStatus);

  const mutation = useMutation({
    mutationFn: async ({
      status,
      commentText,
      items,
    }: {
      status: string;
      commentText?: string;
      items?: any[];
      retainItems?: any[];
    }) => {
      const payload: any = { currentStatus: status };
      if (commentText?.trim()) {
        payload.comment = { text: commentText.trim() };
      }
      if (items) {
        payload.items = items;
      }
      return fuelOrdersService.update(order._id, payload, `Fuel order ${order.poNumber || order._id} status update requested to ${status}`, 'fuelManagement.workspace.updateOrderStatus');
    },
    onSuccess: (_: any, variables: any) => {
      // 1. Always invalidate the orders list so the UI badges update immediately
      queryClient.invalidateQueries({
        queryKey: ["workspace-orders", locationId],
      });

      // 2. Only trigger the heavy tank re-calculation query if the status
      // reached a volume-altering terminal endpoint ('Cancelled' )
      if (variables.status === "Cancelled" || variables.status === "Delivered") {
        queryClient.invalidateQueries({
          queryKey: ["station-tanks", locationId],
        });
      }

      // 3. Close the dialog layout
      onOpenChange(false);
    },
  });

  const retainOrderMutation = useMutation({
    mutationFn: async () => {
      return fuelOrdersService.retain(
        {
          sourceOrderId: order._id,
          stationId: retainStationId,
          poNumber: retainPoNumber.trim(),
          orderDate: retainOrderDate,
          deliveryDate: retainDeliveryDate,
          startTime: retainStartTime,
          endTime: retainEndTime,
          items: retainedPositiveItems,
          deliveredItems: retainActualItems,
        },
        order._id,
      );
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["workspace-orders", locationId],
      });
      setRetainPreviewOpen(false);
      onOpenChange(false);
    },
    onError: (err: any) => {
      alert(err?.response?.data?.message || "Failed to create retain order.");
    },
  });

  const openRetainDialog = () => {
    const sortedItems = sortByFuelGrade(order.items || [], grades).map((item: any) => ({
      grade: item.grade,
      ltrs: Number(item.ltrs || 0),
    }));
    setRetainActualItems(sortedItems);
    setRetainItems(sortedItems.map((item) => ({ grade: item.grade, ltrs: 0 })));
    setRetainDialogOpen(true);
  };

  const updateRetainActualQty = (grade: string, value: string) => {
    setRetainActualItems((prev) =>
      prev.map((item) =>
        item.grade === grade
          ? { ...item, ltrs: Math.max(0, parseInt(value, 10) || 0) }
          : item,
      ),
    );
  };

  const updateRetainQty = (grade: string, value: string) => {
    setRetainItems((prev) =>
      prev.map((item) =>
        item.grade === grade
          ? { ...item, ltrs: Math.max(0, parseInt(value, 10) || 0) }
          : item,
      ),
    );
  };

  const renderStep = () => {
    if (pendingStatus === "Cancelled") {
      return (
        <div className="space-y-4 animate-in fade-in zoom-in-95 duration-200">
          <div className="p-4 bg-red-50 border-2 border-red-100 rounded-2xl flex flex-col gap-2">
            <div className="flex items-center gap-2 text-red-700 font-black text-xs uppercase">
              <XCircle className="h-4 w-4" /> Cancel Order Processing
            </div>
            <p className="text-sm text-red-900 leading-tight">
              Are you sure you want to cancel PO{" "}
              <span className="font-black">{order.poNumber}</span>?
            </p>
          </div>

          <div className="space-y-1.5">
            <label className="text-[10px] font-black uppercase text-slate-500 tracking-wider">
              Cancellation Reason <span className="text-red-500">*</span>
            </label>
            <Textarea
              placeholder="Provide a mandatory verification reason for canceling this order..."
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              className="min-h-[80px] rounded-xl border-slate-200 focus-visible:ring-red-400"
            />
          </div>

          <Button
            onClick={() =>
              mutation.mutate({
                status: "Cancelled",
                commentText: cancelReason,
              })
            }
            disabled={!cancelReason.trim() || mutation.isPending}
            className="w-full h-12 bg-red-600 hover:bg-red-700 text-white font-black uppercase tracking-wide disabled:opacity-50"
          >
            Confirm Permanent Cancellation
          </Button>
          <Button
            variant="ghost"
            onClick={() => setPendingStatus(null)}
            className="w-full text-slate-400 font-black uppercase"
          >
            Go Back
          </Button>
        </div>
      );
    }

    if (pendingStatus === "In Transit") {
      return (
        <div className="space-y-4">
          <div className="p-4 bg-blue-50 border-2 border-blue-100 rounded-2xl flex flex-col gap-2">
            <div className="flex items-center gap-2 text-blue-700 font-black text-xs uppercase">
              <Truck className="h-4 w-4" /> Status Update
            </div>
            <p className="text-sm text-blue-900 font-medium leading-tight">
              Move PO <span className="font-black">{order.poNumber}</span> to{" "}
              <span className="font-black uppercase">In Transit</span>?
            </p>
          </div>
          <Button
            onClick={() => mutation.mutate({ status: "In Transit" })}
            className="w-full h-12 bg-blue-600 font-black uppercase"
          >
            Confirm Transit
          </Button>
          <Button
            variant="ghost"
            onClick={() => setPendingStatus(null)}
            className="w-full text-slate-400 font-black uppercase"
          >
            Go Back
          </Button>
        </div>
      );
    }

    switch (confirmStep) {
      case "schedule":
        return (
          <div className="space-y-4 animate-in fade-in slide-in-from-bottom-2 duration-300">
            <div className="p-4 bg-slate-50 border-2 border-slate-200 rounded-2xl">
              <label className="text-[10px] font-black uppercase text-slate-400">
                Step 1: Verify Delivery Window
              </label>
              <div className="flex items-center justify-between mt-2">
                <div className="flex flex-col">
                  <span className="text-lg font-black text-slate-800">
                    {order.estimatedDeliveryWindow?.start} —{" "}
                    {order.estimatedDeliveryWindow?.end}
                  </span>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onEditSchedule(order)}
                  className="h-8 border-blue-200 text-blue-600 font-black uppercase text-[10px]"
                >
                  Change
                </Button>
              </div>
            </div>
            <Button
              onClick={() => setConfirmStep("quantities")}
              className="w-full h-12 bg-slate-900 font-black uppercase tracking-widest"
            >
              Confirm & Continue
            </Button>
          </div>
        );

      case "quantities":
        return (
          <div className="space-y-4 animate-in fade-in slide-in-from-right-4 duration-300">
            <div className="p-4 bg-slate-50 border-2 border-slate-200 rounded-2xl">
              <label className="text-[10px] font-black uppercase text-slate-400">
                Step 2: Confirm Drop Quantities
              </label>
              <div className="space-y-2 mt-3 border-t pt-2">
                {order.items?.map((item: any) => (
                  <div
                    key={item.grade}
                    className="flex justify-between font-mono text-sm font-black"
                  >
                    <FuelGradeLabel grade={item.grade} grades={grades} />
                    <span className="text-slate-900">
                      {item.ltrs.toLocaleString()} L
                    </span>
                  </div>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-2 mt-4">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => onEditQty(order)}
                  className="h-8 text-[10px] font-black uppercase border-blue-200 text-blue-600"
                >
                  Adjust Quantities
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={openRetainDialog}
                  className="h-8 text-[10px] font-black uppercase border-amber-200 text-amber-700 hover:bg-amber-50"
                >
                  Retain
                </Button>
              </div>
            </div>
            <Button
              onClick={() => setConfirmStep("final")}
              className="w-full h-12 bg-slate-900 font-black uppercase tracking-widest"
            >
              Totals are Correct
            </Button>
          </div>
        );

      case "final":
        return (
          <div className="space-y-4">
            <div className="p-4 bg-amber-50 border-2 border-amber-100 rounded-2xl">
              <div className="flex items-center gap-2 text-amber-700 font-black text-xs uppercase mb-1">
                <AlertTriangle className="h-4 w-4" /> Final Warning
              </div>
              <p className="text-sm text-amber-900 leading-tight">
                This will update inventory and <strong>lock</strong> this order
                permanently.
              </p>
            </div>
            <Button
              onClick={() => mutation.mutate({ status: "Delivered" })}
              className="w-full h-14 bg-green-600 hover:bg-green-700 font-black uppercase text-lg shadow-lg"
            >
              Confirm & Finalize
            </Button>
          </div>
        );
    }
  };

  return (
    <>
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-[400px]">
          <DialogHeader>
            <DialogTitle className="text-xl font-black uppercase italic tracking-tight">
              {pendingStatus ? "Verify Details" : "Update Status"}
            </DialogTitle>
            <p className="text-[10px] font-bold text-slate-400 uppercase">
              PO: {order.poNumber}
            </p>
          </DialogHeader>

          <div className="py-4">
            {!pendingStatus ? (
              <div className="flex flex-col gap-3">
                {statuses.map((status, index) => {
                  const isCurrent = order.currentStatus === status.id;
                  const isDisabled =
                    order.currentStatus === "Cancelled" ||
                    index !== currentIndex + 1;

                  return (
                    <Button
                      key={status.id}
                      variant={isCurrent ? "default" : "outline"}
                      disabled={isDisabled || mutation.isPending}
                      onClick={() => setPendingStatus(status.id)}
                      className={`h-16 justify-start gap-4 border-2 transition-all ${
                        isCurrent
                          ? "border-blue-600 bg-blue-50/50 text-blue-700"
                          : "hover:border-blue-300"
                      }`}
                    >
                      <status.icon className={`h-6 w-6 ${status.color}`} />
                      <div className="flex flex-col items-start">
                        <span className="font-black uppercase text-xs tracking-widest">
                          {status.label}
                        </span>
                        {isCurrent && (
                          <span className="text-[10px] font-bold opacity-60">
                            CURRENT POSITION
                          </span>
                        )}
                        {isDisabled && !isCurrent && (
                          <span className="text-[10px] font-bold text-slate-300">
                            LOCKED
                          </span>
                        )}
                      </div>
                    </Button>
                  );
                })}

                {["Created", "In Transit"].includes(order.currentStatus) && (
                  <Button
                    variant="outline"
                    onClick={() => setPendingStatus("Cancelled")}
                    disabled={mutation.isPending}
                    className="h-16 justify-start gap-4 border-2 border-dashed border-red-200 hover:border-red-400 hover:bg-red-50/30 text-red-600 transition-all rounded-xl mt-1"
                  >
                    <XCircle className="h-6 w-6 text-red-500" />
                    <div className="flex flex-col items-start">
                      <span className="font-black uppercase text-xs tracking-widest">
                        Cancel Order
                      </span>
                      <span className="text-[10px] font-bold text-red-400">
                        AVAILABLE IN CREATED OR IN TRANSIT
                      </span>
                    </div>
                  </Button>
                )}
              </div>
            ) : (
              renderStep()
            )}
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={retainDialogOpen} onOpenChange={setRetainDialogOpen}>
        <DialogContent className="sm:max-w-[640px]">
          <DialogHeader>
            <DialogTitle className="text-xl font-black uppercase italic tracking-tight">
              Retain Fuel - {order.poNumber}
            </DialogTitle>
            <p className="text-xs font-semibold text-slate-500">
              Update actual delivered litres and enter retained litres by grade.
            </p>
          </DialogHeader>

          <div className="border rounded-md overflow-hidden">
            <div className="grid grid-cols-[1fr_1fr_1fr] bg-slate-50 text-[11px] uppercase font-bold text-slate-500">
              <div className="p-2">Actual Qty</div>
              <div className="p-2 text-center">Grade</div>
              <div className="p-2">Retain Qty</div>
            </div>
            <div className="divide-y">
              {retainActualItems.map((item) => {
                const retain = retainItems.find((x) => x.grade === item.grade);
                return (
                  <div key={item.grade} className="grid grid-cols-[1fr_1fr_1fr] items-center gap-2 p-2">
                    <Input
                      type="number"
                      min={0}
                      value={item.ltrs}
                      onChange={(e) => updateRetainActualQty(item.grade, e.target.value)}
                      className="h-9 w-full rounded-md border px-2 text-sm font-mono"
                    />
                    <div className="text-center">
                      <FuelGradeLabel grade={item.grade} grades={grades} />
                    </div>
                    <Input
                      type="number"
                      min={0}
                      value={retain?.ltrs || 0}
                      onChange={(e) => updateRetainQty(item.grade, e.target.value)}
                      className="h-9 w-full rounded-md border px-2 text-sm font-mono"
                    />
                  </div>
                );
              })}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => setRetainDialogOpen(false)}>
              Cancel
            </Button>
            <Button
              disabled={mutation.isPending}
              onClick={openRetainPreview}
              className="bg-green-600 hover:bg-green-700"
            >
              {mutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                "Confirm Retain & Preview PO"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={retainPreviewOpen} onOpenChange={setRetainPreviewOpen}>
        <DialogContent className="!w-[calc(100vw-2rem)] !max-w-[1500px] !h-[calc(100vh-2rem)] !max-h-[calc(100vh-2rem)] flex flex-col p-0 overflow-hidden">
          <DialogHeader className="p-6 pb-3 border-b">
            <DialogTitle className="text-xl font-black uppercase italic tracking-tight">
              Retain PO Preview - {retainPoNumber}
            </DialogTitle>
            <p className="text-xs font-semibold text-slate-500">
              Confirm the retained fuel order before creating the new PO.
            </p>
          </DialogHeader>

          <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(360px,440px)] xl:grid-cols-[minmax(0,1.25fr)_minmax(420px,520px)] min-h-0 flex-1 bg-white">
            <div className="order-2 lg:order-2 border-l p-4 overflow-y-auto space-y-4 bg-white">
              <div className="rounded-lg border bg-slate-50 p-3 space-y-3">
                <div>
                  <label className="text-[10px] font-black uppercase text-slate-500">
                    PO Number
                  </label>
                  <Input
                    value={retainPoNumber}
                    onChange={(e) => setRetainPoNumber(e.target.value)}
                    className="mt-1 font-mono font-bold"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-500">
                      Order Date
                    </label>
                    <Input value={retainOrderDate} readOnly className="mt-1" />
                  </div>
                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-500">
                      Delivery Date
                    </label>
                    <Input
                      type="date"
                      value={retainDeliveryDate}
                      onChange={(e) => setRetainDeliveryDate(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="text-[10px] font-black uppercase text-slate-500">
                      Drop Station
                    </label>
                    <Input
                      value={selectedRetainStation?.fuelCustomerName || selectedRetainStation?.stationName || ""}
                      readOnly
                      className="mt-1"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-500">
                      Start Time
                    </label>
                    <Input
                      type="time"
                      value={retainStartTime}
                      onChange={(e) => setRetainStartTime(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-500">
                      End Time
                    </label>
                    <Input
                      type="time"
                      value={retainEndTime}
                      onChange={(e) => setRetainEndTime(e.target.value)}
                      className="mt-1"
                    />
                  </div>
                </div>

                <label className="flex items-center gap-2 text-sm font-bold text-slate-700">
                  <Checkbox
                    checked={dropAtOtherStation}
                    onCheckedChange={(checked) => {
                      const enabled = checked === true;
                      setDropAtOtherStation(enabled);
                      setRetainStationId(enabled ? "" : originalStationId);
                    }}
                  />
                  Drop at other station
                </label>

                {dropAtOtherStation && (
                  <div>
                    <label className="text-[10px] font-black uppercase text-slate-500">
                      Select Station
                    </label>
                    <Select value={retainStationId} onValueChange={setRetainStationId}>
                      <SelectTrigger className="mt-1">
                        <SelectValue placeholder="Choose drop station" />
                      </SelectTrigger>
                      <SelectContent>
                        {locations.map((location: any) => (
                          <SelectItem key={location._id} value={location._id}>
                            {location.fuelCustomerName || location.stationName}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                )}
              </div>

              <div className="rounded-lg border overflow-hidden">
                <div className="bg-slate-50 p-2 text-[11px] font-black uppercase text-slate-500">
                  Retained Quantities
                </div>
                <div className="divide-y">
                  {retainedPositiveItems.map((item) => (
                    <div key={item.grade} className="flex justify-between p-2 text-sm">
                      <FuelGradeLabel grade={item.grade} grades={grades} />
                      <span className="font-mono font-black">{Number(item.ltrs).toLocaleString()} L</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="order-1 lg:order-1 min-h-0 bg-slate-100">
              {selectedRetainStation && retainDeliveryDate ? (
                <PDFViewer
                  width="100%"
                  height="100%"
                  showToolbar={false}
                  style={{ border: "none" }}
                >
                  <POPreviewDocument
                    grades={grades}
                    data={{
                      deliveryDate: retainDeliveryDate,
                      poNumber: retainPoNumber,
                      badgeNo: order.badgeNo || "",
                      startTime: retainStartTime,
                      endTime: retainEndTime,
                      items: retainedPositiveItems,
                    }}
                    selectedStation={selectedRetainStation}
                    carrierName={order.carrier?.carrierName}
                    rackName={order.rack?.rackName}
                    rackLocation={order.rack?.rackLocation}
                    carrierBookworksId={order.carrier?.carrierId}
                    supplierBookworksId={
                      order.supplier?.supplierBadges?.find(
                        (badge: any) => badge.badgeNumber === order.badgeNo,
                      )?.accountingId || "N/A"
                    }
                  />
                </PDFViewer>
              ) : (
                <div className="h-full flex items-center justify-center p-8 text-center">
                  <div className="rounded-lg border bg-white px-6 py-5 shadow-sm">
                    <FileText className="h-8 w-8 mx-auto mb-3 text-slate-300" />
                    <div className="text-sm font-bold text-slate-700">
                      Add the delivery date to view PO
                    </div>
                    <div className="mt-1 text-xs text-slate-500">
                      The delivery window will default to 8:00 AM - 10:00 AM.
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>

          <DialogFooter className="p-4 border-t bg-white">
            <Button
              variant="outline"
              onClick={() => setRetainPreviewOpen(false)}
              disabled={retainOrderMutation.isPending}
            >
              Back
            </Button>
            {selectedRetainStation && retainDeliveryDate && (
              <PDFDownloadLink
                document={
                  <POPreviewDocument
                    grades={grades}
                    data={{
                      deliveryDate: retainDeliveryDate,
                      poNumber: retainPoNumber,
                      badgeNo: order.badgeNo || "",
                      startTime: retainStartTime,
                      endTime: retainEndTime,
                      items: retainedPositiveItems,
                    }}
                    selectedStation={selectedRetainStation}
                    carrierName={order.carrier?.carrierName}
                    rackName={order.rack?.rackName}
                    rackLocation={order.rack?.rackLocation}
                    carrierBookworksId={order.carrier?.carrierId}
                    supplierBookworksId={
                      order.supplier?.supplierBadges?.find(
                        (badge: any) => badge.badgeNumber === order.badgeNo,
                      )?.accountingId || "N/A"
                    }
                  />
                }
                fileName={`Fuel Order Form ${retainPoNumber}.pdf`}
              >
                {({ loading }) => (
                  <Button variant="outline" disabled={loading || retainOrderMutation.isPending}>
                    <Download className="h-4 w-4 mr-2" />
                    {loading ? "Preparing..." : "Download PDF"}
                  </Button>
                )}
              </PDFDownloadLink>
            )}
            <Button
              onClick={() => retainOrderMutation.mutate()}
              disabled={
                retainOrderMutation.isPending ||
                !retainStationId ||
                !retainPoNumber ||
                !retainDeliveryDate ||
                !retainStartTime ||
                !retainEndTime ||
                retainedPositiveItems.length === 0
              }
              className="bg-green-600 hover:bg-green-700"
            >
              {retainOrderMutation.isPending ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                "Confirm & Push Order"
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function OrderCommentsDialog({
  order,
  open,
  onOpenChange,
  locationId,
  canAddComments = false, // <--- Destructured with fallback default
}: any) {
  const [newComment, setNewComment] = useState("");
  const queryClient = useQueryClient();

  useEffect(() => {
    if (open) {
      setNewComment("");
    }
  }, [open]);
  const mutation = useMutation({
    mutationFn: async (text: string) => {
      // Frontend only passes the text textblock. The backend maps req.user session properties.
      return fuelOrdersService.update(
        order._id,
        { comment: { text: text.trim() } },
        `Comment added to fuel order ${order.poNumber || order._id}`,
        'fuelManagement.workspace.viewOrderComments.addOrderComments',
      );
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["workspace-orders", locationId],
      });
      setNewComment("");
    },
  });

  const handlePostComment = () => {
    if (!newComment.trim() || mutation.isPending) return;
    mutation.mutate(newComment);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[440px] max-h-[85vh] flex flex-col p-0 overflow-hidden rounded-2xl">
        <DialogHeader className="p-4 border-b bg-slate-50/50">
          <DialogTitle className="text-xl font-black uppercase italic tracking-tight flex items-center gap-2">
            <MessageSquare className="h-5 w-5 text-blue-600" />
            <span>PO Comments Log</span>
          </DialogTitle>
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">
            PO: {order?.poNumber}
          </p>
        </DialogHeader>

        <div className="p-4 flex-1 overflow-y-auto space-y-4">
          <div className="space-y-2 max-h-[300px] overflow-y-auto pr-1 text-xs">
            {order?.comments && order.comments.length > 0 ? (
              order.comments.map((c: any, idx: number) => (
                <div
                  key={c._id || idx}
                  className="p-3 bg-slate-50 rounded-xl border border-slate-100 flex flex-col gap-1.5 animate-in fade-in-50 duration-200"
                >
                  <div className="flex items-center justify-between text-[10px] font-bold">
                    <span className="text-slate-700 flex items-center gap-1">
                      <User className="h-3 w-3 text-slate-400" /> {c.author}
                    </span>
                    <span className="text-slate-400 font-mono flex items-center gap-1">
                      <Clock className="h-2.5 w-2.5" />{" "}
                      {format(new Date(c.timestamp), "MMM d, h:mm a")}
                    </span>
                  </div>
                  <p className="text-slate-600 font-medium leading-normal whitespace-pre-wrap">
                    {c.text}
                  </p>
                </div>
              ))
            ) : (
              <p className="text-slate-400 italic text-center py-6">
                No workflow comments submitted yet.
              </p>
            )}
          </div>
        </div>

        {/* Form Entry Dock footer - Hidden if user lacks permission */}
        {canAddComments && (
          <div className="p-3 border-t bg-slate-50/30 flex gap-2 items-center">
            <input
              type="text"
              placeholder="Type a workflow update comment..."
              value={newComment}
              onChange={(e) => setNewComment(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && handlePostComment()}
              className="flex-1 h-9 px-3 border border-slate-200 bg-white rounded-xl text-xs font-medium focus:outline-none focus:border-blue-400 disabled:opacity-60"
              disabled={mutation.isPending}
            />
            <Button
              onClick={handlePostComment}
              disabled={!newComment.trim() || mutation.isPending}
              className="h-9 bg-slate-900 text-white hover:bg-slate-800 text-xs font-bold rounded-xl px-4 tracking-wide disabled:opacity-40"
            >
              Post
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function EditMetaDialog({
  order,
  isOpen,
  onOpenChange,
  racks,
  onUpdateSuccess,
}: any) {
  const savedRack = order.rack?._id ?? order.rack ?? "";
  const savedSupplier = order.supplier?._id ?? order.supplier ?? "";
  const savedBadge = order.badgeNo ?? "";
  const [selectedRack, setSelectedRack] = useState<string>(savedRack);
  // null opts into a default after an explicit change. An empty saved value stays empty.
  const [supplierChoice, setSupplierChoice] = useState<string | null>(savedSupplier);
  const [badgeChoice, setBadgeChoice] = useState<string | null>(savedBadge);
  const carrierName = order.carrier?.carrierName || "No Carrier";

  const supplierQuery = useQuery({
    queryKey: ["workspace-logistics-suppliers", selectedRack],
    queryFn: () => fuelSuppliersService.list<{
      _id: string;
      supplierName: string;
      supplierBadges?: { badgeNumber: string; badgeName: string; isDefault?: boolean }[];
    }[]>(selectedRack, 'fuel-management.workspace', `Fuel suppliers viewed for rack ${selectedRack} while editing order logistics`),
    enabled: isOpen && Boolean(selectedRack),
  });
  const suppliers = supplierQuery.data ?? [];
  const rack = racks.find((entry: any) => entry._id === selectedRack);
  const defaultSupplierId = rack?.defaultSupplier?._id ?? rack?.defaultSupplier;
  const defaultSupplier = suppliers.find(entry => entry._id === defaultSupplierId) ?? suppliers[0];
  const selectedSupplier = supplierChoice ?? defaultSupplier?._id ?? "";
  const supplier = suppliers.find(entry => entry._id === selectedSupplier);
  const badges = supplier?.supplierBadges ?? [];
  const defaultBadge = badges.find(entry => entry.isDefault) ?? badges[0];
  const badgeNo = badgeChoice ?? defaultBadge?.badgeNumber ?? "";
  const hasBadge = badges.some(entry => entry.badgeNumber === badgeNo);
  const canSave = Boolean(rack && supplier && hasBadge && supplierQuery.isSuccess);
  const savedSupplierLabel = order.supplier?.supplierName ?? savedSupplier;

  const handleRackChange = (rackId: string) => {
    setSelectedRack(rackId);
    setSupplierChoice(rackId === savedRack ? savedSupplier : null);
    setBadgeChoice(rackId === savedRack ? savedBadge : null);
  };

  const saveMutation = useMutation({
    mutationFn: () => fuelOrdersService.update(
      order._id,
      { rack: selectedRack, supplier: selectedSupplier, badgeNo },
      `Fuel order ${order.poNumber || order._id} logistics update requested`,
      'fuelManagement.workspace.editOrderMetadata',
    ),
    onSuccess: () => {
      onUpdateSuccess();
      onOpenChange(false);
    },
  });

  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[425px] font-sans">
        <DialogHeader>
          <DialogTitle className="font-black uppercase tracking-tight">
            Edit Order Logistics
          </DialogTitle>
        </DialogHeader>

        <div className="space-y-4 py-4">
          {/* RACK SELECTOR */}
          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase text-slate-400">
              Fuel Rack
            </label>
            <Select value={selectedRack} onValueChange={handleRackChange} disabled={saveMutation.isPending}>
              <SelectTrigger aria-label="Fuel Rack" className="font-bold">
                <SelectValue placeholder="Select Rack">
                  {rack ? undefined : order.rack?.rackName ?? selectedRack}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {racks.map((r: any) => (
                  <SelectItem
                    key={r._id}
                    value={r._id}
                    className="font-bold uppercase"
                  >
                    {r.rackName} ({r.rackLocation})
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* SUPPLIER SELECTOR */}
          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase text-slate-400">
              Supplier
            </label>
            <Select
              value={selectedSupplier}
              onValueChange={(supplierId) => {
                setSupplierChoice(supplierId);
                setBadgeChoice(null);
              }}
              disabled={!selectedRack || !supplierQuery.isSuccess || saveMutation.isPending}
            >
              <SelectTrigger aria-label="Supplier" className="font-bold">
                <SelectValue placeholder="Select Supplier">
                  {supplier ? undefined : selectedSupplier === savedSupplier ? savedSupplierLabel : selectedSupplier}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {suppliers.map((s) => (
                  <SelectItem
                    key={s._id}
                    value={s._id}
                    className="font-bold uppercase"
                  >
                    {s.supplierName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* BADGE SELECTOR (Dropdown instead of Input) */}
          <div className="space-y-1">
            <label className="text-[10px] font-black uppercase text-slate-400 tracking-wider">
              Badge Number
            </label>
            <Select
              value={badgeNo}
              onValueChange={setBadgeChoice}
              disabled={!supplier || !supplierQuery.isSuccess || saveMutation.isPending}
            >
              <SelectTrigger aria-label="Badge Number" className="font-mono w-full overflow-hidden border-2 border-slate-200">
                <div className="truncate text-left font-bold">
                  <SelectValue placeholder="Select Badge">{hasBadge ? undefined : badgeNo}</SelectValue>
                </div>
              </SelectTrigger>
              <SelectContent className="max-w-[300px]">
                {badges.map((b) => (
                  <SelectItem key={b.badgeNumber} value={b.badgeNumber}>
                    <div className="flex items-center gap-2">
                      <span className="font-bold">{b.badgeNumber}</span>
                      <span className="text-slate-400 text-xs truncate">
                        — {b.badgeName}
                      </span>
                      {b.isDefault && (
                        <span className="text-[8px] bg-blue-100 text-blue-600 px-1 rounded">
                          DEF
                        </span>
                      )}
                    </div>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* CARRIER (VIEW ONLY) */}
          <div className="space-y-1 opacity-60">
            <label className="text-[10px] font-black uppercase text-slate-400">
              Carrier (Read Only)
            </label>
            <div className="h-10 px-3 flex items-center bg-slate-50 border rounded-md font-bold text-slate-500">
              {carrierName}
            </div>
          </div>
        </div>

        {supplierQuery.isError && (
          <p role="alert" className="text-sm text-destructive">Could not load suppliers for this rack.</p>
        )}
        {supplierQuery.isSuccess && !canSave && (
          <p role="status" className="text-sm text-muted-foreground">Select an available rack, supplier, and badge to save.</p>
        )}
        {saveMutation.isError && (
          <p role="alert" className="text-sm text-destructive">Could not save order logistics.</p>
        )}
        <Button
          onClick={() => saveMutation.mutate()}
          disabled={!canSave || saveMutation.isPending}
          className="w-full font-black uppercase h-12 bg-blue-600"
        >
          Save Changes
        </Button>
      </DialogContent>
    </Dialog>
  );
}

export function EditQtyDialog({ order, open, onOpenChange, locationId, grades }: {
  order: any;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  locationId: string;
  grades: readonly FuelGradeOption[];
}) {
  const queryClient = useQueryClient();
  const [items, setItems] = useState<any[]>([]);
  useEffect(() => {
    if (order?.items) {
      setItems([...order.items]);
    }
  }, [order]);

  const mutation = useMutation({
    mutationFn: async (updatedItems: any[]) => {
      return fuelOrdersService.update(
        order._id,
        { items: updatedItems },
        `Fuel order ${order.poNumber || order._id} quantity update requested`,
        'fuelManagement.workspace.editOrderQty',
      );
    },
    onSuccess: () => {
      queryClient.invalidateQueries({
        queryKey: ["workspace-orders", locationId],
      });
      queryClient.invalidateQueries({
        queryKey: ["station-tanks", locationId],
      });
      onOpenChange(false);
    },
  });

  const handleQtyChange = (grade: string, value: string) => {
    setItems((prev) =>
      prev.map((item) =>
        item.grade === grade ? { ...item, ltrs: parseInt(value) || 0 } : item,
      ),
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle className="font-black uppercase italic tracking-tight">
            Edit Fuel Quantities
          </DialogTitle>
          <p className="text-[10px] font-bold text-slate-400 uppercase tracking-widest">
            Adjust Liters for PO: {order?.poNumber}
          </p>
        </DialogHeader>

        <div className="grid gap-5 py-6">
          {sortByFuelGrade(items, grades).map((item) => {
            const gradeColor = grades.find(grade => grade.key === item.grade)?.color ?? '#475569';

            return (
              <div
                key={item.grade}
                className="grid grid-cols-4 items-center gap-4"
              >
                <div className="text-right">
                  <FuelGradeLabel grade={item.grade} grades={grades} />
                </div>

                <div className="col-span-3 relative group">
                  <Input
                    type="number"
                    className={cn(
                      "font-mono font-black text-xl h-14 pr-14 transition-all border-2",
                      "focus-visible:ring-0 focus-visible:ring-offset-0",
                    )}
                    style={{
                      borderColor: `${gradeColor}20`,
                      borderLeft: `6px solid ${gradeColor}`,
                    }}
                    value={item.ltrs}
                    onChange={(e) =>
                      handleQtyChange(item.grade, e.target.value)
                    }
                  />
                  <span className="absolute right-4 top-1/2 -translate-y-1/2 text-[10px] font-black text-slate-300 group-hover:text-slate-400 transition-colors">
                    LTRS
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        <DialogFooter className="pt-2">
          <Button
            disabled={mutation.isPending}
            onClick={() => mutation.mutate(items)}
            className="w-full h-14 font-black uppercase bg-slate-900 hover:bg-blue-600 transition-all text-sm tracking-widest"
          >
            {mutation.isPending ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              "Update Order Totals"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
