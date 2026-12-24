"use client";

import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import type {
  AvailableSlotItem,
  ClientUser,
  ClientAddress,
  ClientOrderSettings,
} from "@/lib/api";
import {
  getClientOrderSettings,
  DEFAULT_CLIENT_ORDER_SETTINGS,
  getClientMe,
  clientSignOut,
  getClientAddresses,
  saveClientAddress,
  updateClientProfile,
  normalizeIndianPhone,
} from "@/lib/api";

export type CheckoutStep =
  | "ORDER_TYPE"
  | "DELIVERY_SLOT"
  | "AUTH_LOGIN"
  | "USER_DETAILS"
  | "PAYMENT"
  | "ORDER_SUCCESS";

export type OrderType = "delivery" | "pickup";

export interface ContactInfo {
  name: string;
  phone: string;
  email: string;
  notes: string;
}

export interface ConfirmedOrderData {
  id: string;
  orderNumber: string;
  orderType: OrderType;
  totalAmount: number;
  subtotal: number;
  deliveryFee: number;
  cutleryRequired?: boolean;
  estimatedDeliveryFee?: number | null;
  estimatedDeliveryDistanceKm?: string | null;
  status: string;
  paymentStatus: string;
  dispatchDate: string;
  dispatchSlotLabel: string;
  customerName: string;
  contactPhone: string;
  contactEmail: string;
  items: Array<{
    productId: string;
    name: string;
    price: number;
    quantity: number;
    addons?: Array<{ addonId: string; name: string; price: number; quantity: number }>;
  }>;
  addons?: Array<{ addonId: string; name: string; price: number; quantity: number }>;
  deliveryAddress?: ClientAddress;
  createdAt?: string;
}

interface CheckoutContextType {
  isCheckoutOpen: boolean;
  openCheckout: () => void;
  openAuthModal: () => void;
  closeCheckout: () => void;
  signOut: () => Promise<void>;
  isAuthStandalone: boolean;
  currentStep: CheckoutStep;
  goToStep: (step: CheckoutStep) => void;
  nextStep: () => void;
  prevStep: () => void;

  orderType: OrderType;
  setOrderType: (type: OrderType) => void;
  cutleryRequired: boolean;
  setCutleryRequired: (required: boolean) => void;
  orderSettings: ClientOrderSettings;
  refreshOrderSettings: () => Promise<void>;

  selectedDate: string;
  setSelectedDate: (date: string) => void;
  selectedSlot: AvailableSlotItem | null;
  setSelectedSlot: (slot: AvailableSlotItem | null) => void;

  user: ClientUser | null;
  setUser: (user: ClientUser | null) => void;
  isLoggedIn: boolean;

  contactInfo: ContactInfo;
  setContactInfo: React.Dispatch<React.SetStateAction<ContactInfo>>;

  address: ClientAddress;
  setAddress: React.Dispatch<React.SetStateAction<ClientAddress>>;
  savedAddresses: ClientAddress[];
  setSavedAddresses: React.Dispatch<React.SetStateAction<ClientAddress[]>>;
  isLoadingAddresses: boolean;
  refreshUserAndAddresses: () => Promise<void>;
  saveAddressToServer: (addr: ClientAddress) => Promise<ClientAddress | null>;

  deliveryFee: number;

  deliveryEstimate: { cost: number; distanceKm: string | null } | null;
  isEstimatingDelivery: boolean;
  deliveryEstimateError: boolean;
  refreshDeliveryEstimate: (overrideAddress?: ClientAddress) => void;

  confirmedOrder: ConfirmedOrderData | null;
  setConfirmedOrder: (order: ConfirmedOrderData | null) => void;

  resetCheckout: () => void;
}

const CheckoutContext = createContext<CheckoutContextType | undefined>(undefined);

