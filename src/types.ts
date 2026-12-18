export type UserRole = 'MANAGEMENT' | 'EMPLOYEE';

export interface AuthUser {
  id: number;
  organization_id: number;
  organization_name: string;
  is_demo: boolean;
  name: string;
  email: string;
  role_code: UserRole;
  mobile_number: string | null;
  city: string | null;
}

export interface ClientRecord {
  id: number;
  organization_id: number;
  name: string;
  code: string;
  contact_email: string | null;
  is_active: number;
  total_cases?: number;
  total_pos_paise?: number;
}

export interface UserRecord {
  id: number;
  name: string;
  email: string;
  role_code: UserRole;
  mobile_number: string | null;
  city: string | null;
  is_active: boolean;
  created_at: string;
  max_active_cases: number;
  max_active_pos_paise: number;
  default_weight: number;
  eligible_cities: string[];
  eligible_buckets: string[];
  active_cases: number;
  active_pos_paise: number;
  client_ids: number[];
}

export interface CaseRecord {
  id: number;
  organization_id: number;
  client_id: number;
  client_name: string;
  client_code: string;
  agreement_id: string;
  customer_name: string;
  mobile_number: string | null;
  city: string | null;
  bucket: string | null;
  emi_amount_paise: number;
  principal_outstanding_paise: number;
  approximate_foreclosure_amount_paise: number;
  current_owner_id: number | null;
  owner_name: string | null;
  owner_email: string | null;
  case_status: string;
  settlement_status: string;
  settlement_discrepancy_flag?: number;
  is_locked: number;
  case_age_days: number;
  version: number;
  last_feedback: string | null;
  last_contact_at: string | null;
  assigned_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface CaseNote {
  id: number;
  case_id: number;
  author_id: number;
  author_name: string;
  author_role: string;
  note_text: string;
  is_internal: number;
  created_at: string;
}

export interface CaseDocument {
  id: number;
  case_id: number;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  uploaded_by: number;
  uploaded_by_name: string;
  created_at: string;
}

export interface SavedFilter {
  id: number;
  name: string;
  scope: string;
  filter_json: Record<string, unknown>;
  created_at: string;
}

export interface MgmtFilters {
  assignedState: string;
  bucket: string;
  city: string;
  executiveId: string;
  paidState: string;
}

export interface CaseFilterState {
  assignedState?: string;
  bucket?: string;
  city?: string;
  ownerId?: string;
  paidState?: string;
  search?: string;
  agreementIds?: string[];
}

export type AllocationMethod =
  | 'EQUAL'
  | 'ROUND_ROBIN'
  | 'ABC_RATIO'
  | 'LOWER_MIDDLE_UPPER'
  | 'POS_BALANCED'
  | 'WEIGHTED'
  | 'RANDOM_SHUFFLE'
  | 'BUCKET_WISE'
  | 'CITY_WISE'
  | 'CAPACITY_BASED'
  | 'CUSTOM'
  | 'HYBRID';

export type AllocationRemainderRule =
  | 'LARGEST_REMAINDER'
  | 'ROUND_ROBIN'
  | 'FIRST_EXEC'
  | 'HIGHEST_WEIGHT';

export interface ManagementDashboardData {
  kpis: {
    totalCases: number;
    totalPosPaise: number;
    assignedCases: number;
    assignedPosPaise: number;
    unassignedCases: number;
    unassignedPosPaise: number;
    paidCases: number;
    paidPosPaise: number;
    fullySettledCases?: number;
    fullySettledPosPaise?: number;
    partiallyPaidCases?: number;
    partiallyPaidPosPaise?: number;
    discrepancyCasesCount?: number;
    unpaidCases: number;
    unpaidPosPaise: number;
    pendingSettlementReviewCases: number;
    pendingSettlementReviewPosPaise: number;
    readyToAssignCases: number;
    readyToAssignPosPaise: number;
    releaseRequestsCount: number;
    rollbackCases: number;
    rollbackPosPaise: number;
    restrictedCases: number;
    restrictedPosPaise: number;
    totalDacPaise: number;
    totalEcsPaise: number;
    totalSpecialPaise: number;
    pendingPaymentDecisionsCount: number;
    unattributedPaymentsCount: number;
    activeClients: number;
    activeExecutives: number;
  };
  facets: {
    buckets: string[];
    cities: string[];
    executives: Array<{ id: number; name: string }>;
  };
  hierarchyLevel: string;
  breakdownRows: Array<{
    label: string;
    executiveId: number | null;
    totalCases: number;
    totalPosPaise: number;
    paidCases: number;
    paidPosPaise: number;
    partiallyPaidCases?: number;
    partiallyPaidPosPaise?: number;
    unpaidCases: number;
    unpaidPosPaise: number;
    pendingReviewCases: number;
    pendingReviewPosPaise?: number;
  }>;
  recentBatches: Array<{
    id: number;
    method: string;
    import_method: string;
    total_cases: number;
    total_pos_paise: number;
    status: string;
    created_at: string;
    operator_name: string;
    client_name: string;
  }>;
}

export interface EmployeeDashboardData {
  kpis: {
    myActiveCases: number;
    myActivePosPaise: number;
    myDacCollectionPaise: number;
    myEcsPaise: number;
    mySpecialPaise: number;
    myPendingReleaseRequests: number;
    myIncomingTransferRequests: number;
    myRollbackCases: number;
  };
  bucketBreakdown: Array<{
    bucket: string;
    case_count: number;
    pos_paise: number;
  }>;
  recentPayments: Array<{
    id: number;
    agreement_id: string;
    source_reference: string;
    amount_paise: number;
    payment_type: 'DAC' | 'ECS' | 'SPECIAL';
    actual_payment_at: string;
    decision: string;
    customer_name: string;
    client_name: string;
  }>;
}
