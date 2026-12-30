# Jarvis native UI Automation bridge. Input is JSON data, never script text.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$task = $env:JARVIS_DESKTOP_INPUT | ConvertFrom-Json
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,WindowsBase
Add-Type -AssemblyName UIAutomationClientsideProviders
# Some .NET Framework hosts fail during the first implicit provider load.
# Register the built-in Windows Forms/Win32 table if that happened.
$providers = [UIAutomationClientsideProviders.UIAutomationClientSideProviders]::ClientSideProviderDescriptionTable
try { [System.Windows.Automation.ClientSettings]::RegisterClientSideProviders($providers) }
catch {
  if ($_.Exception.InnerException -isnot [NullReferenceException]) { throw }
  [System.Windows.Automation.ClientSettings]::RegisterClientSideProviders($providers)
}
$element = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$pattern = @{
  invoke = [System.Windows.Automation.InvokePattern]::Pattern
  select = [System.Windows.Automation.SelectionItemPattern]::Pattern
  toggle = [System.Windows.Automation.TogglePattern]::Pattern
  set = [System.Windows.Automation.ValuePattern]::Pattern
  expand = [System.Windows.Automation.ExpandCollapsePattern]::Pattern
  scroll = [System.Windows.Automation.ScrollPattern]::Pattern
}

function Get-JarvisWindow($window) {
  $info = $window.Current
  $handle = $info.NativeWindowHandle
  if (!$handle -or !$info.Name -or $info.Name.Length -gt 500 -or $info.ProcessId -eq $task.owner) { return }
  $proc = Get-Process -Id $info.ProcessId -ErrorAction Stop
  if ($proc.ProcessName -match '^(?:LockApp|LogonUI|consent|CredentialUIBroker|winlogon|Codex)$') { return }
  if ($info.Name -eq 'Jarvis' -and $proc.ProcessName -match '^(?:electron|Jarvis)$') { return }
  [ordered]@{pid=$proc.Id;process=$proc.ProcessName;title=$info.Name;handle=$handle;start=$proc.StartTime.ToFileTimeUtc().ToString()}
}

function Confirm-JarvisTarget {
  $selected = $task.window
  $window = $element::FromHandle([IntPtr]([int]$selected.handle))
  $actual = Get-JarvisWindow $window
  if (!$actual -or $actual.pid -ne $selected.pid -or $actual.start -cne $selected.start -or
    $actual.handle -ne $selected.handle -or $actual.title -cne $selected.title -or $actual.process -cne $selected.process) {
    throw 'Window changed'
  }
  $window
}

function Get-JarvisIdentity($item) {
  $c = $item.Current
  if ($c.IsPassword -or $c.IsOffscreen) { return }
  $role = $c.ControlType.ProgrammaticName.Replace('ControlType.','')
  $name = [string]$c.Name
  if ($role -eq 'Edit' -and ($name + ' ' + $c.AutomationId) -match 'password|passcode|secret|one.time.code|credit.card|security.code') { return }
  $runtime = $item.GetRuntimeId() -join ','
  if (!$runtime) { return }
  $actions = [System.Collections.Generic.List[string]]::new()
  $state = ''
  $revision = ''
  if ($c.IsEnabled) {
    foreach ($op in @('invoke','select','toggle','set','expand','scroll')) {
      if ($op -eq 'set' -and $role -ne 'Edit') { continue }
      $cap = $null
      if (!$item.TryGetCurrentPattern($pattern[$op],[ref]$cap)) { continue }
      switch ($op) {
        'set' {
          if (!$cap.Current.IsReadOnly) {
            $value = [string]$cap.Current.Value
            if ($value.Length -le 5000) {
              $hash = [System.Security.Cryptography.SHA256]::Create()
              try { $revision = [Convert]::ToBase64String($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($value))) }
              finally { $hash.Dispose() }
              $actions.Add('set')
            }
          }
        }
        'toggle' {
          $state = $cap.Current.ToggleState.ToString()
          $actions.Add('toggle')
        }
        'select' {
          if ($cap.Current.IsSelected) { $state='Selected' } else { $actions.Add('select') }
        }
        'expand' {
          $level = $cap.Current.ExpandCollapseState.ToString()
          if ($level -eq 'Expanded') { $actions.Add('collapse') }
          if ($level -eq 'Collapsed') { $actions.Add('expand') }
        }
        'scroll' {
          if ($cap.Current.VerticallyScrollable) {
            $actions.Add('up')
            $actions.Add('down')
          }
        }
        default { $actions.Add($op) }
      }
    }
  }
  if (!$name -and !$actions.Count) { return }
  if ($name.Length -gt 230) { $name=$name.Substring(0,230)+'...'; $actions.Clear() }
  $identity = [ordered]@{role=$role;name=$name;automationId=$c.AutomationId;class=$c.ClassName;pid=$c.ProcessId;runtime=$runtime;state=$state;revision=$revision;enabled=$c.IsEnabled;actions=$actions.ToArray()}
  if (!$actions.Count -and $role -in @('Window','Pane','Group','Document','Custom')) { return }
  $rect=$c.BoundingRectangle
  if (!$rect.IsEmpty) { $identity.bounds=@([int]$rect.X,[int]$rect.Y,[int]$rect.Width,[int]$rect.Height) }
  $identity
}

