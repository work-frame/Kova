import React, { useState } from 'react';
import { Button, Input, Select } from '@/components/ui';
import { useAuth } from '@/context/AuthContext';
import { useToast } from '@/context/ToastContext';
import { accountService } from '@/services/accountService';

export function AccountSettingsPage() {
  const { user, updateUser } = useAuth();
  const { showToast } = useToast();

  const [firstName, setFirstName] = useState(user?.firstName ?? '');
  const [lastName, setLastName] = useState(user?.lastName ?? '');
  const [phone, setPhone] = useState(user?.phone ?? '');
  const [currency, setCurrency] = useState(
    user?.preferences.preferredCurrency ?? 'USD'
  );
  const [orderUpdatesEmail, setOrderUpdatesEmail] = useState(
    user?.preferences.orderUpdatesEmail ?? true
  );
  const [editorialNewsletter, setEditorialNewsletter] = useState(
    user?.preferences.editorialNewsletter ?? true
  );
  const [saving, setSaving] = useState(false);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      await accountService.updateProfile({
        firstName,
        lastName,
        phone,
        preferences: {
          orderUpdatesEmail,
          orderUpdatesSms: false,
          editorialNewsletter,
          preferredCurrency: currency,
        },
      });
      updateUser({
        firstName,
        lastName,
        phone,
        preferences: {
          orderUpdatesEmail,
          orderUpdatesSms: false,
          editorialNewsletter,
          preferredCurrency: currency,
        },
      });
      showToast({
        variant: 'success',
        title: 'Account settings saved',
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-8">
      <form
        onSubmit={handleSave}
        className="rounded-2xl border border-[rgba(243,241,234,0.1)] bg-[#111114] p-6 space-y-6"
      >
        <div>
          <h2 className="font-display uppercase tracking-[-0.01em] text-lg text-[#f3f1ea]">
            Profile & Preferences
          </h2>
          <p className="mt-1 text-xs text-[#b5b2a8]">
            Update your personal details and communication preferences.
          </p>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="First Name"
            required
            value={firstName}
            onChange={(e) => setFirstName(e.target.value)}
          />
          <Input
            label="Last Name"
            required
            value={lastName}
            onChange={(e) => setLastName(e.target.value)}
          />
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <Input
            label="Phone Number"
            type="tel"
            value={phone}
            onChange={(e) => setPhone(e.target.value)}
          />
          <Select
            label="Preferred Currency"
            value={currency}
            onChange={(e) =>
              setCurrency(e.target.value as 'USD' | 'EUR' | 'GBP')
            }
            options={[
              { value: 'USD', label: 'USD ($) — United States' },
              { value: 'EUR', label: 'EUR (€) — Europe' },
              { value: 'GBP', label: 'GBP (£) — United Kingdom' },
            ]}
          />
        </div>

        <div className="border-t border-[rgba(243,241,234,0.1)] pt-5 space-y-3">
          <p className="text-xs font-semibold uppercase tracking-wider text-[#807f78]">
            Notifications
          </p>
          <label className="flex items-center justify-between gap-4 text-sm text-[#f3f1ea] cursor-pointer">
            <span>Order & dispatch tracking updates via email</span>
            <input
              type="checkbox"
              checked={orderUpdatesEmail}
              onChange={(e) => setOrderUpdatesEmail(e.target.checked)}
              className="h-4 w-4 rounded accent-[#ff3b1d]"
            />
          </label>
          <label className="flex items-center justify-between gap-4 text-sm text-[#f3f1ea] cursor-pointer">
            <span>Quarterly KOVA Studio Dispatch & release notes</span>
            <input
              type="checkbox"
              checked={editorialNewsletter}
              onChange={(e) => setEditorialNewsletter(e.target.checked)}
              className="h-4 w-4 rounded accent-[#ff3b1d]"
            />
          </label>
        </div>

        <div className="flex justify-end pt-2">
          <Button type="submit" isLoading={saving}>
            Save Changes
          </Button>
        </div>
      </form>
    </div>
  );
}
