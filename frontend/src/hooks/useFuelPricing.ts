import { useState, useEffect, useMemo } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { toast } from "sonner"; // or your preferred toast library
import { isApiError } from "@/api/core/errors";
import { fuelPricingService } from "@/api/fuel-pricing/fuel-pricing.service";
import { fuelPricingGradesService } from "@/api/fuel-pricing/fuel-pricing-grades.service";
import type { FuelPricingLog, FuelPricingSource } from "@/api/fuel-pricing/fuel-pricing.types";

export const toPriceDigits = (price: number | null | undefined) =>
  price == null ? "" : Number(price).toFixed(3).replace(".", "");

export const formatStationTimestamp = (
  dateString: string | undefined,
  timeZoneString: string | undefined,
) => {
  if (!dateString) return "";
  try {
    const dateObj = new Date(dateString);
    return dateObj
      .toLocaleString("en-US", {
        month: "short",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
        timeZone: timeZoneString || undefined,
      })
      .replace(",", "");
  } catch (e) {
    return "";
  }
};

export const formatRawStationString = (dateTimeStr: string | undefined) => {
  if (!dateTimeStr || dateTimeStr === "N/A") return "";
  try {
    const [datePart, timePart] = dateTimeStr.split("T");
    if (!timePart) return dateTimeStr;

    const [hour, minute] = timePart.split(":");
    const [, month, day] = datePart.split("-");
    const months = [
      "Jan", "Feb", "Mar", "Apr", "May", "Jun",
      "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
    ];
    const monthLabel = months[parseInt(month, 10) - 1];

    return `${monthLabel} ${day} ${hour}:${minute}`;
  } catch (e) {
    return dateTimeStr || "";
  }
};

export interface UseFuelPricingOptions {
  user: any;
  selectedSite: string;
  source: Extract<FuelPricingSource, 'fuel-pricing.desktop' | 'fuel-pricing.mobile'>;
}

type FuelPricingOperation =
  | { type: 'publish'; payload: any }
  | { type: 'update-schedule'; payload: any }
  | { type: 'cancel-schedule' };

