"use client";

import { useState, useEffect, useCallback } from "react";
import { toast, Toaster } from "react-hot-toast";
import { useRouter } from "next/navigation";
import Image from "next/image";
import ResponsiveFilters from "@/components/ResponsiveFilters";
import ShimmerLoader from "@/components/ShimmerLoader";
import { formatTimeIST } from "@/lib/utils";
import { getISTAttendanceDateKey } from "@/lib/attendance-time";
import { attendancePercentageLabel } from "@/lib/attendance-report";
import { attendanceReportQuery, readAttendanceExportResponse, saveAttendanceDownload } from "@/lib/attendance-download";

export default function SuperadminAttendancePage() {
    const router = useRouter();
    const [loading, setLoading] = useState(true);
    const [summaryData, setSummaryData] = useState([]);
    const [rawRecords, setRawRecords] = useState([]);
    const [isMenuOpen, setIsMenuOpen] = useState(false);

    // Filters
    const [attendanceYear, attendanceMonth] = getISTAttendanceDateKey().split("-").map(Number);
    const [filterMonth, setFilterMonth] = useState(attendanceMonth); // 1-12
    const [filterYear, setFilterYear] = useState(attendanceYear);
    const [filterSiteId, setFilterSiteId] = useState("all");
    const [filterRole, setFilterRole] = useState("SUPERVISOR"); // SUPERVISOR | PROJECT_MANAGER
    const [filterName, setFilterName] = useState("");
    const [filterStatus, setFilterStatus] = useState("all");
    const [exporting, setExporting] = useState(false);

    // View state
    const [viewMode, setViewMode] = useState("LOGS"); // SUMMARY | LOGS

    // Available Sites
    const [sites, setSites] = useState([]);

    useEffect(() => {
        const fetchSites = async () => {
            try {
                const res = await fetch("/api/attendance/sites", { cache: "no-store" });
                if (res.ok) setSites(await res.json());
            } catch (err) {
                console.error("Failed to fetch sites", err);
            }
        };
        fetchSites();
    }, []);

    const fetchAttendanceData = useCallback(async (signal) => {
        setLoading(true);
        try {
            const queryParams = attendanceReportQuery({
                month: filterMonth,
                year: filterYear,
                siteId: filterSiteId,
                role: filterRole,
                name: filterName,
                status: filterStatus
            });
            const res = await fetch(`/api/attendance/admin?${queryParams}`, { signal, cache: "no-store" });

            if (res.status === 401) {
                router.push("/login");
                return;
            }

            const data = await res.json();

            if (res.ok) {
                setSummaryData(data.summary || []);
                setRawRecords(data.rawRecords || []);
            } else {
                toast.error(data.error || "Failed to load attendance data");
            }
        } catch (error) {
            if (signal.aborted) return;
            console.error(error);
            toast.error("An error occurred fetching data.");
        } finally {
            if (!signal.aborted) setLoading(false);
        }
    }, [filterMonth, filterYear, filterSiteId, filterRole, filterName, filterStatus, router]);

    useEffect(() => {
        const controller = new AbortController();
        const timer = setTimeout(() => fetchAttendanceData(controller.signal), 150);
        return () => { clearTimeout(timer); controller.abort(); };
    }, [fetchAttendanceData]);

    const handleLogout = async () => {
        await fetch("/api/logout", { method: "POST" });
        router.push("/login");
    };

    const handleExport = async () => {
        setExporting(true);
        try {
            const query = attendanceReportQuery({ month: filterMonth, year: filterYear, siteId: filterSiteId, role: filterRole, name: filterName, status: filterStatus });
            const res = await fetch(`/api/attendance/admin/export?${query}`, { cache: "no-store", credentials: "same-origin" });
            const workbook = await readAttendanceExportResponse(res);
            await saveAttendanceDownload(workbook, `MECHWORKS_Attendance_${filterYear}_${String(filterMonth).padStart(2, "0")}.xlsx`);
        } catch (error) {
            if (error.status === 401) { router.push("/login"); return; }
            toast.error(error.message || "Could not download attendance export");
        } finally {
            setExporting(false);
        }
    };

    const formatDate = (dateString) => {
        if (!dateString) return "N/A";
        return getISTAttendanceDateKey(dateString).split("-").reverse().join("/");
    };

    const formatTime = (dateString) => {
        if (!dateString) return "N/A";
        return formatTimeIST(dateString);
    };

    const months = [
        { value: 1, label: "January" }, { value: 2, label: "February" }, { value: 3, label: "March" },
        { value: 4, label: "April" }, { value: 5, label: "May" }, { value: 6, label: "June" },
        { value: 7, label: "July" }, { value: 8, label: "August" }, { value: 9, label: "September" },
        { value: 10, label: "October" }, { value: 11, label: "November" }, { value: 12, label: "December" }
    ];

    const years = [2024, 2025, 2026, 2027, 2028];

    return (
        <div style={{ minHeight: "100vh" }} className="responsive-root">
            <Toaster position="top-center" />
            <div className="bg-mesh-custom" />
            <div className="orb1" />
            <div className="orb2" />

            {/* Mobile Menu Overlay */}
            <div className={`mobile-menu-overlay ${isMenuOpen ? "open" : ""}`}>
                <button className="mobile-menu-close" onClick={() => setIsMenuOpen(false)}>✕</button>
                <div style={{ marginBottom: "24px", textAlign: "center" }}>
                    <div style={{ color: "var(--text-muted)", fontSize: "14px" }}>Admin Actions</div>
                </div>
                <button className="mobile-menu-link" onClick={() => { setIsMenuOpen(false); router.push("/superadmin/dashboard"); }}>
                    <span>🏠</span> Dashboard
                </button>
                <button className="mobile-menu-link" style={{ width: "100%", background: "rgba(248, 113, 113, 0.05)", borderColor: "rgba(248, 113, 113, 0.2)", color: "var(--danger)", marginTop: "16px" }} onClick={handleLogout}>
                    <span>🚪</span> Sign Out
                </button>
            </div>

            {/* Header */}
            <header className="page-header">
                <div style={{ display: "flex", alignItems: "center", gap: "12px", cursor: "pointer" }} onClick={() => router.push("/superadmin/dashboard")}>
                    <Image src="/Logo_1.png" alt="Solar Logo" width={240} height={36} style={{ borderRadius: '8px' }} />
                </div>
                <div className="nav-desktop">
                    <button className="btn-ghost" onClick={() => router.push("/superadmin/dashboard")}>Dashboard</button>
                    <button className="btn-ghost" onClick={handleLogout}>Sign Out</button>
                </div>
                <div style={{ display: "flex", gap: "10px", alignItems: "center" }}>
                    <button className="hamburger-btn" onClick={() => setIsMenuOpen(true)}>
                        <svg width="20" height="20" viewBox="0 0 20 20" fill="none" xmlns="http://www.w3.org/2000/svg">
                            <rect x="3" y="5" width="14" height="2" rx="1" fill="currentColor" />
                            <rect x="3" y="9" width="14" height="2" rx="1" fill="currentColor" />
                            <rect x="3" y="13" width="14" height="2" rx="1" fill="currentColor" />
                        </svg>
                    </button>
                </div>
            </header>

            <main className="page-content">
                <div className="fade-up" style={{ maxWidth: "1200px", margin: "0 auto" }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: "24px", marginBottom: "32px" }}>
                        <div style={{ textAlign: "center", padding: "0 16px" }}>
                            <h1 style={{ fontSize: "28px", fontWeight: "700", color: "var(--text)" }}>
                                {filterRole === "PROJECT_MANAGER" ? "Manager" : "Supervisor"} Attendance 📍
                            </h1>
                            <p style={{ color: "var(--text-muted)", marginTop: "8px" }}>Monitor workforce presence and completed shifts.</p>
                        </div>

                        {/* Filters and Controls */}
                        <div className="glass-panel" style={{ padding: "16px", borderRadius: "12px", display: "flex", flexWrap: "wrap", gap: "16px", alignItems: "center", justifyContent: "space-between" }}>

                            <ResponsiveFilters label="Attendance filters" deferred busy={loading}
                                fields={[
                                    {name:"month",label:"Month",type:"select",options:months},
                                    {name:"year",label:"Year",type:"select",options:years.map(y=>({value:y,label:String(y)}))},
                                    {name:"site",label:"Site",type:"select",options:[{value:"all",label:"All Sites"},...sites.map(s=>({value:s.id,label:s.name}))]},
                                    {name:"role",label:"Employee Role",type:"select",options:[{value:"SUPERVISOR",label:"Supervisor"},{value:"PROJECT_MANAGER",label:"Project Manager"}]},
                                    {name:"name",label:"Employee Name",placeholder:"Search employee name",maxLength:100},
                                    {name:"status",label:"Attendance Status",type:"select",options:[{value:"all",label:"All Statuses"},{value:"CHECKED_IN",label:"Checked In"},{value:"CHECKED_OUT",label:"Checked Out"},{value:"AUTO_CHECKOUT",label:"Auto Checkout"},{value:"REJECTED",label:"Rejected"}]}
                                ]} values={{month:filterMonth,year:filterYear,site:filterSiteId,role:filterRole,name:filterName,status:filterStatus}}
                                defaults={{month:attendanceMonth,year:attendanceYear,site:"all",role:"SUPERVISOR",name:"",status:"all"}}
                                primary={["month","year"]} mobilePrimary={["month","year"]}
                                onApply={next=>{setFilterMonth(Number(next.month));setFilterYear(Number(next.year));setFilterSiteId(next.site);setFilterRole(next.role);setFilterName(next.name);setFilterStatus(next.status);}} />
                            <button className="btn-ghost" onClick={handleExport} disabled={exporting || loading}>{exporting ? "Preparing export..." : "Export Excel"}</button>
                            <div style={{ display: "flex", gap: "8px", background: "rgba(0,0,0,0.2)", padding: "4px", borderRadius: "8px" }}>
                                <button
                                    onClick={() => setViewMode("SUMMARY")}
                                    style={{
                                        padding: "8px 16px",
                                        borderRadius: "6px",
                                        background: viewMode === "SUMMARY" ? "var(--primary)" : "transparent",
                                        color: viewMode === "SUMMARY" ? "#fff" : "var(--text-muted)",
                                        border: "none",
                                        cursor: "pointer",
                                        fontWeight: "600",
                                        transition: "all 0.2s ease"
                                    }}>
                                    Summary
                                </button>
                                <button
                                    onClick={() => setViewMode("LOGS")}
                                    style={{
                                        padding: "8px 16px",
                                        borderRadius: "6px",
                                        background: viewMode === "LOGS" ? "var(--primary)" : "transparent",
                                        color: viewMode === "LOGS" ? "#fff" : "var(--text-muted)",
                                        border: "none",
                                        cursor: "pointer",
                                        fontWeight: "600",
                                        transition: "all 0.2s ease"
                                    }}>
                                    Detailed Logs
                                </button>
                            </div>
                        </div>

                        {loading ? (
                            <ShimmerLoader />
                        ) : (
                            <>
                                {viewMode === "SUMMARY" && (
                                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))", gap: "20px" }}>
                                        {summaryData.length === 0 ? (
                                            <p style={{ color: "var(--text-muted)", textAlign: "center", width: "100%" }}>No attendance data found for this period.</p>
                                        ) : (
                                            summaryData.map(sup => (
                                                <div key={sup.user.id} className="glass-panel hover-lift" style={{ padding: "20px", borderRadius: "12px", display: "flex", flexDirection: "column", gap: "16px" }}>
                                                    <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                                                        <div style={{ width: "40px", height: "40px", borderRadius: "50%", background: "var(--primary)", display: "flex", alignItems: "center", justifyContent: "center", fontSize: "18px", fontWeight: "bold", color: "#fff" }}>
                                                            {(sup.user.name || "?").charAt(0).toUpperCase()}
                                                        </div>
                                                        <div>
                                                            <div style={{ fontSize: "16px", fontWeight: "600", color: "var(--text)" }}>{sup.user.name}</div>
                                                            <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>{sup.user.phone}</div>
                                                        </div>
                                                    </div>

                                                    <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "12px", background: "rgba(0,0,0,0.1)", padding: "12px", borderRadius: "8px" }}>
                                                        <div>
                                                            <div style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>Days Present</div>
                                                            <div style={{ fontSize: "24px", fontWeight: "700", color: "var(--text)" }}>{sup.daysPresent}</div>
                                                        </div>
                                                        <div>
                                                            <div style={{ fontSize: "12px", color: "var(--text-muted)", marginBottom: "4px" }}>Attendance ({sup.denominator} calendar days)</div>
                                                            <div style={{ fontSize: "24px", fontWeight: "700", color: "var(--success)" }}>{attendancePercentageLabel(sup.attendancePercentage)}</div>
                                                        </div>
                                                    </div>
                                                    <div style={{ fontSize: "13px", color: "var(--text-muted)" }}>
                                                        Auto checkout: {sup.autoCheckoutDays} days / {sup.autoCheckoutSessions} sessions
                                                    </div>
                                                </div>
                                            ))
                                        )}
                                    </div>
                                )}

                                {viewMode === "LOGS" && (
                                    <div className="glass-panel" style={{ overflowX: "auto", borderRadius: "12px" }}>
                                        {rawRecords.length === 0 ? (
                                            <p style={{ color: "var(--text-muted)", textAlign: "center", padding: "24px" }}>No attendance logs found for this period.</p>
                                        ) : (
                                            <table style={{ width: "100%", borderCollapse: "collapse", minWidth: "800px" }}>
                                                <thead>
                                                    <tr style={{ background: "rgba(255,255,255,0.02)", borderBottom: "1px solid var(--border)" }}>
                                                        <th style={{ padding: "16px", textAlign: "left", fontSize: "14px", fontWeight: "600", color: "var(--text-muted)" }}>Date</th>
                                                        <th style={{ padding: "16px", textAlign: "left", fontSize: "14px", fontWeight: "600", color: "var(--text-muted)" }}>{filterRole === "PROJECT_MANAGER" ? "Manager" : "Supervisor"}</th>
                                                        <th style={{ padding: "16px", textAlign: "left", fontSize: "14px", fontWeight: "600", color: "var(--text-muted)" }}>Check-In Site</th>
                                                        <th style={{ padding: "16px", textAlign: "left", fontSize: "14px", fontWeight: "600", color: "var(--text-muted)" }}>Check-Out Site</th>
                                                        <th style={{ padding: "16px", textAlign: "left", fontSize: "14px", fontWeight: "600", color: "var(--text-muted)" }}>Check-In</th>
                                                        <th style={{ padding: "16px", textAlign: "left", fontSize: "14px", fontWeight: "600", color: "var(--text-muted)" }}>Check-Out</th>
                                                        <th style={{ padding: "16px", textAlign: "left", fontSize: "14px", fontWeight: "600", color: "var(--text-muted)" }}>Status</th>
                                                    </tr>
                                                </thead>
                                                <tbody>
                                                    {rawRecords.map(record => (
                                                        <tr key={record.id} style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                                                            <td style={{ padding: "16px", fontSize: "14px", color: "var(--text)" }}>{formatDate(record.checkInTime)}</td>
                                                            <td style={{ padding: "16px", fontSize: "14px", color: "var(--text)" }}>{record.user?.name || "Unknown"}</td>
                                                            <td style={{ padding: "16px", fontSize: "14px", color: "var(--text)" }}>{record.checkInSite?.name || record.site?.name || "Unknown"}</td>
                                                            <td style={{ padding: "16px", fontSize: "14px", color: "var(--text)", color: record.checkOutSite ? "var(--text)" : "var(--text-muted)", fontStyle: record.checkOutSite ? "normal" : "italic" }}>{record.status === "AUTO_CHECKOUT" ? "—" : record.checkOutSite?.name || "—"}</td>
                                                            <td style={{ padding: "16px", fontSize: "14px", color: "var(--text)" }}>{formatTime(record.checkInTime)}</td>
                                                            <td style={{ padding: "16px", fontSize: "14px", color: "var(--text)" }}>{formatTime(record.checkOutTime)}</td>
                                                            <td style={{ padding: "16px" }}>
                                                                <span style={{
                                                                    padding: "4px 8px",
                                                                    borderRadius: "4px",
                                                                    fontSize: "12px",
                                                                    fontWeight: "600",
                                                                    background: record.status === "CHECKED_IN"
                                                                        ? "rgba(59, 130, 246, 0.1)"
                                                                        : record.status === "AUTO_CHECKOUT"
                                                                        ? "rgba(245, 158, 11, 0.1)"
                                                                        : "rgba(16, 185, 129, 0.1)",
                                                                    color: record.status === "CHECKED_IN"
                                                                        ? "#3b82f6"
                                                                        : record.status === "AUTO_CHECKOUT"
                                                                        ? "#f59e0b"
                                                                        : "var(--success)"
                                                                }}>
                                                                    {record.status === "AUTO_CHECKOUT"
                                                                        ? "AUTO CHECKOUT"
                                                                        : record.status.replace("_", " ")}
                                                                </span>
                                                            </td>
                                                        </tr>
                                                    ))}
                                                </tbody>
                                            </table>
                                        )}
                                    </div>
                                )}
                            </>
                        )}
                    </div>
                </div>
            </main>
        </div>
    );
}
