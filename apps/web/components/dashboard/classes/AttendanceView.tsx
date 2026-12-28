"use client";
import { useCallback, useEffect, useState } from "react";
import { Link } from "@/components/Link";
import { useLocale } from "@/components/LocaleProvider";
import { UserText } from "@/components/UserText";
import { Users } from "@/components/icons";
import { AppPage, EmptyState, ErrorState, PageSkeleton } from "@/components/app/AppShell";
import { useToast } from "@/components/useToast";
import { getClassAttendance, markAttendance } from "@/app/actions-attendance";
import { formatNumericDate, tunisClock, type AttendanceRow, type ClassAttendance } from "@tnajem/shared";
import { bilingual } from "@/lib/i18n";

/* « Présence » — pending-list · 3. Who entered this class from Tnajem, at what time, for
   about how long, and the tutor's correction. It says plainly what it is: an estimate
   from the Tnajem page, not from the room. */

const copy = bilingual({
  fr: {
    title: "Présence",
    note: "L'heure d'entrée et la durée sont estimées depuis la page de la séance sur Tnajem. Un élève entré autrement n'apparaît pas : corrige toi-même.",
    you: (h: string) => `Tu es entré(e) à ${h}.`,
    youNot: "Ton entrée n'a pas été enregistrée.",
    summary: (n: number, of: number) => `${n} présent${n > 1 ? "s" : ""} sur ${of}`,
    present: "Présent", absent: "Absent", soon: "Pas encore commencée",
    inAt: (h: string) => `Entré à ${h}`, min: (m: number) => `environ ${m} min`, corrected: "Corrigé par toi",
    minutes: "Durée (min)", save: "Enregistrer", reset: "Revenir à l'automatique",
    emptyT: "Aucun élève inscrit", emptyB: "Les élèves qui réservent cette séance apparaîtront ici.",
    back: "Mes classes", saved: "Présence enregistrée.", failed: "Ça n'a pas marché. Réessaie.", missing: "Cette séance n'est pas dans tes classes.",
    closed: "La présence se corrige pendant 30 jours. Ce délai est passé.",
  },
  ar: {
    title: "الحضور",
    note: "وقت الدخول والمدّة تقريبيين، من صفحة الحصة في Tnajem. تلميذ دخل من بلاصة أخرى ما يبانش : صلّح إنت.",
    you: (h: string) => `إنت دخلت على ${h}.`,
    youNot: "الدخول متاعك ما تسجّلش.",
    summary: (n: number, of: number) => `${n} حاضرين من ${of}`,
    present: "حاضر", absent: "غايب", soon: "مازالت ما بداتش",
    inAt: (h: string) => `دخل على ${h}`, min: (m: number) => `تقريب ${m} دقيقة`, corrected: "صلّحتو إنت",
    minutes: "المدّة (دقيقة)", save: "سجّل", reset: "ارجع للأوتوماتيك",
    emptyT: "حتى تلميذ مسجّل", emptyB: "التلامذة اللي يحجزو الحصة هاذي يبانو هوني.",
    back: "حصصي", saved: "الحضور تسجّل.", failed: "ما مشاتش. عاود حاول.", missing: "الحصة هاذي موش في حصصك.",
    closed: "الحضور يتصلّح في 30 يوم. الوقت هذا فات.",
  },
});

export function AttendanceView({ classId }: { classId: string }) {
  const { locale } = useLocale();
  const c = copy[locale];
  const { toast, showToast } = useToast();
  const [data, setData] = useState<ClassAttendance | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    setFailed(false);
    return getClassAttendance(classId).then((r) => setData(r.attendance ?? null)).catch(() => setFailed(true));
  }, [classId]);
  useEffect(() => { void load(); }, [load]);

  async function mark(studentId: string, status: "present" | "absent" | null, minutes?: number | null) {
    const r = await markAttendance(classId, { studentId, status, minutes }).catch(() => null);
    showToast(r?.ok ? c.saved : c.failed);
    if (r?.ok) await load();
  }

  const back = <Link href="/dashboard/classes" className="btn btn-ghost btn-sm">{c.back}</Link>;
  let body: React.ReactNode;
  if (failed) body = <ErrorState onRetry={() => void load()} />;
  else if (data === undefined) body = <PageSkeleton rows={3} />;
  else if (data === null) body = <p className="muted" data-e2e="attendance-missing">{c.missing}</p>;
  else {
    body = (
      <>
        <div className="u-card u-card-pad att-head">
          <UserText as="h2" className="att-t">{data.title}</UserText>
          <p className="muted"><time dateTime={data.startsAt}>{formatNumericDate(data.startsAt)} · {tunisClock(data.startsAt)}</time></p>
          {data.started
            ? <p><b className="hp-num" data-e2e="attendance-summary">{c.summary(data.students.filter((s) => s.present).length, data.students.length)}</b> · {data.tutorJoinedAt ? c.you(tunisClock(data.tutorJoinedAt)) : c.youNot}</p>
            : <p>{c.soon}</p>}
          <p className="muted att-note">{c.note}</p>
          {data.started && !data.editable && <p className="muted att-note">{c.closed}</p>}
        </div>
        {data.students.length === 0
          ? <EmptyState level={2} icon={<Users />} title={c.emptyT}>{c.emptyB}</EmptyState>
          : <ul className="att-list">{data.students.map((s) => <Row key={s.studentId} s={s} started={data.started} editable={data.editable} onMark={mark} />)}</ul>}
      </>
    );
  }
  return (
    <AppPage title={c.title} actions={back}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {body}
      {toast}
    </AppPage>
  );
}

