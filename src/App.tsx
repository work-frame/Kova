import { lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '@/context/ToastContext';
import { AuthProvider } from '@/context/AuthContext';
import { WishlistProvider } from '@/context/WishlistContext';
import { CartProvider } from '@/context/CartContext';
import { MainLayout } from '@/components/layout/MainLayout';
import { HomePage } from '@/pages/HomePage';

const ShopPage = lazy(() => import('@/pages/ShopPage').then((m) => ({ default: m.ShopPage })));
const ProductDetailPage = lazy(() => import('@/pages/ProductDetailPage').then((m) => ({ default: m.ProductDetailPage })));
const CartPage = lazy(() => import('@/pages/CartPage').then((m) => ({ default: m.CartPage })));
const CheckoutPage = lazy(() => import('@/pages/CheckoutPage').then((m) => ({ default: m.CheckoutPage })));
const LoginPage = lazy(() => import('@/pages/auth/LoginPage').then((m) => ({ default: m.LoginPage })));
const RegisterPage = lazy(() => import('@/pages/auth/RegisterPage').then((m) => ({ default: m.RegisterPage })));
const ForgotPasswordPage = lazy(() => import('@/pages/auth/ForgotPasswordPage').then((m) => ({ default: m.ForgotPasswordPage })));
const ResetPasswordPage = lazy(() => import('@/pages/auth/ResetPasswordPage').then((m) => ({ default: m.ResetPasswordPage })));
const AccountLayout = lazy(() => import('@/pages/account/AccountLayout').then((m) => ({ default: m.AccountLayout })));
const AccountProfilePage = lazy(() => import('@/pages/account/AccountProfilePage').then((m) => ({ default: m.AccountProfilePage })));
const AccountOrdersPage = lazy(() => import('@/pages/account/AccountOrdersPage').then((m) => ({ default: m.AccountOrdersPage })));
const AccountOrderDetailPage = lazy(() => import('@/pages/account/AccountOrderDetailPage').then((m) => ({ default: m.AccountOrderDetailPage })));
const AccountWishlistPage = lazy(() => import('@/pages/account/AccountWishlistPage').then((m) => ({ default: m.AccountWishlistPage })));
const AccountSettingsPage = lazy(() => import('@/pages/account/AccountSettingsPage').then((m) => ({ default: m.AccountSettingsPage })));
const NotFoundPage = lazy(() => import('@/pages/NotFoundPage').then((m) => ({ default: m.NotFoundPage })));

export function App() {
  return (
    <BrowserRouter>
      <ToastProvider>
        <AuthProvider>
          <WishlistProvider>
            <CartProvider>
              <Routes>
                <Route element={<MainLayout />}>
                  <Route index element={<HomePage />} />
                  <Route path="/shop" element={<ShopPage />} />
                  <Route path="/shop/:category" element={<ShopPage />} />
                  <Route path="/product/:slug" element={<ProductDetailPage />} />
                  <Route path="/bag" element={<CartPage />} />
                  <Route path="/cart" element={<Navigate to="/bag" replace />} />
                  <Route path="/checkout" element={<CheckoutPage />} />

                  <Route path="/login" element={<LoginPage />} />
                  <Route path="/register" element={<RegisterPage />} />
                  <Route path="/forgot-password" element={<ForgotPasswordPage />} />
                  <Route path="/reset-password" element={<ResetPasswordPage />} />

                  <Route path="/account" element={<AccountLayout />}>
                    <Route index element={<AccountProfilePage />} />
                    <Route path="orders" element={<AccountOrdersPage />} />
                    <Route path="orders/:orderId" element={<AccountOrderDetailPage />} />
                    <Route path="wishlist" element={<AccountWishlistPage />} />
                    <Route path="settings" element={<AccountSettingsPage />} />
                  </Route>

                  <Route path="*" element={<NotFoundPage />} />
                </Route>
              </Routes>
            </CartProvider>
          </WishlistProvider>
        </AuthProvider>
      </ToastProvider>
    </BrowserRouter>
  );
}

export default App;
