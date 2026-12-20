import type { Metadata } from "next";
import { siteConfig } from "@/config/site";
import { PhonePeTestClient } from "@/components/phonepe/PhonePeTestClient";

export const metadata: Metadata = {
  title: `PhonePe ₹1 QR Test | ${siteConfig.name}`,
  description:
    "Internal PhonePe Standard Checkout v2 ₹1 QR payment, webhook, and instant refund verification page.",
  robots: {
    index: false,
    follow: false,
  },
};

export default function PhonePeTestPage() {
  return <PhonePeTestClient />;
}
