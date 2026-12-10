export type CategorySlug =
  | 'modular-carry'
  | 'technical-apparel'
  | 'desk-instruments'
  | 'travel-systems';

export interface Category {
  id: string;
  slug: CategorySlug;
  name: string;
  eyebrow: string;
  description: string;
  image: string;
  productCount: number;
}

export interface ProductColorOption {
  id: string;
  name: string;
  hex: string;
  image?: string;
}

export interface ProductSizeOption {
  id: string;
  label: string;
  detail?: string; // e.g., "26L · 48 × 31 × 17 cm" or "Chest 38–40 in"
}

export interface ProductVariant {
  id: string;
  sku: string;
  colorId: string;
  sizeId: string;
  price: number;
  compareAtPrice?: number;
  stock: number;
  inStock: boolean;
}

export interface ProductSpecification {
  label: string;
  value: string;
}

export interface Product {
  id: string;
  slug: string;
  sku: string;
  name: string;
  subtitle: string;
  category: CategorySlug;
  categoryName: string;
  price: number;
  compareAtPrice?: number;
  badge?: 'New Release' | 'Best Seller' | 'Limited' | 'Archive';
  rating: number;
  reviewCount: number;
  description: string;
  editorialNote: string;
  materials: string[];
  careInstructions: string[];
  specifications: ProductSpecification[];
  images: string[];
  colors: ProductColorOption[];
  sizes: ProductSizeOption[];
  variants: ProductVariant[];
  isFeatured?: boolean;
  isTrending?: boolean;
  isBestSeller?: boolean;
  createdAt: string;
}

export interface Review {
  id: string;
  productId: string;
  author: string;
  location: string;
  verifiedPurchase: boolean;
  rating: number;
  title: string;
  body: string;
  variantPurchased: string;
  helpfulCount: number;
  createdAt: string;
}

export type ProductSortOption =
  | 'featured'
  | 'newest'
  | 'price-asc'
  | 'price-desc'
  | 'rating-desc';

export interface ProductFilterParams {
  category?: CategorySlug | 'all';
  search?: string;
  minPrice?: number;
  maxPrice?: number;
  colors?: string[];
  inStockOnly?: boolean;
  minRating?: number;
  sort?: ProductSortOption;
  page?: number;
  pageSize?: number;
}
