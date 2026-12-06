import { v, ConvexError } from "convex/values";
import { internalAction, internalMutation, internalQuery, mutation, query, MutationCtx, QueryCtx } from "./_generated/server";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { isAdmin, requireAdmin } from "./lib/auth";
import { canAccessOrder } from "./lib/orderAccess";
import {
  ACTIVE,
  CANCELLABLE,
  TCG_COURIER_NAME,
  bookingProblems,
  buildShipmentBody,
  errorText,
  mapStatus,
  parseCreatedShipment,
  parseLabelUrl,
  parseTracking,
  type ShipmentStatus,
} from "./lib/tcg";

// ---------------------------------------------------------------------------
// Talking to Ship Logic

function apiConfig() {
  const key = process.env.TCG_API_KEY;
  const base = process.env.TCG_API_BASE;
  if (!key || !base) throw new Error("The Courier Guy is not set up: TCG_API_KEY and TCG_API_BASE are needed");
  return { key, base: base.replace(/\/+$/, "") };
}

type TcgResult = { ok: true; body: unknown } | { ok: false; error: string };

async function tcgRequest(path: string, init: { method: "GET" | "POST"; body?: unknown }): Promise<TcgResult> {
  const { key, base } = apiConfig();
  let response: Response;
  try {
    response = await fetch(`${base}${path}`, {
      method: init.method,
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", Accept: "application/json" },
      body: init.body === undefined ? undefined : JSON.stringify(init.body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    return { ok: false, error: `could not reach The Courier Guy (${err instanceof Error ? err.message : String(err)})` };
  }
  const text = await response.text();
  if (!response.ok) return { ok: false, error: errorText(response.status, text) };
  try {
    return { ok: true, body: text ? JSON.parse(text) : null };
  } catch {
    return { ok: true, body: text };
  }
}

// ---------------------------------------------------------------------------
// Settings

async function readSettings(ctx: { db: QueryCtx["db"] }) {
  return ctx.db
    .query("storeSettings")
    .withIndex("by_key", (q) => q.eq("key", "global"))
    .first();
}

const collectionValidator = v.object({
  company: v.string(),
  contactName: v.string(),
  phone: v.string(),
  email: v.string(),
  street: v.string(),
  suburb: v.optional(v.string()),
  city: v.string(),
  province: v.string(),
  postalCode: v.string(),
});

const parcelValidator = v.object({
  lengthCm: v.number(),
  widthCm: v.number(),
  heightCm: v.number(),
  weightKg: v.number(),
});

export const getSettings = query({
  args: {},
  handler: async (ctx) => {
    if (!(await isAdmin(ctx))) return null;
    const s = await readSettings(ctx);
    return {
      enabled: s?.tcgEnabled ?? false,
      serviceLevel: s?.tcgServiceLevel ?? "ECO",
      collection: s?.tcgCollection ?? null,
      parcel: s?.tcgParcel ?? null,
      // Whether the server side is ready, without revealing the values.
      apiConfigured: Boolean(process.env.TCG_API_KEY && process.env.TCG_API_BASE),
      webhookConfigured: Boolean(process.env.TCG_WEBHOOK_SECRET),
    };
  },
});

export const updateSettings = mutation({
  args: {
    enabled: v.boolean(),
    serviceLevel: v.string(),
    collection: collectionValidator,
    parcel: parcelValidator,
  },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const collection = Object.fromEntries(
      Object.entries(args.collection).map(([k, val]) => [k, typeof val === "string" ? val.trim() : val]),
    ) as typeof args.collection;
    const serviceLevel = args.serviceLevel.trim().toUpperCase();

    if (args.enabled) {
      const missing = (["company", "contactName", "phone", "email", "street", "city", "province", "postalCode"] as const)
        .filter((k) => !collection[k]);
      if (missing.length) throw new ConvexError("Fill in the whole collection address and contact before switching The Courier Guy on");
      if (!serviceLevel) throw new ConvexError("Choose a service level");
    }
    if (!/^[A-Z0-9_-]{0,20}$/.test(serviceLevel)) throw new ConvexError("The service level code looks wrong");
    const p = args.parcel;
    if (![p.lengthCm, p.widthCm, p.heightCm, p.weightKg].every((n) => Number.isFinite(n) && n > 0 && n <= 500)) {
      throw new ConvexError("Parcel sizes must be numbers above 0");
    }

    const patch = { tcgEnabled: args.enabled, tcgServiceLevel: serviceLevel, tcgCollection: collection, tcgParcel: p };
    const existing = await readSettings(ctx);
    if (existing) await ctx.db.patch(existing._id, patch);
    else await ctx.db.insert("storeSettings", { key: "global", ...patch });
  },
});

// ---------------------------------------------------------------------------
// Hooks called from orders.ts

/** Called when an order is paid: books it with the courier if switched on. */
export async function scheduleBookingIfEnabled(ctx: MutationCtx, orderId: Id<"orders">) {
  const settings = await readSettings(ctx);
  if (!settings?.tcgEnabled) return;
  await ctx.scheduler.runAfter(0, internal.courier.bookShipment, { orderId });
}

/** Called when staff cancel an order: cancels the booking if the parcel is still with the shop. */
export async function cancelShipmentForOrder(ctx: MutationCtx, orderId: Id<"orders">) {
  const shipment = await activeShipment(ctx, orderId);
  if (!shipment) return;
  if (CANCELLABLE.has(shipment.status)) {
    await ctx.scheduler.runAfter(0, internal.courier.cancelShipment, { shipmentId: shipment._id });
  } else if (shipment.status === "booking") {
    await ctx.db.patch(shipment._id, { error: "Order cancelled while booking; check the courier portal" });
  } else {
    await alertOrder(ctx, orderId, `The order was cancelled but the courier already has the parcel (${shipment.trackingReference ?? "no reference"}). Contact The Courier Guy to return it.`);
  }
}

async function activeShipment(ctx: { db: QueryCtx["db"] }, orderId: Id<"orders">) {
  const all = await ctx.db
    .query("shipments")
    .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
    .collect();
  return all.reverse().find((s) => ACTIVE.has(s.status)) ?? null;
}

async function alertOrder(ctx: MutationCtx, orderId: Id<"orders">, message: string) {
  const order = await ctx.db.get(orderId);
  if (!order) return;
  const adminAlert = order.adminAlert ? `${order.adminAlert}\n${message}` : message;
  await ctx.db.patch(orderId, { adminAlert });
}

// ---------------------------------------------------------------------------
// Booking

export const claimBooking = internalMutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const settings = await readSettings(ctx);
    if (!settings?.tcgEnabled) return null;
    const order = await ctx.db.get(args.orderId);
    if (!order || order.status === "pending" || order.status === "cancelled") return null;
    if (await activeShipment(ctx, args.orderId)) return null;
    return await ctx.db.insert("shipments", { orderId: args.orderId, status: "booking" });
  },
});

