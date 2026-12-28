"use client";
import { useCallback, useEffect, useId, useState } from "react";
import { CENTRE_PACKS, formatInTunis, type AdminCentre } from "@tnajem/shared";
import { addCentreManager, createCentre, listAdminCentres, setCentrePack } from "@/app/actions-centre-space";
import { AdminTabs } from "@/components/admin/AdminTabs";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import { DatePicker } from "@/components/app/DatePicker";
import { Select } from "@/components/app/Select";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { Field, Spinner, Tag } from "@/components/ui";
import { UserText } from "@/components/UserText";
import { useToast } from "@/components/useToast";
import { CSS } from "./CentreSpace";
import { centreCopy } from "./copy";

/* pending-list · 9 — /admin/centres: create a centre, invite its manager, switch its pack. */
export function AdminCentres() {
  const { locale } = useLocale();
  const c = centreCopy[locale], a = c.admin;
  const { toast, showToast } = useToast();
  const [rows, setRows] = useState<AdminCentre[] | null | undefined>(undefined); // null = not an admin
  const [form, setForm] = useState({ name: "", city: "", managerEmail: "" });
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { listAdminCentres().then((r) => setRows(r.ok ? r.centres ?? [] : null)).catch(() => setRows(null)); }, []);
  useEffect(() => { load(); }, [load]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setError(undefined);
    const r = await createCentre(form).catch(() => null);
    setBusy(false);
    if (!r?.ok) return r?.error === "invalid-email" ? setError(a.badEmail) : showToast(c.error);
    setForm({ name: "", city: "", managerEmail: "" }); showToast(a.created); load();
  }
  const text = (k: keyof typeof form, label: string, err?: string) => (
    <Field label={label} error={err}><span className="inp"><input value={form[k]} dir={k === "managerEmail" ? "ltr" : undefined} type={k === "managerEmail" ? "email" : "text"} required maxLength={k === "city" ? 60 : k === "name" ? 120 : 254} onChange={(e) => setForm({ ...form, [k]: e.target.value })} data-e2e={`ac-${k}`} /></span></Field>
  );
  return (
    <section className="web-section tight">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="container cs-wrap">
        <div>
          <span className="web-eyebrow">{a.eyebrow}</span>
          <h1 className="web-h2">{a.title}</h1>
          {rows && <><p className="muted mt-2 leading-[1.6]">{a.lead}</p><AdminTabs current="leads" /></>}
        </div>
        {rows === undefined && <div className="panel panel-pad grid place-items-center"><Spinner /></div>}
        {rows === null && <div className="panel panel-pad cs-stack"><p>{a.denied}</p><div><Link href="/auth" className="btn btn-primary btn-sm">{c.signIn}</Link></div></div>}
        {rows && (
          <form className="panel panel-pad cs-stack" onSubmit={create} data-e2e="ac-form">
            <h2 className="cs-h3">{a.create}</h2>
            <div className="cs-form">{text("name", a.name)}{text("city", a.city)}{text("managerEmail", a.email, error)}</div>
            <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy} data-e2e="ac-create">{a.createBtn}</button></div>
          </form>
        )}
        {rows?.length === 0 && <p className="panel panel-pad muted">{a.empty}</p>}
        <ul className="cs-list">{rows?.map((r) => <Row key={r.id} r={r} say={showToast} reload={load} />)}</ul>
      </div>
      {toast}
    </section>
  );
}

function Row({ r, say, reload }: { r: AdminCentre; say: (s: string) => void; reload: () => void }) {
  const { locale } = useLocale();
  const c = centreCopy[locale], a = c.admin;
  const uid = useId();
  const [code, setCode] = useState(r.pack.code ?? "");
  const [until, setUntil] = useState(r.pack.active && r.pack.until ? r.pack.until.slice(0, 10) : "");
  const [email, setEmail] = useState("");
  const [askStop, setAskStop] = useState(false);
  const [busy, setBusy] = useState(false);

  async function pack(next: string | null) {
    setBusy(true);
    const res = await setCentrePack(r.id, next, next ? until || null : null).catch(() => null);
    setBusy(false); setAskStop(false);
    say(res?.ok ? c.saved : res?.error === "pack-full" ? a.full : res?.error === "bad-date" ? a.badDate : c.error);
    if (res?.ok) reload();
  }
  async function manager(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const res = await addCentreManager(r.id, email).catch(() => null);
    setBusy(false);
    say(res?.ok ? c.saved : res?.error === "invalid-email" ? a.badEmail : c.error);
    if (res?.ok) { setEmail(""); reload(); }
  }
  return (
    <li className="panel panel-pad cs-stack" data-e2e="ac-row" data-centre={r.id}>
      <div className="cs-head">
        <div><h2 className="cs-h3"><UserText>{r.name}</UserText> · <UserText>{r.city}</UserText></h2><p className="muted cs-small">{a.counts(r.teachers, r.students, r.classes)}</p></div>
        <Tag kind={r.pack.active ? "success" : "neutral"}>{r.pack.active && r.pack.until ? c.packUntil(formatInTunis(r.pack.until, locale, { day: "numeric", month: "long", year: "numeric" })) : c.packOff}</Tag>
      </div>
      <p className="cs-small"><b>{a.managers}</b> {r.managers.map((m, i) => <span key={m.email}>{i > 0 && " · "}<bdi dir="ltr">{m.email}</bdi> ({c.status[m.status]})</span>)}</p>
      <div className="cs-form">
        <div className="field"><span className="field-label" id={`${uid}-p`}>{a.pack}</span>
          <Select value={code} onChange={setCode} labelledBy={`${uid}-p`} placeholder={a.choose} options={CENTRE_PACKS.map((p) => ({ value: p.code, label: p.name[locale] }))} e2e="ac-pack" /></div>
        <div className="field"><label className="field-label" htmlFor={`${uid}-d`}>{a.until}</label><DatePicker id={`${uid}-d`} value={until} onChange={setUntil} /></div>
      </div>
      <div className="cs-row">
        <button type="button" className="btn btn-outline btn-sm" disabled={busy || !code} onClick={() => pack(code)} data-e2e="ac-activate">{r.pack.active ? a.update : a.activate}</button>
        {r.pack.active && <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setAskStop(true)} data-e2e="ac-stop">{a.stop}</button>}
      </div>
      <form className="cs-stack" onSubmit={manager}>
        <Field label={a.addManager}><span className="inp"><input type="email" dir="ltr" required maxLength={254} value={email} onChange={(e) => setEmail(e.target.value)} /></span></Field>
        <div><button type="submit" className="btn btn-ghost btn-sm" disabled={busy}>{a.addManager}</button></div>
      </form>
      <ConfirmDialog open={askStop} title={a.askStop} confirmLabel={a.stop} cancelLabel={c.back} onConfirm={() => pack(null)} onClose={() => setAskStop(false)} busy={busy}><p>{a.askStopBody}</p></ConfirmDialog>
    </li>
  );
}
