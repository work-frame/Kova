export interface UserProfile {
  id: string;
  firstName: string;
  lastName: string;
  email: string;
  phone?: string;
  avatarInitials: string;
  memberSince: string;
  preferences: {
    orderUpdatesEmail: boolean;
    orderUpdatesSms: boolean;
    editorialNewsletter: boolean;
    preferredCurrency: 'USD' | 'EUR' | 'GBP';
  };
}

export interface SavedAddress {
  id: string;
  label: string;
  isDefault: boolean;
  firstName: string;
  lastName: string;
  addressLine1: string;
  addressLine2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
  phone: string;
}

export interface LoginCredentials {
  email: string;
  password: string;
  rememberMe?: boolean;
}

export interface RegisterPayload {
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  acceptTerms: boolean;
}

export interface AuthSession {
  user: UserProfile;
  /** Token placeholder for backend JWT/session integration */
  accessToken?: string;
}
