"use client";

import React, { useState, useEffect, useRef, useId } from "react";
import gsap from "gsap";
import { useCheckout } from "@/context/CheckoutContext";
import { useCart } from "@/context/CartContext";
import { Step3CustomerAuth } from "./Step3CustomerAuth";
import {
  createClientOrder,
  verifyClientPayment,
  loadRazorpayScript,
  loadPhonePeScript,
  detectClientDeviceType,
  formatMessageTime12,
  normalizeIndianPhone,
  updateClientProfile,
  getDispatchSlots,
  subscribeToLiveWindow,
  subscribeToLiveCatalogUpdates,
  FALLBACK_DISPATCH_SLOTS,
  type CreateOrderPayload,
  type ClientAddress,
  type AvailableSlotItem,
} from "@/lib/api";
import {
  Loader2,
  ShieldCheck,
  MapPin,
  Pencil,
  Check,
  Store,
  Truck,
  UtensilsCrossed,
} from "lucide-react";

function generateOrderIdempotencyKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID().replace(/-/g, "");
  }
  const bytes = new Uint8Array(12);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
    return `ord_${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  return `ord_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

const compactInputClass =
  "w-full px-3 py-2 bg-white border border-neutral-200 rounded-lg text-xs text-neutral-900 placeholder-neutral-400 focus:outline-none focus:border-neutral-900 focus:ring-1 focus:ring-neutral-900 transition-all";

