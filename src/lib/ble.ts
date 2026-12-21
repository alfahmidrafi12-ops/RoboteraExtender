export const BLE_CONTRACT = {
  namePrefix: 'Robotera_Extender',
  serviceUuid: '4fafc201-1fb5-459e-8fcc-c5c9c331914b',
  writeCharUuid: 'beb5483e-36e1-4688-b7f5-ea07361b26a8',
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
  };
  writeValue: (value: BufferSource) => Promise<void>;
  writeValueWithoutResponse?: (value: BufferSource) => Promise<void>;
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

export async function writeProvisioningPayload(
  characteristic: BleCharacteristicLike,
  bytes: Uint8Array<ArrayBuffer>
): Promise<void> {
  if (
    !characteristic.properties.write &&
    characteristic.properties.writeWithoutResponse &&
    typeof characteristic.writeValueWithoutResponse === 'function'
  ) {
    await characteristic.writeValueWithoutResponse(bytes);
    return;
  }

  try {
    await characteristic.writeValue(bytes);
  } catch (primaryErr) {
    if (typeof characteristic.writeValueWithoutResponse === 'function') {
      await characteristic.writeValueWithoutResponse(bytes);
      return;
    }
    throw primaryErr;
  }
}

export interface FormattedBleError {
  cancelled: boolean;
  message: string;
}

export function formatBleError(
  error: unknown,
  context: 'connect' | 'write'
): FormattedBleError {
  if (error instanceof DOMException) {
    switch (error.name) {
      case 'NotFoundError':
        return {
          cancelled: context === 'connect',
          message:
            context === 'connect'
              ? 'Scan cancelled.'
              : 'Setup service not found on this device.',
        };
      case 'SecurityError':
        return {
          cancelled: false,
          message:
            'Bluetooth is blocked here. Open this app directly in Chrome or Edge over HTTPS.',
        };
      case 'NotSupportedError':
        return {
          cancelled: false,
          message: 'Bluetooth operation is not supported by this browser or device.',
        };
      case 'NetworkError':
        return {
          cancelled: false,
          message:
            context === 'connect'
              ? 'Could not connect. Keep the extender powered on nearby and try again.'
              : 'Connection dropped while saving. Reconnect and try again.',
        };
      case 'InvalidStateError':
        return {
          cancelled: false,
          message: 'Device disconnected. Click Connect Device to pair again.',
        };
      default:
        return {
          cancelled: false,
          message: error.message || `Bluetooth error (${error.name}).`,
        };
    }
  }

  if (error instanceof Error && error.message) {
    return { cancelled: false, message: error.message };
  }

  return {
    cancelled: false,
    message: 'An unexpected Bluetooth error occurred.',
  };
}
