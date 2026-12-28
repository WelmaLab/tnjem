import { AttendanceView } from "@/components/dashboard/classes/AttendanceView";

/* /dashboard/classes/<id> — « Présence » of one class (pending-list · 3). */
export default async function ClassAttendancePage(props: { params: Promise<{ id: string }> }) {
  return <AttendanceView classId={(await props.params).id} />;
}
