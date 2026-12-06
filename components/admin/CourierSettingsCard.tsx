'use client'

import { useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { api } from '@/convex/_generated/api'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getErrorMessage } from '@/lib/errors'

type Form = {
  enabled: boolean
  liveQuotes: boolean
  markup: string
  serviceLevel: string
  company: string
  contactName: string
  phone: string
  email: string
  street: string
  suburb: string
  city: string
  province: string
  postalCode: string
  lengthCm: string
  widthCm: string
  heightCm: string
  weightKg: string
}

const PROVINCES = ['Gauteng', 'Western Cape', 'KwaZulu-Natal', 'Eastern Cape', 'Free State', 'Limpopo', 'Mpumalanga', 'North West', 'Northern Cape']

/** The Courier Guy: automatic booking of paid orders, and where parcels are collected. */
export default function CourierSettingsCard() {
  const saved = useQuery(api.courier.getSettings)
  const update = useMutation(api.courier.updateSettings)
  const [form, setForm] = useState<Form | null>(null)
  const [saving, setSaving] = useState(false)

  const [prevSaved, setPrevSaved] = useState(saved)
  if (saved !== prevSaved) {
    setPrevSaved(saved)
    if (saved && form === null) {
      const c = saved.collection
      const p = saved.parcel
      setForm({
        enabled: saved.enabled,
        liveQuotes: saved.liveQuotes,
        markup: String(saved.markup),
        serviceLevel: saved.serviceLevel,
        company: c?.company ?? '',
        contactName: c?.contactName ?? '',
        phone: c?.phone ?? '',
        email: c?.email ?? '',
        street: c?.street ?? '',
        suburb: c?.suburb ?? '',
        city: c?.city ?? '',
        province: c?.province ?? 'Gauteng',
        postalCode: c?.postalCode ?? '',
        lengthCm: String(p?.lengthCm ?? 40),
        widthCm: String(p?.widthCm ?? 30),
        heightCm: String(p?.heightCm ?? 20),
        weightKg: String(p?.weightKg ?? 5),
      })
    }
  }

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => (f ? { ...f, [key]: value } : f))

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form) return
    setSaving(true)
    try {
      await update({
        enabled: form.enabled,
        liveQuotes: form.enabled && form.liveQuotes,
        markup: Number(form.markup || 0),
        serviceLevel: form.serviceLevel,
        collection: {
          company: form.company,
          contactName: form.contactName,
          phone: form.phone,
          email: form.email,
          street: form.street,
          suburb: form.suburb || undefined,
          city: form.city,
          province: form.province,
          postalCode: form.postalCode,
        },
        parcel: {
          lengthCm: Number(form.lengthCm),
          widthCm: Number(form.widthCm),
          heightCm: Number(form.heightCm),
          weightKg: Number(form.weightKg),
        },
      })
      toast.success('Courier settings saved.')
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to save courier settings.'))
    } finally {
      setSaving(false)
    }
  }

  const field = (key: keyof Form, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div className="space-y-1.5">
      <Label htmlFor={`tcg-${key}`}>{label}</Label>
      <Input id={`tcg-${key}`} value={String(form?.[key] ?? '')} onChange={(e) => set(key, e.target.value)} {...props} />
    </div>
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle>The Courier Guy</CardTitle>
        <CardDescription>
          When switched on, every paid order is booked with The Courier Guy straight away. The waybill is saved on the order
          and tracking updates move the order to shipped and delivered, emailing the customer.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!form || !saved ? (
          <div className="h-40 bg-muted rounded-lg animate-pulse" />
        ) : (
          <form onSubmit={handleSave} className="space-y-5">
            {(!saved.apiConfigured || !saved.webhookConfigured) && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
                {!saved.apiConfigured && <p>The API key is not set on the server (TCG_API_KEY and TCG_API_BASE). Bookings will fail until it is.</p>}
                {!saved.webhookConfigured && <p>The webhook secret is not set (TCG_WEBHOOK_SECRET). Tracking will only update when you press Refresh on an order.</p>}
              </div>
            )}

            <label className="flex items-center gap-3 text-sm font-medium">
              <input type="checkbox" checked={form.enabled} onChange={(e) => set('enabled', e.target.checked)} className="h-4 w-4" />
              Book paid orders with The Courier Guy automatically
            </label>

            <div className="space-y-3 rounded-lg border border-border p-4">
              <label className="flex items-center gap-3 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={form.enabled && form.liveQuotes}
                  disabled={!form.enabled}
                  onChange={(e) => set('liveQuotes', e.target.checked)}
                  className="h-4 w-4"
                />
                Charge live Courier Guy prices at checkout
              </label>
              <p className="text-xs text-muted-foreground">
                Customers see the courier&apos;s delivery options for their address and pick one. If a price can&apos;t be fetched,
                checkout waits until it can. While this is off, the flat shipping rate below is charged. Set up{' '}
                <a href="/admin/shipping" className="underline">box sizes</a> first so prices match what you send.
              </p>
              <div className="max-w-xs">
                {field('markup', 'Markup added to each price (R)', { type: 'number', min: 0, step: 'any' })}
              </div>
            </div>

            <div>
              <h4 className="text-sm font-semibold mb-2">Collection address</h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                {field('company', 'Business name', { placeholder: "Levi's Spares" })}
                {field('contactName', 'Contact person')}
                {field('phone', 'Contact phone', { type: 'tel' })}
                {field('email', 'Contact email', { type: 'email' })}
                {field('street', 'Street address')}
                {field('suburb', 'Suburb')}
                {field('city', 'City')}
                <div className="space-y-1.5">
                  <Label htmlFor="tcg-province">Province</Label>
                  <select
                    id="tcg-province"
                    value={form.province}
                    onChange={(e) => set('province', e.target.value)}
                    className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
                  >
                    {PROVINCES.map((p) => <option key={p}>{p}</option>)}
                  </select>
                </div>
                {field('postalCode', 'Postal code', { inputMode: 'numeric', maxLength: 4 })}
              </div>
            </div>

            <div>
              <h4 className="text-sm font-semibold mb-1">Booking</h4>
              <p className="text-xs text-muted-foreground mb-2">
                The service level is used when the customer didn&apos;t choose one (flat-rate orders). The box below is used for any
                product without a box size. Codes come from your Courier Guy account, for example ECO (economy) or ONX (overnight).
              </p>
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-4">
                {field('serviceLevel', 'Service level', { maxLength: 20 })}
                {field('lengthCm', 'Length (cm)', { type: 'number', min: 1, step: 'any' })}
                {field('widthCm', 'Width (cm)', { type: 'number', min: 1, step: 'any' })}
                {field('heightCm', 'Height (cm)', { type: 'number', min: 1, step: 'any' })}
                {field('weightKg', 'Weight (kg)', { type: 'number', min: 0.1, step: 'any' })}
              </div>
            </div>

            <Button type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save courier settings'}
            </Button>
          </form>
        )}
      </CardContent>
    </Card>
  )
}
