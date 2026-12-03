import { useState, useRef, useEffect } from "react";
import {
  createFileRoute,
  useNavigate,
  useParams,
} from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DatePicker } from "@/components/custom/datePicker";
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
import { Loader2, AlertTriangle, RotateCcw } from "lucide-react";
import { InvoicePhotos } from "@/components/custom/invoicePhotos";
import { invoiceUploadService, type InvoicePage } from "@/api/invoice-upload/invoice-upload.service";

export const Route = createFileRoute("/_navbarLayout/upload-invoice/$id")({
  component: RouteComponent,
});

function RouteComponent() {
  const { id } = useParams({ from: "/_navbarLayout/upload-invoice/$id" });
  const { user } = useAuth();
  const navigate = useNavigate();
  const initialVendorCodeRef = useRef<string>("");

  // ----------------------------------------------------
  // Form Field States
  // ----------------------------------------------------
  const [site, setSite] = useState<string>("");
  const [invoiceDate, setInvoiceDate] = useState<Date | undefined>(undefined);
  const [vendorCode, setVendorCode] = useState<string>("");
  const [vendorName, setVendorName] = useState<string>("");
  const [docNumber, setDocNumber] = useState<string>("");
  const [mop, setMop] = useState<string>("");
  const [checkNumber, setCheckNumber] = useState<string>("");
  const [cost, setCost] = useState<number | "">("");

  const [vendors, setVendors] = useState<VendorData[]>([]);
  const [isLoadingVendors, setIsLoadingVendors] = useState<boolean>(true);
  const [isFetchingInvoice, setIsFetchingInvoice] = useState<boolean>(true);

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

  // 1. Fetch Master Vendors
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

  // 2. Fetch Existing Invoice Data by ID
  useEffect(() => {
    const fetchInvoiceData = async () => {
      if (!id) return;
      try {
        setIsFetchingInvoice(true);
        const json = await invoiceUploadService.get<{ success: boolean; data: any; error?: string }>(id);
        if (json.success && json.data) {
          const inv = json.data;
          const initialCode = inv.vendorCode || "";
          initialVendorCodeRef.current = initialCode; // Save original vendor code from DB

          setSite(inv.siteName || user?.location || "");
          setInvoiceDate(
            inv.invoiceDate ? new Date(inv.invoiceDate) : new Date(),
          );
          setVendorCode(initialCode);
          setVendorName(inv.vendorName || "");
          setDocNumber(inv.docNumber || "");
          setMop(inv.methodOfPayment || "");
          setCheckNumber(inv.checkNumber || "");
          setCost(inv.totalCost ?? "");
          setInvoiceImages((inv.images || []).map((name: string) => ({
            name,
            preview: name.startsWith("data:") || name.startsWith("http")
              ? name
              : "/cdn/download/" + encodeURIComponent(name),
          })));
        } else {
          alert(json.error || "Failed loading invoice data.");
        }
      } catch (err) {
        console.error("Failed fetching invoice details:", err);
      } finally {
        setIsFetchingInvoice(false);
      }
    };

    fetchInvoiceData();
  }, [id, user?.location]);

  // Keep vendorName synced with vendorCode selection
  useEffect(() => {
    if (mop !== "check") setCheckNumber("");

    if (vendorCode) {
      const match = vendors.find((v) => v.code === vendorCode);
      if (match) setVendorName(match.name);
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

        // Reset vendor code back to the initial code loaded from DB
        const originalCode = initialVendorCodeRef.current;
        const originalVendor = vendors.find((v) => v.code === originalCode);

        setVendorCode(originalCode);
        setVendorName(originalVendor?.name || "");
        return;
      }
    }

    // If the store IS excluded (or vendor isn't in config), allow normal selection
    setVendorCode(selectedCode);
  };

  const isFormValid =
    site &&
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

      const photos = await invoiceUploadService.resolvePhotos(invoiceImages, "edit");
      const payload = {
        siteName: site,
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

      const json = await invoiceUploadService.update<typeof payload, { success: boolean; message?: string }>(id, payload);

      if (json.success) {
        alert(json.message || "Invoice updated and resubmitted successfully.");
        navigate({ to: "/upload-invoice/list" });
      }
    } catch (err: any) {
      console.error("Resubmission failure:", err);
      alert(
        `Update Failed:\n${err.message || "An unexpected error occurred updating invoice."}`,
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isFetchingInvoice) {
    return (
      <div className="w-full h-64 flex flex-col items-center justify-center space-y-3 text-slate-500">
        <Loader2 className="w-8 h-8 animate-spin text-indigo-600" />
        <p className="text-sm font-medium">Loading invoice details...</p>
      </div>
    );
  }

  return (
    <div className="w-full max-w-7xl px-4 py-4">
      <div className="bg-white border border-slate-200 shadow-sm rounded-xl p-6 space-y-8">

        {/* Metadata Section */}
        <div>
          <div className="flex items-center justify-between mb-4">
            <h2 className="text-base font-bold text-slate-800 flex items-center gap-2">
              <RotateCcw className="w-5 h-5 text-indigo-600" />
              Update / Retry Invoice Submission
            </h2>
            <span className="text-xs font-mono text-slate-400">ID: {id}</span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-4 items-end">
            {/* Station */}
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

            {/* Date */}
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

            {/* Vendor */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600">
                Vendor
              </label>
              <InvoiceVendorSelect
                vendors={vendors}
                value={vendorCode}
                onValueChange={handleVendorChange} // Updated from setVendorCode
                disabled={isLoadingVendors}
              />
            </div>

            {/* Doc # */}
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

            {/* MOP */}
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

            {/* Cost */}
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-slate-600">
                Total Cost
              </label>
              <Input
                type="number"
                placeholder="Amount ($)"
                value={cost === "" ? "" : cost}
                // min="0"
                step="0.01"
                onChange={(e) =>
                  setCost(e.target.value === "" ? "" : Number(e.target.value))
                }
              />
            </div>
          </div>

          {mop === "check" && (
            <div className="mt-4 p-4 bg-slate-50 border border-slate-200 rounded-lg max-w-sm space-y-1.5">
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
          key={id}
          mode="edit"
          invoiceImages={invoiceImages}
          setInvoiceImages={setInvoiceImages}
          isSubmitting={isSubmitting}
        />

        {/* Footer Actions */}
        <div className="flex justify-end gap-3 pt-4 border-t border-slate-100">
          {!isFormValid && (
            <div className="flex items-center gap-2 text-xs text-amber-600 bg-amber-50 px-3 py-1.5 rounded-lg mr-2">
              <AlertTriangle className="h-3.5 w-3.5" />
              <span>Please fill all required metadata and attach images.</span>
            </div>
          )}
          <Button
            variant="outline"
            onClick={() => navigate({ to: "/upload-invoice/list" })}
          >
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={!isFormValid || isSubmitting}
            className="px-8 bg-indigo-600 hover:bg-indigo-700 text-white disabled:bg-slate-100 disabled:text-slate-400"
          >
            {isSubmitting ? (
              <>
                <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                Updating...
              </>
            ) : (
              "Resubmit / Update"
            )}
          </Button>
        </div>
      </div>

    </div>
  );
}
