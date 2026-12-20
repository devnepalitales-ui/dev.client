"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import Script from "next/script";
import { toast } from "sonner";
import {
  ArrowLeft,
  CheckCircle2,
  Clock,
  ExternalLink,
  Info,
  Loader2,
  QrCode,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Undo2,
  Webhook,
  XCircle,
} from "lucide-react";
import {
  createPhonePeTestOrder,
  getPhonePeTestStatus,
  refundPhonePeTestOrder,
  type PhonePeTestPaymentMode,
  type PhonePeTestTransaction,
} from "@/lib/api";

declare global {
  interface Window {
    PhonePeCheckout?: {
      transact: (opts: {
        tokenUrl: string;
        callback?: (response: "USER_CANCEL" | "CONCLUDED" | string) => void;
        type?: "IFRAME" | "REDIRECT";
      }) => void;
      closePage?: () => void;
    };
  }
}

type LaunchMode = "IFRAME" | "REDIRECT";

interface StoredTestCredential {
  merchantOrderId: string;
  testToken: string;
  createdAt: string;
}

const STORAGE_HISTORY_KEY = "nt_phonepe_test_history_v1";
const STORAGE_ACTIVE_IDEMPOTENCY_KEY = "nt_phonepe_test_idempotency_v1";
const DEFAULT_SCRIPT_URL = "https://mercury.phonepe.com/web/bundle/checkout.js";

function createIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  return `idemp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function loadStoredHistory(): StoredTestCredential[] {
  if (typeof window === "undefined") return [];
  try {
    const raw = localStorage.getItem(STORAGE_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter(
          (item) =>
            item &&
            typeof item.merchantOrderId === "string" &&
            typeof item.testToken === "string",
        )
      : [];
  } catch {
    return [];
  }
}

function saveStoredCredential(cred: StoredTestCredential): StoredTestCredential[] {
  const existing = loadStoredHistory().filter(
    (item) => item.merchantOrderId !== cred.merchantOrderId,
  );
  const next = [cred, ...existing].slice(0, 10);
  try {
    localStorage.setItem(STORAGE_HISTORY_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors
  }
  return next;
}

function loadOrCreateActiveIdempotencyKey(): string {
  if (typeof window === "undefined") return createIdempotencyKey();
  try {
    const existing = sessionStorage.getItem(STORAGE_ACTIVE_IDEMPOTENCY_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      return existing;
    }
    const created = createIdempotencyKey();
    sessionStorage.setItem(STORAGE_ACTIVE_IDEMPOTENCY_KEY, created);
    return created;
  } catch {
    return createIdempotencyKey();
  }
}

function resetActiveIdempotencyKey(): string {
  const created = createIdempotencyKey();
  if (typeof window !== "undefined") {
    try {
      sessionStorage.setItem(STORAGE_ACTIVE_IDEMPOTENCY_KEY, created);
    } catch {
      // Ignore storage errors
    }
  }
  return created;
}

function formatIstTimestamp(iso?: string): string {
  if (!iso) return "—";
  try {
    return new Intl.DateTimeFormat("en-IN", {
      timeZone: "Asia/Kolkata",
      day: "numeric",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function loadExternalScript(src: string): Promise<boolean> {
  if (typeof window === "undefined") return Promise.resolve(false);
  if (window.PhonePeCheckout?.transact) return Promise.resolve(true);

  return new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[data-phonepe-checkout="true"]`,
    );
    if (existing && existing.src === src) {
      let attempts = 0;
      const timer = setInterval(() => {
        attempts += 1;
        if (window.PhonePeCheckout?.transact) {
          clearInterval(timer);
          resolve(true);
        } else if (attempts >= 20) {
          clearInterval(timer);
          resolve(false);
        }
      }, 150);
      return;
    }

    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    script.dataset.phonepeCheckout = "true";
    script.onload = () => resolve(Boolean(window.PhonePeCheckout?.transact));
    script.onerror = () => resolve(false);
    document.body.appendChild(script);
  });
}

