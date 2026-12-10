import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Heart } from 'lucide-react';
import { Product } from '@/types';
import { productService } from '@/services/productService';
import { useWishlist } from '@/context/WishlistContext';
import { EmptyState } from '@/components/ui';
import { ProductGrid } from '@/components/product';

export function AccountWishlistPage() {
  const navigate = useNavigate();
  const { wishlistIds } = useWishlist();

  const [allProducts, setAllProducts] = useState<Product[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    productService
      .getProducts({ pageSize: 50 })
      .then((res) => setAllProducts(res.items))
      .finally(() => setLoading(false));
  }, []);

  const savedProducts = allProducts.filter((p) => wishlistIds.includes(p.id));

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h2 className="font-display uppercase tracking-[-0.01em] text-xl text-[#f3f1ea]">
          Saved Wishlist ({wishlistIds.length})
        </h2>
      </div>

      {!loading && savedProducts.length === 0 ? (
        <EmptyState
          icon={<Heart className="h-6 w-6" />}
          title="Your wishlist is empty"
          description="Tap the heart icon on any KOVA object to save configurations here for later."
          actionLabel="Explore Catalog"
          onAction={() => navigate('/shop')}
        />
      ) : (
        <ProductGrid
          products={savedProducts}
          isLoading={loading}
          columns={3}
          skeletonCount={3}
        />
      )}
    </div>
  );
}
