# Compila Adria.apk (WebView nativa) usando solo Android SDK + JDK, sin Gradle.
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
$proj = Join-Path $root "android"
$sdk = Join-Path $env:LOCALAPPDATA "Android\Sdk"
$bt = Join-Path $sdk "build-tools\36.0.0"
$androidJar = Join-Path $sdk "platforms\android-36\android.jar"
$jdk = if ($env:JAVA_HOME) { Join-Path $env:JAVA_HOME "bin" } else { "" }
$javac = if (Test-Path (Join-Path $jdk "javac.exe")) { Join-Path $jdk "javac.exe" } else { "javac.exe" }
$jarTool = if (Test-Path (Join-Path $jdk "jar.exe")) { Join-Path $jdk "jar.exe" } else { "jar.exe" }
$keytool = if (Test-Path (Join-Path $jdk "keytool.exe")) { Join-Path $jdk "keytool.exe" } else { "keytool.exe" }

foreach ($tool in @((Join-Path $bt "aapt2.exe"), (Join-Path $bt "d8.bat"), (Join-Path $bt "zipalign.exe"), (Join-Path $bt "apksigner.bat"), $androidJar)) {
  if (-not (Test-Path $tool)) { throw "Falta herramienta: $tool" }
}

$build = Join-Path $proj "build"
Remove-Item -Recurse -Force $build -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force -Path $build, (Join-Path $build "dex"), (Join-Path $build "classes"), (Join-Path $proj "res\mipmap") | Out-Null
Copy-Item (Join-Path $root "public\icon-512.png") (Join-Path $proj "res\mipmap\ic_launcher.png") -Force

Write-Host "1/7 aapt2 compile"
& (Join-Path $bt "aapt2.exe") compile --dir (Join-Path $proj "res") -o (Join-Path $build "res.zip")
if ($LASTEXITCODE -ne 0) { throw "aapt2 compile fallo" }

Write-Host "2/7 aapt2 link"
& (Join-Path $bt "aapt2.exe") link -o (Join-Path $build "base-unsigned.apk") -I $androidJar --manifest (Join-Path $proj "AndroidManifest.xml") -R (Join-Path $build "res.zip") --java (Join-Path $build "gen") --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw "aapt2 link fallo" }

Write-Host "3/7 javac"
$sources = @((Join-Path $build "gen\com\adria\app\R.java"), (Join-Path $proj "src\com\adria\app\MainActivity.java"))
& $javac -source 8 -target 8 -bootclasspath $androidJar -d (Join-Path $build "classes") @sources
if ($LASTEXITCODE -ne 0) { throw "javac fallo" }

Write-Host "4/7 d8"
$classes = Get-ChildItem (Join-Path $build "classes\com\adria\app") -Filter *.class | ForEach-Object { $_.FullName }
& (Join-Path $bt "d8.bat") --lib $androidJar --min-api 24 --output (Join-Path $build "dex") @classes
if ($LASTEXITCODE -ne 0) { throw "d8 fallo" }

Write-Host "5/7 empaquetar classes.dex"
Copy-Item (Join-Path $build "dex\classes.dex") (Join-Path $build "classes.dex") -Force
Push-Location $build
& $jarTool uf "base-unsigned.apk" "classes.dex"
if ($LASTEXITCODE -ne 0) { Pop-Location; throw "jar fallo" }
Pop-Location

Write-Host "6/7 zipalign"
& (Join-Path $bt "zipalign.exe") -f -p 4 (Join-Path $build "base-unsigned.apk") (Join-Path $build "base-aligned.apk")
if ($LASTEXITCODE -ne 0) { throw "zipalign fallo" }

Write-Host "7/7 firmar"
$ks = Join-Path $build "adria-debug.keystore"
& $keytool -genkeypair -keystore $ks -alias adria -keyalg RSA -keysize 2048 -validity 10000 -storepass android -keypass android -dname "CN=Adria, OU=Adria, O=Adria, L=MX, S=MX, C=MX" -noprompt 2>$null
if ($LASTEXITCODE -ne 0) { throw "keytool fallo" }
New-Item -ItemType Directory -Force -Path (Join-Path $root "dist") | Out-Null
$out = Join-Path $root "dist\Adria.apk"
& (Join-Path $bt "apksigner.bat") sign --ks $ks --ks-pass pass:android --key-pass pass:android --out $out (Join-Path $build "base-aligned.apk")
if ($LASTEXITCODE -ne 0) { throw "apksigner fallo" }

& (Join-Path $bt "apksigner.bat") verify --print-certs $out | Select-Object -First 4
$apk = Get-Item $out
Write-Host ("APK OK: " + $apk.FullName + " (" + [math]::Round($apk.Length / 1KB) + " KB)")
