$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$null = [Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime]
$null = [Windows.Graphics.Imaging.BitmapDecoder,Windows.Graphics.Imaging,ContentType=WindowsRuntime]
$null = [Windows.Storage.Streams.InMemoryRandomAccessStream,Windows.Storage.Streams,ContentType=WindowsRuntime]
$null = [Windows.Data.Pdf.PdfDocument,Windows.Data.Pdf,ContentType=WindowsRuntime]

$genericTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
  $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
} | Select-Object -First 1
function Wait-JarvisResult($operation, [type]$type) {
  $task = $genericTask.MakeGenericMethod($type).Invoke($null, @($operation))
  $task.GetAwaiter().GetResult()
}

function Read-JarvisImage($stream) {
  $stream.Seek(0)
  $decoder = Wait-JarvisResult ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
  $width = [double]$decoder.PixelWidth
  $height = [double]$decoder.PixelHeight
  if ($width * $height -gt 50000000 -or [Math]::Max($width,$height) -gt 30000) { throw 'large' }
  $limit = [Math]::Min(3600.0, [double][Windows.Media.Ocr.OcrEngine]::MaxImageDimension)
  $longest = [Math]::Max($width,$height)
  $scale = if ($longest -lt 1500) { 2.0 } else { [Math]::Min(1.0, $limit / $longest) }
  $transform = [Windows.Graphics.Imaging.BitmapTransform]::new()
  $transform.ScaledWidth = [Math]::Max(1.0, [Math]::Round($width * $scale))
  $transform.ScaledHeight = [Math]::Max(1.0, [Math]::Round($height * $scale))
  $operation = $decoder.GetSoftwareBitmapAsync(
    [Windows.Graphics.Imaging.BitmapPixelFormat]::Bgra8,
    [Windows.Graphics.Imaging.BitmapAlphaMode]::Ignore, $transform,
    [Windows.Graphics.Imaging.ExifOrientationMode]::RespectExifOrientation,
    [Windows.Graphics.Imaging.ColorManagementMode]::DoNotColorManage)
  $bitmap = Wait-JarvisResult $operation ([Windows.Graphics.Imaging.SoftwareBitmap])
  try {
    $result = Wait-JarvisResult ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    return (($result.Lines | ForEach-Object { $_.Text }) -join "`n")
  } finally { $bitmap.Dispose() }
}

try {
  $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
  if (!$engine) { throw 'language' }
  $memory = [IO.MemoryStream]::new()
  [Console]::OpenStandardInput().CopyTo($memory)
  $memory.Position = 0
  $source = [System.IO.WindowsRuntimeStreamExtensions]::AsRandomAccessStream($memory)
  $output = [Collections.Generic.List[string]]::new()
  if ($env:JARVIS_OCR_PAGES) {
    $actionTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
      $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and
        $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
    } | Select-Object -First 1
    $doc = Wait-JarvisResult ([Windows.Data.Pdf.PdfDocument]::LoadFromStreamAsync($source)) ([Windows.Data.Pdf.PdfDocument])
    $total = 0
    foreach ($number in $env:JARVIS_OCR_PAGES.Split(',')) {
      $page = $doc.GetPage([uint32]([int]$number - 1))
      $stream = [Windows.Storage.Streams.InMemoryRandomAccessStream]::new()
      try {
        $render = [Windows.Data.Pdf.PdfPageRenderOptions]::new()
        $size = $page.Size
        if ($size.Width -ge $size.Height) { $render.DestinationWidth = 2600 }
        else { $render.DestinationHeight = 2600 }
        $action = $page.RenderToStreamAsync($stream, $render)
        $null = $actionTask.Invoke($null, @($action)).GetAwaiter().GetResult()
        $text = Read-JarvisImage $stream
        $total += $text.Length
        if ($total -gt 80000) { throw 'length' }
        $output.Add($text)
      } finally { $page.Dispose(); $stream.Dispose() }
    }
  } else {
    $output.Add((Read-JarvisImage $source))
  }
  $response = @{ text = $output.ToArray() }
} catch {
  $response = @{ error = $_.Exception.Message; line = $_.InvocationInfo.ScriptLineNumber }
}
[Console]::WriteLine(($response | ConvertTo-Json -Compress))
