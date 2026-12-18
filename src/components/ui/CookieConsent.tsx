"use client";

import React, { useState, useEffect } from "react";
import Link from "next/link";
import {
  FileText,
  Megaphone,
  Truck,
  Clock,
  Timer,
  MessageCircle,
  Cookie,
} from "lucide-react";

const COOKIE_STORAGE_KEY = "nepali_tales_cookie_consent";
const VISIT_NOTICE_SESSION_KEY = "nt_delivery_notice_dismissed";

const NOTICE_ITEMS = [
  {
    icon: Megaphone,
    text: "Please note we deliver via Porter, delivery fee applies upon delivery",
  },
  {
    icon: Truck,
    text: "We do not take responsibility or guarantee of delivery once the order has been handed over to the third party service. Though we will co-ordinate with the driver if needed.",
  },
  {
    icon: Timer,
    text: "As deliveries are handled by a third-party service, your order may arrive up to 30 minutes early or late.",
  },
  {
    icon: Clock,
    text: "If the driver can't reach you, they'll wait for 15 minutes, then the order gets returned",
  },
  {
    icon: MessageCircle,
    text: "You'll get an email or WhatsApp with a tracking link, make sure your email and number are right!",
  },
];

export function CookieConsent() {
  const [isVisible, setIsVisible] = useState(false);
  const [showCookieSection, setShowCookieSection] = useState(true);
  const [allowOptionalCookies, setAllowOptionalCookies] = useState(true);

  useEffect(() => {
    try {
      const cookieChoice = localStorage.getItem(COOKIE_STORAGE_KEY);
      const hasAcceptedCookies = cookieChoice === "accepted";
      setShowCookieSection(!hasAcceptedCookies);

      // Delivery notice pops up once per visit (sessionStorage)
      const dismissedThisVisit = sessionStorage.getItem(VISIT_NOTICE_SESSION_KEY);
      if (!dismissedThisVisit) {
        setIsVisible(true);
      }
    } catch {
      setShowCookieSection(true);
      setIsVisible(true);
    }
  }, []);

  useEffect(() => {
    if (!isVisible) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [isVisible]);

  const handleContinue = () => {
    try {
      sessionStorage.setItem(VISIT_NOTICE_SESSION_KEY, "true");
      if (showCookieSection) {
        localStorage.setItem(
          COOKIE_STORAGE_KEY,
          allowOptionalCookies ? "accepted" : "declined"
        );
      }
    } catch {
      // Ignore storage write error
    }
    setIsVisible(false);
  };

  if (!isVisible) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="please-note-title"
      className="fixed inset-0 z-50 flex items-center justify-center p-4 sm:p-6 bg-black/60 backdrop-blur-sm"
    >
      <div className="relative w-full max-w-md bg-white rounded-2xl sm:rounded-3xl shadow-2xl border border-neutral-200 overflow-hidden max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="px-6 pt-6 pb-4 border-b border-neutral-100 flex items-center justify-center gap-2 shrink-0">
          <FileText className="w-5 h-5 text-neutral-800 stroke-[2]" />
          <h2
            id="please-note-title"
            className="font-secondary text-lg sm:text-xl font-bold text-neutral-900 tracking-tight"
          >
            Please Note
          </h2>
        </div>

        {/* Scrollable Body */}
        <div className="px-6 py-4 overflow-y-auto space-y-4 font-secondary">
          {/* Delivery & Order Notices (shown on every new visit) */}
          <ul className="divide-y divide-neutral-100">
            {NOTICE_ITEMS.map((item, idx) => {
              const Icon = item.icon;
              return (
                <li
                  key={idx}
                  className="py-3 first:pt-1 last:pb-1 flex items-start gap-3 text-left"
                >
                  <span className="mt-2 w-1.5 h-1.5 rounded-full bg-emerald-600 shrink-0" />
                  <Icon className="w-4 h-4 text-[#D92121] shrink-0 mt-0.5 stroke-[2]" />
                  <p className="text-xs sm:text-[13px] leading-relaxed text-neutral-700 font-medium">
                    {item.text}
                  </p>
                </li>
              );
            })}
          </ul>

          {/* Cookie Settings (shown until user accepts) */}
          {showCookieSection && (
            <div className="rounded-xl border border-neutral-200/80 bg-neutral-50 p-3.5 space-y-2.5 text-left">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Cookie className="w-4 h-4 text-neutral-700 shrink-0" />
                  <span className="text-xs font-bold text-neutral-900">
                    Cookie Settings
                  </span>
                </div>

                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <span className="text-[11px] font-medium text-neutral-600">
                    {allowOptionalCookies ? "All Cookies" : "Essential Only"}
                  </span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={allowOptionalCookies}
                    aria-label="Allow optional analytics and preference cookies"
                    onClick={() => setAllowOptionalCookies((prev) => !prev)}
                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                      allowOptionalCookies ? "bg-emerald-600" : "bg-neutral-300"
                    }`}
                  >
                    <span
                      className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                        allowOptionalCookies ? "translate-x-4.5" : "translate-x-1"
                      }`}
                    />
                  </button>
                </label>
              </div>

              <p className="text-[11px] leading-relaxed text-neutral-600">
                We use essential cookies for your cart and ordering flow, plus
                optional cookies to improve performance. Read our{" "}
                <Link
                  href="/privacy-policy"
                  prefetch={false}
                  className="font-semibold text-[#D92121] underline hover:text-[#b81b1b]"
                >
                  Privacy Policy
                </Link>{" "}
                and{" "}
                <Link
                  href="/terms-and-conditions"
                  prefetch={false}
                  className="font-semibold text-[#D92121] underline hover:text-[#b81b1b]"
                >
                  Terms &amp; Conditions
                </Link>
                .
              </p>
            </div>
          )}
        </div>

        {/* Footer Action */}
        <div className="px-6 pb-6 pt-3 border-t border-neutral-100 shrink-0 bg-white">
          <button
            type="button"
            onClick={handleContinue}
            className="w-full bg-emerald-600 hover:bg-emerald-700 text-white font-secondary font-bold py-3 px-6 rounded-xl text-sm sm:text-base tracking-wide transition-all shadow-sm active:scale-[0.98] cursor-pointer"
          >
            Continue
          </button>
        </div>
      </div>
    </div>
  );
}
