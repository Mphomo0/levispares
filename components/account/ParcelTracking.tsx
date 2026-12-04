'use client'

import { useState } from 'react'
import { useQuery } from 'convex/react'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'

const LABELS: Record<string, string> = {
  booking: 'Booking the courier',
  booked: 'Waiting for the courier to collect',
  collected: 'Collected by the courier',
  in_transit: 'On its way',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  problem: 'Delayed: the courier is sorting out a problem',
}

/** The courier's tracking events for one order, loaded when opened. */
export default function ParcelTracking({ orderId }: { orderId: Id<'orders'> }) {
  const [open, setOpen] = useState(false)
  const tracking = useQuery(api.courier.trackingForCustomer, open ? { orderId } : 'skip')

  return (
    <div className="mt-3 border-t pt-3">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className="text-sm font-medium text-brand hover:underline"
      >
        {open ? 'Hide tracking' : 'Track parcel'}
      </button>
      {open && (
        <div className="mt-2 text-sm">
          {tracking === undefined && <div className="h-10 bg-muted rounded animate-pulse" />}
          {tracking === null && <p className="text-muted-foreground">No tracking is available for this order yet.</p>}
          {tracking && (
            <>
              <p className="font-medium">{LABELS[tracking.status] ?? 'In progress'}</p>
              <p className="text-xs text-muted-foreground">
                {tracking.courier} · Tracking <span className="font-mono text-foreground">{tracking.trackingReference}</span>
              </p>
              {tracking.events.length > 0 && (
                <ol className="mt-2 space-y-1">
                  {tracking.events.map((e, i) => (
                    <li key={i} className="flex gap-3 text-xs">
                      <span className="w-32 shrink-0 text-muted-foreground">
                        {new Date(e.occurredAt).toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' })}
                      </span>
                      <span>
                        {e.status.replace(/-/g, ' ')}
                        {e.location ? ` · ${e.location}` : ''}
                      </span>
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
