export const BLE_CONTRACT = {
  namePrefix: 'Robotera_Extender',
  serviceUuid: '4fafc201-1fb5-459e-8fcc-c5c9c331914b',
  writeCharUuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
  notifyCharUuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a9',
} as const;

export const BLE_WRITE_LIMITS = {
  maxSingleWriteBytes: 180,
  largePayloadChunkBytes: 120,
  fallbackChunkBytes: 20,
  interChunkDelayMs: 40,
  timeoutMs: 10_000,
} as const;

export type ConnectionState = 'disconnected' | 'connecting' | 'connected';

export interface ProvisioningConfig {
  sta_ssid: string;
  sta_pass: string;
  ap_ssid: string;
  ap_pass: string;
}

export interface ValidationErrors {
  sta_ssid?: string;
  sta_pass?: string;
  ap_ssid?: string;
  ap_pass?: string;
}

export interface BleCharacteristicLike {
  properties: {
    write: boolean;
    writeWithoutResponse: boolean;
    notify?: boolean;
  };
  value?: DataView | null;
  writeValue: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
  startNotifications?: () => Promise<BleCharacteristicLike>;
  stopNotifications?: () => Promise<BleCharacteristicLike>;
  addEventListener?: (
    type: string,
    listener: (event: Event) => void
  ) => void;
  removeEventListener?: (
    type: string,
    listener: (event: Event) => void
  ) => void;
}

export interface BleServiceLike {
  getCharacteristic: (uuid: string) => Promise<BleCharacteristicLike>;
}

export interface BleGattServerLike {
  connected: boolean;
  connect: () => Promise<BleGattServerLike>;
  disconnect: () => void;
  getPrimaryService: (uuid: string) => Promise<BleServiceLike>;
}

export interface BleDeviceLike extends EventTarget {
  id: string;
  name?: string;
  gatt?: BleGattServerLike;
}

interface WebBluetoothApi {
  requestDevice: (options: {
    filters: Array<{ namePrefix: string }>;
    optionalServices: string[];
  }) => Promise<BleDeviceLike>;
}

export class BleTimeoutError extends Error {
  constructor(message = 'Timed out while sending Wi-Fi settings (10s).') {
    super(message);
    this.name = 'BleTimeoutError';
  }
}

