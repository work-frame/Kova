import { Review } from '@/types';

/**
 * TEMPORARY MOCK DATA
 * Replace with GET /api/v1/products/:id/reviews when backend is connected.
 */
export const MOCK_REVIEWS: Review[] = [
  {
    id: 'rev-1',
    productId: 'prod-monolith-pack',
    author: 'Marcus Lindqvist',
    location: 'Stockholm, SE',
    verifiedPurchase: true,
    rating: 5,
    title: 'Zero visual noise, extraordinary structure',
    body: 'I commute by bike year-round and carry a 16-inch workstation plus camera kit. The shell stands upright on its own even when half-empty, and the Aquaguard zips shrugged off twenty minutes of sleet without a drop getting inside.',
    variantPurchased: 'Obsidian Matte / 26L',
    helpfulCount: 34,
    createdAt: '2026-10-14T09:12:00Z',
  },
  {
    id: 'rev-2',
    productId: 'prod-monolith-pack',
    author: 'Elena Vance',
    location: 'San Francisco, US',
    verifiedPurchase: true,
    rating: 5,
    title: 'Finally a technical pack that belongs in client meetings',
    body: 'Most commuter packs look like hiking gear. KOVA nailed the proportion—clean matte weave, magnetic sternum clasp, and a hidden passport pocket that sits flush against the back panel.',
    variantPurchased: 'Obsidian Matte / 20L',
    helpfulCount: 19,
    createdAt: '2026-10-02T16:40:00Z',
  },
  {
    id: 'rev-3',
    productId: 'prod-monolith-pack',
    author: 'Kenji Takahashi',
    location: 'Tokyo, JP',
    verifiedPurchase: true,
    rating: 4,
    title: 'Thoughtful internal dividers',
    body: 'Build quality rivals bags twice the price. Only wish the side bottle sleeve accommodated a wider 1L insulated flask, though a 750ml fits cleanly.',
    variantPurchased: 'Sandstone / 26L',
    helpfulCount: 11,
    createdAt: '2026-09-18T11:05:00Z',
  },
  {
    id: 'rev-4',
    productId: 'prod-atelier-lamp',
    author: 'Clara Moreau',
    location: 'Zurich, CH',
    verifiedPurchase: true,
    rating: 5,
    title: 'Feels like a precision camera lens on the desk',
    body: 'The rotary brass dimmer has real mechanical weight with zero flicker at low brightness. Warm 2700K at night and crisp 4500K for architectural drafting.',
    variantPurchased: 'Anodized Obsidian / Standard',
    helpfulCount: 27,
    createdAt: '2026-10-20T14:22:00Z',
  },
  {
    id: 'rev-5',
    productId: 'prod-shell-01',
    author: 'Henrik Solberg',
    location: 'Oslo, NO',
    verifiedPurchase: true,
    rating: 5,
    title: 'Quiet fabric, stormproof seams',
    body: 'Unlike typical 3-layer hardshells that crinkle loudly indoors, the Japanese matte face fabric drapes like tailored suiting while remaining completely wind- and rain-proof.',
    variantPurchased: 'Obsidian / Size M',
    helpfulCount: 22,
    createdAt: '2026-11-01T08:15:00Z',
  },
  {
    id: 'rev-6',
    productId: 'prod-chronograph-01',
    author: 'David Chen',
    location: 'New York, US',
    verifiedPurchase: true,
    rating: 5,
    title: 'Dieter Rams purity on the wrist',
    body: 'Sapphire crystal clarity is phenomenal, and the 7.4mm bead-blasted titanium case disappears under a cuff. Quick-release leather strap breaks in within three days.',
    variantPurchased: 'Alabaster Dial / 38mm',
    helpfulCount: 41,
    createdAt: '2026-10-28T19:00:00Z',
  },
];

export interface TestimonialItem {
  id: string;
  quote: string;
  author: string;
  role: string;
  location: string;
  productName: string;
  productSlug: string;
}

export const MOCK_TESTIMONIALS: TestimonialItem[] = [
  {
    id: 'test-1',
    quote:
      'Every touchpoint—from the magnetic Fidlock hardware to the matte weave—feels deliberately engineered rather than decorated.',
    author: 'Soren Lindholm',
    role: 'Industrial Designer',
    location: 'Copenhagen',
    productName: 'Monolith 26L Pack',
    productSlug: 'monolith-commuter-pack',
  },
  {
    id: 'test-2',
    quote:
      'I replaced three separate travel pouches and an umbrella coat with two KOVA pieces. Nothing screams for attention, everything works.',
    author: 'Maya Alverez',
    role: 'Creative Director',
    location: 'New York',
    productName: 'Aero 3L Storm Shell',
    productSlug: 'aero-3l-storm-shell',
  },
  {
    id: 'test-3',
    quote:
      'The anodized desk lamp and machined tray turned a cluttered home studio into a calm space I actually look forward to sitting at.',
    author: 'Tarek Mansour',
    role: 'Principal Architect',
    location: 'London',
    productName: 'Atelier Task Lamp',
    productSlug: 'atelier-task-lamp',
  },
];
