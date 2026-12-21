import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useQueryClient } from '@tanstack/react-query';
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
import { useAuth } from "@/context/AuthContext";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPSlot,
} from "@/components/ui/input-otp";

import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Building2 } from "lucide-react";
import { isApiError } from '@/api/core/errors';
import { sitesApi } from '@/api/sites/sites.service';
import { siteKeys } from '@/api/sites/sites.queries';

export const Route = createFileRoute("/_navbarLayout/settings/sites/$id")({
  component: RouteComponent,
});

const CANADIAN_PROVINCES = [
  "Alberta",
  "British Columbia",
  "Manitoba",
  "New Brunswick",
  "Newfoundland and Labrador",
  "Nova Scotia",
  "Ontario",
  "Prince Edward Island",
  "Quebec",
  "Saskatchewan",
  "Northwest Territories",
  "Nunavut",
  "Yukon",
];

interface DayHours {
  open: string;
  close: string;
  isClosed: boolean;
}

type WeekDays =
  | "monday"
  | "tuesday"
  | "wednesday"
  | "thursday"
  | "friday"
  | "saturday"
  | "sunday";

type StoreHours = Record<WeekDays, DayHours>;

const DAYS_OF_WEEK: { key: WeekDays; label: string }[] = [
  { key: "monday", label: "Monday" },
  { key: "tuesday", label: "Tuesday" },
  { key: "wednesday", label: "Wednesday" },
  { key: "thursday", label: "Thursday" },
  { key: "friday", label: "Friday" },
  { key: "saturday", label: "Saturday" },
  { key: "sunday", label: "Sunday" },
];

const DEFAULT_STORE_HOURS: StoreHours = {
  monday: { open: "06:00", close: "22:00", isClosed: false },
  tuesday: { open: "06:00", close: "22:00", isClosed: false },
  wednesday: { open: "06:00", close: "22:00", isClosed: false },
  thursday: { open: "06:00", close: "22:00", isClosed: false },
  friday: { open: "06:00", close: "22:00", isClosed: false },
  saturday: { open: "06:00", close: "22:00", isClosed: false },
  sunday: { open: "06:00", close: "22:00", isClosed: false },
};

interface PushoverDevice {
  _id?: string;
  deviceName: string;
  notificationEnabled: boolean;
}

interface Register {
  _id?: string;
  number: string;
}

interface LocationForm {
  type: string;
  stationName: string;
  legalName: string;
  INDNumber: string;
  kardpollCode?: string;
  csoCode: string;
  timezone: string;
  email: string;
  sellsLottery?: boolean;
  bankStmtAccess?: boolean;
  managerEmails: string[];
  province: string;
  gasBuddyStationId?: string;
  gvmLocationName?: string;
  fuelInvoiceShipToName: string;
  fuelInvoiceCustomerId: string;
  pushOverUserKey: string;
  devices: PushoverDevice[];
  registers: Register[];
  storeHours: StoreHours;
}