export function getWebBluetooth(): WebBluetoothApi | null {
  if (typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & { bluetooth?: WebBluetoothApi };
  return nav.bluetooth ?? null;
}

export function getBluetoothUnavailableReason(): string | null {
  if (typeof window !== 'undefined' && !window.isSecureContext) {
    return 'Web Bluetooth requires HTTPS. Open this page over HTTPS in Chrome or Edge.';
  }
  if (!getWebBluetooth()) {
    return 'Web Bluetooth is unavailable in this browser. Use Chrome or Edge on Android, Windows, or macOS over HTTPS.';
  }
  return null;
}

export function validateProvisioningConfig(
  config: ProvisioningConfig
): ValidationErrors {
  const errors: ValidationErrors = {};
  const encoder = new TextEncoder();

  const staSsid = config.sta_ssid.trim();
  const apSsid = config.ap_ssid.trim();

  if (!staSsid) {
    errors.sta_ssid = 'Enter your main router Wi-Fi name.';
  } else if (encoder.encode(staSsid).byteLength > 32) {
    errors.sta_ssid = 'Wi-Fi name must be 32 bytes or fewer.';
  }

  if (config.sta_pass.length > 0 && config.sta_pass.length < 8) {
    errors.sta_pass = 'Use at least 8 characters, or leave blank for an open network.';
  } else if (config.sta_pass.length > 63) {
    errors.sta_pass = 'Password must be 63 characters or fewer.';
  }

  if (!apSsid) {
    errors.ap_ssid = 'Enter a name for the extender Wi-Fi.';
  } else if (encoder.encode(apSsid).byteLength > 32) {
    errors.ap_ssid = 'Name must be 32 bytes or fewer.';
  }

  if (config.ap_pass.length < 8) {
    errors.ap_pass = 'Extender password must be at least 8 characters.';
  } else if (config.ap_pass.length > 63) {
    errors.ap_pass = 'Password must be 63 characters or fewer.';
  }

  return errors;
}

export function encodeProvisioningPayload(
  config: ProvisioningConfig
): Uint8Array<ArrayBuffer> {
  const json = JSON.stringify({
    sta_ssid: config.sta_ssid.trim(),
    sta_pass: config.sta_pass,
    ap_ssid: config.ap_ssid.trim(),
    ap_pass: config.ap_pass,
  });
  const encoded = new TextEncoder().encode(json);
  const buffer = new ArrayBuffer(encoded.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(encoded);
  return copy;
}

export function encodeForgetCommand(): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(JSON.stringify({ cmd: 'forget' }));
  const buffer = new ArrayBuffer(encoded.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(encoded);
  return copy;
}

export function encodeScanCommand(): Uint8Array<ArrayBuffer> {
  const encoded = new TextEncoder().encode(JSON.stringify({ cmd: 'scan' }));
  const buffer = new ArrayBuffer(encoded.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(encoded);
  return copy;
}

export type SignalStrengthLabel = 'Strong' | 'Fair' | 'Weak';

export interface ScannedNetwork {
  ssid: string;
  rssi: number;
  label: SignalStrengthLabel;
}

export function getSignalLabel(rssi: number): SignalStrengthLabel {
  if (rssi >= -60) return 'Strong';
  if (rssi >= -75) return 'Fair';
  return 'Weak';
}

export type DeviceReply =
  | { type: 'network'; network: ScannedNetwork }
  | { type: 'scan_done' }
  | { type: 'ok_saved' }
  | { type: 'ok_forgotten' }
  | { type: 'err_pass_short' }
  | { type: 'err_bad_json' }
  | { type: 'unknown'; raw: string };

export function parseDeviceReply(rawMessage: string): DeviceReply {
  const message = rawMessage.trim();
  if (!message) {
    return { type: 'unknown', raw: '' };
  }

  if (message.startsWith('NET:')) {
    const rest = message.slice(4);
    const sepIdx = rest.indexOf(':');
    if (sepIdx > 0) {
      const rssi = Number.parseInt(rest.slice(0, sepIdx), 10);
      const ssid = rest.slice(sepIdx + 1);
      if (Number.isFinite(rssi) && ssid.length > 0) {
        return {
          type: 'network',
          network: {
            ssid,
            rssi,
            label: getSignalLabel(rssi),
          },
        };
      }
    }
  }

  switch (message) {
    case 'SCAN_DONE':
      return { type: 'scan_done' };
    case 'OK_SAVED':
      return { type: 'ok_saved' };
    case 'OK_FORGOTTEN':
      return { type: 'ok_forgotten' };
    case 'ERR_PASS_SHORT':
      return { type: 'err_pass_short' };
    case 'ERR_BAD_JSON':
      return { type: 'err_bad_json' };
    default:
      return { type: 'unknown', raw: message };
  }
}

function toArrayBufferSlice(
  bytes: Uint8Array<ArrayBuffer>,
  start: number,
  end: number
): Uint8Array<ArrayBuffer> {
  const slice = bytes.subarray(start, end);
  const buffer = new ArrayBuffer(slice.byteLength);
  const copy = new Uint8Array(buffer);
  copy.set(slice);
  return copy;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function withTimeout<T>(
  promise: Promise<T>,
  remainingMs: number,
  timeoutMessage?: string
): Promise<T> {
  if (remainingMs <= 0) {
    return Promise.reject(new BleTimeoutError(timeoutMessage));
  }
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new BleTimeoutError(timeoutMessage));
    }, remainingMs);

    promise.then(
      (value) => {
        window.clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        window.clearTimeout(timer);
        reject(err);
      }
    );
  });
}