export function useFuelPricing({ user, selectedSite, source }: UseFuelPricingOptions) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const access = user?.access || {};
  const canUpdateFuelPricing = access?.fuelPricing?.setFuelPrice;

  // Local state
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [editScheduledPrices, setEditScheduledPrices] = useState<Record<string, string>>({});

  // Dialog Control States
  const [isConfirmOpen, setIsConfirmOpen] = useState(false);
  const [isSchedulePickerOpen, setIsSchedulePickerOpen] = useState(false);
  const [isEditScheduleOpen, setIsEditScheduleOpen] = useState(false);
  const [isRemoveScheduleOpen, setIsRemoveScheduleOpen] = useState(false);
  const [isLogsOpen, setIsLogsOpen] = useState(false);

  const [isScheduled, setIsScheduled] = useState(false);
  const [scheduledDateTime, setScheduledDateTime] = useState("");

  const handleApiErrorCheck = (err: unknown) => {
    if (isApiError(err) && err.status === 403) {
      navigate({ to: "/no-access" });
      return true;
    }
    return false;
  };

  // Query: Mongo Location Details
  const {
    data: dbLocation,
    isLoading: loadingMongo,
    isError: mongoError,
  } = useQuery<any>({
    queryKey: ["location-by-name", selectedSite],
    queryFn: async () => {
      if (!selectedSite) return null;
      try {
        return await fuelPricingService.getLocation(selectedSite, source);
      } catch (err) {
        if (handleApiErrorCheck(err)) return null;
        throw err;
      }
    },
    enabled: !!selectedSite,
  });

  const locationMongoId = dbLocation?._id;
  const stationTimeZone = dbLocation?.timezone;
  const catalog = useQuery({
    queryKey: ["fuel-pricing-grades", "price-entry"],
    queryFn: fuelPricingGradesService.listForPricing,
    enabled: !!canUpdateFuelPricing,
  });
  const stationGrades = useMemo(() => (catalog.data ?? []).filter(
    (grade) => grade.active && dbLocation?.availableGradeIds?.includes(grade.gradeId),
  ), [catalog.data, dbLocation]);

  // Query: Active Postgres Prices
  const {
    data: activePostgresPrices,
    isLoading: loadingPostgres,
    refetch: reloadPostgres,
  } = useQuery<Record<string, any> | null>({
    queryKey: ["postgres-current-prices", locationMongoId],
    queryFn: async () => {
      if (!locationMongoId) return null;
      try {
        return await fuelPricingService.getCurrent(
          locationMongoId,
          selectedSite,
          source,
        );
      } catch (err) {
        if (handleApiErrorCheck(err)) return null;
        throw err;
      }
    },
    enabled: !!locationMongoId && !!canUpdateFuelPricing,
  });

  // Derived Indicators
  const hasExistingSchedule = activePostgresPrices
    ? Object.values(activePostgresPrices).some(
        (g: any) => !!g?.scheduled,
      )
    : false;

  const scheduledGrade: any = activePostgresPrices
    ? Object.values(activePostgresPrices).find(
        (g: any) => g?.scheduled?.scheduledAt,
      )
    : undefined;

  const activeScheduleTargetDate = scheduledGrade?.scheduled?.scheduledAt || "";

  // Query: Audit/History Logs (Desktop focused, available globally)
  const { data: historyLogPayload, isLoading: loadingLogs } = useQuery({
    queryKey: ["fuel-pricing-history-logs", locationMongoId],
    queryFn: async () => {
      if (!locationMongoId) return null;
      return fuelPricingService.getLogs<FuelPricingLog>(locationMongoId, selectedSite, source);
    },
    enabled: !!locationMongoId && isLogsOpen,
  });

  // Sync InputOTP fields and Date settings
  useEffect(() => {
    if (activePostgresPrices) {
      const initialFormValues: Record<string, string> = {};
      const initialEditValues: Record<string, string> = {};
      let rawBackendScheduledDate: string | null = null;

      stationGrades.forEach(({ gradeId }) => {
        const rawRecord = activePostgresPrices[gradeId];
        const livePriceVal =
          rawRecord && typeof rawRecord === "object"
            ? rawRecord.price
            : rawRecord;

        initialFormValues[gradeId] = toPriceDigits(livePriceVal);

        if (
          rawRecord?.scheduled?.price !== undefined &&
          rawRecord?.scheduled?.price !== null
        ) {
          initialEditValues[gradeId] = toPriceDigits(rawRecord.scheduled.price);
          if (rawRecord.scheduled.scheduledAt) {
            rawBackendScheduledDate = rawRecord.scheduled.scheduledAt;
          }
        } else {
          initialEditValues[gradeId] = "";
        }
      });

      setPrices(initialFormValues);
      setEditScheduledPrices(initialEditValues);

      if (rawBackendScheduledDate) {
        setScheduledDateTime(String(rawBackendScheduledDate).slice(0, 16));
      } else if (activeScheduleTargetDate) {
        setScheduledDateTime(String(activeScheduleTargetDate).slice(0, 16));
      }
    } else {
      setPrices({});
      setEditScheduledPrices({});
    }
  }, [activePostgresPrices, activeScheduleTargetDate, stationGrades]);

  // Unified Mutation Architecture with Smart Notification Feedback
  const submitPricesMutation = useMutation({
    mutationFn: async (operation: FuelPricingOperation) => {
      if (operation.type === 'cancel-schedule') {
        return fuelPricingService.cancelSchedule(locationMongoId!, selectedSite, source);
      }
      if (operation.type === 'update-schedule') {
        return fuelPricingService.updateSchedule(operation.payload, selectedSite, source);
      }
      return fuelPricingService.publish(operation.payload, source);
    },
    onSuccess: (data: any, variables: any) => {
      if (variables.type === "cancel-schedule") {
        toast.success("Pending Pricing Schedule Deleted Successfully", {
          description: data?.message || "All scheduled fuel price changes have been cleared.",
          duration: 10000,
        });
        setIsRemoveScheduleOpen(false);
      } else if (variables.type === "update-schedule") {
        toast.success("Pricing Schedule Updated Successfully", {
          description: data?.message || "The price schedule has been adjusted.",
          duration: 10000,
        });
        setIsEditScheduleOpen(false);
      } else {
        // -------------------------------------------------------------------
        // POST: Handlers for Immediate, Manual Schedule, & Auto-Deferred Off-Hours
        // -------------------------------------------------------------------
        const backendMessage = data?.message;
        const isAutoDeferred = data?.autoDeferred;
        const isScheduledResult = data?.isScheduled;

        if (isAutoDeferred) {
          // 🌙 STORE IS CLOSED: Auto-deferred to next opening time
          toast.warning("Store Currently Closed — Schedule Queued", {
            description:
              backendMessage ||
              "The station is outside operating hours. Prices will automatically push when the store opens next.",
            duration: 10000,
          });
        } else if (isScheduledResult) {
          // 📅 MANUAL SCHEDULE: User chose a future date/time
          toast.info("Fuel Price Update Scheduled", {
            description:
              backendMessage ||
              "Fuel price changes have been queued for the scheduled target date and time.",
            duration: 10000,
          });
        } else {
          // ⚡ IMMEDIATE LIVE PUBLISH: Store is open and prices pushed live
          const count = data?.updatesApplied ?? 0;
          toast.success("Retail Fuel Prices Published Live", {
            description:
              backendMessage ||
              `Successfully updated ${count} grade${count === 1 ? "" : "s"} live on station registers.`,
            duration: 10000,
          });
        }

        setIsConfirmOpen(false);
      }

      setIsScheduled(false);

      queryClient.invalidateQueries({
        queryKey: ["fuel-pricing-history-logs", locationMongoId],
      });
      reloadPostgres();
    },
    onError: (err: any) => {
      if (handleApiErrorCheck(err)) return;

      const errorMessage =
        (isApiError(err) && err.message) ||
        "Transmission pipeline failed. Please re-verify values and try again.";

      toast.error("Transmission Pipeline Failure", {
        description: errorMessage,
        duration: 10000,
      });
    },
  });
  // const submitPricesMutation = useMutation({
  //   mutationFn: async ({
  //     payload,
  //     method,
  //     route,
  //   }: {
  //     payload: any;
  //     method: "post" | "put" | "delete";
  //     route: string;
  //   }) => {
  //     if (method === "delete") {
  //       return (await axios.delete(route, authHeader)).data;
  //     }
  //     return (await axios[method](route, payload, authHeader)).data;
  //   },
  //   onSuccess: (_: any, variables: any) => {
  //     if (variables.method === "delete") {
  //       toast.success("Pending Pricing Schedule Deleted Successfully");
  //       setIsRemoveScheduleOpen(false);
  //     } else if (variables.method === "put") {
  //       toast.success("Pricing Schedule Updated Successfully");
  //       setIsEditScheduleOpen(false);
  //     } else {
  //       toast.success(
  //         isScheduled
  //           ? "Fuel Price Update Scheduled Successfully"
  //           : "Retail Fuel Prices Dispatched",
  //       );
  //       setIsConfirmOpen(false);
  //     }
  //     setIsScheduled(false);

  //     queryClient.invalidateQueries({
  //       queryKey: ["fuel-pricing-history-logs", locationMongoId],
  //     });
  //     reloadPostgres();
  //   },
  //   onError: (err: any) => {
  //     if (handleAxiosErrorCheck(err)) return;
  //     toast.error("Transmission Pipeline Operation Aborted");
  //   },
  // });

  // Handlers & Helpers
  const handlePriceValueChange = (gradeId: string, inputString: string) => {
    setPrices((prev) => ({ ...prev, [gradeId]: inputString }));
  };

  const handleEditPriceValueChange = (gradeId: string, inputString: string) => {
    setEditScheduledPrices((prev) => ({ ...prev, [gradeId]: inputString }));
  };

  const validatePriceEntries = (targetPrices = prices) => {
    if (!locationMongoId) {
      toast.error("MongoDB context identification failed.");
      return false;
    }
    if (!stationGrades.some(({ gradeId }) => /^\d{4}$/.test(targetPrices[gradeId] ?? ""))) {
      toast.error("Please provide at least one complete 4-digit grade rate.");
      return false;
    }
    return true;
  };

  const handleOpenPublishNowConfirmation = () => {
    if (!validatePriceEntries()) return;
    setIsScheduled(false);
    setIsConfirmOpen(true);
  };

  const handleForwardScheduleToConfirmation = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validatePriceEntries()) return;
    if (!scheduledDateTime) {
      return toast.error("Please select a target date and time configuration.");
    }
    setIsScheduled(true);
    setIsSchedulePickerOpen(false);
    setIsConfirmOpen(true);
  };

  const handleExecuteConfirmedSubmission = () => {
    if (!validatePriceEntries()) return;
    const parsedPricePayload: Record<string, number> = {};
    stationGrades.forEach(({ gradeId }) => {
      const rawString = prices[gradeId] ?? "";
      if (/^\d{4}$/.test(rawString)) {
        parsedPricePayload[gradeId] = parseFloat(
          `${rawString.slice(0, 1)}.${rawString.slice(1)}`,
        );
      }
    });

    submitPricesMutation.mutate({
      type: "publish",
      payload: {
        locationId: locationMongoId,
        stationName: selectedSite,
        prices: parsedPricePayload,
        isScheduled,
        scheduledDateTime: isScheduled ? scheduledDateTime : null,
      },
    });
  };

  const handleExecuteUpdateSchedule = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validatePriceEntries(editScheduledPrices)) return;
    if (!scheduledDateTime) {
      return toast.error("Time zone configuration window blank.");
    }

    const parsedPricePayload: Record<string, number> = {};
    stationGrades.forEach(({ gradeId }) => {
      const rawString = editScheduledPrices[gradeId] ?? "";
      if (/^\d{4}$/.test(rawString)) {
        parsedPricePayload[gradeId] = parseFloat(
          `${rawString.slice(0, 1)}.${rawString.slice(1)}`,
        );
      }
    });

    submitPricesMutation.mutate({
      type: "update-schedule",
      payload: {
        locationId: locationMongoId,
        prices: parsedPricePayload,
        scheduledDateTime,
      },
    });
  };

  const handleExecuteDeleteSchedule = () => {
    submitPricesMutation.mutate({
      type: "cancel-schedule",
    });
  };

  const globalLoadingState =
    loadingMongo || ((loadingPostgres || catalog.isLoading) && canUpdateFuelPricing);

  return {
    // States
    prices,
    editScheduledPrices,
    isConfirmOpen,
    setIsConfirmOpen,
    isSchedulePickerOpen,
    setIsSchedulePickerOpen,
    isEditScheduleOpen,
    setIsEditScheduleOpen,
    isRemoveScheduleOpen,
    setIsRemoveScheduleOpen,
    isLogsOpen,
    setIsLogsOpen,
    isScheduled,
    setIsScheduled,
    scheduledDateTime,
    setScheduledDateTime,
    
    // Data & Flags
    canUpdateFuelPricing,
    dbLocation,
    stationGrades,
    gradeCatalogError: catalog.isError,
    locationMongoId,
    stationTimeZone,
    activePostgresPrices,
    hasExistingSchedule,
    activeScheduleTargetDate,
    historyLogPayload,
    loadingLogs,
    globalLoadingState,
    mongoError,

    // Operations
    handlePriceValueChange,
    handleEditPriceValueChange,
    handleOpenPublishNowConfirmation,
    handleForwardScheduleToConfirmation,
    handleExecuteConfirmedSubmission,
    handleExecuteUpdateSchedule,
    handleExecuteDeleteSchedule,
    submitPricesMutation,
    reloadPostgres,
  };
}
