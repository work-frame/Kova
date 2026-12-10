import React, { useState } from 'react';
import { MapPin, Plus } from 'lucide-react';
import { Button, Input, Skeleton } from '@/components/ui';
import { SavedAddress } from '@/types';
import { STORE } from '@/config/store';
import { AddressFields, AddressValue, validateAddress } from './AddressFields';

export type AddressDraft = AddressValue & { phone: string };

interface DeliveryAddressCardProps {
  loading: boolean;
  address?: SavedAddress;
  defaultPhone: string;
  onSave: (draft: AddressDraft) => Promise<void>;
}

const EMPTY: AddressDraft = {
  addressLine1: '',
  addressLine2: '',
  city: '',
  state: '',
  postalCode: '',
  country: STORE.country,
  phone: '',
};

export function DeliveryAddressCard({ loading, address, defaultPhone, onSave }: DeliveryAddressCardProps) {
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<AddressDraft>(EMPTY);
  const [errors, setErrors] = useState<Partial<Record<keyof AddressDraft, string>>>({});

  const startEdit = () => {
    setDraft(
      address
        ? {
            addressLine1: address.addressLine1,
            addressLine2: address.addressLine2 ?? '',
            city: address.city,
            state: address.state,
            postalCode: address.postalCode,
            country: address.country,
            phone: address.phone,
          }
        : { ...EMPTY, phone: defaultPhone }
    );
    setErrors({});
    setEditing(true);
  };

  const update = (field: keyof AddressDraft, value: string) =>
    setDraft((prev) => ({ ...prev, [field]: value }));

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const found: Partial<Record<keyof AddressDraft, string>> = validateAddress(draft);
    if (!draft.phone.trim()) found.phone = 'A phone number helps the courier reach you.';
    setErrors(found);
    if (Object.keys(found).length) return;
    setSaving(true);
    try {
      await onSave(draft);
      setEditing(false);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
          Delivery Address
        </h2>
        {address && !editing ? (
          <button
            type="button"
            onClick={startEdit}
            className="text-xs font-medium text-[#ff3b1d] hover:underline cursor-pointer"
          >
            Edit
          </button>
        ) : (
          <MapPin className="h-4 w-4 text-[#807f78]" aria-hidden="true" />
        )}
      </div>

      {loading ? (
        <Skeleton className="h-20 w-full" />
      ) : editing ? (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <AddressFields value={draft} onChange={update} errors={errors} />
          <Input
            label="Phone for Courier"
            type="tel"
            required
            placeholder={draft.country === STORE.country ? '+234 803 000 0000' : 'Include country code'}
            value={draft.phone}
            onChange={(e) => update('phone', e.target.value)}
            error={errors.phone}
          />
          <div className="flex justify-end gap-2.5">
            <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
              Cancel
            </Button>
            <Button type="submit" size="sm" isLoading={saving}>
              Save Address
            </Button>
          </div>
        </form>
      ) : address ? (
        <div className="text-sm text-[#f3f1ea] leading-relaxed">
          <p className="font-medium">
            {address.firstName} {address.lastName}
          </p>
          <p className="text-[#b5b2a8] mt-1">
            {address.addressLine1}
            {address.addressLine2 ? `, ${address.addressLine2}` : ''}
            <br />
            {address.city}, {address.state} {address.postalCode}
            <br />
            {address.country}
            <br />
            {address.phone}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          <p className="text-sm text-[#b5b2a8]">
            No delivery address yet. Add one so checkout fills itself in next time.
          </p>
          <Button variant="outline" size="sm" leftIcon={<Plus className="h-4 w-4" />} onClick={startEdit}>
            Add Address
          </Button>
        </div>
      )}
    </div>
  );
}
