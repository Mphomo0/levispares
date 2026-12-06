'use client'

import { useState } from 'react'
import { useMutation, useQuery } from 'convex/react'
import { toast } from 'sonner'
import { api } from '@/convex/_generated/api'
import type { Doc, Id } from '@/convex/_generated/dataModel'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { getErrorMessage } from '@/lib/errors'

type BoxForm = { id?: Id<'parcelSizes'>; name: string; lengthCm: string; widthCm: string; heightCm: string; weightKg: string; itemsPerParcel: string }

const EMPTY: BoxForm = { name: '', lengthCm: '', widthCm: '', heightCm: '', weightKg: '', itemsPerParcel: '1' }

function toForm(b: Doc<'parcelSizes'>): BoxForm {
  return {
    id: b._id, name: b.name, lengthCm: String(b.lengthCm), widthCm: String(b.widthCm),
    heightCm: String(b.heightCm), weightKg: String(b.weightKg), itemsPerParcel: String(b.itemsPerParcel),
  }
}

export default function AdminShippingPage() {
  const boxes = useQuery(api.courier.listBoxSizes)
  const categories = useQuery(api.courier.categoryBoxSizes)
  const saveBox = useMutation(api.courier.saveBoxSize)
  const deleteBox = useMutation(api.courier.deleteBoxSize)
  const setCategoryBox = useMutation(api.courier.setCategoryBoxSize)
  const [form, setForm] = useState<BoxForm | null>(null)
  const [saving, setSaving] = useState(false)

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!form) return
    setSaving(true)
    try {
      await saveBox({
        id: form.id,
        name: form.name,
        lengthCm: Number(form.lengthCm),
        widthCm: Number(form.widthCm),
        heightCm: Number(form.heightCm),
        weightKg: Number(form.weightKg),
        itemsPerParcel: Number(form.itemsPerParcel),
      })
      toast.success(form.id ? 'Box size updated.' : 'Box size added.')
      setForm(null)
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to save the box size.'))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (box: Doc<'parcelSizes'>) => {
    if (!window.confirm(`Delete the box size "${box.name}"?`)) return
    try {
      await deleteBox({ id: box._id })
      toast.success('Box size deleted.')
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to delete the box size.'))
    }
  }

  const handleCategory = async (categoryId: Id<'categories'>, value: string) => {
    try {
      await setCategoryBox({ categoryId, parcelSizeId: value ? (value as Id<'parcelSizes'>) : undefined })
      toast.success('Category box size saved.')
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to save.'))
    }
  }

  const field = (key: keyof Omit<BoxForm, 'id'>, label: string, props: React.ComponentProps<typeof Input> = {}) => (
    <div className="space-y-1.5">
      <Label htmlFor={`box-${key}`}>{label}</Label>
      <Input
        id={`box-${key}`}
        value={form?.[key] ?? ''}
        onChange={(e) => setForm((f) => (f ? { ...f, [key]: e.target.value } : f))}
        required
        {...props}
      />
    </div>
  )

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-3xl font-bold tracking-tight">Shipping</h2>
        <p className="text-muted-foreground">
          Box sizes decide what The Courier Guy charges. Give each category a default box, and override it on a product when a part
          is bigger or smaller than the rest of its category.
        </p>
      </div>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
          <div className="space-y-1.5">
            <CardTitle>Box sizes</CardTitle>
            <CardDescription>
              The packed size and weight of one box. &quot;Items per box&quot; is how many of a product fit in one box: 3 of a
              product that fits 2 per box ships as 2 boxes.
            </CardDescription>
          </div>
          {!form && <Button onClick={() => setForm(EMPTY)}>Add box size</Button>}
        </CardHeader>
        <CardContent className="space-y-4">
          {form && (
            <form onSubmit={handleSave} className="rounded-lg border border-border p-4 space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-4">
                <div className="col-span-2">{field('name', 'Name', { placeholder: 'Small box', maxLength: 60 })}</div>
                {field('lengthCm', 'Length (cm)', { type: 'number', min: 1, step: 'any' })}
                {field('widthCm', 'Width (cm)', { type: 'number', min: 1, step: 'any' })}
                {field('heightCm', 'Height (cm)', { type: 'number', min: 1, step: 'any' })}
                {field('weightKg', 'Weight (kg)', { type: 'number', min: 0.1, step: 'any' })}
                {field('itemsPerParcel', 'Items per box', { type: 'number', min: 1, step: 1 })}
              </div>
              <div className="flex gap-2">
                <Button type="submit" disabled={saving}>{saving ? 'Saving…' : form.id ? 'Save changes' : 'Add box size'}</Button>
                <Button type="button" variant="outline" onClick={() => setForm(null)}>Cancel</Button>
              </div>
            </form>
          )}

          {boxes === undefined ? (
            <div className="h-24 bg-muted rounded-lg animate-pulse" />
          ) : boxes === null ? null : boxes.length === 0 ? (
            <p className="text-sm text-muted-foreground">No box sizes yet. Until you add some, every item ships in the box set under Settings → The Courier Guy.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="text-left text-muted-foreground">
                  <tr className="border-b border-border">
                    <th className="py-2 pr-4 font-medium">Name</th>
                    <th className="py-2 pr-4 font-medium">Size (cm)</th>
                    <th className="py-2 pr-4 font-medium">Weight</th>
                    <th className="py-2 pr-4 font-medium">Items per box</th>
                    <th className="py-2" />
                  </tr>
                </thead>
                <tbody>
                  {boxes.map((b) => (
                    <tr key={b._id} className="border-b border-border last:border-0">
                      <td className="py-2 pr-4 font-medium">{b.name}</td>
                      <td className="py-2 pr-4 tabular-nums">{b.lengthCm} × {b.widthCm} × {b.heightCm}</td>
                      <td className="py-2 pr-4 tabular-nums">{b.weightKg} kg</td>
                      <td className="py-2 pr-4 tabular-nums">{b.itemsPerParcel}</td>
                      <td className="py-2 text-right whitespace-nowrap">
                        <Button size="sm" variant="ghost" onClick={() => setForm(toForm(b))}>Edit</Button>
                        <Button size="sm" variant="ghost" className="text-destructive" onClick={() => handleDelete(b)}>Delete</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Category defaults</CardTitle>
          <CardDescription>The box used for products in each category, unless the product has its own.</CardDescription>
        </CardHeader>
        <CardContent>
          {categories === undefined || boxes === undefined ? (
            <div className="h-24 bg-muted rounded-lg animate-pulse" />
          ) : !categories || !boxes ? null : categories.length === 0 ? (
            <p className="text-sm text-muted-foreground">No categories yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {categories.map((c) => (
                <li key={c._id} className="flex items-center justify-between gap-4 py-2">
                  <label htmlFor={`cat-${c._id}`} className="text-sm">
                    {c.name}
                    {!c.active && <span className="ml-2 text-xs text-muted-foreground">(hidden)</span>}
                  </label>
                  <select
                    id={`cat-${c._id}`}
                    value={c.defaultParcelSizeId ?? ''}
                    onChange={(e) => handleCategory(c._id, e.target.value)}
                    className="w-48 rounded-md border border-border bg-background px-3 py-1.5 text-sm"
                  >
                    <option value="">Settings default</option>
                    {boxes.map((b) => <option key={b._id} value={b._id}>{b.name}</option>)}
                  </select>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
