/**
 * The seller permission table (seller portal 5.3). The only place roles are mapped to permissions; the route matrix
 * test (S2) compares every route's answer with this table.
 */
export type StoreRole = 'OWNER' | 'MANAGER' | 'STAFF';
export type StoreStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED' | 'CLOSED';

export const PERMISSIONS = {
  /** store, products, inventory, orders */
  'store.read': ['OWNER', 'MANAGER', 'STAFF'],
  'store.profile.write': ['OWNER', 'MANAGER'],
  /** invite, change role, remove */
  'members.manage': ['OWNER'],
  /** create, edit, images, variants, submit, archive */
  'products.write': ['OWNER', 'MANAGER'],
  'prices.write': ['OWNER', 'MANAGER'],
  'inventory.adjust': ['OWNER', 'MANAGER', 'STAFF'],
  /** ship, mark delivered */
  'orders.fulfil': ['OWNER', 'MANAGER', 'STAFF'],
  /** store audit log */
  'activity.read': ['OWNER', 'MANAGER'],
  'application.write': ['OWNER'],
  'store.close': ['OWNER'],
} as const satisfies Record<string, readonly StoreRole[]>;

export type Permission = keyof typeof PERMISSIONS;

export function roleAllows(role: StoreRole, permission: Permission): boolean {
  return (PERMISSIONS[permission] as readonly StoreRole[]).includes(role);
}

/** Store statuses in which the application can be edited (3.2) */
export const APPLICATION_EDIT_STATUSES: readonly StoreStatus[] = ['PENDING', 'REJECTED'];
