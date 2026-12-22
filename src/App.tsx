/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  Bluetooth,
  BluetoothConnected,
  BluetoothOff,
  Check,
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Power,
  RefreshCw,
  Search,
  Trash2,
  Wifi,
} from 'lucide-react';
import {
  BLE_CONTRACT,
  encodeProvisioningPayload,
  formatBleError,
  getBluetoothUnavailableReason,
  getWebBluetooth,
  parseDeviceReply,
  validateProvisioningConfig,
  writeForgetCommand,
  writeProvisioningPayload,
  writeScanCommand,
  type BleCharacteristicLike,
  type BleDeviceLike,
  type ConnectionState,
  type ProvisioningConfig,
  type ScannedNetwork,
  type SignalStrengthLabel,
  type ValidationErrors,
} from './lib/ble';
import { ToastStack, type ToastItem, type ToastKind } from './components/ToastStack';

const PRODUCT_IMAGE_URL =
  '/src/assets/images/robotera_extender_hero_1797909805958.jpg';

const INITIAL_CONFIG: ProvisioningConfig = {
  sta_ssid: '',
  sta_pass: '',
  ap_ssid: '',
  ap_pass: '',
};

type StatusTone = 'info' | 'loading' | 'success' | 'error';

interface StatusFeedback {
  tone: StatusTone;
  message: string;
}

const STATUS_META: Record<
  ConnectionState,
  { label: string; textClass: string; iconClass: string }
> = {
  disconnected: {
    label: 'Disconnected',
    textClass: 'text-slate-600',
    iconClass: 'text-slate-400',
  },
  connecting: {
    label: 'Connecting...',
    textClass: 'text-amber-700',
    iconClass: 'text-amber-600',
  },
  connected: {
    label: 'Connected',
    textClass: 'text-emerald-700',
    iconClass: 'text-emerald-600',
  },
};

const FEEDBACK_STYLES: Record<StatusTone, string> = {
  info: 'border-slate-200 bg-slate-50 text-slate-700',
  loading: 'border-amber-200/90 bg-amber-50/80 text-amber-900',
  success: 'border-emerald-200/90 bg-emerald-50/80 text-emerald-900',
  error: 'border-rose-200/90 bg-rose-50/80 text-rose-900',
};

const SIGNAL_LABEL_STYLES: Record<SignalStrengthLabel, string> = {
  Strong: 'text-emerald-700',
  Fair: 'text-amber-700',
  Weak: 'text-slate-500',
};

function SignalBars({ label }: { label: SignalStrengthLabel }) {
  const activeBars = label === 'Strong' ? 3 : label === 'Fair' ? 2 : 1;
  const barColor =
    label === 'Strong'
      ? 'bg-emerald-600'
      : label === 'Fair'
      ? 'bg-amber-500'
      : 'bg-slate-400';

  return (
    <span className="inline-flex h-3.5 items-end gap-[2px]" aria-hidden="true">
      <span
        className={`h-1.5 w-[3px] rounded-xs ${activeBars >= 1 ? barColor : 'bg-slate-200'}`}
      />
      <span
        className={`h-2.5 w-[3px] rounded-xs ${activeBars >= 2 ? barColor : 'bg-slate-200'}`}
      />
      <span
        className={`h-3.5 w-[3px] rounded-xs ${activeBars >= 3 ? barColor : 'bg-slate-200'}`}
      />
    </span>
  );
}

