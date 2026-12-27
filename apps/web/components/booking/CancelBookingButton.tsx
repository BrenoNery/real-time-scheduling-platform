"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { cancelBooking } from "@/lib/actions/bookings";

type CancelError = { message: string; signIn?: boolean };

const SESSION_EXPIRED: CancelError = { message: "Your session has expired.", signIn: true };

/** The API's NOT_FOUND message for a booking cancelled elsewhere; only it makes the row stale. */
const ALREADY_CANCELLED = "Booking is already cancelled.";

/** Client-side cancel control for /my-bookings; errors stay next to the button. */
export function CancelBookingButton({
  bookingId,
  isConfirmed,
}: {
  bookingId: string;
  isConfirmed: boolean;
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<CancelError | null>(null);

  function handleCancel() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await cancelBooking(bookingId);
        if (!result.ok) {
          setError(result.code === "UNAUTHORIZED" ? SESSION_EXPIRED : { message: result.message });
          if (result.message === ALREADY_CANCELLED) {
            router.refresh();
          }
        }
      } catch {
        // Without a valid cookie, proxy.ts redirects the action's POST to /login and the call
        // rejects; uncaught, that replaces the whole page with an error screen.
        setError({ message: "Could not cancel. Your session may have expired.", signIn: true });
      }
    });
  }

  // Once the row is no longer confirmed, only the reason it could not be cancelled stays.
  if (!isConfirmed && error?.message !== ALREADY_CANCELLED) {
    return null;
  }

  return (
    <div className="flex flex-col items-start gap-1">
      {isConfirmed ? (
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={isPending}
          onClick={handleCancel}
        >
          {isPending ? "Cancelling…" : "Cancel"}
        </Button>
      ) : null}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error.message}{" "}
          {error.signIn ? (
            <Link href="/login" className="underline underline-offset-4">
              Sign in again
            </Link>
          ) : null}
        </p>
      ) : null}
    </div>
  );
}
