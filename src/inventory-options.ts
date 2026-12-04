/** Device categories offered by the device editor, in display order. */
export const deviceTypeOptions = [
  'Router',
  'Switch',
  'Access Point',
  'NVR',
  'Camera',
  'Checkout',
  'Client',
  'POS',
  'Server',
  'Printer',
  'Scale',
  'PDA',
  'Other',
] as const;

/** Map a display label to the persisted API value (for example "Access Point"). */
export const apiDeviceType = (type: string) => type.toLowerCase().replace(/\s+/g, '_');