async function writeSinglePacket(
  characteristic: BleCharacteristicLike,
  packet: Uint8Array<ArrayBuffer>,
  deadline: number
): Promise<void> {
  const hasWithoutResponse =
    characteristic.properties.writeWithoutResponse &&
    typeof characteristic.writeValueWithoutResponse === 'function';

  // Prefer writeValueWithoutResponse when supported, else writeValue with fallback
  const tryWithoutResponse = async () => {
    if (typeof characteristic.writeValueWithoutResponse !== 'function') {
      throw new Error('writeValueWithoutResponse is not available.');
    }
    await withTimeout(
      characteristic.writeValueWithoutResponse(packet),
      deadline - Date.now()
    );
  };

  const tryWriteValue = async () => {
    await withTimeout(characteristic.writeValue(packet), deadline - Date.now());
  };

  if (hasWithoutResponse) {
    try {
      await tryWithoutResponse();
      return;
    } catch (primaryErr) {
      if (primaryErr instanceof BleTimeoutError) throw primaryErr;
      if (characteristic.properties.write) {
        await tryWriteValue();
        return;
      }
      throw primaryErr;
    }
  }

  try {
    await tryWriteValue();
  } catch (primaryErr) {
    if (primaryErr instanceof BleTimeoutError) throw primaryErr;
    if (typeof characteristic.writeValueWithoutResponse === 'function') {
      await tryWithoutResponse();
      return;
    }
    throw primaryErr;
  }
}

async function writeInChunks(
  characteristic: BleCharacteristicLike,
  bytes: Uint8Array<ArrayBuffer>,
  chunkSize: number,
  deadline: number,
  isStillConnected: () => boolean
): Promise<void> {
  for (let offset = 0; offset < bytes.byteLength; offset += chunkSize) {
    if (Date.now() >= deadline) {
      throw new BleTimeoutError();
    }
    if (!isStillConnected()) {
      throw new DOMException(
        'Device disconnected while sending settings.',
        'NetworkError'
      );
    }

    const end = Math.min(offset + chunkSize, bytes.byteLength);
    const chunk = toArrayBufferSlice(bytes, offset, end);
    await writeSinglePacket(characteristic, chunk, deadline);

    if (end < bytes.byteLength) {
      await delay(BLE_WRITE_LIMITS.interChunkDelayMs);
    }
  }
}

export async function writeProvisioningPayload(
  characteristic: BleCharacteristicLike,
  bytes: Uint8Array<ArrayBuffer>,
  isStillConnected: () => boolean
): Promise<void> {
  const deadline = Date.now() + BLE_WRITE_LIMITS.timeoutMs;

  if (!isStillConnected()) {
    throw new DOMException('Device is disconnected.', 'InvalidStateError');
  }

  // Payloads larger than 180 bytes are always sent sequentially in chunks
  if (bytes.byteLength > BLE_WRITE_LIMITS.maxSingleWriteBytes) {
    await writeInChunks(
      characteristic,
      bytes,
      BLE_WRITE_LIMITS.largePayloadChunkBytes,
      deadline,
      isStillConnected
    );
    return;
  }

  try {
    await writeSinglePacket(characteristic, bytes, deadline);
  } catch (err) {
    if (err instanceof BleTimeoutError) {
      throw err;
    }
    // If still connected after a single-write GATT failure (e.g. small MTU), retry chunked
    if (isStillConnected() && Date.now() < deadline) {
      await writeInChunks(
        characteristic,
        bytes,
        BLE_WRITE_LIMITS.fallbackChunkBytes,
        deadline,
        isStillConnected
      );
      return;
    }
    throw err;
  }
}

export async function writeForgetCommand(
  characteristic: BleCharacteristicLike,
  isStillConnected: () => boolean
): Promise<void> {
  const deadline = Date.now() + BLE_WRITE_LIMITS.timeoutMs;

  if (!isStillConnected()) {
    throw new DOMException('Device is disconnected.', 'InvalidStateError');
  }

  const bytes = encodeForgetCommand();

  // Send {"cmd":"forget"} via writeValue(), falling back to writeValueWithoutResponse()
  if (
    !characteristic.properties.write &&
    characteristic.properties.writeWithoutResponse &&
    typeof characteristic.writeValueWithoutResponse === 'function'
  ) {
    await withTimeout(
      characteristic.writeValueWithoutResponse(bytes),
      deadline - Date.now(),
      'Timed out while resetting the device (10s).'
    );
    return;
  }

  try {
    await withTimeout(
      characteristic.writeValue(bytes),
      deadline - Date.now(),
      'Timed out while resetting the device (10s).'
    );
  } catch (primaryErr) {
    if (primaryErr instanceof BleTimeoutError) {
      throw primaryErr;
    }
    if (
      isStillConnected() &&
      typeof characteristic.writeValueWithoutResponse === 'function'
    ) {
      await withTimeout(
        characteristic.writeValueWithoutResponse(bytes),
        deadline - Date.now(),
        'Timed out while resetting the device (10s).'
      );
      return;
    }
    throw primaryErr;
  }
}

