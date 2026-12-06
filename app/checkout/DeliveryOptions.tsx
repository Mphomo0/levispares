'use client'

import { useEffect, useState } from 'react'
import { useAction } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { getErrorMessage } from '@/lib/errors'
import { formatPrice } from '@/lib/format'

export type DeliveryOption = { code: string; name: string; price: number; deliveryFrom?: string; deliveryTo?: string }
type CartItem = { productId: Id<'products'>; quantity: number }
type Address = { street: string; suburb?: string; city: string; province?: string; postalCode: string }

type Result = { key: string; attempt: number; quoteId?: Id<'shippingQuotes'>; options?: DeliveryOption[]; error?: string }

export type DeliveryQuote =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'error'; error: string; retry: () => void }
  | { status: 'ready'; quoteId: Id<'shippingQuotes'>; options: DeliveryOption[]; retry: () => void }

/** Live Courier Guy options for the cart and address; fetched again when either changes. */
export function useDeliveryQuote(enabled: boolean, items: CartItem[], address: Address | null | undefined): DeliveryQuote {
  const quote = useAction(api.courier.quote)
  const [result, setResult] = useState<Result | null>(null)
  const [attempt, setAttempt] = useState(0)

  const key = enabled && address
    ? JSON.stringify({
        items: items.map((i) => ({ productId: i.productId, quantity: i.quantity })),
        address: { street: address.street, suburb: address.suburb, city: address.city, province: address.province, postalCode: address.postalCode },
      })
    : null

  useEffect(() => {
    if (!key) return
    let cancelled = false
    const args = JSON.parse(key) as { items: CartItem[]; address: Address }
    quote(args).then(
      (r) => { if (!cancelled) setResult({ key, attempt, quoteId: r.quoteId, options: r.options }) },
      (err) => { if (!cancelled) setResult({ key, attempt, error: getErrorMessage(err, "We can't calculate delivery right now. Please try again.") }) },
    )
    return () => { cancelled = true }
  }, [key, attempt, quote])

  const retry = () => setAttempt((a) => a + 1)
  if (!key) return { status: 'idle' }
  if (!result || result.key !== key || result.attempt !== attempt) return { status: 'loading' }
  if (result.error || !result.quoteId || !result.options) return { status: 'error', error: result.error ?? 'No delivery options', retry }
  return { status: 'ready', quoteId: result.quoteId, options: result.options, retry }
}

function deliveryWindow(o: DeliveryOption) {
  const fmt = (s?: string) => {
    if (!s) return null
    const d = new Date(s)
    return Number.isNaN(d.getTime()) ? null : d.toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short' })
  }
  const from = fmt(o.deliveryFrom)
  const to = fmt(o.deliveryTo)
  if (from && to && from !== to) return `Expected ${from} – ${to}`
  if (from || to) return `Expected ${from ?? to}`
  return null
}

const truckIcon = (
  <svg aria-hidden="true" className="w-5 h-5 text-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 17a2 2 0 11-4 0 2 2 0 014 0zM19 17a2 2 0 11-4 0 2 2 0 014 0z" />
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16V6a1 1 0 00-1-1H4a1 1 0 00-1 1v10h2m8 0H9m4 0h2m4 0h1a1 1 0 001-1v-3.65a1 1 0 00-.22-.624l-3.48-4.35A1 1 0 0016.52 6H13" />
  </svg>
)

/** The delivery section of the review step. */
export function DeliveryPanel({
  mode,
  collectFrom,
  quote,
  selected,
  onSelect,
}: {
  mode: 'flat' | 'quote' | 'collect'
  collectFrom: string | null
  quote: DeliveryQuote
  selected: DeliveryOption | null
  onSelect: (code: string) => void
}) {
  if (mode === 'flat') return null

  return (
    <div className="bg-card rounded-xl p-5 card-shadow mb-6">
      <h3 className="font-semibold text-foreground mb-3 flex items-center gap-2">
        {truckIcon}
        Delivery
      </h3>

      {mode === 'collect' ? (
        <div className="text-sm space-y-1">
          <p className="font-medium text-foreground">Collect in store, no delivery charge</p>
          <p className="text-muted-foreground">
            Your order includes a part we can&apos;t send by courier, so it&apos;s collected from our shop
            {collectFrom ? <>: <span className="text-foreground">{collectFrom}</span>.</> : '.'} We&apos;ll let you know when it&apos;s ready.
          </p>
        </div>
      ) : quote.status === 'loading' || quote.status === 'idle' ? (
        <div className="flex items-center gap-3 text-sm text-muted-foreground" role="status">
          <div className="w-4 h-4 border-2 border-accent border-t-transparent rounded-full animate-spin" />
          Getting delivery prices from The Courier Guy…
        </div>
      ) : quote.status === 'error' ? (
        <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800" role="alert">
          <p>{quote.error}</p>
          <button onClick={quote.retry} className="mt-2 font-medium underline">Try again</button>
        </div>
      ) : (
        <fieldset className="space-y-2">
          <legend className="sr-only">Choose a delivery speed</legend>
          {quote.options.map((o) => {
            const when = deliveryWindow(o)
            const checked = selected?.code === o.code
            return (
              <label
                key={o.code}
                className={`flex items-center gap-3 rounded-lg border p-3 cursor-pointer transition-colors ${checked ? 'border-accent bg-accent/5' : 'border-border hover:bg-secondary'}`}
              >
                <input type="radio" name="delivery-option" checked={checked} onChange={() => onSelect(o.code)} className="h-4 w-4 accent-[var(--accent)]" />
                <span className="flex-1 min-w-0">
                  <span className="block text-sm font-medium text-foreground">{o.name}</span>
                  {when && <span className="block text-xs text-muted-foreground">{when}</span>}
                </span>
                <span className="text-sm font-semibold text-foreground whitespace-nowrap">{formatPrice(o.price)}</span>
              </label>
            )
          })}
          <p className="text-xs text-muted-foreground pt-1">Delivered by The Courier Guy. Prices include VAT.</p>
        </fieldset>
      )}
    </div>
  )
}
