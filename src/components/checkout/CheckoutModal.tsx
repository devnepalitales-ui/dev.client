"use client";

import React, { useEffect, useRef } from "react";
import gsap from "gsap";
import { useCheckout } from "@/context/CheckoutContext";
import { Step1OrderType } from "./Step1OrderType";
import { Step2DeliverySlot } from "./Step2DeliverySlot";
import { Step3CustomerAuth } from "./Step3CustomerAuth";
import { Step4AddressDetails } from "./Step4AddressDetails";
import { Step5PaymentReview } from "./Step5PaymentReview";
import { Step6OrderSuccess } from "./Step6OrderSuccess";
import { X, ChevronLeft } from "lucide-react";

export function CheckoutModal() {
  const {
    isCheckoutOpen,
    closeCheckout,
    currentStep,
    prevStep,
    orderType,
    isLoggedIn,
    isAuthStandalone,
  } = useCheckout();

  const backdropRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const stepBodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (stepBodyRef.current) {
      stepBodyRef.current.scrollTop = 0;
    }
  }, [currentStep, isCheckoutOpen]);

  // Entrance animation & scroll lock whenever modal is open
  useEffect(() => {
    if (!isCheckoutOpen) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    if (
      typeof window !== "undefined" &&
      (window as unknown as { lenis?: { stop: () => void } }).lenis
    ) {
      (window as unknown as { lenis?: { stop: () => void } }).lenis?.stop();
    }

    const backdrop = backdropRef.current;
    const panel = panelRef.current;
    if (backdrop && panel) {
      gsap.fromTo(
        backdrop,
        { opacity: 0 },
        { opacity: 1, duration: 0.22, ease: "power2.out" }
      );
      gsap.fromTo(
        panel,
        { scale: 0.96, opacity: 0, y: 14 },
        { scale: 1, opacity: 1, y: 0, duration: 0.28, ease: "back.out(1.1)" }
      );
    }

    return () => {
      document.body.style.overflow = prevOverflow;
      if (
        typeof window !== "undefined" &&
        (window as unknown as { lenis?: { start: () => void } }).lenis
      ) {
        (window as unknown as { lenis?: { start: () => void } }).lenis?.start();
      }
    };
  }, [isCheckoutOpen]);

  // Keyboard Escape
  useEffect(() => {
    if (!isCheckoutOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && currentStep !== "ORDER_SUCCESS") {
        closeCheckout();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isCheckoutOpen, currentStep, closeCheckout]);

  if (!isCheckoutOpen) return null;

  const getStepTitle = (): string => {
    switch (currentStep) {
      case "ORDER_TYPE":
        return "Location";
      case "DELIVERY_SLOT":
        return "Schedule Window";
      case "AUTH_LOGIN":
        return "Verification";
      case "USER_DETAILS":
        return orderType === "delivery" ? "Address Details" : "Pickup Details";
      case "PAYMENT":
        return isLoggedIn ? "Checkout" : "Verification";
      case "ORDER_SUCCESS":
        return "Order Confirmed";
      default:
        return "Nepali Tales";
    }
  };

  const canGoBack =
    currentStep !== "ORDER_TYPE" &&
    currentStep !== "PAYMENT" &&
    currentStep !== "ORDER_SUCCESS" &&
    (!isAuthStandalone || currentStep !== "AUTH_LOGIN");

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Checkout Wizard"
      data-lenis-prevent
      className="fixed inset-0 z-[60] overflow-y-auto flex items-center justify-center p-3 sm:p-5"
    >
      {/* ─── Backdrop Overlay ────────────────────────────────────── */}
      <div
        ref={backdropRef}
        onClick={() => {
          if (currentStep !== "ORDER_SUCCESS") closeCheckout();
        }}
        className="fixed inset-0 bg-black/60 backdrop-blur-xs cursor-pointer"
      />

      {/* ─── Modal Dialog Panel (Compact Branded Card) ────────────── */}
      <div
        ref={panelRef}
        data-lenis-prevent
        onWheel={(e) => e.stopPropagation()}
        className="relative w-full max-w-[480px] sm:max-w-[520px] md:max-w-[540px] bg-white rounded-2xl sm:rounded-[24px] shadow-[0_20px_60px_rgba(0,0,0,0.22)] flex flex-col pointer-events-auto max-h-[92vh] overflow-hidden border border-neutral-100 z-10 my-auto"
      >
        {/* ─── Top Header Bar: Chevron, Centered Title, Close Button ─── */}
        <div className="px-6 sm:px-8 pt-5 pb-2 flex items-center justify-between shrink-0 bg-white">
          {canGoBack ? (
            <button
              type="button"
              onClick={prevStep}
              aria-label="Previous step"
              className="w-9 h-9 -ml-2 flex items-center justify-center text-neutral-800 hover:text-neutral-950 rounded-full hover:bg-neutral-100 transition-colors cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5 stroke-[2.4]" />
            </button>
          ) : (
            <div className="w-9 h-9 -ml-2" />
          )}

          <h3 className="font-secondary font-bold text-base sm:text-lg text-neutral-900 text-center tracking-tight">
            {getStepTitle()}
          </h3>

          <button
            type="button"
            onClick={closeCheckout}
            aria-label="Close"
            className="w-9 h-9 -mr-2 flex items-center justify-center text-neutral-700 hover:text-neutral-950 rounded-full hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            <X className="w-5 h-5 stroke-[2.2]" />
          </button>
        </div>

        {/* ─── Scrollable Step Body ─────────────────────────────── */}
        <div
          ref={stepBodyRef}
          data-lenis-prevent
          onWheel={(e) => e.stopPropagation()}
          className="px-6 sm:px-8 pb-6 pt-2 overflow-y-auto flex-1 font-secondary custom-scrollbar overscroll-contain touch-pan-y"
        >
          {currentStep === "ORDER_TYPE" && <Step1OrderType />}
          {currentStep === "DELIVERY_SLOT" && <Step2DeliverySlot />}
          {currentStep === "AUTH_LOGIN" && <Step3CustomerAuth />}
          {currentStep === "USER_DETAILS" && <Step4AddressDetails />}
          {currentStep === "PAYMENT" && <Step5PaymentReview />}
          {currentStep === "ORDER_SUCCESS" && <Step6OrderSuccess />}
        </div>
      </div>
    </div>
  );
}
