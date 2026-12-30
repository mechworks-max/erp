import { getISTAttendanceDateKey, getISTAttendanceMonthBounds } from "./attendance-time.js";

const ROLES = ["SUPERVISOR", "PROJECT_MANAGER"];
const STATUSES = ["CHECKED_IN", "CHECKED_OUT", "AUTO_CHECKOUT", "REJECTED"];
export function validateReportFilters(params, now = new Date()) {
    const today = new Date(now.getTime() + 330 * 60000);
    const month = Number(params.get("month") ?? today.getUTCMonth() + 1);
    const year = Number(params.get("year") ?? today.getUTCFullYear());
    getISTAttendanceMonthBounds(year, month);
    const role = params.get("role") || "all";
    const status = params.get("status") || "all";
    const siteId = params.get("siteId") || "all";
    const name = (params.get("name") || "").trim();
    if (role !== "all" && !ROLES.includes(role)) throw new RangeError("Invalid role");
    if (status !== "all" && !STATUSES.includes(status)) throw new RangeError("Invalid status");
    if (siteId !== "all" && !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(siteId)) throw new RangeError("Invalid site");
    if (name.length > 100) throw new RangeError("Invalid name");
    return { month, year, role, siteId, name, status };
}

export function calendarDenominator(year, month, now) {
    const ist = new Date(new Date(now).getTime() + 330 * 60000);
    const selected = year * 12 + month;
    const current = ist.getUTCFullYear() * 12 + ist.getUTCMonth() + 1;
    return selected > current ? 0 : selected === current ? ist.getUTCDate() : new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function attendancePercentageLabel(value) {
    return value === null ? "N/A (future month)" : `${value.toFixed(1)}%`;
}

// All attendance-role users can attend every active site under ERP-102. Site
// and record-status filters restrict logs, not employee eligibility. There is
// no employee status field or historical manager/site membership in this schema.
export function calculateAttendanceReport(employees, records, filters, now) {
    const { start, end } = getISTAttendanceMonthBounds(filters.year, filters.month);
    const eligible = employees.filter(u => ROLES.includes(u.role) &&
        (filters.role === "all" || u.role === filters.role) &&
        (!filters.name || (u.name || "").toLowerCase().includes(filters.name.toLowerCase())));
    const ids = new Set(eligible.map(u => u.id));
    const rawRecords = records.filter(r => ids.has(r.userId) &&
        new Date(r.checkInTime) >= start && new Date(r.checkInTime) < end &&
        (filters.siteId === "all" || (r.checkInSiteId ?? r.siteId) === filters.siteId) &&
        (filters.status === "all" || r.status === filters.status));
    const denominator = calendarDenominator(filters.year, filters.month, now);
    const recordsByUser = new Map();
    for (const record of rawRecords) {
        if (!recordsByUser.has(record.userId)) recordsByUser.set(record.userId, []);
        recordsByUser.get(record.userId).push(record);
    }
    const summary = eligible.map(user => {
        const present = new Set(), auto = new Set();
        let autoCheckoutSessions = 0, totalMinutesWorked = 0;
        const history = (recordsByUser.get(user.id) || []).map(r => {
            const checkIn = new Date(r.checkInTime).getTime();
            const checkOut = r.checkOutTime == null ? NaN : new Date(r.checkOutTime).getTime();
            const valid = ["CHECKED_OUT", "AUTO_CHECKOUT"].includes(r.status) &&
                Number.isFinite(checkIn) && Number.isFinite(checkOut) && checkOut >= checkIn;
            const minutes = valid ? Math.floor((checkOut - checkIn) / 60000) :
                r.status === "CHECKED_IN" && r.checkOutTime == null ? Math.max(0, Math.floor((new Date(now) - checkIn) / 60000)) : 0;
            totalMinutesWorked += minutes;
            if (valid) {
                const day = getISTAttendanceDateKey(r.checkInTime);
                present.add(day);
                if (r.status === "AUTO_CHECKOUT") { auto.add(day); autoCheckoutSessions++; }
            }
            return { ...r, durationMinutesComputed: minutes };
        });
        return { user, daysPresent: present.size, daysWorked: present.size,
            autoCheckoutDays: auto.size, autoCheckoutSessions, sessionCount: history.length,
            totalMinutesWorked, denominator,
            attendancePercentage: denominator ? present.size / denominator * 100 : null, history };
    });
    return { rawRecords, summary, filters, denominator, calculatedAt: new Date(now).toISOString() };
}

export async function loadAttendanceReport(db, filters, now) {
    const { start, end } = getISTAttendanceMonthBounds(filters.year, filters.month);
    const where = { checkInTime: { gte: start, lt: end } };
    if (filters.siteId !== "all") where.OR = [{ checkInSiteId: filters.siteId }, { checkInSiteId: null, siteId: filters.siteId }];
    if (filters.role !== "all") where.user = { role: filters.role };
    if (filters.status !== "all") where.status = filters.status;
    const [employees, records] = await Promise.all([
        db.user.findMany({ where: { role: { in: filters.role === "all" ? ROLES : [filters.role] } }, select: { id: true, name: true, phone: true, role: true }, orderBy: { id: "asc" } }),
        db.attendance.findMany({ where, include: { user: { select: { id: true, name: true, phone: true } }, site: { select: { id: true, name: true } }, checkInSite: { select: { id: true, name: true } }, checkOutSite: { select: { id: true, name: true } } }, orderBy: [{ checkInTime: "desc" }, { id: "asc" }] }),
    ]);
    return calculateAttendanceReport(employees, records, filters, now);
}

// Inject dependencies to test the actual authorization/filter/report path
// without connecting tests to the application database.
export function createAttendanceReportHandler({ getUser, db, exportReport, clock = () => new Date() }) {
    return async function GET(req) {
        try {
            const user = await getUser();
            if (!user || user.role !== "SUPER_ADMIN") return Response.json({ error: "Unauthorized" }, { status: 401 });
            const now = clock();
            let filters;
            try { filters = validateReportFilters(new URL(req.url).searchParams, now); }
            catch (error) { return Response.json({ error: error.message }, { status: 400 }); }
            const report = await loadAttendanceReport(db, filters, now);
            return exportReport ? await exportReport(report) : Response.json(report, { headers: { "Cache-Control": "private, no-store" } });
        } catch (error) {
            console.error("Superadmin attendance GET error:", error);
            return Response.json({ error: "Server error" }, { status: 500 });
        }
    };
}
