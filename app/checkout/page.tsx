'use client'

import { useState, useEffect } from 'react'
import dynamic from 'next/dynamic'
import { useRouter } from 'next/navigation'
import { m, AnimatePresence } from 'framer-motion'
import { useUser } from '@clerk/nextjs'
import { useQuery, useMutation } from 'convex/react'
import { api } from '@/convex/_generated/api'
import { useCart } from '@/lib/CartContext'
import { toast } from 'sonner'
import type { Id } from '@/convex/_generated/dataModel'
import Link from 'next/link'
import { SignInButton, SignUpButton } from '@clerk/nextjs'
import { useForm } from 'react-hook-form'
import { zodResolver } from '@hookform/resolvers/zod'
import { z } from 'zod'
import SmartImage from '@/components/ui/SmartImage'
import { getErrorMessage } from '@/lib/errors'
import { formatPrice } from '@/lib/format'
import { DeliveryPanel, useDeliveryQuote } from './DeliveryOptions'

// The payment step is only needed at the end, so it's kept out of the
// checkout page's initial bundle and fetched when the user reaches Payment.
const PaymentStep = dynamic(() => import('./PaymentStep'), {
  ssr: false,
  loading: () => (
    <div className="flex items-center justify-center py-16">
      <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
    </div>
  ),
})

const STEPS = ['Address', 'Review', 'Payment'] as const
type Step = (typeof STEPS)[number]

const addressSchema = z.object({
  label: z.string().min(1, 'Label is required'),
  name: z.string().min(2, 'Full name is required'),
  street: z.string().min(5, 'Street address is required'),
  suburb: z.string().trim().min(2, 'Suburb is required'),
  city: z.string().min(2, 'City is required'),
  province: z.string().min(2, 'Province is required'),
  postalCode: z.string().min(4, 'Valid postal code is required'),
  country: z.string().min(2, 'Country is required'),
  phone: z.string().min(7, 'Valid phone number is required'),
})

type AddressFormData = z.infer<typeof addressSchema>

const guestSchema = addressSchema.omit({ label: true }).extend({
  email: z.string().trim().email('Enter a valid email address'),
})

type GuestFormData = z.infer<typeof guestSchema>

const defaultAddressValues: AddressFormData = {
  label: 'Home',
  name: '',
  street: '',
  suburb: '',
  city: '',
  province: '',
  postalCode: '',
  country: 'South Africa',
  phone: '',
}

export default function CheckoutPage() {
  const router = useRouter()
  const { user, isLoaded: isUserLoaded } = useUser()
  const { items, totalPrice } = useCart()
  const addresses = useQuery(api.addresses.listByUser)
  const addAddress = useMutation(api.addresses.add)
  const createOrder = useMutation(api.orders.create)
  const createGuestOrder = useMutation(api.orders.createGuest)
  const storeSettings = useQuery(api.settings.get)
const taxEnabled = storeSettings?.taxEnabled ?? false
const taxRatePercent = storeSettings?.taxRate ?? 0

const [currentStep, setCurrentStep] = useState<Step>('Address')
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null)
  const [showAddForm, setShowAddForm] = useState(false)
  const [savingAddress, setSavingAddress] = useState(false)
  const [convexOrderId, setConvexOrderId] = useState<string | null>(null)
  /** What the order was priced at when it was created (rand). */
  const [orderTotal, setOrderTotal] = useState(0)
  const [isProcessing, setIsProcessing] = useState(false)
  // Checking out without an account: their details, and the order and token
  // once it is created (so going back and forth reuses the same order).
  const [isGuest, setIsGuest] = useState(false)
  const [guestDetails, setGuestDetails] = useState<GuestFormData | null>(null)
  const [guestOrder, setGuestOrder] = useState<{ id: Id<'orders'>; token: string } | null>(null)

  // Optional business details for the invoice.
  const [company, setCompany] = useState({ name: '', vatNumber: '' })
  const companyArg = company.name.trim()
    ? { name: company.name, vatNumber: company.vatNumber.trim() || undefined }
    : undefined

  const [appliedCode, setAppliedCode] = useState<string | null>(null)
  const promoCheck = useQuery(
    api.promotions.check,
    appliedCode
      ? {
          code: appliedCode,
          items: items.map((item) => ({ productId: item._id as Id<'products'>, quantity: item.quantity })),
        }
      : 'skip',
  )
  const discount = promoCheck?.ok ? promoCheck.discount : 0

  // Delivery: the flat rate, collect in store, or a live Courier Guy quote
  // for the chosen address. The server re-checks whichever applies.
  const cartItems = items.map((item) => ({ productId: item._id as Id<'products'>, quantity: item.quantity }))
  const shippingInfo = useQuery(api.courier.checkoutShipping, { items: cartItems })
  const deliveryMode = shippingInfo?.mode ?? 'flat'
  const reviewAddress = isGuest ? guestDetails : addresses?.find((a) => a._id === selectedAddressId)
  const deliveryQuote = useDeliveryQuote(currentStep !== 'Address' && deliveryMode === 'quote', cartItems, reviewAddress)
  const [chosenLevel, setChosenLevel] = useState<string | null>(null)
  const chosenOption = deliveryQuote.status === 'ready'
    ? deliveryQuote.options.find((o) => o.code === chosenLevel) ?? deliveryQuote.options[0]
    : null
  // null while the price isn't known yet.
  const shipping: number | null =
    deliveryMode === 'collect' ? 0
      : deliveryMode === 'quote' ? chosenOption?.price ?? null
        : shippingInfo?.flatRate ?? null
