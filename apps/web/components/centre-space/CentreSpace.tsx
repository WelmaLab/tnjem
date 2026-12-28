"use client";
import { useCallback, useEffect, useState } from "react";
import { CENTRE_LIMITS, formatInTunis, splitEmails, type CentreAttendance, type CentreDoc, type CentreInvite, type CentreManagerView, type CentreMember, type CentreSpaceRef, type CentreStudentView, type CentreTeacherView, type CentreView } from "@tnajem/shared";
import { answerCentreInvite, getCentre, getCentreAttendance, getMyCentres, inviteToCentre, leaveCentre, removeCentreMember, shareWithCentre } from "@/app/actions-centre-space";
import { ConfirmDialog } from "@/components/app/ConfirmDialog";
import { Switch } from "@/components/app/Switch";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { Field, Spinner, Tag } from "@/components/ui";
import { UserText } from "@/components/UserText";
import { useToast } from "@/components/useToast";
import { centreCopy } from "./copy";

/* pending-list · 9 — /espace-centre: invitations, then each centre in the role held there.
   Nothing is decided here: the API sends only what this account may see. */

type Copy = (typeof centreCopy)["fr"];
type Ctx = { c: Copy; when: (iso: string) => string; say: (s: string) => void; reload: () => void };
type Mine = { invites: CentreInvite[]; spaces: CentreSpaceRef[] };

