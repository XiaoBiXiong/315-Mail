const preferenceKey = "lanqin:desktop-notifications"
let memoryEnabled = true

export function preferenceEnabled() {
  try {
    const stored = localStorage.getItem(preferenceKey)
    if (stored !== null) memoryEnabled = stored !== "off"
  } catch {
    // Keep the current preference when browser storage is unavailable.
  }
  return memoryEnabled
}

export function desktopNotificationsEnabled() {
  return "Notification" in window && Notification.permission === "granted" && preferenceEnabled()
}

export function setNotificationPreference(enabled: boolean) {
  memoryEnabled = enabled
  try {
    localStorage.setItem(preferenceKey, enabled ? "on" : "off")
  } catch {
    // Retain the in-memory preference when browser storage is unavailable.
  }
}
