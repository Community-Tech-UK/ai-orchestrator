# Deploy only a trusted Microsoft image. Never mount a disk again after a guest has booted.
function Initialize-GuestDisk {
    if ((Get-VHD -Path $disk).Attached -or (Get-DiskImage -ImagePath $media).Attached) { throw 'mount' }
    Assert-Current
    Write-Marker deploying
    $iso = Mount-DiskImage -ImagePath $media -Access ReadOnly -PassThru
    try {
        $letter = ($iso | Get-Volume).DriveLetter
        if (!$letter) { throw 'volume' }
        $image = "${letter}:\sources\install.wim"
        $edition = Get-WindowsImage -ImagePath $image -Index 1
        if ($edition.EditionId -ne 'ServerStandardEval' -or $edition.InstallationType -ne 'Server Core' -or
            $edition.ImageName -notmatch 'Windows Server 2025' -or $edition.DefaultLanguage -ne 'en-US') { throw 'edition' }
        Assert-Current
        $mount = Mount-VHD -Path $disk -NoDriveLetter -PassThru
        try {
            $target = Get-Disk -Number $mount.DiskNumber
            if ($target.IsBoot -or $target.IsSystem -or $target.Size -ne $size -or $target.PartitionStyle -ne 'RAW') {
                throw 'not a new disk'
            }
            $target | Initialize-Disk -PartitionStyle GPT -Confirm:$false
            $efi = New-Partition -DiskNumber $target.Number -Size 300MB -AssignDriveLetter -GptType '{c12a7328-f81f-11d2-ba4b-00a0c93ec93b}'
            $efi | Format-Volume -FileSystem FAT32 -Confirm:$false
            $os = New-Partition -DiskNumber $target.Number -UseMaximumSize
            $os | Format-Volume -FileSystem NTFS -Confirm:$false
            $mountPoint = "$work\Windows\"
            New-Item -ItemType Directory -Path $mountPoint
            $os | Add-PartitionAccessPath -AccessPath $mountPoint
            try {
                Assert-Current
                Expand-WindowsImage -ImagePath $image -Index 1 -ApplyPath $mountPoint -CheckIntegrity -Verify
                Assert-Current
                if (!$efi.DriveLetter) { throw 'EFI' }
                & "$env:SystemRoot\System32\bcdboot.exe" "$($mountPoint)Windows" /s "$($efi.DriveLetter):" /f UEFI
                if ($LASTEXITCODE -ne 0) { throw 'boot files' }
                Write-GuestAnswer "$($mountPoint)Windows\Panther"
            } finally {
                $os | Remove-PartitionAccessPath -AccessPath $mountPoint
            }
        } finally { Dismount-VHD -Path $disk }
    } finally { Dismount-DiskImage -ImagePath $media }
    Assert-Current
    Set-VMFirmware -VM $vm -FirstBootDevice (Get-VMHardDiskDrive -VM $vm)
    Get-VMDvdDrive -VM $vm | Remove-VMDvdDrive
    Write-Marker prepared
}

function Write-GuestAnswer([string]$Panther) {
    if (!(Test-Path -LiteralPath $Panther)) { New-Item -ItemType Directory -Path $Panther }
    $answer = "$Panther\Unattend.xml"
    # Restrict the empty file before populating it. Even a local volume reader must not see the answer.
    [IO.File]::Open($answer, 'CreateNew', 'Write', 'None').Dispose()
    & "$env:SystemRoot\System32\icacls.exe" $answer /inheritance:r /grant:r '*S-1-5-18:F' '*S-1-5-32-544:F'
    if ($LASTEXITCODE -ne 0) { throw 'ACL' }
    $random = New-Object byte[] 32
    $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($random) } finally { $rng.Dispose() }
    $value = [Convert]::ToBase64String($random) + 'aA1!'
    $secure = ConvertTo-SecureString -String $value -AsPlainText -Force
    # DPAPI, accessible only to the service identity. No plaintext in host arguments or files.
    Write-Marker credential (ConvertFrom-SecureString -SecureString $secure)
    $computer = $name.Substring(8).Replace('-', '')
    [IO.File]::WriteAllText($answer, @"
<?xml version="1.0" encoding="utf-8"?>
<unattend xmlns="urn:schemas-microsoft-com:unattend">
  <settings pass="specialize">
    <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <ComputerName>$computer</ComputerName>
    </component>
  </settings>
  <settings pass="oobeSystem">
    <component name="Microsoft-Windows-Shell-Setup" processorArchitecture="amd64" publicKeyToken="31bf3856ad364e35" language="neutral" versionScope="nonSxS">
      <UserAccounts><AdministratorPassword><Value>$value</Value><PlainText>true</PlainText></AdministratorPassword></UserAccounts>
      <OOBE><HideEULAPage>true</HideEULAPage><ProtectYourPC>3</ProtectYourPC></OOBE>
    </component>
  </settings>
</unattend>
"@)
}