function Invoke-JarvisControl($item) {
  $description = Get-JarvisIdentity $item
  if (!$description -or $description.runtime -cne $task.control.runtime) { throw 'Control changed' }
  foreach ($key in @('pid','automationId','class','role','name','state','revision')) {
    if ($description[$key] -cne $task.control.$key) { throw 'Control changed' }
  }
  $op = $task.operation
  if ($description.actions -cnotcontains $op) { throw 'Operation unavailable' }
  $null = Confirm-JarvisTarget
  if ($item.Current.IsPassword -or $item.Current.IsOffscreen -or !$item.Current.IsEnabled) { throw 'Control unavailable' }
  switch ($op) {
    'invoke' { $item.GetCurrentPattern($pattern.invoke).Invoke() }
    'toggle' { $item.GetCurrentPattern($pattern.toggle).Toggle() }
    'select' { $item.GetCurrentPattern($pattern.select).Select() }
    'set' {
      $field = $item.GetCurrentPattern($pattern.set)
      $field.SetValue([string]$task.text)
      if ($field.Current.Value -cne $task.text) { throw 'Value could not be verified' }
    }
    'expand' { $item.GetCurrentPattern($pattern.expand).Expand() }
    'collapse' { $item.GetCurrentPattern($pattern.expand).Collapse() }
    'up' { $item.GetCurrentPattern($pattern.scroll).Scroll('NoAmount','LargeDecrement') }
    'down' { $item.GetCurrentPattern($pattern.scroll).Scroll('NoAmount','LargeIncrement') }
    default { throw 'Operation unavailable' }
  }
}

function Read-JarvisWindowImage($root,$mask) {
  Add-Type -AssemblyName System.Drawing
  Add-Type -Namespace Jarvis -Name Capture -MemberDefinition '[System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool PrintWindow(System.IntPtr hwnd, System.IntPtr dc, uint flags);'
  $r=$root.Current.BoundingRectangle
  if ($r.IsEmpty -or $r.Width*$r.Height -gt 17000000 -or $root.Current.IsOffscreen) { throw 'Window unavailable' }
  $image=[Drawing.Bitmap]::new([int]$r.Width,[int]$r.Height)
  $graphics=[Drawing.Graphics]::FromImage($image)
  $buffer=[IO.MemoryStream]::new()
  try {
    $dc=$graphics.GetHdc()
    try {
      if (![Jarvis.Capture]::PrintWindow([IntPtr]([int]$task.window.handle),$dc,2)) { throw 'Cannot capture window' }
    } finally { $graphics.ReleaseHdc($dc) }
    foreach($b in $mask) {
      $graphics.FillRectangle([Drawing.Brushes]::Black,[int]($b.X-$r.X-8),[int]($b.Y-$r.Y-8),[int]($b.Width+16),[int]($b.Height+16))
    }
    $image.Save($buffer,[Drawing.Imaging.ImageFormat]::Png)
    if ($buffer.Length -gt 5000000) {throw 'Window too large'}
    [Convert]::ToBase64String($buffer.ToArray())
  } finally { $graphics.Dispose(); $image.Dispose(); $buffer.Dispose() }
}

