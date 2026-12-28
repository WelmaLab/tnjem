import { notFound } from "next/navigation";
import { centreSpaceEnabled } from "@tnajem/shared";
import { AdminCentres } from "@/components/centre-space/AdminCentres";
import { SiteShell } from "@/components/SiteShell";

/* /<locale>/admin/centres — pending-list · 9. The API decides who is an admin. */
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default function AdminCentresPage() {
  if (!centreSpaceEnabled()) notFound();
  return <SiteShell><AdminCentres /></SiteShell>;
}
