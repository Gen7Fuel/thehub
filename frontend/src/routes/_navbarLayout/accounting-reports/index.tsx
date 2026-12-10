import { createFileRoute, Navigate } from "@tanstack/react-router";
import { useAuth } from "@/context/AuthContext";

export const Route = createFileRoute("/_navbarLayout/accounting-reports/")({
  component: RouteComponent,
});

function RouteComponent() {
  const { user } = useAuth();
  const access = user?.access || {};

  const hasInfonet = access?.accounting?.accountingReports?.infonet;
  const hasEOD = access?.accounting?.accountingReports?.endOfDayReport?.value;
  const hasARCustomerReport = access?.accounting?.accountingReports?.arCustomerReport;
  const hasAPCustomerReport = access?.accounting?.accountingReports?.apCustomerReport;
  const hasSageExport = access?.accounting?.accountingReports?.sageExport;

  if (hasInfonet) {
    return <Navigate to="/accounting-reports/infonet" replace />;
  }

  if (hasEOD) {
    return <Navigate to="/accounting-reports/end-of-day" replace />;
  }

  if (hasARCustomerReport) {
    return <Navigate to="/accounting-reports/ar-customer-report" replace />;
  }

  if (hasAPCustomerReport) {
    return <Navigate to="/accounting-reports/ap-customer-report" replace />;
  }

  if (hasSageExport) {
    return <Navigate to="/accounting-reports/sage-export" replace />;
  }

  return <Navigate to="/" replace />;
}
