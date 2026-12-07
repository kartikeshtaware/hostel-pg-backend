export const PERMISSIONS = [
  'inventory', 'bookings', 'residents', 'billing', 'payments', 'expenses',
  'issues', 'housekeeping', 'notices', 'reports', 'visitors',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

export const STAFF_TEMPLATES: Record<string, Permission[]> = {
  MANAGER: ['inventory', 'bookings', 'residents', 'billing', 'payments', 'expenses', 'issues', 'housekeeping', 'notices', 'reports', 'visitors'],
  RECEPTION: ['inventory', 'bookings', 'residents', 'notices', 'visitors', 'issues'],
  ACCOUNTS: ['billing', 'payments', 'expenses', 'reports', 'residents'],
  MAINTENANCE: ['issues'],
  HOUSEKEEPING: ['housekeeping'],
};

export const ISSUE_CATEGORIES = ['Electrical', 'Plumbing', 'Wi-Fi / Internet', 'Cleaning', 'Furniture', 'Food / Mess', 'Safety', 'Other'];
export const EXPENSE_CATEGORIES = ['Electricity', 'Water', 'Repairs', 'Cleaning', 'Supplies', 'Staff', 'Internet', 'Other'];
export const BILL_CATEGORIES = ['RENT', 'ELECTRICITY', 'WATER', 'FOOD', 'LAUNDRY', 'MAINTENANCE', 'FINE', 'OTHER'];
export const AMENITIES = ['Wi-Fi', 'AC', 'Meals', 'Laundry', 'Power backup', 'Parking', 'CCTV', 'Hot water', 'Gym', 'Housekeeping', 'Lift', 'Study room'];
export const OPEN_STAY = ['CHECKED_IN', 'ACTIVE', 'MOVE_OUT_REQUESTED'];
export const UTILITY_METHODS = ['EQUAL_PER_RESIDENT', 'PER_OCCUPIED_BED', 'OCCUPANT_DAYS', 'SUB_METER', 'MANUAL'];
