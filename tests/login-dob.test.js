import test from "node:test";
import assert from "node:assert/strict";
import { loginDobInputValue, normalizeLoginDob } from "../lib/login-dob.js";

test("typed and autofilled DOBs preserve the existing DDMMYYYY credential, including leading zeros", () => {
    for (const value of ["01011980", "01/01/1980", "1980-01-01", " 01/01/1980 "]) {
        assert.equal(normalizeLoginDob(value), "01011980");
    }
    assert.equal(normalizeLoginDob("31/12/1980"), "31121980");
});

test("calendar validation handles leap years and rejects impossible, partial or malformed dates", () => {
    assert.equal(normalizeLoginDob("29/02/1980"), "29021980");
    assert.equal(normalizeLoginDob("29/02/2000"), "29022000");
    for (const value of ["29/02/1900", "29/02/1981", "31/04/1980", "00/01/1980", "01/00/1980", "01/13/1980", "01/01/0000", "1/1/1980", "01/011980", "0101/1980", "010119", "010119800", "hello", "", null]) {
        assert.equal(normalizeLoginDob(value), null, String(value));
    }
});

test("manual and calendar modes preserve the birthday and API credential across switches", () => {
    for (const input of ["01011980", "01/01/1980", "1980-01-01", "29/02/2000"]) {
        const calendar = loginDobInputValue(input, "calendar");
        const manual = loginDobInputValue(calendar, "manual");
        assert.match(calendar, /^\d{4}-\d{2}-\d{2}$/);
        assert.match(manual, /^\d{2}\/\d{2}\/\d{4}$/);
        assert.equal(normalizeLoginDob(manual), normalizeLoginDob(input));
    }
    assert.equal(loginDobInputValue("0101", "calendar"), "");
    assert.equal(loginDobInputValue("", "manual"), "");
});
