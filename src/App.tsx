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
  CheckCircle2,
  Eye,
  EyeOff,
  Info,
  Loader2,
  Power,
  RefreshCw,
  Router,
  Trash2,
  Wifi,
} from 'lucide-react';
import {
  BLE_CONTRACT,
  encodeProvisioningPayload,
  formatBleError,
  getBluetoothUnavailableReason,
  getWebBluetooth,
  validateProvisioningConfig,
  writeForgetCommand,
  writeProvisioningPayload,
  type BleCharacteristicLike,
  type BleDeviceLike,
  type ConnectionState,
  type ProvisioningConfig,
  type ValidationErrors,
} from './lib/ble';
import { ToastStack, type ToastItem, type ToastKind } from './components/ToastStack';

const PRODUCT_IMAGE_URL =
  '/src/assets/images/robotera_extender_product_1797863789321.jpg';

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

const BADGE_STYLES: Record<
  ConnectionState,
  { label: string; classes: string; iconClass: string }
> = {
  disconnected: {
    label: 'Disconnected',
    classes: 'border-slate-200 bg-slate-100 text-slate-700',
    iconClass: 'text-slate-500',
  },
  connecting: {
    label: 'Connecting',
    classes: 'border-amber-200 bg-amber-50 text-amber-800',
    iconClass: 'text-amber-600',
  },
  connected: {
    label: 'Connected',
    classes: 'border-emerald-200 bg-emerald-50 text-emerald-800',
    iconClass: 'text-emerald-600',
  },
};

