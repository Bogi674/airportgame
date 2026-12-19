import type { ServiceSave } from '../terminal/serviceNodes';

/** A saved service table before version 54, when the queue column was still named qCohort. */
export type LegacyServiceSave = Omit<ServiceSave, 'qPax'> & { qCohort: string };
