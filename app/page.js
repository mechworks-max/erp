"use client";

import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import Image from "next/image";

const VERIFY_TIMEOUT_MS = 8000;

export default function Home() {
  const router = useRouter();
  const [retryState, setRetryState] = useState(null);

  const checkSession = useCallback(async () => {
    setRetryState(null);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), VERIFY_TIMEOUT_MS);

    try {
      const res = await fetch("/api/verify", {
        cache: "no-store",
        signal: controller.signal,
      });
      clearTimeout(timer);

      if (res.status === 401) {
        router.replace("/login");
        return;
      }

      if (!res.ok) {
        setRetryState("Server is temporarily unavailable. Your session is preserved.");
        return;
      }

      const data = await res.json();
      if (data.authenticated) {
        if (data.role === "SUPER_ADMIN") router.replace("/superadmin/dashboard");
        else if (data.role === "PROJECT_MANAGER") router.replace("/manager/dashboard");
        else if (data.role === "SUPERVISOR") router.replace("/supervisor/dashboard");
        else router.replace("/login");
      } else {
        router.replace("/login");
      }
    } catch {
      clearTimeout(timer);
      setRetryState("Unable to reach the server. Check your connection and retry.");
    }
  }, [router]);

  useEffect(() => {
    checkSession();
  }, [checkSession]);

  return (
    <div style={{ display: "flex", justifyContent: "center", alignItems: "center", height: "100vh", backgroundColor: "#f8fafc", padding: "24px" }}>
      <div style={{ textAlign: "center", maxWidth: "360px" }}>
        <Image
          src="/Logo_1.png"
          alt="Loading..."
          width={240}
          height={72}
          priority
          style={{
            borderRadius: "8px",
            animation: retryState ? "none" : "pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite"
          }}
        />
        {retryState && (
          <div style={{ marginTop: "24px" }}>
            <p style={{ color: "#475569", fontSize: "14px", lineHeight: 1.5, marginBottom: "16px" }}>
              {retryState}
            </p>
            <button
              type="button"
              onClick={checkSession}
              style={{
                padding: "10px 24px",
                backgroundColor: "#2563eb",
                color: "#fff",
                border: "none",
                borderRadius: "8px",
                fontSize: "14px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Retry
            </button>
          </div>
        )}
        <style>{`
          @keyframes pulse {
            0%, 100% { opacity: 1; }
            50% { opacity: 0.5; }
          }
        `}</style>
      </div>
    </div>
  );
}