function Row({ s, started, editable, onMark }: {
  s: AttendanceRow; started: boolean; editable: boolean;
  onMark: (id: string, status: "present" | "absent" | null, minutes?: number | null) => Promise<void>;
}) {
  const { locale } = useLocale();
  const c = copy[locale];
  const [min, setMin] = useState(s.minutes === null ? "" : String(s.minutes));
  const [busy, setBusy] = useState(false);
  useEffect(() => setMin(s.minutes === null ? "" : String(s.minutes)), [s.minutes]);
  const run = async (status: "present" | "absent" | null, minutes?: number | null) => { setBusy(true); await onMark(s.studentId, status, minutes); setBusy(false); };
  const n = min.trim() === "" ? null : Number(min);
  const valid = n === null || (Number.isInteger(n) && n >= 0 && n <= 1440);
  return (
    <li className="u-card u-card-pad att-row" data-e2e="attendance-row" data-present={s.present}>
      <div className="att-main">
        <UserText as="span" className="att-name">{s.name}</UserText>
        <span className="muted">
          {[s.joinedAt ? c.inAt(tunisClock(s.joinedAt)) : null, s.minutes !== null ? c.min(s.minutes) : null, s.corrected ? c.corrected : null].filter(Boolean).join(" · ")}
        </span>
      </div>
      {started && !editable && <span className={`chip ${s.present ? "chip-soft" : "chip-sand"}`}>{s.present ? c.present : c.absent}</span>}
      {editable && (
        <div className="att-edit">
          <div role="group" aria-label={s.name} className="att-toggle">
            <button type="button" className={`btn btn-sm ${s.present ? "btn-outline" : "btn-ghost"}`} aria-pressed={s.present} disabled={busy} onClick={() => void run("present", valid ? n : null)} data-e2e="mark-present">{c.present}</button>
            <button type="button" className={`btn btn-sm ${s.present ? "btn-ghost" : "btn-outline"}`} aria-pressed={!s.present} disabled={busy} onClick={() => void run("absent")} data-e2e="mark-absent">{c.absent}</button>
          </div>
          {s.present && (
            <label className="att-min">
              <span>{c.minutes}</span>
              <input className="input" inputMode="numeric" value={min} onChange={(e) => setMin(e.target.value)} aria-invalid={!valid} data-e2e="attendance-minutes" />
              {valid && n !== s.minutes && <button type="button" className="linklike linklike-inline" disabled={busy} onClick={() => void run("present", n)} data-e2e="attendance-save">{c.save}</button>}
            </label>
          )}
          {s.corrected && <button type="button" className="linklike linklike-inline" disabled={busy} onClick={() => void run(null)} data-e2e="attendance-reset">{c.reset}</button>}
        </div>
      )}
    </li>
  );
}

const CSS = `
  .att-head{gap:6px;margin-block-end:14px;align-items:stretch}
  .att-t{font-size:18px;font-weight:700;overflow-wrap:anywhere}
  .att-note{font-size:13px;line-height:1.55}
  .att-list{display:grid;gap:10px;list-style:none;margin:0;padding:0}
  .att-row{display:flex;flex-direction:row;flex-wrap:wrap;gap:12px;align-items:center;justify-content:space-between}
  .att-main{display:grid;gap:2px;min-width:0;font-size:13.5px}
  .att-name{font-weight:700;font-size:15px;overflow-wrap:anywhere}
  .att-edit{display:flex;flex-wrap:wrap;gap:10px 14px;align-items:center}
  .att-toggle{display:flex;gap:6px}
  .att-min{display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink2)}
  .att-min .input{width:76px;min-height:44px;border:1px solid var(--line);border-radius:11px;background:var(--paper);padding-inline:10px;font:inherit}
`;
