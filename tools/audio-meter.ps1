param([int]$Seconds = 6)
$ErrorActionPreference = 'Stop'
$source = @'
using System;
using System.Runtime.InteropServices;
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDeviceEnumerator {
  int EnumAudioEndpoints();
  [PreserveSig] int GetDefaultAudioEndpoint(int flow, int role, out IMMDevice device);
  [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IMMDevice {
  [PreserveSig] int Activate(ref Guid iid, int context, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object result);
  int OpenPropertyStore(int access, out IntPtr properties);
  [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
}
[Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IAudioMeterInformation { [PreserveSig] int GetPeakValue(out float peak); }
[ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MMDeviceEnumerator {}
public static class Meter {
  static IMMDeviceEnumerator E = (IMMDeviceEnumerator)new MMDeviceEnumerator();
  public static string DefaultId() {
    IMMDevice device; Marshal.ThrowExceptionForHR(E.GetDefaultAudioEndpoint(0, 1, out device));
    string id; Marshal.ThrowExceptionForHR(device.GetId(out id)); Marshal.ReleaseComObject(device); return id;
  }
  public static float Peak(string id) {
    IMMDevice device; Marshal.ThrowExceptionForHR(E.GetDevice(id, out device));
    Guid iid = typeof(IAudioMeterInformation).GUID;
    object instance; Marshal.ThrowExceptionForHR(device.Activate(ref iid, 23, IntPtr.Zero, out instance));
    float peak; Marshal.ThrowExceptionForHR(((IAudioMeterInformation)instance).GetPeakValue(out peak));
    Marshal.ReleaseComObject(instance); Marshal.ReleaseComObject(device);
    return peak;
  }
}
'@
Add-Type $source
$ids = @{}
Get-ChildItem 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\MMDevices\Audio\Render' | ForEach-Object {
  $state = (Get-ItemProperty $_.PSPath).DeviceState
  $p = Get-ItemProperty (Join-Path $_.PSPath 'Properties')
  $device = $p.'{b3f8fa53-0004-438e-9003-51a46e139bfc},6'
  if ($state -eq 1 -and $device -match 'Clavinova|TOPPING') { $ids[$device] = '{0.0.0.00000000}.' + $_.PSChildName }
}
$max = @{}
foreach ($name in $ids.Keys) { $max[$name] = 0.0 }
[Console]::WriteLine('ready')
$end = (Get-Date).AddSeconds($Seconds)
while ((Get-Date) -lt $end) {
  foreach ($name in $ids.Keys) {
    $peak = [Meter]::Peak($ids[$name])
    if ($peak -gt $max[$name]) { $max[$name] = $peak }
  }
  Start-Sleep -Milliseconds 10
}
@{ defaultEndpoint = [Meter]::DefaultId(); peak = $max; samplingIntervalMs = 10 } | ConvertTo-Json -Compress