export async function writeScanCommand(
  characteristic: BleCharacteristicLike,
  isStillConnected: () => boolean
): Promise<void> {
  const deadline = Date.now() + BLE_WRITE_LIMITS.timeoutMs;

  if (!isStillConnected()) {
    throw new DOMException('Device is disconnected.', 'InvalidStateError');
  }

  const bytes = encodeScanCommand();

  if (
    characteristic.properties.writeWithoutResponse &&
    typeof characteristic.writeValueWithoutResponse === 'function'
  ) {
    try {
      await withTimeout(
        characteristic.writeValueWithoutResponse(bytes),
        deadline - Date.now(),
        'Timed out while starting Wi-Fi scan (10s).'
      );
      return;
    } catch (primaryErr) {
      if (primaryErr instanceof BleTimeoutError) {
        throw primaryErr;
      }
      if (characteristic.properties.write) {
        await withTimeout(
          characteristic.writeValue(bytes),
          deadline - Date.now(),
          'Timed out while starting Wi-Fi scan (10s).'
        );
        return;
      }
      throw primaryErr;
    }
  }

  try {
    await withTimeout(
      characteristic.writeValue(bytes),
      deadline - Date.now(),
      'Timed out while starting Wi-Fi scan (10s).'
    );
  } catch (primaryErr) {
    if (primaryErr instanceof BleTimeoutError) {
      throw primaryErr;
    }
    if (
      isStillConnected() &&
      typeof characteristic.writeValueWithoutResponse === 'function'
    ) {
      await withTimeout(
        characteristic.writeValueWithoutResponse(bytes),
        deadline - Date.now(),
        'Timed out while starting Wi-Fi scan (10s).'
      );
      return;
    }
    throw primaryErr;
  }
}

export interface FormattedBleError {
  cancelled: boolean;
  disconnected: boolean;
  message: string;
}

export function formatBleError(
  error: unknown,
  context: 'connect' | 'write'
): FormattedBleError {
  if (error instanceof BleTimeoutError) {
    return {
      cancelled: false,
      disconnected: false,
      message:
        'Sending timed out after 10 seconds. Keep the extender nearby and try again.',
    };
  }

  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotFoundError':
        return {
          cancelled: context === 'connect',
          disconnected: false,
          message:
            context === 'connect'
              ? 'Scan cancelled.'
              : 'Setup service not found on this device.',
        };
      case 'SecurityError':
        return {
          cancelled: false,
          disconnected: false,
          message:
            'Bluetooth is blocked here. Open this app directly in Chrome or Edge over HTTPS.',
        };
      case 'NotSupportedError':
        return {
          cancelled: false,
          disconnected: false,
          message: 'Bluetooth operation is not supported by this browser or device.',
        };
      case 'NetworkError':
        return {
          cancelled: false,
          disconnected: true,
          message:
            context === 'connect'
              ? 'Could not connect. Keep the extender powered on nearby and try again.'
              : 'Connection dropped before settings finished saving. Your inputs are kept — reconnect and retry.',
        };
      case 'InvalidStateError':
        return {
          cancelled: false,
          disconnected: true,
          message:
            'Device disconnected before settings were sent. Your inputs are kept — reconnect and retry.',
        };
      default:
        return {
          cancelled: false,
          disconnected: false,
          message: error.message || `Bluetooth error (${error.name}).`,
        };
    }
  }

  if (error instanceof Error && error.message) {
    const lower = error.message.toLowerCase();
    const isDisconnect =
      lower.includes('disconnect') || lower.includes('gatt server');
    return {
      cancelled: false,
      disconnected: isDisconnect,
      message: isDisconnect
        ? 'Connection dropped before settings finished saving. Your inputs are kept — reconnect and retry.'
        : error.message,
    };
  }

  return {
    cancelled: false,
    disconnected: false,
    message: 'An unexpected Bluetooth error occurred.',
  };
}
