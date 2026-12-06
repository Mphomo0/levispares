'use client'

import { useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { formatPrice } from '@/lib/format'
import { getErrorMessage } from '@/lib/errors'

const money = (n: number) =>
  `${formatPrice(n)}`

export default function OrderDetailsDialog({
  orderId,
  onClose,
}: {
  orderId: Id<'orders'> | null
  onClose: () => void
}) {
  const order = useQuery(api.orders.getAdminDetail, orderId ? { id: orderId } : 'skip')
  const clearAlert = useMutation(api.orders.clearAlert)

  return (
    <Dialog open={!!orderId} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>
            Order {order ? order._id.slice(-8).toUpperCase() : ''}
          </DialogTitle>
          <DialogDescription>
            {order
              ? `${new Date(order._creationTime).toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' })} · ${order.status}`
              : 'Loading…'}
          </DialogDescription>
        </DialogHeader>

        {order === undefined && <div className="h-40 bg-muted rounded animate-pulse" />}
        {order === null && <p className="text-sm text-muted-foreground">Order not found.</p>}

        {order && (
          <div className="space-y-5 text-sm">
            {order.adminAlert && (
              <section className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">
                <h4 className="font-semibold mb-1">Needs attention</h4>
                <p>{order.adminAlert}</p>
                <button
                  onClick={() => clearAlert({ id: order._id }).catch(() => toast.error('Could not clear the alert'))}
                  className="mt-2 text-xs font-semibold underline"
                >
                  I&apos;ve dealt with this
                </button>
              </section>
            )}

            <section>
              <h4 className="font-semibold mb-1">Customer</h4>
              <p>{order.customer?.name || 'Unknown'}</p>
              {order.customer?.email && (
                <a href={`mailto:${order.customer.email}`} className="text-brand hover:underline">
                  {order.customer.email}
                </a>
              )}
            </section>

            <section>
              <h4 className="font-semibold mb-1">{order.deliveryMethod === 'collect' ? 'Customer address' : 'Deliver to'}</h4>
              {order.shippingAddress ? (
                <address className="not-italic text-muted-foreground">
                  <p className="text-foreground">{order.shippingAddress.name}</p>
                  <p>{order.shippingAddress.street}</p>
                  {order.shippingAddress.suburb && <p>{order.shippingAddress.suburb}</p>}
                  <p>
                    {[order.shippingAddress.city, order.shippingAddress.province, order.shippingAddress.postalCode]
                      .filter(Boolean)
                      .join(', ')}
                  </p>
                  <p>{order.shippingAddress.country}</p>
                  {order.shippingAddress.phone && (
                    <p>
                      Phone:{' '}
                      <a href={`tel:${order.shippingAddress.phone}`} className="text-brand hover:underline">
                        {order.shippingAddress.phone}
                      </a>
                    </p>
                  )}
                </address>
              ) : (
                <p className="text-muted-foreground">No delivery address on this order.</p>
              )}
            </section>

            {order.deliveryMethod === 'collect' ? (
              <section className="rounded-lg border border-border p-3 text-sm">
                <h4 className="font-semibold mb-1">Collect in store</h4>
                <p className="text-muted-foreground">The customer collects this order from the shop. It is not booked with a courier.</p>
              </section>
            ) : (
              <CourierPanel orderId={order._id} orderStatus={order.status} />
            )}

            {(order.status === 'shipped' || order.status === 'delivered' || order.courier || order.trackingNumber) && (
              <Tracking key={order._id} id={order._id} courier={order.courier} trackingNumber={order.trackingNumber} />
            )}

            <section>
              <h4 className="font-semibold mb-2">Items</h4>
              <div className="rounded-lg border divide-y">
                {order.items.map((item) => (
                  <div key={item._id} className="flex items-start justify-between gap-3 p-3">
                    <div className="min-w-0">
                      <p className="font-medium">{item.name}</p>
                      <p className="text-xs text-muted-foreground">
                        SKU {item.sku}
                        {item.partNumber ? ` · Part ${item.partNumber}` : ''} · {item.quantity} × {money(item.price)}
                      </p>
                    </div>
                    <p className="font-medium shrink-0">{money(item.total)}</p>
                  </div>
                ))}
              </div>
            </section>

            <section className="space-y-1">
              <div className="flex justify-between"><span>Subtotal</span><span>{money(order.subtotal)}</span></div>
              {(order.discount ?? 0) > 0 && (
                <div className="flex justify-between"><span>Discount{order.promoCode ? ` (${order.promoCode})` : ''}</span><span>-{money(order.discount ?? 0)}</span></div>
              )}
              <div className="flex justify-between">
                <span>
                  {order.deliveryMethod === 'collect' ? 'Collect in store' : 'Shipping'}
                  {order.shippingServiceName ? ` (${order.shippingServiceName})` : ''}
                </span>
                <span>{money(order.shipping)}</span>
              </div>
              {order.tax > 0 && <div className="flex justify-between"><span>Tax</span><span>{money(order.tax)}</span></div>}
              <div className="flex justify-between font-bold border-t pt-1"><span>Total</span><span>{money(order.total)}</span></div>
            </section>

            <section>
              <h4 className="font-semibold mb-1">Payment</h4>
              {order.paymentReference ? (
                <p className="text-muted-foreground">
                  Ozow reference <span className="font-mono">{order.paymentReference}</span>
                </p>
              ) : order.paypalOrderId ? (
                <p className="text-muted-foreground">
                  PayPal reference <span className="font-mono">{order.paypalOrderId}</span>
                  {order.exchangeRate ? <> · charged in US$ at {formatPrice(order.exchangeRate)} per US$1</> : null}
                </p>
              ) : (
                <p className="text-muted-foreground">Not paid yet.</p>
              )}
              {order.invoiceNumber && (
                <a href={`/invoice/${order._id}`} target="_blank" rel="noopener" className="text-brand hover:underline">
                  Invoice {order.invoiceNumber}
                </a>
              )}
            </section>

            {order.notes && (
              <section>
                <h4 className="font-semibold mb-1">Customer notes</h4>
                <p className="whitespace-pre-wrap text-muted-foreground">{order.notes}</p>
              </section>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

/** Courier details, editable so staff can add or correct them after sending. */
function Tracking({ id, courier, trackingNumber }: { id: Id<'orders'>; courier?: string; trackingNumber?: string }) {
  const setTracking = useMutation(api.orders.setTracking)
  const [courierValue, setCourierValue] = useState(courier ?? '')
  const [trackingValue, setTrackingValue] = useState(trackingNumber ?? '')
  const [saving, setSaving] = useState(false)
  const inputClass = 'w-full rounded-md border border-border bg-background px-3 py-2 text-sm'

  const save = async () => {
    setSaving(true)
    try {
      await setTracking({ id, courier: courierValue, trackingNumber: trackingValue })
      toast.success('Delivery details saved')
    } catch {
      toast.error('Could not save the delivery details')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section>
      <h4 className="font-semibold mb-2">Delivery tracking</h4>
      <div className="grid gap-2 sm:grid-cols-[1fr_1fr_auto]">
        <input aria-label="Courier" placeholder="Courier" maxLength={60} value={courierValue} onChange={(e) => setCourierValue(e.target.value)} className={inputClass} />
        <input aria-label="Tracking number" placeholder="Tracking number" maxLength={80} value={trackingValue} onChange={(e) => setTrackingValue(e.target.value)} className={inputClass} />
        <button onClick={save} disabled={saving} className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Customers see this on their order page. It is emailed when the order is marked shipped.</p>
    </section>
  )
}

const SHIPMENT_LABELS: Record<string, string> = {
  booking: 'Booking…',
  booked: 'Booked, waiting for collection',
  collected: 'Collected by the driver',
  in_transit: 'In transit',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  problem: 'Problem reported by the courier',
  cancelled: 'Cancelled',
  failed: 'Booking failed',
}

/** The Courier Guy booking for the order: waybill, tracking and the staff actions on it. */
function CourierPanel({ orderId, orderStatus }: { orderId: Id<'orders'>; orderStatus: string }) {
  const data = useQuery(api.courier.forOrder, { orderId })
  const rebook = useMutation(api.courier.rebook)
  const cancel = useMutation(api.courier.cancel)
  const refresh = useMutation(api.courier.refresh)
  const retryWaybill = useMutation(api.courier.retryWaybill)
  const [busy, setBusy] = useState(false)

  if (!data || (!data.enabled && !data.shipment)) return null
  const s = data.shipment
  const canBook = data.enabled && orderStatus !== 'pending' && orderStatus !== 'cancelled' && (!s || s.status === 'failed' || s.status === 'cancelled')

  const run = async (action: () => Promise<unknown>, done: string) => {
    setBusy(true)
    try {
      await action()
      toast.success(done)
    } catch (err) {
      toast.error(getErrorMessage(err, 'That did not work'))
    } finally {
      setBusy(false)
    }
  }
  const buttonClass = 'rounded-md border border-border px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-60'

  return (
    <section>
      <h4 className="font-semibold mb-2">The Courier Guy</h4>
      <div className="rounded-lg border p-3 space-y-3">
        {s ? (
          <div className="space-y-1">
            <p className="font-medium">{SHIPMENT_LABELS[s.status] ?? s.status}</p>
            <p className="text-muted-foreground">
              {s.trackingReference && <>Tracking <span className="font-mono text-foreground">{s.trackingReference}</span></>}
              {s.serviceLevelCode && <> · {s.serviceLevelCode}</>}
              {s.charge !== undefined && <> · {money(s.charge)}</>}
            </p>
            {s.error && <p className="text-red-700">{s.error}</p>}
          </div>
        ) : (
          <p className="text-muted-foreground">Not booked yet.</p>
        )}

        <div className="flex flex-wrap gap-2">
          {s?.waybillUrl && (
            <a href={s.waybillUrl} target="_blank" rel="noopener" className="rounded-md bg-accent px-3 py-1.5 text-xs font-medium text-white">
              Print waybill
            </a>
          )}
          {s?.trackingReference && !s.hasWaybill && s.status !== 'cancelled' && (
            <button disabled={busy} onClick={() => run(() => retryWaybill({ orderId }), 'Fetching the waybill…')} className={buttonClass}>
              Get waybill
            </button>
          )}
          {canBook && (
            <button disabled={busy} onClick={() => run(() => rebook({ orderId }), 'Booking with The Courier Guy…')} className={buttonClass}>
              {s ? 'Book again' : 'Book now'}
            </button>
          )}
          {s?.trackingReference && s.status !== 'cancelled' && (
            <button disabled={busy} onClick={() => run(() => refresh({ orderId }), 'Checking tracking…')} className={buttonClass}>
              Refresh tracking
            </button>
          )}
          {s?.canCancel && (
            <button
              disabled={busy}
              onClick={() => {
                if (window.confirm('Cancel this courier booking? The charge is reversed because the parcel has not been collected. The order itself stays as it is.')) {
                  void run(() => cancel({ orderId }), 'Cancelling the booking…')
                }
              }}
              className={`${buttonClass} text-red-700`}
            >
              Cancel booking
            </button>
          )}
        </div>

        {s && s.events.length > 0 && (
          <ol className="border-t pt-2 space-y-1">
            {s.events.map((e, i) => (
              <li key={i} className="flex gap-3 text-xs">
                <span className="text-muted-foreground shrink-0 w-32">
                  {new Date(e.occurredAt).toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' })}
                </span>
                <span>
                  {e.status.replace(/-/g, ' ')}
                  {e.message ? ` · ${e.message}` : ''}
                  {e.location ? ` · ${e.location}` : ''}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  )
}
