# A window for setup.ps1's bot-control check to click and type in; it keeps
# its text in $File.
param([Parameter(Mandatory)][string]$File)
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
$form = New-Object System.Windows.Forms.Form -Property @{ Text = 'Target'; StartPosition = 'Manual'; TopMost = $true
  Location = New-Object System.Drawing.Point 40, 300; Size = New-Object System.Drawing.Size 400, 200 }
$box = New-Object System.Windows.Forms.TextBox -Property @{ Multiline = $true; Top = 60; Width = 380; Height = 90 }
$box.Add_TextChanged({ [IO.File]::WriteAllText($File, $box.Text) })
# This kind of box has no Ctrl+A of its own.
$box.Add_KeyDown({ if ($_.Control -and $_.KeyCode -eq 'A') { $box.SelectAll(); $_.SuppressKeyPress = $true } })
$form.Controls.Add((New-Object System.Windows.Forms.Button))
$form.Controls.Add($box)
[System.Windows.Forms.Application]::Run($form)