const FEEDBACK_STYLES: Record<StatusTone, string> = {
  info: 'border-slate-200 bg-slate-50 text-slate-700',
  loading: 'border-amber-200 bg-amber-50 text-amber-900',
  success: 'border-emerald-200 bg-emerald-50 text-emerald-900',
  error: 'border-rose-200 bg-rose-50 text-rose-900',
};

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
  const [confirmForget, setConfirmForget] = useState(false);
  const [canRetrySave, setCanRetrySave] = useState(false);
  const [feedback, setFeedback] = useState<StatusFeedback | null>(null);
  const [imageFailed, setImageFailed] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const nextToastIdRef = useRef(1);
  const toastTimersRef = useRef<Map<number, number>>(new Map());
  const deviceRef = useRef<BleDeviceLike | null>(null);
  const characteristicRef = useRef<BleCharacteristicLike | null>(null);
  const disconnectHandlerRef = useRef<(() => void) | null>(null);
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

  const detachDisconnectListener = useCallback((device: BleDeviceLike | null) => {
    if (device && disconnectHandlerRef.current) {
      device.removeEventListener(
        'gattserverdisconnected',
        disconnectHandlerRef.current
      );
    }
    disconnectHandlerRef.current = null;
  }, []);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      timers.forEach((timerId) => window.clearTimeout(timerId));
      timers.clear();
      detachDisconnectListener(deviceRef.current);
      if (deviceRef.current?.gatt?.connected) {
        deviceRef.current.gatt.disconnect();
      }
    };
  }, [detachDisconnectListener]);

  const attachDeviceAndConnect = useCallback(
    async (device: BleDeviceLike): Promise<BleCharacteristicLike> => {
      const resolvedName = device.name || BLE_CONTRACT.namePrefix;

      detachDisconnectListener(deviceRef.current);
      deviceRef.current = device;

      const onDisconnected = () => {
        const hadSucceeded = writeSucceededRef.current;
        const hadForgotten = forgetSucceededRef.current;
        const wasForgetting = isForgettingRef.current;
        const wasSaving = isSavingRef.current;
        const wasManual = manualDisconnectRef.current;

        writeSucceededRef.current = false;
        forgetSucceededRef.current = false;
        isSavingRef.current = false;
        isForgettingRef.current = false;
        manualDisconnectRef.current = false;
        characteristicRef.current = null;

        setConnectionState('disconnected');
        setIsSaving(false);
        setIsForgetting(false);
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
          setCanRetrySave(false);
          setFeedback({
            tone: 'success',
            message: 'Device forgotten. Restarting into setup mode...',
          });
          if (wasForgetting) {
            pushToast(
              'success',
              'Device forgotten. Restarting into setup mode...',
              6000
            );
          }
          return;
        }

        if (hadSucceeded) {
          // Expected reboot after the BLE write finished cleanly
          setCanRetrySave(false);
          setFeedback({
            tone: 'success',
            message: 'Saved! Device is restarting...',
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

      characteristicRef.current = characteristic;
      setDeviceName(resolvedName);
      setConnectionState('connected');
      return characteristic;
    },
    [detachDisconnectListener, dismissToast, pushToast]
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

        writeSucceededRef.current = true;
        isSavingRef.current = false;
        savingToastIdRef.current = null;
        setIsSaving(false);
        setCanRetrySave(false);
        dismissToast(toastId);

        setFeedback({
          tone: 'success',
          message: 'Saved! Device is restarting...',
        });
        pushToast('success', 'Saved! Device is restarting...', 6000);
        return true;
      } catch (error) {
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
      detachDisconnectListener(deviceRef.current);
      characteristicRef.current = null;
      setConnectionState('disconnected');
      setFeedback({ tone: 'info', message: 'Disconnected.' });
    }
  }, [detachDisconnectListener]);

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
      setDeviceName(null);
      setConnectionState('disconnected');
      setFeedback({
        tone: 'success',
        message: 'Device forgotten. Restarting into setup mode...',
      });
      pushToast(
        'success',
        'Device forgotten. Restarting into setup mode...',
        6000
      );

      if (deviceRef.current?.gatt?.connected) {
        manualDisconnectRef.current = false;
        deviceRef.current.gatt.disconnect();
      } else {
        characteristicRef.current = null;
      }
    } catch (error) {
      // If disconnect handler already transitioned us to graceful reboot success, do not show an error
      if (!isForgettingRef.current) {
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
        setConnectionState('disconnected');
        setFeedback({
          tone: 'success',
          message: 'Device forgotten. Restarting into setup mode...',
        });
        pushToast(
          'success',
          'Device forgotten. Restarting into setup mode...',
          6000
        );
        return;
      }

      setFeedback({ tone: 'error', message: formatted.message });
      pushToast('error', formatted.message, 5500);
    }
  }, [dismissToast, pushToast]);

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

  const badge = BADGE_STYLES[connectionState];
  const isConnected = connectionState === 'connected';
  const isBusy = isSaving || isForgetting;
  // Keep inputs readable and editable during retry state too; lock only when never connected or actively busy
  const fieldsDisabled = (!isConnected && !canRetrySave) || isBusy;
  const saveButtonDisabled = (!isConnected && !canRetrySave) || isBusy;
  const apPassLength = config.ap_pass.length;

  return (
    <div className="flex min-h-screen flex-col bg-[#F6F8FB] text-[#0F172A]">
      {/* Header */}
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex h-16 max-w-3xl items-center justify-between gap-4 px-4 sm:px-6">
          <div className="flex min-w-0 items-center gap-2.5">
            <div
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[#2563EB] text-white"
              aria-hidden="true"
            >
              <Router className="h-4 w-4" />
            </div>
            <h1 className="truncate text-base font-semibold tracking-tight text-slate-900 sm:text-lg">
              Robotera Wi-Fi Extender Setup
            </h1>
          </div>

          <div
            role="status"
            aria-live="polite"
            className={`inline-flex shrink-0 items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium whitespace-nowrap ${badge.classes}`}
          >
            {connectionState === 'disconnected' && (
              <BluetoothOff className={`h-3.5 w-3.5 ${badge.iconClass}`} aria-hidden="true" />
            )}
            {connectionState === 'connecting' && (
              <Loader2 className={`h-3.5 w-3.5 animate-spin ${badge.iconClass}`} aria-hidden="true" />
            )}
            {connectionState === 'connected' && (
              <BluetoothConnected className={`h-3.5 w-3.5 ${badge.iconClass}`} aria-hidden="true" />
            )}
            <span>{badge.label}</span>
          </div>
        </div>
      </header>

      {/* Main Centered Setup Card */}
      <main className="mx-auto flex w-full max-w-xl flex-1 flex-col justify-center px-4 py-8 sm:px-6 sm:py-12">
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm shadow-slate-900/[0.04]">
          {/* Product image banner */}
          <div className="aspect-[16/7] w-full overflow-hidden bg-[#EEF2F6]">
            {!imageFailed ? (
              <img
                src={PRODUCT_IMAGE_URL}
                alt="Robotera Wi-Fi Extender"
                referrerPolicy="no-referrer"
                onError={() => setImageFailed(true)}
                className="h-full w-full object-cover"
              />
            ) : (
              <div className="flex h-full w-full items-center justify-center bg-slate-100 text-slate-400">
                <Wifi className="h-10 w-10" aria-hidden="true" />
              </div>
            )}
          </div>

          <div className="space-y-6 p-6 sm:p-7">
            {/* Pairing section */}
            <div className="space-y-4">
              <div>
                <h2 className="text-lg font-semibold tracking-tight text-slate-900">
                  Connect your extender
                </h2>
                <p className="mt-1 text-sm text-slate-500">
                  Power on your Robotera Wi-Fi Extender nearby, then pair over
                  Bluetooth to configure Wi-Fi.
                </p>
              </div>

              {!isConnected ? (
                <button
                  type="button"
                  onClick={() => void handleConnect()}
                  disabled={connectionState === 'connecting'}
                  className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600"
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
                <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-3">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-emerald-950">
                      {deviceName || BLE_CONTRACT.namePrefix}
                    </p>
                    <p className="text-xs text-emerald-800">Ready for Wi-Fi setup</p>
                  </div>
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 whitespace-nowrap"
                  >
                    <Power className="h-3.5 w-3.5" aria-hidden="true" />
                    <span>Disconnect</span>
                  </button>
                </div>
              )}

              {/* Short inline status feedback + one-click Reconnect & Retry on write/disconnect error */}
              {feedback && (
                <div
                  role={feedback.tone === 'error' ? 'alert' : 'status'}
                  className={`space-y-2.5 rounded-lg border px-3.5 py-2.5 text-sm ${FEEDBACK_STYLES[feedback.tone]}`}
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
                    <span className="leading-snug">{feedback.message}</span>
                  </div>

                  {canRetrySave && feedback.tone === 'error' && (
                    <div className="pl-6.5">
                      <button
                        type="button"
                        onClick={() => void handleReconnectAndRetry()}
                        disabled={connectionState === 'connecting' || isSaving}
                        className="inline-flex h-8 items-center gap-1.5 rounded-md border border-rose-300 bg-white px-3 text-xs font-semibold text-rose-800 transition-colors hover:bg-rose-100/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:opacity-50 whitespace-nowrap"
                      >
                        <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>Reconnect &amp; Retry</span>
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            <hr className="border-slate-100" />

            {/* Provisioning Form */}
            <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-5">
              {/* Main Router */}
              <fieldset disabled={fieldsDisabled} className="space-y-3.5">
                <legend className="text-sm font-semibold text-slate-900">
                  Main Router
                </legend>

                <div className="space-y-1.5">
                  <label
                    htmlFor="sta_ssid"
                    className="block text-sm font-medium text-slate-700"
                  >
                    Wi-Fi Name (SSID)
                  </label>
                  <input
                    id="sta_ssid"
                    type="text"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder="Home Wi-Fi name"
                    value={config.sta_ssid}
                    onChange={(e) => handleFieldChange('sta_ssid', e.target.value)}
                    aria-invalid={Boolean(errors.sta_ssid)}
                    className={`h-11 w-full rounded-lg border px-3.5 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-500 ${
                      errors.sta_ssid
                        ? 'border-rose-400 bg-white text-slate-900 placeholder-slate-400 focus:border-rose-500'
                        : 'border-slate-300 bg-white text-slate-900 placeholder-slate-400 focus:border-blue-600'
                    }`}
                  />
                  {errors.sta_ssid && (
                    <p className="text-xs font-medium text-rose-600">{errors.sta_ssid}</p>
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
                      id="sta_pass"
                      type={showStaPass ? 'text' : 'password'}
                      autoComplete="new-password"
                      placeholder="Leave blank if open"
                      value={config.sta_pass}
                      onChange={(e) => handleFieldChange('sta_pass', e.target.value)}
                      aria-invalid={Boolean(errors.sta_pass)}
                      className={`h-11 w-full rounded-lg border pl-3.5 pr-11 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-500 ${
                        errors.sta_pass
                          ? 'border-rose-400 bg-white text-slate-900 placeholder-slate-400 focus:border-rose-500'
                          : 'border-slate-300 bg-white text-slate-900 placeholder-slate-400 focus:border-blue-600'
                      }`}
                    />
                    <button
                      type="button"
                      disabled={fieldsDisabled}
                      onClick={() => setShowStaPass((prev) => !prev)}
                      aria-label={showStaPass ? 'Hide router password' : 'Show router password'}
                      className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:text-slate-400"
                    >
                      {showStaPass ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {errors.sta_pass && (
                    <p className="text-xs font-medium text-rose-600">{errors.sta_pass}</p>
                  )}
                </div>
              </fieldset>

              <hr className="border-slate-100" />

              {/* Extender Hotspot */}
              <fieldset disabled={fieldsDisabled} className="space-y-3.5">
                <legend className="text-sm font-semibold text-slate-900">
                  Extender Hotspot
                </legend>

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
                    className={`h-11 w-full rounded-lg border px-3.5 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-500 ${
                      errors.ap_ssid
                        ? 'border-rose-400 bg-white text-slate-900 placeholder-slate-400 focus:border-rose-500'
                        : 'border-slate-300 bg-white text-slate-900 placeholder-slate-400 focus:border-blue-600'
                    }`}
                  />
                  {errors.ap_ssid && (
                    <p className="text-xs font-medium text-rose-600">{errors.ap_ssid}</p>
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
                      className={`h-11 w-full rounded-lg border pl-3.5 pr-11 text-sm transition-colors focus:outline-none focus:ring-2 focus:ring-blue-600/20 disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-50 disabled:text-slate-500 ${
                        errors.ap_pass
                          ? 'border-rose-400 bg-white text-slate-900 placeholder-slate-400 focus:border-rose-500'
                          : 'border-slate-300 bg-white text-slate-900 placeholder-slate-400 focus:border-blue-600'
                      }`}
                    />
                    <button
                      type="button"
                      disabled={fieldsDisabled}
                      onClick={() => setShowApPass((prev) => !prev)}
                      aria-label={showApPass ? 'Hide extender password' : 'Show extender password'}
                      className="absolute right-1 top-1/2 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-md text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:cursor-not-allowed disabled:text-slate-400"
                    >
                      {showApPass ? (
                        <EyeOff className="h-4 w-4" aria-hidden="true" />
                      ) : (
                        <Eye className="h-4 w-4" aria-hidden="true" />
                      )}
                    </button>
                  </div>
                  {errors.ap_pass ? (
                    <p className="text-xs font-medium text-rose-600">{errors.ap_pass}</p>
                  ) : (
                    <p className="text-xs text-slate-500">Minimum 8 characters.</p>
                  )}
                </div>
              </fieldset>

              <button
                type="submit"
                disabled={saveButtonDisabled}
                className="inline-flex h-11 w-full items-center justify-center gap-2 rounded-lg bg-[#2563EB] px-5 text-sm font-semibold text-white transition-colors hover:bg-[#1D4ED8] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-600"
              >
                {isSaving ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                    <span>Saving...</span>
                  </>
                ) : (
                  <span>Save &amp; Restart Device</span>
                )}
              </button>

              {/* Secondary/danger Forget Device (Factory Reset) action when connected */}
              {isConnected && (
                <div className="pt-1">
                  {!confirmForget ? (
                    <button
                      type="button"
                      onClick={() => setConfirmForget(true)}
                      disabled={isBusy}
                      className="inline-flex h-10 w-full items-center justify-center gap-2 rounded-lg border border-rose-200 bg-white px-4 text-sm font-medium text-rose-700 transition-colors hover:bg-rose-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-rose-500 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {isForgetting ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                          <span>Erasing saved Wi-Fi...</span>
                        </>
                      ) : (
                        <>
                          <Trash2 className="h-4 w-4" aria-hidden="true" />
                          <span>Forget Device</span>
                        </>
                      )}
                    </button>
                  ) : (
                    <div
                      role="alertdialog"
                      aria-labelledby="forget-confirm-title"
                      className="space-y-3 rounded-xl border border-rose-200 bg-rose-50/80 p-4"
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
                          className="inline-flex h-9 items-center justify-center rounded-lg border border-slate-200 bg-white px-3.5 text-xs font-medium text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 disabled:opacity-50 whitespace-nowrap"
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </form>
          </div>
        </div>

        {/* One-line browser/HTTPS requirement note */}
        <p className="mt-4 text-center text-xs text-slate-500">
          Requires Chrome or Edge over HTTPS (Android, Windows, macOS).
        </p>
      </main>

      <ToastStack toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
}
