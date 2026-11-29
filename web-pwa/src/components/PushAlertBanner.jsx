import { useState, useEffect } from 'react';
import { Bell, Share } from 'lucide-react';
import {
  subscribeUserToPush,
  checkPushSubscriptionStatus,
  isIOSDevice,
  isStandalonePWA,
} from '../utils/pushNotifications';

export default function PushAlertBanner({ user }) {
  const [isSubscribed, setIsSubscribed] = useState(false);
  const [loading, setLoading] = useState(false);
  const [showIOSGuide, setShowIOSGuide] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    checkPushSubscriptionStatus().then(setIsSubscribed).catch(() => {});
  }, []);

  if (!user || isSubscribed) return null;

  const handleEnable = async () => {
    setErrorMsg('');
    if (isIOSDevice() && !isStandalonePWA()) {
      setShowIOSGuide(true);
      return;
    }

    try {
      setLoading(true);
      await subscribeUserToPush(user);
      setIsSubscribed(true);
    } catch (err) {
      if (err.message === 'IOS_NOT_INSTALLED') {
        setShowIOSGuide(true);
      } else {
        setErrorMsg(err.message || 'Failed to enable notifications');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="mb-4 rounded-2xl border border-white/10 bg-[#1C1C1E] p-3.5 text-sm">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#0A84FF]/15 text-[#0A84FF]">
            <Bell className="h-4 w-4" />
          </div>
          <div>
            <p className="font-medium text-white">Enable Lock-Screen Alerts</p>
            <p className="text-xs text-zinc-400">
              Get instant alerts for new orders, revisions & payouts even when closed.
            </p>
          </div>
        </div>

        <button
          onClick={handleEnable}
          disabled={loading}
          className="shrink-0 rounded-xl bg-[#0A84FF] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#0070E0] disabled:opacity-50"
        >
          {loading ? 'Enabling...' : 'Enable'}
        </button>
      </div>

      {showIOSGuide && (
        <div className="mt-3 rounded-xl border border-[#0A84FF]/30 bg-[#0A84FF]/10 p-3 text-xs text-zinc-200">
          <p className="font-semibold text-white">iPhone Setup Required:</p>
          <p className="mt-1 flex flex-wrap items-center gap-1 text-zinc-300">
            Tap Safari’s <Share className="inline h-3.5 w-3.5 text-[#0A84FF]" />{' '}
            <strong>Share</strong> button → <strong>Add to Home Screen</strong>, then open
            FlowSpace from your Home Screen and tap <strong>Enable</strong>.
          </p>
        </div>
      )}

      {errorMsg && (
        <p className="mt-2 text-xs text-red-400">{errorMsg}</p>
      )}
    </div>
  );
}