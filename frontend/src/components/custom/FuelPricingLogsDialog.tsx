import { Eye, History, ImageIcon, Loader2, MoveRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import type { FuelPricingLog } from "@/api/fuel-pricing/fuel-pricing.types";
import { getPriceGradeBadgeStyle } from "@/lib/fuelPricingColor";

export function FuelPricingLogsDialog({ isLogsOpen, setIsLogsOpen, selectedSite, loadingLogs, historyLogPayload }: {
  isLogsOpen: boolean;
  setIsLogsOpen: (open: boolean) => void;
  selectedSite: string;
  loadingLogs: boolean;
  historyLogPayload?: FuelPricingLog[] | null;
}) {
  return (
    <Dialog open={isLogsOpen} onOpenChange={setIsLogsOpen}>
      <DialogContent className="w-[96vw] max-w-[96vw] sm:max-w-[96vw] h-auto max-h-[90dvh] bg-white rounded-2xl p-4 border border-slate-200 shadow-2xl flex flex-col gap-3 overflow-hidden">
        <DialogHeader className="space-y-0.5 shrink-0 pb-2 border-b border-slate-100">
          <DialogTitle className="text-xs font-black tracking-wider text-slate-800 uppercase flex items-center gap-2">
            <History className="w-4 h-4 text-sky-600" />
            Operational Pricing Logs Matrix &mdash;{" "}
            <span className="text-sky-600 normal-case tracking-normal font-black uppercase">
              {selectedSite}
            </span>
          </DialogTitle>
          <DialogDescription className="text-[11px] text-slate-400 font-medium">
            Verifiable historical record mapping price changes, register
            synchronization events, and physical receipts imagery.
          </DialogDescription>
        </DialogHeader>

        <div className="w-full overflow-x-auto border border-slate-200 bg-slate-50/30 max-h-[calc(90vh-140px)] scrollbar-thin">
          {loadingLogs ? (
            <div className="py-20 flex flex-col items-center justify-center text-center text-slate-400 text-[11px] font-bold gap-2">
              <Loader2 className="w-5 h-5 text-sky-600 animate-spin" />
              Compiling historical ledger timelines...
            </div>
          ) : !historyLogPayload || historyLogPayload.length === 0 ? (
            <div className="py-20 flex flex-col items-center justify-center text-center text-slate-400 text-[11px] font-bold gap-1">
              <History className="w-6 h-6 text-slate-300" />
              No logs recorded for this station location context.
            </div>
          ) : (
            <table className="w-full min-w-[1200px] border-collapse text-left text-[11px]">
              <thead className="bg-slate-100 text-slate-600 font-extrabold uppercase text-[10px] tracking-wider sticky top-0 z-10 border-b border-slate-200 shadow-sm">
                <tr>
                  <th className="p-2.5">Date / Day</th>
                  <th className="p-2.5">Grade</th>
                  <th className="p-2.5">Price Transition Track</th>
                  <th className="p-2.5">Posted By</th>
                  <th className="p-2.5">Received By</th>
                  <th className="p-2.5 text-center">Bulloch Pos</th>
                  <th className="p-2.5 text-center">InfoNet Register</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200/70 bg-white">
                {historyLogPayload.map((log) => (
                  <tr
                    key={log.id}
                    className="hover:bg-slate-50/80 transition-colors tabular-nums text-slate-700"
                  >
                    <td className="p-2.5 font-medium whitespace-nowrap">
                      <div className="font-bold text-slate-900">
                        {log.postedAt
                          ? new Date(log.postedAt).toLocaleDateString(
                              "en-US",
                              {
                                month: "short",
                                day: "2-digit",
                                year: "numeric",
                              },
                            )
                          : log.dateSK}
                      </div>
                      <div className="text-[10px] text-slate-400 font-semibold flex items-center gap-1">
                        <span>{log.dayName}</span>
                        <span>•</span>
                        <span>
                          {log.postedAt
                            ? new Date(log.postedAt).toLocaleTimeString(
                                "en-US",
                                {
                                  hour: "2-digit",
                                  minute: "2-digit",
                                  hour12: false,
                                },
                              )
                            : "—"}
                        </span>
                      </div>
                    </td>

                    <td className="p-2.5 font-bold whitespace-nowrap">
                      <span
                        className="text-[9px] font-black min-w-[76px] px-2 text-center inline-block py-0.5 rounded tracking-wide uppercase"
                        style={getPriceGradeBadgeStyle(log.fuelGradeColor)}
                      >
                        {log.fuelGrade}
                      </span>
                    </td>

                    <td className="p-2.5 whitespace-nowrap">
                      <div className="flex items-center gap-2">
                        <span className="font-semibold text-slate-400">
                          {log.previousPrice !== null
                            ? `$${Number(log.previousPrice).toFixed(3)}`
                            : "—"}
                        </span>
                        <MoveRight className="w-3 h-3 text-slate-400 shrink-0" />
                        <span className="font-black text-slate-900 text-sm">
                          ${Number(log.currentPrice).toFixed(3)}
                        </span>
                      </div>
                    </td>

                    <td className="p-2.5 whitespace-nowrap">
                      {log.postedBy ? (
                        <div className="flex items-center gap-1.5">
                          <div className="w-5 h-5 bg-sky-50 text-sky-700 border border-sky-100 rounded-full flex items-center justify-center text-[9px] font-black shrink-0">
                            {log.postedBy.fullName.charAt(0)}
                          </div>
                          <div>
                            <div className="font-bold text-slate-800">
                              {log.postedBy.fullName}
                            </div>
                            <div className="text-[9px] text-slate-400 font-medium leading-none">
                              {log.postedBy.email}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <span className="text-slate-400 font-semibold italic">
                          System Agent
                        </span>
                      )}
                    </td>

                    <td className="p-2.5 whitespace-nowrap">
                      {log.receivedBy ? (
                        <div className="flex items-center gap-1.5">
                          <div className="w-5 h-5 bg-emerald-50 text-emerald-700 border border-emerald-100 rounded-full flex items-center justify-center text-[9px] font-black shrink-0">
                            {log.receivedBy.id === "SYSTEM"
                              ? "⚙️"
                              : log.receivedBy.fullName.charAt(0)}
                          </div>
                          <div>
                            <div className="font-bold text-slate-800">
                              {log.receivedBy.fullName}
                            </div>
                            <div className="text-[9px] text-slate-400 font-medium leading-none">
                              {log.receivedAt
                                ? new Date(log.receivedAt).toLocaleTimeString(
                                    "en-US",
                                    {
                                      hour: "2-digit",
                                      minute: "2-digit",
                                      hour12: false,
                                    },
                                  )
                                : log.receivedBy.email}
                            </div>
                          </div>
                        </div>
                      ) : (
                        <span className="text-amber-500 font-bold bg-amber-50 border border-amber-100 px-1.5 py-0.5 rounded text-[10px]">
                          Awaiting Register Confirmation
                        </span>
                      )}
                    </td>

                    <td className="p-2.5 text-center">
                      {log.imageUrl ? (
                        <div
                          onClick={() =>
                            window.open(
                              `/cdn/download/${log.imageUrl}`,
                              "_blank",
                            )
                          }
                          className="group relative w-12 h-8 mx-auto border border-slate-200 rounded-lg overflow-hidden cursor-pointer bg-slate-100 shadow-sm flex items-center justify-center"
                          title="Click to view full image in a new tab"
                        >
                          <img
                            src={`/cdn/download/${log.imageUrl}`}
                            alt="Bulloch"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                          />
                          <div className="absolute inset-0 bg-slate-900/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                            <Eye className="w-3 h-3 text-white" />
                          </div>
                        </div>
                      ) : (
                        <div className="w-8 h-6 mx-auto rounded border border-dashed border-slate-200 flex items-center justify-center bg-slate-50 text-slate-300">
                          <ImageIcon className="w-3 h-3" />
                        </div>
                      )}
                    </td>

                    <td className="p-2.5 text-center">
                      {log.infonetImageUrl ? (
                        <div
                          onClick={() =>
                            window.open(
                              `/cdn/download/${log.infonetImageUrl}`,
                              "_blank",
                            )
                          }
                          className="group relative w-12 h-8 mx-auto border border-slate-200 rounded-lg overflow-hidden cursor-pointer bg-slate-100 shadow-sm flex items-center justify-center"
                          title="Click to view full image in a new tab"
                        >
                          <img
                            src={`/cdn/download/${log.infonetImageUrl}`}
                            alt="InfoNet"
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform"
                          />
                          <div className="absolute inset-0 bg-slate-900/40 opacity-0 group-hover:opacity-100 flex items-center justify-center transition-opacity">
                            <Eye className="w-3 h-3 text-white" />
                          </div>
                        </div>
                      ) : (
                        <div className="w-8 h-6 mx-auto rounded border border-dashed border-slate-200 flex items-center justify-center bg-slate-50 text-slate-300">
                          <ImageIcon className="w-3 h-3" />
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <DialogFooter className="shrink-0 pt-2 border-t border-slate-100 flex items-center justify-end">
          <Button
            type="button"
            onClick={() => setIsLogsOpen(false)}
            className="h-8 bg-slate-900 hover:bg-slate-800 text-white font-bold text-[11px] px-4 rounded-lg"
          >
            Close Ledger Matrix
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
