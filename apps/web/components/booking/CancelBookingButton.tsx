"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { cancelBooking } from "@/lib/actions/bookings";

type CancelError = { message: string; signIn?: boolean };

const SESSION_EXPIRED: CancelError = { message: "Your session has expired.", signIn: true };

/** Client-side cancel control for /my-bookings; errors stay next to the button. */
export function CancelBookingButton({ bookingId }: { bookingId: string }) {
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<CancelError | null>(null);

  function handleCancel() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await cancelBooking(bookingId);
        if (!result.ok) {
          setError(result.code === "UNAUTHORIZED" ? SESSION_EXPIRED : { message: result.message });
        }
      } catch {
        // Without a valid cookie, proxy.ts redirects the action's POST to /login and the call
        // rejects; uncaught, that replaces the whole page with an error screen.
        setError({ message: "Could not cancel. Your session may have expired.", signIn: true });
      }
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button
        type="button"
        variant="destructive"
        size="sm"
        disabled={isPending}
        onClick={handleCancel}
      >
        {isPending ? "Cancelling…" : "Cancel"}
      </Button>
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