export function CentreSpace() {
  const { locale } = useLocale();
  const c = centreCopy[locale];
  const { toast, showToast } = useToast();
  const [mine, setMine] = useState<Mine | null | undefined>(undefined); // null = signed out
  const [pick, setPick] = useState(0);
  const [open, setOpen] = useState<{ centre: CentreSpaceRef; view: CentreView | null } | null>(null);
  const [askLeave, setAskLeave] = useState(false);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    getMyCentres().then((r) => alive && setMine(r.ok ? { invites: r.invites ?? [], spaces: r.spaces ?? [] } : null)).catch(() => alive && setMine(null));
    return () => { alive = false; };
  }, [tick]);

  const space = mine?.spaces[Math.min(pick, mine.spaces.length - 1)];
  const key = space ? `${space.id}:${space.role}` : "";
  useEffect(() => {
    if (!key) return;
    let alive = true;
    const [id, role] = key.split(":");
    getCentre(id, role).then((r) => alive && setOpen(r.ok && r.centre ? { centre: r.centre, view: r.view ?? null } : null)).catch(() => alive && setOpen(null));
    return () => { alive = false; };
  }, [key, tick]);

  const when = (iso: string) => formatInTunis(iso, locale, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  const dayOf = (iso: string) => formatInTunis(iso, locale, { day: "numeric", month: "long", year: "numeric" });
  const ctx: Ctx = { c, when, say: showToast, reload };

  async function answer(i: CentreInvite, accept: boolean) {
    setBusy(true);
    const r = await answerCentreInvite(i.id, accept).catch(() => null);
    setBusy(false);
    if (!r?.ok) showToast(r?.error === "not-a-tutor" ? c.notTutor : r?.error === "adults-only" ? c.adultsOnly : c.error);
    if (r?.ok || r?.error === "not-found") reload();
  }
  async function leave() {
    if (!space) return;
    setBusy(true);
    const r = await leaveCentre(space.id, space.role).catch(() => null);
    setBusy(false); setAskLeave(false);
    if (!r?.ok) return showToast(r?.error === "last-manager" ? c.lastManager : c.error);
    setOpen(null); setPick(0); reload();
  }

  const shown = open && space && open.centre.id === space.id && open.centre.role === space.role ? open : null;
  return (
    <section className="web-section tight">
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      <div className="container cs-wrap">
        <h1 className="web-h2">{c.title}</h1>
        {mine === undefined && <div className="panel panel-pad grid place-items-center"><Spinner /></div>}
        {mine === null && <div className="panel panel-pad cs-stack"><p>{c.signInLead}</p><div><Link href="/auth?next=/espace-centre" className="btn btn-primary btn-sm">{c.signIn}</Link></div></div>}

        {mine && mine.invites.length > 0 && (
          <div className="cs-stack" data-e2e="cs-invites">
            <h2 className="cs-h2">{c.invites}</h2>
            {mine.invites.map((i) => (
              <div key={i.id} className="panel panel-pad cs-stack" data-e2e="cs-invite">
                <p><b><UserText>{i.centreName}</UserText></b> (<UserText>{i.city}</UserText>) {c.askAs[i.role]}</p>
                <div className="cs-row">
                  <button type="button" className="btn btn-outline btn-sm" disabled={busy} onClick={() => answer(i, true)} data-e2e="cs-accept">{c.accept}</button>
                  <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => answer(i, false)} data-e2e="cs-decline">{c.decline}</button>
                </div>
              </div>
            ))}
          </div>
        )}
        {mine && mine.spaces.length === 0 && mine.invites.length === 0 && <div className="panel panel-pad cs-stack" data-e2e="cs-none"><p className="font-bold">{c.none}</p><p className="muted">{c.noneLead}</p></div>}

        {mine && mine.spaces.length > 1 && (
          <div className="cs-row" role="group" aria-label={c.myCentres}>
            {mine.spaces.map((s, i) => <button key={`${s.id}${s.role}`} type="button" className="cs-tab" aria-pressed={s === space} onClick={() => setPick(i)}><UserText>{s.name}</UserText> · {c.as[s.role]}</button>)}
          </div>
        )}
        {space && (
          <div className="cs-stack" data-e2e="cs-space" data-role={space.role}>
            <div className="cs-head">
              <div><h2 className="cs-h2"><UserText>{space.name}</UserText></h2><p className="muted"><UserText>{space.city}</UserText> · {c.as[space.role]}</p></div>
              <Tag kind={space.pack.active ? "success" : "neutral"}>{space.pack.active && space.pack.until ? c.packUntil(dayOf(space.pack.until)) : c.packOff}</Tag>
            </div>
            {!space.pack.active && <p role="status" className="panel panel-pad" data-e2e="cs-pack-off">{space.role === "manager" ? c.packOffManager : c.packOffMember}</p>}
            {!shown && <div className="panel panel-pad grid place-items-center"><Spinner /></div>}
            {shown?.view?.role === "manager" && <Manager key={space.id} {...ctx} id={space.id} view={shown.view} active={space.pack.active} />}
            {shown?.view?.role === "teacher" && <Teacher {...ctx} id={space.id} view={shown.view} />}
            {shown?.view?.role === "student" && <Student {...ctx} view={shown.view} />}
            <div><button type="button" className="btn btn-ghost btn-sm" onClick={() => setAskLeave(true)} data-e2e="cs-leave">{c.leave}</button></div>
          </div>
        )}
      </div>
      <ConfirmDialog open={askLeave} title={c.askLeave} confirmLabel={c.leave} cancelLabel={c.back} onConfirm={leave} onClose={() => setAskLeave(false)} busy={busy}><p>{c.askLeaveBody}</p></ConfirmDialog>
      {toast}
    </section>
  );
}

/* ── the manager ───────────────────────────────────────────────────────────── */
const TABS = ["board", "teachers", "students", "classes", "documents"] as const;

