import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { asAdmin, asUser, seed, setup, type T } from './helpers'
import {
  buildShipmentBody,
  errorText,
  mapStatus,
  parseCreatedShipment,
  parseLabelUrl,
  chooseServiceLevel,
  parseTracking,
  webhookReferences,
} from '../../convex/lib/tcg'

const secret = { serverSecret: 'test-secret' }

const collection = {
  company: "Levi's Spares", contactName: 'Levi', phone: '0127703389', email: 'info@example.com',
  street: '5 Workshop Road', suburb: 'Silverton', city: 'Pretoria', province: 'Gauteng', postalCode: '0184',
}
const parcel = { lengthCm: 40, widthCm: 30, heightCm: 20, weightKg: 5 }

async function enableCourier(t: T, enabled = true) {
  await asAdmin(t).mutation(api.courier.updateSettings, { enabled, serviceLevel: 'eco', collection, parcel })
}

async function paidOrder(t: T, s: Awaited<ReturnType<typeof seed>>) {
  const { orderId } = await asUser(t, 'user_a').mutation(api.orders.create, {
    items: [{ productId: s.p1, quantity: 1 }], shippingAddressId: s.addrA,
  })
  await t.mutation(api.orders.markPaid, { id: orderId, paymentReference: 'OZ-1', ...secret })
  return orderId
}

const scheduledNames = (t: T) =>
  t.run(async (ctx) => (await ctx.db.system.query('_scheduled_functions').collect()).map((f) => f.name))

const shipmentsFor = (t: T, orderId: Id<'orders'>) =>
  t.run((ctx) => ctx.db.query('shipments').withIndex('by_orderId', (q) => q.eq('orderId', orderId)).collect())

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

/** A fake Ship Logic: books, hands out a waybill link and serves the PDF. */
function fakeShipLogic(overrides: { create?: () => Response; rates?: () => Response } = {}) {
  const calls: Array<{ url: string; method: string; body?: unknown }> = []
  const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined })
    if (url.endsWith('/shipments') && init?.method === 'POST') {
      return overrides.create?.() ?? json({ id: 14135, short_tracking_reference: 'G9G', custom_tracking_reference: 'TCG-G9G', rate: 98.5, service_level_code: 'ECO', status: 'submitted' })
    }
    if (url.endsWith('/rates') && overrides.rates) return overrides.rates()
    if (url.includes('/shipments/label')) return json({ url: 'https://files.example.com/label.pdf' })
    if (url === 'https://files.example.com/label.pdf') return new Response(new Blob(['%PDF-1.4 test'], { type: 'application/pdf' }))
    if (url.includes('/shipments/cancel')) return json({})
    if (url.includes('/tracking/shipments')) {
      return json({ shipments: [{ status: 'delivered', tracking_events: [
        { id: 3, parcel_id: 0, status: 'delivered', message: 'POD file(s) captured', date: '2026-12-05T10:00:00Z' },
        { id: 2, parcel_id: 0, status: 'collected', date: '2026-12-04T09:00:00Z' },
        { id: 9, parcel_id: 77, status: 'at-hub', date: '2026-12-04T12:00:00Z' },
      ] }] })
    }
    return new Response('not found', { status: 404 })
  })
  vi.stubGlobal('fetch', fetchMock)
  return { calls, fetchMock }
}

