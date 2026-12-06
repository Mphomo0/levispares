import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export default defineSchema({
  // Core tables
  brands: defineTable({
    name: v.string(),
    slug: v.string(),
    logo: v.optional(v.string()),
    imageKitFileId: v.optional(v.string()),
    description: v.optional(v.string()),
    active: v.optional(v.boolean()),
  })
    .index("by_slug", ["slug"])
    .index("by_active", ["active"]),

  models: defineTable({
    brandId: v.id("brands"),
    name: v.string(),
    yearFrom: v.optional(v.number()),
    yearTo: v.optional(v.number()),
    slug: v.string(),
    active: v.optional(v.boolean()),
  })
    .index("by_brandId", ["brandId"])
    .index("by_slug", ["slug"])
    .index("by_active", ["active"]),

  variants: defineTable({
    modelId: v.id("models"),
    variantType: v.union(
      v.literal("GVM"),
      v.literal("Engine"),
      v.literal("Chassis")
    ),
    variantValue: v.string(),
    slug: v.string(),
    active: v.optional(v.boolean()),
  })
    .index("by_modelId", ["modelId"])
    .index("by_slug", ["slug"])
    .index("by_variantType", ["variantType"])
    .index("by_active", ["active"]),

  categories: defineTable({
    parentId: v.optional(v.id("categories")),
    name: v.string(),
    slug: v.string(),
    image: v.optional(v.string()),
    icon: v.optional(v.string()),
    description: v.optional(v.string()),
    active: v.optional(v.boolean()),
    // Box size used for courier quotes when a product has none of its own.
    defaultParcelSizeId: v.optional(v.id("parcelSizes")),
  })
    .index("by_slug", ["slug"])
    .index("by_parentId", ["parentId"])
    .index("by_active", ["active"]),

  products: defineTable({
    brandId: v.id("brands"),
    modelId: v.optional(v.id("models")),
    variantId: v.optional(v.id("variants")),
    categoryId: v.id("categories"),
    sku: v.string(),
    name: v.string(),
    /** Readable URL key, e.g. "isuzu-npr-front-bumper". Set once, then stable. */
    slug: v.optional(v.string()),
    partNumber: v.optional(v.string()),
    description: v.optional(v.string()),
    price: v.number(),
    originalPrice: v.optional(v.number()),
    stockQty: v.optional(v.number()),
    image: v.optional(v.string()),
    specs: v.optional(v.array(v.object({
      label: v.string(),
      value: v.string(),
    }))),
    active: v.optional(v.boolean()),
    totalSold: v.optional(v.number()),
    // Box size for courier quotes; falls back to the category's default.
    parcelSizeId: v.optional(v.id("parcelSizes")),
    // Too big to courier: orders holding it are collected from the shop.
    collectOnly: v.optional(v.boolean()),
  })
    .index("by_brandId", ["brandId"])
    .index("by_modelId", ["modelId"])
    .index("by_variantId", ["variantId"])
    .index("by_categoryId", ["categoryId"])
    .index("by_sku", ["sku"])
    .index("by_slug", ["slug"])
    .index("by_active", ["active"])
    .searchIndex("search_name_description", {
      searchField: "name",
      filterFields: ["description"],
    }),

  productImages: defineTable({
    productId: v.id("products"),
    url: v.string(),
    isPrimary: v.optional(v.boolean()),
    sortOrder: v.optional(v.number()),
  })
    .index("by_productId", ["productId"]),

  // User tables
  users: defineTable({
    clerkId: v.string(),
    email: v.string(),
    name: v.optional(v.string()),
    role: v.string(),
    isActive: v.optional(v.boolean()),
    // True when the customer has asked not to get cart reminder emails.
    cartRemindersOff: v.optional(v.boolean()),
  })
    .index("by_clerkId", ["clerkId"]),

  addresses: defineTable({
    userId: v.id("users"),
    type: v.union(v.literal("shipping"), v.literal("billing")),
    label: v.optional(v.string()),
    name: v.string(),
    street: v.string(),
    // Suburb or local area; couriers need it to find the address.
    suburb: v.optional(v.string()),
    city: v.string(),
    province: v.optional(v.string()),
    postalCode: v.string(),
    country: v.string(),
    phone: v.optional(v.string()),
    isDefault: v.optional(v.boolean()),
  })
    .index("by_userId", ["userId"])
    .index("by_type", ["type"]),

  // Order tables
  orders: defineTable({
    // Unset for guest orders, which carry guestEmail and guestToken instead.
    userId: v.optional(v.id("users")),
    guestEmail: v.optional(v.string()),
    // Unguessable key that lets a guest pay for and view their own order.
    guestToken: v.optional(v.string()),
    shippingAddressId: v.optional(v.id("addresses")),
    billingAddressId: v.optional(v.id("addresses")),
    status: v.union(
      v.literal("pending"),
      v.literal("paid"),
      v.literal("processing"),
      v.literal("shipped"),
      v.literal("delivered"),
      v.literal("cancelled")
    ),
    subtotal: v.number(),
    shipping: v.number(),
    tax: v.number(),
    discount: v.optional(v.number()),
    total: v.number(),
    // The promo code the discount came from, as entered at checkout.
    promotionId: v.optional(v.id("promotions")),
    promoCode: v.optional(v.string()),
    // VAT rate (percent) charged on this order; 0 when VAT was switched off.
    taxRate: v.optional(v.number()),
    // Optional business details the customer gave for their invoice.
    billingCompany: v.optional(v.string()),
    billingVatNumber: v.optional(v.string()),
    // Sequential invoice number, given when the order is paid (e.g. INV-00042).
    invoiceNumber: v.optional(v.string()),
    invoicedAt: v.optional(v.number()),
    // When the order was marked delivered; the return window counts from here.
    deliveredAt: v.optional(v.number()),
    // Rand refunded so far through returns.
    refundedTotal: v.optional(v.number()),
    // Ozow's TransactionId, set when the payment is confirmed.
    paymentReference: v.optional(v.string()),
    // Ozow's id for the latest payment request made for this order.
    paymentRequestId: v.optional(v.string()),
    // Set when the customer is sent to pay, so the order is not reused or cleared.
    paymentStartedAt: v.optional(v.number()),
    // A payment problem staff must look at; never shown to the customer.
    adminAlert: v.optional(v.string()),
    // Who is delivering the order and their reference, set when it is shipped.
    courier: v.optional(v.string()),
    trackingNumber: v.optional(v.string()),
    // "collect" when the customer collects from the shop; unset means delivery.
    deliveryMethod: v.optional(v.union(v.literal("courier"), v.literal("collect"))),
    // The courier service level the customer chose and paid for, e.g. "ECO".
    shippingServiceLevel: v.optional(v.string()),
    shippingServiceName: v.optional(v.string()),
    // Orders paid through PayPal before the switch to Ozow.
    paypalOrderId: v.optional(v.string()),
    notes: v.optional(v.string()),
    // True while this order's items are deducted from product stock.
    stockDeducted: v.optional(v.boolean()),
    // Legacy: rand per US$1 for orders paid through PayPal.
    exchangeRate: v.optional(v.number()),
    // Delivery details as they were when the order was placed, so later edits
    // or deletions of the saved address cannot change where it is sent.
    shippingSnapshot: v.optional(v.object({
      name: v.string(),
      street: v.string(),
      suburb: v.optional(v.string()),
      city: v.string(),
      province: v.optional(v.string()),
      postalCode: v.string(),
      country: v.string(),
      phone: v.optional(v.string()),
    })),
  })
    .index("by_userId", ["userId"])
    .index("by_status", ["status"])
    .index("by_guestEmail", ["guestEmail"]),

  // A customer's request to send parts back for a refund.
  returns: defineTable({
    orderId: v.id("orders"),
    items: v.array(v.object({
      productId: v.id("products"),
      name: v.string(),
      price: v.number(),
      quantity: v.number(),
    })),
    reason: v.union(
      v.literal("wrong_part"),
      v.literal("damaged"),
      v.literal("not_needed"),
      v.literal("other")
    ),
    details: v.optional(v.string()),
    status: v.union(
      v.literal("requested"),
      v.literal("approved"),
      v.literal("rejected"),
      v.literal("refunded")
    ),
    // Note from the shop to the customer, e.g. why a return was turned down.
    adminNote: v.optional(v.string()),
    decidedAt: v.optional(v.number()),
    refundAmount: v.optional(v.number()),
    refundedAt: v.optional(v.number()),
    // Legacy: set when the refund went back through PayPal.
    paypalRefundId: v.optional(v.string()),
  })
    .index("by_orderId", ["orderId"])
    .index("by_status", ["status"]),

  orderItems: defineTable({
    orderId: v.id("orders"),
    productId: v.id("products"),
    name: v.string(),
    partNumber: v.optional(v.string()),
    sku: v.string(),
    price: v.number(),
    quantity: v.number(),
    total: v.number(),
  })
    .index("by_orderId", ["orderId"])
    .index("by_productId", ["productId"]),

  // A signed-in customer's cart, kept in step with the browser so a reminder
  // email can be sent when it is left behind.
  carts: defineTable({
    userId: v.id("users"),
    items: v.array(v.object({
      productId: v.id("products"),
      quantity: v.number(),
    })),
    // When the items last changed.
    updatedAt: v.number(),
    // Unguessable key for the "return to your cart" and unsubscribe links.
    token: v.string(),
    // When the last reminder email was sent for this cart.
    remindedAt: v.optional(v.number()),
    // When an order was paid after a reminder was sent.
    recoveredAt: v.optional(v.number()),
  })
    .index("by_userId", ["userId"])
    .index("by_token", ["token"])
    .index("by_updatedAt", ["updatedAt"]),

  // "Email me when it's back in stock" sign-ups.
  stockAlerts: defineTable({
    productId: v.id("products"),
    email: v.string(),
    // When the back-in-stock email went out; unset while still waiting.
    notifiedAt: v.optional(v.number()),
  })
    .index("by_productId", ["productId"])
    .index("by_notifiedAt", ["notifiedAt"]),

  // Wishlist tables
  wishlists: defineTable({
    userId: v.id("users"),
    name: v.string(),
    isPublic: v.optional(v.boolean()),
  })
    .index("by_userId", ["userId"]),

  wishlistItems: defineTable({
    wishlistId: v.id("wishlists"),
    productId: v.id("products"),
  })
    .index("by_wishlistId", ["wishlistId"])
    .index("by_productId", ["productId"]),

  // Review tables
  reviews: defineTable({
    productId: v.id("products"),
    userId: v.id("users"),
    rating: v.number(),
    title: v.optional(v.string()),
    comment: v.optional(v.string()),
    verifiedPurchase: v.optional(v.boolean()),
  })
    .index("by_productId", ["productId"])
    .index("by_userId", ["userId"]),

  // Promotion tables
  promotions: defineTable({
    code: v.optional(v.string()),
    name: v.string(),
    type: v.union(
      v.literal("percentage"),
      v.literal("fixed"),
      v.literal("bogo")
    ),
    value: v.number(),
    minOrderValue: v.optional(v.number()),
    maxUses: v.optional(v.number()),
    usedCount: v.optional(v.number()),
    startsAt: v.optional(v.number()),
    expiresAt: v.optional(v.number()),
    active: v.optional(v.boolean()),
    // When set, the code only discounts this product, not the whole order.
    productId: v.optional(v.id("products")),
  })
    .index("by_code", ["code"])
    .index("by_active", ["active"]),

  promotionProducts: defineTable({
    promotionId: v.id("promotions"),
    productId: v.optional(v.id("products")),
    categoryId: v.optional(v.id("categories")),
  })
    .index("by_promotionId", ["promotionId"])
    .index("by_productId", ["productId"])
    .index("by_categoryId", ["categoryId"]),

  // Counts requests to the public forms so they cannot be flooded.
  rateLimits: defineTable({
    key: v.string(),
    windowStart: v.number(),
    count: v.number(),
  })
    .index("by_key", ["key"]),

  // Settings table
  storeSettings: defineTable({
    key: v.string(),
    taxEnabled: v.optional(v.boolean()),
    taxRate: v.optional(v.number()),
    shippingRate: v.optional(v.number()),
    // Legacy: was used to convert totals for PayPal.
    zarPerUsd: v.optional(v.number()),
    statsYearsBusiness: v.optional(v.string()),
    statsPartsStock: v.optional(v.string()),
    statsHappyCustomers: v.optional(v.string()),
    statsSatisfactionRate: v.optional(v.string()),
    // Seller details printed on invoices.
    businessName: v.optional(v.string()),
    businessAddress: v.optional(v.string()),
    businessPhone: v.optional(v.string()),
    businessEmail: v.optional(v.string()),
    vatNumber: v.optional(v.string()),
    registrationNumber: v.optional(v.string()),
    // Last invoice number handed out.
    invoiceCounter: v.optional(v.number()),
    // The Courier Guy: when on, paid orders are booked with them automatically.
    tcgEnabled: v.optional(v.boolean()),
    // Ship Logic service level code used for every booking, e.g. "ECO".
    tcgServiceLevel: v.optional(v.string()),
    // Where the driver collects parcels, and who they ask for.
    tcgCollection: v.optional(v.object({
      company: v.string(),
      contactName: v.string(),
      phone: v.string(),
      email: v.string(),
      street: v.string(),
      suburb: v.optional(v.string()),
      city: v.string(),
      province: v.string(),
      postalCode: v.string(),
    })),
    // Live courier quotes at checkout instead of the flat shippingRate.
    tcgLiveQuotes: v.optional(v.boolean()),
    // Rand added to every courier quote, e.g. for packaging.
    tcgMarkup: v.optional(v.number()),
    // The parcel used for products with no box size, and in Phase 1 bookings.
    tcgParcel: v.optional(v.object({
      lengthCm: v.number(),
      widthCm: v.number(),
      heightCm: v.number(),
      weightKg: v.number(),
    })),
  })
    .index("by_key", ["key"]),

  // A booking with The Courier Guy (Ship Logic) for an order.
  shipments: defineTable({
    orderId: v.id("orders"),
    status: v.union(
      v.literal("booking"),
      v.literal("booked"),
      v.literal("collected"),
      v.literal("in_transit"),
      v.literal("out_for_delivery"),
      v.literal("delivered"),
      v.literal("problem"),
      v.literal("cancelled"),
      v.literal("failed")
    ),
    // Ship Logic's id for the shipment; the waybill is fetched with it.
    tcgShipmentId: v.optional(v.number()),
    // Short reference for the API; the custom one is printed on the waybill.
    shortTrackingReference: v.optional(v.string()),
    trackingReference: v.optional(v.string()),
    serviceLevelCode: v.optional(v.string()),
    // Ship Logic's own status word, e.g. "at-hub".
    tcgStatus: v.optional(v.string()),
    // Rand the courier charged, when it says.
    charge: v.optional(v.number()),
    waybillStorageId: v.optional(v.id("_storage")),
    error: v.optional(v.string()),
    lastEventAt: v.optional(v.number()),
  })
    .index("by_orderId", ["orderId"])
    .index("by_trackingReference", ["trackingReference"])
    .index("by_shortTrackingReference", ["shortTrackingReference"]),

  // Tracking events for a shipment, as reported by the courier.
  shipmentEvents: defineTable({
    shipmentId: v.id("shipments"),
    // Ship Logic's event id, so an event seen twice is stored once.
    tcgEventId: v.number(),
    status: v.string(),
    message: v.optional(v.string()),
    location: v.optional(v.string()),
    occurredAt: v.number(),
  })
    .index("by_shipmentId", ["shipmentId"])
    .index("by_shipment_event", ["shipmentId", "tcgEventId"]),

  // Standard boxes parts are shipped in, for courier quotes.
  parcelSizes: defineTable({
    name: v.string(),
    lengthCm: v.number(),
    widthCm: v.number(),
    heightCm: v.number(),
    // Typical packed weight of one box.
    weightKg: v.number(),
    // How many units of a part fit in one box.
    itemsPerParcel: v.number(),
    sortOrder: v.number(),
  }),

  // A courier quote shown at checkout. The order is priced from it, so the
  // browser never sends a shipping price.
  shippingQuotes: defineTable({
    // What was quoted: the cart and the delivery address, in a fixed form.
    itemsKey: v.string(),
    addressKey: v.string(),
    options: v.array(v.object({
      code: v.string(),
      name: v.string(),
      // What the customer pays (courier price plus markup), rand.
      price: v.number(),
      courierPrice: v.number(),
      deliveryFrom: v.optional(v.string()),
      deliveryTo: v.optional(v.string()),
    })),
    expiresAt: v.number(),
  }).index("by_expiresAt", ["expiresAt"]),
});
