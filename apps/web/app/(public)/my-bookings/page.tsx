import type { Metadata } from "next";
import Link from "next/link";
import type { BookingStatus } from "@repo/database";

import { CancelBookingButton } from "@/components/booking/CancelBookingButton";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { getApiUrl, networkFailure, parseApiError, type ActionError } from "@/lib/api";
import { formatSlotTimeRange } from "@/lib/format-slot";
import { getSessionToken } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "My bookings",
};

const STATUS_LABELS: Record<BookingStatus, string> = {
  CONFIRMED: "Confirmed",
  CANCELLED: "Cancelled",
  COMPLETED: "Completed",
};

/** The fields of GET /me/bookings this page shows. */
type MyBooking = {
  id: string;
  status: BookingStatus;
  slot: { startsAt: string; endsAt: string; service: { name: string } };
};

async function fetchMyBookings(): Promise<{ ok: true; bookings: MyBooking[] } | ActionError> {
  const token = await getSessionToken();
  let response: Response;

  try {
    response = await fetch(`${getApiUrl()}/me/bookings`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      cache: "no-store",
    });
  } catch (err) {
    return networkFailure(err);
  }

  if (!response.ok) {
    return parseApiError(response);
  }

  return { ok: true, bookings: (await response.json()) as MyBooking[] };
}

function BookingList({ bookings }: { bookings: MyBooking[] }) {
  if (bookings.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        You have no bookings yet.{" "}
        <Link href="/book" className="underline underline-offset-4 hover:text-foreground">
          Book a service
        </Link>
      </p>
    );
  }

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Service</TableHead>
          <TableHead>Slot Time</TableHead>
          <TableHead>Status</TableHead>
          <TableHead className="w-[160px]">Actions</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {bookings.map((booking) => (
          <TableRow key={booking.id}>
            <TableCell className="font-medium">{booking.slot.service.name}</TableCell>
            <TableCell>
              {formatSlotTimeRange(new Date(booking.slot.startsAt), new Date(booking.slot.endsAt))}
            </TableCell>
            <TableCell>{STATUS_LABELS[booking.status]}</TableCell>
            <TableCell>
              <CancelBookingButton
                bookingId={booking.id}
                isConfirmed={booking.status === "CONFIRMED"}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export default async function MyBookingsPage() {
  const result = await fetchMyBookings();

  return (
    <main className="mx-auto max-w-3xl px-4 py-8 sm:px-6 lg:px-8">
      <div className="mb-6 flex items-start justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">My bookings</h1>
        <Button asChild variant="outline" size="sm">
          <Link href="/book">Book a service</Link>
        </Button>
      </div>

      {result.ok ? (
        <BookingList bookings={result.bookings} />
      ) : (
        <p role="alert" className="text-sm text-destructive">
          Could not load your bookings. {result.message}{" "}
          {result.code === "UNAUTHORIZED" ? (
            <Link href="/login" className="underline underline-offset-4">
              Sign in again
            </Link>
          ) : null}
        </p>
      )}

      <div className="mt-8">
        <Button asChild variant="ghost" size="sm">
          <Link href="/">← Home</Link>
        </Button>
      </div>
    </main>
  );
}
