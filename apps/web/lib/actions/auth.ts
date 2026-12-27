"use server";

import { redirect } from "next/navigation";

import { requestToken, type ActionResult } from "@/lib/api";
import { clearSessionCookie, setSessionCookie, verifySessionToken } from "@/lib/session";

export async function login(input: { email: string; password: string }): Promise<ActionResult> {
  const auth = await requestToken("/auth/login", input);
  if (!auth.ok) {
    return auth;
  }

  const session = await verifySessionToken(auth.token);
  if (session?.role !== "PROVIDER" && session?.role !== "CLIENT") {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "This account cannot sign in here.",
    };
  }

  await setSessionCookie(auth.token);
  redirect(session.role === "PROVIDER" ? "/dashboard" : "/my-bookings");
}

export async function signOut(): Promise<void> {
  await clearSessionCookie();
  redirect("/");
}