function Manager({ c, when, say, reload, id, view, active }: Ctx & { id: string; view: CentreManagerView; active: boolean }) {
  const [tab, setTab] = useState<(typeof TABS)[number]>("board");
  const upcoming = view.classes.filter((x) => !x.ended).reverse(), past = view.classes.filter((x) => x.ended);
  const s = view.stats;
  return (
    <>
      <div className="cs-row" role="group" aria-label={c.tabsLabel}>
        {TABS.map((t) => <button key={t} type="button" className="cs-tab" aria-pressed={t === tab} onClick={() => setTab(t)} data-e2e={`cs-tab-${t}`}>{c.tabs[t]}</button>)}
      </div>
      {tab === "board" && (
        <div className="panel panel-pad cs-stack">
          <dl className="cs-stats" data-e2e="cs-stats">
            {(["teachers", "students", "upcoming", "taught", "booked", "present"] as const).map((k) => <div key={k}><dt>{c.stats[k]}</dt><dd className="hp-num" data-e2e={`cs-stat-${k}`}><bdi dir="ltr">{s[k]}</bdi></dd></div>)}
          </dl>
          <p className="muted cs-small">{c.statsNote}</p>
          <div><a href={`/api/centre/attendance-csv?centre=${id}`} download className="btn btn-outline btn-sm w-auto" data-e2e="cs-csv">{c.csv}</a></div>
        </div>
      )}
      {(tab === "teachers" || tab === "students") && (
        <People key={tab} c={c} say={say} reload={reload} id={id} active={active} role={tab === "teachers" ? "teacher" : "student"} rows={view.members.filter((m) => m.role === (tab === "teachers" ? "teacher" : "student"))} />
      )}
      {tab === "classes" && (view.classes.length === 0 ? <p className="panel panel-pad muted">{c.noClasses}</p> : [[c.upcoming, upcoming], [c.past, past]].map(([label, rows]) => (rows as CentreManagerView["classes"]).length > 0 && (
        <div key={label as string} className="cs-stack">
          <h3 className="cs-h3">{label as string}</h3>
          <ul className="cs-list">
            {(rows as CentreManagerView["classes"]).map((k) => (
              <li key={k.id} className="panel panel-pad cs-stack" data-e2e="cs-class">
                <div><b><UserText>{k.title}</UserText></b><p className="muted">{when(k.startsAt)} · <UserText>{k.teacher}</UserText></p></div>
                <p>{c.seats(k.booked, k.ours)}{k.ended && k.ours > 0 ? ` · ${c.presentOf(k.present, k.ours)}` : ""}</p>
                {k.ours > 0 && <Attendance c={c} say={say} centreId={id} classId={k.id} />}
              </li>
            ))}
          </ul>
        </div>
      )))}
      {tab === "documents" && <Docs c={c} rows={view.documents} empty={c.noDocs} />}
    </>
  );
}