beforeEach(() => {
  process.env.TCG_API_KEY = 'tcg-test-key'
  process.env.TCG_API_BASE = 'https://api.example.test/'
  process.env.TCG_WEBHOOK_SECRET = 'hook-secret'
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Ship Logic helpers', () => {
  it('chooses the default service level if offered, else the cheapest', () => {
    const opt = (code: string, courierPrice: number) => ({ code, name: code, courierPrice })
    expect(chooseServiceLevel([opt('LPP', 120), opt('ECO', 150)], 'eco')).toBe('ECO')
    expect(chooseServiceLevel([opt('LPP', 120), opt('LSP', 150)], 'ECO')).toBe('LPP')
    expect(chooseServiceLevel([], 'ECO')).toBe('ECO')
    expect(chooseServiceLevel([], undefined)).toBeUndefined()
  })

  it('builds a shipment request from the order and settings', () => {
    const body = buildShipmentBody({
      collection, parcels: [parcel], serviceLevelCode: 'ECO', reference: 'INV-00042', email: 'a@example.com',
      delivery: { name: 'Alice', street: '1 Main Road', suburb: 'Arcadia', city: 'Pretoria', province: 'Gauteng', postalCode: '0182', country: 'South Africa', phone: '0123456789' },
    })
    expect(body.delivery_address).toMatchObject({ street_address: '1 Main Road', local_area: 'Arcadia', city: 'Pretoria', zone: 'Gauteng', code: '0182', country: 'ZA', type: 'residential' })
    expect(body.collection_address).toMatchObject({ local_area: 'Silverton', code: '0184', type: 'business' })
    expect(body.delivery_contact).toEqual({ name: 'Alice', mobile_number: '0123456789', email: 'a@example.com' })
    expect(body.parcels[0]).toMatchObject({ submitted_length_cm: 40, submitted_weight_kg: 5 })
    expect(body).toMatchObject({ service_level_code: 'ECO', customer_reference: 'INV-00042' })
  })

  it('reads created shipments, label links and tracking loosely', () => {
    expect(parseCreatedShipment({ id: 1, short_tracking_reference: 'ABC' })).toMatchObject({ tcgShipmentId: 1, trackingReference: 'ABC' })
    expect(parseCreatedShipment({ shipment: { id: 2, short_tracking_reference: 'X', custom_tracking_reference: 'TCGX' } })?.trackingReference).toBe('TCGX')
    expect(parseCreatedShipment({ message: 'nope' })).toBeNull()

    expect(parseLabelUrl('https://a.example/l.pdf')).toBe('https://a.example/l.pdf')
    expect(parseLabelUrl({ url: 'https://a.example/l.pdf' })).toBe('https://a.example/l.pdf')
    expect(parseLabelUrl({ url: 'http://insecure/l.pdf' })).toBeUndefined()

    const tracking = parseTracking({ shipments: [{ status: 'in-transit', tracking_events: [
      { id: 1, parcel_id: 0, status: 'collected', date: '2026-12-04T09:00:00Z' },
      { id: 2, parcel_id: 5, status: 'at-hub', date: '2026-12-04T10:00:00Z' },
      { id: 3, parcel_id: 0, status: 'bad', date: 'not a date' },
    ] }] })
    expect(tracking?.tcgStatus).toBe('in-transit')
    expect(tracking?.events.map((e) => e.id)).toEqual([1])
  })

  it('maps courier statuses onto ours', () => {
    expect(mapStatus('submitted')).toBe('booked')
    expect(mapStatus('collection-assigned')).toBe('booked')
    expect(mapStatus('collected')).toBe('collected')
    expect(mapStatus('at-hub')).toBe('collected')
    expect(mapStatus('in-transit')).toBe('in_transit')
    expect(mapStatus('out-for-delivery')).toBe('out_for_delivery')
    expect(mapStatus('delivered')).toBe('delivered')
    expect(mapStatus('delivery-failed-attempt')).toBe('problem')
    expect(mapStatus('cancelled')).toBe('cancelled')
    expect(mapStatus('floor-check')).toBeUndefined()
  })

  it('finds the references a webhook is about, and makes errors readable', () => {
    expect(webhookReferences({ custom_tracking_reference: 'SLXS7GL', short_tracking_reference: 'S7GL' })).toEqual(['SLXS7GL', 'S7GL'])
    expect(webhookReferences({ shipment_tracking_reference: 'G9MR6V' })).toEqual(['G9MR6V'])
    expect(webhookReferences('nope')).toEqual([])
    expect(errorText(400, '{"message":"rate has expired"}')).toBe('400: rate has expired')
    expect(errorText(500, 'plain text')).toBe('500: plain text')
  })
})

