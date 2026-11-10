import type { CountResolution, TransferState } from '@ufe/shared';

/** E28 / FR-285–FR-287: stock per location, transfers and counts, as `GET /stock-locations` returns them. */
export interface LocationsView {
  locations: { id: string; name: string | null; isDefault: boolean; archived: boolean }[];
  items: {
    itemId: string;
    name: string;
    unit: string;
    method: string;
    totalQuantity: string;
    totalValueMinor: string;
    byLocation: { locationId: string; quantity: string; valueMinor: string }[];
    inTransit: { quantity: string; valueMinor: string };
  }[];
  totals: { byLocation: { locationId: string; valueMinor: string }[]; inTransitMinor: string; totalMinor: string };
  transfers: { id: string; itemId: string; itemName: string; unit: string; fromLocationId: string; toLocationId: string; quantity: string; state: TransferState; sentOn: string; receivedOn: string | null; note: string | null }[];
  counts: {
    id: string;
    locationId: string;
    countedOn: string;
    open: boolean;
    lines: { itemId: string; itemName: string; unit: string; expected: string; counted: string; variance: string; resolution: CountResolution | null; reason: string | null }[];
  }[];
}

export const LOCATION_ERRORS = [
  'location_name_taken',
  'location_not_found',
  'location_not_empty',
  'default_location',
  'same_location',
  'insufficient_stock_at_location',
  'transfer_received',
  'received_before_sent',
  'quantity_invalid',
  'item_counted_twice',
  'reason_required',
  'count_line_resolved',
  'no_cost_basis',
  'date_in_future',
  'validation_failed',
  'generic',
] as const;
