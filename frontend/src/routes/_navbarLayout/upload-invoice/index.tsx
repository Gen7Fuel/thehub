import { useState, useEffect } from "react";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/custom/datePicker";
import { useSite } from "@/context/SiteContext";
import { LocationPicker } from "@/components/custom/locationPicker";
import { useAuth } from "@/context/AuthContext";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  InvoiceVendorSelect,
  EDI_VENDORS_CONFIG,
  type VendorData,
} from "@/components/custom/invoiceVendorSelect";
import { Loader2, AlertTriangle } from "lucide-react";
import { InvoicePhotos } from "@/components/custom/invoicePhotos";
import { invoiceUploadService, type InvoicePage } from "@/api/invoice-upload/invoice-upload.service";

export const Route = createFileRoute("/_navbarLayout/upload-invoice/")({
  component: RouteComponent,
});

function RouteComponent() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const { selectedSite } = useSite();
  const [site, setSite] = useState(selectedSite || user?.location || "");

  // ----------------------------------------------------
  // Form Field States
  // ----------------------------------------------------
  const [invoiceDate, setInvoiceDate] = useState<Date | undefined>(new Date());
  const [vendorCode, setVendorCode] = useState<string>("");
  const [vendorName, setVendorName] = useState<string>("");
  const [docNumber, setDocNumber] = useState<string>("");
  const [mop, setMop] = useState<string>("");
  const [checkNumber, setCheckNumber] = useState<string>("");
  const [cost, setCost] = useState<number | "">("");

  const [vendors, setVendors] = useState<VendorData[]>([]);
  const [isLoadingVendors, setIsLoadingVendors] = useState<boolean>(true);

  // ----------------------------------------------------
  // Image Storage & Presentation States
  // ----------------------------------------------------
  const [invoiceImages, setInvoiceImages] = useState<InvoicePage[]>([]);
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false);

  const paymentMethods = [
    { value: "cash", label: "Cash" },
    { value: "credit", label: "Credit" },
    { value: "check", label: "Check" },
    { value: "money_order", label: "Money Orders" },
    { value: "eft", label: "EFT" },
    { value: "credit_card", label: "Credit Card" },
  ];

  // Fetch Live SQL Vendors on Mount
  useEffect(() => {
    const fetchVendors = async () => {
      try {
        setIsLoadingVendors(true);
        const json = await invoiceUploadService.vendors<{ success: boolean; vendors: VendorData[] }>();
        if (json.success && Array.isArray(json.vendors)) {
          setVendors(json.vendors);
        }
      } catch (err) {
        console.error("Failed fetching master vendor list:", err);
      } finally {
        setIsLoadingVendors(false);
      }
    };
    fetchVendors();
  }, []);

  // Reset check number if mop changes; Update vendorName when vendorCode changes
  useEffect(() => {
    if (mop !== "check") setCheckNumber("");

    if (vendorCode) {
      const match = vendors.find((v) => v.code === vendorCode);
      if (match) {
        setVendorName(match.name);
      }
    } else {
      setVendorName("");
    }
  }, [mop, vendorCode, vendors]);

  const handleVendorChange = (selectedCode: string) => {
    const ediConfig = EDI_VENDORS_CONFIG[selectedCode];

    if (ediConfig) {
      // Check if the current site is in the exclusion list
      const isExcluded = ediConfig.excludedSites.includes(site);

      // If the site is NOT excluded, EDI is active -> Block upload and show notice
      if (!isExcluded) {
        const isEdiForAllStores = ediConfig.excludedSites.length === 0;

        alert(
          `Notice: You do not need to upload invoices for ${ediConfig.name}.\n\n` +
            `Invoices for this vendor are automatically received and processed directly in the back office system for ${
              isEdiForAllStores ? "all stores" : site
            }.`,
        );

        // Clear vendor field selection
        setVendorCode("");
        setVendorName("");
        return;
      }
    }

    // If the store IS excluded (or vendor isn't in config), allow normal selection
    setVendorCode(selectedCode);
  };

  // -----------------------------------------------------
  // 🚀 Submission Pipeline
  // -----------------------------------------------------
  // Add "site" to the validation criteria
  const isFormValid =
    site && // 🚀 Enforces that a location is actively selected
    invoiceDate &&
    vendorCode &&
    docNumber &&
    mop &&
    (mop !== "check" || checkNumber) &&
    cost !== "" &&
    // cost > 0 &&
    invoiceImages.length > 0;

  const handleSubmit = async () => {
    if (!isFormValid) return;

    try {
      setIsSubmitting(true);

      const photos = await invoiceUploadService.resolvePhotos(invoiceImages, "create");
      const payload = {
        siteName: site, // 🚀 Explicitly passing station name (e.g. "Station Alpha")
        invoiceDate: invoiceDate
          ? invoiceDate.toISOString()
          : new Date().toISOString(),
        vendorCode,
        vendorName,
        docNumber,
        methodOfPayment: mop,
        checkNumber: mop === "check" ? checkNumber : null,
        totalCost: Number(cost),
        invoiceImages: photos,
      };

      const json = await invoiceUploadService.create<typeof payload, { success: boolean; message: string }>(payload);

      if (json.success) {
        alert(`${json.message}`);
        navigate({ to: "/upload-invoice/list" });
      }
    } catch (err: any) {
      console.error("Final submission pipeline failure:", err);
      alert(
        `Submission Failed:\n${err.message || "An unexpected error occurred saving invoice."}`,
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="w-full max-w-7xl px-4 py-4">
      <div className="bg-white border border-slate-200 shadow-sm rounded-xl p-6 space-y-8">
        {/* Form Grid */}
        <div>
          <h2 className="text-base font-bold text-slate-800 mb-4">
            Invoice Metadata
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 items-end">
            {/* 🚀 Field 0: Location Picker Wrapper */}
            <div className="flex flex-col space-y-1.5 w-full">
              <span className="text-xs font-semibold text-slate-600">
                Selected Station
              </span>
              <LocationPicker
                setStationName={setSite}
                value="stationName"
                defaultValue={site}
              />
            </div>

            {/* Field 1: Invoice Date */}
            <div className="flex flex-col space-y-1.5 w-full">
              <span className="text-xs font-semibold text-slate-600">
                Invoice Date
              </span>
              <DatePicker
                date={invoiceDate}
                setDate={(val) =>
                  typeof val === "function"
                    ? setInvoiceDate(val(invoiceDate))
                    : setInvoiceDate(val)
                }
              />
            </div>

            {/* Field 2: Vendor Lookup with Search */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600">
                Vendor
              </label>
              <InvoiceVendorSelect
                vendors={vendors}
                value={vendorCode}
                onValueChange={handleVendorChange}
                disabled={isLoadingVendors}
              />
            </div>

            {/* Field 3: Doc # */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600">
                Document #
              </label>
              <Input
                type="text"
                placeholder="Enter doc number"
                value={docNumber}
                onChange={(e) => setDocNumber(e.target.value)}
              />
            </div>

            {/* Field 4: MOP */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600">
                Method of Payment
              </label>
              <Select value={mop} onValueChange={setMop}>
                <SelectTrigger className="w-full bg-white">
                  <SelectValue placeholder="Select MOP" />
                </SelectTrigger>
                <SelectContent>
                  <SelectGroup>
                    {paymentMethods.map((m) => (
                      <SelectItem key={m.value} value={m.value}>
                        {m.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>

            {/* Field 5: Cost */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600">
                Total Cost
              </label>
              <Input
                type="number"
                placeholder="Amount ($)"
                value={cost === "" ? "" : cost}
                step="0.01"
                onChange={(e) =>
                  setCost(e.target.value === "" ? "" : Number(e.target.value))
                }
              />
            </div>
          </div>

          {/* Conditional Check Number */}
          {mop === "check" && (
            <div className="mt-4 p-4 bg-slate-50 border border-slate-200 rounded-lg max-w-sm space-y-1.5 animate-in fade-in duration-200">
              <label className="text-xs font-semibold text-slate-700">
                Check No. <span className="text-red-500">*</span>
              </label>
              <Input
                type="text"
                placeholder="Enter Check #"
                value={checkNumber}
                onChange={(e) => setCheckNumber(e.target.value)}
                required
              />
            </div>
          )}
        </div>

        <hr className="border-slate-100" />

        <InvoicePhotos
          mode="create"
          invoiceImages={invoiceImages}
          setInvoiceImages={setInvoiceImages}
          isSubmitting={isSubmitting}
        />

        {/* Form Footer */}
        <div className="flex justify-end pt-4 border-t border-slate-100">
          {!isFormValid && (
            <div className="flex items-center gap-2 text-xs text-amber-600 bg-amber-50 px-3 py-1.5 rounded-lg mr-4">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>Please fill metadata and capture at least one image.</span>
            </div>
          )}
          <Button
            onClick={handleSubmit}
            disabled={!isFormValid || isSubmitting}
            className="px-8 bg-indigo-600 hover:bg-indigo-700 text-white disabled:bg-slate-100 disabled:text-slate-400"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Processing...
              </>
            ) : (
              "Submit Invoice"
            )}
          </Button>
        </div>
      </div>
    </div>
  );
}