const tax = taxEnabled ? (totalPrice - discount) * (taxRatePercent / 100) : 0
  const grandTotal = totalPrice - discount + (shipping ?? 0) + tax

  // Redirect if cart is empty
  useEffect(() => {
    if (items.length === 0 && isUserLoaded) {
      router.push('/cart')
    }
  }, [items.length, isUserLoaded, router])

  // Auto-select a default address, or show the add form, once addresses load.
  // Adjusting state during render (rather than in an effect) avoids an extra
  // cascading render.
  const [prevAddresses, setPrevAddresses] = useState(addresses)
  if (addresses !== prevAddresses) {
    setPrevAddresses(addresses)
    if (addresses && addresses.length > 0 && !selectedAddressId) {
      const defaultAddr = addresses.find((a) => a.isDefault)
      setSelectedAddressId(defaultAddr?._id ?? addresses[0]._id)
    }
    if (addresses && addresses.length === 0) {
      setShowAddForm(true)
    }
  }

  const selectedAddress = addresses?.find((a) => a._id === selectedAddressId)

  const handleSaveAddress = async (data: AddressFormData) => {
    if (!user?.id) return
    setSavingAddress(true)
    try {
      const newId = await addAddress({
        type: 'shipping' as const,
        ...data,
        isDefault: (addresses?.length ?? 0) === 0,
      })
      setSelectedAddressId(newId)
      setShowAddForm(false)
      toast.success('Address saved')
    } catch (err) {
      toast.error(getErrorMessage(err, 'Failed to save address'))
    } finally {
      setSavingAddress(false)
    }
  }

  const handleContinueToReview = () => {
    if (!selectedAddressId || !selectedAddress) {
      toast.error('Please select a delivery address.')
      return
    }
    setCurrentStep('Review')
  }

  const handleGuestDetails = (data: GuestFormData) => {
    setGuestDetails(data)
    setCurrentStep('Review')
  }

  const handleContinueToPayment = async () => {
    if (isGuest ? !guestDetails : !user?.id || !selectedAddress) return
    if (shipping === null) return
    const delivery = deliveryMode === 'quote' && deliveryQuote.status === 'ready' && chosenOption
      ? { quoteId: deliveryQuote.quoteId, serviceLevelCode: chosenOption.code }
      : undefined
    setIsProcessing(true)
    try {
      // Send only what was chosen: the server prices the order itself.
      const promoCode = promoCheck?.ok ? promoCheck.code : undefined
      let created
      if (isGuest && guestDetails) {
        const { email, ...address } = guestDetails
        const guestCreated = await createGuestOrder({
          items: cartItems,
          email,
          address,
          promoCode,
          company: companyArg,
          delivery,
          previous: guestOrder ?? undefined,
        })
        setGuestOrder({ id: guestCreated.orderId, token: guestCreated.guestToken })
        created = guestCreated
      } else {
        created = await createOrder({
          items: cartItems,
          shippingAddressId: selectedAddress!._id as Id<'addresses'>,
          promoCode,
          company: companyArg,
          delivery,
        })
      }
      if (Math.abs(created.total - grandTotal) >= 0.01) {
        toast.warning(
          `Prices have been updated. Your order total is ${formatPrice(created.total)}.`,
        )
      }
      setConvexOrderId(created.orderId)
      setOrderTotal(created.total)
      setCurrentStep('Payment')
    } catch (err) {
      const message = getErrorMessage(err, 'Failed to create order')
      toast.error(message)
      // An expired or out-of-date delivery price: fetch fresh options.
      if (deliveryQuote.status === 'ready' && /delivery option|delivery price/i.test(message)) deliveryQuote.retry()
    } finally {
      setIsProcessing(false)
    }
  }

  const stepIndex = STEPS.indexOf(currentStep)

  if (!isUserLoaded || items.length === 0) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
      </div>
    )
  }

  if (!user && !isGuest) {
    return (
      <>
        <div className="hero-gradient text-primary-foreground py-12 md:py-16">
          <div className="container mx-auto px-4">
            <h1 className="font-display text-3xl md:text-4xl lg:text-5xl tracking-wide mb-2">
              CHECKOUT
            </h1>
            <p className="text-primary-foreground/70">
              Sign in or check out as a guest
            </p>
          </div>
        </div>
        <div className="container mx-auto px-4 py-12">
          <div className="max-w-md mx-auto bg-white rounded-xl border border-slate-200 shadow-sm p-8 text-center">
            <div className="w-16 h-16 bg-accent/10 rounded-full flex items-center justify-center mx-auto mb-6">
              <svg aria-hidden="true" className="w-8 h-8 text-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
              </svg>
            </div>
            <h2 className="text-xl font-bold text-foreground mb-2">How would you like to check out?</h2>
            <p className="text-muted-foreground mb-6">
              Sign in to use your saved addresses and see your orders later, or
              check out as a guest.
            </p>
            <div className="flex flex-col gap-3">
              <SignInButton mode="modal" forceRedirectUrl="/checkout">
                <button className="w-full bg-accent text-white px-6 py-3 rounded-lg font-medium transition hover:brightness-110">
                  Sign In
                </button>
              </SignInButton>
              <SignUpButton mode="modal" forceRedirectUrl="/checkout">
                <button className="w-full border border-accent text-accent px-6 py-3 rounded-lg font-medium transition hover:bg-accent/5">
                  Create Account
                </button>
              </SignUpButton>
              <div className="flex items-center gap-3 my-1 text-xs text-muted-foreground">
                <span className="h-px flex-1 bg-border" />
                or
                <span className="h-px flex-1 bg-border" />
              </div>
              <button
                onClick={() => setIsGuest(true)}
                className="w-full border border-border text-foreground px-6 py-3 rounded-lg font-medium transition hover:bg-secondary"
              >
                Continue as Guest
              </button>
            </div>
            <Link href="/cart" className="block mt-6 text-sm text-muted-foreground hover:text-accent transition-colors">
              &larr; Back to Cart
            </Link>
          </div>
        </div>
      </>
    )
  }

  return (
    <>
      {/* Header */}
      <div className="hero-gradient text-primary-foreground py-12 md:py-16">
        <div className="container mx-auto px-4">
          <m.h1
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5 }}
            className="font-display text-3xl md:text-4xl lg:text-5xl tracking-wide mb-4"
          >
            CHECKOUT
          </m.h1>

          {/* Step Indicators */}
          <m.div
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, delay: 0.1 }}
            className="flex items-center gap-2 md:gap-4"
          >
            {STEPS.map((step, i) => (
              <div key={step} className="flex items-center gap-2 md:gap-4">
                <button
                  onClick={() => {
                    if (i < stepIndex) setCurrentStep(step)
                  }}
                  disabled={i > stepIndex}
                  className={`flex items-center gap-2 transition ${
                    i <= stepIndex
                      ? 'text-primary-foreground'
                      : 'text-primary-foreground/40'
                  } ${i < stepIndex ? 'cursor-pointer hover:text-accent' : ''}`}
                >
                  <span
                    className={`w-8 h-8 rounded-full flex items-center justify-center text-sm font-bold transition ${
                      i < stepIndex
                        ? 'bg-accent text-accent-foreground'
                        : i === stepIndex
                          ? 'bg-primary-foreground text-primary'
                          : 'bg-primary-foreground/20 text-primary-foreground/50'
                    }`}
                  >
                    {i < stepIndex ? (
                      <svg aria-hidden="true" className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                      </svg>
                    ) : (
                      i + 1
                    )}
                  </span>
                  <span className="hidden sm:inline font-medium">{step}</span>
                </button>
                {i < STEPS.length - 1 && (
                  <div
                    className={`w-8 md:w-16 h-0.5 transition-colors ${
                      i < stepIndex ? 'bg-accent' : 'bg-primary-foreground/20'
                    }`}
                  />
                )}
              </div>
            ))}
          </m.div>
        </div>
      </div>

      {/* Content */}
      <div className="container mx-auto px-4 py-8">
        <div className="grid lg:grid-cols-3 gap-8">
          {/* Main Content */}
          <div className="lg:col-span-2">
            <AnimatePresence mode="wait">
              {currentStep === 'Address' && isGuest && (
                <GuestDetailsStep
                  key="guest"
                  defaultValues={guestDetails}
                  onContinue={handleGuestDetails}
                />
              )}
              {currentStep === 'Address' && !isGuest && (
                <AddressStep
                  key="address"
                  addresses={addresses ?? []}
                  selectedAddressId={selectedAddressId}
                  onSelectAddress={setSelectedAddressId}
                  showAddForm={showAddForm}
                  onToggleAddForm={setShowAddForm}
                  onSaveAddress={handleSaveAddress}
                  savingAddress={savingAddress}
                  onContinue={handleContinueToReview}
                />
              )}
              {currentStep === 'Review' && (
                <ReviewStep
                  key="review"
                  items={items}
                  selectedAddress={isGuest ? guestDetails! : selectedAddress!}
                  email={isGuest ? guestDetails?.email : undefined}
                  discount={discount}
                  promoCode={promoCheck?.ok ? promoCheck.code : undefined}
                  company={company}
                  onCompanyChange={setCompany}
                  shipping={shipping}
                  delivery={
                    <DeliveryPanel
                      mode={deliveryMode}
                      collectFrom={shippingInfo?.collectFrom ?? null}
                      quote={deliveryQuote}
                      selected={chosenOption}
                      onSelect={setChosenLevel}
                    />
                  }
                  collect={deliveryMode === 'collect'}
                  tax={tax}
                  taxEnabled={taxEnabled}
                  taxRatePercent={taxRatePercent}
                  grandTotal={grandTotal}
                  totalPrice={totalPrice}
                  onBack={() => setCurrentStep('Address')}
                  onContinue={handleContinueToPayment}
                  isProcessing={isProcessing}
                />
              )}
              {currentStep === 'Payment' && (
                <PaymentStep
                  key="payment"
                  convexOrderId={convexOrderId!}
                  guestToken={isGuest ? guestOrder?.token : undefined}
                  total={orderTotal}
                  onBack={() => setCurrentStep('Review')}
                />
              )}
            </AnimatePresence>
          </div>

          {/* Order Summary Sidebar */}
          <div className="lg:col-span-1">
            <OrderSidebar items={items} totalPrice={totalPrice} discount={discount} shipping={shipping} tax={tax} taxEnabled={taxEnabled} taxRatePercent={taxRatePercent} grandTotal={grandTotal}>
              <PromoCodeBox
                appliedCode={appliedCode}
                check={promoCheck}
                locked={currentStep === 'Payment'}
                onApply={setAppliedCode}
                onRemove={() => setAppliedCode(null)}
              />
            </OrderSidebar>
          </div>
        </div>
      </div>
    </>
  )
}