function RouteComponent() {
  const [showDialog, setShowDialog] = useState(false);
  const [initialBalance, setInitialBalance] = useState("");
  const [hasInitialSafeBalance, setHasInitialSafeBalance] = useState<boolean | null>(null);
  const [managerEmails, setManagerEmails] = useState<string[]>([]);
  const [managerDialogOpen, setManagerDialogOpen] = useState(false);

  // --- Pushover State Machinery ---
  const [pushoverDialogOpen, setPushoverDialogOpen] = useState(false);
  const [newDeviceName, setNewDeviceName] = useState("");
  const [isSavingPushover, setIsSavingPushover] = useState(false);

  // --- Registers State Machinery ---
  const [registersDialogOpen, setRegistersDialogOpen] = useState(false);
  const [newRegisterNumber, setNewRegisterNumber] = useState("");
  const [isSavingRegisters, setIsSavingRegisters] = useState(false);

  const { id } = Route.useParams();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const access = user?.access || {};
  const [location, setLocation] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);

  const [users, setUsers] = useState<any[]>([]);
  const [selectedUsers, setSelectedUsers] = useState<string[]>([]);
  const [assignDialogOpen, setAssignDialogOpen] = useState(false);
  const [isSavingUsers, setIsSavingUsers] = useState(false);

  const [otp, setOtp] = useState("");
  const [timezones, setTimezones] = useState<string[]>([]);
  const [sageEntityId, setSageEntityId] = useState("");
  const [sageEntityKey, setSageEntityKey] = useState("");

  const [formData, setFormData] = useState<LocationForm>({
    type: "",
    stationName: "",
    legalName: "",
    INDNumber: "",
    kardpollCode: "",
    csoCode: "",
    timezone: "",
    email: "",
    sellsLottery: false,
    bankStmtAccess: true,
    managerEmails: [],
    province: "",
    gasBuddyStationId: "",
    gvmLocationName: "",
    fuelInvoiceShipToName: "",
    fuelInvoiceCustomerId: "",
    pushOverUserKey: "",
    devices: [],
    registers: [],
    storeHours: DEFAULT_STORE_HOURS,
  });

  useEffect(() => {
    try {
      const allZones = Intl.supportedValuesOf("timeZone");
      const americanZones = allZones.filter((tz) => tz.startsWith("America/"));
      setTimezones(americanZones);
    } catch {
      setTimezones([
        "America/New_York",
        "America/Chicago",
        "America/Denver",
        "America/Los_Angeles",
        "America/Toronto",
        "America/Vancouver",
        "America/Phoenix",
        "America/Anchorage",
        "America/Honolulu",
      ]);
    }
  }, []);

  const fetchLocation = async () => {
    setHasInitialSafeBalance(null);
    if (!access?.settings?.value) {
      setLocation(null);
      navigate({ to: "/no-access" });
      return;
    }

    try {
      const locData = await sitesApi.get(id);
      setLocation(locData);

      if (locData?.stationName) {
        setHasInitialSafeBalance(await sitesApi.hasSafesheet(locData.stationName));
      }
    } catch (error) {
      console.error("Error fetching location:", error);
      setLocation(null);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchLocation();
  }, [id, access?.settings?.value, navigate]);

  useEffect(() => {
    if (location && timezones.length > 0) {
      setFormData({
        type: location.type || "",
        stationName: location.stationName || "",
        legalName: location.legalName || "",
        INDNumber: location.INDNumber || "",
        kardpollCode: location.kardpollCode || "",
        csoCode: location.csoCode || "",
        email: location.email || "",
        timezone: location.timezone || timezones[0],
        sellsLottery: !!location.sellsLottery,
        // Unset (a site not yet backfilled) counts as on, like the schema default.
        bankStmtAccess: location.bankStmtAccess !== false,
        managerEmails: location.managerEmails || [],
        province: location.province || "Ontario",
        gasBuddyStationId: location.gasBuddyStationId || "",
        gvmLocationName: location.gvmLocationName || "",
        fuelInvoiceShipToName: location.fuelInvoiceShipToName || "",
        fuelInvoiceCustomerId: location.fuelInvoiceCustomerId || "",
        pushOverUserKey: location.pushOverUserKey || "",
        devices: location.devices || [],
        registers: location.registers || [],
        storeHours: location.storeHours
          ? { ...DEFAULT_STORE_HOURS, ...location.storeHours }
          : DEFAULT_STORE_HOURS,
      });
      setSageEntityId(location.sageEntityId ?? "");
      setSageEntityKey(location.sageEntityKey ?? "");
      setManagerEmails(location.managerEmails || []);
      setOtp(location.managerCode?.toString() || "");
    }
  }, [location, timezones]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const { fuelInvoiceShipToName, fuelInvoiceCustomerId, ...siteDetails } = formData;
    const shipToName = fuelInvoiceShipToName.trim().replace(/\s+/g, " ");
    const customerId = fuelInvoiceCustomerId.trim();
    const mappingChanged =
      shipToName !== (location?.fuelInvoiceShipToName || "") ||
      customerId !== (location?.fuelInvoiceCustomerId || "");
    const entityId = sageEntityId.trim();
    const entityKey = sageEntityKey.trim();
    const entityIdChanged = entityId !== (location?.sageEntityId ?? "").trim();
    const entityKeyChanged = entityKey !== (location?.sageEntityKey ?? "").trim();
    if (mappingChanged && Boolean(shipToName) !== Boolean(customerId)) {
      alert("Enter both the fuel invoice Ship To name and Sage AR Customer ID, or clear both.");
      return;
    }

    setLoading(true);
    try {
      await sitesApi.update(
        id,
        {
          ...siteDetails,
          ...(mappingChanged
            ? { fuelInvoiceShipToName: shipToName, fuelInvoiceCustomerId: customerId }
            : {}),
          ...(entityIdChanged ? { sageEntityId: entityId } : {}),
          ...(entityKeyChanged ? { sageEntityKey: entityKey } : {}),
          managerCode: otp,
          sellsLottery: !!formData.sellsLottery,
          bankStmtAccess: formData.bankStmtAccess !== false,
        },
        'details',
      );

      await queryClient.invalidateQueries({ queryKey: siteKeys.all });
      alert(`Location: ${formData.stationName} has been updated successfully!`);
      await fetchLocation(); // Pull clean database states
    } catch (error) {
      console.error(error);
      if ((mappingChanged || entityIdChanged || entityKeyChanged) && isApiError(error) && error.status === 400) {
        alert(error.message);
        return;
      }
      alert("Failed to update location. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleAddInitialSafeBalance = async () => {
    if (!initialBalance) return alert("Please enter an initial safe balance.");
    try {
      if (!location?.stationName) return;
      await sitesApi.createSafesheet(location.stationName, Number(initialBalance));

      alert(`Initial safe balance added for ${location.stationName}.`);
      setHasInitialSafeBalance(true);
      setInitialBalance("");
      setShowDialog(false);
    } catch (err: any) {
      if (isApiError(err) && err.status === 403) {
        navigate({ to: "/no-access" });
        return;
      }
      console.error(err);
      alert(err instanceof Error ? err.message : "Failed to add the initial safe balance.");
    }
  };

  const fetchUsersData = async () => {
    try {
      const allUsers = await sitesApi.listAssignableUsers(location?.stationName || 'site');
      setUsers(allUsers);

      if (location?.stationName) {
        const currentlyAssigned = allUsers
          .filter(
            (u: any) => u.site_access && u.site_access[location.stationName],
          )
          .map((u: any) => u._id);
        setSelectedUsers(currentlyAssigned);
      }
    } catch (err) {
      console.error("Failed to load users for assignment", err);
    }
  };

  useEffect(() => {
    if (location?.stationName) {
      fetchUsersData();
    }
  }, [location?.stationName]);

  const toggleUserSelection = (userId: string, isActive: boolean) => {
    if (!isActive) return;
    setSelectedUsers((prev) =>
      prev.includes(userId)
        ? prev.filter((id) => id !== userId)
        : [...prev, userId],
    );
  };

  const saveUserAssignments = async () => {
    setIsSavingUsers(true);
    try {
      if (!location?.stationName) return;
      await sitesApi.assignUsers(id, location.stationName, selectedUsers);
      alert("User assignments updated successfully");
      setAssignDialogOpen(false);
    } catch (err) {
      console.error(err);
      alert("Failed to update assignments");
    } finally {
      setIsSavingUsers(false);
    }
  };

  // --- Granular Pushover Form Actions ---
  const handleAddDeviceRecord = () => {
    const cleanString = newDeviceName.trim();
    if (!cleanString) return;

    if (
      formData.devices.some(
        (d) => d.deviceName.toLowerCase() === cleanString.toLowerCase(),
      )
    ) {
      return alert("A device configuration with this specific label exists.");
    }

    setFormData({
      ...formData,
      devices: [
        ...formData.devices,
        { deviceName: cleanString, notificationEnabled: true },
      ],
    });
    setNewDeviceName("");
  };

  const handleToggleDeviceState = (index: number) => {
    const deepCopiedArray = [...formData.devices];
    deepCopiedArray[index].notificationEnabled =
      !deepCopiedArray[index].notificationEnabled;
    setFormData({ ...formData, devices: deepCopiedArray });
  };

  const handleRemoveDeviceRecord = (index: number) => {
    setFormData({
      ...formData,
      devices: formData.devices.filter((_, i) => i !== index),
    });
  };

  const handleSavePushoverConfiguration = async () => {
    setIsSavingPushover(true);
    try {
      await sitesApi.update(
        id,
        {
          ...formData,
          managerCode: otp,
        },
        'pushover',
      );

      await queryClient.invalidateQueries({ queryKey: siteKeys.all });
      alert("Pushover notification routing array updated successfully!");
      setPushoverDialogOpen(false);
      await fetchLocation();
    } catch (error) {
      console.error(error);
      alert("Failed to update Pushover payload records.");
    } finally {
      setIsSavingPushover(false);
    }
  };

  // --- Granular Registers Form Actions ---
  const handleAddRegisterRecord = () => {
    const cleanNumber = newRegisterNumber.trim();
    if (!cleanNumber) return;

    if (
      formData.registers.some(
        (r) => r.number.toLowerCase() === cleanNumber.toLowerCase(),
      )
    ) {
      return alert("A register with this number already exists.");
    }

    setFormData({
      ...formData,
      registers: [...formData.registers, { number: cleanNumber }],
    });
    setNewRegisterNumber("");
  };

  const handleUpdateRegisterNumber = (index: number, value: string) => {
    const deepCopiedArray = [...formData.registers];
    deepCopiedArray[index] = { ...deepCopiedArray[index], number: value };
    setFormData({ ...formData, registers: deepCopiedArray });
  };

  const handleRemoveRegisterRecord = (index: number) => {
    setFormData({
      ...formData,
      registers: formData.registers.filter((_, i) => i !== index),
    });
  };

  const handleSaveRegistersConfiguration = async () => {
    const trimmed = formData.registers.map((r) => ({
      ...r,
      number: r.number.trim(),
    }));
    const seen = new Set<string>();
    for (const r of trimmed) {
      if (!r.number) return alert("Register numbers cannot be blank.");
      const key = r.number.toLowerCase();
      if (seen.has(key))
        return alert(`Duplicate register number: "${r.number}"`);
      seen.add(key);
    }

    setIsSavingRegisters(true);
    try {
      await sitesApi.update(
        id,
        { ...formData, registers: trimmed, managerCode: otp },
        'registers',
      );

      await queryClient.invalidateQueries({ queryKey: siteKeys.all });
      alert("Registers updated successfully!");
      setRegistersDialogOpen(false);
      await fetchLocation();
    } catch (error) {
      console.error(error);
      alert("Failed to update registers.");
    } finally {
      setIsSavingRegisters(false);
    }
  };

  const handleHourChange = (
    day: WeekDays,
    field: "open" | "close",
    value: string,
  ) => {
    setFormData((prev) => ({
      ...prev,
      storeHours: {
        ...prev.storeHours,
        [day]: {
          ...prev.storeHours[day],
          [field]: value,
        },
      },
    }));
  };

  const handleClosedToggle = (day: WeekDays, isClosed: boolean) => {
    setFormData((prev) => ({
      ...prev,
      storeHours: {
        ...prev.storeHours,
        [day]: {
          ...prev.storeHours[day],
          isClosed,
          open: isClosed ? "" : prev.storeHours[day].open || "06:00",
          close: isClosed ? "" : prev.storeHours[day].close || "22:00",
        },
      },
    }));
  };

  if (!location)
    return <div className="p-4 text-red-500">Location not found</div>;

  return (
    <div className="max-w-7xl mx-auto p-8">
      <Card>
        <CardHeader className="pb-6 border-b">
          <div className="flex flex-wrap items-center justify-between gap-4">
            {/* Icon + title/subtitle on the left */}
            <div className="flex items-center gap-4">
              <div className="h-12 w-12 rounded-xl bg-blue-100 flex items-center justify-center text-blue-600 shrink-0">
                <Building2 className="h-6 w-6" />
              </div>
              <div>
                <CardTitle className="text-2xl font-extrabold tracking-tight text-slate-900">
                  Edit Location
                </CardTitle>
                <p className="text-sm text-muted-foreground">
                  {formData.stationName || "Untitled Site"}
                </p>
              </div>
            </div>

            {/* Toolbar on the right */}
            <div className="flex flex-wrap items-center gap-3">
              {/* Sells Lottery Toggle Group */}
              <div className="flex items-center gap-2 bg-slate-50 border px-3 py-1.5 rounded-lg text-sm">
                <span className="text-muted-foreground font-medium">
                  Sells Lottery
                </span>
                <button
                  type="button"
                  aria-pressed={!!formData.sellsLottery}
                  onClick={() =>
                    setFormData({
                      ...formData,
                      sellsLottery: !formData.sellsLottery,
                    })
                  }
                  className={`relative inline-flex items-center h-5 rounded-full w-10 transition-colors duration-150 ${formData.sellsLottery ? "bg-green-500" : "bg-gray-300"}`}
                >
                  <span
                    className={`inline-block w-3 h-3 bg-white rounded-full transform transition-transform duration-150 ${formData.sellsLottery ? "translate-x-5" : "translate-x-1"}`}
                  />
                </button>
              </div>

              {/* Bank Statement Access Toggle Group */}
              <div className="flex items-center gap-2 bg-slate-50 border px-3 py-1.5 rounded-lg text-sm">
                <span className="text-muted-foreground font-medium">
                  Bank Statement Access
                </span>
                <button
                  type="button"
                  aria-pressed={formData.bankStmtAccess !== false}
                  onClick={() =>
                    setFormData({
                      ...formData,
                      bankStmtAccess: formData.bankStmtAccess === false,
                    })
                  }
                  className={`relative inline-flex items-center h-5 rounded-full w-10 transition-colors duration-150 ${formData.bankStmtAccess !== false ? "bg-green-500" : "bg-gray-300"}`}
                >
                  <span
                    className={`inline-block w-3 h-3 bg-white rounded-full transform transition-transform duration-150 ${formData.bankStmtAccess !== false ? "translate-x-5" : "translate-x-1"}`}
                  />
                </button>
              </div>

              <Button
                variant="outline"
                type="button"
                onClick={() => setAssignDialogOpen(true)}
              >
                Assigned Users ({selectedUsers.length})
              </Button>

              {hasInitialSafeBalance === false && (
                <Button
                  variant="default"
                  type="button"
                  onClick={() => setShowDialog(true)}
                >
                  Add Initial Safe Balance
                </Button>
              )}

              <Button
                variant="outline"
                type="button"
                className="border-amber-500 text-amber-600 hover:bg-amber-50"
                onClick={() => setPushoverDialogOpen(true)}
              >
                🔔 Manage Pushover (
                {formData.devices.filter((d) => d.notificationEnabled).length}{" "}
                Active)
              </Button>

              <Button
                variant="outline"
                type="button"
                className="border-slate-500 text-slate-600 hover:bg-slate-50"
                onClick={() => setRegistersDialogOpen(true)}
              >
                Manage Registers ({formData.registers.length})
              </Button>
            </div>
          </div>
        </CardHeader>

        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-8">
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
              {/* Column 1: Identity */}
              <div className="p-6 border rounded-xl bg-white shadow-sm space-y-4">
                <h3 className="text-xs font-bold uppercase text-slate-400 tracking-widest">
                  Identity
                </h3>

                <div>
                  <Label className="block font-medium mb-1">Type</Label>
                  <Select
                    value={formData.type}
                    onValueChange={(value) =>
                      setFormData({ ...formData, type: value })
                    }
                  >
                    <SelectTrigger className="w-full rounded-md border border-gray-300">
                      <SelectValue placeholder="Select Type" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="store">Store</SelectItem>
                      <SelectItem value="backoffice">Backoffice</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {[
                  { label: "Station Name", name: "stationName" },
                  { label: "Legal Name", name: "legalName" },
                  { label: "IND Number", name: "INDNumber" },
                  { label: "CSO Code", name: "csoCode" },
                  { label: "Kardpoll Code", name: "kardpollCode" },
                ].map((field) => (
                  <div key={field.name}>
                    <Label className="block font-medium mb-1">
                      {field.label}
                    </Label>
                    <Input
                      type="text"
                      name={field.name}
                      value={String(
                        formData[field.name as keyof LocationForm] ?? "",
                      )}
                      onChange={(e) =>
                        setFormData({
                          ...formData,
                          [field.name]: e.target.value,
                        })
                      }
                      className="border border-gray-300 rounded-md px-3 py-2 w-full focus:ring-2 focus:ring-blue-500 focus:outline-none"
                      required={[
                        "stationName",
                        "legalName",
                        "INDNumber",
                        "csoCode",
                      ].includes(field.name)}
                    />
                  </div>
                ))}
              </div>

              {/* Column 2: Contact & Region */}
              <div className="p-6 border rounded-xl bg-slate-50/50 space-y-4">
                <h3 className="text-xs font-bold uppercase text-slate-400 tracking-widest">
                  Contact &amp; Region
                </h3>

                <div>
                  <Label className="block font-medium mb-1">
                    Station Email
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      type="text"
                      name="email"
                      value={String(formData.email ?? "")}
                      onChange={(e) =>
                        setFormData({ ...formData, email: e.target.value })
                      }
                      className="border border-gray-300 rounded-md px-3 py-2 w-full focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                      required
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="whitespace-nowrap border-blue-500 text-blue-600 hover:bg-blue-50 bg-white"
                      onClick={() => setManagerDialogOpen(true)}
                    >
                      Manage Managers ({managerEmails.length})
                    </Button>
                  </div>

                  {managerEmails.length > 0 && (
                    <p className="text-[11px] text-gray-500 mt-1 italic">
                      Notifications also CC'd to: {managerEmails.join(", ")}
                    </p>
                  )}
                </div>

                <div>
                  <Label className="block font-medium mb-1">Province</Label>
                  <Select
                    value={formData.province}
                    onValueChange={(value) =>
                      setFormData({ ...formData, province: value })
                    }
                  >
                    <SelectTrigger className="w-full rounded-md border border-gray-300 bg-white">
                      <SelectValue placeholder="Select Province" />
                    </SelectTrigger>
                    <SelectContent className="max-h-64 overflow-y-auto">
                      {CANADIAN_PROVINCES.map((prov) => (
                        <SelectItem key={prov} value={prov}>
                          {prov}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label className="block font-medium mb-1">Timezone</Label>
                  <Select
                    value={formData.timezone}
                    onValueChange={(value) =>
                      setFormData({ ...formData, timezone: value })
                    }
                  >
                    <SelectTrigger className="w-full rounded-md border border-gray-300 bg-white">
                      <SelectValue placeholder="Select Timezone" />
                    </SelectTrigger>
                    <SelectContent className="max-h-64 overflow-y-auto">
                      {timezones.map((tz) => (
                        <SelectItem key={tz} value={tz}>
                          {tz}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>

                <div>
                  <Label
                    htmlFor="gasBuddyStationId"
                    className="block font-medium mb-1"
                  >
                    GasBuddy Station ID
                  </Label>
                  <Input
                    id="gasBuddyStationId"
                    type="text"
                    placeholder="e.g., 205339"
                    value={formData.gasBuddyStationId || ""}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        gasBuddyStationId: e.target.value,
                      })
                    }
                    className="border border-gray-300 rounded-md px-3 py-2 w-full focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                  />
                </div>

                <div>
                  <Label
                    htmlFor="gvmLocationName"
                    className="block font-medium mb-1"
                  >
                    GVM Location Name
                  </Label>
                  <Input
                    id="gvmLocationName"
                    type="text"
                    placeholder="Must match the location dropdown in GVM Unifi's pricing page"
                    value={formData.gvmLocationName || ""}
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        gvmLocationName: e.target.value,
                      })
                    }
                    className="border border-gray-300 rounded-md px-3 py-2 w-full focus:ring-2 focus:ring-blue-500 focus:outline-none bg-white"
                  />
                </div>
              </div>

              {/* Column 3: Security & Access */}
              <div className="p-6 border rounded-xl bg-white shadow-sm space-y-4 flex flex-col">
                <h3 className="text-xs font-bold uppercase text-slate-400 tracking-widest">
                  Security &amp; Access
                </h3>

                <div>
                  <Label className="block font-medium mb-1">Manager Code</Label>
                  <div className="flex justify-center">
                    <InputOTP maxLength={4} value={otp} onChange={setOtp}>
                      <InputOTPGroup>
                        <InputOTPSlot index={0} />
                        <InputOTPSlot index={1} />
                        <InputOTPSlot index={2} />
                        <InputOTPSlot index={3} />
                      </InputOTPGroup>
                    </InputOTP>
                  </div>
                </div>

                <fieldset className="space-y-3">
                  <legend className="text-sm font-semibold">Fuel Invoicing</legend>
                  <p id="fuel-invoice-mapping-help" className="text-sm text-slate-600">
                    Enter the Ship To name as printed on the invoice, before the
                    street address, and its Sage Intacct AR Customer ID. Clear
                    both fields to remove this mapping.
                  </p>
                  <div>
                    <Label htmlFor="fuelInvoiceShipToName" className="block font-medium mb-1">
                      Fuel invoice Ship To name
                    </Label>
                    <Input
                      id="fuelInvoiceShipToName"
                      aria-describedby="fuel-invoice-mapping-help"
                      maxLength={150}
                      value={formData.fuelInvoiceShipToName}
                      onChange={(e) =>
                        setFormData({ ...formData, fuelInvoiceShipToName: e.target.value })
                      }
                    />
                  </div>
                  <div>
                    <Label htmlFor="fuelInvoiceCustomerId" className="block font-medium mb-1">
                      Sage AR Customer ID
                    </Label>
                    <Input
                      id="fuelInvoiceCustomerId"
                      aria-describedby="fuel-invoice-mapping-help"
                      maxLength={64}
                      value={formData.fuelInvoiceCustomerId}
                      onChange={(e) =>
                        setFormData({ ...formData, fuelInvoiceCustomerId: e.target.value })
                      }
                    />
                  </div>
                </fieldset>

                <fieldset className="space-y-3">
                  <legend className="text-sm font-semibold">Sage Intacct Entity</legend>
                  <div>
                    <Label htmlFor="sageEntityId" className="block font-medium mb-1">
                      Sage Entity ID
                    </Label>
                    <Input
                      id="sageEntityId"
                      placeholder="e.g. G230"
                      maxLength={64}
                      value={sageEntityId}
                      onChange={(e) => setSageEntityId(e.target.value)}
                    />
                  </div>
                  <div>
                    <Label htmlFor="sageEntityKey" className="block font-medium mb-1">
                      Sage Entity Record Key
                    </Label>
                    <Input
                      id="sageEntityKey"
                      aria-describedby="sage-entity-key-help"
                      placeholder="e.g. 152"
                      maxLength={64}
                      value={sageEntityKey}
                      onChange={(e) => setSageEntityKey(e.target.value)}
                    />
                    <p id="sage-entity-key-help" className="mt-1 text-sm text-slate-600">
                      Use the Sage record key for Desk Other Receipts and site lookups.
                    </p>
                  </div>
                </fieldset>

                <div className="flex-1" />

                <Button type="submit" disabled={loading} className="w-full">
                  {loading ? "Saving..." : "Save Changes"}
                </Button>
              </div>
            </div>

            {/* --- STORE HOURS SECTION (full width) --- */}
            <div className="p-6 border rounded-xl bg-white shadow-sm space-y-3">
              <h3 className="text-xs font-bold uppercase text-slate-400 tracking-widest">
                Store Operating Hours
              </h3>
              <div className="border rounded-xl p-4 bg-slate-50/50 space-y-3">
                <div className="grid grid-cols-12 gap-2 text-xs font-semibold text-slate-500 uppercase px-1">
                  <span className="col-span-3">Day</span>
                  <span className="col-span-3">Open</span>
                  <span className="col-span-3">Close</span>
                  <span className="col-span-3 text-center">Closed All Day</span>
                </div>

                {DAYS_OF_WEEK.map(({ key, label }) => {
                  const dayData = formData.storeHours[key];
                  return (
                    <div
                      key={key}
                      className="grid grid-cols-12 gap-2 items-center bg-white border p-2.5 rounded-lg text-sm"
                    >
                      <span className="col-span-3 font-medium text-slate-800">
                        {label}
                      </span>

                      <div className="col-span-3">
                        <Input
                          type="time"
                          disabled={dayData.isClosed}
                          value={dayData.open}
                          onChange={(e) =>
                            handleHourChange(key, "open", e.target.value)
                          }
                          className="h-8 text-xs bg-white"
                        />
                      </div>

                      <div className="col-span-3">
                        <Input
                          type="time"
                          disabled={dayData.isClosed}
                          value={dayData.close}
                          onChange={(e) =>
                            handleHourChange(key, "close", e.target.value)
                          }
                          className="h-8 text-xs bg-white"
                        />
                      </div>

                      <div className="col-span-3 flex justify-center items-center">
                        <button
                          type="button"
                          aria-pressed={dayData.isClosed}
                          onClick={() =>
                            handleClosedToggle(key, !dayData.isClosed)
                          }
                          className={`relative inline-flex items-center h-5 rounded-full w-9 transition-colors ${
                            dayData.isClosed ? "bg-red-500" : "bg-gray-300"
                          }`}
                        >
                          <span
                            className={`inline-block w-3 h-3 bg-white rounded-full transform transition-transform ${
                              dayData.isClosed
                                ? "translate-x-5"
                                : "translate-x-1"
                            }`}
                          />
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </form>
        </CardContent>
      </Card>

      {/* --- PUSHOVER HARDWARE MANAGER MODAL --- */}
      <Dialog open={pushoverDialogOpen} onOpenChange={setPushoverDialogOpen}>
        <DialogContent className="max-w-xl max-h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-xl">
              Fuel Pricing Pushover Integration
            </DialogTitle>
            <p className="text-xs text-muted-foreground">
              Define the store Pushover account keys and activate specific
              counter tablets to process looped sound sequences.
            </p>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto my-2 space-y-4 pr-1">
            <div className="space-y-1.5">
              <Label
                htmlFor="pushOverUserKey"
                className="font-semibold text-sm"
              >
                Pushover User/Group Key
              </Label>
              <div className="relative group">
                <Input
                  id="pushOverUserKey"
                  // FIXED: Uses password type by default, switches securely to normal text on hover via Tailwind variants
                  type="password"
                  placeholder="••••••••••••••••••••••••••••••••"
                  value={formData.pushOverUserKey}
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      pushOverUserKey: e.target.value,
                    })
                  }
                  className="font-mono text-sm tracking-widest group-hover:tracking-normal group-hover:[type='text'] transition-all duration-150"
                />
                <div className="absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none text-xs text-muted-foreground opacity-70 group-hover:opacity-0 transition-opacity">
                  Hover to reveal
                </div>
              </div>
            </div>

            <div className="border rounded-xl p-4 bg-slate-50/50 space-y-3">
              <Label className="font-semibold text-sm block">
                Provision Hardware Targets
              </Label>

              <div className="flex gap-2">
                <Input
                  type="text"
                  placeholder="e.g., burl_tablet_1"
                  value={newDeviceName}
                  onChange={(e) => setNewDeviceName(e.target.value)}
                  onKeyDown={(e) =>
                    e.key === "Enter" &&
                    (e.preventDefault(), handleAddDeviceRecord())
                  }
                  className="bg-white"
                />
                <Button type="button" onClick={handleAddDeviceRecord}>
                  Add Device
                </Button>
              </div>

              <div className="space-y-1.5 mt-2 max-h-48 overflow-y-auto">
                {formData.devices.length === 0 ? (
                  <p className="text-xs text-gray-400 italic py-2 text-center">
                    No terminal devices provisioned for this site.
                  </p>
                ) : (
                  formData.devices.map((device, idx) => (
                    <div
                      key={idx}
                      className="flex items-center justify-between bg-white border p-2.5 rounded-lg text-sm"
                    >
                      <div className="flex flex-col">
                        <span className="font-mono font-medium text-slate-800">
                          {device.deviceName}
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <div className="flex items-center gap-1.5">
                          <span className="text-xs text-slate-500">
                            Enabled
                          </span>
                          <button
                            type="button"
                            onClick={() => handleToggleDeviceState(idx)}
                            className={`relative inline-flex items-center h-5 rounded-full w-9 transition-colors ${device.notificationEnabled ? "bg-green-500" : "bg-gray-300"}`}
                          >
                            <span
                              className={`inline-block w-3 h-3 bg-white rounded-full transform transition-transform ${device.notificationEnabled ? "translate-x-5" : "translate-x-1"}`}
                            />
                          </button>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="text-red-500 hover:text-red-700 hover:bg-red-50 h-7 px-2"
                          onClick={() => handleRemoveDeviceRecord(idx)}
                        >
                          Remove
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <DialogFooter className="pt-3 border-t">
            <Button
              variant="outline"
              onClick={() => setPushoverDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              onClick={handleSavePushoverConfiguration}
              disabled={isSavingPushover}
            >
              {isSavingPushover ? "Saving..." : "Save Route Configuration"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* --- REGISTERS MANAGER MODAL --- */}
      <Dialog open={registersDialogOpen} onOpenChange={setRegistersDialogOpen}>
        <DialogContent className="max-w-xl max-h-[85vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-xl">Manage Registers</DialogTitle>
            <p className="text-xs text-muted-foreground">
              Registers/tills available at this site. The PO form only shows a
              Register selector once 2 or more are configured here.
            </p>
          </DialogHeader>

          <div className="flex-1 overflow-y-auto my-2 space-y-4 pr-1">
            <div className="border rounded-xl p-4 bg-slate-50/50 space-y-3">
              <Label className="font-semibold text-sm block">Registers</Label>

              <div className="flex gap-2">
                <Input
                  type="text"
                  placeholder="e.g., 1"
                  value={newRegisterNumber}
                  onChange={(e) => setNewRegisterNumber(e.target.value)}
                  onKeyDown={(e) =>
                    e.key === "Enter" &&
                    (e.preventDefault(), handleAddRegisterRecord())
                  }
                  className="bg-white"
                />
                <Button type="button" onClick={handleAddRegisterRecord}>
                  Add Register
                </Button>
              </div>

              <div className="space-y-1.5 mt-2 max-h-48 overflow-y-auto">
                {formData.registers.length === 0 ? (
                  <p className="text-xs text-gray-400 italic py-2 text-center">
                    No registers configured for this site.
                  </p>
                ) : (
                  formData.registers.map((reg, idx) => (
                    <div
                      key={reg._id ?? idx}
                      className="flex items-center justify-between bg-white border p-2.5 rounded-lg text-sm gap-3"
                    >
                      <Input
                        type="text"
                        value={reg.number}
                        onChange={(e) =>
                          handleUpdateRegisterNumber(idx, e.target.value)
                        }
                        className="font-mono font-medium text-slate-800 h-8"
                      />
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="text-red-500 hover:text-red-700 hover:bg-red-50 h-7 px-2"
                        onClick={() => handleRemoveRegisterRecord(idx)}
                      >
                        Remove
                      </Button>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>

          <DialogFooter className="pt-3 border-t">
            <Button
              variant="outline"
              onClick={() => setRegistersDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              onClick={handleSaveRegistersConfiguration}
              disabled={isSavingRegisters}
            >
              {isSavingRegisters ? "Saving..." : "Save Registers"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* --- REMAINDER DIALOGS PRESERVED UNCHANGED --- */}
      <Dialog open={showDialog} onOpenChange={setShowDialog}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Add Initial Safe Balance</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <Label>Initial Balance</Label>
            <Input
              type="number"
              placeholder="Enter initial balance"
              value={initialBalance}
              onChange={(e: any) => setInitialBalance(e.target.value)}
            />
          </div>
          <DialogFooter className="pt-4">
            <Button onClick={() => setShowDialog(false)} variant="outline">
              Cancel
            </Button>
            <Button onClick={handleAddInitialSafeBalance}>Add Initial Safe Balance</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={assignDialogOpen} onOpenChange={setAssignDialogOpen}>
        <DialogContent className="max-w-3xl h-[80vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-2xl">
              Manage Site Access: {location?.stationName}
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto mt-4 pr-2">
            <div className="grid grid-cols-1 gap-2">
              {users.map((u) => {
                const isActive = u.is_active !== false;
                return (
                  <div
                    key={u._id}
                    className={`flex items-center justify-between p-4 border rounded-xl transition-all ${isActive ? "hover:bg-slate-50 border-slate-200" : "bg-slate-100 border-slate-200 opacity-60 cursor-not-allowed"}`}
                  >
                    <div className="flex flex-col">
                      <span
                        className={`font-semibold text-lg ${!isActive && "text-slate-500"}`}
                      >
                        {u.firstName} {u.lastName}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {u.email}
                        <span
                          className={`ml-2 font-mono px-2 py-0.5 rounded text-xs uppercase ${isActive ? "text-blue-600 bg-blue-50" : "text-red-600 bg-red-50 font-bold"}`}
                        >
                          [
                          {!isActive
                            ? "INACTIVE"
                            : u.role?.role_name || "No Role"}
                          ]
                        </span>
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      disabled={!isActive}
                      className={`h-6 w-6 rounded-md border-gray-300 text-primary focus:ring-primary ${isActive ? "cursor-pointer" : "cursor-not-allowed"}`}
                      checked={selectedUsers.includes(u._id)}
                      onChange={() => toggleUserSelection(u._id, isActive)}
                    />
                  </div>
                );
              })}
            </div>
          </div>
          <DialogFooter className="pt-4 border-t mt-4">
            <Button
              variant="outline"
              onClick={() => setAssignDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              onClick={saveUserAssignments}
              disabled={isSavingUsers}
              className="min-w-[120px]"
            >
              {isSavingUsers ? "Saving..." : "Save Changes"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={managerDialogOpen} onOpenChange={setManagerDialogOpen}>
        <DialogContent className="max-w-3xl h-[80vh] flex flex-col">
          <DialogHeader>
            <DialogTitle className="text-2xl">
              Assign Manager Notifications: {location?.stationName}
            </DialogTitle>
          </DialogHeader>
          <div className="flex-1 overflow-y-auto mt-4 pr-2">
            <div className="grid grid-cols-1 gap-2">
              {users.map((u) => {
                const isActive = u.is_active !== false;
                return (
                  <div
                    key={u._id}
                    className={`flex items-center justify-between p-4 border rounded-xl transition-all ${isActive ? "hover:bg-slate-50 border-slate-200" : "bg-slate-100 opacity-60"}`}
                  >
                    <div className="flex flex-col">
                      <span className="font-semibold text-lg">
                        {u.firstName} {u.lastName}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {u.email}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      disabled={!isActive}
                      className="h-6 w-6 rounded-md cursor-pointer"
                      checked={managerEmails.includes(u.email)}
                      onChange={() =>
                        setManagerEmails((prev) =>
                          prev.includes(u.email)
                            ? prev.filter((e) => e !== u.email)
                            : [...prev, u.email],
                        )
                      }
                    />
                  </div>
                );
              })}
            </div>
          </div>
          <DialogFooter className="pt-4 border-t mt-4">
            <Button
              variant="outline"
              onClick={() => setManagerDialogOpen(false)}
            >
              Cancel
            </Button>
            <Button
              onClick={() => {
                setFormData({ ...formData, managerEmails });
                setManagerDialogOpen(false);
              }}
            >
              Confirm Selection
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
