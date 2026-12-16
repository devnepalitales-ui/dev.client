import { NextRequest, NextResponse } from "next/server";

const DEFAULT_KITCHEN_ADDRESS =
  "7XCC+R9Q Metropolis Aquaris Phase 2, Ghodbunder Rd, near Ace Homes, Kasarvadavali, Thane West, Thane, Maharashtra 400615, India";
const DEFAULT_KITCHEN_PHONE = "917585080407";
const DEFAULT_KITCHEN_NAME = "Nepali Tales Kitchen";

function normalizeBorzoPhone(raw?: string): string {
  const digits = (raw || "").replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) {
    return digits;
  }
  if (digits.length === 10) {
    return `91${digits}`;
  }
  if (digits.length === 11 && digits.startsWith("0")) {
    return `91${digits.slice(1)}`;
  }
  return "919820000001";
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const dropAddress = typeof body?.dropAddress === "string" ? body.dropAddress.trim() : "";

    if (!dropAddress) {
      return NextResponse.json(
        { is_successful: false, errors: ["Destination address is required."] },
        { status: 400 }
      );
    }

    const env = (process.env.BORZO_ENV as "production" | "test") || "production";
    const baseUrl = (
      env === "production"
        ? process.env.BORZO_BASE_URL || "https://robot-in.borzodelivery.com/api/business/1.8"
        : process.env.BORZO_TEST_BASE_URL || "https://robotapitest-in.borzodelivery.com/api/business/1.8"
    ).replace(/\/$/, "");

    const token =
      env === "production"
        ? process.env.BORZO_AUTH_TOKEN || ""
        : process.env.BORZO_TEST_AUTH_TOKEN || "";

    if (!token) {
      return NextResponse.json(
        { is_successful: false, errors: ["Borzo API token is not configured on the server."] },
        { status: 500 }
      );
    }

    const kitchenAddress = process.env.KITCHEN_ADDRESS || DEFAULT_KITCHEN_ADDRESS;
    const kitchenPhone = process.env.KITCHEN_PHONE || DEFAULT_KITCHEN_PHONE;
    const kitchenName = process.env.KITCHEN_NAME || DEFAULT_KITCHEN_NAME;

    const dropPhone = normalizeBorzoPhone(body?.dropPhone);
    const dropName =
      typeof body?.dropName === "string" && body.dropName.trim()
        ? body.dropName.trim()
        : "Customer";
    const totalWeightKg = Math.max(1, Number(body?.totalWeightKg) || 1);

    const payload = {
      type: "standard" as const,
      matter: "Nepali Tales Food Parcel",
      vehicle_type_id: 8, // Motorbike
      total_weight_kg: totalWeightKg,
      points: [
        {
          address: kitchenAddress,
          contact_person: {
            phone: kitchenPhone,
            name: kitchenName,
          },
        },
        {
          address: dropAddress,
          contact_person: {
            phone: dropPhone,
            name: dropName,
          },
        },
      ],
    };

    const response = await fetch(`${baseUrl}/calculate-order`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "X-DV-Auth-Token": token,
      },
      body: JSON.stringify(payload),
    });

    const data = await response.json();

    if (!response.ok || !data?.is_successful || !data?.order) {
      return NextResponse.json(
        {
          is_successful: false,
          errors: data?.errors || ["Unable to calculate delivery cost for this address."],
          parameter_errors: data?.parameter_errors,
        },
        { status: response.ok ? 400 : response.status }
      );
    }

    const order = data.order;
    const dropPoint = order.points?.[1];
    const distanceMeters = dropPoint?.previous_point_driving_distance_meters;
    const distanceKm =
      typeof distanceMeters === "number" && distanceMeters > 0
        ? (distanceMeters / 1000).toFixed(1)
        : null;

    return NextResponse.json({
      is_successful: true,
      estimatedCost: Number(order.payment_amount),
      deliveryFeeAmount: Number(order.delivery_fee_amount),
      weightFeeAmount: Number(order.weight_fee_amount || 0),
      distanceKm,
      env,
    });
  } catch (err: any) {
    return NextResponse.json(
      {
        is_successful: false,
        errors: [err?.message || "Failed to calculate delivery estimate."],
      },
      { status: 500 }
    );
  }
}