/* ─── Address Step ─── */
interface AddressStepProps {
  addresses: Array<{
    _id: string
    label?: string
    name: string
    street: string
    suburb?: string
    city: string
    province?: string
    postalCode: string
    country: string
    phone?: string
    isDefault?: boolean
  }>
  selectedAddressId: string | null
  onSelectAddress: (id: string) => void
  showAddForm: boolean
  onToggleAddForm: (show: boolean) => void
  onSaveAddress: (data: AddressFormData) => Promise<void>
  savingAddress: boolean
  onContinue: () => void
}

function AddressStep({
  addresses,
  selectedAddressId,
  onSelectAddress,
  showAddForm,
  onToggleAddForm,
  onSaveAddress,
  savingAddress,
  onContinue,
}: AddressStepProps) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<AddressFormData>({
    resolver: zodResolver(addressSchema),
    defaultValues: defaultAddressValues,
  })

  return (
    <m.div
      initial={{ opacity: 0, x: -20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      transition={{ duration: 0.3 }}
    >
      <h2 className="text-2xl font-bold text-foreground mb-6">Delivery Address</h2>

      {addresses.length > 0 && (
        <div className="space-y-3 mb-6">
          {addresses.map((addr) => (
            <label
              key={addr._id}
              className={`flex items-start gap-4 p-4 rounded-xl border-2 cursor-pointer transition ${
                selectedAddressId === addr._id
                  ? 'border-accent bg-accent/5'
                  : 'border-border hover:border-accent/40'
              }`}
            >
              <input
                type="radio"
                name="address"
                checked={selectedAddressId === addr._id}
                onChange={() => onSelectAddress(addr._id)}
                className="mt-1 h-4 w-4 text-accent accent-[oklch(0.75_0.183_47.752)]"
              />
              <div className="flex-1">
                <div className="flex items-center gap-2 mb-1">
                  <span className="font-semibold text-foreground">{addr.label}</span>
                  {addr.isDefault && (
                    <span className="bg-accent/10 text-accent text-xs px-2 py-0.5 rounded-full font-medium">
                      Default
                    </span>
                  )}
                </div>
                <p className="text-sm text-foreground">{addr.name}</p>
                <p className="text-sm text-muted-foreground">{addr.street}</p>
                {addr.suburb && <p className="text-sm text-muted-foreground">{addr.suburb}</p>}
                <p className="text-sm text-muted-foreground">
                  {addr.city}, {addr.province} {addr.postalCode}
                </p>
                <p className="text-sm text-muted-foreground">{addr.phone}</p>
              </div>
            </label>
          ))}
        </div>
      )}

      {showAddForm && (
        <m.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: 'auto' }}
          exit={{ opacity: 0, height: 0 }}
          className="bg-card rounded-xl p-6 card-shadow mb-6"
        >
          <h3 className="font-semibold text-lg text-foreground mb-4">New Address</h3>
          <form onSubmit={handleSubmit(onSaveAddress)} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="checkout-label" className="block text-sm font-medium text-foreground mb-1">Label</label>
                <select id="checkout-label" {...register('label')} className="input-styled">
                  <option value="Home">Home</option>
                  <option value="Work">Work</option>
                  <option value="Other">Other</option>
                </select>
              </div>
              <div>
                <label htmlFor="checkout-name" className="block text-sm font-medium text-foreground mb-1">Full Name *</label>
                <input
                  id="checkout-name" autoComplete="name" {...register('name')}
                  placeholder="Full name"
                  aria-invalid={errors.name ? true : undefined} className={`input-styled ${errors.name ? 'border-red-500 focus:border-red-500' : ''}`}
                />
                {errors.name && <p role="alert" className="text-xs text-red-600 mt-1">{errors.name.message}</p>}
              </div>
            </div>
            <div>
              <label htmlFor="checkout-street" className="block text-sm font-medium text-foreground mb-1">Street Address *</label>
              <input
                id="checkout-street" autoComplete="street-address" {...register('street')}
                placeholder="123 Main Street, Apt 4B"
                aria-invalid={errors.street ? true : undefined} className={`input-styled ${errors.street ? 'border-red-500 focus:border-red-500' : ''}`}
              />
              {errors.street && <p role="alert" className="text-xs text-red-600 mt-1">{errors.street.message}</p>}
            </div>
            <div>
              <label htmlFor="checkout-suburb" className="block text-sm font-medium text-foreground mb-1">Suburb *</label>
              <input
                id="checkout-suburb" autoComplete="address-level3" {...register('suburb')}
                placeholder="Sandton"
                aria-invalid={errors.suburb ? true : undefined} className={`input-styled ${errors.suburb ? 'border-red-500 focus:border-red-500' : ''}`}
              />
              {errors.suburb && <p role="alert" className="text-xs text-red-600 mt-1">{errors.suburb.message}</p>}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="checkout-city" className="block text-sm font-medium text-foreground mb-1">City *</label>
                <input
                  id="checkout-city" autoComplete="address-level2" {...register('city')}
                  placeholder="Johannesburg"
                  aria-invalid={errors.city ? true : undefined} className={`input-styled ${errors.city ? 'border-red-500 focus:border-red-500' : ''}`}
                />
                {errors.city && <p role="alert" className="text-xs text-red-600 mt-1">{errors.city.message}</p>}
              </div>
              <div>
                <label htmlFor="checkout-province" className="block text-sm font-medium text-foreground mb-1">Province *</label>
                <input
                  id="checkout-province" autoComplete="address-level1" {...register('province')}
                  placeholder="Gauteng"
                  aria-invalid={errors.province ? true : undefined} className={`input-styled ${errors.province ? 'border-red-500 focus:border-red-500' : ''}`}
                />
                {errors.province && <p role="alert" className="text-xs text-red-600 mt-1">{errors.province.message}</p>}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label htmlFor="checkout-postalCode" className="block text-sm font-medium text-foreground mb-1">Postal Code *</label>
                <input
                  id="checkout-postalCode" autoComplete="postal-code" {...register('postalCode')}
                  placeholder="2000"
                  aria-invalid={errors.postalCode ? true : undefined} className={`input-styled ${errors.postalCode ? 'border-red-500 focus:border-red-500' : ''}`}
                />
                {errors.postalCode && <p role="alert" className="text-xs text-red-600 mt-1">{errors.postalCode.message}</p>}
              </div>
              <div>
                <label htmlFor="checkout-phone" className="block text-sm font-medium text-foreground mb-1">Phone *</label>
                <input
                  id="checkout-phone" autoComplete="tel" {...register('phone')}
                  type="tel"
                  placeholder="+27 12 345 6789"
                  aria-invalid={errors.phone ? true : undefined} className={`input-styled ${errors.phone ? 'border-red-500 focus:border-red-500' : ''}`}
                />
                {errors.phone && <p role="alert" className="text-xs text-red-600 mt-1">{errors.phone.message}</p>}
              </div>
            </div>
            <div>
              <label htmlFor="checkout-country" className="block text-sm font-medium text-foreground mb-1">Country</label>
              <input
                id="checkout-country" autoComplete="country-name" {...register('country')}
                className="input-styled"
              />
            </div>
            <div className="flex flex-col sm:flex-row gap-3">
              <button
                type="submit"
                disabled={savingAddress}
                className="btn-accent w-full md:w-auto text-white disabled:opacity-50"
              >
                {savingAddress ? 'Saving…' : 'Save Address'}
              </button>
              {addresses.length > 0 && (
                <button
                  type="button"
                  onClick={() => onToggleAddForm(false)}
                  className="px-6 py-3 rounded-lg border border-border text-foreground hover:bg-secondary transition-colors w-full md:w-auto"
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
        </m.div>
      )}

      <div className="mt-8 flex flex-col lg:flex-row gap-4">
        {!showAddForm && addresses.length < 3 && (
          <button
            onClick={() => onToggleAddForm(true)}
            className="p-4 rounded-xl border-2 border-dashed border-border hover:border-accent/40 transition-colors text-muted-foreground hover:text-accent flex items-center justify-center gap-2"
          >
            <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            Add New Address
          </button>
        )}
        <button
          onClick={onContinue}
          disabled={!selectedAddressId}
          className="btn-accent text-white disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          Continue to Review
          <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
          </svg>
        </button>
      </div>
    </m.div>
  )
}

function shippingLabel(shipping: number | null) {
  if (shipping === null) return 'At review'
  return shipping === 0 ? 'Free' : formatPrice(shipping)
}

/* ─── Review Step ─── */
interface ReviewStepProps {
  items: Array<{ _id: string; name: string; price: number; quantity: number; image?: string; category?: string }>
  selectedAddress: {
    label?: string
    name: string
    street: string
    suburb?: string
    city: string
    province?: string
    postalCode: string
    country: string
    phone?: string
  }
  /** Shown for guest checkouts, where the order confirmation will be sent. */
  email?: string
  discount: number
  promoCode?: string
  company: { name: string; vatNumber: string }
  onCompanyChange: (company: { name: string; vatNumber: string }) => void
  /** null until the delivery price is known; Continue waits for it. */
  shipping: number | null
  delivery: React.ReactNode
  collect: boolean
  tax: number
  taxEnabled: boolean
  taxRatePercent: number
  grandTotal: number
  totalPrice: number
  onBack: () => void
  onContinue: () => void
  isProcessing: boolean
}

function ReviewStep({
  items,
  selectedAddress,
  email,
  discount,
  promoCode,
  company,
  onCompanyChange,
  shipping,
  delivery,
  collect,
  tax,
  taxEnabled,
  taxRatePercent,
  grandTotal,
  totalPrice,
  onBack,
  onContinue,
  isProcessing,
}: ReviewStepProps) {
  return (
    <m.div
      initial={{ opacity: 0, x: -20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      transition={{ duration: 0.3 }}
    >
      <h2 className="text-2xl font-bold text-foreground mb-6">Review Your Order</h2>

      {/* Delivery Address */}
      <div className="bg-card rounded-xl p-5 card-shadow mb-6">
        <h3 className="font-semibold text-foreground mb-3 flex items-center gap-2">
          <svg aria-hidden="true" className="w-5 h-5 text-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
          {collect ? 'Your Details' : 'Delivering To'}
        </h3>
        <p className="font-medium text-foreground">{selectedAddress.name}</p>
        <p className="text-sm text-muted-foreground">{selectedAddress.street}</p>
        {selectedAddress.suburb && <p className="text-sm text-muted-foreground">{selectedAddress.suburb}</p>}
        <p className="text-sm text-muted-foreground">
          {selectedAddress.city}, {selectedAddress.province} {selectedAddress.postalCode}
        </p>
        <p className="text-sm text-muted-foreground">{selectedAddress.phone}</p>
        {email && (
          <p className="text-sm text-muted-foreground mt-2">
            Order updates go to <span className="text-foreground">{email}</span>
          </p>
        )}
      </div>

      {delivery}

      {/* Company details for the invoice */}
      <CompanyDetails company={company} onChange={onCompanyChange} />

      {/* Items */}
      <div className="bg-card rounded-xl p-5 card-shadow mb-6">
        <h3 className="font-semibold text-foreground mb-4 flex items-center gap-2">
          <svg aria-hidden="true" className="w-5 h-5 text-accent" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4" />
          </svg>
          Items ({items.length})
        </h3>
        <div className="space-y-4">
          {items.map((item) => (
            <div key={item._id} className="flex gap-4">
              <div className="relative w-16 h-16 bg-secondary rounded-lg overflow-hidden shrink-0">
                <SmartImage src={item.image || '/images/spares.webp'} alt={item.name} fill sizes="64px" className="object-cover" />
              </div>
              <div className="flex-1 min-w-0">
                <p className="font-medium text-foreground truncate">{item.name}</p>
                <p className="text-sm text-muted-foreground">Qty: {item.quantity}</p>
              </div>
              <p className="font-semibold text-foreground whitespace-nowrap">
                {formatPrice((item.price * item.quantity))}
              </p>
            </div>
          ))}
        </div>
      </div>

      {/* Price Breakdown */}
      <div className="bg-card rounded-xl p-5 card-shadow mb-8">
        <div className="space-y-2">
          <div className="flex justify-between text-muted-foreground">
            <span>Subtotal</span>
            <span>{formatPrice(totalPrice)}</span>
          </div>
          {discount > 0 && (
            <div className="flex justify-between text-green-700">
              <span>Discount{promoCode ? ` (${promoCode})` : ''}</span>
              <span>-{formatPrice(discount)}</span>
            </div>
          )}
          <div className="flex justify-between text-muted-foreground">
            <span>{collect ? 'Collection' : 'Shipping'}</span>
            <span>{shippingLabel(shipping)}</span>
          </div>
        {taxEnabled && (
          <div className="flex justify-between text-muted-foreground">
            <span>Tax ({taxRatePercent}%)</span>
            <span>{formatPrice(tax)}</span>
          </div>
        )}
          <div className="border-t border-border pt-2 mt-2">
            <div className="flex justify-between text-foreground">
              <span className="font-semibold text-lg">Total</span>
              <span className="font-bold text-xl">{formatPrice(grandTotal)}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Actions */}
      <div className="flex flex-col sm:flex-row gap-4">
        <button
          onClick={onBack}
          className="px-6 py-3 rounded-lg border border-border text-foreground hover:bg-secondary transition-colors flex items-center justify-center gap-2 w-full md:w-auto"
        >
          <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
          </svg>
          Back
        </button>
        <button
          onClick={onContinue}
          disabled={isProcessing || shipping === null}
          className="btn-accent flex items-center justify-center gap-2 disabled:opacity-50 text-white w-full md:w-auto"
        >
          {isProcessing ? (
            <>
              <div className="w-5 h-5 border-2 border-accent-foreground border-t-transparent rounded-full animate-spin" />
              Creating Order…
            </>
          ) : (
            <>
              Continue to Payment
              <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
              </svg>
            </>
          )}
        </button>
      </div>
    </m.div>
  )
}

/* ─── Order Sidebar ─── */
interface OrderSidebarProps {
  items: Array<{ _id: string; name: string; price: number; quantity: number; image?: string }>
  totalPrice: number
  discount: number
  children?: React.ReactNode
  shipping: number | null
  tax: number
  taxEnabled: boolean
  taxRatePercent: number
  grandTotal: number
}

function OrderSidebar({ items, totalPrice, discount, shipping, tax, taxEnabled, taxRatePercent, grandTotal, children }: OrderSidebarProps) {
  return (
    <m.div
      initial={{ opacity: 0, x: 20 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.4, delay: 0.2 }}
      className="bg-card rounded-xl p-6 card-shadow sticky top-24"
    >
      <h3 className="font-semibold text-lg text-foreground mb-4">Order Summary</h3>

      <div className="space-y-3 mb-4 max-h-60 overflow-y-auto">
        {items.map((item) => (
          <div key={item._id} className="flex gap-3">
            <div className="relative w-12 h-12 bg-secondary rounded-lg overflow-hidden shrink-0">
              <SmartImage src={item.image || '/images/spares.webp'} alt={item.name} fill sizes="48px" className="object-cover" />
            </div>
            <div className="flex-1 min-w-0">
              <p className="text-sm font-medium text-foreground truncate">{item.name}</p>
              <p className="text-xs text-muted-foreground">x{item.quantity}</p>
            </div>
            <p className="text-sm font-semibold text-foreground whitespace-nowrap">
              {formatPrice((item.price * item.quantity))}
            </p>
          </div>
        ))}
      </div>

      {children}

      <div className="border-t border-border pt-4 space-y-2">
        <div className="flex justify-between text-sm text-muted-foreground">
          <span>Subtotal</span>
          <span>{formatPrice(totalPrice)}</span>
        </div>
        {discount > 0 && (
          <div className="flex justify-between text-sm text-green-700">
            <span>Discount</span>
            <span>-{formatPrice(discount)}</span>
          </div>
        )}
        <div className="flex justify-between text-sm text-muted-foreground">
          <span>Shipping</span>
          <span>{shippingLabel(shipping)}</span>
        </div>
        {taxEnabled && (
          <div className="flex justify-between text-sm text-muted-foreground">
            <span>Tax ({taxRatePercent}%)</span>
            <span>{formatPrice(tax)}</span>
          </div>
        )}
        <div className="border-t border-border pt-2 mt-2">
          <div className="flex justify-between text-foreground">
            <span className="font-semibold">Total</span>
            <span className="font-bold text-lg">{formatPrice(grandTotal)}</span>
</div>
</div>
</div>

<Link href="/cart" className="block mt-4 text-center text-sm text-accent hover:underline">
        ← Edit Cart
      </Link>
    </m.div>
  )
}

/* ─── Promo Code ─── */
interface PromoCodeBoxProps {
  appliedCode: string | null
  check: { ok: true; code: string; name: string; discount: number } | { ok: false; message: string } | undefined
  /** No changes once the order has been created for payment. */
  locked: boolean
  onApply: (code: string) => void
  onRemove: () => void
}

function PromoCodeBox({ appliedCode, check, locked, onApply, onRemove }: PromoCodeBoxProps) {
  const [code, setCode] = useState('')

  if (appliedCode && check?.ok) {
    return (
      <div className="border-t border-border pt-4 mb-4 flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">
            Code <span className="font-mono">{check.code}</span> applied
          </p>
          <p className="text-xs text-muted-foreground truncate">{check.name}</p>
        </div>
        {!locked && (
          <button onClick={onRemove} className="text-sm text-accent hover:underline shrink-0">
            Remove
          </button>
        )}
      </div>
    )
  }
  if (locked) return null

  return (
    <form
      className="border-t border-border pt-4 mb-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (code.trim()) onApply(code.trim())
      }}
    >
      <label htmlFor="promo-code" className="block text-sm font-medium text-foreground mb-1">Promo code</label>
      <div className="flex gap-2">
        <input
          id="promo-code"
          name="promoCode"
          autoComplete="off"
          spellCheck={false}
          value={code}
          onChange={(e) => {
            setCode(e.target.value)
            if (appliedCode) onRemove()
          }}
          placeholder="Enter code"
          className="input-styled flex-1 min-w-0 uppercase"
        />
        <button
          type="submit"
          disabled={!code.trim() || (appliedCode !== null && check === undefined)}
          className="px-4 rounded-lg border border-accent text-accent font-medium hover:bg-accent/5 transition disabled:opacity-50"
        >
          Apply
        </button>
      </div>
      {appliedCode && check && !check.ok && (
        <p role="alert" className="text-xs text-red-600 mt-1">{check.message}</p>
      )}
    </form>
  )
}

