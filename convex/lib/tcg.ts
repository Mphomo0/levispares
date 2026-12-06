/**
 * The Courier Guy runs on Ship Logic (https://www.shiplogic.com/api-docs).
 * Pure helpers: building request bodies, reading responses and mapping
 * statuses, so they can be tested without the network.
 */

export const TCG_COURIER_NAME = "The Courier Guy";

export type TcgCollection = {
  company: string;
  contactName: string;
  phone: string;
  email: string;
  street: string;
  suburb?: string;
  city: string;
  province: string;
  postalCode: string;
};

export type TcgParcel = { lengthCm: number; widthCm: number; heightCm: number; weightKg: number };

export type DeliveryAddress = {
  name: string;
  street: string;
  suburb?: string;
  city: string;
  province?: string;
  postalCode: string;
  country: string;
  phone?: string;
};

export type ShipmentStatus =
  | "booking" | "booked" | "collected" | "in_transit" | "out_for_delivery"
  | "delivered" | "problem" | "cancelled" | "failed";

function collectionAddress(collection: TcgCollection) {
  return {
    type: "business",
    company: collection.company,
    street_address: collection.street,
    local_area: collection.suburb ?? "",
    city: collection.city,
    zone: collection.province,
    country: "ZA",
    code: collection.postalCode,
  };
}

function deliveryAddress(delivery: Omit<DeliveryAddress, "name" | "phone" | "country">) {
  return {
    type: "residential",
    company: "",
    street_address: delivery.street,
    local_area: delivery.suburb ?? "",
    city: delivery.city,
    zone: delivery.province ?? "",
    country: "ZA",
    code: delivery.postalCode,
  };
}

const parcelBody = (parcels: TcgParcel[]) => parcels.map((p) => ({
  parcel_description: "Vehicle parts",
  submitted_length_cm: p.lengthCm,
  submitted_width_cm: p.widthCm,
  submitted_height_cm: p.heightCm,
  submitted_weight_kg: p.weightKg,
}));

export function buildRatesBody(args: {
  collection: TcgCollection;
  delivery: Omit<DeliveryAddress, "name" | "phone" | "country">;
  parcels: TcgParcel[];
}) {
  return {
    collection_address: collectionAddress(args.collection),
    delivery_address: deliveryAddress(args.delivery),
    parcels: parcelBody(args.parcels),
  };
}

export function buildShipmentBody(args: {
  collection: TcgCollection;
  delivery: DeliveryAddress;
  email: string;
  parcels: TcgParcel[];
  serviceLevelCode: string;
  reference: string;
}) {
  const { collection, delivery } = args;
  return {
    collection_address: collectionAddress(collection),
    collection_contact: {
      name: collection.contactName,
      mobile_number: collection.phone,
      email: collection.email,
    },
    delivery_address: deliveryAddress(delivery),
    delivery_contact: {
      name: delivery.name,
      mobile_number: delivery.phone ?? "",
      email: args.email,
    },
    parcels: parcelBody(args.parcels),
    customer_reference: args.reference,
    service_level_code: args.serviceLevelCode,
    mute_notifications: false,
  };
}