function People({ c, say, reload, id, role, rows, active }: Pick<Ctx, "c" | "say" | "reload"> & { id: string; role: "teacher" | "student"; rows: CentreMember[]; active: boolean }) {
  const [text, setText] = useState("");
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const [ask, setAsk] = useState<CentreMember | null>(null);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    const { emails, bad } = splitEmails(text);
    if (bad.length || !emails.length) return setError(c.badEmails(bad.slice(0, 3).join(", ") || "—"));
    if (emails.length > CENTRE_LIMITS.invitesPerCall) return setError(c.tooMany);
    setBusy(true); setError(undefined);
    const r = await inviteToCentre(id, role, emails).catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError(r?.error === "rate-limited" ? c.limit : r?.error === "invalid-email" ? c.badEmails((r.bad ?? []).join(", ")) : c.error);
    setText(""); say(c.sent(r.sent ?? 0, r.skipped ?? 0)); reload();
  }
  async function remove() {
    if (!ask) return;
    setBusy(true);
    const r = await removeCentreMember(id, ask.id).catch(() => null);
    setBusy(false); setAsk(null);
    say(r?.ok ? c.saved : c.error); reload();
  }
  const label = (m: CentreMember) => (m.status === "active" && m.name) || m.email;
  return (
    <>
      {active && (
        <form className="panel panel-pad cs-stack" onSubmit={send} noValidate data-e2e="cs-invite-form">
          <h3 className="cs-h3">{role === "teacher" ? c.inviteTeachers : c.inviteStudents}</h3>
          <Field label={c.emails} help={c.emailsHelp} error={error}>
            <span className="inp"><textarea rows={3} dir="ltr" value={text} onChange={(e) => setText(e.target.value)} data-e2e="cs-emails" /></span>
          </Field>
          <div><button type="submit" className="btn btn-primary btn-sm" disabled={busy} data-e2e="cs-send">{c.send}</button></div>
        </form>
      )}
      {rows.length === 0 ? <p className="panel panel-pad muted">{c.nobody}</p> : (
        <ul className="panel cs-lines">
          {rows.map((m) => (
            <li key={m.id} data-e2e="cs-member" data-status={m.status}>
              <div className="min-w-0"><b><UserText>{label(m)}</UserText></b>{label(m) !== m.email && <span className="muted cs-mail" dir="ltr">{m.email}</span>}</div>
              <Tag kind={m.status === "active" ? "success" : "neutral"}>{c.status[m.status]}</Tag>
              <button type="button" className="btn btn-ghost btn-sm" aria-label={`${c.remove} : ${label(m)}`} onClick={() => setAsk(m)} data-e2e="cs-remove">{c.remove}</button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={ask !== null} title={c.askRemove(ask ? label(ask) : "")} confirmLabel={c.remove} cancelLabel={c.back} onConfirm={remove} onClose={() => setAsk(null)} busy={busy}><p>{role === "teacher" ? c.askRemoveTeacher : c.askRemoveStudent}</p></ConfirmDialog>
    </>
  );
}

function Attendance({ c, say, centreId, classId }: Pick<Ctx, "c" | "say"> & { centreId: string; classId: string }) {
  const [a, setA] = useState<CentreAttendance | null>(null);
  const [busy, setBusy] = useState(false);
  async function toggle() {
    if (a) return setA(null);
    setBusy(true);
    const r = await getCentreAttendance(centreId, classId).catch(() => null);
    setBusy(false);
    if (r?.ok && r.attendance) setA(r.attendance); else say(c.error);
  }
  return (
    <>
      <div><button type="button" className="btn btn-outline btn-sm" aria-expanded={a !== null} disabled={busy} onClick={toggle} data-e2e="cs-attendance">{a ? c.hideAttendance : c.attendance}</button></div>
      {a && (
        <div data-e2e="cs-attendance-list">
          <ul className="cs-lines">
            {a.students.map((s) => (
              <li key={s.email}><div className="min-w-0"><b><UserText>{s.name}</UserText></b><span className="muted cs-mail" dir="ltr">{s.email}</span></div>
                <span>{s.present ? c.present : c.absent}{s.present && s.minutes !== null ? ` · ${c.minutes(s.minutes)}` : ""}</span></li>
            ))}
          </ul>
          {a.others > 0 && <p className="muted cs-small">{c.others(a.others)}</p>}
        </div>
      )}
    </>
  );
}

function Docs({ c, rows, empty }: { c: Copy; rows: CentreDoc[]; empty: string }) {
  if (rows.length === 0) return <p className="panel panel-pad muted">{empty}</p>;
  return (
    <ul className="panel cs-lines">
      {rows.map((d) => (
        <li key={d.id} data-e2e="cs-doc"><div className="min-w-0"><b><UserText>{d.title}</UserText></b><span className="muted cs-mail"><UserText>{d.teacher}</UserText></span></div>
          <a className="btn btn-outline btn-sm" href={d.youtubeId ? `https://www.youtube.com/watch?v=${encodeURIComponent(d.youtubeId)}` : `/api/material/${d.id}`} target="_blank" rel="noopener noreferrer" aria-label={`${c.open} : ${d.title}`}>{c.open}</a></li>
      ))}
    </ul>
  );
}

/* ── the teacher ───────────────────────────────────────────────────────────── */
function Teacher({ c, when, say, id, view }: Ctx & { id: string; view: CentreTeacherView }) {
  const [on, setOn] = useState<Record<string, boolean>>({});
  const is = (x: { id: string; on: boolean }) => on[x.id] ?? x.on;
  async function share(what: "classes" | "materials", itemId: string, next: boolean) {
    setOn((m) => ({ ...m, [itemId]: next }));
    const r = await shareWithCentre(id, what, itemId, next).catch(() => null);
    if (!r?.ok) { setOn((m) => ({ ...m, [itemId]: !next })); say(r?.error === "other-centre" ? c.elsewhere : c.error); }
  }
  return (
    <>
      <p>{c.teacherLead}</p>
      <h3 className="cs-h3">{c.teacherClasses}</h3>
      {view.classes.length === 0 ? <div className="panel panel-pad cs-stack"><p className="muted">{c.noOwnClasses}</p><div><Link href="/dashboard/new-class" className="btn btn-outline btn-sm">{c.newClass}</Link></div></div> : (
        <ul className="panel cs-lines">
          {view.classes.map((k) => (
            <li key={k.id} data-e2e="cs-own-class"><div className="min-w-0"><b><UserText>{k.title}</UserText></b><span className="muted cs-mail">{when(k.startsAt)}{k.elsewhere ? ` · ${c.elsewhere}` : ""}</span></div>
              <Switch checked={is(k)} disabled={k.elsewhere} label={k.title} onChange={(v) => share("classes", k.id, v)} e2e="cs-class-switch" /></li>
          ))}
        </ul>
      )}
      <h3 className="cs-h3">{c.teacherDocs}</h3>
      {view.documents.length === 0 ? <p className="panel panel-pad muted">{c.noOwnDocs}</p> : (
        <ul className="panel cs-lines">
          {view.documents.map((d) => <li key={d.id} data-e2e="cs-own-doc"><b className="min-w-0"><UserText>{d.title}</UserText></b><Switch checked={is(d)} label={d.title} onChange={(v) => share("materials", d.id, v)} e2e="cs-doc-switch" /></li>)}
        </ul>
      )}
    </>
  );
}

/* ── the student ───────────────────────────────────────────────────────────── */
function Student({ c, when, view }: Ctx & { view: CentreStudentView }) {
  return (
    <>
      <h3 className="cs-h3">{c.studentClasses}</h3>
      {view.classes.length === 0 ? <p className="panel panel-pad muted">{c.noStudentClasses}</p> : (
        <ul className="panel cs-lines">
          {view.classes.map((k) => (
            <li key={k.id} data-e2e="cs-student-class"><div className="min-w-0"><b><UserText>{k.title}</UserText></b><span className="muted cs-mail">{when(k.startsAt)} · <UserText>{k.teacher}</UserText></span></div>
              <Link href={`/class/${k.id}`} className="btn btn-outline btn-sm" aria-label={`${c.see} : ${k.title}`}>{c.see}</Link></li>
          ))}
        </ul>
      )}
      <h3 className="cs-h3">{c.studentDocs}</h3>
      <Docs c={c} rows={view.documents} empty={c.noStudentDocs} />
    </>
  );
}

export const CSS = `
  .cs-wrap{display:grid;gap:20px;grid-template-columns:minmax(0,1fr);max-width:920px}
  .cs-stack{display:grid;gap:12px;grid-template-columns:minmax(0,1fr)}
  .cs-row{display:flex;flex-wrap:wrap;gap:8px}
  .cs-head{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-start;gap:10px}
  .cs-h2{font-size:22px;font-weight:700}
  .cs-h3{font-size:16px;font-weight:700}
  .cs-small{font-size:13px;line-height:1.55}
  .cs-tab{min-height:44px;padding:0 16px;border-radius:999px;border:1px solid var(--lineCool);background:var(--paper);font-weight:600;font-size:14px;color:var(--ink2)}
  .cs-tab[aria-pressed=true]{background:var(--blue50);border-color:var(--blue);color:var(--blue700)}
  .cs-list{display:grid;gap:12px;list-style:none;margin:0;padding:0}
  .cs-lines{list-style:none;margin:0;padding:0}
  .cs-lines>li{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:12px 18px;border-block-end:1px solid var(--line)}
  .cs-lines>li:last-child{border-block-end:0}
  .cs-lines>li>:first-child{flex:1 1 180px}
  .cs-mail{display:block;font-size:13px;overflow-wrap:anywhere;text-align:start}
  .cs-stats{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,150px),1fr));gap:14px;margin:0}
  .cs-stats dt{font-size:13px;color:var(--ink2);line-height:1.4}
  .cs-stats dd{margin:0;font-size:26px;font-weight:800}
  .cs-wrap .btn:disabled{opacity:.6}
  .cs-form{display:grid;gap:12px;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));align-items:start}
`;
