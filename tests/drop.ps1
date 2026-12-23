# Windows PowerShell 5.1 -STA. Exercise the WPF handlers without the clipboard.
param(
    [Parameter(Mandatory = $true)][string]$Exe,
    [Parameter(Mandatory = $true)][string]$Original,
    [switch]$ReferenceSet
)
$ErrorActionPreference = 'Stop'
if ([Threading.Thread]::CurrentThread.ApartmentState -ne 'STA') { throw 'Run in STA mode.' }
Add-Type -AssemblyName PresentationCore, PresentationFramework, WindowsBase
$folder = (Get-Item -LiteralPath $Original).FullName
$paths = [IO.Directory]::GetFiles($folder, '*.png')
if ($paths.Count -lt 3) { throw 'At least three valid PNGs are needed.' }
$assembly = [Reflection.Assembly]::LoadFrom((Get-Item -LiteralPath $Exe).FullName)
$type = $assembly.GetType('NaiClear.Desktop', $true)
$ctor = [Windows.DragEventArgs].GetConstructors([Reflection.BindingFlags]'NonPublic,Instance')[0]
$dispatcher = [Windows.Threading.Dispatcher]::CurrentDispatcher
$previous = [Threading.SynchronizationContext]::Current
$context = [Windows.Threading.DispatcherSynchronizationContext]::new($dispatcher)

function Test-NaiStatusBinding([Windows.DependencyObject]$node, [string]$status) {
    if ($node -is [Windows.Controls.TextBlock]) {
        $binding = $node.GetBindingExpression([Windows.Controls.TextBlock]::TextProperty)
        if ($binding -and $binding.ParentBinding.Path.Path -ceq 'MetadataStatus') {
            return ($node.IsVisible -and $node.Text -ceq $status)
        }
    }
    for ($n = 0; $n -lt [Windows.Media.VisualTreeHelper]::GetChildrenCount($node); $n++) {
        $child = [Windows.Media.VisualTreeHelper]::GetChild($node, $n)
        if (Test-NaiStatusBinding $child $status) { return $true }
    }
    return $false
}

function Assert-NaiStatus([string]$label) {
    $states = @('有隐藏信息', '有附加信息', '仅图片属性', '未检出', '无法判断')
    $counts = [int[]]::new($states.Count)
    foreach ($row in $list.Items) {
        $index = [array]::IndexOf($states, $row.MetadataStatus)
        if ($index -lt 0) { throw "$label unexpected metadata status" }
        $counts[$index]++
    }
    if ($label -in 'Folder', 'Mixed') {
        Write-Output "$label hidden,additional,properties,none,unknown=$($counts -join ',')"
        if (($counts -join ',') -ne '26,2,2,3,0') { throw "$label incorrect reference totals" }
    }
    if ($label -eq 'Folder') {
        $mode = $window.FindName('Exact')
        if ($mode.IsChecked) { throw 'Exact mode must be opt-in.' }
        foreach ($strict in $true, $false) {
            $mode.IsChecked = $strict
            $mode.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.CheckBox]::ClickEvent))
            $expectedCount = if ($strict) { 7 } else { 33 }
            if (@($list.Items | Where-Object Marked).Count -ne $expectedCount -or
                $window.FindName('WithHidden').IsEnabled -eq $strict) { throw 'Mode switch failed.' }
        }
    }
    # WPF virtualizes off-screen rows. Check the actual text binding on the first row.
    $list.ScrollIntoView($list.Items[0])
    $list.UpdateLayout()
    $dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
    $first = $list.ItemContainerGenerator.ContainerFromIndex(0)
    if (-not $first -or -not (Test-NaiStatusBinding $first $list.Items[0].MetadataStatus)) {
        throw "$label missing or incorrect rendered status"
    }
}

function Invoke-NaiDrop([string]$label, [string[]]$inputPaths, [string[]]$expected) {
    $data = [Windows.DataObject]::new()
    $data.SetData([Windows.DataFormats]::FileDrop, $inputPaths)
    $target = if ($list.Items.Count) { $list } else { $window.FindName('DropSurface') }
    $oldSource = $list.ItemsSource
    foreach ($route in @([Windows.DragDrop]::PreviewDragOverEvent, [Windows.DragDrop]::PreviewDropEvent)) {
        $eventArgs = $ctor.Invoke(@($data, [Windows.DragDropKeyStates]::LeftMouseButton,
            [Windows.DragDropEffects]::Copy, $target, [Windows.Point]::new(8, 8)))
        $eventArgs.RoutedEvent = $route
        $target.RaiseEvent($eventArgs)
        if (-not $eventArgs.Handled) { throw "$label event unhandled" }
        if ($route -eq [Windows.DragDrop]::PreviewDragOverEvent -and
            $eventArgs.Effects -ne [Windows.DragDropEffects]::Copy) { throw "$label drag rejected" }
    }
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
        if ($timer.Elapsed.TotalSeconds -gt 90) { throw "$label timed out" }
        Start-Sleep -Milliseconds 15
    } while ($window.FindName('Busy').Visibility -eq [Windows.Visibility]::Visible)
    if ([object]::ReferenceEquals($oldSource, $list.ItemsSource)) { throw "$label list not replaced" }
    if ($list.Items.Count -ne $expected.Count) { throw "$label incorrect row count" }
    $remaining = [Collections.Generic.HashSet[string]]::new($expected, [StringComparer]::OrdinalIgnoreCase)
    foreach ($row in $list.Items) {
        if (-not $remaining.Remove($row.Hint)) { throw "$label duplicate or unexpected row" }
        if (-not $row.Marked) { throw "$label row unchecked" }
    }
    if ($window.FindName('All').IsChecked -ne $true) { throw "$label select-all unchecked" }
    if ($ReferenceSet) { Assert-NaiStatus $label }
    Write-Output "$label rows=$($list.Items.Count) allChecked=True"
}

$window = $null
try {
    [Threading.SynchronizationContext]::SetSynchronizationContext($context)
    $desktop = $type.GetConstructor([type[]]@([string[]])).Invoke((,[string[]]@()))
    $window = $desktop.Window
    $window.WindowStartupLocation = 'Manual'
    $window.Left = $window.Top = -32000
    $window.ShowInTaskbar = $window.ShowActivated = $false
    $window.Opacity = 0
    $window.Show()
    $dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::ApplicationIdle)
    $list = $window.FindName('Files')
    if ($ReferenceSet) {
        foreach ($id in 'Raw', 'Prompts', 'Details', 'CardView', 'Cards', 'Copy', 'Export', 'ExportAll') {
            if ($window.FindName($id)) { throw "Unexpected metadata viewer control $id" }
        }
    }
    $pair = $paths[0..1]
    Invoke-NaiDrop 'Files' $pair $pair
    Invoke-NaiDrop 'Folder' @($folder) $paths
    Invoke-NaiDrop 'Mixed' @($folder, $paths[0], $paths[1], $paths[0]) $paths
    Invoke-NaiDrop 'Replace' $pair $pair
} finally {
    if ($window) { $window.Close() }
    [Threading.SynchronizationContext]::SetSynchronizationContext($previous)
}
