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
 * - PUT /account/addresses/:id
 *
 * Mock rules until the backend exists: sample orders and addresses belong to
 * the demo member only. Every other account starts empty and only sees what
 * it creates (addresses saved here, orders placed at checkout).
 */

export const DEMO_USER_ID = MOCK_USER.id;
const ADDRESS_KEY = 'kova_addresses_v1';

type AddressBook = Record<string, SavedAddress[]>;

function readAddressBook(): AddressBook {
  try {
    const raw = localStorage.getItem(ADDRESS_KEY);
    const parsed = raw ? JSON.parse(raw) : {};
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeAddressBook(book: AddressBook) {
  try {
    localStorage.setItem(ADDRESS_KEY, JSON.stringify(book));
  } catch {
    // storage unavailable; address lives for this session only
  }
}

function sampleOrdersFor(userId: string): Order[] {
  return userId === DEMO_USER_ID ? MOCK_ORDERS : [];
}

export const accountService = {
  async updateProfile(
    current: UserProfile,
    updates: Partial<UserProfile>
  ): Promise<ApiResponse<UserProfile>> {
    await simulateNetworkDelay(320);
    return { data: { ...current, ...updates } };
  },

  async getOrders(userId: string): Promise<ApiResponse<Order[]>> {
    await simulateNetworkDelay(220);
    return { data: sampleOrdersFor(userId) };
  },

  async getOrderById(orderId: string, userId: string): Promise<ApiResponse<Order>> {
    await simulateNetworkDelay(200);
    const order = sampleOrdersFor(userId).find(
      (o) => o.id === orderId || o.orderNumber === orderId
    );
    if (!order) {
      throw new ServiceError({
        code: 'ORDER_NOT_FOUND',
        message: 'This order is not in your history.',
        status: 404,
      });
    }
    return { data: order };
  },

  async getSavedAddresses(userId: string): Promise<ApiResponse<SavedAddress[]>> {
    await simulateNetworkDelay(160);
    const saved = readAddressBook()[userId];
    if (saved) return { data: saved };
    return { data: userId === DEMO_USER_ID ? MOCK_ADDRESSES : [] };
  },

  /** Create or replace an address. The saved address becomes the default. */
  async saveAddress(
    userId: string,
    address: Omit<SavedAddress, 'id' | 'isDefault'> & { id?: string }
  ): Promise<ApiResponse<SavedAddress[]>> {
    await simulateNetworkDelay(260);
    const book = readAddressBook();
    const existing =
      book[userId] ?? (userId === DEMO_USER_ID ? [...MOCK_ADDRESSES] : []);
    const id = address.id ?? `addr-${Date.now()}`;
    const entry: SavedAddress = { ...address, id, isDefault: true };
    const next = [
      entry,
      ...existing.filter((a) => a.id !== id).map((a) => ({ ...a, isDefault: false })),
    ];
    book[userId] = next;
    writeAddressBook(book);
    return { data: next };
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
