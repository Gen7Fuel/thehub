import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  InputOTP,
  InputOTPGroup,
  InputOTPHiddenSlot,
} from "@/components/custom/input-otp-masked";
import { locationsService } from "@/api/locations/locations.service";

interface PasswordProtectionProps {
  isOpen: boolean;
  onSuccess: () => void;
  onCancel: () => void;
  userLocation: string; // new prop
  source: string;
}

export function PasswordProtection({
  isOpen,
  onSuccess,
  onCancel,
  userLocation,
  source,
}: PasswordProtectionProps) {
  const [otp, setOtp] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const validCode = /^\d{4}$/.test(otp);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validCode || loading) return;
    setLoading(true);
    setError("");
    
    try {
      const data = await locationsService.verifyManagerCode(userLocation, otp, source);

      if (data.success) {
        setOtp("");
        onSuccess();
      } else {
        setError(data.error || "Incorrect code");
        setOtp("");
      }
    } catch (err) {
      console.error("Error verifying code:", err);
      setError("Server error. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  const handleCancel = () => {
    setOtp("");
    setError("");
    onCancel();
  };

  return (
    <Dialog open={isOpen} onOpenChange={handleCancel}>
      <DialogContent className="sm:max-w-[425px]">
        <DialogHeader>
          <DialogTitle>Access Required</DialogTitle>
          <DialogDescription>
            Please enter the 4-digit manager code for your site.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} autoComplete="off">
          <div className="grid gap-4 py-4">
            <div className="flex justify-center">
              <InputOTP maxLength={4} pattern="[0-9]*" value={otp} onChange={setOtp}>
                <InputOTPGroup>
                  <InputOTPHiddenSlot index={0} />
                  <InputOTPHiddenSlot index={1} />
                  <InputOTPHiddenSlot index={2} />
                  <InputOTPHiddenSlot index={3} />
                </InputOTPGroup>
              </InputOTP>
            </div>
            {error && <p className="text-sm text-red-500 text-center">{error}</p>}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={handleCancel} disabled={loading}>
              Cancel
            </Button>
            <Button type="submit" disabled={loading || !validCode}>
              {loading ? "Verifying..." : "Submit"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