const USER_STORAGE_KEY = "nt_client_user";
const TOKEN_STORAGE_KEY = "nt_client_token";
const LAST_ADDRESS_STORAGE_KEY = "nt_last_checkout_address";
const LAST_CONTACT_STORAGE_KEY = "nt_last_contact_info_v1";
const PREFERRED_ORDER_TYPE_KEY = "nt_preferred_order_type_v1";
const PREFERRED_CUTLERY_KEY = "nt_preferred_cutlery_v1";
const CHECKOUT_SESSION_STORAGE_KEY = "nt_checkout_session_v1";
const CHECKOUT_SESSION_TTL_MS = 30 * 60 * 1000; // 30 minutes

export function CheckoutProvider({ children }: { children: React.ReactNode }) {
  const [isCheckoutOpen, setIsCheckoutOpen] = useState(false);
  const [isAuthStandalone, setIsAuthStandalone] = useState(false);
  const [currentStep, setCurrentStep] = useState<CheckoutStep>("PAYMENT");
  const [orderType, setOrderType] = useState<OrderType>("delivery");
  const [cutleryRequired, setCutleryRequiredState] = useState<boolean>(false);
  const [orderSettings, setOrderSettings] =
    useState<ClientOrderSettings>(DEFAULT_CLIENT_ORDER_SETTINGS);

  const [selectedDate, setSelectedDate] = useState<string>("");
  const [selectedSlot, setSelectedSlot] = useState<AvailableSlotItem | null>(null);

  const [user, setUser] = useState<ClientUser | null>(null);
  const [savedAddresses, setSavedAddresses] = useState<ClientAddress[]>([]);
  const [isLoadingAddresses, setIsLoadingAddresses] = useState(false);
  const [contactInfo, setContactInfo] = useState<ContactInfo>({
    name: "",
    phone: "",
    email: "",
    notes: "",
  });

  const [address, setAddress] = useState<ClientAddress>({
    label: "Home",
    flatNumber: "",
    wing: "",
    addressLine1: "",
    addressLine2: "",
    street: "",
    building: "",
    floor: "",
    apartment: "",
    landmark: "",
    city: "Mumbai",
    pincode: "",
  });

  const [confirmedOrder, setConfirmedOrder] = useState<ConfirmedOrderData | null>(null);
  const hasHydratedCheckoutRef = useRef(false);

  const [deliveryEstimate, setDeliveryEstimate] = useState<{
    cost: number;
    distanceKm: string | null;
  } | null>(null);
  const [isEstimatingDelivery, setIsEstimatingDelivery] = useState(false);
  const [deliveryEstimateError, setDeliveryEstimateError] = useState(false);
  const estimateCacheRef = useRef<
    Map<string, { cost: number; distanceKm: string | null }>
  >(new Map());
  const estimateAbortRef = useRef<AbortController | null>(null);

  // 1. Fetch live server order settings (pickupEnabled, deliveryEnabled, deliveryFee, pickupInstructions)
  const refreshOrderSettings = useCallback(async () => {
    try {
      const s = await getClientOrderSettings();
      if (s) {
        setOrderSettings(s);
        if (!s.deliveryEnabled && s.pickupEnabled) {
          setOrderType("pickup");
        } else if (s.deliveryEnabled && !s.pickupEnabled) {
          setOrderType("delivery");
        }
      }
    } catch (err) {
      console.warn("[Checkout] Error loading order settings:", err);
    }
  }, []);

  useEffect(() => {
    refreshOrderSettings();
  }, [refreshOrderSettings]);

  const setCutleryRequired = useCallback((required: boolean) => {
    setCutleryRequiredState(required);
    if (typeof window !== "undefined") {
      try {
        localStorage.setItem(PREFERRED_CUTLERY_KEY, required ? "true" : "false");
        const token = localStorage.getItem(TOKEN_STORAGE_KEY);
        if (token) {
          updateClientProfile({ cutleryPreference: required }).catch(() => {});
        }
      } catch {}
    }
  }, []);

  // Fetch full user profile & all saved addresses from database
  const refreshUserAndAddresses = useCallback(async () => {
    // Skip network calls if customer is not logged in
    if (typeof window !== "undefined") {
      const token = localStorage.getItem(TOKEN_STORAGE_KEY);
      if (!token) return;
    }

    setIsLoadingAddresses(true);
    try {
      const liveUser = await getClientMe();
      if (liveUser) {
        setUser(liveUser);
        setContactInfo((prev) => ({
          ...prev,
          name: prev.name?.trim() ? prev.name : (liveUser.username || ""),
          phone: prev.phone?.trim() ? prev.phone : normalizeIndianPhone(liveUser.phone),
          email: prev.email?.trim() ? prev.email : (liveUser.email || ""),
        }));
        try {
          localStorage.setItem(USER_STORAGE_KEY, JSON.stringify(liveUser));
        } catch {}

        // Hydrate or sync sticky cutlery preference across devices/sessions
        try {
          const localCutlery = localStorage.getItem(PREFERRED_CUTLERY_KEY);
          if (localCutlery === null && typeof liveUser.cutleryPreference === "boolean") {
            setCutleryRequiredState(liveUser.cutleryPreference);
            localStorage.setItem(
              PREFERRED_CUTLERY_KEY,
              liveUser.cutleryPreference ? "true" : "false"
            );
          } else if (localCutlery === "true" || localCutlery === "false") {
            const localBool = localCutlery === "true";
            if (liveUser.cutleryPreference !== localBool) {
              updateClientProfile({ cutleryPreference: localBool }).catch(() => {});
            }
          }
        } catch {}

        // Fetch addresses from server DB
        const serverAddresses = await getClientAddresses();
        if (serverAddresses && serverAddresses.length > 0) {
          setSavedAddresses(serverAddresses);
          const defaultAddr = serverAddresses.find((a) => a.isDefault) || serverAddresses[0];
          setAddress(defaultAddr);
          try {
            localStorage.setItem(LAST_ADDRESS_STORAGE_KEY, JSON.stringify(defaultAddr));
          } catch {}
        }
      }
    } catch (err) {
      console.warn("[Checkout] Error loading live user & addresses:", err);
    } finally {
      setIsLoadingAddresses(false);
    }
  }, []);

  // Save address directly to MongoDB server collection
  const saveAddressToServer = useCallback(async (addrToSave: ClientAddress) => {
    try {
      const preparedAddr: ClientAddress = {
        ...addrToSave,
        street: addrToSave.addressLine2 || addrToSave.addressLine1 || addrToSave.street || "",
        building: addrToSave.addressLine1 || addrToSave.building || "",
        apartment: addrToSave.flatNumber || addrToSave.apartment || "",
      };
      const saved = await saveClientAddress(preparedAddr);
      if (saved) {
        setAddress(saved);
        setSavedAddresses((prev) => {
          const filtered = prev.filter((a) => a.id !== saved.id);
          return [saved, ...filtered];
        });
        try {
          localStorage.setItem(LAST_ADDRESS_STORAGE_KEY, JSON.stringify(saved));
        } catch {}
        return saved;
      }
      return null;
    } catch (err) {
      console.warn("[Checkout] Error saving address to server:", err);
      return null;
    }
  }, []);

  // 2. Hydrate user from localStorage on mount & verify session via cookies / token
  useEffect(() => {
    try {
      const storedUser = localStorage.getItem(USER_STORAGE_KEY);
      if (storedUser) {
        const parsed = JSON.parse(storedUser);
        if (parsed && typeof parsed === "object") {
          setUser(parsed);
          setContactInfo((prev) => ({
            ...prev,
            name: prev.name?.trim() ? prev.name : (parsed.username || ""),
            phone: prev.phone?.trim() ? prev.phone : normalizeIndianPhone(parsed.phone),
            email: prev.email?.trim() ? prev.email : (parsed.email || ""),
          }));
        }
      }

      const storedAddr = localStorage.getItem(LAST_ADDRESS_STORAGE_KEY);
      if (storedAddr) {
        const parsedAddr = JSON.parse(storedAddr);
        if (parsedAddr && typeof parsedAddr === "object") {
          setAddress(parsedAddr);
        }
      }

      const storedContact = localStorage.getItem(LAST_CONTACT_STORAGE_KEY);
      if (storedContact) {
        const parsedContact = JSON.parse(storedContact);
        if (parsedContact && typeof parsedContact === "object") {
          setContactInfo((prev) => ({
            ...prev,
            name: prev.name?.trim() ? prev.name : (parsedContact.name || ""),
            phone: prev.phone?.trim()
              ? prev.phone
              : normalizeIndianPhone(parsedContact.phone),
            email: prev.email?.trim() ? prev.email : (parsedContact.email || ""),
          }));
        }
      }

      const preferredMode = localStorage.getItem(PREFERRED_ORDER_TYPE_KEY);
      if (preferredMode === "delivery" || preferredMode === "pickup") {
        setOrderType(preferredMode);
      }

      const preferredCutlery = localStorage.getItem(PREFERRED_CUTLERY_KEY);
      if (preferredCutlery === "true" || preferredCutlery === "false") {
        setCutleryRequiredState(preferredCutlery === "true");
      } else if (storedUser) {
        const parsed = JSON.parse(storedUser);
        if (parsed && typeof parsed.cutleryPreference === "boolean") {
          setCutleryRequiredState(parsed.cutleryPreference);
        }
      }

      const storedSession = localStorage.getItem(CHECKOUT_SESSION_STORAGE_KEY);
      if (storedSession) {
        const parsedSession = JSON.parse(storedSession);
        if (
          parsedSession &&
          typeof parsedSession.updatedAt === "number" &&
          Date.now() - parsedSession.updatedAt < CHECKOUT_SESSION_TTL_MS
        ) {
          if (parsedSession.orderType === "delivery" || parsedSession.orderType === "pickup") {
            setOrderType(parsedSession.orderType);
          }
          if (typeof parsedSession.selectedDate === "string") {
            setSelectedDate(parsedSession.selectedDate);
          }
          if (parsedSession.selectedSlot) {
            setSelectedSlot(parsedSession.selectedSlot);
          }
          if (parsedSession.contactInfo && typeof parsedSession.contactInfo === "object") {
            setContactInfo((prev) => ({ ...prev, ...parsedSession.contactInfo }));
          }
          if (
            parsedSession.currentStep &&
            parsedSession.currentStep !== "ORDER_SUCCESS" &&
            !parsedSession.isAuthStandalone
          ) {
            setCurrentStep(parsedSession.currentStep);
            if (parsedSession.isCheckoutOpen) {
              setIsCheckoutOpen(true);
            }
          }
        } else {
          localStorage.removeItem(CHECKOUT_SESSION_STORAGE_KEY);
        }
      }
    } catch {
      // Storage access blocked or invalid
    } finally {
      hasHydratedCheckoutRef.current = true;
    }

    refreshUserAndAddresses();
  }, [refreshUserAndAddresses]);

  // Persist checkout wizard state across Instagram WebView reloads
  useEffect(() => {
    if (!hasHydratedCheckoutRef.current) return;
    try {
      if (currentStep === "ORDER_SUCCESS") {
        localStorage.removeItem(CHECKOUT_SESSION_STORAGE_KEY);
        return;
      }
      localStorage.setItem(
        CHECKOUT_SESSION_STORAGE_KEY,
        JSON.stringify({
          isCheckoutOpen,
          isAuthStandalone,
          currentStep,
          orderType,
          selectedDate,
          selectedSlot,
          contactInfo,
          updatedAt: Date.now(),
        })
      );
    } catch {
      // ignore storage errors
    }
  }, [
    isCheckoutOpen,
    isAuthStandalone,
    currentStep,
    orderType,
    selectedDate,
    selectedSlot,
    contactInfo,
  ]);

  const isLoggedIn = useMemo(() => {
    if (!user) return false;
    return Boolean(user.id || user.isVerified || user.phone || user.email);
  }, [user]);

  // Delivery fee is dynamic from order settings for delivery, 0 for pickup
  const deliveryFee = useMemo(() => {
    return orderType === "delivery" ? (orderSettings.deliveryFee ?? 0) : 0;
  }, [orderType, orderSettings.deliveryFee]);

  const formatAddressForEstimate = useCallback((addr: ClientAddress) => {
    return [
      addr.addressLine1 || addr.building,
      addr.addressLine2 || addr.street,
      addr.landmark,
      addr.city || "Thane",
      addr.pincode,
      "India",
    ]
      .filter(Boolean)
      .join(", ");
  }, []);

  const refreshDeliveryEstimate = useCallback(
    async (overrideAddress?: ClientAddress) => {
      if (orderType !== "delivery") {
        setDeliveryEstimate(null);
        setDeliveryEstimateError(false);
        setIsEstimatingDelivery(false);
        return;
      }

      const targetAddr = overrideAddress || address;
      const line1 = (targetAddr.addressLine1 || targetAddr.building || "").trim();
      const line2 = (targetAddr.addressLine2 || targetAddr.street || "").trim();
      const cleanPin = (targetAddr.pincode || "").replace(/\D/g, "");

      if (!line1 || !line2 || cleanPin.length !== 6) {
        return;
      }

      const dropAddress = formatAddressForEstimate(targetAddr);
      if (!dropAddress) return;

      const cached = estimateCacheRef.current.get(dropAddress);
      if (cached) {
        setDeliveryEstimate(cached);
        setDeliveryEstimateError(false);
        setIsEstimatingDelivery(false);
        return;
      }

      estimateAbortRef.current?.abort();
      const controller = new AbortController();
      estimateAbortRef.current = controller;

      setIsEstimatingDelivery(true);
      setDeliveryEstimateError(false);

      try {
        const res = await fetch("/api/borzo/calculate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            dropAddress,
            dropPhone: contactInfo.phone || user?.phone,
            dropName: contactInfo.name || user?.username,
          }),
          signal: controller.signal,
        });
        const data = await res.json();
        if (controller.signal.aborted) return;

        if (res.ok && data?.is_successful && typeof data.estimatedCost === "number") {
          const result = {
            cost: data.estimatedCost,
            distanceKm: data.distanceKm ?? null,
          };
          estimateCacheRef.current.set(dropAddress, result);
          setDeliveryEstimate(result);
        } else {
          setDeliveryEstimate(null);
          setDeliveryEstimateError(true);
        }
      } catch (err: any) {
        if (err?.name === "AbortError") return;
        setDeliveryEstimate(null);
        setDeliveryEstimateError(true);
      } finally {
        if (!controller.signal.aborted) {
          setIsEstimatingDelivery(false);
        }
      }
    },
    [
      orderType,
      address,
      contactInfo.phone,
      contactInfo.name,
      user?.phone,
      user?.username,
      formatAddressForEstimate,
    ]
  );

  const openCheckout = useCallback(() => {
    setIsAuthStandalone(false);
    setCurrentStep("PAYMENT");
    setIsCheckoutOpen(true);
  }, []);

  const openAuthModal = useCallback(() => {
    setIsAuthStandalone(true);
    setCurrentStep("AUTH_LOGIN");
    setIsCheckoutOpen(true);
  }, []);

  const closeCheckout = useCallback(() => {
    setIsCheckoutOpen(false);
    setIsAuthStandalone(false);
  }, []);

  const signOut = useCallback(async () => {
    try {
      await clientSignOut();
    } finally {
      setUser(null);
      setSavedAddresses([]);
      setCutleryRequiredState(false);
      setContactInfo({
        name: "",
        phone: "",
        email: "",
        notes: "",
      });
      setAddress({
        label: "Home",
        flatNumber: "",
        wing: "",
        addressLine1: "",
        addressLine2: "",
        street: "",
        building: "",
        floor: "",
        apartment: "",
        landmark: "",
        city: "Mumbai",
        pincode: "",
      });
      if (typeof window !== "undefined") {
        try {
          localStorage.removeItem(USER_STORAGE_KEY);
          localStorage.removeItem(TOKEN_STORAGE_KEY);
          localStorage.removeItem(LAST_ADDRESS_STORAGE_KEY);
          localStorage.removeItem(PREFERRED_CUTLERY_KEY);
        } catch {}
      }
    }
  }, []);

  const goToStep = useCallback((step: CheckoutStep) => {
    setCurrentStep(step);
  }, []);

  const nextStep = useCallback(() => {
    setCurrentStep((prev) => {
      switch (prev) {
        case "AUTH_LOGIN":
          if (isAuthStandalone) {
            setIsCheckoutOpen(false);
            setIsAuthStandalone(false);
            return "PAYMENT";
          }
          return "PAYMENT";

        case "PAYMENT":
          return "ORDER_SUCCESS";

        case "ORDER_SUCCESS":
          return "ORDER_SUCCESS";

        default:
          return "PAYMENT";
      }
    });
  }, [isAuthStandalone]);

  const prevStep = useCallback(() => {
    setCurrentStep((prev) => {
      switch (prev) {
        case "AUTH_LOGIN":
          if (isAuthStandalone) {
            setIsCheckoutOpen(false);
            setIsAuthStandalone(false);
          }
          return "PAYMENT";

        case "ORDER_SUCCESS":
          return "ORDER_SUCCESS";

        default:
          return "PAYMENT";
      }
    });
  }, [isAuthStandalone]);

  const resetCheckout = useCallback(() => {
    setCurrentStep("PAYMENT");
    setConfirmedOrder(null);
    setSelectedSlot(null);
    setSelectedDate("");
    setIsCheckoutOpen(false);
    setIsAuthStandalone(false);
    try {
      localStorage.removeItem(CHECKOUT_SESSION_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  // Save address whenever it changes
  useEffect(() => {
    if (address.street || address.building || address.addressLine1 || address.addressLine2) {
      try {
        localStorage.setItem(LAST_ADDRESS_STORAGE_KEY, JSON.stringify(address));
      } catch {
        // ignore
      }
    }
  }, [address]);

  // Persist user's preferred delivery/pickup mode
  useEffect(() => {
    if (!hasHydratedCheckoutRef.current) return;
    try {
      localStorage.setItem(PREFERRED_ORDER_TYPE_KEY, orderType);
    } catch {
      // ignore
    }
  }, [orderType]);

  // Persist contact info (name, phone, email) so user doesn't have to re-enter
  useEffect(() => {
    if (!hasHydratedCheckoutRef.current) return;
    if (contactInfo.name || contactInfo.phone || contactInfo.email) {
      try {
        localStorage.setItem(
          LAST_CONTACT_STORAGE_KEY,
          JSON.stringify({
            name: contactInfo.name,
            phone: contactInfo.phone,
            email: contactInfo.email,
          })
        );
      } catch {
        // ignore
      }
    }
  }, [contactInfo.name, contactInfo.phone, contactInfo.email]);

  return (
    <CheckoutContext.Provider
      value={{
        isCheckoutOpen,
        openCheckout,
        openAuthModal,
        closeCheckout,
        signOut,
        isAuthStandalone,
        currentStep,
        goToStep,
        nextStep,
        prevStep,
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
        user,
        setUser,
        isLoggedIn,
        contactInfo,
        setContactInfo,
        address,
        setAddress,
        savedAddresses,
        setSavedAddresses,
        isLoadingAddresses,
        refreshUserAndAddresses,
        saveAddressToServer,
        deliveryFee,
        deliveryEstimate,
        isEstimatingDelivery,
        deliveryEstimateError,
        refreshDeliveryEstimate,
        confirmedOrder,
        setConfirmedOrder,
        resetCheckout,
      }}
    >
      {children}
    </CheckoutContext.Provider>
  );
}

export function useCheckout() {
  const context = useContext(CheckoutContext);
  if (!context) {
    throw new Error("useCheckout must be used within a CheckoutProvider");
  }
  return context;
}
