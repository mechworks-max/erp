// Keep the existing DDMMYYYY login credential format. Accept typed digits,
// slash-separated dates, and the ISO format supplied by some autofill tools.
export function normalizeLoginDob(input) {
    if (typeof input !== "string") return null;
    const value = input.trim();
    let day, month, year;
    const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    const typed = /^(\d{2})\/?(\d{2})\/?(\d{4})$/.exec(value);
    if (iso) [, year, month, day] = iso;
    else if (typed && (value.length === 8 || value.length === 10)) [, day, month, year] = typed;
    else return null;

    const y = Number(year), m = Number(month), d = Number(day);
    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
    const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (y < 1 || m < 1 || m > 12 || d < 1 || d > days[m - 1]) return null;
    return day + month + year;
}

// Preserve the same birthday when switching between typing and native calendar.
export function loginDobInputValue(input, mode) {
    const normalized = normalizeLoginDob(input);
    if (!normalized) return "";
    const day = normalized.slice(0, 2), month = normalized.slice(2, 4), year = normalized.slice(4);
    return mode === "calendar" ? `${year}-${month}-${day}` : `${day}/${month}/${year}`;
}
