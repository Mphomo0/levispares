import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { api, internal } from '../../convex/_generated/api'
import type { Id } from '../../convex/_generated/dataModel'
import { asAdmin, asUser, seed, setup, type T } from './helpers'
import { packParcels, parseRates } from '../../convex/lib/tcg'

const secret = { serverSecret: 'test-secret' }
const collection = {
  company: "Levi's Spares", contactName: 'Levi', phone: '0127703389', email: 'info@example.com',
  street: '5 Workshop Road', suburb: 'Silverton', city: 'Pretoria', province: 'Gauteng', postalCode: '0184',
}
const parcel = { lengthCm: 40, widthCm: 30, heightCm: 20, weightKg: 5 }
// addrA from the seed.
const address = { street: '1 Main Road', city: 'Pretoria', province: 'Gauteng', postalCode: '0182' }

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

const RATES = {
  rates: [
    { rate: 180.5, service_level: { code: 'ONX', name: 'Overnight', delivery_date_from: '2026-12-08', delivery_date_to: '2026-12-08' } },
    { rate: 99.9, service_level: { code: 'ECO', name: 'Economy', delivery_date_from: '2026-12-09', delivery_date_to: '2026-12-11' } },
  ],
}

function fakeShipLogic(rates: () => Response = () => json(RATES)) {
  const calls: Array<{ url: string; body?: unknown }> = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, body: init?.body ? JSON.parse(init.body as string) : undefined })
    if (url.endsWith('/rates')) return rates()
    if (url.endsWith('/shipments')) return json({ id: 1, short_tracking_reference: 'A1', custom_tracking_reference: 'TCG-A1' })
    if (url.includes('/shipments/label')) return json({ url: 'https://files.example.com/label.pdf' })
    if (url === 'https://files.example.com/label.pdf') return new Response(new Blob(['%PDF'], { type: 'application/pdf' }))
    return new Response('not found', { status: 404 })
  }))
  return calls
}

async function liveQuotes(t: T, markup = 20) {
  await asAdmin(t).mutation(api.courier.updateSettings, { enabled: true, liveQuotes: true, markup, serviceLevel: 'eco', collection, parcel })
}

