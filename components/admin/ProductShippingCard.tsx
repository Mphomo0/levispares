'use client'

import { useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { api } from '@/convex/_generated/api'
import type { Id } from '@/convex/_generated/dataModel'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { getErrorMessage } from '@/lib/errors'

/** The box a product ships in, and whether it can only be collected. */
export default function ProductShippingCard({ productId }: { productId: Id<'products'> }) {
  const current = useQuery(api.courier.productShipping, { productId })
  const boxes = useQuery(api.courier.listBoxSizes)
  const save = useMutation(api.courier.setProductShipping)
  const [form, setForm] = useState<{ parcelSizeId: string; collectOnly: boolean } | null>(null)
  const [saving, setSaving] = useState(false)

  const [prev, setPrev] = useState(current)
  if (current !== prev) {
    setPrev(current)
    if (current && form === null) setForm({ parcelSizeId: current.parcelSizeId ?? '', collectOnly: current.collectOnly })
  }

  if (current === null || boxes === null) return null

  const handleSave = async () => {
    if (!form) return
    setSaving(true)
    try {
      await save({
        productId,
        parcelSizeId: form.parcelSizeId ? (form.parcelSizeId as Id<'parcelSizes'>) : undefined,
        collectOnly: form.collectOnly,
      })
      toast.success('Shipping saved.')
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to save shipping.'))
    } finally {
      setSaving(false)
    }
  }

  const categoryDefault = current?.categorySizeName
    ? `Category default (${current.categorySizeName})`
    : 'Category default (Settings box)'

  return (
    <Card>
      <CardHeader>
        <CardTitle>Shipping</CardTitle>
        <CardDescription>
          Used to price delivery at checkout. Manage box sizes on the <a href="/admin/shipping" className="underline">Shipping</a> page.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {!form || !boxes ? (
          <div className="h-20 bg-muted rounded-lg animate-pulse" />
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5 max-w-sm">
              <Label htmlFor="product-box">Box size</Label>
              <select
                id="product-box"
                value={form.parcelSizeId}
                onChange={(e) => setForm({ ...form, parcelSizeId: e.target.value })}
                className="w-full rounded-md border border-border bg-background px-3 py-2 text-sm"
              >
                <option value="">{categoryDefault}</option>
                {boxes.map((b) => (
                  <option key={b._id} value={b._id}>
                    {b.name} ({b.lengthCm}×{b.widthCm}×{b.heightCm} cm, {b.weightKg} kg)
                  </option>
                ))}
              </select>
            </div>
            <label className="flex items-start gap-3 text-sm">
              <input
                type="checkbox"
                checked={form.collectOnly}
                onChange={(e) => setForm({ ...form, collectOnly: e.target.checked })}
                className="h-4 w-4 mt-0.5"
              />
              <span>
                <span className="font-medium">Collect in store only</span>
                <span className="block text-muted-foreground">
                  For parts too big to courier. Orders with this product are collected from the shop, with no delivery charge.
                </span>
              </span>
            </label>
            <Button onClick={handleSave} disabled={saving}>{saving ? 'Saving…' : 'Save shipping'}</Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