export const bookingContext = internalQuery({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (!order) return null;
    const settings = await readSettings(ctx);
    const saved = !order.shippingSnapshot && order.shippingAddressId ? await ctx.db.get(order.shippingAddressId) : null;
    const delivery = order.shippingSnapshot ?? (saved ? {
      name: saved.name, street: saved.street, suburb: saved.suburb, city: saved.city, province: saved.province,
      postalCode: saved.postalCode, country: saved.country, phone: saved.phone,
    } : null);
    const user = order.userId ? await ctx.db.get(order.userId) : null;
    return {
      delivery,
      email: user?.email ?? order.guestEmail,
      reference: order.invoiceNumber ?? order._id.slice(-8).toUpperCase(),
      collection: settings?.tcgCollection,
      parcel: settings?.tcgParcel,
      serviceLevelCode: settings?.tcgServiceLevel,
    };
  },
});

export const bookShipment = internalAction({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    const shipmentId = await ctx.runMutation(internal.courier.claimBooking, { orderId: args.orderId });
    if (!shipmentId) return;

    const c = await ctx.runQuery(internal.courier.bookingContext, { orderId: args.orderId });
    const problems = c ? bookingProblems(c) : ["the order was not found"];
    if (problems.length || !c?.collection || !c.parcel || !c.serviceLevelCode || !c.delivery) {
      await ctx.runMutation(internal.courier.recordFailed, { shipmentId, error: `Not booked: ${problems.join("; ")}` });
      return;
    }

    let created;
    try {
      const result = await tcgRequest("/shipments", {
        method: "POST",
        body: buildShipmentBody({
          collection: c.collection,
          delivery: c.delivery,
          email: c.email ?? "",
          parcel: c.parcel,
          serviceLevelCode: c.serviceLevelCode,
          reference: c.reference,
        }),
      });
      if (!result.ok) throw new Error(result.error);
      created = parseCreatedShipment(result.body);
      if (!created) throw new Error("the response had no shipment id or tracking reference; check the courier portal before re-booking");
    } catch (err) {
      await ctx.runMutation(internal.courier.recordFailed, {
        shipmentId,
        error: `Booking failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    await ctx.runMutation(internal.courier.recordBooked, { shipmentId, ...created });
    await ctx.runAction(internal.courier.fetchWaybill, { shipmentId });
  },
});

const MAX_WAYBILL_BYTES = 5 * 1024 * 1024;

/** Downloads the waybill PDF into storage; the courier's own link expires. */
export const fetchWaybill = internalAction({
  args: { shipmentId: v.id("shipments") },
  handler: async (ctx, args) => {
    const shipment = await ctx.runQuery(internal.courier.getShipment, { shipmentId: args.shipmentId });
    if (!shipment?.tcgShipmentId) return;
    try {
      const result = await tcgRequest(`/shipments/label?id=${shipment.tcgShipmentId}`, { method: "GET" });
      if (!result.ok) throw new Error(result.error);
      const url = parseLabelUrl(result.body);
      if (!url) throw new Error("no download link in the response");
      const pdf = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (!pdf.ok) throw new Error(`download failed (${pdf.status})`);
      const blob = await pdf.blob();
      if (blob.size === 0 || blob.size > MAX_WAYBILL_BYTES) throw new Error("the waybill file was empty or too large");
      const storageId = await ctx.storage.store(new Blob([await blob.arrayBuffer()], { type: "application/pdf" }));
      await ctx.runMutation(internal.courier.recordWaybill, { shipmentId: args.shipmentId, storageId });
    } catch (err) {
      await ctx.runMutation(internal.courier.recordError, {
        shipmentId: args.shipmentId,
        error: `Waybill not saved: ${err instanceof Error ? err.message : String(err)}. Use "Get waybill" to try again.`,
      });
    }
  },
});

export const getShipment = internalQuery({
  args: { shipmentId: v.id("shipments") },
  handler: async (ctx, args) => ctx.db.get(args.shipmentId),
});

export const recordBooked = internalMutation({
  args: {
    shipmentId: v.id("shipments"),
    tcgShipmentId: v.number(),
    shortTrackingReference: v.string(),
    trackingReference: v.string(),
    serviceLevelCode: v.optional(v.string()),
    charge: v.optional(v.number()),
    tcgStatus: v.optional(v.string()),
  },
  handler: async (ctx, { shipmentId, ...fields }) => {
    const shipment = await ctx.db.get(shipmentId);
    if (!shipment) return;
    await ctx.db.patch(shipmentId, { ...fields, status: "booked", error: undefined });
    const order = await ctx.db.get(shipment.orderId);
    if (!order) return;
    await ctx.db.patch(order._id, {
      courier: TCG_COURIER_NAME,
      trackingNumber: fields.trackingReference,
      ...(order.status === "paid" && { status: "processing" as const }),
    });
    // Booked against an order cancelled meanwhile: undo the booking.
    if (order.status === "cancelled") {
      await ctx.scheduler.runAfter(0, internal.courier.cancelShipment, { shipmentId });
    }
  },
});

export const recordWaybill = internalMutation({
  args: { shipmentId: v.id("shipments"), storageId: v.id("_storage") },
  handler: async (ctx, args) => {
    const shipment = await ctx.db.get(args.shipmentId);
    if (!shipment) return;
    if (shipment.waybillStorageId) await ctx.storage.delete(shipment.waybillStorageId);
    await ctx.db.patch(args.shipmentId, { waybillStorageId: args.storageId, error: undefined });
  },
});

export const recordError = internalMutation({
  args: { shipmentId: v.id("shipments"), error: v.string() },
  handler: async (ctx, args) => {
    await ctx.db.patch(args.shipmentId, { error: args.error });
  },
});

export const recordFailed = internalMutation({
  args: { shipmentId: v.id("shipments"), error: v.string() },
  handler: async (ctx, args) => {
    const shipment = await ctx.db.get(args.shipmentId);
    if (!shipment) return;
    await ctx.db.patch(args.shipmentId, { status: "failed", error: args.error });
    await alertOrder(ctx, shipment.orderId, `Courier: ${args.error}`);
  },
});

// ---------------------------------------------------------------------------
// Cancelling

export const cancelShipment = internalAction({
  args: { shipmentId: v.id("shipments") },
  handler: async (ctx, args) => {
    const shipment = await ctx.runQuery(internal.courier.getShipment, { shipmentId: args.shipmentId });
    if (!shipment?.shortTrackingReference || !CANCELLABLE.has(shipment.status)) return;
    const result = await tcgRequest("/shipments/cancel", {
      method: "POST",
      body: { tracking_reference: shipment.shortTrackingReference },
    });
    if (result.ok) {
      await ctx.runMutation(internal.courier.recordCancelled, { shipmentId: args.shipmentId });
    } else {
      await ctx.runMutation(internal.courier.recordCancelFailed, { shipmentId: args.shipmentId, error: result.error });
    }
  },
});

export const recordCancelled = internalMutation({
  args: { shipmentId: v.id("shipments") },
  handler: async (ctx, args) => {
    const shipment = await ctx.db.get(args.shipmentId);
    if (!shipment) return;
    await ctx.db.patch(args.shipmentId, { status: "cancelled", error: undefined });
    await clearOrderTracking(ctx, shipment);
  },
});

/** A cancelled booking was never sent: take its courier and tracking number off the order. */
async function clearOrderTracking(ctx: MutationCtx, shipment: Doc<"shipments">) {
  const order = await ctx.db.get(shipment.orderId);
  if (!order || order.courier !== TCG_COURIER_NAME || order.trackingNumber !== shipment.trackingReference) return;
  await ctx.db.patch(order._id, { courier: undefined, trackingNumber: undefined });
}

export const recordCancelFailed = internalMutation({
  args: { shipmentId: v.id("shipments"), error: v.string() },
  handler: async (ctx, args) => {
    const shipment = await ctx.db.get(args.shipmentId);
    if (!shipment) return;
    await ctx.db.patch(args.shipmentId, { error: `Cancel failed: ${args.error}` });
    await alertOrder(ctx, shipment.orderId, `Courier: the booking ${shipment.trackingReference ?? ""} could not be cancelled (${args.error}). Cancel it in the courier portal.`);
  },
});

// ---------------------------------------------------------------------------
// Tracking

export const refreshTracking = internalAction({
  args: { shipmentId: v.id("shipments") },
  handler: async (ctx, args) => {
    const shipment = await ctx.runQuery(internal.courier.getShipment, { shipmentId: args.shipmentId });
    const ref = shipment?.shortTrackingReference;
    if (!ref) return;
    const result = await tcgRequest(`/tracking/shipments?tracking_reference=${encodeURIComponent(ref)}`, { method: "GET" });
    if (!result.ok) {
      await ctx.runMutation(internal.courier.recordError, { shipmentId: args.shipmentId, error: `Tracking failed: ${result.error}` });
      return;
    }
    const tracking = parseTracking(result.body);
    if (!tracking) return;
    await ctx.runMutation(internal.courier.applyTracking, {
      shipmentId: args.shipmentId,
      tcgStatus: tracking.tcgStatus,
      events: tracking.events.map((e) => ({ tcgEventId: e.id, status: e.status, message: e.message, location: e.location, occurredAt: e.occurredAt })),
    });
  },
});

const IN_HAND: ReadonlySet<ShipmentStatus> = new Set(["collected", "in_transit", "out_for_delivery"]);

export const applyTracking = internalMutation({
  args: {
    shipmentId: v.id("shipments"),
    tcgStatus: v.optional(v.string()),
    events: v.array(v.object({
      tcgEventId: v.number(),
      status: v.string(),
      message: v.optional(v.string()),
      location: v.optional(v.string()),
      occurredAt: v.number(),
    })),
  },
  handler: async (ctx, args) => {
    const shipment = await ctx.db.get(args.shipmentId);
    if (!shipment) return;

    let lastEventAt = shipment.lastEventAt;
    for (const e of args.events) {
      const seen = await ctx.db
        .query("shipmentEvents")
        .withIndex("by_shipment_event", (q) => q.eq("shipmentId", args.shipmentId).eq("tcgEventId", e.tcgEventId))
        .first();
      if (!seen) await ctx.db.insert("shipmentEvents", { shipmentId: args.shipmentId, ...e });
      if (!lastEventAt || e.occurredAt > lastEventAt) lastEventAt = e.occurredAt;
    }

    const latest = args.tcgStatus ?? [...args.events].sort((a, b) => b.occurredAt - a.occurredAt)[0]?.status;
    const status = (latest && mapStatus(latest)) || shipment.status;
    await ctx.db.patch(args.shipmentId, { status, tcgStatus: latest ?? shipment.tcgStatus, lastEventAt });
    // Cancelled in the courier portal rather than from the order.
    if (status === "cancelled" && shipment.status !== "cancelled") await clearOrderTracking(ctx, shipment);

    // Move the order along with the parcel, and tell the customer.
    const order = await ctx.db.get(shipment.orderId);
    if (!order || order.status === "cancelled" || order.status === "pending") return;
    if (status === "delivered" && order.status !== "delivered") {
      await ctx.db.patch(order._id, { status: "delivered", deliveredAt: Date.now() });
      await ctx.scheduler.runAfter(0, internal.orderEmails.send, { orderId: order._id, kind: "delivered" });
    } else if (IN_HAND.has(status) && (order.status === "paid" || order.status === "processing")) {
      await ctx.db.patch(order._id, { status: "shipped" });
      await ctx.scheduler.runAfter(0, internal.orderEmails.send, { orderId: order._id, kind: "shipped" });
    }
  },
});

/** A webhook named these references: refresh the matching shipments from the API. */
export const webhookHint = internalMutation({
  args: { references: v.array(v.string()) },
  handler: async (ctx, args) => {
    const found = new Map<Id<"shipments">, Doc<"shipments">>();
    for (const ref of args.references.slice(0, 5)) {
      const byCustom = await ctx.db.query("shipments").withIndex("by_trackingReference", (q) => q.eq("trackingReference", ref)).first();
      const byShort = byCustom ?? await ctx.db.query("shipments").withIndex("by_shortTrackingReference", (q) => q.eq("shortTrackingReference", ref)).first();
      if (byShort) found.set(byShort._id, byShort);
    }
    for (const shipment of found.values()) {
      await ctx.scheduler.runAfter(0, internal.courier.refreshTracking, { shipmentId: shipment._id });
    }
    return found.size;
  },
});

// ---------------------------------------------------------------------------
// Staff actions

export const rebook = mutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const settings = await readSettings(ctx);
    if (!settings?.tcgEnabled) throw new ConvexError("Switch The Courier Guy on in settings first");
    const order = await ctx.db.get(args.orderId);
    if (!order || order.status === "pending" || order.status === "cancelled") throw new ConvexError("Only paid orders can be booked");
    if (await activeShipment(ctx, args.orderId)) throw new ConvexError("This order already has a courier booking");
    await ctx.scheduler.runAfter(0, internal.courier.bookShipment, { orderId: args.orderId });
  },
});

export const cancel = mutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const shipment = await activeShipment(ctx, args.orderId);
    if (!shipment || !CANCELLABLE.has(shipment.status)) throw new ConvexError("Only a booking the driver has not collected can be cancelled");
    await ctx.scheduler.runAfter(0, internal.courier.cancelShipment, { shipmentId: shipment._id });
  },
});

export const refresh = mutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const shipment = await activeShipment(ctx, args.orderId);
    if (!shipment?.shortTrackingReference) throw new ConvexError("This order has no courier booking");
    await ctx.scheduler.runAfter(0, internal.courier.refreshTracking, { shipmentId: shipment._id });
  },
});

export const retryWaybill = mutation({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    await requireAdmin(ctx);
    const shipment = await activeShipment(ctx, args.orderId);
    if (!shipment?.tcgShipmentId) throw new ConvexError("This order has no courier booking");
    await ctx.scheduler.runAfter(0, internal.courier.fetchWaybill, { shipmentId: shipment._id });
  },
});

// ---------------------------------------------------------------------------
// Reading

async function eventsFor(ctx: { db: QueryCtx["db"] }, shipmentId: Id<"shipments">) {
  const events = await ctx.db
    .query("shipmentEvents")
    .withIndex("by_shipmentId", (q) => q.eq("shipmentId", shipmentId))
    .collect();
  return events
    .sort((a, b) => b.occurredAt - a.occurredAt)
    .map((e) => ({ status: e.status, message: e.message, location: e.location, occurredAt: e.occurredAt }));
}

/** The order's latest courier booking, for staff. */
export const forOrder = query({
  args: { orderId: v.id("orders") },
  handler: async (ctx, args) => {
    if (!(await isAdmin(ctx))) return null;
    const settings = await readSettings(ctx);
    const all = await ctx.db
      .query("shipments")
      .withIndex("by_orderId", (q) => q.eq("orderId", args.orderId))
      .collect();
    const shipment = all[all.length - 1];
    return {
      enabled: settings?.tcgEnabled ?? false,
      shipment: shipment ? {
        status: shipment.status,
        tcgStatus: shipment.tcgStatus,
        trackingReference: shipment.trackingReference,
        serviceLevelCode: shipment.serviceLevelCode,
        charge: shipment.charge,
        error: shipment.error,
        hasWaybill: Boolean(shipment.waybillStorageId),
        waybillUrl: shipment.waybillStorageId ? await ctx.storage.getUrl(shipment.waybillStorageId) : null,
        canCancel: CANCELLABLE.has(shipment.status),
        events: await eventsFor(ctx, shipment._id),
      } : null,
    };
  },
});

/** Tracking the customer may see: no charges, errors or waybills. */
export const trackingForCustomer = query({
  args: { orderId: v.id("orders"), guestToken: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (!order || !(await canAccessOrder(ctx, order, args.guestToken))) return null;
    const shipment = await activeShipment(ctx, args.orderId);
    if (!shipment?.trackingReference) return null;
    return {
      courier: TCG_COURIER_NAME,
      status: shipment.status,
      trackingReference: shipment.trackingReference,
      events: await eventsFor(ctx, shipment._id),
    };
  },
});
