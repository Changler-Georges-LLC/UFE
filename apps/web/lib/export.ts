/** US-065 / FR-134: the spreadsheets one space can be taken as — US-106 adds what providers supplied (FR-235). */
export const CSV_ENTITIES = ['accounts', 'entries', 'obligations', 'assets', 'documents', 'provider_facts'] as const;
export type CsvEntity = (typeof CSV_ENTITIES)[number];
