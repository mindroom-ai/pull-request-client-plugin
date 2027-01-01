// Window storage events reach other tabs; this event reaches the panel that made the write.
const changes = new EventTarget();

export const notifyStorage = () => changes.dispatchEvent(new Event('change'));

export function subscribeStorage(listener: () => void) {
  changes.addEventListener('change', listener);
  window.addEventListener('storage', listener);
  return () => {
    changes.removeEventListener('change', listener);
    window.removeEventListener('storage', listener);
  };
}
