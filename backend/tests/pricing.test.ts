import { describe, expect, it } from 'vitest';
import { allocate, couponDiscount, deliveryFor, vatFor, vatLabel } from '../src/modules/bag/pricing.js';

describe('bag maths (kobo)', () => {
  it('splits a discount across stores in proportion, adding up exactly', () => {
    const shares = allocate(4_850_000, [{ key: 'a', subtotalKobo: 40_000_000 }, { key: 'b', subtotalKobo: 8_500_000 }]);
    expect(shares.get('a')).toBe(4_000_000);
    expect(shares.get('b')).toBe(850_000);
    // awkward numbers: shares are whole kobo and the leftover kobo is not lost
    const odd = allocate(100, [{ key: 'x', subtotalKobo: 1 }, { key: 'y', subtotalKobo: 1 }, { key: 'z', subtotalKobo: 1 }]);
    expect([...odd.values()].reduce((a, b) => a + b, 0)).toBe(100);
    expect([...odd.values()].sort()).toEqual([33, 33, 34]);
    expect([...allocate(0, [{ key: 'a', subtotalKobo: 5 }]).values()]).toEqual([0]);
  });

  it('caps a discount at the subtotal', () => {
    expect(couponDiscount('PERCENT', 10, 48_500_000)).toBe(4_850_000);
    expect(couponDiscount('FIXED', 1_000_000, 600_000)).toBe(600_000);
    expect(couponDiscount('PERCENT', 10, 0)).toBe(0);
  });

  it('charges delivery once per parcel and frees it at the threshold', () => {
    const standard = { priceKobo: 500_000, freeOverKobo: 35_000_000 };
    expect(deliveryFor(standard, 34_999_999)).toBe(500_000);
    expect(deliveryFor(standard, 35_000_000)).toBe(0);
    expect(deliveryFor({ priceKobo: 1_200_000, freeOverKobo: null }, 90_000_000)).toBe(1_200_000);
    expect(deliveryFor(standard, 0)).toBe(0); // nothing to ship
  });

  it('charges 7.5% VAT on goods after discount, rounded to the kobo, and none on exports', () => {
    expect(vatFor('Nigeria', 8_500_000, 500_000)).toBe(637_500);
    expect(vatFor('Nigeria', 7_650_000, 500_000)).toBe(573_750);
    expect(vatFor('Nigeria', 3, 0)).toBe(0); // 0.225 kobo rounds to 0
    expect(vatFor('Nigeria', 7, 0)).toBe(1); // 0.525 kobo rounds to 1
    expect(vatFor('Ghana', 8_500_000, 500_000)).toBe(0);
    expect(vatFor('Nigeria', 8_500_000, 500_000, true)).toBe(675_000); // only if VAT_ON_DELIVERY is switched on
    expect(vatLabel('nigeria')).toBe('VAT (7.5%)');
    expect(vatLabel('United Kingdom')).toBe('VAT (0%, export)');
  });
});
