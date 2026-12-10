import { ApiResponse, Order, SavedAddress, UserProfile } from '@/types';
import { MOCK_ADDRESSES, MOCK_ORDERS, MOCK_USER } from '@/mocks/orders';
import { simulateNetworkDelay, ServiceError } from './apiClient';

/**
 * Customer Account Service
 * Backend endpoints:
 * - GET /account/profile
 * - PATCH /account/profile
 * - GET /account/orders
 * - GET /account/orders/:id
 * - GET /account/addresses
 */
export const accountService = {
  async getProfile(): Promise<ApiResponse<UserProfile>> {
    await simulateNetworkDelay(180);
    return { data: MOCK_USER };
  },

  async updateProfile(
    updates: Partial<UserProfile>
  ): Promise<ApiResponse<UserProfile>> {
    await simulateNetworkDelay(320);
    return {
      data: {
        ...MOCK_USER,
        ...updates,
      },
    };
  },

  async getOrders(): Promise<ApiResponse<Order[]>> {
    await simulateNetworkDelay(220);
    return { data: MOCK_ORDERS };
  },

  async getOrderById(orderId: string): Promise<ApiResponse<Order>> {
    await simulateNetworkDelay(200);
    const order = MOCK_ORDERS.find((o) => o.id === orderId || o.orderNumber === orderId);
    if (!order) {
      throw new ServiceError({
        code: 'ORDER_NOT_FOUND',
        message: 'Order could not be found in your history.',
        status: 404,
      });
    }
    return { data: order };
  },

  async getSavedAddresses(): Promise<ApiResponse<SavedAddress[]>> {
    await simulateNetworkDelay(160);
    return { data: MOCK_ADDRESSES };
  },

  async subscribeNewsletter(email: string): Promise<ApiResponse<{ subscribed: boolean }>> {
    await simulateNetworkDelay(300);
    if (!email.includes('@')) {
      throw new ServiceError({
        code: 'INVALID_EMAIL',
        message: 'Please enter a valid email address.',
        status: 400,
      });
    }
    return { data: { subscribed: true } };
  },
};
