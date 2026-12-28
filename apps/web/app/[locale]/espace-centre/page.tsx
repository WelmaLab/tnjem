import { notFound } from "next/navigation";
import { centreSpaceEnabled } from "@tnajem/shared";
import { CentreSpace } from "@/components/centre-space/CentreSpace";
import { SiteShell } from "@/components/SiteShell";

/* /<locale>/espace-centre — pending-list · 9. Request-time, and a 404 while the switch is off. */
export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false, follow: false } };

export default function CentreSpacePage() {
  if (!centreSpaceEnabled()) notFound();
  return <SiteShell><CentreSpace /></SiteShell>;
}
