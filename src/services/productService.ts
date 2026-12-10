import {
  ApiResponse,
  Category,
  CategorySlug,
  PaginatedResponse,
  Product,
  ProductFilterParams,
  Review,
} from '@/types';
import { MOCK_CATEGORIES } from '@/mocks/categories';
import { MOCK_PRODUCTS } from '@/mocks/products';
import { MOCK_REVIEWS, MOCK_TESTIMONIALS, TestimonialItem } from '@/mocks/reviews';
import { simulateNetworkDelay, ServiceError } from './apiClient';

/**
 * Product Catalog Service
 * Backend endpoints:
 * - GET /categories
 * - GET /products
 * - GET /products/:slug
 * - GET /products/:id/reviews
 */
export const productService = {
  async getCategories(): Promise<ApiResponse<Category[]>> {
    await simulateNetworkDelay(160);
    return {
      data: MOCK_CATEGORIES,
      meta: { timestamp: new Date().toISOString() },
    };
  },

  async getProducts(
    params: ProductFilterParams = {}
  ): Promise<PaginatedResponse<Product>> {
    await simulateNetworkDelay(220);

    const {
      category = 'all',
      search = '',
      minPrice,
      maxPrice,
      colors = [],
      inStockOnly = false,
      minRating = 0,
      sort = 'featured',
      page = 1,
      pageSize = 9,
    } = params;

    let filtered = [...MOCK_PRODUCTS];

    if (category && category !== 'all') {
      filtered = filtered.filter((p) => p.category === category);
    }

    if (search.trim()) {
      const q = search.trim().toLowerCase();
      filtered = filtered.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.subtitle.toLowerCase().includes(q) ||
          p.categoryName.toLowerCase().includes(q) ||
          p.sku.toLowerCase().includes(q)
      );
    }

    if (typeof minPrice === 'number') {
      filtered = filtered.filter((p) => p.price >= minPrice);
    }
    if (typeof maxPrice === 'number') {
      filtered = filtered.filter((p) => p.price <= maxPrice);
    }

    if (colors.length > 0) {
      const lowerColors = colors.map((c) => c.toLowerCase());
      filtered = filtered.filter((p) =>
        p.colors.some((c) => lowerColors.includes(c.id.toLowerCase()))
      );
    }

    if (inStockOnly) {
      filtered = filtered.filter((p) => p.variants.some((v) => v.inStock));
    }

    if (minRating > 0) {
      filtered = filtered.filter((p) => p.rating >= minRating);
    }

    switch (sort) {
      case 'price-asc':
        filtered.sort((a, b) => a.price - b.price);
        break;
      case 'price-desc':
        filtered.sort((a, b) => b.price - a.price);
        break;
      case 'rating-desc':
        filtered.sort((a, b) => b.rating - a.rating);
        break;
      case 'newest':
        filtered.sort(
          (a, b) =>
            new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        );
        break;
      case 'featured':
      default:
        filtered.sort(
          (a, b) => Number(Boolean(b.isFeatured)) - Number(Boolean(a.isFeatured))
        );
        break;
    }

    const total = filtered.length;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(Math.max(1, page), totalPages);
    const start = (safePage - 1) * pageSize;
    const items = filtered.slice(start, start + pageSize);

    return {
      items,
      total,
      page: safePage,
      pageSize,
      totalPages,
    };
  },

  async getProductBySlug(slug: string): Promise<ApiResponse<Product>> {
    await simulateNetworkDelay(200);
    const product = MOCK_PRODUCTS.find((p) => p.slug === slug);
    if (!product) {
      throw new ServiceError({
        code: 'PRODUCT_NOT_FOUND',
        message: 'The requested product could not be found.',
        status: 404,
      });
    }
    return {
      data: product,
      meta: { timestamp: new Date().toISOString() },
    };
  },

  async getRelatedProducts(
    category: CategorySlug,
    excludeId: string,
    limit = 4
  ): Promise<ApiResponse<Product[]>> {
    await simulateNetworkDelay(150);
    const sameCategory = MOCK_PRODUCTS.filter(
      (p) => p.category === category && p.id !== excludeId
    );
    const fallback = MOCK_PRODUCTS.filter(
      (p) => p.category !== category && p.id !== excludeId
    );
    return {
      data: [...sameCategory, ...fallback].slice(0, limit),
    };
  },

  async getProductReviews(productId: string): Promise<ApiResponse<Review[]>> {
    await simulateNetworkDelay(150);
    const matching = MOCK_REVIEWS.filter((r) => r.productId === productId);
    // Provide baseline verified studio reviews if product has fewer specific mocks
    const data = matching.length > 0 ? matching : MOCK_REVIEWS.slice(0, 2);
    return { data };
  },

  async getHomeHighlights(): Promise<
    ApiResponse<{
      featured: Product[];
      trending: Product[];
      bestSellers: Product[];
      testimonials: TestimonialItem[];
    }>
  > {
    await simulateNetworkDelay(180);
    return {
      data: {
        featured: MOCK_PRODUCTS.filter((p) => p.isFeatured),
        trending: MOCK_PRODUCTS.filter((p) => p.isTrending),
        bestSellers: MOCK_PRODUCTS.filter((p) => p.isBestSeller),
        testimonials: MOCK_TESTIMONIALS,
      },
    };
  },
};
