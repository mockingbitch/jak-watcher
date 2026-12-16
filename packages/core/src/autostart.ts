// Pure helpers for "launch at login" and the Windows "run as administrator" option.
// The app (Electron) does the I/O; everything here is string building so it can be unit tested on any OS.

/** Marker line written into our XDG autostart entry, so we only ever touch a file we created. */
export const AUTOSTART_MARKER = 'X-JakWatcher-Autostart=true';

/** Scheduled task used on Windows when "run as admin" + "launch at login" are both on (the Run key cannot elevate). */
export const WINDOWS_TASK_NAME = 'JakWatcher';

/** Arg the elevated child gets, so it never tries to elevate itself again (no UAC loop if elevation is refused). */
export const ELEVATED_FLAG = '--jw-elevated';

/**
 * Quote one argument for the Exec key of a .desktop file (Desktop Entry spec, "The Exec key"):
 * reserved characters force double quotes, inside which " ` $ \ are backslash-escaped; then the value itself
 * escapes backslashes once more (string-level escaping), and a literal % becomes %%.
 */
export function desktopExecArg(arg: string): string {
  let a = arg;
  if (a === '' || /[\s"'\\><~|&;$*?#()`]/.test(a)) a = '"' + a.replace(/(["`$\\])/g, '\\$1') + '"';
  return a.replace(/\\/g, '\\\\').replace(/%/g, '%%');
}

/** Content of ~/.config/autostart/jakwatcher.desktop. */
export function linuxAutostartEntry(exec: string, args: string[] = [], name = 'JakWatcher'): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${name}`,
    'Comment=Monitor Claude Code sessions',
    `Exec=${[exec, ...args].map(desktopExecArg).join(' ')}`,
    'Icon=jakwatcher',
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    // Give the tray host (e.g. GNOME's AppIndicator extension) a moment to come up before we register an icon.
    'X-GNOME-Autostart-Delay=3',
    AUTOSTART_MARKER,
    '',
  ].join('\n');
}

/** PowerShell single-quoted string literal. */
export function psQuote(s: string): string {
  return "'" + s.replace(/'/g, "''") + "'";
}

/**
 * Quote one argument for a Windows command line (CommandLineToArgvW rules), as Start-Process -ArgumentList and
 * the Task Scheduler pass the string through verbatim.
 */
export function winArg(arg: string): string {
  if (arg !== '' && !/[\s"]/.test(arg)) return arg;
  // Backslashes are literal unless they precede a quote: double those, and the ones before the closing quote.
  return '"' + arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}

/** -EncodedCommand payload: base64 of the UTF-16LE script. Avoids every layer of quoting between us and PowerShell. */
export function encodePowerShell(script: string): string {
  return Buffer.from(script, 'utf16le').toString('base64');
}

/**
 * Register (or replace) a logon task that starts the app with highest privileges, for the current user only.
 * Uses the ScheduledTasks cmdlets instead of schtasks.exe because schtasks' defaults would stop the app after
 * 72 hours and refuse to start it on battery.
 */
export function windowsTaskRegisterScript(exe: string, args: string[] = [], taskName = WINDOWS_TASK_NAME): string {
  const argLine = args.map(winArg).join(' ');
  return [
    "$ErrorActionPreference = 'Stop'",
    '$u = [Security.Principal.WindowsIdentity]::GetCurrent().Name',
    `$a = New-ScheduledTaskAction -Execute ${psQuote(exe)}${argLine ? ` -Argument ${psQuote(argLine)}` : ''}`,
    '$t = New-ScheduledTaskTrigger -AtLogOn -User $u',
    '$p = New-ScheduledTaskPrincipal -UserId $u -LogonType Interactive -RunLevel Highest',
    '$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew',
    `Register-ScheduledTask -TaskName ${psQuote(taskName)} -Action $a -Trigger $t -Principal $p -Settings $s -Force | Out-Null`,
  ].join('\n');
}

export function windowsTaskUnregisterScript(taskName = WINDOWS_TASK_NAME): string {
  return `Unregister-ScheduledTask -TaskName ${psQuote(taskName)} -Confirm:$false -ErrorAction SilentlyContinue`;
}

/**
 * Start a program elevated (UAC prompt). Exits 0 when it was started, 1 when the user refused the prompt or it
 * failed. With wait, waits for the program and exits with its exit code instead.
 */
export function windowsElevateScript(exe: string, args: string[] = [], wait = false): string {
  const list = args.length ? ` -ArgumentList ${psQuote(args.map(winArg).join(' '))}` : '';
  const start = `Start-Process -FilePath ${psQuote(exe)}${list} -Verb RunAs${wait ? ' -Wait -PassThru' : ''} -ErrorAction Stop`;
  return wait
    ? `try { $p = ${start}; exit $p.ExitCode } catch { exit 1 }`
    : `try { ${start} | Out-Null; exit 0 } catch { exit 1 }`;
}
