import { IMSettings } from "@/types/im";

export function playMessageSound(): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    const AudioConstructor =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioConstructor) {
      return;
    }
    const audioContext = new AudioConstructor();
    const oscillator = audioContext.createOscillator();
    const gainNode = audioContext.createGain();

    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(880, audioContext.currentTime);
    oscillator.frequency.exponentialRampToValueAtTime(1320, audioContext.currentTime + 0.08);

    gainNode.gain.setValueAtTime(0.08, audioContext.currentTime);
    gainNode.gain.exponentialRampToValueAtTime(0.001, audioContext.currentTime + 0.15);

    oscillator.connect(gainNode);
    gainNode.connect(audioContext.destination);

    oscillator.start();
    oscillator.onended = () => { void audioContext.close(); };
    oscillator.stop(audioContext.currentTime + 0.15);
  } catch {
    return;
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return "denied";
  }
  if (Notification.permission === "granted") {
    return "granted";
  }
  return await Notification.requestPermission();
}

export function sendDesktopNotification(
  title: string,
  options: { body: string; icon?: string; tag?: string }
): void {
  if (typeof window === "undefined" || !("Notification" in window)) {
    return;
  }
  if (Notification.permission === "granted") {
    try {
      new Notification(title, {
        body: options.body,
        icon: options.icon,
        tag: options.tag,
      });
    } catch {
      return;
    }
  }
}

export const DEFAULT_SETTINGS: IMSettings = {
  doNotDisturb: false,
  soundEnabled: true,
  desktopNotification: true,
  notifyOnMentionOnly: false,
};
