// Attendance days start at 03:00 in India, independently of the server timezone.
const IST_OFFSET_MS = 330 * 60 * 1000;
const CUTOFF_MS = 3 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function getISTAttendanceDayStart(dateInput = new Date()) {
    const date = new Date(dateInput);
    if (!Number.isFinite(date.getTime())) throw new RangeError("Invalid attendance date");
    const attendanceDay = new Date(date.getTime() + IST_OFFSET_MS - CUTOFF_MS);
    attendanceDay.setUTCHours(0, 0, 0, 0);
    return new Date(attendanceDay.getTime() - IST_OFFSET_MS + CUTOFF_MS);
}

export function getISTAttendanceDateKey(dateInput = new Date()) {
    return new Date(getISTAttendanceDayStart(dateInput).getTime() + IST_OFFSET_MS)
        .toISOString().slice(0, 10);
}

export function getISTAttendanceDayBounds(dateInput = new Date()) {
    const start = getISTAttendanceDayStart(dateInput);
    return { start, end: new Date(start.getTime() + DAY_MS) };
}

export function getISTAttendanceMonthBounds(year, month) {
    if (!Number.isInteger(year) || year < 1000 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) {
        throw new RangeError("Invalid attendance month/year");
    }
    return {
        start: new Date(Date.UTC(year, month - 1, 1, 3) - IST_OFFSET_MS),
        end: new Date(Date.UTC(year, month, 1, 3) - IST_OFFSET_MS),
    };
}
