import { Input, Select } from '@/components/ui';
import { NIGERIAN_STATES, STORE } from '@/config/store';
import { COUNTRY_OPTIONS } from '@/utils/countries';

export interface AddressValue {
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}

interface AddressFieldsProps {
  value: AddressValue;
  onChange: (field: keyof AddressValue, value: string) => void;
  errors?: Partial<Record<keyof AddressValue, string>>;
}

const STATE_OPTIONS = [
  { value: '', label: 'Select state' },
  ...NIGERIAN_STATES.map((s) => ({ value: s, label: s })),
];

/** Street, city, state and country fields. Nigeria gets a state picker; abroad gets free text. */
export function AddressFields({ value, onChange, errors = {} }: AddressFieldsProps) {
  const domestic = value.country === STORE.country;

  return (
    <div className="space-y-4">
      <Select
        label="Country"
        required
        options={COUNTRY_OPTIONS}
        value={value.country}
        onChange={(e) => {
          onChange('country', e.target.value);
          onChange('state', '');
        }}
      />
      <Input
        label="Street Address"
        required
        placeholder={domestic ? '14 Admiralty Way' : 'House number and street'}
        value={value.addressLine1}
        onChange={(e) => onChange('addressLine1', e.target.value)}
        error={errors.addressLine1}
      />
      <Input
        label="Apartment, Estate, Landmark (Optional)"
        placeholder={domestic ? 'Lekki Phase 1, opposite the filling station' : 'Apartment, suite, unit'}
        value={value.addressLine2 ?? ''}
        onChange={(e) => onChange('addressLine2', e.target.value)}
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <Input
          label={domestic ? 'City / Area' : 'City'}
          required
          placeholder={domestic ? 'Lekki' : undefined}
          value={value.city}
          onChange={(e) => onChange('city', e.target.value)}
          error={errors.city}
        />
        {domestic ? (
          <Select
            label="State"
            required
            options={STATE_OPTIONS}
            value={value.state}
            onChange={(e) => onChange('state', e.target.value)}
            error={errors.state}
          />
        ) : (
          <Input
            label="State / Province / Region"
            required
            value={value.state}
            onChange={(e) => onChange('state', e.target.value)}
            error={errors.state}
          />
        )}
        <Input
          label={domestic ? 'Postal Code (Optional)' : 'Postal / ZIP Code'}
          required={!domestic}
          value={value.postalCode}
          onChange={(e) => onChange('postalCode', e.target.value)}
          error={errors.postalCode}
        />
      </div>
    </div>
  );
}

export function validateAddress(value: AddressValue) {
  const errors: Partial<Record<keyof AddressValue, string>> = {};
  if (!value.addressLine1.trim()) errors.addressLine1 = 'Street address is required.';
  if (!value.city.trim()) errors.city = 'City is required.';
  if (!value.state.trim()) errors.state = 'State is required.';
  if (value.country !== STORE.country && !value.postalCode.trim()) {
    errors.postalCode = 'Postal code is required outside Nigeria.';
  }
  return errors;
}
