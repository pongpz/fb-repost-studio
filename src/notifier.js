const { spawn } = require('child_process');
const db = require('./db');

function sanitizeText(str, maxLen = 220) {
  return String(str || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLen);
}

function notifyWindows({
  title = 'FB Repost Studio',
  message = '',
  level = 'info',
} = {}) {
  if (process.env.DISABLE_WIN_NOTIFY === '1') return false;
  if (process.platform !== 'win32' && process.platform !== 'darwin') return false;
  try {
    const settings = db.getAllSettings();
    if (settings.windows_notify_enabled === '0') return false;
  } catch {
    // ignore if db not initialized
  }

  if (process.platform === 'darwin') {
    const macTitle = sanitizeText(title, 80).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const macMsg = sanitizeText(message, 220).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    if (!macMsg) return false;
    try {
      const child = spawn(
        'osascript',
        ['-e', `display notification "${macMsg}" with title "${macTitle}"`],
        { detached: true, stdio: 'ignore' }
      );
      child.unref();
      return true;
    } catch {
      return false;
    }
  }

  const safeTitle = sanitizeText(title, 80).replace(/'/g, "''");
  const safeMsg = sanitizeText(message, 220).replace(/'/g, "''");
  if (!safeMsg) return false;

  const icon =
    level === 'error'
      ? 'Error'
      : level === 'warn' || level === 'warning'
      ? 'Warning'
      : 'Info';

  const psScript = [
    'Add-Type -AssemblyName System.Windows.Forms',
    'Add-Type -AssemblyName System.Drawing',
    '$n = New-Object System.Windows.Forms.NotifyIcon',
    '$n.Icon = [System.Drawing.SystemIcons]::Information',
    `$n.BalloonTipIcon = [System.Windows.Forms.ToolTipIcon]::${icon}`,
    `$n.BalloonTipTitle = '${safeTitle}'`,
    `$n.BalloonTipText = '${safeMsg}'`,
    '$n.Visible = $true',
    '$n.ShowBalloonTip(4500)',
    'Start-Sleep -Seconds 5',
    '$n.Dispose()',
  ].join('; ');

  try {
    const encoded = Buffer.from(psScript, 'utf16le').toString('base64');
    const child = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { detached: true, stdio: 'ignore', windowsHide: true }
    );
    child.unref();
    return true;
  } catch {
    return false;
  }
}

module.exports = {
  notifyWindows,
};