beforeEach(() => {
  process.env.TCG_API_KEY = 'tcg-test-key'
  process.env.TCG_API_BASE = 'https://api.example.test'
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('packing and rates', () => {
  it('packs boxes by items per box, falls back to the default parcel, and caps the count', () => {
    const small = { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1, itemsPerParcel: 4 }
    expect(packParcels([{ quantity: 5, size: small }, { quantity: 2 }], parcel)).toEqual([
      { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1 },
      { lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1 },
      parcel,
      parcel,
    ])
    expect(packParcels([{ quantity: 31 }], parcel)).toBeNull()
  })

  it('reads rates cheapest first and skips unusable ones', () => {
    const options = parseRates({ rates: [...RATES.rates, { rate: 'x', service_level: { code: 'BAD' } }, { rate: 1 }] })
    expect(options.map((o) => [o.code, o.courierPrice])).toEqual([['ECO', 99.9], ['ONX', 180.5]])
    expect(options[0]).toMatchObject({ name: 'Economy', deliveryFrom: '2026-12-09', deliveryTo: '2026-12-11' })
  })
})

describe('live delivery quotes at checkout', () => {
  it('quotes with box sizes and markup, charges the chosen option, and books that service', async () => {
    const t = setup()
    const s = await seed(t)
    await liveQuotes(t)
    const boxId = await asAdmin(t).mutation(api.courier.saveBoxSize, { name: 'Pads', lengthCm: 25, widthCm: 20, heightCm: 10, weightKg: 2, itemsPerParcel: 2 })
    await asAdmin(t).mutation(api.courier.setCategoryBoxSize, { categoryId: s.categoryId, parcelSizeId: boxId })

    const items = [{ productId: s.p1, quantity: 3 }]
    expect(await t.query(api.courier.checkoutShipping, { items })).toMatchObject({ mode: 'quote' })

    const calls = fakeShipLogic()
    const quote = await t.action(api.courier.quote, { items, address })
    expect(quote.options.map((o) => [o.code, o.price])).toEqual([['ECO', 119.9], ['ONX', 200.5]])
    expect(quote.options[0]).not.toHaveProperty('courierPrice')
    const ratesCall = calls.find((c) => c.url.endsWith('/rates'))!
    expect((ratesCall.body as { parcels: unknown[] }).parcels).toHaveLength(2)
    expect(ratesCall.body).toMatchObject({ delivery_address: { code: '0182' }, })
    expect((ratesCall.body as { parcels: unknown[] }).parcels[0]).toMatchObject({ submitted_length_cm: 25, submitted_weight_kg: 2 })

    const created = await asUser(t, 'user_a').mutation(api.orders.create, {
      items, shippingAddressId: s.addrA, delivery: { quoteId: quote.quoteId, serviceLevelCode: 'ONX' },
    })
    expect(created).toMatchObject({ shipping: 200.5, shippingServiceName: 'Overnight', deliveryMethod: 'courier' })
    // 300 subtotal + 15% tax + 200.50 delivery.
    expect(created.total).toBe(545.5)

    await t.mutation(api.orders.markPaid, { id: created.orderId, paymentReference: 'OZ-1', ...secret })
    await t.action(internal.courier.bookShipment, { orderId: created.orderId })
    const booking = calls.find((c) => c.url.endsWith('/shipments'))!
    expect(booking.body).toMatchObject({ service_level_code: 'ONX' })
    expect((booking.body as { parcels: unknown[] }).parcels).toHaveLength(2)
  })

  it('refuses an order without a valid delivery choice', async () => {
    const t = setup()
    const s = await seed(t)
    await liveQuotes(t)
    fakeShipLogic()
    const items = [{ productId: s.p1, quantity: 1 }]
    const user = asUser(t, 'user_a')

    await expect(user.mutation(api.orders.create, { items, shippingAddressId: s.addrA })).rejects.toThrow(/choose a delivery option/)

    const quote = await t.action(api.courier.quote, { items, address })
    await expect(user.mutation(api.orders.create, {
      items: [{ productId: s.p1, quantity: 2 }], shippingAddressId: s.addrA, delivery: { quoteId: quote.quoteId, serviceLevelCode: 'ECO' },
    })).rejects.toThrow(/cart changed/)
    await expect(user.mutation(api.orders.create, {
      items, shippingAddressId: s.addrA, delivery: { quoteId: quote.quoteId, serviceLevelCode: 'NOPE' },
    })).rejects.toThrow(/choose a delivery option/)

    const other = await t.action(api.courier.quote, { items, address: { ...address, postalCode: '0001' } })
    await expect(user.mutation(api.orders.create, {
      items, shippingAddressId: s.addrA, delivery: { quoteId: other.quoteId, serviceLevelCode: 'ECO' },
    })).rejects.toThrow(/address changed/)

    await t.run((ctx) => ctx.db.patch(quote.quoteId, { expiresAt: Date.now() - 1 }))
    await expect(user.mutation(api.orders.create, {
      items, shippingAddressId: s.addrA, delivery: { quoteId: quote.quoteId, serviceLevelCode: 'ECO' },
    })).rejects.toThrow(/expired/)
  })

  it('tells the customer when the courier cannot quote', async () => {
    const t = setup()
    const s = await seed(t)
    await liveQuotes(t)
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fakeShipLogic(() => json({ message: 'down' }, 500))
    await expect(t.action(api.courier.quote, { items: [{ productId: s.p1, quantity: 1 }], address }))
      .rejects.toThrow(/can't calculate delivery/)
    fakeShipLogic(() => json({ rates: [] }))
    await expect(t.action(api.courier.quote, { items: [{ productId: s.p1, quantity: 1 }], address }))
      .rejects.toThrow(/no delivery options/)
  })

  it('makes orders with a collect-only part collection orders: no charge, no booking', async () => {
    const t = setup()
    const s = await seed(t)
    await liveQuotes(t)
    await asAdmin(t).mutation(api.courier.setProductShipping, { productId: s.p2, collectOnly: true })
    const items = [{ productId: s.p1, quantity: 1 }, { productId: s.p2, quantity: 1 }]

    expect(await t.query(api.courier.checkoutShipping, { items })).toMatchObject({ mode: 'collect', collectFrom: expect.stringContaining('Silverton') })
    const created = await asUser(t, 'user_a').mutation(api.orders.create, { items, shippingAddressId: s.addrA })
    expect(created).toMatchObject({ shipping: 0, deliveryMethod: 'collect' })

    await t.mutation(api.orders.markPaid, { id: created.orderId, paymentReference: 'OZ-1', ...secret })
    const scheduled = await t.run(async (ctx) => (await ctx.db.system.query('_scheduled_functions').collect()).map((f) => f.name))
    if (scheduled.includes('courier:bookShipment')) {
      fakeShipLogic()
      await t.action(internal.courier.bookShipment, { orderId: created.orderId })
    }
    const shipments = await t.run((ctx) => ctx.db.query('shipments').withIndex('by_orderId', (q) => q.eq('orderId', created.orderId as Id<'orders'>)).collect())
    expect(shipments).toHaveLength(0)
    await expect(asAdmin(t).mutation(api.courier.rebook, { orderId: created.orderId })).rejects.toThrow(/collected in store/)
  })

  it('keeps the flat rate while live quotes are off', async () => {
    const t = setup()
    const s = await seed(t)
    await asAdmin(t).mutation(api.courier.updateSettings, { enabled: true, serviceLevel: 'eco', collection, parcel })
    const items = [{ productId: s.p1, quantity: 1 }]
    expect(await t.query(api.courier.checkoutShipping, { items })).toMatchObject({ mode: 'flat', flatRate: 250 })
    const created = await asUser(t, 'user_a').mutation(api.orders.create, { items, shippingAddressId: s.addrA })
    expect(created.shipping).toBe(250)
  })

  it('only lets staff manage box sizes, and keeps ones still in use', async () => {
    const t = setup()
    const s = await seed(t)
    const box = { name: 'Small', lengthCm: 20, widthCm: 15, heightCm: 10, weightKg: 1, itemsPerParcel: 1 }
    await expect(asUser(t, 'user_a').mutation(api.courier.saveBoxSize, box)).rejects.toThrow()
    await expect(asAdmin(t).mutation(api.courier.saveBoxSize, { ...box, itemsPerParcel: 0 })).rejects.toThrow(/whole number/)
    const id = await asAdmin(t).mutation(api.courier.saveBoxSize, box)
    await asAdmin(t).mutation(api.courier.setProductShipping, { productId: s.p1, parcelSizeId: id, collectOnly: false })
    await expect(asAdmin(t).mutation(api.courier.deleteBoxSize, { id })).rejects.toThrow(/Brake pad/)
    await asAdmin(t).mutation(api.courier.setProductShipping, { productId: s.p1, collectOnly: false })
    await asAdmin(t).mutation(api.courier.deleteBoxSize, { id })
    expect(await asAdmin(t).query(api.courier.listBoxSizes)).toEqual([])
  })
})