describe('booking paid orders with The Courier Guy', () => {
  it('does nothing while switched off', async () => {
    const t = setup()
    const s = await seed(t)
    const orderId = await paidOrder(t, s)
    expect(await scheduledNames(t)).not.toContain('courier:bookShipment')
    expect(await shipmentsFor(t, orderId)).toEqual([])
  })

  it('books on payment, saves the waybill and the tracking reference', async () => {
    const t = setup()
    const s = await seed(t)
    await enableCourier(t)
    const orderId = await paidOrder(t, s)
    expect(await scheduledNames(t)).toContain('courier:bookShipment')

    const { calls } = fakeShipLogic()
    await t.action(internal.courier.bookShipment, { orderId })

    const create = calls.find((c) => c.url === 'https://api.example.test/shipments')!
    expect(create.body).toMatchObject({ service_level_code: 'ECO', delivery_contact: { email: 'a@example.com' } })
    const [shipment] = await shipmentsFor(t, orderId)
    expect(shipment).toMatchObject({ status: 'booked', trackingReference: 'TCG-G9G', shortTrackingReference: 'G9G', tcgShipmentId: 14135, charge: 98.5 })
    expect(shipment.waybillStorageId).toBeDefined()
    const order = (await t.run((ctx) => ctx.db.get(orderId)))!
    expect(order).toMatchObject({ status: 'processing', courier: 'The Courier Guy', trackingNumber: 'TCG-G9G' })

    // Running it again (a retry, a double schedule) never books twice.
    await t.action(internal.courier.bookShipment, { orderId })
    expect(await shipmentsFor(t, orderId)).toHaveLength(1)
    expect(calls.filter((c) => c.url.endsWith('/shipments'))).toHaveLength(1)
  })

  it('books an order without a chosen speed with the cheapest one offered when the default is not', async () => {
    const t = setup()
    const s = await seed(t)
    await enableCourier(t)
    const orderId = await paidOrder(t, s)
    const rates = { rates: [
      { rate: 150, service_level: { code: 'LSP', name: 'Local Same Day' } },
      { rate: 120, service_level: { code: 'LPP', name: 'Local Overnight' } },
    ] }
    const { calls } = fakeShipLogic({ rates: () => json(rates) })
    await t.action(internal.courier.bookShipment, { orderId })

    const create = calls.find((c) => c.url === 'https://api.example.test/shipments')!
    expect(create.body).toMatchObject({ service_level_code: 'LPP' })
    expect((await shipmentsFor(t, orderId))[0].status).toBe('booked')
  })

  it('keeps the default speed when the courier offers it', async () => {
    const t = setup()
    const s = await seed(t)
    await enableCourier(t)
    const orderId = await paidOrder(t, s)
    const rates = { rates: [
      { rate: 80, service_level: { code: 'LPP', name: 'Local Overnight' } },
      { rate: 99.9, service_level: { code: 'ECO', name: 'Economy' } },
    ] }
    const { calls } = fakeShipLogic({ rates: () => json(rates) })
    await t.action(internal.courier.bookShipment, { orderId })
    const create = calls.find((c) => c.url === 'https://api.example.test/shipments')!
    expect(create.body).toMatchObject({ service_level_code: 'ECO' })
  })

  it('flags the order for staff when booking fails, and lets them book again', async () => {
    const t = setup()
    const s = await seed(t)
    await enableCourier(t)
    const orderId = await paidOrder(t, s)
    fakeShipLogic({ create: () => json({ message: 'insufficient funds for the account' }, 400) })
    await t.action(internal.courier.bookShipment, { orderId })

    const [failed] = await shipmentsFor(t, orderId)
    expect(failed).toMatchObject({ status: 'failed', error: expect.stringContaining('insufficient funds') })
    expect((await t.run((ctx) => ctx.db.get(orderId)))!.adminAlert).toMatch(/insufficient funds/)

    await expect(asUser(t, 'user_a').mutation(api.courier.rebook, { orderId })).rejects.toThrow(/Admin access required/)
    await asAdmin(t).mutation(api.courier.rebook, { orderId })
    fakeShipLogic()
    await t.action(internal.courier.bookShipment, { orderId })
    const all = await shipmentsFor(t, orderId)
    expect(all.map((x) => x.status)).toEqual(['failed', 'booked'])
  })

  it('carries the suburb from checkout through to the courier booking', async () => {
    const t = setup()
    const s = await seed(t)
    await enableCourier(t)
    const addressId = await asUser(t, 'user_a').mutation(api.addresses.add, {
      type: 'shipping', name: 'Alice', street: '1 Main Road', suburb: 'Arcadia', city: 'Pretoria',
      province: 'Gauteng', postalCode: '0083', country: 'South Africa', phone: '0123456789',
    })
    const { orderId } = await asUser(t, 'user_a').mutation(api.orders.create, {
      items: [{ productId: s.p1, quantity: 1 }], shippingAddressId: addressId,
    })
    await t.mutation(api.orders.markPaid, { id: orderId, paymentReference: 'OZ-1', ...secret })
    expect((await t.run((ctx) => ctx.db.get(orderId)))!.shippingSnapshot?.suburb).toBe('Arcadia')

    const { calls } = fakeShipLogic()
    await t.action(internal.courier.bookShipment, { orderId })
    const create = calls.find((c) => c.url === 'https://api.example.test/shipments')!
    expect(create.body).toMatchObject({ delivery_address: { local_area: 'Arcadia', code: '0083' } })
  })

  it('keeps the suburb on guest orders, and drops a blank one', async () => {
    const t = setup()
    const s = await seed(t)
    const address = { name: 'Gina', street: '9 Long Street', city: 'Cape Town', province: 'Western Cape', postalCode: '8001', country: 'South Africa', phone: '0211234567' }
    const withSuburb = await t.mutation(api.orders.createGuest, { items: [{ productId: s.p1, quantity: 1 }], email: 'g@example.com', address: { ...address, suburb: ' Gardens ' } })
    expect((await t.run((ctx) => ctx.db.get(withSuburb.orderId)))!.shippingSnapshot?.suburb).toBe('Gardens')
    const blank = await t.mutation(api.orders.createGuest, { items: [{ productId: s.p1, quantity: 1 }], email: 'h@example.com', address: { ...address, suburb: '  ' } })
    expect((await t.run((ctx) => ctx.db.get(blank.orderId)))!.shippingSnapshot?.suburb).toBeUndefined()
  })

  it('does not book without a complete collection address', async () => {
    const t = setup()
    await seed(t)
    await expect(asAdmin(t).mutation(api.courier.updateSettings, {
      enabled: true, serviceLevel: 'ECO', collection: { ...collection, postalCode: '' }, parcel,
    })).rejects.toThrow(/whole collection address/)
  })

  it('cancels the booking when staff cancel the order before collection', async () => {
    const t = setup()
    const s = await seed(t)
    await enableCourier(t)
    const orderId = await paidOrder(t, s)
    const { calls } = fakeShipLogic()
    await t.action(internal.courier.bookShipment, { orderId })

    await asAdmin(t).mutation(api.orders.updateStatus, { id: orderId, status: 'cancelled' })
    expect(await scheduledNames(t)).toContain('courier:cancelShipment')
    const [shipment] = await shipmentsFor(t, orderId)
    await t.action(internal.courier.cancelShipment, { shipmentId: shipment._id })
    expect(calls.find((c) => c.url.endsWith('/shipments/cancel'))?.body).toEqual({ tracking_reference: 'G9G' })
    expect((await shipmentsFor(t, orderId))[0].status).toBe('cancelled')
    // The parcel never left, so the order no longer claims a courier or tracking number.
    const order = (await t.run((ctx) => ctx.db.get(orderId)))!
    expect(order.courier).toBeUndefined()
    expect(order.trackingNumber).toBeUndefined()
  })

  it('clears the tracking number when the booking is cancelled in the courier portal', async () => {
    const t = setup()
    const s = await seed(t)
    await enableCourier(t)
    const orderId = await paidOrder(t, s)
    fakeShipLogic()
    await t.action(internal.courier.bookShipment, { orderId })
    const [shipment] = await shipmentsFor(t, orderId)

    await t.mutation(internal.courier.applyTracking, {
      shipmentId: shipment._id, tcgStatus: 'cancelled',
      events: [{ tcgEventId: 5, status: 'cancelled', occurredAt: Date.now() }],
    })
    const order = (await t.run((ctx) => ctx.db.get(orderId)))!
    expect(order).toMatchObject({ status: 'processing' })
    expect(order.trackingNumber).toBeUndefined()
    expect(await asUser(t, 'user_a').query(api.courier.trackingForCustomer, { orderId })).toBeNull()
  })
})

