"use client";
import { useEffect, useState } from "react";
import { centreSpaceOn, getMyCentres } from "@/app/actions-centre-space";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { centreCopy } from "./copy";

/* pending-list · 9 — the ways in. Nothing is rendered while the switch is off, nor for an
   account no centre has invited. */
export function CentreLink() {
  const { locale } = useLocale();
  const c = centreCopy[locale];
  const [n, setN] = useState<{ invites: number; spaces: number } | null>(null);
  useEffect(() => {
    let alive = true;
    getMyCentres().then((r) => alive && r.ok && setN({ invites: r.invites?.length ?? 0, spaces: r.spaces?.length ?? 0 })).catch(() => {});
    return () => { alive = false; };
  }, []);
  if (!n || n.invites + n.spaces === 0) return null;
  return (
    <div className="panel panel-pad flex flex-wrap items-center justify-between gap-3" data-e2e="centre-link">
      <div><b>{c.linkTitle}</b>{n.invites > 0 && <p className="muted text-[14px]">{c.linkInvite}</p>}</div>
      <Link href="/espace-centre" className="btn btn-outline btn-sm">{c.linkOpen}</Link>
    </div>
  );
}

export function AdminCentresLink() {
  const { locale } = useLocale();
  const [on, setOn] = useState(false);
  useEffect(() => { let alive = true; centreSpaceOn().then((v) => alive && setOn(v)).catch(() => {}); return () => { alive = false; }; }, []);
  return on ? <Link href="/admin/centres" className="btn btn-outline btn-sm w-auto" data-e2e="admin-centres-link">{centreCopy[locale].admin.link}</Link> : null;
}
