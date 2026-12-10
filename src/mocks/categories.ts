import { Category } from '@/types';

/**
 * TEMPORARY MOCK DATA
 * Replace with GET /api/v1/categories when backend is connected.
 */
export const MOCK_CATEGORIES: Category[] = [
  {
    id: 'cat-carry',
    slug: 'modular-carry',
    name: 'Modular Carry',
    eyebrow: '01 / Daily Transit',
    description:
      'Weatherproof ballistic Cordura packs, magnetic slings, and modular internal organization.',
    image: '/images/backpack-obsidian.jpg',
    productCount: 4,
  },
  {
    id: 'cat-apparel',
    slug: 'technical-apparel',
    name: 'Technical Apparel',
    eyebrow: '02 / Adaptive Layers',
    description:
      'Seam-sealed 3-layer outerwear and superfine merino essentials cut for architectural movement.',
    image: '/images/shell-jacket.jpg',
    productCount: 3,
  },
  {
    id: 'cat-desk',
    slug: 'desk-instruments',
    name: 'Desk Instruments',
    eyebrow: '03 / Studio Hardware',
    description:
      'CNC-machined anodized aluminum lamps, acoustic accessories, and tactile workspace tools.',
    image: '/images/desk-lamp.jpg',
    productCount: 3,
  },
  {
    id: 'cat-travel',
    slug: 'travel-systems',
    name: 'Travel Systems',
    eyebrow: '04 / Long Haul',
    description:
      'Vegetable-tanned leather goods, minimalist timepieces, and cabin-calibrated transit systems.',
    image: '/images/leather-wallet.jpg',
    productCount: 3,
  },
];