describe('tracking updates', () => {
  async function booked(t: T) {
    const s = await seed(t)
    await enableCourier(t)
    const orderId = await paidOrder(t, s)
    fakeShipLogic()
    await t.action(internal.courier.bookShipment, { orderId })
    const [shipment] = await shipmentsFor(t, orderId)
    return { orderId, shipmentId: shipment._id }
  }

  it('moves the order to shipped, then delivered, and stores each event once', async () => {
    const t = setup()
    const { orderId, shipmentId } = await booked(t)

    await t.mutation(internal.courier.applyTracking, {
      shipmentId, tcgStatus: 'collected',
      events: [{ tcgEventId: 2, status: 'collected', occurredAt: Date.parse('2026-12-04T09:00:00Z') }],
    })
    expect((await t.run((ctx) => ctx.db.get(orderId)))!.status).toBe('shipped')

    await t.action(internal.courier.refreshTracking, { shipmentId })
    const order = (await t.run((ctx) => ctx.db.get(orderId)))!
    expect(order.status).toBe('delivered')
    expect(order.deliveredAt).toBeDefined()
    const events = await t.run((ctx) => ctx.db.query('shipmentEvents').collect())
    expect(events.map((e) => e.tcgEventId).sort()).toEqual([2, 3])
    expect(await scheduledNames(t)).toEqual(expect.arrayContaining(['orderEmails:send']))
  })

  it('shows tracking to the customer who ordered, without staff details', async () => {
    const t = setup()
    const { orderId } = await booked(t)
    const mine = await asUser(t, 'user_a').query(api.courier.trackingForCustomer, { orderId })
    expect(mine).toMatchObject({ courier: 'The Courier Guy', trackingReference: 'TCG-G9G', status: 'booked' })
    expect(mine).not.toHaveProperty('charge')
    expect(await asUser(t, 'user_b').query(api.courier.trackingForCustomer, { orderId })).toBeNull()
    expect(await asUser(t, 'user_a').query(api.courier.forOrder, { orderId })).toBeNull()
    expect((await asAdmin(t).query(api.courier.forOrder, { orderId }))?.shipment).toMatchObject({ hasWaybill: true, canCancel: true })
  })

  it('accepts webhooks only with the secret token, and refreshes the named shipment', async () => {
    const t = setup()
    await booked(t)
    const payload = JSON.stringify({ custom_tracking_reference: 'TCG-G9G', short_tracking_reference: 'G9G', status: 'at-hub' })

    const denied = await t.fetch('/courier/webhook?token=wrong', { method: 'POST', body: payload })
    expect(denied.status).toBe(401)
    expect(await scheduledNames(t)).not.toContain('courier:refreshTracking')

    const ok = await t.fetch('/courier/webhook?token=hook-secret', { method: 'POST', body: payload })
    expect(ok.status).toBe(200)
    expect(await scheduledNames(t)).toContain('courier:refreshTracking')
  })
})