export default function App() {
  const [connectionState, setConnectionState] =
    useState<ConnectionState>('disconnected');
  const [deviceName, setDeviceName] = useState<string | null>(null);
  const [config, setConfig] = useState<ProvisioningConfig>(INITIAL_CONFIG);
  const [errors, setErrors] = useState<ValidationErrors>({});
  const [showStaPass, setShowStaPass] = useState(false);
  const [showApPass, setShowApPass] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isForgetting, setIsForgetting] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [hasScanned, setHasScanned] = useState(false);
  const [networks, setNetworks] = useState<ScannedNetwork[]>([]);
  const [confirmForget, setConfirmForget] = useState(false);
  const [canRetrySave, setCanRetrySave] = useState(false);
  const [feedback, setFeedback] = useState<StatusFeedback | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const nextToastIdRef = useRef(1);
  const toastTimersRef = useRef<Map<number, number>>(new Map());
  const deviceRef = useRef<BleDeviceLike | null>(null);
  const characteristicRef = useRef<BleCharacteristicLike | null>(null);
  const notifyCharacteristicRef = useRef<BleCharacteristicLike | null>(null);
  const notifyHandlerRef = useRef<((event: Event) => void) | null>(null);
  const disconnectHandlerRef = useRef<(() => void) | null>(null);
  const staPassInputRef = useRef<HTMLInputElement | null>(null);
  const scanTimeoutRef = useRef<number | null>(null);
  const scannedMapRef = useRef<Map<string, ScannedNetwork>>(new Map());
  const writeSucceededRef = useRef(false);
  const forgetSucceededRef = useRef(false);
  const isSavingRef = useRef(false);
  const isForgettingRef = useRef(false);
  const manualDisconnectRef = useRef(false);
  const writeAttemptIdRef = useRef(0);
  const savingToastIdRef = useRef<number | null>(null);
  const forgettingToastIdRef = useRef<number | null>(null);

  const dismissToast = useCallback((id: number) => {
    const timer = toastTimersRef.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      toastTimersRef.current.delete(id);
    }
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const pushToast = useCallback(
    (kind: ToastKind, message: string, durationMs = 4000) => {
      const id = nextToastIdRef.current++;
      setToasts((prev) => [...prev.slice(-1), { id, kind, message }]);

      if (durationMs > 0) {
        const timer = window.setTimeout(() => {
          dismissToast(id);
        }, durationMs);
        toastTimersRef.current.set(id, timer);
      }
      return id;
    },
    [dismissToast]
  );

  const clearScanTimer = useCallback(() => {
    if (scanTimeoutRef.current !== null) {
      window.clearTimeout(scanTimeoutRef.current);
      scanTimeoutRef.current = null;
    }
  }, []);

  const detachNotificationListener = useCallback(
    (characteristic: BleCharacteristicLike | null) => {
      if (characteristic && notifyHandlerRef.current) {
        characteristic.removeEventListener?.(
          'characteristicvaluechanged',
          notifyHandlerRef.current
        );
      }
      notifyHandlerRef.current = null;
    },
    []
  );

  const detachDisconnectListener = useCallback((device: BleDeviceLike | null) => {
    if (device && disconnectHandlerRef.current) {
      device.removeEventListener(
        'gattserverdisconnected',
        disconnectHandlerRef.current
      );
    }
    disconnectHandlerRef.current = null;
  }, []);

  const syncNetworksFromMap = useCallback(() => {
    const sorted = Array.from(scannedMapRef.current.values()).sort(
      (a, b) => b.rssi - a.rssi
    );
    setNetworks(sorted);
  }, []);

  const handleDeviceNotification = useCallback(
    (raw: string) => {
      const reply = parseDeviceReply(raw);

      switch (reply.type) {
        case 'network': {
          const existing = scannedMapRef.current.get(reply.network.ssid);
          if (!existing || reply.network.rssi > existing.rssi) {
            scannedMapRef.current.set(reply.network.ssid, reply.network);
            syncNetworksFromMap();
          }
          break;
        }
        case 'scan_done': {
          clearScanTimer();
          setIsScanning(false);
          setHasScanned(true);
          syncNetworksFromMap();
          const count = scannedMapRef.current.size;
          setFeedback({
            tone: count > 0 ? 'success' : 'info',
            message:
              count > 0
                ? `Found ${count} Wi-Fi network${count === 1 ? '' : 's'}.`
                : 'No Wi-Fi networks found.',
          });
          break;
        }
        case 'ok_saved': {
          // Mark saved immediately so any ensuing disconnect is treated as normal
          writeSucceededRef.current = true;
          isSavingRef.current = false;
          setIsSaving(false);
          setCanRetrySave(false);
          if (savingToastIdRef.current !== null) {
            dismissToast(savingToastIdRef.current);
            savingToastIdRef.current = null;
          }
          const msg = 'Saved! Now join the new hotspot.';
          setFeedback({ tone: 'success', message: msg });
          pushToast('success', msg, 6000);
          break;
        }
        case 'ok_forgotten': {
          forgetSucceededRef.current = true;
          isForgettingRef.current = false;
          setIsForgetting(false);
          setConfirmForget(false);
          if (forgettingToastIdRef.current !== null) {
            dismissToast(forgettingToastIdRef.current);
            forgettingToastIdRef.current = null;
          }
          setDeviceName(null);
          setConfig(INITIAL_CONFIG);
          setErrors({});
          setNetworks([]);
          setHasScanned(false);
          setIsScanning(false);
          scannedMapRef.current.clear();
          clearScanTimer();
          detachNotificationListener(notifyCharacteristicRef.current);
          notifyCharacteristicRef.current = null;
          characteristicRef.current = null;
          setCanRetrySave(false);
          setConnectionState('disconnected');
          const msg = 'Device has been reset.';
          setFeedback({ tone: 'success', message: msg });
          pushToast('success', msg, 6000);
          if (deviceRef.current?.gatt?.connected) {
            manualDisconnectRef.current = false;
            deviceRef.current.gatt.disconnect();
          }
          break;
        }
        case 'err_pass_short': {
          writeAttemptIdRef.current++;
          writeSucceededRef.current = false;
          isSavingRef.current = false;
          setIsSaving(false);
          setCanRetrySave(false);
          if (savingToastIdRef.current !== null) {
            dismissToast(savingToastIdRef.current);
            savingToastIdRef.current = null;
          }
          const msg = 'Password needs at least 8 characters.';
          setErrors((prev) => ({ ...prev, ap_pass: msg }));
          setFeedback({ tone: 'error', message: msg });
          pushToast('error', msg, 5500);
          break;
        }
        case 'err_bad_json': {
          writeAttemptIdRef.current++;
          writeSucceededRef.current = false;
          isSavingRef.current = false;
          setIsSaving(false);
          setCanRetrySave(false);
          if (savingToastIdRef.current !== null) {
            dismissToast(savingToastIdRef.current);
            savingToastIdRef.current = null;
          }
          const msg = 'Check the names and passwords and try again.';
          setFeedback({ tone: 'error', message: msg });
          pushToast('error', msg, 5500);
          break;
        }
        default:
          break;
      }
    },
    [clearScanTimer, detachNotificationListener, dismissToast, pushToast, syncNetworksFromMap]
  );

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
      clearScanTimer();
      detachNotificationListener(notifyCharacteristicRef.current);
      notifyCharacteristicRef.current = null;
      detachDisconnectListener(deviceRef.current);
      if (deviceRef.current?.gatt?.connected) {
        deviceRef.current.gatt.disconnect();
      }
    };
  }, [clearScanTimer, detachDisconnectListener, detachNotificationListener]);

  const attachDeviceAndConnect = useCallback(
    async (device: BleDeviceLike): Promise<BleCharacteristicLike> => {
      const resolvedName = device.name || BLE_CONTRACT.namePrefix;

      detachNotificationListener(notifyCharacteristicRef.current);
      notifyCharacteristicRef.current = null;
      detachDisconnectListener(deviceRef.current);
      deviceRef.current = device;

      const onDisconnected = () => {
        const hadSucceeded = writeSucceededRef.current;
        const hadForgotten = forgetSucceededRef.current;
        const wasForgetting = isForgettingRef.current;
        const wasSaving = isSavingRef.current;
        const wasManual = manualDisconnectRef.current;

        clearScanTimer();
        detachNotificationListener(notifyCharacteristicRef.current);
        notifyCharacteristicRef.current = null;

        writeSucceededRef.current = false;
        forgetSucceededRef.current = false;
        isSavingRef.current = false;
        isForgettingRef.current = false;
        manualDisconnectRef.current = false;
        characteristicRef.current = null;

        setConnectionState('disconnected');
        setIsSaving(false);
        setIsForgetting(false);
        setIsScanning(false);
        setConfirmForget(false);

        if (hadForgotten || wasForgetting) {
          // Graceful reboot disconnect after sending {"cmd":"forget"}
          if (forgettingToastIdRef.current !== null) {
            dismissToast(forgettingToastIdRef.current);
            forgettingToastIdRef.current = null;
          }
          setDeviceName(null);
          setConfig(INITIAL_CONFIG);
          setErrors({});
          setNetworks([]);
          setHasScanned(false);
          scannedMapRef.current.clear();
          setCanRetrySave(false);
          setFeedback({
            tone: 'success',
            message: 'Device has been reset.',
          });
          if (wasForgetting) {
            pushToast('success', 'Device has been reset.', 6000);
          }
          return;
        }

        if (hadSucceeded) {
          // Normal reboot disconnect after OK_SAVED / successful save
          setCanRetrySave(false);
          setFeedback({
            tone: 'success',
            message: 'Saved! Now join the new hotspot.',
          });
          return;
        }

        if (wasManual) {
          setCanRetrySave(false);
          setFeedback({ tone: 'info', message: 'Disconnected.' });
          pushToast('info', 'Disconnected.');
          return;
        }

        if (wasSaving) {
          // Unexpected disconnect mid-write: invalidate attempt, dismiss loading toast, keep inputs, enable retry
          writeAttemptIdRef.current++;
          if (savingToastIdRef.current !== null) {
            dismissToast(savingToastIdRef.current);
            savingToastIdRef.current = null;
          }
          setCanRetrySave(true);
          const msg =
            'Device disconnected before settings finished saving. Your inputs are kept — click Reconnect & Retry.';
          setFeedback({ tone: 'error', message: msg });
          pushToast('error', 'Disconnected while saving.', 5500);
          return;
        }

        const msg = `Lost connection to ${resolvedName}.`;
        setFeedback({ tone: 'error', message: msg });
        pushToast('error', 'Device disconnected.', 5000);
      };

      disconnectHandlerRef.current = onDisconnected;
      device.addEventListener('gattserverdisconnected', onDisconnected);

      if (!device.gatt) {
        throw new Error('Selected device does not support GATT connections.');
      }

      const server = await device.gatt.connect();
      const service = await server.getPrimaryService(BLE_CONTRACT.serviceUuid);
      const characteristic = await service.getCharacteristic(
        BLE_CONTRACT.writeCharUuid
      );

      // Start notifications on beb5483e-36e1-4688-b7f5-ea07361b26a9 to receive scan results and replies
      try {
        const notifyChar = await service.getCharacteristic(
          BLE_CONTRACT.notifyCharUuid
        );
        if (
          typeof notifyChar.startNotifications === 'function' &&
          typeof notifyChar.addEventListener === 'function'
        ) {
          const decoder = new TextDecoder();
          const onValueChanged = (event: Event) => {
            const target = event.target as BleCharacteristicLike | null;
            if (!target?.value) return;
            const decoded = decoder.decode(target.value);
            handleDeviceNotification(decoded);
          };
          notifyHandlerRef.current = onValueChanged;
          notifyCharacteristicRef.current = notifyChar;
          notifyChar.addEventListener(
            'characteristicvaluechanged',
            onValueChanged
          );
          await notifyChar.startNotifications();
        }
      } catch {
        // Keep connection usable even if notify characteristic is unavailable on older firmware
        detachNotificationListener(notifyCharacteristicRef.current);
        notifyCharacteristicRef.current = null;
      }

      characteristicRef.current = characteristic;
      setDeviceName(resolvedName);
      setConnectionState('connected');
      return characteristic;
    },
    [
      clearScanTimer,
      detachDisconnectListener,
      detachNotificationListener,
      dismissToast,
      handleDeviceNotification,
      pushToast,
    ]
  );

  const performWrite = useCallback(
    async (
      characteristic: BleCharacteristicLike,
      targetConfig: ProvisioningConfig
    ): Promise<boolean> => {
      const attemptId = ++writeAttemptIdRef.current;
      const bytes = encodeProvisioningPayload(targetConfig);

      writeSucceededRef.current = false;
      isSavingRef.current = true;
      setIsSaving(true);
      setCanRetrySave(false);
      setFeedback({ tone: 'loading', message: 'Sending Wi-Fi settings...' });
      const toastId = pushToast('loading', 'Sending settings...', 0);
      savingToastIdRef.current = toastId;

      try {
        await writeProvisioningPayload(characteristic, bytes, () =>
          Boolean(deviceRef.current?.gatt?.connected)
        );

        // Guard against a stale write resolving after an unexpected disconnect/timeout
        if (writeAttemptIdRef.current !== attemptId) {
          return false;
        }

        // If OK_SAVED already arrived via notify, do not overwrite success message
        if (writeSucceededRef.current) {
          return true;
        }

        writeSucceededRef.current = true;
        isSavingRef.current = false;
        savingToastIdRef.current = null;
        setIsSaving(false);
        setCanRetrySave(false);
        dismissToast(toastId);

        setFeedback({
          tone: 'success',
          message: 'Saved! Now join the new hotspot.',
        });
        pushToast('success', 'Saved! Now join the new hotspot.', 6000);
        return true;
      } catch (error) {
        // If OK_SAVED already arrived before the disconnect exception, treat as success
        if (writeSucceededRef.current) {
          return true;
        }

        if (writeAttemptIdRef.current !== attemptId) {
          return false;
        }

        writeSucceededRef.current = false;
        isSavingRef.current = false;
        savingToastIdRef.current = null;
        setIsSaving(false);
        setCanRetrySave(true);
        dismissToast(toastId);

        const formatted = formatBleError(error, 'write');
        if (
          formatted.disconnected ||
          !deviceRef.current?.gatt?.connected
        ) {
          characteristicRef.current = null;
          setConnectionState('disconnected');
        }

        setFeedback({ tone: 'error', message: formatted.message });
        pushToast('error', formatted.message, 6000);
        return false;
      }
    },
    [dismissToast, pushToast]
  );

  const handleConnect = useCallback(async () => {
    const unavailable = getBluetoothUnavailableReason();
    const bluetooth = getWebBluetooth();

    if (unavailable || !bluetooth) {
      const msg =
        unavailable || 'Web Bluetooth is unavailable. Use Chrome or Edge over HTTPS.';
      setFeedback({ tone: 'error', message: msg });
      pushToast('error', msg, 5500);
      return;
    }

    if (deviceRef.current?.gatt?.connected) {
      manualDisconnectRef.current = true;
      writeSucceededRef.current = false;
      deviceRef.current.gatt.disconnect();
    }

    writeSucceededRef.current = false;
    isSavingRef.current = false;
    manualDisconnectRef.current = false;
    setIsSaving(false);
    setConnectionState('connecting');
    setFeedback({ tone: 'loading', message: 'Scanning...' });
    const toastId = pushToast('loading', 'Scanning...', 0);

    try {
      const device = await bluetooth.requestDevice({
        filters: [{ namePrefix: BLE_CONTRACT.namePrefix }],
        optionalServices: [BLE_CONTRACT.serviceUuid],
      });

      await attachDeviceAndConnect(device);
      setErrors({});
      dismissToast(toastId);
      setFeedback({
        tone: 'success',
        message: `Connected to ${device.name || BLE_CONTRACT.namePrefix}.`,
      });
      pushToast('success', 'Connected');
    } catch (error) {
      dismissToast(toastId);
      detachDisconnectListener(deviceRef.current);
      characteristicRef.current = null;
      setConnectionState('disconnected');

      const formatted = formatBleError(error, 'connect');
      if (formatted.cancelled) {
        setFeedback({ tone: 'info', message: 'Scan cancelled.' });
      } else {
        setFeedback({ tone: 'error', message: formatted.message });
        pushToast('error', formatted.message, 5500);
      }
    }
  }, [attachDeviceAndConnect, detachDisconnectListener, dismissToast, pushToast]);

  const handleReconnectAndRetry = useCallback(async () => {
    const validation = validateProvisioningConfig(config);
    if (Object.keys(validation).length > 0) {
      setErrors(validation);
      const first =
        validation.sta_ssid ||
        validation.sta_pass ||
        validation.ap_ssid ||
        validation.ap_pass ||
        'Please check your Wi-Fi details.';
      setFeedback({ tone: 'error', message: first });
      return;
    }

    // If still connected with a valid characteristic, just retry writing immediately
    if (deviceRef.current?.gatt?.connected && characteristicRef.current) {
      await performWrite(characteristicRef.current, config);
      return;
    }

    const unavailable = getBluetoothUnavailableReason();
    const bluetooth = getWebBluetooth();
    if (unavailable || !bluetooth) {
      const msg =
        unavailable || 'Web Bluetooth is unavailable. Use Chrome or Edge over HTTPS.';
      setFeedback({ tone: 'error', message: msg });
      pushToast('error', msg, 5500);
      return;
    }

    writeSucceededRef.current = false;
    isSavingRef.current = false;
    manualDisconnectRef.current = false;
    setConnectionState('connecting');
    setFeedback({ tone: 'loading', message: 'Reconnecting...' });
    const toastId = pushToast('loading', 'Reconnecting...', 0);

    try {
      let characteristic: BleCharacteristicLike | null = null;

      // Try reconnecting to previously paired device first without reopening picker
      if (deviceRef.current?.gatt) {
        try {
          characteristic = await attachDeviceAndConnect(deviceRef.current);
        } catch {
          characteristic = null;
        }
      }

      // Fall back to browser device picker if direct reconnect failed
      if (!characteristic) {
        const device = await bluetooth.requestDevice({
          filters: [{ namePrefix: BLE_CONTRACT.namePrefix }],
          optionalServices: [BLE_CONTRACT.serviceUuid],
        });
        characteristic = await attachDeviceAndConnect(device);
      }

      dismissToast(toastId);
      await performWrite(characteristic, config);
    } catch (error) {
      dismissToast(toastId);
      characteristicRef.current = null;
      setConnectionState('disconnected');
      setIsSaving(false);
      setCanRetrySave(true);

      const formatted = formatBleError(error, 'connect');
      if (formatted.cancelled) {
        setFeedback({
          tone: 'info',
          message: 'Reconnect cancelled. Your inputs are still saved here.',
        });
      } else {
        setFeedback({ tone: 'error', message: formatted.message });
        pushToast('error', formatted.message, 5500);
      }
    }
  }, [attachDeviceAndConnect, config, dismissToast, performWrite, pushToast]);

  const handleDisconnect = useCallback(() => {
    writeSucceededRef.current = false;
    forgetSucceededRef.current = false;
    isSavingRef.current = false;
    isForgettingRef.current = false;
    setIsSaving(false);
    setIsForgetting(false);
    setConfirmForget(false);
    setCanRetrySave(false);
    writeAttemptIdRef.current++;

    if (deviceRef.current?.gatt?.connected) {
      manualDisconnectRef.current = true;
      deviceRef.current.gatt.disconnect();
    } else {
      clearScanTimer();
      setIsScanning(false);
      detachNotificationListener(notifyCharacteristicRef.current);
      notifyCharacteristicRef.current = null;
      detachDisconnectListener(deviceRef.current);
      characteristicRef.current = null;
      setConnectionState('disconnected');
      setFeedback({ tone: 'info', message: 'Disconnected.' });
    }
  }, [clearScanTimer, detachDisconnectListener, detachNotificationListener]);

  const handleForgetDevice = useCallback(async () => {
    if (isSavingRef.current || isForgettingRef.current) return;

    const characteristic = characteristicRef.current;
    if (!characteristic || !deviceRef.current?.gatt?.connected) {
      setConfirmForget(false);
      setConnectionState('disconnected');
      setFeedback({
        tone: 'error',
        message: 'Device is disconnected. Reconnect before resetting.',
      });
      return;
    }

    setConfirmForget(false);
    writeSucceededRef.current = false;
    forgetSucceededRef.current = false;
    isForgettingRef.current = true;
    setIsForgetting(true);
    setCanRetrySave(false);
    setFeedback({ tone: 'loading', message: 'Erasing saved Wi-Fi...' });
    const toastId = pushToast('loading', 'Erasing saved Wi-Fi...', 0);
    forgettingToastIdRef.current = toastId;

    try {
      await writeForgetCommand(characteristic, () =>
        Boolean(deviceRef.current?.gatt?.connected)
      );

      // Guard if onDisconnected already handled the reboot transition gracefully
      if (!isForgettingRef.current) {
        return;
      }

      forgetSucceededRef.current = true;
      isForgettingRef.current = false;
      forgettingToastIdRef.current = null;
      setIsForgetting(false);
      dismissToast(toastId);

      // Clear local state and reset connection to Disconnected as the ESP32 reboots
      setConfig(INITIAL_CONFIG);
      setErrors({});
      setNetworks([]);
      setHasScanned(false);
      setIsScanning(false);
      scannedMapRef.current.clear();
      clearScanTimer();
      setDeviceName(null);
      setConnectionState('disconnected');
      setFeedback({
        tone: 'success',
        message: 'Device has been reset.',
      });
      pushToast('success', 'Device has been reset.', 6000);

      if (deviceRef.current?.gatt?.connected) {
        manualDisconnectRef.current = false;
        deviceRef.current.gatt.disconnect();
      } else {
        characteristicRef.current = null;
      }
    } catch (error) {
      // If disconnect handler or OK_FORGOTTEN already transitioned us to success, do not show an error
      if (!isForgettingRef.current || forgetSucceededRef.current) {
        return;
      }

      isForgettingRef.current = false;
      forgettingToastIdRef.current = null;
      setIsForgetting(false);
      dismissToast(toastId);

      const formatted = formatBleError(error, 'write');
      if (formatted.disconnected || !deviceRef.current?.gatt?.connected) {
        // ESP32 rebooted immediately on receiving {"cmd":"forget"} before ACK
        characteristicRef.current = null;
        setDeviceName(null);
        setConfig(INITIAL_CONFIG);
        setErrors({});
        setNetworks([]);
        setHasScanned(false);
        setIsScanning(false);
        scannedMapRef.current.clear();
        clearScanTimer();
        setConnectionState('disconnected');
        setFeedback({
          tone: 'success',
          message: 'Device has been reset.',
        });
        pushToast('success', 'Device has been reset.', 6000);
        return;
      }

      setFeedback({ tone: 'error', message: formatted.message });
      pushToast('error', formatted.message, 5500);
    }
  }, [clearScanTimer, dismissToast, pushToast]);

  const handleSearchWifi = useCallback(async () => {
    if (isSavingRef.current || isForgettingRef.current || isScanning) return;

    const characteristic = characteristicRef.current;
    if (!characteristic || !deviceRef.current?.gatt?.connected) {
      setConnectionState('disconnected');
      setFeedback({
        tone: 'error',
        message: 'Connect your device first to search for Wi-Fi networks.',
      });
      return;
    }

    clearScanTimer();
    scannedMapRef.current.clear();
    setNetworks([]);
    setHasScanned(true);
    setIsScanning(true);
    setFeedback({ tone: 'loading', message: 'Searching...' });

    scanTimeoutRef.current = window.setTimeout(() => {
      scanTimeoutRef.current = null;
      setIsScanning(false);
      const count = scannedMapRef.current.size;
      setFeedback({
        tone: count > 0 ? 'success' : 'info',
        message:
          count > 0
            ? `Found ${count} Wi-Fi network${count === 1 ? '' : 's'}.`
            : 'Search finished. No networks reported.',
      });
    }, 15_000);

    try {
      await writeScanCommand(characteristic, () =>
        Boolean(deviceRef.current?.gatt?.connected)
      );
    } catch (error) {
      clearScanTimer();
      setIsScanning(false);
      const formatted = formatBleError(error, 'write');
      if (formatted.disconnected || !deviceRef.current?.gatt?.connected) {
        characteristicRef.current = null;
        setConnectionState('disconnected');
      }
      setFeedback({ tone: 'error', message: formatted.message });
      pushToast('error', formatted.message, 5500);
    }
  }, [clearScanTimer, isScanning, pushToast]);

  const handleSelectNetwork = useCallback((ssid: string) => {
    setConfig((prev) => ({ ...prev, sta_ssid: ssid }));
    setErrors((prev) => {
      if (!prev.sta_ssid) return prev;
      const next = { ...prev };
      delete next.sta_ssid;
      return next;
    });
    // Focus router password input smoothly after filling SSID
    window.setTimeout(() => {
      staPassInputRef.current?.focus();
    }, 0);
  }, []);

  const handleFieldChange = useCallback(
    (field: keyof ProvisioningConfig, value: string) => {
      setConfig((prev) => ({ ...prev, [field]: value }));
      setErrors((prev) => {
        if (!prev[field]) return prev;
        const next = { ...prev };
        delete next[field];
        return next;
      });
    },
    []
  );

  const handleSubmit = useCallback(
    async (e: FormEvent) => {
      e.preventDefault();
      if (isSaving) return;

      const validation = validateProvisioningConfig(config);
      if (Object.keys(validation).length > 0) {
        setErrors(validation);
        const first =
          validation.sta_ssid ||
          validation.sta_pass ||
          validation.ap_ssid ||
          validation.ap_pass ||
          'Please check your Wi-Fi details.';
        setFeedback({ tone: 'error', message: first });
        return;
      }

      if (!deviceRef.current?.gatt?.connected || !characteristicRef.current) {
        setConnectionState('disconnected');
        if (canRetrySave) {
          await handleReconnectAndRetry();
        } else {
          setFeedback({
            tone: 'error',
            message: 'Device is disconnected. Click Connect Device to pair first.',
          });
        }
        return;
      }

      await performWrite(characteristicRef.current, config);
    },
    [canRetrySave, config, handleReconnectAndRetry, isSaving, performWrite]
  );

  const statusMeta = STATUS_META[connectionState];
  const isConnected = connectionState === 'connected';
  const isBusy = isSaving || isForgetting;
  // Keep inputs readable and editable during retry state too; lock only when never connected or actively busy
  const fieldsDisabled = (!isConnected && !canRetrySave) || isBusy;
  const saveButtonDisabled = (!isConnected && !canRetrySave) || isBusy;
  const apPassLength = config.ap_pass.length;
  const apPassProgress = Math.min(100, Math.round((apPassLength / 8) * 100));
  const isSavedComplete =
    feedback?.tone === 'success' && feedback.message.startsWith('Saved!');

  const setupSteps = [
    {
      number: 1,
      title: 'Pair over Bluetooth',
      detail: isConnected
        ? deviceName || BLE_CONTRACT.namePrefix
        : 'Keep your extender powered on nearby',
      done: isConnected || canRetrySave || isSavedComplete,
    },
    {
      number: 2,
      title: 'Choose your main router',
      detail: config.sta_ssid.trim()
        ? config.sta_ssid.trim()
        : 'Search nearby Wi-Fi or enter SSID',
      done: config.sta_ssid.trim().length > 0,
    },
    {
      number: 3,
      title: 'Set your new hotspot',
      detail:
        config.ap_ssid.trim() && apPassLength >= 8
          ? config.ap_ssid.trim()
          : 'Name and 8+ character password',
      done: config.ap_ssid.trim().length > 0 && apPassLength >= 8,
    },
  ];

  const inputBase =
    'h-11 w-full rounded-xl border text-sm transition-all duration-150 focus:outline-none focus:ring-3 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50/90 disabled:text-slate-500';
  const inputNormal =
    'border-slate-200 bg-slate-50/60 text-slate-900 placeholder-slate-400 hover:border-slate-300 focus:border-[#2563EB] focus:bg-white focus:ring-[#2563EB]/12';
  const inputError =
    'border-rose-400 bg-white text-slate-900 placeholder-slate-400 focus:border-rose-500 focus:ring-rose-500/15';

  return (
    <div className="flex min-h-screen flex-col bg-[#F4F6F9] text-[#0F172A]">
      {/* Minimal single-row header */}
      <header className="border-b border-slate-200/80 bg-white/90 backdrop-blur-sm">
        <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-8 px-5 sm:px-8">
          <div className="flex min-w-0 items-center gap-2.5">
            <span
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[#0F172A] text-white"
              aria-hidden="true"
            >
              <Wifi className="h-4 w-4" />
            </span>
            <h1 className="truncate text-[15px] font-semibold tracking-tight text-slate-900 whitespace-nowrap sm:text-base">
              Robotera Wi-Fi Extender Setup
            </h1>
          </div>

          <div
            role="status"
            aria-live="polite"
            className={`inline-flex shrink-0 items-center gap-2 text-xs font-medium whitespace-nowrap ${statusMeta.textClass}`}
          >
            {connectionState === 'disconnected' && (
              <BluetoothOff
                className={`h-3.5 w-3.5 ${statusMeta.iconClass}`}
                aria-hidden="true"
              />
            )}
            {connectionState === 'connecting' && (
              <Loader2
                className={`h-3.5 w-3.5 animate-spin ${statusMeta.iconClass}`}
                aria-hidden="true"
              />
            )}
            {connectionState === 'connected' && (
              <BluetoothConnected
                className={`h-3.5 w-3.5 ${statusMeta.iconClass}`}
                aria-hidden="true"
              />
            )}
            <span>{statusMeta.label}</span>
          </div>
        </div>
      </header>

      {/* Balanced two-column desktop setup stage */}
      <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col justify-center px-5 py-8 sm:px-8 sm:py-12">
        <div className="grid grid-cols-1 items-start gap-8 lg:grid-cols-[minmax(0,0.92fr)_minmax(0,1.08fr)] lg:gap-12">
          {/* Left column: product visual, headline, pairing control, live setup checklist */}
          <section className="space-y-6 lg:sticky lg:top-8">
            <div className="aspect-[4/3] w-full overflow-hidden rounded-2xl bg-[#E7ECF2] ring-1 ring-inset ring-slate-900/[0.06]">
              {!imageFailed ? (
                <img
                  src={PRODUCT_IMAGE_URL}
                  alt="Robotera Wi-Fi Extender plugged into a modern wall outlet"
                  referrerPolicy="no-referrer"
                  onError={() => setImageFailed(true)}
                  className="h-full w-full object-cover"
                />
              ) : (
                <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-slate-100 to-slate-200/70 text-slate-400">
                  <Wifi className="h-10 w-10" aria-hidden="true" />
                  <span className="text-xs font-medium text-slate-500">
                    Robotera Wi-Fi Extender
                  </span>
                </div>
              )}
            </div>

            <div className="space-y-5">
              <div className="space-y-2">
                <h2 className="text-2xl font-semibold tracking-tight text-slate-900 sm:text-[28px] sm:leading-[1.18]">
                  Connect your extender in minutes
                </h2>
                <p className="max-w-md text-[15px] leading-relaxed text-slate-600">
                  Power on your Robotera extender nearby, pair it over Bluetooth,
                  and share your home Wi-Fi credentials.
                </p>
              </div>

              {!isConnected ? (
                <button
                  type="button"
                  onClick={() => void handleConnect()}
                  disabled={connectionState === 'connecting'}
                  className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-6 text-sm font-semibold text-white transition-all duration-150 hover:bg-[#1D4ED8] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 focus-visible:ring-offset-[#F4F6F9] disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600"
                >
                  {connectionState === 'connecting' ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                      <span>Connecting...</span>
                    </>
                  ) : (
                    <>
                      <Bluetooth className="h-4 w-4" aria-hidden="true" />
                      <span>Connect Device</span>
                    </>
                  )}
                </button>
              ) : (
                <div className="animate-panel-reveal flex items-center justify-between gap-4 rounded-xl border border-emerald-200/80 bg-emerald-50/70 px-4 py-3.5">
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-emerald-600/12 text-emerald-700"
                      aria-hidden="true"
                    >
                      <BluetoothConnected className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-emerald-950">
                        {deviceName || BLE_CONTRACT.namePrefix}
                      </p>
                      <p className="text-xs text-emerald-800">
                        Paired and ready for setup
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-emerald-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] whitespace-nowrap"
                  >
                    <Power className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Disconnect</span>
                  </button>
                </div>
              )}

              {/* Live 3-step setup guide driven by actual state */}
              <ol className="divide-y divide-slate-200/70 border-t border-slate-200/70 pt-1">
                {setupSteps.map((step) => (
                  <li
                    key={step.number}
                    className="flex items-center gap-3.5 py-3"
                  >
                    <span
                      className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums transition-colors ${
                        step.done
                          ? 'bg-[#2563EB] text-white'
                          : 'bg-slate-200/80 text-slate-600'
                      }`}
                      aria-hidden="true"
                    >
                      {step.done ? (
                        <Check className="h-3.5 w-3.5 stroke-[2.5]" />
                      ) : (
                        step.number
                      )}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p
                        className={`text-sm font-medium leading-tight ${
                          step.done ? 'text-slate-900' : 'text-slate-700'
                        }`}
                      >
                        {step.title}
                      </p>
                      <p className="mt-0.5 truncate text-xs text-slate-500">
                        {step.detail}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            </div>
          </section>

          {/* Right column: single crisp elevated configuration sheet */}
          <section className="rounded-2xl border border-slate-200/85 bg-white p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03),0_18px_40px_-24px_rgba(15,23,42,0.14)] sm:p-8">
            <form
              onSubmit={(e) => void handleSubmit(e)}
              noValidate
              className="space-y-6"
            >
              {/* Inline status feedback + one-click Reconnect & Retry on write/disconnect error */}
              {feedback && (
                <div
                  role={feedback.tone === 'error' ? 'alert' : 'status'}
                  className={`animate-panel-reveal space-y-2.5 rounded-xl border px-4 py-3 text-sm ${FEEDBACK_STYLES[feedback.tone]}`}
                >
                  <div className="flex items-start gap-2.5">
                    {feedback.tone === 'loading' && (
                      <Loader2
                        className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-amber-600"
                        aria-hidden="true"
                      />
                    )}
                    {feedback.tone === 'success' && (
                      <CheckCircle2
                        className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600"
                        aria-hidden="true"
                      />
                    )}
                    {feedback.tone === 'error' && (
                      <AlertCircle
                        className="mt-0.5 h-4 w-4 shrink-0 text-rose-600"
                        aria-hidden="true"
                      />
                    )}
                    {feedback.tone === 'info' && (
                      <Info
                        className="mt-0.5 h-4 w-4 shrink-0 text-slate-500"
                        aria-hidden="true"
                      />
                    )}
                    <span className="leading-snug font-medium">
                      {feedback.message}
                    </span>
                  </div>

                  {canRetrySave && feedback.tone === 'error' && (
                    <div className="pl-6.5">
                      <button
                        type="button"
                        onClick={() => void handleReconnectAndRetry()}
                        disabled={connectionState === 'connecting' || isSaving}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-rose-300 bg-white px-3 text-xs font-semibold text-rose-800 transition-colors hover:bg-rose-100/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:opacity-50 whitespace-nowrap"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Reconnect &amp; Retry</span>
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Section 1: Main Router */}
              <fieldset disabled={fieldsDisabled} className="space-y-4">
                <div className="space-y-0.5">
                  <legend className="text-base font-semibold tracking-tight text-slate-900">
                    Main Router
                  </legend>
                  <p className="text-xs text-slate-500">
                    The existing Wi-Fi network your extender will connect to.
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-3">
                    <label
                      htmlFor="sta_ssid"
                      className="block text-sm font-medium text-slate-700"
                    >
                      Wi-Fi Name (SSID)
                    </label>
                    <button
                      type="button"
                      onClick={() => void handleSearchWifi()}
                      disabled={!isConnected || isScanning || isBusy}
                      className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:border-[#2563EB]/40 hover:bg-blue-50/70 hover:text-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-400 whitespace-nowrap"
                    >
                      {isScanning ? (
                        <>
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin text-[#2563EB]"
                            aria-hidden="true"
                          />
                          <span>Searching...</span>
                        </>
                      ) : (
                        <>
                          <Search className="h-3.5 w-3.5" aria-hidden="true" />
                          <span>Search Wi-Fi</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Clickable Wi-Fi scan results list (strongest first, deduplicated) */}
                  {(isScanning || (hasScanned && isConnected)) && (
                    <div className="animate-panel-reveal overflow-hidden rounded-xl border border-slate-200 bg-slate-50/60">
                      {isScanning && networks.length === 0 ? (
                        <div className="flex items-center gap-2.5 px-3.5 py-3 text-xs font-medium text-slate-600">
                          <Loader2
                            className="h-3.5 w-3.5 animate-spin text-[#2563EB]"
                            aria-hidden="true"
                          />
                          <span>Searching...</span>
                        </div>
                      ) : networks.length === 0 ? (
                        <p className="px-3.5 py-3 text-xs text-slate-500">
                          No Wi-Fi networks found.
                        </p>
                      ) : (
                        <ul className="log-scroll max-h-48 divide-y divide-slate-200/70 overflow-y-auto">
                          {networks.map((net) => {
                            const selected = config.sta_ssid === net.ssid;
                            return (
                              <li key={net.ssid}>
                                <button
                                  type="button"
                                  onClick={() => handleSelectNetwork(net.ssid)}
                                  className={`flex w-full items-center justify-between gap-3 px-3.5 py-2.5 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#2563EB] ${
                                    selected
                                      ? 'bg-blue-50 font-medium text-blue-950'
                                      : 'bg-white/70 text-slate-800 hover:bg-blue-50/60'
                                  }`}
                                >
                                  <span className="flex min-w-0 items-center gap-2.5">
                                    <span
                                      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full ${
                                        selected
                                          ? 'bg-[#2563EB] text-white'
                                          : 'text-slate-400'
                                      }`}
                                      aria-hidden="true"
                                    >
                                      {selected ? (
                                        <Check className="h-2.5 w-2.5 stroke-[3]" />
                                      ) : (
                                        <Wifi className="h-3.5 w-3.5" />
                                      )}
                                    </span>
                                    <span className="truncate">{net.ssid}</span>
                                  </span>
                                  <span className="flex shrink-0 items-center gap-2">
                                    <span
                                      className={`text-xs font-medium ${SIGNAL_LABEL_STYLES[net.label]}`}
                                    >
                                      {net.label}
                                    </span>
                                    <SignalBars label={net.label} />
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </div>
                  )}

                  <input
                    id="sta_ssid"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Home Wi-Fi name"
                    value={config.sta_ssid}
                    onChange={(e) => handleFieldChange('sta_ssid', e.target.value)}
                    aria-invalid={Boolean(errors.sta_ssid)}
                    className={`${inputBase} px-3.5 ${
                      errors.sta_ssid ? inputError : inputNormal
                    }`}
                  />
                  {errors.sta_ssid && (
                    <p className="text-xs font-medium text-rose-600">
                      {errors.sta_ssid}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sta_pass"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Router Password
                  </label>
                  <div className="relative">
                    <input
                      ref={staPassInputRef}
                      id="sta_pass"
                      type={showStaPass ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="Leave blank if open"
                      value={config.sta_pass}
                      onChange={(e) => handleFieldChange('sta_pass', e.target.value)}
                      aria-invalid={Boolean(errors.sta_pass)}
                      className={`${inputBase} pl-3.5 pr-11 ${
                        errors.sta_pass ? inputError : inputNormal
                      }`}
                    />
                    <button
                      type="button"
                      disabled={fieldsDisabled}
                      onClick={() => setShowStaPass((prev) => !prev)}
                      aria-label={
                        showStaPass
                          ? 'Hide router password'
                          : 'Show router password'
                      }
                      className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:text-slate-400"
                    >
                      {showStaPass ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {errors.sta_pass && (
                    <p className="text-xs font-medium text-rose-600">
                      {errors.sta_pass}
                    </p>
                  )}
                </div>
              </fieldset>

              <hr className="border-slate-100" />

              {/* Section 2: Extender Hotspot */}
              <fieldset disabled={fieldsDisabled} className="space-y-4">
                <div className="space-y-0.5">
                  <legend className="text-base font-semibold tracking-tight text-slate-900">
                    Extender Hotspot
                  </legend>
                  <p className="text-xs text-slate-500">
                    The new Wi-Fi network your phones and laptops will join.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <label
                    htmlFor="ap_ssid"
                    className="block text-sm font-medium text-slate-700"
                  >
                    New Extender Name
                  </label>
                  <input
                    id="ap_ssid"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="e.g. Robotera_Extended"
                    value={config.ap_ssid}
                    onChange={(e) => handleFieldChange('ap_ssid', e.target.value)}
                    aria-invalid={Boolean(errors.ap_ssid)}
                    className={`${inputBase} px-3.5 ${
                      errors.ap_ssid ? inputError : inputNormal
                    }`}
                  />
                  {errors.ap_ssid && (
                    <p className="text-xs font-medium text-rose-600">
                      {errors.ap_ssid}
                    </p>
                  )}
                </div>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label
                      htmlFor="ap_pass"
                      className="block text-sm font-medium text-slate-700"
                    >
                      New Password
                    </label>
                    <span
                      className={`text-xs font-medium tabular-nums ${
                        apPassLength === 0
                          ? 'text-slate-500'
                          : apPassLength >= 8
                          ? 'text-emerald-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {apPassLength}/8 min
                    </span>
                  </div>
                  <div className="relative">
                    <input
                      id="ap_pass"
                      type={showApPass ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="Minimum 8 characters"
                      value={config.ap_pass}
                      onChange={(e) => handleFieldChange('ap_pass', e.target.value)}
                      aria-invalid={Boolean(errors.ap_pass)}
                      className={`${inputBase} pl-3.5 pr-11 ${
                        errors.ap_pass ? inputError : inputNormal
                      }`}
                    />
                    <button
                      type="button"
                      disabled={fieldsDisabled}
                      onClick={() => setShowApPass((prev) => !prev)}
                      aria-label={
                        showApPass
                          ? 'Hide extender password'
                          : 'Show extender password'
                      }
                      className="absolute right-1.5 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-lg text-slate-500 transition-colors hover:bg-slate-200/60 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:cursor-not-allowed disabled:text-slate-400"
                    >
                      {showApPass ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>

                  {/* Subtle min-length meter */}
                  <div
                    className="h-1 w-full overflow-hidden rounded-full bg-slate-100"
                    aria-hidden="true"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-200 ${
                        apPassLength === 0
                          ? 'bg-transparent'
                          : apPassLength >= 8
                          ? 'bg-emerald-500'
                          : 'bg-amber-500'
                      }`}
                      style={{ width: `${apPassProgress}%` }}
                    />
                  </div>

                  {errors.ap_pass ? (
                    <p className="text-xs font-medium text-rose-600">
                      {errors.ap_pass}
                    </p>
                  ) : (
                    <p className="text-xs text-slate-500">
                      Use at least 8 characters to protect your hotspot.
                    </p>
                  )}
                </div>
              </fieldset>

              <div className="space-y-3 pt-1">
                <button
                  type="submit"
                  disabled={saveButtonDisabled}
                  className="inline-flex h-12 w-full items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-6 text-sm font-semibold text-white transition-all duration-150 hover:bg-[#1D4ED8] active:scale-[0.99] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-100 disabled:text-slate-400"
                >
                  {isSaving ? (
                    <>
                      <Loader2
                        className="h-4 w-4 animate-spin"
                        aria-hidden="true"
                      />
                      <span>Saving...</span>
                    </>
                  ) : (
                    <span>Save &amp; Restart Device</span>
                  )}
                </button>

                {/* Quiet factory reset action when connected */}
                {isConnected && (
                  <div className="pt-2">
                    {!confirmForget ? (
                      <div className="flex justify-center">
                        <button
                          type="button"
                          onClick={() => setConfirmForget(true)}
                          disabled={isBusy}
                          className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-medium text-slate-500 transition-colors hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:cursor-not-allowed disabled:opacity-50 whitespace-nowrap"
                        >
                          {isForgetting ? (
                            <>
                              <Loader2
                                className="h-3.5 w-3.5 animate-spin"
                                aria-hidden="true"
                              />
                              <span>Erasing saved Wi-Fi...</span>
                            </>
                          ) : (
                            <>
                              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                              <span>Reset device</span>
                            </>
                          )}
                        </button>
                      </div>
                    ) : (
                      <div
                        role="alertdialog"
                        aria-labelledby="forget-confirm-title"
                        className="animate-panel-reveal space-y-3 rounded-xl border border-rose-200 bg-rose-50/75 p-4"
                      >
                        <div className="space-y-1">
                          <p
                            id="forget-confirm-title"
                            className="text-sm font-semibold text-rose-950"
                          >
                            Erase saved Wi-Fi and reset?
                          </p>
                          <p className="text-xs leading-relaxed text-rose-900">
                            All saved Wi-Fi credentials will be erased from this
                            extender and it will restart into setup mode.
                          </p>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleForgetDevice()}
                            disabled={isBusy}
                            className="inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-rose-600 px-3.5 text-xs font-semibold text-white transition-colors hover:bg-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                            <span>Confirm Reset</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmForget(false)}
                            disabled={isBusy}
                            className="inline-flex h-9 items-center justify-center rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] disabled:opacity-50 whitespace-nowrap"
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </form>
          </section>
        </div>

        {/* Quiet one-line browser/HTTPS requirement note */}
        <p className="mt-8 text-center text-xs text-slate-500 lg:mt-10">
          Requires Chrome or Edge over HTTPS (Android, Windows, macOS).
        </p>
      </main>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