export function Step5PaymentReview() {
  const {
    orderType,
    setOrderType,
    cutleryRequired,
    setCutleryRequired,
    orderSettings,
    refreshOrderSettings,
    selectedDate,
    setSelectedDate,
    selectedSlot,
    setSelectedSlot,
    contactInfo,
    setContactInfo,
    address,
    setAddress,
    saveAddressToServer,
    user,
    setUser,
    isLoggedIn,
    isLoadingAddresses,
    setConfirmedOrder,
    nextStep,
  } = useCheckout();

  const {
    items,
    addons,
    itemsSubtotal,
    addonsSubtotal,
    clearCart,
  } = useCart();

  const [slotsList, setSlotsList] = useState<AvailableSlotItem[]>(FALLBACK_DISPATCH_SLOTS);
  const [displayDateStr, setDisplayDateStr] = useState<string>("Tomorrow");
  const [isLoadingSlots, setIsLoadingSlots] = useState(false);

  // Load dispatch slots when checkout opens
  useEffect(() => {
    let isMounted = true;

    async function loadSlots() {
      setIsLoadingSlots(true);
      try {
        const res = await getDispatchSlots();
        if (!isMounted) return;
        if (res?.success && res.slots && res.slots.length > 0) {
          setSlotsList(res.slots);
          if (res.targetDate) setSelectedDate(res.targetDate);
          if (res.displayDate) setDisplayDateStr(res.displayDate);
          if (!selectedSlot) {
            const bestSlot = [...res.slots]
              .filter((s) => !s.isFull && s.isActive)
              .sort((a, b) => (b.availableCapacity ?? 0) - (a.availableCapacity ?? 0))[0];
            if (bestSlot) setSelectedSlot(bestSlot);
          }
        } else if (res && res.isOpen === false) {
          setSlotsList([]);
          if (res.targetDate) setSelectedDate(res.targetDate);
          if (res.displayDate) setDisplayDateStr(res.displayDate);
        } else {
          setSlotsList(FALLBACK_DISPATCH_SLOTS);
          if (!selectedSlot && FALLBACK_DISPATCH_SLOTS.length > 0) {
            setSelectedSlot(FALLBACK_DISPATCH_SLOTS[0]);
          }
        }
      } catch {
        if (!isMounted) return;
        setSlotsList(FALLBACK_DISPATCH_SLOTS);
        if (!selectedSlot && FALLBACK_DISPATCH_SLOTS.length > 0) {
          setSelectedSlot(FALLBACK_DISPATCH_SLOTS[0]);
        }
      } finally {
        if (isMounted) setIsLoadingSlots(false);
      }
    }

    loadSlots();

    const unsubWindow = subscribeToLiveWindow((event) => {
      if (event.autoExtendedSlots && event.autoExtendedSlots.length > 0) {
        setSlotsList((prev) => {
          const existingIds = new Set(prev.map((s) => s.id));
          const newSlots = (event.autoExtendedSlots || []).filter((s) => !existingIds.has(s.id));
          return newSlots.length > 0 ? [...prev, ...newSlots] : prev;
        });
      }
    });

    const unsubCatalog = subscribeToLiveCatalogUpdates(() => {
      getDispatchSlots()
        .then((res) => {
          if (res?.success && res.slots && res.slots.length > 0) {
            setSlotsList(res.slots);
          }
        })
        .catch(() => {});
    });

    return () => {
      isMounted = false;
      unsubWindow();
      unsubCatalog();
    };
  }, [selectedSlot, setSelectedDate, setSelectedSlot]);

  const [isProcessing, setIsProcessing] = useState(false);
  const [processingStatus, setProcessingStatus] = useState("Connecting to payment gateway...");
  const [paymentError, setPaymentError] = useState("");
  const [isMobileDevice, setIsMobileDevice] = useState(false);

  const [isEditingAddress, setIsEditingAddress] = useState(false);
  const [isSavingAddress, setIsSavingAddress] = useState(false);
  const [addressError, setAddressError] = useState("");
  const userClickedEditRef = useRef(false);
  const checkoutHubRef = useRef<HTMLDivElement>(null);
  const payInFlightRef = useRef(false);
  const idempotencyRef = useRef<{ key: string; fingerprint: string } | null>(null);
  const cutleryRadioName = useId();

  useEffect(() => {
    refreshOrderSettings().catch(() => {});
    const timer = setTimeout(() => {
      setIsMobileDevice(detectClientDeviceType() === "mobile");
    }, 0);
    return () => clearTimeout(timer);
  }, [refreshOrderSettings]);

  // Smooth fade + slide transition when entering the Checkout Hub (e.g. right after OTP verification)
  useEffect(() => {
    if (!isLoggedIn || !checkoutHubRef.current) return;
    gsap.fromTo(
      checkoutHubRef.current,
      { opacity: 0, y: 12 },
      { opacity: 1, y: 0, duration: 0.3, ease: "power2.out" }
    );
  }, [isLoggedIn]);

  // Check if current address + contact info are complete
  const cleanPhone = normalizeIndianPhone(contactInfo.phone || user?.phone);
  const hasValidContact =
    Boolean((contactInfo.name || user?.username || "").trim()) &&
    cleanPhone.length === 10;

  const hasValidDeliveryAddress =
    Boolean((address.flatNumber || address.apartment || "").trim()) &&
    Boolean((address.addressLine1 || address.building || "").trim()) &&
    Boolean((address.addressLine2 || address.street || "").trim()) &&
    (address.pincode || "").replace(/\D/g, "").length === 6;

  const isReadyToPay =
    isLoggedIn &&
    hasValidContact &&
    (orderType === "pickup" || (hasValidDeliveryAddress && !isEditingAddress));

  // Auto-open address editor only if logged in with incomplete address (and not still loading from DB)
  useEffect(() => {
    if (!isLoggedIn || isLoadingAddresses) return;
    if (orderType === "delivery") {
      if (hasValidDeliveryAddress && hasValidContact) {
        if (!userClickedEditRef.current) {
          setIsEditingAddress(false);
        }
      } else {
        setIsEditingAddress(true);
      }
    }
  }, [isLoggedIn, isLoadingAddresses, orderType, hasValidDeliveryAddress, hasValidContact]);

  // Delivery charges are paid directly by the user upon delivery via Porter
  const totalPayable = itemsSubtotal + addonsSubtotal;

  const slotDisplay = selectedSlot?.label || "12:30 PM - 02:00 PM";
  const dateDisplay = selectedDate || "Tomorrow";

  const formattedAddress = [
    address.flatNumber ? `Flat ${address.flatNumber}` : address.apartment,
    address.wing ? `Wing ${address.wing}` : null,
    address.addressLine1 || address.building,
    address.addressLine2 || address.street,
    address.landmark,
    address.city || "Thane",
    address.pincode,
  ]
    .filter(Boolean)
    .join(", ");

  const handleSaveAddress = async (e: React.FormEvent) => {
    e.preventDefault();
    setAddressError("");

    const nameVal = (contactInfo.name || user?.username || "").trim();
    const phoneVal = normalizeIndianPhone(contactInfo.phone || user?.phone);

    if (!nameVal) {
      setAddressError("Please enter receiver's name.");
      return;
    }
    if (phoneVal.length !== 10) {
      setAddressError("Please enter a valid 10-digit mobile number.");
      return;
    }

    if (orderType === "delivery") {
      const flat = (address.flatNumber || address.apartment || "").trim();
      const line1 = (address.addressLine1 || address.building || "").trim();
      const line2 = (address.addressLine2 || address.street || "").trim();
      const pin = (address.pincode || "").replace(/\D/g, "");

      if (!flat || !line1 || !line2 || pin.length !== 6) {
        setAddressError(
          "Please fill Flat/House No, Building, Street/Area, and a 6-digit Pincode."
        );
        return;
      }

      setIsSavingAddress(true);
      const fullAddressToSave: ClientAddress = {
        label: address.label || "Home",
        flatNumber: flat,
        wing: (address.wing || "").trim(),
        addressLine1: line1,
        addressLine2: line2,
        street: line2,
        building: line1,
        apartment: flat,
        landmark: (address.landmark || "").trim(),
        city: (address.city || "Mumbai").trim(),
        pincode: pin,
      };

      setAddress(fullAddressToSave);
      setContactInfo((prev) => ({ ...prev, name: nameVal, phone: phoneVal }));

      try {
        await Promise.allSettled([
          updateClientProfile({ phone: phoneVal, username: nameVal }),
          saveAddressToServer(fullAddressToSave),
        ]);
        if (user) {
          setUser({ ...user, phone: phoneVal, username: nameVal });
        }
      } finally {
        setIsSavingAddress(false);
        userClickedEditRef.current = false;
        setIsEditingAddress(false);
      }
    } else {
      setContactInfo((prev) => ({ ...prev, name: nameVal, phone: phoneVal }));
      userClickedEditRef.current = false;
      setIsEditingAddress(false);
    }
  };

  const activeGateway = orderSettings.paymentGateway || "phonepe";

  const handleCheckoutPayment = async () => {
    if (!isReadyToPay) {
      setPaymentError("Please complete your delivery address details above before paying.");
      return;
    }
    if (payInFlightRef.current || isProcessing) return;

    payInFlightRef.current = true;
    setIsProcessing(true);
    setPaymentError("");

    const deviceType = detectClientDeviceType();
    const fingerprint = JSON.stringify({
      orderType,
      cutleryRequired,
      slotId: selectedSlot?.id || "slot_default",
      selectedDate: selectedDate || "",
      totalPayable,
      activeGateway,
      items: items.map((i) => [i.product.id, i.quantity]),
      addons: addons.map((a) => [a.addon.id, a.quantity]),
    });

    if (!idempotencyRef.current || idempotencyRef.current.fingerprint !== fingerprint) {
      idempotencyRef.current = {
        key: generateOrderIdempotencyKey(),
        fingerprint,
      };
    }

    setProcessingStatus(
      activeGateway === "phonepe"
        ? "Initializing PhonePe Secure Checkout..."
        : "Initializing Razorpay Secure Checkout..."
    );

    try {
      const orderPayload: CreateOrderPayload = {
        orderType,
        dispatchSlotId: selectedSlot?.id || "slot_default",
        dispatchDate: selectedDate || undefined,
        customerName: contactInfo.name || user?.username || "Customer",
        contactPhone: cleanPhone || "9820098200",
        contactEmail: contactInfo.email || user?.email || undefined,
        notes: contactInfo.notes || undefined,
        cutleryRequired,
        deviceType,
        idempotencyKey: idempotencyRef.current.key,
        items: items.map((i) => ({
          productId: i.product.id,
          quantity: i.quantity,
        })),
        addons: addons.map((a) => ({
          addonId: a.addon.id,
          quantity: a.quantity,
        })),
        address:
          orderType === "delivery" && address
            ? (Object.fromEntries(
                Object.entries({
                  ...address,
                  street: address.street || address.addressLine2 || address.addressLine1 || "",
                  pincode: address.pincode ? address.pincode.replace(/\D/g, "") : undefined,
                }).filter(([, v]) => v !== null && v !== undefined && v !== "")
              ) as unknown as ClientAddress)
            : undefined,
      };

      const serverResult = await createClientOrder(orderPayload);

      if (!serverResult.success || !serverResult.order) {
        if (serverResult.code === "ALREADY_PAID") {
          idempotencyRef.current = null;
        }
        const errorDetail = serverResult.errors
          ? Object.values(serverResult.errors).filter(Boolean).join(". ")
          : "";
        setPaymentError(
          errorDetail
            ? `${serverResult.message || "Invalid order details"}: ${errorDetail}`
            : serverResult.message ||
                "Failed to create order. Please check slot availability and try again."
        );
        setIsProcessing(false);
        payInFlightRef.current = false;
        return;
      }

      const resolvedProvider = serverResult.payment?.provider || activeGateway;

      // ─── PhonePe Flow ─────────────────────────────────────────
      if (resolvedProvider === "phonepe") {
        const redirectUrl = serverResult.payment?.redirectUrl;
        const merchantOrderId =
          serverResult.payment?.merchantOrderId || serverResult.order.id;
        const resolvedDeviceType =
          serverResult.payment?.deviceType || deviceType;

        if (!redirectUrl) {
          setPaymentError(
            "PhonePe checkout URL was not returned. Please try again."
          );
          setIsProcessing(false);
          payInFlightRef.current = false;
          return;
        }

        // Mobile phones -> Same-tab Redirect for direct UPI app deep linking (PhonePe/GPay)
        if (resolvedDeviceType === "mobile") {
          setProcessingStatus("Opening PhonePe UPI Checkout...");
          const loaded = await loadPhonePeScript(
            serverResult.payment?.checkoutScriptUrl
          );
          const phonePeWin = window as unknown as {
            PhonePeCheckout?: {
              transact?: (opts: { tokenUrl: string }) => void;
            };
          };
          if (loaded && phonePeWin.PhonePeCheckout?.transact) {
            phonePeWin.PhonePeCheckout.transact({ tokenUrl: redirectUrl });
          } else {
            window.location.assign(redirectUrl);
          }
          return;
        }

        // Desktop -> PhonePe IFrame Overlay (Standard Checkout with QR, UPI, Cards, NetBanking)
        setProcessingStatus("Opening PhonePe PayPage...");
        const loaded = await loadPhonePeScript(
          serverResult.payment?.checkoutScriptUrl
        );
        const phonePeWin = window as unknown as {
          PhonePeCheckout?: {
            transact?: (opts: {
              tokenUrl: string;
              callback?: (response: string) => void;
              type?: "IFRAME" | "REDIRECT";
            }) => void;
          };
        };

        if (loaded && phonePeWin.PhonePeCheckout?.transact) {
          const createdOrder = serverResult.order;
          phonePeWin.PhonePeCheckout.transact({
            tokenUrl: redirectUrl,
            type: "IFRAME",
            callback: async (response: string) => {
              setProcessingStatus("Verifying payment status with PhonePe...");
              const verifyRes = await verifyClientPayment({
                orderId: createdOrder.id,
                merchantOrderId,
              });

              if (verifyRes.success) {
                idempotencyRef.current = null;
                handlePaymentSuccess({
                  orderId:
                    createdOrder.orderNumber ||
                    createdOrder.id ||
                    merchantOrderId,
                  serverOrder: verifyRes.order || createdOrder,
                });
                return;
              }

              setIsProcessing(false);
              payInFlightRef.current = false;
              setProcessingStatus("");
              setPaymentError(
                response === "USER_CANCEL"
                  ? "Payment was cancelled before completion. Your cart is still saved."
                  : verifyRes.message ||
                      "Payment not completed yet. If money was debited, check My Orders shortly."
              );
            },
          });
          return;
        }

        // Fallback if IFrame script blocked by browser extension
        setProcessingStatus("Redirecting to PhonePe Checkout...");
        window.location.assign(redirectUrl);
        return;
      }

      // ─── Razorpay Flow ────────────────────────────────────────
      const isScriptLoaded = await loadRazorpayScript();
      if (!isScriptLoaded) {
        setPaymentError(
          "Could not load Razorpay gateway. Please check your internet connection and try again."
        );
        setIsProcessing(false);
        payInFlightRef.current = false;
        return;
      }

      const razorpayOrderId =
        serverResult.razorpay?.orderId || serverResult.payment?.razorpayOrderId;
      const razorpayKeyId =
        serverResult.razorpay?.keyId || serverResult.payment?.keyId;
      const amount =
        serverResult.razorpay?.amount ||
        serverResult.payment?.amount ||
        totalPayable * 100;
      const currency =
        serverResult.razorpay?.currency || serverResult.payment?.currency || "INR";

      if (
        razorpayOrderId &&
        razorpayKeyId &&
        (window as unknown as { Razorpay?: unknown }).Razorpay
      ) {
        setProcessingStatus("Opening Razorpay Modal...");
        const Razorpay = (
          window as unknown as {
            Razorpay: new (opts: Record<string, unknown>) => {
              on: (event: string, cb: (res: { error?: { description?: string } }) => void) => void;
              open: () => void;
            };
          }
        ).Razorpay;

        const options = {
          key: razorpayKeyId,
          amount,
          currency,
          name: "Nepali Tales",
          description: "Artisanal Nepali Momo Pre-Order",
          order_id: razorpayOrderId,
          prefill: {
            name: contactInfo.name || user?.username || "",
            email: contactInfo.email || user?.email || "",
            contact: cleanPhone || "",
          },
          theme: { color: "#D92121" },
          modal: {
            ondismiss: function () {
              setIsProcessing(false);
              payInFlightRef.current = false;
              setProcessingStatus("");
            },
          },
          handler: async function (response: {
            razorpay_payment_id: string;
            razorpay_order_id: string;
            razorpay_signature: string;
          }) {
            setProcessingStatus("Verifying secure payment with server...");
            try {
              const verifyRes = await verifyClientPayment({
                orderId: serverResult.order!.id,
                razorpayOrderId: response.razorpay_order_id,
                razorpayPaymentId: response.razorpay_payment_id,
                razorpaySignature: response.razorpay_signature,
              });

              if (verifyRes.success) {
                idempotencyRef.current = null;
                handlePaymentSuccess({
                  orderId:
                    serverResult.order?.orderNumber ||
                    serverResult.order?.id ||
                    response.razorpay_order_id,
                  serverOrder: verifyRes.order || serverResult.order,
                  razorpayPaymentId: response.razorpay_payment_id,
                });
              } else {
                setPaymentError(
                  verifyRes.message ||
                    "Payment verification failed. Please contact support."
                );
                setIsProcessing(false);
                payInFlightRef.current = false;
              }
            } catch {
              idempotencyRef.current = null;
              handlePaymentSuccess({
                orderId:
                  serverResult.order?.orderNumber ||
                  serverResult.order?.id ||
                  response.razorpay_order_id,
                serverOrder: serverResult.order,
                razorpayPaymentId: response.razorpay_payment_id,
              });
            }
          },
        };

        const rzp = new Razorpay(options);
        rzp.on("payment.failed", function (response: { error?: { description?: string } }) {
          setIsProcessing(false);
          payInFlightRef.current = false;
          setPaymentError(
            response.error?.description ||
              "Payment failed. Please choose another payment method or try again."
          );
        });
        rzp.open();
        setIsProcessing(false);
        payInFlightRef.current = false;
        return;
      }

      if (serverResult.payment?.isSimulated || serverResult.razorpay?.isSimulated) {
        setProcessingStatus("Processing test sandbox payment...");
        await new Promise((r) => setTimeout(r, 1200));
        idempotencyRef.current = null;
        handlePaymentSuccess({
          orderId:
            serverResult.order?.orderNumber ||
            serverResult.order?.id ||
            `NT-${Date.now().toString().slice(-5)}`,
          serverOrder: serverResult.order,
        });
        return;
      }

      setPaymentError("Payment gateway is temporarily unavailable. Please try again shortly.");
      setIsProcessing(false);
      payInFlightRef.current = false;
    } catch (err: unknown) {
      console.error("[Payment] Error during checkout:", err);
      const message =
        err instanceof Error
          ? err.message
          : "An unexpected error occurred during checkout. Please try again.";
      setPaymentError(message);
      setIsProcessing(false);
      payInFlightRef.current = false;
    }
  };

  const handlePaymentSuccess = (params: {
    orderId: string;
    serverOrder?: unknown;
    razorpayPaymentId?: string;
  }) => {
    const confirmedData = {
      id: params.orderId,
      orderNumber: params.orderId,
      orderType,
      totalAmount: totalPayable,
      subtotal: itemsSubtotal + addonsSubtotal,
      deliveryFee: 0,
      cutleryRequired,
      status: "confirmed",
      paymentStatus: "paid",
      dispatchDate: dateDisplay,
      dispatchSlotLabel: slotDisplay,
      customerName: contactInfo.name || user?.username || "Food Connoisseur",
      contactPhone: cleanPhone || "9820098200",
      contactEmail: contactInfo.email || user?.email || "customer@nepalitales.in",
      items: items.map((i) => ({
        productId: i.product.id,
        name: i.product.name,
        price: i.product.price,
        quantity: i.quantity,
      })),
      addons: addons.map((a) => ({
        addonId: a.addon.id,
        name: a.addon.name,
        price: a.addon.price,
        quantity: a.quantity,
      })),
      deliveryAddress: orderType === "delivery" ? address : undefined,
      createdAt: new Date().toISOString(),
    };

    setConfirmedOrder(confirmedData);
    clearCart();
    setIsProcessing(false);
    payInFlightRef.current = false;
    nextStep();
  };

  // Shared Order Mode & Dispatch Slot Selector (inside Checkout Modal)
  const orderModeAndSlotSection = (
    <div className="bg-neutral-50 rounded-xl p-3.5 border border-neutral-200/80 space-y-3 text-left">
      <div className="relative grid grid-cols-2 p-1 bg-neutral-200/70 rounded-xl">
        {/* Sliding Active Pill */}
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute top-1 bottom-1 left-1 w-[calc(50%-4px)] rounded-lg bg-white shadow-xs transition-transform duration-250 ease-out ${
            orderType === "pickup" ? "translate-x-full" : "translate-x-0"
          }`}
        />
        <button
          type="button"
          disabled={!orderSettings.deliveryEnabled}
          onClick={() => orderSettings.deliveryEnabled && setOrderType("delivery")}
          className={`relative z-10 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-bold transition-colors duration-200 cursor-pointer ${
            orderType === "delivery"
              ? "text-neutral-950"
              : "text-neutral-600 hover:text-neutral-900"
          } ${!orderSettings.deliveryEnabled ? "opacity-40 cursor-not-allowed" : ""}`}
        >
          <Truck className="w-3.5 h-3.5 text-[#D92121]" />
          <span>Delivery</span>
        </button>
        <button
          type="button"
          disabled={!orderSettings.pickupEnabled}
          onClick={() => orderSettings.pickupEnabled && setOrderType("pickup")}
          className={`relative z-10 flex items-center justify-center gap-1.5 py-2 px-3 rounded-lg text-xs font-bold transition-colors duration-200 cursor-pointer ${
            orderType === "pickup"
              ? "text-neutral-950"
              : "text-neutral-600 hover:text-neutral-900"
          } ${!orderSettings.pickupEnabled ? "opacity-40 cursor-not-allowed" : ""}`}
        >
          <Store className="w-3.5 h-3.5 text-[#D92121]" />
          <span>Self-Pickup</span>
        </button>
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-500">
            {orderType === "delivery" ? "Delivery Window" : "Pickup Window"} · {displayDateStr}
          </span>
          {isLoadingSlots && <Loader2 className="w-3 h-3 animate-spin text-neutral-400" />}
        </div>
        {slotsList.length > 0 ? (
          <div className="grid grid-cols-2 gap-1.5">
            {slotsList.map((slot) => {
              const isSelected = selectedSlot?.id === slot.id;
              const left = Math.max(0, slot.availableCapacity ?? 0);
              return (
                <button
                  key={slot.id}
                  type="button"
                  disabled={slot.isFull}
                  onClick={() => !slot.isFull && setSelectedSlot(slot)}
                  className={`py-2 px-2.5 rounded-lg border text-[11px] font-semibold text-left transition-all cursor-pointer flex items-center justify-between gap-1.5 ${
                    slot.isFull
                      ? "border-neutral-200 bg-neutral-100 text-neutral-400 cursor-not-allowed line-through"
                      : isSelected
                      ? "border-[#D92121] bg-red-50/70 text-[#D92121]"
                      : "border-neutral-200 bg-white text-neutral-700 hover:border-neutral-300"
                  }`}
                >
                  <span className="truncate">{slot.label}</span>
                  <span
                    className={`shrink-0 text-[10px] font-bold ${
                      slot.isFull || left <= 4
                        ? "text-[#D92121]"
                        : left < 10
                        ? "text-amber-600"
                        : "text-emerald-600"
                    }`}
                  >
                    {slot.isFull ? "Full" : `${left} left`}
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="text-[11px] text-neutral-500">No slots available right now.</p>
        )}
      </div>
    </div>
  );

  // If guest hasn't verified email yet, show ONLY the clean login/OTP screen first
  if (!isLoggedIn) {
    return <Step3CustomerAuth onAuthSuccess={() => {}} />;
  }

  return (
    <div
      ref={checkoutHubRef}
      className="flex flex-col min-h-95 justify-between pt-2 pb-2 font-secondary"
    >
      <div className="space-y-3.5 pt-1">
        {paymentError && (
          <div className="p-3 bg-red-50 border border-red-200 text-red-700 text-xs rounded-lg">
            {formatMessageTime12(paymentError)}
          </div>
        )}

        {/* ─── 1. Order Mode & Dispatch Window ───────────────────── */}
        {orderModeAndSlotSection}

        {/* ─── 2. Smart Address / Contact Card ───────────────────── */}
        {isLoadingAddresses && !hasValidDeliveryAddress ? (
          <div className="bg-white rounded-xl p-3.5 border border-neutral-200 flex items-center gap-2.5 text-xs text-neutral-500 min-h-18">
            <Loader2 className="w-4 h-4 animate-spin text-neutral-400 shrink-0" />
            <span>Loading your saved address...</span>
          </div>
        ) : !isEditingAddress && (orderType === "pickup" ? hasValidContact : hasValidDeliveryAddress && hasValidContact) ? (
          <div className="bg-white rounded-xl p-3.5 border border-neutral-200 flex items-start justify-between gap-3 text-xs text-left min-h-18 transition-all duration-200">
            <div className="flex items-start gap-2.5 min-w-0">
              <MapPin className="w-4 h-4 text-[#D92121] shrink-0 mt-0.5" />
              <div className="space-y-0.5 min-w-0">
                <p className="font-bold text-neutral-900 truncate">
                  {orderType === "delivery"
                    ? `${address.label || "Home"} · ${contactInfo.name || user?.username}`
                    : `${contactInfo.name || user?.username} · +91 ${cleanPhone}`}
                </p>
                <p className="text-neutral-500 text-[11px] leading-snug line-clamp-2 min-h-7.5">
                  {orderType === "delivery"
                    ? `${formattedAddress} · +91 ${cleanPhone}`
                    : "Pickup at Metropolis Rivera, Shop No 10, Kasarvadavali, Thane West"}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                userClickedEditRef.current = true;
                setIsEditingAddress(true);
              }}
              className="shrink-0 inline-flex items-center gap-1 text-[#D92121] font-semibold text-[11px] hover:underline cursor-pointer"
            >
              <Pencil className="w-3 h-3" />
              <span>Edit</span>
            </button>
          </div>
        ) : (
          <form
            onSubmit={handleSaveAddress}
            className="bg-neutral-50 rounded-xl p-3.5 border border-neutral-200 space-y-2.5 text-left"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-neutral-900">
                {orderType === "delivery" ? "Delivery Address & Contact" : "Pickup Contact Details"}
              </span>
              {hasValidContact && (orderType === "pickup" || hasValidDeliveryAddress) && (
                <button
                  type="button"
                  onClick={() => {
                    userClickedEditRef.current = false;
                    setIsEditingAddress(false);
                  }}
                  className="text-[11px] text-neutral-500 hover:text-neutral-800 cursor-pointer"
                >
                  Cancel
                </button>
              )}
            </div>

            {addressError && (
              <p className="text-[11px] text-red-600 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                {addressError}
              </p>
            )}

            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder="Receiver Name *"
                value={contactInfo.name || user?.username || ""}
                onChange={(e) =>
                  setContactInfo((prev) => ({ ...prev, name: e.target.value }))
                }
                className={compactInputClass}
              />
              <input
                type="tel"
                inputMode="numeric"
                placeholder="10-digit Mobile *"
                value={contactInfo.phone || normalizeIndianPhone(user?.phone) || ""}
                onChange={(e) =>
                  setContactInfo((prev) => ({
                    ...prev,
                    phone: normalizeIndianPhone(e.target.value),
                  }))
                }
                className={compactInputClass}
              />
            </div>

            {orderType === "delivery" && (
              <>
                <div className="flex items-center gap-1.5">
                  {(["Home", "Work", "Other"] as const).map((lbl) => {
                    const active = (address.label || "Home") === lbl;
                    return (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() => setAddress((prev) => ({ ...prev, label: lbl }))}
                        className={`px-2.5 py-1 rounded-full text-[11px] font-semibold border transition-all cursor-pointer ${
                          active
                            ? "bg-neutral-900 text-white border-neutral-900"
                            : "bg-white text-neutral-600 border-neutral-200 hover:border-neutral-300"
                        }`}
                      >
                        {lbl}
                      </button>
                    );
                  })}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="Flat / House No *"
                    value={address.flatNumber || address.apartment || ""}
                    onChange={(e) =>
                      setAddress((prev) => ({
                        ...prev,
                        flatNumber: e.target.value,
                        apartment: e.target.value,
                      }))
                    }
                    className={compactInputClass}
                  />
                  <input
                    type="text"
                    placeholder="Wing (optional)"
                    value={address.wing || ""}
                    onChange={(e) =>
                      setAddress((prev) => ({ ...prev, wing: e.target.value }))
                    }
                    className={compactInputClass}
                  />
                </div>
                <input
                  type="text"
                  placeholder="Building / Society Name *"
                  value={address.addressLine1 || address.building || ""}
                  onChange={(e) =>
                    setAddress((prev) => ({
                      ...prev,
                      addressLine1: e.target.value,
                      building: e.target.value,
                    }))
                  }
                  className={compactInputClass}
                />
                <input
                  type="text"
                  placeholder="Street / Area / Locality *"
                  value={address.addressLine2 || address.street || ""}
                  onChange={(e) =>
                    setAddress((prev) => ({
                      ...prev,
                      addressLine2: e.target.value,
                      street: e.target.value,
                    }))
                  }
                  className={compactInputClass}
                />
                <input
                  type="text"
                  placeholder="Landmark (e.g. Near Pulse Hospital)"
                  value={address.landmark || ""}
                  onChange={(e) =>
                    setAddress((prev) => ({ ...prev, landmark: e.target.value }))
                  }
                  className={compactInputClass}
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    type="text"
                    placeholder="City (e.g. Thane)"
                    value={address.city || "Mumbai"}
                    onChange={(e) =>
                      setAddress((prev) => ({ ...prev, city: e.target.value }))
                    }
                    className={compactInputClass}
                  />
                  <input
                    type="tel"
                    inputMode="numeric"
                    maxLength={6}
                    placeholder="6-digit Pincode *"
                    value={address.pincode || ""}
                    onChange={(e) =>
                      setAddress((prev) => ({
                        ...prev,
                        pincode: e.target.value.replace(/\D/g, "").slice(0, 6),
                      }))
                    }
                    className={compactInputClass}
                  />
                </div>
              </>
            )}

            <button
              type="submit"
              disabled={isSavingAddress}
              className="w-full bg-neutral-900 hover:bg-neutral-800 text-white font-bold py-2 px-4 rounded-lg text-xs transition-all flex items-center justify-center gap-1.5 cursor-pointer"
            >
              {isSavingAddress ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Check className="w-3.5 h-3.5" />
              )}
              <span>{isSavingAddress ? "Saving..." : "Save & Continue"}</span>
            </button>
          </form>
        )}

        {/* ─── 3. Quick Order Notes ──────────────────────────────── */}
        <input
          type="text"
          placeholder="Add kitchen notes / exclusions (e.g. No peanut chutney)"
          value={contactInfo.notes}
          onChange={(e) =>
            setContactInfo((prev) => ({ ...prev, notes: e.target.value }))
          }
          className={compactInputClass}
        />

        {/* ─── 3b. Cutlery Preference (Sticky across orders, ₹0) ─── */}
        <fieldset className="bg-neutral-50 rounded-xl p-3 border border-neutral-200/80 space-y-2 text-left">
          <div className="flex items-center justify-between gap-2">
            <legend className="flex items-center gap-1.5 text-xs font-bold text-neutral-900">
              <UtensilsCrossed className="w-3.5 h-3.5 text-[#D92121]" aria-hidden="true" />
              <span>Cutlery Required?</span>
            </legend>
            <span className="text-[10px] font-medium text-neutral-500">
              Free (₹0) · Saved for future orders
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <label
              className={`relative flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border text-[11px] font-bold transition-all cursor-pointer select-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-neutral-900 ${
                !cutleryRequired
                  ? "border-emerald-600 bg-emerald-50/70 text-emerald-800 shadow-2xs"
                  : "border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300"
              }`}
            >
              <input
                type="radio"
                name={cutleryRadioName}
                value="no"
                checked={!cutleryRequired}
                onChange={() => setCutleryRequired(false)}
                className="sr-only"
              />
              {!cutleryRequired && (
                <Check className="w-3 h-3 text-emerald-700 shrink-0" aria-hidden="true" />
              )}
              <span>No Cutlery</span>
            </label>

            <label
              className={`relative flex items-center justify-center gap-1.5 py-2 px-2.5 rounded-lg border text-[11px] font-bold transition-all cursor-pointer select-none has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-neutral-900 ${
                cutleryRequired
                  ? "border-[#D92121] bg-red-50/70 text-[#D92121] shadow-2xs"
                  : "border-neutral-200 bg-white text-neutral-600 hover:border-neutral-300"
              }`}
            >
              <input
                type="radio"
                name={cutleryRadioName}
                value="yes"
                checked={cutleryRequired}
                onChange={() => setCutleryRequired(true)}
                className="sr-only"
              />
              {cutleryRequired && (
                <Check className="w-3 h-3 text-[#D92121] shrink-0" aria-hidden="true" />
              )}
              <span>Yes, Send Cutlery</span>
            </label>
          </div>
        </fieldset>

        {/* ─── 4. Bill Breakdown ─────────────────────────────────── */}
        <div className="bg-white rounded-xl p-4 border border-neutral-200 space-y-2.5 text-xs">
          <div className="flex justify-between text-neutral-600">
            <span>Items Subtotal ({items.length})</span>
            <span className="font-semibold text-neutral-900">₹{itemsSubtotal}</span>
          </div>

          {addonsSubtotal > 0 && (
            <div className="flex justify-between text-neutral-600">
              <span>Add-ons ({addons.length})</span>
              <span className="font-semibold text-neutral-900">₹{addonsSubtotal}</span>
            </div>
          )}

          <div className="flex justify-between text-neutral-600">
            <span>Delivery Charges</span>
            <span className="font-semibold text-neutral-900">
              {orderType !== "delivery"
                ? "FREE (Self-Pickup)"
                : "Paid by user upon delivery"}
            </span>
          </div>

          <div className="flex justify-between text-neutral-600">
            <span>Cutlery</span>
            <span
              className={`font-semibold ${
                cutleryRequired ? "text-neutral-900" : "text-emerald-700"
              }`}
            >
              {cutleryRequired ? "Yes (Required · ₹0)" : "No (Not Required)"}
            </span>
          </div>

          <div className="rounded-lg bg-neutral-50 border border-neutral-200/70 p-2.5 text-[11px] text-neutral-600 leading-relaxed flex items-center justify-between gap-2 min-h-13 transition-all duration-200">
            <span>
              {orderType === "delivery"
                ? "Delivery charges are paid directly by user upon delivery to courier service (Porter)."
                : "Collect your order hot and fresh from our Kasarvadavali cloud kitchen during your selected pickup window."}
            </span>
          </div>

          <div className="flex justify-between pt-2.5 border-t border-neutral-200 text-sm font-bold text-neutral-950">
            <span>Total to Pay</span>
            <span className="text-[#D92121] text-base">₹{totalPayable}</span>
          </div>
        </div>

        {/* Gateway Trust Badge */}
        <div className="py-2 px-3 rounded-lg bg-neutral-100 text-center text-[11px] text-neutral-600 font-medium flex items-center justify-center gap-1.5">
          <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
          <span>
            {activeGateway === "phonepe"
              ? isMobileDevice
                ? "Secured with PhonePe UPI (PhonePe, GPay, Paytm, BHIM)"
                : "Secured with PhonePe (UPI QR, Google Pay, Cards, NetBanking)"
              : "Secured with Razorpay (UPI, Google Pay, Cards, NetBanking)"}
          </span>
        </div>
      </div>

      {/* ─── Action Button: Pay & Disclaimer ──────── */}
      <div className="pt-4 w-full space-y-2">
        <button
          type="button"
          disabled={isProcessing || !isReadyToPay}
          onClick={handleCheckoutPayment}
          className="w-full bg-[#D92121] hover:bg-[#b81b1b] disabled:opacity-50 disabled:cursor-not-allowed enabled:cursor-pointer text-white font-secondary font-bold py-3.5 px-6 rounded-full text-sm sm:text-base tracking-wide transition-all shadow-sm active:scale-[0.98] flex items-center justify-center gap-2"
        >
          {isProcessing ? (
            <>
              <Loader2 className="w-4 h-4 animate-spin" />
              <span>{processingStatus}</span>
            </>
          ) : (
            <span>
              {activeGateway === "phonepe"
                ? isMobileDevice
                  ? `Pay ₹${totalPayable} via UPI`
                  : `Pay ₹${totalPayable} via PhonePe`
                : `Pay ₹${totalPayable} via Razorpay`}
            </span>
          )}
        </button>
        <p className="text-[10px] text-neutral-400 leading-tight text-center px-1">
          * Nepali Tales follows a 1-day advance pre-order policy to ensure fresh preparation. Dishes contain MSG in safe culinary quantities. Approved cancellations are refunded within 3–5 business days.
        </p>
      </div>
    </div>
  );
}
