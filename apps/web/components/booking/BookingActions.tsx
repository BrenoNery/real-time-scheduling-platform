"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { cancelBooking } from "@/lib/actions/bookings";

type BookingStatus = "CONFIRMED" | "CANCELLED" | "COMPLETED";

interface BookingActionsProps {
  bookingId: string;
  status: BookingStatus;
}

function toastForError(code: string, message: string): void {
  switch (code) {
    case "SLOT_UNAVAILABLE":
      toast.error("Slot unavailable", { description: message });
      break;
    case "NOT_FOUND":
      toast.error("Not found", { description: message });
      break;
    case "VALIDATION_ERROR":
      toast.error("Validation error", { description: message });
      break;
    case "NETWORK_ERROR":
      toast.error("Connection failed", { description: message });
      break;
    default:
      toast.error("Something went wrong", { description: message });
  }
}

export function BookingActions({ bookingId, status }: BookingActionsProps) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();

  if (status !== "CONFIRMED") {
    return null;
  }

  function toastForSession(message: string) {
    toast.error(message, {
      action: { label: "Sign in again", onClick: () => router.push("/login") },
      duration: 10_000,
    });
  }

  function handleCancel() {
    if (isPending) {
      return;
    }

    startTransition(async () => {
      try {
        const result = await cancelBooking(bookingId);
        if (result.ok) {
          toast.success("Booking cancelled.");
          return;
        }

        if (result.code === "UNAUTHORIZED") {
          toastForSession("Your session has expired.");
          return;
        }

        toastForError(result.code, result.message);
      } catch {
        // Without a valid cookie, proxy.ts redirects the action's POST to /login and the call
        // rejects; uncaught, that replaces the whole page with an error screen.
        toastForSession("Could not cancel. Your session may have expired.");
      }
    });
  }

  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      disabled={isPending}
      onClick={handleCancel}
    >
      {isPending ? "Cancelling…" : "Cancel"}
    </Button>
  );
}