/** Reasons a booking cannot be attempted, in words staff can act on. */
export function bookingProblems(args: {
  collection?: TcgCollection;
  parcels?: TcgParcel[] | null;
  serviceLevelCode?: string;
  delivery?: DeliveryAddress | null;
  email?: string;
}): string[] {
  const problems: string[] = [];
  if (!args.collection) problems.push("the collection address is not set in settings");
  if (!args.parcels?.length) problems.push(`the order's parcels could not be worked out (no default parcel in settings, or more than ${MAX_PARCELS} boxes)`);
  if (!args.serviceLevelCode) problems.push("the service level is not set in settings");
  if (!args.delivery) problems.push("the order has no delivery address");
  else {
    if (!args.delivery.postalCode.trim()) problems.push("the delivery address has no postal code");
    if (!/south africa|^za$/i.test(args.delivery.country.trim())) problems.push("the delivery address is outside South Africa");
  }
  if (!args.email && !args.delivery?.phone) problems.push("the customer has no email or phone number");
  return problems;
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === "object" && x !== null && !Array.isArray(x);
const str = (x: unknown) => (typeof x === "string" && x.trim() ? x.trim() : undefined);
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

/** The parts of a created shipment we keep. Ship Logic's response is read loosely. */
export function parseCreatedShipment(body: unknown) {
  const s = isRecord(body) && isRecord(body.shipment) ? body.shipment : body;
  if (!isRecord(s)) return null;
  const id = num(s.id);
  const short = str(s.short_tracking_reference);
  if (!id || !short) return null;
  return {
    tcgShipmentId: id,
    shortTrackingReference: short,
    trackingReference: str(s.custom_tracking_reference) ?? short,
    serviceLevelCode: str(s.service_level_code),
    charge: num(s.rate),
    tcgStatus: str(s.status),
  };
}

/** The waybill's download link: a bare string or an object holding one. */
export function parseLabelUrl(body: unknown): string | undefined {
  const url = typeof body === "string" ? body : isRecord(body) ? str(body.url) ?? str(body.label_url) ?? str(body.signed_url) : undefined;
  return url && /^https:\/\//.test(url) ? url : undefined;
}

export type TrackingEvent = { id: number; status: string; message?: string; location?: string; occurredAt: number };

/** The shipment status and its shipment-level events from a tracking response or webhook. */
export function parseTracking(body: unknown): { tcgStatus?: string; events: TrackingEvent[] } | null {
  let s: unknown = body;
  if (isRecord(body) && Array.isArray(body.shipments)) s = body.shipments[0];
  if (!isRecord(s)) return null;
  const raw = Array.isArray(s.tracking_events) ? s.tracking_events : [];
  const events: TrackingEvent[] = [];
  for (const e of raw) {
    if (!isRecord(e)) continue;
    const id = num(e.id);
    const status = str(e.status);
    const occurredAt = typeof e.date === "string" ? Date.parse(e.date) : NaN;
    // parcel_id 0 is the shipment itself; other ids are single parcels.
    if (!id || !status || Number.isNaN(occurredAt) || (num(e.parcel_id) ?? 0) !== 0) continue;
    events.push({ id, status, message: str(e.message), location: str(e.location), occurredAt });
  }
  return { tcgStatus: str(s.status), events };
}

/** The tracking reference a webhook payload is about, if any. */
export function webhookReferences(body: unknown): string[] {
  if (!isRecord(body)) return [];
  return [
    body.custom_tracking_reference,
    body.short_tracking_reference,
    body.shipment_tracking_reference,
    body.shipment_custom_tracking_reference,
    body.shipment_short_tracking_reference,
  ].map(str).filter((x): x is string => !!x);
}

const COLLECTED = new Set(["collected", "at-hub", "on-hold", "on-hold-internal", "manifested", "ready-for-dispatch", "returned-to-hub", "inbound-customs-and-vat", "under-query"]);
const IN_TRANSIT = new Set(["in-transit", "at-destination-hub", "delivery-scheduled", "delivery-assigned", "delivery-unassigned", "delivery-rejected"]);
const OUT = new Set(["out-for-delivery", "in-locker", "ready-for-pickup"]);
const DELIVERED = new Set(["delivered", "collected-from-locker", "collected-from-counter"]);
const PROBLEM = new Set(["collection-exception", "collection-failed-attempt", "delivery-exception", "delivery-failed-attempt", "damaged", "returned-to-sender", "undeliverable", "return-to-hub", "collect-and-return-to-hub"]);

/** Our shipment status for a Ship Logic status; undefined leaves it as it is. */
export function mapStatus(tcgStatus: string): ShipmentStatus | undefined {
  if (DELIVERED.has(tcgStatus)) return "delivered";
  if (OUT.has(tcgStatus)) return "out_for_delivery";
  if (IN_TRANSIT.has(tcgStatus)) return "in_transit";
  if (COLLECTED.has(tcgStatus)) return "collected";
  if (PROBLEM.has(tcgStatus)) return "problem";
  if (tcgStatus === "cancelled") return "cancelled";
  if (tcgStatus === "failed") return "failed";
  if (tcgStatus === "submitted" || tcgStatus.startsWith("collection-")) return "booked";
  return undefined;
}

/** Shipments still with the shop: cancelling these reverses the courier charge. */
export const CANCELLABLE: ReadonlySet<ShipmentStatus> = new Set(["booked"]);

/** Shipments that count as a live booking for the order. */
export const ACTIVE: ReadonlySet<ShipmentStatus> = new Set(["booking", "booked", "collected", "in_transit", "out_for_delivery", "delivered", "problem"]);

/** Readable error text from a failed Ship Logic response (JSON or plain text). */
export function errorText(status: number, body: string): string {
  let message = body.trim();
  try {
    const parsed: unknown = JSON.parse(body);
    if (isRecord(parsed)) message = str(parsed.message) ?? str(parsed.error) ?? message;
    else if (typeof parsed === "string") message = parsed;
  } catch {
    // Plain text.
  }
  return `${status}: ${message.slice(0, 300) || "no details"}`;
}

/** Constant-time string comparison for the webhook token. */
export function safeEqual(a: string, b: string) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// ---------------------------------------------------------------------------
// Phase 2: box sizes and live quotes

export type BoxSize = TcgParcel & { itemsPerParcel: number };

/** Most parcels one order may be quoted or booked as. */
export const MAX_PARCELS = 30;

/**
 * The parcels an order ships as: each line packed into its box size
 * (`itemsPerParcel` units to a box), or the default parcel, one unit each,
 * when it has no size. Null when the order would need too many parcels.
 */
export function packParcels(lines: Array<{ quantity: number; size?: BoxSize | null }>, fallback: TcgParcel): TcgParcel[] | null {
  const parcels: TcgParcel[] = [];
  for (const line of lines) {
    const size = line.size;
    const perBox = size ? Math.max(1, Math.floor(size.itemsPerParcel)) : 1;
    const boxes = Math.ceil(line.quantity / perBox);
    if (parcels.length + boxes > MAX_PARCELS) return null;
    const dims = size
      ? { lengthCm: size.lengthCm, widthCm: size.widthCm, heightCm: size.heightCm, weightKg: size.weightKg }
      : { ...fallback };
    for (let i = 0; i < boxes; i++) parcels.push({ ...dims });
  }
  return parcels;
}

export type RateOption = { code: string; name: string; courierPrice: number; deliveryFrom?: string; deliveryTo?: string };

/** Service levels and prices (VAT included) from a Ship Logic rates response, cheapest first. */
export function parseRates(body: unknown): RateOption[] {
  const list = isRecord(body) && Array.isArray(body.rates) ? body.rates : Array.isArray(body) ? body : [];
  const options: RateOption[] = [];
  for (const r of list) {
    if (!isRecord(r)) continue;
    const level = isRecord(r.service_level) ? r.service_level : {};
    const code = str(level.code) ?? str(r.service_level_code);
    const price = num(r.rate);
    if (!code || price === undefined || price < 0) continue;
    if (options.some((o) => o.code === code)) continue;
    options.push({
      code,
      name: str(level.name) ?? code,
      courierPrice: Math.round(price * 100) / 100,
      deliveryFrom: str(level.delivery_date_from),
      deliveryTo: str(level.delivery_date_to),
    });
  }
  return options.sort((a, b) => a.courierPrice - b.courierPrice);
}

/**
 * The service level to book when the customer didn't pick one: the default if the courier
 * offers it for this route, otherwise the cheapest one offered. Falls back to the default
 * when no rates are known.
 */
export function chooseServiceLevel(rates: RateOption[], preferred: string | undefined): string | undefined {
  const wanted = preferred?.trim().toUpperCase();
  const match = wanted ? rates.find((r) => r.code.toUpperCase() === wanted) : undefined;
  return match?.code ?? rates[0]?.code ?? preferred;
}

/** A fixed form of the cart, so a quote can be matched to the order made from it. */
export function itemsKey(items: Array<{ productId: string; quantity: number }>) {
  const merged = new Map<string, number>();
  for (const i of items) merged.set(i.productId, (merged.get(i.productId) ?? 0) + i.quantity);
  return [...merged].sort(([a], [b]) => a.localeCompare(b)).map(([id, q]) => `${id}:${q}`).join(",");
}

export type QuoteAddress = { street: string; suburb?: string; city: string; province?: string; postalCode: string };

/** A fixed form of the delivery address, ignoring case and spacing. */
export function addressKey(a: QuoteAddress) {
  return [a.street, a.suburb ?? "", a.city, a.province ?? "", a.postalCode]
    .map((part) => part.trim().toLowerCase().replace(/\s+/g, " "))
    .join("|");
}