/* ─── Guest Details Step ─── */
function GuestDetailsStep({
  defaultValues,
  onContinue,
}: {
  defaultValues: GuestFormData | null
  onContinue: (data: GuestFormData) => void
}) {
  const {
    register,
    handleSubmit,
    formState: { errors },
  } = useForm<GuestFormData>({
    resolver: zodResolver(guestSchema),
    defaultValues: defaultValues ?? { ...defaultAddressValues, email: '' },
  })

  const field = (
    name: Exclude<keyof GuestFormData, 'country'>,
    label: string,
    props: React.InputHTMLAttributes<HTMLInputElement>,
  ) => (
    <div>
      <label htmlFor={`guest-${name}`} className="block text-sm font-medium text-foreground mb-1">{label} *</label>
      <input
        id={`guest-${name}`}
        {...register(name)}
        {...props}
        aria-invalid={errors[name] ? true : undefined}
        className={`input-styled ${errors[name] ? 'border-red-500 focus:border-red-500' : ''}`}
      />
      {errors[name] && <p role="alert" className="text-xs text-red-600 mt-1">{errors[name]?.message}</p>}
    </div>
  )

  return (
    <m.div
      initial={{ opacity: 0, x: -20 }}
      animate={{ opacity: 1, x: 0 }}
      exit={{ opacity: 0, x: 20 }}
      transition={{ duration: 0.3 }}
    >
      <h2 className="text-2xl font-bold text-foreground mb-2">Your Details</h2>
      <p className="text-muted-foreground mb-6">
        We will send your order confirmation and delivery updates to this email.
      </p>
      <form onSubmit={handleSubmit(onContinue)} className="bg-card rounded-xl p-6 card-shadow space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {field('email', 'Email', { type: 'email', autoComplete: 'email', placeholder: 'you@example.com', spellCheck: false })}
          {field('name', 'Full Name', { autoComplete: 'name', placeholder: 'Full name' })}
        </div>
        {field('street', 'Street Address', { autoComplete: 'street-address', placeholder: '123 Main Street, Apt 4B' })}
        {field('suburb', 'Suburb', { autoComplete: 'address-level3', placeholder: 'Sandton' })}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {field('city', 'City', { autoComplete: 'address-level2', placeholder: 'Johannesburg' })}
          {field('province', 'Province', { autoComplete: 'address-level1', placeholder: 'Gauteng' })}
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {field('postalCode', 'Postal Code', { autoComplete: 'postal-code', placeholder: '2000' })}
          {field('phone', 'Phone', { type: 'tel', autoComplete: 'tel', placeholder: '+27 12 345 6789' })}
        </div>
        <div>
          <label htmlFor="guest-country" className="block text-sm font-medium text-foreground mb-1">Country</label>
          <input id="guest-country" autoComplete="country-name" {...register('country')} className="input-styled" />
        </div>
        <button
          type="submit"
          className="btn-accent text-white flex items-center justify-center gap-2 w-full md:w-auto"
        >
          Continue to Review
          <svg aria-hidden="true" className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14 5l7 7m0 0l-7 7m7-7H3" />
          </svg>
        </button>
      </form>
    </m.div>
  )
}