export function PhonePeTestClient() {
  const [paymentMode, setPaymentMode] = useState<PhonePeTestPaymentMode>("standard");
  const [launchMode, setLaunchMode] = useState<LaunchMode>("IFRAME");

  const [history, setHistory] = useState<StoredTestCredential[]>([]);
  const [activeToken, setActiveToken] = useState<string | null>(null);
  const [transaction, setTransaction] = useState<PhonePeTestTransaction | null>(null);

  const [isCreating, setIsCreating] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(false);
  const [isRefunding, setIsRefunding] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string>("");
  const [errorMessage, setErrorMessage] = useState<string>("");

  const idempotencyKeyRef = useRef<string>("");
  const createInFlightRef = useRef(false);
  const refundInFlightRef = useRef(false);
  const refundDialogRef = useRef<HTMLDialogElement>(null);
  const handledRedirectRef = useRef(false);

  const refreshStatus = useCallback(
    async (merchantOrderId: string, token: string, silent = false) => {
      if (!silent) setIsCheckingStatus(true);
      try {
        const res = await getPhonePeTestStatus({ merchantOrderId, testToken: token });
        if (res.success && res.transaction) {
          setTransaction(res.transaction);
          setActiveToken(token);
          if (res.transaction.status === "COMPLETED") {
            setStatusNotice("₹1 payment verified with PhonePe server-to-server.");
          } else if (res.transaction.status === "FAILED") {
            setStatusNotice("Payment attempt failed on PhonePe.");
          }
        } else if (!silent && res.message) {
          setErrorMessage(res.message);
        }
      } finally {
        if (!silent) setIsCheckingStatus(false);
      }
    },
    [],
  );

  // Initialize persisted history, idempotency key, and redirect return handling
  useEffect(() => {
    let active = true;

    async function hydrateSession() {
      idempotencyKeyRef.current = loadOrCreateActiveIdempotencyKey();
      const stored = loadStoredHistory();
      if (!active) return;
      setHistory(stored);

      if (typeof window === "undefined" || handledRedirectRef.current) return;
      const params = new URLSearchParams(window.location.search);
      const returnedOrderId = params.get("merchantOrderId");

      if (returnedOrderId) {
        handledRedirectRef.current = true;
        const match = stored.find((item) => item.merchantOrderId === returnedOrderId);
        window.history.replaceState({}, "", "/phonepe-test");

        if (match) {
          setActiveToken(match.testToken);
          await refreshStatus(match.merchantOrderId, match.testToken);
        } else {
          setErrorMessage(
            `Returned from PhonePe for ${returnedOrderId}, but its verification token was not found in this browser.`,
          );
        }
        return;
      }

      if (stored.length > 0) {
        const latest = stored[0];
        setActiveToken(latest.testToken);
        await refreshStatus(latest.merchantOrderId, latest.testToken, true);
      }
    }

    void hydrateSession();
    return () => {
      active = false;
    };
  }, [refreshStatus]);

  // Adaptive foreground polling while payment or refund is PENDING / INITIATED
  useEffect(() => {
    if (!transaction || !activeToken) return;
    const shouldPoll =
      transaction.status === "PENDING" ||
      transaction.refundStatus === "INITIATED" ||
      transaction.refundStatus === "PENDING";

    if (!shouldPoll) return;

    const timer = setInterval(() => {
      if (document.visibilityState === "visible") {
        refreshStatus(transaction.merchantOrderId, activeToken, true);
      }
    }, 3500);

    return () => clearInterval(timer);
  }, [transaction, activeToken, refreshStatus]);

  const openPhonePeCheckout = useCallback(
    async (
      tx: PhonePeTestTransaction,
      token: string,
      scriptUrl?: string,
    ) => {
      if (!tx.redirectUrl) {
        setErrorMessage("PhonePe did not return a checkout URL.");
        return;
      }

      if (launchMode === "REDIRECT") {
        setStatusNotice("Redirecting to PhonePe Secure PayPage...");
        if (window.PhonePeCheckout?.transact) {
          window.PhonePeCheckout.transact({ tokenUrl: tx.redirectUrl });
        } else {
          window.location.assign(tx.redirectUrl);
        }
        return;
      }

      const loaded = await loadExternalScript(scriptUrl || DEFAULT_SCRIPT_URL);
      if (loaded && window.PhonePeCheckout?.transact) {
        setStatusNotice(
          "PhonePe PayPage opened in IFrame mode. Scan the QR or choose UPI to pay ₹1.",
        );
        window.PhonePeCheckout.transact({
          tokenUrl: tx.redirectUrl,
          type: "IFRAME",
          callback: async (response) => {
            if (response === "CONCLUDED") {
              toast.info("PayPage concluded. Verifying ₹1 payment with PhonePe...");
            } else if (response === "USER_CANCEL") {
              toast.warning("PayPage closed. Checking latest order status...");
            }
            await refreshStatus(tx.merchantOrderId, token);
          },
        });
      } else {
        setStatusNotice(
          "Checkout IFrame script could not load (or was blocked). Redirecting in same tab...",
        );
        window.location.assign(tx.redirectUrl);
      }
    },
    [launchMode, refreshStatus],
  );

  const handleCreateAndPay = async (e: React.FormEvent) => {
    e.preventDefault();
    if (createInFlightRef.current || isCreating) return;

    createInFlightRef.current = true;
    setIsCreating(true);
    setErrorMessage("");
    setStatusNotice("Creating idempotent ₹1 PhonePe order...");

    try {
      const currentKey =
        transaction && transaction.status !== "PENDING"
          ? resetActiveIdempotencyKey()
          : idempotencyKeyRef.current || loadOrCreateActiveIdempotencyKey();
      idempotencyKeyRef.current = currentKey;
      const res = await createPhonePeTestOrder({
        idempotencyKey: currentKey,
        mode: paymentMode,
      });

      if (!res.success || !res.transaction || !res.testToken) {
        if (res.code === "ALREADY_PAID" || res.code === "SESSION_CONCLUDED") {
          idempotencyKeyRef.current = resetActiveIdempotencyKey();
        }
        if (res.transaction) {
          setTransaction(res.transaction);
        }
        const msg = res.message || "Could not create ₹1 PhonePe test payment.";
        setErrorMessage(msg);
        toast.error(msg);
        return;
      }

      const nextHistory = saveStoredCredential({
        merchantOrderId: res.transaction.merchantOrderId,
        testToken: res.testToken,
        createdAt: res.transaction.createdAt,
      });
      setHistory(nextHistory);
      setActiveToken(res.testToken);
      setTransaction(res.transaction);

      if (res.deduplicated) {
        toast.info("Reused existing active ₹1 payment session (double-payment blocked).");
      }

      await openPhonePeCheckout(
        res.transaction,
        res.testToken,
        res.checkoutScriptUrl,
      );
    } finally {
      createInFlightRef.current = false;
      setIsCreating(false);
    }
  };

  const handleStartFreshTest = () => {
    idempotencyKeyRef.current = resetActiveIdempotencyKey();
    setTransaction(null);
    setActiveToken(null);
    setErrorMessage("");
    setStatusNotice("Ready for a new ₹1 PhonePe QR test.");
  };

  const executeInstantRefund = async () => {
    if (!transaction || !activeToken) return;
    if (refundInFlightRef.current || isRefunding) return;

    refundDialogRef.current?.close();
    refundInFlightRef.current = true;
    setIsRefunding(true);
    setErrorMessage("");

    try {
      const res = await refundPhonePeTestOrder({
        merchantOrderId: transaction.merchantOrderId,
        testToken: activeToken,
      });

      if (res.transaction) {
        setTransaction(res.transaction);
      }

      if (res.alreadyRefunded) {
        toast.info(res.message || "Duplicate refund blocked.");
        setStatusNotice(res.message);
      } else if (res.success) {
        toast.success(res.message || "Instant ₹1 refund triggered.");
        setStatusNotice(res.message);
      } else {
        setErrorMessage(res.message || "Refund initiation failed.");
        toast.error(res.message || "Refund initiation failed.");
      }
    } finally {
      refundInFlightRef.current = false;
      setIsRefunding(false);
    }
  };

  const isPaid = transaction?.status === "COMPLETED" && transaction.verified;
  const isRefundCompleted =
    transaction?.refundStatus === "COMPLETED" ||
    transaction?.refundStatus === "CONFIRMED";
  const isRefundPending =
    transaction?.refundStatus === "INITIATED" ||
    transaction?.refundStatus === "PENDING";

  return (
    <>
      <Script src={DEFAULT_SCRIPT_URL} strategy="afterInteractive" />

      <main className="min-h-screen bg-[#F8F8FF] text-[#0b1215] py-10 lg:py-14 font-secondary">
        <div className="figma-container max-w-4xl">
          {/* Top Navigation */}
          <nav aria-label="Breadcrumb" className="mb-6">
            <Link
              href="/"
              className="inline-flex items-center gap-2 text-xs sm:text-sm font-medium text-neutral-600 hover:text-[#D92121] transition-colors group rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0b1215]"
            >
              <ArrowLeft className="w-4 h-4 transition-transform group-hover:-translate-x-0.5" />
              <span>Back to Nepali Tales</span>
            </Link>
          </nav>

          {/* Page Header */}
          <header className="mb-8 pb-6 border-b border-neutral-200">
            <div className="flex flex-wrap items-center gap-2.5 mb-3">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-red-50 text-[#D92121] border border-red-200">
                <QrCode className="w-3.5 h-3.5" aria-hidden="true" />
                <span>PhonePe Standard Checkout v2</span>
              </span>
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold bg-emerald-50 text-[#2B471F] border border-emerald-200">
                <ShieldCheck className="w-3.5 h-3.5" aria-hidden="true" />
                <span>₹1 Live QR &amp; Instant Refund Test</span>
              </span>
            </div>

            <h1 className="text-2xl sm:text-3xl lg:text-4xl font-extrabold tracking-tight text-neutral-950">
              PhonePe ₹1 QR Payment &amp; Refund Tester
            </h1>
            <p className="mt-2.5 text-sm sm:text-base text-neutral-600 max-w-2xl leading-relaxed">
              Verify desktop UPI QR rendering, server-to-server order verification, webhook
              callbacks, and idempotent instant ₹1 refunds on{" "}
              <span className="font-semibold text-neutral-900">nepalitales.com</span>{" "}
              without affecting the live customer checkout.
            </p>
          </header>

          {/* Accessible Live Status Region */}
          <div aria-live="polite" className="space-y-3 mb-6">
            {errorMessage && (
              <div
                role="alert"
                className="flex items-start gap-2.5 p-4 rounded-xl bg-red-50 border border-red-200 text-red-800 text-sm"
              >
                <XCircle className="w-4 h-4 shrink-0 mt-0.5 text-[#D92121]" aria-hidden="true" />
                <span>{errorMessage}</span>
              </div>
            )}

            {statusNotice && !errorMessage && (
              <div
                role="status"
                className="flex items-start gap-2.5 p-3.5 rounded-xl bg-white border border-neutral-200 text-neutral-700 text-xs sm:text-sm shadow-2xs"
              >
                <Info className="w-4 h-4 shrink-0 mt-0.5 text-[#2B471F]" aria-hidden="true" />
                <span>{statusNotice}</span>
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            {/* Left Column: Payment Launcher */}
            <section
              aria-labelledby="launcher-heading"
              className="lg:col-span-5 bg-white rounded-2xl border border-neutral-200 p-5 sm:p-6 shadow-xs space-y-5"
            >
              <div className="flex items-center justify-between gap-2">
                <h2 id="launcher-heading" className="text-lg font-bold text-neutral-950">
                  1. Initiate ₹1 Payment
                </h2>
                <span className="text-sm font-extrabold text-[#D92121] bg-red-50 px-2.5 py-1 rounded-lg border border-red-100">
                  ₹1.00 INR
                </span>
              </div>

              <form onSubmit={handleCreateAndPay} className="space-y-5">
                {/* Payment Mode Config */}
                <fieldset className="space-y-2.5">
                  <legend className="text-xs font-bold uppercase tracking-wider text-neutral-600 mb-1">
                    Checkout Mode
                  </legend>

                  <label
                    htmlFor="mode-standard"
                    className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                      paymentMode === "standard"
                        ? "border-[#D92121] bg-red-50/50"
                        : "border-neutral-200 hover:border-neutral-300"
                    }`}
                  >
                    <input
                      id="mode-standard"
                      type="radio"
                      name="paymentMode"
                      value="standard"
                      checked={paymentMode === "standard"}
                      onChange={() => setPaymentMode("standard")}
                      className="mt-1 accent-[#D92121]"
                    />
                    <span className="text-xs sm:text-sm">
                      <span className="block font-semibold text-neutral-950">
                        Standard Checkout (All Modes + Desktop QR)
                      </span>
                      <span className="block text-neutral-500 text-xs mt-0.5">
                        Full PhonePe PayPage with Desktop QR, UPI, Cards &amp; NetBanking.
                      </span>
                    </span>
                  </label>

                  <label
                    htmlFor="mode-upi-qr"
                    className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                      paymentMode === "upi_qr"
                        ? "border-[#D92121] bg-red-50/50"
                        : "border-neutral-200 hover:border-neutral-300"
                    }`}
                  >
                    <input
                      id="mode-upi-qr"
                      type="radio"
                      name="paymentMode"
                      value="upi_qr"
                      checked={paymentMode === "upi_qr"}
                      onChange={() => setPaymentMode("upi_qr")}
                      className="mt-1 accent-[#D92121]"
                    />
                    <span className="text-xs sm:text-sm">
                      <span className="block font-semibold text-neutral-950">
                        UPI QR Only (V2 paymentModeConfig)
                      </span>
                      <span className="block text-neutral-500 text-xs mt-0.5">
                        Forces only <code className="font-mono">UPI · QR</code> flow via V2 config.
                      </span>
                    </span>
                  </label>
                </fieldset>

                {/* Launch Type */}
                <fieldset className="space-y-2.5">
                  <legend className="text-xs font-bold uppercase tracking-wider text-neutral-600 mb-1">
                    PayPage Presentation
                  </legend>

                  <label
                    htmlFor="launch-iframe"
                    className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                      launchMode === "IFRAME"
                        ? "border-[#0b1215] bg-neutral-50"
                        : "border-neutral-200 hover:border-neutral-300"
                    }`}
                  >
                    <input
                      id="launch-iframe"
                      type="radio"
                      name="launchMode"
                      value="IFRAME"
                      checked={launchMode === "IFRAME"}
                      onChange={() => setLaunchMode("IFRAME")}
                      className="mt-1 accent-[#0b1215]"
                    />
                    <span className="text-xs sm:text-sm">
                      <span className="block font-semibold text-neutral-950">
                        IFrame Overlay (Recommended for QR)
                      </span>
                      <span className="block text-neutral-500 text-xs mt-0.5">
                        Keeps you on this page with PhonePe&apos;s official checkout overlay.
                      </span>
                    </span>
                  </label>

                  <label
                    htmlFor="launch-redirect"
                    className={`flex items-start gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                      launchMode === "REDIRECT"
                        ? "border-[#0b1215] bg-neutral-50"
                        : "border-neutral-200 hover:border-neutral-300"
                    }`}
                  >
                    <input
                      id="launch-redirect"
                      type="radio"
                      name="launchMode"
                      value="REDIRECT"
                      checked={launchMode === "REDIRECT"}
                      onChange={() => setLaunchMode("REDIRECT")}
                      className="mt-1 accent-[#0b1215]"
                    />
                    <span className="text-xs sm:text-sm">
                      <span className="block font-semibold text-neutral-950">
                        Same-Tab Redirect
                      </span>
                      <span className="block text-neutral-500 text-xs mt-0.5">
                        Navigates to PhonePe and redirects back here after payment.
                      </span>
                    </span>
                  </label>
                </fieldset>

                {/* Primary Pay CTA */}
                <div className="space-y-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={isCreating}
                    className="w-full min-h-12 bg-[#D92121] hover:bg-[#b81b1b] disabled:opacity-50 disabled:cursor-not-allowed enabled:cursor-pointer text-white font-bold py-3 px-5 rounded-full text-sm sm:text-base transition-all shadow-xs flex items-center justify-center gap-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0b1215]"
                  >
                    {isCreating ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                        <span>Opening PhonePe Checkout...</span>
                      </>
                    ) : transaction?.status === "PENDING" ? (
                      <>
                        <QrCode className="w-4 h-4" aria-hidden="true" />
                        <span>Resume Pending ₹1 Checkout</span>
                      </>
                    ) : (
                      <>
                        <QrCode className="w-4 h-4" aria-hidden="true" />
                        <span>Pay ₹1 via PhonePe</span>
                      </>
                    )}
                  </button>

                  {transaction && (
                    <button
                      type="button"
                      onClick={handleStartFreshTest}
                      className="w-full min-h-11 bg-white hover:bg-neutral-50 text-neutral-800 border border-neutral-300 font-semibold py-2.5 px-4 rounded-full text-xs sm:text-sm transition-colors flex items-center justify-center gap-1.5 cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0b1215]"
                    >
                      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
                      <span>Start Fresh ₹1 Test Session</span>
                    </button>
                  )}
                </div>

                {/* Security Guarantees */}
                <div className="rounded-xl bg-neutral-50 border border-neutral-200/80 p-3.5 space-y-1.5 text-xs text-neutral-600">
                  <p className="font-bold text-neutral-900 flex items-center gap-1.5">
                    <ShieldCheck className="w-4 h-4 text-[#2B471F]" aria-hidden="true" />
                    <span>Built-in Security Guards</span>
                  </p>
                  <ul className="space-y-1 list-disc pl-4">
                    <li>Amount hardcoded server-side to 100 paise (₹1)</li>
                    <li>Idempotency key + Redis lock prevents duplicate orders</li>
                    <li>Server-to-server status &amp; amount verification</li>
                    <li>Atomic DB + gateway lock blocks double refunds</li>
                  </ul>
                </div>
              </form>
            </section>

            {/* Right Column: Live Status, Webhook Trail & Instant Refund */}
            <section
              aria-labelledby="status-heading"
              className="lg:col-span-7 space-y-5"
            >
              <div className="bg-white rounded-2xl border border-neutral-200 p-5 sm:p-6 shadow-xs space-y-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <h2 id="status-heading" className="text-lg font-bold text-neutral-950">
                    2. Live Verification &amp; Instant Refund
                  </h2>
                  {transaction && activeToken && (
                    <button
                      type="button"
                      disabled={isCheckingStatus}
                      onClick={() =>
                        refreshStatus(transaction.merchantOrderId, activeToken)
                      }
                      className="min-h-10 inline-flex items-center gap-1.5 px-3.5 py-2 rounded-full border border-neutral-300 bg-white hover:bg-neutral-50 text-xs font-semibold text-neutral-800 transition-colors cursor-pointer disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0b1215]"
                    >
                      <RefreshCw
                        className={`w-3.5 h-3.5 ${isCheckingStatus ? "animate-spin" : ""}`}
                        aria-hidden="true"
                      />
                      <span>Refresh Status</span>
                    </button>
                  )}
                </div>

                {!transaction ? (
                  <div className="rounded-xl border border-dashed border-neutral-300 bg-neutral-50/70 p-8 text-center space-y-2">
                    <Sparkles
                      className="w-7 h-7 text-neutral-400 mx-auto"
                      aria-hidden="true"
                    />
                    <p className="text-sm font-semibold text-neutral-800">
                      No active ₹1 test transaction selected
                    </p>
                    <p className="text-xs text-neutral-500 max-w-md mx-auto">
                      Click <strong>Pay ₹1 via PhonePe</strong> on the left to open the
                      PhonePe PayPage, scan the QR code, verify webhook delivery, and test
                      instant refund.
                    </p>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {/* Status Header Strip */}
                    <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-neutral-50 border border-neutral-200">
                      <div className="space-y-1">
                        <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-500 block">
                          Merchant Order ID
                        </span>
                        <span className="font-mono text-xs sm:text-sm font-bold text-neutral-950 break-all">
                          {transaction.merchantOrderId}
                        </span>
                      </div>

                      <span
                        className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold border ${
                          isPaid
                            ? "bg-emerald-50 text-[#2B471F] border-emerald-200"
                            : transaction.status === "FAILED" ||
                                transaction.status === "CREATION_FAILED"
                              ? "bg-red-50 text-[#D92121] border-red-200"
                              : "bg-amber-50 text-amber-800 border-amber-200"
                        }`}
                      >
                        {isPaid ? (
                          <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : transaction.status === "FAILED" ||
                          transaction.status === "CREATION_FAILED" ? (
                          <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        ) : (
                          <Clock className="w-3.5 h-3.5" aria-hidden="true" />
                        )}
                        <span>{transaction.status}</span>
                      </span>
                    </div>

                    {/* Reopen button while PENDING */}
                    {transaction.status === "PENDING" &&
                      transaction.redirectUrl &&
                      activeToken && (
                        <div className="flex flex-wrap items-center gap-2.5">
                          <button
                            type="button"
                            onClick={() =>
                              openPhonePeCheckout(transaction, activeToken)
                            }
                            className="min-h-11 inline-flex items-center gap-2 px-4 py-2.5 rounded-full bg-[#0b1215] hover:bg-neutral-800 text-white text-xs font-bold cursor-pointer transition-colors"
                          >
                            <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>Reopen PhonePe PayPage / QR</span>
                          </button>
                          <span className="text-xs text-neutral-500">
                            Auto-checking PhonePe every 3.5s while open.
                          </span>
                        </div>
                      )}

                    {/* Payment Metadata Grid */}
                    <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                      <div className="p-3 rounded-xl border border-neutral-200 bg-white">
                        <dt className="text-neutral-500 font-medium">PhonePe Order ID</dt>
                        <dd className="font-mono font-semibold text-neutral-900 mt-0.5 break-all">
                          {transaction.phonepeOrderId || "—"}
                        </dd>
                      </div>

                      <div className="p-3 rounded-xl border border-neutral-200 bg-white">
                        <dt className="text-neutral-500 font-medium">
                          Amount &amp; Verification
                        </dt>
                        <dd className="font-semibold text-neutral-900 mt-0.5">
                          ₹{(transaction.paidAmountPaise ?? transaction.amountPaise) / 100}{" "}
                          ({transaction.verified ? "Verified 100 paise" : "Awaiting verification"})
                        </dd>
                      </div>

                      <div className="p-3 rounded-xl border border-neutral-200 bg-white">
                        <dt className="text-neutral-500 font-medium">
                          Payment Mode / Transaction ID
                        </dt>
                        <dd className="font-mono font-semibold text-neutral-900 mt-0.5 break-all">
                          {transaction.paymentMode || "—"}
                          {transaction.phonepeTransactionId
                            ? ` · ${transaction.phonepeTransactionId}`
                            : ""}
                        </dd>
                      </div>

                      <div className="p-3 rounded-xl border border-neutral-200 bg-white">
                        <dt className="text-neutral-500 font-medium">UTR / VPA</dt>
                        <dd className="font-mono font-semibold text-neutral-900 mt-0.5 break-all">
                          {transaction.utr || "—"}
                          {transaction.vpa ? ` (${transaction.vpa})` : ""}
                        </dd>
                      </div>

                      <div className="p-3 rounded-xl border border-neutral-200 bg-white">
                        <dt className="text-neutral-500 font-medium">Created At (IST)</dt>
                        <dd className="font-semibold text-neutral-900 mt-0.5">
                          {formatIstTimestamp(transaction.createdAt)}
                        </dd>
                      </div>

                      <div className="p-3 rounded-xl border border-neutral-200 bg-white">
                        <dt className="text-neutral-500 font-medium">Paid At (IST)</dt>
                        <dd className="font-semibold text-neutral-900 mt-0.5">
                          {formatIstTimestamp(transaction.paidAt)}
                        </dd>
                      </div>
                    </dl>

                    {transaction.errorCode && (
                      <div className="p-3 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
                        <strong>Gateway Error:</strong> {transaction.errorCode}
                        {transaction.detailedErrorCode
                          ? ` (${transaction.detailedErrorCode})`
                          : ""}
                        {transaction.errorDescription
                          ? ` — ${transaction.errorDescription}`
                          : ""}
                      </div>
                    )}

                    {/* Instant Refund Card */}
                    {isPaid && (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-4 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h3 className="text-sm font-bold text-neutral-950">
                              Instant ₹1 Refund (Double-Refund Protected)
                            </h3>
                            <p className="text-xs text-neutral-600 mt-0.5">
                              Uses deterministic{" "}
                              <code className="font-mono">
                                RFND_{transaction.merchantOrderId}
                              </code>{" "}
                              + atomic MongoDB &amp; Redis locks.
                            </p>
                          </div>

                          <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-white border border-neutral-200 text-neutral-800">
                            Refund: {transaction.refundStatus}
                          </span>
                        </div>

                        {transaction.merchantRefundId && (
                          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                            <div className="p-2.5 rounded-lg bg-white border border-neutral-200">
                              <span className="text-neutral-500 block">Merchant Refund ID</span>
                              <span className="font-mono font-semibold text-neutral-900 break-all">
                                {transaction.merchantRefundId}
                              </span>
                            </div>
                            <div className="p-2.5 rounded-lg bg-white border border-neutral-200">
                              <span className="text-neutral-500 block">PhonePe Refund ID</span>
                              <span className="font-mono font-semibold text-neutral-900 break-all">
                                {transaction.phonepeRefundId || "Pending gateway ID"}
                              </span>
                            </div>
                          </div>
                        )}

                        {transaction.refundError && (
                          <p className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                            {transaction.refundError}
                          </p>
                        )}

                        <div className="flex flex-wrap items-center gap-2.5">
                          {!isRefundCompleted ? (
                            <button
                              type="button"
                              disabled={isRefunding || isRefundPending}
                              onClick={() => refundDialogRef.current?.showModal()}
                              className="min-h-11 inline-flex items-center gap-2 px-5 py-2.5 rounded-full bg-[#2B471F] hover:bg-[#223918] disabled:opacity-50 disabled:cursor-not-allowed enabled:cursor-pointer text-white text-xs sm:text-sm font-bold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0b1215]"
                            >
                              {isRefunding || isRefundPending ? (
                                <>
                                  <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
                                  <span>
                                    {isRefundPending
                                      ? "Refund Pending Settlement..."
                                      : "Processing Instant Refund..."}
                                  </span>
                                </>
                              ) : (
                                <>
                                  <Undo2 className="w-4 h-4" aria-hidden="true" />
                                  <span>
                                    {transaction.refundStatus === "FAILED"
                                      ? "Retry ₹1 Refund"
                                      : "Instant Refund ₹1"}
                                  </span>
                                </>
                              )}
                            </button>
                          ) : (
                            <button
                              type="button"
                              disabled={isRefunding}
                              onClick={executeInstantRefund}
                              className="min-h-11 inline-flex items-center gap-2 px-4 py-2 rounded-full border border-neutral-300 bg-white hover:bg-neutral-50 text-neutral-800 text-xs font-semibold cursor-pointer transition-colors"
                            >
                              <ShieldCheck className="w-4 h-4 text-[#2B471F]" aria-hidden="true" />
                              <span>Verify Double-Refund Guard</span>
                            </button>
                          )}

                          {transaction.refundedAt && (
                            <span className="text-xs text-[#2B471F] font-semibold">
                              Settled at {formatIstTimestamp(transaction.refundedAt)}
                            </span>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Webhook Delivery Audit Log */}
                    <div className="rounded-xl border border-neutral-200 bg-neutral-50/70 p-4 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-bold uppercase tracking-wider text-neutral-700 flex items-center gap-1.5">
                          <Webhook className="w-3.5 h-3.5 text-[#D92121]" aria-hidden="true" />
                          <span>Webhook Callbacks Received</span>
                        </h3>
                        <span className="text-[11px] font-semibold text-neutral-500">
                          {transaction.webhookEvents?.length || 0} event(s)
                        </span>
                      </div>

                      {transaction.webhookEvents && transaction.webhookEvents.length > 0 ? (
                        <ul className="space-y-1.5 text-xs">
                          {transaction.webhookEvents.map((ev, idx) => (
                            <li
                              key={`${ev.event}-${ev.receivedAt}-${idx}`}
                              className="flex flex-wrap items-center justify-between gap-2 bg-white px-3 py-2 rounded-lg border border-neutral-200"
                            >
                              <span className="font-mono font-semibold text-neutral-900">
                                {ev.event}
                                {ev.state ? ` (${ev.state})` : ""}
                              </span>
                              <span className="text-neutral-500">
                                {formatIstTimestamp(ev.receivedAt)}
                              </span>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-neutral-500">
                          No webhook events recorded for this order yet. Once configured in
                          the PhonePe Dashboard, callbacks appear here automatically.
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>

              {/* Recent Test Sessions List */}
              {history.length > 0 && (
                <div className="bg-white rounded-2xl border border-neutral-200 p-5 shadow-xs space-y-3">
                  <h3 className="text-sm font-bold text-neutral-950">
                    Recent ₹1 Test Sessions (This Browser)
                  </h3>
                  <ul className="space-y-2">
                    {history.map((item) => {
                      const isSelected =
                        transaction?.merchantOrderId === item.merchantOrderId;
                      return (
                        <li key={item.merchantOrderId}>
                          <button
                            type="button"
                            onClick={() =>
                              refreshStatus(item.merchantOrderId, item.testToken)
                            }
                            className={`w-full min-h-11 text-left px-3.5 py-2.5 rounded-xl border text-xs flex flex-wrap items-center justify-between gap-2 transition-colors cursor-pointer ${
                              isSelected
                                ? "border-[#D92121] bg-red-50/50 text-neutral-950"
                                : "border-neutral-200 hover:border-neutral-300 text-neutral-700"
                            }`}
                          >
                            <span className="font-mono font-semibold">
                              {item.merchantOrderId}
                            </span>
                            <span className="text-neutral-500">
                              {formatIstTimestamp(item.createdAt)}
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}
            </section>
          </div>
        </div>

        {/* Native accessible confirmation dialog before instant refund */}
        <dialog
          ref={refundDialogRef}
          aria-labelledby="refund-dialog-title"
          onClick={(e) => {
            if (e.target === refundDialogRef.current) {
              refundDialogRef.current.close();
            }
          }}
          className="m-auto rounded-2xl border border-neutral-200 bg-white p-6 max-w-md w-[calc(100%-2rem)] shadow-xl backdrop:bg-black/50"
        >
          <div className="space-y-4">
            <h2 id="refund-dialog-title" className="text-lg font-bold text-neutral-950">
              Confirm Instant ₹1 Refund
            </h2>
            <p className="text-sm text-neutral-600 leading-relaxed">
              This will trigger an instant ₹1 refund on PhonePe for{" "}
              <span className="font-mono font-semibold text-neutral-900">
                {transaction?.merchantOrderId}
              </span>
              . Only one refund can ever be issued per transaction.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => refundDialogRef.current?.close()}
                className="min-h-11 px-4 py-2 rounded-full border border-neutral-300 text-xs sm:text-sm font-semibold text-neutral-700 hover:bg-neutral-50 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={executeInstantRefund}
                className="min-h-11 px-5 py-2 rounded-full bg-[#2B471F] hover:bg-[#223918] text-white text-xs sm:text-sm font-bold cursor-pointer"
              >
                Confirm ₹1 Refund
              </button>
            </div>
          </div>
        </dialog>
      </main>
    </>
  );
}
