/** E28 / FR-286: a transfer between locations is sent, then received; in between it is in transit. */
export const TRANSFER_STATES = ['in_transit', 'received'] as const;
export type TransferState = (typeof TRANSFER_STATES)[number];

/**
 * FR-287: what became of a counted line. `matched`: the count agreed with the books. `adjusted`: the
 * books were brought to the count. `carried`: the difference stands, with a reason in someone's words.
 */
export const COUNT_RESOLUTIONS = ['matched', 'adjusted', 'carried'] as const;
export type CountResolution = (typeof COUNT_RESOLUTIONS)[number];