/* ─── Company Details ─── */
function CompanyDetails({
  company,
  onChange,
}: {
  company: { name: string; vatNumber: string }
  onChange: (company: { name: string; vatNumber: string }) => void
}) {
  const [open, setOpen] = useState(Boolean(company.name))

  return (
    <div className="bg-card rounded-xl p-5 card-shadow mb-6">
      <label className="flex items-center gap-3 cursor-pointer">
        <input
          type="checkbox"
          checked={open}
          onChange={(e) => {
            setOpen(e.target.checked)
            if (!e.target.checked) onChange({ name: '', vatNumber: '' })
          }}
          className="h-4 w-4 accent-[oklch(0.75_0.183_47.752)]"
        />
        <span className="font-medium text-foreground">Buying for a business? Add company details to your invoice</span>
      </label>
      {open && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
          <div>
            <label htmlFor="company-name" className="block text-sm font-medium text-foreground mb-1">Company name</label>
            <input
              id="company-name"
              autoComplete="organization"
              value={company.name}
              onChange={(e) => onChange({ ...company, name: e.target.value })}
              className="input-styled"
            />
          </div>
          <div>
            <label htmlFor="company-vat" className="block text-sm font-medium text-foreground mb-1">VAT number (optional)</label>
            <input
              id="company-vat"
              inputMode="numeric"
              autoComplete="off"
              value={company.vatNumber}
              onChange={(e) => onChange({ ...company, vatNumber: e.target.value })}
              placeholder="4123456789"
              className="input-styled"
            />
          </div>
        </div>
      )}
    </div>
  )
}