function Get-JarvisControls {
  $root = Confirm-JarvisTarget
  $mask=[System.Collections.ArrayList]::new()
  $queue = [System.Collections.Queue]::new()
  $queue.Enqueue($root)
  $items = [System.Collections.Generic.List[object]]::new()
  $visited = 0
  $partial = $false
  while ($queue.Count -gt 0 -and $visited -lt 500 -and $items.Count -lt 140) {
    $node = $queue.Dequeue()
    try { $child = $walker.GetFirstChild($node) } catch { $partial=$true; continue }
    while ($child -and $visited -lt 500 -and $items.Count -lt 140) {
      $visited++
      $matched = $false
      try {
        if ($task.visual -and ($child.Current.IsPassword -or $child.Current.ControlType.ProgrammaticName -eq 'ControlType.Edit')) {
          $bounds=$child.Current.BoundingRectangle
          if (!$bounds.IsEmpty) { $null=$mask.Add($bounds) }
        }
        if (!$child.Current.IsPassword) {
          $queue.Enqueue($child)
          if ($task.kind -eq 'control') {
            $matched = ($child.GetRuntimeId() -join ',') -ceq $task.control.runtime
          } else {
            $record = Get-JarvisIdentity $child
            if ($record) { $items.Add($record) }
          }
        }
      } catch { $partial=$true }
      if ($matched) {
        Invoke-JarvisControl $child
        return @{ok=$true}
      }
      try { $child = $walker.GetNextSibling($child) } catch { $partial=$true; break }
    }
  }
  if ($task.kind -eq 'control') { throw 'Control not found' }
  $root=Confirm-JarvisTarget
  $result=@{ok=$true;controls=$items.ToArray();partial=($partial -or $queue.Count -gt 0 -or $visited -ge 500 -or $items.Count -ge 140)}
  if ($task.visual -and !$result.partial) {
    try { $result.image=Read-JarvisWindowImage $root $mask } catch { $result.image=$null }
    $null=Confirm-JarvisTarget
  }
  return $result
}

function Invoke-JarvisDesktop {
  if ($task.kind -in @('find_app','start_app')) {
    $shell = New-Object -ComObject Shell.Application
    $folder = $shell.Namespace('shell:AppsFolder')
    if (!$folder) { throw 'Applications folder unavailable' }
    $matchesFound = [System.Collections.Generic.List[object]]::new()
    foreach ($entry in $folder.Items()) {
      $caption = [string]$entry.Name
      if (!$caption -or $caption.Length -gt 200) { continue }
      if ($task.kind -eq 'find_app' -and $caption.IndexOf([string]$task.query,[StringComparison]::OrdinalIgnoreCase) -lt 0) { continue }
      if ($task.kind -eq 'start_app' -and $caption -cne $task.choice.name) { continue }
      $identity = [string]$entry.Path
      if (!$identity -or $identity.Length -gt 1000) { continue }
      if ($task.kind -eq 'find_app') {
        $matchesFound.Add(@{name=$caption;identity=$identity})
        if ($matchesFound.Count -ge 30) { break }
      } elseif ($identity -ceq $task.choice.identity) {
        $matchesFound.Add($entry)
      }
    }
    if ($task.kind -eq 'find_app') { return @{ok=$true;apps=$matchesFound.ToArray()} }
    if ($matchesFound.Count -ne 1) { throw 'App selection changed' }
    # Launch only a freshly enumerated shell item. No command line, custom
    # arguments, URLs or arbitrary executable paths come from chat.
    $matchesFound[0].InvokeVerb('open')
    return @{ok=$true}
  }
  if ($task.kind -eq 'open') {
    $apps = @{notepad='notepad.exe';calculator='calc.exe';paint='mspaint.exe'}
    if (!$apps.ContainsKey($task.app)) { throw 'Unknown application' }
    $exe = Join-Path ([Environment]::SystemDirectory) $apps[$task.app]
    Start-Process -FilePath $exe -WindowStyle Normal
    return @{ok=$true}
  }
  if ($task.kind -eq 'windows') {
    $windows = [System.Collections.Generic.List[object]]::new()
    if ($task.onlyPid) {
      $proc = Get-Process -Id $task.onlyPid -ErrorAction Stop
      $candidates = @($element::FromHandle($proc.MainWindowHandle))
    } else {
      $candidates = $element::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children,[System.Windows.Automation.Condition]::TrueCondition)
    }
    foreach ($w in $candidates) {
      try {
        $target = Get-JarvisWindow $w
        if ($target) { $windows.Add($target) }
      } catch { continue }
      if ($windows.Count -ge 60) { break }
    }
    return @{ok=$true;windows=$windows.ToArray()}
  }
  if ($task.kind -in @('inspect','control')) { return Get-JarvisControls }
  throw 'Unknown operation'
}

try { Invoke-JarvisDesktop | ConvertTo-Json -Depth 7 -Compress }
catch { @{ok=$false} | ConvertTo-Json -Compress }
